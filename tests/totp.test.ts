import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import * as T from '../src/renderer/src/kdbx/totp'

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)
const f = (o: Record<string, string>): K.CustomField[] => Object.entries(o).map(([key, value]) => ({ key, value, protected: true }))
const base = { secret: bytes('12345678901234567890'), period: 30, digits: 6, algorithm: 'SHA-1' as const, steam: false }
const S = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
const obj = (l: K.CustomField[]): Record<string, string> => Object.fromEntries(l.map((x) => [x.key, x.value]))

describe('codes', () => {
  const seeds = { 'SHA-1': 20, 'SHA-256': 32, 'SHA-512': 64 }
  const vectors: [number, string, string, string][] = [
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826']
  ]
  it('matches the RFC 6238 test vectors', async () => {
    for (const [time, ...codes] of vectors)
      for (const [i, algorithm] of (['SHA-1', 'SHA-256', 'SHA-512'] as const).entries()) {
        const secret = bytes('1234567890'.repeat(7).slice(0, seeds[algorithm]))
        expect(await T.totpCode({ ...base, secret, digits: 8, algorithm }, time * 1000)).toBe(codes[i])
      }
  })
  it('makes Steam codes', async () => {
    // Computed independently with Node's HMAC.
    expect(await T.totpCode({ ...base, steam: true, digits: 5 }, 1111111109000)).toBe('PY4YB')
  })
  it('counts down', () => {
    expect([0, 29_999, 30_000].map((t) => T.totpRemaining(base, t))).toEqual([30, 1, 30])
  })
})

describe('reading', () => {
  it('decodes and encodes Base32', () => {
    expect(T.encodeBase32(base.secret)).toBe(S)
    expect(T.decodeBase32('gezd gnbv-gy3t qojq====')).toEqual(bytes('1234567890'))
    for (const bad of ['', 'A', 'ABC1', '!!', '====']) expect(T.decodeBase32(bad)).toBeNull()
  })
  it('reads every format', () => {
    const r = (o: Record<string, string>): T.Totp | null => T.readTotp(f(o))
    expect(r({ otp: S })).toEqual(base)
    expect(r({ otp: `otpauth://totp/A:b?secret=${S}&period=60&digits=8&algorithm=SHA256&issuer=A` })).toEqual({ ...base, period: 60, digits: 8, algorithm: 'SHA-256' })
    expect(r({ otp: `otpauth://totp/x?secret=${S}&encoder=steam` })).toEqual({ ...base, steam: true, digits: 5 })
    expect(r({ otp: `key=${S}&step=60&size=8` })).toEqual({ ...base, period: 60, digits: 8 })
    expect(r({ 'TOTP Seed': S, 'TOTP Settings': '60;8' })).toEqual({ ...base, period: 60, digits: 8 })
    expect(r({ 'TOTP Seed': S, 'TOTP Settings': '30;S' })).toEqual({ ...base, steam: true, digits: 5 })
    expect(r({ 'TimeOtp-Secret': '12345678901234567890' })).toEqual(base)
    expect(r({ 'TimeOtp-Secret-Hex': '3132333435363738393031323334353637383930' })).toEqual(base)
    expect(r({ 'TimeOtp-Secret-Base64': 'MTIzNDU2Nzg5MDEyMzQ1Njc4OTA=' })).toEqual(base)
    expect(r({ 'TimeOtp-Secret-Base32': S, 'TimeOtp-Algorithm': 'HMAC-SHA-512', 'TimeOtp-Length': '8', 'TimeOtp-Period': '60' })).toEqual({ ...base, period: 60, digits: 8, algorithm: 'SHA-512' })
  })
  it('refuses what it cannot compute', () => {
    for (const bad of ['', 'nope!', 'otpauth://totp/x', `otpauth://hotp/x?secret=${S}&counter=1`, `otpauth://totp/x?secret=${S}&digits=0`, `otpauth://totp/x?secret=${S}&algorithm=MD5`, `otpauth://totp/x?secret=${S}&period=abc`])
      expect(T.readTotp(f({ otp: bad })), bad).toBeNull()
  })
})

describe('writing', () => {
  it('puts a new secret in otp, protected', () => {
    const out = T.writeTotp(f({ Note: 'x' }), base, 'My Site', 'me@x')
    expect(out.map((x) => x.key)).toEqual(['Note', 'otp'])
    expect(out[1].protected).toBe(true)
    expect(out[1].value).toBe(`otpauth://totp/My%20Site:me%40x?secret=${S}&period=30&digits=6&issuer=My%20Site`)
  })
  it('round trips each format in place', () => {
    const starts: Record<string, string>[] = [{ otp: S }, { 'TOTP Seed': S }, { 'TimeOtp-Secret-Hex': '3132' }]
    for (const start of starts) {
      const t = { ...base, period: 60, digits: 8 }
      const out = T.writeTotp(f(start), t, 'T', 'u')
      expect(T.readTotp(out)).toEqual(t)
      expect('otp' in obj(out)).toBe('otp' in start)
    }
  })
  it('keeps label, issuer and unknown parameters of a URI', () => {
    const v = obj(T.writeTotp(f({ otp: `otpauth://totp/L:a?secret=${S}&issuer=L&image=z` }), { ...base, period: 45 }, 'T', 'u')).otp
    expect(v).toMatch(/^otpauth:\/\/totp\/L:a\?/)
    expect(v).toContain('issuer=L')
    expect(v).toContain('image=z')
  })
  it('falls back to otp when the format cannot hold the settings', () => {
    const t = { ...base, algorithm: 'SHA-512' as const }
    const out = T.writeTotp(f({ 'TOTP Seed': S }), t, 'T', 'u')
    expect(Object.keys(obj(out))).toEqual(['otp'])
    expect(T.readTotp(out)).toEqual(t)
  })
  it('removes only what it can read', () => {
    expect(obj(T.writeTotp(f({ a: '1', otp: S, 'TOTP Seed': S }), null, '', ''))).toEqual({ a: '1' })
    const hotp = { otp: `otpauth://hotp/x?secret=${S}&counter=1` }
    expect(obj(T.writeTotp(f(hotp), null, '', ''))).toEqual(hotp)
    expect(obj(T.writeTotp(f({ ...hotp, 'TOTP Seed': S }), { ...base, period: 60 }, '', '')).otp).toBe(hotp.otp)
  })
  it('flags text that cannot be read', () => {
    const d = { totpText: 'nope!' } as K.EntryDraft
    expect(K.invalidTotp(d)).toBe(true)
    expect(K.invalidTotp({ ...d, totpText: S })).toBe(false)
    expect(K.invalidTotp({ ...d, totpText: '' })).toBe(false)
  })
})
