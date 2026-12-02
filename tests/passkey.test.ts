import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import { addEntry, createDatabase, fieldText, StdField } from '../src/renderer/src/kdbx/database'
import {
  ALG,
  assert,
  b64url,
  cbor,
  chooseAlgorithm,
  clientDataJson,
  draftPasskey,
  ecdsaDer,
  effectiveDomain,
  getCandidates,
  isExcluded,
  isPasskeyField,
  PASSKEY_ERR,
  PASSKEY_GROUP_NAME,
  PasskeyError,
  passkeyEntries,
  passkeyGroup,
  passkeyInfo,
  PK,
  readGet,
  readRegister,
  register,
  registerCandidates,
  relyingParty,
  unb64url
} from '../src/renderer/src/kdbx/passkey'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const ORIGIN = 'https://login.example.com'
const CHALLENGE = b64url(crypto.getRandomValues(new Uint8Array(32)))
const USER_ID = b64url(new TextEncoder().encode('user-1234'))

async function newDb(): Promise<kdbxweb.Kdbx> {
  return createDatabase('Test', 'pw', null, fastKdf)
}

const code = (fn: () => unknown): number | undefined => {
  try {
    fn()
  } catch (e) {
    if (e instanceof PasskeyError) return e.code
    throw e
  }
  return undefined
}

const createOptions = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  rp: { id: 'example.com', name: 'Example' },
  user: { id: USER_ID, name: 'alice@example.com', displayName: 'Alice' },
  challenge: CHALLENGE,
  pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
  excludeCredentials: [],
  ...over
})

/** DER ECDSA signature back to r‖s for WebCrypto. */
function derToRaw(der: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(64)
  let at = 2
  for (const off of [0, 32]) {
    const len = der[at + 1]
    let v = der.slice(at + 2, at + 2 + len)
    while (v.length > 32) v = v.slice(1)
    out.set(v, off + 32 - v.length)
    at += 2 + len
  }
  return out
}

/** Verifies an assertion as a site does, with the public key from the registration. */
async function verify(spki: Uint8Array<ArrayBuffer>, alg: number, authData: Uint8Array<ArrayBuffer>, clientData: Uint8Array<ArrayBuffer>, signature: Uint8Array<ArrayBuffer>): Promise<boolean> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientData))
  const data = new Uint8Array([...authData, ...hash])
  if (alg === ALG.ES256) {
    const key = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(signature), data)
  }
  if (alg === ALG.EDDSA) {
    const key = await crypto.subtle.importKey('spki', spki, { name: 'Ed25519' }, false, ['verify'])
    return crypto.subtle.verify({ name: 'Ed25519' }, key, signature, data)
  }
  const key = await crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
  return crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, signature, data)
}

const bytes = (s: unknown): Uint8Array<ArrayBuffer> => unb64url(s)!
const sha = async (s: string): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))

describe('passkey encodings', () => {
  it('base64url without padding, both ways, and plain base64 too', () => {
    const b = Uint8Array.of(0xfb, 0xff, 0x00, 0x10)
    expect(b64url(b)).toBe('-_8AEA')
    expect([...unb64url('-_8AEA')!]).toEqual([...b])
    expect([...unb64url('+/8AEA==')!]).toEqual([...b])
    expect(unb64url('not base64!')).toBeNull()
    expect(unb64url(42)).toBeNull()
  })

  it('encodes CBOR as WebAuthn needs it', () => {
    const hex = (b: Uint8Array<ArrayBuffer>): string => [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
    expect(hex(cbor(1))).toBe('01')
    expect(hex(cbor(-7))).toBe('26')
    expect(hex(cbor(-257))).toBe('390100')
    expect(hex(cbor(24))).toBe('1818')
    expect(hex(cbor('fmt'))).toBe('63666d74')
    expect(hex(cbor(Uint8Array.of(1, 2)))).toBe('420102')
    expect(hex(cbor(new Map()))).toBe('a0')
    expect(hex(cbor(new Map<number, number>([[1, 2], [3, -7]])))).toBe('a201020326')
  })

  it('builds clientDataJSON in the order sites expect, escaping what needs it', () => {
    const text = new TextDecoder().decode(clientDataJson('webauthn.get', 'abc', 'https://a"b'))
    expect(text).toBe('{"type":"webauthn.get","challenge":"abc","origin":"https://a\\"b","crossOrigin":false}')
  })

  it('turns a raw ECDSA signature into DER, with a zero before a high bit', () => {
    const raw = new Uint8Array(64)
    raw[0] = 0x80
    raw[63] = 1
    const der = ecdsaDer(raw)
    expect(der[0]).toBe(0x30)
    expect([...der.slice(2, 5)]).toEqual([0x02, 33, 0x00])
    expect([...der.slice(-3)]).toEqual([0x02, 1, 1])
  })
})

describe('passkey origins and relying parties', () => {
  it('accepts https pages and localhost only', () => {
    expect(effectiveDomain('https://Login.Example.com:8443')).toBe('login.example.com')
    expect(effectiveDomain('http://localhost:3000')).toBe('localhost')
    expect(code(() => effectiveDomain('http://example.com'))).toBe(PASSKEY_ERR.INVALID_URL_PROVIDED)
    expect(code(() => effectiveDomain('file:///tmp/a.html'))).toBe(PASSKEY_ERR.INVALID_URL_PROVIDED)
    expect(code(() => effectiveDomain('nonsense'))).toBe(PASSKEY_ERR.INVALID_URL_PROVIDED)
    expect(code(() => effectiveDomain(''))).toBe(PASSKEY_ERR.ORIGIN_NOT_ALLOWED)
    expect(code(() => effectiveDomain('https://192.168.1.10'))).toBe(PASSKEY_ERR.DOMAIN_IS_NOT_VALID)
    expect(code(() => effectiveDomain('https://[::1]'))).toBe(PASSKEY_ERR.DOMAIN_IS_NOT_VALID)
  })

  it('allows the host or a parent domain, never a public suffix or another site', () => {
    expect(relyingParty(undefined, 'login.example.com')).toBe('login.example.com')
    expect(relyingParty('Example.com', 'login.example.com')).toBe('example.com')
    expect(relyingParty('login.example.com', 'login.example.com')).toBe('login.example.com')
    expect(relyingParty('example.co.uk', 'www.example.co.uk')).toBe('example.co.uk')
    expect(code(() => relyingParty('co.uk', 'www.example.co.uk'))).toBe(PASSKEY_ERR.DOMAIN_RPID_MISMATCH)
    expect(code(() => relyingParty('com', 'example.com'))).toBe(PASSKEY_ERR.DOMAIN_RPID_MISMATCH)
    expect(code(() => relyingParty('github.io', 'me.github.io'))).toBe(PASSKEY_ERR.DOMAIN_RPID_MISMATCH)
    expect(code(() => relyingParty('evil.com', 'example.com'))).toBe(PASSKEY_ERR.DOMAIN_RPID_MISMATCH)
    expect(code(() => relyingParty('ample.com', 'example.com'))).toBe(PASSKEY_ERR.DOMAIN_RPID_MISMATCH)
    expect(code(() => relyingParty('www.example.com', 'example.com'))).toBe(PASSKEY_ERR.DOMAIN_RPID_MISMATCH)
  })

  it('picks the first algorithm the site lists that KeeStore supports', () => {
    expect(chooseAlgorithm(undefined)).toBe(ALG.ES256)
    expect(chooseAlgorithm([])).toBe(ALG.ES256)
    expect(chooseAlgorithm([{ type: 'public-key', alg: -35 }, { type: 'public-key', alg: -257 }, { type: 'public-key', alg: -7 }])).toBe(ALG.RS256)
    expect(chooseAlgorithm([{ type: 'public-key', alg: '-8' }])).toBe(ALG.EDDSA)
    expect(code(() => chooseAlgorithm([{ type: 'public-key', alg: -35 }]))).toBe(PASSKEY_ERR.NO_SUPPORTED_ALGORITHMS)
  })

  it('checks the challenge and the user id', () => {
    expect(code(() => readRegister(createOptions({ challenge: 'short' }), ORIGIN))).toBe(PASSKEY_ERR.INVALID_CHALLENGE)
    expect(code(() => readRegister(createOptions({ user: { id: '', name: 'a' } }), ORIGIN))).toBe(PASSKEY_ERR.INVALID_USER_ID)
    const long = b64url(new Uint8Array(65))
    expect(code(() => readRegister(createOptions({ user: { id: long, name: 'a' } }), ORIGIN))).toBe(PASSKEY_ERR.INVALID_USER_ID)
    expect(code(() => readGet({ rpId: 'example.com', challenge: 'x' }, ORIGIN))).toBe(PASSKEY_ERR.INVALID_CHALLENGE)
  })
})

describe('passkey registration and sign-in', () => {
  for (const [name, alg] of [
    ['ES256', ALG.ES256],
    ['EdDSA', ALG.EDDSA],
    ['RS256', ALG.RS256]
  ] as const) {
    it(`registers a ${name} passkey and signs in with it`, async () => {
      const db = await newDb()
      const req = readRegister(createOptions({ pubKeyCredParams: [{ type: 'public-key', alg }] }), ORIGIN)
      const { entry, response } = await register(db, req, { group: passkeyGroup(db, '') })
      const r = response.response as Record<string, unknown>

      // The entry, as KeePassXC writes it.
      expect(entry.parentGroup?.name).toBe(PASSKEY_GROUP_NAME)
      expect(fieldText(entry, StdField.Title)).toBe('Example (Passkey)')
      expect(fieldText(entry, StdField.UserName)).toBe('alice@example.com')
      expect(fieldText(entry, StdField.URL)).toBe(ORIGIN)
      expect(fieldText(entry, PK.RELYING_PARTY)).toBe('example.com')
      expect(fieldText(entry, PK.USER_HANDLE)).toBe(USER_ID)
      expect(fieldText(entry, PK.CREDENTIAL_ID)).toBe(response.id)
      expect(fieldText(entry, PK.PRIVATE_KEY)).toMatch(/^-----BEGIN PRIVATE KEY-----\n[\s\S]+\n-----END PRIVATE KEY-----$/)
      for (const k of [PK.CREDENTIAL_ID, PK.PRIVATE_KEY, PK.USER_HANDLE]) expect(entry.fields.get(k)).toBeInstanceOf(kdbxweb.ProtectedValue)
      expect(entry.tags).toContain('Passkey')
      expect(passkeyInfo(entry)).toEqual({ relyingParty: 'example.com', username: 'alice@example.com', credentialId: response.id, userHandle: USER_ID })

      // The attestation: "none", with the authenticator data inside.
      const att = bytes(r.attestationObject)
      expect([...att.slice(0, 5)]).toEqual([0xa3, 0x63, ...new TextEncoder().encode('fmt')])
      const authData = bytes(r.authenticatorData)
      expect(new TextDecoder('latin1').decode(att)).toContain(new TextDecoder('latin1').decode(authData))
      expect([...authData.slice(0, 32)]).toEqual([...(await sha('example.com'))])
      expect(authData[32]).toBe(0x5d)
      expect([...authData.slice(33, 37)]).toEqual([0, 0, 0, 0])
      expect(b64url(authData.slice(37, 53))).toBe(b64url(Uint8Array.from('fdb141b25d84443e8a354698c205a502'.match(/../g)!, (h) => parseInt(h, 16))))
      expect([...authData.slice(53, 55)]).toEqual([0, 32])
      expect(b64url(authData.slice(55, 87))).toBe(response.id)
      expect(authData[87] & 0xe0).toBe(0xa0)
      expect(r.publicKeyAlgorithm).toBe(alg)
      const created = JSON.parse(new TextDecoder().decode(bytes(r.clientDataJSON)))
      expect(created).toEqual({ type: 'webauthn.create', challenge: CHALLENGE, origin: ORIGIN, crossOrigin: false })

      // Sign-in with the passkey the site now knows.
      const challenge = b64url(crypto.getRandomValues(new Uint8Array(32)))
      const get = readGet({ rpId: 'example.com', challenge, allowCredentials: [{ type: 'public-key', id: response.id, transports: ['internal'] }] }, ORIGIN)
      const [found] = getCandidates(db, get)
      expect(found).toBe(entry)
      const a = await assert(found, get)
      const ar = a.response as Record<string, unknown>
      expect(a.id).toBe(response.id)
      expect(ar.userHandle).toBe(USER_ID)
      const getAuth = bytes(ar.authenticatorData)
      expect(getAuth.length).toBe(37)
      expect(getAuth[32]).toBe(0x1d)
      expect(await verify(bytes(r.publicKey), alg, getAuth, bytes(ar.clientDataJSON), bytes(ar.signature))).toBe(true)
      expect(JSON.parse(new TextDecoder().decode(bytes(ar.clientDataJSON))).type).toBe('webauthn.get')
    })
  }

  it('finds passkeys by the ids the site lists, or all of them for a discoverable sign-in', async () => {
    const db = await newDb()
    const one = await register(db, readRegister(createOptions(), ORIGIN), { group: passkeyGroup(db, '') })
    const two = await register(db, readRegister(createOptions({ user: { id: b64url(Uint8Array.of(7)), name: 'bob' } }), ORIGIN), { group: passkeyGroup(db, '') })
    const other = await register(db, readRegister(createOptions({ rp: { name: 'Other' } }), 'https://other.org'), { group: passkeyGroup(db, '') })
    const get = (allowCredentials: unknown[]): kdbxweb.KdbxEntry[] => getCandidates(db, readGet({ rpId: 'example.com', challenge: CHALLENGE, allowCredentials }, ORIGIN))

    expect(get([])).toEqual([one.entry, two.entry])
    expect(get([{ type: 'public-key', id: two.response.id }])).toEqual([two.entry])
    // The same id spelled in plain base64 with padding.
    const plain = btoa(String.fromCharCode(...unb64url(two.response.id)!))
    expect(get([{ type: 'public-key', id: plain }])).toEqual([two.entry])
    expect(get([{ type: 'public-key', id: two.response.id, transports: ['hybrid'] }])).toEqual([])
    expect(get([{ type: 'public-key', id: b64url(new Uint8Array(32)) }])).toEqual([])
    expect(passkeyEntries(db, 'other.org')).toEqual([other.entry])

    // Not in the recycle bin, not expired.
    db.createRecycleBin()
    db.move(one.entry, db.getGroup(db.meta.recycleBinUuid!)!)
    two.entry.times.expires = true
    two.entry.times.expiryTime = new Date(Date.now() - 1000)
    expect(get([])).toEqual([])
  })

  it('refuses a passkey the site says this user already has', async () => {
    const db = await newDb()
    const { response } = await register(db, readRegister(createOptions(), ORIGIN), { group: passkeyGroup(db, '') })
    expect(isExcluded(db, readRegister(createOptions({ excludeCredentials: [{ type: 'public-key', id: response.id }] }), ORIGIN))).toBe(true)
    expect(isExcluded(db, readRegister(createOptions({ excludeCredentials: [{ type: 'public-key', id: b64url(new Uint8Array(32)) }] }), ORIGIN))).toBe(false)
  })

  it('adds a passkey to an existing login, keeping the old version in its history', async () => {
    const db = await newDb()
    const login = addEntry(db, db.getDefaultGroup())
    login.fields.set(StdField.Title, 'Example')
    login.fields.set(StdField.UserName, 'alice')
    login.fields.set(StdField.Password, kdbxweb.ProtectedValue.fromString('secret'))
    login.fields.set(PK.GENERATED_USER_ID, 'stale')
    const req = readRegister(createOptions(), ORIGIN)
    expect(registerCandidates(db, req, [login])).toEqual([login])
    const { entry } = await register(db, req, { entry: login })
    expect(entry).toBe(login)
    expect(fieldText(login, StdField.Title)).toBe('Example')
    expect(fieldText(login, StdField.Password)).toBe('secret')
    expect(login.fields.has(PK.GENERATED_USER_ID)).toBe(false)
    expect(login.history.length).toBe(1)
    // Now a passkey of this user: offered first, and not twice.
    expect(registerCandidates(db, req, [login])).toEqual([login])

    // What the inspector reads from the fields, without the private key.
    const fields = [...login.fields].map(([key, v]) => ({ key, value: typeof v === 'string' ? v : v.getText() }))
    expect(draftPasskey(fields)).toEqual(passkeyInfo(login))
    expect(draftPasskey(fields.filter((f) => !isPasskeyField(f.key)))).toBeNull()
    expect(isPasskeyField('KPXC_PASSKEY_USERNAME')).toBe(true)
    expect(isPasskeyField('KP2A_URL')).toBe(false)
  })

  it('signs with passkeys made by other apps: Strongbox ids, CRLF PEM, flags off', async () => {
    const db = await newDb()
    const { entry } = await register(db, readRegister(createOptions(), ORIGIN), { group: passkeyGroup(db, 'Web/Passkeys') })
    expect(entry.parentGroup?.name).toBe('Passkeys')
    expect(entry.parentGroup?.parentGroup?.name).toBe('Web')
    entry.fields.set(PK.PRIVATE_KEY, kdbxweb.ProtectedValue.fromString(fieldText(entry, PK.PRIVATE_KEY).replace(/\n/g, '\r\n')))
    entry.fields.set(PK.GENERATED_USER_ID, kdbxweb.ProtectedValue.fromString('c3Ryb25nYm94'))
    entry.fields.set(PK.FLAG_BE, '0')
    entry.fields.set(PK.FLAG_BS, '0')
    const get = readGet({ rpId: 'example.com', challenge: CHALLENGE, allowCredentials: [{ type: 'public-key', id: 'c3Ryb25nYm94' }] }, ORIGIN)
    const [found] = getCandidates(db, get)
    expect(found).toBe(entry)
    const a = await assert(found, get)
    expect(a.id).toBe('c3Ryb25nYm94')
    expect(bytes((a.response as Record<string, unknown>).authenticatorData)[32]).toBe(0x05)
  })
})
