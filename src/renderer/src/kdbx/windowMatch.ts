/**
 * Auto-type by window title (CR-030). An entry's window associations are the standard KDBX ones
 * (AutoType/Association): a title pattern, and the sequence to type in that window, if not the entry's.
 *
 * A pattern matches the whole title, whatever the case. `*` stands for any text. A pattern written
 * between `//` and `//` is a regular expression, which only has to be found in the title. Regular
 * expressions run apart, with a time limit: one that takes too long is skipped.
 */
import { t } from '../../../shared/i18n'
import { autoTypeEnabled } from './autotype'
import * as K from './database'
import { FieldRefs } from './fieldRefs'

/** The longest pattern kept. A regular expression longer than this is refused. */
export const MAX_PATTERN = 500

export type WindowAssociation = K.WindowAssociation

/** The body of a regular expression pattern, or null for a wildcard pattern. */
export function regexOf(pattern: string): string | null {
  const p = pattern.trim()
  return p.length > 4 && p.startsWith('//') && p.endsWith('//') ? p.slice(2, -2) : null
}

/** Why a pattern can't be used, or null. An empty one is left out when saved. */
export function patternError(pattern: string): string | null {
  const source = regexOf(pattern)
  if (source === null) return null
  if (source.length > MAX_PATTERN) return t('windows.tooLong', { n: MAX_PATTERN })
  try {
    new RegExp(source, 'i')
    return null
  } catch {
    return t('windows.invalid')
  }
}

/**
 * Whether a wildcard pattern matches the whole title, case ignored. In linear steps for each star,
 * so that no pattern can make it slow.
 */
export function wildcardMatch(pattern: string, title: string): boolean {
  const p = pattern.trim().toLowerCase()
  const s = title.toLowerCase()
  if (!p) return false
  let i = 0
  let j = 0
  let star = -1
  let from = 0
  while (j < s.length) {
    if (i < p.length && p[i] !== '*' && p[i] === s[j]) {
      i++
      j++
    } else if (i < p.length && p[i] === '*') {
      star = i++
      from = j
    } else if (star >= 0) {
      i = star + 1
      j = ++from
    } else return false
  }
  while (p[i] === '*') i++
  return i === p.length
}

/** Runs a regular expression on a title: true or false, or null when it took too long or can't run. */
export type RegexTest = (source: string, title: string) => Promise<boolean | null>

/** Without a time limit: for tests, and where the expressions are known. */
export const directRegexTest: RegexTest = async (source, title) => {
  try {
    return new RegExp(source, 'i').test(title)
  } catch {
    return null
  }
}

/** Whether one association's pattern matches the title. */
async function matches(pattern: string, title: string, test: RegexTest, known: Map<string, boolean | null>): Promise<boolean> {
  const source = regexOf(pattern)
  if (source === null) return wildcardMatch(pattern, title)
  if (source.length > MAX_PATTERN) return false
  if (!known.has(source)) known.set(source, await test(source, title))
  return known.get(source) === true
}

/** The first of the entry's associations that matches the title, or null. */
export async function matchingAssociation(entry: K.Entry, title: string, test: RegexTest, known = new Map<string, boolean | null>()): Promise<WindowAssociation | null> {
  for (const a of K.associations(entry)) if (a.window.trim() && (await matches(a.window, title, test, known))) return a
  return null
}

/** The sequence to type into the window: that of the matching association, or null for the entry's own. */
export async function sequenceForWindow(entry: K.Entry, title: string, test: RegexTest): Promise<string | null> {
  const a = await matchingAssociation(entry, title, test)
  return a?.sequence.trim() ? a.sequence : null
}

/** The host of an http(s) URL, without "www.". */
function hostOf(url: string): string {
  try {
    const u = new URL(url.trim())
    return /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase().replace(/^www\./, '') : ''
  } catch {
    return ''
  }
}

/** Shorter titles would be found in too many windows. */
const MIN_TITLE = 3

/** The optional match (setting): the window's title holds the entry's title, or its URL's host. */
export function titleMatches(entry: K.Entry, title: string, refs?: FieldRefs): boolean {
  const read = (field: string): string => refs?.shown(entry, field) ?? K.fieldText(entry, field)
  const window = title.toLowerCase()
  const own = read('Title').trim().toLowerCase()
  if (own.length >= MIN_TITLE && window.includes(own)) return true
  const host = hostOf(read('URL'))
  return host.includes('.') && window.includes(host)
}

/** Entries that may be typed into a window: auto-type on, not in the recycle bin or the templates, not expired. */
export function typableEntries(db: K.Kdbx, now = new Date()): K.Entry[] {
  const bin = K.recycleBin(db)
  const templates = K.templatesGroup(db)
  return [...db.getDefaultGroup().allEntries()].filter((e) => !K.isInside(e, bin) && !K.isInside(e, templates) && autoTypeEnabled(e) && !K.isExpired(e, now))
}

/**
 * The entries of the databases for a window: those with a matching association first, then, if `byTitle`,
 * those whose title or host the window's title holds.
 */
export async function entriesForWindow<D extends { db: K.Kdbx }>(docs: D[], title: string, byTitle: boolean, test: RegexTest, now = new Date()): Promise<{ doc: D; entry: K.Entry }[]> {
  const known = new Map<string, boolean | null>()
  const associated: { doc: D; entry: K.Entry }[] = []
  const titled: { doc: D; entry: K.Entry }[] = []
  for (const doc of docs) {
    const refs = new FieldRefs(doc.db)
    for (const entry of typableEntries(doc.db, now)) {
      if (await matchingAssociation(entry, title, test, known)) associated.push({ doc, entry })
      else if (byTitle && titleMatches(entry, title, refs)) titled.push({ doc, entry })
    }
  }
  return [...associated, ...titled]
}
