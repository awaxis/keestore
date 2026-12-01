import { describe, expect, it } from 'vitest'
import { keyFile, newSettings, readSettings, SETTINGS_NAME, writeSettings, type SshSettings } from '../src/renderer/src/kdbx/ssh'

const utf16 = (s: string, bom = true): ArrayBuffer => {
  const t = (bom ? '﻿' : '') + s
  const b = new Uint16Array(t.length)
  for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i)
  return b.buffer
}
const utf8 = (s: string): ArrayBuffer => new TextEncoder().encode(s).slice().buffer
const file = (data: ArrayBuffer): { name: string; data: ArrayBuffer }[] => [
  { name: 'id', data: utf8('key') },
  { name: SETTINGS_NAME, data }
]
const textOf = (a: { name: string; data: ArrayBuffer }[]): string => new TextDecoder('utf-16le').decode(a.find((x) => x.name === SETTINGS_NAME)!.data)

const XML = `<?xml version="1.0" encoding="UTF-16"?>
<EntrySettings xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <AllowUseOfSshKey>true</AllowUseOfSshKey>
  <AddAtDatabaseOpen>true</AddAtDatabaseOpen>
  <RemoveAtDatabaseClose>false</RemoveAtDatabaseClose>
  <UseConfirmConstraintWhenAdding>true</UseConfirmConstraintWhenAdding>
  <UseLifetimeConstraintWhenAdding>true</UseLifetimeConstraintWhenAdding>
  <LifetimeConstraintDuration>120</LifetimeConstraintDuration>
  <Unknown a="b"><Deep>é &amp; x</Deep></Unknown>
  <Location>
    <SelectedType>attachment</SelectedType>
    <AttachmentName>id</AttachmentName>
    <SaveAttachmentToTempFile>true</SaveAttachmentToTempFile>
    <FileName>/home/x/.ssh/id</FileName>
  </Location>
</EntrySettings>`
const WANT: SshSettings = { use: true, addAtOpen: true, removeAtClose: false, confirm: true, useLifetime: true, lifetime: 120, location: 'attachment', attachment: 'id', destinations: false }

describe('KeeAgent.settings', () => {
  it('reads it in every encoding', () => {
    for (const data of [utf16(XML), utf16(XML, false), utf8(XML), utf8(`﻿${XML}`)]) expect(readSettings(file(data))).toEqual(WANT)
  })
  it('changes what was asked and keeps the rest', () => {
    const a = writeSettings(file(utf16(XML)), { ...WANT, confirm: false, lifetime: 5, attachment: 'a&<b' })
    expect(a.map((x) => x.name)).toEqual(['id', SETTINGS_NAME])
    expect(readSettings(a)).toEqual({ ...WANT, confirm: false, lifetime: 5, attachment: 'a&<b' })
    const text = textOf(a)
    expect(text).toContain('<?xml version="1.0" encoding="UTF-16"?>')
    expect(text.match(/<\?xml/g)).toHaveLength(1)
    expect(text).toContain('<Unknown a="b"><Deep>é &amp; x</Deep></Unknown>')
    expect(text).toContain('<SaveAttachmentToTempFile>true</SaveAttachmentToTempFile>')
    expect(text).toContain('<FileName>/home/x/.ssh/id</FileName>')
  })
  it('writes new ones', () => {
    const a = writeSettings([{ name: 'id', data: utf8('key') }], newSettings('id'))
    expect(readSettings(a)).toEqual(newSettings('id'))
    expect(new Uint8Array(a[1].data).slice(0, 2)).toEqual(Uint8Array.from([0xff, 0xfe]))
    expect(textOf(a)).toContain('xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"')
    // Written again without a change: the same bytes.
    expect(textOf(writeSettings(a, newSettings('id')))).toBe(textOf(a))
  })
  it('refuses what is not such a file', () => {
    for (const s of ['', 'x', '<a/>', '<EntrySettings>', '<!DOCTYPE x [<!ENTITY a "b">]><EntrySettings><AllowUseOfSshKey>&a;</AllowUseOfSshKey></EntrySettings>', 'x'.repeat(70_000)]) expect(readSettings(file(utf8(s))), s.slice(0, 20)).toBeNull()
    expect(readSettings([])).toBeNull()
    expect(readSettings(writeSettings(file(utf8('broken')), newSettings('id')))).toEqual(newSettings('id'))
  })
  it('finds the key only where it is usable', () => {
    const a = file(utf16(XML))
    expect(keyFile(a, WANT)).toBe(a[0].data)
    for (const p of [{ use: false }, { location: 'file' as const }, { attachment: 'other' }, { attachment: SETTINGS_NAME }]) expect(keyFile(a, { ...WANT, ...p })).toBeNull()
    expect(keyFile(a, null)).toBeNull()
  })
  it('sees a key limited to some hosts, and keeps that', () => {
    const a = file(utf16(XML.replace('<Location>', '<UseDestinationConstraintWhenAdding>true</UseDestinationConstraintWhenAdding><Location>')))
    expect(readSettings(a)!.destinations).toBe(true)
    expect(readSettings(writeSettings(a, { ...WANT, confirm: false }))!.destinations).toBe(true)
  })
  it('a lifetime that makes no sense becomes the usual one', () => {
    for (const n of ['0', '-1', 'x', '', '1.5', '99999999999']) expect(readSettings(file(utf8(XML.replace('>120<', `>${n}<`))))!.lifetime).toBe(600)
  })
})
