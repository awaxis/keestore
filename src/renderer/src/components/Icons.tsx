import { t } from '@shared/i18n'
import type { ReactNode } from 'react'
import { kpIcons } from './standardIcons'

export { KP_ICON_COUNT } from './standardIcons'

/** Standard KeePass icon `n` (0–68), drawn in the current text colour so it works in light and dark themes. */
export function KpIcon({ n, size = 16, className = '' }: { n: number; size?: number; className?: string }): ReactNode {
  const [width, height, , , path] = (kpIcons[n] ?? kpIcons[0]).icon
  return (
    <svg className={`kp-icon ${className}`} width={size} height={size} viewBox={`0 0 ${width} ${height}`} fill="currentColor" aria-hidden>
      {(Array.isArray(path) ? path : [path]).map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  )
}

// ---------------------------------------------------------------- custom icons

export { customIconUrl } from '../kdbx/iconUrl'
import { customIconUrl, imageType } from '../kdbx/iconUrl'

/**
 * The icon of an entry or group: its custom icon from the database when it has one
 * (a website's favicon, for example), otherwise standard icon `n`.
 */
/** `icons`: the database's custom icons by id (see useCustomIcons). */
export function ItemIcon(props: { icons: ReadonlyMap<string, ArrayBuffer> | undefined; n: number; custom?: string | null; size?: number; className?: string }): ReactNode {
  const { icons, n, custom, size = 16, className = '' } = props
  const data = custom ? icons?.get(custom) : undefined
  if (data) return <img className={`custom-icon ${className}`} src={customIconUrl(data)} width={size} height={size} alt="" draggable={false} />
  return <KpIcon n={n} size={size} className={className} />
}

/**
 * Converts any image the browser can decode to a PNG of at most `max` × `max` pixels. `ofSet`: for an icon set (CR-093),
 * whose file is untrusted: a huge image is refused before it is decoded, and a small SVG is drawn at full size.
 */
export async function toIconPng(data: ArrayBuffer, max = 64, ofSet = false): Promise<ArrayBuffer> {
  const type = imageType(new Uint8Array(data))
  const url = URL.createObjectURL(new Blob([data], { type }))
  try {
    const img = new Image()
    if (ofSet) {
      const loaded = new Promise((resolve, reject) => {
        img.onload = resolve
        img.onerror = reject
      })
      img.src = url
      await loaded
      if (Math.max(img.naturalWidth, img.naturalHeight) > 4096) throw new Error(t('error.imageRead'))
    } else img.src = url
    await img.decode()
    const w = img.naturalWidth || max
    const h = img.naturalHeight || max
    const fit = max / Math.max(w, h)
    const scale = ofSet && type === 'image/svg+xml' ? fit : Math.min(1, fit)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas unavailable')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error(t('error.imageConvert'))
    return blob.arrayBuffer()
  } catch {
    throw new Error(t('error.imageRead'))
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** The Save disk, smaller and up to the left, to leave room for a state mark. */
function SmallDisk(): ReactNode {
  return (
    <g transform="translate(1.5 1) scale(0.78)" strokeWidth={1.6 / 0.78}>
      <path d="M5 4h11l3 3v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z" />
      <path d="M8 4v5h7V4M8 20v-6h8v6" />
    </g>
  )
}

/** Line icons for toolbar buttons (24×24, stroke = currentColor). */
const paths: Record<string, ReactNode> = {
  /** Icon Sets in Settings (CR-093). */
  shapes: (
    <>
      <path d="M12 3.5l4.2 7H7.8z" />
      <rect x="4" y="14" width="6.5" height="6.5" rx="1" />
      <circle cx="17" cy="17.2" r="3.4" />
    </>
  ),
  /** The inspector's tabs (CR-054): General, Custom, Autotype and SSH. */
  'id-card': (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="8.5" cy="10.5" r="2" />
      <path d="M5.5 16c.6-1.5 1.7-2.3 3-2.3s2.4.8 3 2.3M14 10h4M14 13.5h4" />
    </>
  ),
  'custom-fields': (
    <>
      <path d="M4 6h12M4 11h8M4 16h5" />
      <path d="M13 20l.6-2.6 5.6-5.6 2 2-5.6 5.6z" />
    </>
  ),
  keyboard: (
    <>
      <rect x="2.5" y="6.5" width="19" height="11" rx="2" />
      <path d="M6 10h.5M9.5 10h.5M13 10h.5M16.5 10h1M6 13.5h.5M17 13.5h.5M9 14h5.5" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M7 10l3 2.5L7 15M12.5 15H17" />
    </>
  ),
  /** Paste QR Code in the one-time password dialog (CR-056). */
  qrcode: (
    <>
      <rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1" />
      <rect x="14" y="3.5" width="6.5" height="6.5" rx="1" />
      <rect x="3.5" y="14" width="6.5" height="6.5" rx="1" />
      <path d="M6.75 6.75h.01M17.25 6.75h.01M6.75 17.25h.01M14 14h2.5v2.5M20.5 14v.01M14 20.5h.01M17.25 17.25h3.25v3.25h-3.25z" />
    </>
  ),
  /** Share… (CR-072): three linked nodes. */
  share: (
    <>
      <circle cx="17.5" cy="5.5" r="2.5" />
      <circle cx="6.5" cy="12" r="2.5" />
      <circle cx="17.5" cy="18.5" r="2.5" />
      <path d="M8.7 10.8l6.6-4M8.7 13.2l6.6 4" />
    </>
  ),
  /** CR-077: excluded from share. */
  'share-off': (
    <>
      <circle cx="17.5" cy="5.5" r="2.5" />
      <circle cx="6.5" cy="12" r="2.5" />
      <circle cx="17.5" cy="18.5" r="2.5" />
      <path d="M8.7 10.8l6.6-4M8.7 13.2l6.6 4" />
      <path d="M3 3l18 18" />
    </>
  ),
  /** A plus in a circle (CR-061): the person-like key read as something else. */
  'add-entry': (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5v9M7.5 12h9" />
    </>
  ),
  /** The inspector's place and state (CR-061): its side or its bottom, filled when shown. */
  'panel-right': (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M14.5 4.5v15" />
    </>
  ),
  'panel-right-shown': (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M14.5 4.5h4a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-4z" fill="currentColor" />
    </>
  ),
  'panel-bottom': (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M3.5 13.5h17" />
    </>
  ),
  'panel-bottom-shown': (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M3.5 13.5h17v4a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" fill="currentColor" />
    </>
  ),
  delete: (
    <>
      <path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13" />
      <path d="M10 11v6M14 11v6" />
    </>
  ),
  'add-group': (
    <>
      <path d="M3 7.5V18a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-8.5L9.8 6H4a1 1 0 0 0-1 1.5z" />
      <path d="M12 11v6M9 14h6" />
    </>
  ),
  save: (
    <>
      <path d="M5 4h11l3 3v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z" />
      <path d="M8 4v5h7V4M8 20v-6h8v6" />
    </>
  ),
  /** Two arrows to the corners: show larger (CR-039). */
  expand: <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />,
  /** The Save button's states with auto-save (CR-041): a smaller disk and a mark at the bottom right. */
  saved: (
    <>
      <SmallDisk />
      <path d="M14.8 18.6l2.2 2.2 4.4-4.6" />
    </>
  ),
  saving: (
    <>
      <SmallDisk />
      <g className="saving-arrow">
        <path d="M21.6 18.6a3.2 3.2 0 1 1-0.95-2.27" />
        <path d="M20.9 14.4v2h-2" />
      </g>
    </>
  ),
  'save-failed': (
    <>
      <SmallDisk />
      <path d="M18.3 14.2l-4 7.3h8z" />
      <path d="M18.3 17v1.9" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="9.5" rx="1.5" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    </>
  ),
  /** Open padlock: a custom field that is not protected. */
  'lock-open': (
    <>
      <rect x="5" y="10.5" width="14" height="9.5" rx="1.5" />
      <path d="M8 10.5V7.5a4 4 0 0 1 7.7-1.5" />
    </>
  ),
  /** Three dots in a circle: more actions (CR-034). */
  more: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="8" cy="12" r="0.9" fill="currentColor" />
      <circle cx="12" cy="12" r="0.9" fill="currentColor" />
      <circle cx="16" cy="12" r="0.9" fill="currentColor" />
    </>
  ),
  /** A cylinder: the database (its settings). */
  database: (
    <>
      <ellipse cx="12" cy="6" rx="7" ry="2.5" />
      <path d="M5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" />
    </>
  ),
  inspector: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5" />
      <circle cx="12" cy="7.8" r="0.6" fill="currentColor" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5 5" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  'eye-off': (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <path d="M4 4l16 16" />
    </>
  ),
  /** Edit (CR-089): a pen over a square. */
  edit: (
    <>
      <path d="M20 13v5.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13A1.5 1.5 0 0 1 5.5 4H11" />
      <path d="M18.2 3.8a1.7 1.7 0 0 1 2.4 2.4L12.8 14l-3.3.9.9-3.3z" />
    </>
  ),
  /** The suggested generator presets (CR-090). */
  rocket: (
    <>
      <path d="M9 14.5c.6-5.2 4-9.4 10.8-10.3.6 6.3-3.6 9.7-9.3 11.3z" />
      <circle cx="14.7" cy="9.3" r="1.5" />
      <path d="M10 10.5H6.5L4.5 13.5 9 14.5M13.5 14v3.5l-3 2-.5-4.5M7 16.5c-1.5.6-2.3 1.9-2.5 3.5 1.7-.2 2.9-1 3.5-2.5" />
    </>
  ),
  /** Two arrows in a circle: make another. */
  refresh: (
    <>
      <path d="M4 12a8 8 0 0 1 14.3-4.9M20 12a8 8 0 0 1-14.3 4.9" />
      <path d="M18.5 3v4.3h-4.3M5.5 21v-4.3h4.3" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="1.5" />
      <path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8" />
    </>
  ),
  dice: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <circle cx="9" cy="9" r="1" fill="currentColor" />
      <circle cx="15" cy="15" r="1" fill="currentColor" />
      <circle cx="15" cy="9" r="1" fill="currentColor" />
      <circle cx="9" cy="15" r="1" fill="currentColor" />
    </>
  ),
  link: (
    <>
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </>
  ),
  /* A chain: a value taken from another entry (CR-068). */
  reference: <path d="M10 13.5a4 4 0 0 0 5.8.3l3-3a4 4 0 0 0-5.7-5.7l-1.4 1.4M14 10.5a4 4 0 0 0-5.8-.3l-3 3a4 4 0 0 0 5.7 5.7l1.4-1.4" />,
  plus: <path d="M12 5v14M5 12h14" />,
  /** A hosted database (CR-100). */
  cloud: <path d="M7.5 18.5a4.2 4.2 0 0 1-.6-8.3 5.3 5.3 0 0 1 10.2-.9 4.6 4.6 0 0 1-.4 9.2z" />,
  /** A person: the user name (CR-071). */
  user: (
    <>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 19.5c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" />
    </>
  ),
  /** Flexible space in the toolbar (CR-071). */
  spacer: <path d="M4 12h16M7.5 8.5 4 12l3.5 3.5M16.5 8.5 20 12l-3.5 3.5" />,
  /** The toolbar's buttons that don't fit (CR-071). */
  'more-items': <path d="M6 7l5 5-5 5M13 7l5 5-5 5" />,
  minus: <path d="M5 12h14" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  chevron: <path d="M9 6l6 6-6 6" />,
  'chevron-down': <path d="M6 9l6 6 6-6" />,
  /** A line between toolbar buttons (CR-071). */
  separator: <path d="M12 4v16" />,
  close: <path d="M7 7l10 10M17 7 7 17" />,
  paperclip: <path d="M19.5 11.5l-7.8 7.8a4.6 4.6 0 0 1-6.5-6.5l8.5-8.5a3 3 0 0 1 4.3 4.3l-8.4 8.4a1.5 1.5 0 0 1-2.1-2.1l7.6-7.6" />,
  export: (
    <>
      <path d="M12 15V4M8 8l4-4 4 4" />
      <path d="M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.5 2.4 3.6 5.2 3.6 8.5s-1.1 6.1-3.6 8.5c-2.5-2.4-3.6-5.2-3.6-8.5s1.1-6.1 3.6-8.5z" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 6h16M4 12h16M4 18h16" />
      <circle cx="9" cy="6" r="2" fill="var(--panel)" />
      <circle cx="15" cy="12" r="2" fill="var(--panel)" />
      <circle cx="7" cy="18" r="2" fill="var(--panel)" />
    </>
  ),
  warning: (
    <>
      <path d="M12 3.5 2.5 20h19z" />
      <path d="M12 10v4.5" />
      <circle cx="12" cy="17.3" r="0.6" fill="currentColor" />
    </>
  ),
  pin: <path className="pin-head" d="M8.5 3.5h7M10 3.5v6.5L7 13.5h10L14 10V3.5M12 13.5v7" />,
  tag: (
    <>
      <path d="M3.5 12.3V4.5a1 1 0 0 1 1-1h7.8l8.2 8.2-8.8 8.8z" />
      <circle cx="8" cy="8" r="1.4" />
    </>
  ),
  home: <path d="M3.5 11.5 12 4l8.5 7.5M6 9.8V20h4.5v-5.5h3V20H18V9.8" />,
  recent: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5.5" width="16" height="14.5" rx="2" />
      <path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" />
    </>
  ),
  options: (
    <>
      <path d="M4 7h9M19 7h1M4 17h3M13 17h7" />
      <circle cx="16" cy="7" r="2.3" />
      <circle cx="10" cy="17" r="2.3" />
    </>
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M17.2994 10.4527L19.2267 10.7677C19.3846 10.7935 19.5003 10.9298 19.5 11.0896V12.883C19.5 13.0412 19.3865 13.1768 19.2303 13.2042L17.3004 13.543C17.1885 13.9298 17.0349 14.3022 16.8415 14.6543L17.9823 16.2382C18.0759 16.3679 18.0612 16.5463 17.9483 16.6595L16.6804 17.9283C16.5682 18.0401 16.3921 18.0561 16.2623 17.9645L14.6627 16.8424C14.3099 17.0387 13.9352 17.1952 13.5442 17.3103L13.2034 19.231C13.176 19.3865 13.0406 19.5 12.8825 19.5H11.0888C10.9294 19.5 10.7934 19.3849 10.7676 19.228L10.4493 17.3168C10.059 17.204 9.6823 17.0485 9.32585 16.8525L7.73767 17.9648C7.60821 18.0558 7.43178 18.0401 7.31992 17.9283L6.05198 16.6595C5.93947 16.5463 5.9248 16.3686 6.01741 16.2391L7.13958 14.6697C6.94163 14.3116 6.78444 13.9337 6.67062 13.5414L4.76905 13.2042C4.61349 13.1765 4.5 13.0412 4.5 12.883V11.0896C4.5 10.9304 4.61544 10.7941 4.77263 10.768L6.67421 10.4514C6.78868 10.0582 6.94586 9.68022 7.14316 9.32315L6.0347 7.73739C5.94371 7.60793 5.95937 7.43185 6.07122 7.32L7.33883 6.0525C7.452 5.94 7.62908 5.925 7.7592 6.01793L9.33433 7.14293C9.68817 6.94924 10.0639 6.795 10.4552 6.6825L10.767 4.77359C10.7927 4.61576 10.929 4.5 11.0888 4.5H12.8825C13.041 4.5 13.1763 4.61413 13.2037 4.77L13.5399 6.68935C13.929 6.8025 14.304 6.95837 14.6591 7.15467L16.2385 6.01957C16.3683 5.92598 16.5464 5.94065 16.6595 6.05348L17.9278 7.32098C18.0397 7.43315 18.0553 7.60957 17.9643 7.73902L16.8392 9.34239C17.0323 9.69424 17.1865 10.066 17.2994 10.4527ZM9.71725 12C9.71725 13.2607 10.7393 14.2826 12.0001 14.2826C13.2608 14.2826 14.2829 13.2607 14.2829 12C14.2829 10.7394 13.2608 9.71742 12.0001 9.71742C10.7393 9.71742 9.71725 10.7394 9.71725 12Z" />
    </>
  ),
  key: (
    <>
      <circle cx="7.5" cy="16.5" r="4" />
      <path d="M10.4 13.6L20 4M16 8l3 3M13.2 10.8l2 2" />
    </>
  ),
  fingerprint: <path d="M5 9.5a7.5 7.5 0 0 1 14 0M4.5 14v-1M19.5 13v3M8 19.5c-.7-1.6-1-3.6-1-6.5a5 5 0 0 1 10 0c0 2.6-.1 4.6-.6 6.5M11.4 20.5C10.4 18.4 10 16 10 13a2 2 0 0 1 4 0c0 3-.1 5.5-.8 7.5" />,
  download: <path d="M12 4v11M7 10l5 5 5-5M5 19.5h14" />,
  /** A person with a key: a passkey. */
  passkey: (
    <>
      <circle cx="9" cy="7.5" r="3.5" />
      <path d="M2.5 20c0-3.6 2.9-6.5 6.5-6.5 1.3 0 2.5.4 3.5 1" />
      <circle cx="17.5" cy="13.5" r="2.5" />
      <path d="M17.5 16v5M17.5 19h2" />
    </>
  )
}

export type GlyphName = keyof typeof paths

export function Glyph({ name, size = 18 }: { name: GlyphName; size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {paths[name]}
    </svg>
  )
}
