/**
 * The toolbar's items (CR-071): which can be put in it, the default toolbar, and how a list read from the settings
 * file is cleaned. Shared by the main process, which keeps the settings, and the window, which draws them.
 */

export const TOOLBAR_ITEMS = [
  'add',
  'add-entry',
  'add-group',
  'edit',
  'delete',
  'save',
  'actions',
  'copy',
  'copy-username',
  'copy-password',
  'copy-url',
  'auto-type',
  'share',
  'search-bar',
  'search',
  'generator',
  'settings',
  'database',
  'lock',
  'spacer',
  'separator'
] as const

export type ToolbarItem = (typeof TOOLBAR_ITEMS)[number]

/** Today's toolbar: the buttons for items, the search bar centred, the buttons for the application. */
export const DEFAULT_TOOLBAR: readonly ToolbarItem[] = ['add', 'delete', 'save', 'actions', 'spacer', 'search-bar', 'spacer', 'generator', 'settings', 'database', 'lock']

/** Items that can be in the toolbar several times. */
export const REPEATABLE: ReadonlySet<ToolbarItem> = new Set(['spacer', 'separator'])

/** More than this is not a toolbar anyone made by hand. */
const MOST = 64

/**
 * The items of a list read from the settings file, in order: names this version doesn't know are left out, so a newer
 * version's file still works here; each item once, but spacers and separators. The default toolbar for anything that isn't a list.
 */
export function sanitizeToolbarItems(v: unknown): ToolbarItem[] {
  if (!Array.isArray(v)) return [...DEFAULT_TOOLBAR]
  const known = new Set<string>(TOOLBAR_ITEMS)
  const seen = new Set<string>()
  const out: ToolbarItem[] = []
  for (const item of v.slice(0, MOST)) {
    if (typeof item !== 'string' || !known.has(item)) continue
    if (!REPEATABLE.has(item as ToolbarItem) && seen.has(item)) continue
    seen.add(item)
    out.push(item as ToolbarItem)
  }
  return out
}

export function sameToolbar(a: readonly ToolbarItem[], b: readonly ToolbarItem[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i])
}
