import { app } from 'electron'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Launch at system startup (CR-060). macOS and Windows: the system's login items. Linux: an
 * autostart entry. Only for an installed KeeStore: a development copy or a test run must never
 * register itself with the system.
 */

/** On the command line when the system starts KeeStore at login (Windows and Linux). */
export const LOGIN_ARG = '--login'

const autostartFile = (): string => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'autostart', 'keestore.desktop')

/** The program to start: the AppImage itself when KeeStore runs from one (its own path changes at each start). */
const program = (): string => process.env.APPIMAGE || process.execPath

/** A desktop entry's Exec value: quoted, with the characters the specification reserves escaped. */
export function desktopExec(path: string, args: string[]): string {
  const quote = (s: string): string => `"${s.replace(/[\\"`$]/g, (c) => `\\${c}`)}"`
  return [quote(path), ...args].join(' ').replaceAll('%', '%%')
}

export function autostartEntry(path: string): string {
  return ['[Desktop Entry]', 'Type=Application', 'Name=KeeStore', `Exec=${desktopExec(path, [LOGIN_ARG])}`, 'X-GNOME-Autostart-enabled=true', ''].join('\n')
}

export async function applyLaunchAtStartup(on: boolean): Promise<void> {
  if (!app.isPackaged) return
  if (process.platform === 'linux') {
    if (on) {
      await mkdir(join(autostartFile(), '..'), { recursive: true })
      await writeFile(autostartFile(), autostartEntry(program()), 'utf8')
    } else await rm(autostartFile(), { force: true })
    return
  }
  app.setLoginItemSettings(process.platform === 'win32' ? { openAtLogin: on, args: [LOGIN_ARG] } : { openAtLogin: on })
}

/** Whether the system started KeeStore at login: it then starts minimized. */
export function launchedAtLogin(argv: string[]): boolean {
  if (argv.includes(LOGIN_ARG)) return true
  return process.platform === 'darwin' && app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin === true
}
