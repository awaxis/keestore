import { t } from '@shared/i18n'
import type { ReactNode } from 'react'
import { closeDatabase, fileName, lock, switchTab, useStore, type Tab } from '../store'
import { Glyph } from './Icons'

/** Closes a tab (asking about unsaved changes, so it is shown first). */
function closeTab(id: string): void {
  switchTab(id)
  if (useStore.getState().docId === id) closeDatabase()
}

async function tabMenu(tab: Tab): Promise<void> {
  switchTab(tab.id)
  const choice = await window.keestore.showContextMenu([
    { id: 'lock', label: t('menu.lock'), enabled: !tab.locked },
    { type: 'separator' },
    { id: 'close', label: t('menu.close') }
  ])
  if (choice === 'lock') lock()
  if (choice === 'close') closeTab(tab.id)
}

/** One tab per open database, shown when more than one is open. */
export function TabBar(): ReactNode {
  const { tabs, docId } = useStore()
  if (tabs.length < 2) return null
  return (
    <div className="tab-bar" role="tablist">
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tab"
          aria-selected={tab.id === docId}
          className={`doc-tab${tab.id === docId ? ' active' : ''}${tab.locked ? ' locked' : ''}`}
          title={tab.filePath ?? ''}
          onClick={() => switchTab(tab.id)}
          onAuxClick={(e) => e.button === 1 && closeTab(tab.id)}
          onContextMenu={(e) => {
            e.preventDefault()
            void tabMenu(tab)
          }}
        >
          <button
            className="doc-tab-close"
            title={t('menu.close')}
            aria-label={t('menu.close')}
            onClick={(e) => {
              e.stopPropagation()
              closeTab(tab.id)
            }}
          >
            <Glyph name="close" size={10} />
          </button>
          {tab.locked && (
            <span className="doc-tab-lock" title={t('tab.locked')}>
              <Glyph name="lock" size={11} />
            </span>
          )}
          <span className="doc-tab-name">{fileName(tab.filePath)}</span>
          {tab.readOnly && !tab.locked && <span className="doc-tab-readonly">{t('tab.readOnly')}</span>}
          {tab.dirty && <span className="doc-tab-dirty" title={t('tab.unsaved')} />}
        </div>
      ))}
    </div>
  )
}
