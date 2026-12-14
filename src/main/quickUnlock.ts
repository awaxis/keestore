/**
 * What unlocks a database again with a fingerprint, encrypted, in memory only. This decides how
 * long it may serve; what encrypts it is a Sealer.
 */
export interface Sealer<S> {
  seal(secret: Buffer): S
  /** Asks for the finger. Null if the user cancelled, rejects if it was refused. */
  open(sealed: S): Promise<Buffer | null>
  drop(sealed: S): void
}

/** The master key is asked again this long after the last unlock. */
export const VALID_MS = 8 * 60 * 60 * 1000
export const MAX_FAILURES = 3
/** Two hashes and their lengths: a little over 64 bytes. Key files can hold longer keys. */
export const MAX_SECRET = 4096

/** `at`: when the database was unlocked with its master key, to keep the secret again until the same time. */
export type OpenResult = { secret: Buffer; at: number } | { cancelled: true } | { refused: true; left: number }

interface Kept<S> {
  sealed: S
  at: number
  failures: number
  busy: boolean
}

export class QuickUnlock<S> {
  private kept = new Map<string, Kept<S>>()
  private timer: NodeJS.Timeout | null = null

  constructor(
    private sealer: Sealer<S>,
    private now: () => number = Date.now
  ) {}

  /** A database was unlocked at this time. Replaces what was kept for it, with a new key. */
  keep(doc: string, secret: Buffer, unlockedAt = this.now()): void {
    this.forget(doc)
    const at = Math.min(unlockedAt, this.now())
    if (!this.valid(at)) return
    this.kept.set(doc, { sealed: this.sealer.seal(secret), at, failures: 0, busy: false })
    this.plan()
  }

  has(doc: string): boolean {
    this.sweep()
    return this.kept.has(doc)
  }

  async open(doc: string): Promise<OpenResult> {
    this.sweep()
    const k = this.kept.get(doc)
    if (!k) return { refused: true, left: 0 }
    // One prompt at a time.
    if (k.busy) return { cancelled: true }
    k.busy = true
    try {
      const secret = await this.sealer.open(k.sealed)
      if (!secret) return { cancelled: true }
      this.sweep()
      // Dropped while the prompt was shown: the finger comes too late.
      if (this.kept.get(doc) !== k) {
        secret.fill(0)
        return { refused: true, left: 0 }
      }
      // A key serves once: the unlock makes a new one.
      this.forget(doc)
      return { secret, at: k.at }
    } catch (err) {
      console.error('Touch ID:', err)
      if (this.kept.get(doc) !== k) return { refused: true, left: 0 }
      const left = MAX_FAILURES - ++k.failures
      if (left <= 0) this.forget(doc)
      return { refused: true, left }
    } finally {
      k.busy = false
    }
  }

  forget(doc: string): void {
    const k = this.kept.get(doc)
    if (!k) return
    this.kept.delete(doc)
    this.sealer.drop(k.sealed)
    this.plan()
  }

  forgetAll(): void {
    for (const doc of [...this.kept.keys()]) this.forget(doc)
  }

  /** Not if the clock was set back since: how long it has been can't be told. */
  private valid(at: number): boolean {
    const age = this.now() - at
    return age >= 0 && age < VALID_MS
  }

  private sweep(): void {
    for (const [doc, k] of [...this.kept]) if (!this.valid(k.at)) this.forget(doc)
  }

  /** Nothing is kept in memory past its time. */
  private plan(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.kept.size) return
    const first = Math.min(...[...this.kept.values()].map((k) => k.at)) + VALID_MS
    this.timer = setTimeout(
      () => {
        this.sweep()
        this.plan()
      },
      Math.max(1000, first - this.now())
    )
    this.timer.unref?.()
  }
}
