/**
 * The secrets the main process hands on itself (CR-057 part 3): copies, auto-type, SSH keys, master keys for Touch ID
 * and key files. The window names what it wants; the main process asks the vault engine through its own port, and the
 * secret goes from there to the clipboard, the keyboard, the agent or the sealed store. It never reaches a window.
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { readFile } from 'node:fs/promises'
import type { EngineResult, KeyedResult, SshAddedAtOpen, SshKeyInfo, SshStatus, VaultCopyResult } from '../shared/api'
import type { TypeResult, TypeStep } from '../shared/autotype'
import type { AutoTypeView, EngineRequest, SshKeyView, SshSettings, TotpView } from '../shared/engine'
import { t } from '../shared/i18n'

export interface VaultSecretsHost {
  /** Asks the vault engine as the main process. */
  ask(request: EngineRequest): Promise<EngineResult>
  /** Whether an IPC message comes from the main window's own page. */
  fromMainPage(e: IpcMainInvokeEvent): boolean
  touchIdOn(): boolean
  sshAgentOn(): boolean
  copySecret(text: string): Promise<void>
  copyText(text: string): Promise<void>
  /** Types into the application behind the main window, if it is in front. */
  typeSteps(steps: TypeStep[]): Promise<TypeResult>
  ssh: {
    status(): Promise<SshStatus>
    info(file: Uint8Array, passphrase: string): Promise<SshKeyInfo>
    add(owner: string, file: Uint8Array, passphrase: string, o: { confirm: boolean; lifetime: number; removeAtClose: boolean; again: boolean }): Promise<boolean>
    remove(file: Uint8Array, passphrase: string): Promise<void>
  }
  quickUnlock: {
    keep(doc: string, secret: Buffer, unlockedAt?: number): void
    open(doc: string): Promise<{ secret: Buffer; at: number } | { cancelled: true } | { refused: true; left: number }>
  }
  /** The key file a request names, if the user chose it or it is remembered for that database; else it throws. */
  keyFilePath(path: unknown, db: unknown): string
}

const MAX_ID = 64
const id = (v: unknown): string => {
  if (typeof v !== 'string' || !v || v.length > MAX_ID) throw new Error(t('autotype.failed'))
  return v
}

/** An ArrayBuffer of its own, for the engine (the Buffer's memory may be shared with others). */
const ownBuffer = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

/**
 * Copies a field of an entry ('totp': its current code) from the vault to the clipboard. 'gone': the entry or its
 * database is no longer there; 'empty': nothing to copy.
 */
export async function copyFromVault(
  host: Pick<VaultSecretsHost, 'ask' | 'copySecret' | 'copyText'>,
  doc: string,
  entry: string,
  field: unknown,
  version: number | null = null
): Promise<VaultCopyResult> {
  const exists = await host.ask({ action: 'itemsInfo', doc, kind: 'entry', ids: [entry] })
  if (!exists.ok || !(exists.value as unknown[]).length) return 'gone'
  if (field === 'totp') {
    const r = await host.ask({ action: 'totp', doc, entry })
    const code = r.ok ? (r.value as TotpView).code : ''
    if (!code) return 'empty'
    await host.copySecret(code)
    return 'copied'
  }
  if (typeof field !== 'string') return 'empty'
  // A secret is cleared from the clipboard later: the vault says which fields are, as its views hide them.
  const r = await host.ask({ action: 'forClipboard', doc, entry, field, version })
  const copied = r.ok ? (r.value as { text: string; secret: boolean }) : null
  if (!copied?.text) return 'empty'
  if (copied.secret) await host.copySecret(copied.text)
  else await host.copyText(copied.text)
  return 'copied'
}

export function registerVaultSecrets(host: VaultSecretsHost): void {
  const handle = <A extends unknown[], R>(channel: string, handler: (...args: A) => Promise<R>): void => {
    ipcMain.handle(channel, async (e, ...args) => {
      if (!host.fromMainPage(e)) throw new Error(t('main.notFromWindow'))
      return handler(...(args as A))
    })
  }
  const value = async <T>(request: EngineRequest): Promise<T | null> => {
    const r = await host.ask(request)
    return r.ok ? (r.value as T) : null
  }

  // ---------------------------------------------------------------- clipboard and auto-type

  handle('vault:copy', (doc: unknown, entry: unknown, field: unknown, version: unknown): Promise<VaultCopyResult> =>
    copyFromVault(host, id(doc), id(entry), field, typeof version === 'number' ? version : null)
  )

  handle('vault:auto-type', async (doc: unknown, entry: unknown, sequence: unknown): Promise<TypeResult | 'off' | 'gone'> => {
    const typed = await value<AutoTypeView>({ action: 'autoType', doc: id(doc), entry: id(entry), sequence: typeof sequence === 'string' ? sequence : null, window: null })
    if (!typed) return 'gone'
    if ('off' in typed) return 'off'
    return host.typeSteps(typed.steps)
  })

  // ---------------------------------------------------------------- SSH agent

  const sshOn = (): void => {
    if (!host.sshAgentOn()) throw new Error(t('ssh.off'))
  }
  const keyOf = async (doc: string, entry: string): Promise<SshKeyView> => {
    const key = await value<SshKeyView>({ action: 'sshKey', doc, entry })
    if (!key) throw new Error(t('panel.gone'))
    return key
  }
  /** The key file and its settings, or why it can't go to the agent. */
  const usable = (key: SshKeyView): { file: Uint8Array; settings: SshSettings } => {
    const s = key.settings
    if (!s || !key.file) throw new Error(s?.location === 'file' ? t('ssh.onDisk') : t('ssh.missing', { name: s?.attachment ?? '' }))
    if (s.destinations) throw new Error(t('ssh.destinations'))
    return { file: new Uint8Array(key.file), settings: s }
  }
  const give = async (doc: string, key: SshKeyView, again: boolean): Promise<void> => {
    const { file, settings: s } = usable(key)
    await host.ssh.add(doc, file, key.passphrase, { confirm: s.confirm, lifetime: s.useLifetime ? s.lifetime : 0, removeAtClose: s.removeAtClose, again })
  }

  handle('vault:ssh-info', async (doc: unknown, entry: unknown): Promise<SshKeyInfo | null> => {
    sshOn()
    const key = await keyOf(id(doc), id(entry))
    return key.file ? host.ssh.info(new Uint8Array(key.file), key.passphrase) : null
  })

  handle('vault:ssh-add', async (doc: unknown, entry: unknown): Promise<void> => {
    sshOn()
    const d = id(doc)
    await give(d, await keyOf(d, id(entry)), true)
  })

  handle('vault:ssh-remove', async (doc: unknown, entry: unknown): Promise<void> => {
    sshOn()
    const key = await keyOf(id(doc), id(entry))
    if (!key.file) throw new Error(t('ssh.missing', { name: key.settings?.attachment ?? '' }))
    await host.ssh.remove(new Uint8Array(key.file), key.passphrase)
  })

  handle('vault:ssh-add-at-open', async (doc: unknown): Promise<SshAddedAtOpen> => {
    const d = id(doc)
    const none: SshAddedAtOpen = { noAgent: null, failed: [] }
    if (!host.sshAgentOn() || !(await value<SshKeyView[]>({ action: 'sshAutoKeys', doc: d }))?.length) return none
    // No agent: said once, not for each key.
    const status = await host.ssh.status()
    if (!status.ok) return { noAgent: status.message, failed: [] }
    // Asked again: the database may have been locked while the agent was asked.
    const keys = (await value<SshKeyView[]>({ action: 'sshAutoKeys', doc: d })) ?? []
    const failed: SshAddedAtOpen['failed'] = []
    for (const key of keys) {
      if (!host.sshAgentOn()) break
      try {
        await give(d, key, false)
      } catch (err) {
        failed.push({ title: key.title, error: err instanceof Error ? err.message : String(err) })
      }
    }
    return { noAgent: null, failed }
  })

  // ---------------------------------------------------------------- master keys and key files

  const keyFile = async (ref: unknown): Promise<ArrayBuffer | null> => {
    if (ref === null || ref === undefined) return null
    const { path, db } = (typeof ref === 'object' ? ref : {}) as { path?: unknown; db?: unknown }
    return ownBuffer(await readFile(host.keyFilePath(path, db)))
  }
  /** Keeps a new master key for Touch ID, if asked and the option is on; wipes it either way. */
  const keepKey = (doc: string, key: ArrayBuffer | null, wanted: boolean, at?: number): void => {
    if (!key) return
    const bytes = Buffer.from(key)
    try {
      if (wanted && host.touchIdOn()) host.quickUnlock.keep(doc, bytes, at)
    } finally {
      bytes.fill(0)
      new Uint8Array(key).fill(0)
    }
  }
  /** The reply as the window may have it: without the master key. */
  const withoutKey = (r: EngineResult): EngineResult => (r.ok && r.value && typeof r.value === 'object' ? { ok: true, value: { ...r.value, key: null } } : r)

  handle('vault:keyed', async (raw: unknown): Promise<KeyedResult> => {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'bad-request' }
    const r = raw as Record<string, unknown>
    const keep = r.keep === true && host.touchIdOn()
    switch (r.action) {
      case 'open': {
        const doc = id(r.doc)
        let fromTouch: { secret: Buffer; at: number } | null = null
        if (r.touchId === true) {
          const opened = await host.quickUnlock.open(doc)
          if (!('secret' in opened)) return 'cancelled' in opened ? { touch: 'cancelled' } : { touch: 'refused', left: opened.left }
          fromTouch = opened
        }
        try {
          const { touchId: _touch, ...rest } = r
          const request = {
            ...rest,
            password: fromTouch ? null : rest.password,
            keyFile: fromTouch ? null : await keyFile(r.keyFile),
            key: fromTouch ? ownBuffer(fromTouch.secret) : null,
            keep
          } as EngineRequest
          const result = await host.ask(request)
          if (result.ok) keepKey(doc, (result.value as { key: ArrayBuffer | null }).key, keep)
          // The file can't be read for now (a drive that is away): the fingerprint can serve again.
          else if (fromTouch && result.error !== 'wrong-key' && result.error !== 'bad-request') host.quickUnlock.keep(doc, fromTouch.secret, fromTouch.at)
          return withoutKey(result)
        } finally {
          fromTouch?.secret.fill(0)
        }
      }
      case 'create':
      case 'exportGroup': {
        const result = await host.ask({ ...r, keyFile: await keyFile(r.keyFile), keep } as EngineRequest)
        if (result.ok) keepKey(id(r.action === 'create' ? r.doc : r.into), (result.value as { key: ArrayBuffer | null }).key, keep)
        return withoutKey(result)
      }
      case 'applySettings': {
        const key = r.key as { password?: unknown; keyFile?: unknown } | null
        const change = key && { ...key, keyFile: key.keyFile === 'keep' ? 'keep' : await keyFile(key.keyFile) }
        return host.ask({ ...r, key: change } as EngineRequest)
      }
      default:
        return { ok: false, error: 'bad-request' }
    }
  })

  handle('vault:keep-keys', async (docs: unknown): Promise<void> => {
    if (!Array.isArray(docs) || !host.touchIdOn()) return
    for (const item of docs.slice(0, 100)) {
      const { doc, unlockedAt } = (item ?? {}) as { doc?: unknown; unlockedAt?: unknown }
      const key = await value<ArrayBuffer>({ action: 'masterKey', doc: id(doc) })
      keepKey(id(doc), key, true, typeof unlockedAt === 'number' && Number.isFinite(unlockedAt) ? unlockedAt : undefined)
    }
  })
}
