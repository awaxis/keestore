/**
 * Settings → Account (CR-072 addition: accounts and device keys), in the main process. Signing in makes this
 * computer's device key and registers its public key with the code the service emailed; the private key is kept by
 * deviceKey.ts and never reaches a window. Windows only get the address, the device names and the plan.
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { cleanDeviceName, isCode, isDeviceGone, isEmail, type AccountInfo, type AccountProblem, type AccountResult, type AccountState } from '../shared/account'
import { t } from '../shared/i18n'
import { AccountNetError, accountInfo, registerDevice, removeDevice, renameDevice, requestCode } from './accountNet'
import { computerName, currentDevice, forgetDevice, keepLimits, newDeviceKey, renameCurrentDevice, saveDevice, secretStore, signRequest } from './deviceKey'
import { DeviceRefusedError, shareService, type Authorize } from './shareNet'

export interface AccountHost {
  windowOf(e: IpcMainInvokeEvent): { key: string } | null
}

/** Signs requests to the service with this computer's device key; unsigned when not signed in. */
export const deviceAuthorize = (service: string): Authorize => (method, path, body) => signRequest(service, method, path, body)

export function accountState(): AccountState {
  const device = currentDevice(shareService())
  let secure = false
  try {
    secure = secretStore().secure
  } catch {
    // No secret store at all: treated as an unsafe one.
  }
  return {
    signedIn: !!device,
    ...(device ? { email: device.email, deviceId: device.deviceId, deviceName: device.deviceName, ...(device.limits ? { limits: device.limits } : {}) } : {}),
    secureStore: secure,
    computerName: computerName()
  }
}

function fail<T>(err: unknown): AccountResult<T> {
  if (err instanceof DeviceRefusedError) {
    // Removed from another device, or unknown to the service: this computer is signed out. Any other refusal (a
    // clock off, a signature refused) keeps the device: signing out would lose it for nothing.
    if (isDeviceGone(err.reason)) {
      forgetDevice()
      return { ok: false, problem: 'signed-out', cause: err.reason }
    }
    return { ok: false, problem: err.reason === 'stale' ? 'clock' : 'failed', cause: err.reason }
  }
  if (err instanceof AccountNetError) {
    const byCode: Record<string, AccountProblem> = { 'bad-code': 'bad-code', 'too-many-devices': 'too-many-devices', 'sign-in-off': 'off', 'too-many': 'too-many', 'bad-request': 'bad-email' }
    const problem = byCode[err.code] ?? (err.status === 429 ? 'too-many' : err.status === 503 ? 'off' : 'failed')
    return { ok: false, problem, cause: err.message }
  }
  return { ok: false, problem: 'failed', cause: err instanceof Error ? err.message : String(err) }
}

export function registerAccount(host: AccountHost): void {
  const handle = <A extends unknown[], R>(channel: string, handler: (...args: A) => Promise<R> | R): void => {
    ipcMain.handle(channel, async (e, ...args) => {
      if (!host.windowOf(e)) throw new Error(t('main.notFromWindow'))
      return handler(...(args as A))
    })
  }

  handle('account:state', (): AccountState => accountState())

  handle('account:requestCode', async (email: unknown, deviceName: unknown): Promise<AccountResult<true>> => {
    if (!isEmail(email)) return { ok: false, problem: 'bad-email' }
    try {
      await requestCode(shareService(), email.trim().toLowerCase(), cleanDeviceName(deviceName) || computerName())
      return { ok: true, value: true }
    } catch (err) {
      return fail(err)
    }
  })

  handle('account:signIn', async (email: unknown, code: unknown, name: unknown, allowWeakStore: unknown): Promise<AccountResult<AccountState>> => {
    if (!isEmail(email)) return { ok: false, problem: 'bad-email' }
    if (!isCode(code)) return { ok: false, problem: 'bad-code' }
    const store = secretStore()
    if (!store.available) return { ok: false, problem: 'failed', cause: t('account.noSecretStore') }
    if (!store.secure && allowWeakStore !== true) return { ok: false, problem: 'weak-store' }
    const service = shareService()
    const deviceName = cleanDeviceName(name) || computerName()
    const { publicKey, privateKey } = newDeviceKey()
    try {
      const r = await registerDevice(service, { email: email.trim().toLowerCase(), code, publicKey, name: deviceName })
      saveDevice({ service, email: r.email, deviceId: r.deviceId, deviceName: r.deviceName, limits: r.limits }, privateKey)
      return { ok: true, value: accountState() }
    } catch (err) {
      return fail(err)
    }
  })

  handle('account:info', async (): Promise<AccountResult<AccountInfo>> => {
    const service = shareService()
    if (!currentDevice(service)) return { ok: false, problem: 'signed-out' }
    try {
      const info = await accountInfo(service, deviceAuthorize(service))
      // A changed plan shows in Share… from now on.
      keepLimits(info.limits)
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
      if (id === device.deviceId) renameCurrentDevice(clean)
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
      if (id === device.deviceId) forgetDevice()
      return { ok: true, value: true }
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
    forgetDevice()
    return { ok: true, value: true }
  })
}
