/**
 * The suggested custom icons (CR-091): always offered by Choose Icon, and copied into a database with the first entry
 * or group saved with one. Only the vault engine holds their images. Their IDs are fixed, so an icon chosen in two
 * copies of a database is the same one once they are merged.
 */
import type * as kdbxweb from 'kdbxweb'
import { t } from '../../../shared/i18n'
import { addCustomIcon, type CustomIconInfo } from './database'
import { suggestedIconImages } from './suggestedIconImages'

/** In the order shown, named in the interface's language. */
const suggestedIcons = (): { id: string; name: string; image: keyof typeof suggestedIconImages }[] => [
  { id: 'v38tQ+BPkGfFE+iThV8RCg==', name: t('icons.suggest.customer'), image: 'customer' },
  { id: 'gBThDWIkLMCQ91sYF0YfMA==', name: t('icons.suggest.work'), image: 'work' },
  { id: 'LTgJOe6js5tnqvuHFAkrKQ==', name: t('icons.suggest.users'), image: 'users' },
  { id: '8E+cx4dCwRBvz4ejXpwASg==', name: t('icons.suggest.company'), image: 'company' },
  { id: 'RXrsR0vUDQsy6vdQihL0RA==', name: t('icons.suggest.contract'), image: 'contract' },
  { id: 'cy0qNu0ITLsqioa7bP7cBw==', name: t('icons.suggest.network'), image: 'network' },
  { id: 'tX9GHBzBgzYHjRlBRgK6wA==', name: t('icons.suggest.cloud'), image: 'cloud' },
  { id: '4y3jBHBzyvbi+ducfiOE5A==', name: t('icons.suggest.database'), image: 'database' },
  { id: 'zyrLUcZW3bp5A37EbPJT7g==', name: t('icons.suggest.ai'), image: 'ai' },
  { id: 'viq/yznk8rWU6c3uVk7Dvw==', name: t('icons.suggest.code'), image: 'code' },
  { id: 'eie1Famy+2YKpFaWjDZsiw==', name: t('icons.suggest.git'), image: 'git' },
  { id: 'bYhLFwgoWuI/dXLCwAnTyg==', name: t('icons.suggest.container'), image: 'container' },
  { id: 'n1Aj22kwi9cI2a6Pe1QW7w==', name: t('icons.suggest.security'), image: 'security' },
  { id: 'KWSo/fEMAiJ2FovI+blnbw==', name: t('icons.suggest.passkey'), image: 'passkey' },
  { id: 'nB625sWeFQzk4ulSRQIv9w==', name: t('icons.suggest.tag'), image: 'tag' },
  { id: 'RvuWvBn7NXhM7bsLysVLHg==', name: t('icons.suggest.tags'), image: 'tags' },
  { id: 'EHMI7tM2UgK8tGpM1YDwTQ==', name: t('icons.suggest.card'), image: 'card' },
  { id: 'pt8TbLYRZi/9JbSryeVvSA==', name: t('icons.suggest.invoice'), image: 'invoice' },
  { id: 'aBe9Qopo7GPoHSOk5XcSRA==', name: t('icons.suggest.shopping'), image: 'shopping' },
  { id: 'LAwLVMC2W0sEvLl/HFKE2g==', name: t('icons.suggest.passport'), image: 'passport' },
  { id: '4J1dBjZjROmlU4FW8y4zRQ==', name: t('icons.suggest.health'), image: 'health' },
  { id: 'btC/COBifTOK9FkEq7Xoug==', name: t('icons.suggest.car'), image: 'car' },
  { id: 'DIhwVj/4GSaW9lvEARmIxQ==', name: t('icons.suggest.travel'), image: 'travel' },
  { id: 'sh5Ae1veYZgGtDTjzSa2lg==', name: t('icons.suggest.games'), image: 'games' }
]

const bytes = (base64: string): ArrayBuffer => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer

/** The whole set, for the picker. */
export const suggestedIconList = (): CustomIconInfo[] => suggestedIcons().map((s) => ({ id: s.id, name: s.name, data: bytes(suggestedIconImages[s.image]) }))

/** Icons of installed sets chosen for a draft (CR-093), by ID; the oldest go first. */
const offered = new Map<string, CustomIconInfo>()

export function offerIcon(icon: CustomIconInfo): void {
  offered.delete(icon.id)
  offered.set(icon.id, icon)
  for (const id of offered.keys()) {
    if (offered.size <= 500) break
    offered.delete(id)
  }
}

export function offeredIcon(id: string): CustomIconInfo | null {
  const s = suggestedIcons().find((i) => i.id === id)
  return s ? { id, name: s.name, data: bytes(suggestedIconImages[s.image]) } : (offered.get(id) ?? null)
}

/** Copies the icon an entry or a group is about to get into the database, when it's one offered that it lacks. */
export function keepOfferedIcon(db: kdbxweb.Kdbx, id: string | null): void {
  if (!id || db.meta.customIcons.has(id)) return
  const icon = offeredIcon(id)
  if (icon) addCustomIcon(db, icon.data, icon.name, icon.id)
}
