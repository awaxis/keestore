import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { BACKGROUND_COLORS, backgroundOf, COLOR_NAMES, MOST, NO_BACKGROUND, opacityOf, PATTERNS, readBackgrounds, sanitizeBackground, withBackground, type Background } from '../src/renderer/src/background'
import { fileMark } from '../src/renderer/src/fileMark'

const waves: Background = { pattern: 'waves', color: 'pink', strength: 80, animate: true }

describe('the Overview page\'s background (CR-097)', () => {
  it('is none for anything damaged or unknown', () => {
    for (const s of [null, '', '{bad', '[]', '3', 'null', `{"${fileMark('r')}":5}`, `{"${fileMark('r')}":{"pattern":"lava"}}`]) expect(backgroundOf(readBackgrounds(s), 'r').pattern).toBe('none')
    expect(sanitizeBackground({ pattern: 'grid', color: 'url(x)', strength: 1e9, animate: 'yes' })).toEqual({ pattern: 'grid', color: 'blue', strength: 100, animate: false })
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

  it('leaves the text over it readable: 4.5 to 1 at the strongest, in both themes', () => {
    const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
    const values = (name: string): string[] => [...css.matchAll(new RegExp(`^\\s*${name}: (#[0-9a-f]{6});`, 'gm'))].map((m) => m[1])
    const rgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
    const mix = (a: number[], b: number[], k: number): number[] => a.map((v, i) => v * (1 - k) + b[i] * k)
    const light = (c: number[]): number => c.map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0)
    const contrast = (a: number[], b: number[]): number => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05)
    for (const [i, theme] of (['light', 'dark'] as const).entries()) {
      const [page, text, danger, warning] = ['--bg-alt', '--text', '--danger', '--warning'].map((name) => rgb(values(name)[i]))
      for (const color of COLOR_NAMES)
        for (const most of Object.values(MOST)) {
          const under = mix(page, rgb(BACKGROUND_COLORS[color][theme]), most)
          expect(contrast(under, mix(page, text, 0.88)), `${theme} ${color} ${most}`).toBeGreaterThanOrEqual(4.5)
          // A card lets half of it through.
          const card = mix(under, rgb(values('--bg')[i]), 0.5)
          expect(contrast(card, mix(page, text, 0.75)), `card ${theme} ${color} ${most}`).toBeGreaterThanOrEqual(4.5)
          // The unlock page, on a page of another colour: its errors, its missing key file.
          const start = mix(rgb(values('--panel')[i]), rgb(BACKGROUND_COLORS[color][theme]), most)
          for (const c of [mix(page, text, 0.88), mix(danger, text, 0.65), mix(warning, text, 0.65)]) expect(contrast(start, c), `unlock ${theme} ${color} ${most}`).toBeGreaterThanOrEqual(4.5)
        }
    }
  })
})
