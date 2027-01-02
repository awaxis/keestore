/**
 * The messages between a window and the vault engine (CR-057). The engine holds the unlocked
 * databases in a hidden, sandboxed page with no network; a window gets only what it shows.
 *
 * Types only: the engine checks every request on arrival (src/renderer/src/engine/check.ts).
 */

import type { ShareExclude, ShareRecord, ShareStatus } from './share'
import type { BrowserReply, BrowserRequest, ContextMenuItem, GeneratorPreset } from './api'
import type { TypeStep } from './autotype'
import type { LanguageSetting } from './i18n'

// ---------------------------------------------------------------- SSH keys (KeeAgent settings)

export interface SshSettings {
  /** The entry's key is for the agent. */
  use: boolean
  addAtOpen: boolean
  removeAtClose: boolean
  confirm: boolean
  useLifetime: boolean
  lifetime: number
  /** 'file': a key file on disk, which KeeStore doesn't read. */
  location: 'attachment' | 'file'
  attachment: string
  /** The key may only be used towards some hosts. KeeStore can't ask for that: it doesn't add such a key. */
  destinations: boolean
}

// ---------------------------------------------------------------- drafts

// Database settings (part 2, area 9), as the settings dialog edits them.
export type CipherName = 'aes' | 'chacha20'
export type KdfName = 'argon2id' | 'argon2d' | 'aes'

export interface DatabaseSettings {
  name: string
  description: string
  defaultUser: string
  cipher: CipherName
  kdf: KdfName
  argonMemoryMiB: number
  argonIterations: number
  argonParallelism: number
  aesRounds: number
  recycleBinEnabled: boolean
  /** Group used as the recycle bin; null = KeeStore creates one when needed. */
  recycleBinGroup: string | null
  /** Group of the templates; null = none. */
  templatesGroup: string | null
  /** -1 = unlimited */
  historyMaxItems: number
  /** -1 = unlimited */
  historyMaxSizeMiB: number
}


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

/** An entry's Browser Integration options, and the sites its database allows or denies (CR-070). */
export interface BrowserOptions {
  hide: boolean
  skipAutoSubmit: boolean
  /** 'any': for forms and the browser's sign-in dialog; 'only': the dialog only; 'never': forms only. */
  httpAuth: 'any' | 'only' | 'never'
  allow: string[]
  deny: string[]
}

/** A site an entry is allowed or denied for, and where that is kept. `id`: its name in the settings file. */
export interface BrowserSite {
  host: string
  allowed: boolean
  where: 'computer' | 'entry'
  id?: string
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
  /** Its browser options (CR-070); left as they are when absent. */
  browser?: BrowserOptions
  /** What it keeps out of shares (CR-077); left as it is when absent. */
  shareExclude?: ShareExclude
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
  /** CR-080: the field names it keeps out of shares (none from older windows: unchanged). */
  shareExclude?: string[]
}

// ---------------------------------------------------------------- imports (CR-063)

export type CsvEncoding = 'auto' | 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252' | 'iso-8859-15' | 'macintosh'

/** How a CSV file is read. '' or null or 'auto': found from the file. */
export interface CsvOptions {
  encoding: CsvEncoding
  /** One character; '' to find it. */
  separator: string
  qualifier: '"' | "'"
  /** A qualifier inside a value: doubled, or after a backslash. */
  escape: 'double' | 'backslash'
  /** The first record names the columns; null to find out. */
  header: boolean | null
  trim: boolean
  skipEmpty: boolean
  dateOrder: 'auto' | 'dmy' | 'mdy' | 'ymd'
  groupSeparator: '/' | '\\' | '.'
}

/** What a column can fill. `email`: the user name when there is none, else a field "Email". `fields`: "name: value" lines. */
export type ImportField = 'title' | 'username' | 'email' | 'password' | 'url' | 'notes' | 'group' | 'tags' | 'totp' | 'created' | 'modified' | 'expires' | 'icon' | 'fields'

export type ColumnTarget = { kind: 'ignore' } | { kind: 'field'; field: ImportField } | { kind: 'custom'; name: string; protected: boolean }

/** What a file to import is (CR-063, CR-064). Browser exports are CSV files. */
export type ImportKind = 'csv' | '1pux' | 'opvault' | 'bitwarden' | 'proton' | 'keepass-xml' | 'kdb' | 'kdbx'

/** What an export writes (CR-066): CSV, or a KeePass XML file. */
export type ExportFormat = 'csv' | 'xml2' | 'xml1'
/** The columns of a CSV export: KeePass 2.x / KeePassXC, KeePass 1.x, or a browser's. */
export type CsvStyle = 'keepass' | 'keepass1' | 'browser'

export interface ExportOptions {
  format: ExportFormat
  /** The whole database, a group with its subgroups, or entries. */
  scope: { kind: 'database' } | { kind: 'group'; group: string } | { kind: 'entries'; entries: string[] }
  /** The Recycle Bin and what is in it. */
  recycleBin: boolean
  /** KeePass-style CSV only: more columns. */
  csv: { style: CsvStyle; customFields: boolean; tags: boolean; expiry: boolean; urls: boolean } | null
}

/** What an export would hold, before it is made. */
export interface ExportCount {
  entries: number
  groups: number
}

/** What an export did (CR-066). `kept`: the entry made for the ZIP's password. */
export interface ExportDone {
  path: string
  entries: number
  encrypted: boolean
  kept: string | null
}

/** A share database made (CR-072): its bytes, the link key it is encrypted with, what it holds. */
export interface ShareBuilt {
  data: ArrayBuffer
  key: ArrayBuffer
  entries: number
  title: string
}

/** A file loaded for import, held by the engine under `token` until imported or dropped. */
export interface ImportLoaded {
  token: string
  kind: ImportKind
  name: string
  size: number
}

/** The biggest .passkey file read (an RSA key in PEM is under 4 KB), and the most files imported at once (CR-067). */
export const PASSKEY_FILE_MAX = 64 * 1024
export const PASSKEY_FILES_MAX = 100

/** Why a .passkey file can't be imported (CR-067). */
export type PasskeyFileProblem = 'not-json' | 'missing' | 'relying-party' | 'credential-id' | 'user-handle' | 'key' | 'too-big' | 'unreadable'

/**
 * .passkey files read for import (CR-067): what the window may show of each, never a key. The engine keeps the
 * usable ones under `token` for the window that asked.
 */
export interface PasskeysLoaded {
  token: string
  files: { name: string; relyingParty: string; username: string; problem: PasskeyFileProblem | null }[]
}

/** Passkeys imported: the entries made or changed, and the group of the new ones. */
export interface PasskeysImported {
  entries: string[]
  group: string | null
  replaced: boolean
}

/** What an app's export holds (CR-064), once read: or why it can't be, yet. */
export interface ImportContents {
  state: 'ready' | 'needs-password' | 'wrong-password' | 'refused'
  /** Why it is refused: encrypted with the Bitwarden account's key, PGP-encrypted, not this kind of file, damaged. */
  refusal: 'account-encrypted' | 'pgp' | 'twofish' | 'not-format' | 'damaged' | null
  entries: number
  groups: number
  /** Items by kind ("Login", "Secure Note"…), most first. */
  kinds: { kind: string; n: number }[]
  /** Items left out: archived, or in the trash. */
  left: { archived: number; deleted: number }
  /** What couldn't come along. */
  lost: { attachments: number; passkeys: number }
}

/** What the import dialog shows of a CSV file. Columns holding secrets (as mapped) come as dots. */
export interface CsvPreview {
  /** The options as used: what was to be found is filled in. */
  options: CsvOptions
  headers: string[] | null
  rows: string[][]
  /** Records in the file, the header left out. */
  total: number
  width: number
  /** A known export recognised from its header, or null. */
  format: string | null
  /** The mapping asked for, or the one suggested. */
  mapping: ColumnTarget[]
}

/** After an import: where it went and what came in. */
export interface ImportSummary {
  /** The group made for it. */
  group: string
  entries: number
  groups: number
  /** Rows left out, numbered from 1 after the header, with why. */
  skipped: { row: number; reason: 'empty' }[]
  /** Entries like one already in the database (title, user name, URL and password). */
  duplicates: number
  /** The file read holds the passwords in clear: the user is told to delete it. */
  inClear: boolean
}

// ---------------------------------------------------------------- requests

export type EngineRequest =
  /** Unlocks a database from its encrypted bytes. `name`: what to call it (its file name). */
  /**
   * Unlocks a database file's bytes as `doc` (the window's name for it): with a password and key file, or with `key`,
   * a master key kept for a fingerprint. `tree`: the groups shown open, and those known, when it was locked.
   * `keep`: the answer brings the master key, to keep for a fingerprint.
   */
  | {
      action: 'open'
      doc: string
      data: ArrayBuffer
      password: string | null
      keyFile: ArrayBuffer | null
      key: ArrayBuffer | null
      name: string
      tree: { expanded: string[]; known: string[] } | null
      keep: boolean
    }
  /** Forgets a database (locked or closed), its undo steps and its new items. Answers the groups it had. */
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
  /**
   * The Overview page (CR-096). `used`: the IDs of the entries used on this computer, last used first; those of other
   * databases, deleted or in the recycle bin are left out.
   */
  | { action: 'overview'; doc: string; used: string[] }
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
  | {
      action: 'newEntry'
      doc: string
      group: string | null
      template: string | null
      password: string | null
      /** The group's icon instead of the key (CR-060), for a new entry not from a template. */
      groupIcon: boolean
    }
  /** A new group for `parent`, as `newEntry`: applied with `commitGroup`. */
  | { action: 'newGroup'; doc: string; parent: string | null }
  /** Gives up a new item that was never applied. */
  | { action: 'discard'; doc: string; id: string }
  /** Files attached to an entry at once, as one step to undo (CR-051). */
  | { action: 'attach'; doc: string; entry: string; files: { name: string; data: ArrayBuffer }[] }
  // Changes: each is one step to undo, unless said otherwise.
  /** Deletes entries or groups: to the recycle bin, or for good from inside it. Answers the group shown after. */
  | { action: 'delete'; doc: string; kind: 'entry' | 'group'; ids: string[] }
  /** Empties the recycle bin, for good (not undone). Answers how many items went. */
  | { action: 'emptyBin'; doc: string }
  /** Moves entries into a group, or groups before, after or into one (CR-038). Answers whether anything moved. */
  | { action: 'move'; doc: string; kind: 'entry' | 'group'; ids: string[]; target: string; place: 'before' | 'after' | 'into' }
  /** Moves a group one place up (-1) or down (1) among its siblings. */
  | { action: 'moveGroupBy'; doc: string; group: string; delta: -1 | 1 }
  /** Adds and removes tags on entries outside the recycle bin, as one step (CR-053). Answers how many changed. */
  | { action: 'retag'; doc: string; ids: string[]; add: string[]; remove: string[] }
  /** The sites an entry is allowed or denied for, on this computer (`decisions`, the settings') and in the entry (CR-070). */
  | { action: 'browserSites'; doc: string; entry: string; decisions: Record<string, boolean> }
  /** Takes a site out of the entry's allowed and denied ones, as an edit. Answers whether it was there. */
  | { action: 'browserRevoke'; doc: string; entry: string; host: string }
  /** The entries outside the recycle bin that have a tag. */
  | { action: 'tagged'; doc: string; tag: string }
  /** Pins a search, or unpins it if pinned (not undone). Answers whether it is pinned now. */
  | { action: 'pin'; doc: string; query: string; options: Record<string, unknown> }
  /** Names a pinned search; '' shows its query again (CR-053, not undone). */
  | { action: 'namePin'; doc: string; query: string; name: string }
  /** Copies entries or a group inside KeeStore: the vault keeps a copy, never the system clipboard. Answers how many. */
  | { action: 'copyItems'; doc: string; kind: 'entry' | 'group'; ids: string[] }
  /** Pastes what was copied into a group (the root if it is in the recycle bin). */
  | { action: 'paste'; doc: string; group: string | null }
  /** How many items were copied (copyItems), from any window's database: 0 when none, or their database is gone. */
  | { action: 'copied' }
  /** Duplicates an entry or a group. Answers the copy's id, or null (the root and the recycle bin aren't copied). */
  | { action: 'duplicate'; doc: string; kind: 'entry' | 'group'; id: string }
  /** Adds a custom icon (not undone). `reuse`: the icon that is this very image, if there is one. Answers its id. */
  | { action: 'addIcon'; doc: string; data: ArrayBuffer; name: string; reuse: boolean }
  /** Removes a custom icon; the items using it go back to their standard icon (not undone). */
  | { action: 'deleteIcon'; doc: string; id: string }
  /** The suggested icons (CR-091), of no database: saving a draft with one copies it. */
  | { action: 'suggestedIcons' }
  /** An icon of an installed set, just chosen for a draft (CR-093): saving the draft copies it into the database. */
  | { action: 'offerIcon'; icon: CustomIconView }
  /** A suggested icon, or one offered since the engine started; null for any other. */
  | { action: 'offeredIcon'; id: string }
  /** How many entries and groups use a custom icon. */
  | { action: 'iconUsage'; doc: string; id: string }
  | { action: 'restoreVersion'; doc: string; entry: string; index: number }
  | { action: 'deleteVersion'; doc: string; entry: string; index: number }
  /** Makes a template of an entry (`keep`: of a copy of it). Answers the template's id and group, or null. */
  | { action: 'makeTemplate'; doc: string; entry: string; keep: boolean }
  /** Undoes the last change, or redoes the last undone one (CR-048). */
  | { action: 'undo'; doc: string; redo: boolean }
  /** What Undo and Redo would do, for the Edit menu. */
  | { action: 'undoLabels'; doc: string }
  /** Whether deleting these items removes them for good, rather than moving them to the recycle bin. */
  | { action: 'deletesPermanently'; doc: string; kind: 'entry' | 'group'; ids: string[] }
  /** Menus and the dialogs they open (part 2, area 7): what they show and which items they enable. */
  | { action: 'itemsInfo'; doc: string; kind: 'entry' | 'group'; ids: string[] }
  /** The entries a field reference can be made to, those of the recycle bin and `except` left out (CR-068). */
  | { action: 'refSources'; doc: string; except: string }
  /**
   * A reference to `field` of an entry, which `by` identifies (null: its UUID). Never by its password, nor by another
   * protected text: the reference would hold it, readable.
   */
  | { action: 'refMake'; doc: string; entry: string; field: RefField; by: RefKey | null }
  /** What a text being typed in a field reads once its references are resolved. */
  | { action: 'refPreview'; doc: string; entry: string; field: string; text: string }
  /** How many other entries have a field that refers to these items (CR-068): asked before deleting them. */
  | { action: 'referrers'; doc: string; kind: 'entry' | 'group'; ids: string[] }
  /** The language of what the vault words itself: undo labels, search errors, default names. */
  | { action: 'language'; setting: LanguageSetting; systemLocale: string }
  /** The groups holding an item, from its own group up to the root (string[]). */
  | { action: 'ancestors'; doc: string; kind: 'entry' | 'group'; id: string }
  | { action: 'entryMenu'; doc: string; ids: string[]; tag: string | null }
  /** What the toolbar's Copy menu offers for an entry (CR-089). */
  | { action: 'copyMenu'; doc: string; entry: string }
  | { action: 'groupMenu'; doc: string; id: string }
  | { action: 'templateMenu'; doc: string; group: string | null }
  | { action: 'binContents'; doc: string }
  /** Files (part 2, area 8): a new database, or a group exported into one, held as `doc` / `into` until written. */
  /** `presets`: the password generator's presets to start with (CR-090), null for none. */
  | { action: 'create'; doc: string; name: string; password: string; keyFile: ArrayBuffer | null; keep: boolean; presets: { start: string; presets: GeneratorPreset[] } | null }
  | { action: 'exportGroup'; doc: string; group: string; into: string; password: string; keyFile: ArrayBuffer | null; keep: boolean }
  /** The database encrypted, to write; `expanded`: the groups shown open, stored in it. */
  | { action: 'save'; doc: string; expanded: string[] }
  /**
   * A copy of the database, encrypted to write elsewhere with the same master key: as KDBX 4 with Argon2, whatever the
   * database uses, which stays as it is (CR-100).
   */
  | { action: 'strongCopy'; doc: string; expanded: string[] }
  /** The bytes from `save` (or `create`) are written. */
  | { action: 'saved'; doc: string }
  /** Merges the file's bytes, changed elsewhere, into the database. */
  | { action: 'merge'; doc: string; data: ArrayBuffer; expanded: string[] }
  /**
   * Takes a later version in place of the database, which has no changes of its own (CR-100): what a restored version
   * doesn't have goes, where a merge would bring it back. Refused ('changed') when it was edited meanwhile.
   */
  | { action: 'follow'; doc: string; data: ArrayBuffer; expanded: string[] }
  /** Drops the undo steps (the browser changed the database). Says whether there were any. */
  | { action: 'dropUndo'; doc: string }
  /** The master key, to keep for a fingerprint (turned on while the database is open). */
  /** Main process only: the key Touch ID keeps sealed. */
  | { action: 'masterKey'; doc: string }
  /** Main process only: a new random key file (KeePass XML version 2), for the main process to save. */
  | { action: 'newKeyFile' }
  /** Main process only (CR-059): a database's tab moves to another window, which may ask for it from now on. */
  | { action: 'transfer'; doc: string; to: string }
  /** Main process only (CR-059): the window a database belongs to, null if none. */
  | { action: 'ownerOf'; doc: string }
  /**
   * Main process only: a field's value to copy, and whether it is a secret (cleared from the clipboard later).
   * `viaSecret`: the value is a secret that a field reference brings (CR-068).
   */
  | { action: 'forClipboard'; doc: string; entry: string; field: string; version: number | null }
  /** Database settings (part 2, area 9): what the dialog shows, and its changes applied at once. */
  | { action: 'settings'; doc: string }
  | {
      action: 'applySettings'
      doc: string
      settings: DatabaseSettings
      /** To KDBX 4 first. */
      upgrade: boolean
      /** Browser connections to remove. */
      disconnect: string[]
      /** Browser connections of other unlocked databases to add to this one (`SettingsView.available`). */
      connect: string[]
      /** A new master key: a password ('' for none) and key file, 'keep' for the one it has, null for none. */
      key: { password: string; keyFile: ArrayBuffer | null | 'keep' } | null
    }
  /** The password generator's presets kept in the database, null if it has none yet. */
  | { action: 'presets'; doc: string }
  | { action: 'setPresets'; doc: string; start: string; presets: GeneratorPreset[] }
  /**
   * The bridges (part 2, area 10): the search panel, auto-type and the SSH agent. They get what they need to
   * do their part, never a whole entry. `docs`: the unlocked databases to look in, active first, with their file names.
   */
  | { action: 'panelChips'; docs: string[]; hidePredefined: boolean; hidden: string[] }
  | { action: 'panelSearch'; docs: { doc: string; name: string }[]; query: string; options: Record<string, unknown>; window: string | null; byTitle: boolean }
  | { action: 'panelTotp'; doc: string; entry: string }
  /** What to type for an entry: its sequence, `sequence` instead, or the one of the association matching `window`. */
  | { action: 'autoType'; doc: string; entry: string; sequence: string | null; window: string | null }
  /** The key an entry gives the SSH agent; `sshAutoKeys`: those to give when the database is unlocked. */
  | { action: 'sshKey'; doc: string; entry: string }
  | { action: 'sshAutoKeys'; doc: string }
  /**
   * A request of the KeePassXC-Browser extension, as the main process decrypted it. The vault answers it, or asks a
   * question first (`BrowserStep`): `browserAnswer` gives the user's answer and goes on. `decisions`: the access
   * answers remembered on this computer.
   */
  | {
      action: 'browser'
      request: BrowserRequest
      docs: { doc: string; name: string; readOnly: boolean }[]
      decisions: Record<string, boolean>
      /** Settings → Return expired logins (CR-060). */
      expired: boolean
      /** Settings → Allow access to logins without asking (CR-069). */
      autoAllow: boolean
    }
  | { action: 'browserAnswer'; token: string; answer: unknown }
  /**
   * Main process only (CR-063): a file chosen for import, read by main; the engine keeps it for the window it names.
   * `files`: one file, or those of a 1Password vault folder (.opvault).
   */
  | { action: 'importLoad'; kind: ImportKind; name: string; files: { name: string; data: ArrayBuffer }[] }
  /** The file read as CSV with these options; `mapping`: null for the suggested one. */
  | { action: 'importPreview'; token: string; options: CsvOptions; mapping: ColumnTarget[] | null }
  /**
   * An app's export read (CR-064), with its password if it has one; a KeePass database (CR-065) with its master
   * password and/or key file (added by the main process). The engine keeps what it read for `importRun`.
   */
  | { action: 'importRead'; token: string; password: string | null; keyFile: ArrayBuffer | null }
  /**
   * Imports the file into a new group of `doc`, under `group` (the root if null), as one step to undo. `csv`: how a
   * CSV file is read; null for an app's export, read before.
   */
  | { action: 'importRun'; token: string; doc: string; group: string | null; csv: { options: CsvOptions; mapping: ColumnTarget[] } | null }
  /** Forgets a loaded file. */
  | { action: 'importDrop'; token: string }
  /** What an export would hold (CR-066): counts only. */
  | { action: 'exportCount'; doc: string; options: ExportOptions }
  /** Main process only: the export's file, in clear. */
  | { action: 'exportData'; doc: string; options: ExportOptions }
  /** Main process only: whether these credentials (or this Touch ID key) open the database, before a clear export. */
  | { action: 'checkKey'; doc: string; password: string | null; keyFile: ArrayBuffer | null; key: ArrayBuffer | null }
  /** Main process only: an entry keeping an encrypted export's password, as one step to undo. Answers its id. */
  | { action: 'exportKept'; doc: string; file: string; path: string; password: string }
  /**
   * Main process only (CR-067): .passkey files chosen or dropped, read by main (`data` null: unreadable or too big).
   * The engine checks them and keeps the usable ones for the window it names.
   */
  | { action: 'passkeysLoad'; files: { name: string; data: ArrayBuffer | null; problem: 'too-big' | 'unreadable' | null }[] }
  /**
   * Imports loaded passkeys as one step to undo: onto `entry` (one passkey, replacing the entry's own if it has
   * one), or as new entries in `group` (the root if null or in the recycle bin).
   */
  | { action: 'passkeysRun'; token: string; doc: string; entry: string | null; group: string | null }
  /** Forgets loaded passkeys. */
  | { action: 'passkeysDrop'; token: string }
  /** Main process only: an entry's passkey as a .passkey file, private key included, and the file's suggested name. */
  | { action: 'passkeyFile'; doc: string; entry: string }
  /**
   * Main process only (CR-072): a share of these entries, or of one group, as a new database encrypted with a new
   * random link key (as a key file) and the share password ('' for none). Answers `ShareBuilt`.
   */
  | { action: 'shareBuild'; doc: string; kind: 'entry' | 'group'; ids: string[]; attachments: boolean; password: string; exclude: ShareExclude | null }
  /** The fields of what is to be shared that take their value from entries outside it (CR-068). */
  | { action: 'shareRefs'; doc: string; kind: 'entry' | 'group'; ids: string[]; exclude: ShareExclude | null }
  /** Main process only: records a share made, so it can be revoked later (not undone). */
  | { action: 'shareRecord'; doc: string; record: ShareRecord }
  /** Main process only: a share's record, owner token included, or null. */
  | { action: 'shareToken'; doc: string; id: string }
  /** Main process only: forgets a revoked share (not undone). Answers whether it was recorded. */
  | { action: 'shareForget'; doc: string; id: string }
  /** Main process only (CR-076): the live shares of a database to ask the service about: ids, services, titles. */
  | { action: 'shareIds'; doc: string }
  /** Main process only (CR-076): what the service said of shares this session; gone ones are then treated as expired. */
  | { action: 'shareStatus'; statuses: ShareStatus[] }
  /** The live shares holding an entry or a group (ShareListed[]), without their owner tokens. */
  | { action: 'shares'; doc: string; kind: 'entry' | 'group'; id: string }
  /** The newest live link holding an entry or a group, its own or a shared group's (Copy Share Link), or null. */
  | { action: 'shareLink'; doc: string; kind: 'entry' | 'group'; id: string }

export type EngineAction = EngineRequest['action']

/**
 * Who sent a request (CR-057 part 3): a window, or the main process. A window never gets a secret it doesn't show:
 * no master key, no key file, no SSH key, no auto-type steps. The main process asks for those itself.
 */
export type EngineRole = 'window' | 'main'

/** Actions only the main process may ask for. */
export const MAIN_ONLY: ReadonlySet<EngineAction> = new Set<EngineAction>(['masterKey', 'newKeyFile', 'autoType', 'forClipboard', 'browser', 'browserAnswer', 'transfer', 'ownerOf', 'importLoad', 'exportData', 'checkKey', 'exportKept', 'passkeysLoad', 'passkeyFile', 'shareBuild', 'shareRecord', 'shareToken', 'shareForget', 'shareIds', 'shareStatus'])

export interface EngineEnvelope {
  id: number
  request: EngineRequest
  /**
   * Main process only (CR-059): the window it asks for. A database it opens or creates belongs to that window, and
   * the databases it names must be that window's.
   */
  as?: string
}

// ---------------------------------------------------------------- replies

export type EngineErrorCode = 'bad-request' | 'wrong-key' | 'not-keepass' | 'other-key' | 'unknown-doc' | 'unknown-item' | 'changed' | 'failed'

/** `detail`: for 'failed', what went wrong (never a value from a database). */
export type EngineReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: EngineErrorCode; detail?: string }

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

/** What the Overview page warns of: each one is a search, which a click runs. */
export const ATTENTION = ['is:expired', 'is:expiring', 'is:weak', 'has:expired-share'] as const
export type Attention = (typeof ATTENTION)[number]

/** How many entries the Overview page shows. */
export const OVERVIEW_ENTRIES = 12

export interface OverviewView {
  /** The database's own name and description, '' without one. */
  name: string
  description: string
  /** Used last first, at most OVERVIEW_ENTRIES. */
  used: EntryRow[]
  /** Changed last first: others, to fill the page. */
  changed: EntryRow[]
  attention: Record<Attention, number>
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
  /** Shared by a live link (CR-072): the group itself was shared. */
  shared: boolean
}

export interface CustomIconView {
  id: string
  /** Its name in the database, '' for none. */
  name: string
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
  /** In a live share (CR-072), on its own or in a shared group: what has:share finds. */
  shared: boolean
}

/** The fields a reference can be made to (CR-068). */
export type RefField = 'Title' | 'UserName' | 'Password' | 'URL' | 'Notes'
/** Those that can identify its entry. */
export type RefKey = Exclude<RefField, 'Password'>

/** A text of an item. A hidden one (a secret) comes without its value: ask for it with `reveal`. */
export interface TextView {
  /** '' when hidden. */
  value: string
  hidden: boolean
  /** Whether there is a value at all, hidden or not. */
  filled: boolean
  /** The value comes from another entry (CR-068), or its field reference can't be resolved: shown as it is written. */
  ref?: { id: string; title: string } | 'unresolved'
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
  /** The UUID, as shown. */
  uuid: string
  /** In the recycle bin, where no reference finds it (CR-068). */
  inRecycleBin: boolean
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
  /** What it keeps out of shares (CR-077), by name. */
  shareExclude: ShareExclude
  /** CR-080: what the groups above keep out (nearest group first), which it can't take back. */
  shareInherited: ShareInherited[]
  /** Its earlier versions, oldest first. Empty for a version. */
  history: VersionView[]
  /** Its browser options and the sites its database allows or denies (CR-070). */
  browser: BrowserOptions
  /** The sites of its URLs, as the browser extension names them. */
  browserHosts: string[]
}

/** A new item, and the draft it opens with. */
export interface Added<D> {
  id: string
  /** Where it went. */
  group: string
  draft: D
}

/** What was pasted. */
export interface Pasted {
  kind: 'entry' | 'group'
  ids: string[]
  /** Where it went. */
  group: string
}

/** After an undo or a redo: whether there was one, and what to show (its group's ancestors are opened). */
export interface Undone {
  done: boolean
  shown: { kind: 'entry' | 'group'; id: string; group: string; ancestors: string[] } | null
}

/** An entry a reference can be made to, as the Insert Field Reference dialog lists it (CR-068). Never a secret. */
export interface RefSource {
  id: string
  groupPath: string
  title: string
  userName: string
  url: string
  /** The start of its notes, on one line. */
  notes: string
}

/** A reference as it would be inserted. */
export interface MadeRef {
  /** '' when it can't be made. */
  text: string
  /** `several`: other entries hold the same text; `empty`, `unusable`: the text can't identify the entry; `secret`: it is protected. */
  problem: 'several' | 'empty' | 'unusable' | 'secret' | null
}

/** A field of a share that refers to an entry outside it, or can't be sent as it is (CR-068). Never its value. */
export interface ShareRefView {
  title: string
  field: string
  /** `sent`: with its value; `excluded`: left empty, `source` keeps it out of shares; `unresolved`: as it is written. */
  state: 'sent' | 'excluded' | 'unresolved'
  /** The entry it comes from; '' when unresolved. */
  source: string
}

/** An item as a confirmation names it. `permanent`: deleting it is for good (it is in the recycle bin, or there is none). */
export interface ItemInfo {
  id: string
  name: string
  permanent: boolean
}

/** What an entry menu needs: for one entry (`one`) or several. Never a secret: only whether fields are filled. */
export interface EntryMenuFacts {
  /** The entries found among the ids. */
  found: number
  permanent: boolean
  /** The tags the Tags submenu offers (at most 36: the entries' own first), each with whether all of them have it. */
  tags: { tag: string; all: boolean; some: boolean }[]
  /** Some of them have the tag asked about. */
  tagged: boolean
  one: {
    userName: boolean
    password: boolean
    totp: boolean
    url: string
    /** The references to its fields, to copy (CR-068); null in the recycle bin, where none finds it. */
    reference: Record<RefField, string> | null
    autoType: boolean
    /** It has a passkey (CR-067: Export Passkey…). */
    passkey: boolean
    /** A live link holds it (CR-072: Copy Share Link). */
    shared: boolean
    /** It can be made a template; `templates`: the database has a templates group. */
    canBeTemplate: boolean
    templates: boolean
  } | null
}

/** What of an entry can be copied (CR-089): names and yes or no, never a value. */
export interface CopyMenuFacts {
  userName: boolean
  password: boolean
  totp: boolean
  url: boolean
  /** Its custom fields that aren't empty, in the entry's order, but those the app or an extension keeps for itself. */
  fields: string[]
}

export interface GroupMenuFacts {
  root: boolean
  bin: boolean
  inBin: boolean
  children: boolean
  /** Entries and groups in it, for the recycle bin's Empty item. */
  items: number
  permanent: boolean
  /** It can go one place up or down among its siblings. */
  up: boolean
  down: boolean
  /** A live link holds it (CR-072: Copy Share Link). */
  shared: boolean
}

/** The Add from Template submenu (null: no templates group), whether the group given takes new entries, and the templates group's name. */
export interface TemplateMenuView {
  items: ContextMenuItem[] | null
  target: boolean
  group: string | null
}

/** A database unlocked: as `DocInfo`, with the groups to show open, and its master key when asked to keep it. */
export interface Unlocked extends DocInfo {
  /** The root group. */
  root: string
  expanded: string[]
  key: ArrayBuffer | null
}

/** A database made by `create` or `exportGroup`, encrypted, to write. */
export interface Created {
  data: ArrayBuffer
  /** The root group. */
  root: string
  expanded: string[]
  key: ArrayBuffer | null
}

/** After a merge: whether the database has more than the file, whether undo steps went, the groups to show open. */
export interface Merged {
  ahead: boolean
  undoDropped: boolean
  expanded: string[]
}

/** The settings dialog's view of a database. Browser connections without their keys. */
export interface SettingsView {
  settings: DatabaseSettings
  /** "KDBX 4.1". */
  format: string
  kdbx4: boolean
  keyFile: boolean
  /** Every group but the root, as "Parent / Child" paths, with the groups it is in. */
  groups: { id: string; path: string; ancestors: string[] }[]
  connections: { id: string; created: string }[]
  /**
   * Connections of the other unlocked databases that this one lacks, by name and the database they are in: adding
   * one connects this database to that browser without the extension asking again. Never their keys.
   */
  available: { id: string; database: string }[]
}

/** What to type: off when auto-type is off for the entry. */
export type AutoTypeView = { steps: TypeStep[] } | { off: true }

/** An entry's SSH key for the agent: its settings, the key file and passphrase, or why there is none. */
export interface SshKeyView {
  entry: string
  title: string
  settings: SshSettings | null
  problem: 'bad-settings' | 'none' | 'on-disk' | 'missing' | 'no-file' | null
  file: ArrayBuffer | null
  passphrase: string
}

/** A question the browser bridge asks the user, as the window shows it. */
export type BrowserQuestion =
  /** `database`: its name; `taken`: names of its connections already. */
  | { type: 'associate'; database: string; taken: string[]; /** The name proposed. */ suggested?: string }
  | { type: 'access'; site: string; entries: { id: string; title: string; username: string; database?: string; expired?: boolean }[] }
  | { type: 'update-login'; title: string; oldLogin: string; login: string }
  | { type: 'create-group'; path: string }
  | { type: 'generate' }
  | {
      type: 'passkey-register'
      site: string
      username: string
      database?: string
      /** Entries the passkey may be added to; none chosen makes a new entry. */
      entries: { id: string; title: string; username: string; hasPasskey: boolean }[]
    }
  | { type: 'passkey-get'; site: string; entries: { id: string; title: string; username: string; database?: string }[] }

/** What the window does once a browser request is answered. */
export interface BrowserEffects {
  /** Databases changed: saved, their undo steps dropped. */
  changed: string[]
  /** Access answers to remember on this computer. */
  decided: Record<string, boolean> | null
  /** A password the extension saved (no longer only a generated one). */
  saved: string | null
  /** A password generated for the extension, kept until it saves it. */
  generated: string | null
  /** The database the extension asked to lock. */
  lock: string | null
  /** Logins given without asking (CR-069): the user is told. */
  allowed: { site: string; logins: number } | null
  /** The entry the browser was given (CR-096): its login, code or passkey. Not when it has several to choose from. */
  used: string[]
}

/** A browser request's next step: a question for the user, or the reply and what to do. */
export type BrowserStep = { token: string; ask: BrowserQuestion } | { reply: BrowserReply; effects: BrowserEffects }

/** What the recycle bin holds, its own groups and entries at every level. */
export interface BinContents {
  entries: number
  groups: number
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
  /** The recycle bin or a group inside it. */
  inRecycleBin: boolean
  /** Entries directly in it, groups directly in it, entries in it and below. */
  entries: number
  groups: number
  allEntries: number
  /** CR-080: the field names it keeps out of shares, and what the groups above it keep out. */
  shareExclude: string[]
  shareInherited: ShareInherited[]
  /** CR-080: the custom field names of the entries in it and below, to offer as exclusions. */
  fieldsBelow: string[]
}

/** CR-080: a field kept out of shares by a group above, and the nearest group that keeps it out. */
export interface ShareInherited {
  name: string
  group: string
}
