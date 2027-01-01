/**
 * The secrets the main process hands on itself (CR-057 part 3): copies, auto-type, SSH keys, master keys for Touch ID
 * and key files. The window names what it wants; the main process asks the vault engine through its own port, and the
 * secret goes from there to the clipboard, the keyboard, the agent or the sealed store. It never reaches a window.
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { EngineResult, ExportRequest, ExportResult, KeyedResult, SshAddedAtOpen, SshKeyInfo, SshStatus, VaultCopyResult } from '../shared/api'
import type { TypeResult, TypeStep } from '../shared/autotype'
import { PASSKEY_FILE_MAX, PASSKEY_FILES_MAX, type AutoTypeView, type EngineRequest, type ExportOptions, type ImportKind, type ImportLoaded, type PasskeysLoaded, type SshKeyView, type SshSettings, type TotpView } from '../shared/engine'
import { t } from '../shared/i18n'
import { zipAes } from './zipAes'

export interface VaultSecretsHost {
  /** Asks the vault engine as the main process; `as`: for that window (CR-059), which must own the databases named. */
  ask(request: EngineRequest, as?: string): Promise<EngineResult>
  /** The KeeStore window an IPC message comes from (its page's main frame), by the name the engine knows it by. */
  windowOf(e: IpcMainInvokeEvent): { key: string } | null
  touchIdOn(): boolean
  sshAgentOn(): boolean
  copySecret(text: string): Promise<void>
  copyText(text: string): Promise<void>
  /** After a copy from a window: Settings → Hide the window after copying (CR-060). */
  afterCopy(e: IpcMainInvokeEvent): void
  /** An entry was copied from or typed (CR-096). */
  used(entry: string): void
  /** Types into the application behind the window that asked, if it is in front. */
  typeSteps(steps: TypeStep[], e: IpcMainInvokeEvent): Promise<TypeResult>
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
  /** The link key of a share opened from a link (CR-072), as the key file of its location; null if it isn't one. */
  shareKey(db: unknown): ArrayBuffer | null
  /** The key file a request names, if the user chose it or it is remembered for that database; else it throws. */
  keyFilePath(path: unknown, db: unknown): string
  /** Asks the user for a file to import (CR-063, CR-064), over the window that asked; a folder for 'opvault'. Null if cancelled. */
  chooseImportFile(e: IpcMainInvokeEvent, kind: ImportKind | 'browser'): Promise<string | null>
  /** Asks where to write an export (CR-066): `name` is the file's suggested name, `ext` its extension. Null if cancelled. */
  chooseExportPath(e: IpcMainInvokeEvent, name: string, ext: 'csv' | 'xml' | 'zip' | 'passkey'): Promise<string | null>
  /** Asks the user for .passkey files to import (CR-067), over the window that asked. Empty if cancelled. */
  choosePasskeyFiles(e: IpcMainInvokeEvent, several: boolean): Promise<string[]>
}

export const IMPORT_KINDS: readonly (ImportKind | 'browser')[] = ['csv', 'browser', 'keepass-xml', 'kdb', 'kdbx', '1pux', 'opvault', 'bitwarden', 'proton']

/**
 * The files of a 1Password vault (.opvault): those of its "default" profile, from the vault folder, the profile
 * folder or a file in it. Attachments are listed without their content: they aren't imported. Null if too big.
 */
export async function opvaultFiles(path: string): Promise<{ name: string; data: ArrayBuffer }[] | null> {
  let dir = path
  if ((await stat(dir)).isFile()) dir = join(dir, '..')
  else if ((await readdir(dir)).includes('default')) dir = join(dir, 'default')
  const out: { name: string; data: ArrayBuffer }[] = []
  let total = 0
  for (const name of (await readdir(dir)).sort()) {
    if (name.endsWith('.attachment')) out.push({ name, data: new ArrayBuffer(0) })
    else if (name === 'profile.js' || name === 'folders.js' || /^band_[0-9A-F]\.js$/i.test(name)) {
      const data = ownBuffer(await readFile(join(dir, name)))
      total += data.byteLength
      if (total > IMPORT_MAX_BYTES) return null
      out.push({ name, data })
    }
  }
  return out
}

/** The biggest file an import reads. */
export const IMPORT_MAX_BYTES = 64 * 1024 * 1024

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
  /**
   * What a handler asks the vault through: for the window that sent the message, so the engine refuses databases
   * another window holds (CR-059).
   */
  interface Asking {
    ask(request: EngineRequest): Promise<EngineResult>
    value<T>(request: EngineRequest): Promise<T | null>
    e: IpcMainInvokeEvent
  }
  const handle = <A extends unknown[], R>(channel: string, handler: (c: Asking, ...args: A) => Promise<R>): void => {
    ipcMain.handle(channel, async (e, ...args) => {
      const w = host.windowOf(e)
      if (!w) throw new Error(t('main.notFromWindow'))
      const ask = (request: EngineRequest): Promise<EngineResult> => host.ask(request, w.key)
      const value = async <T>(request: EngineRequest): Promise<T | null> => {
        const r = await ask(request)
        return r.ok ? (r.value as T) : null
      }
      return handler({ ask, value, e }, ...(args as A))
    })
  }

  // ---------------------------------------------------------------- clipboard and auto-type

  handle('vault:copy', async (c, doc: unknown, entry: unknown, field: unknown, version: unknown): Promise<VaultCopyResult> => {
    const result = await copyFromVault({ ask: c.ask, copySecret: host.copySecret, copyText: host.copyText }, id(doc), id(entry), field, typeof version === 'number' ? version : null)
    if (result === 'copied') {
      host.used(id(entry))
      host.afterCopy(c.e)
    }
    return result
  })

  handle('vault:auto-type', async (c, doc: unknown, entry: unknown, sequence: unknown): Promise<TypeResult | 'off' | 'gone'> => {
    const typed = await c.value<AutoTypeView>({ action: 'autoType', doc: id(doc), entry: id(entry), sequence: typeof sequence === 'string' ? sequence : null, window: null })
    if (!typed) return 'gone'
    if ('off' in typed) return 'off'
    const result = await host.typeSteps(typed.steps, c.e)
    if (result === 'done') host.used(id(entry))
    return result
  })

  // ---------------------------------------------------------------- SSH agent

  const sshOn = (): void => {
    if (!host.sshAgentOn()) throw new Error(t('ssh.off'))
  }
  const keyOf = async (c: Asking, doc: string, entry: string): Promise<SshKeyView> => {
    const key = await c.value<SshKeyView>({ action: 'sshKey', doc, entry })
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

  handle('vault:ssh-info', async (c, doc: unknown, entry: unknown): Promise<SshKeyInfo | null> => {
    sshOn()
    const key = await keyOf(c, id(doc), id(entry))
    return key.file ? host.ssh.info(new Uint8Array(key.file), key.passphrase) : null
  })

  handle('vault:ssh-add', async (c, doc: unknown, entry: unknown): Promise<void> => {
    sshOn()
    const d = id(doc)
    await give(d, await keyOf(c, d, id(entry)), true)
  })

  handle('vault:ssh-remove', async (c, doc: unknown, entry: unknown): Promise<void> => {
    sshOn()
    const key = await keyOf(c, id(doc), id(entry))
    if (!key.file) throw new Error(t('ssh.missing', { name: key.settings?.attachment ?? '' }))
    await host.ssh.remove(new Uint8Array(key.file), key.passphrase)
  })

  handle('vault:ssh-add-at-open', async (c, doc: unknown): Promise<SshAddedAtOpen> => {
    const d = id(doc)
    const none: SshAddedAtOpen = { noAgent: null, failed: [] }
    if (!host.sshAgentOn() || !(await c.value<SshKeyView[]>({ action: 'sshAutoKeys', doc: d }))?.length) return none
    // No agent: said once, not for each key.
    const status = await host.ssh.status()
    if (!status.ok) return { noAgent: status.message, failed: [] }
    // Asked again: the database may have been locked while the agent was asked.
    const keys = (await c.value<SshKeyView[]>({ action: 'sshAutoKeys', doc: d })) ?? []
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
    // A share's key file is its link key, kept by the main process (CR-072): named by an empty path.
    if (path === '') {
      const key = host.shareKey(db)
      if (!key) throw new Error(t('main.keyFileUnknown'))
      return key
    }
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

  handle('vault:keyed', async (c, raw: unknown): Promise<KeyedResult> => {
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
          const result = await c.ask(request)
          if (result.ok) keepKey(doc, (result.value as { key: ArrayBuffer | null }).key, keep)
          // The file can't be read for now (a drive that is away): the fingerprint can serve again.
          else if (fromTouch && result.error !== 'wrong-key' && result.error !== 'bad-request') host.quickUnlock.keep(doc, fromTouch.secret, fromTouch.at)
          return withoutKey(result)
        } finally {
          fromTouch?.secret.fill(0)
        }
      }
      case 'importRead':
        return c.ask({ ...r, keyFile: await keyFile(r.keyFile) } as EngineRequest)
      case 'create':
      case 'exportGroup': {
        const result = await c.ask({ ...r, keyFile: await keyFile(r.keyFile), keep } as EngineRequest)
        if (result.ok) keepKey(id(r.action === 'create' ? r.doc : r.into), (result.value as { key: ArrayBuffer | null }).key, keep)
        return withoutKey(result)
      }
      case 'applySettings': {
        const key = r.key as { password?: unknown; keyFile?: unknown } | null
        const change = key && { ...key, keyFile: key.keyFile === 'keep' ? 'keep' : await keyFile(key.keyFile) }
        return c.ask({ ...r, key: change } as EngineRequest)
      }
      default:
        return { ok: false, error: 'bad-request' }
    }
  })

  // ---------------------------------------------------------------- import (CR-063)

  /** The file goes from the disk to the engine, which keeps it for the window that asked: the window gets a token. */
  handle('vault:import-file', async (c, asked: unknown): Promise<ImportLoaded | { error: string } | null> => {
    const kind = IMPORT_KINDS.find((k) => k === asked)
    if (!kind) return null
    const path = await host.chooseImportFile(c.e, kind)
    if (!path) return null
    const name = basename(path)
    try {
      const tooBig = (await stat(path)).size > IMPORT_MAX_BYTES
      const files = kind === 'opvault' ? await opvaultFiles(path) : tooBig ? null : [{ name, data: ownBuffer(await readFile(path)) }]
      if (!files) return { error: t('import.tooBig', { name, size: '64 MB' }) }
      const loaded = await c.value<ImportLoaded>({ action: 'importLoad', kind: kind === 'browser' ? 'csv' : kind, name, files })
      return loaded ?? { error: t('import.unreadable', { name }) }
    } catch {
      return { error: t('import.unreadable', { name }) }
    }
  })

  // ---------------------------------------------------------------- .passkey files (CR-067)

  /**
   * .passkey files go from the disk to the engine, which keeps those it can read for the window that asked: the window
   * gets a token and, per file, the site and user name or what is wrong with it. `paths`: dropped files; null to choose
   * (one file only for an entry: `several` false).
   */
  handle('vault:passkey-load', async (c, paths: unknown, several: unknown): Promise<PasskeysLoaded | null> => {
    let chosen: string[]
    if (paths === null || paths === undefined) chosen = await host.choosePasskeyFiles(c.e, several !== false)
    else if (Array.isArray(paths)) chosen = paths.filter((p): p is string => typeof p === 'string' && extname(p).toLowerCase() === '.passkey')
    else return null
    if (!chosen.length) return null
    const files: Extract<EngineRequest, { action: 'passkeysLoad' }>['files'] = []
    for (const path of chosen.slice(0, PASSKEY_FILES_MAX)) {
      const name = basename(path)
      try {
        const s = await stat(path)
        if (!s.isFile()) files.push({ name, data: null, problem: 'unreadable' })
        else if (s.size > PASSKEY_FILE_MAX) files.push({ name, data: null, problem: 'too-big' })
        else files.push({ name, data: ownBuffer(await readFile(path)), problem: null })
      } catch {
        files.push({ name, data: null, problem: 'unreadable' })
      }
    }
    return c.value<PasskeysLoaded>({ action: 'passkeysLoad', files })
  })

  /** An entry's passkey goes from the engine to a .passkey file the user names; the window learns only where it went. */
  handle('vault:passkey-export', async (c, doc: unknown, entry: unknown): Promise<{ path: string } | { error: string } | null> => {
    const made = await c.value<{ name: string; text: string }>({ action: 'passkeyFile', doc: id(doc), entry: id(entry) })
    if (!made) return { error: t('passkey.exportFailed') }
    const path = await host.chooseExportPath(c.e, made.name, 'passkey')
    if (!path) return null
    try {
      await writeFile(path, made.text, { mode: 0o600 })
    } catch (err) {
      return { error: t('export.notWritten', { detail: err instanceof Error ? err.message : String(err) }) }
    }
    return { path }
  })

  // ---------------------------------------------------------------- export (CR-066)

  /**
   * The export's file goes from the engine to the disk through here, encrypted in a ZIP if asked; a clear export first
   * needs the master key again (or the finger). The window learns where the file went, never what it holds.
   */
  handle('vault:export', async (c, raw: unknown): Promise<ExportResult> => {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<ExportRequest>
    const doc = id(r.doc)
    const options = r.options as ExportOptions
    const zip = r.zip && typeof r.zip.password === 'string' && r.zip.password ? { password: r.zip.password, keep: r.zip.keep === true } : null
    if (r.zip && !zip) return { error: t('export.noPassword') }
    if (!zip) {
      const auth = r.auth
      if (!auth || typeof auth !== 'object') return { wrongKey: true }
      let same: boolean | null
      if ('touchId' in auth) {
        const opened = await host.quickUnlock.open(doc)
        if (!('secret' in opened)) return 'cancelled' in opened ? { touch: 'cancelled' } : { touch: 'refused', left: opened.left }
        try {
          same = await c.value<boolean>({ action: 'checkKey', doc, password: null, keyFile: null, key: ownBuffer(opened.secret) })
        } finally {
          // The finger may serve again: the key is kept as it was.
          host.quickUnlock.keep(doc, opened.secret, opened.at)
          opened.secret.fill(0)
        }
      } else {
        const password = typeof auth.password === 'string' ? auth.password : null
        same = await c.value<boolean>({ action: 'checkKey', doc, password, keyFile: await keyFile(auth.keyFile), key: null })
      }
      if (!same) return { wrongKey: true }
    }
    // The scope must be there before a file is chosen.
    const count = await c.ask({ action: 'exportCount', doc, options })
    if (!count.ok) return { error: t('export.failed') }
    const ext = options.format === 'csv' ? 'csv' : 'xml'
    const base = `${String(r.name || t('database')).replace(/[\\/:*?"<>|]/g, '_')} ${t('export.fileSuffix')}`
    const path = await host.chooseExportPath(c.e, `${base}.${zip ? 'zip' : ext}`, zip ? 'zip' : ext)
    if (!path) return null
    const made = await c.value<{ data: ArrayBuffer; entries: number }>({ action: 'exportData', doc, options })
    if (!made) return { error: t('export.failed') }
    const clear = Buffer.from(made.data)
    try {
      await writeFile(path, zip ? zipAes([{ name: `${base}.${ext}`, data: clear }], zip.password) : clear, { mode: 0o600 })
    } catch (err) {
      return { error: t('export.notWritten', { detail: err instanceof Error ? err.message : String(err) }) }
    } finally {
      clear.fill(0)
    }
    const kept = zip?.keep ? await c.value<string>({ action: 'exportKept', doc, file: basename(path), path, password: zip.password }) : null
    return { path, entries: made.entries, encrypted: !!zip, kept }
  })

  handle('vault:keep-keys', async (c, docs: unknown): Promise<void> => {
    if (!Array.isArray(docs) || !host.touchIdOn()) return
    for (const item of docs.slice(0, 100)) {
      const { doc, unlockedAt } = (item ?? {}) as { doc?: unknown; unlockedAt?: unknown }
      const key = await c.value<ArrayBuffer>({ action: 'masterKey', doc: id(doc) })
      keepKey(id(doc), key, true, typeof unlockedAt === 'number' && Number.isFinite(unlockedAt) ? unlockedAt : undefined)
    }
  })
}
