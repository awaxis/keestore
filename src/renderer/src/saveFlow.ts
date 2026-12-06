import type { WriteResult } from '@shared/api'

/** How many times a save merges a newer stored copy and tries again before giving up. */
export const SAVE_ATTEMPTS = 3

export class KeepsChangingError extends Error {}

/**
 * Writes a database without overwriting a newer stored copy (CR-047). Each attempt encodes the database
 * and writes it with the version last read. When the provider refuses (the stored copy changed meanwhile),
 * `mergeLatest` reads that copy, merges it into the database and returns its version; then it tries again.
 */
export async function writeChecked(opts: {
  /** The version last read, or null for a new file. */
  expected: string | null
  encode: () => Promise<ArrayBuffer>
  write: (data: ArrayBuffer, expected: string | null) => Promise<WriteResult>
  mergeLatest: () => Promise<string | null>
}): Promise<{ data: ArrayBuffer; version: string }> {
  let expected = opts.expected
  for (let attempt = 1; attempt <= SAVE_ATTEMPTS; attempt++) {
    const data = await opts.encode()
    const r = await opts.write(data, expected)
    if ('version' in r) return { data, version: r.version }
    expected = await opts.mergeLatest()
  }
  throw new KeepsChangingError()
}
