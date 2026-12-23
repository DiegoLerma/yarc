/** Read at most the first MiB before asking Chromium to allocate the decoded pixels. */
export function fitsPhotoBudget(data: DataView): boolean {
  const fits = (width: number, height: number) => width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= 32_000_000
  const tag = (offset: number) => String.fromCharCode(...new Uint8Array(data.buffer, data.byteOffset + offset, 4))
  const size = data.byteLength
  if (size >= 24 && data.getUint32(0) === 0x89504e47 && tag(12) === 'IHDR') {
    return fits(data.getUint32(16), data.getUint32(20))
  }
  if (size >= 30 && tag(0) === 'RIFF' && tag(8) === 'WEBP') {
    switch (tag(12)) {
      case 'VP8 ':
        return fits(data.getUint16(26, true) & 0x3fff, data.getUint16(28, true) & 0x3fff)
      case 'VP8L': {
        const bits = data.getUint32(21, true)
        return fits(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff))
      }
      case 'VP8X':
        return fits(1 + (data.getUint32(24, true) & 0xffffff), 1 + (data.getUint32(26, true) >>> 8))
    }
  }
  if (size < 2 || data.getUint16(0) !== 0xffd8) return false
  // JPEG may have any number of metadata segments before its first frame.
  let offset = 2
  while (offset + 9 <= size && data.getUint8(offset) === 0xff) {
    const marker = data.getUint8(++offset)
    if (marker === 0xff) continue
    const length = data.getUint16(++offset)
    if (length < 2 || marker === 0xda || marker === 0xd9) break
    if (marker >= 0xc0 && marker <= 0xc3) {
      return length >= 7 && fits(data.getUint16(offset + 5), data.getUint16(offset + 3))
    }
    offset += length
  }
  return false
}
