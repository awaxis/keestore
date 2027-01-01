/**
 * Which predefined searches the sidebar and the search panel show (CR-089): all can be hidden together, and each one
 * alone. Kept on this computer, for all databases, beside what is collapsed in the sidebar.
 */
import type { PredefinedCondition as Condition } from './kdbx/search'

export const SECTIONS_KEY = 'keestore.sidebarSections'

export const CONDITIONS: readonly Condition[] = ['is:expired', 'is:weak', 'has:totp', 'has:ssh', 'has:passkey', 'has:share']

export interface PredefinedChoice {
  /** Hidden all together: the choice made one by one is kept meanwhile. */
  allHidden: boolean
  hidden: Condition[]
}

export function readPredefined(stored: string | null): PredefinedChoice {
  try {
    const v = JSON.parse(stored ?? '{}') as { predefined?: unknown; hidden?: unknown } | null
    const hidden = Array.isArray(v?.hidden) ? v.hidden : []
    return { allHidden: v?.predefined === true, hidden: CONDITIONS.filter((c) => hidden.includes(c)) }
  } catch {
    return { allHidden: false, hidden: [] }
  }
}

/** The ones shown, among those the database can have (a share has fewer). */
export const shownConditions = (choice: PredefinedChoice, among: readonly Condition[] = CONDITIONS): Condition[] =>
  choice.allHidden ? [] : among.filter((c) => !choice.hidden.includes(c))

/** Hides or shows one. Shown while all are hidden: it alone comes back. */
export function toggleCondition(choice: PredefinedChoice, condition: Condition): PredefinedChoice {
  if (choice.allHidden) return { allHidden: false, hidden: CONDITIONS.filter((c) => c !== condition) }
  const hide = !choice.hidden.includes(condition)
  return { allHidden: false, hidden: CONDITIONS.filter((c) => (c === condition ? hide : choice.hidden.includes(c))) }
}

/** Hides all, or shows them again: those of the choice made one by one, or every one when that leaves none. */
export function toggleAll(choice: PredefinedChoice, among: readonly Condition[] = CONDITIONS): PredefinedChoice {
  if (shownConditions(choice, among).length) return { ...choice, allHidden: true }
  const back = { ...choice, allHidden: false }
  return shownConditions(back, among).length ? back : { allHidden: false, hidden: [] }
}
