/** Passwords by pattern, as KeePass writes them (CR-094): https://keepass.info/help/base/pwgenerator.html#pattern */

const LOWER = 'abcdefghijklmnopqrstuvwxyz'
const UPPER = LOWER.toUpperCase()
const DIGITS = '0123456789'
const VOWELS = 'aeiou'
const CONSONANTS = 'bcdfghjklmnpqrstvwxyz'
const SPECIAL = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'
const LATIN1 = Array.from({ length: 0xff - 0xa1 + 1 }, (_, i) => 0xa1 + i)
  .filter((c) => c !== 0xad)
  .map((c) => String.fromCharCode(c))
  .join('')

export const PLACEHOLDERS: Readonly<Record<string, string>> = {
  a: LOWER + DIGITS,
  A: UPPER + LOWER + DIGITS,
  U: UPPER + DIGITS,
  d: DIGITS,
  h: `${DIGITS}abcdef`,
  H: `${DIGITS}ABCDEF`,
  l: LOWER,
  L: UPPER + LOWER,
  u: UPPER,
  v: VOWELS,
  V: VOWELS.toUpperCase() + VOWELS,
  Z: VOWELS.toUpperCase(),
  c: CONSONANTS,
  C: CONSONANTS.toUpperCase() + CONSONANTS,
  z: CONSONANTS.toUpperCase(),
  p: ',.;:',
  b: '()[]{}<>',
  s: SPECIAL,
  S: UPPER + LOWER + DIGITS + SPECIAL,
  x: LATIN1
}

/** The longest password a pattern makes. */
export const PATTERN_MAX_LENGTH = 256

export type PatternProblem =
  /** A character that is no placeholder, and has no \ before it. */
  | { kind: 'unknown'; char: string }
  /** A [ without its ], or a set with nothing left in it. */
  | { kind: 'set' }
  /** A { that isn't {n} after something to repeat. */
  | { kind: 'repeat' }
  | { kind: 'long' }

/** The characters each position is picked from, or why the pattern can't be read. */
export function readPattern(pattern: string): { sets: string[][] } | { problem: PatternProblem } {
  const text = [...pattern]
  const sets: string[][] = []
  let i = 0
  /** One placeholder or fixed character, at `i`. */
  const one = (): string[] | { problem: PatternProblem } => {
    const char = text[i++]
    if (char === '\\') return [text[i++] ?? '\\']
    return Object.hasOwn(PLACEHOLDERS, char) ? [...PLACEHOLDERS[char]] : { problem: { kind: 'unknown', char } }
  }
  while (i < text.length) {
    if (text[i] === '{') {
      const n = /^\{(\d{1,3})\}/.exec(text.slice(i, i + 5).join(''))
      const last = sets.pop()
      if (!n || !last) return { problem: { kind: 'repeat' } }
      for (let k = 0; k < Number(n[1]); k++) sets.push(last)
      i += n[0].length
    } else if (text[i] === '[') {
      i++
      const set = new Set<string>()
      let add = true
      while (text[i] !== ']') {
        if (i >= text.length) return { problem: { kind: 'set' } }
        if (text[i] === '^') {
          add = false
          i++
          continue
        }
        const chars = one()
        if ('problem' in chars) return chars
        for (const c of chars) if (add) set.add(c)
          else set.delete(c)
      }
      i++
      if (!set.size) return { problem: { kind: 'set' } }
      sets.push([...set])
    } else {
      const chars = one()
      if ('problem' in chars) return chars
      sets.push(chars)
    }
    if (sets.length > PATTERN_MAX_LENGTH) return { problem: { kind: 'long' } }
  }
  return { sets }
}
