/**
 * Which keys KeeStore put in the agent, and for which open databases. By itself, it removes only
 * those: a key that was already there (from ssh-add, or another program) stays, unless the user
 * asks to remove it.
 */
import { t } from '../../shared/i18n'
import type { SshAddOptions, SshKeyInfo, SshStatus } from '../../shared/api'
import * as agent from './agent'
import { fingerprintOf, privateKey, publicInfo } from './key'

interface Added {
  blob: Buffer
  /** The open databases that added it. */
  owners: Set<string>
  /** Whether it goes when they are all closed. */
  remove: boolean
}

const added = new Map<string, Added>()
/** Counts the closings of each database: an addition started before one must not end after it. */
const closings = new Map<string, number>()
let allClosings = 0

// One at a time, in order: a removal asked after an addition finds it done.
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.catch(() => undefined)
  return run
}

const inAgent = async (): Promise<Set<string>> => new Set((await agent.listKeys()).map(fingerprintOf))

export async function status(): Promise<SshStatus> {
  if (!agent.agentSocket()) return { ok: false, message: t('ssh.noAgent') }
  try {
    return { ok: true, keys: (await agent.listKeys()).length }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

/** `passphrase`: the entry's password, needed only to read an encrypted PEM key (CR-042). */
export async function info(file: Uint8Array, passphrase = ''): Promise<SshKeyInfo> {
  const { blob: _blob, ...key } = publicInfo(file, passphrase)
  const present = await inAgent().catch(() => null)
  return { ...key, state: !present ? 'unknown' : !present.has(key.fingerprint) ? 'absent' : added.has(key.fingerprint) ? 'ours' : 'other' }
}

/** Adds a key. False if the agent has it already from elsewhere: then it stays as it is. */
export function add(owner: string, file: Uint8Array, passphrase: string, o: SshAddOptions): Promise<boolean> {
  const before = `${allClosings}/${closings.get(owner) ?? 0}`
  const closed = (): boolean => before !== `${allClosings}/${closings.get(owner) ?? 0}`
  return inTurn(async () => {
    const { blob, fingerprint } = publicInfo(file, passphrase)
    const present = (await inAgent()).has(fingerprint)
    const known = added.get(fingerprint)
    if (present && !known) return false
    if (closed()) return true
    if (!present || !known || o.again) {
      const key = await privateKey(file, passphrase, closed)
      try {
        if (closed()) return true
        await agent.addKey(key, { confirm: o.confirm, lifetime: o.lifetime })
      } finally {
        key.fields.fill(0)
      }
    }
    const entry = known ?? { blob: Buffer.from(blob), owners: new Set<string>(), remove: true }
    // Nobody holds it any more: what they wanted no longer counts.
    if (!entry.owners.size) entry.remove = true
    entry.owners.add(owner)
    // If one database wants the key kept, it is kept.
    entry.remove &&= o.removeAtClose
    added.set(fingerprint, entry)
    return true
  }).catch((err: unknown) => {
    if (closed()) return true
    throw err
  })
}

/**
 * Removes an entry's key because the user asks for it, even if KeeStore doesn't know it added it:
 * it may have been left there by a crash.
 */
export function remove(file: Uint8Array, passphrase = ''): Promise<void> {
  const { blob, fingerprint } = publicInfo(file, passphrase)
  return inTurn(async () => {
    if ((await inAgent()).has(fingerprint)) await agent.removeKey(Buffer.from(blob))
    added.delete(fingerprint)
  })
}

async function drop(keep: (owners: Set<string>) => void): Promise<void> {
  for (const [fingerprint, key] of [...added]) {
    const had = key.owners.size
    keep(key.owners)
    if (!had || key.owners.size || !key.remove) continue
    added.delete(fingerprint)
    // Already gone (its time was up, or ssh-add -D): nothing to do.
    await agent.removeKey(key.blob).catch(() => undefined)
  }
}

/** A database was locked or closed. */
export function release(owner: string): Promise<void> {
  closings.set(owner, (closings.get(owner) ?? 0) + 1)
  return inTurn(() => drop((owners) => owners.delete(owner)))
}

/** The window closed, or the feature was turned off. */
export function releaseAll(): Promise<void> {
  allClosings++
  return inTurn(() => drop((owners) => owners.clear()))
}

/** Waits for what was asked so far. */
export const settled = (): Promise<unknown> => queue
