import { koffi } from './koffi'
import type { TypedKey } from '../../shared/autotype'

/** Keys sent to the application in front. Characters carry their own text, so the keyboard layout doesn't matter. */

const KEY_CODES: Record<TypedKey, number> = { tab: 48, enter: 36, space: 49, left: 123, right: 124, down: 125, up: 126, backspace: 51 }
/** kCGHIDEventTap */
const HID = 0
/** kCGEventSourceStateHIDSystemState */
const HID_STATE = 1
/** Shift, Control, Option and Command */
const MODIFIERS = 0x20000 | 0x40000 | 0x80000 | 0x100000

type Api = ReturnType<typeof load>
let api: Api | null = null

function load() {
  const k = koffi()
  k.load('/System/Library/Frameworks/AppKit.framework/AppKit')
  const CF = k.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
  const CG = k.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
  const objc = k.load('/usr/lib/libobjc.A.dylib')
  const P = 'void *'
  const cls = objc.func('objc_getClass', P, ['str'])
  const sel = objc.func('sel_registerName', P, ['str'])
  const send = (result: string) => {
    const f = objc.func('objc_msgSend', result, [P, P])
    return (target: unknown, name: string): unknown => f(target, sel(name))
  }
  return {
    cls,
    object: send(P),
    int: send('int'),
    string: send('str'),
    push: objc.func('objc_autoreleasePoolPush', P, []),
    pop: objc.func('objc_autoreleasePoolPop', 'void', [P]),
    create: CG.func('void *CGEventCreateKeyboardEvent(void *source, uint16_t key, bool down)'),
    setText: CG.func('void CGEventKeyboardSetUnicodeString(void *e, ulong n, const uint16_t *s)'),
    getText: CG.func('void CGEventKeyboardGetUnicodeString(void *e, ulong max, _Out_ ulong *n, _Out_ uint16_t *s)'),
    setFlags: CG.func('void CGEventSetFlags(void *e, uint64_t flags)'),
    getFlags: CG.func('uint64_t CGEventGetFlags(void *e)'),
    sourceFlags: CG.func('uint64_t CGEventSourceFlagsState(int state)'),
    post: CG.func('void CGEventPost(uint32_t tap, void *e)'),
    release: CF.func('void CFRelease(void *o)')
  }
}

const ready = (): Api => (api ??= load())

/** A key going down or up, with nothing held whatever the keyboard says. `text` replaces what the key types. */
function event(a: Api, code: number, down: boolean, text?: string): unknown {
  const e = a.create(null, code, down)
  if (!e) throw new Error('ERR_KEY_EVENT')
  a.setFlags(e, 0)
  if (text !== undefined) {
    const units = Uint16Array.from({ length: text.length }, (_, i) => text.charCodeAt(i))
    a.setText(e, units.length, units)
  }
  return e
}

function press(code: number, text?: string): void {
  const a = ready()
  // Both are made first: a key must not stay down because its release could not be made.
  const down = event(a, code, true, text)
  const up = event(a, code, false, text)
  a.post(HID, down)
  a.post(HID, up)
  a.release(down)
  a.release(up)
}

export const typeCharacter = (character: string): void => press(0, character)
export const typeKey = (key: TypedKey): void => press(KEY_CODES[key])

/** What a character's event holds. It is not sent. */
export function readBack(character: string): { text: string; flags: number } {
  const a = ready()
  const e = event(a, 0, true, character)
  const n = [0]
  const units = new Uint16Array(8)
  a.getText(e, units.length, n, units)
  const flags = Number(a.getFlags(e))
  a.release(e)
  return { text: String.fromCharCode(...units.slice(0, Number(n[0]))), flags }
}

export const modifiersHeld = (): boolean => (Number(ready().sourceFlags(HID_STATE)) & MODIFIERS) !== 0

/** Loads what typing needs, before KeeStore gives way. */
export const prepareTyping = (): void => void ready()

/** The process of the application in front. Null while the screen is locked. */
export function frontProcess(): number | null {
  const a = ready()
  const pool = a.push()
  try {
    const front = a.object(a.object(a.cls('NSWorkspace'), 'sharedWorkspace'), 'frontmostApplication')
    if (!front || a.string(a.object(front, 'bundleIdentifier'), 'UTF8String') === 'com.apple.loginwindow') return null
    return Number(a.int(front, 'processIdentifier'))
  } finally {
    a.pop(pool)
  }
}

// ---------------------------------------------------------------- window title (CR-030)

/** kCFStringEncodingUTF8 */
const UTF8 = 0x08000100
/** How long an application has to answer, in seconds: one that hangs must not hold KeeStore. */
const AX_TIMEOUT = 0.25

type Ax = ReturnType<typeof loadAx>
let ax: Ax | null = null

function loadAx() {
  const k = koffi()
  const AS = k.load('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
  const CF = k.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
  const name = CF.func('void *CFStringCreateWithCString(void *alloc, const char *s, uint32_t encoding)')
  return {
    application: AS.func('void *AXUIElementCreateApplication(int pid)'),
    timeout: AS.func('int AXUIElementSetMessagingTimeout(void *element, float seconds)'),
    attribute: AS.func('int AXUIElementCopyAttributeValue(void *element, void *attribute, _Out_ void **value)'),
    typeOf: CF.func('unsigned long CFGetTypeID(void *o)'),
    stringType: CF.func('unsigned long CFStringGetTypeID()'),
    release: CF.func('void CFRelease(void *o)'),
    focusedWindow: name(null, 'AXFocusedWindow', UTF8),
    title: name(null, 'AXTitle', UTF8)
  }
}

/**
 * The title of the focused window of an application, through the Accessibility API. Only called once
 * KeeStore may use it: asking for it here would not show the system's prompt, and it is never asked for.
 */
export function windowTitle(pid: number): string | null {
  const x = (ax ??= loadAx())
  const a = ready()
  const app = x.application(pid)
  if (!app) return null
  const pool = a.push()
  const window: [unknown] = [null]
  const title: [unknown] = [null]
  try {
    x.timeout(app, AX_TIMEOUT)
    if (Number(x.attribute(app, x.focusedWindow, window)) !== 0 || !window[0]) return null
    if (Number(x.attribute(window[0], x.title, title)) !== 0 || !title[0]) return null
    if (x.typeOf(title[0]) !== x.stringType()) return null
    // A CFString is an NSString.
    const text = a.string(title[0], 'UTF8String')
    return typeof text === 'string' ? text : null
  } finally {
    if (title[0]) x.release(title[0])
    if (window[0]) x.release(window[0])
    x.release(app)
    a.pop(pool)
  }
}
