/**
 * The password generator's suggested presets (CR-090): written into new databases, and offered for the others.
 * Their IDs are fixed, so a renamed or adjusted one is still known, and merging two databases doesn't double them.
 */
import { defaultGeneratorPreset, defaultPassphrase, GENERATOR_MAX_PRESETS, type GeneratorPreset } from './api'
import { t } from './i18n'

const none = { upper: false, lower: false, digits: false, symbols: false, excludeAmbiguous: false, include: '' }
const letters = { ...none, upper: true, lower: true }

/** In the order added, named in the interface's language. */
export const suggestedPresets = (): GeneratorPreset[] => [
  { ...letters, id: '0efe33b3-7423-4dbf-b059-97c02cb0a524', name: t('gen.suggest.letters'), length: 16 },
  { ...letters, id: '42fa23f5-5329-4afa-a09b-d45e11455028', name: t('gen.suggest.medium'), length: 16, digits: true, include: '!@#$%&*_+-?' },
  { ...letters, id: '0df62e7b-708a-478b-a61b-2b7d7cb9bf34', name: t('gen.suggest.long'), length: 32, digits: true },
  { ...letters, id: '06fcb3a6-fb73-48f7-82f3-6ac0d7832f4c', name: t('gen.suggest.hard'), length: 32, digits: true, symbols: true },
  { ...none, id: '51499791-1771-4954-95b1-e7f649bbd794', name: t('gen.suggest.pin'), length: 4, digits: true },
  { ...none, id: '7c672fd7-04b0-4963-b31a-20601a94440e', name: t('gen.suggest.hash128'), length: 32, digits: true, include: 'abcdef' },
  { ...none, id: '1d49e53a-3144-4a61-830e-a52f816b9770', name: t('gen.suggest.hash256'), length: 64, digits: true, include: 'abcdef' },
  { ...defaultGeneratorPreset, id: '6a0f6a3e-6d0c-4a39-9d0b-0c9d5f1f7f52', name: t('gen.suggest.passphrase'), mode: 'passphrase', passphrase: { ...defaultPassphrase } }
]

const SETTINGS = ['length', 'upper', 'lower', 'digits', 'symbols', 'excludeAmbiguous', 'include'] as const
/** What the mode in use makes: the options of the others don't count. */
const settingsOf = (p: GeneratorPreset): string => {
  if (p.mode === 'passphrase') return JSON.stringify([p.mode, { ...defaultPassphrase, ...p.passphrase }])
  if (p.mode === 'pattern') return JSON.stringify([p.mode, p.pattern])
  return JSON.stringify(SETTINGS.map((k) => p[k]))
}
const sameSettings = (a: GeneratorPreset, b: GeneratorPreset): boolean => settingsOf(a) === settingsOf(b)

/** A name not used by another preset: "New Preset", "New Preset 2"… */
export function uniqueName(base: string, list: GeneratorPreset[]): string {
  const taken = new Set(list.map((p) => p.name))
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`
}

/** The suggested presets a list lacks: none has the same ID or the same settings. No more than the list can take. */
export function missingPresets(list: GeneratorPreset[]): GeneratorPreset[] {
  return suggestedPresets()
    .filter((s) => !list.some((p) => p.id === s.id || sameSettings(p, s)))
    .slice(0, Math.max(0, GENERATOR_MAX_PRESETS - list.length))
    .map((s) => ({ ...s, name: uniqueName(s.name, list) }))
}

export const withSuggested = (list: GeneratorPreset[]): GeneratorPreset[] => [...list, ...missingPresets(list)]
