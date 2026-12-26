// CR-083: a share's key encrypted to recipients' keys, and recipients' links.
import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { base64url, parseShareAddress, parseShareLink, shareAddress, shareLink, withKey } from '../src/shared/share'
import { importEncryptionKey, isEncryptionKey, newEncryptionKeyPair, unwrapShareKey, wrapShareKey } from '../src/shared/shareWrap'

const shareKey = Uint8Array.from({ length: 20 }, (_, i) => i + 1)

/** A stand-in key as the service makes one: random-looking bytes nobody holds the private part of. */
const standIn = (email: string, i: number): string => base64url(new Uint8Array(createHmac('sha256', 'secret').update(`keestore stand-in key v1\n${email}\n${i}`).digest()))

describe('wrapShareKey / unwrapShareKey', () => {
  it('encrypts to several keys, each opened by its own private key only', async () => {
    const a = await newEncryptionKeyPair()
    const b = await newEncryptionKeyPair()
    expect(isEncryptionKey(a.publicKey)).toBe(true)
    const forA = (await wrapShareKey(shareKey, a.publicKey)) as string
    const forB = (await wrapShareKey(shareKey, b.publicKey)) as string
    expect(forA).toMatch(/^[A-Za-z0-9_-]{108}$/)
    expect(forA).not.toBe(forB)
    const keyA = await importEncryptionKey(a.privateKey)
    const keyB = await importEncryptionKey(b.privateKey)
    expect(await unwrapShareKey(forA, keyA, a.publicKey)).toEqual(shareKey)
    expect(await unwrapShareKey(forB, keyB, b.publicKey)).toEqual(shareKey)
    // The wrong key, or the right key with another public key: nothing.
    expect(await unwrapShareKey(forA, keyB, b.publicKey)).toBeNull()
    expect(await unwrapShareKey(forA, keyA, b.publicKey)).toBeNull()
  })

  it('makes a new copy each time (fresh ephemeral key and nonce)', async () => {
    const a = await newEncryptionKeyPair()
    expect(await wrapShareKey(shareKey, a.publicKey)).not.toBe(await wrapShareKey(shareKey, a.publicKey))
  })

  it('refuses a damaged copy', async () => {
    const a = await newEncryptionKeyPair()
    const forA = (await wrapShareKey(shareKey, a.publicKey)) as string
    const key = await importEncryptionKey(a.privateKey)
    const flipped = forA.slice(0, 60) + (forA[60] === 'A' ? 'B' : 'A') + forA.slice(61)
    expect(await unwrapShareKey(flipped, key, a.publicKey)).toBeNull()
    expect(await unwrapShareKey('AQ' + forA.slice(2, 40), key, a.publicKey)).toBeNull()
  })

  it('wraps to stand-in keys like any other (shape alike), and never to what isn’t a key', async () => {
    const s = standIn('nobody@example.org', 0)
    expect(isEncryptionKey(s)).toBe(true)
    expect(s).toBe(standIn('nobody@example.org', 0))
    expect(s).not.toBe(standIn('nobody@example.org', 1))
    const w = await wrapShareKey(shareKey, s)
    expect(w).toMatch(/^[A-Za-z0-9_-]{108}$/)
    expect(await wrapShareKey(shareKey, 'short')).toBeNull()
  })
})

describe('recipient links', () => {
  const service = 'https://share.keestore.app'
  const id = 'abcdefghijklmnop'
  const token = 'T'.repeat(43)

  it('carries the token in ?r=, with or without the key', () => {
    expect(shareAddress(service, id, token)).toBe(`${service}/s/${id}?r=${token}`)
    const link = shareLink(service, id, shareKey, token)
    expect(parseShareLink(link)).toEqual({ service, id, key: shareKey, recipient: token })
    expect(parseShareAddress(shareAddress(service, id, token))).toEqual({ service, id, key: null, recipient: token })
    // The key added to a recipient's address keeps its token.
    expect(parseShareLink(withKey(shareAddress(service, id, token), shareKey))?.recipient).toBe(token)
  })

  it('refuses any other query', () => {
    expect(parseShareAddress(`${service}/s/${id}?r=short`)).toBeNull()
    expect(parseShareAddress(`${service}/s/${id}?x=1`)).toBeNull()
    expect(parseShareAddress(`${service}/s/${id}?r=${token}&x=1`)).toBeNull()
    expect(parseShareLink(`${service}/s/${id}?q=1#${base64url(shareKey)}`)).toBeNull()
    expect(parseShareLink(shareLink(service, id, shareKey))?.recipient).toBeUndefined()
  })
})
