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

/** Connections accepted once the extension had stopped waiting: how long they are kept for it to ask again. */
export const ACCEPTED_FOR_MS = 2 * 60 * 1000

/** An extension that doesn't wait for the user: KeePassHelper (CR-087). Its panel closes, or it gives up. */
export interface WaitingClient {
  id: string
  /** It no longer waits for the reply. */
  gone(): boolean
}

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
  /** Entries the browser was given (CR-096). */
  used(ids: string[]): void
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
  /** The user's answer came once the extension had stopped waiting. It is kept: the user is told to ask again. */
  late(): void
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

  /** Connections the user accepted too late, by client, for one use each. */
  private readonly accepted = new Map<string, { name: string; doc: string; at: number }>()

  constructor(
    private readonly host: RelayHost,
    private readonly now: () => number = Date.now
  ) {}

  async handle(request: BrowserRequest, client?: WaitingClient): Promise<BrowserReply> {
    try {
      return sanitizeBrowserReply(await this.run(request, client))
    } catch (err) {
      console.error('Browser request failed:', err)
      return { error: ACTION_CANCELLED_OR_DENIED }
    }
  }

  /** The window's page is gone: what it was keeping is gone with it. */
  forget(): void {
    this.generated.clear()
    this.accepted.clear()
  }

  private async run(request: BrowserRequest, client?: WaitingClient): Promise<BrowserReply> {
    const docs = this.host.docs()
    if (!docs.length) return { error: DATABASE_NOT_OPENED }
    let step = await this.step({ action: 'browser', request, docs, decisions: this.host.decisions(), expired: this.host.expired(), autoAllow: this.host.autoAllow() })
    let generateQuestion: number | null = null
    while ('ask' in step) {
      const id = this.nextQuestion++
      if (step.ask.type === 'generate') generateQuestion = id
      const answer = client ? await this.askWaiting(id, step.ask, client, docs[0].doc) : await this.host.ask(id, step.ask)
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
    if (effects.used.length) this.host.used(effects.used)
    if (effects.allowed) this.host.allowed(effects.allowed.site, effects.allowed.logins)
    // Saves pending changes first, like the idle lock. Lock after replying.
    const lock = effects.lock
    if (lock !== null) setTimeout(() => this.host.lock(lock), 0)
    return reply
  }

  /**
   * Asks for a client that may stop waiting. A connection accepted too late isn't made: its key is lost with the
   * reply. It is made when the same client asks again, for the same database, without asking the user twice.
   */
  private async askWaiting(id: number, question: BrowserQuestion, client: WaitingClient, doc: string): Promise<unknown> {
    if (question.type !== 'associate') {
      const answer = await this.host.ask(id, question)
      if (question.type === 'access' && client.gone() && (answer as { remember?: unknown } | null)?.remember === true) this.host.late()
      return answer
    }
    const kept = this.accepted.get(client.id)
    this.accepted.delete(client.id)
    if (kept && kept.doc === doc && this.now() - kept.at < ACCEPTED_FOR_MS) return kept.name
    const name = await this.host.ask(id, { ...question, suggested: 'KeePassHelper' })
    if (typeof name !== 'string' || !client.gone()) {
      // Another request of this client may have waited for the same answer, and been too late.
      this.accepted.delete(client.id)
      return name
    }
    this.accepted.set(client.id, { name, doc, at: this.now() })
    this.host.late()
    return null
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
