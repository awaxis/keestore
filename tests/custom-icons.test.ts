import { expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'

it('an image already in the database is found again', () => {
  const db = K.createDatabase('x', 'p')
  const id = K.addCustomIcon(db, Uint8Array.from([0x89, 0x50, 0x4e, 0x47]).buffer, 'a')
  expect(K.findCustomIcon(db, Uint8Array.from([0x89, 0x50, 0x4e, 0x47]).buffer)).toBe(id)
  expect(K.findCustomIcon(db, Uint8Array.from([1, 2]).buffer)).toBeNull()
})
