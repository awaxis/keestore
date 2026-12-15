import { describe, expect, it } from 'vitest'
import type { ColumnTarget } from '../src/shared/engine'
import {
  DEFAULT_CSV_OPTIONS,
  dateOrderOf,
  decodeCsv,
  detectFormat,
  detectSeparator,
  parseCsv,
  parseDate,
  previewRows,
  readTable,
  rowsToEntries,
  suggestMapping
} from '../src/renderer/src/kdbx/csvImport'

const bytes = (...parts: (string | number[])[]): ArrayBuffer => {
  const out: number[] = []
  for (const p of parts) out.push(...(typeof p === 'string' ? new TextEncoder().encode(p) : p))
  return new Uint8Array(out).buffer
}
const opts = { ...DEFAULT_CSV_OPTIONS, separator: ',' }
const field = (f: string): ColumnTarget => ({ kind: 'field', field: f as never })

describe('CSV import: reading the text (CR-063)', () => {
  it('parses quotes, doubled and backslash escapes, separators and line breaks inside values', () => {
    expect(parseCsv('a,"b,c","say ""hi"""\r\n1,"two\nlines",3', opts)).toEqual([
      ['a', 'b,c', 'say "hi"'],
      ['1', 'two\nlines', '3']
    ])
    expect(parseCsv("'it\\'s',x", { ...opts, qualifier: "'", escape: 'backslash' })).toEqual([["it's", 'x']])
  })

  it('trims unquoted values only, and skips empty rows when asked', () => {
    expect(parseCsv(' a , " b " \n\n,\nc', opts)).toEqual([['a', ' b '], ['c']])
    expect(parseCsv('a\n\nb', { ...opts, skipEmpty: false })).toEqual([['a'], [''], ['b']])
  })

  it('finds the separator: comma, semicolon, tab or vertical bar', () => {
    expect(detectSeparator('a;b;c\n1;2;3', opts)).toBe(';')
    expect(detectSeparator('a\tb\n1\t2', opts)).toBe('\t')
    expect(detectSeparator('a|b|c\n1|2|3', opts)).toBe('|')
    expect(detectSeparator('name,"x;y"\nA,"1;2"', opts)).toBe(',')
  })

  it('reads the encoding from the byte order mark, else UTF-8 when valid, else Windows-1252', () => {
    expect(decodeCsv(bytes([0xef, 0xbb, 0xbf], 'é'), 'auto')).toEqual({ text: 'é', encoding: 'utf-8' })
    expect(decodeCsv(bytes([0xff, 0xfe, 0xe9, 0x00]), 'auto')).toEqual({ text: 'é', encoding: 'utf-16le' })
    expect(decodeCsv(bytes([0xfe, 0xff, 0x00, 0xe9]), 'auto')).toEqual({ text: 'é', encoding: 'utf-16be' })
    expect(decodeCsv(bytes('caf', [0xe9]), 'auto')).toEqual({ text: 'café', encoding: 'windows-1252' })
    expect(decodeCsv(bytes([0x8e]), 'macintosh').text).toBe('é')
  })
})

describe('CSV import: formats and mapping (CR-063)', () => {
  it('recognises the exports of known apps from their header', () => {
    expect(detectFormat(['Account', 'Login Name', 'Password', 'Web Site', 'Comments'])).toBe('keepass')
    expect(detectFormat(['Group', 'Title', 'Username', 'Password', 'URL', 'Notes', 'TOTP', 'Icon', 'Last Modified', 'Created'])).toBe('keepassxc')
    expect(detectFormat(['name', 'url', 'username', 'password', 'note'])).toBe('chrome')
    expect(detectFormat(['url', 'username', 'password', 'httpRealm', 'formActionOrigin', 'guid', 'timeCreated', 'timeLastUsed', 'timePasswordChanged'])).toBe('firefox')
    expect(detectFormat(['Title', 'URL', 'Username', 'Password', 'Notes', 'OTPAuth'])).toBe('safari')
    expect(detectFormat(['folder', 'favorite', 'type', 'name', 'notes', 'fields', 'reprompt', 'login_uri', 'login_username', 'login_password', 'login_totp'])).toBe('bitwarden')
    expect(detectFormat(['Title', 'Url', 'Username', 'Password', 'OTPAuth', 'Favorite', 'Archived', 'Tags', 'Notes'])).toBe('1password')
    expect(detectFormat(['name', 'url', 'email', 'username', 'password', 'note', 'totp', 'createTime', 'modifyTime', 'vault'])).toBe('proton')
    expect(detectFormat(['Site', 'Login'])).toBeNull()
  })

  it('maps columns by name; unknown ones become custom fields, known useless ones are ignored', () => {
    expect(suggestMapping(['Account', 'Login Name', 'Password', 'Web Site', 'Comments', 'PIN code', 'guid', 'Extra notes'], 8)).toEqual([
      field('title'),
      field('username'),
      field('password'),
      field('url'),
      field('notes'),
      { kind: 'custom', name: 'PIN code', protected: true },
      { kind: 'ignore' },
      { kind: 'custom', name: 'Extra notes', protected: false }
    ])
    // A second title column is a custom field; URLs and notes gather several.
    expect(suggestMapping(['title', 'name', 'url', 'website'], 4)).toEqual([field('title'), { kind: 'custom', name: 'name', protected: false }, field('url'), field('url')])
    // No header: KeePass 1.x's order.
    expect(suggestMapping(null, 6)).toEqual([field('title'), field('username'), field('password'), field('url'), field('notes'), { kind: 'ignore' }])
  })

  it('finds out whether the first row is a header', () => {
    expect(readTable(bytes('title,password\nA,b'), DEFAULT_CSV_OPTIONS).options.header).toBe(true)
    expect(readTable(bytes('Mail,secret\nBank,pin'), DEFAULT_CSV_OPTIONS)).toMatchObject({ headers: null, options: { header: false, separator: ',', encoding: 'utf-8' } })
  })

  it('shows secrets as dots in the preview', () => {
    const table = readTable(bytes('title,password,otp,pin\nA,pw,JBSWY3DP,1234'), DEFAULT_CSV_OPTIONS)
    const mapping = [field('title'), field('password'), field('totp'), { kind: 'custom', name: 'pin', protected: true } as ColumnTarget]
    expect(previewRows(table, mapping, 10)).toEqual([['A', '••••••••', '••••••••', '••••••••']])
  })
})

describe('CSV import: dates (CR-063)', () => {
  it('reads ISO dates, seconds and milliseconds, and day/month order found from the values', () => {
    expect(parseDate('2024-03-05T10:00:00Z', 'dmy')?.toISOString()).toBe('2024-03-05T10:00:00.000Z')
    expect(parseDate('1700000000', 'dmy')?.getTime()).toBe(1700000000000)
    expect(parseDate('1700000000123', 'dmy')?.getTime()).toBe(1700000000123)
    expect(parseDate('05/03/2024', 'dmy')).toEqual(new Date(2024, 2, 5))
    expect(parseDate('05/03/2024', 'mdy')).toEqual(new Date(2024, 4, 3))
    expect(parseDate('2024-03-05 08:30', 'mdy')).toEqual(new Date(2024, 2, 5, 8, 30))
    expect(parseDate('31/02/2024', 'dmy')).toBeNull()
    expect(parseDate('soon', 'dmy')).toBeNull()
    expect(dateOrderOf(['01/02/2024', '25/12/2023'])).toBe('dmy')
    expect(dateOrderOf(['12/25/2023'])).toBe('mdy')
    expect(dateOrderOf(['2023/12/25'])).toBe('ymd')
  })
})

describe('CSV import: rows to entries (CR-063)', () => {
  const entries = (csv: string, mapping?: ColumnTarget[]) => {
    const table = readTable(bytes(csv), DEFAULT_CSV_OPTIONS)
    return rowsToEntries(table, mapping ?? suggestMapping(table.headers, Math.max(...table.rows.map((r) => r.length), table.headers?.length ?? 0)), '(no title)')
  }

  it('fills the standard fields, groups, tags, dates and custom fields', () => {
    const { entries: [e], empty } = entries('title,username,password,url,notes,group,tags,created,PIN,guid\nMail,sam,pw,https://mail.example.com,hello,Work/Mail,"a, b",2024-01-02,1234,g1\n,,,,,,,,,g2')
    expect(empty).toEqual([2])
    expect(e).toMatchObject({ title: 'Mail', username: 'sam', password: 'pw', url: 'https://mail.example.com', notes: 'hello', path: ['Work', 'Mail'], tags: ['a', 'b'] })
    expect(e.created).toEqual(new Date(2024, 0, 2))
    expect(e.fields).toEqual([{ key: 'PIN', value: '1234', protected: true }])
  })

  it('gives entries without a title the host, else the user name; extra URLs become additional URLs', () => {
    const { entries: list } = entries('url,username,password\n"https://www.example.com/login, https://example.org",me,x\n,you,y\n,,z')
    expect(list.map((e) => e.title)).toEqual(['example.com', 'you', '(no title)'])
    expect(list[0].url).toBe('https://www.example.com/login')
    expect(list[0].fields).toEqual([{ key: 'KP2A_URL', value: 'https://example.org', protected: false }])
  })

  it('keeps several notes columns with their names, and an email as the user name only when there is none', () => {
    const { entries: [a, b] } = entries('name,email,username,note,comments\nA,a@x.org,,one,two\nB,b@x.org,bee,,')
    expect(a).toMatchObject({ title: 'A', username: 'a@x.org', notes: 'note: one\n\ncomments: two' })
    expect(b.username).toBe('bee')
    expect(b.fields).toEqual([{ key: 'Email', value: 'b@x.org', protected: false }])
  })

  it('stores one-time passwords: an otpauth URI as it is, a secret as a URI, an unreadable value as a field', () => {
    const { entries: list } = entries('title,totp\nA,otpauth://totp/Site:me?secret=JBSWY3DPEHPK3PXP&issuer=Site\nB,JBSWY3DPEHPK3PXP\nC,not a secret!')
    expect(list[0].fields).toEqual([{ key: 'otp', value: 'otpauth://totp/Site:me?secret=JBSWY3DPEHPK3PXP&issuer=Site', protected: true }])
    expect(list[1].fields[0]).toMatchObject({ key: 'otp', protected: true, value: expect.stringContaining('secret=JBSWY3DPEHPK3PXP') })
    expect(list[2].fields).toEqual([{ key: 'TOTP', value: 'not a secret!', protected: true }])
  })

  it('reads Bitwarden fields, drops KeePassXC root group, and names custom fields apart', () => {
    const bw = entries('folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\nBank,,login,Bank,,"PIN: 1234\nRoom: 4B",0,https://bank.example,me,pw,')
    expect(bw.entries[0]).toMatchObject({ title: 'Bank', path: ['Bank'], username: 'me', url: 'https://bank.example' })
    expect(bw.entries[0].fields).toEqual([{ key: 'PIN', value: '1234', protected: false }, { key: 'Room', value: '4B', protected: false }])
    const xc = entries('"Group","Title","Username","Password","URL","Notes","TOTP","Icon","Last Modified","Created"\n"Root/Mail","A","u","p","","","","12","2024-01-02T03:04:05Z","2023-01-02T03:04:05Z"\n"Root","B","","","","","","","",""')
    expect(xc.entries.map((e) => e.path)).toEqual([['Mail'], []])
    expect(xc.entries[0]).toMatchObject({ icon: 12, modified: new Date('2024-01-02T03:04:05Z') })
    const named = entries('title,Title,Password,x', [field('title'), { kind: 'custom', name: 'Title', protected: false }, { kind: 'custom', name: 'Password', protected: false }, { kind: 'custom', name: 'Title', protected: false }])
    expect(named.entries).toEqual([])
    const again = rowsToEntries(readTable(bytes('a,b,c,d\nT,u,v,w'), DEFAULT_CSV_OPTIONS), [field('title'), { kind: 'custom', name: 'Title', protected: false }, { kind: 'custom', name: 'Password', protected: false }, { kind: 'custom', name: 'Title', protected: false }], '')
    expect(again.entries[0].fields.map((f) => f.key)).toEqual(['Title (2)', 'Password (2)', 'Title (3)'])
  })
})
