/**
 * CR-077: "Exclude from share". In the inspector's edit mode, a tick by each field's label (and each attachment) keeps
 * it out of every share; in view mode, only what is excluded shows the mark. Stored in the entry's custom data, so a
 * KDBX 3.1 database can't keep it.
 *
 * CR-080: a group's "Exclude from share" field (chips, and Exclude… with the standard fields and the custom fields
 * found below), and on an entry, what its groups keep out: a dimmed mark, and a locked tick while editing.
 */
import { t } from '@shared/i18n'
import { useState, type ReactNode } from 'react'
import type { GroupDetails, SettingsView, ShareInherited } from '@shared/engine'
import { SHARE_EXCLUDE_TOTP, type ShareExclude } from '@shared/share'
import type * as K from '../kdbx/database'
import { updateDraft, useStore } from '../store'
import { useVault } from '../vaultLink'
import { Glyph } from './Icons'

type Kind = keyof ShareExclude

const NONE: ShareExclude = { fields: [], files: [] }

/** A field's name as the inspector shows it (CR-077). */
export function fieldLabel(name: string): string {
  switch (name) {
    case 'Title':
      return t('title')
    case 'UserName':
      return t('username')
    case 'Password':
      return t('password')
    case 'URL':
      return t('history.url')
    case 'Notes':
      return t('notes')
    case SHARE_EXCLUDE_TOTP:
      return t('share.otp')
    default:
      return name
  }
}

/** Whether custom data can be kept: KDBX 4 (asked only while editing). */
function useKdbx4(editing: boolean): boolean {
  const docId = useStore((s) => s.docId)
  return !!useVault<SettingsView>(editing && docId ? { action: 'settings', doc: docId } : null)?.kdbx4
}

/** The tick of a field or attachment being edited: on, it is kept out of shares. CR-080: `from`, kept out by that group (locked). */
export function ExcludeTick({ excluded, disabled, onToggle, from }: { excluded: boolean; disabled: boolean; onToggle: () => void; from?: string }): ReactNode {
  const title = from !== undefined ? t('share.excludeFromEdit', { group: from }) : disabled ? t('share.excludeKdbx4') : excluded ? t('share.includeTip') : t('share.excludeTip')
  return (
    <button
      type="button"
      className={`icon-button share-exclude-tick${excluded ? ' excluded' : ''}`}
      aria-pressed={excluded}
      aria-label={t('share.exclude')}
      title={title}
      disabled={disabled || from !== undefined}
      onClick={onToggle}
    >
      <Glyph name={excluded ? 'share-off' : 'share'} size={10} />
    </button>
  )
}

/** The mark of a field or attachment excluded from shares, in view mode. CR-080: `from`, kept out by that group (dimmed). */
export function ExcludedMark({ from }: { from?: string }): ReactNode {
  const label = from !== undefined ? t('share.excludeFrom', { group: from }) : t('share.excluded')
  return (
    <span className={`share-excluded-mark${from !== undefined ? ' inherited' : ''}`} title={label} role="img" aria-label={label}>
      <Glyph name="share-off" size={10} />
    </span>
  )
}

/**
 * The exclusions of the entry shown: `extra(kind, name)` gives the tick (editing) or the mark (excluded, in view
 * mode) to put by a label, or nothing.
 */
export function useShareExclude(v: { shareExclude: ShareExclude; shareInherited: ShareInherited[] }, draft: K.EntryDraft | null): { extra: (kind: Kind, name: string) => ReactNode; rename: (from: string, to: string) => Partial<K.EntryDraft> } {
  // Custom data of entries came with KDBX 4.
  const kdbx4 = useKdbx4(!!draft)
  const x = draft ? (draft.shareExclude ?? NONE) : v.shareExclude
  // CR-080: kept out by a group above: shown, not changeable here.
  const inheritedFrom = (kind: Kind, name: string): string | undefined => (kind === 'fields' ? v.shareInherited.find((i) => i.name === name)?.group : undefined)
  const has = (kind: Kind, name: string): boolean => x[kind].includes(name)
  const toggle = (kind: Kind, name: string): void => {
    const now = useStore.getState().draft
    if (now?.kind !== 'entry') return
    const cur = (now.data as K.EntryDraft).shareExclude ?? NONE
    const list = cur[kind].includes(name) ? cur[kind].filter((n) => n !== name) : [...cur[kind], name]
    updateDraft<K.EntryDraft>({ shareExclude: { ...cur, [kind]: list } })
  }
  return {
    extra: (kind, name) => {
      const from = has(kind, name) ? undefined : inheritedFrom(kind, name)
      if (draft) return <ExcludeTick excluded={has(kind, name) || from !== undefined} disabled={!kdbx4} from={from} onToggle={() => toggle(kind, name)} />
      return has(kind, name) || from !== undefined ? <ExcludedMark from={from} /> : null
    },
    // A renamed field keeps its exclusion.
    rename: (from, to) => (draft && from !== to && x.fields.includes(from) ? { shareExclude: { ...x, fields: x.fields.map((n) => (n === from ? to : n)) } } : {})
  }
}

/** The standard fields a group can keep out (the title can't be). */
export const GROUP_STANDARD = ['UserName', 'Password', 'URL', 'Notes', SHARE_EXCLUDE_TOTP]

/** A chip kept out by a group above: locked, dimmed, says which group. */
export function InheritedChip({ name, group }: ShareInherited): ReactNode {
  return (
    <span className="tag tag-chip share-exclude-inherited" title={t('share.excludeFrom', { group })}>
      <span className="tag-chip-text">{fieldLabel(name)}</span>
      <Glyph name="lock" size={10} />
    </span>
  )
}

/**
 * CR-080: a group's "Exclude from share" field. Editing: a chip per field with × to remove it, Exclude… with the
 * standard fields and the custom fields found below, and Other field… for a name typed by hand. The groups above's
 * rules show as locked chips. In view mode, shown only when there is something to show.
 */
export function GroupShareExclude({ g, draft }: { g: GroupDetails; draft: K.GroupDraft | null }): ReactNode {
  const kdbx4 = useKdbx4(!!draft)
  const [typing, setTyping] = useState<string | null>(null)
  if (g.recycleBin) return null
  const own = draft ? (draft.shareExclude ?? g.shareExclude) : g.shareExclude
  const inherited = g.shareInherited.filter((i) => !own.includes(i.name))
  if (!draft && !own.length && !inherited.length) return null
  const set = (fields: string[]): void => updateDraft<K.GroupDraft>({ shareExclude: fields })
  const taken = new Set([...own, ...inherited.map((i) => i.name)])
  const offered = [...GROUP_STANDARD, ...g.fieldsBelow.filter((n) => !GROUP_STANDARD.includes(n))].filter((n) => !taken.has(n))
  const addTyped = (): void => {
    const name = (typing ?? '').trim()
    if (name && name !== 'Title' && !taken.has(name)) set([...own, name])
    setTyping(null)
  }
  const disabled = !!draft && !kdbx4
  return (
    <div className="field share-exclude group-share-exclude">
      <div className="field-label">{t('share.exclude')}</div>
      <div className="share-exclude-chips">
        {!own.length && !inherited.length && <span className="hint">{t('share.excludeNone')}</span>}
        {own.map((name) => (
          <span key={name} className="tag tag-chip">
            <span className="tag-chip-text">{fieldLabel(name)}</span>
            {draft && (
              <button type="button" className="tag-chip-remove" disabled={disabled} title={t('share.excludeRemove', { name: fieldLabel(name) })} aria-label={t('share.excludeRemove', { name: fieldLabel(name) })} onClick={() => set(own.filter((n) => n !== name))}>
                <Glyph name="close" size={10} />
              </button>
            )}
          </span>
        ))}
        {inherited.map((i) => (
          <InheritedChip key={i.name} {...i} />
        ))}
        {draft && typing === null && (
          <select
            className="share-exclude-add"
            aria-label={t('share.excludeAdd')}
            value=""
            disabled={disabled}
            onChange={(e) => {
              if (e.target.value === '\u0000other') setTyping('')
              else if (e.target.value) set([...own, e.target.value])
            }}
          >
            <option value="" disabled>
              {t('share.excludeAdd')}
            </option>
            {offered.map((n) => (
              <option key={n} value={n}>
                {fieldLabel(n)}
              </option>
            ))}
            <option value={'\u0000other'}>{t('share.excludeOther')}</option>
          </select>
        )}
        {draft && typing !== null && (
          <form
            className="input-row share-exclude-typed"
            onSubmit={(e) => {
              e.preventDefault()
              addTyped()
            }}
          >
            <input value={typing} onChange={(e) => setTyping(e.target.value)} maxLength={256} autoFocus aria-label={t('share.excludeOtherName')} placeholder={t('share.excludeOtherName')} />
            <button type="submit" className="button" disabled={!typing.trim()}>
              {t('share.excludeOtherAdd')}
            </button>
            <button type="button" className="button" onClick={() => setTyping(null)}>
              {t('cancel')}
            </button>
          </form>
        )}
      </div>
      <p className="hint">{disabled ? t('share.excludeKdbx4') : t('share.excludeGroupHint')}</p>
    </div>
  )
}
