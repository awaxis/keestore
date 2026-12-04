import { describe, expect, it } from 'vitest'
import { DEFAULT_SHARE, ROW, shareFor, topHeight } from '../src/renderer/src/sidebarSplit'

const title = 27
const minPane = title + 2 * ROW

describe('sidebar panes (CR-033)', () => {
  it('the top pane takes its share, but never more than its content needs', () => {
    expect(topHeight(DEFAULT_SHARE, { total: 600, title, content: 1000 })).toBe(200)
    expect(topHeight(DEFAULT_SHARE, { total: 600, title, content: 90 })).toBe(90)
    // Searches and Tags collapsed: only the title and the two subheaders.
    expect(topHeight(0.5, { total: 600, title, content: 75 })).toBe(75)
  })

  it('each pane keeps its title and two rows', () => {
    expect(topHeight(0.01, { total: 600, title, content: 1000 })).toBe(minPane)
    expect(topHeight(0.99, { total: 600, title, content: 1000 })).toBe(600 - minPane)
  })

  it('on a short sidebar the tree keeps its minimum and the top shrinks, down to its title', () => {
    expect(topHeight(DEFAULT_SHARE, { total: 120, title, content: 1000 })).toBe(120 - minPane)
    expect(topHeight(DEFAULT_SHARE, { total: 60, title, content: 1000 })).toBe(title)
  })

  it('a drag gives a share within the minimums', () => {
    const space = { total: 600, title, content: 1000 }
    expect(shareFor(300, space)).toBe(0.5)
    expect(shareFor(10, space)).toBe(minPane / 600)
    expect(shareFor(590, space)).toBe((600 - minPane) / 600)
    expect(topHeight(shareFor(250, space), space)).toBe(250)
    expect(shareFor(100, { total: 0, title, content: 0 })).toBe(DEFAULT_SHARE)
  })
})
