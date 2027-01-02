/**
 * The backgrounds of the Overview and unlock pages (CR-097), drawn here: no image file. What moves are whole layers, by their
 * place or opacity only, so the graphics card does it without drawing the page again.
 */
import { t } from '@shared/i18n'
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react'
import { backgroundOf, COLOR_NAMES, keepBackground, opacityOf, PATTERNS, previewBackground, shadesOf, tabOpacityOf, useBackgrounds, type Background, type BackgroundColor, type CustomColor, type Pattern } from '../background'
import { useStore } from '../store'
import { Dialog } from './Modals'

/** The same numbers every time: a page drawn again looks the same. */
function numbers(seed: number): () => number {
  let n = seed
  return () => (n = (n * 16807) % 2147483647) / 2147483647
}

const BUBBLES = (() => {
  const next = numbers(7)
  return Array.from({ length: 28 }, () => ({ left: next() * 100, top: next() * 100, size: 14 + next() * 70, opacity: 0.2 + next() * 0.5, seconds: 14 + next() * 16, delay: -next() * 20 }))
})()

const SIDE = 62
const HEIGHT = 54
const COLUMNS = 10
const ROWS = 4
/** Two mosaics over each other: one fades while the other shows. Together they never cover more than the limit. */
const MOSAICS = [11, 23].map((seed) => {
  const next = numbers(seed)
  const shades = Array.from({ length: COLUMNS * ROWS }, () => 0.06 + next() * 0.44)
  const tiles: { d: string; opacity: number }[] = []
  for (let r = 0; r < ROWS; r++)
    for (let c = -1; c < COLUMNS; c++) {
      const up = (r + c) % 2 === 0
      const y = r * HEIGHT
      tiles.push({ d: `M${(c * SIDE) / 2} ${up ? y + HEIGHT : y}h${SIDE}l${-SIDE / 2} ${up ? -HEIGHT : HEIGHT}z`, opacity: shades[r * COLUMNS + ((c + COLUMNS) % COLUMNS)] })
    }
  return tiles
})

/** Two waves of the same length, twice: moved by half its width, the layer looks as it did. */
const WAVE = (() => {
  let d = 'M0 30'
  for (let i = 0; i < 4; i++) d += ` q62.5 -40 125 0 t125 0`
  return `${d} V200 H0z`
})()

function Layers({ pattern }: { pattern: Pattern }): ReactNode {
  const id = useId()
  switch (pattern) {
    case 'gradient':
      return (
        <>
          <div className="glow first" />
          <div className="glow second" />
        </>
      )
    case 'waves':
      return [0, 1, 2].map((i) => (
        <svg key={i} className={`wave wave-${i}`} viewBox="0 0 1000 200" preserveAspectRatio="none">
          <path d={WAVE} fill="currentColor" />
        </svg>
      ))
    case 'bubbles':
      return BUBBLES.map((b, i) => (
        <div
          key={i}
          className="bubble"
          style={{ left: `${b.left}%`, top: `${b.top}%`, width: b.size, height: b.size, opacity: b.opacity, animationDuration: `${b.seconds}s`, animationDelay: `${b.delay}s` }}
        />
      ))
    case 'triangles':
      return MOSAICS.map((tiles, i) => (
        <svg key={i} className={`mosaic mosaic-${i}`} width="100%" height="100%">
          <pattern id={`${id}${i}`} width={(SIDE * COLUMNS) / 2} height={HEIGHT * ROWS} patternUnits="userSpaceOnUse">
            {tiles.map((x, n) => (
              <path key={n} d={x.d} opacity={x.opacity} fill="currentColor" />
            ))}
          </pattern>
          <rect width="100%" height="100%" fill={`url(#${id}${i})`} />
        </svg>
      ))
    case 'grid':
      return (
        <svg className="squares">
          <pattern id={id} width="30" height="30" patternUnits="userSpaceOnUse">
            <path d="M15.5 0V30M0 15.5H30" stroke="currentColor" />
          </pattern>
          <rect width="100%" height="100%" fill={`url(#${id})`} />
        </svg>
      )
    case 'none':
      return null
  }
}

/** Whether the window is in front: nothing moves behind another application. */
function useInFront(): boolean {
  const [front, setFront] = useState(() => document.hasFocus())
  useEffect(() => {
    const update = (): void => setFront(document.hasFocus())
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    return () => {
      window.removeEventListener('focus', update)
      window.removeEventListener('blur', update)
    }
  }, [])
  return front
}

const colorOf = (c: Background['color']): string => {
  const { light, dark } = shadesOf(c)
  return `light-dark(${light}, ${dark})`
}

/** The colour at the top of the database's tab; null without one. */
export function tabColorOf(b: Background): string | null {
  const { light, dark } = shadesOf(b.color)
  const shade = (color: string, opacity: number): string => `color-mix(in srgb, ${color} ${Math.round(opacity * 100)}%, transparent)`
  return tabOpacityOf(b, 'light') ? `light-dark(${shade(light, tabOpacityOf(b, 'light'))}, ${shade(dark, tabOpacityOf(b, 'dark'))})` : null
}

/** Fills its positioned parent, under what it holds. */
export function Backdrop({ background: b, still = false }: { background: Background; still?: boolean }): ReactNode {
  const front = useInFront()
  if (b.pattern === 'none') return null
  const style: CSSProperties = { color: colorOf(b.color), opacity: opacityOf(b) }
  return (
    <div className={`backdrop backdrop-${b.pattern}${b.animate && !still ? ' moving' : ''}${front ? '' : ' paused'}`} style={style} aria-hidden>
      <Layers pattern={b.pattern} />
    </div>
  )
}

/** The background of the database shown, or the one being chosen for it. */
export function useBackground(): Background {
  const path = useStore((s) => s.filePath)
  return useBackgrounds((s) => s.preview ?? backgroundOf(s.kept, path))
}

/** The page of a database still locked, over its background. */
export function LockedPage({ children }: { children: ReactNode }): ReactNode {
  const path = useStore((s) => s.filePath)
  const background = useBackgrounds((s) => backgroundOf(s.kept, path))
  return (
    <div className={`start-view${background.pattern === 'none' ? '' : ' decorated'}`}>
      <Backdrop background={background} />
      <div className="start-scroll">{children}</div>
    </div>
  )
}

const PATTERN_TEXT = {
  none: 'background.none',
  gradient: 'background.gradient',
  waves: 'background.waves',
  bubbles: 'background.bubbles',
  triangles: 'background.triangles',
  grid: 'background.grid'
} as const satisfies Record<Pattern, string>

const COLOR_TEXT = {
  blue: 'background.blue',
  green: 'background.green',
  orange: 'background.orange',
  pink: 'background.pink',
  purple: 'background.purple',
  grey: 'background.grey'
} as const satisfies Record<BackgroundColor, string>

/** Background…: the page behind changes at once. `settings`: opened from Settings, which comes back. */
export function BackgroundDialog({ settings = false }: { settings?: boolean }): ReactNode {
  const path = useStore((s) => s.filePath)
  const [b, setB] = useState(() => backgroundOf(useBackgrounds.getState().kept, path))
  // Closed in any way, also by a lock: the page comes back to what is kept.
  useEffect(() => () => previewBackground(null), [])
  const change = (patch: Partial<Background>): void => {
    const next = { ...b, ...patch }
    setB(next)
    previewBackground(next)
  }
  const close = (): void => useStore.setState({ modal: settings ? { type: 'preferences' } : null })
  const none = b.pattern === 'none'
  const custom = b.color.startsWith('#')
  return (
    <Dialog title={t('background.title')} className="background-dialog" onClose={close}>
      <div className="background-tiles" role="radiogroup" aria-label={t('background.title')}>
        {PATTERNS.map((pattern) => (
          <button key={pattern} type="button" role="radio" aria-checked={b.pattern === pattern} className={`background-tile${b.pattern === pattern ? ' on' : ''}`} onClick={() => change({ pattern })}>
            <span>
              <Backdrop background={{ ...b, pattern, strength: 100 }} still />
            </span>
            {t(PATTERN_TEXT[pattern])}
          </button>
        ))}
      </div>
      <div className="background-row">
        <span>{t('background.color')}</span>
        <div className="background-colors" role="radiogroup" aria-label={t('background.color')}>
          {COLOR_NAMES.map((color) => (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={b.color === color}
              title={t(COLOR_TEXT[color])}
              aria-label={t(COLOR_TEXT[color])}
              className={b.color === color ? 'on' : ''}
              style={{ background: colorOf(color) }}
              disabled={none}
              onClick={() => change({ color })}
            />
          ))}
          <label className={`background-custom${custom ? ' on' : ''}`} title={t('background.custom')} style={custom ? { color: colorOf(b.color) } : undefined}>
            <input
              type="color"
              aria-label={t('background.custom')}
              value={custom ? b.color : shadesOf(b.color).light}
              disabled={none}
              onChange={(e) => change({ color: e.target.value.toLowerCase() as CustomColor })}
            />
          </label>
        </div>
      </div>
      <label className="background-row">
        <span>{t('background.strength')}</span>
        <input type="range" min={0} max={100} value={b.strength} disabled={none} onChange={(e) => change({ strength: Number(e.target.value) })} />
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={b.animate} disabled={none} onChange={(e) => change({ animate: e.target.checked })} />
        {t('background.animate')}
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={b.tab} disabled={none} onChange={(e) => change({ tab: e.target.checked })} />
        {t('background.tab')}
      </label>
      <p className="hint">{t('background.hint')}</p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button
          className="button primary"
          onClick={() => {
            if (path) keepBackground(path, b)
            close()
          }}
        >
          {t('done')}
        </button>
      </div>
    </Dialog>
  )
}
