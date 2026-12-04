/**
 * The compact search panel (CR-020). It is a window of its own, with no database in it: the main
 * window's page searches and acts, and sends the panel only what it shows, never a secret.
 */

/** What can be done with an entry from the panel. Enter does the first one. */
export const PANEL_ACTIONS = ['autotype', 'user', 'password', 'totp', 'url', 'open', 'edit', 'show'] as const
export type PanelAction = (typeof PANEL_ACTIONS)[number]

/** What auto-type can type instead of the entry's sequence. */
export const TYPED_VARIANTS = ['{USERNAME}{TAB}{PASSWORD}', '{USERNAME}', '{PASSWORD}', '{URL}', '{TOTP}'] as const
export type TypedVariant = (typeof TYPED_VARIANTS)[number]

/** A search under the search box: pinned, predefined, or a tag. */
export interface PanelChip {
  kind: 'pinned' | 'condition' | 'tag'
  /** What the chip shows. */
  label: string
  /** What it puts in the search box. */
  query: string
  /** Entries it finds, for predefined searches and tags. */
  count?: number
}

export interface PanelResult {
  /** The database's tab, and the entry in it. */
  doc: string
  id: string
  title: string
  user: string
  group: string
  /** The database's file name. Empty when only one database is unlocked. */
  database: string
  /** Standard icon number, or a custom icon as a data: URL. */
  icon: number
  customIcon: string | null
  actions: PanelAction[]
  /** Auto-type variants the entry has the fields for. */
  variants: TypedVariant[]
  /** The entry holds a passkey. */
  passkey: boolean
}

/**
 * The selected result's one-time code (CR-024): the code and when it ends, never the secret.
 * `steam`: a Steam code, shown in one piece rather than in two groups.
 */
export interface PanelTotp {
  code: string
  /** When the code stops being valid, in milliseconds since 1970. */
  ends: number
  steam: boolean
}

export interface LockedDatabase {
  doc: string
  name: string
  path: string
  touchId: boolean
}

export type PanelState =
  /** No database in a tab. `last` is the last database used, if any. */
  | { status: 'none'; last: { path: string; name: string } | null }
  /** Databases in tabs, none unlocked. */
  | { status: 'locked'; locked: LockedDatabase[] }
  | { status: 'open'; chips: PanelChip[]; tags: PanelChip[] }

export type PanelRequest =
  | { type: 'state' }
  /**
   * `window`: the title of the window in front when the panel came up (CR-030), added by the main process
   * for an empty query only. It reaches the main window's page, never the panel.
   */
  | { type: 'search'; query: string; window?: string }
  | { type: 'action'; doc: string; id: string; action: Exclude<PanelAction, 'autotype'> }
  /** The one-time code of the selected result, asked only while the panel is shown. */
  | { type: 'totp'; doc: string; id: string }
  /** Asked by the main process only, for an auto-type it is about to run. */
  | { type: 'steps'; doc: string; id: string; sequence: TypedVariant | null; window?: string | null }
  | { type: 'unlock'; doc: string; password: string }
  | { type: 'touch-id'; doc: string }
  | { type: 'open-last'; path: string }

export type PanelReply =
  | { state: PanelState }
  /** `forWindow`: the entries for the window in front, found without a query (CR-030). */
  | { results: PanelResult[]; error: string | null; forWindow?: boolean }
  | { ok: true }
  | { totp: PanelTotp | null }
  | { error: string }
  /** The steps to type, or why there are none. */
  | { steps: unknown }

/** What the panel's page may ask. 'steps' is left out: only the main process asks for those. */
export function sanitizePanelRequest(raw: unknown): PanelRequest | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const str = (v: unknown, max = 4096): string | null => (typeof v === 'string' && v.length <= max ? v : null)
  switch (r.type) {
    case 'state':
      return { type: 'state' }
    case 'search': {
      const query = str(r.query, 1000)
      return query === null ? null : { type: 'search', query }
    }
    case 'action': {
      const doc = str(r.doc, 64)
      const id = str(r.id, 64)
      const action = PANEL_ACTIONS.find((a) => a === r.action && a !== 'autotype')
      return doc && id && action ? { type: 'action', doc, id, action: action as Exclude<PanelAction, 'autotype'> } : null
    }
    case 'totp': {
      const doc = str(r.doc, 64)
      const id = str(r.id, 64)
      return doc && id ? { type: 'totp', doc, id } : null
    }
    case 'unlock': {
      const doc = str(r.doc, 64)
      const password = str(r.password, 65536)
      return doc && password !== null ? { type: 'unlock', doc, password } : null
    }
    case 'touch-id': {
      const doc = str(r.doc, 64)
      return doc ? { type: 'touch-id', doc } : null
    }
    case 'open-last': {
      const path = str(r.path)
      return path ? { type: 'open-last', path } : null
    }
    default:
      return null
  }
}

/** What the panel gets of a search's answer: the results, the error, and whether they are for the window in front. */
export function searchReply(reply: PanelReply | null): { results: PanelResult[]; error: string | null; forWindow: boolean } {
  if (!reply || !('results' in reply) || !Array.isArray(reply.results)) return { results: [], error: null, forWindow: false }
  return { results: reply.results, error: typeof reply.error === 'string' ? reply.error : null, forWindow: reply.forWindow === true }
}

/** What the main window's page answered for a one-time code, keeping only the code, its end and its kind. */
export function sanitizeTotp(raw: unknown, now = Date.now()): PanelTotp | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.code !== 'string' || !/^[0-9A-Z]{1,10}$/.test(r.code)) return null
  // A period is at most a day: an end further away than that is not a real one.
  if (typeof r.ends !== 'number' || !Number.isFinite(r.ends) || r.ends <= now || r.ends > now + 86_400_000) return null
  return { code: r.code, ends: r.ends, steam: r.steam === true }
}

/** An auto-type asked from the panel. */
export interface PanelTypeRequest {
  doc: string
  id: string
  sequence: TypedVariant | null
}

export function sanitizeTypeRequest(raw: unknown): PanelTypeRequest | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const ok = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64
  if (!ok(r.doc) || !ok(r.id)) return null
  const sequence = r.sequence === null || r.sequence === undefined ? null : TYPED_VARIANTS.find((v) => v === r.sequence)
  return sequence === undefined ? null : { doc: r.doc, id: r.id, sequence }
}

// ---------------------------------------------------------------- keyboard

/** The keys of the actions, as Electron accelerators: shown in the action bar and the context menu. */
export const ACTION_KEYS: Record<PanelAction, string> = {
  autotype: 'Enter',
  user: 'CmdOrCtrl+B',
  password: 'CmdOrCtrl+Shift+C',
  totp: 'CmdOrCtrl+T',
  url: 'CmdOrCtrl+U',
  open: 'CmdOrCtrl+O',
  edit: 'CmdOrCtrl+E',
  show: 'CmdOrCtrl+Enter'
}

/** A key pressed in the panel, as the page sees it. */
export interface KeyPress {
  key: string
  /** ⌘ on macOS, Ctrl elsewhere. */
  mod: boolean
  shift: boolean
  alt: boolean
}

export type KeyCommand = { move: number } | { action: PanelAction } | 'close' | null

/** What a key does in the panel. Keys typed into the search box (letters, arrows left and right) are not handled. */
export function keyCommand(k: KeyPress): KeyCommand {
  if (k.key === 'Escape') return 'close'
  if (k.alt) return null
  if (!k.mod && !k.shift) {
    if (k.key === 'ArrowDown') return { move: 1 }
    if (k.key === 'ArrowUp') return { move: -1 }
    if (k.key === 'PageDown') return { move: 8 }
    if (k.key === 'PageUp') return { move: -8 }
    if (k.key === 'Enter') return { action: 'autotype' }
    return null
  }
  if (!k.mod) return null
  const key = k.key.length === 1 ? k.key.toLowerCase() : k.key
  for (const action of PANEL_ACTIONS) {
    const parts = ACTION_KEYS[action].split('+')
    const wanted = parts[parts.length - 1]
    const shift = parts.includes('Shift')
    if (!parts.includes('CmdOrCtrl') || shift !== k.shift) continue
    if (wanted === 'Enter' ? key === 'Enter' : key === wanted.toLowerCase()) return { action }
  }
  return null
}

/** A shortcut shown as the system writes it: ⌘⇧C on macOS, Ctrl+Shift+C elsewhere. */
export function shortcutLabel(accelerator: string, mac: boolean): string {
  const parts = accelerator.split('+')
  const names: Record<string, [string, string]> = {
    CmdOrCtrl: ['⌘', 'Ctrl'],
    Command: ['⌘', 'Win'],
    Cmd: ['⌘', 'Win'],
    Control: ['⌃', 'Ctrl'],
    Ctrl: ['⌃', 'Ctrl'],
    Alt: ['⌥', 'Alt'],
    Option: ['⌥', 'Alt'],
    Shift: ['⇧', 'Shift'],
    Super: ['⌘', 'Win'],
    Enter: ['↩', 'Enter'],
    Return: ['↩', 'Enter'],
    Space: ['Space', 'Space'],
    Escape: ['Esc', 'Esc']
  }
  const shown = parts.map((p) => names[p]?.[mac ? 0 : 1] ?? p.toUpperCase())
  if (!mac) return shown.join('+')
  // macOS order: ⌃⌥⇧⌘, then the key.
  const order = ['⌃', '⌥', '⇧', '⌘']
  const mods = shown.slice(0, -1).sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return [...mods, shown[shown.length - 1]].join('')
}

// ---------------------------------------------------------------- global shortcut

/** The shortcut that opens the panel, until the user picks another. None is known to be taken. */
export const defaultPanelShortcut = (platform: string): string => (platform === 'darwin' ? 'Command+Alt+K' : 'Control+Alt+K')

const MODIFIERS = ['Command', 'Control', 'Alt', 'Shift', 'Super'] as const
const KEY = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Enter|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|[`\-=[\]\\;',./])$/

/**
 * Cleans a shortcut read from disk or sent by the window: an Electron accelerator with at least
 * one modifier other than Shift, or '' for none.
 */
export function sanitizeShortcut(v: unknown): string | null {
  if (v === '') return ''
  if (typeof v !== 'string' || v.length > 64) return null
  const parts = v.split('+')
  const key = parts.pop() ?? ''
  if (!KEY.test(key) || new Set(parts).size !== parts.length) return null
  if (!parts.every((p) => (MODIFIERS as readonly string[]).includes(p))) return null
  if (!parts.some((p) => p !== 'Shift')) return null
  const sorted = [...parts].sort((a, b) => MODIFIERS.indexOf(a as (typeof MODIFIERS)[number]) - MODIFIERS.indexOf(b as (typeof MODIFIERS)[number]))
  return [...sorted, key].join('+')
}

/** Shortcuts the systems keep for themselves, or that common applications take. */
const RESERVED = new Set(['Command+Space', 'Alt+Command+Space', 'Control+Space', 'Alt+Space', 'Alt+Super+Space', 'Super+Space', 'Command+Tab', 'Alt+Tab', 'Control+Alt+Delete', 'Command+Q', 'Alt+F4', 'Super+L'])

export const isReservedShortcut = (accelerator: string): boolean => RESERVED.has(accelerator)

/** A key pressed in the shortcut field, as an accelerator: null while only modifiers are down. */
export function acceleratorOf(e: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }, mac: boolean): string | null {
  const key = keyName(e.code)
  if (!key) return null
  const parts: string[] = []
  if (e.metaKey) parts.push(mac ? 'Command' : 'Super')
  if (e.ctrlKey) parts.push('Control')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  return sanitizeShortcut([...parts, key].join('+'))
}

/** The key's name from its place on the keyboard, so that ⌥ or Shift do not change it. */
function keyName(code: string): string | null {
  let m: RegExpExecArray | null
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1]
  if ((m = /^Digit([0-9])$/.exec(code))) return m[1]
  if ((m = /^(F[0-9]{1,2})$/.exec(code))) return m[1]
  const named: Record<string, string> = {
    Space: 'Space',
    Enter: 'Enter',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Insert: 'Insert',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Backquote: '`',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/'
  }
  return named[code] ?? null
}

/** What the window hears about the shortcut. */
export type ShortcutStatus = 'ok' | 'off' | 'taken' | 'unsupported'

/** Started with this argument, KeeStore shows the panel: a system shortcut can run it where Electron can't register one. */
export const PANEL_ARG = '--search-panel'
