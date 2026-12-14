/**
 * The window's way to its databases (CR-057 part 2). Components and the store ask the vault for
 * what they show, instead of reading the database objects themselves.
 *
 * For now the vault runs in this window: it unlocks and holds the databases, and the store keeps a
 * reference to them for the code that still reads them. Once nothing in the window does, the
 * requests go to the vault engine's port instead, and the window holds no database any more.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { CustomIconView, EngineRequest, SidebarView } from '@shared/engine'
import type { EngineResult } from '@shared/api'
import { Vault } from './engine/vault'
import { workerRegexTest } from './kdbx/regexRunner'
import { useStore } from './store'
import type { Kdbx } from './kdbx/database'

// Window titles meet window associations' regular expressions in a worker, with a time limit.
const local = new Vault(null, workerRegexTest)

/**
 * The vault's own database object, for the window's code not moved to requests yet (the bridges, database settings).
 * Only while the vault runs in this window: it goes with the switch to the engine.
 */
export const heldDatabase = (doc: string): Kdbx | undefined => local.heldDatabase(doc)

let nextId = 1

export async function vaultRequest(request: EngineRequest): Promise<EngineResult> {
  const reply = await local.handle({ id: nextId++, request })
  if (!reply) return { ok: false, error: 'bad-request' }
  return reply.ok ? { ok: true, value: reply.value } : { ok: false, error: reply.error }
}

// ---------------------------------------------------------------- views

/**
 * The answers shown in the window, by request: one slot per request in use, shared by the components that ask it.
 * After a change of the databases they are all asked again and shown together, so the window never shows some
 * views from before the change next to others from after it.
 */
interface Slot {
  request: EngineRequest
  /** Components using it. */
  users: number
  /** Refreshes since nobody uses it: a view prepared but never shown goes after a while. */
  idle: number
  value: unknown
  settled: boolean
  /** Counts the questions, so a late answer never replaces a newer one. */
  asked: number
  refresh: unknown
}

const slots = new Map<string, Slot>()
const listeners = new Set<() => void>()
let published = 0

function publish(): void {
  published++
  for (const l of listeners) l()
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

const keyOf = (request: EngineRequest | null): string => (request ? JSON.stringify(request) : '')

function slotOf(request: EngineRequest): Slot {
  const key = keyOf(request)
  let slot = slots.get(key)
  if (!slot) slots.set(key, (slot = { request, users: 0, idle: 0, value: undefined, settled: false, asked: 0, refresh: undefined }))
  return slot
}

async function ask(slot: Slot): Promise<void> {
  const n = ++slot.asked
  const r = await vaultRequest(slot.request)
  if (n !== slot.asked) return
  slot.value = r.ok ? r.value : undefined
  slot.settled = true
  publish()
}

/**
 * Asks every view shown again, and shows the answers together. Called after each change of the databases; awaited
 * where the window must not show the old values meanwhile (the end of an edit).
 */
export async function refreshViews(): Promise<void> {
  for (const [key, slot] of slots) if (slot.users === 0 && ++slot.idle > 2) slots.delete(key)
  const asked = [...slots.values()].map((slot) => ({ slot, n: ++slot.asked }))
  const answers = await Promise.all(asked.map(({ slot }) => vaultRequest(slot.request)))
  asked.forEach(({ slot, n }, i) => {
    if (n !== slot.asked) return
    slot.value = answers[i].ok ? answers[i].value : undefined
    slot.settled = true
  })
  publish()
}

/** Asks for a view before it is shown (a new entry about to be selected), so it shows at once. */
export async function prepareView(request: EngineRequest): Promise<void> {
  const slot = slotOf(request)
  if (!slot.settled) await ask(slot)
}

/**
 * What the vault answers to `request`, asked again after every change of the databases (the store's
 * `rev`) and when `refresh` changes. Until the first answer: undefined. While a new answer is
 * on its way, the previous one stays, so nothing flickers. A refused request gives undefined.
 */
export function useVault<T>(request: EngineRequest | null, refresh?: unknown): T | undefined {
  return useVaultState<T>(request, refresh).value
}

/** As useVault, and whether the answer to this very request has come (`value` undefined then: refused). */
export function useVaultState<T>(request: EngineRequest | null, refresh?: unknown): { value: T | undefined; settled: boolean } {
  const key = keyOf(request)
  useSyncExternalStore(subscribe, () => published)
  useEffect(() => {
    if (!request) return
    const slot = slotOf(request)
    slot.users++
    if (!slot.settled && slot.asked === 0) void ask(slot)
    return () => {
      slot.users--
      if (slot.users === 0 && slots.get(key) === slot) slots.delete(key)
    }
    // `request` is described by `key`.
  }, [key])
  useEffect(() => {
    const slot = request && slots.get(key)
    if (!slot || slot.refresh === refresh) return
    const first = slot.refresh === undefined && slot.asked > 0
    slot.refresh = refresh
    if (!first) void ask(slot)
  }, [key, refresh])
  const slot = key ? slots.get(key) : undefined
  return slot?.settled ? { value: slot.value as T | undefined, settled: true } : { value: undefined, settled: false }
}

/** The inspector's requests for an entry and a group. */
export const entryRequest = (doc: string, entry: string): EngineRequest => ({ action: 'entry', doc, entry })
export const groupRequest = (doc: string, group: string): EngineRequest => ({ action: 'group', doc, group })

/** The value of a hidden field, asked for on an action of the user; null if the vault refuses. */
export async function revealField(doc: string, entry: string, field: string, version: number | null = null): Promise<string | null> {
  const r = await vaultRequest({ action: 'reveal', doc, entry, field, version })
  return r.ok ? (r.value as string) : null
}

/** The bytes of an attachment, asked for on an action of the user; null if the vault refuses. */
export async function attachmentBytes(doc: string, entry: string, name: string): Promise<ArrayBuffer | null> {
  const r = await vaultRequest({ action: 'attachment', doc, entry, name })
  return r.ok ? (r.value as ArrayBuffer) : null
}

/** The active database's custom icons, by id. */
export function useCustomIcons(): ReadonlyMap<string, ArrayBuffer> | undefined {
  const docId = useStore((s) => s.docId)
  const list = useVault<CustomIconView[]>(docId ? { action: 'icons', doc: docId } : null)
  return useMemo(() => (list ? new Map(list.map((i) => [i.id, i.data])) : undefined), [list])
}

/** The active database's tags, outside the recycle bin, in the spelling it uses. */
export function useKnownTags(): string[] {
  const docId = useStore((s) => s.docId)
  const view = useVault<SidebarView>(docId ? { action: 'sidebar', doc: docId, counts: false } : null)
  return useMemo(() => view?.tags.map((c) => c.tag) ?? [], [view])
}
