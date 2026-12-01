import { describe, expect, it } from 'vitest'
import { IMAGE_LIMIT, LocalAddressError, findSiteIcon, iconLinks, isImage, isLocalAddress, rankIcons, siteOf, type SiteNet, type SiteResponse } from '../src/main/siteIcon'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
const page = (html: string): SiteResponse => ({ status: 200, location: null, body: Buffer.from(html), cut: false })
const image = (body: Uint8Array = PNG): SiteResponse => ({ status: 200, location: null, body, cut: false })
const to = (location: string): SiteResponse => ({ status: 302, location, body: new Uint8Array(), cut: false })
const missing: SiteResponse = { status: 404, location: null, body: Buffer.from('<h1>Not found</h1>'), cut: false }

function fake(answers: Record<string, SiteResponse>, hosts: Record<string, string[]> = {}): SiteNet & { asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    get: async (url) => {
      asked.push(url)
      return answers[url] ?? missing
    },
    resolve: async (host) => hosts[host] ?? ['93.184.216.34']
  }
}
const find = (url: string, net: SiteNet, signal = new AbortController().signal): Promise<Uint8Array | null> => findSiteIcon(siteOf(url)!, net, signal)

describe('the site of a URL', () => {
  it('keeps nothing but the origin', () => {
    expect(siteOf('https://me:secret@example.com:8443/login?token=1#x')!.href).toBe('https://example.com:8443/')
    expect(siteOf(' example.com/a ')!.href).toBe('https://example.com/')
    expect(siteOf('http://192.168.1.1/admin')!.href).toBe('http://192.168.1.1/')
  })
  it('refuses what is not a web address', () => {
    for (const url of ['', 'ftp://example.com', 'file:///etc/passwd', 'https://*.example.com', 'javascript:alert(1)', 'https://']) expect(siteOf(url), url).toBeNull()
  })
})

describe('addresses', () => {
  it('knows the local network', () => {
    const list = ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255']
    const six = ['::1', '::', 'fe80::1', 'fe80::1%en0', 'fd00::1', '::ffff:127.0.0.1', '::ffff:c0a8:101', '64:ff9b::a00:1', '2002:7f00:1::', 'x']
    for (const a of [...list, ...six]) expect(isLocalAddress(a), a).toBe(true)
  })
  it('lets public addresses through', () => {
    for (const a of ['93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:2800:220:1::1', '::ffff:8.8.8.8']) expect(isLocalAddress(a), a).toBe(false)
  })
})

describe('icons of a page', () => {
  const links = (html: string): [string, number][] => iconLinks(html, 'https://example.com/fr/').map((l) => [l.href, l.size])
  it('reads every way to write them', () => {
    expect(
      links(`<LINK REL="shortcut icon" href=/a.ico><link href='b.png?x=1&amp;y=2' rel='icon' sizes='16x16 96x96'/>
        <link rel=apple-touch-icon href="//cdn.example.com/c.png"><link rel="icon" type="image/svg+xml" href="d"><link rel="stylesheet" href="e.css">
        <link rel="mask-icon" href="f.svg"><link title="a > b" rel="icon" href="g.png" sizes="any">`)
    ).toEqual([
      ['https://example.com/a.ico', 32],
      ['https://example.com/fr/b.png?x=1&y=2', 96],
      ['https://cdn.example.com/c.png', 180],
      ['https://example.com/fr/d', 1024],
      ['https://example.com/fr/g.png', 1024]
    ])
  })
  it('follows <base>, and ignores comments, scripts and other schemes', () => {
    expect(links('<base href="/x/"><base href="/y/"><link rel=icon href=a.png>')).toEqual([['https://example.com/x/a.png', 32]])
    expect(links('<!-- <link rel=icon href=a> --><script>"<link rel=icon href=b>"</SCRIPT><link rel=icon href=javascript:1><link rel=icon href=file:///c>')).toEqual([])
    expect(links('İİİ<!-- x --><link rel=icon href=a>')).toEqual([['https://example.com/fr/a', 32]])
  })
  it('stays fast on a hostile page', () => {
    const start = Date.now()
    for (const s of ['<link "', '<link a="', '<link ', '<!--', '<script', '<link a', 'a', '<base href=', '<link rel=icon href=x ']) {
      links(s.repeat(Math.ceil(1_000_000 / s.length)))
      links(`<link ${s.repeat(Math.ceil(1_000_000 / s.length))}`)
    }
    expect(Date.now() - start).toBeLessThan(8000)
  })
  it('chooses the smallest of at least 64 px, otherwise the largest', () => {
    expect(rankIcons([16, 512, 32, 64, 180].map((size) => ({ href: '', size }))).map((l) => l.size)).toEqual([64, 180, 512, 32, 16])
  })
  it('recognizes images', () => {
    expect([PNG, Buffer.from('﻿ <svg xmlns="x">'), Buffer.from('<?xml version="1.0"?><!-- a --><svg >'), Uint8Array.from([0, 0, 1, 0, 1])].every(isImage)).toBe(true)
    expect([Buffer.from('<!doctype html>'), Buffer.from('<?xml version="1.0"?><html>'), new Uint8Array()].some(isImage)).toBe(false)
  })
})

describe('finding the icon', () => {
  it('asks the home page, then only the best icon', async () => {
    const net = fake({ 'https://example.com/': page('<link rel=icon href=/s.png sizes=16x16><link rel=icon href=/l.png sizes=96x96>'), 'https://example.com/l.png': image() })
    expect(await find('https://u:p@example.com/login?x', net)).toEqual(PNG)
    expect(net.asked).toEqual(['https://example.com/', 'https://example.com/l.png'])
  })
  it('goes on when an icon is missing, is a page or is too large', async () => {
    const net = fake({
      'https://example.com/': page('<link rel=icon href=/1><link rel=icon href=/2><link rel=icon href=/3>'),
      'https://example.com/1': page('<html>'),
      'https://example.com/2': { ...image(new Uint8Array(IMAGE_LIMIT)), cut: true },
      'https://example.com/favicon.ico': image()
    })
    expect(await find('example.com', net)).toEqual(PNG)
    expect(net.asked.slice(-2)).toEqual(['https://example.com/apple-touch-icon.png', 'https://example.com/favicon.ico'])
  })
  it('reads an icon written in the page, without a request', async () => {
    const net = fake({ 'https://example.com/': page(`<link rel=icon href="data:image/png;base64,${Buffer.from(PNG).toString('base64')}">`) })
    expect(Buffer.from((await find('example.com', net))!)).toEqual(Buffer.from(PNG))
    expect(net.asked).toHaveLength(1)
  })
  it('finds nothing', async () => expect(await find('example.com', fake({}))).toBeNull())

  it('follows redirects, up to 5, without credentials', async () => {
    const net = fake({ 'https://example.com/': to('https://u:p@www.example.com/fr/'), 'https://www.example.com/fr/': page('<link rel=icon href=i.png>'), 'https://www.example.com/fr/i.png': image() })
    expect(await find('example.com', net)).toEqual(PNG)
    expect(net.asked[1]).toBe('https://www.example.com/fr/')
    const loop = fake({ 'https://example.com/': to('/') })
    await expect(find('example.com', loop)).rejects.toThrow('REDIRECTS')
    expect(loop.asked).toHaveLength(6)
    await expect(find('example.com', fake({ 'https://example.com/': to('file:///etc/passwd') }))).rejects.toThrow('UNSAFE')
  })

  it('a public site never leads to the local network', async () => {
    const hosts = { 'inside.example.com': ['93.184.216.34', '10.0.0.5'] }
    for (const target of ['http://127.0.0.1/', 'http://2130706433/', 'http://[::1]/', 'http://localhost:8080/', 'http://localhost./', 'http://inside.example.com/', 'http://169.254.169.254/']) {
      const net = fake({ 'https://example.com/': to(target) }, hosts)
      await expect(find('example.com', net), target).rejects.toBeInstanceOf(LocalAddressError)
      expect(net.asked).toEqual(['https://example.com/'])
      const icon = fake({ 'https://example.com/': page(`<link rel=icon href="${target}">`), 'https://example.com/favicon.ico': image() }, hosts)
      expect(await find('example.com', icon)).toEqual(PNG)
      expect(icon.asked.every((u) => u.startsWith('https://example.com/'))).toBe(true)
    }
  })
  it('an entry with a local URL may', async () => {
    const net = fake({ 'http://192.168.1.1/': to('https://192.168.1.1:8443/'), 'https://192.168.1.1:8443/': page('<link rel=icon href=http://nas.local/i.png>'), 'http://nas.local/i.png': image() }, { 'nas.local': ['192.168.1.9'] })
    expect(await find('http://192.168.1.1', net)).toEqual(PNG)
  })
  it('stops when cancelled', async () => {
    const c = new AbortController()
    const net = fake({ 'https://example.com/': page('<link rel=icon href=/a>') })
    const get = net.get
    net.get = (u, l) => (c.abort(new Error('cancelled')), get(u, l))
    await expect(find('example.com', net, c.signal)).rejects.toThrow('cancelled')
    expect(net.asked).toHaveLength(1)
  })
})
