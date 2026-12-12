import { describe, expect, it } from 'vitest'
import * as T from '../src/renderer/src/kdbx/totp'

const S = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

describe('QR code contents (CR-056)', () => {
  it('reads an otpauth://totp address with its settings', () => {
    const r = T.totpFromQr(`otpauth://totp/Example:alice?secret=${S}&issuer=Example&digits=8&period=60&algorithm=SHA256\n`)
    expect('totp' in r).toBe(true)
    if (!('totp' in r)) return
    expect(T.encodeBase32(r.totp.secret)).toBe(S)
    expect([r.totp.digits, r.totp.period, r.totp.algorithm, r.totp.steam]).toEqual([8, 60, 'SHA-256', false])
  })

  it('takes the defaults when the address gives only the secret', () => {
    const r = T.totpFromQr(`otpauth://totp/x?secret=${S}`)
    expect('totp' in r && [r.totp.digits, r.totp.period, r.totp.algorithm]).toEqual([6, 30, 'SHA-1'])
  })

  it('refuses counter codes, authenticator exports and anything else', () => {
    expect(T.totpFromQr(`otpauth://hotp/x?secret=${S}&counter=1`)).toEqual({ refused: 'hotp' })
    expect(T.totpFromQr('otpauth-migration://offline?data=CjEKCkhlbGxvId6tvu8')).toEqual({ refused: 'migration' })
    expect(T.totpFromQr('https://example.com/login')).toEqual({ refused: 'other' })
    // A bare secret is fine to type, but a QR code for a one-time password is always an address.
    expect(T.totpFromQr(S)).toEqual({ refused: 'other' })
    expect(T.totpFromQr('otpauth://totp/x?secret=not-base32!')).toEqual({ refused: 'other' })
  })
})
