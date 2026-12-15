import { createCipheriv, createHash, createHmac, generateKeyPairSync, pbkdf2Sync, randomBytes } from 'node:crypto'
import { crc32, deflateRawSync } from 'node:zlib'
import { argon2id } from 'hash-wasm'
import * as kdbxweb from 'kdbxweb'
import { describe, expect, it } from 'vitest'
import type { EngineReply, ImportContents, ImportLoaded, ImportSummary } from '../src/shared/engine'
import { checkRequest } from '../src/renderer/src/engine/check'
import { Vault } from '../src/renderer/src/engine/vault'
import { createDatabase, saveDatabase } from '../src/renderer/src/kdbx/database'
import { ImportRefused, NeedsPasswordError, read1pux, readApp, readBitwarden, readOpvault, readProton, WrongPasswordError } from '../src/renderer/src/kdbx/importApps'
import { aesCbcDecryptRaw, bitwardenDecrypt, bitwardenKeys } from '../src/renderer/src/kdbx/importCrypto'
import { PK } from '../src/renderer/src/kdbx/passkey'
import { readSettings, SETTINGS_NAME } from '../src/renderer/src/kdbx/ssh'
import { isZip, readZip, ZIP_LIMITS, ZipError } from '../src/renderer/src/kdbx/zip'

// ---------------------------------------------------------------- export files, made here with Node's own tools

const buf = (b: Uint8Array | Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const json = (v: unknown): ArrayBuffer => buf(Buffer.from(JSON.stringify(v)))

interface ZipFile {
  name: string
  data: Buffer | string
  store?: boolean
  /** Sizes to claim instead of the real ones. */
  claim?: number
  flags?: number
}

/** A ZIP file, as zip tools write it. */
function zip(files: ZipFile[]): ArrayBuffer {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const raw = Buffer.from(f.data)
    const packed = f.store ? raw : deflateRawSync(raw)
    const name = Buffer.from(f.name)
    const size = f.claim ?? raw.length
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(f.flags ?? 0, 6)
    local.writeUInt16LE(f.store ? 0 : 8, 8)
    local.writeUInt32LE(crc32(raw), 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(size, 22)
    local.writeUInt16LE(name.length, 26)
    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0)
    dir.writeUInt16LE(20, 4)
    dir.writeUInt16LE(20, 6)
    dir.writeUInt16LE(f.flags ?? 0, 8)
    dir.writeUInt16LE(f.store ? 0 : 8, 10)
    dir.writeUInt32LE(crc32(raw), 16)
    dir.writeUInt32LE(packed.length, 20)
    dir.writeUInt32LE(size, 24)
    dir.writeUInt16LE(name.length, 28)
    dir.writeUInt32LE(offset, 42)
    locals.push(local, name, packed)
    central.push(dir, name)
    offset += 30 + name.length + packed.length
  }
  const dirSize = central.reduce((n, b) => n + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(dirSize, 12)
  end.writeUInt32LE(offset, 16)
  return buf(Buffer.concat([...locals, ...central, end]))
}

interface Keys {
  enc: Buffer
  mac: Buffer
}

const aesRaw = (key: Buffer, iv: Buffer, data: Buffer): Buffer => {
  const c = createCipheriv('aes-256-cbc', key, iv).setAutoPadding(false)
  return Buffer.concat([c.update(data), c.final()])
}

/** 1Password's "opdata01": random padding first, then the plaintext. */
function opdata01(plain: Buffer, keys: Keys): Buffer {
  const padding = randomBytes(16 - (plain.length % 16))
  const header = Buffer.alloc(16)
  header.write('opdata01', 0)
  header.writeBigUInt64LE(BigInt(plain.length), 8)
  const iv = randomBytes(16)
  const body = Buffer.concat([header, iv, aesRaw(keys.enc, iv, Buffer.concat([padding, plain]))])
  return Buffer.concat([body, createHmac('sha256', keys.mac).update(body).digest()])
}
const hashKeys = (plain: Buffer): Keys => {
  const h = createHash('sha512').update(plain).digest()
  return { enc: h.subarray(0, 32), mac: h.subarray(32) }
}

/** A 1Password 7 vault's files: one folder, a login in it, a trashed item, a tombstone and an attachment. */
function opvault(password: string): Map<string, ArrayBuffer> {
  const salt = randomBytes(16)
  const derived = pbkdf2Sync(password, salt, 1000, 64, 'sha512')
  const keys = { enc: derived.subarray(0, 32), mac: derived.subarray(32) }
  const masterPlain = randomBytes(256)
  const overviewPlain = randomBytes(64)
  const master = hashKeys(masterPlain)
  const overview = hashKeys(overviewPlain)
  const b64 = (b: Buffer): string => b.toString('base64')
  const profile = { salt: b64(salt), iterations: 1000, masterKey: b64(opdata01(masterPlain, keys)), overviewKey: b64(opdata01(overviewPlain, keys)) }
  const item = (category: string, o: unknown, d: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => {
    const itemKeys = randomBytes(64)
    const iv = randomBytes(16)
    const ct = aesRaw(master.enc, iv, itemKeys)
    const k = Buffer.concat([iv, ct, createHmac('sha256', master.mac).update(Buffer.concat([iv, ct])).digest()])
    const mine = { enc: itemKeys.subarray(0, 32), mac: itemKeys.subarray(32) }
    return { category, k: b64(k), o: b64(opdata01(Buffer.from(JSON.stringify(o)), overview)), d: b64(opdata01(Buffer.from(JSON.stringify(d)), mine)), created: 1700000000, updated: 1700000100, ...extra }
  }
  const login = item(
    '001',
    { title: 'Forum', url: 'https://forum.example', URLs: [{ u: 'https://forum.example' }, { u: 'https://m.forum.example' }], tags: ['web'] },
    {
      fields: [
        { designation: 'username', name: 'user', type: 'T', value: 'sam' },
        { designation: 'password', name: 'pass', type: 'P', value: 'opv-secret-6620' },
        { name: 'pin', type: 'P', value: '4321' }
      ],
      notesPlain: 'Old forum.',
      sections: [{ fields: [{ k: 'concealed', n: 'TOTP_1', t: 'one-time password', v: 'otpauth://totp/Forum:sam?secret=JBSWY3DPEHPK3PXP' }, { k: 'string', n: 'q1', t: 'Question', v: 'Blue' }] }]
    },
    { folder: 'F1' }
  )
  const note = item('003', { title: 'Wifi codes' }, { notesPlain: 'abc' })
  const trashed = item('001', { title: 'Gone' }, {}, { trashed: true })
  const folders = { F1: { uuid: 'F1', overview: b64(opdata01(Buffer.from(JSON.stringify({ title: 'Web' })), overview)) } }
  const id = 'A'.repeat(32)
  return new Map([
    ['profile.js', buf(Buffer.from(`var profile=${JSON.stringify(profile)};`))],
    ['folders.js', buf(Buffer.from(`loadFolders(${JSON.stringify(folders)});`))],
    ['band_A.js', buf(Buffer.from(`ld(${JSON.stringify({ [id]: login, ['B'.repeat(32)]: note, ['C'.repeat(32)]: trashed, ['D'.repeat(32)]: { category: '099' } })});`))],
    [`${id}_${'E'.repeat(32)}.attachment`, new ArrayBuffer(0)]
  ])
}

/** Bitwarden's "2.iv|data|mac". */
function bitwardenEncrypt(text: string, keys: Keys): string {
  const iv = randomBytes(16)
  const c = createCipheriv('aes-256-cbc', keys.enc, iv)
  const data = Buffer.concat([c.update(text), c.final()])
  const mac = createHmac('sha256', keys.mac).update(Buffer.concat([iv, data])).digest()
  return `2.${iv.toString('base64')}|${data.toString('base64')}|${mac.toString('base64')}`
}
const stretch = (key: Buffer): Keys => ({
  enc: createHmac('sha256', key).update(Buffer.from('enc\x01', 'latin1')).digest(),
  mac: createHmac('sha256', key).update(Buffer.from('mac\x01', 'latin1')).digest()
})

const passkey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'der', type: 'pkcs8' })

const BITWARDEN = {
  encrypted: false,
  folders: [{ id: 'f1', name: 'Work/Servers' }],
  items: [
    {
      type: 1,
      name: 'Git',
      folderId: 'f1',
      notes: 'n',
      login: {
        username: 'dev',
        password: 'bw-secret-3390',
        totp: 'JBSWY3DPEHPK3PXP',
        uris: [{ uri: 'https://git.example' }, { uri: 'https://git2.example' }],
        fido2Credentials: [{ credentialId: '2c9ee8f2-5b8a-4b0e-9e2a-7a0c6e1d3f44', keyValue: passkey.toString('base64'), rpId: 'git.example', userName: 'dev', userHandle: 'dXNlcg' }]
      },
      fields: [
        { name: 'Recovery', value: 'r-77', type: 1 },
        { name: 'Linked', value: null, type: 3, linkedId: 100 },
        { name: 'Plain', value: 'p', type: 0 }
      ],
      creationDate: '2024-01-02T03:04:05.000Z',
      revisionDate: '2024-02-02T03:04:05.000Z'
    },
    { type: 3, name: 'Visa', card: { cardholderName: 'S M', brand: 'Visa', number: '4111111111111111', expMonth: '3', expYear: '2030', code: '123' } },
    { type: 5, name: 'Server key', sshKey: { privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----', publicKey: 'ssh-ed25519 AAAA', keyFingerprint: 'SHA256:x' } },
    { type: 2, name: 'Old', deletedDate: '2024-03-01T00:00:00.000Z' }
  ]
}

async function protectedBitwarden(password: string, kdf: 'pbkdf2' | 'argon2id'): Promise<ArrayBuffer> {
  const salt = 'c2FsdHNhbHRzYWx0'
  let key: Buffer
  let head: Record<string, unknown>
  if (kdf === 'pbkdf2') {
    key = pbkdf2Sync(password, salt, 5000, 32, 'sha256')
    head = { kdfType: 0, kdfIterations: 5000 }
  } else {
    const s = createHash('sha256').update(salt).digest()
    key = Buffer.from(await argon2id({ password, salt: s, parallelism: 1, iterations: 2, memorySize: 1024, hashLength: 32, outputType: 'binary' }))
    head = { kdfType: 1, kdfIterations: 2, kdfMemory: 1, kdfParallelism: 1 }
  }
  const keys = stretch(key)
  return json({ encrypted: true, passwordProtected: true, salt, ...head, encKeyValidation_DO_NOT_EDIT: bitwardenEncrypt('validation', keys), data: bitwardenEncrypt(JSON.stringify(BITWARDEN), keys) })
}

const ONE_PUX = {
  accounts: [
    {
      attrs: { accountName: 'Me' },
      vaults: [
        {
          attrs: { name: 'Personal' },
          items: [
            {
              categoryUuid: '001',
              state: 'active',
              createdAt: 1700000000,
              updatedAt: 1700000500,
              overview: { title: 'Shop', urls: [{ url: 'https://shop.example' }], tags: ['buy'] },
              details: {
                loginFields: [
                  { designation: 'username', value: 'me@shop', fieldType: 'E' },
                  { designation: 'password', value: 'pux-secret-1188', fieldType: 'P' }
                ],
                notesPlain: 'Note',
                sections: [{ fields: [{ title: 'one-time password', id: 'TOTP_x', value: { totp: 'otpauth://totp/Shop?secret=JBSWY3DPEHPK3PXP' } }, { title: 'PIN', value: { concealed: '9999' } }, { title: 'Expires', value: { monthYear: 203012 } }] }]
              }
            },
            { categoryUuid: '006', state: 'active', overview: { title: 'Scan' }, details: { documentAttributes: { fileName: 'scan.pdf', documentId: 'doc1' } } },
            { categoryUuid: '114', state: 'active', overview: { title: 'Laptop' }, details: { sections: [{ fields: [{ title: 'private key', value: { sshKey: { privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nxyz\n-----END OPENSSH PRIVATE KEY-----' } } }] }] } },
            { categoryUuid: '001', state: 'archived', overview: { title: 'Archived' }, details: {} },
            { categoryUuid: '002', state: 'active', overview: { title: 'Card' }, details: { sections: [{ fields: [{ title: 'number', value: { creditCardNumber: '4111' } }, { title: 'scan', value: { file: { fileName: 'card.png', documentId: 'missing' } } }] }] } }
          ]
        }
      ]
    }
  ]
}

const PROTON = {
  encrypted: false,
  vaults: {
    v1: {
      name: 'Personal',
      items: [
        {
          state: 1,
          createTime: 1700000000,
          modifyTime: 1700000001,
          data: {
            type: 'login',
            metadata: { name: 'Mail', note: 'n' },
            content: { itemEmail: 'me@proton.me', itemUsername: 'me', password: 'pp-secret-4417', urls: ['https://mail.example'], totpUri: 'otpauth://totp/Mail?secret=JBSWY3DPEHPK3PXP', passkeys: [{}] },
            extraFields: [{ fieldName: 'Code', type: 'hidden', data: { content: 'c-1' } }]
          }
        },
        { state: 1, data: { type: 'creditCard', metadata: { name: 'Card' }, content: { cardholderName: 'Me', number: '4111', verificationNumber: '321', expirationDate: '2030-01' } } },
        { state: 1, aliasEmail: 'x@alias.example', data: { type: 'alias', metadata: { name: '' }, content: {} } },
        { state: 2, data: { type: 'note', metadata: { name: 'Bin' }, content: {} } }
      ]
    }
  }
}

const field = (e: { fields: { key: string; value: string; protected: boolean }[] }, key: string): { value: string; protected: boolean } | undefined => {
  const f = e.fields.find((x) => x.key === key)
  return f && { value: f.value, protected: f.protected }
}

// ---------------------------------------------------------------- tests

describe('ZIP reader (CR-064)', () => {
  it('reads stored and deflated files, and only those wanted', async () => {
    const data = zip([{ name: 'a.txt', data: 'hello', store: true }, { name: 'dir/', data: '', store: true }, { name: 'dir/b.json', data: '{"x":1}'.repeat(100) }])
    expect(isZip(data)).toBe(true)
    expect(isZip(json({}))).toBe(false)
    const files = await readZip(data)
    expect([...files.keys()]).toEqual(['a.txt', 'dir/b.json'])
    expect(Buffer.from(files.get('dir/b.json')!).toString()).toBe('{"x":1}'.repeat(100))
    expect([...(await readZip(data, (n) => n.endsWith('.json'))).keys()]).toEqual(['dir/b.json'])
  })

  it('refuses encrypted files, bombs, lying sizes and damage', async () => {
    await expect(readZip(zip([{ name: 'a', data: 'x', flags: 1 }]))).rejects.toThrow(ZipError)
    // Over a megabyte unpacked, more than 100 times its packed size.
    const bomb = Buffer.alloc(ZIP_LIMITS.smallEntry * 4)
    await expect(readZip(zip([{ name: 'bomb', data: bomb }]))).rejects.toThrow(/too much/)
    await expect(readZip(zip([{ name: 'a', data: 'x'.repeat(1000), claim: 10 }]))).rejects.toThrow(ZipError)
    await expect(readZip(zip([{ name: 'a', data: 'x'.repeat(1000), claim: 5000 }]))).rejects.toThrow(ZipError)
    await expect(readZip(new ArrayBuffer(40))).rejects.toThrow(ZipError)
    const cut = zip([{ name: 'a', data: 'x'.repeat(5000) }]).slice(0, 60)
    await expect(readZip(cut)).rejects.toThrow(ZipError)
  })
})

describe('decryption of exports (CR-064)', () => {
  it('decrypts AES-CBC without padding', async () => {
    const key = randomBytes(32)
    const iv = randomBytes(16)
    const plain = randomBytes(64)
    expect(Buffer.from(await aesCbcDecryptRaw(key, iv, aesRaw(key, iv, plain)))).toEqual(plain)
  })

  it('makes Bitwarden keys with PBKDF2 and Argon2id, and checks the MAC', async () => {
    const keys = await bitwardenKeys('pw', { salt: 's@x', kdfType: 0, kdfIterations: 1000 })
    const expected = stretch(pbkdf2Sync('pw', 's@x', 1000, 32, 'sha256'))
    expect(Buffer.from(keys.enc)).toEqual(expected.enc)
    expect(await bitwardenDecrypt(bitwardenEncrypt('héllo', expected), keys)).toBe('héllo')
    const other = stretch(randomBytes(32))
    await expect(bitwardenDecrypt(bitwardenEncrypt('x', other), keys)).rejects.toThrow(WrongPasswordError)
    await expect(bitwardenKeys('pw', { salt: 's', kdfType: 1, kdfIterations: 3, kdfMemory: 100000 })).rejects.toThrow(WrongPasswordError)
    await expect(bitwardenKeys('pw', { salt: 's', kdfType: 7, kdfIterations: 3 })).rejects.toThrow(WrongPasswordError)
  })
})

describe('1Password imports (CR-064)', () => {
  it('reads a .1pux export: fields, one-time password, documents, SSH keys, kinds as tags', async () => {
    const data = zip([
      { name: 'export.attributes', data: '{}' },
      { name: 'export.data', data: JSON.stringify(ONE_PUX) },
      { name: 'files/doc1__scan.pdf', data: '%PDF-1.4' }
    ])
    const r = await read1pux(data)
    expect(r.kinds).toEqual({ Login: 1, Document: 1, 'SSH Key': 1, 'Credit Card': 1 })
    expect(r.left).toEqual({ archived: 1, deleted: 0 })
    expect(r.lost).toEqual({ attachments: 1, passkeys: 0 })
    const [shop, scan, laptop, card] = r.entries
    expect(shop).toMatchObject({ path: ['Personal'], title: 'Shop', username: 'me@shop', password: 'pux-secret-1188', url: 'https://shop.example', notes: 'Note', tags: ['buy'] })
    expect(shop.created?.getTime()).toBe(1700000000 * 1000)
    expect(field(shop, 'otp')).toEqual({ value: 'otpauth://totp/Shop?secret=JBSWY3DPEHPK3PXP', protected: true })
    expect(field(shop, 'PIN')).toEqual({ value: '9999', protected: true })
    expect(field(shop, 'Expires')?.value).toBe('12/2030')
    expect(scan.tags).toEqual(['Document'])
    expect(scan.attachments.map((a) => [a.name, Buffer.from(a.data).toString()])).toEqual([['scan.pdf', '%PDF-1.4']])
    expect(laptop.attachments.map((a) => a.name)).toEqual(['Laptop.key', SETTINGS_NAME])
    expect(readSettings(laptop.attachments)).toMatchObject({ addAtOpen: false, removeAtClose: false })
    expect(field(card, 'number')).toEqual({ value: '4111', protected: true })
  })

  it('refuses a ZIP file that is not a 1pux export', async () => {
    await expect(read1pux(zip([{ name: 'other.txt', data: 'x' }]))).rejects.toMatchObject({ reason: 'not-format' })
    await expect(read1pux(json({}))).rejects.toMatchObject({ reason: 'damaged' })
  })

  it('reads a .opvault vault with its master password', async () => {
    const files = opvault('correct horse')
    await expect(readOpvault(files, null)).rejects.toThrow(NeedsPasswordError)
    await expect(readOpvault(files, 'wrong')).rejects.toThrow(WrongPasswordError)
    const r = await readOpvault(files, 'correct horse')
    expect(r.kinds).toEqual({ Login: 1, 'Secure Note': 1 })
    expect(r.left).toEqual({ archived: 0, deleted: 1 })
    expect(r.lost.attachments).toBe(1)
    expect(r.encrypted).toBe(true)
    const forum = r.entries.find((e) => e.title === 'Forum')!
    expect(forum).toMatchObject({ path: ['Web'], username: 'sam', password: 'opv-secret-6620', url: 'https://forum.example', notes: 'Old forum.', tags: ['web'] })
    expect(field(forum, 'pin')).toEqual({ value: '4321', protected: true })
    expect(field(forum, 'otp')?.value).toMatch(/^otpauth:/)
    expect(field(forum, 'Question')?.value).toBe('Blue')
    expect(field(forum, 'KP2A_URL')?.value).toBe('https://m.forum.example')
    expect(r.entries.find((e) => e.title === 'Wifi codes')).toMatchObject({ path: [], tags: ['Secure Note'], notes: 'abc' })
    await expect(readOpvault(new Map([['band_0.js', new ArrayBuffer(1)]]), 'x')).rejects.toMatchObject({ reason: 'not-format' })
  })
})

describe('Bitwarden imports (CR-064)', () => {
  it('reads a plain JSON export: logins, passkeys, cards, SSH keys, folders, trash', async () => {
    const r = await readBitwarden(json(BITWARDEN), null)
    expect(r.kinds).toEqual({ Login: 1, Card: 1, 'SSH Key': 1 })
    expect(r.encrypted).toBe(false)
    expect(r.left.deleted).toBe(1)
    const [git, visa, ssh] = r.entries
    expect(git).toMatchObject({ path: ['Work', 'Servers'], username: 'dev', password: 'bw-secret-3390', url: 'https://git.example', tags: [] })
    expect(git.modified?.toISOString()).toBe('2024-02-02T03:04:05.000Z')
    expect(field(git, 'Recovery')).toEqual({ value: 'r-77', protected: true })
    expect(field(git, 'Linked')).toBeUndefined()
    expect(field(git, 'Plain')).toEqual({ value: 'p', protected: false })
    expect(field(git, 'TimeOtp-Secret-Base32')?.value ?? field(git, 'otp')?.value).toBeTruthy()
    expect(field(git, PK.CREDENTIAL_ID)?.value).toBe('LJ7o8luKSw6eKnoMbh0_RA')
    expect(field(git, PK.RELYING_PARTY)?.value).toBe('git.example')
    expect(field(git, PK.PRIVATE_KEY)?.value).toContain('-----BEGIN PRIVATE KEY-----')
    expect(field(visa, 'Card Number')).toEqual({ value: '4111111111111111', protected: true })
    expect(field(visa, 'Expiration')?.value).toBe('03/2030')
    expect(visa.tags).toEqual(['Card'])
    expect(ssh.attachments[0].name).toBe('Server key.key')
    expect(field(ssh, 'Public Key')?.value).toBe('ssh-ed25519 AAAA')
  })

  it('opens password-protected exports (PBKDF2 and Argon2id), refuses account-encrypted ones', async () => {
    for (const kdf of ['pbkdf2', 'argon2id'] as const) {
      const data = await protectedBitwarden('export-pw', kdf)
      await expect(readBitwarden(data, null)).rejects.toThrow(NeedsPasswordError)
      await expect(readBitwarden(data, 'nope')).rejects.toThrow(WrongPasswordError)
      expect(await readBitwarden(data, 'export-pw')).toMatchObject({ encrypted: true, entries: { length: 3 } })
    }
    await expect(readBitwarden(json({ encrypted: true, encKeyValidation_DO_NOT_EDIT: '2.x', data: '2.y' }), 'pw')).rejects.toMatchObject({ reason: 'account-encrypted' })
    await expect(readBitwarden(json({ hello: 1 }), null)).rejects.toMatchObject({ reason: 'not-format' })
    await expect(readBitwarden(buf(Buffer.from('title,password')), null)).rejects.toBeInstanceOf(ImportRefused)
  })
})

describe('Proton Pass imports (CR-064)', () => {
  it('reads data.json in a ZIP file or alone, and leaves the trash', async () => {
    for (const data of [zip([{ name: 'Proton Pass/data.json', data: JSON.stringify(PROTON) }]), json(PROTON)]) {
      const r = await readProton(data)
      expect(r.kinds).toEqual({ Login: 1, 'Credit Card': 1, Alias: 1 })
      expect(r.left.deleted).toBe(1)
      expect(r.lost.passkeys).toBe(1)
      const [mail, card, alias] = r.entries
      expect(mail).toMatchObject({ path: ['Personal'], username: 'me', password: 'pp-secret-4417', url: 'https://mail.example' })
      expect(field(mail, 'Email')?.value).toBe('me@proton.me')
      expect(field(mail, 'Code')).toEqual({ value: 'c-1', protected: true })
      expect(field(mail, 'otp')?.value).toMatch(/^otpauth:/)
      expect(field(card, 'Security Code')).toEqual({ value: '321', protected: true })
      expect(alias.username).toBe('x@alias.example')
    }
  })

  it('refuses PGP-encrypted exports', async () => {
    await expect(readProton(zip([{ name: 'Proton Pass/data.pgp', data: 'x' }]))).rejects.toMatchObject({ reason: 'pgp' })
    await expect(readProton(buf(Buffer.from('-----BEGIN PGP MESSAGE-----\n')))).rejects.toMatchObject({ reason: 'pgp' })
    await expect(readProton(json({ encrypted: true, vaults: {} }))).rejects.toMatchObject({ reason: 'pgp' })
  })

  it('gives entries without a title their host or user name', async () => {
    const r = await readApp('proton', [{ name: 'data.json', data: json(PROTON) }], null, '(no title)')
    expect(r.entries[2].title).toBe('x@alias.example')
  })
})

describe('vault engine: app imports (CR-064)', () => {
  let seq = 0
  const as = async <T = unknown>(vault: Vault, client: string, request: unknown): Promise<EngineReply & { value?: T }> =>
    (await vault.handle({ id: ++seq, request }, 'window', client)) as EngineReply & { value?: T }
  const forWindow = async <T = unknown>(vault: Vault, client: string, request: unknown): Promise<EngineReply & { value?: T }> =>
    (await vault.handle({ id: ++seq, request, as: client })) as EngineReply & { value?: T }

  const setUp = async (kind: string, data: ArrayBuffer): Promise<{ vault: Vault; token: string }> => {
    const vault = new Vault()
    const db = createDatabase('T', 'master', null, { memoryMiB: 1, iterations: 2, parallelism: 1 })
    expect((await as(vault, 'w1', { action: 'open', doc: 'd1', data: await saveDatabase(db), password: 'master', keyFile: null, key: null, name: 'd1', tree: null, keep: false })).ok).toBe(true)
    const loaded = await forWindow<ImportLoaded>(vault, 'w1', { action: 'importLoad', kind, name: 'export.json', files: [{ name: 'export.json', data }] })
    return { vault, token: loaded.value!.token }
  }

  it('asks for the password, says when it is wrong, then imports with attachments and passkeys', async () => {
    const { vault, token } = await setUp('bitwarden', await protectedBitwarden('export-pw', 'pbkdf2'))
    expect(await as(vault, 'w2', { action: 'importRead', token, password: null, keyFile: null })).toMatchObject({ ok: false, error: 'unknown-item' })
    // Nothing read yet: nothing to import.
    expect(await as(vault, 'w1', { action: 'importRun', token, doc: 'd1', group: null, csv: null })).toMatchObject({ ok: false, error: 'bad-request' })
    expect((await as<ImportContents>(vault, 'w1', { action: 'importRead', token, password: null, keyFile: null })).value!.state).toBe('needs-password')
    expect((await as<ImportContents>(vault, 'w1', { action: 'importRead', token, password: 'no', keyFile: null })).value!.state).toBe('wrong-password')
    const contents = (await as<ImportContents>(vault, 'w1', { action: 'importRead', token, password: 'export-pw', keyFile: null })).value!
    expect(contents).toMatchObject({ state: 'ready', refusal: null, entries: 3, left: { deleted: 1 } })
    expect(contents.kinds.map((k) => k.kind).sort()).toEqual(['Card', 'Login', 'SSH Key'])
    // No secret goes back to the window.
    expect(JSON.stringify(contents)).not.toContain('bw-secret-3390')
    // A CSV preview doesn't apply to this file.
    expect(await as(vault, 'w1', { action: 'importPreview', token, options: {}, mapping: null })).toMatchObject({ ok: false })
    const summary = (await as<ImportSummary>(vault, 'w1', { action: 'importRun', token, doc: 'd1', group: null, csv: null })).value!
    // An encrypted export isn't a file to delete.
    expect(summary).toMatchObject({ entries: 3, inClear: false })
    const db = vault.heldDatabase('d1')!
    const top = db.getDefaultGroup().groups.find((g) => g.uuid.id === summary.group)!
    const entries = [...top.allEntries()]
    const git = entries.find((e) => e.fields.get('Title') === 'Git')!
    expect(git.parentGroup?.name).toBe('Servers')
    expect((git.fields.get('Password') as kdbxweb.ProtectedValue).getText()).toBe('bw-secret-3390')
    expect(git.fields.get(PK.PRIVATE_KEY)).toBeInstanceOf(kdbxweb.ProtectedValue)
    const ssh = entries.find((e) => e.fields.get('Title') === 'Server key')!
    expect([...ssh.binaries.keys()].sort()).toEqual([SETTINGS_NAME, 'Server key.key'])
    // The file is forgotten.
    expect(await as(vault, 'w1', { action: 'importRead', token, password: null, keyFile: null })).toMatchObject({ ok: false, error: 'unknown-item' })
  })

  it('says why a file is refused', async () => {
    const { vault, token } = await setUp('proton', zip([{ name: 'a/data.pgp', data: 'x' }]))
    expect((await as<ImportContents>(vault, 'w1', { action: 'importRead', token, password: null, keyFile: null })).value).toMatchObject({ state: 'refused', refusal: 'pgp', entries: 0 })
    const other = await setUp('1pux', buf(Buffer.from('not a zip')))
    expect((await as<ImportContents>(other.vault, 'w1', { action: 'importRead', token: other.token, password: null, keyFile: null })).value).toMatchObject({ state: 'refused', refusal: 'damaged' })
  })

  it('checks the shapes of app import requests', () => {
    expect(checkRequest({ action: 'importRead', token: 't', password: 'p', keyFile: null })).not.toBeNull()
    expect(checkRequest({ action: 'importRead', token: 't' })).toBeNull()
    expect(checkRequest({ action: 'importLoad', kind: 'opvault', name: 'v', files: [{ name: 'profile.js', data: new ArrayBuffer(1) }, { name: 'x.attachment', data: new ArrayBuffer(0) }] })).not.toBeNull()
    expect(checkRequest({ action: 'importLoad', kind: 'opvault', name: 'v', files: [{ name: 'profile.js', data: 'x' }] })).toBeNull()
  })
})
