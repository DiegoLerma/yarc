import { inflateRawSync } from 'node:zlib'

const END_OF_DIRECTORY = Buffer.from([0x50, 0x4b, 0x05, 0x06])
const DIRECTORY_ENTRY = 0x02014b50
const LOCAL_ENTRY = 0x04034b50
const STORED = 0
const DEFLATED = 8
const MOST_FILES = 100

// Enough for a small folder of text: stored or deflated entries, found through the central directory.
export function textFilesInZip(zip: Buffer, mostBytes: number): Map<string, string> {
  const files = new Map<string, string>()
  const end = zip.lastIndexOf(END_OF_DIRECTORY)
  if (end < 0 || end + 22 > zip.length) return files
  let at = zip.readUInt32LE(end + 16)
  let total = 0
  for (let index = 0; index < Math.min(zip.readUInt16LE(end + 10), MOST_FILES) && at + 46 <= zip.length; index++) {
    if (zip.readUInt32LE(at) !== DIRECTORY_ENTRY) break
    const method = zip.readUInt16LE(at + 10)
    const packed = zip.readUInt32LE(at + 20)
    const size = zip.readUInt32LE(at + 24)
    const nameLength = zip.readUInt16LE(at + 28)
    const local = zip.readUInt32LE(at + 42)
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength)
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
    total += size
    if (name.endsWith('/') || total > mostBytes || (method !== STORED && method !== DEFLATED) || (method === STORED && packed !== size) || local + 30 > zip.length || zip.readUInt32LE(local) !== LOCAL_ENTRY) continue
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    const data = zip.subarray(start, start + packed)
    try {
      files.set(name, (method === STORED ? data : inflateRawSync(data, { maxOutputLength: Math.max(size, 1) })).toString('utf8'))
    } catch {
      continue
    }
  }
  return files
}
