import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { BACKGROUND_COLORS, backgroundOf, backgroundOfFile, COLOR_NAMES, MOST, NO_BACKGROUND, opacityOf, PATTERNS, readBackgrounds, sanitizeBackground, withBackground, withFile, type Background } from '../src/renderer/src/background'

const waves: Background = { pattern: 'waves', color: 'pink', strength: 80, animate: true }

describe('the Overview page\'s background (CR-097)', () => {
  it('is none for anything damaged or unknown', () => {
    for (const s of [null, '', '{bad', '[]', '3', 'null', '{"last":5,"own":[1]}', '{"last":{"pattern":"lava"}}']) expect(backgroundOf(readBackgrounds(s), 'r').pattern).toBe('none')
    expect(sanitizeBackground({ pattern: 'grid', color: 'url(x)', strength: 1e9, animate: 'yes' })).toEqual({ pattern: 'grid', color: 'blue', strength: 100, animate: false })
    expect(sanitizeBackground({ pattern: 'grid', strength: NaN }).strength).toBe(NO_BACKGROUND.strength)
  })

  it('is each database\'s own, else the last one chosen', () => {
    const none = readBackgrounds(null)
    const one = withBackground(none, 'a', waves)
    expect(backgroundOf(one, 'b')).toEqual(waves)
    const two = withBackground(one, 'b', { ...waves, pattern: 'grid' })
    expect([backgroundOf(two, 'a').pattern, backgroundOf(two, 'b').pattern, backgroundOf(two, 'c').pattern]).toEqual(['waves', 'grid', 'grid'])
    expect(readBackgrounds(JSON.stringify(two))).toEqual(two)
    // None chosen on purpose stays none.
    const off = withBackground(withBackground(two, 'a', NO_BACKGROUND), 'b', waves)
    expect(backgroundOf(off, 'a').pattern).toBe('none')
    expect(backgroundOf(off, 'constructor')).toEqual(waves)
  })

  it('is found by the file of a locked database, whose path is not kept', () => {
    let b = withBackground(withBackground(readBackgrounds(null), 'a', waves), 'b', { ...waves, pattern: 'grid' })
    b = withFile(withFile(b, '/home/sam/a.kdbx', 'a'), '/home/sam/b.kdbx', 'b')
    const at = (path: string): string => backgroundOfFile(b, path).pattern
    expect([at('/home/sam/a.kdbx'), at('/home/sam/b.kdbx'), at('/home/sam/new.kdbx')]).toEqual(['waves', 'grid', 'grid'])
    expect(JSON.stringify(b)).not.toMatch(/sam|kdbx/)
    expect(readBackgrounds(JSON.stringify(b))).toEqual(b)
    expect(withFile(b, '/home/sam/a.kdbx', 'a')).toBe(b)
    expect(readBackgrounds('{"files":{"x":3}}').files).toEqual({})
    for (let i = 0; i < 205; i++) b = withFile(b, `/f${i}`, 'a')
    expect(Object.keys(b.files).length).toBe(200)
  })

  it('forgets the oldest databases', () => {
    let b = readBackgrounds(null)
    for (let i = 0; i < 205; i++) b = withBackground(b, `db${i}`, waves)
    expect([Object.keys(b.own).length, 'db4' in b.own, 'db204' in b.own]).toEqual([200, false, true])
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
          // The unlock page, on a page of another colour: its errors, its missing key file.
          const start = mix(rgb(values('--panel')[i]), rgb(BACKGROUND_COLORS[color][theme]), most)
          for (const c of [mix(page, text, 0.88), mix(danger, text, 0.65), mix(warning, text, 0.65)]) expect(contrast(start, c), `unlock ${theme} ${color} ${most}`).toBeGreaterThanOrEqual(4.5)
        }
    }
  })
})
