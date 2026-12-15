import { describe, expect, it } from 'vitest'
import { combinedDocuments, NO_DOCUMENT, sanitizeHandoff, sanitizeSession, type DocumentState } from '../src/shared/api'

const tab = (id: string, locked = false) => ({ id, name: id, path: `/v/${id}.kdbx`, locked, readOnly: false })

describe('several windows (CR-059)', () => {
  it('puts the windows together, the front one first', () => {
    expect(combinedDocuments([])).toEqual(NO_DOCUMENT)
    const front: DocumentState = { ...NO_DOCUMENT, title: 'A', open: true, tabs: [tab('doc1')], active: 'doc1', browserDoc: null }
    const back: DocumentState = { ...NO_DOCUMENT, title: 'B', edited: true, open: true, tabs: [tab('w2-doc1'), tab('w2-doc2', true)], active: 'w2-doc1', browserDoc: 'w2-doc1' }
    const both = combinedDocuments([front, back])
    expect(both.title).toBe('A')
    expect(both.active).toBe('doc1')
    expect(both.edited).toBe(true)
    expect(both.browserDoc).toBe('w2-doc1')
    expect(both.tabs.map((t) => t.id)).toEqual(['doc1', 'w2-doc1', 'w2-doc2'])
  })

  it('keeps a well-formed session', () => {
    const state = (v: unknown) => (v && typeof v === 'object' ? { x: 1, y: 2, width: 800, height: 600, maximized: false } : null)
    expect(sanitizeSession('x', state)).toEqual([])
    const kept = sanitizeSession([{ state: {}, files: ['/a.kdbx', 5, ''] }, { state: null, files: [] }, null], state)
    expect(kept).toEqual([{ state: { x: 1, y: 2, width: 800, height: 600, maximized: false }, files: ['/a.kdbx'] }])
    expect(sanitizeSession(Array.from({ length: 30 }, () => ({ state: {} })), state)).toHaveLength(20)
  })

  it('keeps a well-formed hand-off and drops a bad one', () => {
    expect(sanitizeHandoff(null)).toBeNull()
    expect(sanitizeHandoff({ doc: '../x' })).toBeNull()
    const h = sanitizeHandoff({ doc: 'doc1', filePath: '/v/a.kdbx', root: 'r1', dirty: true, focus: 'entry', expanded: ['g1', 7, 'bad id'], search: 5, unlockedAt: Infinity, tree: { expanded: ['g1'], known: 'x' }, password: 'secret' })!
    expect(h).toMatchObject({ doc: 'doc1', filePath: '/v/a.kdbx', root: 'r1', dirty: true, focus: 'entry', expanded: ['g1'], search: '', unlockedAt: null, tree: { expanded: ['g1'], known: [] } })
    expect(h).not.toHaveProperty('password')
    expect(sanitizeHandoff({ doc: 'doc2' })).toMatchObject({ readOnly: false, root: null, focus: 'group', tree: null })
  })
})

describe('text size (CR-060)', () => {
  it('keeps a whole percent between the bounds, 100 for anything else', async () => {
    const { sanitizeTextSize, TEXT_SIZE_MIN, TEXT_SIZE_MAX } = await import('../src/shared/api')
    expect(sanitizeTextSize(120)).toBe(120)
    expect(sanitizeTextSize(112.6)).toBe(113)
    expect(sanitizeTextSize(10)).toBe(TEXT_SIZE_MIN)
    expect(sanitizeTextSize(1000)).toBe(TEXT_SIZE_MAX)
    for (const bad of ['120', NaN, Infinity, null, undefined]) expect(sanitizeTextSize(bad)).toBe(100)
  })
})
