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
    { id: 'lock', label: 'Lock Database', enabled: !tab.locked },
    { type: 'separator' },
    { id: 'close', label: 'Close Database' }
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
      {tabs.map((t) => (
        <div
          key={t.id}
          role="tab"
          aria-selected={t.id === docId}
          className={`doc-tab${t.id === docId ? ' active' : ''}${t.locked ? ' locked' : ''}`}
          title={t.filePath ?? ''}
          onClick={() => switchTab(t.id)}
          onAuxClick={(e) => e.button === 1 && closeTab(t.id)}
          onContextMenu={(e) => {
            e.preventDefault()
            void tabMenu(t)
          }}
        >
          <button
            className="doc-tab-close"
            title="Close Database"
            aria-label="Close Database"
            onClick={(e) => {
              e.stopPropagation()
              closeTab(t.id)
            }}
          >
            <Glyph name="close" size={10} />
          </button>
          {t.locked && (
            <span className="doc-tab-lock" title="Locked">
              <Glyph name="lock" size={11} />
            </span>
          )}
          <span className="doc-tab-name">{fileName(t.filePath)}</span>
          {t.dirty && <span className="doc-tab-dirty" title="Unsaved changes" />}
        </div>
      ))}
    </div>
  )
}
