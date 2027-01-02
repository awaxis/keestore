/**
 * The calls for hosted databases (CR-100) to the account's service, through the share requests' own session
 * (shareNet.ts), signed by this computer's device key. Only encrypted databases and their names are sent.
 *
 * - GET /api/databases: { limits, readOnly, databases }.
 * - POST /api/databases: an encrypted database, X-Database-Name (percent-encoded). 201 { database }.
 * - GET /api/databases/{id}: the latest version, with ETag "<number>", X-Database-Sha256, X-Database-Name and
 *   X-Database-Read-Only; 304 when If-None-Match is still the latest.
 * - PATCH /api/databases/{id} { name }; DELETE /api/databases/{id}, then /forever; POST /api/databases/{id}/undelete.
 * - GET /api/databases/{id}/versions: { versions }; GET …/versions/{n}: its file; POST …/versions/{n}/restore.
 * - PUT /api/databases/{id}, If-Match "<number>": saved over that version, { database }; 409 when it isn't the latest.
 */
import { createHash } from 'node:crypto'
import { HOSTED_NAME_MAX, hostedLocation, hostedName, isHostedId, versionLocation, type HostedDeleted, type HostedListed, type HostedVersion } from '../shared/hosted'
import { deviceAuthorize } from './account'
import { refuseDevice } from './deviceKey'
import { HostedError, type Fetched } from './hostedStore'
import { errorOf, json, send, ShareNetError, type Answer, type Waiting } from './shareNet'

const MAX_JSON = 1024 * 1024
/** The service gives the plan's limit; this only stops an endless answer. */
const MAX_DATABASE = 512 * 1024 * 1024

/** With a copy here, a service that doesn't answer isn't waited for. */
const QUICK: Waiting = { answer: 8_000, part: 15_000 }
const PATIENT: Waiting = { answer: 30_000, part: 30_000 }
/** An upload: the answer comes after all of it was sent, at 100 kB/s at worst. */
const upload = (size: number): Waiting => ({ answer: 15_000 + size / 100, part: 15_000 })

const api = (service: string, path: string): string => `${service.replace(/\/+$/, '')}/api/databases${path}`

async function call(service: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, headers: Record<string, string>, body: Uint8Array | null, max: number, waiting: Waiting): Promise<Answer> {
  let a: Answer
  try {
    a = await send(method, api(service, path), headers, body, max, deviceAuthorize(service), waiting)
  } catch (err) {
    throw new HostedError('offline', err instanceof ShareNetError ? err.message : String(err))
  }
  if (a.status === 200 || a.status === 201 || a.status === 204 || a.status === 304 || a.status === 409) return a
  const code = errorOf(a)
  if (a.status === 401) throw new HostedError(refuseDevice(service, code) ? 'signed-out' : 'offline', code)
  if (a.status === 403 && code === 'plan') throw new HostedError('plan', code)
  // Only the service's own words: a page that isn't there would say 404 too.
  if (a.status === 410 || (a.status === 404 && code === 'unknown')) throw new HostedError('gone', code)
  if (a.status === 400 || a.status === 403 || a.status === 413) throw new HostedError('refused', a.status === 413 ? 'too-big' : code)
  throw new HostedError('offline', code || `HTTP ${a.status}`)
}

const bad = (): HostedError => new HostedError('offline', 'bad answer')

const header = (a: Answer, name: string): string => {
  const v = a.headers[name]
  return (Array.isArray(v) ? v[0] : v) ?? ''
}

function decoded(v: string): string {
  try {
    return hostedName(decodeURIComponent(v))
  } catch {
    return ''
  }
}

const isVersion = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0

function parsed(a: Answer): Record<string, unknown> {
  try {
    return json(a)
  } catch {
    throw bad()
  }
}

export async function fetchDatabase(service: string, id: string, have: number | null, quick: boolean): Promise<Fetched> {
  return fetched(await call(service, 'GET', `/${id}`, have === null ? {} : { 'If-None-Match': `"${have}"` }, null, MAX_DATABASE, quick ? QUICK : PATIENT), have)
}

/** An earlier version's file. */
export async function fetchVersion(service: string, id: string, n: number): Promise<Uint8Array> {
  const r = fetched(await call(service, 'GET', `/${id}/versions/${n}`, {}, null, MAX_DATABASE, PATIENT), null)
  if (r.kind !== 'file' || r.version !== n) throw bad()
  return r.data
}

function fetched(a: Answer, have: number | null): Fetched {
  const about = { name: decoded(header(a, 'x-database-name')), readOnly: header(a, 'x-database-read-only') === '1' }
  if (a.status === 304) {
    if (have === null) throw bad()
    return { kind: 'same', ...about }
  }
  const version = Number(/^(?:W\/)?"(\d{1,15})"$/.exec(header(a, 'etag'))?.[1])
  const data = new Uint8Array(a.body)
  // Cut short or damaged on the way: never kept.
  if (a.status !== 200 || !isVersion(version) || createHash('sha256').update(data).digest('hex') !== header(a, 'x-database-sha256')) throw bad()
  return { kind: 'file', version, data, ...about }
}

function listed(v: unknown): (HostedListed & { goes: string | null }) | null {
  const d = (v ?? {}) as Record<string, unknown>
  if (!isHostedId(d.id) || !isVersion(d.version) || !Number.isSafeInteger(d.size) || typeof d.saved !== 'string' || Number.isNaN(Date.parse(d.saved))) return null
  return { location: hostedLocation(d.id), name: hostedName(d.name), version: d.version, size: d.size as number, saved: new Date(d.saved).toISOString(), device: typeof d.device === 'string' ? d.device.slice(0, HOSTED_NAME_MAX) : null, goes: d.deleted && typeof d.goes === 'string' && !Number.isNaN(Date.parse(d.goes)) ? new Date(d.goes).toISOString() : null }
}

export async function saveDatabase(service: string, id: string, base: number, data: Uint8Array): Promise<number | 'conflict'> {
  const a = await call(service, 'PUT', `/${id}`, { 'Content-Type': 'application/octet-stream', 'If-Match': `"${base}"` }, data, MAX_JSON, upload(data.byteLength))
  if (a.status === 409) return 'conflict'
  const d = listed(parsed(a).database)
  if (!d) throw bad()
  return d.version
}

export async function createDatabase(service: string, name: string, data: Uint8Array): Promise<HostedListed> {
  const a = await call(service, 'POST', '', { 'Content-Type': 'application/octet-stream', 'X-Database-Name': encodeURIComponent(name) }, data, MAX_JSON, upload(data.byteLength))
  const d = a.status === 201 ? listed(parsed(a).database) : null
  if (!d) throw bad()
  return d
}

/** The account's databases, and the deleted ones that can come back. */
export async function listDatabases(service: string): Promise<{ max: number; readOnly: boolean; databases: HostedListed[]; deleted: HostedDeleted[] }> {
  const v = parsed(await call(service, 'GET', '', { Accept: 'application/json' }, null, MAX_JSON, QUICK))
  if (!Array.isArray(v.databases)) throw bad()
  const max = ((v.limits ?? {}) as Record<string, unknown>).maxDatabases
  const databases: HostedListed[] = []
  const deleted: HostedDeleted[] = []
  for (const d of v.databases.slice(0, 1000)) {
    const x = listed(d)
    if (!x) continue
    const { goes, ...live } = x
    if (goes) deleted.push({ location: x.location, name: x.name, goes })
    else databases.push(live)
  }
  return { max: Number.isSafeInteger(max) && (max as number) > 0 ? (max as number) : 0, readOnly: v.readOnly === true, databases, deleted }
}

export async function listVersions(service: string, id: string): Promise<HostedVersion[]> {
  const v = parsed(await call(service, 'GET', `/${id}/versions`, { Accept: 'application/json' }, null, MAX_JSON, PATIENT))
  if (!Array.isArray(v.versions)) throw bad()
  return v.versions.slice(0, 5000).flatMap((x: Record<string, unknown>) => {
    if (!isVersion(x?.number) || !Number.isSafeInteger(x.size) || typeof x.created !== 'string' || Number.isNaN(Date.parse(x.created))) return []
    return [{ location: versionLocation(hostedLocation(id), x.number), number: x.number, size: x.size as number, created: new Date(x.created).toISOString(), device: typeof x.device === 'string' ? x.device.slice(0, HOSTED_NAME_MAX) : null, restoredFrom: isVersion(x.restoredFrom) ? x.restoredFrom : null }]
  })
}

export async function restoreVersion(service: string, id: string, n: number): Promise<void> {
  // Another device saved at the same moment: once more, over that save, which stays among the versions.
  for (let again = false; ; again = true) {
    const a = await call(service, 'POST', `/${id}/versions/${n}/restore`, {}, null, MAX_JSON, PATIENT)
    if (a.status !== 409) return
    if (again) throw new HostedError('refused', errorOf(a))
  }
}

export async function renameDatabase(service: string, id: string, name: string): Promise<void> {
  await call(service, 'PATCH', `/${id}`, { 'Content-Type': 'application/json' }, new TextEncoder().encode(JSON.stringify({ name })), MAX_JSON, PATIENT)
}

/** Deleted, to bring back for a while; `forever`: one deleted before. */
export async function deleteDatabase(service: string, id: string, forever: boolean): Promise<void> {
  const a = await call(service, 'DELETE', forever ? `/${id}/forever` : `/${id}`, {}, null, MAX_JSON, PATIENT)
  if (a.status === 409) throw new HostedError('refused', errorOf(a))
}

export async function undeleteDatabase(service: string, id: string): Promise<void> {
  await call(service, 'POST', `/${id}/undelete`, {}, null, MAX_JSON, PATIENT)
}
