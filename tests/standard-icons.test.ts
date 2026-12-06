import { describe, expect, it } from 'vitest'
import { KP_ICON_COUNT, kpIconNames } from '../src/renderer/src/components/standardIcons'

describe('standard icons (CR-049)', () => {
  it('draws the 69 KeePass icons, each with its own picture', () => {
    const names = kpIconNames()
    expect(KP_ICON_COUNT).toBe(69)
    expect(new Set(names).size).toBe(names.length)
  })

  it('follows the pictures chosen to match other apps', () => {
    const names = kpIconNames()
    expect([14, 16, 24, 29, 35, 52, 58, 63, 67, 68].map((n) => names[n])).toEqual([
      'fas-atom',
      'fas-certificate',
      'fas-leaf',
      'fas-user-lock',
      'fas-laptop',
      'fas-lock',
      'fas-user-secret',
      'fab-android',
      'fas-signature',
      'fas-mobile-screen-button'
    ])
  })
})
