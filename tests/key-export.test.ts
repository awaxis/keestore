import { expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const file = new Uint8Array(40).fill(7).buffer
for (const [what, password, keyFile] of [
  ['a password', 'pâss', null],
  ['a key file', '', file],
  ['both', 'pâss', file]
] as [string, string, ArrayBuffer | null][]) {
  it(`unlocks with the exported key of ${what}`, async () => {
    const db = K.createDatabase('T', password, keyFile, kdf)
    await db.credentials.ready
    const data = await K.saveDatabase(db)
    const key = K.exportKey(db)
    if (password) expect(Buffer.from(key).includes(Buffer.from(password))).toBe(false)
    const again = await K.openDatabase(data, K.importKey(key))
    expect(again.meta.name).toBe('T')
    expect(new Uint8Array(key).every((b) => b === 0)).toBe(true)
    // The database it opens can be saved, and exported again.
    const saved = await K.saveDatabase(again)
    await expect(K.openDatabase(saved, password, keyFile)).resolves.toBeTruthy()
    await expect(K.openDatabase(saved, K.importKey(K.exportKey(again)))).resolves.toBeTruthy()
  })
}
it('refuses the key of before a change', async () => {
  const db = K.createDatabase('T', 'a', null, kdf)
  await db.credentials.ready
  const key = K.exportKey(db)
  await K.changeMasterKey(db, 'b', 'keep')
  const data = await K.saveDatabase(db)
  await expect(K.openDatabase(data, K.importKey(key))).rejects.toThrow(K.WrongKeyError)
})
