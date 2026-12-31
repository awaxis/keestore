import { describe, expect, it } from 'vitest'
import { EXPIRY_CHOICES, expiryIn } from '../src/renderer/src/kdbx/expiry'

const at = (y: number, m: number, d: number, h = 14, min = 5): Date => new Date(y, m - 1, d, h, min, 33, 250)
const exact = (y: number, m: number, d: number, h = 14, min = 5): Date => new Date(y, m - 1, d, h, min)

describe('expiration choices (CR-095)', () => {
  it('count from now, to the minute', () => {
    const now = at(2026, 12, 31)
    expect(expiryIn('days', 1, now)).toEqual(exact(2027, 1, 1))
    expect(expiryIn('weeks', 3, now)).toEqual(exact(2027, 1, 21))
    expect(expiryIn('months', 6, now)).toEqual(exact(2027, 6, 30))
    expect(expiryIn('years', 2, now)).toEqual(exact(2028, 12, 31))
    expect(now).toEqual(at(2026, 12, 31))
  })

  it('stay in the month when it is shorter', () => {
    expect(expiryIn('months', 1, at(2027, 1, 31))).toEqual(exact(2027, 2, 28))
    expect(expiryIn('months', 1, at(2028, 1, 31))).toEqual(exact(2028, 2, 29))
    expect(expiryIn('years', 1, at(2028, 2, 29))).toEqual(exact(2029, 2, 28))
    expect(expiryIn('months', 2, at(2027, 12, 31))).toEqual(exact(2028, 2, 29))
  })

  it('keep the hour when the clocks change', () => {
    for (let month = 1; month <= 12; month++) for (const [unit, counts] of EXPIRY_CHOICES) for (const n of counts) expect(expiryIn(unit, n, at(2027, month, 20)).getHours()).toBe(14)
  })
})
