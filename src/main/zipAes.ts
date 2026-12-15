/**
 * ZIP files encrypted with AES-256 (WinZip AE-2, CR-066), for encrypted exports: readable by 7-Zip, Keka, The
 * Unarchiver, WinRAR and libarchive. Each file is deflated, then encrypted with AES-256 in CTR mode (a little-endian
 * counter from 1), with keys from PBKDF2-HMAC-SHA1 (1000 rounds) and an HMAC-SHA1 code over the encrypted data.
 */
import { createCipheriv, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'

const KEY = 32
const SALT = 16
const ROUNDS = 1000
/** "Compression method" of an AES-encrypted file; the real one is in the AES extra field. */
const METHOD_AES = 99
const METHOD_DEFLATE = 8
const FLAG_ENCRYPTED = 0x0001
const FLAG_UTF8 = 0x0800
const VERSION = 51

/** AES-256-CTR as WinZip does it: the counter block is the block number, little-endian, from 1. */
function ctr(key: Buffer, data: Buffer): Buffer {
  const blocks = Math.ceil(data.length / 16)
  const counters = Buffer.alloc(blocks * 16)
  for (let i = 0; i < blocks; i++) counters.writeBigUInt64LE(BigInt(i + 1), i * 16)
  const ecb = createCipheriv('aes-256-ecb', key, null).setAutoPadding(false)
  const stream = Buffer.concat([ecb.update(counters), ecb.final()])
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i++) out[i] = data[i] ^ stream[i]
  stream.fill(0)
  return out
}

/** The date and time of a ZIP entry (MS-DOS format, local time). */
function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  }
}

/** The AES extra field: AE-2, vendor "AE", AES-256, then deflate. */
function aesExtra(): Buffer {
  const b = Buffer.alloc(11)
  b.writeUInt16LE(0x9901, 0)
  b.writeUInt16LE(7, 2)
  b.writeUInt16LE(2, 4)
  b.write('AE', 6, 'latin1')
  b.writeUInt8(3, 8)
  b.writeUInt16LE(METHOD_DEFLATE, 9)
  return b
}

/** A ZIP file holding these files, each encrypted with `password`. */
export function zipAes(files: { name: string; data: Buffer }[], password: string, now = new Date()): Buffer {
  const { time, date } = dosTime(now)
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8')
    const salt = randomBytes(SALT)
    const keys = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, ROUNDS, 2 * KEY + 2, 'sha1')
    const packed = deflateRawSync(f.data)
    const encrypted = ctr(keys.subarray(0, KEY), packed)
    packed.fill(0)
    const mac = createHmac('sha1', keys.subarray(KEY, 2 * KEY)).update(encrypted).digest().subarray(0, 10)
    const body = Buffer.concat([salt, keys.subarray(2 * KEY), encrypted, mac])
    keys.fill(0)
    const extra = aesExtra()

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(VERSION, 4)
    local.writeUInt16LE(FLAG_ENCRYPTED | FLAG_UTF8, 6)
    local.writeUInt16LE(METHOD_AES, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    // AE-2: no CRC, the HMAC checks the data.
    local.writeUInt32LE(0, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(f.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(extra.length, 28)

    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0)
    // Made on Unix (for the file's permissions), version 5.1.
    dir.writeUInt16LE((3 << 8) | VERSION, 4)
    dir.writeUInt16LE(VERSION, 6)
    dir.writeUInt16LE(FLAG_ENCRYPTED | FLAG_UTF8, 8)
    dir.writeUInt16LE(METHOD_AES, 10)
    dir.writeUInt16LE(time, 12)
    dir.writeUInt16LE(date, 14)
    dir.writeUInt32LE(0, 16)
    dir.writeUInt32LE(body.length, 20)
    dir.writeUInt32LE(f.data.length, 24)
    dir.writeUInt16LE(name.length, 28)
    dir.writeUInt16LE(extra.length, 30)
    // rw------- : only the user may read the file once unpacked.
    dir.writeUInt32LE((0o100600 << 16) >>> 0, 38)
    dir.writeUInt32LE(offset, 42)

    locals.push(local, name, extra, body)
    central.push(dir, name, extra)
    offset += local.length + name.length + extra.length + body.length
  }
  const size = central.reduce((n, b) => n + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(size, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...central, end])
}
