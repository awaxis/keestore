/**
 * Answers the KeePassXC-Browser extension from the main process (CR-057 part 4). The vault engine finds the logins
 * and makes the changes; the main window only shows the questions it asks and does what the answer says: save, drop
 * the undo steps, lock. Logins and passwords never reach the window, except the one it generated itself.
 */
import type { BrowserReply, BrowserRequest, EngineResult } from '../../shared/api'
import type { BrowserQuestion, BrowserStep, EngineRequest } from '../../shared/engine'

const DATABASE_NOT_OPENED = 1
const TIMEOUT_OR_NOT_CONNECTED = 5
const ACTION_CANCELLED_OR_DENIED = 6

/** Generated passwords kept until the extension saves a login with them, as the window keeps them (CR-050). */
export const MAX_GENERATED = 10
export const GENERATED_FOR_MS = 24 * 60 * 60 * 1000

export interface RelayHost {
  /** The databases the main window has unlocked, the one shown first. */
  docs(): { doc: string; name: string; readOnly: boolean }[]
  /** The access answers remembered on this computer. */
  decisions(): Record<string, boolean>
  /** Settings → Return expired logins (CR-060). */
  expired(): boolean
  /** Settings → Allow access to logins without asking (CR-069). */
  autoAllow(): boolean
  /** Logins were given to a site without asking: the user is told. */
  allowed(site: string, logins: number): void
  /** Asks the vault engine as the main process. */
  vault(request: EngineRequest): Promise<EngineResult>
  /** Shows a question in the main window. Null when it can't be answered. `id` names a generated password, too. */
  ask(id: number, question: BrowserQuestion): Promise<unknown>
  /** Remembers access answers on this computer. */
  remember(decided: Record<string, boolean>): Promise<void>
  /** Databases the extension changed: the window saves them and drops their undo steps. */
  changed(docs: string[]): void
  /** Generated passwords the extension saved a login with: the window stops keeping them. */
  saved(ids: string[]): void
  /** The extension asked to lock this database, once it has its reply. */
  lock(doc: string): void
}

/** The name under which the window keeps the password it generated in answer to question `id`. */
export const generatedId = (id: number): string => `browser-${id}`

/** Keeps only a well-formed reply. */
export function sanitizeBrowserReply(reply: unknown): BrowserReply {
  const r = reply as { params?: unknown; error?: unknown } | null
  if (r && typeof r.error === 'number' && Number.isInteger(r.error)) return { error: r.error }
  if (r && r.params && typeof r.params === 'object' && !Array.isArray(r.params)) return { params: r.params as Record<string, unknown> }
  return { error: TIMEOUT_OR_NOT_CONNECTED }
}

export class BrowserRelay {
  private nextQuestion = 1
  /** Generated passwords, by the name the window keeps them under. */
  private readonly generated = new Map<string, { value: string; at: number }>()

  constructor(
    private readonly host: RelayHost,
    private readonly now: () => number = Date.now
  ) {}

  async handle(request: BrowserRequest): Promise<BrowserReply> {
    try {
      return sanitizeBrowserReply(await this.run(request))
    } catch (err) {
      console.error('Browser request failed:', err)
      return { error: ACTION_CANCELLED_OR_DENIED }
    }
  }

  /** The window's page is gone: what it was keeping is gone with it. */
  forget(): void {
    this.generated.clear()
  }

  private async run(request: BrowserRequest): Promise<BrowserReply> {
    const docs = this.host.docs()
    if (!docs.length) return { error: DATABASE_NOT_OPENED }
    let step = await this.step({ action: 'browser', request, docs, decisions: this.host.decisions(), expired: this.host.expired(), autoAllow: this.host.autoAllow() })
    let generateQuestion: number | null = null
    while ('ask' in step) {
      const id = this.nextQuestion++
      if (step.ask.type === 'generate') generateQuestion = id
      const answer = await this.host.ask(id, step.ask)
      step = await this.step({ action: 'browserAnswer', token: step.token, answer: answer ?? null })
    }
    const { reply, effects } = step
    if (effects.generated && generateQuestion !== null) this.keep(generatedId(generateQuestion), effects.generated)
    if (effects.saved !== null) {
      const ids = this.takeSaved(effects.saved)
      if (ids.length) this.host.saved(ids)
    }
    // Remembered on this computer: the database isn't changed.
    if (effects.decided) await this.host.remember(effects.decided)
    if (effects.changed.length) this.host.changed(effects.changed)
    if (effects.allowed) this.host.allowed(effects.allowed.site, effects.allowed.logins)
    // Saves pending changes first, like the idle lock. Lock after replying.
    const lock = effects.lock
    if (lock !== null) setTimeout(() => this.host.lock(lock), 0)
    return reply
  }

  private async step(request: EngineRequest): Promise<BrowserStep> {
    const r = await this.host.vault(request)
    if (!r.ok) throw new Error(r.detail ?? r.error)
    return r.value as BrowserStep
  }

  private fresh(): void {
    const now = this.now()
    for (const [id, p] of this.generated) if (now - p.at >= GENERATED_FOR_MS) this.generated.delete(id)
  }

  private keep(id: string, value: string): void {
    this.fresh()
    this.generated.set(id, { value, at: this.now() })
    // The oldest go first.
    while (this.generated.size > MAX_GENERATED) this.generated.delete(this.generated.keys().next().value!)
  }

  /** The generated passwords a login was saved with: they are in a database now. */
  private takeSaved(password: string): string[] {
    this.fresh()
    const ids = [...this.generated].filter(([, p]) => p.value === password).map(([id]) => id)
    for (const id of ids) this.generated.delete(id)
    return ids
  }
}
