import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import { isKdbx4Argon2 } from '../src/shared/hosted'
import * as kdbxweb from 'kdbxweb'

describe('a copy for the account (CR-100)', () => {
  const make = (): K.Kdbx => K.createDatabase('Home', 'demo', null, { memoryMiB: 1, iterations: 1, parallelism: 1 })
  it('uses Argon2 and opens with the same password; the database stays as it is', async () => {
    for (const old of ['kdbx3', 'aes', 'argon2']) {
      const db = make()
      if (old === 'kdbx3') db.setVersion(3)
      if (old === 'aes') db.setKdf(kdbxweb.Consts.KdfId.Aes)
      const before = [K.formatVersion(db), K.databaseSettings(db).kdf]
      const copy = await K.strongCopy(db)
      expect(isKdbx4Argon2(new Uint8Array(copy))).toBe(true)
      expect([K.formatVersion(db), K.databaseSettings(db).kdf]).toEqual(before)
      const opened = await K.openDatabase(copy, 'demo')
      expect(opened.meta.name).toBe('Home')
      await expect(K.openDatabase(copy, 'other')).rejects.toThrow()
    }
  })
})
