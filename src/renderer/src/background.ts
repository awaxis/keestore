/**
 * The background of the Overview page (CR-097): one for each database, kept on this computer, by the ID of its root
 * group. A database without one of its own shows the last one chosen.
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

export interface Backgrounds {
  /** The last one chosen, for the databases that have none of their own. */
  last: Background
  /** By root group; the newest last. */
  own: Record<string, Background>
}

const MAX_OWN = 200

export function readBackgrounds(stored: string | null): Backgrounds {
  let raw: Record<string, unknown> = {}
  try {
    const v = JSON.parse(stored ?? '{}') as unknown
    if (v && typeof v === 'object') raw = v as Record<string, unknown>
  } catch {
    /* damaged: none */
  }
  const own = raw.own && typeof raw.own === 'object' && !Array.isArray(raw.own) ? Object.entries(raw.own) : []
  return { last: sanitizeBackground(raw.last), own: Object.fromEntries(own.slice(-MAX_OWN).map(([root, b]) => [root, sanitizeBackground(b)])) }
}

export const backgroundOf = (b: Backgrounds, root: string): Background => (Object.hasOwn(b.own, root) ? b.own[root] : b.last)

export function withBackground(b: Backgrounds, root: string, chosen: Background): Backgrounds {
  const { [root]: _old, ...others } = b.own
  return { last: chosen, own: Object.fromEntries([...Object.entries(others).slice(1 - MAX_OWN), [root, chosen]]) }
}

// ---------------------------------------------------------------- in the window

const KEY = 'keestore.overviewBackgrounds'

/** `preview`: the one being chosen in the dialog, shown at once; null when it is closed. */
export const useBackgrounds = create<{ kept: Backgrounds; preview: Background | null }>(() => ({
  kept: readBackgrounds(typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY)),
  preview: null
}))

export function previewBackground(preview: Background | null): void {
  useBackgrounds.setState({ preview })
}

export function keepBackground(root: string, chosen: Background): void {
  const kept = withBackground(useBackgrounds.getState().kept, root, chosen)
  useBackgrounds.setState({ kept, preview: null })
  try {
    localStorage.setItem(KEY, JSON.stringify(kept))
  } catch {
    /* decoration only */
  }
}

// Chosen in another window: shown here too.
if (typeof window !== 'undefined')
  window.addEventListener?.('storage', (e) => {
    if (e.key === KEY) useBackgrounds.setState({ kept: readBackgrounds(e.newValue) })
  })
