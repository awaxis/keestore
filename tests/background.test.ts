import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { BACKGROUND_COLORS, backgroundOf, COLOR_NAMES, hasBackground, luminance, MOST, NO_BACKGROUND, opacityOf, PATTERNS, readBackgrounds, rgbOf, sanitizeBackground, shadesOf, TAB_MOST, tabOpacityOf, withBackground, type Background, type CustomColor } from '../src/renderer/src/background'
import { fileMark } from '../src/renderer/src/fileMark'

const waves: Background = { pattern: 'waves', color: 'pink', strength: 80, animate: true, tab: true }

/** Colours from the whole range, black and white too. */
const STEPS = ['00', '33', '66', '99', 'cc', 'ff']
const CUSTOM = STEPS.flatMap((r) => STEPS.flatMap((g) => STEPS.map((b): CustomColor => `#${r}${g}${b}`)))

describe('the Overview page\'s background (CR-097)', () => {
  it('is none for anything damaged or unknown', () => {
    for (const s of [null, '', '{bad', '[]', '3', 'null', `{"${fileMark('r')}":5}`, `{"${fileMark('r')}":{"pattern":"lava"}}`]) expect(backgroundOf(readBackgrounds(s), 'r').pattern).toBe('none')
    expect(sanitizeBackground({ pattern: 'grid', color: 'url(x)', strength: 1e9, animate: 'yes' })).toEqual({ pattern: 'grid', color: 'blue', strength: 100, animate: false, tab: true })
    expect(sanitizeBackground({ pattern: 'grid', strength: NaN }).strength).toBe(NO_BACKGROUND.strength)
  })

  it('is each database\'s own, else none', () => {
    const none = readBackgrounds(null)
    const one = withBackground(none, 'a', waves)
    expect(backgroundOf(one, 'b')).toEqual(NO_BACKGROUND)
    const two = withBackground(one, 'b', { ...waves, pattern: 'grid' })
    expect([backgroundOf(two, 'a').pattern, backgroundOf(two, 'b').pattern, backgroundOf(two, 'c').pattern]).toEqual(['waves', 'grid', 'none'])
    expect(readBackgrounds(JSON.stringify(two))).toEqual(two)
    expect(backgroundOf(withBackground(two, 'a', NO_BACKGROUND), 'a').pattern).toBe('none')
    expect(backgroundOf(two, 'constructor')).toEqual(NO_BACKGROUND)
    // None, chosen: not offered again.
    expect(['a', 'b'].map((p) => hasBackground(withBackground(none, 'a', NO_BACKGROUND), p))).toEqual([true, false])
  })

  it('is kept without the path of the file', () => {
    const b = withBackground(withBackground(readBackgrounds(null), '/home/sam/a.kdbx', waves), '/home/sam/copy/a.kdbx', { ...waves, pattern: 'grid' })
    expect(['/home/sam/a.kdbx', '/home/sam/copy/a.kdbx'].map((p) => backgroundOf(b, p).pattern)).toEqual(['waves', 'grid'])
    expect(JSON.stringify(b)).not.toMatch(/sam|kdbx/)
    expect(backgroundOf(b, null)).toEqual(NO_BACKGROUND)
  })

  it('forgets the oldest databases', () => {
    let b = readBackgrounds(null)
    for (let i = 0; i < 205; i++) b = withBackground(b, `db${i}`, waves)
    expect([Object.keys(b).length, fileMark('db4') in b, fileMark('db204') in b]).toEqual([200, false, true])
  })

  it('always shows, and never covers more than its limit', () => {
    for (const pattern of PATTERNS) {
      const at = (strength: number): number => opacityOf({ ...waves, pattern, strength })
      if (pattern === 'none') expect(at(100)).toBe(0)
      else expect([at(0) > 0.05, at(50) < at(100), at(100)]).toEqual([true, true, expect.closeTo(MOST[pattern], 5)])
    }
  })

  it('colours the tab by its strength, up to its limit; not without a pattern, nor when it is off', () => {
    for (const theme of ['light', 'dark'] as const) {
      expect([0, 50, 100].map((strength) => tabOpacityOf({ ...waves, strength }, theme) / TAB_MOST[theme])).toEqual([0.2, 0.6, 1].map((v) => expect.closeTo(v, 5)))
      expect([tabOpacityOf({ ...waves, pattern: 'none' }, theme), tabOpacityOf({ ...waves, tab: false }, theme)]).toEqual([0, 0])
    }
    // Kept before the choice: on.
    expect([{ pattern: 'grid' }, { pattern: 'grid', tab: false }].map((b) => sanitizeBackground(b).tab)).toEqual([true, false])
  })

  it('takes a colour of the person\'s own (CR-098), else the default', () => {
    expect(sanitizeBackground({ pattern: 'grid', color: '#ffe100' }).color).toBe('#ffe100')
    for (const color of ['#FFE100', '#fff', '#ffe10', '#ffe1000', '#ffe100;', '#gggggg', 7, null]) expect(sanitizeBackground({ pattern: 'grid', color }).color, String(color)).toBe('blue')
  })

  it('keeps the hue of a colour, as light or dark as the six of the theme', () => {
    expect(shadesOf('pink')).toBe(BACKGROUND_COLORS.pink)
    expect(shadesOf('#0a64d6').light).toBe('#0a64d6')
    for (const theme of ['light', 'dark'] as const) {
      const six = COLOR_NAMES.map((c) => luminance(rgbOf(BACKGROUND_COLORS[c][theme])))
      for (const c of CUSTOM) {
        const l = luminance(rgbOf(shadesOf(c)[theme]))
        expect([l > Math.min(...six) - 0.01, l < Math.max(...six) + 0.01], `${theme} ${c} ${shadesOf(c)[theme]}`).toEqual([true, true])
      }
      // Yellow stays yellow, grey stays grey.
      const [r, g, b] = rgbOf(shadesOf('#ffff00')[theme])
      expect([r === g, b]).toEqual([true, 0])
      for (const c of ['#000000', '#ffffff'] as const) expect(new Set(rgbOf(shadesOf(c)[theme])).size).toBe(1)
    }
  })

  it('leaves the text over it readable: 4.5 to 1 at the strongest, in both themes', () => {
    const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
    const values = (name: string): string[] => [...css.matchAll(new RegExp(`^\\s*${name}: (#[0-9a-f]{6});`, 'gm'))].map((m) => m[1])
    const rgb = rgbOf
    const mix = (a: number[], b: number[], k: number): number[] => a.map((v, i) => v * (1 - k) + b[i] * k)
    const contrast = (a: number[], b: number[]): number => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05)
    for (const [i, theme] of (['light', 'dark'] as const).entries()) {
      const [page, text, danger, warning] = ['--bg-alt', '--text', '--danger', '--warning'].map((name) => rgb(values(name)[i]))
      for (const color of [...COLOR_NAMES, ...CUSTOM])
        for (const most of new Set(Object.values(MOST))) {
          const shade = rgb(shadesOf(color)[theme])
          const under = mix(page, shade, most)
          expect(contrast(under, mix(page, text, 0.88)), `${theme} ${color} ${most}`).toBeGreaterThanOrEqual(4.5)
          // A card lets half of it through.
          const card = mix(under, rgb(values('--bg')[i]), 0.5)
          expect(contrast(card, mix(page, text, 0.75)), `card ${theme} ${color} ${most}`).toBeGreaterThanOrEqual(4.5)
          // The unlock page, on a page of another colour: its errors, its missing key file.
          const start = mix(rgb(values('--panel')[i]), shade, most)
          for (const c of [mix(page, text, 0.88), mix(danger, text, 0.65), mix(warning, text, 0.65)]) expect(contrast(start, c), `unlock ${theme} ${color} ${most}`).toBeGreaterThanOrEqual(4.5)
        }
      // A tab's name begins a third down from its top; the colour fades to its foot.
      const [bar, edge, dim] = ['--toolbar', '--toolbar-border', '--text-dim'].map((name) => rgb(values(name)[i]))
      for (const color of [...COLOR_NAMES, ...CUSTOM]) {
        const over = (tab: number[]): number[] => mix(tab, rgb(shadesOf(color)[theme]), TAB_MOST[theme] * (1 - 0.33))
        expect(contrast(over(bar), text), `shown tab ${theme} ${color}`).toBeGreaterThanOrEqual(4.5)
        for (const k of [0.8, 0.65]) expect(contrast(over(mix(edge, bar, k)), mix(dim, text, 0.95)), `tab ${theme} ${color}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})
