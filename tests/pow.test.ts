// The proof-of-work before a sign-in code (CR-074): the worker's own SHA-256 against node:crypto's, its solutions,
// and the difficulties it refuses.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { leadingZeroBits, MAX_BITS, PuzzleFailed, probeHashes, solvePuzzle } from '../src/main/pow'

const sha = (text: string): Buffer => createHash('sha256').update(text).digest()

describe('proof-of-work', () => {
  it('hashes like node:crypto, whatever the length (block boundaries) and characters', async () => {
    const numbers = [0, 7, 99, 12345, 9_999_999, 123_456_789_012]
    // The prefix is challenge + "\n" + email + "\n": lengths around 55, 64, 119 and 128 bytes cross the boundaries.
    for (const [challenge, email] of [
      ['c', 'a@b.c'],
      ['x'.repeat(40), 'y'.repeat(12)],
      ['x'.repeat(47), 'y'.repeat(14)],
      ['x'.repeat(60), 'y'.repeat(57)],
      ['x'.repeat(85), 'ada.lovelace@example.org'],
      ['x'.repeat(85), 'é'.repeat(40) + '@exemple.fr']
    ]) {
      const got = await probeHashes(challenge, email, numbers)
      expect(got).toEqual(numbers.map((n) => sha(`${challenge}\n${email}\n${n}`).toString('hex')))
    }
  })

  it('finds a number whose hash starts with the zero bits asked', async () => {
    for (const email of ['ada@example.org', 'zoé@exemple.fr']) {
      const challenge = 'abc.1766620000.12.sig'
      const n = await solvePuzzle(challenge, email, 12).result
      expect(leadingZeroBits(sha(`${challenge}\n${email}\n${n}`))).toBeGreaterThanOrEqual(12)
    }
  })

  it('refuses a difficulty out of range', async () => {
    await expect(solvePuzzle('c', 'a@b.c', MAX_BITS + 1).result).rejects.toBeInstanceOf(PuzzleFailed)
    await expect(solvePuzzle('c', 'a@b.c', 0).result).rejects.toBeInstanceOf(PuzzleFailed)
  })
})
