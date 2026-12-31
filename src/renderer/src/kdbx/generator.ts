/** What a generator preset makes (CR-094): characters, a passphrase or a pattern. */
import { defaultPassphrase, defaultPattern, type GeneratorPreset, type PassphraseOptions, type PatternOptions } from '../../../shared/api'
import { generatePassword, passwordEntropy, randomInt, shuffle } from './database'
import { readPattern, type PatternProblem } from './pattern'

export interface Generated {
  /** '' when nothing can be made. */
  text: string
  /** How hard it is to guess for one who knows the preset, in bits: for characters, the meter's estimate. */
  bits: number
  problem?: PatternProblem
}

export function generatePassphrase(o: PassphraseOptions, list: readonly string[]): Generated {
  if (!list.length || o.words < 1) return { text: '', bits: 0 }
  const words = Array.from({ length: o.words }, () => list[randomInt(list.length)].toLowerCase())
  let bits = o.words * Math.log2(list.length)
  if (o.wordCase === 'mixed') {
    // Each word in capitals or not, by chance; both are there as soon as there are two words.
    let upper: boolean[]
    do upper = words.map(() => randomInt(2) === 1)
    while (words.length > 1 && new Set(upper).size < 2)
    bits += Math.log2(words.length > 1 ? 2 ** words.length - 2 : 2)
    return { text: words.map((w, i) => (upper[i] ? w.toUpperCase() : w)).join(o.separator), bits: Math.floor(bits) }
  }
  const shape = { lower: (w: string) => w, upper: (w: string) => w.toUpperCase(), title: (w: string) => w.replace(/^./u, (c) => c.toUpperCase()) }[o.wordCase]
  return { text: words.map(shape).join(o.separator), bits: Math.floor(bits) }
}

export function generateFromPattern(o: PatternOptions): Generated {
  const read = readPattern(o.text)
  if ('problem' in read) return { text: '', bits: 0, problem: read.problem }
  const chars = read.sets.map((s) => s[randomInt(s.length)])
  // The order adds to it, by an amount that depends on the pattern: not counted.
  const bits = Math.floor(read.sets.reduce((sum, s) => sum + Math.log2(s.length), 0))
  return { text: (o.shuffle ? shuffle(chars) : chars).join(''), bits }
}

/** `words`: the preset's word list, for a passphrase. */
export function generate(p: GeneratorPreset, words: readonly string[]): Generated {
  if (p.mode === 'passphrase') return generatePassphrase(p.passphrase ?? defaultPassphrase, words)
  if (p.mode === 'pattern') return generateFromPattern(p.pattern ?? defaultPattern)
  const text = generatePassword(p)
  return { text, bits: passwordEntropy(text) }
}
