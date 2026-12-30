import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { readIconSet } from '../src/renderer/src/iconSetFile'
import { checkIconSet, ICON_SET_LIMITS, isIconId, type IconSet } from '../src/shared/iconSets'
import { suggestedIconImages } from '../src/renderer/src/kdbx/suggestedIconImages'

const buf = (b: Uint8Array | string): ArrayBuffer => new Uint8Array(Buffer.from(b as string)).buffer
const PNG = new Uint8Array(Buffer.from(suggestedIconImages.cloud, 'base64')).buffer

/** A ZIP file; `says`: the unpacked size it claims. */
function zip(files: Record<string, string>, says?: number): ArrayBuffer {
  const local: Buffer[] = []
  const central: Buffer[] = []
  let at = 0
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name)
    const packed = deflateRawSync(text)
    const l = Buffer.alloc(30)
    l.writeUInt32LE(0x04034b50, 0)
    l.writeUInt16LE(8, 8)
    l.writeUInt16LE(n.length, 26)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0)
    c.writeUInt16LE(8, 10)
    c.writeUInt32LE(packed.length, 20)
    c.writeUInt32LE(says ?? Buffer.byteLength(text), 24)
    c.writeUInt16LE(n.length, 28)
    c.writeUInt32LE(at, 42)
    local.push(l, n, packed)
    central.push(c, n)
    at += 30 + n.length + packed.length
  }
  const dir = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(at, 16)
  return buf(Buffer.concat([...local, dir, end]))
}

/** Stands for the drawing: anything starting with "img" is an image. */
const draw = async (image: ArrayBuffer): Promise<ArrayBuffer> => {
  if (!Buffer.from(image).toString().startsWith('img')) throw new Error('not an image')
  return PNG
}
const read = (files: Record<string, string>, name = 'My-icons.zip'): Promise<IconSet> => readIconSet(name, zip(files), draw)
const json = (more: object = {}): string =>
  JSON.stringify({ id: 'org.example.home', name: 'Smart home', version: '1.0', author: 'Someone', licence: 'CC0', icons: [{ id: 'lamp', name: 'Lamp', file: 'img/lamp.svg' }, { id: 'tv', file: 'img/big-tv.png' }], ...more })
const images = { 'img/lamp.svg': 'img1', 'img/big-tv.png': 'img2' }

describe('reading the file of an icon set', () => {
  it('reads a described set, at the top or in a folder', async () => {
    const set = await read({ 'icon-set.json': json(), ...images })
    expect(set).toMatchObject({ id: 'org.example.home', name: 'Smart home', version: '1.0', author: 'Someone', licence: 'CC0' })
    expect(set.icons.map((i) => i.name)).toEqual(['Lamp', 'Big tv'])
    expect(checkIconSet(set)).toEqual(set)
    const nested = await read({ 'home/icon-set.json': json(), 'home/img/lamp.svg': 'img1', 'home/img/big-tv.png': 'img2', '__MACOSX/home/._icon-set.json': 'x' })
    expect(nested).toEqual(set)
  })

  it('gives an icon the same ID in every version of its set, and another in another set', async () => {
    const ids = async (more: object, lamp = 'img1'): Promise<string[]> => (await read({ 'icon-set.json': json(more), ...images, 'img/lamp.svg': lamp })).icons.map((i) => i.id)
    const first = await ids({})
    expect(first.every(isIconId)).toBe(true)
    expect(await ids({ version: '2.0', name: 'Home' }, 'img changed')).toEqual(first)
    expect((await ids({ id: 'org.example.other' })).some((id) => first.includes(id))).toBe(false)
  })

  it('reads images alone, named after their files', async () => {
    const files = { 'a/credit-card.png': 'img1', 'b_c.SVG': 'img2', 'again.png': 'img1', 'readme.txt': 'hello', '.hidden.png': 'x', '__MACOSX/a/._credit-card.png': 'x' }
    const set = await read(files)
    expect(set).toMatchObject({ id: 'zip:my-icons', name: 'My icons', author: '', licence: '' })
    expect(set.icons.map((i) => i.name)).toEqual(['B c', 'Credit card'])
    expect(checkIconSet(set)).toEqual(set)
    expect((await read(files, 'other.zip')).icons.map((i) => i.id)).toEqual(set.icons.map((i) => i.id))
  })

  it('refuses too many icons, giving the limit', async () => {
    const many = (n: number): Record<string, string> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${i}.png`, `img${i}`]))
    expect((await read(many(64))).icons).toHaveLength(64)
    await expect(read(many(65))).rejects.toThrow('65 icons. A set can have 64')
    await expect(read({ 'icon-set.json': json({ icons: Array.from({ length: 65 }, (_, i) => ({ id: `${i}`, file: 'x' })) }) })).rejects.toThrow('64')
  })

  it('refuses what is damaged, missing or not an image', async () => {
    await expect(readIconSet('x.zip', buf('hello'), draw)).rejects.toThrow('isn’t an icon set')
    await expect(read({ 'readme.txt': 'x' })).rejects.toThrow('no image')
    await expect(read({ 'a.png': 'nope' })).rejects.toThrow('a.png')
    for (const bad of ['{', 'null', '[]', json({ id: '../x' }), json({ id: 'zip:x' }), json({ name: ' ' }), json({ icons: [] }), json({ icons: [null] }), json({ icons: [{ id: 'a', file: 'x' }, { id: 'a', file: 'y' }] })])
      await expect(read({ 'icon-set.json': bad, ...images }), bad).rejects.toThrow('isn’t an icon set')
    // A path outside the file is only a name it doesn't hold.
    await expect(read({ 'icon-set.json': json({ icons: [{ id: 'a', file: '../../etc/passwd' }] }), ...images })).rejects.toThrow('missing')
    await expect(readIconSet('x.zip', zip({ 'a.png': 'img' }, ICON_SET_LIMITS.unpacked + 1), draw)).rejects.toThrow('isn’t an icon set')
  })

  it('keeps names on one short line', async () => {
    const set = await read({ 'icon-set.json': json({ name: 'A\n\u202eB' + 'x'.repeat(200), author: 5 }), ...images })
    expect(set.name).toMatch(/^A Bx+$/)
    expect(set.name).toHaveLength(100)
    expect(set.author).toBe('')
  })
})
