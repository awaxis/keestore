/**
 * Hosted databases (CR-100) in the main process: their storage provider, and what the windows ask about them. Windows
 * get the names and states; the copies and the device key stay here.
 */
import { app, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import { hostedIdOf, hostedName, isHostedLocation, isKdbx4Argon2, type HostedList, type HostedOverview, type HostedProblem, type HostedResult } from '../shared/hosted'
import { t } from '../shared/i18n'
import { deviceAuthorize } from './account'
import { accountInfo } from './accountNet'
import { currentDevice, keepAccount, refusedDevice, refuseDevice, serviceKey } from './deviceKey'
import { createDatabase, fetchDatabase, listDatabases, saveDatabase } from './hostedNet'
import { HostedError, HostedStore } from './hostedStore'
import { DeviceRefusedError, shareService } from './shareNet'
import type { StorageProvider } from './storage'

export interface HostedHost {
  windowOf(e: IpcMainInvokeEvent): { key: string } | null
  /** A hosted database may be read and written by the windows from now on. */
  allow(location: string): void
  /** A database was just made in the account: among the recent ones, and allowed. */
  created(location: string): void
  /** Hosted databases whose copies are gone: no longer among the recent ones. */
  forgotten(locations: string[]): void
  changed(overview: HostedOverview): void
}

let host: HostedHost | null = null

const signedInTo = (): { service: string; email: string } | null => {
  const d = currentDevice(shareService())
  return d && { service: serviceKey(d.service), email: d.email }
}

const store = new HostedStore({
  get dir() {
    return join(app.getPath('userData'), 'hosted')
  },
  account: signedInTo,
  fetch: (id, have, quick) => fetchDatabase(shareService(), id, have, quick),
  save: (id, base, data) => saveDatabase(shareService(), id, base, data),
  changed: () => host?.changed(hostedOverview())
})

export const hostedOverview = (): HostedOverview => ({ offered: store.offers(serviceKey(shareService())), databases: store.states() })

export const nameOfHosted = (location: string): string => store.nameOf(location) ?? t('hosted.tabName')
export const hostedAccount = (location: string): string => store.accountOf(location) ?? ''
export const hasUnsent = (location: string): boolean => store.states().some((s) => s.location === location && s.unsent)
export const hasHostedCopy = (location: string): boolean => store.has(location)

export const hostedProvider: StorageProvider = {
  handles: isHostedLocation,
  name: (location) => nameOfHosted(location),
  read: (location, have) => store.read(location, have ?? null),
  write: (location, data, expected) => store.write(location, data, expected),
  watch: (location, changed) => store.watch(location, changed)
}

/** A window comes to the front: newer versions are asked for. */
export const hostedFocused = (): void => store.focused()

/** The service said whether it has hosted databases. */
export const hostedTold = (service: string, offered: boolean): void => store.setOffered(serviceKey(service), offered)

/** Asked once a day when signed in, so the commands show once the service has them. */
const ASK_EVERY = 24 * 60 * 60_000
async function ask(): Promise<void> {
  const service = shareService()
  if (!currentDevice(service) || Date.now() - store.askedAt() < ASK_EVERY) return
  store.setAsked(Date.now())
  try {
    const info = await accountInfo(service, deviceAuthorize(service))
    keepAccount(service, info)
    hostedTold(service, info.hosted)
  } catch (err) {
    if (err instanceof DeviceRefusedError) refuseDevice(service, err.reason)
  }
}

/** Before the first window: the copies are known, so their databases can be opened again. */
export async function loadHosted(allow: (location: string) => void): Promise<void> {
  await store.load()
  for (const s of store.states()) allow(s.location)
}

/**
 * Signed in, signed out, or removed from the account: the copies of other accounts go, but for those with changes to
 * send. A device the service doesn't know for now (BUG-022) keeps them all.
 */
export async function hostedAccountChanged(): Promise<void> {
  if (!refusedDevice(shareService())) {
    const a = signedInTo()
    const service = serviceKey(shareService())
    host?.forgotten(await store.forget((_l, k) => k.service === service && k.account !== a?.email && !k.unsent))
  }
  store.tell()
}

/** Signing out: every copy of the account goes. The user was asked first when some have changes to send. */
export async function hostedSignedOut(service: string): Promise<void> {
  host?.forgotten(await store.forget((_l, k) => k.service === serviceKey(service)))
}

/** The list of recent databases was cleared: their copies go, but for those with changes to send. */
export const clearHosted = (open: (location: string) => boolean): Promise<string[]> => store.forget((l, k) => !k.unsent && !open(l))

const PROBLEMS: Record<string, HostedProblem> = { 'too-many-databases': 'too-many-databases', 'too-many-deleted': 'too-many-deleted', 'too-big': 'too-big', 'not-a-database': 'weak-encryption', stale: 'clock' }

function fail<T>(err: unknown): HostedResult<T> {
  if (!(err instanceof HostedError)) return { ok: false, problem: 'failed', cause: err instanceof Error ? err.message : String(err) }
  const problem = PROBLEMS[err.message] ?? (err.kind === 'offline' || err.kind === 'plan' || err.kind === 'signed-out' ? err.kind : 'failed')
  return { ok: false, problem, cause: err.message }
}

export function registerHosted(h: HostedHost): void {
  host = h
  const handle = <A extends unknown[], R>(channel: string, handler: (...args: A) => Promise<R> | R): void => {
    ipcMain.handle(channel, async (e, ...args) => {
      if (!h.windowOf(e)) throw new Error(t('main.notFromWindow'))
      return handler(...(args as A))
    })
  }

  handle('hosted:overview', () => hostedOverview())

  handle('hosted:list', async (): Promise<HostedResult<HostedList>> => {
    const service = shareService()
    const a = signedInTo()
    if (!a) return { ok: false, problem: 'signed-out' }
    try {
      const r = await listDatabases(service)
      for (const d of r.databases) h.allow(d.location)
      return { ok: true, value: { online: true, account: a.email, ...r } }
    } catch (err) {
      const r = fail<HostedList>(err)
      if (r.ok || r.problem !== 'offline') return r
      const databases = store.copies(a.email)
      return { ok: true, value: { online: false, account: a.email, max: null, readOnly: false, databases } }
    }
  })

  handle('hosted:create', async (name: unknown, data: unknown): Promise<HostedResult<{ location: string; version: string }>> => {
    const service = shareService()
    if (!signedInTo()) return { ok: false, problem: 'signed-out' }
    const clean = hostedName(name)
    if (!clean || !(data instanceof ArrayBuffer)) return { ok: false, problem: 'failed', cause: 'bad request' }
    const bytes = new Uint8Array(data)
    if (!isKdbx4Argon2(bytes)) return { ok: false, problem: 'weak-encryption' }
    try {
      const d = await createDatabase(service, clean, bytes)
      await store.created(hostedIdOf(d.location), d.name || clean, d.version, bytes)
      h.created(d.location)
      return { ok: true, value: { location: d.location, version: String(d.version) } }
    } catch (err) {
      return fail(err)
    }
  })

  handle('hosted:send', async (): Promise<string[]> => {
    if (store.unsent().length) await store.check()
    return store.unsent()
  })

  ipcMain.on('hosted:dismiss-older', (_e, location: unknown) => {
    if (typeof location === 'string' && isHostedLocation(location)) void store.dismissOlder(location).catch(() => undefined)
  })

  store.start()
  void ask()
  setInterval(() => void ask(), 60 * 60_000)
}
