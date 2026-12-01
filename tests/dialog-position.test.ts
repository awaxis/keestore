import { describe, expect, it } from 'vitest'
import { limitOffset } from '../src/renderer/src/dialogPosition'

const home = { left: 300, top: 70, width: 400, title: 48 }
const win = { width: 1000, height: 600 }
const to = (x: number, y: number, w = win): number[] => Object.values(limitOffset({ x, y }, home, w))

describe('moving a dialog', () => {
  it('goes where it is dragged', () => expect(to(-120.4, 80.6)).toEqual([-120, 81]))
  it('keeps its title in the window', () => {
    expect(to(-9999, -9999)).toEqual([-580, -70])
    expect(to(9999, 9999)).toEqual([580, 482])
  })
  it('comes back when the window gets smaller', () => expect(to(580, 482, { width: 700, height: 400 })).toEqual([280, 282]))
  it('keeps the top edge visible in a tiny window', () => expect(to(0, 0, { width: 320, height: 100 })[1]).toBe(-18))
})
