/**
 * Attachments opened in another application (CR-029). Each is written to its own folder inside a private
 * temporary folder of this profile, readable only by the user, and deleted when its database is locked or closed,
 * when KeeStore quits, or at the next start after a crash.
 */
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isExecutable, safeFileName } from '../shared/attachments'

export type OpenResult = 'ok' | 'refused' | 'failed'

export class OpenedFiles {
  /** Folders written, by the database that owns them. */
  private folders = new Map<string, string[]>()

  /**
   * `root` is the private folder, one per profile. `open` asks the system to open a file; it returns an error
   * message, or '' when the file was opened.
   */
  constructor(
    private root: string,
    private launch: (path: string) => Promise<string>
  ) {}

  /** Removes what a crash left. Called at start, before anything is opened. */
  cleanLeftovers(): void {
    this.removeSync(this.root)
  }

  async open(owner: string, name: string, data: ArrayBuffer | ArrayBufferView): Promise<OpenResult> {
    const bytes = data instanceof ArrayBuffer ? Buffer.from(data) : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : null
    if (typeof owner !== 'string' || !owner || typeof name !== 'string' || !bytes) return 'failed'
    if (isExecutable(name)) return 'refused'
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    // An older folder may have other rights.
    await chmod(this.root, 0o700)
    const folder = join(this.root, randomUUID())
    await mkdir(folder, { mode: 0o700 })
    this.folders.set(owner, [...(this.folders.get(owner) ?? []), folder])
    const file = join(folder, safeFileName(name))
    await writeFile(file, bytes, { mode: 0o600, flag: 'wx' })
    return (await this.launch(file)) ? 'failed' : 'ok'
  }

  /** Deletes the files of a database. One still in use elsewhere (Windows) is retried at quit or next start. */
  async forget(owner: string): Promise<void> {
    const folders = this.folders.get(owner) ?? []
    const left: string[] = []
    for (const folder of folders) {
      try {
        await rm(folder, { recursive: true, force: true })
      } catch {
        left.push(folder)
      }
    }
    if (left.length) this.folders.set(owner, left)
    else this.folders.delete(owner)
  }

  /** At quit: everything, synchronously. */
  forgetAll(): void {
    this.folders.clear()
    this.removeSync(this.root)
  }

  /** The folders currently kept, for tests. */
  held(owner: string): string[] {
    return [...(this.folders.get(owner) ?? [])]
  }

  private removeSync(path: string): void {
    try {
      rmSync(path, { recursive: true, force: true })
    } catch {
      // In use elsewhere: the next start tries again.
    }
  }
}
