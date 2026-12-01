import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { exportedDefault, registryDefault } from '../src/main/browser/registry'

const exported = (...lines: string[]): Buffer =>
  Buffer.from('\ufeff' + ['Windows Registry Editor Version 5.00', '', ...lines, '', ''].join('\r\n'), 'utf16le')

describe('exportedDefault', () => {
  it('reads accents and other alphabets', () => {
    const file = exported('[HKEY_CURRENT_USER\\Software\\X]', '@="C:\\\\Users\\\\Zoé Łukasz 日本\\\\host.json"')
    expect(exportedDefault(file)).toBe('C:\\Users\\Zoé Łukasz 日本\\host.json')
  })
  it('reads quotes and brackets', () => {
    expect(exportedDefault(exported('[HKEY_CURRENT_USER\\X]', '"other"="1"', '@="a \\"b\\" [c]"'))).toBe('a "b" [c]')
  })
  it('ignores subkeys, other values and other types', () => {
    expect(exportedDefault(exported('[HKEY_CURRENT_USER\\X]', '', '[HKEY_CURRENT_USER\\X\\Y]', '@="no"'))).toBeNull()
    expect(exportedDefault(exported('[HKEY_CURRENT_USER\\X]', '"name"="no"'))).toBeNull()
    expect(exportedDefault(exported('[HKEY_CURRENT_USER\\X]', '@=hex(2):25,00,00,00'))).toBeNull()
    expect(exportedDefault(Buffer.alloc(0))).toBeNull()
  })
})

// The real registry, in a key of its own.
describe.runIf(process.platform === 'win32')('registryDefault', () => {
  const key = `HKCU\\Software\\KeeStore-test-${process.pid}`
  it('reads back an accented path, and null without the key', async () => {
    const value = 'C:\\Users\\Zoé Łukasz\\été\\host.json'
    try {
      execFileSync('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', value, '/f'])
      expect(await registryDefault(key)).toBe(value)
    } finally {
      execFileSync('reg', ['delete', key, '/f'])
    }
    expect(await registryDefault(key)).toBeNull()
  })
})
