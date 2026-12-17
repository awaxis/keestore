/**
 * Undo and redo of changes to a database (CR-048). Each change gives one step; each open database
 * (each tab) has its own list, in memory only. The steps hold the objects they put back, previous
 * values included: they are dropped when the database locks or closes.
 */
import * as K from './kdbx/database'
import { browserOptions, setBrowserOptions } from './kdbx/browserAccess'

/** What an undo or a redo shows afterwards. */
export type Shown = { kind: 'entry' | 'group'; item: K.Entry | K.Group } | null

export interface Step {
  /** Shown in the menu: "Undo {label}". */
  label: string
  undo: () => Shown
  redo: () => Shown
}

/** At most this many steps per database; the oldest go first. */
export const MAX_STEPS = 100

interface Lists {
  undo: Step[]
  redo: Step[]
}

const lists = new Map<string, Lists>()
const listsOf = (docId: string): Lists => {
  let l = lists.get(docId)
  if (!l) lists.set(docId, (l = { undo: [], redo: [] }))
  return l
}

/** A new change: it can be undone, and what was undone before can no longer be redone. */
export function record(docId: string, step: Step | null): void {
  if (!step) return
  const l = listsOf(docId)
  l.undo.push(step)
  if (l.undo.length > MAX_STEPS) l.undo.shift()
  l.redo = []
}

export function undoStep(docId: string): Shown | undefined {
  const l = listsOf(docId)
  const step = l.undo.pop()
  if (!step) return undefined
  l.redo.push(step)
  return step.undo()
}

export function redoStep(docId: string): Shown | undefined {
  const l = listsOf(docId)
  const step = l.redo.pop()
  if (!step) return undefined
  l.undo.push(step)
  return step.redo()
}

/** The labels of the next undo and redo, or null when there is none. */
export function nextLabels(docId: string | null): { undo: string | null; redo: string | null } {
  const l = docId ? lists.get(docId) : undefined
  return { undo: l?.undo.at(-1)?.label ?? null, redo: l?.redo.at(-1)?.label ?? null }
}

/** Drops a database's steps: locked, closed, or changed elsewhere and merged. Says whether there were any. */
export function forget(docId: string): boolean {
  const l = lists.get(docId)
  lists.delete(docId)
  return !!l && (l.undo.length > 0 || l.redo.length > 0)
}

// ---------------------------------------------------------------- steps

const shown = (item: K.Entry | K.Group): Shown => ({ kind: K.isGroup(item) ? 'group' : 'entry', item })

/** Where items are now, to make a step of their move later with `movedSince`. */
export interface Places {
  at: { item: K.Entry | K.Group; to: K.Placement }[]
  /** The order of the subgroups of every group: reordering groups also moves the recycle bin to the end. */
  orders: Map<K.Group, K.Group[]>
}

export function placesOf(db: K.Kdbx, items: (K.Entry | K.Group)[]): Places {
  const root = db.getDefaultGroup()
  return {
    at: items.map((item) => ({ item, to: K.placementOf(item) })),
    orders: new Map([root, ...root.allGroups()].map((g) => [g, g.groups.slice()]))
  }
}

function putBack(db: K.Kdbx, places: Places): void {
  K.placeAll(db, places.at)
  for (const [g, order] of places.orders) {
    if (g.groups.length === order.length && order.every((x) => g.groups.includes(x))) g.groups.splice(0, g.groups.length, ...order)
  }
}

/** The step putting items back where they were (`placesOf` before the change). Null when nothing moved. */
export function movedSince(db: K.Kdbx, label: string, before: Places): Step | null {
  const after = placesOf(
    db,
    before.at.map((b) => b.item)
  )
  const same = after.at.every((a, i) => a.to.parent === before.at[i].to.parent && a.to.index === before.at[i].to.index)
  if (!after.at.length || same) return null
  const lead = after.at[after.at.length - 1].item
  return {
    label,
    undo: () => (putBack(db, before), shown(lead)),
    redo: () => (putBack(db, after), lead.parentGroup ? shown(lead) : null)
  }
}

/** Runs a change that moves items (move, delete, reorder) and returns the step putting them back. */
export function moving(db: K.Kdbx, label: string, items: (K.Entry | K.Group)[], change: () => void): Step | null {
  const before = placesOf(db, items)
  change()
  return movedSince(db, label, before)
}

/** The step for items just created (add, duplicate, paste): undo moves them to the recycle bin, redo puts them back. */
export function created(db: K.Kdbx, label: string, items: (K.Entry | K.Group)[]): Step | null {
  if (!items.length) return null
  const at = items.map((item) => ({ item, to: K.placementOf(item) }))
  const lead = items[items.length - 1]
  return {
    label,
    undo: () => {
      // One by one: the bin's next position changes with each item put there.
      for (const item of [...items].reverse()) K.placeAll(db, [{ item, to: K.removalPlacement(db, item) }])
      return lead.parentGroup ? shown(lead) : null
    },
    redo: () => (K.placeAll(db, at), shown(lead))
  }
}

/** The step for an entry's values changed (Done, a version restored). Undo and redo are edits: the history keeps every version. */
export function entryEdited(db: K.Kdbx, label: string, entry: K.Entry, before: K.Entry): Step {
  const after = K.entrySnapshot(entry)
  // The custom data stays as it is when values are restored, but for the browser options and sites (CR-070).
  const [browserBefore, browserAfter] = [browserOptions(before), browserOptions(entry)]
  return {
    label,
    undo: () => (K.restoreValues(db, entry, before), setBrowserOptions(entry, browserBefore), shown(entry)),
    redo: () => (K.restoreValues(db, entry, after), setBrowserOptions(entry, browserAfter), shown(entry))
  }
}

/** The step for a group's properties changed. */
export function groupEdited(label: string, group: K.Group, before: K.GroupDraft): Step {
  const after = K.groupDraft(group)
  return {
    label,
    undo: () => (K.applyGroupDraft(group, before), shown(group)),
    redo: () => (K.applyGroupDraft(group, after), shown(group))
  }
}

/** The step for a version deleted from an entry's history: undo puts it back at its place. */
export function versionDeleted(label: string, entry: K.Entry, index: number, version: K.Entry): Step {
  return {
    label,
    undo: () => (entry.history.splice(index, 0, version), shown(entry)),
    redo: () => {
      const i = entry.history.indexOf(version)
      if (i >= 0) entry.history.splice(i, 1)
      return shown(entry)
    }
  }
}

/** Several steps as one: undone in reverse order. */
export function together(label: string, steps: (Step | null)[]): Step | null {
  const list = steps.filter((s): s is Step => !!s)
  if (!list.length) return null
  return {
    label,
    undo: () => list.reduceRight<Shown>((_, s) => s.undo(), null),
    redo: () => list.reduce<Shown>((_, s) => s.redo(), null)
  }
}
