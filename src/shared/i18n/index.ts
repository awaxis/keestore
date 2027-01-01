import { en } from './en'
import { fr } from './fr'

export type Plural = { readonly one: string; readonly other: string }
export type TextKey = keyof typeof en
/** A language has every text of the English one, with plurals in the same places. */
export type Dictionary = { readonly [K in TextKey]: (typeof en)[K] extends string ? string : Plural }

export type Language = 'en' | 'fr'
/** 'system' follows the OS. */
export type LanguageSetting = 'system' | Language

export const dictionaries: Record<Language, Dictionary> = { en, fr }
/** Each language in its own words: never translated. */
export const LANGUAGES: readonly (readonly [Language, string])[] = [
  ['en', 'English'],
  ['fr', 'Français']
]

export const isLanguageSetting = (v: unknown): v is LanguageSetting => v === 'system' || LANGUAGES.some(([id]) => id === v)

type Names<S> = S extends `${string}{${infer N}}${infer Rest}` ? N | Names<Rest> : never
type Source<K extends TextKey> = (typeof en)[K] extends infer M ? (M extends Plural ? M['one' | 'other'] : M) : never
/** The values a text needs, read from the English one. */
export type ValueNames<K extends TextKey> = Names<Source<K>>
type Values<K extends TextKey> = [ValueNames<K>] extends [never] ? [] : [Record<ValueNames<K>, string | number>]

const base = (locale: string): string => locale.toLowerCase().split(/[-_]/)[0]

/** The language to use, and the locale for dates and numbers: the system's own when it is in that language. */
export function resolveLanguage(setting: LanguageSetting, systemLocale: string): { language: Language; locale: string } {
  const language = setting !== 'system' ? setting : (LANGUAGES.find(([id]) => id === base(systemLocale))?.[0] ?? 'en')
  const tag = systemLocale.replaceAll('_', '-')
  let locale: string = language
  try {
    if (base(tag) === language) locale = Intl.getCanonicalLocales(tag)[0]
  } catch {
    /* not a usable locale: the language alone will do */
  }
  return { language, locale }
}

let current: { language: Language; locale: string } = { language: 'en', locale: 'en' }
let plurals = new Intl.PluralRules('en')
let dates = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' })

export function setLanguage(setting: LanguageSetting, systemLocale: string): void {
  current = resolveLanguage(setting, systemLocale)
  plurals = new Intl.PluralRules(current.locale)
  dates = new Intl.DateTimeFormat(current.locale, { dateStyle: 'medium', timeStyle: 'short' })
}

export const currentLanguage = (): Language => current.language
export const formatDate = (d: Date): string => dates.format(d)

/** The calendar day of a time, for counting days. */
const dayOf = (ms: number): number => {
  const d = new Date(ms)
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000
}

/** How long ago, in short: "5 min. ago", "yesterday", "3 days ago"; after 30 days, the date. */
export function formatAgo(at: number, now = Date.now()): string {
  const ago = new Intl.RelativeTimeFormat(current.locale, { numeric: 'auto', style: 'short' })
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return ago.format(0, 'second')
  if (minutes < 60) return ago.format(-minutes, 'minute')
  const days = dayOf(now) - dayOf(at)
  if (days < 1) return ago.format(-Math.floor(minutes / 60), 'hour')
  return days <= 30 ? ago.format(-days, 'day') : new Date(at).toLocaleDateString(current.locale, { dateStyle: 'medium' })
}

/** One decimal, with the language's own decimal separator. */
export const formatDecimal = (n: number): string => n.toLocaleString(current.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/** A text with its {placeholders} still in it. */
export function template(key: TextKey, n?: unknown): string {
  const m: string | Plural = dictionaries[current.language][key]
  if (typeof m === 'string') return m
  return plurals.select(Number(n)) === 'one' ? m.one : m.other
}

/** A text in the current language. Call it when the text is shown, not when a module loads: the language can change. */
export function t<K extends TextKey>(key: K, ...values: Values<K>): string {
  const v = (values[0] ?? {}) as Record<string, string | number>
  return template(key, v.n).replace(/\{(\w+)\}/g, (all, name: string) => (Object.hasOwn(v, name) ? String(v[name]) : all))
}
