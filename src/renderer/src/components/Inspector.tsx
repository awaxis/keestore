import { useState, type ReactNode } from 'react'
import * as K from '../kdbx/database'
import { beginEdit, cancelEdit, commitDraft, copyValue, deleteVersion, restoreVersion, showToast, updateDraft, useStore, type Draft } from '../store'
import { isTotpField, readTotp, usedTotpFields } from '../kdbx/totp'
import { Glyph, ItemIcon } from './Icons'
import { TotpEdit, TotpField } from './TotpFields'

const api = window.keestore
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const fmt = (d: Date | undefined | null): string => (d ? dateTime.format(d) : '—')

/** Date ↔ value of an <input type="datetime-local">. */
function toLocalInput(d: Date | null): string {
  const v = d ?? new Date(Date.now() + 90 * 86400_000)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}T${pad(v.getHours())}:${pad(v.getMinutes())}`
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

// ---------------------------------------------------------------- shared pieces

function IconButton(props: { glyph: Parameters<typeof Glyph>[0]['name']; title: string; onClick: () => void }): ReactNode {
  return (
    <button className="icon-button" title={props.title} aria-label={props.title} onClick={props.onClick}>
      <Glyph name={props.glyph} size={14} />
    </button>
  )
}

/** A read-only value with an optional copy button. */
function ReadField(props: { label: string; value: string; secret?: boolean; copy?: boolean; link?: boolean; multiline?: boolean }): ReactNode {
  const [revealed, setRevealed] = useState(false)
  const { label, value, secret, copy = true, link, multiline } = props
  const shown = secret && !revealed ? (value ? '••••••••••••' : '') : value
  return (
    <div className="field">
      <div className="field-label">{label}</div>
      <div className={`field-value${multiline ? ' multiline' : ''}${secret && revealed ? ' monospace' : ''}`}>
        <span className={`field-text${value ? '' : ' placeholder'}`}>{shown || 'None'}</span>
        {value && (
          <span className="field-actions">
            {secret && <IconButton glyph={revealed ? 'eye-off' : 'eye'} title={revealed ? 'Hide' : 'Show'} onClick={() => setRevealed(!revealed)} />}
            {link && /^https?:\/\//i.test(value) && <IconButton glyph="link" title="Open in browser" onClick={() => window.open(value)} />}
            {copy && <IconButton glyph="copy" title={`Copy ${label}`} onClick={() => void copyValue(value, !!secret, `${label} copied`)} />}
          </span>
        )}
      </div>
    </div>
  )
}

function EditField(props: { label: string; value: string; onChange: (v: string) => void; multiline?: boolean; autoFocus?: boolean; placeholder?: string }): ReactNode {
  return (
    <label className="field">
      <div className="field-label">{props.label}</div>
      {props.multiline ? (
        <textarea value={props.value} onChange={(e) => props.onChange(e.target.value)} rows={5} placeholder={props.placeholder} />
      ) : (
        <input type="text" value={props.value} onChange={(e) => props.onChange(e.target.value)} autoFocus={props.autoFocus} placeholder={props.placeholder} spellCheck={false} />
      )}
    </label>
  )
}

function PasswordEdit(props: { value: string; onChange: (v: string) => void }): ReactNode {
  const [revealed, setRevealed] = useState(false)
  return (
    <div className="field">
      <div className="field-label">Password</div>
      <div className="input-row">
        <input type={revealed ? 'text' : 'password'} className="monospace" value={props.value} onChange={(e) => props.onChange(e.target.value)} spellCheck={false} autoComplete="off" />
        <IconButton glyph={revealed ? 'eye-off' : 'eye'} title={revealed ? 'Hide' : 'Show'} onClick={() => setRevealed(!revealed)} />
        <IconButton glyph="dice" title="Generate password" onClick={() => useStore.setState({ modal: { type: 'generator', onUse: props.onChange } })} />
      </div>
      <StrengthMeter password={props.value} />
    </div>
  )
}

export function StrengthMeter({ password }: { password: string }): ReactNode {
  const bits = K.passwordEntropy(password)
  const level = bits >= 100 ? 4 : bits >= 75 ? 3 : bits >= 50 ? 2 : bits > 0 ? 1 : 0
  return (
    <div className="strength" title={`About ${bits} bits of entropy`}>
      <div className={`strength-bar level-${level}`} style={{ width: `${Math.min(100, bits)}%` }} />
    </div>
  )
}

function ExpiryEdit(props: { expires: boolean; expiryTime: Date | null; onChange: (p: { expires: boolean; expiryTime: Date | null }) => void }): ReactNode {
  return (
    <div className="field">
      <label className="checkbox">
        <input type="checkbox" checked={props.expires} onChange={(e) => props.onChange({ expires: e.target.checked, expiryTime: props.expiryTime ?? new Date(toLocalInput(null)) })} />
        Expires
      </label>
      {props.expires && (
        <input type="datetime-local" value={toLocalInput(props.expiryTime)} onChange={(e) => props.onChange({ expires: true, expiryTime: e.target.value ? new Date(e.target.value) : null })} />
      )}
    </div>
  )
}

function Header(props: {
  icon: number
  customIcon: string | null
  title: string
  subtitle: string
  editing: boolean
  onIcon?: (n: number, customIcon: string | null) => void
  /** Why the edit cannot be applied yet. */
  blocked?: string
}): ReactNode {
  const db = useStore((s) => s.db)
  const pickIcon = (): void => {
    if (props.editing && props.onIcon) {
      useStore.setState({ modal: { type: 'icon-picker', current: props.icon, currentCustom: props.customIcon, onPick: props.onIcon } })
    }
  }
  return (
    <div className="inspector-header">
      <button className={`header-icon${props.editing ? ' editable' : ''}`} onClick={pickIcon} disabled={!props.editing} title={props.editing ? 'Change icon' : undefined}>
        <ItemIcon db={db} n={props.icon} custom={props.customIcon} size={32} />
      </button>
      <div className="header-text">
        <div className="header-title">{props.title || 'Untitled'}</div>
        <div className="header-subtitle">{props.subtitle}</div>
      </div>
      <div className="header-actions">
        {props.editing ? (
          <>
            <button className="button" onClick={cancelEdit}>
              Cancel
            </button>
            <button className="button primary" disabled={!!props.blocked} title={props.blocked} onClick={() => void commitDraft()}>
              Done
            </button>
          </>
        ) : (
          <button className="button" onClick={beginEdit} title={`Edit (${api.platform === 'darwin' ? '⌘' : 'Ctrl+'}E)`}>
            Edit
          </button>
        )}
      </div>
    </div>
  )
}

function Tabs<T extends string>(props: { tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (t: T) => void }): ReactNode {
  return (
    <div className="segmented" role="tablist">
      {props.tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={t.id === props.value} className={t.id === props.value ? 'on' : ''} onClick={() => props.onChange(t.id)}>
          {t.label}
          {!!t.count && <span className="tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- entry

type EntryTab = 'general' | 'files' | 'custom' | 'history'

function EntryInspector({ entry, draft }: { entry: K.Entry; draft: K.EntryDraft | null }): ReactNode {
  const [tab, setTab] = useState<EntryTab>('general')
  const editing = !!draft
  const d = draft ?? K.entryDraft(entry)
  const set = (p: Partial<K.EntryDraft>): void => updateDraft<K.EntryDraft>(p)
  const group = entry.parentGroup
  const totp = readTotp(d.custom)
  // The fields of a one-time password appear in General. One that cannot be read stays here as it is.
  // While editing, a field typed in Custom stays there: only those General already handles are left out.
  const handled = usedTotpFields(editing && d.totpText === undefined ? K.customFields(entry) : d.custom)
  const shownHere = (f: K.CustomField): boolean => !handled.has(f.key)

  return (
    <>
      <Header
        icon={d.icon}
        customIcon={d.customIcon}
        title={d.title}
        subtitle={group?.name ?? ''}
        editing={editing}
        onIcon={(icon, customIcon) => set({ icon, customIcon })}
        blocked={K.invalidTotp(d) ? 'The one-time password secret is not valid' : undefined}
      />
      <Tabs<EntryTab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'general', label: 'General' },
          { id: 'files', label: 'Files', count: d.attachments.length },
          { id: 'custom', label: 'Custom', count: d.custom.filter(shownHere).length },
          { id: 'history', label: 'History', count: entry.history.length }
        ]}
      />
      <div className="inspector-body">
        {tab === 'general' &&
          (editing ? (
            <>
              <EditField label="Title" value={d.title} onChange={(title) => set({ title })} autoFocus />
              <EditField label="Username" value={d.username} onChange={(username) => set({ username })} />
              <PasswordEdit value={d.password} onChange={(password) => set({ password })} />
              <TotpEdit draft={d} />
              <EditField label="URL" value={d.url} onChange={(url) => set({ url })} placeholder="https://" />
              <ExpiryEdit expires={d.expires} expiryTime={d.expiryTime} onChange={set} />
              <EditField label="Tags" value={d.tags.join(', ')} onChange={(v) => set({ tags: v.split(',') })} placeholder="Comma separated" />
              <EditField label="Notes" value={d.notes} onChange={(notes) => set({ notes })} multiline />
            </>
          ) : (
            <>
              <ReadField label="Username" value={d.username} />
              <ReadField label="Password" value={d.password} secret />
              {totp && <TotpField entry={entry} totp={totp} />}
              <ReadField label="URL" value={d.url} link />
              {d.expires && (
                <div className="field">
                  <div className="field-label">Expires</div>
                  <div className={`field-value${K.isExpired(entry) ? ' expired-text' : ''}`}>{fmt(d.expiryTime)}</div>
                </div>
              )}
              {d.tags.length > 0 && (
                <div className="field">
                  <div className="field-label">Tags</div>
                  <div className="tags">
                    {d.tags.map((t) => (
                      <span key={t} className="tag">
                        {t}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <ReadField label="Notes" value={d.notes} multiline />
              <div className="meta-grid">
                <span>Created</span>
                <span>{fmt(entry.times.creationTime)}</span>
                <span>Modified</span>
                <span>{fmt(entry.times.lastModTime)}</span>
                <span>UUID</span>
                <span className="monospace selectable uuid" title={K.formatUuid(entry.uuid)}>{K.formatUuid(entry.uuid)}</span>
              </div>
            </>
          ))}

        {tab === 'files' && (
          <div className="list">
            {d.attachments.length === 0 && <div className="empty-note">No attachments</div>}
            {d.attachments.map((a) => (
              <div key={a.name} className="list-row">
                <span className="list-main">{a.name}</span>
                <span className="list-dim">{formatSize(a.data.byteLength)}</span>
                {editing ? (
                  <IconButton glyph="minus" title="Remove" onClick={() => set({ attachments: d.attachments.filter((x) => x !== a) })} />
                ) : (
                  <IconButton glyph="download" title="Save to disk" onClick={() => void api.saveAttachment(a.name, a.data).then((ok) => ok && showToast('Attachment saved'))} />
                )}
              </div>
            ))}
            {editing && (
              <button
                className="button add-row"
                onClick={async () => {
                  const f = await api.openAttachmentDialog()
                  if (!f) return
                  let name = f.name
                  for (let i = 2; d.attachments.some((x) => x.name === name); i++) name = `${f.name} (${i})`
                  set({ attachments: [...d.attachments, { name, data: f.data }] })
                }}
              >
                <Glyph name="plus" size={12} /> Add File…
              </button>
            )}
          </div>
        )}

        {tab === 'custom' && (
          <div className="list">
            {!d.custom.some(shownHere) && !editing && <div className="empty-note">No custom fields</div>}
            {editing
              ? d.custom.map((f, i) => shownHere(f) && (
                  <div key={i} className="custom-edit">
                    <input
                      type="text"
                      placeholder="Name"
                      value={f.key}
                      onChange={(e) => set({ custom: d.custom.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) })}
                    />
                    <input
                      type={f.protected ? 'password' : 'text'}
                      placeholder="Value"
                      value={f.value}
                      onChange={(e) => set({ custom: d.custom.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })}
                    />
                    <label className="checkbox small" title="Protect in memory and hide by default">
                      <input
                        type="checkbox"
                        checked={f.protected}
                        onChange={(e) => set({ custom: d.custom.map((x, j) => (j === i ? { ...x, protected: e.target.checked } : x)) })}
                      />
                      Hidden
                    </label>
                    <IconButton glyph="minus" title="Remove field" onClick={() => set({ custom: d.custom.filter((_, j) => j !== i) })} />
                  </div>
                ))
              : d.custom.filter(shownHere).map((f) => <ReadField key={f.key} label={f.key} value={f.value} secret={f.protected} />)}
            {editing && (
              <button className="button add-row" onClick={() => set({ custom: [...d.custom, { key: '', value: '', protected: false }] })}>
                <Glyph name="plus" size={12} /> Add Field
              </button>
            )}
          </div>
        )}

        {tab === 'history' && <HistoryTab entry={entry} editing={editing} />}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- history

/** What differs between a version and the one after it, for the history list. */
function changedFields(version: K.Entry, next: K.Entry): string {
  const labels: [string, string][] = [
    ['Title', 'title'],
    ['UserName', 'username'],
    ['Password', 'password'],
    ['URL', 'URL'],
    ['Notes', 'notes']
  ]
  const changed = labels.filter(([k]) => K.fieldText(version, k) !== K.fieldText(next, k)).map(([, label]) => label)
  const totpOf = (e: K.Entry): string => JSON.stringify(K.customFields(e).filter((f) => isTotpField(f.key)))
  if (totpOf(version) !== totpOf(next)) changed.push('one-time password')
  if (version.binaries.size !== next.binaries.size) changed.push('files')
  return changed.length ? `Changed: ${changed.join(', ')}` : 'Other changes'
}

function HistoryTab({ entry, editing }: { entry: K.Entry; editing: boolean }): ReactNode {
  const db = useStore((s) => s.db)
  /** Index into entry.history of the version being viewed. */
  const [selected, setSelected] = useState<number | null>(null)
  const [confirming, setConfirming] = useState(false)
  const version = selected !== null ? entry.history[selected] : undefined

  if (!version) {
    if (entry.history.length === 0) return <div className="empty-note">No previous versions</div>
    // Newest first. Each row says what the following edit changed.
    return (
      <div className="list">
        {entry.history
          .map((h, i) => ({ h, i }))
          .reverse()
          .map(({ h, i }) => (
            <button key={i} className="list-row history-row" onClick={() => setSelected(i)}>
              <ItemIcon db={db} n={h.icon ?? 0} custom={h.customIcon?.id} />
              <span className="list-main">
                <span className="history-date">{fmt(h.times.lastModTime)}</span>
                <span className="list-dim">{changedFields(h, entry.history[i + 1] ?? entry)}</span>
              </span>
              <Glyph name="chevron" size={10} />
            </button>
          ))}
      </div>
    )
  }

  const v = K.entryDraft(version)
  return (
    <div className="history-version">
      <div className="history-bar">
        <button className="button" onClick={() => (setSelected(null), setConfirming(false))}>
          ‹ All Versions
        </button>
        <span className="list-dim">{fmt(version.times.lastModTime)}</span>
      </div>
      <ReadField label="Title" value={v.title} />
      <ReadField label="Username" value={v.username} />
      <ReadField label="Password" value={v.password} secret />
      <ReadField label="URL" value={v.url} />
      <ReadField label="Notes" value={v.notes} multiline />
      {v.custom.map((f) => (
        <ReadField key={f.key} label={f.key} value={f.value} secret={f.protected || isTotpField(f.key)} />
      ))}
      {v.attachments.length > 0 && (
        <div className="field">
          <div className="field-label">Files</div>
          <div className="field-value">{v.attachments.map((a) => a.name).join(', ')}</div>
        </div>
      )}
      {confirming ? (
        <div className="confirm-bar">
          <span>Delete this version for good?</span>
          <button className="button" onClick={() => setConfirming(false)}>
            Cancel
          </button>
          <button
            className="button danger"
            onClick={() => {
              deleteVersion(entry, selected!)
              setSelected(null)
              setConfirming(false)
            }}
          >
            Delete
          </button>
        </div>
      ) : (
        <div className="history-actions">
          <button
            className="button primary"
            disabled={editing}
            title={editing ? 'Finish editing first' : 'The current version is kept in the history'}
            onClick={() => {
              restoreVersion(entry, selected!)
              setSelected(null)
            }}
          >
            Restore This Version
          </button>
          <button className="button" disabled={editing} onClick={() => setConfirming(true)}>
            Delete
          </button>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- group

type Tri = boolean | null
const triLabel = (v: Tri): string => (v === null ? 'Inherit from parent' : v ? 'Enabled' : 'Disabled')

function TriSelect(props: { label: string; value: Tri; onChange: (v: Tri) => void }): ReactNode {
  return (
    <label className="field">
      <div className="field-label">{props.label}</div>
      <select value={String(props.value)} onChange={(e) => props.onChange(e.target.value === 'null' ? null : e.target.value === 'true')}>
        <option value="null">Inherit from parent</option>
        <option value="true">Enabled</option>
        <option value="false">Disabled</option>
      </select>
    </label>
  )
}

function GroupInspector({ db, group, draft }: { db: K.Kdbx; group: K.Group; draft: K.GroupDraft | null }): ReactNode {
  const editing = !!draft
  const d = draft ?? K.groupDraft(group)
  const set = (p: Partial<K.GroupDraft>): void => updateDraft<K.GroupDraft>(p)
  const isBin = group === K.recycleBin(db)
  const allEntries = [...group.allEntries()].length

  return (
    <>
      <Header
        icon={isBin ? 43 : d.icon}
        customIcon={d.customIcon}
        title={d.name}
        subtitle={group.parentGroup ? `in ${group.parentGroup.name}` : 'Root group'}
        editing={editing}
        onIcon={(icon, customIcon) => set({ icon, customIcon })}
      />
      <div className="inspector-body">
        {editing ? (
          <>
            <EditField label="Name" value={d.name} onChange={(name) => set({ name })} autoFocus />
            <ExpiryEdit expires={d.expires} expiryTime={d.expiryTime} onChange={set} />
            <TriSelect label="Autotype" value={d.enableAutoType} onChange={(enableAutoType) => set({ enableAutoType })} />
            <EditField label="Default autotype sequence" value={d.defaultAutoTypeSeq} onChange={(defaultAutoTypeSeq) => set({ defaultAutoTypeSeq })} placeholder="{USERNAME}{TAB}{PASSWORD}{ENTER}" />
            <TriSelect label="Include in search" value={d.enableSearching} onChange={(enableSearching) => set({ enableSearching })} />
            <EditField label="Notes" value={d.notes} onChange={(notes) => set({ notes })} multiline />
          </>
        ) : (
          <>
            <div className="stats">
              <div>
                <strong>{group.entries.length}</strong>
                <span>entries here</span>
              </div>
              <div>
                <strong>{group.groups.length}</strong>
                <span>subgroups</span>
              </div>
              <div>
                <strong>{allEntries}</strong>
                <span>entries in total</span>
              </div>
            </div>
            {d.expires && (
              <div className="field">
                <div className="field-label">Expires</div>
                <div className={`field-value${K.isExpired(group) ? ' expired-text' : ''}`}>{fmt(d.expiryTime)}</div>
              </div>
            )}
            <div className="field">
              <div className="field-label">Autotype</div>
              <div className="field-value">{triLabel(d.enableAutoType)}</div>
            </div>
            {d.defaultAutoTypeSeq && <ReadField label="Default autotype sequence" value={d.defaultAutoTypeSeq} copy={false} />}
            <div className="field">
              <div className="field-label">Include in search</div>
              <div className="field-value">{triLabel(d.enableSearching)}</div>
            </div>
            <ReadField label="Notes" value={d.notes} multiline copy={false} />
            <div className="meta-grid">
              <span>Created</span>
              <span>{fmt(group.times.creationTime)}</span>
              <span>Modified</span>
              <span>{fmt(group.times.lastModTime)}</span>
              <span>UUID</span>
              <span className="monospace selectable uuid" title={K.formatUuid(group.uuid)}>{K.formatUuid(group.uuid)}</span>
            </div>
          </>
        )}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- container

export function Inspector(): ReactNode {
  const { db, rev, focus, selectedEntryId, selectedGroupId, draft, search } = useStore()
  void rev
  if (!db) return null
  const entry = focus === 'entry' ? K.findEntry(db, selectedEntryId) : undefined
  const group = !entry && !search ? K.findGroup(db, selectedGroupId) : undefined
  const entryDraft = (draft?.kind === 'entry' && entry && draft.id === entry.uuid.id ? draft.data : null) as K.EntryDraft | null
  const groupDraft = (draft?.kind === 'group' && group && draft.id === group.uuid.id ? draft.data : null) as K.GroupDraft | null

  return (
    <aside className={`inspector${draft ? ' editing' : ''}`}>
      {entry ? (
        <EntryInspector key={entry.uuid.id} entry={entry} draft={entryDraft} />
      ) : group ? (
        <GroupInspector key={group.uuid.id} db={db} group={group} draft={groupDraft} />
      ) : (
        <div className="inspector-empty">No selection</div>
      )}
    </aside>
  )
}

export type { Draft }
