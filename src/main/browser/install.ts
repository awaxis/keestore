/**
 * Registers KeeStore with the browsers as the native messaging host of the
 * KeePassXC-Browser extension (host name org.keepassxc.keepassxc_browser), and of KeePassHelper (CR-087).
 *
 * macOS and Linux: a manifest file in each browser's NativeMessagingHosts folder.
 * Windows: a manifest file in KeeStore's own folder, pointed to by a registry key.
 *
 * A KeePassXC manifest already in place is backed up and put back when KeeStore's
 * is removed, so switching between the two apps stays easy. Each copy of KeeStore (another
 * data folder: a development copy, another profile) only takes its own registration for its own.
 */
import { app } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { BrowserExtension, BrowserHostStatus } from '../../shared/api'
import { t } from '../../shared/i18n'
import { HELPER_CHROME, HELPER_FIREFOX, HELPER_HOST, linuxRelay, ncRelay } from './helperHost'
import { DESCRIPTION, HELPER_DESCRIPTION, ownerOf, type Owner } from './ownership'
import { registryDefault } from './registry'
import { MAX_MESSAGE_BYTES, socketPath } from './transport'
import { RELAY_CMD, relayScript } from './windowsRelay'

const run = promisify(execFile)

export const HOST_NAME = 'org.keepassxc.keepassxc_browser'
const BACKUP_SUFFIX = '.keestore-backup'

interface ExtensionDef {
  id: BrowserExtension
  host: string
  description: string
  chromium: string[]
  firefox: string[]
  /** Keeps the previous registry value on Windows, beside the manifest. */
  registryBackup: string
}

/** The extensions KeeStore answers. Each has its own native messaging host, registered apart. */
const EXTENSIONS: Record<BrowserExtension, ExtensionDef> = {
  keepassxc: {
    id: 'keepassxc',
    host: HOST_NAME,
    description: DESCRIPTION,
    chromium: ['chrome-extension://oboonakemofpalcgghocfoadofidjkkk/', 'chrome-extension://pdffhmdngciaglkoonimfcmckehcpafo/'],
    firefox: ['keepassxc-browser@keepassxc.org'],
    registryBackup: `registry${BACKUP_SUFFIX}`
  },
  // CR-087: only where the user chooses it.
  helper: {
    id: 'helper',
    host: HELPER_HOST,
    description: HELPER_DESCRIPTION,
    chromium: [HELPER_CHROME],
    firefox: [HELPER_FIREFOX],
    registryBackup: `registry-helper${BACKUP_SUFFIX}`
  }
}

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
function manifestPath(b: BrowserDef, x: ExtensionDef): string {
  if (process.platform === 'win32') return join(app.getPath('userData'), 'NativeMessagingHosts', b.id, `${x.host}.json`)
  const sub = b.firefox && process.platform === 'linux' ? 'native-messaging-hosts' : 'NativeMessagingHosts'
  return join(browserFolder(b), sub, `${x.host}.json`)
}

const registryKey = (b: BrowserDef, x: ExtensionDef): string => `HKCU\\${b.win}\\NativeMessagingHosts\\${x.host}`

async function registryExists(key: string): Promise<boolean> {
  try {
    await run('reg', ['query', key], { windowsHide: true })
    return true
  } catch {
    return false
  }
}

/** Single-quotes a value for a POSIX shell. */
const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * The program the browser starts. On Windows it is a script (see windowsRelay.ts). Elsewhere a
 * packaged KeeStore is started directly; it notices the extension's origin among its arguments,
 * and a development copy needs a small script that runs Electron with the project and the same
 * profile folder. KeePassHelper's is a script on every system (see helperHost.ts).
 */
function programPath(x: ExtensionDef): string {
  const dir = join(app.getPath('userData'), 'browser-host')
  if (process.platform === 'win32') return join(dir, 'keestore-host.cmd')
  if (x.id === 'helper') return join(dir, 'keepasshelper.sh')
  if (app.isPackaged) return (process.platform === 'linux' && process.env.APPIMAGE) || process.execPath
  return join(dir, 'keestore-host.sh')
}

/** Writes the program of programPath() when it is a script, and returns its path. */
async function hostProgram(x: ExtensionDef): Promise<string> {
  const path = programPath(x)
  const profile = app.getPath('userData')
  const dir = dirname(path)
  if (process.platform === 'win32') {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'keestore-host.ps1'), relayScript(socketPath(), MAX_MESSAGE_BYTES))
    await writeFile(path, RELAY_CMD)
    return path
  }
  if (x.id === 'helper') {
    const own = process.platform === 'linux' ? await hostProgram(EXTENSIONS.keepassxc) : ''
    await mkdir(dir, { recursive: true })
    await writeFile(path, process.platform === 'linux' ? linuxRelay(socketPath(), own) : ncRelay(socketPath()))
    await chmod(path, 0o755)
    return path
  }
  if (app.isPackaged) return path
  await mkdir(dir, { recursive: true })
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

/** Whose manifest is at a path. */
async function ownerAt(path: string | null, x: ExtensionDef): Promise<Owner | null> {
  return ownerOf(path ? await readManifest(path) : null, programPath(x), existsSync)
}

/** Whose registration the browser uses now. */
async function registered(b: BrowserDef, x: ExtensionDef): Promise<Owner | null> {
  if (process.platform !== 'win32') return ownerAt(manifestPath(b, x), x)
  const target = await registryDefault(registryKey(b, x))
  return target === manifestPath(b, x) ? 'self' : ownerAt(target, x)
}

async function status(b: BrowserDef): Promise<BrowserHostStatus> {
  const available = process.platform === 'win32' ? await registryExists(`HKCU\\${b.win}`) : existsSync(browserFolder(b))
  const state = async (x: ExtensionDef): Promise<BrowserHostStatus['keepassxc']> => {
    const owner = await registered(b, x)
    return { installed: owner === 'self', otherHost: owner === 'other', otherKeeStore: owner === 'keestore' }
  }
  return { id: b.id, name: b.name, available, keepassxc: await state(EXTENSIONS.keepassxc), helper: await state(EXTENSIONS.helper) }
}

export async function browserHosts(): Promise<BrowserHostStatus[]> {
  return Promise.all(BROWSERS.map(status))
}

async function install(b: BrowserDef, x: ExtensionDef): Promise<void> {
  const path = manifestPath(b, x)
  const manifest: Record<string, unknown> = {
    name: x.host,
    description: x.description,
    path: await hostProgram(x),
    type: 'stdio'
  }
  if (b.firefox) manifest.allowed_extensions = x.firefox
  else manifest.allowed_origins = x.chromium
  await mkdir(dirname(path), { recursive: true })

  if (process.platform === 'win32') {
    const key = registryKey(b, x)
    const previous = await registryDefault(key)
    const backup = join(dirname(path), x.registryBackup)
    if (previous && previous !== path) {
      const owner = await ownerAt(previous, x)
      // Another app's is always kept. Another copy's never replaces a backup of another app.
      if (owner === 'other' || (owner === 'keestore' && !existsSync(backup))) await writeFile(backup, previous)
    }
    await writeFile(path, JSON.stringify(manifest, null, 2))
    await run('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', path, '/f'], { windowsHide: true })
    return
  }
  // Every copy uses the same file here, so there is one backup for all of them.
  const owner = await ownerAt(path, x)
  if (owner === 'other' || (owner === 'keestore' && !existsSync(path + BACKUP_SUFFIX))) await rename(path, path + BACKUP_SUFFIX)
  await writeFile(path, JSON.stringify(manifest, null, 2))
}

async function uninstall(b: BrowserDef, x: ExtensionDef): Promise<void> {
  const path = manifestPath(b, x)
  if (process.platform === 'win32') {
    const key = registryKey(b, x)
    const backup = join(dirname(path), x.registryBackup)
    let previous: string | null = null
    try {
      previous = (await readFile(backup, 'utf8')).trim()
    } catch {
      /* nothing to restore */
    }
    if ((await registered(b, x)) === 'self') {
      // Another app's manifest that is gone (or a path that was garbled before 1.5.1) is not put back.
      if (previous && existsSync(previous)) await run('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', previous, '/f'], { windowsHide: true })
      else await run('reg', ['delete', key, '/f'], { windowsHide: true }).catch(() => undefined)
    }
    await rm(backup, { force: true })
    await rm(path, { force: true })
    return
  }
  // Only ever remove our own manifest.
  if ((await ownerAt(path, x)) === 'self') await rm(path, { force: true })
  if (existsSync(path + BACKUP_SUFFIX) && !existsSync(path)) await rename(path + BACKUP_SUFFIX, path)
}

export async function setBrowserHost(id: string, enabled: boolean, extension: BrowserExtension = 'keepassxc'): Promise<BrowserHostStatus[]> {
  const b = BROWSERS.find((x) => x.id === id)
  if (!b) throw new Error(t('main.unknownBrowser'))
  await (enabled ? install : uninstall)(b, EXTENSIONS[extension])
  return browserHosts()
}

/** Rewrites our manifests, for example after KeeStore moved to another folder. Never another copy's. */
export async function refreshBrowserHosts(): Promise<void> {
  for (const s of await browserHosts()) {
    const b = BROWSERS.find((x) => x.id === s.id)
    if (!b) continue
    for (const x of Object.values(EXTENSIONS)) if (s[x.id].installed) await install(b, x).catch(() => undefined)
  }
}
