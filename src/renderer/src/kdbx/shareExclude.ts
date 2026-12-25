/**
 * CR-077: the fields and attachments an entry keeps out of every share, in its custom data (KDBX 4), by name. Other
 * KeePass apps ignore it. The title is always shared.
 */
import * as kdbxweb from 'kdbxweb'
import { SHARE_EXCLUDE_TOTP, type ShareExclude } from '../../../shared/share'
import { isTotpField } from './totp'
import { isUrlField } from './urls'

type Entry = kdbxweb.KdbxEntry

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

/**
 * Leaves out of an entry (a copy in a share) what it keeps out: standard fields are emptied, the URL with the
 * additional URLs, custom fields and attachments removed.
 */
export function applyShareExclude(entry: Entry, x: ShareExclude): void {
  const fields = new Set(x.fields)
  for (const key of [...entry.fields.keys()]) {
    if (key === 'Title') continue
    const out = fields.has(key) || (isTotpField(key) && fields.has(SHARE_EXCLUDE_TOTP)) || (isUrlField(key) && fields.has('URL'))
    if (!out) continue
    if ((EXCLUDABLE_STANDARD as readonly string[]).includes(key)) entry.fields.set(key, key === 'Password' ? kdbxweb.ProtectedValue.fromString('') : '')
    else entry.fields.delete(key)
  }
  for (const name of x.files) entry.binaries.delete(name)
}
