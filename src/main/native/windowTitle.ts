import { systemPreferences } from 'electron'
import * as mac from './typing'
import * as windows from './typingWindows'
import { activeWindowTitle, onWayland } from './typingX11'

/** Longest title kept: enough for any window, and for matching. */
export const MAX_TITLE = 1024

/**
 * The title of the window in front, read when the search panel comes up (CR-030). Null when it can't be
 * read: KeeStore's own window, Wayland, or no Accessibility permission on macOS (never asked for here).
 * It stays in memory, in the main process and the main window's page: never stored, logged or sent to the panel.
 */
export function frontWindowTitle(own: () => number[]): string | null {
  let title: string | null = null
  if (process.platform === 'darwin') {
    // false: no prompt.
    if (!systemPreferences.isTrustedAccessibilityClient(false)) return null
    const pid = mac.frontProcess()
    if (!pid || pid === process.pid) return null
    title = mac.windowTitle(pid)
  } else if (process.platform === 'win32') {
    const window = windows.frontWindow()
    title = window ? windows.windowTitle(window, MAX_TITLE) : null
  } else if (!onWayland()) title = activeWindowTitle(own(), MAX_TITLE)
  return title?.trim() ? title.slice(0, MAX_TITLE) : null
}
