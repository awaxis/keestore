/** The path of a group shown in the inspector (CR-027). */
import type * as kdbxweb from 'kdbxweb'

/**
 * The groups from the root's child down to `group`. The root is left out, as it stands for the database,
 * unless `group` is the root itself.
 */
export function groupPath(group: kdbxweb.KdbxGroup): kdbxweb.KdbxGroup[] {
  const path: kdbxweb.KdbxGroup[] = []
  for (let g: kdbxweb.KdbxGroup | undefined = group; g?.parentGroup; g = g.parentGroup) path.unshift(g)
  return path.length ? path : [group]
}

/** A path too long for its place keeps the first item and the last two, with `null` for those left out. */
export function collapsePath<T>(items: T[]): (T | null)[] {
  return items.length > 3 ? [items[0], null, ...items.slice(-2)] : items
}

/** Between the groups of a path. U+203A is in the system fonts of macOS, Windows and Linux. */
export const PATH_SEPARATOR = ' \u203A '

/** The names of a group's path, joined. */
export function pathText(group: kdbxweb.KdbxGroup): string {
  return groupPath(group)
    .map((g) => g.name ?? '')
    .join(PATH_SEPARATOR)
}
