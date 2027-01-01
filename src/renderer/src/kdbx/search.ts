import { t } from '../../../shared/i18n'
/**
 * Entry search: plain words, field prefixes (`title:bank`, `tag:work`, `"API key":abc`),
 * and options (fields, case, regex, passwords, history, selected group only).
 * Pinned searches are stored in the database, the same way other apps store custom data.
 */
import * as kdbxweb from 'kdbxweb'
import { PINNED_KEY } from './customData'
import { templatesGroup, isMetaField, attachmentData, fieldText, isExpired, isInside, passwordEntropy, recycleBin, StdField, WEAK_BITS, type Entry, type Group, type Kdbx } from './database'
import { FieldRefs, hasReference } from './fieldRefs'
import { hasPasskey } from './passkey'
import { expiredShareEntries, sharedEntries } from './share'
import { readSettings, SETTINGS_NAME } from './ssh'
import { isTotpField } from './totp'
import { isUrlField } from './urls'

export interface SearchFields {
  title: boolean
  username: boolean
  url: boolean
  notes: boolean
  custom: boolean
  tags: boolean
}

export interface SearchOptions {
  fields: SearchFields
  caseSensitive: boolean
  regex: boolean
  /** Also search passwords and other protected fields. */
  protectedFields: boolean
  history: boolean
  /** Only the selected group and its subgroups. */
  groupOnly: boolean
}

export const defaultSearchOptions: SearchOptions = {
  fields: { title: true, username: true, url: true, notes: true, custom: true, tags: true },
  caseSensitive: false,
  regex: false,
  protectedFields: false,
  history: false,
  groupOnly: false
}

/** Keeps only well-formed options, filling the rest with defaults. */
export function normalizeSearchOptions(raw: unknown): SearchOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<SearchOptions>
  const f = (r.fields && typeof r.fields === 'object' ? r.fields : {}) as Partial<SearchFields>
  const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d)
  const d = defaultSearchOptions
  return {
    fields: {
      title: bool(f.title, d.fields.title),
      username: bool(f.username, d.fields.username),
      url: bool(f.url, d.fields.url),
      notes: bool(f.notes, d.fields.notes),
      custom: bool(f.custom, d.fields.custom),
      tags: bool(f.tags, d.fields.tags)
    },
    caseSensitive: bool(r.caseSensitive, d.caseSensitive),
    regex: bool(r.regex, d.regex),
    protectedFields: bool(r.protectedFields, d.protectedFields),
    history: bool(r.history, d.history),
    groupOnly: bool(r.groupOnly, d.groupOnly)
  }
}

export const sameOptions = (a: SearchOptions, b: SearchOptions): boolean => JSON.stringify(normalizeSearchOptions(a)) === JSON.stringify(normalizeSearchOptions(b))

// ---------------------------------------------------------------- query parsing

/** Prefix → standard field. Anything else before a colon may name a custom field. */
const PREFIXES: Record<string, string> = {
  title: StdField.Title,
  user: StdField.UserName,
  username: StdField.UserName,
  url: StdField.URL,
  website: StdField.URL,
  notes: StdField.Notes,
  pass: StdField.Password,
  password: StdField.Password,
  tag: 'tag',
  tags: 'tag'
}

/** Terms about what an entry is, the same in every language. */
const PREDEFINED = ['is:expired', 'is:weak', 'has:totp', 'has:ssh', 'has:passkey', 'has:share'] as const
/** The conditions that are predefined searches, in the sidebar and the search panel. */
export type PredefinedCondition = (typeof PREDEFINED)[number]
export const CONDITIONS = [...PREDEFINED, 'is:expiring', 'has:expired-share'] as const
export type Condition = (typeof CONDITIONS)[number]

/** is:expiring (CR-096): how soon, in milliseconds. */
export const EXPIRES_SOON = 30 * 24 * 60 * 60 * 1000

/** What a condition may need of the database, read once per search and only when asked. */
type ConditionContext = { shared: () => Set<Entry>; expiredShares: () => Set<Entry>; refs: () => FieldRefs }

function contextOf(db: Kdbx): ConditionContext {
  let shared: Set<Entry> | undefined
  let expiredShares: Set<Entry> | undefined
  let refs: FieldRefs | undefined
  return { shared: () => (shared ??= sharedEntries(db)), expiredShares: () => (expiredShares ??= expiredShareEntries(db)), refs: () => (refs ??= new FieldRefs(db)) }
}

const conditionTests: Record<Condition, (e: Entry, c: ConditionContext) => boolean> = {
  'is:expired': (e) => isExpired(e),
  'is:expiring': (e) => !isExpired(e) && isExpired(e, new Date(Date.now() + EXPIRES_SOON)),
  'is:weak': (e) => {
    const password = fieldText(e, StdField.Password)
    return !!password && !hasReference(password) && passwordEntropy(password) < WEAK_BITS
  },
  'has:totp': (e, c) => [...e.fields.keys()].some(isTotpField) && !!c.refs().totp(e),
  'has:ssh': (e) => {
    const data = attachmentData(e, SETTINGS_NAME)
    return !!data && !!readSettings([{ name: SETTINGS_NAME, data }])?.use
  },
  'has:passkey': (e) => hasPasskey(e),
  'has:share': (e, c) => c.shared().has(e),
  'has:expired-share': (e, c) => c.expiredShares().has(e)
}

export interface SearchTerm {
  /** null: any of the checked fields; 'tag': the tags; otherwise a field name. */
  field: string | null
  value: string
  /** Not a text to find. A quoted prefix names a field instead. */
  condition?: Condition
  /** The whole field, as in title:=Gmail. The value can be empty. */
  exact?: true
}

/** Quotes a value for a query when it contains spaces or quotes. */
export const quoteTerm = (v: string): string => (/[\s"]/.test(v) || v === '' ? `"${v.replace(/"/g, '')}"` : v)

/** The query that finds entries with this tag. */
export const tagQuery = (tag: string): string => `tag:${quoteTerm(tag)}`

/**
 * Splits a query into terms. `fieldNames` holds the custom field names of the database
 * (lowercase); a prefix that names neither a standard nor a custom field is plain text,
 * so `https://example.com` is not mistaken for a field. `equals`: a value after `=` is the whole field.
 */
export function parseQuery(query: string, fieldNames: Map<string, string>, allowProtected: boolean, equals = true): SearchTerm[] {
  const terms: SearchTerm[] = []
  let i = 0
  const readPart = (stopAtColon: boolean): { text: string; quoted: boolean } => {
    if (query[i] === '"') {
      const end = query.indexOf('"', i + 1)
      const text = query.slice(i + 1, end < 0 ? query.length : end)
      i = end < 0 ? query.length : end + 1
      return { text, quoted: true }
    }
    const start = i
    while (i < query.length && !/\s/.test(query[i]) && !(stopAtColon && query[i] === ':')) i++
    return { text: query.slice(start, i), quoted: false }
  }
  while (i < query.length) {
    if (/\s/.test(query[i])) {
      i++
      continue
    }
    const start = i
    const head = readPart(true)
    if (query[i] === ':' && head.text) {
      i++
      const exact = equals && query[i] === '='
      if (exact) i++
      const value = readPart(false)
      const name = head.text.toLowerCase()
      const condition = head.quoted || exact ? undefined : CONDITIONS.find((c) => c === `${name}:${value.text.toLowerCase()}`)
      if (condition) {
        terms.push({ field: null, value: value.text, condition })
        continue
      }
      const std = PREFIXES[name]
      const field = std ?? fieldNames.get(name)
      const usable = field !== undefined && (field !== StdField.Password || allowProtected)
      if (usable) {
        if (exact && (value.text || value.quoted)) terms.push({ field, value: value.text, exact })
        else if (value.text) terms.push({ field, value: value.text })
        continue
      }
      // Not a field: the whole token is plain text, up to the next space.
      i = start
      while (i < query.length && !/\s/.test(query[i])) i++
      const raw = query.slice(start, i)
      terms.push({ field: null, value: raw })
      continue
    }
    // A plain word or quoted phrase. A word may run on past a colon handled above.
    while (!head.quoted && i < query.length && !/\s/.test(query[i])) i++
    const text = head.quoted ? head.text : query.slice(start, i)
    if (text) terms.push({ field: null, value: text })
  }
  return terms
}

// ---------------------------------------------------------------- matching

type Matcher = (text: string) => boolean

/** A matcher for one term, or null when the term is an invalid regular expression. */
function matcher(value: string, o: SearchOptions, exact = false): Matcher | null {
  if (o.regex) {
    try {
      const re = new RegExp(value, o.caseSensitive ? 'u' : 'iu')
      return (t) => re.test(t)
    } catch {
      return null
    }
  }
  const needle = o.caseSensitive ? value : value.toLowerCase()
  const norm = (t: string): string => (o.caseSensitive ? t : t.toLowerCase())
  return exact ? (t) => norm(t) === needle : (t) => norm(t).includes(needle)
}

/** Whether a query is usable: false for an invalid regular expression. */
export function queryError(query: string, o: SearchOptions): string | null {
  if (!o.regex) return null
  for (const term of parseQuery(query, new Map(), true, false)) {
    if (term.condition) continue
    try {
      new RegExp(term.value, 'u')
    } catch (err) {
      // The engine's message has details, but starts in English.
      return err instanceof Error ? err.message.replace(/^Invalid regular expression/, t('error.regex')) : t('error.regex')
    }
  }
  return null
}

const std = new Set<string>(Object.values(StdField))

function fieldValue(e: Entry, key: string, allowProtected: boolean): string | null {
  const v = e.fields.get(key)
  if (v === undefined) return null
  if (v instanceof kdbxweb.ProtectedValue) return allowProtected ? v.getText() : null
  return v
}

/** The additional URLs. They are never hidden, even if another app protected them. */
const additionalUrls = (e: Entry): string[] => [...e.fields.keys()].filter(isUrlField).map((key) => fieldText(e, key))

/** The texts a plain term is compared against, following the checked fields. */
function plainTexts(e: Entry, o: SearchOptions): string[] {
  const out: string[] = []
  const add = (key: string): void => {
    const v = fieldValue(e, key, o.protectedFields)
    if (v) out.push(v)
  }
  if (o.fields.title) add(StdField.Title)
  if (o.fields.username) add(StdField.UserName)
  if (o.fields.url) {
    add(StdField.URL)
    out.push(...additionalUrls(e).filter(Boolean))
  }
  if (o.fields.notes) add(StdField.Notes)
  if (o.protectedFields) add(StdField.Password)
  if (o.fields.custom) for (const key of e.fields.keys()) if (!std.has(key) && !isUrlField(key) && !isMetaField(key)) add(key)
  if (o.fields.tags) out.push(...e.tags)
  return out
}

function versionMatches(e: Entry, terms: { term: SearchTerm; test: Matcher }[], o: SearchOptions): boolean {
  let plain: string[] | null = null
  return terms.every(({ term, test }) => {
    if (term.field === null) return (plain ??= plainTexts(e, o)).some(test)
    const empty = !!term.exact && !term.value
    if (term.field === 'tag') return empty ? !e.tags.length : e.tags.some(test)
    // An entry has no URL when the additional ones are empty too.
    if (term.field === StdField.URL && empty && additionalUrls(e).some(Boolean)) return false
    if (term.field === StdField.URL && additionalUrls(e).some(test)) return true
    const v = fieldValue(e, term.field, o.protectedFields)
    if (v === null && empty && std.has(term.field)) return !e.fields.has(term.field)
    return v !== null && test(v)
  })
}

/** Custom field names of the database, lowercase → as written. */
function customFieldNames(entries: Entry[]): Map<string, string> {
  const names = new Map<string, string>()
  for (const e of entries) for (const key of e.fields.keys()) if (!std.has(key) && !isMetaField(key)) names.set(key.toLowerCase(), key)
  return names
}

/**
 * The group's "Include in search" setting, inherited from its parents. A group searched
 * on purpose ("Selected group only", `scope`) is included whatever its setting says.
 */
function searchable(g: Group | undefined, scope?: Group): boolean {
  for (; g && g !== scope; g = g.parentGroup) if (typeof g.enableSearching === 'boolean') return g.enableSearching
  return true
}

/** The entries of the database that a predefined search can find: not the templates. */
function searchableEntries(db: Kdbx): Entry[] {
  const bin = recycleBin(db)
  const templates = templatesGroup(db)
  return [...db.getDefaultGroup().allEntries()].filter((e) => !isInside(e, bin) && !isInside(e, templates) && searchable(e.parentGroup))
}

/** How many entries each condition finds in the whole database: those of the predefined searches, or `among`. */
export function conditionCounts(db: Kdbx): Record<PredefinedCondition, number>
export function conditionCounts<C extends Condition>(db: Kdbx, among: readonly C[]): Record<C, number>
export function conditionCounts(db: Kdbx, among: readonly Condition[] = PREDEFINED): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(among.map((c) => [c, 0]))
  const context = contextOf(db)
  for (const e of searchableEntries(db)) for (const c of among) if (conditionTests[c](e, context)) counts[c]++
  return counts
}

export const expiredCount = (db: Kdbx): number => searchableEntries(db).filter((e) => isExpired(e)).length

export function searchEntries(db: Kdbx, query: string, o: SearchOptions = defaultSearchOptions, group?: Group): Entry[] {
  const bin = recycleBin(db)
  const scope = o.groupOnly && group ? group : db.getDefaultGroup()
  const searchBin = !!bin && (scope === bin || isInside(scope, bin))
  const entries = [...scope.allEntries()].filter((e) => (searchBin || !isInside(e, bin)) && searchable(e.parentGroup, o.groupOnly ? scope : undefined))
  const terms = parseQuery(query, customFieldNames(entries), o.protectedFields, !o.regex)
  if (!terms.length) return []
  const tests: { term: SearchTerm; test: Matcher }[] = []
  const conditions = new Set<Condition>()
  for (const term of terms) {
    if (term.condition) {
      conditions.add(term.condition)
      continue
    }
    // A tag prefix (clicked in the sidebar) means that exact tag; typed words are partial.
    const test = matcher(term.value, o, !!term.exact || (term.field === 'tag' && !o.regex))
    if (!test) return []
    tests.push({ term, test })
  }
  // Templates have no expired or weak password to warn of, unless their group is searched on purpose.
  const templates = conditions.size ? templatesGroup(db) : undefined
  const skipped = templates && !isInside(scope, templates) ? templates : undefined
  const context = contextOf(db)
  return entries.filter(
    (e) =>
      !isInside(e, skipped) &&
      (versionMatches(e, tests, o) || (o.history && e.history.some((h) => versionMatches(h, tests, o)))) &&
      [...conditions].every((c) => conditionTests[c](e, context))
  )
}

/** Every tag in the database (outside the recycle bin and groups left out of searches) with its number of entries. */
export function allTags(db: Kdbx): { tag: string; count: number }[] {
  const bin = recycleBin(db)
  const counts = new Map<string, { tag: string; count: number }>()
  for (const e of db.getDefaultGroup().allEntries()) {
    if (isInside(e, bin) || !searchable(e.parentGroup)) continue
    for (const tag of e.tags) {
      const key = tag.toLowerCase()
      const c = counts.get(key) ?? { tag, count: 0 }
      c.count++
      counts.set(key, c)
    }
  }
  return [...counts.values()].sort((a, b) => a.tag.localeCompare(b.tag))
}

// ---------------------------------------------------------------- pinned searches

export interface PinnedSearch {
  query: string
  options: SearchOptions
  /** Shown instead of the query when set (CR-053). */
  name?: string
}

export function pinnedSearches(db: Kdbx): PinnedSearch[] {
  const raw = db.meta.customData.get(PINNED_KEY)?.value
  if (!raw) return []
  try {
    const list: unknown = JSON.parse(raw)
    if (!Array.isArray(list)) return []
    return list
      .filter((p): p is { query: string; options: unknown; name?: unknown } => !!p && typeof p.query === 'string' && !!p.query.trim())
      .map((p) => {
        const name = typeof p.name === 'string' ? p.name.trim() : ''
        return { query: p.query, options: normalizeSearchOptions(p.options), ...(name ? { name } : {}) }
      })
  } catch {
    return []
  }
}

function storePinned(db: Kdbx, list: PinnedSearch[]): void {
  if (list.length) db.meta.customData.set(PINNED_KEY, { value: JSON.stringify(list), lastModified: new Date() })
  else db.meta.customData.delete(PINNED_KEY)
}

export const isPinned = (db: Kdbx, query: string): boolean => pinnedSearches(db).some((p) => p.query === query)

export function pinSearch(db: Kdbx, query: string, options: SearchOptions): void {
  const q = query.trim()
  if (!q || isPinned(db, q)) return
  storePinned(db, [...pinnedSearches(db), { query: q, options: normalizeSearchOptions(options) }])
}

/** Names a pinned search; an empty name shows the query again (CR-053). */
export function namePinnedSearch(db: Kdbx, query: string, name: string): void {
  const list = pinnedSearches(db)
  const pin = list.find((p) => p.query === query)
  if (!pin) return
  const trimmed = name.trim()
  if (trimmed) pin.name = trimmed
  else delete pin.name
  storePinned(db, list)
}

export function unpinSearch(db: Kdbx, query: string): void {
  storePinned(
    db,
    pinnedSearches(db).filter((p) => p.query !== query)
  )
}

/** Adds a query to the front of a recent list, without duplicates. */
export function addRecent(list: string[], query: string, max = 20): string[] {
  const q = query.trim()
  if (!q) return list
  return [q, ...list.filter((x) => x !== q)].slice(0, max)
}
