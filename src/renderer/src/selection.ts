/** Selecting several rows of the list or the tree. Pure rules: the store applies them. */

export interface Selection {
  /** In the order of the rows. */
  ids: string[]
  /** The row Up and Down start from. It is one of `ids`, unless there are none. */
  lead: string | null
  /** Where Shift ranges start. */
  anchor: string | null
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
