/** The network side of Load from URL: the only place where KeeStore makes a request. */
import { net, session, type Session } from 'electron'
import { LocalAddressError, findSiteIcon, siteOf, type SiteNet, type SiteResponse } from './siteIcon'
import { t } from '../shared/i18n'

const TIMEOUT = 10_000

let iconSession: Session | null = null

/** In memory, without a cache, and apart from the window's session. */
function getSession(): Session {
  if (!iconSession) {
    iconSession = session.fromPartition('site-icons', { cache: false })
    iconSession.setUserAgent('Mozilla/5.0', 'en')
    iconSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  }
  return iconSession
}

function siteNet(ses: Session, signal: AbortSignal): SiteNet {
  return {
    async resolve(host) {
      const { endpoints } = await ses.resolveHost(host)
      if (!endpoints.length) throw new Error('ERR_NAME_NOT_RESOLVED')
      return endpoints.map((e) => e.address)
    },
    get: (url, limit) =>
      new Promise<SiteResponse>((resolve, reject) => {
        const request = net.request({ url, session: ses, redirect: 'manual', credentials: 'omit', useSessionCookies: false, referrerPolicy: 'no-referrer' })
        const stop = (): void => {
          request.abort()
          reject(signal.reason)
        }
        const finish = (r: SiteResponse): void => {
          signal.removeEventListener('abort', stop)
          resolve(r)
        }
        const fail = (err: Error): void => {
          signal.removeEventListener('abort', stop)
          reject(err)
        }
        signal.addEventListener('abort', stop, { once: true })
        // A redirect is not followed here: where it leads is checked first.
        request.on('redirect', (status, _method, location) => {
          finish({ status, location, body: new Uint8Array(), cut: false })
          request.abort()
        })
        // No password is ever given, to a site or to a proxy.
        request.on('login', (_info, callback) => callback())
        request.on('response', (response) => {
          const parts: Buffer[] = []
          let length = 0
          const done = (cut: boolean): void => finish({ status: response.statusCode, location: null, body: Buffer.concat(parts).subarray(0, limit), cut })
          response.on('data', (chunk) => {
            if (length > limit) return
            parts.push(chunk)
            length += chunk.length
            if (length > limit) {
              done(true)
              request.abort()
            }
          })
          response.on('end', () => done(length > limit))
          response.on('aborted', () => fail(new Error('ERR_ABORTED')))
          response.on('error', fail)
        })
        request.on('error', fail)
        request.end()
      })
  }
}

let current: AbortController | null = null

export function cancelSiteIcon(): void {
  current?.abort()
  current = null
}

/** The icon of the site an URL belongs to. Null if it has none, or if the user cancelled. */
export async function loadSiteIcon(raw: string): Promise<Uint8Array | null> {
  cancelSiteIcon()
  const site = siteOf(raw)
  if (!site) throw new Error(t('icons.badUrl'))
  const controller = (current = new AbortController())
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, TIMEOUT)
  const host = site.host
  const ses = getSession()
  try {
    const stopped = new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }))
    return await Promise.race([findSiteIcon(site, siteNet(ses, controller.signal), controller.signal), stopped])
  } catch (err) {
    if (timedOut) throw new Error(t('icons.timeout', { host }))
    if (controller.signal.aborted) return null
    if (err instanceof LocalAddressError) throw new Error(t('icons.local', { host }))
    throw new Error(t('icons.failed', { host, error: err instanceof Error ? err.message : String(err) }))
  } finally {
    clearTimeout(timer)
    if (current === controller) current = null
    if (!current) {
      // Nothing about the site is kept for the next time.
      void ses.closeAllConnections()
      void ses.clearHostResolverCache()
      void ses.clearStorageData()
    }
  }
}
