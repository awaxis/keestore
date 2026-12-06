import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import { KeepsChangingError, SAVE_ATTEMPTS, writeChecked } from '../src/renderer/src/saveFlow'
import type { WriteResult } from '../src/shared/api'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const titles = (db: K.Kdbx): string[] => [...db.getDefaultGroup().allEntries()].map((e) => K.fieldText(e, 'Title')).sort()

/** A location in memory, as another storage provider would keep it: a version per write. */
function memoryStore(initial: ArrayBuffer): {
  read: () => { data: ArrayBuffer; version: string }
  write: (data: ArrayBuffer, expected: string | null) => Promise<WriteResult>
  writes: number
} {
  let data = initial
  let version = 1
  const s = {
    writes: 0,
    read: () => ({ data, version: String(version) }),
    async write(next: ArrayBuffer, expected: string | null): Promise<WriteResult> {
      if (expected !== null && expected !== String(version)) return { conflict: true }
      data = next
      version++
      s.writes++
      return { version: String(version) }
    }
  }
  return s
}

describe('saving without overwriting a newer copy (CR-047)', () => {
  it('writes once when nothing changed elsewhere', async () => {
    const writes: (string | null)[] = []
    const r = await writeChecked({
      expected: '7',
      encode: async () => new ArrayBuffer(1),
      write: async (_d, expected) => (writes.push(expected), { version: '8' }),
      mergeLatest: async () => {
        throw new Error('no merge expected')
      }
    })
    expect(r.version).toBe('8')
    expect(writes).toEqual(['7'])
  })

  it('merges a newer copy and writes again with its version', async () => {
    const writes: (string | null)[] = []
    let merges = 0
    const r = await writeChecked({
      expected: '1',
      encode: async () => new ArrayBuffer(1),
      write: async (_d, expected) => (writes.push(expected), expected === '2' ? { version: '3' } : { conflict: true }),
      mergeLatest: async () => (merges++, '2')
    })
    expect(r.version).toBe('3')
    expect(merges).toBe(1)
    expect(writes).toEqual(['1', '2'])
  })

  it(`gives up after ${SAVE_ATTEMPTS} attempts when the copy keeps changing`, async () => {
    let n = 0
    await expect(
      writeChecked({
        expected: '1',
        encode: async () => new ArrayBuffer(1),
        write: async () => ({ conflict: true }),
        mergeLatest: async () => String(++n + 1)
      })
    ).rejects.toBeInstanceOf(KeepsChangingError)
    expect(n).toBe(SAVE_ATTEMPTS)
  })

  it('keeps both changes when another computer saved between our read and our write', async () => {
    const start = K.createDatabase('T', 'pw', null, kdf)
    K.addEntry(start, start.getDefaultGroup()).fields.set('Title', 'Shared')
    const store = memoryStore(await K.saveDatabase(start))

    // This computer opens the database and adds an entry.
    const first = store.read()
    const mine = await K.openDatabase(first.data, 'pw')
    K.addEntry(mine, mine.getDefaultGroup()).fields.set('Title', 'Mine')

    // Meanwhile another computer saves its own entry.
    const theirs = await K.openDatabase(store.read().data, 'pw')
    K.addEntry(theirs, theirs.getDefaultGroup()).fields.set('Title', 'Theirs')
    await store.write(await K.saveDatabase(theirs), store.read().version)

    // Our save is refused once, merges their copy, then goes through.
    const r = await writeChecked({
      expected: first.version,
      encode: () => K.saveDatabase(mine),
      write: (d, expected) => store.write(d, expected),
      mergeLatest: async () => {
        const latest = store.read()
        await K.mergeFromDisk(mine, latest.data)
        return latest.version
      }
    })
    expect(r.version).toBe(store.read().version)
    expect(titles(await K.openDatabase(store.read().data, 'pw'))).toEqual(['Mine', 'Shared', 'Theirs'])
  })
})
