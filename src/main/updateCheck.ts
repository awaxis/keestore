/** When to check for updates, and what the window is offered (CR-022). No Electron here, so it can be tested. */
import { FIRST_CHECK_DELAY, UpdateError, compareRelease, isDue, noticeFor, readRelease, type Release, type UpdateNotice, type UpdateResult } from '../shared/updates'

/** The part of the settings the check reads and writes. */
export interface UpdateSettings {
  /** Null: the user hasn't answered yet. */
  updateCheck: boolean | null
  updateCheckedAt: number
  updateSkipped: string
}

export interface UpdateDeps {
  /** The running version. */
  version: string
  settings(): UpdateSettings
  /** Stores a change to the check's settings. */
  save(patch: Partial<UpdateSettings>): void
  /** Asks GitHub. Resolves with the answer's bytes, or rejects. */
  fetch(): Promise<Uint8Array>
  /** Tells the window what to show. */
  notify(notice: UpdateNotice): void
  /** Words a failure for the user. */
  describe?: (err: unknown) => string
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}

/** How often the running app looks whether a check is due. */
const TICK = 60 * 60 * 1000

export class UpdateChecker {
  /** The newer release found, if any. */
  private release: Release | null = null
  /** Later: the stripe stays hidden until the next launch. */
  private later = false
  private running: Promise<UpdateResult> | null = null
  private timers: unknown[] = []

  constructor(private readonly deps: UpdateDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  /** What the window shows now. */
  notice(): UpdateNotice {
    const s = this.deps.settings()
    if (s.updateCheck === null) return { kind: 'ask' }
    if (!this.release || this.later) return null
    return noticeFor({ status: 'available', release: this.release }, s.updateSkipped, false)
  }

  private changed(): void {
    this.deps.notify(this.notice())
  }

  /** Starts the automatic check: 30 s after launch, then at most once a day. Only while the setting is on. */
  start(): void {
    const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.timers.push(set(() => void this.automatic(true), FIRST_CHECK_DELAY))
    const tick = (): void => {
      void this.automatic(false)
      this.timers.push(set(tick, TICK))
    }
    this.timers.push(set(tick, FIRST_CHECK_DELAY + TICK))
  }

  stop(): void {
    const clear = this.deps.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout))
    this.timers.forEach(clear)
    this.timers = []
  }

  /** The automatic check. Silent when it fails. `launch`: the first one, done whatever the last check's time. */
  async automatic(launch: boolean): Promise<void> {
    const s = this.deps.settings()
    if (s.updateCheck !== true) return
    if (!launch && !isDue(this.now(), s.updateCheckedAt)) return
    await this.check().catch(() => undefined)
  }

  /** Check for Updates…: asks at once, whatever the setting. Never rejects. */
  async manual(): Promise<UpdateResult> {
    try {
      return await this.check()
    } catch (err) {
      const describe = this.deps.describe ?? ((e: unknown) => (e instanceof UpdateError ? e.code : e instanceof Error ? e.message : String(e)))
      return { status: 'failed', error: describe(err) }
    }
  }

  /** One request at a time: a second caller gets the same answer. */
  private check(): Promise<UpdateResult> {
    this.running ??= (async () => {
      try {
        const release = readRelease(await this.deps.fetch())
        this.deps.save({ updateCheckedAt: this.now() })
        const result = compareRelease(release, this.deps.version)
        const before = this.release
        this.release = result.status === 'available' ? result.release : null
        if (before?.version !== this.release?.version) this.later = false
        this.changed()
        return result
      } finally {
        this.running = null
      }
    })()
    return this.running
  }

  /** The user answered the first-launch question. */
  answer(check: boolean): void {
    this.deps.save({ updateCheck: check })
    this.changed()
    if (check) void this.automatic(true)
  }

  /** Skip This Version: not offered again, but a newer one is. */
  skip(version: string): void {
    this.deps.save({ updateSkipped: version })
    this.changed()
  }

  /** ×: hidden until the next launch. */
  dismiss(): void {
    this.later = true
    this.changed()
  }

  /** The settings changed elsewhere. Turned on: checks if a check is due. */
  settingsChanged(wasOn: boolean): void {
    this.changed()
    if (!wasOn && this.deps.settings().updateCheck === true) void this.automatic(false)
  }
}
