/** The expiration dates offered while editing (CR-095), counted from now. */
export type ExpiryUnit = 'days' | 'weeks' | 'months' | 'years'

/** In menu order; a line between two units. */
export const EXPIRY_CHOICES: readonly (readonly [ExpiryUnit, readonly number[]])[] = [
  ['days', [1, 2, 3]],
  ['weeks', [1, 2, 3]],
  ['months', [1, 2, 3, 6]],
  ['years', [1, 2, 3]]
]

/**
 * The same time of day, that much later, on the calendar: a change to summer time doesn't move the hour. A day the
 * month lacks becomes its last one (31 January + 1 month: 28 or 29 February). To the minute, as the field shows it.
 */
export function expiryIn(unit: ExpiryUnit, n: number, from = new Date()): Date {
  const d = new Date(from)
  d.setSeconds(0, 0)
  if (unit === 'days' || unit === 'weeks') d.setDate(d.getDate() + n * (unit === 'weeks' ? 7 : 1))
  else {
    const day = d.getDate()
    d.setDate(1)
    d.setMonth(d.getMonth() + n * (unit === 'years' ? 12 : 1))
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()))
  }
  return d
}
