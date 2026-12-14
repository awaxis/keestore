/**
 * The vault engine's databases (CR-057): it unlocks them, keeps them, and answers what a window may
 * see. Nothing here touches the page or the network: the engine's page only passes messages in and out.
 */
import type { DocInfo, EngineErrorCode, EngineReply, SidebarView } from '@shared/engine'
import { findEntry, findGroup, isInside, NotKeePassError, openDatabase, recycleBin, WrongKeyError, type Entry, type Kdbx } from '../kdbx/database'
import { allTags, conditionCounts, expiredCount, pinnedSearches, searchEntries } from '../kdbx/search'
import { checkEnvelope, checkRequest, type CheckedRequest } from './check'
import { entryRow, entryView, groupViews } from './views'

export interface Doc {
  db: Kdbx
  name: string
}

/**
 * Databases held elsewhere (CR-057 part 2): while the window still keeps its own databases, its
 * in-window vault reads them from the window's store, the very same objects. No copy is made.
 */
export interface DocSource {
  get(id: string): Doc | undefined
  list(): [string, Doc][]
}

/** A refusal with its code: the window translates it. */
class Refusal extends Error {
  constructor(readonly code: EngineErrorCode) {
    super(code)
  }
}

export class Vault {
  private readonly docs = new Map<string, Doc>()

  constructor(
    private readonly newId: () => string = () => crypto.randomUUID(),
    private readonly source: DocSource | null = null
  ) {}

  /** Answers one message from a window. Never throws: a bad message gets a refusal. */
  async handle(raw: unknown): Promise<EngineReply | null> {
    const envelope = checkEnvelope(raw)
    if (!envelope) return null
    const request = checkRequest(envelope.request)
    if (!request) return { id: envelope.id, ok: false, error: 'bad-request' }
    try {
      return { id: envelope.id, ok: true, value: await this.run(request) }
    } catch (err) {
      return { id: envelope.id, ok: false, error: err instanceof Refusal ? err.code : 'failed' }
    }
  }

  /** How many databases are unlocked. */
  get size(): number {
    return this.docs.size
  }

  lockAll(): void {
    this.docs.clear()
  }

  private doc(id: string): Doc {
    const doc = this.docs.get(id) ?? this.source?.get(id)
    if (!doc) throw new Refusal('unknown-doc')
    return doc
  }

  private info(doc: string, d: Doc): DocInfo {
    return { doc, name: d.name, title: d.db.meta.name ?? '' }
  }

  private async run(r: CheckedRequest): Promise<unknown> {
    switch (r.action) {
      case 'open': {
        let db: Kdbx
        try {
          db = await openDatabase(r.data, r.password, r.keyFile)
        } catch (err) {
          if (err instanceof WrongKeyError) throw new Refusal('wrong-key')
          if (err instanceof NotKeePassError) throw new Refusal('not-keepass')
          throw err
        }
        const id = this.newId()
        const doc = { db, name: r.name }
        this.docs.set(id, doc)
        return this.info(id, doc)
      }
      case 'lock':
        this.docs.delete(r.doc)
        return true
      case 'lockAll':
        this.lockAll()
        return true
      case 'docs':
        return [...this.docs, ...(this.source?.list() ?? [])].map(([id, d]) => this.info(id, d))
      case 'groups': {
        const { db } = this.doc(r.doc)
        return groupViews(db)
      }
      case 'icons': {
        const { db } = this.doc(r.doc)
        return [...db.meta.customIcons].map(([id, icon]) => ({ id, data: icon.data }))
      }
      case 'entries': {
        const { db } = this.doc(r.doc)
        // A group that is gone: a search covers the whole database, a listing shows nothing (as the window did).
        const group = r.group === null ? undefined : findGroup(db, r.group)
        const found = r.query.trim() ? searchEntries(db, r.query, r.options, group) : r.group === null ? db.getDefaultGroup().entries : (group?.entries ?? [])
        return found.map((e) => entryRow(db, e))
      }
      case 'rows': {
        const { db } = this.doc(r.doc)
        const bin = recycleBin(db)
        const group = r.group === null ? undefined : findGroup(db, r.group)
        const binShown = !!group && isInside(group, bin)
        const byId = new Map<string, Entry>()
        for (const e of db.getDefaultGroup().allEntries()) if (binShown || !isInside(e, bin)) byId.set(e.uuid.id, e)
        return r.ids.flatMap((id) => {
          const e = byId.get(id)
          return e ? [entryRow(db, e)] : []
        })
      }
      case 'expired':
        return expiredCount(this.doc(r.doc).db)
      case 'sidebar': {
        const { db } = this.doc(r.doc)
        const view: SidebarView = {
          counts: r.counts ? conditionCounts(db) : null,
          pinned: pinnedSearches(db).map((p) => ({ ...p, options: { ...p.options } })),
          tags: allTags(db)
        }
        return view
      }
      case 'entry': {
        const { db } = this.doc(r.doc)
        const entry = findEntry(db, r.entry)
        if (!entry) throw new Refusal('unknown-item')
        return entryView(db, entry)
      }
      case 'reveal': {
        const { db } = this.doc(r.doc)
        const entry = findEntry(db, r.entry)
        if (!entry || !entry.fields.has(r.field)) throw new Refusal('unknown-item')
        const v = entry.fields.get(r.field)
        return typeof v === 'string' ? v : (v?.getText() ?? '')
      }
    }
  }
}
