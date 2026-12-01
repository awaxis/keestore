import { app, systemPreferences } from 'electron'
import { koffi, type Pointer } from './koffi'
import type { Sealer } from '../quickUnlock'

/**
 * Secrets encrypted for a key that lives in the Secure Enclave, and that it uses only after one of
 * the fingerprints enrolled when the key was made. The key is not stored: it ends with KeeStore.
 */

/** kSecAccessControlBiometryCurrentSet, kSecAccessControlPrivateKeyUsage */
const BIOMETRY = 2 ** 3
const KEY_USAGE = 2 ** 30

/** Unpackaged builds under test can do without a finger. */
const noFinger = (): boolean => !app.isPackaged && !!process.env.KEESTORE_USER_DATA && process.env.KEESTORE_NO_FINGER === '1'

export function touchIdAvailable(): boolean {
  return process.platform === 'darwin' && (noFinger() || systemPreferences.canPromptTouchID())
}

type Api = ReturnType<typeof load>
let api: Api | null = null
const ready = (): Api => (api ??= load())

function load() {
  const k = koffi()
  const CF = k.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
  const Sec = k.load('/System/Library/Frameworks/Security.framework/Security')
  const constant = (lib: typeof CF, name: string): Pointer => k.decode(lib.symbol(name, 'void *'), 'void *')
  return {
    sec: (name: string) => constant(Sec, name),
    yesNo: (v: boolean) => constant(CF, v ? 'kCFBooleanTrue' : 'kCFBooleanFalse'),
    release: CF.func('void CFRelease(void *o)'),
    retain: CF.func('void *CFRetain(void *o)'),
    number: CF.func('void *CFNumberCreate(void *a, long type, const int *value)'),
    dict: CF.func('void *CFDictionaryCreateMutable(void *a, long n, void *k, void *v)'),
    keyCallbacks: CF.symbol('kCFTypeDictionaryKeyCallBacks', 'void *'),
    valueCallbacks: CF.symbol('kCFTypeDictionaryValueCallBacks', 'void *'),
    put: CF.func('void CFDictionarySetValue(void *d, void *k, void *v)'),
    data: CF.func('void *CFDataCreate(void *a, const uint8_t *bytes, long n)'),
    dataLength: CF.func('long CFDataGetLength(void *d)'),
    dataBytes: CF.func('void *CFDataGetBytePtr(void *d)'),
    copyBytes: CF.func('void *memcpy(_Out_ uint8_t *to, void *from, size_t n)'),
    errorCode: CF.func('long CFErrorGetCode(void *e)'),
    access: Sec.func('void *SecAccessControlCreateWithFlags(void *a, void *protection, ulong flags, _Out_ void **err)'),
    create: Sec.func('void *SecKeyCreateRandomKey(void *attributes, _Out_ void **err)'),
    publicKey: Sec.func('void *SecKeyCopyPublicKey(void *key)'),
    encrypt: Sec.func('void *SecKeyCreateEncryptedData(void *key, void *algorithm, void *data, _Out_ void **err)'),
    decrypt: Sec.func('void *SecKeyCreateDecryptedData(void *key, void *algorithm, void *data, _Out_ void **err)')
  }
}

/** errSecUserCanceled, then LAError's: user, system and app cancellation, and "enter password". */
const CANCELLED = [-128, -2, -3, -4, -9]

interface Sealed {
  key: Pointer
  data: Pointer
}

function failure(a: Api, what: string, err: [Pointer]): Error {
  const code = err[0] ? Number(a.errorCode(err[0])) : 0
  if (err[0]) a.release(err[0])
  return new Error(`ERR_TOUCH_ID ${what} ${code}`)
}

const algorithm = (a: Api): Pointer => a.sec('kSecKeyAlgorithmECIESEncryptionCofactorVariableIVX963SHA256AESGCM')

export const touchId: Sealer<Sealed> = {
  seal(secret) {
    const a = ready()
    const owned: Pointer[] = []
    const own = (p: Pointer): Pointer => {
      if (p) owned.push(p)
      return p
    }
    const err: [Pointer] = [null]
    try {
      const access = own(a.access(null, a.sec('kSecAttrAccessibleWhenUnlockedThisDeviceOnly'), KEY_USAGE + (noFinger() ? 0 : BIOMETRY), err) as Pointer)
      if (!access) throw failure(a, 'access', err)
      const dict = (): Pointer => own(a.dict(null, 0, a.keyCallbacks, a.valueCallbacks) as Pointer)
      const priv = dict()
      a.put(priv, a.sec('kSecAttrIsPermanent'), a.yesNo(false))
      a.put(priv, a.sec('kSecAttrAccessControl'), access)
      const attributes = dict()
      a.put(attributes, a.sec('kSecAttrKeyType'), a.sec('kSecAttrKeyTypeECSECPrimeRandom'))
      a.put(attributes, a.sec('kSecAttrKeySizeInBits'), own(a.number(null, 9, [256]) as Pointer))
      a.put(attributes, a.sec('kSecAttrTokenID'), a.sec('kSecAttrTokenIDSecureEnclave'))
      a.put(attributes, a.sec('kSecPrivateKeyAttrs'), priv)
      const key = a.create(attributes, err) as Pointer
      if (!key) throw failure(a, 'key', err)
      const pub = own(a.publicKey(key) as Pointer)
      const plain = own(a.data(null, secret, secret.length) as Pointer)
      const data = a.encrypt(pub, algorithm(a), plain, err) as Pointer
      if (!data) {
        a.release(key)
        throw failure(a, 'encrypt', err)
      }
      return { key, data }
    } finally {
      owned.forEach((p) => a.release(p))
    }
  },

  open(sealed) {
    const a = ready()
    // Kept until the call ends, even if they are dropped meanwhile.
    a.retain(sealed.key)
    a.retain(sealed.data)
    const err: [Pointer] = [null]
    return new Promise<Buffer | null>((resolve, reject) => {
      // macOS shows its prompt, and the call waits for it on another thread.
      a.decrypt.async(sealed.key, algorithm(a), sealed.data, err, (e: unknown, out: Pointer) => {
        a.release(sealed.key)
        a.release(sealed.data)
        if (e) return reject(e)
        if (!out) {
          const code = err[0] ? Number(a.errorCode(err[0])) : 0
          if (!CANCELLED.includes(code)) return reject(failure(a, 'decrypt', err))
          a.release(err[0])
          return resolve(null)
        }
        const bytes = Buffer.alloc(Number(a.dataLength(out)))
        if (bytes.length) a.copyBytes(bytes, a.dataBytes(out), bytes.length)
        a.release(out)
        resolve(bytes)
      })
    })
  },

  drop(sealed) {
    const a = ready()
    a.release(sealed.key)
    a.release(sealed.data)
  }
}
