/**
 * Reads the .zip file of an icon set (CR-093): images with an icon-set.json describing them, or images alone. The file
 * is untrusted: it is unpacked in memory, in the sandboxed window, within limits; the names in it are never used as
 * paths on this computer; and each image is drawn again as a small PNG.
 */
import { t } from '../../shared/i18n'
import { ICON_SET_LIMITS as MAX, type IconSet, type SetIcon } from '../../shared/iconSets'
import { readZip, ZIP_LIMITS } from './kdbx/zip'

export const SET_FILE = 'icon-set.json'
const IMAGE = /\.(png|jpe?g|gif|webp|svg|ico|bmp)$/i
/** What macOS and other tools add to a .zip file. */
const EXTRA = /(^|\/)(__MACOSX\/|\.)/
const LIMITS = { ...ZIP_LIMITS, total: MAX.unpacked, entries: 5000 }

/** Refused, with the reason in the user's language. */
export class IconSetError extends Error {}

const damaged = (): IconSetError => new IconSetError(t('sets.damaged'))

/** One line, without control or invisible direction characters, and not longer than a name may be. */
const clean = (v: unknown): string =>
  typeof v === 'string'
    ? v
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
        .trim()
        .slice(0, MAX.text)
        .trim()
    : ''

/** An icon ID made from `bytes`: the same ones give the same ID on every computer. */
async function idFrom(bytes: Uint8Array<ArrayBuffer> | ArrayBuffer): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return btoa(String.fromCharCode(...hash.subarray(0, 16)))
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')

/** credit-card.png → Credit card */
function iconName(path: string): string {
  const name = clean(baseName(path).replace(/[-_]+/g, ' '))
  return name.charAt(0).toUpperCase() + name.slice(1)
}

async function unpack(data: ArrayBuffer, wanted: (name: string) => boolean): Promise<Map<string, ArrayBuffer>> {
  try {
    return await readZip(data, wanted, LIMITS)
  } catch (err) {
    throw err instanceof IconSetError ? err : damaged()
  }
}

const checkCount = (n: number): void => {
  if (n > MAX.icons) throw new IconSetError(t('sets.tooManyIcons', { n, max: MAX.icons }))
}

/** `toPng`: draws an image as a PNG of an icon's size; rejects for what isn't an image. */
export async function readIconSet(fileName: string, data: ArrayBuffer, toPng: (image: ArrayBuffer) => Promise<ArrayBuffer>): Promise<IconSet> {
  const names: string[] = []
  // At the top, or in the one folder a zipped folder gives.
  const described = await unpack(data, (name) => {
    if (!EXTRA.test(name)) names.push(name)
    return new RegExp(`^([^/]+/)?${SET_FILE.replace('.', '\\.')}$`).test(name) && !EXTRA.test(name)
  })
  const draw = async (path: string, image: ArrayBuffer | undefined): Promise<ArrayBuffer> => {
    try {
      if (image) return await toPng(image)
    } catch {
      // Named below.
    }
    throw new IconSetError(t('sets.badImage', { file: clean(path) }))
  }

  if (described.size > 1) throw damaged()
  const [setFile] = described
  if (!setFile) {
    const images = names.filter((n) => IMAGE.test(n))
    if (!images.length) throw new IconSetError(t('sets.noImages'))
    checkCount(images.length)
    const wanted = new Set(images)
    const files = await unpack(data, (name) => wanted.has(name))
    const icons = new Map<string, SetIcon>()
    for (const [path, image] of files) {
      // The same image twice is one icon.
      const id = await idFrom(image)
      if (!icons.has(id)) icons.set(id, { id, name: iconName(path), data: await draw(path, image) })
    }
    const file = clean(baseName(fileName)) || SET_FILE
    return { id: `zip:${file.toLowerCase()}`, name: iconName(fileName) || file, version: '', author: '', licence: '', icons: [...icons.values()].sort((a, b) => a.name.localeCompare(b.name)) }
  }

  const [path, bytes] = setFile
  let json: Record<string, unknown>
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Record<string, unknown>
  } catch {
    throw damaged()
  }
  const id = json?.id
  const name = clean(json?.name)
  if (typeof id !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(id) || !name || !Array.isArray(json.icons) || !json.icons.length) throw damaged()
  checkCount(json.icons.length)
  const folder = path.slice(0, -SET_FILE.length)
  const listed = (json.icons as (Record<string, unknown> | null)[]).map((i) => {
    if (typeof i?.id !== 'string' || !i.id || i.id.length > MAX.text || typeof i.file !== 'string') throw damaged()
    return { id: i.id, name: clean(i.name) || iconName(i.file), file: folder + i.file }
  })
  if (new Set(listed.map((i) => i.id)).size !== listed.length) throw damaged()
  const wanted = new Set(listed.map((i) => i.file))
  const files = await unpack(data, (n) => wanted.has(n))
  const icons: SetIcon[] = []
  for (const i of listed) icons.push({ id: await idFrom(new TextEncoder().encode(`${id}/${i.id}`)), name: i.name, data: await draw(i.file, files.get(i.file)) })
  return { id, name, version: clean(json.version), author: clean(json.author), licence: clean(json.licence ?? json.license), icons }
}
