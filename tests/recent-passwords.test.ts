import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_RECENT, RECENT_FOR_MS, clearGenerated, forgetGenerated, prune, rememberGenerated, useRecent } from '../src/renderer/src/recentPasswords'

const values = (): string[] => useRecent.getState().list.map((p) => p.value.getText())

describe('passwords generated for the browser, not saved yet (CR-050)', () => {
  beforeEach(() => clearGenerated())

  it('lists the newest first, protected, and drops one once a login holds it', () => {
    rememberGenerated('first', 1000, 'browser-1')
    rememberGenerated('second', 2000, 'browser-2')
    expect(values()).toEqual(['second', 'first'])
    expect(useRecent.getState().list[0].value.constructor.name).toBe('ProtectedValue')
    // The main process names the ones a login was saved with (CR-057 part 4).
    forgetGenerated('browser-1')
    expect(values()).toEqual(['second'])
    forgetGenerated('unknown')
    expect(values()).toEqual(['second'])
  })

  it(`keeps at most ${MAX_RECENT}, the oldest going first`, () => {
    for (let i = 0; i < MAX_RECENT + 1; i++) rememberGenerated(`p${i}`, 1000 + i)
    expect(values().length).toBe(MAX_RECENT)
    expect(values()).not.toContain('p0')
  })

  it('drops one after a day, one removed by hand, and all when cleared', () => {
    rememberGenerated('old', 0)
    rememberGenerated('new', RECENT_FOR_MS / 2)
    prune(RECENT_FOR_MS + 1)
    expect(values()).toEqual(['new'])
    forgetGenerated(useRecent.getState().list[0].id)
    expect(values()).toEqual([])
    rememberGenerated('x')
    clearGenerated()
    expect(values()).toEqual([])
  })
})
