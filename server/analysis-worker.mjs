import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setImmediate as yieldToMessages } from 'node:timers/promises'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { ANALYSIS_WIDTH, ANALYSIS_HEIGHT, analyzeGrayFrames } from './visual-change.mjs'

const TAG = 'suraksha-zone-analysis-v1'
const MAX_FRAME_BYTES = 512 * 1024
const MAX_INPUT_BYTES = 12 * 1024 * 1024
const PIXELS = ANALYSIS_WIDTH * ANALYSIS_HEIGHT
const STOP_WAIT_MS = 5000
const WORKER_STOP_WAIT_MS = 8000
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const MESSAGES = {
  INVALID_EXECUTABLE: 'An absolute external decoder executable is required.',
  INVALID_INPUT: 'The analysis input is invalid or exceeds its bounds.',
  BUSY: 'Visual-change analysis is busy. Try again shortly.',
  CLOSED: 'Visual-change analysis is closed.',
  TIMEOUT: 'Visual-change analysis exceeded its time limit.',
  DECODER_UNAVAILABLE: 'The external image decoder is unavailable.',
  DECODE_FAILED: 'The supplied images could not be decoded for analysis.',
  WORKER_FAILED: 'The visual-change analysis worker failed.',
  SHUTDOWN_FAILED: 'Owned analysis resources could not be confirmed stopped.',
}

export class AnalysisWorkerError extends Error {
  constructor(code) {
    const safeCode = Object.hasOwn(MESSAGES, code) ? code : 'WORKER_FAILED'
    super(MESSAGES[safeCode])
    this.name = 'AnalysisWorkerError'
    this.code = safeCode
  }
}

function rejectCode(code) {
  const promise = Promise.reject(new AnalysisWorkerError(code))
  // A caller may await close() before consuming its cancelled analyze() promise.
  promise.catch(() => {})
  return promise
}

function invalidInput() {
  throw new AnalysisWorkerError('INVALID_INPUT')
}

// Snapshot only bounded contract fields. Never transfer arbitrary caller properties to a worker.
function prepareRequest(input) {
  const { frames, metadata, config } = input ?? {}
  if (!Array.isArray(frames) || frames.length < 3 || frames.length > 30) invalidInput()
  let total = 0
  for (const frame of frames) {
    if (
      !(frame instanceof Uint8Array) ||
      frame.buffer instanceof SharedArrayBuffer ||
      frame.length < 33 ||
      frame.length > MAX_FRAME_BYTES
    )
      invalidInput()
    total += frame.length
  }
  if (total > MAX_INPUT_BYTES || !Array.isArray(metadata) || metadata.length !== frames.length)
    invalidInput()
  let sequence = -1
  let received = -Infinity
  const ids = new Set()
  const timestamp = (value) =>
    typeof value === 'string' &&
    value.length <= 64 &&
    value.includes('T') &&
    Number.isFinite(Date.parse(value))
  const copiedMetadata = Array.from(metadata, (frame) => {
    if (
      !frame ||
      typeof frame.id !== 'string' ||
      !frame.id.length ||
      frame.id.length > 128 ||
      ids.has(frame.id) ||
      !Number.isSafeInteger(frame.sequence) ||
      frame.sequence <= sequence ||
      typeof frame.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(frame.sha256) ||
      !Number.isInteger(frame.width) ||
      !Number.isInteger(frame.height) ||
      frame.width < 1 ||
      frame.height < 1 ||
      frame.width > 1280 ||
      frame.height > 1280 ||
      frame.width * frame.height > 1280 * 720 ||
      !timestamp(frame.receivedAt) ||
      Date.parse(frame.receivedAt) < received ||
      (frame.clientCapturedAt != null && !timestamp(frame.clientCapturedAt))
    )
      invalidInput()
    sequence = frame.sequence
    received = Date.parse(frame.receivedAt)
    ids.add(frame.id)
    return {
      id: frame.id,
      sequence: frame.sequence,
      sha256: frame.sha256,
      width: frame.width,
      height: frame.height,
      clientCapturedAt: frame.clientCapturedAt ?? null,
      receivedAt: frame.receivedAt,
    }
  })
  const zone = config?.zone
  if (
    !zone ||
    ![zone.x, zone.y, zone.width, zone.height].every(Number.isFinite) ||
    zone.x < 0 ||
    zone.y < 0 ||
    zone.width <= 0 ||
    zone.height <= 0 ||
    zone.x + zone.width > 1 ||
    zone.y + zone.height > 1 ||
    !Number.isInteger(config.deltaThreshold) ||
    config.deltaThreshold < 1 ||
    config.deltaThreshold > 255 ||
    !Number.isFinite(config.changedFraction) ||
    config.changedFraction <= 0 ||
    config.changedFraction > 1 ||
    !Number.isInteger(config.maximumGapMs) ||
    config.maximumGapMs < 1 ||
    config.maximumGapMs > 60000 ||
    !Number.isInteger(config.minConsecutive) ||
    config.minConsecutive < 2 ||
    config.minConsecutive > 29
  )
    invalidInput()
  return {
    frames: frames.map((frame) => Uint8Array.from(frame)),
    metadata: copiedMetadata,
    config: {
      zone: { x: zone.x, y: zone.y, width: zone.width, height: zone.height },
      deltaThreshold: config.deltaThreshold,
      changedFraction: config.changedFraction,
      maximumGapMs: config.maximumGapMs,
      minConsecutive: config.minConsecutive,
    },
  }
}

// The runtime is user-installed, not redistributed. Each operation owns one worker and one child;
// there is no queue, network input, shell, filesystem media input or automatic analysis retry.
export class AnalysisWorker {
  #active = null
  #closed = false
  #closePromise = null
  #executable
  #timeoutMs

  constructor({ executable, timeoutMs = 20000 } = {}) {
    if (typeof executable !== 'string' || executable.length > 4096 || !isAbsolute(executable))
      throw new AnalysisWorkerError('INVALID_EXECUTABLE')
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) invalidInput()
    this.#executable = executable
    this.#timeoutMs = timeoutMs
  }

  get closed() {
    return this.#closed
  }

  analyze(input) {
    if (this.#closed) return rejectCode('CLOSED')
    if (this.#active) return rejectCode('BUSY')
    let request
    try {
      request = prepareRequest(input)
    } catch {
      return rejectCode('INVALID_INPUT')
    }
    const operation = { settled: false, childRunning: false, result: null, stopCode: null }
    operation.promise = new Promise((resolve, reject) => {
      operation.resolve = resolve
      operation.reject = reject
    })
    operation.promise.catch(() => {})
    operation.done = new Promise((resolve) => {
      operation.resolveDone = resolve
    })
    this.#active = operation
    try {
      operation.worker = new Worker(new URL('./analysis-worker.mjs', import.meta.url), {
        execArgv: [],
        workerData: {
          tag: TAG,
          executable: this.#executable,
          request,
        },
        transferList: request.frames.map((frame) => frame.buffer),
      })
    } catch {
      this.#active = null
      operation.resolveDone()
      this.#settle(operation, { code: 'WORKER_FAILED' })
      return operation.promise
    }
    operation.timer = setTimeout(() => this.#stop(operation, 'TIMEOUT'), this.#timeoutMs)
    operation.worker.on('message', (message) => {
      if (message.type === 'child-started') operation.childRunning = true
      if (message.type === 'child-closed') operation.childRunning = false
      if (message.type !== 'result') return
      operation.result = message.code ? { code: message.code } : { value: message.value }
      clearTimeout(operation.timer)
      clearTimeout(operation.stopTimer)
      if (message.code === 'SHUTDOWN_FAILED') {
        // Do not terminate the owner thread while its child might still be alive.
        this.#closed = true
        this.#settle(operation, operation.result)
      } else {
        // A result other than SHUTDOWN_FAILED is sent only after the child close event.
        operation.exitTimer = setTimeout(() => {
          operation.worker.terminate().catch(() => {
            this.#closed = true
            this.#settle(operation, { code: 'SHUTDOWN_FAILED' })
          })
        }, 2000)
      }
    })
    operation.worker.on('error', () => {
      operation.result = { code: operation.childRunning ? 'SHUTDOWN_FAILED' : 'WORKER_FAILED' }
    })
    operation.worker.once('exit', () => {
      clearTimeout(operation.timer)
      clearTimeout(operation.stopTimer)
      clearTimeout(operation.exitTimer)
      const result = operation.result ?? {
        code: operation.childRunning ? 'SHUTDOWN_FAILED' : 'WORKER_FAILED',
      }
      if (result.code === 'SHUTDOWN_FAILED') this.#closed = true
      this.#settle(operation, result)
      if (this.#active === operation) this.#active = null
      operation.resolveDone(result)
    })
    return operation.promise
  }

  #settle(operation, result) {
    if (operation.settled) return
    operation.settled = true
    const code =
      result.code === 'SHUTDOWN_FAILED' ? result.code : (operation.stopCode ?? result.code)
    if (code) operation.reject(new AnalysisWorkerError(code))
    else operation.resolve(result.value)
  }

  #stop(operation, code) {
    if (operation.result || operation.stopCode) return
    operation.stopCode = code
    clearTimeout(operation.timer)
    try {
      operation.worker.postMessage({ type: 'stop', code })
    } catch {
      // Exit/error handlers settle the operation; never throw from a timer or stop race.
    }
    operation.stopTimer = setTimeout(() => {
      this.#closed = true
      this.#settle(operation, { code: 'SHUTDOWN_FAILED' })
      // Preserve the owner thread/handle if shutdown cannot be confirmed. No PID-based kills.
    }, WORKER_STOP_WAIT_MS)
  }

  close() {
    if (this.#closePromise) return this.#closePromise
    this.#closed = true
    const operation = this.#active
    if (operation) this.#stop(operation, 'CLOSED')
    this.#closePromise = (async () => {
      if (!operation) return
      let timer
      try {
        const result = await Promise.race([
          operation.done,
          new Promise((resolve) => {
            timer = setTimeout(() => resolve({ code: 'SHUTDOWN_FAILED' }), WORKER_STOP_WAIT_MS)
          }),
        ])
        if (result?.code === 'SHUTDOWN_FAILED') throw new AnalysisWorkerError('SHUTDOWN_FAILED')
      } finally {
        clearTimeout(timer)
      }
    })()
    this.#closePromise.catch(() => {})
    return this.#closePromise
  }
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

// Bound decompression dimensions and reject truncated, trailing, animated and CRC-invalid PNGs
// before FFmpeg. This is structural validation, not a substitute for the real PNG decoder.
function inspectPng(bytes, metadata) {
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new AnalysisWorkerError('DECODE_FAILED')
  let offset = 8
  let chunks = 0
  let imageData = false
  let ended = false
  while (offset + 12 <= bytes.length && ++chunks <= 4096) {
    const length = bytes.readUInt32BE(offset)
    const end = offset + 12 + length
    if (end > bytes.length) break
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    if (
      !/^[A-Za-z]{4}$/.test(type) ||
      crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4) ||
      ['acTL', 'fcTL', 'fdAT'].includes(type) ||
      (type[0] === type[0].toUpperCase() && !['IHDR', 'IDAT', 'PLTE', 'IEND'].includes(type))
    )
      break
    if (chunks === 1) {
      if (type !== 'IHDR' || length !== 13) break
      const width = bytes.readUInt32BE(offset + 8)
      const height = bytes.readUInt32BE(offset + 12)
      const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
      if (
        width !== metadata.width ||
        height !== metadata.height ||
        !depths[bytes[offset + 17]]?.includes(bytes[offset + 16]) ||
        bytes[offset + 18] !== 0 ||
        bytes[offset + 19] !== 0 ||
        bytes[offset + 20] > 1
      )
        break
    } else if (type === 'IHDR') break
    if (type === 'IDAT') imageData = true
    if (type === 'IEND') {
      ended = length === 0 && imageData && end === bytes.length
      break
    }
    offset = end
  }
  if (!ended || createHash('sha256').update(bytes).digest('hex') !== metadata.sha256)
    throw new AnalysisWorkerError('DECODE_FAILED')
}

function decoderArguments(count) {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-xerror',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-filter_complex_threads',
    '1',
    '-protocol_whitelist',
    'pipe',
    '-f',
    'image2pipe',
    '-c:v',
    'png',
    '-framerate',
    '1',
    '-noautorotate',
    '-i',
    'pipe:0',
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-dn',
    '-vf',
    `scale=${ANALYSIS_WIDTH}:${ANALYSIS_HEIGHT}:flags=area,format=gray`,
    '-frames:v',
    String(count),
    '-fps_mode',
    'passthrough',
    '-threads',
    '1',
    '-c:v',
    'rawvideo',
    '-pix_fmt',
    'gray',
    '-f',
    'rawvideo',
    'pipe:1',
  ]
}

async function runOwnedWorker({ executable, request }) {
  const startedAt = performance.now()
  let child = null
  let childClosed = true
  let cancelled = null
  let failDecode = null
  const stop = (code) => {
    cancelled ??= code
    if (failDecode) failDecode(cancelled)
  }
  parentPort.on('message', (message) => {
    if (message.type === 'stop') stop(message.code === 'TIMEOUT' ? 'TIMEOUT' : 'CLOSED')
  })
  const decode = (frames) =>
    new Promise((resolve, reject) => {
      let failure = null
      let forceTimer
      let stopTimer
      let length = 0
      let settled = false
      const expected = PIXELS * frames.length
      const raw = Buffer.alloc(expected)
      const fail = (code) => {
        failure ??= code
        if (childClosed || stopTimer) return
        try {
          child.kill()
        } catch {
          // Escalation still uses this child's handle, never a system-wide or recycled PID.
        }
        forceTimer = setTimeout(() => {
          if (!childClosed) {
            try {
              child.kill('SIGKILL')
            } catch {
              // The bounded close deadline below reports a shutdown failure honestly.
            }
          }
        }, 1000)
        stopTimer = setTimeout(() => {
          settled = true
          reject(new AnalysisWorkerError('SHUTDOWN_FAILED'))
        }, STOP_WAIT_MS)
      }
      try {
        child = spawn(executable, decoderArguments(frames.length), {
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'ignore'],
          env: Object.fromEntries(
            ['SystemRoot', 'WINDIR', 'TEMP', 'TMP']
              .filter((key) => process.env[key])
              .map((key) => [key, process.env[key]]),
          ),
        })
      } catch {
        reject(new AnalysisWorkerError('DECODER_UNAVAILABLE'))
        return
      }
      childClosed = false
      parentPort.postMessage({ type: 'child-started' })
      failDecode = fail
      child.once('error', () => fail('DECODER_UNAVAILABLE'))
      child.stdin.on('error', () => fail('DECODE_FAILED')) // Includes EPIPE; never unhandled.
      child.stdout.on('error', () => fail('DECODE_FAILED'))
      child.stdout.on('data', (chunk) => {
        if (failure || settled) return
        if (length + chunk.length > expected) {
          fail('DECODE_FAILED')
          return
        }
        chunk.copy(raw, length)
        length += chunk.length
      })
      child.once('close', (code) => {
        childClosed = true
        failDecode = null
        clearTimeout(forceTimer)
        clearTimeout(stopTimer)
        parentPort.postMessage({ type: 'child-closed' })
        if (settled) {
          parentPort.close()
          return
        }
        settled = true
        if (failure || code !== 0 || length !== expected) {
          reject(new AnalysisWorkerError(failure ?? 'DECODE_FAILED'))
        } else {
          resolve(
            Array.from({ length: frames.length }, (_, index) =>
              raw.subarray(index * PIXELS, (index + 1) * PIXELS),
            ),
          )
        }
      })
      if (cancelled) fail(cancelled)
      else {
        try {
          // One bounded in-memory write; no filesystem paths, URLs or shell interpolation.
          child.stdin.end(Buffer.concat(frames))
        } catch {
          fail('DECODE_FAILED')
        }
      }
    })

  try {
    await yieldToMessages()
    if (cancelled) throw new AnalysisWorkerError(cancelled)
    const frames = request.frames.map((frame, index) => {
      const bytes = Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength)
      inspectPng(bytes, request.metadata[index])
      return bytes
    })
    await yieldToMessages()
    if (cancelled) throw new AnalysisWorkerError(cancelled)
    const decodeStartedAt = performance.now()
    const grayFrames = await decode(frames)
    const decodedAt = performance.now()
    if (cancelled) throw new AnalysisWorkerError(cancelled)
    const value = analyzeGrayFrames({
      frames: grayFrames,
      metadata: request.metadata,
      config: request.config,
    })
    const completedAt = performance.now()
    value.metrics = {
      decodeMs: decodedAt - decodeStartedAt,
      comparisonMs: completedAt - decodedAt,
      workerMs: completedAt - startedAt,
      inputBytes: frames.reduce((total, frame) => total + frame.length, 0),
    }
    parentPort.postMessage({ type: 'result', value })
  } catch (error) {
    parentPort.postMessage({
      type: 'result',
      code: error instanceof AnalysisWorkerError ? error.code : 'WORKER_FAILED',
    })
  } finally {
    if (childClosed) parentPort.close()
    // On an OS shutdown failure retain the child handle and close listener until it actually exits.
  }
}

// Importing this module, even from another worker, never recursively launches analysis.
if (!isMainThread && workerData?.tag === TAG) {
  runOwnedWorker(workerData).catch(() => {
    parentPort.postMessage({ type: 'result', code: 'SHUTDOWN_FAILED' })
  })
}
