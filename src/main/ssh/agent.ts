/** A client of the system's SSH agent (draft-ietf-sshm-ssh-agent). */
import { connect } from 'node:net'
import { isAbsolute } from 'node:path'
import { t } from '../../shared/i18n'
import type { PrivateKey } from './key'
import { Reader, string, uint32 } from './wire'

const FAILURE = 5
const SUCCESS = 6
const REQUEST_IDENTITIES = 11
const IDENTITIES_ANSWER = 12
const ADD_IDENTITY = 17
const REMOVE_IDENTITY = 18
const ADD_ID_CONSTRAINED = 25
const CONSTRAIN_LIFETIME = 1
const CONSTRAIN_CONFIRM = 2

const TIMEOUT = 5000
const MAX_ANSWER = 256 * 1024

export interface Constraints {
  confirm: boolean
  /** Seconds. 0 for no limit. */
  lifetime: number
}

/** Where the agent listens. Chosen by the system, never by the window. Windows: not yet. */
export function agentSocket(): string | null {
  const path = process.env.SSH_AUTH_SOCK
  return process.platform !== 'win32' && path && isAbsolute(path) ? path : null
}

/** One request and its answer. */
function ask(message: Buffer): Promise<Buffer> {
  const path = agentSocket()
  if (!path) return Promise.reject(new Error(t('ssh.noAgent')))
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    let data = Buffer.alloc(0)
    const end = (err: Error | null, answer?: Buffer): void => {
      socket.destroy()
      if (err) reject(err)
      else resolve(answer!)
    }
    const lost = (): void => end(new Error(t('ssh.noAnswer')))
    socket.setTimeout(TIMEOUT, lost)
    socket.on('error', lost)
    socket.on('close', lost)
    socket.on('connect', () => {
      const frame = string(message)
      // Both may hold a private key.
      message.fill(0)
      socket.write(frame, () => frame.fill(0))
    })
    socket.on('data', (chunk: Buffer) => {
      data = Buffer.concat([data, chunk])
      if (data.length < 4) return
      const length = data.readUInt32BE()
      if (length < 1 || length > MAX_ANSWER) return lost()
      if (data.length >= 4 + length) end(null, data.subarray(4, 4 + length))
    })
  })
}

async function command(message: Buffer): Promise<void> {
  const answer = await ask(message)
  if (answer[0] === SUCCESS) return
  throw new Error(answer[0] === FAILURE ? t('ssh.refused') : t('ssh.noAnswer'))
}

/** The public keys the agent holds, by their blob. */
export async function listKeys(): Promise<Buffer[]> {
  const answer = await ask(Buffer.from([REQUEST_IDENTITIES]))
  if (answer[0] !== IDENTITIES_ANSWER) throw new Error(answer[0] === FAILURE ? t('ssh.refused') : t('ssh.noAnswer'))
  try {
    const r = new Reader(answer.subarray(1))
    const n = r.uint32()
    const keys: Buffer[] = []
    for (let i = 0; i < n; i++) {
      keys.push(r.string())
      r.string()
    }
    return keys
  } catch {
    throw new Error(t('ssh.noAnswer'))
  }
}

export function addKey(key: PrivateKey, c: Constraints): Promise<void> {
  const limits = [...(c.lifetime > 0 ? [Buffer.from([CONSTRAIN_LIFETIME]), uint32(c.lifetime)] : []), ...(c.confirm ? [Buffer.from([CONSTRAIN_CONFIRM])] : [])]
  return command(Buffer.concat([Buffer.from([limits.length ? ADD_ID_CONSTRAINED : ADD_IDENTITY]), key.fields, string(key.comment), ...limits]))
}

export const removeKey = (blob: Buffer): Promise<void> => command(Buffer.concat([Buffer.from([REMOVE_IDENTITY]), string(blob)]))
