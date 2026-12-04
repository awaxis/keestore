import { koffi, type Pointer } from './koffi'
import type { TypedKey, TypeStep } from '../../shared/autotype'

/**
 * Keys sent with XTest. X11 knows keys, not characters: a character is typed with the key of the
 * user's layout that has it. The others are put on unused keys for the time of typing.
 */

const KEYSYMS: Record<TypedKey, number> = { tab: 0xff09, enter: 0xff0d, space: 0x20, left: 0xff51, up: 0xff52, right: 0xff53, down: 0xff54, backspace: 0xff08 }
const SHIFT_L = 0xffe1
const ISO_LEVEL3_SHIFT = 0xfe03
/** The numeric keypad, whose keys depend on Num Lock. */
const KEYPAD = [0xff80, 0xffbd]
/** Masks of the modifiers */
const SHIFT = 1
const LOCK = 2
const CONTROL = 4
const ALT = 8
const SUPER = 64
const LEVEL3 = 128
const CORE_KEYBOARD = 0x100
const XA_WINDOW = 33
/** How long applications have to notice that keys changed. */
const NOTICE = 500

type Api = ReturnType<typeof load>
let api: Api | null = null

function load() {
  const k = koffi()
  const X = k.load('libX11.so.6')
  const T = k.load('libXtst.so.6')
  const xkb = k.load('libxkbcommon.so.0')
  return {
    decode: k.decode,
    open: X.func('void *XOpenDisplay(const char *name)'),
    closeDisplay: X.func('int XCloseDisplay(void *d)'),
    root: X.func('unsigned long XDefaultRootWindow(void *d)'),
    atom: X.func('unsigned long XInternAtom(void *d, const char *name, int existing)'),
    property: X.func(
      'int XGetWindowProperty(void *d, unsigned long w, unsigned long property, long offset, long length, int remove, unsigned long type, _Out_ unsigned long *actual, _Out_ int *format, _Out_ unsigned long *items, _Out_ unsigned long *left, _Out_ void **data)'
    ),
    free: X.func('int XFree(void *data)'),
    keycodes: X.func('int XDisplayKeycodes(void *d, _Out_ int *min, _Out_ int *max)'),
    keysym: X.func('unsigned long XkbKeycodeToKeysym(void *d, uint8_t code, int group, int level)'),
    lookup: X.func('int XkbLookupKeySym(void *d, uint8_t code, unsigned int state, _Out_ unsigned int *mods, _Out_ unsigned long *keysym)'),
    keycode: X.func('uint8_t XKeysymToKeycode(void *d, unsigned long keysym)'),
    change: X.func('int XChangeKeyboardMapping(void *d, int first, int each, const unsigned long *keysyms, int count)'),
    state: X.func('int XkbGetState(void *d, unsigned int device, _Out_ uint8_t *state)'),
    lockGroup: X.func('int XkbLockGroup(void *d, unsigned int device, unsigned int group)'),
    lockMods: X.func('int XkbLockModifiers(void *d, unsigned int device, unsigned int mask, unsigned int values)'),
    sync: X.func('int XSync(void *d, int discard)'),
    test: T.func('int XTestQueryExtension(void *d, _Out_ int *event, _Out_ int *error, _Out_ int *major, _Out_ int *minor)'),
    key: T.func('int XTestFakeKeyEvent(void *d, unsigned int code, int down, unsigned long delay)'),
    charOf: xkb.func('uint32_t xkb_keysym_to_utf32(uint32_t keysym)')
  }
}

const ready = (): Api => (api ??= load())

export const onWayland = (env = process.env): boolean => env.XDG_SESSION_TYPE === 'wayland' || !!env.WAYLAND_DISPLAY || !env.DISPLAY

interface Key {
  code: number
  mods: number
}

function keysymOf(character: string): number {
  const point = character.codePointAt(0)!
  return (point >= 0x20 && point <= 0x7e) || (point >= 0xa0 && point <= 0xff) ? point : 0x01000000 | point
}

/** A connection of its own to the display, for the time of typing. */
export class X11Typing {
  private readonly a = ready()
  private readonly d: Pointer
  private readonly root: unknown
  private readonly active: unknown
  private keys = new Map<string, Key>()
  private codes = new Map<number, number>()
  private group = 0
  private restoreGroup: number | null = null
  private used: number[] = []
  private capsLock = false

  constructor(private readonly own: () => number[]) {
    const { a } = this
    this.d = a.open(null)
    if (!this.d) throw new Error('ERR_DISPLAY')
    if (!a.test(this.d, [0], [0], [0], [0])) {
      this.close()
      throw new Error('ERR_XTEST')
    }
    this.root = a.root(this.d)
    this.active = a.atom(this.d, '_NET_ACTIVE_WINDOW', 0)
  }

  close(): void {
    this.a.closeDisplay(this.d)
  }

  /** The window in front, as the window manager tells it. Null for KeeStore's own. */
  front(): number | null {
    const { a } = this
    const items = [0]
    const data: [Pointer] = [null]
    if (a.property(this.d, this.root, this.active, 0, 1, 0, XA_WINDOW, [0], [0], items, [0], data) !== 0) return null
    if (!data[0]) return null
    const window = Number(items[0]) ? Number(a.decode(data[0], 'unsigned long')) : 0
    a.free(data[0])
    return window && !this.own().includes(window) ? window : null
  }

  private state(): { group: number; lockedGroup: number; held: number; locked: number } {
    // XkbStateRec: the group, the locked one, then at 7, 8 and 9 the modifiers held, latched and locked.
    const s = Buffer.alloc(32)
    this.a.state(this.d, CORE_KEYBOARD, s)
    return { group: s[0], lockedGroup: s[1], held: s[7] | s[8], locked: s[9] }
  }

  /** Also when the layout is no longer the one the keys were found in. */
  modifiersHeld(): boolean {
    const { group, held } = this.state()
    return (held & (SHIFT | CONTROL | ALT | SUPER | LEVEL3)) !== 0 || (this.keys.size > 0 && group !== this.group)
  }

  /** Finds a key for each character. False when there are too many to put on unused keys. */
  async begin(steps: TypeStep[], wait: (ms: number) => Promise<void>): Promise<boolean> {
    const { a, d } = this
    const { group, lockedGroup, locked } = this.state()
    const first = [0]
    const last = [0]
    a.keycodes(d, first, last)
    if (steps.some((s) => 'key' in s && !Number(a.keycode(d, KEYSYMS[s.key])))) return false
    const shift = Number(a.keycode(d, SHIFT_L))
    const level3 = Number(a.keycode(d, ISO_LEVEL3_SHIFT))
    this.codes = new Map([
      [SHIFT, shift],
      [LEVEL3, level3]
    ])
    const wanted = new Set(steps.flatMap((s) => ('text' in s ? [...s.text] : [])))
    // The layout in use, unless another of the user's lacks fewer characters.
    let best: { group: number; keys: Map<string, Key>; missing: string[] } | null = null
    for (const g of [group, ...[0, 1, 2, 3].filter((x) => x !== group)]) {
      const keys = this.layout(g, first[0], last[0])
      const missing = [...wanted].filter((c) => !keys.has(c))
      if (!best || missing.length < best.missing.length) best = { group: g, keys, missing }
      if (!best.missing.length) break
    }
    const { keys, missing } = best!
    const spare: number[] = []
    // Two characters to a key: one needs Shift.
    const each = shift ? 2 : 1
    for (let code = first[0]; code <= last[0] && spare.length * each < missing.length; code++) if (this.unused(code)) spare.push(code)
    if (spare.length * each < missing.length) return false
    for (let i = 0; i < missing.length; i += each) {
      const code = spare[i / each]
      const [one, two] = each === 2 ? missing.slice(i, i + 2) : [missing[i]]
      this.used.push(code)
      a.change(d, code, 2, [keysymOf(one), keysymOf(two ?? one)], 1)
      keys.set(one, { code, mods: 0 })
      if (two) keys.set(two, { code, mods: SHIFT })
    }
    if (best!.group !== group) {
      this.restoreGroup = lockedGroup
      a.lockGroup(d, CORE_KEYBOARD, best!.group)
    }
    if (locked & LOCK) {
      this.capsLock = true
      a.lockMods(d, CORE_KEYBOARD, LOCK, 0)
    }
    a.sync(d, 0)
    this.group = best!.group
    this.keys = keys
    if (missing.length || this.restoreGroup !== null) await wait(NOTICE)
    return true
  }

  /** The keys of one of the user's layouts, by the character they type. */
  private layout(group: number, first: number, last: number): Map<string, Key> {
    const { a, d } = this
    const keys = new Map<string, Key>()
    for (const mods of [0, SHIFT, LEVEL3, SHIFT | LEVEL3]) {
      if ([...this.codes].some(([mask, code]) => mods & mask && !code)) continue
      for (let code = first; code <= last; code++) {
        const keysym = [0]
        if (!a.lookup(d, code, mods | (group << 13), [0], keysym)) continue
        const value = Number(keysym[0])
        if (!value || (value >= KEYPAD[0] && value <= KEYPAD[1])) continue
        const point = Number(a.charOf(value))
        if (point < 0x20 || point === 0x7f) continue
        const c = String.fromCodePoint(point)
        if (!keys.has(c)) keys.set(c, { code, mods })
      }
    }
    return keys
  }

  /** Puts the keyboard back as it was. */
  async end(wait: (ms: number) => Promise<void>): Promise<void> {
    const { a, d } = this
    // What was typed must be read before the keys lose it.
    if (this.used.length || this.restoreGroup !== null) await wait(NOTICE)
    for (const code of this.used) a.change(d, code, 1, [0], 1)
    if (this.capsLock) a.lockMods(d, CORE_KEYBOARD, LOCK, LOCK)
    if (this.restoreGroup !== null) a.lockGroup(d, CORE_KEYBOARD, this.restoreGroup)
    a.sync(d, 0)
    this.keys.clear()
    this.used = []
    this.restoreGroup = null
    this.capsLock = false
  }

  private unused(code: number): boolean {
    for (let group = 0; group < 4; group++) for (let level = 0; level < 4; level++) if (Number(this.a.keysym(this.d, code, group, level))) return false
    return true
  }

  private press({ code, mods }: Key): void {
    const { a, d } = this
    const held = [...this.codes].filter(([mask]) => mods & mask).map(([, c]) => c)
    for (const c of held) a.key(d, c, 1, 0)
    a.key(d, code, 1, 0)
    a.key(d, code, 0, 0)
    for (const c of held.reverse()) a.key(d, c, 0, 0)
    a.sync(d, 0)
  }

  text(character: string): void {
    const key = this.keys.get(character)
    if (!key) throw new Error('ERR_CHARACTER')
    this.press(key)
  }

  key(key: TypedKey): void {
    this.press({ code: Number(this.a.keycode(this.d, KEYSYMS[key])), mods: 0 })
  }
}

// ---------------------------------------------------------------- window title (CR-030)

const XA_STRING = 31
const XA_WM_NAME = 39

/** A text property of a window, as bytes. At most `max` bytes are read. */
function textProperty(a: Api, d: Pointer, window: unknown, property: unknown, type: unknown, max: number): Uint8Array | null {
  const format = [0]
  const items = [0]
  const data: [Pointer] = [null]
  // The length is in 32-bit units.
  if (a.property(d, window, property, 0, Math.ceil(max / 4), 0, type, [0], format, items, [0], data) !== 0 || !data[0]) return null
  try {
    const n = Math.min(Number(items[0]), max)
    return format[0] === 8 && n > 0 ? Uint8Array.from(a.decode(data[0], 'uint8_t', n) as ArrayLike<number>) : null
  } finally {
    a.free(data[0])
  }
}

/**
 * The title of the active window, as the window manager tells it: _NET_WM_NAME in UTF-8, else WM_NAME
 * in Latin-1. Null for KeeStore's own windows. A connection of its own, closed at once.
 */
export function activeWindowTitle(own: number[], max: number): string | null {
  const a = ready()
  const d = a.open(null)
  if (!d) return null
  try {
    const root = a.root(d)
    const items = [0]
    const data: [Pointer] = [null]
    if (a.property(d, root, a.atom(d, '_NET_ACTIVE_WINDOW', 0), 0, 1, 0, XA_WINDOW, [0], [0], items, [0], data) !== 0 || !data[0]) return null
    const window = Number(items[0]) ? Number(a.decode(data[0], 'unsigned long')) : 0
    a.free(data[0])
    if (!window || own.includes(window)) return null
    // UTF-8 takes up to 4 bytes a character.
    const utf8 = textProperty(a, d, window, a.atom(d, '_NET_WM_NAME', 0), a.atom(d, 'UTF8_STRING', 0), max * 4)
    if (utf8) return new TextDecoder().decode(utf8)
    const latin1 = textProperty(a, d, window, XA_WM_NAME, XA_STRING, max)
    return latin1 ? String.fromCharCode(...latin1) : null
  } finally {
    a.closeDisplay(d)
  }
}
