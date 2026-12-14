/**
 * Checks every request a window sends to the vault engine (CR-057): a known action, the expected
 * fields and nothing else, with bounded sizes. Anything else is refused without being looked at further.
 */
import type { EngineAction, EngineRequest } from '@shared/engine'
import { normalizeSearchOptions, type SearchOptions } from '../kdbx/search'

/** A request as the engine uses it: search options normalized. */
export type CheckedRequest = Exclude<EngineRequest, { action: 'entries' }> | (Omit<Extract<EngineRequest, { action: 'entries' }>, 'options'> & { options: SearchOptions })

/** Limits of what a request may carry. A database bigger than this isn't opened through the engine. */
export const LIMITS = {
  database: 512 * 1024 * 1024,
  keyFile: 16 * 1024 * 1024,
  password: 64 * 1024,
  name: 1024,
  ids: 100_000,
  query: 4096,
  field: 1024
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
const isOptions = (v: unknown): boolean => !!v && typeof v === 'object' && !Array.isArray(v)

const shapes: Record<EngineAction, Shape> = {
  open: { data: bytes(LIMITS.database), password: text(LIMITS.password), keyFile: orNull(bytes(LIMITS.keyFile)), name: text(LIMITS.name) },
  lock: { doc: isId },
  lockAll: {},
  docs: {},
  groups: { doc: isId },
  icons: { doc: isId },
  entries: { doc: isId, group: orNull(isId), query: text(LIMITS.query), options: isOptions },
  rows: { doc: isId, ids: idList, group: orNull(isId) },
  expired: { doc: isId },
  sidebar: { doc: isId, counts: (v) => typeof v === 'boolean' },
  entry: { doc: isId, entry: isId },
  version: { doc: isId, entry: isId, index: isIndex },
  reveal: { doc: isId, entry: isId, field: text(LIMITS.field), version: orNull(isIndex) },
  totp: { doc: isId, entry: isId },
  attachment: { doc: isId, entry: isId, name: text(LIMITS.field) },
  group: { doc: isId, group: isId },
  fieldNames: { doc: isId },
  deletesPermanently: { doc: isId, kind: (v) => v === 'entry' || v === 'group', ids: idList }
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
  if (raw.action === 'entries') return { ...(raw as unknown as Extract<EngineRequest, { action: 'entries' }>), options: normalizeSearchOptions(raw.options) }
  return raw as unknown as CheckedRequest
}

/** The envelope if it is well formed (its request still to be checked), otherwise null. */
export function checkEnvelope(raw: unknown): { id: number; request: unknown } | null {
  if (!isPlainObject(raw) || !Number.isSafeInteger(raw.id) || (raw.id as number) < 0) return null
  if (Object.keys(raw).length !== 2 || !('request' in raw)) return null
  return { id: raw.id as number, request: raw.request }
}
