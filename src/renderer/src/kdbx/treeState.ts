/** The expanded groups of the tree, as the file stores them (`IsExpanded` of each group). */
import type * as kdbxweb from 'kdbxweb'

type Kdbx = kdbxweb.Kdbx

/** What is kept of the tree while a database is locked: identifiers only. */
export interface TreeState {
  expanded: Set<string>
  /** Every group at that time: the others, added elsewhere since, take the state of the file. */
  known: Set<string>
}

export const groupIds = (db: Kdbx): Set<string> => new Set([...db.getDefaultGroup().allGroups()].map((g) => g.uuid.id))

export const treeState = (db: Kdbx, expanded: Set<string>): TreeState => ({ expanded, known: groupIds(db) })

/** The groups to show expanded: as `before` had them, or else as the file does, with the root expanded. */
export function expandedGroups(db: Kdbx, before?: TreeState | null): Set<string> {
  const root = db.getDefaultGroup()
  const out = new Set<string>()
  for (const g of root.allGroups()) {
    const id = g.uuid.id
    if (before?.known.has(id) ? before.expanded.has(id) : g === root || g.expanded) out.add(id)
  }
  return out
}

/**
 * Writes the tree as shown into the database, before saving it. Modification dates don't
 * change: this is not an edit, and must not win a merge. The root, shown expanded at
 * opening, and groups without subgroups, which can't be, keep their value.
 */
export function storeExpanded(db: Kdbx, expanded: Set<string>): void {
  const root = db.getDefaultGroup()
  for (const g of root.allGroups()) if (g !== root && g.groups.length) g.expanded = expanded.has(g.uuid.id)
}
