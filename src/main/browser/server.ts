/**
 * KeePassXC-Browser protocol server, running inside the KeeStore window process.
 *
 * The native messaging host (KeeStore started by the browser) connects to a local
 * socket and relays the extension's messages. Each connection holds its own TweetNaCl
 * session: the keys are exchanged with `change-public-keys`, and every later message
 * is a NaCl box encrypted with the extension's public key and our session secret key.
 *
 * This file only does the transport and cryptography. The database work (which entries
 * match, whether the user allows access) is done by the renderer, which receives the
 * decrypted request and returns the reply parameters.
 */
import { createServer, type Server, type Socket } from 'node:net'
import { chmodSync, existsSync, unlinkSync } from 'node:fs'
import nacl from 'tweetnacl'
import type { BrowserConnectionKey, BrowserReply, BrowserRequest } from '../../shared/api'
import { HELPER_WAITS_MS, isHelperClient } from './helperHost'
import type { WaitingClient } from './relay'
import { frame, frameReader, socketPath } from './transport'

/** The KeePassXC version we speak for. The extension checks it for feature support. */
const PROTOCOL_VERSION = '2.7.10'
/** Connection keys kept per session. */
const MAX_CONNECTIONS = 100
/**
 * KeePassHelper opens a connection for each message (CR-087): the channels of its key exchanges are kept a while,
 * and a message on a new connection continues the one whose keys open it.
 */
export const KEPT_CHANNELS = 20
export const KEPT_FOR_MS = 5 * 60 * 1000
/** How long the renderer may take, including the time the user takes to answer a prompt. */
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000

export const ERR = {
  DATABASE_NOT_OPENED: 1,
  DATABASE_HASH_NOT_RECEIVED: 2,
  CLIENT_PUBLIC_KEY_NOT_RECEIVED: 3,
  CANNOT_DECRYPT_MESSAGE: 4,
  TIMEOUT_OR_NOT_CONNECTED: 5,
  ACTION_CANCELLED_OR_DENIED: 6,
  CANNOT_ENCRYPT_MESSAGE: 7,
  ASSOCIATION_FAILED: 8,
  KEY_CHANGE_FAILED: 9,
  ENCRYPTION_KEY_UNRECOGNIZED: 10,
  NO_SAVED_DATABASES_FOUND: 11,
  INCORRECT_ACTION: 12,
  EMPTY_MESSAGE_RECEIVED: 13,
  NO_URL_PROVIDED: 14,
  NO_LOGINS_FOUND: 15,
  NO_GROUPS_FOUND: 16,
  CANNOT_CREATE_NEW_GROUP: 17,
  NO_VALID_UUID_PROVIDED: 18,
  ACCESS_TO_ALL_ENTRIES_DENIED: 19,
  CANNOT_USE_REFERENCES: 34
} as const

const ERROR_MESSAGES: Record<number, string> = {
  1: 'Database not opened',
  2: 'Database hash not available',
  3: 'Client public key not received',
  4: 'Cannot decrypt message',
  5: 'Timeout or not connected to KeeStore',
  6: 'Action cancelled or denied',
  7: 'Message encryption failed.',
  8: 'KeeStore association failed, try again',
  9: 'Encryption key is not recognized',
  10: 'Encryption key is not recognized',
  11: 'No saved databases found',
  12: 'Incorrect action',
  13: 'Empty message received',
  14: 'No URL provided',
  15: 'No logins found',
  16: 'No groups found',
  17: 'Cannot create new group',
  18: 'No valid UUID provided',
  19: 'Access to all entries is denied',
  34: 'Field references can’t be saved from the browser'
}

/** Actions that need a connection the user has approved (associate or test-associate first). */
const NEEDS_ASSOCIATION = new Set(['get-logins', 'set-login', 'get-database-groups', 'create-new-group', 'get-totp', 'passkeys-register', 'passkeys-get'])
/** Actions whose message lists the connection keys the extension holds. */
const LISTS_KEYS = new Set(['get-logins', 'passkeys-register', 'passkeys-get'])
/** Actions handed to the renderer. Everything else is answered with "incorrect action". */
const RENDERER_ACTIONS = new Set([
  'get-databasehash',
  'associate',
  'test-associate',
  'get-logins',
  'set-login',
  'generate-password',
  'get-database-groups',
  'create-new-group',
  'lock-database',
  'get-totp',
  'passkeys-register',
  'passkeys-get'
])

/** What a key exchange sets up. */
interface Channel {
  clientID: string
  clientKey: Uint8Array
  keyPair: nacl.BoxKeyPair
  associated: boolean
  /** Connection keys the extension presented. The renderer compares them with the database it is asked about. */
  connections: Map<string, BrowserConnectionKey>
  usedAt: number
}

interface Session {
  socket: Socket
  channel: Channel | null
  /** One password generator at a time per connection, as in KeePassXC. */
  generating: boolean
}

export interface BrowserServerHooks {
  /** Whether a database is open and unlocked. */
  isOpen(): boolean
  /** Hands a decrypted request to the renderer. */
  handle(request: BrowserRequest, client?: WaitingClient): Promise<BrowserReply>
  /** Brings KeeStore to the front. */
  focus(): void
  /** Shows where to unlock a database, at the mouse pointer (CR-069). */
  unlock(): void
}

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
function unb64(text: unknown, length?: number): Uint8Array | null {
  if (typeof text !== 'string' || !text) return null
  const bytes = new Uint8Array(Buffer.from(text, 'base64'))
  return length === undefined || bytes.length === length ? bytes : null
}

/** Little-endian increment of a nonce, like libsodium's sodium_increment. */
export function incrementNonce(nonce: Uint8Array): Uint8Array {
  const out = new Uint8Array(nonce)
  for (let i = 0, carry = 1; i < out.length && carry; i++) {
    const sum = out[i] + carry
    out[i] = sum & 0xff
    carry = sum >> 8
  }
  return out
}

function errorReply(action: string, code: number, requestID?: string): Record<string, unknown> {
  const reply: Record<string, unknown> = { action, errorCode: String(code), error: ERROR_MESSAGES[code] ?? 'Unknown error' }
  if (requestID) reply.requestID = requestID
  return reply
}

export class BrowserServer {
  private server: Server | null = null
  private sessions = new Set<Session>()
  private kept: Channel[] = []
  private nextId = 1

  constructor(
    private hooks: BrowserServerHooks,
    private readonly now: () => number = Date.now
  ) {}

  get running(): boolean {
    return this.server !== null
  }

  start(): void {
    if (this.server) return
    const path = socketPath()
    // A socket left behind by a KeeStore that crashed. The single-instance lock means
    // no other KeeStore of this user is listening on it.
    if (process.platform !== 'win32' && existsSync(path)) {
      try {
        unlinkSync(path)
      } catch {
        /* listen reports the problem */
      }
    }
    const server = createServer((socket) => this.accept(socket))
    server.on('error', (err) => {
      console.error('Browser integration server:', err.message)
      this.stop()
    })
    server.listen(path, () => {
      if (process.platform !== 'win32') {
        try {
          chmodSync(path, 0o600)
        } catch {
          /* the folder is private to the user anyway */
        }
      }
    })
    this.server = server
  }

  stop(): void {
    for (const s of this.sessions) s.socket.destroy()
    this.sessions.clear()
    this.kept = []
    this.server?.close()
    this.server = null
  }

  /** Tells every connected extension that the database was locked or unlocked. */
  broadcastLockState(open: boolean): void {
    if (!open) {
      for (const c of this.kept) this.disassociate(c)
      this.kept = []
    }
    for (const s of this.sessions) {
      if (!open && s.channel) this.disassociate(s.channel)
      if (s.channel) this.write(s, { action: open ? 'database-unlocked' : 'database-locked' })
    }
  }

  private disassociate(channel: Channel): void {
    channel.associated = false
    channel.connections.clear()
  }

  /** The kept channel of this client whose keys open the message: only the extension that made it has them. */
  private resume(clientID: unknown, box: Uint8Array, nonce: Uint8Array): Channel | null {
    const now = this.now()
    this.kept = this.kept.filter((c) => now - c.usedAt < KEPT_FOR_MS)
    if (typeof clientID !== 'string' || !clientID) return null
    // The newest first: usually the one.
    const channel = this.kept.findLast((c) => c.clientID === clientID && nacl.box.open(box, nonce, c.clientKey, c.keyPair.secretKey))
    if (channel) channel.usedAt = now
    return channel ?? null
  }

  private accept(socket: Socket): void {
    const session: Session = { socket, channel: null, generating: false }
    this.sessions.add(session)
    socket.on(
      'data',
      frameReader(
        (body) => void this.receive(session, body),
        () => socket.destroy()
      )
    )
    socket.on('error', () => undefined)
    socket.on('close', () => this.sessions.delete(session))
  }

  private write(session: Session, message: unknown): void {
    if (!session.socket.destroyed) session.socket.write(frame(message))
  }

  private async receive(session: Session, body: Buffer): Promise<void> {
    let json: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(body.toString('utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
      json = parsed as Record<string, unknown>
    } catch {
      return this.write(session, errorReply('', ERR.EMPTY_MESSAGE_RECEIVED))
    }
    const reply = await this.process(session, json)
    if (reply) this.write(session, reply)
  }

  private async process(session: Session, json: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const action = typeof json.action === 'string' ? json.action : ''
    if (!action) return errorReply('', ERR.INCORRECT_ACTION)
    if (action === 'change-public-keys') return this.changePublicKeys(session, json)

    if (!session.channel && !this.kept.length) return errorReply(action, ERR.CLIENT_PUBLIC_KEY_NOT_RECEIVED)
    if (!RENDERER_ACTIONS.has(action)) return errorReply(action, ERR.INCORRECT_ACTION)

    const nonce = unb64(json.nonce, nacl.box.nonceLength)
    const box = unb64(json.message)
    if (!nonce || !box) return errorReply(action, ERR.CANNOT_DECRYPT_MESSAGE)
    // A connection that made its own key exchange never continues another one. A continued channel isn't kept on the
    // session: it gets no lock and unlock messages, which its extension would take for the reply.
    const channel = session.channel ?? this.resume(json.clientID, box, nonce)
    if (!channel) return errorReply(action, ERR.CLIENT_PUBLIC_KEY_NOT_RECEIVED)
    const resumed = !session.channel
    const opened = nacl.box.open(box, nonce, channel.clientKey, channel.keyPair.secretKey)
    if (!opened) return errorReply(action, ERR.CANNOT_DECRYPT_MESSAGE)
    let message: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(Buffer.from(opened).toString('utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
      message = parsed as Record<string, unknown>
    } catch {
      return errorReply(action, ERR.CANNOT_DECRYPT_MESSAGE)
    }
    // The outer action is the one that counts; the inner one must agree if it is there.
    if (message.action !== undefined && message.action !== action) return errorReply(action, ERR.INCORRECT_ACTION)
    const requestID = typeof message.requestID === 'string' ? message.requestID : typeof json.requestID === 'string' ? json.requestID : undefined

    if (!this.hooks.isOpen()) {
      // A passkey request has no unlock flag, but the user is waiting at the site: show KeeStore to unlock it.
      if (json.triggerUnlock === 'true' || json.triggerUnlock === true || action.startsWith('passkeys-')) this.hooks.unlock()
      return errorReply(action, ERR.DATABASE_NOT_OPENED, requestID)
    }

    if (action === 'associate') {
      // The extension proves it holds the session key it is asking us to remember.
      if (typeof message.key !== 'string' || message.key !== b64(channel.clientKey)) return errorReply(action, ERR.ASSOCIATION_FAILED)
    }
    if (NEEDS_ASSOCIATION.has(action) && !channel.associated) return errorReply(action, ERR.ASSOCIATION_FAILED)

    if (action === 'generate-password') {
      if (session.generating) {
        this.hooks.focus()
        return errorReply(action, ERR.ACTION_CANCELLED_OR_DENIED, requestID)
      }
      session.generating = true
    }

    if (action === 'test-associate') this.present(channel, message)
    if (LISTS_KEYS.has(action) && Array.isArray(message.keys)) message.keys.forEach((k) => this.present(channel, k))

    const id = this.nextId++
    const from = this.now()
    const client = isHelperClient(channel.clientID)
      ? { id: channel.clientID, gone: () => session.socket.destroyed || this.now() - from >= HELPER_WAITS_MS }
      : undefined
    let reply: BrowserReply
    try {
      reply = await Promise.race([
        this.hooks.handle({ id, action, message, connections: [...channel.connections.values()] }, client),
        new Promise<BrowserReply>((resolve) => setTimeout(() => resolve({ error: ERR.TIMEOUT_OR_NOT_CONNECTED }), REQUEST_TIMEOUT_MS))
      ])
    } catch {
      reply = { error: ERR.TIMEOUT_OR_NOT_CONNECTED }
    } finally {
      if (action === 'generate-password') session.generating = false
    }

    // The session may have changed keys (or closed) while the user was answering a prompt.
    if (session.socket.destroyed || (!resumed && session.channel !== channel)) return null
    if ('error' in reply) return errorReply(action, reply.error, requestID)
    if (action === 'associate' || action === 'test-associate') channel.associated = true
    if (action === 'associate') this.present(channel, { id: reply.params.id, key: message.idKey || message.key })

    const replyNonce = incrementNonce(nonce)
    const inner = { ...reply.params, version: PROTOCOL_VERSION, success: 'true', nonce: b64(replyNonce) }
    const sealed = nacl.box(Buffer.from(JSON.stringify(inner), 'utf8'), replyNonce, channel.clientKey, channel.keyPair.secretKey)
    const outer: Record<string, unknown> = { action, message: b64(sealed), nonce: b64(replyNonce) }
    if (requestID) outer.requestID = requestID
    return outer
  }

  /** Notes a connection key the extension says it holds. It grants nothing unless a database has the same one. */
  private present(channel: Channel, value: unknown): void {
    const { id, key } = (value ?? {}) as { id?: unknown; key?: unknown }
    if (typeof id !== 'string' || typeof key !== 'string' || !id || !key) return
    if (channel.connections.size < MAX_CONNECTIONS) channel.connections.set(JSON.stringify([id, key]), { id, key })
  }

  private changePublicKeys(session: Session, json: Record<string, unknown>): Record<string, unknown> {
    const action = 'change-public-keys'
    const clientKey = unb64(json.publicKey, nacl.box.publicKeyLength)
    const nonce = unb64(json.nonce, nacl.box.nonceLength)
    if (!clientKey || !nonce) return errorReply(action, ERR.CLIENT_PUBLIC_KEY_NOT_RECEIVED)
    const clientID = typeof json.clientID === 'string' ? json.clientID : ''
    const channel: Channel = { clientID, clientKey, keyPair: nacl.box.keyPair(), associated: false, connections: new Map(), usedAt: this.now() }
    session.channel = channel
    if (clientID) this.kept = [...this.kept, channel].slice(-KEPT_CHANNELS)
    return {
      action,
      version: PROTOCOL_VERSION,
      publicKey: b64(channel.keyPair.publicKey),
      success: 'true',
      nonce: b64(incrementNonce(nonce))
    }
  }
}
