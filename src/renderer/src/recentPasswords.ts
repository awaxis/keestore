/**
 * Passwords generated for the browser extension and not saved yet (CR-050). The extension's request
 * carries no address: the entry only comes later, when the extension saves the login. Until then, the
 * password the site now holds would exist nowhere else.
 *
 * In memory only, as protected values; dropped when the last open database locks or closes.
 */
import * as kdbxweb from 'kdbxweb'
import { create } from 'zustand'

/** At most this many; the oldest go first. */
export const MAX_RECENT = 10
/** How long one is kept. */
export const RECENT_FOR_MS = 24 * 60 * 60 * 1000

export interface RecentPassword {
  id: string
  value: kdbxweb.ProtectedValue
  /** When it was given to the browser (ms). */
  at: number
}

export const useRecent = create<{ list: RecentPassword[] }>(() => ({ list: [] }))

const set = (list: RecentPassword[]): void => useRecent.setState({ list })
const fresh = (list: RecentPassword[], now: number): RecentPassword[] => list.filter((p) => now - p.at < RECENT_FOR_MS)

let timer: ReturnType<typeof setTimeout> | null = null
/** Drops the expired ones when the next one expires. */
function schedule(now: number): void {
  if (timer) clearTimeout(timer)
  timer = null
  const { list } = useRecent.getState()
  if (!list.length) return
  const next = Math.min(...list.map((p) => p.at)) + RECENT_FOR_MS
  timer = setTimeout(() => prune(Date.now()), Math.max(0, next - now))
}

export function prune(now = Date.now()): void {
  const { list } = useRecent.getState()
  const kept = fresh(list, now)
  if (kept.length !== list.length) set(kept)
  schedule(now)
}

/** A password generated for the browser and accepted. */
export function rememberGenerated(password: string, now = Date.now()): void {
  if (!password) return
  const entry = { id: crypto.randomUUID(), value: kdbxweb.ProtectedValue.fromString(password), at: now }
  set([entry, ...fresh(useRecent.getState().list, now)].slice(0, MAX_RECENT))
  schedule(now)
}

/** A login was saved with this password: it is in a database now. */
export function savedPassword(password: string): void {
  const { list } = useRecent.getState()
  const kept = list.filter((p) => p.value.getText() !== password)
  if (kept.length !== list.length) set(kept)
}

export function forgetGenerated(id: string): void {
  set(useRecent.getState().list.filter((p) => p.id !== id))
}

export function clearGenerated(): void {
  if (timer) clearTimeout(timer)
  timer = null
  if (useRecent.getState().list.length) set([])
}
