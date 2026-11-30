/**
 * An entry's additional URLs: the fields KP2A_URL, KP2A_URL_1, … as in KeePassXC.
 * They count like the URL field for the browser extension and for searches.
 */
import type { CustomField } from './database'

export const isUrlField = (key: string): boolean => /^KP2A_URL(_\d+)?$/.test(key)

/** The first name no field has. */
export function nextUrlKey(keys: string[]): string {
  let key = 'KP2A_URL'
  for (let i = 1; keys.includes(key); i++) key = `KP2A_URL_${i}`
  return key
}

/** The fields with one more URL, still empty. */
export const addUrl = (fields: CustomField[]): CustomField[] => [
  ...fields,
  { key: nextUrlKey(fields.map((f) => f.key.trim())), value: '', protected: false, url: true }
]

/** The fields to store: without empty URLs, and with a URL renamed if a field typed in Custom took its name. */
export function storedFields(fields: CustomField[]): CustomField[] {
  const keys = fields.map((f) => f.key.trim())
  const typed = new Set(keys.filter((_, i) => !fields[i].url))
  return fields
    .filter((f) => !f.url || f.value.trim())
    .map((f) => {
      if (!f.url || !typed.has(f.key)) return f
      const key = nextUrlKey(keys)
      keys.push(key)
      return { ...f, key }
    })
}

export function parseUrl(raw: string): { url: URL; explicitScheme: boolean } | null {
  const text = raw.trim()
  if (!text) return null
  const explicitScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
  try {
    const url = new URL(explicitScheme ? text : `https://${text}`)
    return url.hostname ? { url, explicitScheme } : null
  } catch {
    return null
  }
}

/** Chromium escapes the characters a host can't have (`exa%20mple`, `%2A.example.com`), where Node refuses them or keeps the `*`. */
export function hostProblem(hostname: string): 'invalid' | 'wildcard' | null {
  if (/\*|%2a/i.test(hostname)) return 'wildcard'
  return hostname.includes('%') ? 'invalid' : null
}

/** Why a URL can't match any site. Null when it can, or when it is empty. */
export function urlProblem(text: string): 'invalid' | 'wildcard' | null {
  if (!text.trim()) return null
  const parsed = parseUrl(text)
  if (!parsed) return 'invalid'
  return hostProblem(parsed.url.hostname)
}
