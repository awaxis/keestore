/**
 * Reads ZIP files (CR-064): exports of 1Password (.1pux) and Proton Pass come as ZIP files. Stored and deflated
 * entries, inflated by the platform (`DecompressionStream`), no library. Limits guard against ZIP bombs.
 */

export class ZipError extends Error {}

/** At most this much unpacked in all, and an entry may not grow more than `RATIO` times (unless it stays small). */
export const ZIP_LIMITS = { total: 1024 * 1024 * 1024, ratio: 100, smallEntry: 1024 * 1024, entries: 100_000 }

interface Directory {
  name: string
  method: number
  flags: number
  packed: number
  size: number
  offset: number
}

function directory(view: DataView, limits: typeof ZIP_LIMITS): Directory[] {
  // The end record is in the last 64 KiB (its comment is at most 65535 bytes).
  let end = -1
  for (let i = view.byteLength - 22; i >= Math.max(0, view.byteLength - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) throw new ZipError('not a ZIP file')
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  if (count === 0xffff || at === 0xffffffff) throw new ZipError('ZIP64 files are not supported')
  if (count > limits.entries) throw new ZipError('too many files in the ZIP file')
  const decoder = new TextDecoder()
  const out: Directory[] = []
  for (let n = 0; n < count; n++) {
    if (at + 46 > view.byteLength || view.getUint32(at, true) !== 0x02014b50) throw new ZipError('damaged ZIP file')
    const nameLength = view.getUint16(at + 28, true)
    const extra = view.getUint16(at + 30, true)
    const comment = view.getUint16(at + 32, true)
    out.push({
      flags: view.getUint16(at + 8, true),
      method: view.getUint16(at + 10, true),
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
      name: decoder.decode(new Uint8Array(view.buffer, view.byteOffset + at + 46, nameLength))
    })
    at += 46 + nameLength + extra + comment
  }
  return out
}

/** Inflates raw deflate data, stopping past `size` bytes. */
async function inflate(data: Uint8Array, size: number): Promise<ArrayBuffer> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const out = new Uint8Array(size)
  let filled = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (filled + value.byteLength > size) {
      await reader.cancel()
      throw new ZipError('a file in the ZIP file is bigger than it says')
    }
    out.set(value, filled)
    filled += value.byteLength
  }
  if (filled !== size) throw new ZipError('damaged ZIP file')
  return out.buffer
}

/**
 * The files of a ZIP archive, by name (folders left out). `wanted`: only the files it accepts are unpacked.
 * `limits`: tighter ones than an import's. Throws ZipError for what can't be read.
 */
export async function readZip(data: ArrayBuffer, wanted: (name: string) => boolean = () => true, limits = ZIP_LIMITS): Promise<Map<string, ArrayBuffer>> {
  const view = new DataView(data)
  const files = new Map<string, ArrayBuffer>()
  let total = 0
  for (const d of directory(view, limits)) {
    if (d.name.endsWith('/') || !wanted(d.name)) continue
    if (d.flags & 1) throw new ZipError('encrypted ZIP files are not supported')
    if (d.method !== 0 && d.method !== 8) throw new ZipError('a file in the ZIP file is packed in a way KeeStore can’t read')
    total += d.size
    if (total > limits.total || (d.size > limits.smallEntry && d.size > d.packed * limits.ratio)) throw new ZipError('the ZIP file unpacks to too much data')
    const at = d.offset
    if (at + 30 > view.byteLength || view.getUint32(at, true) !== 0x04034b50) throw new ZipError('damaged ZIP file')
    const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true)
    if (start + d.packed > view.byteLength) throw new ZipError('damaged ZIP file')
    const packed = new Uint8Array(data, start, d.packed)
    if (d.method === 0) {
      if (d.packed !== d.size) throw new ZipError('damaged ZIP file')
      files.set(d.name, packed.slice().buffer)
    } else files.set(d.name, await inflate(packed, d.size))
  }
  return files
}

/** Whether the data starts like a ZIP file. */
export const isZip = (data: ArrayBuffer): boolean => data.byteLength >= 4 && new DataView(data).getUint32(0, true) === 0x04034b50
