import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import { findLogins } from '../src/renderer/src/kdbx/browser'
import { addEntry, createDatabase } from '../src/renderer/src/kdbx/database'
import { browserOptions, browserSites, decisionId, setBrowserOptions } from '../src/renderer/src/kdbx/browserAccess'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

async function database(): Promise<kdbxweb.Kdbx> {
  return createDatabase('t', 'pw', null, fastKdf)
}

function login(db: kdbxweb.Kdbx, url: string): kdbxweb.KdbxEntry {
  const e = addEntry(db, db.getDefaultGroup())
  e.fields.set('Title', url)
  e.fields.set('URL', url)
  e.fields.set('UserName', 'u')
  e.fields.set('Password', kdbxweb.ProtectedValue.fromString('pw'))
  return e
}

describe('an entry’s browser options (CR-070)', () => {
  it('reads and writes them as KeePassXC does, keeping what else it put there', async () => {
    const db = await database()
    const e = login(db, 'https://mail.example.com')
    e.customData = new Map([
      ['KeePassXC-Browser Settings', { value: JSON.stringify({ Allow: ['mail.example.com'], Deny: ['evil.test'], Realm: 'r' }) }],
      ['BrowserHideEntry', { value: 'true' }],
      ['Other', { value: 'kept' }]
    ])
    const o = browserOptions(e)
    expect(o).toEqual({ hide: true, skipAutoSubmit: false, httpAuth: 'any', allow: ['mail.example.com'], deny: ['evil.test'] })
    setBrowserOptions(e, { ...o, hide: false, skipAutoSubmit: true, httpAuth: 'never', deny: [] })
    expect(e.customData!.get('BrowserHideEntry')).toBeUndefined()
    expect(e.customData!.get('BrowserSkipAutoSubmit')?.value).toBe('true')
    expect(e.customData!.get('BrowserNotHttpAuth')?.value).toBe('true')
    expect(e.customData!.get('BrowserOnlyHttpAuth')).toBeUndefined()
    expect(JSON.parse(e.customData!.get('KeePassXC-Browser Settings')!.value!)).toEqual({ Allow: ['mail.example.com'], Deny: [], Realm: 'r' })
    expect(e.customData!.get('Other')?.value).toBe('kept')
    setBrowserOptions(e, { ...browserOptions(e), httpAuth: 'only' })
    expect(browserOptions(e).httpAuth).toBe('only')
    expect(e.customData!.get('BrowserNotHttpAuth')).toBeUndefined()
  })

  it('changes nothing when nothing changed', async () => {
    const db = await database()
    const e = login(db, 'https://a.example')
    const before = e.customData
    setBrowserOptions(e, browserOptions(e))
    expect(e.customData).toBe(before)
  })

  it('lists the sites remembered on this computer and in the entry', async () => {
    const db = await database()
    const e = login(db, 'https://mail.example.com')
    e.customData = new Map([['KeePassXC-Browser Settings', { value: JSON.stringify({ Allow: ['old.example.com'], Deny: [] }) }]])
    const id = await decisionId(db, e, 'mail.example.com')
    const other = await decisionId(db, e, 'unknown.example')
    const sites = await browserSites(db, e, ['mail.example.com'], { [id]: false, [other]: true })
    expect(sites).toEqual([
      { host: 'mail.example.com', allowed: false, where: 'computer', id },
      { host: 'old.example.com', allowed: true, where: 'entry' }
    ])
  })

  it('gives entries for the browser’s sign-in dialog, or for forms, as they say', async () => {
    const db = await database()
    const any = login(db, 'https://site.example')
    const only = login(db, 'https://site.example')
    const never = login(db, 'https://site.example')
    setBrowserOptions(only, { ...browserOptions(only), httpAuth: 'only' })
    setBrowserOptions(never, { ...browserOptions(never), httpAuth: 'never' })
    const forms = await findLogins(db, 'https://site.example/', '')
    expect(new Set(forms.toConfirm)).toEqual(new Set([any, never]))
    const dialog = await findLogins(db, 'https://site.example/', '', {}, false, true)
    expect(new Set(dialog.toConfirm)).toEqual(new Set([any, only]))
  })
})
