/**
 * What the vault engine sends a window about groups and entries (CR-057): what the window shows,
 * never a secret. Passwords and protected fields go out as "hidden", without their value.
 */
import type { ChangedPart, EntryRow, EntryView, GroupDetails, GroupView, PathItem, RefSource, TextView } from '@shared/engine'
import { inheritedSequence } from '../kdbx/autotype'
import { associations, attachments, customFields, customIconOf, fieldText, formatUuid, isExpired, isInside, isProtected, recycleBin, StdField, type Entry, type Group, type Kdbx } from '../kdbx/database'
import { groupPath, pathText } from '../kdbx/groupPath'
import { FieldRefs, hasReference } from '../kdbx/fieldRefs'
import { browserOptions } from '../kdbx/browserAccess'
import { entryUrls, hostOf } from '../kdbx/browser'
import { notesMonospace } from '../kdbx/notes'
import { groupShareExcludeOf, inheritedExclude, shareExcludeOf } from '../kdbx/shareExclude'
import { draftPasskey, hasPasskey, isPasskeyField, PK } from '../kdbx/passkey'
import { sharedEntries, sharedGroupIds } from '../kdbx/share'
import { hidesMeta, templateLayout, templateOf } from '../kdbx/templates'
import { isTotpField, usedTotpFields } from '../kdbx/totp'
import { isUrlField } from '../kdbx/urls'

/** A standard field shown in the list: empty when it is protected (its value is never sent). */
const shown = (e: Entry, key: string, refs: FieldRefs): string => (isProtected(e, key) ? '' : refs.shown(e, key))

const time = (d: Date | undefined): number => d?.getTime() ?? 0

export function groupView(db: Kdbx, g: Group, bin = recycleBin(db), shared: Set<string> = sharedGroupIds(db)): GroupView {
  return {
    id: g.uuid.id,
    parent: g.parentGroup?.uuid.id ?? null,
    name: g.name ?? '',
    icon: g.icon ?? 48,
    customIcon: customIconOf(db, g),
    entries: g.entries.length,
    recycleBin: g === bin,
    inRecycleBin: isInside(g, bin),
    expired: isExpired(g),
    expanded: g.expanded !== false,
    shared: shared.has(g.uuid.id)
  }
}

/** Every group, parents before their children, in the database's order. */
export function groupViews(db: Kdbx): GroupView[] {
  const out: GroupView[] = []
  const bin = recycleBin(db)
  const shared = sharedGroupIds(db)
  const walk = (g: Group): void => {
    out.push(groupView(db, g, bin, shared))
    for (const c of g.groups) walk(c)
  }
  walk(db.getDefaultGroup())
  return out
}

/** `shared`: the entries in live shares (sharedEntries); `refs`: the field references. Both read once for a whole list. */
export function entryRow(db: Kdbx, e: Entry, shared: Set<Entry> = sharedEntries(db), refs = new FieldRefs(db)): EntryRow {
  const group = e.parentGroup
  return {
    id: e.uuid.id,
    group: group?.uuid.id ?? '',
    groupPath: group ? pathText(group) : '',
    title: shown(e, StdField.Title, refs),
    userName: shown(e, StdField.UserName, refs),
    url: shown(e, StdField.URL, refs),
    tags: [...e.tags],
    icon: e.icon ?? 0,
    customIcon: customIconOf(db, e),
    fgColor: e.fgColor ?? null,
    bgColor: e.bgColor ?? null,
    created: time(e.times.creationTime),
    modified: time(e.times.lastModTime),
    expires: e.times.expires && e.times.expiryTime ? e.times.expiryTime.getTime() : null,
    expired: isExpired(e),
    hasPassword: fieldText(e, StdField.Password) !== '',
    attachments: e.binaries.size,
    hasTotp: !!refs.totp(e),
    hasPasskey: hasPasskey(e),
    shared: shared.has(e)
  }
}

/**
 * Secrets whatever their protection flag: other apps often store one-time password secrets and
 * passkey keys unprotected.
 */
export const alwaysHidden = (key: string): boolean => key === StdField.Password || key === PK.PRIVATE_KEY || isTotpField(key)

/** Whether a field's value is hidden: a secret of its own, or one it refers to (`viaSecret`, CR-068). */
export const isHidden = (e: Entry, key: string, viaSecret: boolean): boolean => isProtected(e, key) || alwaysHidden(key) || viaSecret

function textView(e: Entry, key: string, refs: FieldRefs): TextView {
  const r = refs.read(e, key)
  const hidden = isHidden(e, key, r.secret)
  const source = r.entries.find((x) => x.uuid.id !== e.uuid.id)
  return {
    value: hidden ? '' : r.text,
    hidden,
    filled: r.text !== '',
    ...(r.unresolved ? { ref: 'unresolved' as const } : source ? { ref: { id: source.uuid.id, title: refs.shown(source, StdField.Title) } } : {})
  }
}

/** An entry as the Insert Field Reference dialog lists it (CR-068). */
export function refSource(e: Entry, refs: FieldRefs): RefSource {
  const notes = shown(e, StdField.Notes, refs).slice(0, 400).replace(/\s+/g, ' ').trim()
  return {
    id: e.uuid.id,
    groupPath: e.parentGroup ? pathText(e.parentGroup) : '',
    title: shown(e, StdField.Title, refs),
    userName: shown(e, StdField.UserName, refs),
    url: shown(e, StdField.URL, refs),
    notes: notes.slice(0, 200)
  }
}

/** What a text being typed reads once its references are resolved: hidden when one brings a secret. */
export function refPreview(refs: FieldRefs, entry: string, field: string, text: string): TextView {
  const r = refs.readText(entry, field, text)
  return { value: r.secret ? '' : r.text, hidden: r.secret, filled: r.text !== '', ...(r.unresolved ? { ref: 'unresolved' as const } : {}) }
}

/** The title as the header shows it: a reference that brings a secret stays as it is written. */
function titleView(e: Entry, refs: FieldRefs): TextView {
  const view = textView(e, StdField.Title, refs)
  const raw = fieldText(e, StdField.Title)
  return view.hidden && !isProtected(e, StdField.Title) && hasReference(raw) ? { ...view, value: raw, hidden: false } : view
}

const pathOf = (groups: Group[]): PathItem[] => groups.map((g) => ({ id: g.uuid.id, name: g.name ?? '' }))

const sameFields = (a: Entry, b: Entry, test: (key: string) => boolean): boolean =>
  JSON.stringify(customFields(a).filter((f) => test(f.key))) === JSON.stringify(customFields(b).filter((f) => test(f.key)))

/** What the edit after `version` changed, `next` being the version after it (or the entry). */
export function changedParts(version: Entry, next: Entry): ChangedPart[] {
  const parts: ChangedPart[] = []
  const std: [string, ChangedPart][] = [
    [StdField.Title, 'title'],
    [StdField.UserName, 'username'],
    [StdField.Password, 'password'],
    [StdField.URL, 'url'],
    [StdField.Notes, 'notes']
  ]
  for (const [key, part] of std) if (fieldText(version, key) !== fieldText(next, key)) parts.push(part)
  if (!sameFields(version, next, isUrlField)) parts.push('urls')
  if (!sameFields(version, next, isTotpField)) parts.push('totp')
  if (!sameFields(version, next, isPasskeyField)) parts.push('passkey')
  const autoTypeOf = (e: Entry): string => JSON.stringify([e.autoType.enabled, e.autoType.defaultSequence || '', associations(e)])
  if (autoTypeOf(version) !== autoTypeOf(next)) parts.push('autotype')
  if (version.binaries.size !== next.binaries.size) parts.push('files')
  if ((version.fgColor ?? '') !== (next.fgColor ?? '') || (version.bgColor ?? '') !== (next.bgColor ?? '')) parts.push('colors')
  return parts
}

/**
 * What the inspector shows of an entry. `version`: one of its versions, shown with the entry's
 * place (its path and inherited sequence) and without a history of its own.
 */
export function entryView(db: Kdbx, entry: Entry, version?: Entry): EntryView {
  const e = version ?? entry
  const refs = new FieldRefs(db)
  const group = entry.parentGroup
  const passkey = draftPasskey(customFields(e))
  const template = version ? undefined : templateOf(db, e)
  return {
    id: entry.uuid.id,
    path: group ? pathOf(groupPath(group)) : [],
    uuid: formatUuid(entry.uuid),
    inRecycleBin: isInside(entry, recycleBin(db)),
    created: time(e.times.creationTime),
    modified: time(e.times.lastModTime),
    icon: e.icon ?? 0,
    customIcon: customIconOf(db, e),
    title: titleView(e, refs),
    username: textView(e, StdField.UserName, refs),
    password: textView(e, StdField.Password, refs),
    url: textView(e, StdField.URL, refs),
    notes: textView(e, StdField.Notes, refs),
    notesMonospace: notesMonospace(e),
    tags: [...e.tags],
    expires: e.times.expires && e.times.expiryTime ? e.times.expiryTime.getTime() : null,
    expired: isExpired(e),
    fgColor: e.fgColor ?? '',
    bgColor: e.bgColor ?? '',
    autoType: e.autoType.enabled,
    autoTypeSeq: e.autoType.defaultSequence ?? '',
    inheritedSequence: inheritedSequence(entry),
    windows: associations(e),
    custom: customFields(e).map((f) => ({ ...textView(e, f.key, refs), key: f.key, protected: f.protected })),
    totpFields: [...usedTotpFields(customFields(e))],
    hasTotp: !!refs.totp(e),
    passkey: passkey && { relyingParty: passkey.relyingParty, username: passkey.username, credentialId: passkey.credentialId },
    hidesMeta: hidesMeta(e),
    layout: template ? templateLayout(template) : [],
    attachments: attachments(e),
    shareExclude: shareExcludeOf(e),
    shareInherited: inheritedExclude(entry),
    browser: browserOptions(e),
    browserHosts: [...new Set(entryUrls(e, refs).map(hostOf).filter(Boolean))],
    history: version
      ? []
      : entry.history.map((h, i) => ({ modified: time(h.times.lastModTime), icon: h.icon ?? 0, customIcon: customIconOf(db, h), changed: changedParts(h, entry.history[i + 1] ?? entry) }))
  }
}

export function groupDetails(db: Kdbx, g: Group): GroupDetails {
  const parent = g.parentGroup
  return {
    id: g.uuid.id,
    path: parent ? pathOf(groupPath(parent)) : null,
    uuid: formatUuid(g.uuid),
    created: time(g.times.creationTime),
    modified: time(g.times.lastModTime),
    icon: g.icon ?? 48,
    customIcon: customIconOf(db, g),
    name: g.name ?? '',
    notes: g.notes ?? '',
    notesMonospace: notesMonospace(g),
    expires: g.times.expires && g.times.expiryTime ? g.times.expiryTime.getTime() : null,
    expired: isExpired(g),
    enableAutoType: g.enableAutoType ?? null,
    defaultAutoTypeSeq: g.defaultAutoTypeSeq ?? '',
    enableSearching: g.enableSearching ?? null,
    recycleBin: g === recycleBin(db),
    inRecycleBin: isInside(g, recycleBin(db)),
    entries: g.entries.length,
    groups: g.groups.length,
    allEntries: [...g.allEntries()].length,
    shareExclude: groupShareExcludeOf(g),
    shareInherited: inheritedExclude(g),
    fieldsBelow: fieldsBelow(g)
  }
}

const STANDARD_FIELDS = new Set(['Title', 'UserName', 'Password', 'URL', 'Notes'])

/** CR-080: the custom field names in a group and below (not URLs, one-time codes or passkeys), sorted, 200 at most. */
function fieldsBelow(g: Group): string[] {
  const found = new Set<string>()
  for (const e of g.allEntries()) {
    for (const key of e.fields.keys()) if (!STANDARD_FIELDS.has(key) && !isUrlField(key) && !isTotpField(key) && !isPasskeyField(key)) found.add(key)
    if (found.size >= 200) break
  }
  return [...found].sort((a, b) => a.localeCompare(b))
}
