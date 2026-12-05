import { describe, expect, it } from 'vitest'
import { nextZone, stepInRow, typesCharacter, type Zone } from '../src/renderer/src/panel/zones'

const all = new Set<Zone>(['field', 'searches', 'tags', 'results', 'actions'])

describe('search panel zones (CR-037)', () => {
  it('goes down and up through every zone, wrapping around', () => {
    const down: Zone[] = []
    let z: Zone = 'field'
    for (let i = 0; i < 5; i++) down.push((z = nextZone(z, all, false)))
    expect(down).toEqual(['searches', 'tags', 'results', 'actions', 'field'])
    expect(nextZone('field', all, true)).toBe('actions')
    expect(nextZone('searches', all, true)).toBe('field')
  })

  it('skips the zones that show nothing', () => {
    const some = new Set<Zone>(['tags', 'results'])
    expect(nextZone('field', some, false)).toBe('tags')
    expect(nextZone('tags', some, false)).toBe('results')
    expect(nextZone('results', some, false)).toBe('field')
    expect(nextZone('field', some, true)).toBe('results')
    // Only the field: Tab stays there.
    expect(nextZone('field', new Set(), false)).toBe('field')
    expect(nextZone('field', new Set(), true)).toBe('field')
  })

  it('leaves a zone that has gone, to the next one shown', () => {
    expect(nextZone('actions', new Set<Zone>(['searches']), false)).toBe('searches')
  })

  it('moves in a row with ← → Home End, without wrapping', () => {
    expect(stepInRow(2, 5, 'ArrowLeft')).toBe(1)
    expect(stepInRow(0, 5, 'ArrowLeft')).toBe(0)
    expect(stepInRow(2, 5, 'ArrowRight')).toBe(3)
    expect(stepInRow(4, 5, 'ArrowRight')).toBe(4)
    expect(stepInRow(3, 5, 'Home')).toBe(0)
    expect(stepInRow(1, 5, 'End')).toBe(4)
    // A row that got shorter.
    expect(stepInRow(9, 3, 'ArrowLeft')).toBe(1)
    expect(stepInRow(2, 5, 'Enter')).toBeNull()
    expect(stepInRow(0, 0, 'ArrowRight')).toBeNull()
  })

  it('tells a typed character from a shortcut', () => {
    const k = (key: string, m: Partial<{ meta: boolean; ctrl: boolean; alt: boolean }> = {}): boolean => typesCharacter({ key, meta: false, ctrl: false, alt: false, ...m })
    expect(k('a')).toBe(true)
    expect(k('É')).toBe(true)
    expect(k('😀')).toBe(true)
    // ⌥ on macOS, AltGr on Windows and Linux.
    expect(k('@', { alt: true })).toBe(true)
    expect(k('@', { ctrl: true, alt: true })).toBe(true)
    expect(k(' ')).toBe(false)
    expect(k('b', { meta: true })).toBe(false)
    expect(k('b', { ctrl: true })).toBe(false)
    expect(k('Tab')).toBe(false)
    expect(k('ArrowLeft')).toBe(false)
    expect(k('Dead')).toBe(false)
  })
})
