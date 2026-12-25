/**
 * CR-077: "Exclude from share". In the inspector's edit mode, a tick by each field's label (and each attachment) keeps
 * it out of every share; in view mode, only what is excluded shows the mark. Stored in the entry's custom data, so a
 * KDBX 3.1 database can't keep it.
 */
import { t } from '@shared/i18n'
import type { ReactNode } from 'react'
import type { SettingsView } from '@shared/engine'
import type { ShareExclude } from '@shared/share'
import type * as K from '../kdbx/database'
import { updateDraft, useStore } from '../store'
import { useVault } from '../vaultLink'
import { Glyph } from './Icons'

type Kind = keyof ShareExclude

const NONE: ShareExclude = { fields: [], files: [] }

/** The tick of a field or attachment being edited: on, it is kept out of shares. */
export function ExcludeTick({ excluded, disabled, onToggle }: { excluded: boolean; disabled: boolean; onToggle: () => void }): ReactNode {
  const title = disabled ? t('share.excludeKdbx4') : excluded ? t('share.includeTip') : t('share.excludeTip')
  return (
    <button
      type="button"
      className={`icon-button share-exclude-tick${excluded ? ' excluded' : ''}`}
      aria-pressed={excluded}
      aria-label={t('share.exclude')}
      title={title}
      disabled={disabled}
      onClick={onToggle}
    >
      <Glyph name={excluded ? 'share-off' : 'share'} size={10} />
    </button>
  )
}

/** The mark of a field or attachment excluded from shares, in view mode. */
export function ExcludedMark(): ReactNode {
  return (
    <span className="share-excluded-mark" title={t('share.excluded')} role="img" aria-label={t('share.excluded')}>
      <Glyph name="share-off" size={10} />
    </span>
  )
}

/**
 * The exclusions of the entry shown: `extra(kind, name)` gives the tick (editing) or the mark (excluded, in view
 * mode) to put by a label, or nothing.
 */
export function useShareExclude(v: { shareExclude: ShareExclude }, draft: K.EntryDraft | null): { extra: (kind: Kind, name: string) => ReactNode; rename: (from: string, to: string) => Partial<K.EntryDraft> } {
  const docId = useStore((s) => s.docId)
  // Custom data of entries came with KDBX 4.
  const kdbx4 = !!useVault<SettingsView>(draft && docId ? { action: 'settings', doc: docId } : null)?.kdbx4
  const x = draft ? (draft.shareExclude ?? NONE) : v.shareExclude
  const has = (kind: Kind, name: string): boolean => x[kind].includes(name)
  const toggle = (kind: Kind, name: string): void => {
    const now = useStore.getState().draft
    if (now?.kind !== 'entry') return
    const cur = (now.data as K.EntryDraft).shareExclude ?? NONE
    const list = cur[kind].includes(name) ? cur[kind].filter((n) => n !== name) : [...cur[kind], name]
    updateDraft<K.EntryDraft>({ shareExclude: { ...cur, [kind]: list } })
  }
  return {
    extra: (kind, name) =>
      draft ? <ExcludeTick excluded={has(kind, name)} disabled={!kdbx4} onToggle={() => toggle(kind, name)} /> : has(kind, name) ? <ExcludedMark /> : null,
    // A renamed field keeps its exclusion.
    rename: (from, to) => (draft && from !== to && x.fields.includes(from) ? { shareExclude: { ...x, fields: x.fields.map((n) => (n === from ? to : n)) } } : {})
  }
}
