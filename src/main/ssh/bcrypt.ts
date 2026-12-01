/** bcrypt_pbkdf, the key derivation of OpenSSH's private keys. It pauses, so a key with many rounds doesn't freeze the app. */
import { createHash } from 'node:crypto'
import bcrypt from 'bcrypt-pbkdf'

const SIZE = 32
const sha512 = (...parts: Uint8Array[]): Uint8Array => {
  const h = createHash('sha512')
  for (const p of parts) h.update(p)
  return Uint8Array.from(h.digest())
}

export async function bcryptPbkdf(passphrase: Uint8Array, salt: Uint8Array, length: number, rounds: number, stop: () => boolean = () => false): Promise<Buffer> {
  const key = Buffer.alloc(length)
  const pass = sha512(passphrase)
  const stride = Math.ceil(length / SIZE)
  const amount = Math.ceil(length / stride)
  const block = new Uint8Array(SIZE)
  let pause = Date.now()
  for (let count = 1; count <= stride; count++) {
    const n = Buffer.alloc(4)
    n.writeUInt32BE(count)
    let seed = sha512(salt, n)
    const out = new Uint8Array(SIZE)
    for (let i = 0; i < rounds; i++) {
      bcrypt.hash(pass, seed, block)
      seed = sha512(block)
      for (let j = 0; j < SIZE; j++) out[j] ^= block[j]
      if (Date.now() - pause > 20) {
        await new Promise((resolve) => setImmediate(resolve))
        if (stop()) throw new Error('ERR_CANCELLED')
        pause = Date.now()
      }
    }
    for (let i = 0; i < amount; i++) {
      const at = i * stride + count - 1
      if (at < length) key[at] = out[i]
    }
    out.fill(0)
  }
  pass.fill(0)
  block.fill(0)
  return key
}
