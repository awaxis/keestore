import { t } from '@shared/i18n'
import icon from '../assets/icon.png'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { chooseAndOpen, closeDatabase, errorMessage, fileName, openShareDialog, placeText, showOpenFile, unlock, unlockBusy, unlockWithTouchId, useStore } from '../store'
import { isShareLocation, parseShareAddress } from '@shared/share'
import { parseVersion } from '@shared/hosted'
import { LockedPage } from '../components/Background'
import { Glyph } from '../components/Icons'

/** The app icon: build/icon.png, reduced to 256 px. */
export function Logo({ size = 80 }: { size?: number }): ReactNode {
  return <img src={icon} width={size} height={size} alt="" draggable={false} />
}

export function WelcomeView(): ReactNode {
  const recent = useStore((s) => s.settings.recentFiles)
  const hosted = useStore((s) => s.hosted)
  // A share link pasted here opens it (CR-072).
  useEffect(() => {
    const onPaste = (e: ClipboardEvent): void => {
      const text = e.clipboardData?.getData('text') ?? ''
      // CR-082: with or without its key.
      if (!parseShareAddress(text)) return
      e.preventDefault()
      openShareDialog(text.trim())
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])
  return (
    <div className="start-view">
      <div className="start-scroll">
        <div className="start-card">
          <Logo />
          <h1>KeeStore</h1>
          <p className="start-sub">{t('start.subtitle')}</p>
          <div className="start-buttons">
            <button className="button primary large" onClick={() => void chooseAndOpen()}>
              {t('menu.openDatabase')}
            </button>
            <button className="button large" onClick={() => useStore.setState({ modal: { type: 'new-database' } })}>
              {t('menu.newDatabase')}
            </button>
          </div>
          {hosted.offered && (
            <button className="link-button start-share" onClick={() => useStore.setState({ modal: { type: 'open-hosted' } })}>
              {t('menu.openHosted')}
            </button>
          )}
          <button className="link-button start-share" onClick={() => openShareDialog()}>
            {t('menu.openSharedLink')}
          </button>
          {recent.length > 0 && (
            <div className="recent">
              <div className="recent-title">{t('start.recent')}</div>
              {recent.map((p) => (
                <button key={p} className="recent-row" onClick={() => showOpenFile(p)} title={placeText(hosted, p)}>
                  <span className="recent-name">{fileName(p)}</span>
                  <span className="recent-path">{placeText(hosted, p)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** A key file picked in the dialog, or the one remembered for this database: named only, the main process reads it. */
type KeyFileChoice = { name: string; path: string }

const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p

export function UnlockView(): ReactNode {
  const filePath = useStore((s) => s.filePath)
  return filePath && isShareLocation(filePath) ? <ShareUnlockView location={filePath} /> : <FileUnlockView />
}

/**
 * A share opened from a link (CR-072): its link key is kept by the main process and given as its key file, so only
 * the share password is asked, if the sender set one.
 */
function ShareUnlockView({ location }: { location: string }): ReactNode {
  const busy = useStore(unlockBusy)
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [reveal, setReveal] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => inputRef.current?.focus(), [location])

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    setError(null)
    try {
      await unlock(password, { path: '', db: location })
      setPassword('')
    } catch (err) {
      setError(errorMessage(err))
      inputRef.current?.select()
    }
  }

  return (
    <LockedPage>
      <form className="start-card unlock" onSubmit={submit}>
        <div className="lock-badge">
          <Glyph name="share" size={34} />
        </div>
        <h1>{t('share.tabName')}</h1>
        <p className="start-sub">{t('share.unlockSub')}</p>
        <div className="input-row">
          <input
            ref={inputRef}
            type={reveal ? 'text' : 'password'}
            placeholder={t('share.unlockPassword')}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={!!busy}
            autoComplete="off"
          />
          <button type="button" className="icon-button" title={reveal ? t('hide') : t('show')} onClick={() => setReveal(!reveal)}>
            <Glyph name={reveal ? 'eye-off' : 'eye'} size={14} />
          </button>
        </div>
        {error && <div className="error">{error}</div>}
        <div className="start-buttons">
          <button type="button" className="button large" onClick={closeDatabase} disabled={!!busy}>
            {t('close')}
          </button>
          <button type="submit" className="button primary large" disabled={!!busy}>
            {busy ?? t('share.open')}
          </button>
        </div>
      </form>
    </LockedPage>
  )
}

function FileUnlockView(): ReactNode {
  const { filePath, docId, hosted } = useStore()
  /** The database whose remembered key file is used: an earlier version (CR-100) has its database's. */
  const version = parseVersion(filePath)
  const keyOf = version?.database ?? filePath
  const busy = useStore(unlockBusy)
  const touchOn = useStore((s) => s.settings.touchId)
  const [touchReady, setTouchReady] = useState(false)
  const [touching, setTouching] = useState(false)
  const rememberByDefault = useStore((s) => s.settings.rememberKeyFiles)
  const [password, setPassword] = useState('')
  const [keyFile, setKeyFile] = useState<KeyFileChoice | null>(null)
  /** A remembered key file that is no longer where it was. */
  const [missing, setMissing] = useState<string | null>(null)
  const [remember, setRemember] = useState(rememberByDefault)
  const [error, setError] = useState<string | null>(null)
  const [reveal, setReveal] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => inputRef.current?.focus(), [filePath])

  useEffect(() => {
    setKeyFile(null)
    setMissing(null)
    setRemember(rememberByDefault)
    if (!filePath || !keyOf) return
    let current = true
    window.keestore
      .keyFileStatus(keyOf)
      .then((status) => {
        if (!current || !status) return
        if (status.exists) {
          setKeyFile({ name: baseName(status.path), path: status.path })
          setRemember(true)
        } else setMissing(status.path)
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
    // The default only matters when the screen opens.
  }, [filePath])

  /**
   * The remembered key file reported missing, looked for again: it may be on a drive or in a vault opened since
   * (BUG-021). Found, it is used as if it had been there from the start.
   */
  const findMissing = async (): Promise<KeyFileChoice | null> => {
    if (!missing || !filePath || !keyOf) return null
    const status = await window.keestore.keyFileStatus(keyOf).catch(() => null)
    if (!status?.exists || useStore.getState().filePath !== filePath) return null
    const found = { name: baseName(status.path), path: status.path }
    setKeyFile(found)
    setMissing(null)
    setRemember(true)
    return found
  }

  // Looked for again when the window comes back: the vault holding it may have been opened meanwhile.
  useEffect(() => {
    if (!missing) return
    const again = (): void => void findMissing()
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  })

  const chooseKeyFile = (): void =>
    void window.keestore.openKeyFileDialog().then((f) => {
      if (!f) return
      setKeyFile(f)
      setMissing(null)
    })

  // Asked again when the window comes back: the time may be up.
  useEffect(() => {
    let current = true
    const ask = (): void => {
      if (docId) void window.keestore.touchIdReady(docId).then((ready) => current && setTouchReady(ready))
    }
    setTouchReady(false)
    ask()
    window.addEventListener('focus', ask)
    return () => {
      current = false
      window.removeEventListener('focus', ask)
    }
  }, [docId, touchOn])

  /** Settings → Minimize after unlocking (CR-060): only here, not when the search panel unlocks. */
  const unlocked = (): void => {
    if (useStore.getState().settings.minimizeAfterUnlock) window.keestore.minimizeAfterUnlock()
  }

  const touch = async (): Promise<void> => {
    setError(null)
    setTouching(true)
    try {
      if (await unlockWithTouchId()) unlocked()
    } catch (err) {
      // Not on the screen of another tab.
      if (useStore.getState().docId === docId) setError(errorMessage(err))
    } finally {
      setTouching(false)
      if (docId && useStore.getState().docId === docId) setTouchReady(await window.keestore.touchIdReady(docId))
      inputRef.current?.focus()
    }
  }

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    setError(null)
    if (!filePath) return
    try {
      // A remembered key file missing when the screen opened is looked for again at each attempt (BUG-021).
      const found = keyFile ? null : await findMissing()
      const key = keyFile ?? found
      // Named only: the main process reads it, chosen now or remembered for this database (CR-057 part 3).
      await unlock(password, key && { path: key.path, db: keyOf })
      setPassword('')
      // Remember this key file, or forget the remembered one (unchecked, or no key file used).
      if (!version) {
        const settings = await window.keestore.rememberKeyFile(filePath, key && (found || remember) ? key.path : null)
        useStore.setState({ settings })
      }
      unlocked()
    } catch (err) {
      setError(errorMessage(err))
      inputRef.current?.select()
    }
  }

  return (
    <LockedPage>
      <form className="start-card unlock" onSubmit={submit}>
        <div className="lock-badge">
          <Glyph name="lock" size={34} />
        </div>
        <h1>{fileName(filePath)}</h1>
        <p className="start-sub" title={placeText(hosted, filePath)}>
          {placeText(hosted, filePath)}
        </p>
        <div className="input-row">
          <input
            ref={inputRef}
            type={reveal ? 'text' : 'password'}
            placeholder={t('key.master')}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={!!busy}
            autoComplete="current-password"
          />
          <button type="button" className="icon-button" title={reveal ? t('hide') : t('show')} onClick={() => setReveal(!reveal)}>
            <Glyph name={reveal ? 'eye-off' : 'eye'} size={14} />
          </button>
        </div>
        <div className="keyfile-row">
          {keyFile ? (
            <>
              <span title={keyFile.path}>{t('unlock.keyFile', { name: keyFile.name })}</span>
              <button type="button" className="link-button" onClick={() => setKeyFile(null)}>
                {t('remove')}
              </button>
            </>
          ) : missing ? (
            <>
              <span className="keyfile-missing" title={missing}>
                <Glyph name="warning" size={13} /> {t('unlock.keyFileMissing', { name: baseName(missing) })}
              </span>
              <button type="button" className="link-button" onClick={chooseKeyFile}>
                {t('choose')}
              </button>
            </>
          ) : (
            <button type="button" className="link-button" onClick={chooseKeyFile}>
              {t('unlock.useKeyFile')}
            </button>
          )}
        </div>
        {keyFile && !version && (
          <label className="checkbox small keyfile-remember">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            {t('unlock.remember')}
          </label>
        )}
        {touchReady && (
          <button type="button" className="button touch-id" disabled={!!busy || touching} onClick={() => void touch()}>
            <Glyph name="fingerprint" size={15} /> {t('touch.unlock')}
          </button>
        )}
        {error && <div className="error">{error}</div>}
        <div className="start-buttons">
          <button type="button" className="button large" onClick={closeDatabase} disabled={!!busy}>
            {t('close')}
          </button>
          <button type="submit" className="button primary large" disabled={!!busy || (!password && !keyFile && !missing)}>
            {busy ?? t('unlock.unlock')}
          </button>
        </div>
      </form>
    </LockedPage>
  )
}
