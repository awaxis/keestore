/**
 * Where a drag over a group row drops (CR-038): groups go before the row in its top quarter, after
 * it in its bottom quarter, else into it. Entries only go into a group. The root has no before or
 * after, and nothing goes after the recycle bin, which stays last: there, before it.
 */
import type { Place } from './kdbx/database'

export function dropPlace(y: number, height: number, row: { groups: boolean; root: boolean; bin: boolean }): Place {
  if (!row.groups || row.root || height <= 0) return 'into'
  if (y < height / 4) return 'before'
  if (y > (height * 3) / 4) return row.bin ? 'before' : 'after'
  return 'into'
}
