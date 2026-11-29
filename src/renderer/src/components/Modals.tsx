import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import * as K from '../kdbx/database'
import {
  addCustomIcon,
  cancelEdit,
  commitDraft,
  confirmDelete,
  confirmEmptyBin,
  copyValue,
  createNewDatabase,
  deleteCustomIcon,
  errorMessage,
  exportGroupToFile,
  resolveCloseDialog,
  updateSettings,
  useStore,
  type Modal
} from '../store'
import { customIconUrl, Glyph, KP_ICON_COUNT, KpIcon, toIconPng, type GlyphName } from './Icons'
import { StrengthMeter } from './Inspector'
import { DatabaseSettings } from './DatabaseSettings'
import {
  DEFAULT_PRESET_ID,
  GENERATOR_MAX_LENGTH,
  GENERATOR_MIN_LENGTH,
  type BrowserHostStatus,
  type GeneratorPreset
} from '@shared/api'

const close = (): void => useStore.setState({ modal: null })

export function Dialog(props: { title: string; children: ReactNode; onClose?: () => void; wide?: boolean; className?: string }): ReactNode {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        ;(props.onClose ?? close)()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [props.onClose])
  return (
    <div className="modal-backdrop">
      <div className={`modal${props.wide ? ' wide' : ''}${props.className ? ` ${props.className}` : ''}`} role="dialog" aria-modal aria-label={props.title}>
        <h2>{props.title}</h2>
        {props.children}
      </div>
    </div>
  )
}

function UnsavedEdit({ then }: { then: () => void }): ReactNode {
  return (
    <Dialog title="Save your changes?">
      <p>You are editing an item. What should happen to your changes?</p>
      <div className="modal-buttons">
        <button className="button" onClick={close}>
          Keep Editing
        </button>
        <span className="spacer" />
        <button
          className="button"
          onClick={() => {
            close()
            cancelEdit()
            then()
          }}
        >
          Discard
        </button>
        <button
          className="button primary"
          autoFocus
          onClick={async () => {
            close()
            await commitDraft()
            then()
          }}
        >
          Apply
        </button>
      </div>
    </Dialog>
  )
}

function UnsavedDatabase(): ReactNode {
  return (
    <Dialog title="Save the database?" onClose={() => void resolveCloseDialog('cancel')}>
      <p>The database has changes that are not saved to disk yet.</p>
      <div className="modal-buttons">
        <button className="button" onClick={() => void resolveCloseDialog('cancel')}>
          Cancel
        </button>
        <span className="spacer" />
        <button className="button danger" onClick={() => void resolveCloseDialog('discard')}>
          Discard Changes
        </button>
        <button className="button primary" autoFocus onClick={() => void resolveCloseDialog('save')}>
          Save
        </button>
      </div>
    </Dialog>
  )
}

function ConfirmDelete({ kind, id }: { kind: 'entry' | 'group'; id: string }): ReactNode {
  const db = useStore((s) => s.db)
  if (!db) return null
  const item = kind === 'entry' ? K.findEntry(db, id) : K.findGroup(db, id)
  if (!item) return null
  const name = kind === 'entry' ? K.fieldText(item as K.Entry, 'Title') : (item as K.Group).name
  const permanent = K.deletesPermanently(db, item)
  return (
    <Dialog title={permanent ? `Delete “${name || 'Untitled'}” permanently?` : `Move “${name || 'Untitled'}” to the Recycle Bin?`}>
      <p>
        {permanent ? 'This cannot be undone once the database is saved.' : 'You can restore it from the Recycle Bin later.'}
        {kind === 'group' && ' All entries and subgroups inside it are included.'}
      </p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close} autoFocus>
          Cancel
        </button>
        <button className="button danger" onClick={() => confirmDelete(kind, id)}>
          {permanent ? 'Delete' : 'Move to Recycle Bin'}
        </button>
      </div>
    </Dialog>
  )
}

function EmptyBin(): ReactNode {
  const db = useStore((s) => s.db)
  const bin = db && K.recycleBin(db)
  if (!bin) return null
  const count = [...bin.allEntries()].length
  const groups = [...bin.allGroups()].length - 1
  return (
    <Dialog title="Empty the Recycle Bin?">
      <p>
        {count} entr{count === 1 ? 'y' : 'ies'}
        {groups > 0 && ` and ${groups} group${groups === 1 ? '' : 's'}`} will be deleted for good. This cannot be undone once the database is saved.
      </p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close} autoFocus>
          Cancel
        </button>
        <button className="button danger" onClick={confirmEmptyBin}>
          Empty Recycle Bin
        </button>
      </div>
    </Dialog>
  )
}

/** Password, repeat and optional key file: the master key of a new database. */
function MasterKeyFields(props: {
  password: string
  repeat: string
  keyFile: { name: string; data: ArrayBuffer } | null
  onChange: (p: { password?: string; repeat?: string; keyFile?: { name: string; data: ArrayBuffer } | null }) => void
  autoFocus?: boolean
}): ReactNode {
  const newKeyFile = async (): Promise<void> => {
    const data = await K.createKeyFile()
    const path = await window.keestore.saveKeyFileDialog(data)
    if (path) props.onChange({ keyFile: { name: path.split(/[\\/]/).pop()!, data } })
  }
  return (
    <>
      <label className="field">
        <div className="field-label">Master password</div>
        <input type="password" value={props.password} onChange={(e) => props.onChange({ password: e.target.value })} autoComplete="new-password" autoFocus={props.autoFocus} />
        <StrengthMeter password={props.password} />
      </label>
      <label className="field">
        <div className="field-label">Repeat password</div>
        <input type="password" value={props.repeat} onChange={(e) => props.onChange({ repeat: e.target.value })} autoComplete="new-password" />
      </label>
      <div className="field">
        <div className="field-label">Key file (optional)</div>
        <div className="input-row">
          <span className="keyfile-name">{props.keyFile?.name ?? 'None'}</span>
          {props.keyFile ? (
            <button type="button" className="button" onClick={() => props.onChange({ keyFile: null })}>
              Remove
            </button>
          ) : (
            <>
              <button type="button" className="button" onClick={() => void window.keestore.openKeyFileDialog().then((f) => f && props.onChange({ keyFile: f }))}>
                Choose…
              </button>
              <button type="button" className="button" onClick={() => void newKeyFile()}>
                Create…
              </button>
            </>
          )}
        </div>
      </div>
    </>
  )
}

function ExportGroup({ groupId }: { groupId: string }): ReactNode {
  const db = useStore((s) => s.db)
  const busy = useStore((s) => s.busy)
  const [key, setKey] = useState<{ password: string; repeat: string; keyFile: { name: string; data: ArrayBuffer } | null }>({
    password: '',
    repeat: '',
    keyFile: null
  })
  const [open, setOpen] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const group = db && K.findGroup(db, groupId)
  if (!db || !group) return null
  const entries = [...group.allEntries()].length

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (!key.password && !key.keyFile) return setError('Set a password, a key file, or both.')
    if (key.password !== key.repeat) return setError('The passwords do not match.')
    setError(null)
    try {
      if (await exportGroupToFile(groupId, key.password, key.keyFile?.data ?? null, open)) close()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  return (
    <Dialog title={`Export “${group.name || 'Untitled'}” to a New Database`}>
      <form onSubmit={submit} className="form">
        <p className="hint">
          Copies the group, its {entries} entr{entries === 1 ? 'y' : 'ies'} and subgroups (with history, attachments and icons) into a new file. This
          database doesn’t change. Choose the new file’s master key:
        </p>
        <MasterKeyFields {...key} onChange={(p) => setKey({ ...key, ...p })} autoFocus />
        <label className="checkbox">
          <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} />
          Open the new database in a tab
        </label>
        {error && <div className="error">{error}</div>}
        <div className="modal-buttons">
          <span className="spacer" />
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={!!busy}>
            {busy ?? 'Export…'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function NewDatabase(): ReactNode {
  const [name, setName] = useState('Passwords')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [keyFile, setKeyFile] = useState<{ name: string; data: ArrayBuffer } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const busy = useStore((s) => s.busy)

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (!password && !keyFile) return setError('Set a password, a key file, or both.')
    if (password !== repeat) return setError('The passwords do not match.')
    setError(null)
    try {
      if (await createNewDatabase(name.trim() || 'Passwords', password, keyFile?.data ?? null)) close()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const newKeyFile = async (): Promise<void> => {
    const data = await K.createKeyFile()
    const path = await window.keestore.saveKeyFileDialog(data)
    if (path) setKeyFile({ name: path.split(/[\\/]/).pop()!, data })
  }

  return (
    <Dialog title="New Database">
      <form onSubmit={submit} className="form">
        <label className="field">
          <div className="field-label">Name</div>
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
        <label className="field">
          <div className="field-label">Master password</div>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          <StrengthMeter password={password} />
        </label>
        <label className="field">
          <div className="field-label">Repeat password</div>
          <input type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" />
        </label>
        <div className="field">
          <div className="field-label">Key file (optional)</div>
          <div className="input-row">
            <span className="keyfile-name">{keyFile?.name ?? 'None'}</span>
            {keyFile ? (
              <button type="button" className="button" onClick={() => setKeyFile(null)}>
                Remove
              </button>
            ) : (
              <>
                <button type="button" className="button" onClick={() => void window.keestore.openKeyFileDialog().then((f) => f && setKeyFile(f))}>
                  Choose…
                </button>
                <button type="button" className="button" onClick={() => void newKeyFile()}>
                  Create…
                </button>
              </>
            )}
          </div>
        </div>
        <p className="hint">The database uses KDBX 4 with Argon2id. If you forget the master password, nobody can recover your data.</p>
        {error && <div className="error">{error}</div>}
        <div className="modal-buttons">
          <span className="spacer" />
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={!!busy}>
            {busy ?? 'Create…'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** A name not used by another preset: "New Preset", "New Preset 2"… */
function uniqueName(base: string, list: GeneratorPreset[]): string {
  const taken = new Set(list.map((p) => p.name))
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`
}

/**
 * The password generator: presets on the left (Default first, always there), the
 * selected preset's options on the right. Changes to a preset are saved as you make them.
 * With `onClose`, the generator belongs to someone else (the browser): it closes through that.
 */
export function Generator({ onUse, onClose, title = 'Password Generator' }: { onUse?: (pw: string) => void; onClose?: () => void; title?: string }): ReactNode {
  const done = onClose ?? close
  // A local copy, so typing a name doesn't wait for the settings round trip.
  const [presets, setPresets] = useState<GeneratorPreset[]>(() => useStore.getState().settings.generatorPresets)
  const [startId, setStartId] = useState(() => {
    const id = useStore.getState().settings.generatorStartPreset
    return presets.some((p) => p.id === id) ? id : DEFAULT_PRESET_ID
  })
  const [selectedId, setSelectedId] = useState(startId)
  const preset = presets.find((p) => p.id === selectedId) ?? presets[0]
  const [pw, setPw] = useState(() => K.generatePassword(preset))
  const nameInput = useRef<HTMLInputElement>(null)
  const [focusName, setFocusName] = useState(false)

  useEffect(() => {
    if (!focusName) return
    nameInput.current?.focus()
    nameInput.current?.select()
    setFocusName(false)
  }, [focusName])

  const store = (list: GeneratorPreset[], start = startId): void => {
    setPresets(list)
    setStartId(start)
    void updateSettings({ generatorPresets: list, generatorStartPreset: start })
  }
  const select = (p: GeneratorPreset): void => {
    setSelectedId(p.id)
    setPw(K.generatePassword(p))
  }
  const edit = (patch: Partial<GeneratorPreset>): void => {
    const next = { ...preset, ...patch }
    store(presets.map((p) => (p.id === next.id ? next : p)))
    if (!('name' in patch)) setPw(K.generatePassword(next))
  }
  const add = (): void => {
    const p: GeneratorPreset = { ...preset, id: crypto.randomUUID(), name: uniqueName('New Preset', presets) }
    store([...presets, p])
    select(p)
    setFocusName(true)
  }
  const remove = (): void => {
    if (preset.id === DEFAULT_PRESET_ID) return
    const i = presets.indexOf(preset)
    const list = presets.filter((p) => p !== preset)
    // The preset the generator opened with is gone: Default takes over.
    store(list, startId === preset.id ? DEFAULT_PRESET_ID : startId)
    select(list[Math.min(i, list.length - 1)])
  }

  const isDefault = preset.id === DEFAULT_PRESET_ID
  const sets = [
    ['upper', 'A–Z'],
    ['lower', 'a–z'],
    ['digits', '0–9'],
    ['symbols', '!#$%…']
  ] as const

  return (
    <Dialog title={title} onClose={done} className="generator-dialog">
      <div className="generator">
        <div className="preset-sidebar">
          <div className="preset-list" role="listbox" aria-label="Presets">
            {presets.map((p) => (
              <button
                key={p.id}
                role="option"
                aria-selected={p.id === preset.id}
                className={`preset-row${p.id === preset.id ? ' selected' : ''}`}
                title={p.name || 'Untitled'}
                onClick={() => select(p)}
              >
                <span className="preset-name">{p.name || <span className="preset-untitled">Untitled</span>}</span>
                {p.id === startId && (
                  <span className="preset-start" title="Selected when the generator opens" aria-label="Selected when the generator opens">
                    <Glyph name="check" size={12} />
                  </span>
                )}
              </button>
            ))}
          </div>
          <div className="list-controls">
            <button className="list-control" title="Add a preset (a copy of the selected one)" aria-label="Add Preset" onClick={add}>
              <Glyph name="plus" size={13} />
            </button>
            <button
              className="list-control"
              title={isDefault ? 'The Default preset can’t be removed' : 'Remove the selected preset'}
              aria-label="Remove Preset"
              disabled={isDefault}
              onClick={remove}
            >
              <Glyph name="minus" size={13} />
            </button>
          </div>
        </div>
        <div className="preset-details">
          <div className="generator-output">
            <span className="monospace selectable">{pw || '—'}</span>
            <button className="icon-button" title="Generate another" onClick={() => setPw(K.generatePassword(preset))}>
              <Glyph name="dice" size={16} />
            </button>
          </div>
          <StrengthMeter password={pw} />
          <div className="form">
            <label className="field">
              <div className="field-label">Name</div>
              <input
                ref={nameInput}
                type="text"
                value={preset.name}
                maxLength={60}
                disabled={isDefault}
                placeholder="Untitled"
                onChange={(e) => edit({ name: e.target.value })}
              />
            </label>
            <label className="field">
              <div className="field-label">Length: {preset.length}</div>
              <input
                type="range"
                min={GENERATOR_MIN_LENGTH}
                max={GENERATOR_MAX_LENGTH}
                value={preset.length}
                onChange={(e) => edit({ length: Number(e.target.value) })}
              />
            </label>
            <div className="checkbox-row">
              {sets.map(([k, label]) => (
                <label key={k} className="checkbox">
                  <input type="checkbox" checked={preset[k]} onChange={(e) => edit({ [k]: e.target.checked })} />
                  {label}
                </label>
              ))}
            </div>
            <label className="checkbox">
              <input type="checkbox" checked={preset.excludeAmbiguous} onChange={(e) => edit({ excludeAmbiguous: e.target.checked })} />
              Avoid look-alike characters (I l 1 O 0 o |)
            </label>
            <label className="field">
              <div className="field-label">Additional characters to include</div>
              <input type="text" className="monospace" value={preset.include} maxLength={100} placeholder="For example €£§" spellCheck={false} onChange={(e) => edit({ include: e.target.value })} />
            </label>
            <label className="checkbox preset-start-option">
              <input
                type="checkbox"
                checked={preset.id === startId}
                // Unchecking hands the role back to Default; Default itself can't be unchecked.
                disabled={isDefault && startId === DEFAULT_PRESET_ID}
                onChange={(e) => store(presets, e.target.checked ? preset.id : DEFAULT_PRESET_ID)}
              />
              Select when the generator opens
            </label>
          </div>
        </div>
      </div>
      <div className="modal-buttons">
        <button className="button" onClick={() => void copyValue(pw, true, 'Password copied')}>
          Copy
        </button>
        <span className="spacer" />
        <button className="button" onClick={done}>
          {onUse ? 'Cancel' : 'Close'}
        </button>
        {onUse && (
          <button
            className="button primary"
            disabled={!pw}
            onClick={() => {
              onUse(pw)
              if (!onClose) close()
            }}
          >
            Use Password
          </button>
        )}
      </div>
    </Dialog>
  )
}

/** Which browsers KeeStore answers, as the KeePassXC-Browser extension's host. */
function BrowserHosts(): ReactNode {
  const [hosts, setHosts] = useState<BrowserHostStatus[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void window.keestore.getBrowserHosts().then(setHosts)
  }, [])
  const toggle = async (id: string, on: boolean): Promise<void> => {
    setError(null)
    try {
      setHosts(await window.keestore.setBrowserHost(id, on))
    } catch (err) {
      setError(errorMessage(err))
    }
  }
  if (!hosts) return null
  const shown = hosts.filter((h) => h.available || h.installed)
  return (
    <div className="field">
      <div className="field-label">Connect to these browsers</div>
      {shown.length === 0 && <p className="hint">No supported browser was found.</p>}
      {shown.map((h) => (
        <div key={h.id}>
          <label className="checkbox">
            <input type="checkbox" checked={h.installed} onChange={(e) => void toggle(h.id, e.target.checked)} />
            {h.name}
          </label>
          {h.otherHost && <p className="hint browser-note">KeePassXC is connected to {h.name} now. Checking this switches it to KeeStore; unchecking switches it back.</p>}
        </div>
      ))}
      {error && <div className="error">{error}</div>}
    </div>
  )
}

type PrefTab = 'general' | 'security' | 'browser'

const PREF_TABS: [PrefTab, string, GlyphName][] = [
  ['general', 'General', 'sliders'],
  ['security', 'Security', 'lock'],
  ['browser', 'Browser', 'globe']
]

function Preferences(): ReactNode {
  const settings = useStore((s) => s.settings)
  const [tab, setTab] = useState<PrefTab>(() => (sessionStorage.getItem('keestore.prefTab') as PrefTab) || 'general')
  const choose = (t: PrefTab): void => {
    setTab(t)
    sessionStorage.setItem('keestore.prefTab', t)
  }
  const keyFileCount = Object.keys(settings.keyFiles).length
  const decisionCount = Object.keys(settings.browserDecisions ?? {}).length
  return (
    <Dialog title="Settings">
      <div className="pref-tabs" role="tablist">
        {PREF_TABS.map(([id, label, icon]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={`pref-tab${tab === id ? ' on' : ''}`} onClick={() => choose(id)}>
            <Glyph name={icon} size={20} />
            <span>{label}</span>
          </button>
        ))}
      </div>
      {tab === 'general' && (
        <div className="form">
          <div className="field">
            <div className="field-label">Theme</div>
            <div className="segmented">
              {(
                [
                  ['system', 'System'],
                  ['light', 'Light'],
                  ['dark', 'Dark']
                ] as const
              ).map(([theme, label]) => (
                <button key={theme} className={settings.theme === theme ? 'on' : ''} onClick={() => void updateSettings({ theme })}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <div className="field-label">Toolbar position</div>
            <div className="segmented">
              {(['top', 'bottom'] as const).map((pos) => (
                <button key={pos} className={settings.toolbarPosition === pos ? 'on' : ''} onClick={() => void updateSettings({ toolbarPosition: pos })}>
                  {pos === 'top' ? 'Top' : 'Bottom'}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <div className="field-label">Toolbar buttons</div>
            <div className="segmented">
              {(
                [
                  ['icons-text', 'Icon and Text'],
                  ['icons', 'Icon Only'],
                  ['hidden', 'Hide Toolbar']
                ] as const
              ).map(([style, label]) => (
                <button key={style} className={settings.toolbarStyle === style ? 'on' : ''} onClick={() => void updateSettings({ toolbarStyle: style })}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {tab === 'security' && (
        <div className="form">
          <label className="field">
            <div className="field-label">Clear copied passwords after</div>
            <select value={settings.clipboardClearSeconds} onChange={(e) => void updateSettings({ clipboardClearSeconds: Number(e.target.value) })}>
              {[10, 20, 30, 60, 120, 0].map((s) => (
                <option key={s} value={s}>
                  {s ? `${s} seconds` : 'Never'}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <div className="field-label">Lock after the computer is idle for</div>
            <select value={settings.lockAfterIdleMinutes} onChange={(e) => void updateSettings({ lockAfterIdleMinutes: Number(e.target.value) })}>
              {[1, 5, 10, 15, 30, 60, 0].map((m) => (
                <option key={m} value={m}>
                  {m ? `${m} minute${m > 1 ? 's' : ''}` : 'Never'}
                </option>
              ))}
            </select>
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={settings.lockOnSleep} onChange={(e) => void updateSettings({ lockOnSleep: e.target.checked })} />
            Lock when the computer sleeps or the screen locks
          </label>
          <div className="section-title">Key files</div>
          <label className="checkbox">
            <input type="checkbox" checked={settings.rememberKeyFiles} onChange={(e) => void updateSettings({ rememberKeyFiles: e.target.checked })} />
            Remember the key file of each database
          </label>
          <p className="hint">KeeStore stores where each key file is, never its contents. You can change this for each database when you unlock it.</p>
          <div className="input-row">
            <button
              className="button"
              disabled={keyFileCount === 0}
              onClick={() => void window.keestore.forgetAllKeyFiles().then((s) => useStore.setState({ settings: s }))}
            >
              Forget All Key File Locations
            </button>
            <span className="hint">{keyFileCount === 0 ? 'None stored' : `${keyFileCount} stored`}</span>
          </div>
        </div>
      )}
      {tab === 'browser' && (
        <div className="form">
          <label className="checkbox">
            <input type="checkbox" checked={settings.browserIntegration} onChange={(e) => void updateSettings({ browserIntegration: e.target.checked })} />
            Fill logins in the browser with the KeePassXC-Browser extension
          </label>
          {settings.browserIntegration && <BrowserHosts />}
          <div className="field">
            <div className="field-label">Access to logins</div>
            <div className="input-row">
              <button className="button" disabled={decisionCount === 0} onClick={() => void updateSettings({ browserDecisions: {} })}>
                Forget All Decisions
              </button>
              <span className="hint">{decisionCount === 0 ? 'None remembered' : `${decisionCount} remembered`}</span>
            </div>
            <p className="hint">Your answers are remembered on this computer only. They are never written to the database.</p>
          </div>
          <p className="hint">
            The extension finds logins in every unlocked database. Connecting a browser and saving new logins use the database in the active tab.
          </p>
        </div>
      )}
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button primary" onClick={close} autoFocus>
          Done
        </button>
      </div>
    </Dialog>
  )
}

function IconPicker(props: { current: number; currentCustom: string | null; onPick: (n: number, customIcon: string | null) => void }): ReactNode {
  const db = useStore((s) => s.db)
  useStore((s) => s.rev) // re-render when icons are added or removed
  const [tab, setTab] = useState<'standard' | 'custom'>(props.currentCustom ? 'custom' : 'standard')
  const [confirming, setConfirming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!db) return null
  const custom = K.customIconList(db)

  const pick = (n: number, customIcon: string | null): void => {
    props.onPick(n, customIcon)
    close()
  }

  const addImage = async (): Promise<void> => {
    setError(null)
    try {
      const file = await window.keestore.openImageDialog()
      if (!file) return
      const png = await toIconPng(file.data)
      const id = addCustomIcon(png, file.name.replace(/\.[^.]+$/, ''))
      if (id) pick(props.current, id)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const usage = confirming ? K.customIconUsage(db, confirming) : 0

  return (
    <Dialog title="Choose Icon" wide>
      <div className="segmented" role="tablist">
        <button role="tab" className={tab === 'standard' ? 'on' : ''} onClick={() => setTab('standard')}>
          Standard
        </button>
        <button role="tab" className={tab === 'custom' ? 'on' : ''} onClick={() => setTab('custom')}>
          Custom {custom.length > 0 && <span className="tab-count">{custom.length}</span>}
        </button>
      </div>

      {tab === 'standard' && (
        <div className="icon-grid">
          {Array.from({ length: KP_ICON_COUNT }, (_, n) => (
            <button key={n} className={`icon-cell${n === props.current && !props.currentCustom ? ' on' : ''}`} onClick={() => pick(n, null)}>
              <KpIcon n={n} size={24} />
            </button>
          ))}
        </div>
      )}

      {tab === 'custom' && (
        <>
          {custom.length === 0 ? (
            <p className="hint">This database has no custom icons yet. Add an image, or open a database where another app (such as KeePassXC) stored website icons.</p>
          ) : (
            <div className="icon-grid">
              {custom.map((icon) => (
                <button
                  key={icon.id}
                  className={`icon-cell${icon.id === props.currentCustom ? ' on' : ''}${icon.id === confirming ? ' marked' : ''}`}
                  title={`${icon.name || 'Custom icon'} (right-click to delete)`}
                  onClick={() => pick(props.current, icon.id)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    void window.keestore
                      .showContextMenu([{ id: 'delete', label: 'Delete Icon…' }])
                      .then((choice) => choice === 'delete' && setConfirming(icon.id))
                  }}
                >
                  <img src={customIconUrl(icon.data)} width={24} height={24} alt={icon.name} draggable={false} className="custom-icon" />
                </button>
              ))}
            </div>
          )}
          {confirming && (
            <div className="confirm-bar">
              <span>
                Delete this icon?{' '}
                {usage > 0 ? `${usage} ${usage === 1 ? 'item uses it and goes' : 'items use it and go'} back to a standard icon.` : 'No entry or group uses it.'}
              </span>
              <button className="button" onClick={() => setConfirming(null)}>
                Cancel
              </button>
              <button
                className="button danger"
                onClick={() => {
                  deleteCustomIcon(confirming)
                  setConfirming(null)
                }}
              >
                Delete
              </button>
            </div>
          )}
        </>
      )}

      {error && <div className="error">{error}</div>}
      <div className="modal-buttons">
        <button className="button" onClick={() => void addImage()}>
          Add Image…
        </button>
        <span className="spacer" />
        <button className="button" onClick={close}>
          Cancel
        </button>
      </div>
    </Dialog>
  )
}

export function Modals(): ReactNode {
  const modal: Modal | null = useStore((s) => s.modal)
  if (!modal) return null
  switch (modal.type) {
    case 'unsaved':
      return <UnsavedEdit then={modal.then} />
    case 'unsaved-database':
      return <UnsavedDatabase />
    case 'confirm-delete':
      return <ConfirmDelete {...modal.ids} />
    case 'new-database':
      return <NewDatabase />
    case 'generator':
      return <Generator onUse={modal.onUse} />
    case 'preferences':
      return <Preferences />
    case 'database-settings':
      return <DatabaseSettings />
    case 'empty-bin':
      return <EmptyBin />
    case 'export-group':
      return <ExportGroup groupId={modal.groupId} />
    case 'icon-picker':
      return <IconPicker current={modal.current} currentCustom={modal.currentCustom} onPick={modal.onPick} />
  }
}
