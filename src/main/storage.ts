/**
 * Where databases are kept (CR-047). A database is identified by a location: a file path, or an address such as
 * keestore-hosted://<id> (CR-100), served by another provider.
 *
 * Providers only ever see encrypted databases: never a password, a key file or decrypted data.
 */
import { access, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { constants, unwatchFile, watchFile, type Stats } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { StoredDatabase, WriteResult } from '../shared/api'
import { t } from '../shared/i18n'

export type { StoredDatabase, WriteResult }

export interface StorageProvider {
  /** Whether this provider serves the location. */
  handles(location: string): boolean
  /** The name shown for the location, such as the file name. */
  name(location: string): string
  /** `have`: the version the reader has already; none when it opens the database. */
  read(location: string, have?: string | null): Promise<StoredDatabase>
  /**
   * Writes the database. `expected` is the version last read: when the stored copy is no longer that
   * version, nothing is written and the result is a conflict. null writes whatever is stored there
   * (a new file the user chose to replace).
   */
  write(location: string, data: Uint8Array, expected: string | null): Promise<WriteResult>
  /** Calls `changed` when the stored database changes. Returns the function that stops watching. */
  watch(location: string, changed: () => void): () => void
}

/** A location with a scheme (`something://…`) belongs to another provider. A Windows path has none. */
const hasScheme = (location: string): boolean => /^[a-z][a-z0-9+.-]+:\/\//i.test(location)

const versionOf = (s: Stats): string => `${Math.round(s.mtimeMs)}-${s.size}`

async function writable(path: string): Promise<boolean> {
  try {
    await access(path, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** Database files on this computer, a network folder or a cloud drive's folder. */
export const fileProvider: StorageProvider = {
  handles: (location) => !hasScheme(location),

  name: (location) => basename(location),

  async read(path) {
    const buf = await readFile(path)
    const s = await stat(path)
    // A temporary file then a rename: both the file and its folder must be writable.
    const readOnly = !((await writable(path)) && (await writable(dirname(path))))
    return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, version: versionOf(s), readOnly }
  },

  async write(path, data, expected) {
    if (expected !== null) {
      const now = await stat(path).catch(() => null)
      // A file deleted elsewhere is written again, as before; a changed one is merged first.
      if (now && versionOf(now) !== expected) return { conflict: true }
    }
    // Write to a temporary file first, then rename, so a crash never leaves a half-written database.
    const tmp = `${path}.keestore-tmp`
    try {
      await writeFile(tmp, data)
      await rename(tmp, path)
    } catch (err) {
      await unlink(tmp).catch(() => undefined)
      throw err
    }
    return { version: versionOf(await stat(path)) }
  },

  // Polling, rather than native file events: it also works for files that cloud drives
  // replace or update in the background, and for network folders.
  watch(path, changed) {
    const listener = (cur: Stats, prev: Stats): void => {
      if (cur.mtimeMs !== prev.mtimeMs || cur.size !== prev.size) changed()
    }
    watchFile(path, { interval: 2000 }, listener)
    return () => unwatchFile(path, listener)
  }
}

/** Providers, most specific first. The file provider comes last: it takes any location without a scheme. */
const providers: StorageProvider[] = [fileProvider]

/** Adds a provider (the Pro module's, CR-047 part 2). It is asked before the file provider. */
export function registerProvider(provider: StorageProvider): void {
  providers.unshift(provider)
}

export function providerFor(location: string): StorageProvider {
  const p = providers.find((x) => x.handles(location))
  if (!p) throw new Error(t('main.noStorage', { location }))
  return p
}
