/**
 * Answers requests from the KeePassXC-Browser extension. The main process has already
 * decrypted them, checked the session keys and made sure a database is open; this
 * file decides what the extension may see, asking the user when needed.
 */
import type { BrowserReply, BrowserRequest } from '@shared/api'
import * as B from './kdbx/browser'
import * as K from './kdbx/database'
import { askBrowser, autoLock, browserChanged, useStore } from './store'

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

/** The keys the extension says it holds, for databases it was connected to. */
function keyList(message: Record<string, unknown>): { id: string; key: string }[] {
  const keys = Array.isArray(message.keys) ? message.keys : []
  return keys
    .filter((k): k is { id: unknown; key: unknown } => !!k && typeof k === 'object')
    .map((k) => ({ id: str(k.id), key: str(k.key) }))
    .filter((k) => k.id && k.key)
}

async function handle(request: BrowserRequest): Promise<BrowserReply> {
  const db = useStore.getState().db
  if (!db) return fail(DATABASE_NOT_OPENED)
  const m = request.message
  const hash = await B.databaseHash(db)
  /** False once the user locked or switched databases while we waited for an answer. */
  const stillOpen = (): boolean => useStore.getState().db === db
  const ok = (params: Record<string, unknown> = {}): BrowserReply => (stillOpen() ? { params: { hash, ...params } } : fail(DATABASE_NOT_OPENED))

  switch (request.action) {
    case 'get-databasehash':
      return ok()

    case 'associate': {
      const name = await askBrowser<string | null>((resolve) => ({ type: 'associate', resolve }))
      if (!name || !stillOpen()) return fail(ACTION_CANCELLED_OR_DENIED)
      B.addConnection(db, name, str(m.idKey) || str(m.key))
      browserChanged()
      return ok({ id: name })
    }

    case 'test-associate': {
      const id = str(m.id)
      const key = str(m.key)
      if (!id || !key) return fail(DATABASE_NOT_OPENED)
      if (B.connectionKey(db, id) !== key) return fail(ASSOCIATION_FAILED)
      return ok({ id })
    }

    case 'get-logins': {
      const url = str(m.url)
      if (!url) return fail(NO_URL_PROVIDED)
      if (!B.isConnected(db, keyList(m))) return fail(ASSOCIATION_FAILED)
      const found = B.findLogins(db, url, str(m.submitUrl))
      const entries = [...found.allowed]
      if (found.toConfirm.length) {
        const answer = await askBrowser<{ allow: string[]; deny: string[]; remember: boolean } | null>((resolve) => ({
          type: 'access',
          site: found.siteHost || url,
          entries: found.toConfirm.map((e) => ({
            id: e.uuid.id,
            title: K.fieldText(e, K.StdField.Title),
            username: K.fieldText(e, K.StdField.UserName)
          })),
          resolve
        }))
        if (!stillOpen()) return fail(DATABASE_NOT_OPENED)
        if (answer) {
          const hosts = [found.siteHost, found.formHost].filter(Boolean)
          const allowed = found.toConfirm.filter((e) => answer.allow.includes(e.uuid.id))
          const denied = found.toConfirm.filter((e) => answer.deny.includes(e.uuid.id))
          entries.push(...allowed)
          if (answer.remember && (allowed.length || denied.length)) {
            allowed.forEach((e) => B.rememberAccess(e, hosts, true))
            denied.forEach((e) => B.rememberAccess(e, hosts, false))
            browserChanged()
          }
        }
        if (!entries.length) return fail(ACCESS_TO_ALL_ENTRIES_DENIED)
      }
      if (!entries.length) return fail(NO_LOGINS_FOUND)
      return ok({ count: entries.length, entries: entries.map(B.loginJson), id: str(m.id) })
    }

    case 'set-login': {
      const url = str(m.url)
      if (!url) return fail(NO_URL_PROVIDED)
      if (!B.isConnected(db, [{ id: str(m.id), key: B.connectionKey(db, str(m.id)) ?? '' }])) return fail(ASSOCIATION_FAILED)
      const login = str(m.login)
      const password = str(m.password)
      if (/\{REF:/i.test(login) || /\{REF:/i.test(password)) return fail(CANNOT_USE_REFERENCES)
      const result = { count: null, entries: null }
      const uuid = str(m.uuid)
      if (!uuid) {
        B.addLogin(db, { url, login, password, groupUuid: str(m.groupUuid) || undefined })
        browserChanged()
        return ok({ ...result, error: 'success' })
      }
      const entry = B.findEntryByHex(db, uuid)
      if (!entry) return fail(NO_VALID_UUID_PROVIDED)
      const confirmed = await askBrowser<boolean>((resolve) => ({
        type: 'update-login',
        title: K.fieldText(entry, K.StdField.Title),
        oldLogin: K.fieldText(entry, K.StdField.UserName),
        login,
        resolve
      }))
      if (!stillOpen()) return fail(DATABASE_NOT_OPENED)
      if (!confirmed) return ok({ ...result, error: 'error' })
      if (B.updateLogin(entry, login, password)) {
        K.trimHistory(db, entry)
        browserChanged()
      }
      return ok({ ...result, error: 'success' })
    }

    case 'generate-password': {
      const password = await askBrowser<string | null>((resolve) => ({ type: 'generate', resolve }))
      if (!password) return fail(ACTION_CANCELLED_OR_DENIED)
      return ok({ password })
    }

    case 'get-database-groups':
      return ok({ defaultGroup: B.BROWSER_GROUP_NAME, defaultGroupAlwaysAllow: false, groups: { groups: B.groupTree(db) } })

    case 'create-new-group': {
      const path = str(m.groupName).trim()
      if (!path) return fail(CANNOT_CREATE_NEW_GROUP)
      const existing = B.findGroupByPath(db, path)
      if (existing) return ok({ name: existing.name ?? '', uuid: B.uuidHex(existing.uuid) })
      const confirmed = await askBrowser<boolean>((resolve) => ({ type: 'create-group', path, resolve }))
      if (!stillOpen()) return fail(DATABASE_NOT_OPENED)
      if (!confirmed) return fail(ACTION_CANCELLED_OR_DENIED)
      const group = B.createGroupPath(db, path)
      browserChanged()
      return ok({ name: group.name ?? '', uuid: B.uuidHex(group.uuid) })
    }

    case 'lock-database':
      // Saves pending changes first, like the idle lock. Lock after replying.
      setTimeout(() => void autoLock(), 0)
      return ok()

    case 'get-totp':
      // TOTP isn't supported yet: an empty code makes the extension fall back gracefully.
      return ok({ totp: '' })

    default:
      return fail(INCORRECT_ACTION)
  }
}

/** Starts answering browser requests. Returns the function that stops it. */
export function startBrowserBridge(): () => void {
  return window.keestore.onBrowserRequest((request) => {
    handle(request)
      .catch((err: unknown) => {
        console.error('Browser request failed:', err)
        return fail(ACTION_CANCELLED_OR_DENIED)
      })
      .then((reply) => window.keestore.replyToBrowser(request.id, reply))
  })
}
