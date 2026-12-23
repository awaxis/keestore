// Share… in the main process with an account (CR-072 addition): uploads are signed by the device key; signed out,
// nothing is sent, and a device the service no longer knows is signed out.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineRequest } from '../src/shared/engine'

type Handler = (e: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, Handler>()

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) }, net: {}, session: {} }))

const uploads: { signed: boolean }[] = []
let refuseSigned: string | null = null
let tooBig = false
const forgotten = vi.fn()

vi.mock('../src/main/shareNet', async (original) => {
  const real = await original<typeof import('../src/main/shareNet')>()
  return {
    ...real,
    shareService: () => 'http://share.test',
    uploadShare: async (_service: string, _data: Uint8Array, _o: unknown, authorize?: (m: string, p: string, b: Uint8Array | null) => string | null) => {
      const auth = authorize?.('POST', '/api/shares', _data) ?? null
      uploads.push({ signed: !!auth })
      if (auth && refuseSigned) throw new real.DeviceRefusedError(refuseSigned)
      if (tooBig) throw new real.ShareNetError('too-big')
      return { id: 'AbCdEfGhIjKlMnOpQrStUv', token: 'T'.repeat(43), expires: '2026-12-24T10:00:00.000Z' }
    }
  }
})
let signedIn = true
vi.mock('../src/main/account', () => ({ deviceAuthorize: () => () => (signedIn ? 'KeeStore-Device test' : null) }))
vi.mock('../src/main/deviceKey', () => ({ forgetDevice: () => forgotten(), currentDevice: () => (signedIn ? { deviceId: 'd' } : null) }))

const { registerShare } = await import('../src/main/share')
const recorded: unknown[] = []
registerShare({
  windowOf: () => ({ key: 'w' }),
  allow: () => {},
  ask: async (request: EngineRequest) => {
    if (request.action === 'shareBuild') return { ok: true, value: { data: new Uint8Array([3, 0xd9, 0xa2, 0x9a]).buffer, key: new Uint8Array(32).buffer, title: 'Mail', entries: 1 } }
    if (request.action === 'shareRecord') {
      recorded.push(request)
      return { ok: true, value: true }
    }
    return { ok: false, error: 'failed' as const }
  }
})

const create = () =>
  handlers.get('share:create')!({}, { doc: 'd1', kind: 'entry', ids: ['e1'], attachments: false, expires: 86_400, views: 5, password: '' }) as Promise<{ ok: boolean; value?: { link: string } }>

beforeEach(() => {
  uploads.length = 0
  recorded.length = 0
  refuseSigned = null
  tooBig = false
  signedIn = true
  forgotten.mockClear()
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
