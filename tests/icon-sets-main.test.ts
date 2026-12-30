import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installIconSet, listIconSets, removeIconSet } from '../src/main/iconSets'
import type { IconSet } from '../src/shared/iconSets'

const buf = (b: Uint8Array | string): ArrayBuffer => new Uint8Array(Buffer.from(b as string)).buffer
/** The start of a PNG of 64 × 64 pixels: all that is looked at. */
const PNG = buf(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 0, 64, 0, 0, 0, 64, 8, 6, 0, 0, 0, 1, 2, 3, 4])]))

describe('the installed sets', () => {
  let dir = ''
  beforeEach(async () => {
    dir = join(await mkdtemp(join(tmpdir(), 'keestore-sets-')), 'icon-sets')
  })
  afterEach(() => rm(join(dir, '..'), { recursive: true, force: true }))
  const id = (n: number): string => Buffer.from([n, ...Array(15).fill(7)]).toString('base64')
  const set = (more: Partial<IconSet> = {}): IconSet => ({ id: 'home', name: 'Home', version: '1', author: '', licence: '', icons: [{ id: id(1), name: 'Lamp', data: PNG }], ...more })

  it('installs, replaces and removes', async () => {
    expect(await listIconSets(dir)).toEqual([])
    await installIconSet(dir, set())
    await installIconSet(dir, set({ id: 'zip:a b/../c', name: 'Another' }))
    expect(await listIconSets(dir)).toEqual([set({ id: 'zip:a b/../c', name: 'Another' }), set()])
    await installIconSet(dir, set({ version: '2' }))
    expect((await listIconSets(dir)).map((s) => s.version)).toEqual(['1', '2'])
    expect((await readdir(dir)).every((n) => /^[0-9a-f]{32}\.json$/.test(n))).toBe(true)
    await removeIconSet(dir, 'zip:a b/../c')
    await removeIconSet(dir, 'unknown')
    await removeIconSet(dir, 5)
    expect(await listIconSets(dir)).toEqual([set({ version: '2' })])
  })

  it('refuses what isn’t a set, and leaves out damaged files', async () => {
    const big = PNG.slice(0)
    new DataView(big).setUint32(16, 65)
    const icon = (more: object): unknown => ({ ...set(), icons: [{ ...set().icons[0], ...more }] })
    for (const bad of [null, {}, set({ id: '../x' }), set({ name: '' }), set({ icons: [] }), icon({ data: buf('<svg/>') }), icon({ data: big }), icon({ id: 'AAAA' }), set({ icons: [...set().icons, ...set().icons] })])
      await expect(installIconSet(dir, bad)).rejects.toThrow('isn’t an icon set')
    await installIconSet(dir, set())
    await writeFile(join(dir, `${'0'.repeat(32)}.json`), '{')
    await writeFile(join(dir, `${'1'.repeat(32)}.json`), JSON.stringify(set()))
    expect(await listIconSets(dir)).toEqual([set()])
  })
})
