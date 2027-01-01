/**
 * Answers requests from the KeePassXC-Browser extension, in the vault engine (CR-057). The main process has
 * already decrypted them, checked the session keys and made sure a database is open; this decides what the
 * extension may see, asking the user (through the window) when needed.
 */
import type { BrowserReply, BrowserRequest } from '@shared/api'
import type { BrowserEffects, BrowserQuestion } from '@shared/engine'
import * as B from '../kdbx/browser'
import { decisionId, type Decisions } from '../kdbx/browserAccess'
import * as K from '../kdbx/database'
import { FieldRefs, hasReference } from '../kdbx/fieldRefs'
import * as P from '../kdbx/passkey'

// Error codes of the KeePassXC-Browser protocol.
const DATABASE_NOT_OPENED = 1
const ACTION_CANCELLED_OR_DENIED = 6
const ASSOCIATION_FAILED = 8
const INCORRECT_ACTION = 12
const NO_URL_PROVIDED = 14
const NO_LOGINS_FOUND = 15
const CANNOT_CREATE_NEW_GROUP = 17
const NO_VALID_UUID_PROVIDED = 18
const ACCESS_TO_ALL_ENTRIES_DENIED = 19
const CANNOT_USE_REFERENCES = 34

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const fail = (error: number): BrowserReply => ({ error })
/** Passkey errors go inside the reply, where the extension reads them to tell the page why. */
const passkeyFail = (errorCode: number): BrowserReply => ({ params: { response: { errorCode } } })

/** The keys the extension says it holds, for databases it was connected to. */
function keyList(message: Record<string, unknown>): { id: string; key: string }[] {
  const keys = Array.isArray(message.keys) ? message.keys : []
  return keys
    .filter((k): k is { id: unknown; key: unknown } => !!k && typeof k === 'object')
    .map((k) => ({ id: str(k.id), key: str(k.key) }))
    .filter((k) => k.id && k.key)
}

export type BrowserDoc = { id: string; db: K.Kdbx; name: string; readOnly: boolean }

/** What a browser request runs with. */
export interface BrowserContext {
  request: BrowserRequest
  /** The unlocked databases, the active tab's first. */
  docs: BrowserDoc[]
  /** Access answers remembered on this computer. */
  decisions: Decisions
  /** Expired entries go to the extension too (CR-060). */
  expired: boolean
  /** Access to logins is given without asking (CR-069); the answers remembered as denied still count. */
  autoAllow: boolean
  /** Asks the user; the answer is not checked yet. */
  ask(question: BrowserQuestion): Promise<unknown>
  /** False once the user locked or closed this database while we waited for an answer. */
  stillOpen(doc: BrowserDoc): boolean
}

export const noEffects = (): BrowserEffects => ({ changed: [], decided: null, saved: null, generated: null, lock: null, allowed: null, used: [] })

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
/** A name, an id or a password chosen by the user, or null: anything else is a refusal. */
const textOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null)

/**
 * Answers one request of the extension. What the window must do afterwards (save, remember) is in `effects`.
 * The answers the window gives are checked here: a wrong one counts as "no".
 */
export async function runBrowser(ctx: BrowserContext): Promise<{ reply: BrowserReply; effects: BrowserEffects }> {
  const effects = noEffects()
  const reply = await handle(ctx, effects).catch((err: unknown) => {
    console.error('Browser request failed:', err)
    return fail(ACTION_CANCELLED_OR_DENIED)
  })
  return { reply, effects }
}

async function handle(ctx: BrowserContext, effects: BrowserEffects): Promise<BrowserReply> {
  const { request, docs, stillOpen } = ctx
  type Doc = BrowserDoc
  /** Made each time: the database may change while a question is open. */
  const refsOf = (d: Doc): FieldRefs => new FieldRefs(d.db)
  const changed = (d: Doc): void => {
    if (!effects.changed.includes(d.id)) effects.changed.push(d.id)
  }
  // Several databases can be open: the active tab answers questions about "the" database
  // (hash, connecting, groups), and logins are looked up in every unlocked one.
  const active = docs[0]
  if (!active) return fail(DATABASE_NOT_OPENED)
  const m = request.message
  // KeePassHelper lists no key just after connecting: the one it connected with counts (CR-087).
  const keys = Array.isArray(m.keys) ? keyList(m) : request.connections
  const connected = docs.filter((d) => B.isConnected(d.db, keys))
  // The session may be connected to another database than the one concerned (tab switch, removed connection).
  const proven = (d: Doc): boolean => B.isConnected(d.db, request.connections)
  // The extension knows databases by their hash, and counts itself connected only to the one whose hash it was
  // last given. When every unlocked database is searched (more than one here), it is given the hash of one it is
  // connected to, the active tab's first: an active tab that isn't connected doesn't turn it off while the others
  // still answer. Only when none is connected is it given the active tab's, which it can then connect to.
  const hashes = await Promise.all(docs.map((d) => B.databaseHash(d.db)))
  const hashOf = (d: Doc): string => hashes[docs.indexOf(d)]
  let shown = active
  if (docs.length > 1) {
    if (request.action === 'get-databasehash') {
      const known = Array.isArray(m.connectedKeys) ? m.connectedKeys.filter((k): k is string => typeof k === 'string') : []
      const knownDocs = docs.filter((d) => known.includes(hashOf(d)))
      // The extension may still remember a database whose connection was removed: prefer one that the session
      // proved, then one that still holds a connection.
      shown = knownDocs.find(proven) ?? knownDocs.find((d) => B.browserConnections(d.db).length > 0) ?? active
    } else if (request.action === 'test-associate') {
      shown = docs.find((d) => !!str(m.id) && B.connectionKey(d.db, str(m.id)) === str(m.key)) ?? active
    } else if (request.action !== 'associate') {
      // Connecting is always to the active tab's database.
      shown = docs.find(proven) ?? active
    }
  }
  const hash = hashOf(shown)
  const ok = (params: Record<string, unknown> = {}, doc: Doc = active): BrowserReply =>
    stillOpen(doc) ? { params: { hash, ...params } } : fail(DATABASE_NOT_OPENED)

  switch (request.action) {
    case 'get-databasehash':
      return ok()

    case 'associate': {
      // Connecting writes the connection into the database (CR-047: not into a read-only one).
      if (active.readOnly) return fail(ACTION_CANCELLED_OR_DENIED)
      const name = textOrNull(
        await ctx.ask({ type: 'associate', database: active.db.meta.name || '', taken: B.browserConnections(active.db).map((c) => c.id) })
      )?.trim()
      if (!name || !stillOpen(active)) return fail(ACTION_CANCELLED_OR_DENIED)
      B.addConnection(active.db, name, str(m.idKey) || str(m.key))
      changed(active)
      return ok({ id: name })
    }

    case 'test-associate': {
      const id = str(m.id)
      const key = str(m.key)
      if (!id || !key) return fail(DATABASE_NOT_OPENED)
      if (B.connectionKey(shown.db, id) !== key) return fail(ASSOCIATION_FAILED)
      return ok({ id }, shown)
    }

    case 'get-logins': {
      const url = str(m.url)
      if (!url) return fail(NO_URL_PROVIDED)
      if (!connected.length) return fail(ASSOCIATION_FAILED)
      const found = await Promise.all(connected.map(async (d) => ({ doc: d, ...(await B.findLogins(d.db, url, str(m.submitUrl), ctx.decisions, ctx.expired, m.httpAuth === true || m.httpAuth === 'true')) })))
      if (!found.every((f) => stillOpen(f.doc))) return fail(DATABASE_NOT_OPENED)
      const entries = found.flatMap((f) => f.allowed.map((e) => ({ e, doc: f.doc as Doc })))
      const toConfirm = found.flatMap((f) => f.toConfirm.map((e) => ({ e, doc: f.doc })))
      const { siteHost, formHost } = found[0]
      if (toConfirm.length && ctx.autoAllow) {
        // Given without asking, and not remembered: the option may be turned off again.
        const open = toConfirm.filter(({ doc }) => stillOpen(doc))
        entries.push(...open.map(({ e, doc }) => ({ e, doc: doc as Doc })))
        if (open.length) effects.allowed = { site: siteHost || url, logins: open.length }
      } else if (toConfirm.length) {
        const given = await ctx.ask({
          type: 'access',
          site: siteHost || url,
          entries: toConfirm.map(({ e, doc }) => ({
            id: `${doc.id}:${e.uuid.id}`,
            title: refsOf(doc).shown(e, K.StdField.Title),
            username: refsOf(doc).shown(e, K.StdField.UserName),
            database: docs.length > 1 ? doc.name : undefined,
            ...(K.isExpired(e) ? { expired: true } : {})
          }))
        })
        const answer =
          isRecord(given) && isStrings(given.allow) && isStrings(given.deny) && typeof given.remember === 'boolean'
            ? { allow: given.allow, deny: given.deny, remember: given.remember }
            : null
        if (answer) {
          const hosts = [siteHost, formHost].filter(Boolean)
          // Remembered on this computer: the database isn't changed.
          const decided: Decisions = {}
          for (const { e, doc } of toConfirm) {
            if (!stillOpen(doc)) continue
            const key = `${doc.id}:${e.uuid.id}`
            const allow = answer.allow.includes(key)
            if (allow) entries.push({ e, doc })
            if (answer.remember && (allow || answer.deny.includes(key))) {
              for (const host of hosts) decided[await decisionId(doc.db, e, host)] = allow
            }
          }
          if (answer.remember) effects.decided = decided
        }
        if (!entries.length) return fail(ACCESS_TO_ALL_ENTRIES_DENIED)
      }
      if (!entries.length) return fail(NO_LOGINS_FOUND)
      const logins = await Promise.all(entries.map(({ e, doc }) => B.loginJson(e, refsOf(doc))))
      // Locked while we waited for the answer: its logins must not leave.
      if (!found.every((f) => stillOpen(f.doc))) return fail(DATABASE_NOT_OPENED)
      for (const { e, doc } of entries) B.releaseEntry(doc.db, keys, e)
      // Several: the browser doesn't say which one the user takes.
      if (entries.length === 1) effects.used = [entries[0].e.uuid.id]
      return { params: { hash, count: logins.length, entries: logins, id: str(m.id) } }
    }

    case 'set-login': {
      const url = str(m.url)
      if (!url) return fail(NO_URL_PROVIDED)
      const allowed = docs.filter(proven)
      if (!allowed.length) return fail(ASSOCIATION_FAILED)
      const login = str(m.login)
      const password = str(m.password)
      if (hasReference(login) || hasReference(password)) return fail(CANNOT_USE_REFERENCES)
      const result = { count: null, entries: null }
      const uuid = str(m.uuid)
      if (!uuid) {
        // New logins go to the active database when it is connected, else the first connected one;
        // never to a read-only one (CR-047).
        const writable = allowed.filter((d) => !d.readOnly)
        if (!writable.length) return fail(ACTION_CANCELLED_OR_DENIED)
        const target = writable.find((d) => d.id === active.id) ?? writable[0]
        B.addLogin(target.db, { url, login, password, groupUuid: target === active ? str(m.groupUuid) || undefined : undefined })
        effects.saved = password
        changed(target)
        return ok({ ...result, error: 'success' }, target)
      }
      const owner = allowed.map((d) => ({ doc: d, entry: B.findEntryByHex(d.db, uuid) })).find((x) => x.entry)
      if (!owner?.entry) return fail(NO_VALID_UUID_PROVIDED)
      const { doc, entry } = owner
      if (doc.readOnly) return fail(ACTION_CANCELLED_OR_DENIED)
      const confirmed =
        (await ctx.ask({
          type: 'update-login',
          title: refsOf(doc).shown(entry, K.StdField.Title),
          oldLogin: refsOf(doc).shown(entry, K.StdField.UserName),
          login
        })) === true
      if (!stillOpen(doc)) return fail(DATABASE_NOT_OPENED)
      if (!confirmed) return ok({ ...result, error: 'error' }, doc)
      effects.saved = password
      if (B.updateLogin(entry, login, password, refsOf(doc))) {
        K.trimHistory(doc.db, entry)
        changed(doc)
      }
      return ok({ ...result, error: 'success' }, doc)
    }

    case 'generate-password': {
      const password = textOrNull(await ctx.ask({ type: 'generate' }))
      if (!password) return fail(ACTION_CANCELLED_OR_DENIED)
      // Kept until the extension saves a login with it (CR-050).
      effects.generated = password
      return { params: { hash, password } }
    }

    case 'get-database-groups':
      if (!proven(active)) return fail(ASSOCIATION_FAILED)
      return ok({ defaultGroup: B.BROWSER_GROUP_NAME, defaultGroupAlwaysAllow: false, groups: { groups: B.groupTree(active.db) } })

    case 'create-new-group': {
      if (!proven(active)) return fail(ASSOCIATION_FAILED)
      const path = str(m.groupName).trim()
      if (!path) return fail(CANNOT_CREATE_NEW_GROUP)
      const existing = B.findGroupByPath(active.db, path)
      if (existing) return ok({ name: existing.name ?? '', uuid: B.uuidHex(existing.uuid) })
      if (active.readOnly) return fail(CANNOT_CREATE_NEW_GROUP)
      const confirmed = (await ctx.ask({ type: 'create-group', path })) === true
      if (!stillOpen(active)) return fail(DATABASE_NOT_OPENED)
      if (!confirmed) return fail(ACTION_CANCELLED_OR_DENIED)
      const group = B.createGroupPath(active.db, path)
      changed(active)
      return ok({ name: group.name ?? '', uuid: B.uuidHex(group.uuid) })
    }

    case 'lock-database':
      // The window saves pending changes first, like the idle lock, and locks after replying.
      effects.lock = active.id
      return ok()

    case 'get-totp': {
      const allowed = docs.filter(proven)
      if (!allowed.length) return fail(ASSOCIATION_FAILED)
      for (const doc of allowed) {
        const totp = await B.codeFor(doc.db, request.connections, str(m.uuid), ctx.expired)
        if (!totp) continue
        const entry = B.findEntryByHex(doc.db, str(m.uuid))
        if (entry) effects.used = [entry.uuid.id]
        return ok({ totp }, doc)
      }
      // An empty code: the extension says there is none. It doesn't tell a missing entry from a refused one.
      return ok({ totp: '' })
    }

    case 'passkeys-register':
    case 'passkeys-get': {
      const publicKey = m.publicKey
      if (!publicKey || typeof publicKey !== 'object' || Array.isArray(publicKey) || !Object.keys(publicKey).length) {
        return passkeyFail(P.PASSKEY_ERR.EMPTY_PUBLIC_KEY)
      }
      if (!connected.length) return fail(ASSOCIATION_FAILED)
      const name = (doc: Doc): string | undefined => (docs.length > 1 ? doc.name : undefined)
      try {
        if (request.action === 'passkeys-register') {
          const req = P.readRegister(publicKey as Record<string, unknown>, m.origin)
          if (connected.some((d) => P.isExcluded(d.db, req))) return passkeyFail(P.PASSKEY_ERR.CREDENTIAL_IS_EXCLUDED)
          // New passkeys go to the active database when it is connected, else the first connected one;
          // never to a read-only one (CR-047).
          const writable = connected.filter((d) => !d.readOnly)
          if (!writable.length) return passkeyFail(P.PASSKEY_ERR.REQUEST_CANCELED)
          const target = writable.find((d) => d.id === active.id) ?? writable[0]
          const logins = await B.findLogins(target.db, req.origin, '', ctx.decisions, ctx.expired)
          const candidates = P.registerCandidates(target.db, req, [...logins.allowed, ...logins.toConfirm])
          const given = await ctx.ask({
            type: 'passkey-register',
            site: req.rpId,
            username: req.userName,
            database: name(target),
            entries: candidates.map((e) => ({
              id: e.uuid.id,
              title: refsOf(target).shown(e, K.StdField.Title),
              username: refsOf(target).shown(e, K.StdField.UserName),
              hasPasskey: P.hasPasskey(e)
            }))
          })
          const choice = isRecord(given) && (given.entryId === null || typeof given.entryId === 'string') ? { entryId: given.entryId } : null
          if (!stillOpen(target)) return fail(DATABASE_NOT_OPENED)
          if (!choice) return passkeyFail(P.PASSKEY_ERR.REQUEST_CANCELED)
          // The entry may have been deleted while the question was open.
          const entry = choice.entryId ? candidates.find((e) => e.uuid.id === choice.entryId && K.findEntry(target.db, e.uuid.id) === e) : undefined
          if (choice.entryId && !entry) return passkeyFail(P.PASSKEY_ERR.UNKNOWN_ERROR)
          const { response } = await P.register(target.db, req, entry ? { entry } : { group: P.passkeyGroup(target.db, str(m.groupName)) })
          if (entry) K.trimHistory(target.db, entry)
          changed(target)
          return ok({ response }, target)
        }

        const req = P.readGet(publicKey as Record<string, unknown>, m.origin)
        const found = connected.flatMap((doc) => P.getCandidates(doc.db, req).map((e) => ({ e, doc })))
        if (!found.length) return passkeyFail(P.PASSKEY_ERR.NO_LOGINS_FOUND)
        // Always asked, even with one passkey: the reply tells the site the user was verified.
        const picked = textOrNull(
          await ctx.ask({
            type: 'passkey-get',
            site: req.rpId,
            entries: found.map(({ e, doc }) => ({
              id: `${doc.id}:${e.uuid.id}`,
              title: refsOf(doc).shown(e, K.StdField.Title),
              username: P.passkeyInfo(e)?.username || refsOf(doc).shown(e, K.StdField.UserName),
              database: name(doc)
            }))
          })
        )
        if (!picked) return passkeyFail(P.PASSKEY_ERR.REQUEST_CANCELED)
        const pick = found.find(({ e, doc }) => `${doc.id}:${e.uuid.id}` === picked)
        if (!pick || !stillOpen(pick.doc)) return fail(DATABASE_NOT_OPENED)
        const response = await P.assert(pick.e, req)
        effects.used = [pick.e.uuid.id]
        return ok({ response }, pick.doc)
      } catch (err) {
        if (err instanceof P.PasskeyError) return passkeyFail(err.code)
        throw err
      }
    }

    default:
      return fail(INCORRECT_ACTION)
  }
}
