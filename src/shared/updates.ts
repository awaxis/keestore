/** Update check (CR-022): what the answer from GitHub must look like, and when to ask. No network here. */

export const RELEASES_API = 'https://api.github.com/repos/awaxis/keestore/releases/latest'
/** Download… opens only a page under this address. */
export const RELEASE_PAGE_PREFIX = 'https://github.com/awaxis/keestore/releases/'
/** The answer is refused beyond this size. */
export const MAX_ANSWER = 1024 * 1024
/** The automatic check waits this long after launch… */
export const FIRST_CHECK_DELAY = 30_000
/** …then asks at most this often. */
export const CHECK_INTERVAL = 24 * 60 * 60 * 1000

export interface Release {
  /** For example 1.12.0, without the v. */
  version: string
  /** The release description, as written on GitHub (Markdown). */
  notes: string
  /** The release page, always under RELEASE_PAGE_PREFIX. */
  page: string
}

/** What a check found. */
export type UpdateResult = { status: 'available'; release: Release } | { status: 'latest'; version: string } | { status: 'failed'; error: string }

/** What the window shows. Null: nothing to offer. */
export type UpdateNotice = { kind: 'ask' } | { kind: 'available'; release: Release } | null

/** 1.12.0, v1.12.0 and 1.12.0-beta.1 all read as [1, 12, 0]: a pre-release tag is ignored. */
export function parseVersion(text: string): [number, number, number] | null {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:[-+][0-9A-Za-z.+-]*)?$/.exec(text.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** True if `candidate` is a later version than `current`. False if either can't be read. */
export function isNewer(candidate: string, current: string): boolean {
  const a = parseVersion(candidate)
  const b = parseVersion(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

/** The version, normalised: 1.12.0 for v1.12.0. */
export function versionText(text: string): string {
  const v = parseVersion(text)
  return v ? v.join('.') : text
}

/** Why an answer was refused. The main process words it for the user. */
export type UpdateErrorCode = 'tooLarge' | 'unreadable' | 'noVersion' | 'badPage' | 'status' | 'redirect' | 'timeout' | 'network'

export class UpdateError extends Error {
  constructor(
    readonly code: UpdateErrorCode,
    detail = ''
  ) {
    super(detail || code)
  }
}

/** Reads GitHub's answer. Throws an UpdateError if it isn't one KeeStore accepts. */
export function readRelease(body: string | Uint8Array): Release {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body
  if (bytes.length > MAX_ANSWER) throw new UpdateError('tooLarge')
  let json: unknown
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new UpdateError('unreadable')
  }
  if (!json || typeof json !== 'object') throw new UpdateError('unreadable')
  const { tag_name, body: notes, html_url, draft, prerelease } = json as Record<string, unknown>
  if (typeof tag_name !== 'string' || !parseVersion(tag_name)) throw new UpdateError('noVersion')
  if (draft === true || prerelease === true) throw new UpdateError('noVersion')
  if (typeof html_url !== 'string' || !html_url.startsWith(RELEASE_PAGE_PREFIX) || /[\s"<>\\]/.test(html_url)) throw new UpdateError('badPage')
  return { version: versionText(tag_name), notes: typeof notes === 'string' ? notes : '', page: html_url }
}

/** The result of a check, for the running version. */
export function compareRelease(release: Release, current: string): UpdateResult {
  return isNewer(release.version, current) ? { status: 'available', release } : { status: 'latest', version: versionText(current) }
}

/** The automatic check is due: never done, a day has passed, or the clock was moved back. */
export function isDue(now: number, last: number): boolean {
  if (!Number.isFinite(last) || last <= 0) return true
  return now < last || now - last >= CHECK_INTERVAL
}

/** What the stripe offers after a check, given the version the user skipped. */
export function noticeFor(result: UpdateResult, skipped: string, manual: boolean): UpdateNotice {
  if (result.status !== 'available') return null
  if (!manual && skipped && versionText(skipped) === result.release.version) return null
  return { kind: 'available', release: result.release }
}

/** Notes as plain blocks: headings, list items and paragraphs. Nothing else of Markdown is kept. */
export type NoteBlock = { type: 'heading' | 'item' | 'paragraph'; spans: NoteSpan[] }
/** Text, bold or code. Links and images stay as the text they were written with. */
export type NoteSpan = { text: string; style?: 'bold' | 'code' }

/** Bold and code inside a line; everything else is kept as it was written. */
export function noteSpans(line: string): NoteSpan[] {
  const spans: NoteSpan[] = []
  const re = /`([^`]+)`|\*\*([^*]+)\*\*/g
  let at = 0
  for (let m = re.exec(line); m; m = re.exec(line)) {
    if (m.index > at) spans.push({ text: line.slice(at, m.index) })
    spans.push(m[1] !== undefined ? { text: m[1], style: 'code' } : { text: m[2], style: 'bold' })
    at = m.index + m[0].length
  }
  if (at < line.length) spans.push({ text: line.slice(at) })
  return spans
}

/** Splits release notes into blocks. Lines of a paragraph are joined; blank lines end it. */
export function noteBlocks(notes: string): NoteBlock[] {
  const blocks: NoteBlock[] = []
  let paragraph: string[] = []
  const flush = (): void => {
    if (paragraph.length) blocks.push({ type: 'paragraph', spans: noteSpans(paragraph.join(' ')) })
    paragraph = []
  }
  for (const raw of notes.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim()
    if (!line) {
      flush()
      continue
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line)
    const item = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (heading || item) {
      flush()
      blocks.push({ type: heading ? 'heading' : 'item', spans: noteSpans((heading ?? item)![1]) })
    } else paragraph.push(line)
  }
  flush()
  return blocks
}
