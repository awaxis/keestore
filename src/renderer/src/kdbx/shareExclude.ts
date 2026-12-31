/**
 * CR-077: the fields and attachments an entry keeps out of every share, in its custom data (KDBX 4), by name. Other
 * KeePass apps ignore it. The title is always shared.
 *
 * CR-080: a group can keep field names out too (never attachments), in its own custom data under the same key. An
 * entry's exclusions are its own plus those of every group above it, root included; group rules win: nothing below
 * brings a field back, not even the Share dialog.
 */
import * as kdbxweb from 'kdbxweb'
import { SHARE_EXCLUDE_TOTP, type ShareExclude } from '../../../shared/share'
import { isTotpField } from './totp'
import { isUrlField } from './urls'

type Entry = kdbxweb.KdbxEntry
type Group = kdbxweb.KdbxGroup

export const SHARE_EXCLUDE = 'KeeStore_ShareExclude'

/** Standard fields that can be excluded: the title can't. */
export const EXCLUDABLE_STANDARD = ['UserName', 'Password', 'URL', 'Notes'] as const

const NONE: ShareExclude = { fields: [], files: [] }

const names = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 1024))] : [])

/** What an entry keeps out of shares; nothing when its custom data has none or can't be read. */
export function shareExcludeOf(entry: Entry): ShareExclude {
  const raw = entry.customData?.get(SHARE_EXCLUDE)?.value
  if (!raw) return NONE
  try {
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object') return NONE
    return { fields: names((v as ShareExclude).fields), files: names((v as ShareExclude).files) }
  } catch {
    return NONE
  }
}

/** CR-080: the field names a group keeps out of shares (attachments are only an entry's). */
export function groupShareExcludeOf(group: Group): string[] {
  const raw = group.customData?.get(SHARE_EXCLUDE)?.value
  if (!raw) return []
  try {
    const v: unknown = JSON.parse(raw)
    return v && typeof v === 'object' ? names((v as ShareExclude).fields).filter((n) => n !== 'Title') : []
  } catch {
    return []
  }
}

/** CR-080: sets the field names a group keeps out of shares; none removes the data. */
export function setGroupShareExclude(group: Group, fields: readonly string[]): void {
  const kept = names([...fields]).filter((n) => n !== 'Title')
  const value = kept.length ? JSON.stringify({ fields: kept, files: [] }) : null
  if ((group.customData?.get(SHARE_EXCLUDE)?.value ?? null) === value) return
  const data = new Map(group.customData ?? [])
  if (value) data.set(SHARE_EXCLUDE, { value, lastModified: new Date() })
  else data.delete(SHARE_EXCLUDE)
  group.customData = data.size ? data : undefined
}

/** CR-080: a field kept out by a group above, and the nearest group that keeps it out. */
export interface InheritedExclude {
  name: string
  group: string
}

/**
 * CR-080: what the groups above an item (an entry, or a group: from its parent up) keep out, nearest group first.
 * `replaced`: a group whose own rules are read as these instead (a group share changed in the Share dialog).
 */
export function inheritedExclude(item: Entry | Group, replaced?: { group: Group; fields: readonly string[] }): InheritedExclude[] {
  const out: InheritedExclude[] = []
  const seen = new Set<string>()
  for (let g = item.parentGroup; g; g = g.parentGroup) {
    for (const name of replaced?.group === g ? replaced.fields.filter((n) => n !== 'Title') : groupShareExcludeOf(g)) {
      if (seen.has(name)) continue
      seen.add(name)
      out.push({ name, group: g.name ?? '' })
    }
  }
  return out
}

/** CR-080: what a share leaves out of an entry: its own (or the Share dialog's, for one entry) plus what it inherits. */
export function effectiveExclude(own: ShareExclude, inherited: readonly InheritedExclude[]): ShareExclude {
  return { fields: [...new Set([...own.fields, ...inherited.map((i) => i.name)])], files: own.files }
}

/** The names of an entry that an exclusion can refer to: a deleted field or attachment loses its exclusion. */
function present(entry: Entry): { fields: Set<string>; files: Set<string> } {
  const fields = new Set<string>()
  for (const key of entry.fields.keys()) {
    if (key === 'Title') continue
    if (isTotpField(key)) fields.add(SHARE_EXCLUDE_TOTP)
    else if (!isUrlField(key)) fields.add(key)
  }
  for (const s of EXCLUDABLE_STANDARD) fields.add(s)
  return { fields, files: new Set(entry.binaries.keys()) }
}

/** Only the names the entry has, without repeats. */
export function prunedExclude(entry: Entry, x: ShareExclude): ShareExclude {
  const p = present(entry)
  return { fields: names(x.fields).filter((f) => p.fields.has(f)), files: names(x.files).filter((f) => p.files.has(f)) }
}

/** Sets what an entry keeps out of shares (after its fields and attachments are set): none removes the data. */
export function setShareExclude(entry: Entry, x: ShareExclude): void {
  const kept = prunedExclude(entry, x)
  const value = kept.fields.length || kept.files.length ? JSON.stringify(kept) : null
  if ((entry.customData?.get(SHARE_EXCLUDE)?.value ?? null) === value) return
  const data = new Map(entry.customData ?? [])
  if (value) data.set(SHARE_EXCLUDE, { value, lastModified: new Date() })
  else data.delete(SHARE_EXCLUDE)
  entry.customData = data.size ? data : undefined
}

/** Whether the exclusions keep a field out: the one-time password's fields go together, and the URLs too. */
export const isFieldExcluded = (key: string, fields: readonly string[]): boolean =>
  fields.includes(key) || (isTotpField(key) && fields.includes(SHARE_EXCLUDE_TOTP)) || (isUrlField(key) && fields.includes('URL'))

/**
 * Leaves out of an entry (a copy in a share) what it keeps out: standard fields are emptied, the URL with the
 * additional URLs, custom fields and attachments removed.
 */
export function applyShareExclude(entry: Entry, x: ShareExclude): void {
  for (const key of [...entry.fields.keys()]) {
    if (key === 'Title') continue
    if (!isFieldExcluded(key, x.fields)) continue
    if ((EXCLUDABLE_STANDARD as readonly string[]).includes(key)) entry.fields.set(key, key === 'Password' ? kdbxweb.ProtectedValue.fromString('') : '')
    else entry.fields.delete(key)
  }
  for (const name of x.files) entry.binaries.delete(name)
}
