/**
 * Which keys KeeStore put in the agents, and for which open databases. By itself, it removes only
 * those: a key that was already there (from ssh-add, or another program) stays, unless the user
 * asks to remove it. On Windows there may be two agents, OpenSSH's and Pageant (CR-043): each key
 * remembers which ones KeeStore gave it to.
 */
import type { SshAddOptions, SshKeyInfo, SshStatus } from '../../shared/api'
import * as agent from './agent'
import { fingerprintOf, privateKey, publicInfo } from './key'

interface Added {
  blob: Buffer
  /** The agents KeeStore gave it to, by where they listen. */
  given: Map<string, agent.Target>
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

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const inAgent = async (target: agent.Target): Promise<Set<string>> => new Set((await agent.listKeys(target)).map(fingerprintOf))

export async function status(): Promise<SshStatus> {
  const all = agent.targets()
  const answers = await Promise.all(
    all.map(async (target) => {
      try {
        return { ok: true as const, keys: (await agent.listKeys(target)).length }
      } catch (err) {
        return { ok: false as const, message: message(err) }
      }
    })
  )
  // Two agents: each says its name.
  const named = all.length > 1
  const failed = answers.flatMap((a, i) => (a.ok ? [] : [named ? `${agent.agentName(all[i])}: ${a.message}` : a.message]))
  if (failed.length) return { ok: false, message: failed.join(' ') }
  return { ok: true, keys: answers.reduce((n, a) => n + (a.ok ? a.keys : 0), 0) }
}

/** `passphrase`: the entry's password, needed only to read an encrypted PEM key (CR-042). */
export async function info(file: Uint8Array, passphrase = ''): Promise<SshKeyInfo> {
  const { blob: _blob, ...key } = publicInfo(file, passphrase)
  let present = false
  let answered = false
  for (const target of agent.targets()) {
    const keys = await inAgent(target).catch(() => null)
    if (!keys) continue
    answered = true
    present ||= keys.has(key.fingerprint)
  }
  return { ...key, state: !answered ? 'unknown' : !present ? 'absent' : added.has(key.fingerprint) ? 'ours' : 'other' }
}

/** Adds a key. False if every agent has it already from elsewhere: then it stays as it is. */
export function add(owner: string, file: Uint8Array, passphrase: string, o: SshAddOptions): Promise<boolean> {
  const before = `${allClosings}/${closings.get(owner) ?? 0}`
  const closed = (): boolean => before !== `${allClosings}/${closings.get(owner) ?? 0}`
  return inTurn(async () => {
    const { blob, fingerprint } = publicInfo(file, passphrase)
    const known = added.get(fingerprint)
    // The agents that need it: those that lack it, and those KeeStore gave it to when asked again.
    // With two agents, one that can't be reached doesn't stop the other; it is reported after.
    const all = agent.targets()
    const reached: agent.Target[] = []
    const need: agent.Target[] = []
    const errors: string[] = []
    for (const target of all) {
      let has: boolean
      try {
        has = (await inAgent(target)).has(fingerprint)
      } catch (err) {
        if (all.length === 1) throw err
        errors.push(`${agent.agentName(target)}: ${message(err)}`)
        continue
      }
      reached.push(target)
      if (!has || (o.again && !!known?.given.has(target.path!))) need.push(target)
    }
    const fail = (): void => {
      if (errors.length) throw new Error(errors.join(' '))
    }
    if (!reached.length) fail()
    if (!need.length && !known) {
      fail()
      return false
    }
    if (closed()) return true
    const entry = known ?? { blob: Buffer.from(blob), given: new Map<string, agent.Target>(), owners: new Set<string>(), remove: true }
    if (need.length) {
      const key = await privateKey(file, passphrase, closed)
      try {
        if (closed()) return true
        for (const target of need) {
          await agent.addKey(target, key, { confirm: o.confirm, lifetime: o.lifetime })
          entry.given.set(target.path!, target)
        }
      } finally {
        key.fields.fill(0)
        // Given to one agent before another refused: it is still KeeStore's to remove.
        if (entry.given.size) added.set(fingerprint, entry)
      }
    }
    // Nobody holds it any more: what they wanted no longer counts.
    if (!entry.owners.size) entry.remove = true
    entry.owners.add(owner)
    // If one database wants the key kept, it is kept.
    entry.remove &&= o.removeAtClose
    added.set(fingerprint, entry)
    fail()
    return true
  }).catch((err: unknown) => {
    if (closed()) return true
    throw err
  })
}

/**
 * Removes an entry's key because the user asks for it, even if KeeStore doesn't know it added it:
 * it may have been left there by a crash. From every agent that has it.
 */
export function remove(file: Uint8Array, passphrase = ''): Promise<void> {
  const { blob, fingerprint } = publicInfo(file, passphrase)
  return inTurn(async () => {
    const all = agent.targets()
    const errors: string[] = []
    for (const target of all) {
      let has: boolean
      try {
        has = (await inAgent(target)).has(fingerprint)
      } catch (err) {
        errors.push(all.length > 1 ? `${agent.agentName(target)}: ${message(err)}` : message(err))
        continue
      }
      if (has) await agent.removeKey(target, Buffer.from(blob))
    }
    added.delete(fingerprint)
    if (errors.length) throw new Error(errors.join(' '))
  })
}

async function drop(keep: (owners: Set<string>) => void): Promise<void> {
  for (const [fingerprint, key] of [...added]) {
    const had = key.owners.size
    keep(key.owners)
    if (!had || key.owners.size || !key.remove) continue
    added.delete(fingerprint)
    // From the agents it was given to, even if the settings changed since.
    // Already gone (its time was up, or ssh-add -D): nothing to do.
    for (const target of key.given.values()) await agent.removeKey(target, key.blob).catch(() => undefined)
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
