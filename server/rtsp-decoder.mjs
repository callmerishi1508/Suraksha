import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { inspectPng } from './capture-worker.mjs'

const SOI = Buffer.from([255, 216]),
  EOI = Buffer.from([255, 217])
export const MAX_LIVE_FRAME_BYTES = 524288
export function inspectJpeg(bytes) {
  if (
    bytes.length < 12 ||
    bytes.length > MAX_LIVE_FRAME_BYTES ||
    !bytes.subarray(0, 2).equals(SOI) ||
    !bytes.subarray(-2).equals(EOI)
  )
    return null
  let offset = 2
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 255) return null
    const marker = bytes[offset + 1],
      length = bytes.readUInt16BE(offset + 2)
    if (length < 2 || offset + length + 2 > bytes.length) return null
    if ([192, 193, 194].includes(marker)) {
      if (length < 8) return null
      const height = bytes.readUInt16BE(offset + 5),
        width = bytes.readUInt16BE(offset + 7)
      return width > 0 && height > 0 && width <= 640 && height <= 360 ? { width, height } : null
    }
    if (marker === 218) return null
    offset += length + 2
  }
  return null
}
export function decoderArguments(endpoint) {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-protocol_whitelist',
    'rtsp,tcp,rtp',
    '-rtsp_transport',
    'tcp',
    '-allowed_media_types',
    'video',
    '-timeout',
    '5000000',
    '-analyzeduration',
    '1000000',
    '-probesize',
    '1048576',
    '-i',
    endpoint,
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-dn',
    '-vf',
    'fps=3,scale=640:360:force_original_aspect_ratio=decrease',
    '-threads',
    '1',
    '-c:v',
    'mjpeg',
    '-q:v',
    '5',
    '-f',
    'image2pipe',
    'pipe:1',
  ]
}

export function samplingArguments(endpoint, fps = 1) {
  const args = decoderArguments(endpoint)
  const boundedFps = Number.isFinite(fps) ? Math.min(3, Math.max(1, fps)) : 1
  args[args.indexOf('-vf') + 1] =
    `fps=${boundedFps},scale=640:360:force_original_aspect_ratio=decrease`
  args[args.indexOf('-c:v') + 1] = 'png'
  args.splice(args.indexOf('-q:v'), 2)
  return args
}
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

// Actual decoding is isolated from HTTP in a bounded external process. Not an OS sandbox.
export class RtspDecoder extends EventEmitter {
  constructor({ executable, endpoint, args = decoderArguments(endpoint), format = 'jpeg' }) {
    super()
    if (!executable || !isAbsolute(executable))
      throw new Error('An absolute approved decoder path is required.')
    this.buffer = Buffer.alloc(0)
    this.closed = false
    this.format = format
    this.process = spawn(executable, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: Object.fromEntries(
        ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']
          .filter((key) => process.env[key])
          .map((key) => [key, process.env[key]]),
      ),
    })
    this.completion = new Promise((resolve) => {
      this.process.once('error', () => this.emit('failure', 'decoder_unavailable'))
      this.process.once('close', () => {
        this.closed = true
        this.buffer = Buffer.alloc(0)
        this.emit('closed')
        resolve()
      })
    })
    this.process.stdout.on('data', (chunk) => this.consume(chunk))
  }
  consume(chunk) {
    if (this.closed) return
    if (chunk.length + this.buffer.length > MAX_LIVE_FRAME_BYTES + 65536) {
      this.emit('failure', 'frame_limit')
      void this.stop()
      return
    }
    this.buffer = Buffer.concat([this.buffer, chunk])
    if (this.format === 'png') return this.consumePng()
    while (this.buffer.length) {
      const start = this.buffer.indexOf(SOI)
      if (start < 0) {
        this.buffer = this.buffer.subarray(-1)
        return
      }
      if (start > 0) this.buffer = this.buffer.subarray(start)
      const end = this.buffer.indexOf(EOI, 2)
      if (end < 0) return
      const bytes = Buffer.from(this.buffer.subarray(0, end + 2))
      this.buffer = this.buffer.subarray(end + 2)
      const dimensions = inspectJpeg(bytes)
      if (!dimensions) {
        this.emit('failure', 'invalid_frame')
        void this.stop()
        return
      }
      this.emit('frame', { bytes, ...dimensions })
    }
  }
  consumePng() {
    while (this.buffer.length >= 8) {
      if (!this.buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
        this.emit('failure', 'invalid_frame')
        void this.stop()
        return
      }
      let offset = 8,
        complete = false
      while (offset + 12 <= this.buffer.length) {
        const length = this.buffer.readUInt32BE(offset),
          end = offset + length + 12
        if (end > MAX_LIVE_FRAME_BYTES) {
          this.emit('failure', 'frame_limit')
          void this.stop()
          return
        }
        if (end > this.buffer.length) break
        const type = this.buffer.toString('ascii', offset + 4, offset + 8)
        if (type === 'IEND') {
          const bytes = Buffer.from(this.buffer.subarray(0, end)),
            dimensions = inspectPng(bytes, MAX_LIVE_FRAME_BYTES)
          if (
            length !== 0 ||
            dimensions.code ||
            dimensions.width > 640 ||
            dimensions.height > 360
          ) {
            this.emit('failure', 'invalid_frame')
            void this.stop()
            return
          }
          this.buffer = this.buffer.subarray(end)
          this.emit('frame', { bytes, ...dimensions })
          complete = true
          break
        }
        offset = end
      }
      if (!complete) return
    }
  }
  async stop() {
    if (this.stopPromise) return this.stopPromise
    this.stopPromise = (async () => {
      if (!this.closed) this.process.kill()
      const force = setTimeout(() => {
        if (!this.closed) this.process.kill('SIGKILL')
      }, 2000)
      let timeout
      try {
        await Promise.race([
          this.completion,
          new Promise((_resolve, reject) => {
            timeout = setTimeout(() => reject(new Error('Owned decoder did not terminate.')), 8000)
          }),
        ])
        this.buffer = Buffer.alloc(0)
      } finally {
        clearTimeout(force)
        clearTimeout(timeout)
      }
    })()
    return this.stopPromise
  }
}

export class RtspPngDecoder extends RtspDecoder {
  constructor(options) {
    super({
      ...options,
      args: samplingArguments(options.endpoint, options.fps),
      format: 'png',
    })
  }
}
