/**
 * Entries read from another app's export (CR-063, CR-064), before the vault puts them in a database:
 * the shapes they take and the rules every importer follows (field names, URLs, one-time passwords, titles).
 */
import { PK } from './passkey'
import { parseTotp, writeTotp } from './totp'
import { nextUrlKey } from './urls'

export interface ImportedField {
  key: string
  value: string
  protected: boolean
}

/** An entry read from an export, as the vault puts it in the database. */
export interface ImportedEntry {
  /** Its group, below the import's group: names from the top. */
  path: string[]
  title: string
  username: string
  password: string
  url: string
  notes: string
  tags: string[]
  icon: number | null
  created: Date | null
  modified: Date | null
  expires: Date | null
  /** Last used (KeePass 1.x). */
  accessed?: Date | null
  /** Custom fields: additional URLs, the one-time password and the passkey included. */
  fields: ImportedField[]
  attachments: { name: string; data: ArrayBuffer }[]
}

export function emptyEntry(): ImportedEntry {
  return { path: [], title: '', username: '', password: '', url: '', notes: '', tags: [], icon: null, created: null, modified: null, expires: null, fields: [], attachments: [] }
}

const STANDARD = new Set(['Title', 'UserName', 'Password', 'URL', 'Notes'])

/** Adds custom fields to an entry under names no other field of it has. */
export class FieldNames {
  private readonly taken = new Set<string>()

  constructor(private readonly entry: ImportedEntry) {
    for (const f of entry.fields) this.taken.add(f.key)
  }

  /** A name no other field of the entry has. */
  free(name: string): string {
    const base = name.trim() || 'Field'
    let key = STANDARD.has(base) ? `${base} (2)` : base
    for (let i = 2; this.taken.has(key); i++) key = `${base} (${i})`
    this.taken.add(key)
    return key
  }

  add(name: string, value: string, isProtected = false): void {
    if (value === '') return
    this.entry.fields.push({ key: this.free(name), value, protected: isProtected })
  }

  /** The first URL goes in the URL field, the others become additional URLs (CR-005). */
  urls(urls: string[]): void {
    for (const u of [...new Set(urls.map((x) => x.trim()).filter(Boolean))]) {
      if (!this.entry.url) this.entry.url = u
      else if (u !== this.entry.url) {
        const key = nextUrlKey([...this.taken])
        this.taken.add(key)
        this.entry.fields.push({ key, value: u, protected: false })
      }
    }
  }

  /** A one-time password: an otpauth URI as it is, a secret as a URI, a value that can't be read kept as a field. */
  totp(value: string): void {
    const v = value.trim()
    if (!v) return
    const parsed = parseTotp(v)
    if (parsed && /^otpauth:/i.test(v)) this.add('otp', v, true)
    else if (parsed) for (const f of writeTotp([], parsed, this.entry.title, this.entry.username)) this.add(f.key, f.value, f.protected)
    else this.add('TOTP', v, true)
  }

  /** A passkey, in KeePassXC's fields (CR-023). `credentialId` and `userHandle` in base64url, the key in PEM. */
  passkey(p: { rpId: string; username: string; credentialId: string; userHandle: string; privateKeyPem: string }): void {
    if (this.entry.fields.some((f) => f.key === PK.PRIVATE_KEY)) return
    const set = (key: string, value: string, isProtected: boolean): void => {
      this.taken.add(key)
      this.entry.fields.push({ key, value, protected: isProtected })
    }
    set(PK.USERNAME, p.username, false)
    set(PK.CREDENTIAL_ID, p.credentialId, true)
    set(PK.PRIVATE_KEY, p.privateKeyPem, true)
    set(PK.RELYING_PARTY, p.rpId, false)
    set(PK.USER_HANDLE, p.userHandle, true)
    set(PK.FLAG_BE, '1', false)
    set(PK.FLAG_BS, '1', false)
  }

  /** A file, under a name no other attachment of the entry has. */
  attach(name: string, data: ArrayBuffer): void {
    const names = new Set(this.entry.attachments.map((a) => a.name))
    const dot = name.lastIndexOf('.')
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name || 'file', '']
    let unique = name || 'file'
    for (let i = 2; names.has(unique); i++) unique = `${stem} (${i})${ext}`
    this.entry.attachments.push({ name: unique, data })
  }
}

/** The host of a URL, for an entry without a title. */
export function hostOf(url: string): string {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** An entry without a title gets its URL's host, else its user name, else `noTitle`. */
export function giveTitle(e: ImportedEntry, noTitle: string): void {
  e.title ||= hostOf(e.url) || e.username || noTitle
}

/** A key in DER (PKCS #8) as PEM. */
export function pkcs8Pem(der: Uint8Array): string {
  let b64 = ''
  const bin = Array.from(der, (b) => String.fromCharCode(b)).join('')
  b64 = btoa(bin)
  return `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)?.join('\n') ?? ''}\n-----END PRIVATE KEY-----`
}
