import type { TypedKey, TypeResult, TypeStep } from '../shared/autotype'

export interface Typist {
  /** Whether macOS lets KeeStore send keys to other applications. */
  trusted(): boolean
  /** Gives way to the application that was in front before KeeStore. */
  leave(): void
  /** The process in front. Null when no application is, as when the screen is locked. */
  front(): number | null
  modifiersHeld(): boolean
  text(character: string): void
  key(key: TypedKey): void
  wait(ms: number): Promise<void>
}

const POLL = 20
/** How long another application has to come to the front, then to be ready for keys. */
const LEAVE = 2000
const SETTLE = 150
/** How long the keys of the shortcut may stay down. */
const RELEASE = 3000
const BETWEEN = 8

/** Types into the application behind KeeStore, and only there: it stops when another comes to the front. */
export class AutoType {
  private running = false

  constructor(
    private readonly t: Typist,
    private readonly self = process.pid
  ) {}

  async run(steps: TypeStep[]): Promise<TypeResult> {
    if (this.running) return 'busy'
    this.running = true
    try {
      return await this.type(steps)
    } finally {
      this.running = false
    }
  }

  private async type(steps: TypeStep[]): Promise<TypeResult> {
    const { t } = this
    if (!t.trusted()) return 'untrusted'
    t.leave()
    const other = (): number | null => {
      const pid = t.front()
      return pid === this.self ? null : pid
    }
    let target = other()
    for (let waited = 0; target === null && waited < LEAVE; waited += POLL) {
      await t.wait(POLL)
      target = other()
    }
    if (target === null) return 'no-app'
    await t.wait(SETTLE)
    for (let waited = 0; t.modifiersHeld(); waited += POLL) {
      if (waited >= RELEASE) return 'modifiers'
      await t.wait(POLL)
    }
    const away = (): boolean => t.front() !== target
    for (const step of steps) {
      if ('delay' in step) {
        for (let left = step.delay; left > 0; left -= 50) {
          if (away()) return 'stopped'
          await t.wait(Math.min(50, left))
        }
      } else if ('key' in step) {
        if (away()) return 'stopped'
        t.key(step.key)
        await t.wait(BETWEEN)
      } else {
        for (const character of step.text) {
          if (away()) return 'stopped'
          t.text(character)
          await t.wait(BETWEEN)
        }
      }
    }
    return 'done'
  }
}
