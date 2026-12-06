/**
 * Names of custom fields (BUG-017): the name a new field gets, and the names suggested while renaming one.
 */
import * as K from './database'
import { isPasskeyField } from './passkey'
import { isTotpField } from './totp'
import { isUrlField } from './urls'

/** The base name, or the base followed by the first free number: "Field", "Field 2", "Field 3"… */
export function nextFieldName(base: string, taken: Iterable<string>): string {
  const used = new Set(taken)
  if (!used.has(base)) return base
  for (let n = 2; ; n++) if (!used.has(`${base} ${n}`)) return `${base} ${n}`
}

/** Fields the app keeps for its own use: never suggested as a name. */
const internal = (key: string): boolean => isUrlField(key) || isTotpField(key) || isPasskeyField(key) || K.isMetaField(key)

/** Names of the custom fields used in the database, the most used first, then in alphabetical order. */
export function fieldNamesInUse(db: K.Kdbx): string[] {
  const counts = new Map<string, number>()
  for (const entry of db.getDefaultGroup().allEntries()) {
    for (const f of K.customFields(entry)) if (!internal(f.key)) counts.set(f.key, (counts.get(f.key) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k)
}

/** Why a name can't be used for a field of this entry, or null when it can. */
export function fieldNameProblem(name: string, others: string[]): 'empty' | 'standard' | 'taken' | null {
  const key = name.trim()
  if (!key) return 'empty'
  if ((Object.values(K.StdField) as string[]).includes(key)) return 'standard'
  if (others.includes(key)) return 'taken'
  return null
}
