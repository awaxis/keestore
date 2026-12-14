/**
 * The messages between a window and the vault engine (CR-057). The engine holds the unlocked
 * databases in a hidden, sandboxed page with no network; a window gets only what it shows.
 *
 * Types only: the engine checks every request on arrival (src/renderer/src/engine/check.ts).
 */

// ---------------------------------------------------------------- drafts

/** A custom field of an entry, as edited. */
export interface CustomField {
  key: string
  value: string
  protected: boolean
  /** In a draft: an additional URL, edited in General. A field typed in Custom isn't one until the edit is applied. */
  url?: true
  /** In a draft: named by the user. It keeps its place, whatever its name becomes. */
  typed?: true
}

/** A window association of an entry (CR-030): a title pattern, and the sequence to type there. Empty: the entry's. */
export interface WindowAssociation {
  window: string
  sequence: string
}

/** An entry being edited: the window holds it, secrets included, until Done or Cancel. */
export interface EntryDraft {
  icon: number
  /** Id of a custom icon from the database; when set it is shown instead of `icon`. */
  customIcon: string | null
  title: string
  username: string
  password: string
  url: string
  notes: string
  notesMonospace: boolean
  tags: string[]
  expires: boolean
  expiryTime: Date | null
  autoType: boolean
  /** The entry's own sequence. Empty: that of its groups. */
  autoTypeSeq: string
  /** Its window associations (CR-030), as edited: those without a pattern are left out when saved. */
  windows: WindowAssociation[]
  custom: CustomField[]
  attachments: { name: string; data: ArrayBuffer }[]
  /** The entry's text and background colors (CR-031), as stored: `#RRGGBB`, '' for none. */
  fgColor: string
  bgColor: string
  /** The one-time password secret as typed. What can be read of it is already in `custom`. */
  totpText?: string
}

/** A group being edited. */
export interface GroupDraft {
  icon: number
  customIcon: string | null
  name: string
  notes: string
  notesMonospace: boolean
  expires: boolean
  expiryTime: Date | null
  /** null = inherit from parent group */
  enableAutoType: boolean | null
  defaultAutoTypeSeq: string
  enableSearching: boolean | null
}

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
  /** What the inspector shows of an entry. */
  | { action: 'entry'; doc: string; entry: string }
  /** A version from an entry's history: `index` as in `EntryView.history`. */
  | { action: 'version'; doc: string; entry: string; index: number }
  /**
   * The value of one hidden field, on an explicit action of the user (eye button, copy, preview).
   * `version`: of that version in the entry's history, otherwise of the entry itself.
   */
  | { action: 'reveal'; doc: string; entry: string; field: string; version: number | null }
  /** The current code of the entry's one-time password, never its secret. */
  | { action: 'totp'; doc: string; entry: string }
  /** The bytes of an attachment, on an explicit action of the user (preview, open, save). */
  | { action: 'attachment'; doc: string; entry: string; name: string }
  /** What the inspector shows of a group. */
  | { action: 'group'; doc: string; group: string }
  /** The custom field names used in the database, offered while editing. */
  | { action: 'fieldNames'; doc: string }
  /** Starts an edit: the item's values, secrets included (the window holds them until Done or Cancel). */
  | { action: 'edit'; doc: string; kind: 'entry' | 'group'; id: string }
  /** Applies an edit, as one step to undo. Answers whether the item was still there. */
  | { action: 'commitEntry'; doc: string; id: string; draft: EntryDraft }
  | { action: 'commitGroup'; doc: string; id: string; draft: GroupDraft }
  /**
   * A new entry for `group` (the root if null or in the recycle bin), to be edited. It stays apart from the database,
   * held by the vault, until applied with `commitEntry`; `discard` drops it without a trace. `template`: a copy of that
   * template. `password`: a password generated for the browser (CR-050).
   */
  | { action: 'newEntry'; doc: string; group: string | null; template: string | null; password: string | null }
  /** A new group for `parent`, as `newEntry`: applied with `commitGroup`. */
  | { action: 'newGroup'; doc: string; parent: string | null }
  /** Gives up a new item that was never applied. */
  | { action: 'discard'; doc: string; id: string }
  /** Files attached to an entry at once, as one step to undo (CR-051). */
  | { action: 'attach'; doc: string; entry: string; files: { name: string; data: ArrayBuffer }[] }
  /** Whether deleting these items removes them for good, rather than moving them to the recycle bin. */
  | { action: 'deletesPermanently'; doc: string; kind: 'entry' | 'group'; ids: string[] }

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

/** A text of an item. A hidden one (a secret) comes without its value: ask for it with `reveal`. */
export interface TextView {
  /** '' when hidden. */
  value: string
  hidden: boolean
  /** Whether there is a value at all, hidden or not. */
  filled: boolean
}

export interface CustomFieldView extends TextView {
  key: string
  protected: boolean
}

/** A group in a path, with what is shown of it. */
export interface PathItem {
  id: string
  name: string
}

/** What changed in the edit that followed a version (the history list). */
export type ChangedPart = 'title' | 'username' | 'password' | 'url' | 'notes' | 'urls' | 'totp' | 'passkey' | 'autotype' | 'files' | 'colors'

export interface VersionView {
  modified: number
  icon: number
  customIcon: string | null
  changed: ChangedPart[]
}

/** What the inspector shows of an entry (or of one of its versions). Secrets are hidden. */
export interface EntryView {
  id: string
  /** The groups from the root's child down to its group: the root alone for an entry in the root. */
  path: PathItem[]
  /** The UUID as KeePass shows it. */
  uuid: string
  created: number
  modified: number
  icon: number
  customIcon: string | null
  title: TextView
  username: TextView
  password: TextView
  url: TextView
  notes: TextView
  notesMonospace: boolean
  tags: string[]
  expires: number | null
  expired: boolean
  /** `#RRGGBB`, '' for none. */
  fgColor: string
  bgColor: string
  autoType: boolean
  /** Its own sequence: '' for the one of its groups. */
  autoTypeSeq: string
  /** The sequence of its groups. */
  inheritedSequence: string
  windows: { window: string; sequence: string }[]
  /** Every field but the standard ones, in their order. */
  custom: CustomFieldView[]
  /** The custom fields that make up its one-time password. */
  totpFields: string[]
  hasTotp: boolean
  /** What its passkey is for, never its key. */
  passkey: { relyingParty: string; username: string; credentialId: string } | null
  /** Made from a template: the template's own fields are not shown. */
  hidesMeta: boolean
  /** The template's arrangement of the fields. */
  layout: { key: string; label: string; divider: boolean; secret: boolean }[]
  attachments: { name: string; size: number }[]
  /** Its earlier versions, oldest first. Empty for a version. */
  history: VersionView[]
}

/** A new item, and the draft it opens with. */
export interface Added<D> {
  id: string
  /** Where it went. */
  group: string
  draft: D
}

/** The current code of a one-time password. */
export interface TotpView {
  code: string
  period: number
  steam: boolean
}

/** What the inspector shows of a group. */
export interface GroupDetails {
  id: string
  /** The path of its parent group; null for the root. */
  path: PathItem[] | null
  uuid: string
  created: number
  modified: number
  icon: number
  customIcon: string | null
  name: string
  notes: string
  notesMonospace: boolean
  expires: number | null
  expired: boolean
  /** null: as its parent. */
  enableAutoType: boolean | null
  defaultAutoTypeSeq: string
  enableSearching: boolean | null
  recycleBin: boolean
  /** Entries directly in it, groups directly in it, entries in it and below. */
  entries: number
  groups: number
  allEntries: number
}
