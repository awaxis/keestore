/**
 * Shared by the browser server (inside KeeStore) and the native messaging host
 * (KeeStore started by the browser): the socket location and message framing.
 *
 * Both sides use the native messaging framing: a 4-byte little-endian length,
 * then that many bytes of UTF-8 JSON.
 */
import { app } from 'electron'
import { createHash } from 'node:crypto'
import { userInfo } from 'node:os'
import { join } from 'node:path'

/** Largest message accepted in either direction. */
export const MAX_MESSAGE_BYTES = 4 * 1024 * 1024

/**
 * Where KeeStore listens for its native messaging host. Only the current user can reach it.
 * The name includes a hash of the profile folder, so a second profile (a test or development
 * copy) never takes over the socket of another.
 */
export function socketPath(): string {
  const profile = createHash('sha256').update(app.getPath('userData')).digest('hex').slice(0, 10)
  const name = `keestore-${profile}`
  if (process.platform === 'win32') return `\\\\.\\pipe\\${name}-${userInfo().username}`
  // Both folders are private to the user (mode 0700) and short enough for a socket path
  // (at most 104 bytes on macOS). The macOS temp folder is the per-user one, not /tmp.
  const dir = process.platform === 'linux' ? (process.env.XDG_RUNTIME_DIR ?? app.getPath('userData')) : app.getPath('temp')
  return join(dir, `${name}.sock`)
}

export function frame(json: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(json), 'utf8')
  const head = Buffer.alloc(4)
  head.writeUInt32LE(body.length, 0)
  return Buffer.concat([head, body])
}

/**
 * Splits a byte stream into whole framed messages. Calls `onMessage` with each body;
 * calls `onError` (and stops) when a frame is larger than MAX_MESSAGE_BYTES.
 */
export function frameReader(onMessage: (body: Buffer) => void, onError: () => void): (chunk: Buffer) => void {
  let buffer: Buffer = Buffer.alloc(0)
  let failed = false
  return (chunk) => {
    if (failed) return
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0)
      if (length > MAX_MESSAGE_BYTES) {
        failed = true
        buffer = Buffer.alloc(0)
        return onError()
      }
      if (buffer.length < 4 + length) return
      const body = buffer.subarray(4, 4 + length)
      buffer = buffer.subarray(4 + length)
      onMessage(body)
    }
  }
}
