/**
 * An entry's text and background colors (CR-031), the standard KDBX ForegroundColor and BackgroundColor,
 * at the top of the inspector's Custom tab.
 */
import { t } from '@shared/i18n'
import type { ReactNode } from 'react'
import * as K from '../kdbx/database'
import { Glyph } from './Icons'

type Which = 'fgColor' | 'bgColor'

/** Quick colors, chosen to read well on both the light and the dark list. */
const QUICK: Record<Which, string[]> = {
  fgColor: ['#D93025', '#E8710A', '#B58900', '#2E9E44', '#00897B', '#1A73E8', '#8E44AD', '#808080'],
  bgColor: ['#F4A6A6', '#F8C99A', '#F5E08A', '#A8DCA8', '#9ED9D4', '#A9C8F0', '#CDB4EE', '#C8C8C8']
}

const LABEL: Record<Which, 'colors.text' | 'colors.background'> = { fgColor: 'colors.text', bgColor: 'colors.background' }

function Swatch({ color }: { color: string }): ReactNode {
  return <span className="color-swatch" style={{ background: color }} />
}

/** Whether the entry has a color to show in the Custom tab. */
export const hasColors = (d: { fgColor: string; bgColor: string }): boolean => !!(d.fgColor.trim() || d.bgColor.trim())

export function ReadColors({ fgColor, bgColor }: { fgColor: string; bgColor: string }): ReactNode {
  if (!hasColors({ fgColor, bgColor })) return null
  const line = (which: Which, value: string): ReactNode => {
    const color = K.entryColor(value)
    return (
      <div className="field" key={which}>
        <div className="field-label">{t(LABEL[which])}</div>
        <div className="field-value">
          {color && <Swatch color={color} />}
          <span className={`field-text${value.trim() ? '' : ' placeholder'}`}>{value.trim() ? (color ?? value) : t('colors.default')}</span>
        </div>
      </div>
    )
  }
  return (
    <>
      <div className="custom-divider">{t('colors.title')}</div>
      {line('fgColor', fgColor)}
      {line('bgColor', bgColor)}
      <div className="custom-divider">{t('colors.fields')}</div>
    </>
  )
}

export function ColorsEdit(props: { fgColor: string; bgColor: string; onChange: (p: Partial<Record<Which, string>>) => void }): ReactNode {
  const line = (which: Which): ReactNode => {
    const value = props[which]
    const color = K.entryColor(value)
    const label = t(LABEL[which])
    return (
      <div className="color-edit" key={which}>
        <span className="custom-label">{label}</span>
        <div className="color-pick">
          <input
            type="color"
            aria-label={label}
            title={t('colors.pick')}
            value={(color ?? (which === 'fgColor' ? '#000000' : '#FFFFFF')).toLowerCase()}
            onChange={(e) => props.onChange({ [which]: e.target.value.toUpperCase() })}
          />
          <span className={`color-code${value.trim() ? '' : ' placeholder'}`}>{value.trim() ? (color ?? value) : t('colors.default')}</span>
          <button className="icon-button remove" title={t('colors.clear')} aria-label={t('colors.clear')} disabled={!value.trim()} onClick={() => props.onChange({ [which]: '' })}>
            <Glyph name="delete" size={14} />
          </button>
        </div>
        <div className="color-quick">
          {QUICK[which].map((c) => (
            <button key={c} className={`color-quick-one${color === c ? ' on' : ''}`} title={c} aria-label={`${label} ${c}`} style={{ background: c }} onClick={() => props.onChange({ [which]: c })} />
          ))}
        </div>
      </div>
    )
  }
  const sample = K.rowColorsOf(props.fgColor, props.bgColor)
  return (
    <>
      <div className="custom-divider">{t('colors.title')}</div>
      {line('fgColor')}
      {line('bgColor')}
      <div className="color-sample" style={sample ?? undefined}>
        {t('colors.sample')}
      </div>
      <div className="custom-divider">{t('colors.fields')}</div>
    </>
  )
}
