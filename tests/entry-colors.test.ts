import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

function vault(): { db: K.Kdbx; e: K.Entry } {
  const db = K.createDatabase('Vault', 'pw', null, kdf)
  const e = db.createEntry(db.getDefaultGroup())
  e.fields.set('Title', 'Bank')
  return { db, e }
}

describe('entry colors (CR-031)', () => {
  it('are saved as #RRGGBB and read back', async () => {
    const { db, e } = vault()
    await K.applyEntryDraft(db, e, { ...K.entryDraft(e), fgColor: '#d93025', bgColor: '#A9C8F0' })
    const back = K.findEntry(await K.openDatabase(await K.saveDatabase(db), 'pw'), e.uuid.id)!
    expect([back.fgColor, back.bgColor]).toEqual(['#D93025', '#A9C8F0'])
    expect(K.entryDraft(back)).toMatchObject({ fgColor: '#D93025', bgColor: '#A9C8F0' })
  })

  it('are removed when cleared', async () => {
    const { db, e } = vault()
    e.fgColor = '#FF0000'
    await K.applyEntryDraft(db, e, { ...K.entryDraft(e), fgColor: '' })
    expect(e.fgColor).toBeUndefined()
    expect(K.rowColors(e)).toBeNull()
  })

  it('keep a value that cannot be read, and ignore it for display', async () => {
    const { db, e } = vault()
    e.bgColor = 'Red'
    await K.applyEntryDraft(db, e, K.entryDraft(e))
    expect(e.bgColor).toBe('Red')
    expect(K.entryColor('Red')).toBeNull()
    expect(K.rowColors(e)).toBeNull()
  })

  it('are kept in the history and merged', async () => {
    const { db, e } = vault()
    e.times.lastModTime = e.times.locationChanged = new Date('2026-01-01T10:00:00Z')
    const file = await K.saveDatabase(db)
    const here = await K.openDatabase(file, 'pw')
    const there = await K.openDatabase(file, 'pw')
    const theirs = K.findEntry(there, e.uuid.id)!
    await K.applyEntryDraft(there, theirs, { ...K.entryDraft(theirs), bgColor: '#A8DCA8' })
    await K.applyEntryDraft(there, theirs, { ...K.entryDraft(theirs), bgColor: '#F4A6A6' })
    expect(theirs.history.at(-1)!.bgColor).toBe('#A8DCA8')
    await K.mergeFromDisk(here, await K.saveDatabase(there))
    expect(K.findEntry(here, e.uuid.id)!.bgColor).toBe('#F4A6A6')
  })

  it('draw the row, with black or white text when only the background is set', () => {
    expect(K.textOn('#F5E08A')).toBe('#000000')
    expect(K.textOn('#FFFFFF')).toBe('#000000')
    expect(K.textOn('#1A1A1A')).toBe('#FFFFFF')
    expect(K.textOn('#0D47A1')).toBe('#FFFFFF')
    expect(K.rowColorsOf(undefined, '#202020')).toEqual({ background: '#202020', color: '#FFFFFF' })
    expect(K.rowColorsOf('#D93025', undefined)).toEqual({ color: '#D93025' })
    expect(K.rowColorsOf('#D93025', '#F4A6A6')).toEqual({ background: '#F4A6A6', color: '#D93025' })
  })
})
