import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isObj, str, type Obj } from './loose-json.ts'

export interface ArcBoost {
  id: string
  hostPattern: string
  title: string
  author: string
  type: string
  isActive: boolean
  createdDate?: string
  lastModified?: string
  featuresUsed: string[]
  forkedFromBoostID?: string
  forkedFromSnapshotID?: string
  data: unknown
}

export interface Entry {
  key: Buffer
  sequence: number
  live: boolean
  value: Buffer
}

const EMPTY = Buffer.alloc(0)

function attempt<Result>(read: () => Result): Result | undefined {
  try {
    return read()
  } catch {
    return undefined
  }
}

class Reader {
  bytes: Buffer
  offset = 0

  constructor(bytes: Buffer) {
    this.bytes = bytes
  }

  get left(): number {
    return this.bytes.length - this.offset
  }

  take(length: number): Buffer {
    if (length < 0 || length > this.left) throw new Error('Truncated')
    this.offset += length
    return this.bytes.subarray(this.offset - length, this.offset)
  }

  byte(): number {
    return this.take(1)[0]
  }

  littleEndian(length: number): number {
    return this.take(length).readUIntLE(0, length)
  }

  varint(): number {
    let value = 0n
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = this.byte()
      value |= BigInt(byte & 0x7f) << shift
      if (byte < 0x80) return Number(BigInt.asIntN(64, value))
    }
    throw new Error('Corrupt varint')
  }
}

const CRC32C_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0x82f63b78 : crc >>> 1
  return crc
})

export function crc32c(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC32C_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return ~crc >>> 0
}

// LevelDB stores each checksum rotated 15 bits and offset.
function maskedCrc(bytes: Buffer): number {
  const crc = crc32c(bytes)
  return (((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0
}

const SNAPPY_MAX = 64 * 1024 * 1024

export function snappyDecompress(compressed: Buffer): Buffer {
  const reader = new Reader(compressed)
  const size = reader.varint()
  if (size < 0 || size > SNAPPY_MAX) throw new Error('Corrupt snappy data')
  const output = Buffer.alloc(size)
  let written = 0
  while (reader.left) {
    const tag = reader.byte()
    const kind = tag & 3
    if (kind === 0) {
      const lengthCode = tag >> 2
      const length = (lengthCode < 60 ? lengthCode : reader.littleEndian(lengthCode - 59)) + 1
      if (written + length > size) throw new Error('Corrupt snappy data')
      reader.take(length).copy(output, written)
      written += length
      continue
    }
    const length = kind === 1 ? ((tag >> 2) & 7) + 4 : (tag >> 2) + 1
    const offset = kind === 1 ? ((tag >> 5) << 8) | reader.byte() : reader.littleEndian(kind === 2 ? 2 : 4)
    if (offset === 0 || offset > written || written + length > size) throw new Error('Corrupt snappy data')
    // Byte by byte: a copy may overlap what it writes.
    for (const end = written + length; written < end; written++) output[written] = output[written - offset]
  }
  if (written !== size) throw new Error('Corrupt snappy data')
  return output
}

const TABLE_MAGIC = 0xdb4775248b80fb57n
const FOOTER_LENGTH = 48
const SNAPPY = 1

interface BlockHandle {
  offset: number
  size: number
}

const blockHandle = (reader: Reader): BlockHandle => ({ offset: reader.varint(), size: reader.varint() })

function blockAt(file: Buffer, { offset, size }: BlockHandle): Buffer {
  // After each block: its compression byte, then a checksum of the block and that byte.
  const stored = new Reader(file.subarray(offset)).take(size + 5)
  if (maskedCrc(stored.subarray(0, size + 1)) !== stored.readUInt32LE(size + 1)) throw new Error('Bad checksum')
  const block = stored.subarray(0, size)
  return stored[size] === SNAPPY ? snappyDecompress(block) : block
}

function blockEntries(block: Buffer): { key: Buffer; value: Buffer }[] {
  const restarts = block.readUInt32LE(block.length - 4)
  const reader = new Reader(block.subarray(0, block.length - 4 - 4 * restarts))
  const entries: { key: Buffer; value: Buffer }[] = []
  let key = EMPTY
  while (reader.left) {
    const shared = reader.varint()
    const unshared = reader.varint()
    const valueLength = reader.varint()
    key = Buffer.concat([key.subarray(0, shared), reader.take(unshared)])
    entries.push({ key, value: reader.take(valueLength) })
  }
  return entries
}

function tableEntry({ key, value }: { key: Buffer; value: Buffer }): Entry {
  // A table's key ends with 8 bytes: (sequence << 8) | type, where type 1 is a value and 0 a deletion.
  const trailer = key.readBigUInt64LE(key.length - 8)
  return { key: key.subarray(0, -8), sequence: Number(trailer >> 8n), live: (trailer & 0xffn) === 1n, value }
}

export function readTable(file: Buffer): Entry[] {
  if (file.length < FOOTER_LENGTH || file.readBigUInt64LE(file.length - 8) !== TABLE_MAGIC) return []
  const dataBlocks = attempt(() => {
    const footer = new Reader(file.subarray(file.length - FOOTER_LENGTH))
    const handles = { metaindex: blockHandle(footer), index: blockHandle(footer) }
    return blockEntries(blockAt(file, handles.index))
  })
  return (dataBlocks ?? []).flatMap(
    ({ value }) => attempt(() => blockEntries(blockAt(file, blockHandle(new Reader(value)))).map(tableEntry)) ?? []
  )
}

function batchEntries(batch: Buffer): Entry[] {
  const reader = new Reader(batch)
  const header = reader.take(12)
  const firstSequence = Number(header.readBigUInt64LE(0))
  return Array.from({ length: header.readUInt32LE(8) }, (_, index) => {
    const live = reader.byte() === 1
    const key = reader.take(reader.varint())
    return { key, sequence: firstSequence + index, live, value: live ? reader.take(reader.varint()) : EMPTY }
  })
}

const LOG_BLOCK_LENGTH = 32768
const LOG_HEADER_LENGTH = 7
const FULL = 1
const FIRST = 2
const LAST = 4

export function readLog(file: Buffer): Entry[] {
  const entries: Entry[] = []
  let fragments: Buffer[] = []
  for (let start = 0; start < file.length; start += LOG_BLOCK_LENGTH) {
    const block = new Reader(file.subarray(start, start + LOG_BLOCK_LENGTH))
    try {
      while (block.left >= LOG_HEADER_LENGTH) {
        const header = block.take(LOG_HEADER_LENGTH)
        const kind = header[6]
        const payload = block.take(header.readUInt16LE(4))
        const kindAndPayload = block.bytes.subarray(block.offset - payload.length - 1, block.offset)
        if (maskedCrc(kindAndPayload) !== header.readUInt32LE(0)) throw new Error('Bad checksum')
        if (kind === FULL || kind === FIRST) fragments = [payload]
        else if (fragments.length) fragments.push(payload)
        if ((kind === FULL || kind === LAST) && fragments.length) {
          const batch = Buffer.concat(fragments)
          fragments = []
          entries.push(...batchEntries(batch))
        }
      }
    } catch {
      fragments = []
    }
  }
  return entries
}

const VARINT = 0
const LENGTH_DELIMITED = 2
const FIXED_LENGTHS: Record<number, number | undefined> = { 1: 8, 5: 4 }

interface ProtoField {
  number: number
  scalar: number
  bytes: Buffer
}

function protoFields(message: Buffer): ProtoField[] {
  const reader = new Reader(message)
  const fields: ProtoField[] = []
  while (reader.left) {
    const tag = reader.varint()
    const wireType = tag & 7
    const fixedLength = FIXED_LENGTHS[wireType]
    if (wireType !== VARINT && wireType !== LENGTH_DELIMITED && !fixedLength) throw new Error('Unknown wire type')
    const scalar = wireType === VARINT ? reader.varint() : 0
    const bytes = wireType === VARINT ? EMPTY : reader.take(fixedLength ?? reader.varint())
    fields.push({ number: tag >>> 3, scalar, bytes })
  }
  return fields
}

const numbered = (message: Buffer, number: number): ProtoField[] => protoFields(message).filter((field) => field.number === number)

function protoMap(message: Buffer, entriesField: number): Obj {
  return Object.fromEntries(
    numbered(message, entriesField).map((entry) => {
      const [key] = numbered(entry.bytes, 1)
      const [value] = numbered(entry.bytes, 2)
      return [key?.bytes.toString('utf8') ?? '', firestoreValue(value?.bytes ?? EMPTY)]
    })
  )
}

function firestoreValue(message: Buffer): unknown {
  const [field] = protoFields(message)
  switch (field?.number) {
    case 1:
      return field.scalar !== 0
    case 2:
      return field.scalar
    case 3:
      return field.bytes.readDoubleLE(0)
    case 5:
    case 17:
      return field.bytes.toString('utf8')
    case 6:
      return protoMap(field.bytes, 1)
    case 9:
      return numbered(field.bytes, 1).map((item) => firestoreValue(item.bytes))
    case 10: {
      const [seconds] = numbered(field.bytes, 1)
      const [nanos] = numbered(field.bytes, 2)
      return new Date((seconds?.scalar ?? 0) * 1000 + (nanos?.scalar ?? 0) / 1e6).toISOString()
    }
    default:
      return null
  }
}

function decodeDocument(maybeDocument: Buffer): Obj | undefined {
  const [document] = numbered(maybeDocument, 2)
  return document && protoMap(document.bytes, 2)
}

const REMOTE_DOCUMENT = Buffer.from('\x85remote_document\x00\x01', 'latin1')
const PATH_SEGMENT = 0xbe
const KEY_END = 0x80

// Firestore's key of a cached document: the table name, then each path segment after a 0xbe byte, then 0x80. Text ends with 0x00 0x01 and escapes 0x00 as 0x00 0xff, 0xff as 0xff 0x00.
function documentPath(key: Buffer): string[] | undefined {
  if (!key.subarray(0, REMOTE_DOCUMENT.length).equals(REMOTE_DOCUMENT) || key.at(-1) !== KEY_END) return undefined
  const reader = new Reader(key.subarray(REMOTE_DOCUMENT.length, -1))
  const segments: string[] = []
  while (reader.left) {
    if (reader.byte() !== PATH_SEGMENT) return undefined
    const segment: number[] = []
    for (;;) {
      const byte = reader.byte()
      const afterEscape = byte === 0x00 || byte === 0xff ? reader.byte() : undefined
      if (byte === 0x00 && afterEscape === 0x01) break
      segment.push(byte)
    }
    segments.push(Buffer.from(segment).toString('utf8'))
  }
  return segments
}

function boostId(key: Buffer): string | undefined {
  const path = attempt(() => documentPath(key))
  return path?.at(-2) === 'boosts' ? path.at(-1) : undefined
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

function toBoost(id: string, fields: Obj): ArcBoost {
  const stored = fields.data
  const data: unknown = typeof stored === 'string' ? attempt(() => JSON.parse(stored)) : stored
  return {
    id,
    hostPattern: text(fields.hostPattern),
    title: text(fields.title),
    author: text(fields.author),
    type: text(fields.type),
    isActive: fields.isActive === true || fields.isActive === 'true',
    createdDate: str(fields.createdDate),
    lastModified: str(fields.lastModified),
    featuresUsed: Array.isArray(fields.featuresUsed) ? fields.featuresUsed.filter((feature) => typeof feature === 'string') : [],
    forkedFromBoostID: str(fields.forkedFromBoostID),
    forkedFromSnapshotID: str(fields.forkedFromSnapshotID),
    data: isObj(data) ? data : {}
  }
}

export function arcBoostsDir(): string | undefined {
  return process.platform === 'darwin' ? join(homedir(), 'Library/Application Support/firestore/Arc/bcny-arc-server/main') : undefined
}

// A test run never reads Arc's real Boosts.
export const boostsDir = (): string | undefined => (process.env.YARC_TEST ? (process.env.YARC_ARC_BOOSTS ?? '') : undefined)

export async function readArcBoosts(dir = arcBoostsDir()): Promise<ArcBoost[]> {
  if (!dir) return []
  const names = await readdir(dir).catch(() => [])
  const newest = new Map<string, Entry>()
  for (const name of names.filter((candidate) => /\.(ldb|sst|log)$/.test(candidate))) {
    const file = await readFile(join(dir, name)).catch(() => EMPTY)
    const entries = attempt(() => (name.endsWith('.log') ? readLog(file) : readTable(file))) ?? []
    for (const entry of entries) {
      const id = boostId(entry.key)
      if (id !== undefined && entry.sequence >= (newest.get(id)?.sequence ?? 0)) newest.set(id, entry)
    }
  }
  return [...newest].flatMap(([id, entry]) => {
    const fields = entry.live ? attempt(() => decodeDocument(entry.value)) : undefined
    return fields ? [toBoost(id, fields)] : []
  })
}
