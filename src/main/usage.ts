/**
 * The entries used last (CR-096), for the Overview page: the ID of each one and when, never its name or contents.
 * Kept on this computer only, in KeeStore's own folder: a database is never changed by being used, so it works with a
 * read-only one too, and its other users learn nothing.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { sanitizeUsed, type UsedEntry } from '../shared/api'

export interface UsageHost {
  file(): string
  /** Settings → Remember the entries I use. */
  on(): boolean
  /** The list changed: the windows are told. */
  changed(list: UsedEntry[]): void
  now?(): number
}

export class UsageHistory {
  private list: UsedEntry[] = []
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly host: UsageHost) {}

  /** Reads the list, before any entry is used. One that is damaged starts again empty. */
  async load(): Promise<void> {
    if (!this.host.on()) return this.clear()
    try {
      this.list = sanitizeUsed(JSON.parse(await readFile(this.host.file(), 'utf8')))
    } catch {
      this.list = []
    }
  }

  /** Last used first. */
  entries(): UsedEntry[] {
    return this.list
  }

  note(ids: readonly string[]): Promise<void> {
    if (!this.host.on() || !ids.length) return Promise.resolve()
    const at = this.host.now?.() ?? Date.now()
    const next = sanitizeUsed([...ids.map((id) => ({ id, at })), ...this.list.filter((u) => !ids.includes(u.id))])
    this.list = next
    this.host.changed(next)
    return this.write(async () => {
      const tmp = `${this.host.file()}.tmp`
      await mkdir(dirname(this.host.file()), { recursive: true })
      await writeFile(tmp, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 })
      await rename(tmp, this.host.file())
    })
  }

  clear(): Promise<void> {
    if (this.list.length) {
      this.list = []
      this.host.changed([])
    }
    return this.write(() => rm(this.host.file(), { force: true }))
  }

  /** One at a time, in order: a list written late never comes back after Clear History. */
  private write(job: () => Promise<unknown>): Promise<void> {
    this.writing = this.writing.then(job).then(
      () => undefined,
      (err: unknown) => console.error('Entries used last:', err)
    )
    return this.writing
  }
}

