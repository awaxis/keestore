import icon from '../assets/icon.png'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { chooseAndOpen, closeDatabase, errorMessage, fileName, showOpenFile, unlock, useStore } from '../store'
import { Glyph } from '../components/Icons'

/** The app icon: build/icon.png, reduced to 256 px. */
export function Logo({ size = 80 }: { size?: number }): ReactNode {
  return <img src={icon} width={size} height={size} alt="" draggable={false} />
}

export function WelcomeView(): ReactNode {
  const recent = useStore((s) => s.settings.recentFiles)
  return (
    <div className="start-view">
      <div className="start-card">
        <Logo />
        <h1>KeeStore</h1>
        <p className="start-sub">A KeePass password manager for macOS, Windows and Linux</p>
        <div className="start-buttons">
          <button className="button primary large" onClick={() => void chooseAndOpen()}>
            Open Database…
          </button>
          <button className="button large" onClick={() => useStore.setState({ modal: { type: 'new-database' } })}>
            New Database…
          </button>
        </div>
        {recent.length > 0 && (
          <div className="recent">
            <div className="recent-title">Recent</div>
            {recent.map((p) => (
              <button key={p} className="recent-row" onClick={() => showOpenFile(p)} title={p}>
                <span className="recent-name">{fileName(p)}</span>
                <span className="recent-path">{p}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** A key file picked in the dialog (with its bytes), or the one remembered for this database (read on unlock). */
type KeyFileChoice = { name: string; path: string; data?: ArrayBuffer }

const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p

export function UnlockView(): ReactNode {
  const { filePath, busy } = useStore()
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
    if (!filePath) return
    let current = true
    window.keestore
      .keyFileStatus(filePath)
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

  const chooseKeyFile = (): void =>
    void window.keestore.openKeyFileDialog().then((f) => {
      if (!f) return
      setKeyFile(f)
      setMissing(null)
    })

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    setError(null)
    if (!filePath) return
    try {
      const data = keyFile ? (keyFile.data ?? (await window.keestore.readRememberedKeyFile(filePath)).data) : null
      await unlock(password, data)
      setPassword('')
      // Remember this key file, or forget the remembered one (unchecked, or no key file used).
      const settings = await window.keestore.rememberKeyFile(filePath, keyFile && remember ? keyFile.path : null)
      useStore.setState({ settings })
    } catch (err) {
      setError(errorMessage(err))
      inputRef.current?.select()
    }
  }

  return (
    <div className="start-view">
      <form className="start-card unlock" onSubmit={submit}>
        <div className="lock-badge">
          <Glyph name="lock" size={34} />
        </div>
        <h1>{fileName(filePath)}</h1>
        <p className="start-sub" title={filePath ?? ''}>
          {filePath}
        </p>
        <div className="input-row">
          <input
            ref={inputRef}
            type={reveal ? 'text' : 'password'}
            placeholder="Master password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={!!busy}
            autoComplete="current-password"
          />
          <button type="button" className="icon-button" title={reveal ? 'Hide' : 'Show'} onClick={() => setReveal(!reveal)}>
            <Glyph name={reveal ? 'eye-off' : 'eye'} size={14} />
          </button>
        </div>
        <div className="keyfile-row">
          {keyFile ? (
            <>
              <span title={keyFile.path}>Key file: {keyFile.name}</span>
              <button type="button" className="link-button" onClick={() => setKeyFile(null)}>
                Remove
              </button>
            </>
          ) : missing ? (
            <>
              <span className="keyfile-missing" title={missing}>
                <Glyph name="warning" size={13} /> Key file not found: {baseName(missing)}
              </span>
              <button type="button" className="link-button" onClick={chooseKeyFile}>
                Choose…
              </button>
            </>
          ) : (
            <button type="button" className="link-button" onClick={chooseKeyFile}>
              Use a key file…
            </button>
          )}
        </div>
        {keyFile && (
          <label className="checkbox small keyfile-remember">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Remember this key file for this database
          </label>
        )}
        {error && <div className="error">{error}</div>}
        <div className="start-buttons">
          <button type="button" className="button large" onClick={closeDatabase} disabled={!!busy}>
            Close
          </button>
          <button type="submit" className="button primary large" disabled={!!busy || (!password && !keyFile)}>
            {busy ?? 'Unlock'}
          </button>
        </div>
      </form>
    </div>
  )
}
