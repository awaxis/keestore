/**
 * What the vault engine sends a window about groups and entries (CR-057): what the window shows,
 * never a secret. Passwords and protected fields go out as "hidden", without their value.
 */
import type { EntryRow, EntryView, FieldView, GroupView } from '@shared/engine'
import { attachments, customIconOf, entryTotp, fieldText, isExpired, isInside, isProtected, recycleBin, StdField, type Entry, type Group, type Kdbx } from '../kdbx/database'
import { pathText } from '../kdbx/groupPath'
import { hasPasskey, PK } from '../kdbx/passkey'
import { isTotpField } from '../kdbx/totp'

/** A standard field shown in the list: empty when it is protected (its value is never sent). */
const shown = (e: Entry, key: string): string => (isProtected(e, key) ? '' : fieldText(e, key))

const time = (d: Date | undefined): number => d?.getTime() ?? 0

export function groupView(db: Kdbx, g: Group, bin = recycleBin(db)): GroupView {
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
    expanded: g.expanded !== false
  }
}

/** Every group, parents before their children, in the database's order. */
export function groupViews(db: Kdbx): GroupView[] {
  const out: GroupView[] = []
  const bin = recycleBin(db)
  const walk = (g: Group): void => {
    out.push(groupView(db, g, bin))
    for (const c of g.groups) walk(c)
  }
  walk(db.getDefaultGroup())
  return out
}

export function entryRow(db: Kdbx, e: Entry): EntryRow {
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
    hasPasskey: hasPasskey(e)
  }
}

/** The list's own fields: sent in the row, unless protected. */
const rowFields = new Set<string>([StdField.Title, StdField.UserName, StdField.URL])

/**
 * Secrets whatever their protection flag: other apps often store one-time password secrets and
 * passkey keys unprotected.
 */
export const alwaysHidden = (key: string): boolean => key === StdField.Password || key === PK.PRIVATE_KEY || isTotpField(key)

function fieldView(e: Entry, key: string): FieldView {
  return isProtected(e, key) || alwaysHidden(key) ? { key, hidden: true } : { key, hidden: false, value: fieldText(e, key) }
}

export function entryView(db: Kdbx, e: Entry): EntryView {
  const fields: FieldView[] = []
  for (const key of e.fields.keys()) {
    if (key === StdField.Password || (rowFields.has(key) && !isProtected(e, key))) continue
    fields.push(fieldView(e, key))
  }
  return {
    ...entryRow(db, e),
    fields,
    password: e.fields.has(StdField.Password) ? { key: StdField.Password, hidden: true } : null,
    attachmentList: attachments(e),
    history: e.history.length
  }
}
