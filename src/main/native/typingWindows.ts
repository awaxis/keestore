import { koffi } from './koffi'
import type { TypedKey } from '../../shared/autotype'

/** Keys sent with SendInput. Characters are sent as such, so the keyboard layout doesn't matter. */

const KEY_CODES: Record<TypedKey, number> = { tab: 0x09, enter: 0x0d, space: 0x20, left: 0x25, up: 0x26, right: 0x27, down: 0x28, backspace: 0x08 }
const EXTENDED_KEYS: TypedKey[] = ['left', 'up', 'right', 'down']
const EXTENDED = 1
const UP = 2
const UNICODE = 4
/** Shift, Ctrl, Alt and both Windows keys */
const MODIFIERS = [0x10, 0x11, 0x12, 0x5b, 0x5c]
/** The desktop and the taskbar: no application came to the front. */
const SHELL = ['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd']
/** The size of INPUT on 64-bit Windows. */
const INPUT = 40
const QUERY_LIMITED_INFORMATION = 0x1000
const TOKEN_QUERY = 8
const TOKEN_INTEGRITY_LEVEL = 25
const ACCESS_DENIED = 5

type Api = ReturnType<typeof load>
let api: Api | null = null

function load() {
  const k = koffi()
  const user = k.load('user32.dll')
  const kernel = k.load('kernel32.dll')
  const security = k.load('advapi32.dll')
  return {
    sendInput: user.func('uint32_t SendInput(uint32_t count, const uint8_t *inputs, int size)'),
    keyState: user.func('int16_t GetAsyncKeyState(int key)'),
    scanCode: user.func('uint32_t MapVirtualKeyW(uint32_t code, uint32_t type)'),
    foreground: user.func('intptr_t GetForegroundWindow()'),
    className: user.func('int GetClassNameW(intptr_t window, _Out_ uint16_t *name, int max)'),
    windowText: user.func('int GetWindowTextW(intptr_t window, _Out_ uint16_t *text, int max)'),
    processOf: user.func('uint32_t GetWindowThreadProcessId(intptr_t window, _Out_ uint32_t *process)'),
    openProcess: kernel.func('intptr_t OpenProcess(uint32_t access, int inherit, uint32_t process)'),
    thisProcess: kernel.func('intptr_t GetCurrentProcess()'),
    close: kernel.func('int CloseHandle(intptr_t handle)'),
    lastError: kernel.func('uint32_t GetLastError()'),
    openToken: security.func('int OpenProcessToken(intptr_t process, uint32_t access, _Out_ intptr_t *token)'),
    tokenInfo: security.func('int GetTokenInformation(intptr_t token, int what, _Out_ uint8_t *info, uint32_t size, _Out_ uint32_t *needed)')
  }
}

const ready = (): Api => (api ??= load())

export const prepareTyping = (): void => void ready()

/** Writes an INPUT that holds a KEYBDINPUT. */
function input(to: Buffer, n: number, key: number, scan: number, flags: number): void {
  const at = n * INPUT
  to.writeUInt32LE(1, at)
  to.writeUInt16LE(key, at + 8)
  to.writeUInt16LE(scan, at + 10)
  to.writeUInt32LE(flags, at + 12)
}

function send(inputs: Buffer): void {
  const count = inputs.length / INPUT
  try {
    // All or part of them: a key left down is released by the next one.
    if (ready().sendInput(count, inputs, INPUT) !== count) throw new Error('ERR_SEND_INPUT')
  } finally {
    inputs.fill(0)
  }
}

export function typeCharacter(character: string): void {
  // Both halves of a character outside the basic plane, each down and up, in one call.
  const inputs = Buffer.alloc(character.length * 2 * INPUT)
  for (let i = 0; i < character.length; i++) {
    const unit = character.charCodeAt(i)
    input(inputs, i * 2, 0, unit, UNICODE)
    input(inputs, i * 2 + 1, 0, unit, UNICODE | UP)
  }
  send(inputs)
}

export function typeKey(key: TypedKey): void {
  const code = KEY_CODES[key]
  const scan = Number(ready().scanCode(code, 0))
  const flags = EXTENDED_KEYS.includes(key) ? EXTENDED : 0
  const inputs = Buffer.alloc(2 * INPUT)
  input(inputs, 0, code, scan, flags)
  input(inputs, 1, code, scan, flags | UP)
  send(inputs)
}

export const modifiersHeld = (): boolean => MODIFIERS.some((key) => (Number(ready().keyState(key)) & 0x8000) !== 0)

function processOf(a: Api, window: number): number {
  const process = [0]
  a.processOf(window, process)
  return process[0]
}

/** The window in front. Null for the desktop, the taskbar and KeeStore's own. */
export function frontWindow(): number | null {
  const a = ready()
  const window = Number(a.foreground())
  if (!window || processOf(a, window) === process.pid) return null
  const name = new Uint16Array(64)
  const length = Number(a.className(window, name, name.length))
  return SHELL.includes(String.fromCharCode(...name.subarray(0, length))) ? null : window
}

/** A window's title (CR-030). For another application's window, Windows answers without asking it. */
export function windowTitle(window: number, max: number): string | null {
  const text = new Uint16Array(max + 1)
  const length = Number(ready().windowText(window, text, text.length))
  return length > 0 ? String.fromCharCode(...text.subarray(0, length)) : null
}

/** The integrity level of a process. Null if it can't be told, 'denied' if Windows refuses to. */
function integrity(a: Api, handle: unknown): number | null | 'denied' {
  const token = [0]
  if (!a.openToken(handle, TOKEN_QUERY, token)) return Number(a.lastError()) === ACCESS_DENIED ? 'denied' : null
  try {
    // TOKEN_MANDATORY_LABEL: a pointer to the SID, its attributes, and the SID itself.
    const info = Buffer.alloc(128)
    const needed = [0]
    if (!a.tokenInfo(token[0], TOKEN_INTEGRITY_LEVEL, info, info.length, needed)) return null
    // The SID: revision, number of parts, authority (6 bytes), then the parts. The level is the last.
    const parts = info[17]
    return parts ? info.readUInt32LE(16 + 8 + (parts - 1) * 4) : null
  } finally {
    a.close(token[0])
  }
}

/** Whether Windows drops what KeeStore types into this window, without telling: it belongs to an administrator. */
export function refusesInput(window: number): boolean {
  const a = ready()
  const own = integrity(a, a.thisProcess())
  const handle = a.openProcess(QUERY_LIMITED_INFORMATION, 0, processOf(a, window))
  if (!Number(handle)) return Number(a.lastError()) === ACCESS_DENIED
  try {
    const level = integrity(a, handle)
    return level === 'denied' || (typeof level === 'number' && typeof own === 'number' && level > own)
  } finally {
    a.close(handle)
  }
}
