import { describe, expect, it } from 'vitest'
import { nextTick, secondsLeft } from '../src/shared/clipboardClear'

const clear = { until: 100_000, total: 30_000 }

describe('clipboard countdown', () => {
  it('rounds up, so that it ends when the clipboard is cleared', () => {
    expect(secondsLeft(clear, 70_000)).toBe(30)
    expect(secondsLeft(clear, 70_001)).toBe(30)
    expect(secondsLeft(clear, 71_000)).toBe(29)
    expect(secondsLeft(clear, 99_999)).toBe(1)
    expect(secondsLeft(clear, 100_000)).toBe(0)
  })
  it('stays within the delay when the clock moves', () => {
    expect(secondsLeft(clear, 0)).toBe(30)
    expect(secondsLeft(clear, 500_000)).toBe(0)
  })
  it('ticks when the number changes', () => {
    expect(nextTick(clear, 70_000)).toBe(1000)
    expect(nextTick(clear, 70_300)).toBe(700)
    expect(nextTick(clear, 100_000)).toBe(1000)
    expect(nextTick(clear, 500_300)).toBe(1000)
  })
})
