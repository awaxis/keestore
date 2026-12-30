import { describe, expect, it } from 'vitest'
import { DEFAULT_TOOLBAR, TOOLBAR_ITEMS, sameToolbar, sanitizeToolbarItems } from '../src/shared/toolbar'
import { defaultSettings } from '../src/shared/api'

describe('toolbar items (CR-071)', () => {
  it('is today’s toolbar by default', () => {
    expect(defaultSettings.toolbarItems).toEqual(['add', 'delete', 'save', 'actions', 'spacer', 'search-bar', 'spacer', 'generator', 'settings', 'database', 'lock'])
    expect(DEFAULT_TOOLBAR.every((i) => TOOLBAR_ITEMS.includes(i))).toBe(true)
  })

  it('gives the default toolbar for anything that is not a list', () => {
    for (const v of [undefined, null, 'add', 3, { 0: 'add' }]) expect(sanitizeToolbarItems(v)).toEqual(DEFAULT_TOOLBAR)
  })

  it('keeps an empty toolbar empty', () => {
    expect(sanitizeToolbarItems([])).toEqual([])
  })

  it('leaves out unknown names, so a newer version’s list still works', () => {
    expect(sanitizeToolbarItems(['add', 'teleport', 42, null, 'lock'])).toEqual(['add', 'lock'])
  })

  it('keeps each item once, but spacers', () => {
    expect(sanitizeToolbarItems(['search-bar', 'spacer', 'save', 'spacer', 'search-bar', 'save'])).toEqual(['search-bar', 'spacer', 'save', 'spacer'])
  })

  it('keeps separators, as spacers, several times', () => {
    expect(sanitizeToolbarItems(['add', 'separator', 'lock', 'separator', 'separator'])).toEqual(['add', 'separator', 'lock', 'separator', 'separator'])
  })

  it('has Edit and Copy, not in the default toolbar (CR-089)', () => {
    expect(sanitizeToolbarItems(['edit', 'copy', 'copy-password'])).toEqual(['edit', 'copy', 'copy-password'])
    expect(DEFAULT_TOOLBAR).not.toContain('edit')
    expect(DEFAULT_TOOLBAR).not.toContain('copy')
  })

  it('reads at most 64 names', () => {
    expect(sanitizeToolbarItems(Array(100).fill('spacer'))).toHaveLength(64)
  })

  it('compares toolbars item by item', () => {
    expect(sameToolbar(['add', 'lock'], ['add', 'lock'])).toBe(true)
    expect(sameToolbar(['add', 'lock'], ['lock', 'add'])).toBe(false)
    expect(sameToolbar(['add'], ['add', 'lock'])).toBe(false)
  })
})
