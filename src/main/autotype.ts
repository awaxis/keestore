import type { TypedKey, TypeResult, TypeStep } from '../shared/autotype'

/** Why typing can't start. */
export type Refusal = 'untrusted' | 'blocked' | 'wayland' | 'characters'

export interface Typist {
  /** Why KeeStore can't type at all. */
  refusal?(): Refusal | null
  /** Gives way to the application that was in front before KeeStore. */
  leave(): void
  /** What is in front: a process on macOS, a window elsewhere. Null when it is no application, or KeeStore. */
  front(): number | null
  modifiersHeld(): boolean
  /** Keys held by the user change what is typed. */
  disturbed?: boolean
  /** Before the first key, with the application in front. Returns why it can't be typed into. */
  begin?(target: number, steps: TypeStep[]): Promise<Refusal | null>
  /** Undoes `begin`, whatever happened since. */
  end?(): Promise<void>
  /** The run is over. */
  close?(): void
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

  /** `open` gives what types, for one run. */
  async run(open: () => Typist, steps: TypeStep[]): Promise<TypeResult> {
    if (this.running) return 'busy'
    this.running = true
    let t: Typist | null = null
    try {
      t = open()
      return await this.type(t, steps)
    } finally {
      this.running = false
      t?.close?.()
    }
  }

  private async type(t: Typist, steps: TypeStep[]): Promise<TypeResult> {
    const refusal = t.refusal?.()
    if (refusal) return refusal
    t.leave()
    let target = t.front()
    for (let waited = 0; target === null && waited < LEAVE; waited += POLL) {
      await t.wait(POLL)
      target = t.front()
    }
    if (target === null) return 'no-app'
    await t.wait(SETTLE)
    for (let waited = 0; t.modifiersHeld(); waited += POLL) {
      if (waited >= RELEASE) return 'modifiers'
      await t.wait(POLL)
    }
    if (t.front() !== target) return 'stopped'
    try {
      return (await t.begin?.(target, steps)) ?? (await this.send(t, steps, target))
    } finally {
      await t.end?.()
    }
  }

  private async send(t: Typist, steps: TypeStep[], target: number): Promise<TypeResult> {
    /** Why typing must not go on. */
    const stop = (): TypeResult | null => (t.front() !== target ? 'stopped' : t.disturbed && t.modifiersHeld() ? 'pressed' : null)
    let why: TypeResult | null
    for (const step of steps) {
      if ('delay' in step) {
        for (let left = step.delay; left > 0; left -= 50) {
          if (t.front() !== target) return 'stopped'
          await t.wait(Math.min(50, left))
        }
      } else if ('key' in step) {
        if ((why = stop())) return why
        t.key(step.key)
        await t.wait(BETWEEN)
      } else {
        for (const character of step.text) {
          if ((why = stop())) return why
          t.text(character)
          await t.wait(BETWEEN)
        }
      }
    }
    return 'done'
  }
}
