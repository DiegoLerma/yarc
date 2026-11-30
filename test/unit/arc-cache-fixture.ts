// Synthetic: nothing here comes from a real Arc cache.
import { crc32c } from '../../src/main/importers/arc-boosts.ts'

export const EMPTY = Buffer.alloc(0)
export const LOG_BLOCK = 32768
export const TABLE_NAME = 0x85
export const PATH_SEGMENT = 0xbe
export const KEY_END = Buffer.from([0x80])

export interface Row {
  key: Buffer
  value: Buffer
}

export function varint(value: number | bigint): Buffer {
  const bytes: number[] = []
  let rest = BigInt.asUintN(64, BigInt(value))
  for (; rest >= 0x80n; rest >>= 7n) bytes.push(Number(rest & 0x7fn) | 0x80)
  return Buffer.from([...bytes, Number(rest)])
}

export function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(value)
  return bytes
}

export function maskedCrc(bytes: Buffer): number {
  const crc = crc32c(bytes)
  return (((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0
}

export function keyText(label: number, text: string): Buffer {
  return Buffer.concat([Buffer.from([label]), Buffer.from(text.replaceAll('\0', '\0\xff'), 'latin1'), Buffer.from([0, 1])])
}

export function documentKey(...path: string[]): Buffer {
  return Buffer.concat([keyText(TABLE_NAME, 'remote_document'), ...path.map((segment) => keyText(PATH_SEGMENT, segment)), KEY_END])
}

export function boostKey(id: string): Buffer {
  return documentKey('boosts', id)
}

export function protoField(number: number, wireType: number, payload: Buffer): Buffer {
  return Buffer.concat([varint((number << 3) | wireType), payload])
}

export function nested(number: number, payload: Buffer): Buffer {
  return protoField(number, 2, Buffer.concat([varint(payload.length), payload]))
}

export function firestoreValue(plain: unknown): Buffer {
  if (plain === null) return protoField(11, 0, varint(0))
  if (typeof plain === 'string') return nested(17, Buffer.from(plain))
  if (typeof plain === 'boolean') return protoField(1, 0, varint(plain ? 1 : 0))
  if (typeof plain === 'number' && Number.isInteger(plain)) return protoField(2, 0, varint(plain))
  if (typeof plain === 'number') {
    const double = Buffer.alloc(8)
    double.writeDoubleLE(plain)
    return protoField(3, 1, double)
  }
  if (Array.isArray(plain)) return nested(9, Buffer.concat(plain.map((item) => nested(1, firestoreValue(item)))))
  return nested(6, mapEntries(1, plain as object))
}

export function mapEntries(number: number, fields: object): Buffer {
  return Buffer.concat(Object.entries(fields).map(([name, plain]) => nested(number, Buffer.concat([nested(1, Buffer.from(name)), nested(2, firestoreValue(plain))]))))
}

export function nameAndTime(timeField: number): Buffer[] {
  const name = nested(1, Buffer.from('projects/example/databases/(default)/documents/boosts/any'))
  return [name, nested(timeField, Buffer.concat([protoField(1, 0, varint(1767323045)), protoField(2, 0, varint(5000))]))]
}

export function document(fields: object): Buffer {
  const [name, updateTime] = nameAndTime(4)
  return Buffer.concat([nested(2, Buffer.concat([name, mapEntries(2, fields), updateTime])), protoField(4, 0, varint(1))])
}

export function noDocument(): Buffer {
  return nested(1, Buffer.concat(nameAndTime(2)))
}

export function internalKey(sequence: number, key: Buffer, type: number): Buffer {
  const trailer = Buffer.alloc(8)
  trailer.writeBigUInt64LE((BigInt(sequence) << 8n) | BigInt(type))
  return Buffer.concat([key, trailer])
}

export function put(sequence: number, key: Buffer, value: Buffer): Row {
  return { key: internalKey(sequence, key, 1), value }
}

export function tombstone(sequence: number, key: Buffer): Row {
  return { key: internalKey(sequence, key, 0), value: EMPTY }
}

export function sharedLength(left: Buffer, right: Buffer): number {
  let length = 0
  while (length < left.length && length < right.length && left[length] === right[length]) length++
  return length
}

// LevelDB stores each key as what it adds to the one before, a full key every `RESTART_EVERY` rows.
export function block(rows: Row[]): Buffer {
  const RESTART_EVERY = 4
  const restarts = [0]
  let written = EMPTY
  rows.forEach((row, index) => {
    const restart = index % RESTART_EVERY === 0
    if (restart && index > 0) restarts.push(written.length)
    const shared = restart ? 0 : sharedLength(rows[index - 1].key, row.key)
    written = Buffer.concat([written, varint(shared), varint(row.key.length - shared), varint(row.value.length), row.key.subarray(shared), row.value])
  })
  return Buffer.concat([written, ...restarts.map(uint32), uint32(restarts.length)])
}

export function snappyLiterals(plain: Buffer): Buffer {
  const TWO_LENGTH_BYTES = 61 << 2
  const parts = [varint(plain.length)]
  for (let start = 0; start < plain.length; start += 65536) {
    const literal = plain.subarray(start, start + 65536)
    const header = Buffer.from([TWO_LENGTH_BYTES, 0, 0])
    header.writeUInt16LE(literal.length - 1, 1)
    parts.push(header, literal)
  }
  return Buffer.concat(parts)
}

export function table(dataBlocks: Row[][], compressed = true): Buffer {
  let written = EMPTY
  const store = (plain: Buffer, compress: boolean): Buffer => {
    const body = Buffer.concat([compress ? snappyLiterals(plain) : plain, Buffer.from([compress ? 1 : 0])])
    const handle = Buffer.concat([varint(written.length), varint(body.length - 1)])
    written = Buffer.concat([written, body, uint32(maskedCrc(body))])
    return handle
  }
  const index = dataBlocks.map((rows) => ({ key: rows[rows.length - 1].key, value: store(block(rows), compressed) }))
  const footer = Buffer.alloc(48)
  Buffer.concat([store(block([]), false), store(block(index), false)]).copy(footer)
  footer.writeBigUInt64LE(0xdb4775248b80fb57n, 40)
  return Buffer.concat([written, footer])
}

export function batch(firstSequence: number, writes: { key: Buffer; value?: Buffer }[]): Buffer {
  const header = Buffer.alloc(12)
  header.writeBigUInt64LE(BigInt(firstSequence))
  header.writeUInt32LE(writes.length, 8)
  const written = writes.map(({ key, value }) => {
    const keyed = Buffer.concat([Buffer.from([value ? 1 : 0]), varint(key.length), key])
    return value ? Buffer.concat([keyed, varint(value.length), value]) : keyed
  })
  return Buffer.concat([header, ...written])
}

export function fragmentKind(begins: boolean, ends: boolean): number {
  if (begins && ends) return 1
  if (begins) return 2
  return ends ? 4 : 3
}

export function log(batches: Buffer[]): Buffer {
  const HEADER = 7
  let written = EMPTY
  for (const whole of batches) {
    let rest = whole
    for (let begins = true; begins || rest.length; begins = false) {
      const leftInBlock = LOG_BLOCK - (written.length % LOG_BLOCK)
      if (leftInBlock < HEADER) written = Buffer.concat([written, Buffer.alloc(leftInBlock)])
      const room = LOG_BLOCK - (written.length % LOG_BLOCK)
      const payload = rest.subarray(0, room - HEADER)
      rest = rest.subarray(payload.length)
      const kindAndPayload = Buffer.concat([Buffer.from([fragmentKind(begins, rest.length === 0)]), payload])
      const length = Buffer.alloc(2)
      length.writeUInt16LE(payload.length)
      written = Buffer.concat([written, uint32(maskedCrc(kindAndPayload)), length, kindAndPayload])
    }
  }
  return written
}
