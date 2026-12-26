/**
 * The KeePassHelper extension (CR-087), in its KeePassXC mode. It has a native messaging host name of its own, so
 * KeePassXC's registration stays as it is. It starts the relay for each message: on macOS that is the system's `nc`,
 * as KeeStore's socket takes the browser's framing, because starting KeeStore's program takes 0.4 s each time.
 *
 * No import here: the script that sets up a trial runs this file as it is.
 */
export const HELPER_CHROME = 'chrome-extension://jgnfghanfbjmimbdmnjfofnbcgpkbegj/'
export const HELPER_FIREFOX = '{69ef9498-0139-43e4-97b8-942982ac9158}'

/** How its client IDs start. They are not a proof of anything: they only tell how this client behaves. */
const CLIENT_PREFIX = 'keepass-helper-'
export const isHelperClient = (clientID: string): boolean => clientID.startsWith(CLIENT_PREFIX)

/** It waits 5 seconds for an answer, the relay's start included. */
export const HELPER_WAITS_MS = 4500

/** The relay on macOS. With KeeStore closed, `nc` ends at once and the extension is told. */
export const ncRelay = (socket: string): string => `#!/bin/sh\nexec /usr/bin/nc -U '${socket.replace(/'/g, `'\\''`)}'\n`

export function helperManifest(name: string, path: string, firefox: boolean): Record<string, unknown> {
  return {
    name,
    description: 'KeeStore browser integration (KeePassHelper)',
    path,
    type: 'stdio',
    ...(firefox ? { allowed_extensions: [HELPER_FIREFOX] } : { allowed_origins: [HELPER_CHROME] })
  }
}
