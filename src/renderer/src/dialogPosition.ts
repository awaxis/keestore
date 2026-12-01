/** Moving a dialog by its title. */
export interface Offset {
  x: number
  y: number
}

export const HOME: Offset = { x: 0, y: 0 }

/** How much of the title's width always stays in the window. */
const KEEP = 120

/**
 * The closest allowed offset. `home` is where the dialog is when it hasn't been moved, with the
 * height of its title: that stays in the window, so a moved dialog can always be moved back.
 */
export function limitOffset(want: Offset, home: { left: number; top: number; width: number; title: number }, window: { width: number; height: number }): Offset {
  const keep = Math.min(KEEP, home.width)
  // The lower limit wins in a window too small for both.
  const within = (v: number, min: number, max: number): number => Math.round(Math.max(min, Math.min(max, v)))
  return {
    x: within(want.x, keep - home.width - home.left, window.width - keep - home.left),
    y: within(want.y, -home.top, window.height - home.title - home.top)
  }
}
