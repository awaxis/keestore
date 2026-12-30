/**
 * The icon sets installed on this computer (CR-093): a file each, in KeeStore's own folder. The window reads the .zip
 * file and draws its images; what it sends is checked here, and a file's name comes from a hash, never from the set.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkIconSet, ICON_SET_LIMITS, type IconSet } from '../shared/iconSets'
import { t } from '../shared/i18n'

const FILE = /^[0-9a-f]{32}\.json$/
/** The icons in base64, and room for the texts. */
const MAX_FILE = ICON_SET_LIMITS.icons * ICON_SET_LIMITS.icon * 1.4 + 256 * 1024

const fileOf = (id: string): string => `${createHash('sha256').update(id).digest('hex').slice(0, 32)}.json`

function parse(json: string): IconSet | null {
  try {
    const v = JSON.parse(json) as { icons: { data: string }[] }
    return checkIconSet({ ...v, icons: v.icons.map((i) => ({ ...i, data: new Uint8Array(Buffer.from(i.data, 'base64')).buffer })) })
  } catch {
    return null
  }
}

/** By name. A file that isn't a set (damaged, or put there by hand) is left out. */
export async function listIconSets(folder: string): Promise<IconSet[]> {
  const names = (await readdir(folder).catch(() => [])).filter((n) => FILE.test(n)).slice(0, ICON_SET_LIMITS.sets)
  const sets = await Promise.all(
    names.map(async (name) => {
      const path = join(folder, name)
      try {
        if ((await stat(path)).size > MAX_FILE) return null
        const set = parse(await readFile(path, 'utf8'))
        return set && fileOf(set.id) === name ? set : null
      } catch {
        return null
      }
    })
  )
  return sets.filter((s) => s !== null).sort((a, b) => a.name.localeCompare(b.name))
}

/** Keeps a set, in place of the one with the same ID. */
export async function installIconSet(folder: string, value: unknown): Promise<void> {
  const set = checkIconSet(value)
  if (!set) throw new Error(t('sets.damaged'))
  const name = fileOf(set.id)
  await mkdir(folder, { recursive: true })
  const others = (await readdir(folder)).filter((n) => FILE.test(n) && n !== name)
  if (others.length >= ICON_SET_LIMITS.sets) throw new Error(t('sets.tooManySets', { max: ICON_SET_LIMITS.sets }))
  const path = join(folder, name)
  const tmp = `${path}.tmp`
  try {
    await writeFile(tmp, JSON.stringify({ ...set, icons: set.icons.map((i) => ({ ...i, data: Buffer.from(i.data).toString('base64') })) }))
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }
}

/** Databases keep the icons they use. */
export async function removeIconSet(folder: string, id: unknown): Promise<void> {
  if (typeof id === 'string') await rm(join(folder, fileOf(id)), { force: true })
}
