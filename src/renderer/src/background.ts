/**
 * The background of the Overview page and of the unlock page (CR-097): one for each database file, kept on this
 * computer. Not by an ID of the database: copies of a file share it. A file without one of its own shows none.
 */
import { create } from 'zustand'
import { fileMark } from './fileMark'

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

/** One of the person's own (CR-098): #rrggbb, as picked. */
export type CustomColor = `#${string}`

const isCustom = (c: unknown): c is CustomColor => typeof c === 'string' && /^#[0-9a-f]{6}$/.test(c)

/** How light a colour looks, 0 to 1 (WCAG relative luminance). */
export function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export const rgbOf = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))

/** The darkest and the lightest of the six, by theme: text over them is readable, and they show on the page. */
const rangeOf = (theme: 'light' | 'dark'): [number, number] => {
  const all = Object.values(BACKGROUND_COLORS).map((c) => luminance(rgbOf(c[theme])))
  return [Math.min(...all), Math.max(...all)]
}
const RANGES = { light: rangeOf('light'), dark: rangeOf('dark') }

/** The colour with its hue and saturation, as light or as dark as the range allows. */
function within(hex: CustomColor, [least, most]: [number, number]): string {
  const rgb = rgbOf(hex)
  const now = luminance(rgb)
  if (now >= least && now <= most) return hex
  const [max, min] = [Math.max(...rgb), Math.min(...rgb)]
  const middle = (max + min) / 2
  const room = Math.min(middle, 255 - middle)
  // Each channel, from -1 to 1 around the middle: what stays the same when only the lightness (HSL) changes.
  const parts = rgb.map((v) => (room ? (v - middle) / room : 0))
  const at = (l: number): number[] => parts.map((p) => Math.round(l + p * Math.min(l, 255 - l)))
  const target = now < least ? least : most
  let [low, high] = [0, 255]
  for (let i = 0; i < 16; i++) {
    const l = (low + high) / 2
    if (luminance(at(l)) < target) low = l
    else high = l
  }
  return `#${at(now < least ? high : low).map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/** A colour as each theme shows it. */
export const shadesOf = (c: BackgroundColor | CustomColor): { light: string; dark: string } =>
  isCustom(c) ? { light: within(c, RANGES.light), dark: within(c, RANGES.dark) } : BACKGROUND_COLORS[c as BackgroundColor]

export interface Background {
  pattern: Pattern
  color: BackgroundColor | CustomColor
  /** 0 to 100: a share of what the pattern allows. */
  strength: number
  animate: boolean
  /** Its colour on the database's tab too. */
  tab: boolean
}

export const NO_BACKGROUND: Background = { pattern: 'none', color: 'blue', strength: 50, animate: false, tab: true }

/** How much of the page the colour may cover at full strength: the text over it stays readable (tests/background.test.ts). */
export const MOST: Record<Exclude<Pattern, 'none'>, number> = { gradient: 0.34, waves: 0.34, bubbles: 0.3, triangles: 0.32, grid: 0.34 }

/** The share of its limit a strength gives: never invisible. */
const shareOf = (b: Background): number => 0.2 + (0.8 * b.strength) / 100

/** The opacity of a pattern at a strength: never invisible, never over its limit. */
export const opacityOf = (b: Background): number => (b.pattern === 'none' ? 0 : MOST[b.pattern] * shareOf(b))

/** The same for the colour at the top of the database's tab, where it covers the most of its name. */
export const TAB_MOST = { light: 0.85, dark: 0.75 }

/** The opacity of the colour at the top of the database's tab. */
export const tabOpacityOf = (b: Background, theme: 'light' | 'dark'): number => (b.pattern === 'none' || !b.tab ? 0 : TAB_MOST[theme] * shareOf(b))

/** A well-formed background: anything unknown gives its default, and an unknown pattern none at all. */
export function sanitizeBackground(raw: unknown): Background {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const { strength } = r
  return {
    pattern: PATTERNS.find((p) => p === r.pattern) ?? 'none',
    color: isCustom(r.color) ? r.color : (COLOR_NAMES.find((c) => c === r.color) ?? NO_BACKGROUND.color),
    strength: typeof strength === 'number' && Number.isFinite(strength) ? Math.max(0, Math.min(100, Math.round(strength))) : NO_BACKGROUND.strength,
    animate: r.animate === true,
    // Kept before the choice existed: on.
    tab: r.tab !== false
  }
}

/** By `fileMark`; the one chosen last at the end. */
export type Backgrounds = Record<string, Background>

const MOST_KEPT = 200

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

/** Chosen for this file, even if it is none. */
export const hasBackground = (b: Backgrounds, path: string): boolean => fileMark(path) in b

export function withBackground(b: Backgrounds, path: string, chosen: Background): Backgrounds {
  const { [fileMark(path)]: _old, ...others } = b
  return Object.fromEntries([...Object.entries(others).slice(1 - MOST_KEPT), [fileMark(path), chosen]])
}

// ---------------------------------------------------------------- in the window

const KEY = 'keestore.backgrounds'
const HINT_KEY = 'keestore.backgroundHint'

/**
 * `preview`: the one being chosen in the dialog, shown at once; null when it is closed.
 * `hint`: a database without a background of its own offers to choose one, until the person dismisses it, for all.
 */
export const useBackgrounds = create<{ kept: Backgrounds; preview: Background | null; hint: boolean }>(() => ({
  kept: readBackgrounds(typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY)),
  preview: null,
  hint: typeof localStorage === 'undefined' || localStorage.getItem(HINT_KEY) !== 'off'
}))

export function dismissHint(): void {
  useBackgrounds.setState({ hint: false })
  try {
    localStorage.setItem(HINT_KEY, 'off')
  } catch {
    /* decoration only */
  }
}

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
    if (e.key === HINT_KEY) useBackgrounds.setState({ hint: e.newValue !== 'off' })
  })
