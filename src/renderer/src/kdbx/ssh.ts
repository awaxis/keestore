/**
 * The SSH key of an entry: its settings are the attachment KeeAgent.settings, as in KeeAgent and
 * KeePassXC, and the key is another attachment. What KeeStore doesn't know in the settings is kept.
 */
import * as kdbxweb from 'kdbxweb'
import type { EntryDraft } from './database'

export const SETTINGS_NAME = 'KeeAgent.settings'
const MAX_SETTINGS = 64 * 1024
/** The largest lifetime the protocol can tell. */
export const MAX_LIFETIME = 0xffffffff

export interface SshSettings {
  /** The entry's key is for the agent. */
  use: boolean
  addAtOpen: boolean
  removeAtClose: boolean
  confirm: boolean
  useLifetime: boolean
  lifetime: number
  /** 'file': a key file on disk, which KeeStore doesn't read. */
  location: 'attachment' | 'file'
  attachment: string
  /** The key may only be used towards some hosts. KeeStore can't ask for that: it doesn't add such a key. */
  destinations: boolean
}

export const newSettings = (attachment: string): SshSettings => ({
  use: true,
  addAtOpen: true,
  removeAtClose: true,
  confirm: false,
  useLifetime: false,
  lifetime: 600,
  location: 'attachment',
  attachment,
  destinations: false
})

const BLANK =
  '<EntrySettings xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"></EntrySettings>'

function decode(data: ArrayBuffer): string {
  const b = new Uint8Array(data)
  const wide = (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0x3c && b[1] === 0)
  const wideBig = (b[0] === 0xfe && b[1] === 0xff) || (b[0] === 0 && b[1] === 0x3c)
  return new TextDecoder(wide ? 'utf-16le' : wideBig ? 'utf-16be' : 'utf-8').decode(b)
}

function encode(text: string): ArrayBuffer {
  const all = `﻿<?xml version="1.0" encoding="UTF-16"?>\r\n${text}`
  const out = new DataView(new ArrayBuffer(all.length * 2))
  for (let i = 0; i < all.length; i++) out.setUint16(i * 2, all.charCodeAt(i), true)
  return out.buffer
}

function parse(data: ArrayBuffer): Element | null {
  if (data.byteLength > MAX_SETTINGS) return null
  const text = decode(data).replace(/^\s*<\?xml[^>]*\?>/, '')
  // No settings file has one, and entities could make a small file huge.
  if (/<!DOCTYPE/i.test(text)) return null
  try {
    const root = kdbxweb.XmlUtils.parse(text).documentElement
    return root?.nodeName === 'EntrySettings' ? root : null
  } catch {
    return null
  }
}

const child = (el: Element | null, name: string): Element | null => {
  for (let n = el?.firstChild ?? null; n; n = n.nextSibling) if (n.nodeName === name) return n as Element
  return null
}
const text = (el: Element | null, name: string): string | null => child(el, name)?.textContent?.trim() ?? null
const bool = (el: Element | null, name: string): boolean => /^(true|1)$/i.test(text(el, name) ?? '')

/** The settings an entry has. Null if it has none, or if they can't be read. */
export function readSettings(attachments: EntryDraft['attachments']): SshSettings | null {
  const file = attachments.find((a) => a.name === SETTINGS_NAME)
  const root = file ? parse(file.data) : null
  if (!root) return null
  const location = child(root, 'Location')
  const lifetime = Number(text(root, 'LifetimeConstraintDuration') ?? '')
  return {
    use: bool(root, 'AllowUseOfSshKey'),
    addAtOpen: bool(root, 'AddAtDatabaseOpen'),
    removeAtClose: bool(root, 'RemoveAtDatabaseClose'),
    confirm: bool(root, 'UseConfirmConstraintWhenAdding'),
    useLifetime: bool(root, 'UseLifetimeConstraintWhenAdding'),
    lifetime: Number.isInteger(lifetime) && lifetime > 0 && lifetime <= MAX_LIFETIME ? lifetime : 600,
    location: text(location, 'SelectedType')?.toLowerCase() === 'attachment' ? 'attachment' : 'file',
    attachment: text(location, 'AttachmentName') ?? '',
    destinations: bool(root, 'UseDestinationConstraintWhenAdding')
  }
}

/** The entry's attachments with these settings written in. */
export function writeSettings(attachments: EntryDraft['attachments'], s: SshSettings): EntryDraft['attachments'] {
  const old = attachments.find((a) => a.name === SETTINGS_NAME)
  const root = (old && parse(old.data)) ?? kdbxweb.XmlUtils.parse(BLANK).documentElement
  const doc = root.ownerDocument
  const put = (el: Element, name: string, value: string): void => {
    let node = child(el, name)
    if (!node) el.appendChild((node = doc.createElement(name)))
    node.textContent = value
  }
  put(root, 'AllowUseOfSshKey', String(s.use))
  put(root, 'AddAtDatabaseOpen', String(s.addAtOpen))
  put(root, 'RemoveAtDatabaseClose', String(s.removeAtClose))
  put(root, 'UseConfirmConstraintWhenAdding', String(s.confirm))
  put(root, 'UseLifetimeConstraintWhenAdding', String(s.useLifetime))
  put(root, 'LifetimeConstraintDuration', String(s.lifetime))
  let location = child(root, 'Location')
  if (!location) root.appendChild((location = doc.createElement('Location')))
  put(location, 'SelectedType', s.location)
  put(location, 'AttachmentName', s.attachment)
  if (!child(location, 'SaveAttachmentToTempFile')) put(location, 'SaveAttachmentToTempFile', 'false')
  if (!child(location, 'FileName')) put(location, 'FileName', '')
  const data = encode(kdbxweb.XmlUtils.serialize(doc).replace(/^\s*<\?xml[^>]*\?>/, '').trim())
  const file = { name: SETTINGS_NAME, data }
  return old ? attachments.map((a) => (a === old ? file : a)) : [...attachments, file]
}

/** The key file of an entry, if its settings name one that is there. */
export function keyFile(attachments: EntryDraft['attachments'], s: SshSettings | null): ArrayBuffer | null {
  if (!s?.use || s.location !== 'attachment' || s.attachment === SETTINGS_NAME) return null
  return attachments.find((a) => a.name === s.attachment)?.data ?? null
}

/** The attachments that may be a key. */
export const candidates = (attachments: EntryDraft['attachments']): string[] => attachments.map((a) => a.name).filter((n) => n !== SETTINGS_NAME)
