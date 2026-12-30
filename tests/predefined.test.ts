import { describe, expect, it } from 'vitest'
import { CONDITIONS, readPredefined, shownConditions, toggleAll, toggleCondition } from '../src/renderer/src/predefined'

const none = { allHidden: false, hidden: [] }

describe('predefined searches shown (CR-089)', () => {
  it('reads what is stored, also by older versions, and nothing else', () => {
    expect(readPredefined(null)).toEqual(none)
    expect(readPredefined('not json')).toEqual(none)
    expect(readPredefined('null')).toEqual(none)
    expect(readPredefined('{"searches":true,"predefined":true}')).toEqual({ allHidden: true, hidden: [] })
    expect(readPredefined('{"hidden":["has:ssh","nope",3,"is:weak"]}')).toEqual({ allHidden: false, hidden: ['is:weak', 'has:ssh'] })
    expect(readPredefined('{"hidden":"is:weak"}')).toEqual(none)
  })

  it('hides one and shows it again', () => {
    const one = toggleCondition(none, 'is:weak')
    expect(shownConditions(one)).toEqual(CONDITIONS.filter((c) => c !== 'is:weak'))
    expect(toggleCondition(one, 'is:weak')).toEqual(none)
  })

  it('keeps the choice made one by one while all are hidden', () => {
    const one = toggleCondition(none, 'has:ssh')
    const all = toggleAll(one)
    expect(shownConditions(all)).toEqual([])
    expect(toggleAll(all)).toEqual(one)
  })

  it('shows one alone when all are hidden', () => {
    expect(shownConditions(toggleCondition(toggleAll(none), 'has:totp'))).toEqual(['has:totp'])
  })

  it('shows every one again when each was hidden', () => {
    const each = CONDITIONS.reduce(toggleCondition, none as ReturnType<typeof readPredefined>)
    expect(shownConditions(each)).toEqual([])
    expect(toggleAll(each)).toEqual(none)
  })

  it('counts only those a share can have', () => {
    const among = ['is:expired', 'is:weak'] as const
    const hidden = among.reduce(toggleCondition, none as ReturnType<typeof readPredefined>)
    expect(shownConditions(hidden, among)).toEqual([])
    expect(toggleAll(hidden, among)).toEqual(none)
  })
})
