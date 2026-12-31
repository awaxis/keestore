/**
 * Field references (CR-068), as KeePass writes them: `{REF:<wanted>@<search in>:<text>}` stands for a field of another
 * entry of the same database. Resolved in the vault engine only.
 *
 * A resolved text is a secret as soon as one of the fields it came through is, whatever field it is read from: a user
 * name that refers to a password is hidden like a password.
 */
import * as kdbxweb from 'kdbxweb'
import { customFields, fieldText, isInside, isProtected, recycleBin, type Entry, type Group, type Kdbx } from './database'
import type { MadeRef } from '../../../shared/engine'
import { readTotp, type Totp } from './totp'

/** The fields that can be referred to, by KeePass's letter (I, the UUID, is not one). */
const FIELDS: Record<string, string> = { T: 'Title', U: 'UserName', P: 'Password', A: 'URL', N: 'Notes' }
const STANDARD = new Set(Object.values(FIELDS))

export const hasReference = (text: string): boolean => /\{REF:/i.test(text)

/** A text a site or a file gave: it must never become a reference, which would bring it another entry's fields. */
export const withoutReferences = (text: string): string => text.replace(/\{(?=REF:)/gi, '(')
/** The same for a URL, which still leads to the same page. */
export const urlWithoutReferences = (url: string): string => url.replace(/\{(?=REF:)/gi, '%7B')

const MAX_LEVELS = 10
/** A reference can hold several others: a file made to grow without end is left unresolved. */
const MAX_REFERENCES = 1000
const MAX_TEXT = 1_000_000

const uuidHex = (e: Entry): string => kdbxweb.ByteUtils.bytesToHex(e.uuid.toBytes()).toUpperCase()

const letterOf = (field: string): string => Object.keys(FIELDS).find((k) => FIELDS[k] === field) ?? 'T'

/** A reference to a field of an entry, by its UUID (with or without dashes): 32 hexadecimal digits, as KeePass writes it. */
export const referenceByUuid = (uuid: string, field: string): string => `{REF:${letterOf(field)}@I:${uuid.replace(/-/g, '').toUpperCase()}}`
export const referenceTo = (e: Entry, field: string): string => referenceByUuid(uuidHex(e), field)

export interface Resolved {
  text: string
  /** The value came through a password or a protected field of an entry. */
  secret: boolean
  /** At least one reference can't be resolved: it is left as it is written. */
  unresolved: boolean
  /** The entries the text itself refers to, in its order. */
  entries: Entry[]
  /** Every field read on the way, those of the references inside references too. */
  used: { entry: Entry; field: string }[]
}

interface Reading {
  left: number
  size: number
}

/** The references of a database, as it is now: made for one request, never kept. */
export class FieldRefs {
  private all: Entry[] | null = null
  private byUuid: Map<string, Entry> | null = null
  private found = new Map<string, Entry | null>()

  constructor(private db: Kdbx) {}

  /** The entries references look in: not those in the recycle bin. */
  private entries(): Entry[] {
    if (!this.all) {
      const bin = recycleBin(this.db)
      this.all = [...this.db.getDefaultGroup().allEntries()].filter((e) => !isInside(e, bin))
    }
    return this.all
  }

  /**
   * The first entry whose field is the text, then in another case, then holds it (KeePassXC compares the whole field,
   * KeePass looks inside). A field that is a reference itself is never the one: it would find its own text.
   */
  private find(where: string, text: string): Entry | null {
    if (!text) return null
    if (where === 'I') {
      this.byUuid ??= new Map(this.entries().map((e) => [uuidHex(e), e]))
      return this.byUuid.get(text.replace(/-/g, '').trim().toUpperCase()) ?? null
    }
    const key = `${where}:${text}`
    const known = this.found.get(key)
    if (known !== undefined) return known
    const wanted = text.toLowerCase()
    let sameCase: Entry | null = null
    let same: Entry | null = null
    let holds: Entry | null = null
    for (const e of this.entries()) {
      const names = where === 'O' ? [...e.fields.keys()].filter((k) => !STANDARD.has(k)) : [FIELDS[where]]
      for (const name of names) {
        const value = fieldText(e, name)
        if (!value || hasReference(value)) continue
        if (value === text) sameCase ??= e
        const lower = value.toLowerCase()
        if (lower === wanted) same ??= e
        if (lower.includes(wanted)) holds ??= e
      }
      if (sameCase) break
    }
    const entry = sameCase ?? same ?? holds
    this.found.set(key, entry)
    return entry
  }

  private expand(text: string, path: string[], reading: Reading): Resolved {
    const out: Resolved = { text, secret: false, unresolved: false, entries: [], used: [] }
    if (!hasReference(text)) return out
    const pattern = /\{REF:([TUPANI])@([TUPANIO]):([^{}]*)\}/gi
    let result = ''
    let rest = ''
    let at = 0
    for (const m of text.matchAll(pattern)) {
      const between = text.slice(at, m.index)
      result += between
      rest += between
      at = m.index + m[0].length
      const wanted = m[1].toUpperCase()
      const entry = this.find(m[2].toUpperCase(), m[3])
      let value: string | null = null
      if (entry && reading.left-- > 0) {
        if (wanted === 'I') value = uuidHex(entry)
        else {
          const field = FIELDS[wanted]
          const place = `${entry.uuid.id}:${field}`
          if (path.length < MAX_LEVELS && !path.includes(place)) {
            const inner = this.expand(fieldText(entry, field), [...path, place], reading)
            reading.size += inner.text.length
            if (!inner.unresolved && reading.size <= MAX_TEXT) {
              value = inner.text
              out.secret ||= inner.secret || field === 'Password' || isProtected(entry, field)
              out.used.push({ entry, field }, ...inner.used)
            }
          }
        }
      }
      if (value === null) out.unresolved = true
      else if (!out.entries.includes(entry!)) out.entries.push(entry!)
      result += value ?? m[0]
    }
    result += text.slice(at)
    // One that isn't written as KeePass does.
    if (hasReference(rest + text.slice(at))) out.unresolved = true
    return { ...out, text: result }
  }

  /** A field of an entry (or of one of its versions) with its references resolved. */
  read(entry: Entry, field: string): Resolved {
    return this.expand(fieldText(entry, field), [`${entry.uuid.id}:${field}`], { left: MAX_REFERENCES, size: 0 })
  }

  /** A text being typed in a field of an entry (`entry`: its id), as it would read once saved. */
  readText(entry: string, field: string, text: string): Resolved {
    return this.expand(text, [`${entry}:${field}`], { left: MAX_REFERENCES, size: 0 })
  }

  /**
   * A reference to a field of an entry that `by` identifies: a standard field, or null for the UUID. A text that can't
   * stand in a reference makes none. `secret`: it writes a password or a protected text in the reference, readable.
   */
  make(entry: Entry, field: string, by: string | null): MadeRef {
    if (by === null) return { text: referenceTo(entry, field), problem: null, secret: false }
    const text = fieldText(entry, by)
    const secret = by === 'Password' || isProtected(entry, by)
    if (!text.trim()) return { text: '', problem: 'empty', secret: false }
    if (/[{}\r\n]/.test(text)) return { text: '', problem: 'unusable', secret: false }
    const wanted = text.toLowerCase()
    // Inside other texts too: KeePass doesn't compare the whole field.
    const several = this.entries().some((e) => e !== entry && fieldText(e, by).toLowerCase().includes(wanted))
    return { text: `{REF:${letterOf(field)}@${letterOf(by)}:${text}}`, problem: several ? 'several' : null, secret }
  }

  /** The entries a reference can be made to, in the database's order. */
  sources(): Entry[] {
    return this.entries()
  }

  text(entry: Entry, field: string): string {
    return this.read(entry, field).text
  }

  /** A field as a list, a menu or a question shows it: a reference that brings a secret stays as it is written. */
  shown(entry: Entry, field: string): string {
    const r = this.read(entry, field)
    return r.secret ? fieldText(entry, field) : r.text
  }

  /** The one-time password set up in an entry. */
  totp(entry: Entry): Totp | null {
    return readTotp(customFields(entry).map((f) => (hasReference(f.value) ? { ...f, value: this.text(entry, f.key) } : f)))
  }

  /** The entries, outside `items` and the recycle bin, with a field that refers to one of them. */
  referrers(items: (Entry | Group)[]): Entry[] {
    const inside = entriesIn(items)
    return this.entries().filter((e) => !inside.has(e) && [...e.fields.keys()].some((k) => this.read(e, k).entries.some((x) => inside.has(x))))
  }
}

/** The entries among the items, and those in the groups among them. */
export const entriesIn = (items: (Entry | Group)[]): Set<Entry> => new Set(items.flatMap((i) => ('groups' in i ? [...i.allEntries()] : [i])))
