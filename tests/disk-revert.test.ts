import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import { addConnection, removeConnection } from '../src/renderer/src/kdbx/browser'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const open = (file: ArrayBuffer): Promise<K.Kdbx> => K.openDatabase(file, 'pw')
const only = (db: K.Kdbx): K.Entry => [...db.getDefaultGroup().allEntries()][0]
const old = new Date('2026-01-01T10:00:00Z')

/** A database with one entry, last changed a while ago. */
async function base(): Promise<ArrayBuffer> {
  const db = K.createDatabase('T', 'pw', null, kdf)
  const e = K.addEntry(db, db.getDefaultGroup())
  e.fields.set('Title', 'OVH')
  e.times.lastModTime = e.times.locationChanged = old
  for (const g of db.getDefaultGroup().allGroups()) g.times.lastModTime = g.times.locationChanged = old
  return K.saveDatabase(db)
}

/** The file as another app leaves it after a change. */
async function changed(file: ArrayBuffer, change: (db: K.Kdbx) => void | Promise<void>): Promise<ArrayBuffer> {
  const db = await open(file)
  await change(db)
  return K.saveDatabase(db)
}

const setNotes = async (db: K.Kdbx, notes = 'secret'): Promise<void> => {
  const e = only(db)
  await K.applyEntryDraft(db, e, { ...K.entryDraft(e), notes })
}

/** Reads a changed file, then the file put back as it was. */
async function reverted(change: (db: K.Kdbx) => void | Promise<void>): Promise<{ db: K.Kdbx; first: boolean; second: boolean; before: ArrayBuffer }> {
  const before = await base()
  const db = await open(before)
  const first = await K.mergeFromDisk(db, await changed(before, change))
  if (!first) K.markSaved(db)
  return { db, first, second: await K.mergeFromDisk(db, before), before }
}

describe('a file put back to an older version (BUG-009)', () => {
  it('keeps an edit and reports that the file lacks it', async () => {
    const { db, first, second } = await reverted((d) => setNotes(d))
    expect([first, second]).toEqual([false, true])
    expect(K.fieldText(only(db), 'Notes')).toBe('secret')
  })
  it('keeps the previous version in the history, once', async () => {
    const { db, before } = await reverted((d) => setNotes(d))
    expect(only(db).history.map((h) => K.fieldText(h, 'Notes'))).toEqual([''])
    await K.mergeFromDisk(db, before)
    const back = await open(await K.saveDatabase(db))
    expect(only(back).history.map((h) => K.fieldText(h, 'Notes'))).toEqual([''])
  })
  const cases: [string, (db: K.Kdbx) => void | Promise<void>][] = [
    ['an added entry', (d) => void K.addEntry(d, d.getDefaultGroup())],
    ['an added group', (d) => void K.addGroup(d, d.getDefaultGroup())],
    ['a moved entry', (d) => d.move(only(d), K.addGroup(d, d.getDefaultGroup()))],
    ['a deleted entry', (d) => {
      K.applyDatabaseSettings(d, { ...K.databaseSettings(d), recycleBinEnabled: false })
      K.removeItem(d, only(d))
    }],
    ['a browser connection', (d) => addConnection(d, 'a', 'a')]
  ]
  for (const [name, change] of cases)
    it(`reports ${name}, except what the merge itself removes again`, async () => {
      const { first, second } = await reverted(change)
      // A connection missing from the file was removed there: nothing is kept, nothing is lost.
      expect([first, second]).toEqual([false, name !== 'a browser connection'])
    })
  it('is settled by a save', async () => {
    const { db } = await reverted((d) => setNotes(d))
    const file = await K.saveDatabase(db)
    K.markSaved(db)
    expect(await K.mergeFromDisk(db, file)).toBe(false)
  })
})

describe('an ordinary change elsewhere is not an edit here', () => {
  it('after edits saved here, whose times have milliseconds in memory', async () => {
    const db = await open(await base())
    await setNotes(db, 'mine')
    K.addGroup(db, db.getDefaultGroup())
    K.applyDatabaseSettings(db, { ...K.databaseSettings(db), name: 'Renamed' })
    addConnection(db, 'a', 'a')
    const file = await K.saveDatabase(db)
    K.markSaved(db)
    const later = await changed(file, (d) => {
      K.addEntry(d, d.getDefaultGroup())
      removeConnection(d, 'a')
    })
    expect(await K.mergeFromDisk(db, later)).toBe(false)
  })
  it('but an unsaved edit still is', async () => {
    const file = await base()
    const db = await open(file)
    await setNotes(db)
    expect(await K.mergeFromDisk(db, await changed(file, (d) => void K.addEntry(d, d.getDefaultGroup())))).toBe(true)
  })
})
