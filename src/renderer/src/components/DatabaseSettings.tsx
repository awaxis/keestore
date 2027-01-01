import { formatDecimal, t } from '@shared/i18n'
import { useEffect, useState, type ReactNode } from 'react'
import { isHostedLocation } from '@shared/hosted'
import * as K from '../kdbx/database'
import { applyDatabaseSettings, errorMessage, useStore } from '../store'
import { vaultRequest } from '../vaultLink'
import type { SettingsView } from '@shared/engine'
import { Glyph, type GlyphName } from './Icons'
import { Dialog } from './Modals'
import { StrengthMeter } from './Inspector'

type Tab = 'general' | 'security' | 'history' | 'browser'
/** The key file chosen: named only, the main process reads it (CR-057 part 3). */
type KeyFileChoice = { kind: 'keep' } | { kind: 'none' } | { kind: 'new'; name: string; path: string }

const close = (): void => useStore.setState({ modal: null })

/** Every group except the root, and except one and what is in it, as "Parent / Child" paths. */
function groupPaths(view: SettingsView, without?: string | null): { id: string; path: string }[] {
  return view.groups.filter((g) => !without || (g.id !== without && !g.ancestors.includes(without)))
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
          {t('db.unlimited')}
        </label>
      </div>
    </div>
  )
}

/** The dialog shows once the vault has said what the database's settings are. */
export function DatabaseSettings(): ReactNode {
  const docId = useStore((s) => s.docId)
  const [view, setView] = useState<SettingsView | null>(null)
  useEffect(() => {
    let live = true
    if (docId) void vaultRequest({ action: 'settings', doc: docId }).then((r) => live && r.ok && setView(r.value as SettingsView))
    return () => {
      live = false
    }
  }, [docId])
  return docId && view ? <SettingsDialog doc={docId} view={view} /> : null
}

function SettingsDialog({ doc, view }: { doc: string; view: SettingsView }): ReactNode {
  // A read-only database's settings can be looked at, not changed (CR-047).
  const readOnly = useStore((s) => s.readOnly)
  const hosted = useStore((s) => isHostedLocation(s.filePath))
  const [tab, setTab] = useState<Tab>('general')
  const [s, setS] = useState<K.DatabaseSettings>(view.settings)
  const [upgrade, setUpgrade] = useState(false)
  const [changeKey, setChangeKey] = useState(false)
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [keyFile, setKeyFile] = useState<KeyFileChoice>({ kind: 'keep' })
  const [removed, setRemoved] = useState<Set<string>>(new Set())
  /** Connections of other unlocked databases to add to this one. */
  const [added, setAdded] = useState<Set<string>>(new Set())
  const [benchmark, setBenchmark] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const update = (patch: Partial<K.DatabaseSettings>): void => {
    setS({ ...s, ...patch })
    if ('kdf' in patch || 'argonMemoryMiB' in patch || 'argonIterations' in patch || 'argonParallelism' in patch) setBenchmark(null)
  }
  const binGroup = s.recycleBinEnabled && s.recycleBinGroup && view.groups.some((g) => g.id === s.recycleBinGroup) ? s.recycleBinGroup : null
  const templateGroups = groupPaths(view, binGroup)
  /** The templates can't be in the bin. */
  const setBin = (recycleBinGroup: string | null): void => {
    const left = groupPaths(view, recycleBinGroup)
    update({ recycleBinGroup, templatesGroup: left.some((g) => g.id === s.templatesGroup) ? s.templatesGroup : null })
  }
  const isKdbx4 = view.kdbx4 || upgrade
  const hadKeyFile = view.keyFile
  const connections = view.connections
  const available = view.available

  const runBenchmark = async (): Promise<void> => {
    setBenchmark('measuring')
    try {
      const ms = await K.benchmarkArgon2(s)
      setBenchmark(t('db.measured', { time: ms < 1000 ? `${Math.round(ms)} ms` : `${formatDecimal(ms / 1000)} s` }))
    } catch (err) {
      setBenchmark(t('db.measureFailed', { error: errorMessage(err) }))
    }
  }

  const newKeyFile = async (): Promise<void> => {
    const made = await window.keestore.createKeyFile()
    if (made) setKeyFile({ kind: 'new', ...made })
  }

  const apply = async (): Promise<void> => {
    setError(null)
    if (changeKey) {
      if (password !== repeat) return setError(t('key.mismatch'))
      const willHaveKeyFile = keyFile.kind === 'new' || (keyFile.kind === 'keep' && hadKeyFile)
      if (!password && !willHaveKeyFile) return setError(t('key.needed'))
    }
    if (s.kdf !== 'aes' && !(s.argonMemoryMiB >= 1 && s.argonIterations >= 1 && s.argonParallelism >= 1)) {
      setTab('security')
      return setError(t('db.kdfInvalid'))
    }
    setSaving(true)
    try {
      const key = changeKey ? { password, keyFile: keyFile.kind === 'keep' ? ('keep' as const) : keyFile.kind === 'none' ? null : { path: keyFile.path, db: null } } : null
      await applyDatabaseSettings(doc, { settings: s, upgrade, disconnect: [...removed], connect: [...added], key })
      close()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const tabs: [Tab, string, GlyphName][] = [
    ['general', t('general'), 'sliders'],
    ['security', t('security'), 'lock'],
    ['history', t('db.historyTab'), 'recent'],
    ['browser', t('browser'), 'globe']
  ]

  return (
    <Dialog title={t('db.title')} wide icon="database" className="tabbed-dialog">
      {/* Tabs fixed on top, only the page below scrolls (CR-032). */}
      <div className="dialog-tabs" role="tablist">
        {tabs.map(([id, label, icon]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={`pref-tab${tab === id ? ' on' : ''}`} onClick={() => setTab(id)}>
            <Glyph name={icon} size={20} />
            <span>{label}</span>
          </button>
        ))}
      </div>
      <div className="dialog-page" role="tabpanel" key={tab}>

        {tab === 'general' && (
          <div className="form">
            <label className="field">
              <div className="field-label">{t('db.name')}</div>
              <input value={s.name} onChange={(e) => update({ name: e.target.value })} autoFocus />
            </label>
            <label className="field">
              <div className="field-label">{t('db.description')}</div>
              <textarea rows={3} value={s.description} onChange={(e) => update({ description: e.target.value })} />
            </label>
            <label className="field">
              <div className="field-label">{t('db.defaultUser')}</div>
              <input value={s.defaultUser} onChange={(e) => update({ defaultUser: e.target.value })} />
            </label>
          </div>
        )}

        {tab === 'security' && (
          <div className="form">
            <div className="field">
              <div className="field-label">{t('db.masterKey')}</div>
              {!changeKey ? (
                <div className="input-row">
                  <span className="hint">{hadKeyFile ? t('db.passwordAndFile') : t('password')}</span>
                  <span className="spacer" />
                  <button className="button" onClick={() => setChangeKey(true)}>
                    {t('db.changeKey')}
                  </button>
                </div>
              ) : (
                <div className="form nested">
                  <label className="field">
                    <div className="field-label">{t('key.new')}</div>
                    <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus />
                    <StrengthMeter password={password} />
                  </label>
                  <label className="field">
                    <div className="field-label">{t('key.repeat')}</div>
                    <input type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" />
                  </label>
                  <div className="field">
                    <div className="field-label">{t('key.file')}</div>
                    <div className="input-row">
                      <span className="keyfile-name">
                        {keyFile.kind === 'new' ? keyFile.name : keyFile.kind === 'none' || !hadKeyFile ? t('none') : t('db.keepFile')}
                      </span>
                      {keyFile.kind !== 'keep' && (hadKeyFile || keyFile.kind === 'new') && (
                        <button className="button" onClick={() => setKeyFile(hadKeyFile ? { kind: 'keep' } : { kind: 'none' })}>
                          {hadKeyFile ? t('db.keepCurrent') : t('remove')}
                        </button>
                      )}
                      {hadKeyFile && keyFile.kind === 'keep' && (
                        <button className="button" onClick={() => setKeyFile({ kind: 'none' })}>
                          {t('remove')}
                        </button>
                      )}
                      <button className="button" onClick={() => void window.keestore.openKeyFileDialog().then((f) => f && setKeyFile({ kind: 'new', ...f }))}>
                        {t('choose')}
                      </button>
                      <button className="button" onClick={() => void newKeyFile()}>
                        {t('createMore')}
                      </button>
                    </div>
                  </div>
                  <p className="hint">{t('db.emptyPassword')}</p>
                </div>
              )}
            </div>

            <div className="field">
              <div className="field-label">{t('db.format')}</div>
              <div className="input-row">
                <span className="hint">{upgrade ? t('db.kdbx4AfterSave') : view.format}</span>
                <span className="spacer" />
                {!view.kdbx4 && !upgrade && (
                  <button
                    className="button"
                    onClick={() => {
                      setUpgrade(true)
                      update({ kdf: 'argon2id', argonMemoryMiB: 64, argonIterations: 2, argonParallelism: 2 })
                    }}
                  >
                    {t('db.upgrade')}
                  </button>
                )}
              </div>
              {!view.kdbx4 && !upgrade && (
                <p className="hint">{t('db.upgradeText')}</p>
              )}
            </div>

            {isKdbx4 && (
              <>
                <label className="field">
                  <div className="field-label">{t('db.encryption')}</div>
                  <select value={s.cipher} onChange={(e) => update({ cipher: e.target.value as K.CipherName })}>
                    <option value="aes">AES-256</option>
                    <option value="chacha20">ChaCha20</option>
                  </select>
                </label>
                <label className="field">
                  <div className="field-label">{t('db.kdf')}</div>
                  <select value={s.kdf} onChange={(e) => update({ kdf: e.target.value as K.KdfName })}>
                    <option value="argon2id">{t('db.recommended', { name: 'Argon2id' })}</option>
                    <option value="argon2d">Argon2d</option>
                    {/* The account only takes databases that use Argon2 (CR-100). */}
                    {!hosted && <option value="aes">AES-KDF</option>}
                  </select>
                </label>
              </>
            )}
            {isKdbx4 && s.kdf !== 'aes' ? (
              <>
                <div className="field-grid">
                  <NumberField label={t('db.memory')} suffix={t('db.mib')} value={s.argonMemoryMiB} min={1} max={4096} onChange={(n) => update({ argonMemoryMiB: n })} />
                  <NumberField label={t('db.iterations')} value={s.argonIterations} min={1} max={1000} onChange={(n) => update({ argonIterations: n })} />
                  <NumberField label={t('db.parallelism')} value={s.argonParallelism} min={1} max={64} onChange={(n) => update({ argonParallelism: n })} />
                </div>
                <div className="input-row">
                  <button className="button" onClick={() => void runBenchmark()} disabled={benchmark === 'measuring'}>
                    {t('db.measure')}
                  </button>
                  {benchmark && <span className="hint">{benchmark === 'measuring' ? t('db.measuring') : benchmark}</span>}
                </div>
              </>
            ) : (
              <NumberField label={t('db.rounds')} value={s.aesRounds} min={1000} max={1e9} onChange={(n) => update({ aesRounds: n })} />
            )}
            <p className="hint">{t('db.securityText')}</p>
          </div>
        )}

        {tab === 'history' && (
          <div className="form">
            <label className="checkbox">
              <input type="checkbox" checked={s.recycleBinEnabled} onChange={(e) => update({ recycleBinEnabled: e.target.checked })} />
              {t('db.useBin')}
            </label>
            <label className="field">
              <div className="field-label">{t('db.binGroup')}</div>
              <select
                disabled={!s.recycleBinEnabled}
                value={s.recycleBinGroup ?? ''}
                onChange={(e) => setBin(e.target.value || null)}
              >
                <option value="">{t('db.binAuto')}</option>
                {groupPaths(view).map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.path}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <div className="field-label">{t('db.templatesGroup')}</div>
              <select value={s.templatesGroup ?? ''} onChange={(e) => update({ templatesGroup: e.target.value || null })}>
                <option value="">{t('none')}</option>
                {templateGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.path}
                  </option>
                ))}
              </select>
            </label>
            <LimitField
              label={t('db.keepAtMost')}
              suffix={t('db.versions')}
              value={s.historyMaxItems}
              max={10000}
              fallback={10}
              onChange={(n) => update({ historyMaxItems: n })}
            />
            <LimitField
              label={t('db.keepAtMost')}
              suffix={t('db.historySize')}
              value={s.historyMaxSizeMiB}
              max={1024}
              fallback={6}
              onChange={(n) => update({ historyMaxSizeMiB: n })}
            />
            <p className="hint">{t('db.historyText')}</p>
          </div>
        )}

        {tab === 'browser' && (
          <div className="form">
            <div className="field-label">{t('db.connected')}</div>
            {connections.length === 0 ? (
              <p className="hint">{t('db.noConnection')}</p>
            ) : (
              <div className="connection-list">
                {connections.map((c) => (
                  <div key={c.id} className={`connection${removed.has(c.id) ? ' removed' : ''}`}>
                    <div>
                      <div className="connection-name">{c.id}</div>
                      {c.created && <div className="hint">{t('db.connectedOn', { date: c.created })}</div>}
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
                      {removed.has(c.id) ? t('db.keep') : t('remove')}
                    </button>
                  </div>
                ))}
              </div>
            )}
            {available.length > 0 && (
              <>
                <div className="field-label">{t('db.connectOther')}</div>
                <div className="connection-list">
                  {available.map((c) => (
                    <div key={c.id} className={`connection${added.has(c.id) ? ' added' : ''}`}>
                      <div>
                        <div className="connection-name">{c.id}</div>
                        <div className="hint">{t('db.connectionOf', { database: c.database })}</div>
                      </div>
                      <span className="spacer" />
                      <button
                        className="button"
                        onClick={() => {
                          const next = new Set(added)
                          if (next.has(c.id)) next.delete(c.id)
                          else next.add(c.id)
                          setAdded(next)
                        }}
                      >
                        {added.has(c.id) ? t('db.dontConnect') : t('db.connect')}
                      </button>
                    </div>
                  ))}
                </div>
                <p className="hint">{t('db.connectOtherText')}</p>
              </>
            )}
            <p className="hint">
              {t('db.browserText')}
            </p>
          </div>
        )}

        {error && <div className="error">{error}</div>}
      </div>
      <div className="modal-buttons">
        {readOnly && <span className="hint">{t('db.readOnly')}</span>}
        <span className="spacer" />
        <button className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button className="button primary" onClick={() => void apply()} disabled={saving || readOnly}>
          {t('ok')}
        </button>
      </div>
    </Dialog>
  )
}
