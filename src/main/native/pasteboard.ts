import { app } from 'electron'
import { koffi } from './koffi'

/** macOS's pasteboard, for what Electron's clipboard can't do: copies that stay on this Mac. */

const TEXT = 'public.utf8-plain-text'
/** Asks clipboard managers not to keep the copy: see nspasteboard.org. */
const CONCEALED = 'org.nspasteboard.ConcealedType'
/** NSPasteboardContentsCurrentHostOnly */
const HOST_ONLY = 1

type Api = ReturnType<typeof load>
let api: Api | null = null

function load() {
  const k = koffi()
  k.load('/System/Library/Frameworks/AppKit.framework/AppKit')
  const objc = k.load('/usr/lib/libobjc.A.dylib')
  const cls = objc.func('objc_getClass', 'void *', ['str'])
  const sel = objc.func('sel_registerName', 'void *', ['str'])
  const P = 'void *'
  // objc_msgSend must be called with the exact types of each method.
  const send = (result: string, ...args: string[]) => {
    const f = objc.func('objc_msgSend', result, [P, P, ...args])
    return (target: unknown, name: string, ...values: unknown[]): unknown => f(target, sel(name), ...values)
  }
  const object = send(P)
  const fromString = send(P, 'str')
  const fromObject = send(P, P)
  const data = send(P, P, 'ulong')
  const prepare = send('long', 'ulong')
  const number = send('long')
  const set = send('bool', P, P)
  const text = send('str')
  const push = objc.func('objc_autoreleasePoolPush', P, [])
  const pop = objc.func('objc_autoreleasePoolPop', 'void', [P])
  const str = (s: string): unknown => fromString(cls('NSString'), 'stringWithUTF8String:', s)
  // An unpackaged build under test uses a pasteboard of its own, not the user's.
  const name = app.isPackaged ? undefined : process.env.KEESTORE_PASTEBOARD
  const board = (): unknown => (name ? fromObject(cls('NSPasteboard'), 'pasteboardWithName:', str(name)) : object(cls('NSPasteboard'), 'generalPasteboard'))
  const pooled = <T>(f: () => T): T => {
    const pool = push()
    try {
      return f()
    } finally {
      pop(pool)
    }
  }
  const bytes = (b: Buffer): unknown => data(cls('NSData'), 'dataWithBytes:length:', b.length ? b : null, b.length)
  return { pooled, board, prepare, set, number, object, fromObject, text, str, bytes }
}

const ready = (): Api => (api ??= load())

const count = (a: Api): number => Number(a.number(a.board(), 'changeCount'))

/** Copies a secret. Throws, with nothing copied, if it can't be copied as asked. */
export function writeSecret(secret: string, thisMacOnly: boolean): number {
  const a = ready()
  return a.pooled(() => {
    const board = a.board()
    // Prepared even when not restricted: it also empties the pasteboard.
    a.prepare(board, 'prepareForNewContentsWithOptions:', thisMacOnly ? HOST_ONLY : 0)
    const marked = a.set(board, 'setData:forType:', a.bytes(Buffer.alloc(0)), a.str(CONCEALED))
    if (!marked || !a.set(board, 'setData:forType:', a.bytes(Buffer.from(secret, 'utf8')), a.str(TEXT))) {
      a.number(board, 'clearContents')
      throw new Error('ERR_PASTEBOARD')
    }
    return count(a)
  })
}

/** True if nothing was copied since. Does not read the content. */
export function unchangedSince(written: number): boolean {
  const a = ready()
  return a.pooled(() => count(a) === written)
}

/** Clears the pasteboard if it still holds this secret, even if another app wrote it again. False if it does not. */
export function clearSecret(secret: string, written: number): boolean {
  const a = ready()
  return a.pooled(() => {
    const board = a.board()
    if (count(a) !== written) {
      const now = a.fromObject(board, 'stringForType:', a.str(TEXT))
      if (!now || a.text(now, 'UTF8String') !== secret) return false
    }
    a.number(board, 'clearContents')
    return true
  })
}
