/**
 * Attachments shown in KeeStore or opened in another application (CR-029).
 * Used by the window (what to show, what to offer) and by the main process (what it writes and opens).
 */

/** Files that run something when opened: KeeStore never opens them, on any system. */
const EXECUTABLE = new Set(
  [
    // Windows
    'exe', 'com', 'scr', 'pif', 'cpl', 'msi', 'msp', 'mst', 'msc', 'bat', 'cmd', 'ps1', 'psm1', 'psd1', 'ps1xml', 'vbs', 'vbe', 'js', 'jse',
    'wsf', 'wsh', 'hta', 'lnk', 'url', 'reg', 'inf', 'scf', 'gadget', 'application', 'appref-ms', 'xbap', 'settingcontent-ms', 'library-ms',
    'appx', 'appxbundle', 'msix', 'msixbundle', 'chm', 'dll', 'sys', 'ocx', 'cab',
    // macOS
    'app', 'command', 'tool', 'pkg', 'mpkg', 'dmg', 'scpt', 'scptd', 'applescript', 'workflow', 'action', 'terminal', 'webloc', 'inetloc', 'fileloc',
    'osax', 'prefpane', 'kext', 'dylib',
    // Linux and Unix
    'sh', 'bash', 'zsh', 'csh', 'ksh', 'fish', 'run', 'bin', 'desktop', 'appimage', 'flatpakref', 'snap', 'deb', 'rpm', 'so',
    // Interpreters a system may run directly
    'jar', 'py', 'pyw', 'pyc', 'pl', 'rb', 'php', 'lua', 'tcl'
  ]
)

/**
 * The name as the system sees it: Windows drops trailing dots and spaces, and a colon starts an alternate stream,
 * so "a.exe." and "a.txt:x.exe" both end as programs.
 */
function systemName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  return base.replace(/[. ]+$/, '')
}

export function extensionOf(name: string): string {
  const base = systemName(name)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

/** True for a file KeeStore must not open in another application. */
export function isExecutable(name: string): boolean {
  const base = systemName(name)
  if (base.includes(':')) return true
  return EXECUTABLE.has(extensionOf(base))
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i
const MAX_NAME = 120

/** A file name that is safe to write in a folder on every system, keeping the extension. */
export function safeFileName(name: string): string {
  let base = systemName(name).replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').trim()
  if (!base || base === '.' || base === '..') base = 'file'
  if (RESERVED.test(base)) base = `_${base}`
  if (base.length > MAX_NAME) {
    const ext = extensionOf(base)
    const keep = ext && ext.length < 20 ? `.${ext}` : ''
    base = base.slice(0, MAX_NAME - keep.length) + keep
  }
  return base
}

export type PreviewKind = 'text' | 'image' | 'audio' | 'video' | 'other'

const IMAGE: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml'
}
const AUDIO: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac' }
const VIDEO: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg' }

/** Text shown at most. */
export const MAX_TEXT = 1024 * 1024
/** Bytes looked at to tell text from binary. */
const SNIFF = 64 * 1024

export interface Preview {
  kind: PreviewKind
  /** For an image, audio or video. */
  mime?: string
  /** For text: what is shown, and whether the file was longer. */
  text?: string
  cut?: boolean
}

/** Decodes a file that reads as text, or null. */
export function readText(bytes: Uint8Array): { text: string; cut: boolean } | null {
  let encoding = 'utf-8'
  let start = 0
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3
  else if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    encoding = bytes[0] === 0xff ? 'utf-16le' : 'utf-16be'
    start = 2
  }
  const body = bytes.subarray(start)
  const sample = body.subarray(0, SNIFF)
  if (encoding === 'utf-8') {
    if (sample.includes(0)) return null
    try {
      // A character cut by the sample's end is not an error; one at the file's end is.
      new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: body.byteLength > SNIFF })
    } catch {
      // Not UTF-8: plain Western text (Windows-1252) only, without control characters.
      if (sample.some((b) => (b < 0x20 && b !== 9 && b !== 10 && b !== 12 && b !== 13) || b === 0x7f)) return null
      encoding = 'windows-1252'
    }
  }
  const cut = body.byteLength > MAX_TEXT
  let text = new TextDecoder(encoding).decode(body.subarray(0, MAX_TEXT))
  // A character cut at the limit is dropped.
  if (cut) text = text.replace(/�$/, '')
  // Control characters other than tabs and line ends are shown as such, never acted on.
  return { text: text.replace(/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/g, '�'), cut }
}

/** What KeeStore shows of a file: by its extension for media, by its content for text. */
export function previewOf(name: string, data: ArrayBuffer): Preview {
  const ext = extensionOf(name)
  if (IMAGE[ext]) return { kind: 'image', mime: IMAGE[ext] }
  if (AUDIO[ext]) return { kind: 'audio', mime: AUDIO[ext] }
  if (VIDEO[ext]) return { kind: 'video', mime: VIDEO[ext] }
  const text = data.byteLength ? readText(new Uint8Array(data)) : { text: '', cut: false }
  return text ? { kind: 'text', ...text } : { kind: 'other' }
}
