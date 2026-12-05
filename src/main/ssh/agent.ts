/** A client of the system's SSH agent (draft-ietf-sshm-ssh-agent). */
import { readdirSync } from 'node:fs'
import { connect } from 'node:net'
import { userInfo } from 'node:os'
import { isAbsolute } from 'node:path'
import type { WindowsAgent } from '../../shared/api'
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

/** An agent KeeStore gives keys to: its name in messages, and where it listens (null: not found). */
export interface Target {
  kind: 'socket' | 'openssh' | 'pageant'
  path: string | null
}

/** The pipe of Windows OpenSSH's agent, the OpenSSH Authentication Agent service. */
export const OPENSSH_PIPE = '\\\\.\\pipe\\openssh-ssh-agent'
const PIPES = '\\\\.\\pipe\\'

/**
 * The pipe of the user's Pageant (0.75 or later), among the names of the pipes: `pageant.<user>.<hash>`.
 * Only this user's: the user name is the whole second part.
 */
export function pageantPipe(names: readonly string[], user: string): string | null {
  const prefix = `pageant.${user.toLowerCase()}.`
  const found = names.filter((n) => n.toLowerCase().startsWith(prefix) && /^[0-9a-f]{16,}$/i.test(n.slice(prefix.length)))
  return found.length ? PIPES + found.sort()[0] : null
}

/** The agents to use: on Windows the one or two chosen in Settings, elsewhere the one of SSH_AUTH_SOCK. */
export function targetsFor(platform: string, choice: WindowsAgent, env: Record<string, string | undefined>, pipes: () => string[], user: () => string): Target[] {
  if (platform !== 'win32') {
    const path = env.SSH_AUTH_SOCK
    return [{ kind: 'socket', path: path && isAbsolute(path) ? path : null }]
  }
  const out: Target[] = []
  if (choice !== 'pageant') out.push({ kind: 'openssh', path: OPENSSH_PIPE })
  if (choice !== 'openssh') {
    let path: string | null = null
    try {
      path = pageantPipe(pipes(), user())
    } catch {
      // No list of pipes: no Pageant found.
    }
    out.push({ kind: 'pageant', path })
  }
  return out
}

let windowsChoice: WindowsAgent = 'openssh'
/** Settings › SSH Agent on Windows (CR-043). */
export function setWindowsAgent(choice: WindowsAgent): void {
  windowsChoice = choice
}

/** Where the agents listen. Chosen by the system and the settings, never by the window. */
export const targets = (): Target[] =>
  targetsFor(
    process.platform,
    windowsChoice,
    process.env,
    () => readdirSync(PIPES),
    () => userInfo().username
  )

/** What to say when an agent can't be reached. */
export function unreachable(target: Target): string {
  if (target.kind === 'openssh') return t('ssh.noOpenSsh')
  if (target.kind === 'pageant') return t('ssh.noPageant')
  return t('ssh.noAgent')
}

/** The kind of agent, as messages name it. */
export const agentName = (target: Target): string => (target.kind === 'pageant' ? 'Pageant' : target.kind === 'openssh' ? 'OpenSSH' : t('ssh.title'))

/** One request and its answer. */
function ask(target: Target, message: Buffer): Promise<Buffer> {
  const path = target.path
  if (!path) {
    message.fill(0)
    return Promise.reject(new Error(unreachable(target)))
  }
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    let data = Buffer.alloc(0)
    const end = (err: Error | null, answer?: Buffer): void => {
      // It may hold a private key, also when it was never sent.
      message.fill(0)
      socket.destroy()
      if (err) reject(err)
      else resolve(answer!)
    }
    let connected = false
    const lost = (): void => end(new Error(connected ? t('ssh.noAnswer') : unreachable(target)))
    socket.setTimeout(TIMEOUT, lost)
    socket.on('error', lost)
    socket.on('close', lost)
    socket.on('connect', () => {
      connected = true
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

async function command(target: Target, message: Buffer, refused = t('ssh.refused')): Promise<void> {
  const answer = await ask(target, message)
  if (answer[0] === SUCCESS) return
  throw new Error(answer[0] === FAILURE ? refused : t('ssh.noAnswer'))
}

/** The public keys the agent holds, by their blob. */
export async function listKeys(target: Target): Promise<Buffer[]> {
  const answer = await ask(target, Buffer.from([REQUEST_IDENTITIES]))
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

/** A key with limits that the agent refuses is not added without them (CR-043). */
export function addKey(target: Target, key: PrivateKey, c: Constraints): Promise<void> {
  const limits = [...(c.lifetime > 0 ? [Buffer.from([CONSTRAIN_LIFETIME]), uint32(c.lifetime)] : []), ...(c.confirm ? [Buffer.from([CONSTRAIN_CONFIRM])] : [])]
  const refused = limits.length ? t('ssh.limitsRefused', { agent: agentName(target) }) : t('ssh.refused')
  return command(target, Buffer.concat([Buffer.from([limits.length ? ADD_ID_CONSTRAINED : ADD_IDENTITY]), key.fields, string(key.comment), ...limits]), refused)
}

export const removeKey = (target: Target, blob: Buffer): Promise<void> => command(target, Buffer.concat([Buffer.from([REMOVE_IDENTITY]), string(blob)]))
