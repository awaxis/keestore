/**
 * Draws the suggested custom icons (CR-091) from Font Awesome: a white symbol on a coloured tile, 64 px.
 * Run it with Electron after changing the list, then commit the file it writes:
 *   npx electron scripts/suggested-icons.mjs
 * An icon's key never changes: it leads to the fixed ID in src/renderer/src/kdbx/suggestedIcons.ts.
 */
import { app, BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { crc32, deflateSync } from 'node:zlib'

const fa = createRequire(import.meta.url)('@fortawesome/free-solid-svg-icons')
const color = { business: '#8250c8', it: '#0a7ea4', security: '#c0392b', tags: '#a86a00', money: '#23853f', everyday: '#c2417c' }
const icons = [
  ['customer', 'faUserTie', color.business],
  ['work', 'faBriefcase', color.business],
  ['users', 'faUsers', color.business],
  ['company', 'faBuilding', color.business],
  ['contract', 'faFileContract', color.business],
  ['network', 'faNetworkWired', color.it],
  ['cloud', 'faCloud', color.it],
  ['database', 'faDatabase', color.it],
  ['ai', 'faRobot', color.it],
  ['code', 'faCode', color.it],
  ['git', 'faCodeBranch', color.it],
  ['container', 'faCubes', color.it],
  ['security', 'faShieldHalved', color.security],
  ['passkey', 'faFingerprint', color.security],
  ['tag', 'faTag', color.tags],
  ['tags', 'faTags', color.tags],
  ['card', 'faCreditCard', color.money],
  ['invoice', 'faFileInvoiceDollar', color.money],
  ['shopping', 'faCartShopping', color.money],
  ['passport', 'faPassport', color.everyday],
  ['health', 'faHeartPulse', color.everyday],
  ['car', 'faCar', color.everyday],
  ['travel', 'faPlane', color.everyday],
  ['games', 'faGamepad', color.everyday]
].map(([key, name, tile]) => {
  const [w, h, , , d] = fa[name].icon
  return { key, w, h, d: [d].flat().join(' '), tile }
})

/** Runs in the page: the pixels (red, green, blue, alpha) of each icon. */
function draw(list) {
  return list.map((i) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const x = canvas.getContext('2d')
    x.fillStyle = i.tile
    x.beginPath()
    x.roundRect(1, 1, 62, 62, 14)
    x.fill()
    const s = 38 / Math.max(i.w, i.h)
    x.fillStyle = '#fff'
    x.translate((64 - i.w * s) / 2, (64 - i.h * s) / 2)
    x.scale(s, s)
    x.fill(new Path2D(i.d))
    return [i.key, i.tile, [...x.getImageData(0, 0, 64, 64).data]]
  })
}

/**
 * A PNG with a palette, less than half the size of the canvas's own, since a database holds all of them: each pixel is
 * a mix of the tile and white, in 32 steps, or the tile's edge, in 16 steps of transparency.
 */
function png(tile, pixels) {
  const base = [1, 3, 5].map((i) => parseInt(tile.slice(i, i + 2), 16))
  const palette = new Map()
  const rows = Buffer.alloc(64 * 65)
  for (let n = 0; n < 64 * 64; n++) {
    const alpha = Math.round((pixels[n * 4 + 3] / 255) * 16)
    const white = alpha < 16 ? 0 : Math.round(((pixels[n * 4] - base[0]) / (255 - base[0])) * 32)
    const key = `${alpha}:${white}`
    if (!palette.has(key)) palette.set(key, [...base.map((c) => Math.round(c + ((255 - c) * white) / 32)), Math.round((alpha / 16) * 255)])
    rows[Math.floor(n / 64) * 65 + 1 + (n % 64)] = [...palette.keys()].indexOf(key)
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const colors = [...palette.values()]
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    // 64 × 64, 8 bits, palette.
    chunk('IHDR', Buffer.from([0, 0, 0, 64, 0, 0, 0, 64, 8, 3, 0, 0, 0])),
    chunk('PLTE', Buffer.from(colors.flatMap((c) => c.slice(0, 3)))),
    chunk('tRNS', Buffer.from(colors.map((c) => c[3]))),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]).toString('base64')
}

app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false })
  await w.loadURL('about:blank')
  const made = await w.webContents.executeJavaScript(`(${draw})(${JSON.stringify(icons)})`)
  const lines = made.map(([key, tile, pixels]) => `  ${key}: '${png(tile, pixels)}'`).join(',\n')
  writeFileSync(
    new URL('../src/renderer/src/kdbx/suggestedIconImages.ts', import.meta.url),
    `/** The suggested custom icons' images (CR-091): PNG, base64. Written by scripts/suggested-icons.mjs; not edited by hand. */\nexport const suggestedIconImages = {\n${lines}\n}\n`
  )
  app.quit()
})
