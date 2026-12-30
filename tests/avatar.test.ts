import { describe, expect, it } from 'vitest'
import { avatarHue, initialsOf } from '../src/shared/avatar'

describe('account avatar (CR-092)', () => {
  it('takes the initials of the name’s first and last words', () => {
    expect(initialsOf('Ada Lovelace', 'x@example.org')).toBe('AL')
    expect(initialsOf('  ada   king  lovelace ', 'x@example.org')).toBe('AL')
    expect(initialsOf('Ada', 'x@example.org')).toBe('A')
    expect(initialsOf('élodie özil', 'x@example.org')).toBe('ÉÖ')
  })
  it('takes them from the address without a name', () => {
    expect(initialsOf(null, 'ada.lovelace@example.org')).toBe('AL')
    expect(initialsOf(undefined, 'ada@example.org')).toBe('A')
    expect(initialsOf('  ', 'a_b-c@example.org')).toBe('AB')
    expect(initialsOf('', '')).toBe('?')
  })
  it('gives an address always the same colour', () => {
    expect(avatarHue('ada@example.org')).toBe(avatarHue('ada@example.org'))
    expect(avatarHue('ada@example.org')).not.toBe(avatarHue('bob@example.org'))
    expect(avatarHue('é'.repeat(300))).toBeLessThan(360)
  })
})
