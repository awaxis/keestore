import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import { addEntry, createDatabase, fieldText, StdField } from '../src/renderer/src/kdbx/database'
import { b64url, hasPasskey, PASSKEY_TAG, passkeyInfo, PK } from '../src/renderer/src/kdbx/passkey'
import { FieldRefs } from '../src/renderer/src/kdbx/fieldRefs'
import { loginJson } from '../src/renderer/src/kdbx/browser'
import { addPasskeyEntry, HELPER_FIELD, passkeyFileName, PasskeyFileError, putPasskey, readPasskeyFile, writePasskeyFile } from '../src/renderer/src/kdbx/passkeyFile'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

async function pem(alg: 'ec' | 'ed25519' = 'ec'): Promise<string> {
  const pair =
    alg === 'ec'
      ? ((await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair)
      : ((await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair)
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
  const b64 = Buffer.from(der).toString('base64').replace(/(.{64})/g, '$1\n')
  return `-----BEGIN PRIVATE KEY-----\n${b64.trim()}\n-----END PRIVATE KEY-----`
}

const enc = (o: unknown): ArrayBuffer => new TextEncoder().encode(typeof o === 'string' ? o : JSON.stringify(o)).buffer as ArrayBuffer

async function file(over: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return {
    relyingParty: 'example.com',
    url: 'https://example.com/login',
    username: 'me@example.com',
    credentialId: b64url(crypto.getRandomValues(new Uint8Array(16))),
    userHandle: b64url(new TextEncoder().encode('user-1234')),
    privateKey: await pem(),
    ...over
  }
}

async function problem(data: ArrayBuffer): Promise<string> {
  try {
    await readPasskeyFile(data)
    return 'read'
  } catch (err) {
    if (err instanceof PasskeyFileError) return err.problem
    throw err
  }
}

describe('.passkey files (CR-067)', () => {
  it('reads a file as KeePassXC writes it: indented, keys in its order, a BOM, the site in capitals', async () => {
    const f = await file({ relyingParty: 'Example.COM' })
    const read = await readPasskeyFile(enc('﻿' + JSON.stringify(f, null, 4)))
    expect(read).toEqual({ ...f, relyingParty: 'example.com' })
  })

  it('reads Ed25519 keys and localhost', async () => {
    expect((await readPasskeyFile(enc(await file({ privateKey: await pem('ed25519'), relyingParty: 'localhost' })))).relyingParty).toBe('localhost')
  })

  it('takes an empty user handle and user name', async () => {
    const read = await readPasskeyFile(enc(await file({ userHandle: '', username: '' })))
    expect(read.userHandle).toBe('')
  })

  it('reads what KeePassHelper asks to keep, with its backup flags (CR-087)', async () => {
    const f = await file()
    const helper = (FLAGS: string[]): ArrayBuffer =>
      enc({ CREDENTIAL_ID: f.credentialId, RELYING_PARTY: f.relyingParty, USER_HANDLE: f.userHandle, USERNAME: f.username, FLAGS, CREATE_BY: 'KPH@1.0.7', PRIVATE_KEY_PEM: f.privateKey })
    const read = await readPasskeyFile(helper(['AT', 'UP', 'UV', 'BE']))
    expect(read).toMatchObject({ ...f, url: '', backup: { eligible: true, state: false } })
    const db = await createDatabase('Test', 'pw', null, fastKdf)
    const e = addPasskeyEntry(db, db.getDefaultGroup(), read)
    expect([fieldText(e, PK.FLAG_BE), fieldText(e, PK.FLAG_BS), fieldText(e, StdField.URL)]).toEqual(['1', '0', 'https://example.com'])
    // Its own text too, protected, where the extension finds it.
    expect(e.fields.get(HELPER_FIELD)).toBeInstanceOf(kdbxweb.ProtectedValue)
    expect(JSON.parse(fieldText(e, HELPER_FIELD))).toMatchObject({ CREDENTIAL_ID: f.credentialId, PRIVATE_KEY_PEM: f.privateKey })
    expect((await loginJson(e, new FieldRefs(db))).stringFields).toEqual([{ [HELPER_FIELD]: read.helperText }])
    putPasskey(e, read)
    expect(e.fields.has(`${HELPER_FIELD} 2`)).toBe(false)
    putPasskey(e, { ...read, credentialId: 'AAAA', helperText: '{"CREDENTIAL_ID":"AAAA"}' })
    expect(fieldText(e, HELPER_FIELD)).toBe(read.helperText)
    expect(fieldText(e, `${HELPER_FIELD} 2`)).toContain('AAAA')
    // KeePassXC's files add no such field.
    const plain = addPasskeyEntry(db, db.getDefaultGroup(), await readPasskeyFile(enc(f)))
    expect([...plain.fields.keys()].some((k) => k.startsWith('KPH'))).toBe(false)
    expect((await readPasskeyFile(helper(['UP', 'UV']))).backup).toEqual({ eligible: false, state: false })
    expect(await problem(enc({ PRIVATE_KEY_PEM: f.privateKey }))).toBe('missing')
    // KeePassXC's own files keep its flags, whatever else they hold.
    expect((await readPasskeyFile(enc({ ...f, backup: { eligible: false, state: false } }))).backup).toBeUndefined()
  })

  it('refuses files that are not passkeys, and says why', async () => {
    expect(await problem(enc('not json'))).toBe('not-json')
    expect(await problem(enc('[1]'))).toBe('not-json')
    expect(await problem(new Uint8Array([0xff, 0xfe, 0x00]).buffer)).toBe('not-json')
    const f = await file()
    for (const k of Object.keys(f)) {
      const missing = { ...f }
      delete missing[k]
      expect(await problem(enc(missing)), k).toBe('missing')
    }
    expect(await problem(enc({ ...f, url: 3 }))).toBe('missing')
    expect(await problem(enc({ ...f, relyingParty: 'https://example.com' }))).toBe('relying-party')
    expect(await problem(enc({ ...f, relyingParty: '192.168.1.1' }))).toBe('relying-party')
    expect(await problem(enc({ ...f, relyingParty: 'example.com:443' }))).toBe('relying-party')
    expect(await problem(enc({ ...f, relyingParty: '' }))).toBe('relying-party')
    expect(await problem(enc({ ...f, credentialId: '' }))).toBe('credential-id')
    expect(await problem(enc({ ...f, credentialId: 'not base64!' }))).toBe('credential-id')
    expect(await problem(enc({ ...f, userHandle: '***' }))).toBe('user-handle')
    expect(await problem(enc({ ...f, privateKey: 'secret' }))).toBe('key')
    expect(await problem(enc({ ...f, privateKey: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----' }))).toBe('key')
    expect(await problem(new ArrayBuffer(64 * 1024 + 1))).toBe('not-json')
  })

  it('makes a new entry with KeePassXC’s fields, protected, tagged and with the passkey icon', async () => {
    const db = await createDatabase('Test', 'pw', null, fastKdf)
    const f = await readPasskeyFile(enc(await file()))
    const e = addPasskeyEntry(db, db.getDefaultGroup(), f)
    expect(fieldText(e, StdField.Title)).toBe('example.com')
    expect(fieldText(e, StdField.UserName)).toBe('me@example.com')
    expect(fieldText(e, StdField.URL)).toBe('https://example.com/login')
    expect(e.icon).toBe(13)
    expect(e.tags).toContain(PASSKEY_TAG)
    expect(hasPasskey(e)).toBe(true)
    expect(passkeyInfo(e)).toEqual({ relyingParty: f.relyingParty, username: f.username, credentialId: f.credentialId, userHandle: f.userHandle })
    for (const k of [PK.CREDENTIAL_ID, PK.PRIVATE_KEY, PK.USER_HANDLE]) expect(e.fields.get(k)).toBeInstanceOf(kdbxweb.ProtectedValue)
    expect(fieldText(e, PK.FLAG_BE)).toBe('1')
    expect(fieldText(e, PK.FLAG_BS)).toBe('1')
    // Without a URL, the site's.
    expect(fieldText(addPasskeyEntry(db, db.getDefaultGroup(), { ...f, url: '' }), StdField.URL)).toBe('https://example.com')
  })

  it('writes what it reads: a round trip keeps every key', async () => {
    const db = await createDatabase('Test', 'pw', null, fastKdf)
    const f = await readPasskeyFile(enc(await file()))
    const e = addPasskeyEntry(db, db.getDefaultGroup(), f)
    const text = writePasskeyFile(e)!
    expect(Object.keys(JSON.parse(text))).toEqual(['relyingParty', 'url', 'username', 'credentialId', 'userHandle', 'privateKey'])
    expect(await readPasskeyFile(enc(text))).toEqual(f)
    expect(passkeyFileName(e)).toBe('example.com-me@example.com.passkey')
  })

  it('writes a passkey Strongbox stored, with its field names', async () => {
    const db = await createDatabase('Test', 'pw', null, fastKdf)
    const e = addEntry(db, db.getDefaultGroup())
    const key = await pem()
    e.fields.set(PK.STRONGBOX_USERNAME, 'sb-user')
    e.fields.set(PK.GENERATED_USER_ID, 'Y3JlZA')
    e.fields.set(PK.PRIVATE_KEY, kdbxweb.ProtectedValue.fromString(key))
    e.fields.set(PK.RELYING_PARTY, 'example.org')
    e.fields.set(PK.USER_HANDLE, 'dXNlcg')
    const out = JSON.parse(writePasskeyFile(e)!)
    expect(out).toMatchObject({ relyingParty: 'example.org', username: 'sb-user', credentialId: 'Y3JlZA', userHandle: 'dXNlcg', privateKey: key })
  })

  it('writes nothing for an entry without a passkey; names files without characters systems refuse', async () => {
    const db = await createDatabase('Test', 'pw', null, fastKdf)
    expect(writePasskeyFile(addEntry(db, db.getDefaultGroup()))).toBeNull()
    expect(passkeyFileName(addEntry(db, db.getDefaultGroup()))).toBe('passkey.passkey')
    const f = await readPasskeyFile(enc(await file({ username: 'a/b:c*?' })))
    expect(passkeyFileName(addPasskeyEntry(db, db.getDefaultGroup(), f))).toBe('example.com-a_b_c__.passkey')
  })

  it('replaces an entry’s passkey, keeps the old one in its history, and its own fields', async () => {
    const db = await createDatabase('Test', 'pw', null, fastKdf)
    const e = addPasskeyEntry(db, db.getDefaultGroup(), await readPasskeyFile(enc(await file())))
    e.fields.set(StdField.Title, 'My site')
    e.fields.set(PK.STRONGBOX_USERNAME, 'old')
    const before = passkeyInfo(e)
    const next = await readPasskeyFile(enc(await file({ relyingParty: 'example.net', username: 'other' })))
    putPasskey(e, next)
    expect(passkeyInfo(e)!.relyingParty).toBe('example.net')
    expect(passkeyInfo(e)!.username).toBe('other')
    expect(fieldText(e, StdField.Title)).toBe('My site')
    expect(e.fields.has(PK.STRONGBOX_USERNAME)).toBe(false)
    expect(e.history).toHaveLength(1)
    expect(passkeyInfo(e.history[0])!.credentialId).toBe(before!.credentialId)
    expect(e.tags.filter((t) => t === PASSKEY_TAG)).toHaveLength(1)
  })
})
