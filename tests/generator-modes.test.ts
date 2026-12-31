import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { defaultGeneratorPreset, defaultPassphrase, defaultPattern, sanitizePresets, type GeneratorPreset, type PassphraseOptions } from '../src/shared/api'
import { parseWordList } from '../src/shared/wordLists'
import { generate, generateFromPattern, generatePassphrase } from '../src/renderer/src/kdbx/generator'
import { readPattern } from '../src/renderer/src/kdbx/pattern'

const eff = readFileSync('src/renderer/src/assets/eff-large.txt', 'utf8').trim().split('\n')
const make = (text: string, shuffle = false): string => {
  const g = generateFromPattern({ text, shuffle })
  expect(g.problem, text).toBeUndefined()
  return g.text
}
const sets = (text: string): string[] => {
  const r = readPattern(text)
  if ('problem' in r) throw new Error(JSON.stringify(r.problem))
  return r.sets.map((s) => s.join(''))
}
const problem = (text: string) => generateFromPattern({ text, shuffle: false }).problem

describe('passwords by pattern (CR-094)', () => {
  it('make what the examples of the syntax say', () => {
    expect(make('ddddd')).toMatch(/^\d{5}$/)
    expect(make('\\H\\e\\x\\:\\ HHHHHH')).toMatch(/^Hex: [0-9A-F]{6}$/)
    expect(make('H{10}')).toMatch(/^[0-9A-F]{10}$/)
    expect(make('H\\2\\-HH\\-HH\\-HH\\-HH\\-HH')).toMatch(/^[0-9A-F]2(-[0-9A-F]{2}){5}$/)
    expect(sets('d{4}')).toEqual(sets('dddd'))
    expect(sets('dH{4}a')).toEqual(sets('dHHHHa'))
    expect(sets('Hda{1}dH')).toEqual(sets('HdadH'))
    expect(sets('[dp]')).toEqual(['0123456789,.;:'])
    expect(sets('[d\\m\\@^\\3]{5}')).toEqual(Array(5).fill('012456789m@'))
    expect(sets('[u\\_][u\\_]')).toEqual(Array(2).fill('ABCDEFGHIJKLMNOPQRSTUVWXYZ_'))
  })

  it('know every placeholder, by the size of its set', () => {
    const size = (c: string): number => new Set(sets(c)[0]).size
    expect(Object.fromEntries([...'aAUdhHlLuvVZcCzpbsSx'].map((c) => [c, size(c)]))).toEqual({ a: 36, A: 62, U: 36, d: 10, h: 16, H: 16, l: 26, L: 52, u: 26, v: 5, V: 10, Z: 5, c: 21, C: 42, z: 21, p: 4, b: 8, s: 32, S: 94, x: 94 })
  })

  it('put the characters in another order when asked, and lose none', () => {
    const all = new Set(Array.from({ length: 60 }, () => make('uulldd', true)))
    for (const p of all) expect([...p].sort().join('')).toMatch(/^\d\d[A-Z]{2}[a-z]{2}$/)
    expect([...all].some((p) => !/^[A-Z]{2}[a-z]{2}\d\d$/.test(p))).toBe(true)
  })

  it('say what is wrong, and then make nothing', () => {
    expect(problem('dk')).toEqual({ kind: 'unknown', char: 'k' })
    expect(problem('d-d')).toEqual({ kind: 'unknown', char: '-' })
    expect(problem('d😀')).toEqual({ kind: 'unknown', char: '😀' })
    for (const p of ['[d', '[]', '[d^d]', '[']) expect(problem(p), p).toEqual({ kind: 'set' })
    for (const p of ['{4}', 'd{', 'd{x}', 'd{1000}', 'd{4']) expect(problem(p), p).toEqual({ kind: 'repeat' })
    expect(problem('d{200}d{200}')).toEqual({ kind: 'long' })
    expect(problem('d{256}')).toBeUndefined()
    expect(generateFromPattern({ text: '', shuffle: false })).toEqual({ text: '', bits: 0 })
    expect(make('d\\')).toMatch(/^\d\\$/)
  })

  it('count their bits', () => {
    expect(generateFromPattern({ text: 'H{32}', shuffle: false }).bits).toBe(128)
    expect(generateFromPattern({ text: '\\a\\b', shuffle: false }).bits).toBe(0)
  })
})

describe('passphrases (CR-094)', () => {
  const phrase = (o: Partial<PassphraseOptions> = {}, list = eff) => generatePassphrase({ ...defaultPassphrase, ...o }, list)

  it('take their words from the list: 8, with spaces, unless told otherwise', () => {
    expect(eff).toHaveLength(7772)
    expect(new Set(eff).size).toBe(7772)
    const words = phrase().text.split(' ')
    expect(words).toHaveLength(8)
    expect(words.every((w) => eff.includes(w))).toBe(true)
    expect(phrase({ words: 3, separator: '--' }).text).toMatch(/^[a-z]+--[a-z]+--[a-z]+$/)
    expect(phrase({ separator: '' }).text).toMatch(/^[a-z]+$/)
  })

  it('write each case', () => {
    const list = ['éclair', 'Haus']
    expect(phrase({ wordCase: 'upper' }, list).text).toMatch(/^(ÉCLAIR|HAUS)( (ÉCLAIR|HAUS)){7}$/)
    expect(phrase({ wordCase: 'title' }, list).text).toMatch(/^(Éclair|Haus)( (Éclair|Haus)){7}$/)
    expect(phrase({ wordCase: 'lower' }, list).text).toMatch(/^(éclair|haus)( (éclair|haus)){7}$/)
    for (let i = 0; i < 50; i++) {
      const { text } = phrase({ wordCase: 'mixed', words: 3 })
      expect(text).toMatch(/[a-z]/)
      expect(text).toMatch(/[A-Z]/)
      expect(text.split(' ').every((w) => w === w.toLowerCase() || w === w.toUpperCase())).toBe(true)
    }
  })

  it('count the bits of the words, not of the letters', () => {
    expect(phrase().bits).toBe(103)
    expect(phrase({ words: 4 }).bits).toBe(51)
    expect(phrase({ words: 4, wordCase: 'upper' }).bits).toBe(51)
    expect(phrase({ words: 4, wordCase: 'mixed' }).bits).toBe(55)
    expect(phrase({}, [])).toEqual({ text: '', bits: 0 })
  })
})

describe('the presets of each mode (CR-094)', () => {
  const preset = (patch: Partial<GeneratorPreset>): GeneratorPreset => ({ ...defaultGeneratorPreset, id: 'x', name: 'X', ...patch })
  const clean = (patch: Record<string, unknown>): GeneratorPreset => sanitizePresets([{ ...preset({}), ...patch }])[1]

  it('one from before stays as it was, and makes a password', () => {
    expect(JSON.stringify(clean({}))).toBe(JSON.stringify(preset({})))
    expect(generate(preset({}), []).text).toHaveLength(20)
  })

  it('keep their options, in bounds, and those of the modes not in use', () => {
    const list = 'a'.repeat(32)
    const all = { mode: 'pattern' as const, passphrase: { ...defaultPassphrase, words: 5, list, listName: 'Mots' }, pattern: { text: 'd{4}', shuffle: true } }
    expect(clean(all)).toEqual(preset(all))
    expect(clean({ mode: 'other', passphrase: 3, pattern: 'x' })).toEqual(preset({}))
    expect(clean({ mode: 'passphrase', passphrase: { words: 99, separator: 'x'.repeat(50) + '\n', wordCase: '?', list: '../../etc', listName: 'gone' } }).passphrase).toEqual({ words: 20, separator: 'x'.repeat(10), wordCase: 'lower', list: 'eff-large', listName: '' })
    expect(clean({ pattern: { text: 'd'.repeat(900) } }).pattern).toEqual({ text: 'd'.repeat(500), shuffle: false })
  })

  it('make what their mode says', () => {
    expect(generate(preset({ mode: 'passphrase' }), eff).text.split(' ')).toHaveLength(8)
    expect(generate(preset({ mode: 'pattern' }), []).text).toMatch(/^[A-Za-z0-9]{5}(-[A-Za-z0-9]{5}){3}$/)
    expect(generate(preset({ mode: 'pattern', pattern: defaultPattern }), []).bits).toBe(119)
  })
})

describe('reading a word list (CR-094)', () => {
  it('takes one word a line, after its number if it has one', () => {
    expect(parseWordList('\uFEFF11111\tabacus\r\n11112 abdomen\n# comment\n\n  zoo  \nZoo\ntwo words\n1st\n2024\n')).toEqual(['abacus', 'abdomen', 'zoo', '1st', '2024'])
  })

  it('leaves out a PGP signature', () => {
    expect(parseWordList('-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA1\n\n11111\ta\n11112\tb\n-----BEGIN PGP SIGNATURE-----\nabcdef\n-----END PGP SIGNATURE-----\n')).toEqual(['a', 'b'])
  })
})
