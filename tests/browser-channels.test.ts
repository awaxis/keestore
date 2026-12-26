import { mkdtempSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'ks-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))
vi.stubEnv('XDG_RUNTIME_DIR', dir)

const { BrowserServer, KEPT_CHANNELS, KEPT_FOR_MS } = await import('../src/main/browser/server')
const { frame, frameReader, socketPath } = await import('../src/main/browser/transport')

type Json = Record<string, any>
const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64')
const un = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'))

/** One connection per message, as KeePassHelper does. */
const post = (json: Json): Promise<Json> =>
  new Promise((resolve, reject) => {
    const s = connect(socketPath(), () => s.write(frame(json)))
    s.on('error', reject)
    s.on(
      'data',
      frameReader((body) => {
        resolve(JSON.parse(body.toString()))
        s.destroy()
      }, reject)
    )
  })

class Client {
  keys = nacl.box.keyPair()
  /** The same for every message, as KeePassHelper does. */
  nonce = nacl.randomBytes(24)
  server: Uint8Array = new Uint8Array()
  constructor(readonly clientID = 'keepass-helper-x') {}
  async exchange(): Promise<this> {
    const r = await post({ action: 'change-public-keys', nonce: b64(this.nonce), clientID: this.clientID, publicKey: b64(this.keys.publicKey) })
    this.server = un(r.publicKey)
    return this
  }
  async send(message: Json): Promise<Json> {
    const box = nacl.box(Buffer.from(JSON.stringify(message)), this.nonce, this.server, this.keys.secretKey)
    const r = await post({ action: message.action, message: b64(box), nonce: b64(this.nonce), clientID: this.clientID })
    if (!r.nonce) return r
    return JSON.parse(Buffer.from(nacl.box.open(un(r.message), un(r.nonce), this.server, this.keys.secretKey)!).toString())
  }
}

let now = 0
let server: InstanceType<typeof BrowserServer>
beforeEach(async () => {
  now = 0
  server = new BrowserServer(
    { isOpen: () => true, focus: () => undefined, unlock: () => undefined, handle: async (r) => ({ params: { got: r.action, connections: r.connections.length } }) },
    () => now
  )
  server.start()
  await new Promise((r) => setTimeout(r, 50))
})
afterEach(() => server.stop())

const test = { action: 'test-associate', id: 'a', key: 'k' }

describe('an extension with one connection per message (CR-087)', () => {
  it('goes on with its key exchange and its association', async () => {
    const c = await new Client().exchange()
    expect((await c.send({ action: 'get-logins' })).errorCode).toBe('8')
    expect((await c.send(test)).success).toBe('true')
    expect(await c.send({ action: 'get-logins' })).toMatchObject({ success: 'true', got: 'get-logins', connections: 1 })
  })
  it('refuses other keys with the same client ID, and another client ID with the same keys', async () => {
    const c = await new Client().exchange()
    await c.send(test)
    const thief = new Client()
    thief.server = c.server
    expect((await thief.send({ action: 'get-logins' })).errorCode).toBe('3')
    const other = new Client('other')
    other.keys = c.keys
    other.server = c.server
    expect((await other.send({ action: 'get-logins' })).errorCode).toBe('3')
  })
  it('keeps two panels with the same client ID apart', async () => {
    const a = await new Client().exchange()
    await a.send(test)
    const b = await new Client().exchange()
    expect((await b.send({ action: 'get-logins' })).errorCode).toBe('8')
    expect((await a.send({ action: 'get-logins' })).success).toBe('true')
  })
  it('ends after a while without use, and when the databases lock', async () => {
    const c = await new Client().exchange()
    now = KEPT_FOR_MS - 1
    expect((await c.send(test)).success).toBe('true')
    now += KEPT_FOR_MS - 1
    expect((await c.send(test)).success).toBe('true')
    now += KEPT_FOR_MS
    expect((await c.send(test)).errorCode).toBe('3')
    await c.exchange()
    await c.send(test)
    server.broadcastLockState(false)
    expect((await c.send({ action: 'get-logins' })).errorCode).toBe('3')
  })
  it('keeps a limited number', async () => {
    const first = await new Client().exchange()
    for (let i = 0; i < KEPT_CHANNELS; i++) await new Client(`c${i}`).exchange()
    expect((await first.send(test)).errorCode).toBe('3')
  })
})
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
