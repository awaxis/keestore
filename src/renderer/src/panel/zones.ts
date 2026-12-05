/**
 * The search panel's zones, from top to bottom, and how the keyboard moves through them (CR-037).
 * No interface code, so it can be tested on its own.
 */

export const ZONES = ['field', 'searches', 'tags', 'results', 'actions'] as const
export type Zone = (typeof ZONES)[number]

/** The zones that are a row of items: ← → move in them, Enter and Space run the current one. */
export type RowZone = 'searches' | 'tags' | 'actions'
export const isRowZone = (z: Zone): z is RowZone => z === 'searches' || z === 'tags' || z === 'actions'

/** The next zone that is shown, after or before this one, wrapping around. The field is always there. */
export function nextZone(current: Zone, shown: ReadonlySet<Zone>, back: boolean): Zone {
  const order = ZONES.filter((z) => z === 'field' || shown.has(z))
  const at = Math.max(0, order.indexOf(current))
  return order[(at + (back ? order.length - 1 : 1)) % order.length]
}

/** The item ← → Home End lead to in a row of `length` items, or null for another key. No wrap-around. */
export function stepInRow(index: number, length: number, key: string): number | null {
  if (length <= 0) return null
  const last = length - 1
  const at = Math.min(Math.max(0, index), last)
  if (key === 'ArrowLeft') return Math.max(0, at - 1)
  if (key === 'ArrowRight') return Math.min(last, at + 1)
  if (key === 'Home') return 0
  if (key === 'End') return last
  return null
}

/**
 * A key that types a character: outside the field, it goes back to the field. ⌥ on macOS and AltGr
 * (Ctrl+Alt) on Windows and Linux type characters too; ⌘ and Ctrl alone are shortcuts.
 */
export const typesCharacter = (k: { key: string; meta: boolean; ctrl: boolean; alt: boolean }): boolean => [...k.key].length === 1 && k.key !== ' ' && !k.meta && (!k.ctrl || k.alt)
