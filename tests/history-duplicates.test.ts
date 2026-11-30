import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const at = (s: string): Date => new Date(`2026-01-01T10:00:${s}Z`)

const find = (db: K.Kdbx): K.Entry => [...db.getDefaultGroup().allEntries()].find((e) => K.fieldText(e, 'Title') === 'mine')!
const notes = (db: K.Kdbx): string[] => [...find(db).history, find(db)].map((e) => K.fieldText(e, 'Notes'))

async function edit(db: K.Kdbx, text: string, time: Date): Promise<void> {
  const e = find(db)
  await K.applyEntryDraft(db, e, { ...K.entryDraft(e), notes: text })
  e.times.lastModTime = time
}

async function save(db: K.Kdbx): Promise<ArrayBuffer> {
  const file = await K.saveDatabase(db)
  K.markSaved(db)
  return file
}

/** Another app changes something else in the file. */
async function elsewhere(file: ArrayBuffer): Promise<ArrayBuffer> {
  const db = await K.openDatabase(file, 'pw')
  K.addEntry(db, db.getDefaultGroup())
  return K.saveDatabase(db)
}

/** An entry edited here, with times in milliseconds, then saved. */
async function saved(): Promise<{ db: K.Kdbx; file: ArrayBuffer }> {
  const db = K.createDatabase('T', 'pw', null, kdf)
  const e = K.addEntry(db, db.getDefaultGroup())
  e.fields.set('Title', 'mine')
  e.times.lastModTime = e.times.locationChanged = at('01.300')
  await edit(db, 'one', at('05.700'))
  return { db, file: await save(db) }
}

describe('reading a file after saving an edit (BUG-010)', () => {
  it('adds no copy of the entry to its own history, however many times', async () => {
    let { db, file } = await saved()
    for (let i = 0; i < 3; i++) {
      file = await elsewhere(file)
      expect(await K.mergeFromDisk(db, file)).toBe(false)
      K.markSaved(db)
      expect(notes(db)).toEqual(['', 'one'])
    }
  })
  it('nor in later versions', async () => {
    const { db, file } = await saved()
    await K.mergeFromDisk(db, await elsewhere(file))
    await edit(db, 'two', at('09.900'))
    await K.mergeFromDisk(db, await elsewhere(await save(db)))
    expect(notes(db)).toEqual(['', 'one', 'two'])
  })
  it('takes a change made elsewhere within the same second as the save', async () => {
    const { db, file } = await saved()
    const other = await K.openDatabase(file, 'pw')
    await edit(other, 'theirs', at('06.000'))
    await K.mergeFromDisk(db, await K.saveDatabase(other))
    expect(notes(db)).toEqual(['', 'one', 'theirs'])
  })
  it('keeps versions less than a second apart', async () => {
    const { db } = await saved()
    await edit(db, 'two', at('09.100'))
    await edit(db, 'three', at('09.500'))
    await K.mergeFromDisk(db, await elsewhere(await save(db)))
    expect(notes(db)).toEqual(['', 'one', 'two', 'three'])
  })
  it('keeps an unsaved edit made in the same second as the saved one', async () => {
    const { db, file } = await saved()
    await edit(db, 'two', at('05.900'))
    await K.mergeFromDisk(db, await elsewhere(file))
    expect(notes(db)).toEqual(['', 'one', 'two'])
    expect(notes(await K.openDatabase(await K.saveDatabase(db), 'pw'))).toEqual(['', 'one', 'two'])
  })
  it('keeps an edit made while the file was being written', async () => {
    const { db } = await saved()
    const file = await K.saveDatabase(db)
    await edit(db, 'late', at('09.400'))
    K.markSaved(db)
    expect(await K.mergeFromDisk(db, await elsewhere(file))).toBe(true)
    expect(notes(db)).toEqual(['', 'one', 'late'])
  })
})
