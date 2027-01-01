/**
 * What the search panel (CR-020) shows of the unlocked databases: searches as chips, and results
 * without any secret. The main window's page runs this; the panel never sees the databases.
 */
import { t } from '../../../shared/i18n'
import { pathText } from './groupPath'
import { TYPED_VARIANTS, type PanelAction, type PanelChip, type PanelResult, type PanelTotp, type TypedVariant } from '../../../shared/panel'
import { autoTypeEnabled } from './autotype'
import * as K from './database'
import { FieldRefs } from './fieldRefs'
import { hasPasskey } from './passkey'
import * as Q from './search'
import { totpCode, totpRemaining } from './totp'
import { entriesForWindow, type RegexTest } from './windowMatch'

export interface PanelDoc {
  id: string
  db: K.Kdbx
  /** The file's name, shown when several databases are unlocked. */
  name: string
}

/** Results shown at most: the panel is for finding one entry. */
export const MAX_RESULTS = 50

const CONDITION_LABELS: [Q.PredefinedCondition, 'sidebar.expired' | 'sidebar.weak' | 'sidebar.totp' | 'sidebar.ssh' | 'sidebar.passkey' | 'sidebar.share'][] = [
  ['is:expired', 'sidebar.expired'],
  ['is:weak', 'sidebar.weak'],
  ['has:totp', 'sidebar.totp'],
  ['has:ssh', 'sidebar.ssh'],
  ['has:passkey', 'sidebar.passkey'],
  ['has:share', 'sidebar.share']
]

/** Pinned searches, predefined searches and tags of every unlocked database, merged. `hidden`: conditions left out. */
export function panelChips(dbs: K.Kdbx[], hidePredefined: boolean, hidden: readonly string[] = []): { chips: PanelChip[]; tags: PanelChip[] } {
  const chips: PanelChip[] = []
  const pinned = new Set<string>()
  for (const db of dbs)
    for (const p of Q.pinnedSearches(db)) {
      if (pinned.has(p.query)) continue
      pinned.add(p.query)
      chips.push({ kind: 'pinned', label: p.query, query: p.query })
    }
  if (!hidePredefined) {
    const counts = { 'is:expired': 0, 'is:weak': 0, 'has:totp': 0, 'has:ssh': 0, 'has:passkey': 0, 'has:share': 0 }
    for (const db of dbs) {
      const c = Q.conditionCounts(db)
      for (const [k] of CONDITION_LABELS) counts[k] += c[k]
    }
    for (const [condition, label] of CONDITION_LABELS)
      if (counts[condition] && !pinned.has(condition) && !hidden.includes(condition)) chips.push({ kind: 'condition', label: t(label), query: condition, count: counts[condition] })
  }
  const tags = new Map<string, PanelChip>()
  for (const db of dbs)
    for (const { tag, count } of Q.allTags(db)) {
      const key = tag.toLowerCase()
      const known = tags.get(key)
      if (known) known.count = (known.count ?? 0) + count
      else tags.set(key, { kind: 'tag', label: tag, query: Q.tagQuery(tag), count })
    }
  return { chips, tags: [...tags.values()].sort((a, b) => a.label.localeCompare(b.label)) }
}

/** What an entry can do from the panel. */
export function entryActions(e: K.Entry, refs: FieldRefs): PanelAction[] {
  const url = refs.shown(e, 'URL')
  const out: PanelAction[] = []
  if (autoTypeEnabled(e)) out.push('autotype')
  if (K.fieldText(e, 'UserName')) out.push('user')
  if (K.fieldText(e, 'Password')) out.push('password')
  if (refs.totp(e)) out.push('totp')
  if (url) out.push('url')
  if (/^https?:\/\//i.test(url)) out.push('open')
  out.push('edit', 'show')
  return out
}

/** An entry's one-time code at `now` and when it ends (CR-024): what the panel may get, never the secret. */
export async function entryTotpCode(e: K.Entry, refs: FieldRefs, now = Date.now()): Promise<PanelTotp | null> {
  const totp = refs.totp(e)
  if (!totp) return null
  // The end of the current period, to the second, as the code is computed.
  const ends = (Math.floor(now / 1000) + totpRemaining(totp, now)) * 1000
  return { code: await totpCode(totp, now), ends, period: totp.period, steam: totp.steam }
}

function variants(e: K.Entry, refs: FieldRefs): TypedVariant[] {
  if (!autoTypeEnabled(e)) return []
  const has = (f: string): boolean => !!K.fieldText(e, f)
  return TYPED_VARIANTS.filter((v) =>
    v === '{TOTP}' ? !!refs.totp(e) : v === '{USERNAME}{TAB}{PASSWORD}' ? has('UserName') || has('Password') : has(v === '{USERNAME}' ? 'UserName' : v === '{PASSWORD}' ? 'Password' : 'URL')
  )
}

/** Entries whose title holds the query come first, those starting with it before. */
function rank(e: K.Entry, words: string[], refs: FieldRefs): number {
  const title = refs.shown(e, 'Title').toLowerCase()
  if (!words.length) return 2
  if (title.startsWith(words[0])) return 0
  return words.every((w) => title.includes(w)) ? 1 : 2
}

/** Entries of every unlocked database that match, best first. `iconUrl` makes a custom icon's data: URL. */
export function searchAll(docs: PanelDoc[], query: string, options: Q.SearchOptions, iconUrl: (data: ArrayBuffer) => string): { results: PanelResult[]; error: string | null } {
  if (!query.trim()) return { results: [], error: null }
  // A pinned search brings its own options, as in the sidebar.
  const pinned = docs.flatMap((d) => Q.pinnedSearches(d.db)).find((p) => p.query === query.trim())
  const o = { ...(pinned?.options ?? options), groupOnly: false }
  const error = Q.queryError(query, o)
  if (error) return { results: [], error }
  const words = /[:"]/.test(query) ? [] : query.toLowerCase().split(/\s+/).filter(Boolean)
  const found: { doc: (typeof docs)[number]; e: K.Entry; refs: FieldRefs; rank: number; order: number }[] = []
  let order = 0
  for (const doc of docs) {
    const refs = new FieldRefs(doc.db)
    for (const e of Q.searchEntries(doc.db, query, o)) found.push({ doc, e, refs, rank: rank(e, words, refs), order: order++ })
  }
  found.sort((a, b) => a.rank - b.rank || a.order - b.order)
  const several = docs.length > 1
  return { error: null, results: found.slice(0, MAX_RESULTS).map(({ doc, e, refs }) => resultOf(doc, e, refs, several, iconUrl)) }
}

/** What the panel shows of an entry. */
function resultOf(doc: PanelDoc, e: K.Entry, refs: FieldRefs, several: boolean, iconUrl: (data: ArrayBuffer) => string): PanelResult {
  const icon = e.customIcon ? doc.db.meta.customIcons.get(e.customIcon.id) : undefined
  return {
    doc: doc.id,
    id: e.uuid.id,
    title: refs.shown(e, 'Title'),
    user: refs.shown(e, 'UserName'),
    group: e.parentGroup ? pathText(e.parentGroup) : '',
    database: several ? doc.name : '',
    icon: e.icon ?? 0,
    customIcon: icon ? iconUrl(icon.data) : null,
    actions: entryActions(e, refs),
    variants: variants(e, refs),
    passkey: hasPasskey(e)
  }
}

/**
 * Without a query: the entries for the window in front (CR-030), those with a matching window association
 * first, then, if `byTitle`, those whose title or host the window's title holds. The title is not in the results.
 */
export async function windowResults(
  docs: PanelDoc[],
  title: string,
  byTitle: boolean,
  iconUrl: (data: ArrayBuffer) => string,
  test: RegexTest
): Promise<{ results: PanelResult[]; error: null; forWindow: true }> {
  const found = await entriesForWindow(docs, title, byTitle, test)
  const several = docs.length > 1
  const refs = new Map(docs.map((d) => [d, new FieldRefs(d.db)]))
  return { error: null, forWindow: true, results: found.slice(0, MAX_RESULTS).map(({ doc, entry }) => resultOf(doc, entry, refs.get(doc)!, several, iconUrl)) }
}
