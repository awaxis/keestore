import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Native functions by name, as the modules see them. */
let native: Record<string, (...args: never[]) => unknown> = {}
vi.mock('../src/main/native/koffi', () => ({
  koffi: () => ({
    load: () => ({
      func: (prototype: string) => {
        const name = /(\w+)\(/.exec(prototype)![1]
        return (...args: never[]) => {
          if (!native[name]) throw new Error(`no ${name}`)
          return native[name](...args)
        }
      }
    }),
    decode: (pointer: { value: number }) => pointer.value
  })
}))

const windows = await import('../src/main/native/typingWindows')
const { onWayland, X11Typing } = await import('../src/main/native/typingX11')

describe('Windows', () => {
  let sent: { type: number; key: number; scan: number; flags: number }[][]
  let buffers: Buffer[]
  let accepted: (count: number) => number
  beforeEach(() => {
    sent = []
    buffers = []
    accepted = (n) => n
    native = {
      SendInput: (count: number, b: Buffer, size: number) => {
        expect([size, b.length]).toEqual([40, count * 40])
        buffers.push(b)
        sent.push(Array.from({ length: count }, (_, i) => ({ type: b.readUInt32LE(i * 40), key: b.readUInt16LE(i * 40 + 8), scan: b.readUInt16LE(i * 40 + 10), flags: b.readUInt32LE(i * 40 + 12) })))
        return accepted(count)
      },
      MapVirtualKeyW: (key: number) => key + 100
    }
  })

  it('sends characters as such, and keeps nothing of them', () => {
    windows.typeCharacter('é')
    expect(sent).toEqual([[{ type: 1, key: 0, scan: 0xe9, flags: 4 }, { type: 1, key: 0, scan: 0xe9, flags: 6 }]])
    windows.typeCharacter('😀')
    expect(sent[1].map((x) => [x.scan, x.flags])).toEqual([[0xd83d, 4], [0xd83d, 6], [0xde00, 4], [0xde00, 6]])
    expect(buffers.every((b) => b.every((x) => x === 0))).toBe(true)
  })

  it('sends keys with their scan code, the arrows as extended keys', () => {
    windows.typeKey('tab')
    windows.typeKey('left')
    expect(sent).toEqual([
      [{ type: 1, key: 9, scan: 109, flags: 0 }, { type: 1, key: 9, scan: 109, flags: 2 }],
      [{ type: 1, key: 0x25, scan: 0x25 + 100, flags: 1 }, { type: 1, key: 0x25, scan: 0x25 + 100, flags: 3 }]
    ])
  })

  it('fails when Windows does not take them', () => {
    accepted = () => 0
    expect(() => windows.typeCharacter('a')).toThrow('ERR_SEND_INPUT')
  })

  it('sees the modifiers down, not those pressed before', () => {
    let state: Record<number, number> = {}
    native.GetAsyncKeyState = (k: number) => state[k] ?? 0
    expect(windows.modifiersHeld()).toBe(false)
    state = { 0x11: 1 }
    expect(windows.modifiersHeld()).toBe(false)
    for (const k of [0x10, 0x11, 0x12, 0x5b, 0x5c]) {
      state = { [k]: -32768 }
      expect(windows.modifiersHeld()).toBe(true)
    }
  })

  it('leaves out the desktop, the taskbar and its own window', () => {
    let pid = 7
    let name = 'Notepad'
    let window = 42
    native.GetForegroundWindow = () => window
    native.GetWindowThreadProcessId = (_w: number, out: number[]) => (out[0] = pid)
    native.GetClassNameW = (_w: number, out: Uint16Array) => {
      for (let i = 0; i < name.length; i++) out[i] = name.charCodeAt(i)
      return name.length
    }
    expect(windows.frontWindow()).toBe(42)
    for (name of ['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd']) expect(windows.frontWindow()).toBeNull()
    name = 'Notepad'
    pid = process.pid
    expect(windows.frontWindow()).toBeNull()
    pid = 7
    window = 0
    expect(windows.frontWindow()).toBeNull()
  })

  it('tells the windows of administrators, and closes what it opens', () => {
    const open = new Set<number>()
    let level = 0x2000
    let error = 0
    let process = 50
    let token = true
    native.GetCurrentProcess = () => -1
    native.GetWindowThreadProcessId = (_w: number, out: number[]) => (out[0] = 7)
    native.OpenProcess = () => (process && open.add(process), process)
    native.OpenProcessToken = (p: number, _a: number, out: number[]) => {
      if (p !== -1 && !token) return 0
      out[0] = p === -1 ? 60 : 61
      open.add(out[0])
      return 1
    }
    native.GetTokenInformation = (t: number, _c: number, b: Buffer) => {
      b[16] = 1
      b[17] = 1
      b.writeUInt32LE(t === 60 ? 0x2000 : level, 24)
      return 1
    }
    native.CloseHandle = (h: number) => open.delete(h)
    native.GetLastError = () => error
    expect(windows.refusesInput(1)).toBe(false)
    level = 0x3000
    expect(windows.refusesInput(1)).toBe(true)
    level = 0x1000
    expect(windows.refusesInput(1)).toBe(false)
    token = false
    error = 5
    expect(windows.refusesInput(1)).toBe(true)
    error = 87
    expect(windows.refusesInput(1)).toBe(false)
    process = 0
    expect(windows.refusesInput(1)).toBe(false)
    error = 5
    expect(windows.refusesInput(1)).toBe(true)
    expect([...open]).toEqual([])
  })
})

describe('X11', () => {
  /** Two layouts: group 0 has a, A and é; group 1 has ж. Keys 100 to 102 are unused. */
  let layouts: Record<number, [number, number][]>[]
  let log: string[]
  let state: number[]
  let changed: Record<number, number[]>
  const wait = vi.fn(async () => undefined)
  const KEYCODES: Record<number, number> = { 0xffe1: 50, 0xfe03: 108, 0xff09: 23, 0xff0d: 36 }
  beforeEach(() => {
    log = []
    changed = {}
    state = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    wait.mockClear()
    layouts = [{ 38: [[0, 0x61], [1, 0x41]], 11: [[0, 0xe9]], 90: [[0, 0xffb0]] }, { 38: [[0, 0x01000436]] }]
    native = {
      XOpenDisplay: () => ({}),
      XTestQueryExtension: () => 1,
      XDefaultRootWindow: () => 1,
      XInternAtom: () => 2,
      XCloseDisplay: () => void log.push('close'),
      XDisplayKeycodes: (_d: unknown, a: number[], b: number[]) => void ((a[0] = 8), (b[0] = 102)),
      XKeysymToKeycode: (_d: unknown, s: number) => KEYCODES[s] ?? 0,
      XkbKeycodeToKeysym: (_d: unknown, code: number) => (code >= 100 && !changed[code] ? 0 : 1),
      XkbLookupKeySym: (_d: unknown, code: number, st: number, _m: number[], out: number[]) => {
        const found = (layouts[st >> 13] ?? layouts[0])[code]?.find(([m]) => m === (st & 0xff))
        out[0] = found?.[1] ?? 0
        return found ? 1 : 0
      },
      xkb_keysym_to_utf32: (s: number) => (s >= 0x01000000 ? s - 0x01000000 : s === 0xffb0 ? 0x30 : s < 0x100 ? s : 0),
      XkbGetState: (_d: unknown, _k: number, b: Buffer) => void state.forEach((v, i) => (b[i] = v)),
      XkbLockGroup: (_d: unknown, _k: number, g: number) => void ((state[0] = state[1] = g), log.push(`group ${g}`)),
      XkbLockModifiers: (_d: unknown, _k: number, mask: number, v: number) => void log.push(`lock ${mask} ${v}`),
      XChangeKeyboardMapping: (_d: unknown, code: number, _n: number, syms: number[]) => void ((changed[code] = syms), log.push(`map ${code} ${syms.map((s) => s.toString(16))}`)),
      XTestFakeKeyEvent: (_d: unknown, code: number, down: number) => void log.push(`${down ? '+' : '-'}${code}`),
      XSync: () => undefined,
      XFree: () => undefined
    }
  })

  it('types with the keys of the layout', async () => {
    const x = new X11Typing(() => [0])
    expect(await x.begin([{ text: 'aAé' }, { key: 'tab' }], wait)).toBe(true)
    x.text('a')
    x.text('A')
    x.text('é')
    x.key('tab')
    await x.end(wait)
    expect(log).toEqual(['+38', '-38', '+50', '+38', '-38', '-50', '+11', '-11', '+23', '-23'])
    expect(wait).not.toHaveBeenCalled()
  })

  it('puts the others on unused keys, two to a key, then empties them', async () => {
    const x = new X11Typing(() => [0])
    expect(await x.begin([{ text: 'a語😀y0' }], wait)).toBe(true)
    expect(log).toEqual(['map 100 1008a9e,101f600', 'map 101 79,30'])
    log = []
    for (const c of 'a語😀0') x.text(c)
    expect(log).toEqual(['+38', '-38', '+100', '-100', '+50', '+100', '-100', '-50', '+50', '+101', '-101', '-50'])
    log = []
    await x.end(wait)
    expect(log).toEqual(['map 100 0', 'map 101 0'])
    expect(wait).toHaveBeenCalledTimes(2)
  })

  it('refuses, with nothing changed, when there is no room', async () => {
    const x = new X11Typing(() => [0])
    expect(await x.begin([{ text: '一二三四五六七' }], wait)).toBe(false)
    expect(await x.begin([{ key: 'up' }], wait)).toBe(false)
    await x.end(wait)
    expect(log).toEqual([])
  })

  it('uses the other layout when it has more, and goes back', async () => {
    state[0] = state[1] = 1
    const x = new X11Typing(() => [0])
    expect(await x.begin([{ text: 'aé' }], wait)).toBe(true)
    x.text('a')
    expect(x.modifiersHeld()).toBe(false)
    await x.end(wait)
    expect(log).toEqual(['group 0', '+38', '-38', 'group 1'])
  })

  it('turns Caps Lock off for the time of typing', async () => {
    state[9] = 2
    const x = new X11Typing(() => [0])
    await x.begin([{ text: 'a' }], wait)
    await x.end(wait)
    expect(log).toEqual(['lock 2 0', 'lock 2 2'])
  })

  it('sees the modifiers held or latched, and a layout that changes, but not Num Lock', async () => {
    const x = new X11Typing(() => [0])
    for (const m of [1, 4, 8, 64, 128]) {
      for (const at of [7, 8]) {
        state[at] = m
        expect(x.modifiersHeld()).toBe(true)
        state[at] = 0
      }
    }
    state[9] = 16
    expect(x.modifiersHeld()).toBe(false)
    await x.begin([{ text: 'a' }], wait)
    state[0] = 1
    expect(x.modifiersHeld()).toBe(true)
  })

  it('reads the window in front, except its own', () => {
    let value = 77
    native.XGetWindowProperty = ((...a: unknown[]) => {
      ;(a[9] as number[])[0] = 1
      ;(a[11] as unknown[])[0] = { value }
      return 0
    }) as never
    // KeeStore's windows: the main one and the search panel.
    const x = new X11Typing(() => [99, 55])
    expect(x.front()).toBe(77)
    value = 99
    expect(x.front()).toBeNull()
    value = 55
    expect(x.front()).toBeNull()
    value = 0
    expect(x.front()).toBeNull()
  })

  it('closes the display when it cannot type there', () => {
    native.XTestQueryExtension = () => 0
    expect(() => new X11Typing(() => [0])).toThrow('ERR_XTEST')
    expect(log).toEqual(['close'])
    native.XOpenDisplay = () => null
    expect(() => new X11Typing(() => [0])).toThrow('ERR_DISPLAY')
  })

  it('knows Wayland', () => {
    expect(onWayland({ DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' })).toBe(false)
    expect(onWayland({ DISPLAY: ':0' })).toBe(false)
    expect(onWayland({ DISPLAY: ':0', XDG_SESSION_TYPE: 'wayland' })).toBe(true)
    expect(onWayland({ DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' })).toBe(true)
    expect(onWayland({})).toBe(true)
  })
})
