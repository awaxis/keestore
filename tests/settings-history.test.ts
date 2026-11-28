import { describe, expect, it } from 'vitest'
import {
  addEntry,
  applyDatabaseSettings,
  applyEntryDraft,
  changeMasterKey,
  createDatabase,
  databaseSettings,
  deleteHistory,
  entryDraft,
  fieldText,
  formatVersion,
  hasKeyFile,
  openDatabase,
  restoreHistory,
  saveDatabase
} from '../src/renderer/src/kdbx/database'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

describe('entry history', () => {
  it('restores an old version, keeping the current one in the history', async () => {
    const db = createDatabase('T', 'pw', null, fastKdf)
    const e = addEntry(db, db.getDefaultGroup())
    await applyEntryDraft(db, e, { ...entryDraft(e), title: 'v1', password: 'one' })
    await applyEntryDraft(db, e, { ...entryDraft(e), title: 'v2', password: 'two', tags: ['x'] })
    // history: [New Entry, v1]
    expect(e.history.map((h) => fieldText(h, 'Title'))).toEqual(['New Entry', 'v1'])
    const uuid = e.uuid.id
    const created = e.times.creationTime

    restoreHistory(db, e, 1)
    expect(fieldText(e, 'Title')).toBe('v1')
    expect(fieldText(e, 'Password')).toBe('one')
    expect(e.tags).toEqual([])
    expect(e.uuid.id).toBe(uuid)
    expect(e.times.creationTime).toBe(created)
    expect(e.history.map((h) => fieldText(h, 'Title'))).toEqual(['New Entry', 'v1', 'v2'])

    deleteHistory(e, 0)
    expect(e.history.map((h) => fieldText(h, 'Title'))).toEqual(['v1', 'v2'])

    const reopened = await openDatabase(await saveDatabase(db), 'pw')
    const re = reopened.getDefaultGroup().entries[0]
    expect(fieldText(re, 'Title')).toBe('v1')
    expect(re.history.map((h) => fieldText(h, 'Title'))).toEqual(['v1', 'v2'])
  })

  it('keeps at most the configured number of versions', async () => {
    const db = createDatabase('T', 'pw', null, fastKdf)
    applyDatabaseSettings(db, { ...databaseSettings(db), historyMaxItems: 2 })
    const e = addEntry(db, db.getDefaultGroup())
    for (let i = 1; i <= 5; i++) await applyEntryDraft(db, e, { ...entryDraft(e), title: `v${i}` })
    expect(e.history.map((h) => fieldText(h, 'Title'))).toEqual(['v3', 'v4'])
  })
})

describe('database settings', () => {
  it('reads defaults and round-trips changes through a save', async () => {
    const db = createDatabase('Vault', 'pw', null, fastKdf)
    const s = databaseSettings(db)
    expect(s).toMatchObject({ name: 'Vault', kdf: 'argon2id', cipher: 'aes', argonMemoryMiB: 1, argonIterations: 2, argonParallelism: 1 })
    expect(formatVersion(db)).toBe('KDBX 4.0')

    applyDatabaseSettings(db, {
      ...s,
      name: 'Renamed',
      description: 'Family passwords',
      defaultUser: 'alice',
      cipher: 'chacha20',
      kdf: 'argon2d',
      argonMemoryMiB: 2,
      argonIterations: 3,
      historyMaxItems: 5,
      historyMaxSizeMiB: 4
    })
    expect(fieldText(addEntry(db, db.getDefaultGroup()), 'UserName')).toBe('alice')

    const reopened = await openDatabase(await saveDatabase(db), 'pw')
    expect(databaseSettings(reopened)).toMatchObject({
      name: 'Renamed',
      description: 'Family passwords',
      defaultUser: 'alice',
      cipher: 'chacha20',
      kdf: 'argon2d',
      argonMemoryMiB: 2,
      argonIterations: 3,
      historyMaxItems: 5,
      historyMaxSizeMiB: 4
    })
  })

  it('switches to AES-KDF and back', async () => {
    const db = createDatabase('T', 'pw', null, fastKdf)
    applyDatabaseSettings(db, { ...databaseSettings(db), kdf: 'aes', aesRounds: 5000 })
    let re = await openDatabase(await saveDatabase(db), 'pw')
    expect(databaseSettings(re)).toMatchObject({ kdf: 'aes', aesRounds: 5000 })
    applyDatabaseSettings(re, { ...databaseSettings(re), kdf: 'argon2id', argonMemoryMiB: 1, argonIterations: 1, argonParallelism: 1 })
    re = await openDatabase(await saveDatabase(re), 'pw')
    expect(databaseSettings(re)).toMatchObject({ kdf: 'argon2id', argonMemoryMiB: 1 })
  })

  it('changes the master password and key file', async () => {
    const db = createDatabase('T', 'old', null, fastKdf)
    const keyFile = new TextEncoder().encode('my key file').buffer as ArrayBuffer
    await changeMasterKey(db, 'new', keyFile)
    expect(hasKeyFile(db)).toBe(true)
    const data = await saveDatabase(db)
    await expect(openDatabase(data, 'old')).rejects.toThrow('Wrong password')
    await expect(openDatabase(data, 'new')).rejects.toThrow('Wrong password')
    const re = await openDatabase(data, 'new', keyFile)

    await changeMasterKey(re, 'newer', 'keep')
    await openDatabase(await saveDatabase(re), 'newer', keyFile)
    await changeMasterKey(re, 'newest', null)
    await openDatabase(await saveDatabase(re), 'newest')
    await expect(changeMasterKey(re, '', null)).rejects.toThrow('Set a password')
  })
})
