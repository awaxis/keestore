/**
 * Hosted databases on this computer (CR-100): a copy of each one opened, encrypted as it came, in the app's own folder,
 * so it opens and saves without the service too. Saves the service couldn't take wait in the copy and are sent when it
 * answers. Nothing here can read a database: merging is the window's, which has it unlocked.
 *
 * A copy comes from a version of the service's, its `base`. It is clean when it is that version, or has changes to send.
 * When the service has another version than the base of a copy with changes, that one is kept beside it (`theirs`)
 * until the window has merged both and saved the result over it.
 *
 * To the window, the version of a clean copy is its number, and that of a copy to send is `<base>+<hash>`.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { StoredDatabase, WriteResult } from '../shared/api'
import { hostedIdOf, hostedLocation, isHostedId, isKdbx4Argon2, type HostedListed, type HostedState, type HostedStatus } from '../shared/hosted'
import { t } from '../shared/i18n'

/** What the service answers about one database. */
export type Fetched = { kind: 'same'; name: string; readOnly: boolean } | { kind: 'file'; version: number; data: Uint8Array; name: string; readOnly: boolean }

/** refused: nothing a later try would change (too big, not a database); offline: anything a later try may. */
export class HostedError extends Error {
  constructor(
    readonly kind: 'offline' | 'signed-out' | 'plan' | 'gone' | 'refused',
    detail = ''
  ) {
    super(detail || kind)
  }
}

export interface HostedHost {
  dir: string
  /** The account this computer is signed in to, with its service. */
  account(): { service: string; email: string } | null
  /** Its latest version, unless it is still `have`. Rejects with a HostedError. */
  fetch(id: string, have: number | null, quick: boolean): Promise<Fetched>
  /** Saves over version `base`; 'conflict' when it isn't the latest. */
  save(id: string, base: number, data: Uint8Array): Promise<number | 'conflict'>
  /** What every window shows of them changed. */
  changed(states: HostedState[]): void
  now?(): number
}

interface Kept {
  service: string
  account: string
  name: string
  base: number
  /** The copy's SHA-256. A file that has another one was being written when the app stopped: it has changes to send. */
  sha: string
  unsent: boolean
  theirs: number | null
  readOnly: boolean
  gone: boolean
  older: { seen: number; got: number } | null
}

/** After the service didn't answer, saves go to the copy without waiting for it again, for this long. */
const QUIET = 20_000
/** A newer version is asked for this often. */
export const CHECK_EVERY = 60_000
/** Coming back to a window asks too, not more often than this. */
const FOCUS_EVERY = 5_000

const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')
const own = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer

function isKept(v: unknown): v is Kept {
  const k = (v ?? {}) as Partial<Kept>
  const number = (n: unknown): boolean => Number.isSafeInteger(n) && (n as number) > 0
  return typeof k.service === 'string' && typeof k.account === 'string' && typeof k.name === 'string' && number(k.base) && typeof k.sha === 'string' && typeof k.unsent === 'boolean' && (k.theirs === null || number(k.theirs))
}

export class HostedStore {
  private kept = new Map<string, Kept>()
  /** The services that have hosted databases, as they last said, and when one was last asked. */
  private offered = new Set<string>()
  private askedService = 0
  /** Not reached at the last try. */
  private away = new Set<string>()
  /** Its changes were refused at the last try. */
  private refused = new Set<string>()
  /** The window has the copy's changes and was given `theirs`: a save over it has both. */
  private given = new Set<string>()
  private watchers = new Map<string, Set<() => void>>()
  private queues = new Map<string, Promise<unknown>>()
  private quietUntil = 0
  private asked = 0
  private timer: ReturnType<typeof setInterval> | null = null
  private told = ''

  constructor(private readonly host: HostedHost) {}

  private now(): number {
    return this.host.now?.() ?? Date.now()
  }

  private file(id: string): string {
    return join(this.host.dir, `${id}.kdbx`)
  }
  private theirFile(id: string): string {
    return join(this.host.dir, `${id}.new.kdbx`)
  }

  async load(): Promise<void> {
    try {
      const v = JSON.parse(await readFile(join(this.host.dir, 'index.json'), 'utf8')) as { databases?: Record<string, unknown>; offered?: unknown; asked?: unknown }
      if (Array.isArray(v.offered)) this.offered = new Set(v.offered.filter((s): s is string => typeof s === 'string').slice(0, 20))
      if (Number.isFinite(v.asked)) this.askedService = v.asked as number
      for (const [id, k] of Object.entries(v.databases ?? {})) {
        if (!isHostedId(id) || !isKept(k)) continue
        this.kept.set(id, { service: k.service, account: k.account, name: k.name, base: k.base, sha: k.sha, unsent: k.unsent, theirs: k.theirs, readOnly: k.readOnly === true, gone: k.gone === true, older: k.older ?? null })
      }
    } catch {
      // None yet.
    }
  }

  private async put(path: string, data: Uint8Array | string): Promise<void> {
    await mkdir(this.host.dir, { recursive: true, mode: 0o700 })
    // Never half written: a temporary file, then a rename.
    await writeFile(`${path}.tmp`, data, { mode: 0o600 })
    await rename(`${path}.tmp`, path)
  }

  private writing: Promise<void> = Promise.resolve()
  private written = ''
  private keep(): Promise<void> {
    const run = async (): Promise<void> => {
      const index = JSON.stringify({ v: 1, offered: [...this.offered], asked: this.askedService, databases: Object.fromEntries(this.kept) })
      if (index === this.written) return
      await this.put(join(this.host.dir, 'index.json'), index)
      this.written = index
    }
    this.writing = this.writing.then(run, run)
    return this.writing
  }

  offers(service: string): boolean {
    return this.offered.has(service)
  }
  setOffered(service: string, offered: boolean): void {
    if (offered === this.offered.has(service)) return
    if (offered) this.offered.add(service)
    else this.offered.delete(service)
    void this.keep().catch(() => undefined)
    this.told = ''
    this.tell()
  }
  askedAt(): number {
    return this.askedService
  }
  setAsked(at: number): void {
    this.askedService = at
    void this.keep().catch(() => undefined)
  }

  // ---------------------------------------------------------------- what the windows show

  private mine(k: Kept): boolean {
    const a = this.host.account()
    return !!a && a.service === k.service && a.email === k.account
  }

  private statusOf(id: string, k: Kept): HostedStatus {
    if (k.gone) return 'gone'
    if (!this.mine(k)) return 'signed-out'
    if (k.readOnly) return 'read-only'
    return this.refused.has(id) ? 'refused' : this.away.has(id) ? 'offline' : 'saved'
  }

  states(): HostedState[] {
    return [...this.kept].map(([id, k]) => ({ location: hostedLocation(id), name: k.name, account: k.account, status: this.statusOf(id, k), unsent: k.unsent, older: k.older }))
  }

  /** Tells the windows, when something they show changed. */
  tell(): void {
    const states = this.states()
    const now = JSON.stringify(states)
    if (now === this.told) return
    this.told = now
    this.host.changed(states)
  }

  nameOf(location: string): string | null {
    return this.kept.get(hostedIdOf(location))?.name ?? null
  }
  accountOf(location: string): string | null {
    return this.kept.get(hostedIdOf(location))?.account ?? null
  }
  has(location: string): boolean {
    return this.kept.has(hostedIdOf(location))
  }

  /** An account's databases with a copy here. Size and date are the service's to say: none. */
  copies(account: string): HostedListed[] {
    return [...this.kept].filter(([, k]) => k.account === account && !k.gone).map(([id, k]) => ({ location: hostedLocation(id), name: k.name, version: k.base, size: 0, saved: '', device: null }))
  }

  /** The names of those with changes the service hasn't. */
  unsent(): string[] {
    return [...this.kept.values()].filter((k) => k.unsent).map((k) => k.name)
  }

  // ---------------------------------------------------------------- one at a time per database

  private queue<T>(id: string, task: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(id) ?? Promise.resolve()).then(task, task)
    const settled = run.catch(() => undefined)
    this.queues.set(id, settled)
    void settled.then(() => {
      if (this.queues.get(id) === settled) this.queues.delete(id)
      this.tell()
    })
    return run
  }

  /** The copy's bytes, and whether they are those the index knows (see Kept.sha). */
  private async copyOf(id: string, k: Kept): Promise<Uint8Array> {
    const data = new Uint8Array(await readFile(this.file(id)))
    const sha = sha256(data)
    if (sha !== k.sha) {
      k.sha = sha
      k.unsent = true
      await this.keep()
    }
    return data
  }

  private copyVersion(k: Kept): string {
    return k.unsent ? `${k.base}+${k.sha.slice(0, 16)}` : String(k.base)
  }

  private async putCopy(id: string, k: Kept, data: Uint8Array, base: number, unsent: boolean): Promise<void> {
    await this.put(this.file(id), data)
    Object.assign(k, { sha: sha256(data), base, unsent, theirs: null })
    this.given.delete(id)
    await this.keep()
    await rm(this.theirFile(id), { force: true })
  }

  // ---------------------------------------------------------------- with the service

  /** What an error of the service changes; the error, when the caller has to know it. */
  private async failed(id: string, k: Kept, err: unknown): Promise<HostedError> {
    const e = err instanceof HostedError ? err : new HostedError('offline', err instanceof Error ? err.message : String(err))
    if (e.kind === 'offline') {
      this.away.add(id)
      this.quietUntil = this.now() + QUIET
    } else if (e.kind === 'refused') this.refused.add(id)
    else if (e.kind === 'plan') k.readOnly = true
    else if (e.kind === 'gone') k.gone = true
    if (e.kind === 'plan' || e.kind === 'gone') await this.keep()
    return e
  }

  /** Brings the copy and the service together as far as it goes without merging. True: the window has to read again. */
  private async sync(id: string, k: Kept, quick = false): Promise<boolean> {
    if (!this.mine(k)) return false
    const before = `${this.copyVersion(k)}|${k.theirs}`
    try {
      const mine = await this.copyOf(id, k).catch(() => null)
      // Deleted from the disk by hand: read again from the service.
      if (!mine) k.unsent = false
      if (k.theirs !== null && !(mine && (await stat(this.theirFile(id)).catch(() => null)))) k.theirs = null
      if (mine && k.unsent && !k.theirs && !k.readOnly && !k.gone) {
        const version = await this.host.save(id, k.base, mine)
        if (version !== 'conflict') {
          Object.assign(k, { base: version, unsent: false })
          this.reached(id, k)
          await this.keep()
          // The window has these bytes: only their version moved.
          return false
        }
      }
      const r = await this.host.fetch(id, mine ? (k.theirs ?? k.base) : null, quick)
      this.reached(id, k)
      if (r.name) k.name = r.name
      k.readOnly = r.readOnly
      if (r.kind === 'file') await this.take(id, k, r.version, r.data)
      else await this.keep()
    } catch (err) {
      await this.failed(id, k, err)
    }
    return before !== `${this.copyVersion(k)}|${k.theirs}`
  }

  private reached(id: string, k: Kept): void {
    this.away.delete(id)
    this.refused.delete(id)
    this.quietUntil = 0
    k.gone = false
  }

  /** A version of the service's other than the one the copy comes from. */
  private async take(id: string, k: Kept, version: number, data: Uint8Array): Promise<void> {
    const mine = await this.copyOf(id, k).catch(() => null)
    if (!mine) return this.putCopy(id, k, data, version, false)
    const latest = Math.max(k.base, k.theirs ?? 0)
    const same = sha256(data) === k.sha
    // Versions only go up, also when an earlier one is restored: one that goes down lost saves. What was seen here is
    // then kept as changes to send, and the two are merged.
    if (version < latest && !same) k.older = { seen: latest, got: version }
    // The same bytes: a save whose answer was lost had been taken.
    if (same || (!k.unsent && version > k.base)) return this.putCopy(id, k, data, version, false)
    await this.put(this.theirFile(id), data)
    Object.assign(k, { theirs: version, unsent: true })
    await this.keep()
  }

  // ---------------------------------------------------------------- the storage provider's calls (storage.ts)

  /** `have`: the version the window has already; none when it opens the database. */
  read(location: string, have: string | null): Promise<StoredDatabase> {
    const id = hostedIdOf(location)
    return this.queue(id, async () => {
      const k = this.kept.get(id)
      if (!k) return this.first(id)
      const quiet = this.now() < this.quietUntil
      if (!quiet) await this.sync(id, k, true)
      if (have === null) this.given.delete(id)
      const mine = await this.copyOf(id, k).catch(() => null)
      if (!mine) throw new Error(k.gone ? t('hosted.error.gone') : this.mine(k) ? t('hosted.error.noCopy') : t('hosted.error.signIn', { account: k.account }))
      const readOnly = k.readOnly || k.gone
      if (k.theirs !== null) {
        // The window has the copy's changes: what it lacks is the service's version.
        if (have === this.copyVersion(k)) this.given.add(id)
        const theirs = this.given.has(id) ? await readFile(this.theirFile(id)).catch(() => null) : null
        if (theirs) return { data: own(theirs), version: String(k.theirs), readOnly }
        return { data: own(mine), version: this.copyVersion(k), readOnly, newer: true }
      }
      return { data: own(mine), version: this.copyVersion(k), readOnly }
    })
  }

  /** One with no copy here yet. */
  private async first(id: string): Promise<StoredDatabase> {
    const a = this.host.account()
    if (!isHostedId(id)) throw new Error(t('hosted.error.gone'))
    if (!a) throw new Error(t('hosted.error.signInFirst'))
    let r: Fetched
    try {
      r = await this.host.fetch(id, null, false)
    } catch (err) {
      const e = err instanceof HostedError ? err : new HostedError('offline')
      throw new Error(e.kind === 'gone' ? t('hosted.error.gone') : e.kind === 'signed-out' ? t('hosted.error.signInFirst') : t('hosted.error.noCopy'))
    }
    if (r.kind !== 'file') throw new Error(t('hosted.error.noCopy'))
    const k = await this.add(id, a, r.name, r.version, r.data, r.readOnly)
    return { data: own(r.data), version: this.copyVersion(k), readOnly: k.readOnly }
  }

  private async add(id: string, a: { service: string; email: string }, name: string, version: number, data: Uint8Array, readOnly: boolean): Promise<Kept> {
    const k: Kept = { service: a.service, account: a.email, name, base: version, sha: '', unsent: false, theirs: null, readOnly, gone: false, older: null }
    // The file first: an index without its file would say there is a copy.
    await this.putCopy(id, k, data, version, false)
    this.kept.set(id, k)
    await this.keep()
    return k
  }

  /** One just made on the service from these bytes. */
  created(id: string, name: string, version: number, data: Uint8Array): Promise<void> {
    const a = this.host.account()
    if (!a) return Promise.resolve()
    return this.queue(id, async () => void (await this.add(id, a, name, version, data, false)))
  }

  write(location: string, data: Uint8Array, expected: string | null): Promise<WriteResult> {
    const id = hostedIdOf(location)
    return this.queue(id, async () => {
      const k = this.kept.get(id)
      if (!k) throw new Error(t('hosted.error.signInFirst'))
      if (!isKdbx4Argon2(data)) throw new Error(t('hosted.error.weak'))
      if (k.gone) throw new Error(t('hosted.error.goneSave'))
      if (k.readOnly) throw new Error(t('hosted.error.plan'))
      const over = k.theirs !== null && this.given.has(id) ? k.theirs : k.theirs === null && expected === this.copyVersion(k) ? k.base : null
      if (over === null || (k.theirs !== null && expected !== String(k.theirs))) return { conflict: true }
      if (this.mine(k) && this.now() >= this.quietUntil) {
        try {
          const version = await this.host.save(id, over, data)
          if (version === 'conflict') return { conflict: true }
          this.reached(id, k)
          await this.putCopy(id, k, data, version, false)
          return { version: this.copyVersion(k) }
        } catch (err) {
          const e = await this.failed(id, k, err)
          if (e.kind === 'plan') throw new Error(t('hosted.error.plan'))
          if (e.kind === 'gone') throw new Error(t('hosted.error.goneSave'))
          if (e.kind === 'refused') throw e
        }
      }
      // Kept here until the service answers, or this computer is signed in again.
      await this.putCopy(id, k, data, over, true)
      return { version: this.copyVersion(k) }
    })
  }

  watch(location: string, changed: () => void): () => void {
    const id = hostedIdOf(location)
    const set = this.watchers.get(id) ?? new Set()
    set.add(changed)
    this.watchers.set(id, set)
    return () => {
      set.delete(changed)
      if (!set.size) this.watchers.delete(id)
    }
  }

  // ---------------------------------------------------------------- now and then

  start(): void {
    this.timer ??= setInterval(() => void this.check(), CHECK_EVERY)
    void this.check()
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** A window comes to the front. */
  focused(): void {
    if (this.now() - this.asked >= FOCUS_EVERY) void this.check()
  }

  /** Sends what waits, and asks for newer versions of the unlocked ones. Nothing is asked about the others. */
  async check(): Promise<void> {
    this.asked = this.now()
    await Promise.all(
      [...this.kept].map(async ([id, k]) => {
        if (!k.unsent && !this.watchers.has(id)) return
        const again = await this.queue(id, () => (this.kept.get(id) === k ? this.sync(id, k) : Promise.resolve(false))).catch(() => false)
        if (again) for (const changed of this.watchers.get(id) ?? []) changed()
      })
    )
    this.tell()
  }

  /** Renamed on the service from here. */
  async renamed(location: string, name: string): Promise<void> {
    const k = this.kept.get(hostedIdOf(location))
    if (!k) return
    k.name = name
    this.tell()
    await this.keep()
  }

  /** Brings one together with the service now: it was restored, deleted or brought back from here. */
  async refresh(location: string): Promise<void> {
    const id = hostedIdOf(location)
    const k = this.kept.get(id)
    if (!k) return
    const again = await this.queue(id, () => this.sync(id, k))
    if (again) for (const changed of this.watchers.get(id) ?? []) changed()
  }

  async dismissOlder(location: string): Promise<void> {
    const k = this.kept.get(hostedIdOf(location))
    if (!k?.older) return
    k.older = null
    this.tell()
    await this.keep()
  }

  // ---------------------------------------------------------------- copies that go

  /** Deletes the copies `which` names, and answers their locations. */
  async forget(which: (location: string, state: { account: string; service: string; unsent: boolean }) => boolean): Promise<string[]> {
    const gone = [...this.kept].filter(([id, k]) => which(hostedLocation(id), k)).map(([id]) => id)
    await Promise.all(
      gone.map((id) =>
        this.queue(id, async () => {
          this.kept.delete(id)
          for (const set of [this.away, this.refused, this.given]) set.delete(id)
          await this.keep()
          await Promise.all([this.file(id), this.theirFile(id)].map((f) => rm(f, { force: true })))
        })
      )
    )
    this.tell()
    return gone.map(hostedLocation)
  }
}

