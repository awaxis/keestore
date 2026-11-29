import { describe, expect, it } from 'vitest'
import { placeWindow, sanitizeWindowState } from '../src/shared/windowState'

const laptop = { x: 0, y: 25, width: 1440, height: 800 }
const left = { x: -1920, y: 0, width: 1920, height: 1040 }

describe('window state', () => {
  it('puts the window back exactly where it was', () => {
    for (const r of [
      { x: 100, y: 60, width: 1000, height: 600 },
      { x: -1800, y: 50, width: 900, height: 700 },
      { x: -400, y: 100, width: 900, height: 600 }, // across two screens
      { x: 1300, y: 600, width: 900, height: 600 }, // partly off the screen
      { x: -7, y: 25, width: 1454, height: 807 } // invisible borders
    ])
      expect(placeWindow(r, [laptop, left])).toEqual(r)
  })

  it('brings back a window that was on a screen that is gone', () => {
    expect(placeWindow({ x: -1800, y: 50, width: 900, height: 600 }, [laptop])).toEqual({ x: 270, y: 125, width: 900, height: 600 })
  })

  it('brings back a window whose title bar is out of reach', () => {
    expect(placeWindow({ x: 100, y: -300, width: 900, height: 600 }, [laptop]).y).toBe(125)
    expect(placeWindow({ x: 1400, y: 100, width: 900, height: 600 }, [laptop]).x).toBe(270)
    expect(placeWindow({ x: 100, y: 800, width: 900, height: 600 }, [laptop]).y).toBe(125)
  })

  it('shrinks a window larger than the screens, down to the minimum size', () => {
    expect(placeWindow({ x: 0, y: 25, width: 3000, height: 2000 }, [laptop])).toEqual(laptop)
    expect(placeWindow({ x: 0, y: 0, width: 3000, height: 2000 }, [{ x: 0, y: 0, width: 640, height: 400 }])).toEqual({ x: 0, y: 0, width: 760, height: 480 })
  })

  it('cleans what it reads', () => {
    const ok = { x: 1, y: 2, width: 800, height: 500, maximized: true }
    expect(sanitizeWindowState({ ...ok, other: 1 })).toEqual(ok)
    expect(sanitizeWindowState({ ...ok, x: 1.4, width: 10, maximized: 'yes' })).toEqual({ ...ok, width: 760, maximized: false })
    for (const bad of [null, undefined, 'x', [], {}, { ...ok, x: '1' }, { ...ok, y: NaN }, { ...ok, width: -5 }, { ...ok, height: 1e9 }]) expect(sanitizeWindowState(bad)).toBeNull()
  })
})
