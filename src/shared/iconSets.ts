/**
 * Icon sets (CR-093): icons installed on this computer from a .zip file, offered by Choose Icon. They belong to no
 * database: one is copied into a database with the first entry or group saved with it, as the suggested ones (CR-091).
 */
export interface SetIcon {
  /** Its icon ID in databases (16 bytes, base64): the same on every computer the set is installed on. */
  id: string
  name: string
  /** A PNG of at most 64 × 64 pixels, drawn by KeeStore from the file's image. */
  data: ArrayBuffer
}

export interface IconSet {
  id: string
  name: string
  /** '' when the file doesn't say. */
  version: string
  author: string
  licence: string
  icons: SetIcon[]
}

export const ICON_SET_LIMITS = {
  /** The .zip file. */
  file: 5 * 1024 * 1024,
  /** Everything read from it, unpacked. */
  unpacked: 16 * 1024 * 1024,
  icons: 64,
  /** An icon as KeeStore keeps it. */
  icon: 32 * 1024,
  pixels: 64,
  text: 100,
  sets: 50
} as const

/** `zip:` and the file's name for a .zip of images alone; a described set can't take such an ID. */
const SET_ID = /^(?:[A-Za-z0-9._-]{1,64}|zip:.{1,100})$/u
const ICON_ID = /^[A-Za-z0-9+/]{21}[AQgw]==$/

export const isIconId = (v: unknown): v is string => typeof v === 'string' && ICON_ID.test(v)

/** A PNG no bigger than an icon may be, by its header. */
export function isIconPng(v: unknown): v is ArrayBuffer {
  if (!(v instanceof ArrayBuffer) || v.byteLength < 33 || v.byteLength > ICON_SET_LIMITS.icon) return false
  const view = new DataView(v)
  const side = (at: number): boolean => view.getUint32(at) >= 1 && view.getUint32(at) <= ICON_SET_LIMITS.pixels
  return view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && view.getUint32(12) === 0x49484452 && side(16) && side(20)
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.length <= ICON_SET_LIMITS.text

/** The set, with its known fields only, or null when it isn't one: what the main process keeps and gives back. */
export function checkIconSet(v: unknown): IconSet | null {
  if (typeof v !== 'object' || v === null) return null
  const { id, name, version, author, licence, icons } = v as Record<string, unknown>
  if (typeof id !== 'string' || !SET_ID.test(id) || !isText(name) || !name || !isText(version) || !isText(author) || !isText(licence)) return null
  if (!Array.isArray(icons) || icons.length < 1 || icons.length > ICON_SET_LIMITS.icons) return null
  const kept: SetIcon[] = []
  for (const icon of icons as (Record<string, unknown> | null)[]) {
    if (!icon || !isIconId(icon.id) || !isText(icon.name) || !isIconPng(icon.data)) return null
    kept.push({ id: icon.id, name: icon.name, data: icon.data })
  }
  if (new Set(kept.map((i) => i.id)).size !== kept.length) return null
  return { id, name, version, author, licence, icons: kept }
}
