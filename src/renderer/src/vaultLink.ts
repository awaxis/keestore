/**
 * The window's way to its databases (CR-057 part 2). Components and the store ask the vault for
 * what they show, instead of reading the database objects themselves.
 *
 * For now the vault runs in this window, over the databases the store already holds (the same
 * objects: nothing is copied). Once nothing in the window reads the databases directly, the
 * requests go to the vault engine's port instead, and the window holds no database any more.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { CustomIconView, EngineRequest } from '@shared/engine'
import type { EngineResult } from '@shared/api'
import { Vault } from './engine/vault'
import { fileName, openDocs, useStore } from './store'

const local = new Vault(undefined, {
  get: (id) => {
    const d = openDocs().find((o) => o.id === id)
    return d && { db: d.db, name: fileName(d.filePath) }
  },
  list: () => openDocs().map((d) => [d.id, { db: d.db, name: fileName(d.filePath) }])
})

let nextId = 1

export async function vaultRequest(request: EngineRequest): Promise<EngineResult> {
  const reply = await local.handle({ id: nextId++, request })
  if (!reply) return { ok: false, error: 'bad-request' }
  return reply.ok ? { ok: true, value: reply.value } : { ok: false, error: reply.error }
}

/**
 * What the vault answers to `request`, asked again after every change of the databases (the store's
 * `rev`) and when the request changes. Until the first answer: undefined. While a new answer is
 * on its way, the previous one stays, so nothing flickers. A refused request gives undefined.
 */
export function useVault<T>(request: EngineRequest | null, refresh?: unknown): T | undefined {
  return useVaultState<T>(request, refresh).value
}

/** As useVault, and whether the answer to this very request has come (`value` undefined then: refused). */
export function useVaultState<T>(request: EngineRequest | null, refresh?: unknown): { value: T | undefined; settled: boolean } {
  const rev = useStore((s) => s.rev)
  const key = request ? JSON.stringify(request) : ''
  const [state, setState] = useState<{ key: string; value: T | undefined }>({ key: '', value: undefined })
  const latest = useRef(0)
  useEffect(() => {
    if (!request) {
      setState({ key: '', value: undefined })
      return
    }
    const asked = ++latest.current
    void vaultRequest(request).then((r) => {
      // An older answer that arrives late never replaces a newer one.
      if (asked === latest.current) setState({ key, value: r.ok ? (r.value as T) : undefined })
    })
    // `request` is described by `key`. `refresh`: asked again when it changes too.
  }, [key, rev, refresh])
  // Another request (another database): the old answer doesn't apply.
  return state.key === key ? { value: state.value, settled: true } : { value: undefined, settled: false }
}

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
