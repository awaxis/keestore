/**
 * The vault engine's databases (CR-057): it unlocks them, keeps them, and answers what a window may
 * see. Nothing here touches the page or the network: the engine's page only passes messages in and out.
 */
import * as kdbxweb from 'kdbxweb'
import type { Added, DocInfo, EngineErrorCode, EngineReply, EntryDraft, GroupDraft, SidebarView, TotpView } from '@shared/engine'
import { t } from '../../../shared/i18n'
import { applyEntryDraft, insertNew, newEntry, newGroup, applyGroupDraft, attachmentData, deletesPermanently, entryDraft, entrySnapshot, groupDraft, StdField, templatesGroup, withAttachments, type Group, entryTotp, fieldText, findEntry, findGroup, isInside, itemsOf, NotKeePassError, openDatabase, recycleBin, WrongKeyError, type Entry, type Kdbx } from '../kdbx/database'
import { allTags, conditionCounts, expiredCount, pinnedSearches, searchEntries } from '../kdbx/search'
import { fieldNamesInUse } from '../kdbx/fieldNames'
import * as Tpl from '../kdbx/templates'
import * as U from '../undo'
import { totpCode } from '../kdbx/totp'
import { checkEnvelope, checkRequest, type CheckedRequest } from './check'
import { entryRow, entryView, groupDetails, groupViews } from './views'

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
  /** New items being edited, not in their database yet (see `newEntry`). Dropped with their database. */
  private readonly pending = new Map<string, { doc: string; db: Kdbx; item: Entry | Group }>()

  constructor(
    private readonly newId: () => string = () => crypto.randomUUID(),
    private readonly source: DocSource | null = null
  ) {}

  private entry(doc: string, id: string): Entry {
    const fresh = this.pendingItem(doc, id)
    const entry = fresh instanceof kdbxweb.KdbxEntry ? fresh : findEntry(this.doc(doc).db, id)
    if (!entry) throw new Refusal('unknown-item')
    return entry
  }

  /** A new item not applied yet, of that database. */
  private pendingItem(doc: string, id: string): Entry | Group | undefined {
    const p = this.pending.get(id)
    return p?.doc === doc ? p.item : undefined
  }

  /** Where a new item goes: the group asked for, the root if there is none, or if it is in the recycle bin. */
  private target(db: Kdbx, id: string | null): Group {
    const group = (id === null ? undefined : findGroup(db, id)) ?? db.getDefaultGroup()
    return isInside(group, recycleBin(db)) ? db.getDefaultGroup() : group
  }

  /** Answers one message from a window. Never throws: a bad message gets a refusal. */
  async handle(raw: unknown): Promise<EngineReply | null> {
    const envelope = checkEnvelope(raw)
    if (!envelope) return null
    const request = checkRequest(envelope.request)
    if (!request) return { id: envelope.id, ok: false, error: 'bad-request' }
    // New items of a database locked or closed since (unlocked again, it is another object) go with it.
    for (const [id, p] of this.pending) if ((this.docs.get(p.doc) ?? this.source?.get(p.doc))?.db !== p.db) this.pending.delete(id)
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
      case 'entry':
        return entryView(this.doc(r.doc).db, this.entry(r.doc, r.entry))
      case 'version': {
        const { db } = this.doc(r.doc)
        const entry = this.entry(r.doc, r.entry)
        const version = entry.history[r.index]
        if (!version) throw new Refusal('unknown-item')
        return entryView(db, entry, version)
      }
      case 'reveal': {
        const entry = this.entry(r.doc, r.entry)
        const item = r.version === null ? entry : entry.history[r.version]
        if (!item || !item.fields.has(r.field)) throw new Refusal('unknown-item')
        return fieldText(item, r.field)
      }
      case 'totp': {
        const totp = entryTotp(this.entry(r.doc, r.entry))
        if (!totp) throw new Refusal('unknown-item')
        const view: TotpView = { code: await totpCode(totp), period: totp.period, steam: totp.steam }
        return view
      }
      case 'attachment': {
        const data = attachmentData(this.entry(r.doc, r.entry), r.name)
        if (!data) throw new Refusal('unknown-item')
        return data
      }
      case 'group': {
        const { db } = this.doc(r.doc)
        const fresh = this.pendingItem(r.doc, r.group)
        const group = fresh instanceof kdbxweb.KdbxGroup ? fresh : findGroup(db, r.group)
        if (!group) throw new Refusal('unknown-item')
        return groupDetails(db, group)
      }
      case 'fieldNames':
        return fieldNamesInUse(this.doc(r.doc).db)
      case 'edit': {
        const { db } = this.doc(r.doc)
        if (r.kind === 'group') {
          const group = findGroup(db, r.id)
          if (!group) throw new Refusal('unknown-item')
          return groupDraft(group)
        }
        const entry = this.entry(r.doc, r.id)
        const draft = entryDraft(entry)
        const template = Tpl.templateOf(db, entry)
        if (template) draft.custom = Tpl.hideSecrets(Tpl.templateLayout(template), draft.custom)
        return draft
      }
      case 'commitEntry': {
        const { db } = this.doc(r.doc)
        const fresh = this.pendingItem(r.doc, r.id)
        const entry = fresh instanceof kdbxweb.KdbxEntry ? fresh : findEntry(db, r.id)
        if (!entry) return false
        if (entry === fresh) {
          // A new entry goes in with its values, without an empty first version in its history.
          await applyEntryDraft(db, entry, r.draft)
          entry.history = []
          insertNew(db, entry)
          this.pending.delete(r.id)
          U.record(r.doc, U.created(db, t('undo.addEntry'), [entry]))
          return true
        }
        const before = entrySnapshot(entry)
        await applyEntryDraft(db, entry, r.draft)
        U.record(r.doc, U.entryEdited(db, t('undo.edit'), entry, before))
        return true
      }
      case 'commitGroup': {
        const { db } = this.doc(r.doc)
        const fresh = this.pendingItem(r.doc, r.id)
        const group = fresh instanceof kdbxweb.KdbxGroup ? fresh : findGroup(db, r.id)
        if (!group) return false
        if (group === fresh) {
          applyGroupDraft(group, r.draft)
          insertNew(db, group)
          this.pending.delete(r.id)
          U.record(r.doc, U.created(db, t('undo.addGroup'), [group]))
          return true
        }
        const before = groupDraft(group)
        applyGroupDraft(group, r.draft)
        U.record(r.doc, U.groupEdited(t('undo.edit'), group, before))
        return true
      }
      case 'newEntry': {
        const { db } = this.doc(r.doc)
        const target = this.target(db, r.group)
        let entry: Entry
        if (r.template === null) entry = newEntry(db, target)
        else {
          const template = findEntry(db, r.template)
          if (!template || !isInside(template, templatesGroup(db)) || target !== (findGroup(db, r.group ?? '') ?? db.getDefaultGroup())) throw new Refusal('unknown-item')
          entry = Tpl.addFromTemplate(db, template, target, true)
        }
        if (r.password !== null) entry.fields.set(StdField.Password, kdbxweb.ProtectedValue.fromString(r.password))
        this.pending.set(entry.uuid.id, { doc: r.doc, db, item: entry })
        const added: Added<EntryDraft> = { id: entry.uuid.id, group: target.uuid.id, draft: entryDraft(entry) }
        return added
      }
      case 'newGroup': {
        const { db } = this.doc(r.doc)
        const target = this.target(db, r.parent)
        const group = newGroup(target)
        this.pending.set(group.uuid.id, { doc: r.doc, db, item: group })
        const added: Added<GroupDraft> = { id: group.uuid.id, group: target.uuid.id, draft: groupDraft(group) }
        return added
      }
      case 'discard':
        return this.pending.get(r.id)?.doc === r.doc && this.pending.delete(r.id)
      case 'attach': {
        const { db } = this.doc(r.doc)
        const entry = this.entry(r.doc, r.entry)
        const before = entrySnapshot(entry)
        const d = entryDraft(entry)
        await applyEntryDraft(db, entry, { ...d, attachments: withAttachments(d.attachments, r.files) })
        U.record(r.doc, U.entryEdited(db, t('undo.attach'), entry, before))
        return fieldText(entry, StdField.Title)
      }
      case 'deletesPermanently': {
        const { db } = this.doc(r.doc)
        const items = itemsOf(db, r.kind, r.ids)
        return items.every((item) => deletesPermanently(db, item))
      }
    }
  }
}
