import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import { Vault } from '../src/renderer/src/engine/vault'

const kdf = { memoryMiB: 1, iterations: 1, parallelism: 1 }
const add = (db: K.Kdbx, title: string): void => void db.createEntry(db.getDefaultGroup()).fields.set('Title', title)
const titles = (db: K.Kdbx): string[] => [...db.getDefaultGroup().entries].map((e) => String(e.fields.get('Title'))).sort()
const copy = (b: ArrayBuffer): ArrayBuffer => b.slice(0)

describe('taking a later version as it is (CR-100)', () => {
  let n = 0
  const ask = (v: Vault, request: Record<string, unknown>) => v.handle({ id: ++n, request } as never)
  const setUp = async () => {
    const db = K.createDatabase('Home', 'demo', null, kdf)
    add(db, 'One')
    const older = await K.saveDatabase(db)
    add(db, 'Two')
    const now = await K.saveDatabase(db)
    const v = new Vault()
    await ask(v, { action: 'open', doc: 'd', data: copy(now), password: 'demo', keyFile: null, name: 'x', tree: null, keep: false, key: null })
    return { db, older, now, v, held: () => v.heldDatabase('d')! }
  }

  it('what the restored version lacks goes, where a merge keeps it', async () => {
    const { v, older, held } = await setUp()
    expect(titles(held())).toEqual(['One', 'Two'])
    expect(await ask(v, { action: 'follow', doc: 'd', data: copy(older), expanded: [] })).toMatchObject({ ok: true, value: { ahead: false } })
    expect(titles(held())).toEqual(['One'])
  })

  it('is refused when the database was edited meanwhile, and leaves it', async () => {
    const { v, older, held } = await setUp()
    const asked = ask(v, { action: 'follow', doc: 'd', data: copy(older), expanded: [] })
    await Promise.resolve()
    add(held(), 'Typed')
    expect(await asked).toMatchObject({ ok: false, error: 'changed' })
    expect(titles(held())).toEqual(['One', 'Two', 'Typed'])
  })

  it('is refused with another master key', async () => {
    const { v, held } = await setUp()
    const other = await K.saveDatabase(K.createDatabase('Home', 'other', null, kdf))
    expect(await ask(v, { action: 'follow', doc: 'd', data: other, expanded: [] })).toMatchObject({ ok: false, error: 'other-key' })
    expect(titles(held())).toEqual(['One', 'Two'])
  })
})
