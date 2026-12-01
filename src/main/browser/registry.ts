/** Reads the Windows registry with reg.exe, whatever characters the values hold. */
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** The default value (REG_SZ) of the first key in a file written by "reg export". */
export function exportedDefault(file: Buffer): string | null {
  // Only the key itself: its subkeys follow, each with its own header.
  const key = file.toString('utf16le').split(/^\[/m)[1] ?? ''
  const m = /^@="((?:[^"\\]|\\.)*)"\r?$/m.exec(key)
  return m ? m[1].replace(/\\(.)/g, '$1') : null
}

/**
 * The default value of a key, or null. "reg query" prints in the console's code page, which
 * garbles accents; "reg export" writes a UTF-16 file.
 */
export async function registryDefault(key: string): Promise<string | null> {
  let dir: string | null = null
  try {
    dir = await mkdtemp(join(tmpdir(), 'keestore-reg-'))
    const file = join(dir, 'key.reg')
    await run('reg', ['export', key, file, '/y'], { windowsHide: true })
    return exportedDefault(await readFile(file))
  } catch {
    return null
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}
