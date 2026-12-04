/**
 * The sidebar's two panes (CR-033): Searches & Tags on top, the group tree below, with a splitter between.
 * The splitter sets the most the top pane may take, as a share of the sidebar's height; the top pane never
 * takes more than its content needs, and each pane keeps a minimum.
 */

/** The top pane's share when nothing was chosen, or after a double-click on the splitter. */
export const DEFAULT_SHARE = 1 / 3

/** Height of one sidebar row: each pane keeps its title and two rows. */
export const ROW = 24

export interface Space {
  /** The sidebar's height, splitter excluded. */
  total: number
  /** Height of each pane's title. */
  title: number
  /** Height the top pane's content needs, title included. */
  content: number
}

const minTop = (s: Space): number => Math.min(s.content, s.title + 2 * ROW)
const minBottom = (s: Space): number => s.title + 2 * ROW

/** The top pane's height for a share. On a short sidebar, the tree keeps its minimum and the top shrinks to its title. */
export function topHeight(share: number, s: Space): number {
  const most = Math.max(Math.min(s.title, s.content), s.total - minBottom(s))
  const wanted = Math.max(minTop(s), Math.min(s.content, share * s.total))
  return Math.round(Math.max(0, Math.min(wanted, most)))
}

/** The share for a top pane dragged to `height`, kept so that both panes keep their minimum. */
export function shareFor(height: number, s: Space): number {
  if (s.total <= 0) return DEFAULT_SHARE
  const top = Math.max(s.title + 2 * ROW, Math.min(height, s.total - minBottom(s)))
  return Math.max(0, Math.min(1, top / s.total))
}
