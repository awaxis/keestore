// CR-075: the device keys file, one record per service. A record from an earlier version (device-key.json, one
// record whatever its service) is moved over at first read; services are told apart by their origin. The secret
// store is the tests' stand-in (KEESTORE_FAKE_SECRET_STORE): the Keychain is never touched.
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const userData = mkdtempSync(join(tmpdir(), 'keestore-device-keys-'))
process.env.KEESTORE_FAKE_SECRET_STORE = '1'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => userData },
  safeStorage: Object.fromEntries(
    ['isAsyncEncryptionAvailable', 'encryptStringAsync', 'decryptStringAsync', 'isEncryptionAvailable', 'encryptString', 'decryptString'].map((name) => [
      name,
      () => {
        throw new Error('real secret store used')
      }
    ])
  )
}))

/** A record as the stand-in store would have written it: the PKCS#8 key, base64, "encrypted" as fake:<base64>. */
function oldRecord(service: string, deviceId: string): Record<string, unknown> {
  const der = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
  return { v: 1, service, email: 'ada@example.org', deviceId, deviceName: 'Desk', key: Buffer.from(`fake:${Buffer.from(der).toString('base64')}`).toString('base64') }
}

// Written before the module is loaded: an earlier version's single record.
writeFileSync(join(userData, 'device-key.json'), JSON.stringify(oldRecord('https://share.keestore.app', 'OldDeviceId_0123456789')), { mode: 0o600 })
const keys = await import('../src/main/deviceKey')

const keyOf = (origin: string): string => JSON.parse(readFileSync(join(userData, 'device-keys.json'), 'utf8')).devices[origin].key

afterEach(() => {
  process.env.KEESTORE_FAKE_SECRET_STORE = '1'
})

describe('device keys', () => {
  it('moves the earlier record into its service, still signing, and deletes the old file', async () => {
    expect(keys.currentDevice('https://share.keestore.app')).toMatchObject({ deviceId: 'OldDeviceId_0123456789', deviceName: 'Desk' })
    expect(existsSync(join(userData, 'device-key.json'))).toBe(false)
    const file = JSON.parse(readFileSync(join(userData, 'device-keys.json'), 'utf8'))
    expect(Object.keys(file.devices)).toEqual(['https://share.keestore.app'])
    expect(file.devices['https://share.keestore.app'].v).toBeUndefined()
    expect(await keys.signRequest('https://share.keestore.app', 'GET', '/api/account', null)).toMatch(/^KeeStore-Device OldDeviceId_0123456789:/)
  })

  it('tells services apart by origin: a trailing slash or an upper-case host is the same one', async () => {
    expect(keys.serviceKey('https://Share.KeeStore.app/')).toBe('https://share.keestore.app')
    expect(keys.serviceKey('http://localhost:5180')).toBe('http://localhost:5180')
    expect(keys.serviceKey('https://share.keestore.app:443')).toBe('https://share.keestore.app')
    expect(keys.currentDevice('https://SHARE.keestore.app/')?.deviceId).toBe('OldDeviceId_0123456789')
    expect(keys.currentDevice('http://localhost:5180')).toBeNull()
    expect(await keys.signRequest('http://localhost:5180', 'GET', '/api/account', null)).toBeNull()
  })

  it('saves, renames and forgets one service without touching another', async () => {
    const { privateKey } = generateKeyPairSync('ed25519')
    await keys.saveDevice({ service: 'http://localhost:5180', email: 'dev@example.org', deviceId: 'LocalDeviceId_012345678', deviceName: 'Dev' }, privateKey)
    keys.renameCurrentDevice('http://localhost:5180', 'Dev box')
    keys.keepAccount('http://localhost:5180', { limits: { maxBytes: 1, maxExpires: 2, maxViews: 3, maxDevices: 4 }, name: 'Ada' })
    expect(keys.currentDevice('http://localhost:5180')).toMatchObject({ deviceName: 'Dev box', limits: { maxViews: 3 } })
    expect(keys.currentDevice('https://share.keestore.app')).toMatchObject({ deviceName: 'Desk' })
    expect(keys.currentDevice('https://share.keestore.app')?.limits).toBeUndefined()
    keys.forgetDevice('http://localhost:5180')
    expect(keys.currentDevice('http://localhost:5180')).toBeNull()
    expect(keys.currentDevice('https://share.keestore.app')?.deviceId).toBe('OldDeviceId_0123456789')
    // Forgetting a service without a record changes nothing.
    keys.forgetDevice('https://elsewhere.test')
    expect(Object.keys(JSON.parse(readFileSync(join(userData, 'device-keys.json'), 'utf8')).devices)).toEqual(['https://share.keestore.app'])
  })
  it('encrypts the key again when the secret store asks it (its key changed), and still signs', async () => {
    const before = Buffer.from(keyOf('https://share.keestore.app'), 'base64').toString()
    expect(before).toMatch(/^fake:/)
    process.env.KEESTORE_FAKE_SECRET_STORE = 'rotate'
    expect(await keys.signRequest('https://share.keestore.app', 'GET', '/api/account', null)).toMatch(/^KeeStore-Device OldDeviceId_0123456789:/)
    const after = Buffer.from(keyOf('https://share.keestore.app'), 'base64').toString()
    expect(after).toMatch(/^fake2:/)
    // The same private key, kept with the new store key.
    expect(Buffer.from(after.slice(6), 'base64').toString()).toBe(Buffer.from(before.slice(5), 'base64').toString())
    expect(await keys.signRequest('https://share.keestore.app', 'GET', '/api/account', null)).toMatch(/^KeeStore-Device OldDeviceId_0123456789:/)
  })
})
