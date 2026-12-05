/**
 * The unsaved changes stripe and auto-save (CR-025): what the stripe says for a tab, and the
 * timers that save after a change or bring a dismissed stripe back. Kept apart from the store,
 * which owns the databases, so the rules can be tested alone.
 */
import type { AutoSave } from '../../shared/api'

/** Saved this long after the last applied change, so quick changes are written once. */
export const AUTO_SAVE_DELAY = 2000
/** A dismissed stripe comes back after this long if the database is still unsaved. */
export const STRIPE_RETURN = 10 * 60 * 1000

/** What the stripe needs to know of a tab. */
export interface UnsavedState {
  view: 'welcome' | 'unlock' | 'main'
  dirty: boolean
  /** The last change came from a merge: the file on disk lacks what is here (8.4). */
  diskLacks: boolean
  /** The last save failed, with this reason. Cleared by a save that succeeds. */
  saveError: string | null
  /** The user closed the stripe; it comes back at the next change or after STRIPE_RETURN. */
  stripeDismissed: boolean
}

export type Stripe = { kind: 'unsaved' } | { kind: 'disk-lacks' } | { kind: 'failed'; error: string }

/** What the stripe shows for a tab, or null when it is hidden. */
export function stripeFor(s: UnsavedState, autoSave: AutoSave): Stripe | null {
  if (s.view !== 'main' || s.stripeDismissed) return null
  if (s.saveError !== null) return { kind: 'failed', error: s.saveError }
  // With auto-save, unsaved changes are about to be written: only a failure is worth showing.
  if (autoSave !== 'off' || !s.dirty) return null
  return s.diskLacks ? { kind: 'disk-lacks' } : { kind: 'unsaved' }
}

/** Whether auto-save should write a tab now. An open draft waits for Done or Cancel. */
export function autoSaveDue(
  s: Pick<UnsavedState, 'view' | 'dirty' | 'saveError'> & { hasDb: boolean; filePath: string | null; draft: boolean },
  autoSave: AutoSave
): boolean {
  return autoSave === 'change' && s.view === 'main' && s.hasDb && s.dirty && !!s.filePath && !s.draft && s.saveError === null
}

/** One restartable timer per tab. */
export class TabTimers {
  private timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly delay: number,
    private readonly fire: (id: string) => void
  ) {}

  /** Starts the tab's timer, or starts it again from now. */
  restart(id: string): void {
    this.cancel(id)
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id)
        this.fire(id)
      }, this.delay)
    )
  }

  cancel(id: string): void {
    const timer = this.timers.get(id)
    if (timer === undefined) return
    clearTimeout(timer)
    this.timers.delete(id)
  }

  pending(id: string): boolean {
    return this.timers.has(id)
  }
}

/**
 * What the toolbar's Save button shows (CR-041). `plain`: as without auto-save. With auto-save:
 * `saved` nothing to save, `saving` a change waits for its delay or is being written, `waiting`
 * an edit in progress holds the save until Done, `failed` the last save failed.
 */
export type SaveButton = 'plain' | 'saved' | 'saving' | 'waiting' | 'failed'

/** "Saving…" stays at least this long, so a fast save does not flicker. */
export const SAVING_MIN_SHOWN = 500

export function saveButtonState(
  s: Pick<UnsavedState, 'view' | 'dirty' | 'saveError'> & { filePath: string | null; draft: boolean; draftChanged: boolean; writing: boolean },
  autoSave: AutoSave
): SaveButton {
  // A database never saved needs Save As, which auto-save never does.
  if (autoSave !== 'change' || s.view !== 'main' || !s.filePath) return 'plain'
  if (s.saveError !== null) return 'failed'
  if (s.writing) return 'saving'
  if (s.draft && (s.draftChanged || s.dirty)) return 'waiting'
  return s.dirty ? 'saving' : 'saved'
}
