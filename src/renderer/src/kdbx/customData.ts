/**
 * Merging the database's custom data (browser connections, pinned searches, generator presets). The file
 * format has no record of removed custom data, so a plain merge brings it back. Comparing
 * both sides with the file as we last read or wrote it tells a removal from an addition.
 */
import type * as kdbxweb from 'kdbxweb'
import type { GeneratorPreset } from '../../../shared/api'
import { iconsOf, settleIcons } from './database'
import { PRESETS_KEY, parsePresets } from './generatorPresets'
import { SHARES_KEY, mergeShares } from './share'

type Kdbx = kdbxweb.Kdbx
type Items = Map<string, kdbxweb.KdbxCustomDataItem>

/** Pinned searches: a JSON array of { query, options }, merged search by search. */
export const PINNED_KEY = 'KeeStore.PinnedSearches'

/** Custom data in the file as last read or written. */
const synced = new WeakMap<Kdbx, Items>()
/** Custom data in the file being written: becomes `synced` if the write succeeds. */
const writing = new WeakMap<Kdbx, Items>()

const copy = (db: Kdbx): Items => new Map(db.meta.customData)

/** The database matches the file: it was just read. */
export function customDataRead(db: Kdbx): void {
  synced.set(db, copy(db))
}

/** The database is about to be encrypted. Later changes aren't in that file. */
export function customDataWriting(db: Kdbx): void {
  writing.set(db, copy(db))
}

/** The file was written. */
export function customDataWritten(db: Kdbx): void {
  const items = writing.get(db)
  if (items) synced.set(db, items)
  writing.delete(db)
}

interface Pin {
  query: string
}

function pins(value: string | undefined): Map<string, Pin> {
  try {
    const list: unknown = JSON.parse(value ?? '[]')
    if (!Array.isArray(list)) return new Map()
    return new Map(list.filter((p): p is Pin => !!p && typeof p.query === 'string').map((p) => [p.query, p]))
  } catch {
    return new Map()
  }
}

/** A change on one side wins over no change; otherwise `conflict` decides. */
function threeWay<T>(base: T | undefined, local: T | undefined, remote: T | undefined, conflict: T | undefined, text: (v: T | undefined) => string | undefined): T | undefined {
  const [b, l, r] = [text(base), text(local), text(remote)]
  if (l === r) return local
  if (l === b) return remote
  if (r === b) return local
  // Both sides changed it. A removal loses to a new value, such as a browser connected again.
  return local === undefined ? remote : remote === undefined ? local : conflict
}

function mergePins(base: string | undefined, local: string | undefined, remote: string | undefined): string | undefined {
  const [b, l, r] = [pins(base), pins(local), pins(remote)]
  const out: Pin[] = []
  for (const query of new Set([...l.keys(), ...r.keys()])) {
    const [inBase, inLocal, inRemote] = [b.get(query), l.get(query), r.get(query)]
    const pin = inBase && (!inLocal || !inRemote) ? undefined : threeWay(inBase, inLocal, inRemote, inLocal, (p) => p && JSON.stringify(p))
    if (pin) out.push(pin)
  }
  return out.length ? JSON.stringify(out) : undefined
}

/**
 * Generator presets (CR-026), merged one by one by id as pinned searches are: a change on one
 * side wins over no change, a removal wins, and if both sides changed a preset the local one is
 * kept. The preset selected on opening follows the same rule. Undefined unless both sides have some.
 */
function mergePresets(base: string | undefined, local: string | undefined, remote: string | undefined): string | undefined {
  const [l, r] = [parsePresets(local), parsePresets(remote)]
  if (!l || !r) return undefined
  const b = parsePresets(base)
  const byId = (list: GeneratorPreset[] | undefined): Map<string, GeneratorPreset> => new Map((list ?? []).map((p) => [p.id, p]))
  const [bp, lp, rp] = [byId(b?.presets), byId(l.presets), byId(r.presets)]
  const presets: GeneratorPreset[] = []
  for (const id of new Set([...lp.keys(), ...rp.keys()])) {
    const [inBase, inLocal, inRemote] = [bp.get(id), lp.get(id), rp.get(id)]
    const preset = inBase && (!inLocal || !inRemote) ? undefined : threeWay(inBase, inLocal, inRemote, inLocal, (p) => p && JSON.stringify(p))
    if (preset) presets.push(preset)
  }
  const start = threeWay(b?.start, l.start, r.start, l.start, (v) => v) ?? l.start
  // Default comes back if it was dropped, and a start that is gone gives way to it.
  const merged = JSON.stringify(parsePresets(JSON.stringify({ start, presets })))
  // The same as one side: keep its text, so an unchanged file does not look different.
  if (merged === JSON.stringify(r)) return remote
  if (merged === JSON.stringify(l)) return local
  return merged
}

/** Merges with kdbxweb, then settles the custom data and the custom icons. The result's base is the file read. */
export function mergeWithCustomData(db: Kdbx, remote: Kdbx): void {
  const base = synced.get(db) ?? new Map()
  const local = copy(db)
  const other = copy(remote)
  const icons = [iconsOf(db), iconsOf(remote)]
  db.merge(remote)
  settleIcons(db, icons)
  const merged = copy(db)
  const result: Items = new Map()
  for (const key of new Set([...local.keys(), ...other.keys()])) {
    let item = threeWay(base.get(key), local.get(key), other.get(key), merged.get(key), (i) => i?.value)
    if (key === PINNED_KEY) {
      const value = mergePins(base.get(key)?.value, local.get(key)?.value, other.get(key)?.value)
      item = value === undefined ? undefined : value === item?.value ? item : { value, lastModified: new Date() }
    }
    if (key === SHARES_KEY) {
      const value = mergeShares(base.get(key)?.value, local.get(key)?.value, other.get(key)?.value)
      item = value === undefined ? undefined : value === item?.value ? item : { value, lastModified: new Date() }
    }
    if (key === PRESETS_KEY) {
      const value = mergePresets(base.get(key)?.value, local.get(key)?.value, other.get(key)?.value)
      // One side has none: the plain rule above holds.
      if (value !== undefined) item = value === item?.value ? item : { value, lastModified: new Date() }
    }
    // Removed on one side and unchanged on the other.
    if (item) result.set(key, item)
  }
  db.meta.customData = result
  synced.set(db, other)
  writing.delete(db)
}
