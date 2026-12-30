/**
 * What the vault engine sends a window about groups and entries (CR-057): what the window shows,
 * never a secret. Passwords and protected fields go out as "hidden", without their value.
 */
import type { ChangedPart, EntryRow, EntryView, GroupDetails, GroupView, PathItem, TextView } from '@shared/engine'
import { inheritedSequence } from '../kdbx/autotype'
import { associations, attachments, customFields, customIconOf, entryTotp, fieldText, formatUuid, isExpired, isInside, isProtected, recycleBin, StdField, type Entry, type Group, type Kdbx } from '../kdbx/database'
import { groupPath, pathText } from '../kdbx/groupPath'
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
const shown = (e: Entry, key: string): string => (isProtected(e, key) ? '' : fieldText(e, key))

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

/** `shared`: the entries in live shares (sharedEntries), read once for a whole list. */
export function entryRow(db: Kdbx, e: Entry, shared: Set<Entry> = sharedEntries(db)): EntryRow {
  const group = e.parentGroup
  return {
    id: e.uuid.id,
    group: group?.uuid.id ?? '',
    groupPath: group ? pathText(group) : '',
    title: shown(e, StdField.Title),
    userName: shown(e, StdField.UserName),
    url: shown(e, StdField.URL),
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
    hasTotp: !!entryTotp(e),
    hasPasskey: hasPasskey(e),
    shared: shared.has(e)
  }
}

/**
 * Secrets whatever their protection flag: other apps often store one-time password secrets and
 * passkey keys unprotected.
 */
export const alwaysHidden = (key: string): boolean => key === StdField.Password || key === PK.PRIVATE_KEY || isTotpField(key)

function textView(e: Entry, key: string): TextView {
  const value = fieldText(e, key)
  return isProtected(e, key) || alwaysHidden(key) ? { value: '', hidden: true, filled: value !== '' } : { value, hidden: false, filled: value !== '' }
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
  const group = entry.parentGroup
  const passkey = draftPasskey(customFields(e))
  const template = version ? undefined : templateOf(db, e)
  return {
    id: entry.uuid.id,
    path: group ? pathOf(groupPath(group)) : [],
    uuid: formatUuid(entry.uuid),
    created: time(e.times.creationTime),
    modified: time(e.times.lastModTime),
    icon: e.icon ?? 0,
    customIcon: customIconOf(db, e),
    title: textView(e, StdField.Title),
    username: textView(e, StdField.UserName),
    password: textView(e, StdField.Password),
    url: textView(e, StdField.URL),
    notes: textView(e, StdField.Notes),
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
    custom: customFields(e).map((f) => ({ ...textView(e, f.key), key: f.key, protected: f.protected })),
    totpFields: [...usedTotpFields(customFields(e))],
    hasTotp: !!entryTotp(e),
    passkey: passkey && { relyingParty: passkey.relyingParty, username: passkey.username, credentialId: passkey.credentialId },
    hidesMeta: hidesMeta(e),
    layout: template ? templateLayout(template) : [],
    attachments: attachments(e),
    shareExclude: shareExcludeOf(e),
    shareInherited: inheritedExclude(entry),
    browser: browserOptions(e),
    browserHosts: [...new Set(entryUrls(e).map(hostOf).filter(Boolean))],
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
