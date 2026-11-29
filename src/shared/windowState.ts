export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** The window's size and position when it is neither maximized nor full screen. */
export interface WindowState extends Rect {
  maximized: boolean
}

export const MIN_WINDOW = { width: 760, height: 480 }
export const DEFAULT_WINDOW = { width: 1100, height: 720 }

/** How much of the title bar must be on a screen for the window to be within reach. */
const REACH = 100
/** Windows may stick out this much: Windows gives them invisible borders. */
const SLACK = 10

/** Cleans a state read from disk. Null if there is none or it makes no sense. */
export function sanitizeWindowState(value: unknown): WindowState | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const number = (n: unknown): number => (typeof n === 'number' && Math.abs(n) <= 100_000 ? Math.round(n) : NaN)
  const [x, y, width, height] = [number(v.x), number(v.y), number(v.width), number(v.height)]
  if ([x, y, width, height].some(Number.isNaN) || width <= 0 || height <= 0) return null
  return { x, y, width: Math.max(MIN_WINDOW.width, width), height: Math.max(MIN_WINDOW.height, height), maximized: v.maximized === true }
}

const overlap = (start: number, size: number, start2: number, size2: number): number => Math.min(start + size, start2 + size2) - Math.max(start, start2)

/**
 * Where to put a window saved earlier, given the work areas of the screens there are now (the
 * primary one first). It goes exactly where it was, unless a screen is gone or smaller and the
 * window would be out of reach or too large: then it is centered on the primary screen.
 */
export function placeWindow(saved: Rect, areas: Rect[]): Rect {
  const { x, y, width, height } = saved
  const reachable = areas.some((a) => overlap(x, width, a.x, a.width) >= REACH && y >= a.y - SLACK && y <= a.y + a.height - REACH)
  // A window may span several screens.
  const extent = (start: 'x' | 'y', size: 'width' | 'height'): number => Math.max(...areas.map((a) => a[start] + a[size])) - Math.min(...areas.map((a) => a[start]))
  if (reachable && width <= extent('x', 'width') + 2 * SLACK && height <= extent('y', 'height') + 2 * SLACK) return { x, y, width, height }
  const a = areas[0]
  const w = Math.max(MIN_WINDOW.width, Math.min(width, a.width))
  const h = Math.max(MIN_WINDOW.height, Math.min(height, a.height))
  return { x: a.x + Math.max(0, Math.round((a.width - w) / 2)), y: a.y + Math.max(0, Math.round((a.height - h) / 2)), width: w, height: h }
}
