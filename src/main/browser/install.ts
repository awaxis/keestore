/**
 * Registers KeeStore with the browsers as the native messaging host of the
 * KeePassXC-Browser extension (host name org.keepassxc.keepassxc_browser).
 *
 * macOS and Linux: a manifest file in each browser's NativeMessagingHosts folder.
 * Windows: a manifest file in KeeStore's own folder, pointed to by a registry key.
 *
 * A KeePassXC manifest already in place is backed up and put back when KeeStore's
 * is removed, so switching between the two apps stays easy.
 */
import { app } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { BrowserHostStatus } from '../../shared/api'
import { t } from '../../shared/i18n'
import { MAX_MESSAGE_BYTES, socketPath } from './transport'
import { RELAY_CMD, relayScript } from './windowsRelay'

const run = promisify(execFile)

export const HOST_NAME = 'org.keepassxc.keepassxc_browser'
/** Marks our manifests, so we never mistake KeePassXC's for ours (or the other way round). */
const DESCRIPTION = 'KeeStore browser integration (KeePassXC-Browser compatible)'
const BACKUP_SUFFIX = '.keestore-backup'

const CHROMIUM_ORIGINS = ['chrome-extension://oboonakemofpalcgghocfoadofidjkkk/', 'chrome-extension://pdffhmdngciaglkoonimfcmckehcpafo/']
const FIREFOX_EXTENSIONS = ['keepassxc-browser@keepassxc.org']

interface BrowserDef {
  id: string
  name: string
  firefox?: boolean
  /** Folder of the browser's profile data on macOS, under ~/Library/Application Support. */
  mac: string
  /** Folder that holds NativeMessagingHosts on Linux, under the home folder. */
  linux: string
  /** Registry key of the browser under HKEY_CURRENT_USER. */
  win: string
}

const BROWSERS: BrowserDef[] = [
  { id: 'chrome', name: 'Google Chrome', mac: 'Google/Chrome', linux: '.config/google-chrome', win: 'Software\\Google\\Chrome' },
  { id: 'chromium', name: 'Chromium', mac: 'Chromium', linux: '.config/chromium', win: 'Software\\Chromium' },
  { id: 'edge', name: 'Microsoft Edge', mac: 'Microsoft Edge', linux: '.config/microsoft-edge', win: 'Software\\Microsoft\\Edge' },
  {
    id: 'brave',
    name: 'Brave',
    mac: 'BraveSoftware/Brave-Browser',
    linux: '.config/BraveSoftware/Brave-Browser',
    win: 'Software\\BraveSoftware\\Brave-Browser'
  },
  { id: 'vivaldi', name: 'Vivaldi', mac: 'Vivaldi', linux: '.config/vivaldi', win: 'Software\\Vivaldi' },
  { id: 'firefox', name: 'Firefox', firefox: true, mac: 'Mozilla', linux: '.mozilla', win: 'Software\\Mozilla' }
]

function browserFolder(b: BrowserDef): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', b.mac)
  return join(homedir(), b.linux)
}

/** Where the manifest goes. On Windows it is our own copy, pointed to from the registry. */
function manifestPath(b: BrowserDef): string {
  if (process.platform === 'win32') return join(app.getPath('userData'), 'NativeMessagingHosts', b.id, `${HOST_NAME}.json`)
  const sub = b.firefox && process.platform === 'linux' ? 'native-messaging-hosts' : 'NativeMessagingHosts'
  return join(browserFolder(b), sub, `${HOST_NAME}.json`)
}

const registryKey = (b: BrowserDef): string => `HKCU\\${b.win}\\NativeMessagingHosts\\${HOST_NAME}`

async function registryExists(key: string): Promise<boolean> {
  try {
    await run('reg', ['query', key], { windowsHide: true })
    return true
  } catch {
    return false
  }
}

async function registryDefault(key: string): Promise<string | null> {
  try {
    const { stdout } = await run('reg', ['query', key, '/ve'], { windowsHide: true })
    const m = /REG_SZ\s+(.+)\s*$/m.exec(stdout)
    return m ? m[1].trim() : null
  } catch {
    return null
  }
}

/** Single-quotes a value for a POSIX shell. */
const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * The program the browser starts. On Windows it is a script (see windowsRelay.ts). Elsewhere a
 * packaged KeeStore is started directly; it notices the extension's origin among its arguments,
 * and a development copy needs a small script that runs Electron with the project and the same
 * profile folder.
 */
async function hostProgram(): Promise<string> {
  const profile = app.getPath('userData')
  const dir = join(profile, 'browser-host')
  if (process.platform === 'win32') {
    const path = join(dir, 'keestore-host.cmd')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'keestore-host.ps1'), relayScript(socketPath(), MAX_MESSAGE_BYTES))
    await writeFile(path, RELAY_CMD)
    return path
  }
  if (app.isPackaged) return (process.platform === 'linux' && process.env.APPIMAGE) || process.execPath
  await mkdir(dir, { recursive: true })
  const path = join(dir, 'keestore-host.sh')
  await writeFile(
    path,
    `#!/bin/sh\nexport KEESTORE_USER_DATA=${shellQuote(profile)}\nexec ${shellQuote(process.execPath)} ${shellQuote(app.getAppPath())} --native-messaging-host "$@"\n`
  )
  await chmod(path, 0o755)
  return path
}

async function readManifest(path: string): Promise<{ description?: string; path?: string } | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

async function status(b: BrowserDef): Promise<BrowserHostStatus> {
  const available = process.platform === 'win32' ? await registryExists(`HKCU\\${b.win}`) : existsSync(browserFolder(b))
  let target: string | null = manifestPath(b)
  if (process.platform === 'win32') target = await registryDefault(registryKey(b))
  const manifest = target ? await readManifest(target) : null
  const installed = manifest?.description === DESCRIPTION
  return { id: b.id, name: b.name, available, installed, otherHost: !!manifest && !installed }
}

export async function browserHosts(): Promise<BrowserHostStatus[]> {
  return Promise.all(BROWSERS.map(status))
}

async function install(b: BrowserDef): Promise<void> {
  const path = manifestPath(b)
  const manifest: Record<string, unknown> = {
    name: HOST_NAME,
    description: DESCRIPTION,
    path: await hostProgram(),
    type: 'stdio'
  }
  if (b.firefox) manifest.allowed_extensions = FIREFOX_EXTENSIONS
  else manifest.allowed_origins = CHROMIUM_ORIGINS
  await mkdir(dirname(path), { recursive: true })

  if (process.platform === 'win32') {
    const key = registryKey(b)
    const previous = await registryDefault(key)
    const backup = join(dirname(path), `registry${BACKUP_SUFFIX}`)
    if (previous && previous !== path && !(await readManifest(previous))?.description?.startsWith('KeeStore'))
      await writeFile(backup, previous)
    await writeFile(path, JSON.stringify(manifest, null, 2))
    await run('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', path, '/f'], { windowsHide: true })
    return
  }
  const current = await readManifest(path)
  if (current && current.description !== DESCRIPTION) await rename(path, path + BACKUP_SUFFIX)
  await writeFile(path, JSON.stringify(manifest, null, 2))
}

async function uninstall(b: BrowserDef): Promise<void> {
  const path = manifestPath(b)
  if (process.platform === 'win32') {
    const key = registryKey(b)
    const backup = join(dirname(path), `registry${BACKUP_SUFFIX}`)
    let previous: string | null = null
    try {
      previous = (await readFile(backup, 'utf8')).trim()
    } catch {
      /* nothing to restore */
    }
    if ((await registryDefault(key)) === path) {
      if (previous) await run('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', previous, '/f'], { windowsHide: true })
      else await run('reg', ['delete', key, '/f'], { windowsHide: true }).catch(() => undefined)
    }
    await rm(backup, { force: true })
    await rm(path, { force: true })
    return
  }
  // Only ever remove our own manifest.
  if ((await readManifest(path))?.description === DESCRIPTION) await rm(path, { force: true })
  if (existsSync(path + BACKUP_SUFFIX) && !existsSync(path)) await rename(path + BACKUP_SUFFIX, path)
}

export async function setBrowserHost(id: string, enabled: boolean): Promise<BrowserHostStatus[]> {
  const b = BROWSERS.find((x) => x.id === id)
  if (!b) throw new Error(t('main.unknownBrowser'))
  await (enabled ? install(b) : uninstall(b))
  return browserHosts()
}

/** Rewrites our manifests, for example after KeeStore moved to another folder. */
export async function refreshBrowserHosts(): Promise<void> {
  for (const s of await browserHosts()) {
    const b = BROWSERS.find((x) => x.id === s.id)
    if (b && s.installed) await install(b).catch(() => undefined)
  }
}
