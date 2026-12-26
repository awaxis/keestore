/**
 * The KeePassHelper extension (CR-087), in its KeePassXC mode. It has a native messaging host name of its own, so
 * KeePassXC's registration stays as it is. It starts the relay for each message: on macOS that is the system's `nc`,
 * as KeeStore's socket takes the browser's framing, because starting KeeStore's program takes 0.4 s each time.
 */
export const HELPER_CHROME = 'chrome-extension://jgnfghanfbjmimbdmnjfofnbcgpkbegj/'
export const HELPER_FIREFOX = '{69ef9498-0139-43e4-97b8-942982ac9158}'

/** How its client IDs start. They are not a proof of anything: they only tell how this client behaves. */
const CLIENT_PREFIX = 'keepass-helper-'
export const isHelperClient = (clientID: string): boolean => clientID.startsWith(CLIENT_PREFIX)

/** It waits 5 seconds for an answer, the relay's start included. */
export const HELPER_WAITS_MS = 4500

/** Its own default name for the native application. */
export const HELPER_HOST = 'org.keepasshelper.extension'

const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** The relay on macOS. With KeeStore closed, `nc` ends at once and the extension is told. */
export const ncRelay = (socket: string): string => `#!/bin/sh\nexec /usr/bin/nc -U ${quote(socket)}\n`

/**
 * The relay on Linux: the netcat that is installed, if it knows local sockets (OpenBSD's and Nmap's do), else
 * KeeStore's own program, slower to start.
 */
export const linuxRelay = (socket: string, program: string): string =>
  [
    '#!/bin/sh',
    'for nc in nc.openbsd ncat nc; do',
    `  if command -v "$nc" >/dev/null 2>&1 && "$nc" -h 2>&1 | grep -q -e '-[0-9A-Za-z]*U'; then exec "$nc" -U ${quote(socket)}; fi`,
    'done',
    `exec ${quote(program)} --native-messaging-host "$@"`,
    ''
  ].join('\n')
