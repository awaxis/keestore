/**
 * Settings → Account (CR-072 addition: accounts and device keys), in the main process. Signing in makes this
 * computer's device key and registers its public key with the code the service emailed; the private key is kept by
 * deviceKey.ts and never reaches a window. Windows only get the address, the device names and the plan.
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { cleanDeviceName, isCode, isEmail, isPuzzleProof, type AccountInfo, type AccountProblem, type AccountResult, type AccountState, type PuzzleProof } from '../shared/account'
import { t } from '../shared/i18n'
import type { SharedWithMe } from '../shared/share'
import { AccountNetError, accountInfo, accountKeys, addKeyCopies, endSession, registerDevice, registerEncryptionKey, removeDevice, renameDevice, requestChallenge, requestCode, sharedKeyCopy, sharedWithMe } from './accountNet'
import { PuzzleCancelled, solvePuzzle, type Solving } from './pow'
import { computerName, currentDevice, encryptionPublicKey, ensureEncryptionKey, forgetDevice, keepAccount, newDeviceKey, onDeviceChange, reWrapKeyCopy, refuseDevice, refusedDevice, renameCurrentDevice, retryDevice, saveDevice, secretStore, signRequest } from './deviceKey'
import { DeviceRefusedError, shareService, type Authorize } from './shareNet'

export interface AccountHost {
  windowOf(e: IpcMainInvokeEvent): { key: string } | null
  /** CR-092: another account is shown now, or none: every window is told. */
  changed(): void
  /** CR-100: whether the service has hosted databases, as it just said. */
  hosted(service: string, offered: boolean): void
  /** CR-100: this computer signed out of the account by the user's choice. */
  signedOut(service: string): Promise<void>
}

/** Signs requests to the service with this computer's device key; unsigned when not signed in. */
export const deviceAuthorize = (service: string): Authorize => (method, path, body) => signRequest(service, method, path, body)

/**
 * CR-083: this device's encryption key, given to the service once. Not reached or refused: tried again next time
 * (shares sent meanwhile are still readable with their key).
 */
export async function encryptionKeyReady(service: string): Promise<string | null> {
  const device = currentDevice(service)
  if (!device) return null
  try {
    return await ensureEncryptionKey(service, (publicKey) => registerEncryptionKey(service, device.deviceId, publicKey, deviceAuthorize(service)))
  } catch {
    return null
  }
}

export async function accountState(): Promise<AccountState> {
  const device = currentDevice(shareService())
  const kept = refusedDevice(shareService())
  let secure = false
  try {
    secure = await secretStore().secure()
  } catch {
    // No secret store at all: treated as an unsafe one.
  }
  return {
    signedIn: !!device,
    ...(device ? { email: device.email, ...(device.name ? { name: device.name } : {}), deviceId: device.deviceId, deviceName: device.deviceName, ...(device.limits ? { limits: device.limits } : {}) } : {}),
    webUrl: `${shareService()}/account`,
    secureStore: secure,
    computerName: computerName(),
    ...(kept ? { refused: { email: kept.email, deviceName: kept.deviceName, ...(kept.name ? { name: kept.name } : {}) } } : {})
  }
}

function fail<T>(err: unknown): AccountResult<T> {
  if (err instanceof PuzzleCancelled) return { ok: false, problem: 'cancelled' }
  if (err instanceof DeviceRefusedError) {
    // Removed (its key deleted), or unknown to the service (its key kept, BUG-022): this computer is signed out.
    // Any other refusal (a clock off, a signature refused) keeps the device: signing out would lose it for nothing.
    if (refuseDevice(shareService(), err.reason)) return { ok: false, problem: 'signed-out', cause: err.reason }
    return { ok: false, problem: err.reason === 'stale' ? 'clock' : 'failed', cause: err.reason }
  }
  if (err instanceof AccountNetError) {
    const byCode: Record<string, AccountProblem> = { 'bad-code': 'bad-code', 'too-many-devices': 'too-many-devices', 'sign-in-off': 'off', 'too-many': 'too-many', 'bad-request': 'bad-email', puzzle: 'puzzle', 'puzzle-expired': 'puzzle' }
    const problem = byCode[err.code] ?? (err.status === 429 ? 'too-many' : err.status === 503 ? 'off' : 'failed')
    return { ok: false, problem, cause: err.message }
  }
  return { ok: false, problem: 'failed', cause: err instanceof Error ? err.message : String(err) }
}

/** The check being solved (CR-074): one at a time, a new one stops the last. */
let solving: Solving | null = null

/** Asks the service a challenge and solves it for this address. */
async function check(service: string, email: string): Promise<PuzzleProof> {
  const { challenge, difficulty } = await requestChallenge(service)
  solving?.cancel()
  const mine = solvePuzzle(challenge, email, difficulty)
  solving = mine
  try {
    return { challenge, solution: await mine.result }
  } catch (err) {
    if (err instanceof PuzzleCancelled) throw err
    throw new AccountNetError(0, 'puzzle')
  } finally {
    if (solving === mine) solving = null
  }
}

export function registerAccount(host: AccountHost): void {
  const handle = <A extends unknown[], R>(channel: string, handler: (...args: A) => Promise<R> | R): void => {
    ipcMain.handle(channel, async (e, ...args) => {
      if (!host.windowOf(e)) throw new Error(t('main.notFromWindow'))
      return handler(...(args as A))
    })
  }

  /** What the avatar shows: the windows are only told when that changes. */
  const shown = (): string => {
    const device = currentDevice(shareService())
    const who = device ?? refusedDevice(shareService())
    return JSON.stringify([!!device, who?.email, who?.name])
  }
  let told: string | null = null
  onDeviceChange(() => {
    const now = shown()
    if (now === told) return
    told = now
    host.changed()
  })

  handle('account:state', (): Promise<AccountState> => accountState())

  handle('account:check', async (email: unknown): Promise<AccountResult<PuzzleProof>> => {
    if (!isEmail(email)) return { ok: false, problem: 'bad-email' }
    try {
      return { ok: true, value: await check(shareService(), email.trim().toLowerCase()) }
    } catch (err) {
      return fail(err)
    }
  })

  handle('account:cancelCheck', (): void => solving?.cancel())

  handle('account:requestCode', async (email: unknown, deviceName: unknown, proof: unknown): Promise<AccountResult<true>> => {
    if (!isEmail(email)) return { ok: false, problem: 'bad-email' }
    const service = shareService()
    const address = email.trim().toLowerCase()
    const name = cleanDeviceName(deviceName) || computerName()
    try {
      try {
        await requestCode(service, address, name, isPuzzleProof(proof) ? proof : await check(service, address))
      } catch (err) {
        // Its challenge expired or was already used (Send Again): solved again once, without a word.
        if (!(err instanceof AccountNetError && err.code === 'puzzle-expired')) throw err
        await requestCode(service, address, name, await check(service, address))
      }
      return { ok: true, value: true }
    } catch (err) {
      return fail(err)
    }
  })

  handle('account:signIn', async (email: unknown, code: unknown, name: unknown, allowWeakStore: unknown): Promise<AccountResult<AccountState>> => {
    if (!isEmail(email)) return { ok: false, problem: 'bad-email' }
    if (!isCode(code)) return { ok: false, problem: 'bad-code' }
    const store = secretStore()
    if (!(await store.available())) return { ok: false, problem: 'failed', cause: t('account.noSecretStore') }
    if (!(await store.secure()) && allowWeakStore !== true) return { ok: false, problem: 'weak-store' }
    const service = shareService()
    const deviceName = cleanDeviceName(name) || computerName()
    const { publicKey, privateKey } = newDeviceKey()
    try {
      const r = await registerDevice(service, { email: email.trim().toLowerCase(), code, publicKey, name: deviceName })
      await saveDevice({ service, email: r.email, deviceId: r.deviceId, deviceName: r.deviceName, limits: r.limits }, privateKey)
      host.hosted(service, r.hosted)
      // CR-083: its encryption key, so shares sent to the account from now on open here without their key.
      await encryptionKeyReady(service)
      return { ok: true, value: await accountState() }
    } catch (err) {
      return fail(err)
    }
  })

  // BUG-022: Try Again with the device the service said it didn't know; refused again if it still doesn't.
  handle('account:retry', async (): Promise<AccountResult<AccountState>> => {
    const service = shareService()
    if (!retryDevice(service)) return { ok: true, value: await accountState() }
    try {
      const info = await accountInfo(service, deviceAuthorize(service))
      keepAccount(service, info)
      host.hosted(service, info.hosted)
      return { ok: true, value: await accountState() }
    } catch (err) {
      const r = fail<AccountState>(err)
      // Not reached, or any other failure: still not known to work, so still refused.
      if (currentDevice(service)) refuseDevice(service, 'unknown-device')
      return r
    }
  })

  handle('account:info', async (): Promise<AccountResult<AccountInfo>> => {
    const service = shareService()
    if (!currentDevice(service)) return { ok: false, problem: 'signed-out' }
    try {
      const info = await accountInfo(service, deviceAuthorize(service))
      // A changed plan shows in Share… from now on, a changed name in the title bar.
      keepAccount(service, info)
      host.hosted(service, info.hosted)
      // CR-083: a device signed in before encryption keys gets one now.
      await encryptionKeyReady(service)
      return { ok: true, value: info }
    } catch (err) {
      return fail(err)
    }
  })

  handle('account:rename', async (id: unknown, name: unknown): Promise<AccountResult<true>> => {
    const service = shareService()
    const device = currentDevice(service)
    const clean = cleanDeviceName(name)
    if (!device) return { ok: false, problem: 'signed-out' }
    if (typeof id !== 'string' || !clean) return { ok: false, problem: 'failed', cause: 'bad request' }
    try {
      await renameDevice(service, id, clean, deviceAuthorize(service))
      if (id === device.deviceId) renameCurrentDevice(service, clean)
      return { ok: true, value: true }
    } catch (err) {
      return fail(err)
    }
  })

  handle('account:remove', async (id: unknown): Promise<AccountResult<true>> => {
    const service = shareService()
    const device = currentDevice(service)
    if (!device) return { ok: false, problem: 'signed-out' }
    if (typeof id !== 'string') return { ok: false, problem: 'failed', cause: 'bad request' }
    try {
      await removeDevice(service, id, deviceAuthorize(service))
      if (id === device.deviceId) {
        forgetDevice(service)
        await host.signedOut(service)
      }
      return { ok: true, value: true }
    } catch (err) {
      return fail(err)
    }
  })

  // CR-079: a browser session on the website, ended from here.
  handle('account:endSession', async (id: unknown): Promise<AccountResult<true>> => {
    const service = shareService()
    if (!currentDevice(service)) return { ok: false, problem: 'signed-out' }
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) return { ok: false, problem: 'failed', cause: 'bad request' }
    try {
      await endSession(service, id, deviceAuthorize(service))
      return { ok: true, value: true }
    } catch (err) {
      return fail(err)
    }
  })

  // CR-083: the shares sent to the account's address.
  handle('account:sharedWithMe', async (): Promise<AccountResult<SharedWithMe[]>> => {
    const service = shareService()
    if (!currentDevice(service)) return { ok: false, problem: 'signed-out' }
    try {
      await encryptionKeyReady(service)
      return { ok: true, value: await sharedWithMe(service, deviceAuthorize(service)) }
    } catch (err) {
      return fail(err)
    }
  })

  // CR-083: the shares readable here, made readable on the account's other devices and browsers too. Answers how many.
  handle('account:makeReadable', async (): Promise<AccountResult<number>> => {
    const service = shareService()
    if (!currentDevice(service)) return { ok: false, problem: 'signed-out' }
    try {
      const own = encryptionPublicKey(service)
      const others = (await accountKeys(service, deviceAuthorize(service))).filter((k) => !k.current && k.key !== own).map((k) => k.key)
      if (!others.length) return { ok: true, value: 0 }
      let done = 0
      for (const s of await sharedWithMe(service, deviceAuthorize(service))) {
        if (!s.readableHere || s.goneAt) continue
        const wrapped = await sharedKeyCopy(service, s.id, deviceAuthorize(service))
        const copies = wrapped ? await reWrapKeyCopy(service, wrapped, others) : []
        if (!copies.length) continue
        await addKeyCopies(service, s.id, copies, deviceAuthorize(service))
        done++
      }
      return { ok: true, value: done }
    } catch (err) {
      return fail(err)
    }
  })

  handle('account:signOut', async (): Promise<AccountResult<true>> => {
    const service = shareService()
    const device = currentDevice(service)
    if (device) {
      // The service is asked to remove this device; signed out here even if it can't be reached.
      await removeDevice(service, device.deviceId, deviceAuthorize(service)).catch(() => {})
    }
    forgetDevice(service)
    await host.signedOut(service)
    return { ok: true, value: true }
  })
}
