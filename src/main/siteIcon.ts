/**
 * Finds the icon of a website (CR-009). It asks only the site itself, only for its home page and its
 * icons, and only when the user clicks Load from URL. Nothing here renders a page or runs its scripts.
 */
import { BlockList, isIP } from 'node:net'

export const PAGE_LIMIT = 1024 * 1024
export const IMAGE_LIMIT = 2 * 1024 * 1024
const MAX_REDIRECTS = 5
const MAX_IMAGES = 8
const MAX_LINKS = 100
/** Icons are stored at this size. */
const WANTED = 64

export interface SiteResponse {
  status: number
  /** Where a redirect leads. */
  location: string | null
  body: Uint8Array
  /** The body was longer than the limit, and cut there. */
  cut: boolean
}

export interface SiteNet {
  /** One request, without following redirects. */
  get(url: string, limit: number): Promise<SiteResponse>
  /** The addresses of a host. Rejects if it has none. */
  resolve(host: string): Promise<string[]>
}

/** A public site led to the local network. */
export class LocalAddressError extends Error {}

// ---------------------------------------------------------------- addresses

const local = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3]
] as const) {
  local.addSubnet(net, bits, 'ipv4')
}
for (const [net, bits] of [
  ['::', 127], // unspecified and loopback
  ['64:ff9b::', 96], // an IPv4 address behind NAT64
  ['64:ff9b:1::', 48],
  ['2002::', 16], // an IPv4 address behind 6to4
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8]
] as const) {
  local.addSubnet(net, bits, 'ipv6')
}

export function isLocalAddress(address: string): boolean {
  const ip = address.replace(/%.*$/, '')
  const version = isIP(ip)
  // What can't be read is not known to be public.
  return version === 0 || local.check(ip, version === 4 ? 'ipv4' : 'ipv6')
}

/** The host as an address or a name, without the brackets of IPv6 or a final dot. */
const bareHost = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')

async function isLocalHost(host: string, net: SiteNet): Promise<boolean> {
  if (isIP(host)) return isLocalAddress(host)
  if (/(^|\.)localhost$/i.test(host)) return true
  return (await net.resolve(host)).some(isLocalAddress)
}

// ---------------------------------------------------------------- the page

export interface IconLink {
  href: string
  /** The size it announces, or a guess. */
  size: number
}

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }
const decodeEntities = (s: string): string =>
  s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|quot|apos|lt|gt));/gi, (all, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name.toLowerCase()]
    const code = dec ? Number(dec) : parseInt(hex!, 16)
    return code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

const isSpace = (c: string): boolean => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f'

/** A tag's attributes, read from `i`, and where it ends. Read once from left to right: a hostile page can't make it slow. */
function attributes(html: string, i: number): { attrs: Record<string, string>; end: number } {
  const attrs: Record<string, string> = {}
  const n = html.length
  while (i < n && html[i] !== '>') {
    if (isSpace(html[i]) || html[i] === '/') {
      i++
      continue
    }
    const start = i++
    while (i < n && !isSpace(html[i]) && html[i] !== '=' && html[i] !== '>' && html[i] !== '/') i++
    const name = html.slice(start, i).toLowerCase()
    while (i < n && isSpace(html[i])) i++
    let value = ''
    if (html[i] === '=') {
      i++
      while (i < n && isSpace(html[i])) i++
      if (html[i] === '"' || html[i] === "'") {
        const close = html.indexOf(html[i], i + 1)
        const end = close < 0 ? n : close
        value = html.slice(i + 1, end)
        i = end + 1
      } else {
        const from = i
        while (i < n && !isSpace(html[i]) && html[i] !== '>') i++
        value = html.slice(from, i)
      }
    }
    if (!Object.hasOwn(attrs, name)) attrs[name] = decodeEntities(value)
  }
  return { attrs, end: i }
}

/** The text without the blocks between `open` and `close`. One that isn't closed hides the rest. */
function without(html: string, open: RegExp, close: (m: RegExpExecArray) => string): string {
  // Not toLowerCase: it changes the length of some texts.
  const lower = html.replace(/[A-Z]+/g, (c) => c.toLowerCase())
  let out = ''
  let from = 0
  open.lastIndex = 0
  for (let m = open.exec(lower); m; m = open.exec(lower)) {
    out += html.slice(from, m.index)
    const end = close(m)
    const at = lower.indexOf(end, open.lastIndex)
    if (at < 0) return out
    from = open.lastIndex = at + end.length
  }
  return out + html.slice(from)
}

/** The icons a page declares, as absolute URLs. */
export function iconLinks(source: string, pageUrl: string): IconLink[] {
  // What a browser would not read as tags.
  let html = without(source, /<!--/g, () => '-->')
  html = without(html, /<(script|style|template|noscript)\b/g, (m) => `</${m[1]}`)
  let base = pageUrl
  const out: IconLink[] = []
  const tags = /<(base|link)(?=[\s/])/gi
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    const { attrs: a, end } = attributes(html, tags.lastIndex)
    tags.lastIndex = end
    const name = m[1]
    if (!a.href) continue
    try {
      if (name.toLowerCase() === 'base') {
        // Only the first one counts.
        if (base === pageUrl) base = new URL(a.href.trim(), pageUrl).href
        continue
      }
      const rel = (a.rel ?? '').toLowerCase().split(/\s+/)
      const apple = rel.some((r) => r === 'apple-touch-icon' || r === 'apple-touch-icon-precomposed')
      if (!apple && !rel.includes('icon')) continue
      const url = new URL(a.href.trim(), base)
      if (url.protocol !== 'https:' && url.protocol !== 'http:' && url.protocol !== 'data:') continue
      const sizes = [...(a.sizes ?? '').matchAll(/(\d{1,4})x\d{1,4}/gi)].map((m) => Number(m[1]))
      const scalable = /\bany\b/i.test(a.sizes ?? '') || a.type?.toLowerCase() === 'image/svg+xml' || /\.svg$/i.test(url.pathname)
      const size = sizes.length ? Math.max(...sizes) : scalable ? 1024 : apple ? 180 : 32
      if (!out.some((o) => o.href === url.href)) out.push({ href: url.href, size })
      if (out.length >= MAX_LINKS) break
    } catch {
      /* not a URL */
    }
  }
  return out
}

/** Best first: the smallest that is large enough, then the largest of the others. */
export const rankIcons = (links: IconLink[]): IconLink[] =>
  [...links].sort((a, b) => {
    const enough = a.size >= WANTED
    if (enough !== b.size >= WANTED) return enough ? -1 : 1
    return enough ? a.size - b.size : b.size - a.size
  })

/** Whether the bytes begin like an image KeeStore can read: a site may answer anything with a page. */
export function isImage(b: Uint8Array): boolean {
  const starts = (...bytes: number[]): boolean => b.length > bytes.length && bytes.every((v, i) => b[i] === v)
  if (starts(0x89, 0x50, 0x4e, 0x47) || starts(0xff, 0xd8, 0xff) || starts(0x47, 0x49, 0x46, 0x38) || starts(0, 0, 1, 0) || starts(0x42, 0x4d)) return true
  if (starts(0x52, 0x49, 0x46, 0x46) && Buffer.from(b.subarray(8, 12)).toString('latin1') === 'WEBP') return true
  const text = Buffer.from(b.subarray(0, 100)).toString('utf8').replace(/^﻿/, '')
  if (/^\s*<svg/i.test(text)) return true
  return /^\s*<\?xml/i.test(text) && /<svg[\s>]/i.test(Buffer.from(b.subarray(0, 4096)).toString('utf8'))
}

function dataImage(href: string): Uint8Array | null {
  const m = /^data:image\/[^,]*,/i.exec(href)
  if (!m || href.length > IMAGE_LIMIT) return null
  try {
    const rest = href.slice(m[0].length)
    const data = /;base64,$/i.test(m[0]) ? Buffer.from(decodeURIComponent(rest), 'base64') : Buffer.from(decodeURIComponent(rest))
    return isImage(data) ? data : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------- loading

/** The site's home page: the rest of the URL is never sent. Null if it isn't a web address. */
export function siteOf(raw: string): URL | null {
  const text = raw.trim()
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname || /[%*]/.test(url.hostname)) return null
    return new URL(`${url.origin}/`)
  } catch {
    return null
  }
}

/** The site's icon, or null if it has none. Rejects if the site can't be reached. */
export async function findSiteIcon(site: URL, net: SiteNet, signal: AbortSignal): Promise<Uint8Array | null> {
  const home = bareHost(site)
  // A name that can't be resolved here may still be reached through a proxy: it counts as public.
  const homeIsLocal = await isLocalHost(home, net).catch(() => false)
  const checked = new Set([home])

  const get = async (from: string, limit: number): Promise<SiteResponse & { url: string }> => {
    let url = new URL(from)
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      signal.throwIfAborted()
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('ERR_UNSAFE_REDIRECT')
      url.username = url.password = url.hash = ''
      const host = bareHost(url)
      if (!homeIsLocal && !checked.has(host)) {
        if (await isLocalHost(host, net)) throw new LocalAddressError(host)
        checked.add(host)
      }
      signal.throwIfAborted()
      const r = await net.get(url.href, limit)
      if (r.location === null) return { ...r, url: url.href }
      url = new URL(r.location, url)
    }
    throw new Error('ERR_TOO_MANY_REDIRECTS')
  }

  const page = await get(site.href, PAGE_LIMIT)
  // An error page may still declare the site's icon.
  const links = rankIcons(iconLinks(Buffer.from(page.body).toString('utf8'), page.url)).slice(0, MAX_IMAGES)
  const usual = ['/apple-touch-icon.png', '/favicon.ico'].map((path) => new URL(path, page.url).href)
  for (const href of new Set([...links.map((l) => l.href), ...usual])) {
    if (href.startsWith('data:')) {
      const data = dataImage(href)
      if (data) return data
      continue
    }
    try {
      const r = await get(href, IMAGE_LIMIT)
      if (r.status === 200 && !r.cut && isImage(r.body)) return r.body
    } catch {
      signal.throwIfAborted()
    }
  }
  return null
}
