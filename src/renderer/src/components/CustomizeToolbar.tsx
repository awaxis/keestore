import { t } from '@shared/i18n'
import { useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import type { ToolbarPosition, ToolbarStyle } from '@shared/api'
import { DEFAULT_TOOLBAR, REPEATABLE, TOOLBAR_ITEMS, sameToolbar, type ToolbarItem } from '@shared/toolbar'
import { updateSettings, useStore } from '../store'
import { Glyph } from './Icons'
import { Dialog } from './Modals'
import { ITEM_LOOK, itemName } from './Toolbar'

/** What is being dragged: an item of the toolbar (its place), or one from the available items. */
type Dragged = { from: 'row'; index: number } | { from: 'palette'; item: ToolbarItem }

const close = (): void => useStore.setState({ modal: null })

/**
 * View → Toolbar → Customize Toolbar… (CR-071): the toolbar's items as a row, and every item that can be added. Items
 * are dragged into the row, within it to reorder, and out of it (onto the available items) to remove. Each change
 * applies at once, in every window.
 */
export function CustomizeToolbar(): ReactNode {
  const settings = useStore((s) => s.settings)
  // Kept here too, so a drag shows its result before the settings come back from the main process.
  const [items, setLocal] = useState<ToolbarItem[]>(settings.toolbarItems)
  const [selected, setSelected] = useState<number | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const dragged = useRef<Dragged | null>(null)
  const row = useRef<HTMLDivElement>(null)

  const apply = (next: ToolbarItem[], select: number | null = selected): void => {
    setLocal(next)
    setSelected(select !== null && select < next.length ? select : null)
    void updateSettings({ toolbarItems: next })
  }
  const available = (item: ToolbarItem): boolean => REPEATABLE.has(item) || !items.includes(item)
  const insert = (item: ToolbarItem, at: number): void => apply([...items.slice(0, at), item, ...items.slice(at)], at)
  const remove = (index: number): void => apply(items.filter((_, i) => i !== index), null)
  const move = (from: number, to: number): void => {
    if (to === from || to === from + 1) return
    const next = items.filter((_, i) => i !== from)
    const at = to > from ? to - 1 : to
    apply([...next.slice(0, at), items[from], ...next.slice(at)], at)
  }

  /** Where a drop at the pointer goes: before the first item whose middle is past it. */
  const placeAt = (x: number, y: number): number => {
    const chips = Array.from(row.current?.querySelectorAll<HTMLElement>('.customize-chip') ?? [])
    const index = chips.findIndex((c) => {
      const r = c.getBoundingClientRect()
      return y < r.top ? true : y <= r.bottom && x < r.left + r.width / 2
    })
    return index < 0 ? chips.length : index
  }

  const onRowOver = (e: DragEvent): void => {
    const d = dragged.current
    if (!d || (d.from === 'palette' && !available(d.item))) return
    e.preventDefault()
    e.dataTransfer.dropEffect = d.from === 'row' ? 'move' : 'copy'
    setDropAt(placeAt(e.clientX, e.clientY))
  }
  const onRowDrop = (e: DragEvent): void => {
    e.preventDefault()
    const d = dragged.current
    const at = placeAt(e.clientX, e.clientY)
    setDropAt(null)
    dragged.current = null
    if (!d) return
    if (d.from === 'row') move(d.index, at)
    else if (available(d.item)) insert(d.item, at)
  }
  const onPaletteOver = (e: DragEvent): void => {
    if (dragged.current?.from !== 'row') return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDropAt(null)
  }
  const onPaletteDrop = (e: DragEvent): void => {
    e.preventDefault()
    const d = dragged.current
    dragged.current = null
    if (d?.from === 'row') remove(d.index)
  }
  const start = (e: DragEvent, d: Dragged): void => {
    dragged.current = d
    e.dataTransfer.effectAllowed = d.from === 'row' ? 'move' : 'copy'
    // Some data, or the drag doesn't start everywhere.
    e.dataTransfer.setData('text/plain', d.from === 'row' ? items[d.index] : d.item)
  }
  const end = (): void => {
    dragged.current = null
    setDropAt(null)
  }

  const onChipKey = (e: KeyboardEvent, index: number): void => {
    if (e.key === 'ArrowLeft' && index > 0) move(index, index - 1)
    else if (e.key === 'ArrowRight' && index < items.length - 1) move(index, index + 2)
    else if (e.key === 'Delete' || e.key === 'Backspace') remove(index)
    else return
    e.preventDefault()
    // The moved item keeps the focus, at its new place.
    requestAnimationFrame(() => row.current?.querySelector<HTMLElement>('.customize-chip.selected')?.focus())
  }

  const marker = <span className="customize-marker" key="marker" />
  const chips: ReactNode[] = []
  items.forEach((item, i) => {
    if (dropAt === i) chips.push(marker)
    chips.push(
      <div
        key={`${item}-${i}`}
        className={`customize-chip${selected === i ? ' selected' : ''}${item === 'spacer' ? ' spacer' : ''}${item === 'separator' ? ' separator' : ''}${item === 'search-bar' ? ' search-bar' : ''}`}
        draggable
        tabIndex={0}
        role="listitem"
        aria-label={itemName(item)}
        onDragStart={(e) => start(e, { from: 'row', index: i })}
        onDragEnd={end}
        onFocus={() => setSelected(i)}
        onKeyDown={(e) => onChipKey(e, i)}
      >
        <Glyph name={ITEM_LOOK[item].icon} size={16} />
        <span className="customize-chip-label">{ITEM_LOOK[item].label()}</span>
        <button className="customize-chip-remove" title={t('toolbar.removeItem', { item: itemName(item) })} aria-label={t('toolbar.removeItem', { item: itemName(item) })} onClick={() => remove(i)} tabIndex={-1}>
          <Glyph name="close" size={10} />
        </button>
      </div>
    )
  })
  if (dropAt === items.length) chips.push(marker)

  return (
    <Dialog title={t('toolbar.customize')} icon="sliders" className="customize-toolbar" wide>
      <p className="hint">{t('toolbar.customizeHint')}</p>
      <div className="field-label">{t('toolbar.current')}</div>
      <div ref={row} className="customize-row" role="list" aria-label={t('toolbar.current')} onDragOver={onRowOver} onDragLeave={(e) => !row.current?.contains(e.relatedTarget as Node) && setDropAt(null)} onDrop={onRowDrop}>
        {chips.length ? chips : <span className="hint">{t('toolbar.empty')}</span>}
      </div>
      <div className="field-label">{t('toolbar.available')}</div>
      <div className="customize-palette" onDragOver={onPaletteOver} onDrop={onPaletteDrop}>
        {TOOLBAR_ITEMS.map((item) => {
          const can = available(item)
          return (
            <div key={item} className={`customize-item${can ? '' : ' used'}`} draggable={can} onDragStart={(e) => start(e, { from: 'palette', item })} onDragEnd={end}>
              <Glyph name={ITEM_LOOK[item].icon} size={16} />
              <span>{itemName(item)}</span>
              <button className="icon-button" title={t('toolbar.addItem', { item: itemName(item) })} aria-label={t('toolbar.addItem', { item: itemName(item) })} disabled={!can} onClick={() => insert(item, items.length)}>
                <Glyph name="plus" size={12} />
              </button>
            </div>
          )
        })}
      </div>
      <div className="customize-options">
        <label className="field">
          <div className="field-label">{t('toolbar.style')}</div>
          <select value={settings.toolbarStyle} onChange={(e) => void updateSettings({ toolbarStyle: e.target.value as ToolbarStyle })}>
            <option value="icons-text">{t('menu.iconText')}</option>
            <option value="icons">{t('menu.iconOnly')}</option>
            <option value="hidden">{t('menu.hideToolbar')}</option>
          </select>
        </label>
        <label className="field">
          <div className="field-label">{t('toolbar.position')}</div>
          <select value={settings.toolbarPosition} onChange={(e) => void updateSettings({ toolbarPosition: e.target.value as ToolbarPosition })}>
            <option value="top">{t('menu.toolbarTop')}</option>
            <option value="bottom">{t('menu.toolbarBottom')}</option>
          </select>
        </label>
      </div>
      <div className="modal-buttons">
        <button className="button" disabled={sameToolbar(items, DEFAULT_TOOLBAR)} onClick={() => apply([...DEFAULT_TOOLBAR], null)}>
          {t('toolbar.restoreDefault')}
        </button>
        <span className="spacer" />
        <button className="button primary" onClick={close} autoFocus>
          {t('done')}
        </button>
      </div>
    </Dialog>
  )
}
