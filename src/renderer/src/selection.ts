/** Selecting several rows of the list or the tree. Pure rules: the store applies them. */

export interface Selection {
  /** In the order of the rows. */
  ids: string[]
  /** The row Up and Down start from. It is one of `ids`, unless there are none. */
  lead: string | null
  /** Where Shift ranges start. */
  anchor: string | null
}

/** What the buttons act on: the items the inspector shows. */
export interface Inspected {
  kind: 'group' | 'entry'
  /** Several only for a multiple selection. */
  ids: string[]
}

/**
 * The items the inspector shows: the selected entry or entries when the list has the focus, else the selected group,
 * also when no entry is selected in the list. Outside a search: there, without an entry, nothing is shown.
 */
export function inspected(s: { focus: 'group' | 'entry'; multi: { kind: 'group' | 'entry'; ids: string[] } | null; selectedEntryId: string | null; selectedGroupId: string | null; search: string; overview?: boolean }): Inspected | null {
  // The Overview page shows no selection: nothing to act on.
  if (s.overview) return null
  if (s.multi && (s.multi.kind === s.focus || s.multi.kind === 'group')) return { kind: s.multi.kind, ids: s.multi.ids }
  if (s.focus === 'entry' && s.selectedEntryId) return { kind: 'entry', ids: [s.selectedEntryId] }
  return s.selectedGroupId && !s.search ? { kind: 'group', ids: [s.selectedGroupId] } : null
}

export interface Rows {
  /** The rows shown, from top to bottom. */
  all: string[]
  /** Whether a row can be part of a multiple selection. */
  allowed: (id: string) => boolean
}

const build = (rows: Rows, ids: Set<string>, lead: string | null, anchor: string | null): Selection => {
  const list = rows.all.filter((id) => ids.has(id) && rows.allowed(id))
  // A row that can't be selected with others: the nearest selected one leads instead.
  const at = rows.all.indexOf(lead ?? '')
  const distance = (id: string): number => Math.abs(rows.all.indexOf(id) - at)
  const nearest = list.length ? list.reduce((a, b) => (distance(b) < distance(a) ? b : a)) : null
  return { ids: list, lead: lead && list.includes(lead) ? lead : nearest, anchor }
}

/** Cmd+click or Ctrl+click: adds or removes a row. */
export function toggle(s: Selection, id: string, rows: Rows): Selection {
  const ids = new Set(s.ids)
  if (!rows.allowed(id)) return s
  if (!ids.delete(id)) ids.add(id)
  const out = build(rows, ids, id, id)
  return ids.has(id) ? out : { ...out, anchor: out.lead }
}

/** Shift+click: the rows from the anchor to this one. */
export function extendTo(s: Selection, id: string, rows: Rows): Selection {
  const to = rows.all.indexOf(id)
  if (to < 0) return s
  const anchor = [s.anchor, s.lead, id].find((x) => x && rows.all.includes(x))!
  const from = rows.all.indexOf(anchor)
  return build(rows, new Set(rows.all.slice(Math.min(from, to), Math.max(from, to) + 1)), id, anchor)
}

/** Shift+Up and Shift+Down. */
export function extendBy(s: Selection, step: 1 | -1, rows: Rows): Selection {
  let i = rows.all.indexOf(s.lead ?? '')
  do i += step
  while (i >= 0 && i < rows.all.length && !rows.allowed(rows.all[i]))
  return rows.all[i] === undefined ? s : extendTo(s, rows.all[i], rows)
}

export function selectAll(rows: Rows): Selection {
  const ids = rows.all.filter(rows.allowed)
  return { ids, lead: ids.at(-1) ?? null, anchor: ids[0] ?? null }
}

/** Without the rows that are no longer shown. The same object when nothing changes. */
export function prune(s: Selection, rows: Rows): Selection {
  const shown = new Set(rows.all)
  if (s.ids.every((id) => shown.has(id) && rows.allowed(id))) return s
  const ids = s.ids.filter((id) => shown.has(id) && rows.allowed(id))
  const keep = (id: string | null): string | null => (id && ids.includes(id) ? id : (ids.at(-1) ?? null))
  return { ids, lead: keep(s.lead), anchor: keep(s.anchor) }
}

/** A row's place in the list's content, from its top: what a selection rectangle is measured against. */
export interface RowSpan {
  id: string
  top: number
  bottom: number
}

/** The rows a rectangle from `a` to `b` touches (CR-062). Rows span the list's width: only heights count. */
export function rowsHit(rows: RowSpan[], a: number, b: number): string[] {
  const lo = Math.min(a, b)
  const hi = Math.max(a, b)
  return rows.filter((r) => r.bottom > lo && r.top < hi).map((r) => r.id)
}

/**
 * A selection rectangle (CR-062): the rows it touches, alone; with Cmd or Ctrl, toggled in the selection it started
 * from; with Shift, added to it. `down`: whether it is drawn downwards; the row at its moving end leads.
 */
export function byRectangle(base: Selection, hit: string[], mode: 'replace' | 'toggle' | 'add', down: boolean, rows: Rows): Selection {
  const touched = new Set(hit)
  const ordered = rows.all.filter((id) => touched.has(id) && rows.allowed(id))
  const ids = mode === 'replace' ? new Set<string>() : new Set(base.ids)
  for (const id of ordered) if (mode !== 'toggle' || !ids.delete(id)) ids.add(id)
  const lead = (down ? ordered.at(-1) : ordered[0]) ?? base.lead
  const start = (down ? ordered[0] : ordered.at(-1)) ?? null
  return build(rows, ids, mode === 'replace' ? (ordered.length ? lead : null) : lead, mode === 'replace' ? start : (base.anchor ?? start))
}
