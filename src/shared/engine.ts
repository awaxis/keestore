/**
 * The messages between a window and the vault engine (CR-057). The engine holds the unlocked
 * databases in a hidden, sandboxed page with no network; a window gets only what it shows.
 *
 * Types only: the engine checks every request on arrival (src/renderer/src/engine/check.ts).
 */

// ---------------------------------------------------------------- requests

export type EngineRequest =
  /** Unlocks a database from its encrypted bytes. `name`: what to call it (its file name). */
  | { action: 'open'; data: ArrayBuffer; password: string; keyFile: ArrayBuffer | null; name: string }
  | { action: 'lock'; doc: string }
  | { action: 'lockAll' }
  | { action: 'docs' }
  | { action: 'groups'; doc: string }
  /** The database's custom icons. */
  | { action: 'icons'; doc: string }
  /**
   * An empty query: the entries directly in `group`. Otherwise the results of a search, limited to
   * `group` when the options say so. `options`: the engine keeps the well-formed ones and fills in the rest.
   */
  | { action: 'entries'; doc: string; group: string | null; query: string; options: Record<string, unknown> }
  /**
   * These entries, in this order: the list kept after tags changed (CR-053). Deleted ones leave it,
   * unless `group` (the group shown) is the recycle bin or inside it.
   */
  | { action: 'rows'; doc: string; ids: string[]; group: string | null }
  /** How many entries have expired: outside the recycle bin and groups left out of searches. */
  | { action: 'expired'; doc: string }
  /** The sidebar's searches and tags. `counts`: also count the predefined searches (when they are shown). */
  | { action: 'sidebar'; doc: string; counts: boolean }
  | { action: 'entry'; doc: string; entry: string }
  /** The value of one hidden field, on an explicit action of the user (eye button, edit). */
  | { action: 'reveal'; doc: string; entry: string; field: string }

export type EngineAction = EngineRequest['action']

export interface EngineEnvelope {
  id: number
  request: EngineRequest
}

// ---------------------------------------------------------------- replies

export type EngineErrorCode = 'bad-request' | 'wrong-key' | 'not-keepass' | 'unknown-doc' | 'unknown-item' | 'failed'

export type EngineReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: EngineErrorCode }

export interface DocInfo {
  doc: string
  name: string
  /** The database's own name, from its settings. */
  title: string
}

/** The top pane of the sidebar (CR-057 part 2). */
export interface SidebarView {
  /** Entries matching each predefined search ('is:expired', 'has:totp', ...), or null when not asked. */
  counts: Record<string, number> | null
  /** The searches pinned in the database. `options`: normalized search options. */
  pinned: { query: string; name?: string; options: Record<string, unknown> }[]
  /** Every tag outside the recycle bin, with its number of entries, sorted. */
  tags: { tag: string; count: number }[]
}

export interface GroupView {
  id: string
  parent: string | null
  name: string
  icon: number
  customIcon: string | null
  /** Entries directly in it. */
  entries: number
  recycleBin: boolean
  /** The recycle bin or a group inside it. */
  inRecycleBin: boolean
  expired: boolean
  expanded: boolean
}

export interface CustomIconView {
  id: string
  data: ArrayBuffer
}

export interface EntryRow {
  id: string
  group: string
  groupPath: string
  title: string
  userName: string
  url: string
  tags: string[]
  icon: number
  customIcon: string | null
  fgColor: string | null
  bgColor: string | null
  created: number
  modified: number
  expires: number | null
  expired: boolean
  hasPassword: boolean
  attachments: number
  hasTotp: boolean
  hasPasskey: boolean
}

/** A field of an entry. A hidden one carries no value: ask for it with `reveal`. */
export type FieldView = { key: string; hidden: false; value: string } | { key: string; hidden: true }

export interface EntryView extends EntryRow {
  /** Every field but Title, UserName, URL and the password: custom fields, Notes, additional URLs. */
  fields: FieldView[]
  /** The password, always hidden. Present when the entry has one. */
  password: FieldView | null
  attachmentList: { name: string; size: number }[]
  history: number
}
