/**
 * The background of the Overview page and of the unlock page (CR-097): one for each database file, kept on this
 * computer. Not by an ID of the database: copies of a file share it. A file without one of its own shows none.
 */
import { create } from 'zustand'

export const PATTERNS = ['none', 'gradient', 'waves', 'bubbles', 'triangles', 'grid'] as const
export type Pattern = (typeof PATTERNS)[number]

/** By theme: a dark page needs a lighter colour. */
export const BACKGROUND_COLORS = {
  blue: { light: '#0a64d6', dark: '#3d8bff' },
  green: { light: '#23853f', dark: '#3fb765' },
  orange: { light: '#c26a00', dark: '#e0923a' },
  pink: { light: '#c2417c', dark: '#e0669b' },
  purple: { light: '#8250c8', dark: '#a67ce8' },
  grey: { light: '#5f6b76', dark: '#93a0ac' }
} as const
export type BackgroundColor = keyof typeof BACKGROUND_COLORS
export const COLOR_NAMES = Object.keys(BACKGROUND_COLORS) as BackgroundColor[]

export interface Background {
  pattern: Pattern
  color: BackgroundColor
  /** 0 to 100: a share of what the pattern allows. */
  strength: number
  animate: boolean
}

export const NO_BACKGROUND: Background = { pattern: 'none', color: 'blue', strength: 50, animate: false }

/** How much of the page the colour may cover at full strength: the text over it stays readable (tests/background.test.ts). */
export const MOST: Record<Exclude<Pattern, 'none'>, number> = { gradient: 0.34, waves: 0.34, bubbles: 0.3, triangles: 0.32, grid: 0.34 }

/** The opacity of a pattern at a strength: never invisible, never over its limit. */
export const opacityOf = (b: Background): number => (b.pattern === 'none' ? 0 : MOST[b.pattern] * (0.2 + (0.8 * b.strength) / 100))

/** A well-formed background: anything unknown gives its default, and an unknown pattern none at all. */
export function sanitizeBackground(raw: unknown): Background {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const { strength } = r
  return {
    pattern: PATTERNS.find((p) => p === r.pattern) ?? 'none',
    color: COLOR_NAMES.find((c) => c === r.color) ?? NO_BACKGROUND.color,
    strength: typeof strength === 'number' && Number.isFinite(strength) ? Math.max(0, Math.min(100, Math.round(strength))) : NO_BACKGROUND.strength,
    animate: r.animate === true
  }
}

/** By `fileMark`; the one chosen last at the end. */
export type Backgrounds = Record<string, Background>

const MOST_KEPT = 200

/** Stands for a file without naming it: clearing the recent files must leave no path here. */
export function fileMark(path: string): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57]
  for (let i = 0; i < path.length; i++) {
    a = Math.imul(a ^ path.charCodeAt(i), 2654435761)
    b = Math.imul(b ^ path.charCodeAt(i), 1597334677)
  }
  const hex = (n: number): string => (n >>> 0).toString(16).padStart(8, '0')
  // The letter keeps the keys in the order they were added: those that look like numbers come first.
  return `f${hex(a)}${hex(b)}`
}

export function readBackgrounds(stored: string | null): Backgrounds {
  try {
    const v = JSON.parse(stored ?? '{}') as unknown
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    return Object.fromEntries(Object.entries(v).slice(-MOST_KEPT).map(([mark, b]) => [mark, sanitizeBackground(b)]))
  } catch {
    return {}
  }
}

export const backgroundOf = (b: Backgrounds, path: string | null): Background => (path ? b[fileMark(path)] : undefined) ?? NO_BACKGROUND

export function withBackground(b: Backgrounds, path: string, chosen: Background): Backgrounds {
  const { [fileMark(path)]: _old, ...others } = b
  return Object.fromEntries([...Object.entries(others).slice(1 - MOST_KEPT), [fileMark(path), chosen]])
}

// ---------------------------------------------------------------- in the window

const KEY = 'keestore.backgrounds'

/** `preview`: the one being chosen in the dialog, shown at once; null when it is closed. */
export const useBackgrounds = create<{ kept: Backgrounds; preview: Background | null }>(() => ({
  kept: readBackgrounds(typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY)),
  preview: null
}))

export function previewBackground(preview: Background | null): void {
  useBackgrounds.setState({ preview })
}

export function keepBackground(path: string, chosen: Background): void {
  const kept = withBackground(useBackgrounds.getState().kept, path, chosen)
  useBackgrounds.setState({ kept, preview: null })
  try {
    localStorage.setItem(KEY, JSON.stringify(kept))
  } catch {
    /* decoration only */
  }
}

/** Save As: the new file looks the same, until another one is chosen for it. */
export function copyBackground(from: string | null, to: string): void {
  const { kept } = useBackgrounds.getState()
  const chosen = backgroundOf(kept, from)
  if (chosen !== backgroundOf(kept, to)) keepBackground(to, chosen)
}

// Chosen in another window: shown here too.
if (typeof window !== 'undefined')
  window.addEventListener?.('storage', (e) => {
    if (e.key === KEY) useBackgrounds.setState({ kept: readBackgrounds(e.newValue) })
  })
