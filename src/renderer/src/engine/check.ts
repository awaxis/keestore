/**
 * Checks every request a window sends to the vault engine (CR-057): a known action, the expected
 * fields and nothing else, with bounded sizes. Anything else is refused without being looked at further.
 */
import { LANGUAGES } from '../../../shared/i18n'
import { PASSKEY_FILE_MAX, PASSKEY_FILES_MAX, type EngineAction, type EngineRequest } from '../../../shared/engine'
import { isIconId, isIconPng } from '../../../shared/iconSets'
import { normalizeSearchOptions, type SearchOptions } from '../kdbx/search'

/** A request as the engine uses it: search options normalized. */
export type CheckedRequest =
  | Exclude<EngineRequest, { action: 'entries' | 'pin' | 'panelSearch' }>
  | (Omit<Extract<EngineRequest, { action: 'entries' }>, 'options'> & { options: SearchOptions })
  | (Omit<Extract<EngineRequest, { action: 'pin' }>, 'options'> & { options: SearchOptions })
  | (Omit<Extract<EngineRequest, { action: 'panelSearch' }>, 'options'> & { options: SearchOptions })

/** Limits of what a request may carry. A database bigger than this isn't opened through the engine. */
export const LIMITS = {
  database: 512 * 1024 * 1024,
  keyFile: 16 * 1024 * 1024,
  password: 64 * 1024,
  name: 1024,
  ids: 100_000,
  query: 4096,
  field: 1024,
  /** The value of a field, notes included. */
  value: 16 * 1024 * 1024,
  /** Fields, tags, window associations or attachments of one entry. */
  items: 10_000
} as const

/** Ids are the engine's own document ids, or KeePass UUIDs in base64. */
const ID = /^[A-Za-z0-9+/=_-]{1,64}$/

type Shape = Record<string, (v: unknown) => boolean>

const isId = (v: unknown): boolean => typeof v === 'string' && ID.test(v)
const text = (max: number) => (v: unknown): boolean => typeof v === 'string' && v.length <= max
const bytes = (max: number) => (v: unknown): boolean => v instanceof ArrayBuffer && v.byteLength <= max
const orNull = (test: (v: unknown) => boolean) => (v: unknown): boolean => v === null || test(v)
const idList = (v: unknown): boolean => Array.isArray(v) && v.length <= LIMITS.ids && v.every(isId)
const isIndex = (v: unknown): boolean => Number.isSafeInteger(v) && (v as number) >= 0
const bool = (v: unknown): boolean => typeof v === 'boolean'
const triState = (v: unknown): boolean => v === null || typeof v === 'boolean'
const isIcon = (v: unknown): boolean => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) < 1000
const isDate = (v: unknown): boolean => v instanceof Date && !Number.isNaN(v.getTime())
const list = (test: (v: unknown) => boolean) => (v: unknown): boolean => Array.isArray(v) && v.length <= LIMITS.items && v.every(test)
const value = text(LIMITS.value)
const isTrue = (v: unknown): boolean => v === true

/** An object with exactly these fields, and maybe the optional ones. */
const record =
  (shape: Shape, optional: Shape = {}) =>
  (v: unknown): boolean =>
    isPlainObject(v) &&
    Object.keys(shape).every((k) => Object.hasOwn(v, k) && shape[k](v[k])) &&
    Object.keys(v).every((k) => Object.hasOwn(shape, k) || (Object.hasOwn(optional, k) && optional[k](v[k])))

/** Attachments: their total stays within what a database may hold. */
const files = (v: unknown): boolean =>
  list(record({ name: text(LIMITS.field), data: bytes(LIMITS.database) }))(v) &&
  (v as { data: ArrayBuffer }[]).reduce((n, f) => n + f.data.byteLength, 0) <= LIMITS.database

/** CR-077: what an entry keeps out of shares, by name. */
const isShareExclude = record({ fields: list(text(LIMITS.field)), files: list(text(LIMITS.field)) })

const isRefField = (v: unknown): boolean => v === 'Title' || v === 'UserName' || v === 'Password' || v === 'URL' || v === 'Notes'
const isRefKey = (v: unknown): boolean => isRefField(v) && v !== 'Password'

const isEntryDraft = record(
  {
    icon: isIcon,
    customIcon: orNull(isId),
    title: value,
    username: value,
    password: text(LIMITS.password),
    url: value,
    notes: value,
    notesMonospace: bool,
    tags: list(text(LIMITS.field)),
    expires: bool,
    expiryTime: orNull(isDate),
    autoType: bool,
    autoTypeSeq: value,
    windows: list(record({ window: value, sequence: value })),
    custom: list(record({ key: text(LIMITS.field), value, protected: bool }, { url: isTrue, typed: isTrue })),
    attachments: files,
    fgColor: text(16),
    bgColor: text(16)
  },
  {
    totpText: value,
    shareExclude: isShareExclude,
    browser: record({
      hide: bool,
      skipAutoSubmit: bool,
      httpAuth: (v) => v === 'any' || v === 'only' || v === 'never',
      allow: list(text(LIMITS.field)),
      deny: list(text(LIMITS.field))
    })
  }
)
const isDecisions = (v: unknown): boolean => isPlainObject(v) && Object.keys(v).length <= LIMITS.ids && Object.values(v).every((x) => typeof x === 'boolean')

const isGroupDraft = record({
  icon: isIcon,
  customIcon: orNull(isId),
  name: value,
  notes: value,
  notesMonospace: bool,
  expires: bool,
  expiryTime: orNull(isDate),
  enableAutoType: triState,
  defaultAutoTypeSeq: value,
  enableSearching: triState
}, { shareExclude: list(text(LIMITS.field)) })

const isCount = (v: unknown): boolean => typeof v === 'number'
/** The settings as the dialog sends them; the numbers' ranges are the database code's to keep. */
const isSettings = record({
  name: text(LIMITS.name),
  description: text(LIMITS.value),
  defaultUser: text(LIMITS.field),
  cipher: (v) => v === 'aes' || v === 'chacha20',
  kdf: (v) => v === 'argon2id' || v === 'argon2d' || v === 'aes',
  argonMemoryMiB: isCount,
  argonIterations: isCount,
  argonParallelism: isCount,
  aesRounds: isCount,
  recycleBinEnabled: bool,
  recycleBinGroup: orNull(isId),
  templatesGroup: orNull(isId),
  historyMaxItems: isCount,
  historyMaxSizeMiB: isCount
})
const isKind = (v: unknown): boolean => v === 'entry' || v === 'group'
const isOptions = (v: unknown): boolean => !!v && typeof v === 'object' && !Array.isArray(v)

/** The generator's presets: their content is cleaned where it is written. */
const isPresets = (v: unknown): boolean => Array.isArray(v) && v.length <= 100 && v.every(isOptions)

const oneOf = (...values: unknown[]) => (v: unknown): boolean => values.includes(v)
/** CR-083: a share's recipients, as recorded. */
const isRecipients = (v: unknown): boolean => Array.isArray(v) && v.length <= 20 && v.every(record({ id: isId, email: text(254) }))
/** How a CSV file is read (CR-063). */
const isCsvOptions = record({
  encoding: oneOf('auto', 'utf-8', 'utf-16le', 'utf-16be', 'windows-1252', 'iso-8859-15', 'macintosh'),
  separator: (v) => typeof v === 'string' && v.length <= 1 && v !== '\n' && v !== '\r' && v !== '"' && v !== "'",
  qualifier: oneOf('"', "'"),
  escape: oneOf('double', 'backslash'),
  header: triState,
  trim: bool,
  skipEmpty: bool,
  dateOrder: oneOf('auto', 'dmy', 'mdy', 'ymd'),
  groupSeparator: oneOf('/', '\\', '.')
})
const isExportOptions = record({
  format: oneOf('csv', 'xml2', 'xml1'),
  scope: (v) => record({ kind: oneOf('database') })(v) || record({ kind: oneOf('group'), group: isId })(v) || record({ kind: oneOf('entries'), entries: idList })(v),
  recycleBin: bool,
  csv: orNull(record({ style: oneOf('keepass', 'keepass1', 'browser'), customFields: bool, tags: bool, expiry: bool, urls: bool }))
})
const isTarget = (v: unknown): boolean =>
  record({ kind: oneOf('ignore') })(v) ||
  record({ kind: oneOf('field'), field: oneOf('title', 'username', 'email', 'password', 'url', 'notes', 'group', 'tags', 'totp', 'created', 'modified', 'expires', 'icon', 'fields') })(v) ||
  record({ kind: oneOf('custom'), name: text(LIMITS.field), protected: bool })(v)
const isMapping = (v: unknown): boolean => Array.isArray(v) && v.length <= 1000 && v.every(isTarget)

const shapes: Record<EngineAction, Shape> = {
  open: {
    doc: isId,
    data: bytes(LIMITS.database),
    password: orNull(text(LIMITS.password)),
    keyFile: orNull(bytes(LIMITS.keyFile)),
    key: orNull(bytes(LIMITS.keyFile)),
    name: text(LIMITS.name),
    tree: orNull(record({ expanded: idList, known: idList })),
    keep: bool
  },
  lock: { doc: isId },
  lockAll: {},
  transfer: { doc: isId, to: isId },
  ownerOf: { doc: isId },
  docs: {},
  copied: {},
  groups: { doc: isId },
  icons: { doc: isId },
  entries: { doc: isId, group: orNull(isId), query: text(LIMITS.query), options: isOptions },
  rows: { doc: isId, ids: idList, group: orNull(isId) },
  expired: { doc: isId },
  sidebar: { doc: isId, counts: (v) => typeof v === 'boolean' },
  overview: { doc: isId, used: idList },
  entry: { doc: isId, entry: isId },
  version: { doc: isId, entry: isId, index: isIndex },
  reveal: { doc: isId, entry: isId, field: text(LIMITS.field), version: orNull(isIndex) },
  forClipboard: { doc: isId, entry: isId, field: text(LIMITS.field), version: orNull(isIndex) },
  totp: { doc: isId, entry: isId },
  attachment: { doc: isId, entry: isId, name: text(LIMITS.field) },
  group: { doc: isId, group: isId },
  fieldNames: { doc: isId },
  edit: { doc: isId, kind: isKind, id: isId },
  commitEntry: { doc: isId, id: isId, draft: isEntryDraft },
  commitGroup: { doc: isId, id: isId, draft: isGroupDraft },
  newEntry: { doc: isId, group: orNull(isId), template: orNull(isId), password: orNull(text(LIMITS.password)), groupIcon: bool },
  newGroup: { doc: isId, parent: orNull(isId) },
  discard: { doc: isId, id: isId },
  attach: { doc: isId, entry: isId, files },
  delete: { doc: isId, kind: isKind, ids: idList },
  emptyBin: { doc: isId },
  move: { doc: isId, kind: isKind, ids: idList, target: isId, place: (v) => v === 'before' || v === 'after' || v === 'into' },
  moveGroupBy: { doc: isId, group: isId, delta: (v) => v === -1 || v === 1 },
  retag: { doc: isId, ids: idList, add: list(text(LIMITS.field)), remove: list(text(LIMITS.field)) },
  tagged: { doc: isId, tag: text(LIMITS.field) },
  browserSites: { doc: isId, entry: isId, decisions: isDecisions },
  browserRevoke: { doc: isId, entry: isId, host: text(LIMITS.field) },
  pin: { doc: isId, query: text(LIMITS.query), options: isOptions },
  namePin: { doc: isId, query: text(LIMITS.query), name: text(LIMITS.name) },
  copyItems: { doc: isId, kind: isKind, ids: idList },
  paste: { doc: isId, group: orNull(isId) },
  duplicate: { doc: isId, kind: isKind, id: isId },
  addIcon: { doc: isId, data: bytes(LIMITS.keyFile), name: text(LIMITS.name), reuse: bool },
  deleteIcon: { doc: isId, id: isId },
  suggestedIcons: {},
  offerIcon: { icon: record({ id: isIconId, name: text(LIMITS.name), data: isIconPng }) },
  offeredIcon: { id: isId },
  iconUsage: { doc: isId, id: isId },
  restoreVersion: { doc: isId, entry: isId, index: isIndex },
  deleteVersion: { doc: isId, entry: isId, index: isIndex },
  makeTemplate: { doc: isId, entry: isId, keep: bool },
  undo: { doc: isId, redo: bool },
  undoLabels: { doc: isId },
  deletesPermanently: { doc: isId, kind: isKind, ids: idList },
  itemsInfo: { doc: isId, kind: isKind, ids: idList },
  referrers: { doc: isId, kind: isKind, ids: idList },
  refSources: { doc: isId, except: isId },
  refMake: { doc: isId, entry: isId, field: isRefField, by: orNull(isRefKey) },
  refPreview: { doc: isId, entry: isId, field: text(LIMITS.field), text: value },
  ancestors: { doc: isId, kind: isKind, id: isId },
  newKeyFile: {},
  language: { setting: (v) => v === 'system' || LANGUAGES.some(([l]) => l === v), systemLocale: text(64) },
  entryMenu: { doc: isId, ids: idList, tag: orNull(text(LIMITS.field)) },
  copyMenu: { doc: isId, entry: isId },
  groupMenu: { doc: isId, id: isId },
  templateMenu: { doc: isId, group: orNull(isId) },
  binContents: { doc: isId },
  create: { doc: isId, name: text(LIMITS.name), password: text(LIMITS.password), keyFile: orNull(bytes(LIMITS.keyFile)), keep: bool, presets: orNull(record({ start: text(LIMITS.name), presets: isPresets })) },
  exportGroup: { doc: isId, group: isId, into: isId, password: text(LIMITS.password), keyFile: orNull(bytes(LIMITS.keyFile)), keep: bool },
  save: { doc: isId, expanded: idList },
  strongCopy: { doc: isId, expanded: idList },
  saved: { doc: isId },
  merge: { doc: isId, data: bytes(LIMITS.database), expanded: idList },
  follow: { doc: isId, data: bytes(LIMITS.database), expanded: idList },
  dropUndo: { doc: isId },
  masterKey: { doc: isId },
  settings: { doc: isId },
  applySettings: { doc: isId, settings: isSettings, upgrade: bool, disconnect: list(text(LIMITS.name)), connect: list(text(LIMITS.name)), key: orNull(record({ password: text(LIMITS.password), keyFile: (v) => v === 'keep' || v === null || bytes(LIMITS.keyFile)(v) })) },
  presets: { doc: isId },
  setPresets: { doc: isId, start: text(LIMITS.name), presets: isPresets },
  panelChips: { docs: idList, hidePredefined: bool, hidden: list(text(LIMITS.name)) },
  panelSearch: { docs: list(record({ doc: isId, name: text(LIMITS.name) })), query: text(LIMITS.query), options: isOptions, window: orNull(text(LIMITS.name)), byTitle: bool },
  panelTotp: { doc: isId, entry: isId },
  autoType: { doc: isId, entry: isId, sequence: orNull(text(LIMITS.field)), window: orNull(text(LIMITS.name)) },
  sshKey: { doc: isId, entry: isId },
  sshAutoKeys: { doc: isId },
  browser: {
    request: record({ id: isCount, action: text(LIMITS.name), message: (v) => isPlainObject(v), connections: list(record({ id: text(LIMITS.field), key: text(LIMITS.field) })) }),
    docs: list(record({ doc: isId, name: text(LIMITS.name), readOnly: bool })),
    decisions: isDecisions,
    expired: bool,
    autoAllow: bool
  },
  // The answer is checked against the question it answers.
  browserAnswer: { token: isId, answer: () => true },
  importLoad: { kind: oneOf('csv', '1pux', 'opvault', 'bitwarden', 'proton', 'keepass-xml', 'kdb', 'kdbx'), name: text(LIMITS.name), files: (v) => Array.isArray(v) && v.length >= 1 && files(v) },
  importPreview: { token: isId, options: isCsvOptions, mapping: orNull(isMapping) },
  importRead: { token: isId, password: orNull(text(LIMITS.password)), keyFile: orNull(bytes(LIMITS.keyFile)) },
  importRun: { token: isId, doc: isId, group: orNull(isId), csv: orNull(record({ options: isCsvOptions, mapping: isMapping })) },
  importDrop: { token: isId },
  exportCount: { doc: isId, options: isExportOptions },
  exportData: { doc: isId, options: isExportOptions },
  checkKey: { doc: isId, password: orNull(text(LIMITS.password)), keyFile: orNull(bytes(LIMITS.keyFile)), key: orNull(bytes(LIMITS.keyFile)) },
  exportKept: { doc: isId, file: text(LIMITS.name), path: text(LIMITS.value), password: text(LIMITS.password) },
  passkeysLoad: {
    files: (v) =>
      Array.isArray(v) &&
      v.length >= 1 &&
      v.length <= PASSKEY_FILES_MAX &&
      v.every((f) => isPlainObject(f) && text(LIMITS.name)(f.name) && (f.data === null || (f.data instanceof ArrayBuffer && f.data.byteLength <= PASSKEY_FILE_MAX)) && (f.problem === null || f.problem === 'too-big' || f.problem === 'unreadable'))
  },
  passkeysRun: { token: isId, doc: isId, entry: orNull(isId), group: orNull(isId) },
  passkeysDrop: { token: isId },
  passkeyFile: { doc: isId, entry: isId },
  shareRefs: { doc: isId, kind: isKind, ids: idList, exclude: orNull(isShareExclude) },
  shareBuild: { doc: isId, kind: isKind, ids: (v) => idList(v) && (v as unknown[]).length >= 1, attachments: bool, password: text(LIMITS.password), exclude: orNull(isShareExclude) },
  shareRecord: {
    doc: isId,
    record: record({
      id: isId,
      service: text(LIMITS.name),
      token: text(LIMITS.field),
      created: text(64),
      expires: text(64),
      views: isIndex,
      kind: isKind,
      items: (v) => idList(v) && (v as unknown[]).length <= 10_000,
      title: text(LIMITS.name)
    }, { link: text(512), keySeparate: bool, recipients: isRecipients })
  },
  shareToken: { doc: isId, id: isId },
  shareForget: { doc: isId, id: isId },
  shareIds: { doc: isId },
  shareStatus: {
    statuses: (v) =>
      Array.isArray(v) &&
      v.length <= 10_000 &&
      v.every(record({ id: isId, gone: bool, viewsLeft: orNull(isIndex) }, { reason: orNull(oneOf('revoked', 'burned', 'expired')), recipients: (x) => Array.isArray(x) && x.length <= 20 && x.every(record({ id: isId, email: text(254), viewsLeft: orNull(isIndex), revoked: bool })) }))
  },
  shares: { doc: isId, kind: isKind, id: isId },
  shareLink: { doc: isId, kind: isKind, id: isId }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype

/** The request if it is well formed, otherwise null. Search options are normalized. */
export function checkRequest(raw: unknown): CheckedRequest | null {
  if (!isPlainObject(raw) || typeof raw.action !== 'string' || !Object.hasOwn(shapes, raw.action)) return null
  const shape = shapes[raw.action as EngineAction]
  const keys = Object.keys(raw).filter((k) => k !== 'action')
  if (keys.length !== Object.keys(shape).length) return null
  for (const k of keys) if (!Object.hasOwn(shape, k) || !shape[k](raw[k])) return null
  if (raw.action === 'pin' || raw.action === 'entries' || raw.action === 'panelSearch') return { ...(raw as unknown as CheckedRequest), options: normalizeSearchOptions(raw.options) } as CheckedRequest
  return raw as unknown as CheckedRequest
}

/** The envelope if it is well formed (its request still to be checked), otherwise null. */
export function checkEnvelope(raw: unknown): { id: number; request: unknown; as?: string } | null {
  if (!isPlainObject(raw) || !Number.isSafeInteger(raw.id) || (raw.id as number) < 0) return null
  const keys = Object.keys(raw)
  if (!('request' in raw) || !keys.every((k) => k === 'id' || k === 'request' || k === 'as')) return null
  if ('as' in raw && !isId(raw.as)) return null
  return { id: raw.id as number, request: raw.request, ...('as' in raw ? { as: raw.as as string } : {}) }
}
