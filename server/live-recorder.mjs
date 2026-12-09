import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

export const DEFAULT_LIVE_RECORDER_LIMITS = Object.freeze({
  segmentSeconds: 10,
  maxBytes: 134217728,
  maxDurationMs: 1800000,
})

export const LIVE_SEGMENT_FILE_PATTERN =
  /^suraksha-live-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-\d{6}\.mkv$/u

const WATCHDOG_MIN_MS = 25,
  WATCHDOG_MAX_MS = 250,
  KILL_GRACE_MS = 2000,
  STOP_TIMEOUT_MS = 8000,
  READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  SAFE_FAILURE_CODES = new Set([
    'startup_failed',
    'directory_invalid',
    'output_exists',
    'output_symlink',
    'output_invalid',
    'process_error',
    'process_exit',
    'duration_limit',
    'storage_limit',
    'segment_verification_failed',
    'no_output',
    'stop_timeout',
    'clock_invalid',
  ])

const iso = (value) => new Date(value).toISOString()

export class LiveRecorderError extends Error {
  constructor(code) {
    super(`Live recorder ${code}.`)
    this.name = 'LiveRecorderError'
    this.code = code
  }
}

export async function inspectLiveSegment({
  directory,
  fileName,
  maxBytes = DEFAULT_LIVE_RECORDER_LIMITS.maxBytes,
} = {}) {
  if (
    typeof directory !== 'string' ||
    !isAbsolute(directory) ||
    !LIVE_SEGMENT_FILE_PATTERN.test(fileName) ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1
  )
    throw new LiveRecorderError('segment_verification_failed')

  let handle
  try {
    const directoryInfo = await lstat(directory)
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink())
      throw new LiveRecorderError('segment_verification_failed')
    const actualDirectory = await realpath(directory)
    if (resolve(actualDirectory) !== resolve(directory))
      throw new LiveRecorderError('segment_verification_failed')
    const path = join(directory, fileName)
    const before = await lstat(path)
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1)
      throw new LiveRecorderError('segment_verification_failed')
    handle = await open(path, READ_FLAGS)
    const opened = await handle.stat()
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.nlink !== 1 ||
      opened.size !== before.size ||
      opened.size < 1 ||
      opened.size > maxBytes
    )
      throw new LiveRecorderError('segment_verification_failed')
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(65536)
    let bytes = 0
    while (true) {
      const result = await handle.read(buffer, 0, buffer.length, null)
      if (!result.bytesRead) break
      bytes += result.bytesRead
      if (bytes > maxBytes) throw new LiveRecorderError('segment_verification_failed')
      hash.update(buffer.subarray(0, result.bytesRead))
    }
    const after = await handle.stat()
    const current = await lstat(path)
    if (
      bytes !== before.size ||
      after.size !== before.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs ||
      current.dev !== before.dev ||
      current.ino !== before.ino ||
      current.nlink !== 1
    )
      throw new LiveRecorderError('segment_verification_failed')
    return { bytes, sha256: hash.digest('hex') }
  } catch (error) {
    if (error instanceof LiveRecorderError) throw error
    throw new LiveRecorderError('segment_verification_failed')
  } finally {
    if (handle) await handle.close().catch(() => {})
  }
}

export async function readVerifiedLiveSegment({
  directory,
  fileName,
  expectedBytes,
  expectedSha256,
  maxBytes = DEFAULT_LIVE_RECORDER_LIMITS.maxBytes,
  includeBytes = false,
}) {
  if (
    typeof directory !== 'string' ||
    !isAbsolute(directory) ||
    !LIVE_SEGMENT_FILE_PATTERN.test(fileName) ||
    !Number.isSafeInteger(expectedBytes) ||
    expectedBytes < 1 ||
    expectedBytes > maxBytes ||
    typeof expectedSha256 !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(expectedSha256)
  )
    throw new LiveRecorderError('segment_verification_failed')

  let handle
  try {
    const directoryInfo = await lstat(directory)
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink())
      throw new LiveRecorderError('segment_verification_failed')
    const actualDirectory = await realpath(directory)
    if (resolve(actualDirectory) !== resolve(directory))
      throw new LiveRecorderError('segment_verification_failed')

    const path = join(directory, fileName)
    const before = await lstat(path)
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1)
      throw new LiveRecorderError('segment_verification_failed')
    handle = await open(path, READ_FLAGS)
    const opened = await handle.stat()
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.nlink !== 1 ||
      opened.size !== expectedBytes
    )
      throw new LiveRecorderError('segment_verification_failed')

    const hash = createHash('sha256')
    const chunks = includeBytes ? [] : null
    const buffer = Buffer.allocUnsafe(65536)
    let bytes = 0
    while (true) {
      const result = await handle.read(buffer, 0, buffer.length, null)
      if (!result.bytesRead) break
      bytes += result.bytesRead
      if (bytes > maxBytes) throw new LiveRecorderError('segment_verification_failed')
      const chunk = buffer.subarray(0, result.bytesRead)
      hash.update(chunk)
      chunks?.push(Buffer.from(chunk))
    }
    const after = await handle.stat()
    const current = await lstat(path)
    const sha256 = hash.digest('hex')
    if (
      bytes !== expectedBytes ||
      sha256 !== expectedSha256 ||
      after.size !== before.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs ||
      current.dev !== before.dev ||
      current.ino !== before.ino ||
      current.nlink !== 1
    )
      throw new LiveRecorderError('segment_verification_failed')
    return {
      bytes,
      sha256,
      ...(includeBytes ? { data: Buffer.concat(chunks, bytes) } : {}),
    }
  } catch (error) {
    if (error instanceof LiveRecorderError) throw error
    throw new LiveRecorderError('segment_verification_failed')
  } finally {
    if (handle) await handle.close().catch(() => {})
  }
}

function invalid(code) {
  throw new LiveRecorderError(code)
}

function validateOptions({
  executable,
  endpoint,
  directory,
  segmentSeconds,
  maxBytes,
  maxDurationMs,
  now,
}) {
  if (
    typeof executable !== 'string' ||
    !isAbsolute(executable) ||
    executable.length > 4096 ||
    /[\0\r\n]/u.test(executable)
  )
    invalid('startup_failed')
  if (
    typeof endpoint !== 'string' ||
    endpoint.length < 8 ||
    endpoint.length > 4096 ||
    /[\0\r\n]/u.test(endpoint)
  )
    invalid('startup_failed')
  try {
    const url = new URL(endpoint)
    if (url.protocol !== 'rtsp:' || !url.hostname) invalid('startup_failed')
  } catch {
    invalid('startup_failed')
  }
  if (
    typeof directory !== 'string' ||
    !isAbsolute(directory) ||
    directory.length > 4096 ||
    /[\0\r\n]/u.test(directory)
  )
    invalid('directory_invalid')
  if (typeof segmentSeconds !== 'number' || !Number.isFinite(segmentSeconds) || segmentSeconds <= 0)
    invalid('startup_failed')
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) invalid('startup_failed')
  if (!Number.isSafeInteger(maxDurationMs) || maxDurationMs < 1) invalid('startup_failed')
  if (typeof now !== 'function') invalid('clock_invalid')
}

function inheritedMediaEnvironment() {
  return Object.fromEntries(
    ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]]),
  )
}

export function recorderArguments({
  endpoint,
  outputPattern,
  segmentSeconds = DEFAULT_LIVE_RECORDER_LIMITS.segmentSeconds,
  maxBytes = DEFAULT_LIVE_RECORDER_LIMITS.maxBytes,
  maxDurationMs = DEFAULT_LIVE_RECORDER_LIMITS.maxDurationMs,
}) {
  // The packet stream is copied into a raw evidence container; no legal authenticity is asserted.
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-n',
    '-protocol_whitelist',
    'file,rtsp,tcp,rtp',
    '-rtsp_transport',
    'tcp',
    '-allowed_media_types',
    'video',
    '-i',
    endpoint,
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-dn',
    '-c:v',
    'copy',
    '-t',
    String(maxDurationMs / 1000),
    '-fs',
    String(maxBytes),
    '-f',
    'segment',
    '-segment_time',
    String(segmentSeconds),
    '-segment_format',
    'matroska',
    '-reset_timestamps',
    '1',
    '-segment_start_number',
    '0',
    outputPattern,
  ]
}

export class LiveRecorder extends EventEmitter {
  constructor(options = {}) {
    const {
      executable,
      endpoint,
      directory,
      segmentSeconds = DEFAULT_LIVE_RECORDER_LIMITS.segmentSeconds,
      maxBytes = DEFAULT_LIVE_RECORDER_LIMITS.maxBytes,
      maxDurationMs = DEFAULT_LIVE_RECORDER_LIMITS.maxDurationMs,
      now = Date.now,
      spawnProcess = spawn,
    } = options
    super()
    validateOptions({
      executable,
      endpoint,
      directory,
      segmentSeconds,
      maxBytes,
      maxDurationMs,
      now,
    })
    if (typeof spawnProcess !== 'function') invalid('startup_failed')
    this.executable = executable
    this.endpoint = endpoint
    this.directory = resolve(directory)
    this.segmentSeconds = segmentSeconds
    this.maxBytes = maxBytes
    this.maxDurationMs = maxDurationMs
    this.now = now
    this.spawnProcess = spawnProcess
    this.state = 'idle'
    this.bytes = 0
    this.reason = null
    this.segments = []
    this.failureCode = null
    this.child = null
    this.completion = null
    this.resolveCompletion = null
    this.spawnReady = null
    this.resolveSpawnReady = null
    this.rejectSpawnReady = null
    this.spawned = false
    this.closed = false
    this.stopRequested = false
    this.stopReason = null
    this.terminationSent = false
    this.watchdog = null
    this.killTimer = null
    this.stopPromise = null
    this.closePromise = null
    this.scanPromise = null
    this.startedAtMs = null
    this.indexedFiles = new Set()
    this.receipts = new Map()
    this.prefix = `suraksha-live-${randomUUID()}`
    this.filePattern = new RegExp(`^${this.prefix}-(\\d{6})\\.mkv$`, 'u')
    this.outputPattern = join(this.directory, `${this.prefix}-%06d.mkv`)
  }

  status() {
    return {
      state: this.state,
      bytes: this.bytes,
      segments: this.segments.length,
      reason: this.reason,
    }
  }

  emitSafely(event, value) {
    try {
      this.emit(event, value)
    } catch {
      // Event consumers are outside the recorder's lifecycle and cannot alter it.
    }
  }

  wallNow() {
    let value
    try {
      value = this.now()
    } catch {
      invalid('clock_invalid')
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) invalid('clock_invalid')
    return value
  }

  receiptTime() {
    // Segment times are recorder receipt wall times, never authenticated camera clocks.
    try {
      return iso(this.wallNow())
    } catch {
      throw new LiveRecorderError('clock_invalid')
    }
  }

  setFailure(code) {
    const safeCode = SAFE_FAILURE_CODES.has(code) ? code : 'segment_verification_failed'
    if (this.failureCode) return
    this.failureCode = safeCode
    this.reason = safeCode
    this.emitSafely('failure', safeCode)
  }

  async prepareDirectory() {
    let directoryStat
    try {
      directoryStat = await lstat(this.directory)
      if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink())
        throw new LiveRecorderError('directory_invalid')
      const actual = await realpath(this.directory)
      if (resolve(actual) !== this.directory) throw new LiveRecorderError('directory_invalid')
      const entries = await readdir(this.directory, { withFileTypes: true })
      for (const entry of entries) {
        if (!this.filePattern.test(entry.name)) continue
        if (entry.isSymbolicLink()) throw new LiveRecorderError('output_symlink')
        throw new LiveRecorderError('output_exists')
      }
      const probePath = join(this.directory, `.${this.prefix}.probe`)
      const probe = await open(
        probePath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
        0o600,
      )
      await probe.close()
      await unlink(probePath)
    } catch (error) {
      if (error instanceof LiveRecorderError) throw error
      throw new LiveRecorderError('directory_invalid')
    }
  }

  async segmentEntries() {
    let entries
    try {
      entries = await readdir(this.directory, { withFileTypes: true })
    } catch {
      throw new LiveRecorderError('directory_invalid')
    }
    const segments = []
    for (const entry of entries) {
      const match = this.filePattern.exec(entry.name)
      if (!match) continue
      if (entry.isSymbolicLink()) throw new LiveRecorderError('output_symlink')
      if (!entry.isFile()) throw new LiveRecorderError('output_invalid')
      segments.push({
        fileName: entry.name,
        index: Number(match[1]),
        path: join(this.directory, entry.name),
      })
    }
    segments.sort((left, right) => left.index - right.index)
    for (const segment of segments) {
      const info = await lstat(segment.path).catch(() => null)
      if (!info || info.isSymbolicLink() || !info.isFile())
        throw new LiveRecorderError(info?.isSymbolicLink() ? 'output_symlink' : 'output_invalid')
    }
    return segments
  }

  async verifySegment(segment) {
    let handle
    try {
      handle = await open(segment.path, READ_FLAGS)
      const before = await handle.stat()
      if (!before.isFile() || before.nlink !== 1)
        throw new LiveRecorderError('segment_verification_failed')
      const hash = createHash('sha256')
      const buffer = Buffer.allocUnsafe(65536)
      let bytes = 0
      while (true) {
        const result = await handle.read(buffer, 0, buffer.length, null)
        if (!result.bytesRead) break
        bytes += result.bytesRead
        if (bytes > this.maxBytes) throw new LiveRecorderError('storage_limit')
        hash.update(buffer.subarray(0, result.bytesRead))
      }
      const after = await handle.stat()
      if (
        bytes < 1 ||
        bytes !== before.size ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs
      )
        throw new LiveRecorderError('segment_verification_failed')
      return { bytes, sha256: hash.digest('hex') }
    } catch (error) {
      if (error instanceof LiveRecorderError) throw error
      throw new LiveRecorderError('segment_verification_failed')
    } finally {
      if (handle) await handle.close().catch(() => {})
    }
  }

  async removeSegment(segment) {
    try {
      await unlink(segment.path)
    } catch {
      // Cleanup is best effort; the safe failure remains visible to the parent.
    }
  }

  async indexSegments(includeLast, entries = null) {
    const candidates = entries ?? (await this.segmentEntries())
    const lastIndex = candidates.length ? candidates[candidates.length - 1].index : -1
    for (const segment of candidates) {
      if (this.indexedFiles.has(segment.fileName)) continue
      if (!includeLast && segment.index >= lastIndex) continue
      const receipt = this.receipts.get(segment.fileName) ?? { startedAt: this.receiptTime() }
      this.receipts.set(segment.fileName, receipt)
      let verified
      try {
        verified = await this.verifySegment(segment)
      } catch (error) {
        if (error instanceof LiveRecorderError && error.code === 'storage_limit') {
          await this.removeSegment(segment)
        }
        throw error
      }
      if (this.bytes + verified.bytes > this.maxBytes) {
        await this.removeSegment(segment)
        throw new LiveRecorderError('storage_limit')
      }
      const completed = {
        index: segment.index,
        fileName: segment.fileName,
        bytes: verified.bytes,
        sha256: verified.sha256,
        startedAt: receipt.startedAt,
        endedAt: this.receiptTime(),
      }
      this.indexedFiles.add(segment.fileName)
      this.bytes += completed.bytes
      this.segments.push(completed)
      this.emitSafely('segment', completed)
    }
  }

  async outputBytes(entries = null) {
    const candidates = entries ?? (await this.segmentEntries())
    let bytes = 0
    for (const segment of candidates) {
      const info = await lstat(segment.path).catch(() => null)
      if (!info || info.isSymbolicLink() || !info.isFile())
        throw new LiveRecorderError(info?.isSymbolicLink() ? 'output_symlink' : 'output_invalid')
      bytes += info.size
      if (bytes > this.maxBytes) break
    }
    return bytes
  }

  async scan() {
    if (!['starting', 'recording', 'stopping'].includes(this.state) || this.closed) return
    if (this.scanPromise) return this.scanPromise
    this.scanPromise = (async () => {
      const entries = await this.segmentEntries()
      for (const entry of entries)
        this.receipts.set(
          entry.fileName,
          this.receipts.get(entry.fileName) ?? {
            startedAt: this.receiptTime(),
          },
        )
      if ((await this.outputBytes(entries)) > this.maxBytes)
        throw new LiveRecorderError('storage_limit')
      await this.indexSegments(false, entries)
    })().finally(() => {
      this.scanPromise = null
    })
    return this.scanPromise
  }

  clearWatchdog() {
    clearInterval(this.watchdog)
    this.watchdog = null
  }

  async watch() {
    if (this.state !== 'recording' || this.closed) return
    try {
      if (this.wallNow() >= this.startedAtMs + this.maxDurationMs) {
        void this.requestStop('duration_limit', false).catch(() => {})
        return
      }
      await this.scan()
    } catch (error) {
      const code = error instanceof LiveRecorderError ? error.code : 'segment_verification_failed'
      if (code === 'duration_limit') {
        void this.requestStop(code, false).catch(() => {})
        return
      }
      this.setFailure(code)
      void this.requestStop(code, true).catch(() => {})
    }
  }

  clearTerminationTimers() {
    clearTimeout(this.killTimer)
    this.killTimer = null
  }

  terminateChild() {
    if (!this.child || this.closed || this.terminationSent) return
    this.terminationSent = true
    try {
      this.child.kill('SIGTERM')
    } catch {
      // The close event or bounded timeout supplies the observable result.
    }
    this.killTimer = setTimeout(() => {
      if (this.closed || !this.child) return
      try {
        this.child.kill('SIGKILL')
      } catch {
        // The bounded stop timeout below reports a child that still did not close.
      }
    }, KILL_GRACE_MS)
  }

  async awaitCompletion() {
    if (!this.completion) return
    let timeout
    try {
      await Promise.race([
        this.completion,
        new Promise((_resolve, reject) => {
          timeout = setTimeout(() => reject(new LiveRecorderError('stop_timeout')), STOP_TIMEOUT_MS)
        }),
      ])
    } catch (error) {
      this.setFailure(error instanceof LiveRecorderError ? error.code : 'stop_timeout')
      this.state = 'failed'
      throw error instanceof LiveRecorderError ? error : new LiveRecorderError('stop_timeout')
    } finally {
      clearTimeout(timeout)
    }
  }

  requestStop(reason, failure) {
    if (this.stopPromise) return this.stopPromise
    this.stopPromise = (async () => {
      this.stopRequested = true
      this.stopReason ??= reason
      if (failure) this.setFailure(reason)
      if (this.state !== 'failed') this.state = 'stopping'
      this.clearWatchdog()
      this.terminateChild()
      await this.awaitCompletion()
      return this.status()
    })()
    this.stopPromise.catch(() => {})
    return this.stopPromise
  }

  onSpawn() {
    this.spawned = true
    this.resolveSpawnReady?.()
  }

  onChildError() {
    if (!this.spawned) {
      this.setFailure('startup_failed')
      this.rejectSpawnReady?.(new LiveRecorderError('startup_failed'))
      return
    }
    this.setFailure('process_error')
    void this.requestStop('process_error', true).catch(() => {})
  }

  async removeUnindexedSegments(entries) {
    for (const segment of entries) {
      if (!this.indexedFiles.has(segment.fileName)) await this.removeSegment(segment)
    }
  }

  async discardEmptyTrailingSegment(entries) {
    const trailing = entries.at(-1)
    if (!trailing) return entries
    let info
    try {
      info = await lstat(trailing.path)
    } catch {
      throw new LiveRecorderError('segment_verification_failed')
    }
    if (!info.isFile() || info.isSymbolicLink())
      throw new LiveRecorderError('segment_verification_failed')
    if (info.size !== 0) return entries
    try {
      await unlink(trailing.path)
      const remaining = await lstat(trailing.path).catch((error) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (remaining) throw new LiveRecorderError('segment_verification_failed')
    } catch (error) {
      if (error instanceof LiveRecorderError) throw error
      throw new LiveRecorderError('segment_verification_failed')
    }
    return this.segmentEntries()
  }

  async onChildClose(code) {
    if (this.closePromise) return this.closePromise
    this.closePromise = (async () => {
      this.closed = true
      this.clearWatchdog()
      this.clearTerminationTimers()
      if (!this.spawned) {
        this.setFailure('startup_failed')
        this.state = 'failed'
        this.rejectSpawnReady?.(new LiveRecorderError('startup_failed'))
        return
      }
      try {
        const complete = this.stopRequested || code === 0
        let entries = await this.segmentEntries()
        // FFmpeg's segment muxer can open the next numbered file while handling
        // SIGTERM, before it has received a packet for that segment. It is an
        // unverified trailing artifact, never a valid zero-byte segment.
        if (complete) entries = await this.discardEmptyTrailingSegment(entries)
        await this.indexSegments(complete, entries)
        if (!complete) await this.removeUnindexedSegments(entries)
        if (!this.stopRequested && code !== 0) this.setFailure('process_exit')
        if (!this.failureCode && this.segments.length === 0) this.setFailure('no_output')
        if (this.failureCode) this.state = 'failed'
        else {
          this.state = 'stopped'
          this.reason ??= this.stopReason ?? (code === 0 ? 'completed' : 'process_exit')
          this.emitSafely('completed', this.status())
        }
      } catch (error) {
        this.setFailure(
          error instanceof LiveRecorderError ? error.code : 'segment_verification_failed',
        )
        this.state = 'failed'
      }
    })()
    try {
      await this.closePromise
    } finally {
      this.resolveCompletion?.()
    }
    return this.closePromise
  }

  attachChild(child) {
    if (!child || typeof child.once !== 'function' || typeof child.kill !== 'function')
      throw new LiveRecorderError('startup_failed')
    this.child = child
    child.once('spawn', () => this.onSpawn())
    child.once('error', () => this.onChildError())
    child.once('close', (code) => {
      void this.onChildClose(code).catch(() => {
        this.setFailure('segment_verification_failed')
        this.state = 'failed'
        this.resolveCompletion?.()
      })
    })
  }

  startWatchdog() {
    const interval = Math.min(
      WATCHDOG_MAX_MS,
      Math.max(WATCHDOG_MIN_MS, Math.floor(this.maxDurationMs / 4)),
    )
    this.watchdog = setInterval(() => {
      void this.watch().catch(() => {
        this.setFailure('segment_verification_failed')
        void this.requestStop('segment_verification_failed', true).catch(() => {})
      })
    }, interval)
    this.watchdog.unref()
  }

  async start() {
    if (this.state !== 'idle') throw new LiveRecorderError('startup_failed')
    this.state = 'starting'
    try {
      await this.prepareDirectory()
      if (this.state !== 'starting') throw new LiveRecorderError('startup_failed')
      this.completion = new Promise((resolveCompletion) => {
        this.resolveCompletion = resolveCompletion
      })
      this.spawnReady = new Promise((resolveSpawnReady, rejectSpawnReady) => {
        this.resolveSpawnReady = resolveSpawnReady
        this.rejectSpawnReady = rejectSpawnReady
      })
      const args = recorderArguments({
        endpoint: this.endpoint,
        outputPattern: this.outputPattern,
        segmentSeconds: this.segmentSeconds,
        maxBytes: this.maxBytes,
        maxDurationMs: this.maxDurationMs,
      })
      let child
      try {
        child = this.spawnProcess(this.executable, args, {
          shell: false,
          windowsHide: true,
          cwd: this.directory,
          stdio: ['ignore', 'ignore', 'ignore'],
          env: inheritedMediaEnvironment(),
        })
        this.attachChild(child)
      } catch {
        throw new LiveRecorderError('startup_failed')
      }
      await this.spawnReady
      if (this.closed || this.failureCode || this.stopRequested)
        throw new LiveRecorderError(this.failureCode ?? 'startup_failed')
      this.startedAtMs = this.wallNow()
      this.state = 'recording'
      this.startWatchdog()
      void this.scan().catch((error) => {
        const code = error instanceof LiveRecorderError ? error.code : 'segment_verification_failed'
        this.setFailure(code)
        void this.requestStop(code, true).catch(() => {})
      })
      return this.status()
    } catch (error) {
      const safeError =
        error instanceof LiveRecorderError ? error : new LiveRecorderError('startup_failed')
      this.setFailure(safeError.code)
      this.clearWatchdog()
      if (this.child && !this.closed && this.completion) {
        await this.requestStop(safeError.code, true).catch(() => {})
      } else if (!this.closed) {
        this.state = 'failed'
      }
      throw safeError
    }
  }

  async stop() {
    if (this.state === 'idle') {
      this.state = 'stopped'
      this.reason = 'not_started'
      return this.status()
    }
    if (this.state === 'stopped' || this.state === 'failed') {
      if (this.stopPromise) await this.stopPromise.catch(() => {})
      return this.status()
    }
    return this.requestStop('operator_stop', false)
  }
}
