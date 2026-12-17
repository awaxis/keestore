/**
 * The browser extension's questions waiting for an answer (CR-069). The same question asked again while it waits (a
 * click on the login form each time) joins it: one answer goes to all. Other questions wait their turn, in order.
 */
import type { BrowserQuestion } from '../../shared/engine'

/** The question shown, and how many others wait behind it. */
export interface ShownQuestion {
  key: number
  question: BrowserQuestion
  more: number
}

interface Group {
  key: number
  same: string
  question: BrowserQuestion
  waiting: ((answer: unknown) => void)[]
}

export class QuestionQueue {
  private groups: Group[] = []
  private nextKey = 1

  /** `changed`: the question to show changed (another, or none). */
  constructor(private readonly changed: () => void) {}

  ask(question: BrowserQuestion): Promise<unknown> {
    return new Promise((resolve) => {
      const same = JSON.stringify(question)
      const group = this.groups.find((g) => g.same === same)
      if (group) group.waiting.push(resolve)
      else this.groups.push({ key: this.nextKey++, same, question, waiting: [resolve] })
      // A question joining the one shown changes nothing to show but its count.
      this.changed()
    })
  }

  get current(): ShownQuestion | null {
    const first = this.groups[0]
    return first ? { key: first.key, question: first.question, more: this.groups.length - 1 } : null
  }

  get size(): number {
    return this.groups.reduce((n, g) => n + g.waiting.length, 0)
  }

  /** Answers the question shown (only that one: an old answer arriving late is ignored). */
  answer(key: number, answer: unknown): boolean {
    const first = this.groups[0]
    if (!first || first.key !== key) return false
    this.groups.shift()
    for (const resolve of first.waiting) resolve(answer)
    this.changed()
    return true
  }

  /** Every question goes unanswered (null): the integration was turned off, or the window is gone. */
  cancelAll(): void {
    const all = this.groups
    this.groups = []
    for (const g of all) for (const resolve of g.waiting) resolve(null)
    if (all.length) this.changed()
  }
}

/** At most one notice per site in `ms` (CR-069: logins given without asking). */
export class NoticeThrottle {
  private readonly last = new Map<string, number>()

  constructor(
    private readonly ms = 60_000,
    private readonly now: () => number = Date.now
  ) {}

  due(site: string): boolean {
    const now = this.now()
    for (const [s, at] of this.last) if (now - at >= this.ms) this.last.delete(s)
    if (this.last.has(site)) return false
    this.last.set(site, now)
    return true
  }
}
