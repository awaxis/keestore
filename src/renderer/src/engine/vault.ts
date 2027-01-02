/**
 * The vault engine's databases (CR-057): it unlocks them, keeps them, and answers what a window may
 * see. Nothing here touches the page or the network: the engine's page only passes messages in and out.
 */
import * as kdbxweb from 'kdbxweb'
import { MAIN_ONLY, type EngineRole } from '../../../shared/engine'
import type { Added, CsvPreview, PasskeyFileProblem, PasskeysImported, PasskeysLoaded, ImportContents, ImportKind, ImportLoaded, ImportSummary, ShareBuilt, AutoTypeView, BrowserQuestion, BrowserStep, Created, SettingsView, SshKeyView, DocInfo, Merged, Unlocked, EngineErrorCode, EngineReply, EntryDraft, CopyMenuFacts, EntryMenuFacts, GroupDraft, GroupMenuFacts, ItemInfo, Pasted, SidebarView, TemplateMenuView, TotpView, Undone } from '@shared/engine'
import { setLanguage, t } from '../../../shared/i18n'
import { addCustomIcon, createKeyFile, applyDatabaseSettings, isExpired, changeMasterKey, childGroups, databaseSettings, formatVersion, hasKeyFile, upgradeToKdbx4, createDatabase, exportGroup, exportKey, importKey, makeCredentials, markSaved, mergeFromDisk, laterVersion, editStamp, OtherMasterKeyError, saveDatabase, strongCopy, cloneEntry, cloneGroup, customIconList, customIconUsage, deleteHistory, duplicateItem, emptyRecycleBin, findCustomIcon, importItem, moveGroupBy, placeGroups, removeCustomIcon, removeItem, restoreHistory, setEntryTags, trimHistory, applyEntryDraft, insertNew, newEntry, newGroup, applyGroupDraft, attachmentData, deletesPermanently, entryDraft, entrySnapshot, groupDraft, StdField, templatesGroup, withAttachments, type Group, fieldText, findEntry, findGroup, isInside, itemsOf, NotKeePassError, openDatabase, recycleBin, WrongKeyError, type Entry, type Kdbx } from '../kdbx/database'
import { overviewOf } from './overview'
import { allTags, conditionCounts, expiredCount, isPinned, namePinnedSearch, pinnedSearches, pinSearch, searchEntries, unpinSearch } from '../kdbx/search'
import { changedTags, hasTag } from '../kdbx/tags'
import { copyableFields, fieldNamesInUse } from '../kdbx/fieldNames'
import * as Tpl from '../kdbx/templates'
import * as T from '../kdbx/treeState'
import * as B from '../kdbx/browser'
import { browserOptions, browserSites, setBrowserOptions } from '../kdbx/browserAccess'
import { pushHistory } from '../kdbx/itemData'
import { readPresets, writePresets } from '../kdbx/generatorPresets'
import * as U from '../undo'
import { totpCode } from '../kdbx/totp'
import { autoTypeEnabled, autoTypeSteps } from '../kdbx/autotype'
import { FieldRefs, referenceTo } from '../kdbx/fieldRefs'
import { entryTotpCode, panelChips, searchAll, windowResults, type PanelDoc } from '../kdbx/panel'
import { directRegexTest, sequenceForWindow, type RegexTest } from '../kdbx/windowMatch'
import { customIconUrl } from '../kdbx/iconUrl'
import { keepOfferedIcon, offeredIcon, offerIcon, suggestedIconList } from '../kdbx/suggestedIcons'
import * as S from '../kdbx/ssh'
import { checkEnvelope, checkRequest, type CheckedRequest } from './check'
import { runBrowser, type BrowserDoc } from './browser'
import { entryRow, entryView, groupDetails, groupViews, isHidden, refPreview, refSource } from './views'
import { previewRows, readTable, rowsToEntries, suggestMapping, tableWidth } from '../kdbx/csvImport'
import { addImported, addKdbx, kdbxCounts } from './imports'
import { exportCount, ScopeGoneError, toCsv, toKeePass1Xml, toKeePass2Xml } from '../kdbx/exportFile'
import { ImportRefused, NeedsPasswordError, readApp, WrongPasswordError, type AppImport } from '../kdbx/importApps'
import type { ImportedEntry } from '../kdbx/importEntry'
import { addPasskeyEntry, passkeyFileName, PasskeyFileError, putPasskey, readPasskeyFile, writePasskeyFile, type PasskeyFile } from '../kdbx/passkeyFile'
import { hasPasskey } from '../kdbx/passkey'
import { addShare, buildShare, removeShare, setShareStatuses, shareIdsToCheck, shareLinkOf, shareRecord, shareRefs, sharedEntries, sharesOf } from '../kdbx/share'
import { LINK_KEY_BYTES } from '../../../shared/share'

/** Rows the import dialog previews. */
const PREVIEW_ROWS = 50
/** Files a window may hold for import at once: the oldest goes. */
const IMPORTS_PER_WINDOW = 4

export interface Doc {
  db: Kdbx
  name: string
}

/** Databases held elsewhere, read as they are (tests). No copy is made. */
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

/** What a window may have of a reply: the master key, the SSH key file and its passphrase stay out (part 3). */
function forWindow(r: CheckedRequest, value: unknown): unknown {
  const noKey = <T extends { key: ArrayBuffer | null }>(v: T): T => {
    if (v.key) new Uint8Array(v.key).fill(0)
    return { ...v, key: null }
  }
  const publicPart = (k: SshKeyView): SshKeyView => ({ ...k, file: null, passphrase: '' })
  switch (r.action) {
    case 'open':
      return noKey(value as Unlocked)
    case 'create':
    case 'exportGroup':
      return noKey(value as Created)
    case 'sshKey':
      return publicPart(value as SshKeyView)
    case 'sshAutoKeys':
      return (value as SshKeyView[]).map(publicPart)
    default:
      return value
  }
}

/** The databases a request names. */
function docRefs(r: CheckedRequest): string[] {
  const refs: string[] = []
  const o = r as unknown as Record<string, unknown>
  if (typeof o.doc === 'string') refs.push(o.doc)
  if (typeof o.into === 'string') refs.push(o.into)
  if (Array.isArray(o.docs)) for (const d of o.docs) refs.push(typeof d === 'string' ? d : (d as { doc: string }).doc)
  return refs
}

/** The database a request opens or creates: it may be new, and belongs to the window asking from then on. */
function claimed(r: CheckedRequest): string | null {
  if (r.action === 'open' || r.action === 'create') return r.doc
  if (r.action === 'exportGroup') return r.into
  return null
}

/** A file loaded for import; `read`: an app's export once read (CR-064). */
interface Loaded {
  owner: string | null
  kind: ImportKind
  name: string
  files: { name: string; data: ArrayBuffer }[]
  read?: AppImport
}

/** Groups the entries' paths make, below the import's group. */
function groupCount(entries: ImportedEntry[]): number {
  const paths = new Set<string>()
  for (const e of entries) for (let i = 1; i <= e.path.length; i++) paths.add(e.path.slice(0, i).join('\u0000'))
  return paths.size
}

export class Vault {
  private readonly docs = new Map<string, Doc>()
  /** The window each database belongs to (CR-059): a window may ask only for its own. */
  private readonly owners = new Map<string, string>()
  /** New items being edited, not in their database yet (see `newEntry`). Dropped with their database. */
  private readonly pending = new Map<string, { doc: string; db: Kdbx; item: Entry | Group }>()
  /**
   * Entries or a group copied inside KeeStore (copyItems), with their database: dropped when it closes. One for the
   * whole application: copied in a window, they can be pasted in another.
   */
  private copied: { doc: string; db: Kdbx; items: (Entry | Group)[] } | null = null
  /** Browser requests waiting for the user's answer, by token: each takes the answer and gives the next step. */
  private readonly browserRuns = new Map<string, (answer: unknown) => Promise<BrowserStep>>()
  /** Files loaded for import (CR-063), by token, with the window they are for (null: the main process). */
  private readonly imports = new Map<string, Loaded>()
  /** .passkey files loaded for import (CR-067), by token, for the window that asked. */
  private readonly passkeys = new Map<string, { owner: string | null; files: PasskeyFile[] }>()

  /** A file loaded for import, if `asking` may use it. */
  private loaded(token: string, asking: string | null): Loaded {
    const held = this.imports.get(token)
    if (!held || (asking !== null && held.owner !== asking)) throw new Refusal('unknown-item')
    return held
  }

  /**
   * `source`: databases held elsewhere (tests). `regexTest`: runs a window association's regular expression
   * against a window title, with a time limit where a worker can give one.
   */
  constructor(
    private readonly source: DocSource | null = null,
    private readonly regexTest: RegexTest = directRegexTest
  ) {}

  /** The databases asked for, as the panel's search code takes them; those not open are left out. */
  private panelDocs(docs: { doc: string; name: string }[]): PanelDoc[] {
    return docs.flatMap(({ doc, name }) => {
      const d = this.docs.get(doc) ?? this.source?.get(doc)
      return d ? [{ id: doc, db: d.db, name }] : []
    })
  }

  /** An entry's SSH key, from its attachments. */
  private sshKeyOf(db: Kdbx, entry: Entry): SshKeyView {
    const refs = new FieldRefs(db)
    const { attachments } = entryDraft(entry)
    const settings = S.readSettings(attachments)
    const file = S.keyFile(attachments, settings)
    const problem: SshKeyView['problem'] = file
      ? null
      : !settings
        ? attachments.some((a) => a.name === S.SETTINGS_NAME) ? 'bad-settings' : 'none'
        : !settings.use
          ? 'none'
          : settings.location === 'file'
            ? 'on-disk'
            : settings.attachment
              ? 'missing'
              : 'no-file'
    return { entry: entry.uuid.id, title: refs.shown(entry, StdField.Title), settings, problem, file, passphrase: file ? refs.text(entry, StdField.Password) : '' }
  }

  /**
   * Starts a browser request. The step is its first question, or its reply when it needs none: each answer
   * (`browserAnswer`) gives the next one.
   */
  private browser(r: Extract<CheckedRequest, { action: 'browser' }>): Promise<BrowserStep> {
    const held = (id: string): Doc | undefined => this.docs.get(id) ?? this.source?.get(id)
    const docs = r.docs.flatMap(({ doc, name, readOnly }): BrowserDoc[] => {
      const d = held(doc)
      return d ? [{ id: doc, db: d.db, name, readOnly }] : []
    })
    let report!: (step: BrowserStep) => void
    const first = new Promise<BrowserStep>((resolve) => (report = resolve))
    const ask = (question: BrowserQuestion): Promise<unknown> =>
      new Promise((resolve) => {
        const token = crypto.randomUUID()
        this.browserRuns.set(token, (answer) => {
          // The step after this answer: set before the run goes on.
          const next = new Promise<BrowserStep>((r) => (report = r))
          resolve(answer)
          return next
        })
        report({ token, ask: question })
      })
    void runBrowser({ request: r.request, docs, decisions: r.decisions, expired: r.expired, autoAllow: r.autoAllow, ask, stillOpen: (d) => held(d.id)?.db === d.db }).then((done) => report(done))
    return first
  }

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
  /** Runs an export's step; the scope's group gone is an unknown item. */
  private async exported<T>(doc: string, run: () => T | Promise<T>): Promise<T> {
    this.doc(doc)
    try {
      return await run()
    } catch (err) {
      if (err instanceof ScopeGoneError) throw new Refusal('unknown-item')
      throw err
    }
  }

  private target(db: Kdbx, id: string | null): Group {
    const group = (id === null ? undefined : findGroup(db, id)) ?? db.getDefaultGroup()
    return isInside(group, recycleBin(db)) ? db.getDefaultGroup() : group
  }

  /**
   * Answers one message from a window or the main process (`role`). Never throws: a bad message gets a refusal.
   * A window gets no secret it doesn't show (part 3): see `forWindow`.
   */
  async handle(raw: unknown, role: EngineRole = 'main', client: string | null = null): Promise<EngineReply | null> {
    const envelope = checkEnvelope(raw)
    if (!envelope) return null
    const request = checkRequest(envelope.request)
    if (!request || (role === 'window' && (MAIN_ONLY.has(request.action) || envelope.as !== undefined))) return { id: envelope.id, ok: false, error: 'bad-request' }
    // A window asks for itself; the main process for a window it names, or for all of them.
    const asking = role === 'window' ? (client ?? '') : (envelope.as ?? null)
    if (asking !== null && !this.mayAsk(asking, request)) return { id: envelope.id, ok: false, error: 'unknown-doc' }
    // New items of a database locked or closed since (unlocked again, it is another object) go with it.
    for (const [id, p] of this.pending) if ((this.docs.get(p.doc) ?? this.source?.get(p.doc))?.db !== p.db) this.pending.delete(id)
    if (this.copied && (this.docs.get(this.copied.doc) ?? this.source?.get(this.copied.doc))?.db !== this.copied.db) this.copied = null
    try {
      const value = await this.run(request, asking)
      const target = claimed(request)
      if (asking !== null && target !== null) this.owners.set(target, asking)
      return { id: envelope.id, ok: true, value: role === 'window' ? forWindow(request, value) : value }
    } catch (err) {
      if (err instanceof Refusal) return { id: envelope.id, ok: false, error: err.code }
      // The file's own problem (a version not supported, damaged data): its message, never a value.
      return { id: envelope.id, ok: false, error: 'failed', ...(err instanceof Error && err.message ? { detail: err.message.slice(0, 500) } : {}) }
    }
  }

  /** Whether `client` may name these databases: its own, or a new one it opens or creates. */
  private mayAsk(client: string, request: CheckedRequest): boolean {
    const target = claimed(request)
    return docRefs(request).every((doc) => {
      const owner = this.owners.get(doc)
      return owner === client || (doc === target && owner === undefined)
    })
  }

  /** Locks a window's databases: its page reloaded or closed (CR-059). */
  lockClient(client: string): void {
    for (const [token, held] of [...this.imports]) if (held.owner === client) this.imports.delete(token)
    for (const [token, held] of [...this.passkeys]) if (held.owner === client) this.passkeys.delete(token)
    for (const [doc, owner] of [...this.owners]) {
      if (owner !== client) continue
      this.owners.delete(doc)
      this.forget(doc)
    }
  }

  /** How many databases are unlocked. */
  get size(): number {
    return this.docs.size
  }

  lockAll(): void {
    for (const id of [...this.docs.keys()]) this.forget(id)
    this.owners.clear()
    // Passkeys loaded for import hold private keys: they go with the databases.
    this.passkeys.clear()
  }

  /** Lets go of a database: its undo steps go too. Its new items and copied items go at the next request. */
  private forget(doc: string): void {
    this.docs.delete(doc)
    U.forget(doc)
  }

  /** The database object itself, for tests: nothing outside the engine's page can reach it. */
  heldDatabase(doc: string): Kdbx | undefined {
    return this.docs.get(doc)?.db
  }

  private doc(id: string): Doc {
    const doc = this.docs.get(id) ?? this.source?.get(id)
    if (!doc) throw new Refusal('unknown-doc')
    return doc
  }

  /**
   * The browser connections of the other unlocked databases that `db` lacks (by name), the first found for each:
   * "Search all unlocked databases" can only search a database the extension is connected to, and the extension
   * doesn't offer to connect another one while it is connected through one of them.
   */
  private otherConnections(db: Kdbx): { id: string; key: string; database: string }[] {
    const own = new Set(B.browserConnections(db).map((c) => c.id))
    const out: { id: string; key: string; database: string }[] = []
    for (const [, d] of [...this.docs, ...(this.source?.list() ?? [])]) {
      if (d.db === db) continue
      for (const c of B.browserConnections(d.db)) {
        if (own.has(c.id) || out.some((o) => o.id === c.id)) continue
        out.push({ id: c.id, key: c.key, database: d.db.meta.name || d.name })
      }
    }
    return out
  }

  private info(doc: string, d: Doc): DocInfo {
    return { doc, name: d.name, title: d.db.meta.name ?? '' }
  }

  /** `asking`: the window the request is for, null for the main process asking for itself. */
  private async run(r: CheckedRequest, asking: string | null = null): Promise<unknown> {
    switch (r.action) {
      case 'open': {
        let db: Kdbx
        try {
          db = r.key ? await openDatabase(r.data, importKey(r.key)) : await openDatabase(r.data, r.password ?? '', r.keyFile)
        } catch (err) {
          if (err instanceof WrongKeyError) throw new Refusal('wrong-key')
          if (err instanceof NotKeePassError) throw new Refusal('not-keepass')
          throw err
        }
        // Opened again (unlocked, or replaced): what was held for it goes, undo steps too.
        this.forget(r.doc)
        const doc = { db, name: r.name }
        this.docs.set(r.doc, doc)
        const tree = r.tree && { expanded: new Set(r.tree.expanded), known: new Set(r.tree.known) }
        const unlocked: Unlocked = { ...this.info(r.doc, doc), root: db.getDefaultGroup().uuid.id, expanded: [...T.expandedGroups(db, tree)], key: r.keep ? exportKey(db) : null }
        return unlocked
      }
      case 'lock': {
        const doc = this.docs.get(r.doc)
        this.forget(r.doc)
        return doc ? [...T.groupIds(doc.db)] : null
      }
      case 'lockAll':
        // A window locks its own databases; the main process all of them.
        for (const id of [...this.docs.keys()]) if (asking === null || this.owners.get(id) === asking) this.forget(id)
        return true
      case 'transfer':
        this.owners.set(r.doc, r.to)
        return true
      case 'ownerOf':
        return this.owners.get(r.doc) ?? null
      case 'create':
      case 'exportGroup': {
        let db: Kdbx
        let into: string
        if (r.action === 'create') {
          db = createDatabase(r.name, r.password, r.keyFile)
          if (r.presets) writePresets(db, r.presets)
          into = r.doc
        } else {
          const from = this.doc(r.doc).db
          const group = findGroup(from, r.group)
          if (!group) throw new Refusal('unknown-item')
          db = exportGroup(from, group, r.password, r.keyFile)
          into = r.into
        }
        this.forget(into)
        this.docs.set(into, { db, name: db.meta.name ?? '' })
        const created: Created = { data: await saveDatabase(db), root: db.getDefaultGroup().uuid.id, expanded: [...T.expandedGroups(db, null)], key: r.keep ? exportKey(db) : null }
        return created
      }
      case 'save': {
        const { db } = this.doc(r.doc)
        T.storeExpanded(db, new Set(r.expanded))
        return await saveDatabase(db)
      }
      case 'strongCopy': {
        const { db } = this.doc(r.doc)
        T.storeExpanded(db, new Set(r.expanded))
        return await strongCopy(db)
      }
      case 'saved':
        markSaved(this.doc(r.doc).db)
        return true
      case 'merge': {
        const { db } = this.doc(r.doc)
        const known = T.groupIds(db)
        let ahead: boolean
        try {
          ahead = await mergeFromDisk(db, r.data)
        } catch (err) {
          if (err instanceof OtherMasterKeyError) throw new Refusal('other-key')
          throw err
        }
        // The steps may no longer apply to what the merge changed (CR-048).
        const undoDropped = U.forget(r.doc)
        // Groups that come from the file are shown as they are there.
        const merged: Merged = { ahead, undoDropped, expanded: [...T.expandedGroups(db, { expanded: new Set(r.expanded), known })] }
        return merged
      }
      case 'follow': {
        const held = this.doc(r.doc)
        const before = editStamp(held.db)
        let later: Kdbx
        try {
          later = await laterVersion(held.db, r.data)
        } catch (err) {
          if (err instanceof OtherMasterKeyError) throw new Refusal('other-key')
          throw err
        }
        // Edited, or a new item started, while the key was derived: nothing of it may be lost.
        if (this.docs.get(r.doc) !== held || editStamp(held.db) !== before || [...this.pending.values()].some((p) => p.doc === r.doc)) throw new Refusal('changed')
        const known = T.groupIds(held.db)
        const undoDropped = U.forget(r.doc)
        this.docs.set(r.doc, { db: later, name: held.name })
        const followed: Merged = { ahead: false, undoDropped, expanded: [...T.expandedGroups(later, { expanded: new Set(r.expanded), known })] }
        return followed
      }
      case 'newKeyFile':
        return await createKeyFile()
      case 'masterKey':
        return exportKey(this.doc(r.doc).db)
      case 'settings': {
        const { db } = this.doc(r.doc)
        const groups: SettingsView['groups'] = []
        const walk = (g: Group, prefix: string, ancestors: string[]): void => {
          for (const c of g.groups) {
            const path = prefix ? `${prefix} / ${c.name ?? ''}` : (c.name ?? '')
            groups.push({ id: c.uuid.id, path, ancestors })
            walk(c, path, [...ancestors, c.uuid.id])
          }
        }
        walk(db.getDefaultGroup(), '', [])
        const view: SettingsView = {
          settings: databaseSettings(db),
          format: formatVersion(db),
          kdbx4: db.header.versionMajor >= 4,
          keyFile: hasKeyFile(db),
          groups,
          // The keys shared with the browser extension stay here.
          connections: B.browserConnections(db).map(({ id, created }) => ({ id, created })),
          available: this.otherConnections(db).map(({ id, database }) => ({ id, database }))
        }
        return view
      }
      case 'applySettings': {
        const { db } = this.doc(r.doc)
        if (r.upgrade) upgradeToKdbx4(db)
        applyDatabaseSettings(db, r.settings)
        if (r.key) await changeMasterKey(db, r.key.password, r.key.keyFile)
        for (const id of r.disconnect) B.removeConnection(db, id)
        const others = this.otherConnections(db)
        for (const id of r.connect) {
          const c = others.find((o) => o.id === id)
          if (c) B.addConnection(db, c.id, c.key)
        }
        return true
      }
      case 'presets':
        return readPresets(this.doc(r.doc).db)
      case 'setPresets':
        writePresets(this.doc(r.doc).db, { start: r.start, presets: r.presets })
        return true
      case 'panelChips':
        return panelChips(this.panelDocs(r.docs.map((doc) => ({ doc, name: '' }))).map((d) => d.db), r.hidePredefined, r.hidden)
      case 'panelSearch': {
        const docs = this.panelDocs(r.docs)
        // Without a query, the entries for the window in front (CR-030). Its title is used here, and kept nowhere.
        if (!r.query.trim() && r.window) return await windowResults(docs, r.window, r.byTitle, customIconUrl, this.regexTest)
        return searchAll(docs, r.query, r.options, customIconUrl)
      }
      case 'panelTotp':
        return await entryTotpCode(this.entry(r.doc, r.entry), new FieldRefs(this.doc(r.doc).db))
      case 'autoType': {
        const entry = this.entry(r.doc, r.entry)
        if (!autoTypeEnabled(entry)) return { off: true } satisfies AutoTypeView
        // Without a sequence: the one of the association that matches the window, else the entry's (CR-030).
        const forWindow = r.sequence === null && r.window ? await sequenceForWindow(entry, r.window, this.regexTest) : null
        return { steps: await autoTypeSteps(entry, r.sequence ?? forWindow ?? undefined, new FieldRefs(this.doc(r.doc).db)) } satisfies AutoTypeView
      }
      case 'sshKey':
        return this.sshKeyOf(this.doc(r.doc).db, this.entry(r.doc, r.entry))
      case 'sshAutoKeys': {
        const { db } = this.doc(r.doc)
        const bin = recycleBin(db)
        const templates = templatesGroup(db)
        return [...db.getDefaultGroup().allEntries()]
          .filter((e) => e.binaries.has(S.SETTINGS_NAME) && !isInside(e, bin) && !isInside(e, templates) && !isExpired(e))
          .map((e) => this.sshKeyOf(db, e))
          .filter((k) => k.settings?.use && k.settings.addAtOpen)
      }
      case 'browser':
        return await this.browser(r)
      case 'browserAnswer': {
        const answer = this.browserRuns.get(r.token)
        if (!answer) throw new Refusal('unknown-item')
        this.browserRuns.delete(r.token)
        return await answer(r.answer)
      }
      case 'dropUndo':
        this.doc(r.doc)
        return U.forget(r.doc)
      case 'docs':
        return [...this.docs, ...(this.source?.list() ?? [])].filter(([id]) => asking === null || this.owners.get(id) === asking).map(([id, d]) => this.info(id, d))
      case 'groups': {
        const { db } = this.doc(r.doc)
        return groupViews(db)
      }
      case 'icons': {
        const { db } = this.doc(r.doc)
        return customIconList(db)
      }
      case 'entries': {
        const { db } = this.doc(r.doc)
        // A group that is gone: a search covers the whole database, a listing shows nothing (as the window did).
        const group = r.group === null ? undefined : findGroup(db, r.group)
        const found = r.query.trim() ? searchEntries(db, r.query, r.options, group) : r.group === null ? db.getDefaultGroup().entries : (group?.entries ?? [])
        const shared = sharedEntries(db)
        const refs = new FieldRefs(db)
        return found.map((e) => entryRow(db, e, shared, refs))
      }
      case 'rows': {
        const { db } = this.doc(r.doc)
        const bin = recycleBin(db)
        const group = r.group === null ? undefined : findGroup(db, r.group)
        const binShown = !!group && isInside(group, bin)
        const byId = new Map<string, Entry>()
        for (const e of db.getDefaultGroup().allEntries()) if (binShown || !isInside(e, bin)) byId.set(e.uuid.id, e)
        const shared = sharedEntries(db)
        const refs = new FieldRefs(db)
        return r.ids.flatMap((id) => {
          const e = byId.get(id)
          return e ? [entryRow(db, e, shared, refs)] : []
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
      case 'overview':
        return overviewOf(this.doc(r.doc).db, r.used)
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
        return new FieldRefs(this.doc(r.doc).db).text(item, r.field)
      }
      case 'forClipboard': {
        const entry = this.entry(r.doc, r.entry)
        const item = r.version === null ? entry : entry.history[r.version]
        if (!item || !item.fields.has(r.field)) throw new Refusal('unknown-item')
        const read = new FieldRefs(this.doc(r.doc).db).read(item, r.field)
        return { text: read.text, secret: isHidden(item, r.field, read.secret), ...(read.secret ? { viaSecret: true } : {}) }
      }
      case 'totp': {
        const totp = new FieldRefs(this.doc(r.doc).db).totp(this.entry(r.doc, r.entry))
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
          keepOfferedIcon(db, r.draft.customIcon)
          await applyEntryDraft(db, entry, r.draft)
          entry.history = []
          insertNew(db, entry)
          this.pending.delete(r.id)
          U.record(r.doc, U.created(db, t('undo.addEntry'), [entry]))
          return true
        }
        const before = entrySnapshot(entry)
        keepOfferedIcon(db, r.draft.customIcon)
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
          keepOfferedIcon(db, r.draft.customIcon)
          applyGroupDraft(group, r.draft)
          insertNew(db, group)
          this.pending.delete(r.id)
          U.record(r.doc, U.created(db, t('undo.addGroup'), [group]))
          return true
        }
        const before = groupDraft(group)
        keepOfferedIcon(db, r.draft.customIcon)
        applyGroupDraft(group, r.draft)
        U.record(r.doc, U.groupEdited(t('undo.edit'), group, before))
        return true
      }
      case 'newEntry': {
        const { db } = this.doc(r.doc)
        const target = this.target(db, r.group)
        let entry: Entry
        if (r.template === null) {
          entry = newEntry(db, target)
          if (r.groupIcon) {
            entry.icon = target.icon ?? entry.icon
            entry.customIcon = target.customIcon
          }
        } else {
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
      case 'delete': {
        const { db } = this.doc(r.doc)
        const items = itemsOf(db, r.kind, r.ids)
        if (!items.length) return null
        const parent = items[0].parentGroup
        U.record(
          r.doc,
          U.moving(db, t('undo.delete'), items, () => {
            for (const item of items) removeItem(db, item)
          })
        )
        return parent?.uuid.id ?? db.getDefaultGroup().uuid.id
      }
      case 'emptyBin':
        return emptyRecycleBin(this.doc(r.doc).db)
      case 'move': {
        const { db } = this.doc(r.doc)
        const target = findGroup(db, r.target)
        if (!target) return false
        const all = itemsOf(db, r.kind, r.ids)
        if (r.kind === 'group') {
          let placed = false
          const step = all.length ? U.moving(db, t('undo.move'), all, () => (placed = placeGroups(db, all as Group[], target, r.place))) : null
          if (placed) U.record(r.doc, step)
          return placed
        }
        const items = all.filter((item) => item.parentGroup !== target)
        if (!items.length) return false
        U.record(
          r.doc,
          U.moving(db, t('undo.move'), items, () => {
            for (const item of items) db.move(item, target)
          })
        )
        return true
      }
      case 'moveGroupBy': {
        const { db } = this.doc(r.doc)
        const group = findGroup(db, r.group)
        if (!group) return false
        let moved = false
        const step = U.moving(db, t('undo.move'), [group], () => (moved = moveGroupBy(db, group, r.delta)))
        if (moved) U.record(r.doc, step)
        return moved
      }
      case 'retag': {
        const { db } = this.doc(r.doc)
        const bin = recycleBin(db)
        const label = t(r.add.length ? 'undo.addTag' : 'undo.removeTag')
        const steps: U.Step[] = []
        for (const entry of r.ids.flatMap((id) => findEntry(db, id) ?? [])) {
          const next = isInside(entry, bin) ? null : changedTags(entry.tags, r.add, r.remove)
          if (!next) continue
          const before = entrySnapshot(entry)
          setEntryTags(db, entry, next)
          steps.push(U.entryEdited(db, label, entry, before))
        }
        U.record(r.doc, U.together(label, steps))
        return steps.length
      }
      case 'browserSites': {
        const { db } = this.doc(r.doc)
        const entry = findEntry(db, r.entry)
        if (!entry) return []
        return browserSites(db, entry, [...new Set(B.entryUrls(entry, new FieldRefs(db)).map(B.hostOf).filter(Boolean))], r.decisions)
      }
      case 'browserRevoke': {
        const { db } = this.doc(r.doc)
        const entry = findEntry(db, r.entry)
        if (!entry || isInside(entry, recycleBin(db))) return false
        const o = browserOptions(entry)
        if (!o.allow.includes(r.host) && !o.deny.includes(r.host)) return false
        const before = entrySnapshot(entry)
        pushHistory(entry)
        setBrowserOptions(entry, { ...o, allow: o.allow.filter((h) => h !== r.host), deny: o.deny.filter((h) => h !== r.host) })
        entry.times.update()
        trimHistory(db, entry)
        U.record(r.doc, U.entryEdited(db, t('undo.revokeSite'), entry, before))
        return true
      }
      case 'tagged': {
        const { db } = this.doc(r.doc)
        const bin = recycleBin(db)
        return [...db.getDefaultGroup().allEntries()].filter((e) => !isInside(e, bin) && hasTag(e.tags, r.tag)).map((e) => e.uuid.id)
      }
      case 'pin': {
        const { db } = this.doc(r.doc)
        const q = r.query.trim()
        if (!q) return false
        if (isPinned(db, q)) unpinSearch(db, q)
        else pinSearch(db, q, r.options)
        return isPinned(db, q)
      }
      case 'namePin': {
        const { db } = this.doc(r.doc)
        if (!isPinned(db, r.query)) return false
        namePinnedSearch(db, r.query, r.name)
        return true
      }
      case 'copyItems': {
        const { db } = this.doc(r.doc)
        const found = itemsOf(db, r.kind, r.ids)
        // The root and the recycle bin aren't copied.
        if (r.kind === 'group' && (r.ids.length !== 1 || !found.length)) return 0
        this.copied = { doc: r.doc, db, items: found.map((item) => (item instanceof kdbxweb.KdbxGroup ? cloneGroup(item) : cloneEntry(item))) }
        return found.length
      }
      case 'copied':
        return this.copied?.items.length ?? 0
      case 'paste': {
        const { db } = this.doc(r.doc)
        const clip = this.copied
        if (!clip?.items.length) return null
        const target = this.target(db, r.group)
        // Between databases, attachments and custom icons come along.
        const copies = clip.items.map((item) =>
          clip.db !== db ? importItem(db, clip.db, item, target) : item instanceof kdbxweb.KdbxGroup ? cloneGroup(item, target) : cloneEntry(item, target)
        )
        U.record(r.doc, U.created(db, t('undo.paste'), copies))
        const pasted: Pasted = { kind: copies[0] instanceof kdbxweb.KdbxGroup ? 'group' : 'entry', ids: copies.map((c) => c.uuid.id), group: target.uuid.id }
        return pasted
      }
      case 'duplicate': {
        const { db } = this.doc(r.doc)
        const item = r.kind === 'entry' ? findEntry(db, r.id) : findGroup(db, r.id)
        if (!item || item === db.getDefaultGroup() || item === recycleBin(db)) return null
        const copy = duplicateItem(item)
        if (!copy) return null
        U.record(r.doc, U.created(db, t('undo.duplicate'), [copy]))
        return copy.uuid.id
      }
      case 'addIcon': {
        const { db } = this.doc(r.doc)
        return (r.reuse ? findCustomIcon(db, r.data) : null) ?? addCustomIcon(db, r.data, r.name)
      }
      case 'deleteIcon':
        removeCustomIcon(this.doc(r.doc).db, r.id)
        return true
      case 'suggestedIcons':
        return suggestedIconList()
      case 'offerIcon':
        offerIcon(r.icon)
        return true
      case 'offeredIcon':
        return offeredIcon(r.id)
      case 'iconUsage':
        return customIconUsage(this.doc(r.doc).db, r.id)
      case 'restoreVersion': {
        const { db } = this.doc(r.doc)
        const entry = this.entry(r.doc, r.entry)
        if (!entry.history[r.index]) throw new Refusal('unknown-item')
        const before = entrySnapshot(entry)
        restoreHistory(db, entry, r.index)
        U.record(r.doc, U.entryEdited(db, t('undo.restoreVersion'), entry, before))
        return true
      }
      case 'deleteVersion': {
        const entry = this.entry(r.doc, r.entry)
        const version = entry.history[r.index]
        if (!version) throw new Refusal('unknown-item')
        deleteHistory(entry, r.index)
        U.record(r.doc, U.versionDeleted(t('undo.deleteVersion'), entry, r.index, version))
        return true
      }
      case 'makeTemplate': {
        const { db } = this.doc(r.doc)
        const entry = this.entry(r.doc, r.entry)
        let template: Entry | undefined
        if (r.keep) {
          template = Tpl.copyAsTemplate(db, entry)
          if (template) U.record(r.doc, U.created(db, t('undo.template'), [template]))
        } else {
          // Its values change (a version goes into the history), then it moves to the templates group.
          const before = entrySnapshot(entry)
          const at = U.placesOf(db, [entry])
          template = Tpl.convertToTemplate(db, entry)
          if (template) U.record(r.doc, U.together(t('undo.template'), [U.entryEdited(db, '', entry, before), U.movedSince(db, '', at)]))
        }
        return template?.parentGroup ? { id: template.uuid.id, group: template.parentGroup.uuid.id } : null
      }
      case 'undo': {
        this.doc(r.doc)
        const shown = r.redo ? U.redoStep(r.doc) : U.undoStep(r.doc)
        const group = shown ? (shown.kind === 'group' ? (shown.item as Group) : shown.item.parentGroup) : undefined
        const ancestors: string[] = []
        for (let g = group?.parentGroup; g; g = g.parentGroup) ancestors.push(g.uuid.id)
        const undone: Undone = {
          done: shown !== undefined,
          shown: shown && group ? { kind: shown.kind, id: shown.item.uuid.id, group: group.uuid.id, ancestors } : null
        }
        return undone
      }
      case 'undoLabels':
        return U.nextLabels(r.doc)
      case 'deletesPermanently': {
        const { db } = this.doc(r.doc)
        const items = itemsOf(db, r.kind, r.ids)
        return items.every((item) => deletesPermanently(db, item))
      }
      case 'itemsInfo': {
        const { db } = this.doc(r.doc)
        const refs = new FieldRefs(db)
        return itemsOf(db, r.kind, r.ids).map(
          (item): ItemInfo => ({
            id: item.uuid.id,
            name: item instanceof kdbxweb.KdbxGroup ? (item.name ?? '') : refs.shown(item, StdField.Title),
            permanent: deletesPermanently(db, item)
          })
        )
      }
      case 'refSources': {
        const refs = new FieldRefs(this.doc(r.doc).db)
        return refs
          .sources()
          .filter((e) => e.uuid.id !== r.except)
          .map((e) => refSource(e, refs))
      }
      case 'refMake':
        return new FieldRefs(this.doc(r.doc).db).make(this.entry(r.doc, r.entry), r.field, r.by)
      case 'refPreview':
        return refPreview(new FieldRefs(this.doc(r.doc).db), r.entry, r.field, r.text)
      case 'referrers': {
        const { db } = this.doc(r.doc)
        return new FieldRefs(db).referrers(itemsOf(db, r.kind, r.ids).filter((item) => !isInside(item, recycleBin(db)))).length
      }
      case 'language':
        setLanguage(r.setting, r.systemLocale)
        return true
      case 'ancestors': {
        const { db } = this.doc(r.doc)
        const item = r.kind === 'entry' ? findEntry(db, r.id) : findGroup(db, r.id)
        if (!item) throw new Refusal('unknown-item')
        const ids: string[] = []
        for (let g = item.parentGroup; g; g = g.parentGroup) ids.push(g.uuid.id)
        return ids
      }
      case 'copyMenu': {
        const e = this.entry(r.doc, r.entry)
        const refs = new FieldRefs(this.doc(r.doc).db)
        const facts: CopyMenuFacts = {
          userName: !!fieldText(e, StdField.UserName),
          password: !!fieldText(e, StdField.Password),
          totp: !!refs.totp(e),
          url: !!fieldText(e, StdField.URL),
          fields: copyableFields(e)
        }
        return facts
      }
      case 'entryMenu': {
        const { db } = this.doc(r.doc)
        const entries = r.ids.flatMap((id) => findEntry(db, id) ?? [])
        const refs = new FieldRefs(db)
        const known = allTags(db).map((c) => c.tag)
        const some = (tag: string): boolean => entries.some((e) => hasTag(e.tags, tag))
        // A menu holds at most 40 items: the tags the entries have come first; New Tag… offers all of them.
        const shown = [...known.filter(some), ...known.filter((k) => !some(k))].slice(0, 36).sort((a, b) => a.localeCompare(b))
        const [e] = entries
        const facts: EntryMenuFacts = {
          found: entries.length,
          permanent: entries.length > 0 && entries.every((x) => deletesPermanently(db, x)),
          tags: shown.map((tag) => ({ tag, all: entries.length > 0 && entries.every((x) => hasTag(x.tags, tag)), some: some(tag) })),
          tagged: r.tag !== null && some(r.tag),
          one:
            entries.length === 1
              ? {
                  userName: !!fieldText(e, StdField.UserName),
                  password: !!fieldText(e, StdField.Password),
                  totp: !!refs.totp(e),
                  url: refs.shown(e, StdField.URL),
                  // One in the recycle bin is never found.
                  reference: isInside(e, recycleBin(db)) ? null : { Title: referenceTo(e, 'Title'), UserName: referenceTo(e, 'UserName'), Password: referenceTo(e, 'Password'), URL: referenceTo(e, 'URL'), Notes: referenceTo(e, 'Notes') },
                  autoType: autoTypeEnabled(e),
                  passkey: hasPasskey(e),
                  shared: shareLinkOf(db, 'entry', e) !== null,
                  canBeTemplate: Tpl.canBeTemplate(db, e),
                  templates: !!templatesGroup(db)
                }
              : null
        }
        return facts
      }
      case 'groupMenu': {
        const { db } = this.doc(r.doc)
        const group = findGroup(db, r.id)
        if (!group) throw new Refusal('unknown-item')
        const bin = recycleBin(db)
        const root = group === db.getDefaultGroup()
        const siblings = group.parentGroup ? childGroups(db, group.parentGroup).filter((g) => g !== bin) : []
        const i = siblings.indexOf(group)
        const facts: GroupMenuFacts = {
          root,
          bin: group === bin,
          inBin: isInside(group, bin),
          children: group.groups.length > 0,
          items: group.entries.length + group.groups.length,
          permanent: !root && deletesPermanently(db, group),
          up: i > 0,
          down: i >= 0 && i < siblings.length - 1,
          shared: shareLinkOf(db, 'group', group) !== null
        }
        return facts
      }
      case 'templateMenu': {
        const { db } = this.doc(r.doc)
        const target = findGroup(db, r.group) ?? db.getDefaultGroup()
        const items = Tpl.templateMenu(db)
        const view: TemplateMenuView = { items, target: !isInside(target, recycleBin(db)), group: templatesGroup(db)?.name ?? null }
        return view
      }
      case 'binContents': {
        const bin = recycleBin(this.doc(r.doc).db)
        return { entries: bin ? [...bin.allEntries()].length : 0, groups: bin ? [...bin.allGroups()].length - 1 : 0 }
      }
      case 'importLoad': {
        const token = crypto.randomUUID()
        const mine = [...this.imports].filter(([, held]) => held.owner === asking)
        for (const [old] of mine.slice(0, Math.max(0, mine.length - IMPORTS_PER_WINDOW + 1))) this.imports.delete(old)
        this.imports.set(token, { owner: asking, kind: r.kind, name: r.name, files: r.files })
        const loaded: ImportLoaded = { token, kind: r.kind, name: r.name, size: r.files.reduce((n, f) => n + f.data.byteLength, 0) }
        return loaded
      }
      case 'importPreview': {
        const file = this.loaded(r.token, asking)
        if (file.kind !== 'csv') throw new Refusal('bad-request')
        const table = readTable(file.files[0].data, r.options)
        const width = tableWidth(table)
        const mapping = r.mapping?.length === width ? r.mapping : suggestMapping(table.headers, width)
        const preview: CsvPreview = { options: table.options, headers: table.headers, rows: previewRows(table, mapping, PREVIEW_ROWS), total: table.rows.length, width, format: table.format, mapping }
        return preview
      }
      case 'importRead': {
        const file = this.loaded(r.token, asking)
        if (file.kind === 'csv') throw new Refusal('bad-request')
        const contents = (state: ImportContents['state'], refusal: ImportContents['refusal'] = null, read?: AppImport): ImportContents => ({
          state,
          refusal,
          entries: read?.kdbx ? kdbxCounts(read.kdbx).entries : (read?.entries.length ?? 0),
          groups: read?.kdbx ? kdbxCounts(read.kdbx).groups : read ? Math.max(groupCount(read.entries), read.groups?.length ?? 0) : 0,
          kinds: Object.entries(read?.kinds ?? {})
            .map(([kind, n]) => ({ kind, n }))
            .sort((a, b) => b.n - a.n),
          left: read?.kdbx ? { archived: 0, deleted: kdbxCounts(read.kdbx).deleted } : (read?.left ?? { archived: 0, deleted: 0 }),
          lost: read?.lost ?? { attachments: 0, passkeys: 0 }
        })
        try {
          file.read = await readApp(file.kind, file.files, r.password, t('import.noTitle'), r.keyFile)
          return contents('ready', null, file.read)
        } catch (err) {
          if (err instanceof NeedsPasswordError) return contents('needs-password')
          if (err instanceof WrongPasswordError) return contents('wrong-password')
          if (err instanceof ImportRefused) return contents('refused', err.reason)
          if (err instanceof SyntaxError || err instanceof TypeError || err instanceof RangeError) return contents('refused', 'not-format')
          throw err
        }
      }
      case 'importRun': {
        const { db } = this.doc(r.doc)
        const file = this.loaded(r.token, asking)
        let entries: ImportedEntry[] = []
        let empty: number[] = []
        if (file.kind === 'csv') {
          if (!r.csv) throw new Refusal('bad-request')
          ;({ entries, empty } = rowsToEntries(readTable(file.files[0].data, r.csv.options), r.csv.mapping, t('import.noTitle')))
        } else {
          if (!file.read) throw new Refusal('bad-request')
          entries = file.read.entries
        }
        const parent = this.target(db, r.group)
        const name = t('import.groupName', { name: file.name })
        const source = file.read?.kdbx
        const made = source ? addKdbx(db, parent, name, source) : await addImported(db, parent, name, entries, file.read?.groups)
        U.record(r.doc, U.created(db, t('undo.import'), [made.group]))
        this.imports.delete(r.token)
        const summary: ImportSummary = { group: made.group.uuid.id, entries: source ? kdbxCounts(source).entries : entries.length, groups: made.groups, skipped: empty.map((row) => ({ row, reason: 'empty' })), duplicates: made.duplicates, inClear: file.kind === 'csv' || !file.read?.encrypted }
        return summary
      }
      case 'exportCount':
        return this.exported(r.doc, () => exportCount(this.doc(r.doc).db, r.options))
      case 'exportData': {
        const { db } = this.doc(r.doc)
        const text = await this.exported(r.doc, async () => (r.options.format === 'csv' ? toCsv(db, r.options) : r.options.format === 'xml1' ? toKeePass1Xml(db, r.options) : await toKeePass2Xml(db, r.options)))
        return { data: new TextEncoder().encode(text).buffer, entries: exportCount(db, r.options).entries }
      }
      case 'checkKey': {
        const { db } = this.doc(r.doc)
        const mine = new Uint8Array(exportKey(db))
        let given: Uint8Array
        if (r.key) given = new Uint8Array(r.key)
        else {
          const credentials = makeCredentials(r.password ?? '', r.keyFile)
          await credentials.ready
          given = new Uint8Array(exportKey(credentials))
        }
        const same = mine.length === given.length && mine.every((b, i) => b === given[i])
        mine.fill(0)
        given.fill(0)
        return same
      }
      case 'exportKept': {
        const { db } = this.doc(r.doc)
        const entry = db.createEntry(db.getDefaultGroup())
        entry.fields.set(StdField.Title, t('export.keptTitle', { file: r.file, date: new Date().toLocaleDateString() }))
        entry.fields.set(StdField.Password, kdbxweb.ProtectedValue.fromString(r.password))
        entry.fields.set(StdField.Notes, t('export.keptNotes', { path: r.path }))
        U.record(r.doc, U.created(db, t('undo.exportKept'), [entry]))
        return entry.uuid.id
      }
      case 'passkeysLoad': {
        const files: PasskeyFile[] = []
        const shown: PasskeysLoaded['files'] = []
        for (const f of r.files) {
          let problem: PasskeyFileProblem | null = f.problem
          if (f.data && !problem) {
            try {
              const p = await readPasskeyFile(f.data)
              files.push(p)
              shown.push({ name: f.name, relyingParty: p.relyingParty, username: p.username, problem: null })
              continue
            } catch (err) {
              if (!(err instanceof PasskeyFileError)) throw err
              problem = err.problem
            }
          }
          shown.push({ name: f.name, relyingParty: '', username: '', problem: problem ?? 'unreadable' })
        }
        const token = crypto.randomUUID()
        const mine = [...this.passkeys].filter(([, held]) => held.owner === asking)
        for (const [old] of mine.slice(0, Math.max(0, mine.length - IMPORTS_PER_WINDOW + 1))) this.passkeys.delete(old)
        if (files.length) this.passkeys.set(token, { owner: asking, files })
        const loaded: PasskeysLoaded = { token, files: shown }
        return loaded
      }
      case 'passkeysRun': {
        const held = this.passkeys.get(r.token)
        if (!held || (asking !== null && held.owner !== asking)) throw new Refusal('unknown-item')
        const { db } = this.doc(r.doc)
        let done: PasskeysImported
        if (r.entry !== null) {
          // One passkey onto an entry: the dialog asked first if it had one.
          if (held.files.length !== 1) throw new Refusal('bad-request')
          const entry = this.entry(r.doc, r.entry)
          const replaced = hasPasskey(entry)
          const before = entrySnapshot(entry)
          putPasskey(entry, held.files[0])
          U.record(r.doc, U.entryEdited(db, t('undo.importPasskey'), entry, before))
          done = { entries: [entry.uuid.id], group: null, replaced }
        } else {
          const group = this.target(db, r.group)
          const made = held.files.map((p) => addPasskeyEntry(db, group, p))
          U.record(r.doc, U.created(db, t('undo.importPasskey'), made))
          done = { entries: made.map((e) => e.uuid.id), group: group.uuid.id, replaced: false }
        }
        this.passkeys.delete(r.token)
        return done
      }
      case 'passkeysDrop':
        if (this.passkeys.get(r.token)?.owner === asking || asking === null) this.passkeys.delete(r.token)
        return true
      case 'passkeyFile': {
        const entry = this.entry(r.doc, r.entry)
        const text = writePasskeyFile(entry)
        if (text === null) throw new Refusal('unknown-item')
        return { name: passkeyFileName(entry), text }
      }
      case 'shareBuild': {
        const { db, name } = this.doc(r.doc)
        const items = itemsOf(db, r.kind, r.ids)
        if (!items.length) throw new Refusal('unknown-item')
        const one = items.length === 1 ? items[0] : null
        const title =
          r.kind === 'group'
            ? (one as Group).name || db.meta.name || name
            : one
              ? new FieldRefs(db).shown(one as Entry, StdField.Title) || t('new.entry')
              : t('share.entriesTitle', { n: items.length })
        const key = crypto.getRandomValues(new Uint8Array(LINK_KEY_BYTES))
        try {
          const built = buildShare(db, r.kind === 'group' ? [items[0]] : items, { title, attachments: r.attachments, ...(r.exclude ? { exclude: r.exclude } : {}) }, key.slice().buffer, r.password)
          // Only entries from the recycle bin: nothing to share.
          if (r.kind === 'entry' && !built.entries) throw new Refusal('unknown-item')
          const value: ShareBuilt = { data: await saveDatabase(built.db), key: key.slice().buffer, entries: built.entries, title }
          return value
        } finally {
          key.fill(0)
        }
      }
      case 'shareRefs': {
        const { db } = this.doc(r.doc)
        return shareRefs(db, itemsOf(db, r.kind, r.ids), r.exclude ?? undefined)
      }
      case 'shareRecord':
        addShare(this.doc(r.doc).db, r.record)
        return true
      case 'shareToken':
        return shareRecord(this.doc(r.doc).db, r.id) ?? null
      case 'shareForget':
        return removeShare(this.doc(r.doc).db, r.id)
      case 'shareIds':
        return shareIdsToCheck(this.doc(r.doc).db)
      case 'shareStatus':
        setShareStatuses(r.statuses)
        return true
      case 'shares':
        return sharesOf(this.doc(r.doc).db, r.kind, r.id)
      case 'shareLink': {
        const { db } = this.doc(r.doc)
        const item = r.kind === 'entry' ? findEntry(db, r.id) : findGroup(db, r.id)
        return item ? shareLinkOf(db, r.kind, item) : null
      }
      case 'importDrop':
        if (this.imports.get(r.token)?.owner === asking || asking === null) this.imports.delete(r.token)
        return true
      default: {
        // Every request the checks let through has its case: the compiler says so.
        const unhandled: never = r
        void unhandled
        throw new Refusal('bad-request')
      }
    }
  }
}
