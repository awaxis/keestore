import { t } from '@shared/i18n'
import type { ReactNode } from 'react'
import type { IconDefinition } from '@fortawesome/free-solid-svg-icons'
import * as fas from '@fortawesome/free-solid-svg-icons'
import * as fab from '@fortawesome/free-brands-svg-icons'

/**
 * The 69 standard KeePass icons, by index, drawn with Font Awesome Free (CC BY 4.0).
 * A .kdbx file stores only the index, so every KeePass app shows its own artwork for it.
 * The comments give KeePass's name for each index.
 */
const kpIcons: IconDefinition[] = [
  fas.faKey, //                  0  Key
  fas.faGlobe, //                1  World
  fas.faTriangleExclamation, //  2  Warning
  fas.faServer, //               3  NetworkServer
  fas.faThumbtack, //            4  MarkedDirectory
  fas.faComments, //             5  UserCommunication
  fas.faPuzzlePiece, //          6  Parts
  fas.faFileLines, //            7  Notepad
  fas.faPlug, //                 8  WorldSocket
  fas.faIdCard, //               9  Identity
  fas.faFileCircleCheck, //      10 PaperReady
  fas.faCamera, //               11 Digicam
  fas.faWifi, //                 12 IRCommunication
  fas.faVault, //                13 MultiKeys
  fas.faBolt, //                 14 Energy
  fas.faBarcode, //              15 Scanner
  fas.faBookmark, //             16 WorldStar
  fas.faCompactDisc, //          17 CDRom
  fas.faDesktop, //              18 Monitor
  fas.faEnvelope, //             19 EMail
  fas.faGear, //                 20 Configuration
  fas.faClipboardCheck, //       21 ClipboardReady
  fas.faFileCirclePlus, //       22 PaperNew
  fas.faTv, //                   23 Screen
  fas.faPlugCircleExclamation, //24 EnergyCareful
  fas.faInbox, //                25 EMailBox
  fas.faFloppyDisk, //           26 Disk
  fas.faHardDrive, //            27 Drive
  fas.faFileCircleQuestion, //   28 PaperQ
  fas.faShieldHalved, //         29 TerminalEncrypted
  fas.faTerminal, //             30 Console
  fas.faPrint, //                31 Printer
  fas.faTableCellsLarge, //      32 ProgramIcons
  fas.faRocket, //               33 Run
  fas.faSliders, //              34 Settings
  fas.faNetworkWired, //         35 WorldComputer
  fas.faBoxArchive, //           36 Archive
  fas.faBuildingColumns, //      37 Homebanking
  fab.faWindows, //              38 DriveWindows
  fas.faClock, //                39 Clock
  fas.faMagnifyingGlass, //      40 EMailSearch
  fas.faFlag, //                 41 PaperFlag
  fas.faMemory, //               42 Memory
  fas.faTrashCan, //             43 TrashBin
  fas.faNoteSticky, //           44 Note
  fas.faCircleXmark, //          45 Expired
  fas.faCircleInfo, //           46 Info
  fas.faBox, //                  47 Package
  fas.faFolder, //               48 Folder
  fas.faFolderOpen, //           49 FolderOpen
  fas.faFileZipper, //           50 FolderPackage
  fas.faLockOpen, //             51 LockOpen
  fas.faFileShield, //           52 PaperLocked
  fas.faCircleCheck, //          53 Checked
  fas.faPen, //                  54 Pen
  fas.faImage, //                55 Thumbnail
  fas.faBook, //                 56 Book
  fas.faList, //                 57 List
  fas.faUserLock, //             58 UserKey
  fas.faWrench, //               59 Tool
  fas.faHouse, //                60 Home
  fas.faStar, //                 61 Star
  fab.faLinux, //                62 Tux
  fas.faFeather, //              63 Feather
  fab.faApple, //                64 Apple
  fab.faWikipediaW, //           65 Wiki
  fas.faMoneyBill, //            66 Money
  fas.faCertificate, //          67 Certificate
  fab.faBlackberry //            68 BlackBerry
]

export const KP_ICON_COUNT = kpIcons.length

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

const dataUrls = new WeakMap<ArrayBuffer, string>()

function imageType(b: Uint8Array): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg'
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif'
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp'
  if (b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01) return 'image/x-icon'
  if (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  if (/^\s*(<\?xml|<svg)/i.test(new TextDecoder().decode(b.subarray(0, 100)))) return 'image/svg+xml'
  return 'image/png'
}

/** data: URL for a custom icon's bytes, cached per buffer. */
export function customIconUrl(data: ArrayBuffer): string {
  let url = dataUrls.get(data)
  if (!url) {
    const bytes = new Uint8Array(data)
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    url = `data:${imageType(bytes)};base64,${btoa(bin)}`
    dataUrls.set(data, url)
  }
  return url
}

/**
 * The icon of an entry or group: its custom icon from the database when it has one
 * (KeePassXC, for example, stores website favicons this way), otherwise standard icon `n`.
 */
export function ItemIcon(props: { db: { meta: { customIcons: Map<string, { data: ArrayBuffer }> } } | null; n: number; custom?: string | null; size?: number; className?: string }): ReactNode {
  const { db, n, custom, size = 16, className = '' } = props
  const icon = custom ? db?.meta.customIcons.get(custom) : undefined
  if (icon) return <img className={`custom-icon ${className}`} src={customIconUrl(icon.data)} width={size} height={size} alt="" draggable={false} />
  return <KpIcon n={n} size={size} className={className} />
}

/** Converts any image the browser can decode to a PNG of at most `max` × `max` pixels. */
export async function toIconPng(data: ArrayBuffer, max = 64): Promise<ArrayBuffer> {
  const url = URL.createObjectURL(new Blob([data], { type: imageType(new Uint8Array(data)) }))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const w = img.naturalWidth || max
    const h = img.naturalHeight || max
    const scale = Math.min(1, max / Math.max(w, h))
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
  'add-entry': (
    <>
      <circle cx="9" cy="7" r="3.2" />
      <path d="M9 10.2V20l-1.6-1.4M9 15.5h2" />
      <path d="M17 12v8M13 16h8" />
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
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  chevron: <path d="M9 6l6 6-6 6" />,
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
  recent: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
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
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" />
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
