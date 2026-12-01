declare module 'bcrypt-pbkdf' {
  const bcrypt: {
    /** One bcrypt hash of SHA-512 digests: 64 and 64 bytes in, 32 bytes out. */
    hash(sha2pass: Uint8Array, sha2salt: Uint8Array, out: Uint8Array): void
  }
  export default bcrypt
}
