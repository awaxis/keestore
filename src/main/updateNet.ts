/** The network side of the update check (CR-022): one GET to GitHub, nothing else is sent. */
import { net, session, type Session } from 'electron'
import { MAX_ANSWER, RELEASES_API, UpdateError } from '../shared/updates'

const TIMEOUT = 10_000

let updateSession: Session | null = null

/** In memory, without a cache or cookies, and apart from the window's session. */
function getSession(): Session {
  if (!updateSession) {
    updateSession = session.fromPartition('updates', { cache: false })
    updateSession.setUserAgent('KeeStore', 'en')
    updateSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
    // Certificates are checked as Chromium does; an error is never let through.
    updateSession.setCertificateVerifyProc((_req, cb) => cb(-3))
  }
  return updateSession
}

/** Asks GitHub for the latest published release. Resolves with the answer's bytes. */
export function fetchLatestRelease(): Promise<Uint8Array> {
  const ses = getSession()
  return new Promise<Uint8Array>((resolve, reject) => {
    const request = net.request({ url: RELEASES_API, session: ses, redirect: 'manual', credentials: 'omit', useSessionCookies: false, referrerPolicy: 'no-referrer', cache: 'no-store' })
    request.setHeader('Accept', 'application/vnd.github+json')
    let settled = false
    const end = (err: Error | null, body?: Uint8Array): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve(body!)
      void ses.closeAllConnections()
      void ses.clearHostResolverCache()
      void ses.clearStorageData()
    }
    const timer = setTimeout(() => {
      request.abort()
      end(new UpdateError('timeout'))
    }, TIMEOUT)
    request.on('redirect', () => {
      request.abort()
      end(new UpdateError('redirect'))
    })
    // No password is ever given, to GitHub or to a proxy.
    request.on('login', (_info, callback) => callback())
    request.on('response', (response) => {
      if (response.statusCode !== 200) {
        request.abort()
        return end(new UpdateError('status', String(response.statusCode)))
      }
      const parts: Buffer[] = []
      let length = 0
      response.on('data', (chunk) => {
        length += chunk.length
        if (length > MAX_ANSWER) {
          request.abort()
          return end(new UpdateError('tooLarge'))
        }
        parts.push(chunk)
      })
      response.on('end', () => end(null, Buffer.concat(parts)))
      response.on('aborted', () => end(new UpdateError('network', 'ERR_ABORTED')))
      response.on('error', (err) => end(new UpdateError('network', err.message)))
    })
    request.on('error', (err) => end(new UpdateError('network', err.message)))
    request.end()
  })
}
