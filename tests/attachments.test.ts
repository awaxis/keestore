import { mkdtempSync, readFileSync, rmSync, statSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultSettings } from '../src/shared/api'
import { isExecutable, MAX_TEXT, previewOf, readText, safeFileName } from '../src/shared/attachments'
import { OpenedFiles } from '../src/main/openedFiles'

const bytes = (...b: number[]): ArrayBuffer => new Uint8Array(b).buffer
const utf8 = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer

describe('attachment preview (CR-029)', () => {
  it('shows text whatever the extension, as written', () => {
    expect(previewOf('codes.txt', utf8('1234 5678\n'))).toEqual({ kind: 'text', text: '1234 5678\n', cut: false })
    expect(previewOf('id_ed25519', utf8('-----BEGIN OPENSSH PRIVATE KEY-----'))).toMatchObject({ kind: 'text' })
    expect(previewOf('page.html', utf8('<script>alert(1)</script>'))).toMatchObject({ kind: 'text', text: '<script>alert(1)</script>' })
    expect(previewOf('empty.md', new ArrayBuffer(0))).toMatchObject({ kind: 'text', text: '' })
  })

  it('reads UTF-8 with or without a byte order mark, UTF-16 with one, and Western text', () => {
    expect(readText(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0xc3, 0xa9]))?.text).toBe('hé')
    expect(readText(new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0xe9, 0x00]))?.text).toBe('hé')
    expect(readText(new Uint8Array([0xfe, 0xff, 0x00, 0x68, 0x00, 0xe9]))?.text).toBe('hé')
    expect(readText(new Uint8Array([0x63, 0x61, 0x66, 0xe9]))?.text).toBe('café')
  })

  it('leaves binary files out', () => {
    expect(previewOf('data.bin', bytes(0x50, 0x4b, 0x03, 0x04, 0x00, 0x01))).toEqual({ kind: 'other' })
    expect(previewOf('doc.pdf', bytes(0x25, 0x50, 0x44, 0x46, 0x01, 0x02, 0x03, 0x80))).toEqual({ kind: 'other' })
  })

  it('shows at most 1 MB of text', () => {
    const r = readText(new TextEncoder().encode('a'.repeat(MAX_TEXT + 10)))
    expect(r?.cut).toBe(true)
    expect(r?.text.length).toBe(MAX_TEXT)
  })

  it('never acts on control characters', () => {
    expect(readText(new TextEncoder().encode('a\u001b[2Jb'))?.text).toBe('a�[2Jb')
  })

  it('images, audio and video by their extension', () => {
    expect(previewOf('scan.JPG', bytes(1))).toEqual({ kind: 'image', mime: 'image/jpeg' })
    expect(previewOf('logo.svg', utf8('<svg/>'))).toEqual({ kind: 'image', mime: 'image/svg+xml' })
    expect(previewOf('memo.m4a', bytes(1))).toEqual({ kind: 'audio', mime: 'audio/mp4' })
    expect(previewOf('clip.webm', bytes(1))).toEqual({ kind: 'video', mime: 'video/webm' })
  })
})

describe('attachments opened elsewhere (CR-029)', () => {
  it('never opens programs, whatever the system makes of the name', () => {
    for (const name of ['setup.exe', 'RUN.BAT', 'x.ps1', 'a.app', 'b.command', 'c.sh', 'd.desktop', 'e.AppImage', 'f.msi', 'g.jar', 'h.lnk', 'i.url'])
      expect(isExecutable(name), name).toBe(true)
    expect(isExecutable('a.exe.')).toBe(true)
    expect(isExecutable('a.exe  ')).toBe(true)
    expect(isExecutable('notes.txt:hidden.exe')).toBe(true)
    expect(isExecutable('folder/evil.cmd')).toBe(true)
    for (const name of ['codes.txt', 'scan.pdf', 'photo.jpg', 'key.pem', 'report.exe.pdf', 'README']) expect(isExecutable(name), name).toBe(false)
  })

  it('writes names that are safe on every system', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd')
    expect(safeFileName('a<b>c|d?.txt')).toBe('a_b_c_d_.txt')
    expect(safeFileName('CON.txt')).toBe('_CON.txt')
    expect(safeFileName('report. ')).toBe('report')
    expect(safeFileName('')).toBe('file')
    const long = safeFileName(`${'x'.repeat(300)}.pdf`)
    expect(long.length).toBe(120)
    expect(long.endsWith('.pdf')).toBe(true)
  })

  const roots: string[] = []
  afterEach(() => {
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
  })
  const setup = (): { root: string; opened: string[]; files: OpenedFiles } => {
    const base = mkdtempSync(join(tmpdir(), 'keestore-test-'))
    roots.push(base)
    const root = join(base, 'open')
    const opened: string[] = []
    return { root, opened, files: new OpenedFiles(root, async (p) => (opened.push(p), '')) }
  }

  it('writes each file in its own private folder, and opens it', async () => {
    const { root, opened, files } = setup()
    expect(await files.open('db1', 'codes.txt', utf8('1234'))).toBe('ok')
    expect(await files.open('db1', 'codes.txt', utf8('5678'))).toBe('ok')
    expect(opened).toHaveLength(2)
    expect(opened[0]).not.toBe(opened[1])
    expect(readFileSync(opened[0], 'utf8')).toBe('1234')
    expect(opened[0].startsWith(root)).toBe(true)
    if (process.platform !== 'win32') {
      expect(statSync(root).mode & 0o777).toBe(0o700)
      expect(statSync(join(opened[0], '..')).mode & 0o777).toBe(0o700)
      expect(statSync(opened[0]).mode & 0o777).toBe(0o600)
    }
  })

  it('takes the bytes as IPC gives them', async () => {
    const { opened, files } = setup()
    expect(await files.open('db1', 'a.txt', new TextEncoder().encode('view'))).toBe('ok')
    expect(readFileSync(opened[0], 'utf8')).toBe('view')
    expect(await files.open('', 'a.txt', utf8('x'))).toBe('failed')
  })

  it('refuses programs without writing anything', async () => {
    const { root, opened, files } = setup()
    expect(await files.open('db1', 'setup.exe', utf8('MZ'))).toBe('refused')
    expect(opened).toEqual([])
    expect(existsSync(root)).toBe(false)
  })

  it('says when the system could not open it', async () => {
    const base = mkdtempSync(join(tmpdir(), 'keestore-test-'))
    roots.push(base)
    const files = new OpenedFiles(join(base, 'open'), async () => 'No application knows this file')
    expect(await files.open('db1', 'a.xyz', utf8('x'))).toBe('failed')
  })

  it('deletes the files of a database when it is locked or closed, and only those', async () => {
    const { opened, files } = setup()
    await files.open('db1', 'a.txt', utf8('a'))
    await files.open('db2', 'b.txt', utf8('b'))
    await files.forget('db1')
    expect(existsSync(opened[0])).toBe(false)
    expect(existsSync(opened[1])).toBe(true)
    expect(files.held('db1')).toEqual([])
  })

  it('deletes everything at quit, and what a crash left at the next start', async () => {
    const { root, files } = setup()
    await files.open('db1', 'a.txt', utf8('a'))
    files.forgetAll()
    expect(existsSync(root)).toBe(false)
    mkdirSync(join(root, 'left'), { recursive: true })
    writeFileSync(join(root, 'left', 'old.txt'), 'old')
    new OpenedFiles(root, async () => '').cleanLeftovers()
    expect(existsSync(root)).toBe(false)
  })

  it('asks before opening by default', () => {
    expect(defaultSettings.confirmOpenFile).toBe(true)
  })
})
