/**
 * Password generator presets kept in the database (CR-026), so they follow it to every computer
 * where KeeStore opens it. Stored in the database custom data as JSON `{ start, presets }`.
 */
import type * as kdbxweb from 'kdbxweb'
import { DEFAULT_PRESET_ID, sanitizePresets, type GeneratorPreset } from '../../../shared/api'

export const PRESETS_KEY = 'KeeStore.GeneratorPresets'

export interface PresetList {
  /** The preset selected when the generator opens. */
  start: string
  presets: GeneratorPreset[]
}

/** Reads a stored value with the checks of the settings: Default first, a start that exists. */
export function parsePresets(value: string | undefined): PresetList | null {
  if (value === undefined) return null
  try {
    const raw: unknown = JSON.parse(value)
    if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { presets?: unknown }).presets)) return null
    const presets = sanitizePresets((raw as { presets: unknown }).presets)
    const start = (raw as { start?: unknown }).start
    return { presets, start: typeof start === 'string' && presets.some((p) => p.id === start) ? start : DEFAULT_PRESET_ID }
  } catch {
    return null
  }
}

/** The database's presets, or null when it has none yet. */
export function readPresets(db: kdbxweb.Kdbx): PresetList | null {
  return parsePresets(db.meta.customData.get(PRESETS_KEY)?.value)
}

export function writePresets(db: kdbxweb.Kdbx, list: PresetList): void {
  const clean = parsePresets(JSON.stringify(list))!
  db.meta.customData.set(PRESETS_KEY, { value: JSON.stringify(clean), lastModified: new Date() })
}
