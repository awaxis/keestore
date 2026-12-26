// Share… in the main process with an account (CR-072 addition): uploads are signed by the device key; signed out,
// nothing is sent, and a device the service no longer knows is signed out.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineRequest } from '../src/shared/engine'

type Handler = (e: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, Handler>()

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) }, net: {}, session: {} }))

const uploads: { signed: boolean }[] = []
/** CR-077: the settings each upload was given, and what each build was asked. */
const uploadSettings: unknown[] = []
const builds: EngineRequest[] = []
let refuseSigned: string | null = null
let tooBig = false
const forgotten = vi.fn()
/** BUG-022: refused as unknown, the key kept. */
const kept = vi.fn()
/** CR-076: the service in use (a new one gives a new session), its account list and its answers by id. */
let service = 'http://share.test'
let listed: { id: string; gone: boolean; viewsLeft: number | null; reason?: 'revoked' | 'burned' | 'expired' | null; recipients?: { id: string; email: string; viewsLeft: number | null; revoked: boolean; mailed: boolean }[] }[] = []
const infos = new Map<string, number | null | 'gone' | 'unknown' | 'failed'>()
const calls = { list: 0, info: 0 }
/** CR-078: the owner token each open was given, and the shares recorded in the database ('d1'). */
const opens: (string | undefined)[] = []
/** CR-082: the key checks sent with the uploads and the opens. */
const checks: { upload: string[]; open: string[] } = { upload: [], open: [] }
const tokens = new Map<string, { service: string; token: string }>()

vi.mock('../src/main/shareNet', async (original) => {
  const real = await original<typeof import('../src/main/shareNet')>()
  return {
    ...real,
    shareService: () => service,
    listShares: async () => {
      calls.list++
      if (refuseSigned) throw new real.DeviceRefusedError(refuseSigned)
      return listed
    },
    shareInfo: async (_service: string, id: string) => {
      calls.info++
      const v = infos.get(id)
      if (v === 'gone' || v === 'unknown' || v === 'failed' || v === undefined) throw new real.ShareNetError(v === undefined ? 'unknown' : v)
      return { expires: '2026-12-30T10:00:00.000Z', viewsLeft: v, passwordNeeded: false, size: 10 }
    },
    openShare: async (_service: string, _id: string, check: string, as: { ownerToken?: string; recipient?: string } = {}) => {
      checks.open.push(check)
      opens.push(as.ownerToken ?? (as.recipient ? `r:${as.recipient}` : undefined))
      return new Uint8Array([0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5, 0, 0, 0, 0, 0])
    },
    uploadShare: async (_service: string, _data: Uint8Array, _o: unknown, authorize?: (m: string, p: string, b: Uint8Array | null) => string | null) => {
      const auth = authorize?.('POST', '/api/shares', _data) ?? null
      uploads.push({ signed: !!auth })
      // CR-082: the key check, apart: the settings as before.
      const { check, ...rest } = _o as { check?: string }
      if (check) checks.upload.push(check)
      uploadSettings.push(rest)
      if (auth && refuseSigned) throw new real.DeviceRefusedError(refuseSigned)
      if (tooBig) throw new real.ShareNetError('too-big')
      return { id: 'AbCdEfGhIjKlMnOpQrStUv', token: 'T'.repeat(43), expires: '2026-12-24T10:00:00.000Z' }
    },
    postRecipients: async (_service: string, _id: string, list: { email: string; copies: { key: string; wrapped: string }[] }[]) => {
      posted.push(list)
      if (postFails) throw new real.ShareNetError('failed', postFails)
      return list.map((r, i) => ({ id: `RecipientIdNumber${i}`, email: r.email, token: String(i).repeat(43), mailed: i === 0 }))
    }
  }
})
/** CR-083: the recipients posted, the keys looked up, and what fails. */
const posted: { email: string; copies: { key: string; wrapped: string }[] }[][] = []
const lookups: string[][] = []
let lookupFails: string | null = null
let postFails: string | null = null
const recipientKeys = new Map<string, string[]>()
vi.mock('../src/main/accountNet', async (original) => {
  const real = await original<typeof import('../src/main/accountNet')>()
  return {
    ...real,
    lookupKeys: async (_service: string, emails: string[]) => {
      lookups.push(emails)
      if (lookupFails) throw new real.AccountNetError(403, lookupFails)
      return Object.fromEntries(emails.map((e) => [e, recipientKeys.get(e) ?? []]))
    }
  }
})
let signedIn = true
vi.mock('../src/main/account', () => ({ deviceAuthorize: () => () => (signedIn ? 'KeeStore-Device test' : null), encryptionKeyReady: async () => null }))
vi.mock('../src/main/deviceKey', () => ({
  refuseDevice: (_s: string, reason: string) => (reason === 'device-removed' ? (forgotten(), true) : reason === 'unknown-device' ? (kept(), true) : false),
  currentDevice: () => (signedIn ? { deviceId: 'd' } : null), serviceKey: (s: string) => new URL(s).origin,
  encryptionPublicKey: () => null, openKeyCopy: async () => null }))

const { registerShare } = await import('../src/main/share')
const { parseShareLink, shareAddress, shareKeyCheck, shareLink } = await import('../src/shared/share')
const recorded: unknown[] = []
/** CR-076: the live shares the engine gives per database, and the statuses given back to it. */
const docShares = new Map<string, { id: string; service: string; title?: string; kind?: string; item?: string }[]>()
const applied: { id: string; gone: boolean; viewsLeft: number | null; reason?: string | null }[][] = []
registerShare({
  windowOf: () => ({ key: 'w' }),
  allow: () => {},
  ask: async (request: EngineRequest) => {
    if (request.action === 'shareBuild') builds.push(request)
    if (request.action === 'shareBuild') return { ok: true, value: { data: new Uint8Array([3, 0xd9, 0xa2, 0x9a]).buffer, key: new Uint8Array(32).buffer, title: 'Mail', entries: 1 } }
    if (request.action === 'shareIds') return { ok: true, value: (docShares.get(request.doc) ?? []).map((x) => ({ title: 'T', ...x })) }
    if (request.action === 'shareStatus') {
      applied.push(request.statuses)
      return { ok: true, value: true }
    }
    if (request.action === 'shareToken') return { ok: true, value: request.doc === 'd1' ? (tokens.get(request.id) ?? null) : null }
    if (request.action === 'shareRecord') {
      recorded.push(request)
      return { ok: true, value: true }
    }
    return { ok: false, error: 'failed' as const }
  }
})

const create = () =>
  handlers.get('share:create')!({}, { doc: 'd1', kind: 'entry', ids: ['e1'], attachments: false, expires: 86_400, views: 5, password: '' }) as Promise<{ ok: boolean; value?: { link: string } }>

const status = (doc: string) => handlers.get('share:status')!({}, doc) as Promise<{ changed: boolean; gone: { id: string; title: string; reason: string | null }[] }>
const refreshShares = (doc: string, ids: unknown) => handlers.get('share:refresh')!({}, doc, ids) as Promise<{ changed: boolean }>
let sessionNo = 0
/** A service of its own: a new session for the statuses. */
const newSession = (): string => (service = `http://s${++sessionNo}.test`)

beforeEach(() => {
  service = 'http://share.test'
  listed = []
  infos.clear()
  calls.list = 0
  calls.info = 0
  docShares.clear()
  applied.length = 0
  uploads.length = 0
  uploadSettings.length = 0
  opens.length = 0
  checks.upload.length = 0
  checks.open.length = 0
  tokens.clear()
  builds.length = 0
  recorded.length = 0
  refuseSigned = null
  tooBig = false
  signedIn = true
  forgotten.mockClear()
  kept.mockClear()
  posted.length = 0
  lookups.length = 0
  lookupFails = null
  postFails = null
  recipientKeys.clear()
})

describe('Share options (CR-077)', () => {
  const make = (o: Record<string, unknown>) =>
    handlers.get('share:create')!({}, { doc: 'd1', kind: 'entry', ids: ['e1'], attachments: false, expires: 86_400, views: 5, password: '', ...o }) as Promise<{ ok: boolean; problem?: string }>

  it('never expires with views without limit only', async () => {
    expect(await make({ expires: 0, views: 0 })).toMatchObject({ ok: true })
    expect(uploadSettings).toEqual([{ expires: 0, views: 0, password: false }])
    expect(await make({ expires: 0, views: 5 })).toMatchObject({ ok: false, cause: 'bad request' })
    expect(uploads).toHaveLength(1)
  })

  it('takes any expiry of a specific date, within bounds', async () => {
    expect(await make({ expires: 5 * 86_400 + 1234 })).toMatchObject({ ok: true })
    expect(await make({ expires: 30 })).toMatchObject({ ok: false })
    expect(await make({ expires: 3661 * 86_400 })).toMatchObject({ ok: false })
    expect(await make({ expires: 1.5 })).toMatchObject({ ok: false })
    expect(uploadSettings).toEqual([{ expires: 5 * 86_400 + 1234, views: 5, password: false }])
  })

  it('gives the engine the exclusions chosen for one entry or one group, none otherwise', async () => {
    await make({ exclude: { fields: ['Password'], files: ['a.txt'] } })
    await make({})
    await make({ kind: 'group', exclude: { fields: ['PIN'], files: [] } })
    expect(builds.map((b) => (b as { exclude: unknown }).exclude)).toEqual([{ fields: ['Password'], files: ['a.txt'] }, null, { fields: ['PIN'], files: [] }])
    // A group's rules are field names only.
    expect(await make({ kind: 'group', exclude: { fields: [], files: ['a.txt'] } })).toMatchObject({ ok: false })
    expect(await make({ ids: ['e1', 'e2'], exclude: { fields: [], files: [] } })).toMatchObject({ ok: false })
    expect(await make({ exclude: { fields: [3], files: [] } })).toMatchObject({ ok: false })
    expect(await make({ exclude: { fields: [], files: [], more: [] } })).toMatchObject({ ok: false })
    expect(builds).toHaveLength(3)
  })
})

describe('Opens without a view (CR-078)', () => {
  const make = (o: Record<string, unknown>) =>
    handlers.get('share:create')!({}, { doc: 'd1', kind: 'entry', ids: ['e1'], attachments: false, expires: 86_400, views: 5, password: '', ...o }) as Promise<{ ok: boolean }>

  it('sends the re-open delay within bounds, 10 minutes at most for one view, none without a view limit', async () => {
    expect(await make({ reopen: 30 })).toMatchObject({ ok: true })
    expect(await make({ views: 1, reopen: 10 })).toMatchObject({ ok: true })
    expect(await make({ views: 0, reopen: 60 })).toMatchObject({ ok: true })
    expect(await make({ reopen: 0 })).toMatchObject({ ok: true })
    expect(uploadSettings).toEqual([
      { expires: 86_400, views: 5, password: false, reopen: 30 },
      { expires: 86_400, views: 1, password: false, reopen: 10 },
      { expires: 86_400, views: 0, password: false },
      { expires: 86_400, views: 5, password: false }
    ])
    for (const bad of [{ views: 1, reopen: 11 }, { reopen: 1441 }, { reopen: -1 }, { reopen: 2.5 }, { reopen: '5' }]) expect(await make(bad)).toMatchObject({ ok: false })
    expect(uploads).toHaveLength(4)
  })

  it('sends the subject trimmed, none when empty, and refuses one over 200 characters (CR-079)', async () => {
    await make({ subject: '  Bank – Ada  ' })
    await make({ subject: '   ' })
    await make({ subject: 'é'.repeat(200) })
    expect(uploadSettings.map((o) => (o as { subject?: string }).subject)).toEqual(['Bank – Ada', undefined, 'é'.repeat(200)])
    expect(await make({ subject: 'é'.repeat(201) })).toMatchObject({ ok: false })
    expect(await make({ subject: 42 })).toMatchObject({ ok: false })
    expect(uploads).toHaveLength(3)
  })

  const id = 'OwNeDsHaReIdEnTiFiErXy'
  const link = (sid = id) => shareLink(service, sid, new Uint8Array(32).fill(7))

  beforeEach(() => {
    service = 'https://share.example'
  })

  it('opens a share of this database with its owner token, and says so', async () => {
    tokens.set(id, { service, token: 'O'.repeat(43) })
    infos.set(id, 3)
    expect(await handlers.get('share:info')!({}, link(), 'd1')).toMatchObject({ ok: true, value: { viewsLeft: 3, owned: true } })
    expect(await handlers.get('share:open')!({}, link(), 'd1')).toMatchObject({ ok: true })
    expect(opens).toEqual(['O'.repeat(43)])
  })

  it('opens any other share as before: another database, another service, no database', async () => {
    // Ids not opened before in this session: an opened share is not fetched again.
    const elsewhere = 'ElSeWhErEsHaReIdEnTiFi'
    tokens.set(elsewhere, { service: 'https://other.example', token: 'O'.repeat(43) })
    infos.set(elsewhere, 3)
    expect((await handlers.get('share:info')!({}, link(elsewhere), 'd1')) as { value: object }).not.toHaveProperty('value.owned')
    const other = 'AnOtHeRsHaReIdEnTiFiEr'
    await handlers.get('share:open')!({}, link(elsewhere), 'd1')
    tokens.set(other, { service, token: 'P'.repeat(43) })
    await handlers.get('share:open')!({}, link(other), 'd2')
    await handlers.get('share:open')!({}, link('ThIrDsHaReIdEnTiFiErZz'), null)
    expect(opens).toEqual([undefined, undefined, undefined])
  })
})

describe('Share… with an account', () => {
  it('signs the upload when signed in', async () => {
    const r = await create()
    expect(r.ok).toBe(true)
    expect(uploads).toEqual([{ signed: true }])
    expect(forgotten).not.toHaveBeenCalled()
  })

  it('sends nothing when signed out', async () => {
    signedIn = false
    expect(await create()).toMatchObject({ ok: false, problem: 'signed-out' })
    expect(uploads).toEqual([])
    expect(recorded).toHaveLength(0)
  })

  it('a refused device is signed out, and nothing is shared', async () => {
    refuseSigned = 'device-removed'
    expect(await create()).toMatchObject({ ok: false, problem: 'signed-out' })
    expect(forgotten).toHaveBeenCalledOnce()
    expect(uploads).toEqual([{ signed: true }])
    expect(recorded).toHaveLength(0)
  })

  it('a device unknown to the service is signed out with its key kept (BUG-022)', async () => {
    refuseSigned = 'unknown-device'
    expect(await create()).toMatchObject({ ok: false, problem: 'signed-out' })
    expect(kept).toHaveBeenCalledOnce()
    expect(forgotten).not.toHaveBeenCalled()
    expect(recorded).toHaveLength(0)
  })

  it('a refusal that is not about the device keeps it, and is not retried', async () => {
    refuseSigned = 'stale'
    expect((await create()).ok).toBe(false)
    expect(forgotten).not.toHaveBeenCalled()
    expect(uploads).toEqual([{ signed: true }])
  })

  it('other refusals are not retried and keep the device', async () => {
    tooBig = true
    expect(await create()).toMatchObject({ ok: false, problem: 'too-big' })
    expect(uploads).toEqual([{ signed: true }])
    expect(forgotten).not.toHaveBeenCalled()
  })
})

describe('share status from the service (CR-076)', () => {
  const id = (n: number): string => `Share${String(n).padStart(17, '0')}`

  it('asks the account\'s shares once per session, and gives the engine the gone ones and the views left', async () => {
    const svc = newSession()
    docShares.set('d1', [{ id: id(1), service: svc, title: 'Bank', kind: 'group', item: 'GroupUuid000000000000A' }, { id: id(2), service: svc }])
    docShares.set('d2', [{ id: id(3), service: `${svc}/` }])
    listed = [
      { id: id(1), gone: true, viewsLeft: 0, reason: 'burned' },
      { id: id(2), gone: false, viewsLeft: 3 },
      { id: id(3), gone: false, viewsLeft: null }
    ]
    // The gone ones are named, with why, for the stripe.
    expect(await status('d1')).toEqual({ changed: true, gone: [{ id: id(1), title: 'Bank', reason: 'burned', kind: 'group', item: 'GroupUuid000000000000A' }] })
    expect(applied).toEqual([[listed[0], listed[1]]])
    expect(await status('d2')).toEqual({ changed: true, gone: [] })
    expect(applied[1]).toEqual([listed[2]])
    expect(calls).toEqual({ list: 1, info: 0 })
  })

  it('looks up by id the shares not in the account\'s list, without taking them as gone', async () => {
    const svc = newSession()
    docShares.set('d1', [1, 2, 3, 4].map((n) => ({ id: id(n), service: svc })))
    infos.set(id(1), 4)
    infos.set(id(2), 'gone')
    infos.set(id(3), 'unknown')
    infos.set(id(4), 'failed')
    await status('d1')
    expect(applied[0]).toEqual([
      { id: id(1), gone: false, viewsLeft: 4 },
      { id: id(2), gone: true, viewsLeft: 0, reason: null },
      { id: id(3), gone: true, viewsLeft: 0, reason: null }
    ])
    expect(calls.info).toBe(4)
  })

  it('looks up at most 20 shares a session', async () => {
    const svc = newSession()
    docShares.set('d1', Array.from({ length: 30 }, (_, n) => ({ id: id(n), service: svc })))
    for (let n = 0; n < 30; n++) infos.set(id(n), 1)
    await status('d1')
    await status('d1')
    expect(calls.info).toBe(20)
    expect(applied.at(-1)).toHaveLength(20)
  })

  it('signed out: no account list, only the lookups', async () => {
    const svc = newSession()
    signedIn = false
    docShares.set('d1', [{ id: id(1), service: svc }])
    infos.set(id(1), 'gone')
    await status('d1')
    expect(calls).toEqual({ list: 0, info: 1 })
    expect(applied[0]).toEqual([{ id: id(1), gone: true, viewsLeft: 0, reason: null }])
  })

  it('the account list refused: an unknown device is kept, a removed one forgotten, the lookups go on (BUG-022)', async () => {
    for (const reason of ['unknown-device', 'device-removed']) {
      const svc = newSession()
      refuseSigned = reason
      docShares.set('d1', [{ id: id(1), service: svc }])
      infos.set(id(1), 2)
      await status('d1')
      expect(applied.at(-1)).toEqual([{ id: id(1), gone: false, viewsLeft: 2 }])
    }
    expect(kept).toHaveBeenCalledOnce()
    expect(forgotten).toHaveBeenCalledOnce()
  })

  it('asks nothing for a database without live shares, or with shares of another service only', async () => {
    newSession()
    expect(await status('d1')).toEqual({ changed: false, gone: [] })
    docShares.set('d2', [{ id: id(1), service: 'https://elsewhere.test' }])
    expect(await status('d2')).toEqual({ changed: false, gone: [] })
    expect(calls).toEqual({ list: 0, info: 0 })
    expect(applied).toEqual([])
  })

  it('a share made in this session is known without asking', async () => {
    const svc = newSession()
    listed = []
    const made = await create()
    expect(made.ok).toBe(true)
    docShares.set('d1', [{ id: 'AbCdEfGhIjKlMnOpQrStUv', service: svc }])
    await status('d1')
    expect(applied[0]).toEqual([{ id: 'AbCdEfGhIjKlMnOpQrStUv', gone: false, viewsLeft: 5 }])
    expect(calls.info).toBe(0)
  })
  it('the Share dialog asks its active links again, at most 10, only the database\'s own', async () => {
    const svc = newSession()
    docShares.set('d1', Array.from({ length: 12 }, (_, n) => ({ id: id(n), service: svc })))
    for (let n = 0; n < 12; n++) infos.set(id(n), 3)
    await status('d1')
    calls.info = 0
    infos.set(id(0), 2)
    infos.set(id(1), 0)
    expect(await refreshShares('d1', [...Array.from({ length: 12 }, (_, n) => id(n)), 'NotThisDatabase000000'])).toEqual({ changed: true })
    expect(calls.info).toBe(10)
    expect(applied.at(-1)?.slice(0, 2)).toEqual([
      { id: id(0), gone: false, viewsLeft: 2 },
      { id: id(1), gone: true, viewsLeft: 0, reason: 'burned' }
    ])
    // Asked again each time the dialog opens.
    await refreshShares('d1', [id(0)])
    expect(calls.info).toBe(11)
    expect(await refreshShares('d1', 'not a list')).toEqual({ changed: false })
  })
  it('a share with recipients removed from the account\'s list (CR-084) is asked on its own, and told gone', async () => {
    const svc = newSession()
    const recipients = [{ id: 'RecipientIdNumber0', email: 'sam@example.org', viewsLeft: 2, revoked: false, mailed: true }]
    listed = [{ id: id(0), gone: false, viewsLeft: 3, recipients }, { id: id(1), gone: false, viewsLeft: 3, recipients }]
    docShares.set('d1', [{ id: id(0), service: svc }, { id: id(1), service: svc }])
    await status('d1')
    listed = [{ id: id(0), gone: false, viewsLeft: 2, recipients }]
    infos.set(id(1), 'unknown')
    calls.info = 0
    expect(await refreshShares('d1', [id(0), id(1)])).toEqual({ changed: true })
    expect(calls.info).toBe(1)
    expect(applied.at(-1)).toEqual([
      { id: id(0), gone: false, viewsLeft: 2, recipients },
      { id: id(1), gone: true, viewsLeft: 0, reason: null }
    ])
  })
})

describe('the key sent separately (CR-082)', () => {
  const make = (o: Record<string, unknown> = {}) =>
    handlers.get('share:create')!({}, { doc: 'd1', kind: 'entry', ids: ['e1'], attachments: false, expires: 86_400, views: 5, password: '', ...o }) as Promise<{ ok: boolean; value?: { link: string } }>

  beforeEach(() => {
    service = 'https://share.example'
  })

  it('uploads the check of the link key, and records whether the key goes apart', async () => {
    const r = await make({ keySeparate: true })
    expect(r.ok).toBe(true)
    const key = parseShareLink(r.value!.link)!.key
    expect(checks.upload).toEqual([await shareKeyCheck(key)])
    expect((recorded[0] as { record: { keySeparate?: boolean } }).record.keySeparate).toBe(true)
    await make({ keySeparate: false })
    expect((recorded[1] as { record: { keySeparate?: boolean } }).record).not.toHaveProperty('keySeparate')
    expect(await make({ keySeparate: 'yes' })).toMatchObject({ ok: false, cause: 'bad request' })
  })

  it('says what a share is from its link without the key; opening needs the key, and sends its check', async () => {
    const id = 'KeYlEsSsHaReIdEnTiFiEr'
    infos.set(id, 2)
    const key = new Uint8Array(32).fill(9)
    expect(await handlers.get('share:info')!({}, shareAddress(service, id), null)).toMatchObject({ ok: true, value: { viewsLeft: 2 } })
    expect(await handlers.get('share:open')!({}, shareAddress(service, id), null)).toMatchObject({ ok: false, problem: 'unknown' })
    expect(await handlers.get('share:open')!({}, shareLink(service, id, key), null)).toMatchObject({ ok: true })
    expect(checks.open).toEqual([await shareKeyCheck(new Uint8Array(32).fill(9))])
  })
})

describe('Recipients (CR-083)', () => {
  const make = (o: Record<string, unknown>) =>
    handlers.get('share:create')!({}, { doc: 'd1', kind: 'entry', ids: ['e1'], attachments: false, expires: 86_400, views: 5, password: '', ...o }) as Promise<{ ok: boolean; problem?: string; cause?: string; value?: { link: string; recipients?: { id: string; email: string; link: string; mailed: boolean }[]; recipientsProblem?: string } }>

  it('looks the keys up first, then sends each recipient copies of the key only its keys open', async () => {
    const { importEncryptionKey, newEncryptionKeyPair, unwrapShareKey } = await import('../src/shared/shareWrap')
    const pair = await newEncryptionKeyPair()
    const other = await newEncryptionKeyPair()
    recipientKeys.set('sam@example.org', [pair.publicKey, other.publicKey])
    const r = await make({ recipients: [' Sam@Example.org ', 'kim@example.org', 'sam@example.org'] })
    expect(r).toMatchObject({ ok: true })
    // Trimmed, lower case, once each.
    expect(lookups).toEqual([['sam@example.org', 'kim@example.org']])
    expect(posted).toHaveLength(1)
    const [sam, kim] = posted[0]
    expect(sam.copies.map((c) => c.key)).toEqual([pair.publicKey, other.publicKey])
    expect(kim.copies).toEqual([])
    expect(await unwrapShareKey(sam.copies[0].wrapped, await importEncryptionKey(pair.privateKey), pair.publicKey)).toEqual(new Uint8Array(32))
    // Each recipient's link: its token, never the key.
    expect(r.value!.recipients).toEqual([
      { id: 'RecipientIdNumber0', email: 'sam@example.org', mailed: true, link: `${service}/s/AbCdEfGhIjKlMnOpQrStUv?r=${'0'.repeat(43)}` },
      { id: 'RecipientIdNumber1', email: 'kim@example.org', mailed: false, link: `${service}/s/AbCdEfGhIjKlMnOpQrStUv?r=${'1'.repeat(43)}` }
    ])
    expect((recorded[0] as { record: { recipients: unknown } }).record.recipients).toEqual([
      { id: 'RecipientIdNumber0', email: 'sam@example.org' },
      { id: 'RecipientIdNumber1', email: 'kim@example.org' }
    ])
  })

  it('shares nothing when the keys can’t be had, and keeps the link when the recipients can’t be named', async () => {
    lookupFails = 'plan'
    expect(await make({ recipients: ['sam@example.org'] })).toMatchObject({ ok: false, cause: 'recipients: plan' })
    expect(uploads).toHaveLength(0)
    lookupFails = null
    postFails = 'too-late'
    const r = await make({ recipients: ['sam@example.org'] })
    expect(r).toMatchObject({ ok: true, value: { recipientsProblem: 'too-late' } })
    expect(r.value!.recipients).toBeUndefined()
    expect((recorded[0] as { record: { recipients?: unknown } }).record.recipients).toBeUndefined()
  })

  it('refuses addresses that aren’t, and more than ten', async () => {
    expect(await make({ recipients: ['nope'] })).toMatchObject({ ok: false, cause: 'bad request' })
    expect(await make({ recipients: Array.from({ length: 11 }, (_, i) => `a${i}@example.org`) })).toMatchObject({ ok: false, cause: 'bad request' })
    expect(await make({ recipients: 'a@example.org' })).toMatchObject({ ok: false, cause: 'bad request' })
    expect(lookups).toHaveLength(0)
  })

  it('opens a recipient’s link with its token (its own views)', async () => {
    service = 'https://share.example'
    const id = 'RecipientShareIdNumber1'
    const token = 'R'.repeat(43)
    expect(await handlers.get('share:open')!({}, shareLink(service, id, new Uint8Array(20).fill(1), token), null)).toMatchObject({ ok: true })
    expect(opens).toEqual([`r:${token}`])
  })
})
