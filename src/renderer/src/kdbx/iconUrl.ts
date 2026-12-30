/** Custom icon bytes as data: URLs (no page needed, so the vault engine can make them too). */
const dataUrls = new WeakMap<ArrayBuffer, string>()

export function imageType(b: Uint8Array): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg'
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif'
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp'
  if (b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01) return 'image/x-icon'
  if (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  if (/^\s*<(\?xml|svg|!--|!doctype svg)/i.test(new TextDecoder().decode(b.subarray(0, 100)))) return 'image/svg+xml'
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
