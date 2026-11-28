import { useState, type ReactNode } from 'react'
import * as B from '../kdbx/browser'
import * as K from '../kdbx/database'
import { errorMessage, markChanged, useStore } from '../store'
import { Dialog } from './Modals'
import { StrengthMeter } from './Inspector'

type Tab = 'general' | 'security' | 'history' | 'browser'
type KeyFileChoice = { kind: 'keep' } | { kind: 'none' } | { kind: 'new'; name: string; data: ArrayBuffer }

const close = (): void => useStore.setState({ modal: null })

/** Every group except the root, as "Parent / Child" paths, for the recycle bin choice. */
function groupPaths(db: K.Kdbx): { id: string; path: string }[] {
  const out: { id: string; path: string }[] = []
  const walk = (g: K.Group, prefix: string): void => {
    for (const c of g.groups) {
      const path = prefix ? `${prefix} / ${c.name ?? ''}` : (c.name ?? '')
      out.push({ id: c.uuid.id, path })
      walk(c, path)
    }
  }
  walk(db.getDefaultGroup(), '')
  return out
}

function NumberField(props: { label: string; value: number; min: number; max: number; onChange: (n: number) => void; suffix?: string }): ReactNode {
  return (
    <label className="field">
      <div className="field-label">{props.label}</div>
      <div className="input-row">
        <input
          type="number"
          className="number-input"
          min={props.min}
          max={props.max}
          value={Number.isFinite(props.value) ? props.value : ''}
          onChange={(e) => props.onChange(e.target.valueAsNumber)}
        />
        {props.suffix && <span className="hint">{props.suffix}</span>}
      </div>
    </label>
  )
}

/** A limit that can be switched off ("Unlimited"), stored as -1. */
function LimitField(props: { label: string; value: number; max: number; suffix: string; fallback: number; onChange: (n: number) => void }): ReactNode {
  const unlimited = props.value < 0
  return (
    <div className="field">
      <div className="field-label">{props.label}</div>
      <div className="input-row">
        <input
          type="number"
          className="number-input"
          min={0}
          max={props.max}
          disabled={unlimited}
          value={unlimited ? '' : props.value}
          onChange={(e) => props.onChange(e.target.valueAsNumber)}
        />
        <span className="hint">{props.suffix}</span>
        <label className="checkbox small">
          <input type="checkbox" checked={unlimited} onChange={(e) => props.onChange(e.target.checked ? -1 : props.fallback)} />
          Unlimited
        </label>
      </div>
    </div>
  )
}

export function DatabaseSettings(): ReactNode {
  const db = useStore((s) => s.db)!
  const [tab, setTab] = useState<Tab>('general')
  const [s, setS] = useState<K.DatabaseSettings>(() => K.databaseSettings(db))
  const [upgrade, setUpgrade] = useState(false)
  const [changeKey, setChangeKey] = useState(false)
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [keyFile, setKeyFile] = useState<KeyFileChoice>({ kind: 'keep' })
  const [removed, setRemoved] = useState<Set<string>>(new Set())
  const [benchmark, setBenchmark] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const update = (patch: Partial<K.DatabaseSettings>): void => {
    setS({ ...s, ...patch })
    if ('kdf' in patch || 'argonMemoryMiB' in patch || 'argonIterations' in patch || 'argonParallelism' in patch) setBenchmark(null)
  }
  const isKdbx4 = db.header.versionMajor >= 4 || upgrade
  const hadKeyFile = K.hasKeyFile(db)
  const connections = B.browserConnections(db)

  const runBenchmark = async (): Promise<void> => {
    setBenchmark('Measuring…')
    try {
      const ms = await K.benchmarkArgon2(s)
      setBenchmark(`Unlocking takes about ${ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`} on this computer.`)
    } catch (err) {
      setBenchmark(`Could not measure: ${errorMessage(err)}`)
    }
  }

  const newKeyFile = async (): Promise<void> => {
    const data = await K.createKeyFile()
    const path = await window.keestore.saveKeyFileDialog(data)
    if (path) setKeyFile({ kind: 'new', name: path.split(/[\\/]/).pop()!, data })
  }

  const apply = async (): Promise<void> => {
    setError(null)
    if (changeKey) {
      if (password !== repeat) return setError('The passwords do not match.')
      const willHaveKeyFile = keyFile.kind === 'new' || (keyFile.kind === 'keep' && hadKeyFile)
      if (!password && !willHaveKeyFile) return setError('Set a password, a key file, or both.')
    }
    if (s.kdf !== 'aes' && !(s.argonMemoryMiB >= 1 && s.argonIterations >= 1 && s.argonParallelism >= 1)) {
      setTab('security')
      return setError('Check the key derivation settings.')
    }
    setSaving(true)
    try {
      if (upgrade) K.upgradeToKdbx4(db)
      K.applyDatabaseSettings(db, s)
      if (changeKey) await K.changeMasterKey(db, password, keyFile.kind === 'keep' ? 'keep' : keyFile.kind === 'none' ? null : keyFile.data)
      removed.forEach((id) => B.removeConnection(db, id))
      markChanged()
      close()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const tabs: [Tab, string][] = [
    ['general', 'General'],
    ['security', 'Security'],
    ['history', 'Recycle Bin & History'],
    ['browser', 'Browser']
  ]

  return (
    <Dialog title="Database Settings" wide>
      <div className="segmented">
        {tabs.map(([id, label]) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'general' && (
        <div className="form">
          <label className="field">
            <div className="field-label">Database name</div>
            <input value={s.name} onChange={(e) => update({ name: e.target.value })} autoFocus />
          </label>
          <label className="field">
            <div className="field-label">Description</div>
            <textarea rows={3} value={s.description} onChange={(e) => update({ description: e.target.value })} />
          </label>
          <label className="field">
            <div className="field-label">Default username for new entries</div>
            <input value={s.defaultUser} onChange={(e) => update({ defaultUser: e.target.value })} />
          </label>
        </div>
      )}

      {tab === 'security' && (
        <div className="form">
          <div className="field">
            <div className="field-label">Master key</div>
            {!changeKey ? (
              <div className="input-row">
                <span className="hint">{hadKeyFile ? 'Password and key file' : 'Password'}</span>
                <span className="spacer" />
                <button className="button" onClick={() => setChangeKey(true)}>
                  Change Master Key…
                </button>
              </div>
            ) : (
              <div className="form nested">
                <label className="field">
                  <div className="field-label">New password</div>
                  <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus />
                  <StrengthMeter password={password} />
                </label>
                <label className="field">
                  <div className="field-label">Repeat password</div>
                  <input type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" />
                </label>
                <div className="field">
                  <div className="field-label">Key file</div>
                  <div className="input-row">
                    <span className="keyfile-name">
                      {keyFile.kind === 'new' ? keyFile.name : keyFile.kind === 'none' || !hadKeyFile ? 'None' : 'Keep the current key file'}
                    </span>
                    {keyFile.kind !== 'keep' && (hadKeyFile || keyFile.kind === 'new') && (
                      <button className="button" onClick={() => setKeyFile(hadKeyFile ? { kind: 'keep' } : { kind: 'none' })}>
                        {hadKeyFile ? 'Keep Current' : 'Remove'}
                      </button>
                    )}
                    {hadKeyFile && keyFile.kind === 'keep' && (
                      <button className="button" onClick={() => setKeyFile({ kind: 'none' })}>
                        Remove
                      </button>
                    )}
                    <button className="button" onClick={() => void window.keestore.openKeyFileDialog().then((f) => f && setKeyFile({ kind: 'new', ...f }))}>
                      Choose…
                    </button>
                    <button className="button" onClick={() => void newKeyFile()}>
                      Create…
                    </button>
                  </div>
                </div>
                <p className="hint">Leave the password empty to unlock with the key file alone.</p>
              </div>
            )}
          </div>

          <div className="field">
            <div className="field-label">File format</div>
            <div className="input-row">
              <span className="hint">{upgrade ? 'KDBX 4 (after saving)' : K.formatVersion(db)}</span>
              <span className="spacer" />
              {db.header.versionMajor < 4 && !upgrade && (
                <button
                  className="button"
                  onClick={() => {
                    setUpgrade(true)
                    update({ kdf: 'argon2id', argonMemoryMiB: 64, argonIterations: 2, argonParallelism: 2 })
                  }}
                >
                  Upgrade to KDBX 4
                </button>
              )}
            </div>
            {db.header.versionMajor < 4 && !upgrade && (
              <p className="hint">KDBX 4 adds Argon2 and ChaCha20. Apps older than KeePass 2.35 cannot open it.</p>
            )}
          </div>

          {isKdbx4 && (
            <>
              <label className="field">
                <div className="field-label">Encryption</div>
                <select value={s.cipher} onChange={(e) => update({ cipher: e.target.value as K.CipherName })}>
                  <option value="aes">AES-256</option>
                  <option value="chacha20">ChaCha20</option>
                </select>
              </label>
              <label className="field">
                <div className="field-label">Key derivation</div>
                <select value={s.kdf} onChange={(e) => update({ kdf: e.target.value as K.KdfName })}>
                  <option value="argon2id">Argon2id (recommended)</option>
                  <option value="argon2d">Argon2d</option>
                  <option value="aes">AES-KDF</option>
                </select>
              </label>
            </>
          )}
          {isKdbx4 && s.kdf !== 'aes' ? (
            <>
              <div className="field-grid">
                <NumberField label="Memory" suffix="MiB" value={s.argonMemoryMiB} min={1} max={4096} onChange={(n) => update({ argonMemoryMiB: n })} />
                <NumberField label="Iterations" value={s.argonIterations} min={1} max={1000} onChange={(n) => update({ argonIterations: n })} />
                <NumberField label="Parallelism" value={s.argonParallelism} min={1} max={64} onChange={(n) => update({ argonParallelism: n })} />
              </div>
              <div className="input-row">
                <button className="button" onClick={() => void runBenchmark()} disabled={benchmark === 'Measuring…'}>
                  Test Unlock Time
                </button>
                {benchmark && <span className="hint">{benchmark}</span>}
              </div>
            </>
          ) : (
            <NumberField label="Transform rounds" value={s.aesRounds} min={1000} max={1e9} onChange={(n) => update({ aesRounds: n })} />
          )}
          <p className="hint">Changes to encryption and the master key are written when you save the database.</p>
        </div>
      )}

      {tab === 'history' && (
        <div className="form">
          <label className="checkbox">
            <input type="checkbox" checked={s.recycleBinEnabled} onChange={(e) => update({ recycleBinEnabled: e.target.checked })} />
            Move deleted items to a recycle bin
          </label>
          <label className="field">
            <div className="field-label">Recycle bin group</div>
            <select
              disabled={!s.recycleBinEnabled}
              value={s.recycleBinGroup ?? ''}
              onChange={(e) => update({ recycleBinGroup: e.target.value || null })}
            >
              <option value="">Create one when needed</option>
              {groupPaths(db).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.path}
                </option>
              ))}
            </select>
          </label>
          <LimitField
            label="Keep at most"
            suffix="versions per entry"
            value={s.historyMaxItems}
            max={10000}
            fallback={10}
            onChange={(n) => update({ historyMaxItems: n })}
          />
          <LimitField
            label="Keep at most"
            suffix="MiB of history per entry"
            value={s.historyMaxSizeMiB}
            max={1024}
            fallback={6}
            onChange={(n) => update({ historyMaxSizeMiB: n })}
          />
          <p className="hint">Older versions beyond these limits are removed.</p>
        </div>
      )}

      {tab === 'browser' && (
        <div className="form">
          <div className="field-label">Connected browsers</div>
          {connections.length === 0 ? (
            <p className="hint">No browser is connected to this database.</p>
          ) : (
            <div className="connection-list">
              {connections.map((c) => (
                <div key={c.id} className={`connection${removed.has(c.id) ? ' removed' : ''}`}>
                  <div>
                    <div className="connection-name">{c.id}</div>
                    {c.created && <div className="hint">Connected {c.created}</div>}
                  </div>
                  <span className="spacer" />
                  <button
                    className="button"
                    onClick={() => {
                      const next = new Set(removed)
                      if (next.has(c.id)) next.delete(c.id)
                      else next.add(c.id)
                      setRemoved(next)
                    }}
                  >
                    {removed.has(c.id) ? 'Keep' : 'Remove'}
                  </button>
                </div>
              ))}
            </div>
          )}
          <p className="hint">
            A removed browser has to connect again before it can ask for logins. Turn browser integration on or off in KeeStore’s Settings.
          </p>
        </div>
      )}

      {error && <div className="error">{error}</div>}
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close}>
          Cancel
        </button>
        <button className="button primary" onClick={() => void apply()} disabled={saving}>
          OK
        </button>
      </div>
    </Dialog>
  )
}
