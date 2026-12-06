import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import { fieldNameProblem, fieldNamesInUse, nextFieldName } from '../src/renderer/src/kdbx/fieldNames'

describe('custom field names (BUG-017)', () => {
  it('names a new field after the free number', () => {
    expect(nextFieldName('Field', [])).toBe('Field')
    expect(nextFieldName('Field', ['Field'])).toBe('Field 2')
    expect(nextFieldName('Field', ['Field', 'Field 2', 'Other'])).toBe('Field 3')
  })

  it('suggests the names used in the database, the most used first, never the internal ones', () => {
    const db = K.createDatabase('T', 'pw', null, { memoryMiB: 1, iterations: 2, parallelism: 1 })
    const add = (fields: Record<string, string>): void => {
      const e = K.addEntry(db, db.getDefaultGroup())
      for (const [k, v] of Object.entries(fields)) e.fields.set(k, v)
    }
    add({ PIN: '1', Account: 'a', KP2A_URL_1: 'https://x', otp: 'otpauth://totp/x?secret=A', _etm_template_uuid: 'x' })
    add({ Account: 'b', KPEX_PASSKEY_USERNAME: 'me' })
    expect(fieldNamesInUse(db)).toEqual(['Account', 'PIN'])
  })

  it('refuses an empty name, a standard field name or one the entry already has', () => {
    expect(fieldNameProblem('  ', [])).toBe('empty')
    expect(fieldNameProblem('Password', [])).toBe('standard')
    expect(fieldNameProblem('PIN ', ['PIN'])).toBe('taken')
    expect(fieldNameProblem('PIN 2', ['PIN'])).toBeNull()
  })
})
