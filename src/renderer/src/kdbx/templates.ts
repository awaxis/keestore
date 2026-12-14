/**
 * Entry templates. The templates are the entries of the group chosen in the database settings.
 * The fields of a template, their order and their labels are described in fields of its own
 * (`_etm_…`), in the format of the KPEntryTemplates plugin of KeePass:
 * - `_etm_template`: 1 for a template
 * - `_etm_position_X`, `_etm_title_X`, `_etm_type_X`, `_etm_options_X`: the field X
 * - `_etm_template_uuid`, in an entry made from a template: which one
 */
import * as kdbxweb from 'kdbxweb'
import type { ContextMenuItem } from '../../../shared/api'
import { t } from '../../../shared/i18n'
import { HIDE_ENTRY } from './browser'
import { ENTRY_SETTINGS } from './browserAccess'
import { cloneEntry, customFields, fieldText, isExpired, isInside, isMetaField, isProtected, recycleBin, StdField, templatesGroup, trimHistory, type CustomField, type Entry, type Group, type Kdbx } from './database'
import { pushHistory } from './itemData'
import { isTotpField } from './totp'
import { isUrlField } from './urls'

const TEMPLATE = '_etm_template'
const LINK = '_etm_template_uuid'
const POSITION = '_etm_position_'
const TITLE = '_etm_title_'
const TYPE = '_etm_type_'

const standard = new Set<string>(Object.values(StdField))

export const isTemplate = (e: Entry): boolean => fieldText(e, TEMPLATE).trim() === '1'

/** An entry made from a template: its `_etm_` fields are not for the user. In a template they are ordinary fields. */
export const hidesMeta = (e: Entry): boolean => e.fields.has(LINK) && !isTemplate(e)

// ---------------------------------------------------------------- layout

export interface LayoutItem {
  key: string
  label: string
  divider: boolean
  secret: boolean
}

/** What a template says of its fields, in order. */
export function templateLayout(template: Entry): LayoutItem[] {
  const items: { item: LayoutItem; position: number }[] = []
  for (const field of template.fields.keys()) {
    if (!field.startsWith(POSITION)) continue
    const key = field.slice(POSITION.length)
    if (!key) continue
    const type = fieldText(template, TYPE + key).trim().toLowerCase()
    const position = Number.parseInt(fieldText(template, field), 10)
    items.push({
      item: { key, label: fieldText(template, TITLE + key).trim() || key, divider: type === 'divider', secret: type.startsWith('protected') },
      position: Number.isNaN(position) ? Infinity : position
    })
  }
  return items.sort((a, b) => (a.position === b.position ? 0 : a.position - b.position)).map((x) => x.item)
}

const uuidHex = (e: Entry): string => kdbxweb.ByteUtils.bytesToHex(e.uuid.toBytes()).toUpperCase()

/** The template an entry was made from, if the database still has it. */
export function templateOf(db: Kdbx, e: Entry): Entry | undefined {
  if (!hidesMeta(e)) return undefined
  const hex = fieldText(e, LINK).replace(/-/g, '').trim()
  if (!/^[0-9a-f]{32}$/i.test(hex)) return undefined
  const id = new kdbxweb.KdbxUuid(kdbxweb.ByteUtils.arrayToBuffer(kdbxweb.ByteUtils.hexToBytes(hex))).id
  for (const x of db.getDefaultGroup().allEntries()) if (x.uuid.id === id) return isTemplate(x) ? x : undefined
  return undefined
}

/** A custom field to show, by its index, or a divider. Without a label, it goes by its own name. */
export type Arranged = { index: number; label?: string } | { divider: string }

/** The fields in the order of the template, with its dividers. The others follow. */
export function arrangeFields(layout: LayoutItem[], fields: CustomField[], shown: (f: CustomField) => boolean): Arranged[] {
  const out: Arranged[] = []
  const placed = new Set<number>()
  let divider: string | null = null
  for (const { key, label, divider: isDivider } of layout) {
    if (isDivider) {
      divider = label
      continue
    }
    const index = fields.findIndex((f, i) => f.key === key && !f.typed && !placed.has(i) && shown(f))
    if (index < 0) continue
    // A divider with nothing after it isn't shown.
    if (divider !== null) out.push({ divider })
    divider = null
    placed.add(index)
    out.push({ index, label })
  }
  fields.forEach((f, index) => {
    if (!placed.has(index) && shown(f)) out.push({ index })
  })
  return out
}

/** An empty value is read from a file as not hidden. The fields the template hides are hidden again before one is typed. */
export function hideSecrets(layout: LayoutItem[], fields: CustomField[]): CustomField[] {
  const secret = new Set(layout.filter((x) => x.secret && !x.divider).map((x) => x.key))
  return fields.map((f) => (!f.value && secret.has(f.key) ? { ...f, protected: true } : f))
}

// ---------------------------------------------------------------- using a template

/** What a copy for another site must not take along. */
function forgetBrowser(e: Entry): void {
  if (!e.customData) return
  e.customData.delete(ENTRY_SETTINGS)
  e.customData.delete(HIDE_ENTRY)
  if (!e.customData.size) e.customData = undefined
}

/** Adds a copy of a template to a group. Inside the templates group the copy is a template too. */
/** A copy of a template in `target`. `apart`: made apart from the database, as K.newEntry. */
export function addFromTemplate(db: Kdbx, template: Entry, target: Group, apart = false): Entry {
  const e = cloneEntry(template, apart ? undefined : target)
  if (apart) e.parentGroup = target
  forgetBrowser(e)
  if (isExpired(e)) e.times.expires = false
  if (!isTemplate(template) || isInside(target, templatesGroup(db))) return e
  const custom = new Map([...e.fields].filter(([key]) => !standard.has(key) && !isMetaField(key)))
  for (const key of [...e.fields.keys()]) if (!standard.has(key)) e.fields.delete(key)
  for (const { key, divider, secret } of templateLayout(template)) {
    // Standard fields and @exp_date, @confirm… are not custom fields.
    if (divider || standard.has(key) || key.startsWith('@') || isMetaField(key)) continue
    const value = custom.get(key)
    custom.delete(key)
    if (value === undefined && (isUrlField(key) || isTotpField(key))) continue
    e.fields.set(key, secret && !(value instanceof kdbxweb.ProtectedValue) ? kdbxweb.ProtectedValue.fromString(value ?? '') : (value ?? ''))
  }
  for (const [key, value] of custom) e.fields.set(key, value)
  e.fields.set(LINK, uuidHex(template))
  return e
}

// ---------------------------------------------------------------- making a template

/** Whether an entry can become a template: there is a group for it, and it isn't one there already. */
export function canBeTemplate(db: Kdbx, e: Entry): boolean {
  const group = templatesGroup(db)
  return !!group && !isInside(e, recycleBin(db)) && !(isInside(e, group) && isTemplate(e))
}

/** Writes the `_etm_` fields: the layout the entry has or follows, then its other custom fields. */
function describe(db: Kdbx, e: Entry): void {
  const origin = templateOf(db, e)
  e.fields.delete(LINK)
  if (origin) for (const [key, value] of origin.fields) if (isMetaField(key) && key !== LINK) e.fields.set(key, value)
  e.fields.set(TEMPLATE, '1')
  const known = new Set(templateLayout(e).map((x) => x.key))
  let next = 0
  for (const key of e.fields.keys()) if (key.startsWith(POSITION)) next = Math.max(next, (Number.parseInt(fieldText(e, key), 10) || 0) + 1)
  for (const { key } of customFields(e)) {
    if (known.has(key) || isMetaField(key) || isUrlField(key) || isTotpField(key)) continue
    e.fields.set(POSITION + key, String(next++))
    e.fields.set(TITLE + key, key)
    e.fields.set(TYPE + key, isProtected(e, key) ? 'Protected Inline' : 'Inline')
  }
}

/** Adds a template made from an entry, which stays as it is. */
export function copyAsTemplate(db: Kdbx, e: Entry): Entry | undefined {
  const group = templatesGroup(db)
  if (!group || !canBeTemplate(db, e)) return undefined
  const copy = cloneEntry(e, group)
  forgetBrowser(copy)
  describe(db, copy)
  return copy
}

/** Turns an entry into a template: it moves to the templates group, unless it is there. */
export function convertToTemplate(db: Kdbx, e: Entry): Entry | undefined {
  const group = templatesGroup(db)
  if (!group || !canBeTemplate(db, e)) return undefined
  pushHistory(e)
  describe(db, e)
  e.times.update()
  trimHistory(db, e)
  if (!isInside(e, group)) db.move(e, group)
  return e
}

// ---------------------------------------------------------------- menu

/** A native menu shows at most 40 items. */
const MAX_ITEMS = 40
const MAX_LABEL = 60

/** In a native menu, & marks a shortcut letter. */
const menuLabel = (text: string): string => {
  const name = text || t('untitled')
  return (name.length > MAX_LABEL ? `${name.slice(0, MAX_LABEL - 1)}…` : name).replace(/&/g, '&&')
}

/** What the id of a template is in a menu. */
export const TEMPLATE_ITEM = 'template:'

function limited(items: ContextMenuItem[], size: (item: ContextMenuItem) => number): ContextMenuItem[] {
  if (items.length <= MAX_ITEMS) return items
  const n = items.slice(MAX_ITEMS - 1).reduce((sum, item) => sum + size(item), 0)
  return [...items.slice(0, MAX_ITEMS - 1), { id: 'more', label: t('template.more', { n }), enabled: false }]
}

/**
 * The templates as a menu: those of the group, and its subgroups as submenus. A context menu has
 * three levels, so what is deeper is listed in the last one. Null without a templates group.
 */
export function templateMenu(db: Kdbx): ContextMenuItem[] | null {
  const group = templatesGroup(db)
  if (!group) return null
  const bin = recycleBin(db)
  const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  const entries = (list: Entry[]): ContextMenuItem[] =>
    list
      .map((e) => ({ id: e.uuid.id, title: fieldText(e, StdField.Title) }))
      .sort((a, b) => byName(a.title, b.title))
      .map(({ id, title }) => ({ id: TEMPLATE_ITEM + id, label: menuLabel(title) }))
  const subgroups = group.groups
    .filter((g) => g !== bin)
    .map((g) => ({ name: g.name ?? '', list: [...g.allEntries()].filter((e) => !isInside(e, bin)) }))
    .filter((g) => g.list.length)
    .sort((a, b) => byName(a.name, b.name))
  const counts = new Map<ContextMenuItem, number>()
  const menus = subgroups.map(({ name, list }): ContextMenuItem => {
    const item: ContextMenuItem = { label: menuLabel(name), submenu: limited(entries(list), () => 1) }
    counts.set(item, list.length)
    return item
  })
  return limited([...menus, ...entries(group.entries)], (item) => counts.get(item) ?? 1)
}
