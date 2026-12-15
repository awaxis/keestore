import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { zipAes } from '../src/main/zipAes'

describe('AES-256 ZIP (CR-066)', () => {
  it('writes WinZip AE-2 files that libarchive opens with the password only', () => {
    const data = Buffer.from('Title,Password\nA,ünï-secret\n'.repeat(500))
    const zip = zipAes([{ name: 'export é.csv', data }], 'pässword 1')
    // Encrypted: no trace of the content.
    expect(zip.includes(Buffer.from('ünï-secret'))).toBe(false)
    expect(zip.readUInt16LE(8)).toBe(99)
    if (!existsSync('/usr/bin/bsdtar')) return
    const dir = mkdtempSync(join(tmpdir(), 'keestore-zip-'))
    const file = join(dir, 'x.zip')
    writeFileSync(file, zip)
    expect(execFileSync('/usr/bin/bsdtar', ['-xOf', file, '--passphrase', 'pässword 1'])).toEqual(data)
    expect(() => execFileSync('/usr/bin/bsdtar', ['-xOf', file, '--passphrase', 'wrong'], { stdio: 'pipe' })).toThrow()
  })
})

