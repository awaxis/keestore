/** How notes are shown: the links in them, and the monospace option of an entry or group. */
import type * as kdbxweb from 'kdbxweb'

type Item = kdbxweb.KdbxEntry | kdbxweb.KdbxGroup

export const MONOSPACE = 'KeeStore_NotesMonospace'

export const notesMonospace = (item: Item): boolean => item.customData?.get(MONOSPACE)?.value === 'true'

export function setNotesMonospace(item: Item, on: boolean): void {
  if (on === notesMonospace(item)) return
  const data = new Map(item.customData ?? [])
  if (on) data.set(MONOSPACE, { value: 'true', lastModified: new Date() })
  else data.delete(MONOSPACE)
  item.customData = data.size ? data : undefined
}

export interface NotePart {
  text: string
  link: boolean
}

// Invisible and direction characters end a link: they could make it look like another address.
const LINK = /(?<![\p{L}\p{N}_])https?:\/\/[^\s<>"\p{Cc}\p{Cf}]+/giu

/** Without the punctuation of the sentence around it. A closing bracket stays if it was opened in the address. */
function trimLink(text: string): string {
  for (;;) {
    const last = text.slice(-1)
    const open = { ')': '(', ']': '[', '}': '{' }[last]
    if (open ? text.split(last).length <= text.split(open).length : !/[.,;:!?'’”»…*_`|]/.test(last)) return text
    text = text.slice(0, -1)
  }
}

/** The text cut into plain parts and links. Joined together, the parts are exactly the text. */
export function noteParts(text: string): NotePart[] {
  const out: NotePart[] = []
  let end = 0
  for (const m of text.matchAll(LINK)) {
    const link = trimLink(m[0])
    if (!URL.canParse(link)) continue
    if (m.index > end) out.push({ text: text.slice(end, m.index), link: false })
    out.push({ text: link, link: true })
    end = m.index + link.length
  }
  if (end < text.length) out.push({ text: text.slice(end), link: false })
  return out
}
