import { deflateSync } from 'node:zlib'

function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type, bytes) {
  const name = Buffer.from(type),
    output = Buffer.alloc(bytes.length + 12)
  output.writeUInt32BE(bytes.length)
  name.copy(output, 4)
  bytes.copy(output, 8)
  output.writeUInt32BE(crc32(Buffer.concat([name, bytes])), output.length - 4)
  return output
}
export function grayPng(pixels, width = 160, height = 90) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 640 ||
    height > 360 ||
    pixels.length !== width * height
  )
    throw new Error('Invalid synthetic PNG bounds.')
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  const scanlines = Buffer.alloc((width + 1) * height)
  for (let y = 0; y < height; y++)
    Buffer.from(pixels.subarray(y * width, (y + 1) * width)).copy(scanlines, y * (width + 1) + 1)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
export const DEMO_ZONE = Object.freeze({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 })
export function prototypePatterns(kind = 'zone_change', count = 8) {
  if (
    !['zone_change', 'quiet', 'global_change', 'outside_zone'].includes(kind) ||
    !Number.isSafeInteger(count) ||
    count < 3 ||
    count > 30
  )
    throw new Error('Invalid synthetic scenario.')
  const result = []
  for (let index = 0; index < count; index++) {
    const pixels = Buffer.alloc(160 * 90, kind === 'global_change' ? (index % 2 ? 210 : 20) : 20)
    if (kind === 'zone_change' && index >= 2 && index < count - 1) {
      const left = index % 2 ? 88 : 24
      for (let y = 20; y < 60; y++) pixels.fill(220, y * 160 + left, y * 160 + left + 40)
    }
    if (kind === 'outside_zone' && index % 2)
      for (let y = 0; y < 8; y++) pixels.fill(220, y * 160, y * 160 + 160)
    result.push(grayPng(pixels))
  }
  return result
}
