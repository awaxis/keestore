import jsQR from 'jsqr'

/**
 * The text of the QR code in an image (CR-056), or null when none is found. Only throws when the
 * image itself can't be read. The image stays in memory, in this window, and is dropped at the end.
 *
 * A small copy is tried first, since QR codes in screenshots are usually large enough; then the image
 * up to 4096 pixels on its longest side, for a small code in a large screenshot.
 */
export async function readQrImage(image: Blob): Promise<string | null> {
  const bitmap = await createImageBitmap(image)
  try {
    const longest = Math.max(bitmap.width, bitmap.height)
    for (const side of longest > 1600 ? [1600, 4096] : [longest]) {
      const scale = Math.min(1, side / longest)
      const w = Math.max(1, Math.round(bitmap.width * scale))
      const h = Math.max(1, Math.round(bitmap.height * scale))
      const canvas = new OffscreenCanvas(w, h)
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return null
      // Transparent pixels would read as black: put the image on white.
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, w, h)
      ctx.drawImage(bitmap, 0, 0, w, h)
      const found = jsQR(ctx.getImageData(0, 0, w, h).data, w, h)
      if (found?.data) return found.data
      if (scale === 1) break
    }
    return null
  } finally {
    bitmap.close()
  }
}

/** The first image among pasted or dropped files, if any. */
export function imageIn(data: DataTransfer | null): File | null {
  for (const file of Array.from(data?.files ?? [])) if (file.type.startsWith('image/')) return file
  return null
}
