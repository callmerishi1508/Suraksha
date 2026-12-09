import { constants } from 'node:fs'
import { lstat, open, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { transaction } from './database.mjs'
import { LIVE_SEGMENT_FILE_PATTERN, readVerifiedLiveSegment } from './live-recorder.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
const MAX_PATH_LENGTH = 4096
const MAX_FILE_NAME_LENGTH = 255
const DEFAULT_MAX_SWEEP_SEGMENTS = 1000
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
const DATE_MAX_MS = 8640000000000000

export const LIVE_RECORDING_MEDIA_STATES = Object.freeze([
  'retained',
  'purge_pending',
  'purged',
  'unavailable',
])

export const DEFAULT_LIVE_RECORDING_RETENTION_LIMITS = Object.freeze({
  maxSegmentBytes: 134217728,
  maxSweepSegments: DEFAULT_MAX_SWEEP_SEGMENTS,
})

export const DEFAULT_PRESERVATION_HOOK = () => false
export const defaultPreservationHook = DEFAULT_PRESERVATION_HOOK

const STATUS_BY_CODE = Object.freeze({
  CONFIRMATION_REQUIRED: 400,
  NOT_FOUND: 404,
  LIVE_RECORDING_ACTIVE: 409,
  LIVE_SEGMENT_UNAVAILABLE: 410,
  UNSAFE_PATH: 500,
  STORAGE_UNAVAILABLE: 503,
  PURGE_FAILED: 503,
  PRESERVATION_UNAVAILABLE: 503,
})

export class LiveRecordingRetentionError extends Error {
  constructor(code, message = `Live recording retention ${code}.`) {
    super(message)
    this.name = 'LiveRecordingRetentionError'
    this.code = code
    this.status = STATUS_BY_CODE[code] ?? 500
  }
}

function retentionError(code, message) {
  return new LiveRecordingRetentionError(code, message)
}

export function normalizeRetentionMs(value) {
  if (value === null || value === undefined) return null
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError('Retention must be a non-negative integer number of milliseconds.')
  return value
}

function dateMilliseconds(value, label) {
  const milliseconds =
    value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value)
  if (!Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds > DATE_MAX_MS)
    throw new RangeError(`${label} must be a valid timestamp.`)
  return milliseconds
}

export function retentionExpiresAt(endedAt, retentionMs) {
  const normalized = normalizeRetentionMs(retentionMs)
  if (normalized === null) return null
  const expiresAt = dateMilliseconds(endedAt, 'Segment end time') + normalized
  if (!Number.isFinite(expiresAt) || expiresAt > DATE_MAX_MS)
    throw new RangeError('Retention expiration is outside the supported timestamp range.')
  return new Date(expiresAt).toISOString()
}

export function liveSegmentRetentionFields({ endedAt, recordingRetentionMs, retentionMs } = {}) {
  return {
    expiresAt: retentionExpiresAt(
      endedAt,
      recordingRetentionMs === undefined ? retentionMs : recordingRetentionMs,
    ),
  }
}

export function snapshotSiteLiveRecordingRetention(database, { siteId, workspaceId } = {}) {
  const row = database
    .prepare(
      `SELECT live_recording_retention_ms
       FROM sites
       WHERE id=?${workspaceId === undefined ? '' : ' AND workspace_id=?'}`,
    )
    .get(...(workspaceId === undefined ? [siteId] : [siteId, workspaceId]))
  if (!row) throw retentionError('NOT_FOUND', 'Live recording retention site was not found.')
  return normalizeRetentionMs(row.live_recording_retention_ms)
}

export function snapshotLiveRunRecordingRetention(database, { runId, workspaceId } = {}) {
  const row = database
    .prepare(
      `SELECT recording_retention_ms
       FROM live_runs
       WHERE id=?${workspaceId === undefined ? '' : ' AND workspace_id=?'}`,
    )
    .get(...(workspaceId === undefined ? [runId] : [runId, workspaceId]))
  if (!row) throw retentionError('NOT_FOUND', 'Live recording run was not found.')
  return normalizeRetentionMs(row.recording_retention_ms)
}

export const retentionForNewLiveRun = snapshotSiteLiveRecordingRetention

class KeyedLock {
  constructor() {
    this.tails = new Map()
  }

  run(key, operation) {
    const previous = this.tails.get(key) ?? Promise.resolve()
    let release
    const current = new Promise((resolveCurrent) => {
      release = resolveCurrent
    })
    const tail = previous.catch(() => {}).then(() => current)
    this.tails.set(key, tail)
    return (async () => {
      await previous.catch(() => {})
      try {
        return await operation()
      } finally {
        release()
        if (this.tails.get(key) === tail) this.tails.delete(key)
      }
    })()
  }
}

async function assertSafeDirectory(path) {
  for (let current = resolve(path); ; current = resolve(current, '..')) {
    let info
    try {
      info = await lstat(current)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      if (resolve(current, '..') === current) return
      continue
    }
    if (!info.isDirectory() || info.isSymbolicLink()) throw retentionError('UNSAFE_PATH')
    if (resolve(current, '..') === current) return
  }
}

async function assertRealDirectory(path) {
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink()) throw retentionError('UNSAFE_PATH')
  const actual = await realpath(path)
  if (resolve(actual) !== resolve(path)) throw retentionError('UNSAFE_PATH')
}

function safeSegmentIndex(fileName) {
  const match =
    /^suraksha-live-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-(\d{6})\.mkv$/u.exec(
      fileName,
    )
  return match ? Number(match[1]) : null
}

function validPathText(value, maximum) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maximum &&
    !/[\0\r\n]/u.test(value)
  )
}

function scopeClauses({ workspaceId, siteId } = {}) {
  const clauses = []
  const values = []
  if (workspaceId !== undefined) {
    clauses.push('s.workspace_id=?')
    values.push(workspaceId)
  }
  if (siteId !== undefined) {
    clauses.push('s.site_id=?')
    values.push(siteId)
  }
  return { clauses, values }
}

export class LiveRecordingRetention {
  constructor({
    database,
    liveRoot,
    now = Date.now,
    preservationHook,
    preserve,
    audit,
    maxSegmentBytes = DEFAULT_LIVE_RECORDING_RETENTION_LIMITS.maxSegmentBytes,
    maxSweepSegments = DEFAULT_LIVE_RECORDING_RETENTION_LIMITS.maxSweepSegments,
  } = {}) {
    if (!database || typeof database.prepare !== 'function')
      throw new TypeError('A SQLite database is required.')
    if (!validPathText(liveRoot, MAX_PATH_LENGTH) || !isAbsolute(liveRoot))
      throw new TypeError('Live recording storage must be an absolute bounded path.')
    if (typeof now !== 'function') throw new TypeError('A retention clock is required.')
    if (!Number.isSafeInteger(maxSegmentBytes) || maxSegmentBytes < 1)
      throw new TypeError('The live segment byte bound must be a positive safe integer.')
    if (!Number.isSafeInteger(maxSweepSegments) || maxSweepSegments < 1)
      throw new TypeError('The retention sweep bound must be a positive safe integer.')
    const hook = preservationHook ?? preserve ?? defaultPreservationHook
    if (typeof hook !== 'function') throw new TypeError('The preservation hook must be callable.')
    if (audit !== undefined && typeof audit !== 'function')
      throw new TypeError('The retention audit hook must be callable.')
    this.database = database
    this.liveRoot = resolve(liveRoot)
    this.now = now
    this.preservationHook = hook
    this.auditHook = audit ?? (() => {})
    this.maxSegmentBytes = maxSegmentBytes
    this.maxSweepSegments = maxSweepSegments
    this.segmentLocks = new KeyedLock()
    this.sweepPromise = null
  }

  clock() {
    return dateMilliseconds(this.now(), 'Retention clock')
  }

  clockIso() {
    return new Date(this.clock()).toISOString()
  }

  findSegment(segmentId, scope = {}) {
    if (!validPathText(segmentId, 128))
      throw retentionError('NOT_FOUND', 'Live segment was not found.')
    const { clauses, values } = scopeClauses(scope)
    const where = ['s.id=?', ...clauses].join(' AND ')
    return this.database
      .prepare(
        `SELECT s.*,r.state AS run_state,r.recording_retention_ms
         FROM live_segments s
         JOIN live_runs r ON r.id=s.run_id AND r.workspace_id=s.workspace_id AND r.site_id=s.site_id
         WHERE ${where}`,
      )
      .get(segmentId, ...values)
  }

  requireSegment(segmentId, scope = {}) {
    const row = this.findSegment(segmentId, scope)
    if (!row) throw retentionError('NOT_FOUND', 'Live segment was not found.')
    return row
  }

  async safeSegmentPath(row) {
    if (
      !UUID.test(row.run_id) ||
      !validPathText(row.file_name, MAX_FILE_NAME_LENGTH) ||
      !LIVE_SEGMENT_FILE_PATTERN.test(row.file_name) ||
      safeSegmentIndex(row.file_name) !== row.segment_index
    )
      throw retentionError('UNSAFE_PATH')
    const root = this.liveRoot
    const runDirectory = join(root, row.run_id)
    const path = join(runDirectory, row.file_name)
    const relativePath = relative(root, path)
    if (
      !relativePath ||
      relativePath.startsWith(`..${sep}`) ||
      relativePath === '..' ||
      resolve(path) !== path ||
      relativePath.split(/[\\/]+/u).length !== 2
    )
      throw retentionError('UNSAFE_PATH')
    await assertSafeDirectory(root)
    await assertSafeDirectory(runDirectory)
    try {
      await assertRealDirectory(root)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    try {
      await assertRealDirectory(runDirectory)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    return { root, runDirectory, path }
  }

  async audit(event) {
    try {
      await this.auditHook({ ...event, occurredAt: event.occurredAt ?? this.clockIso() })
      return true
    } catch {
      return false
    }
  }

  updateState(segmentId, from, to, purgedAt = null) {
    return transaction(this.database, () => {
      const result = this.database
        .prepare(
          `UPDATE live_segments
           SET media_state=?,purged_at=?
           WHERE id=? AND media_state=?`,
        )
        .run(to, purgedAt, segmentId, from)
      return result.changes > 0
    })
  }

  async markUnavailable(row, reason) {
    if (!this.updateState(row.id, 'retained', 'unavailable')) return false
    await this.audit({
      action: 'live_recording.unavailable',
      target: row.id,
      segmentId: row.id,
      runId: row.run_id,
      workspaceId: row.workspace_id,
      siteId: row.site_id,
      state: 'unavailable',
      reason,
    })
    return true
  }

  async readSegment(segmentId, scope = {}) {
    return this.segmentLocks.run(String(segmentId), async () => {
      const row = this.requireSegment(segmentId, scope)
      if (row.media_state !== 'retained')
        throw retentionError(
          'LIVE_SEGMENT_UNAVAILABLE',
          'This live source-video segment is no longer retained.',
        )
      if (row.expires_at && Date.parse(row.expires_at) <= this.clock()) {
        const outcome = await this.purgeLocked(row, {
          automatic: true,
          reason: 'retention_expired',
        })
        if (!outcome.preserved)
          throw retentionError(
            'LIVE_SEGMENT_UNAVAILABLE',
            'This live source-video segment has expired and is no longer retained.',
          )
      }
      let verified
      try {
        const location = await this.safeSegmentPath(row)
        verified = await readVerifiedLiveSegment({
          directory: location.runDirectory,
          fileName: row.file_name,
          expectedBytes: row.bytes,
          expectedSha256: row.sha256,
          maxBytes: this.maxSegmentBytes,
          includeBytes: true,
        })
      } catch (error) {
        if (error instanceof LiveRecordingRetentionError && error.code === 'UNSAFE_PATH')
          throw error
        await this.markUnavailable(row, 'integrity_check_failed')
        throw retentionError(
          'LIVE_SEGMENT_UNAVAILABLE',
          'This live source-video segment is missing or failed its integrity check.',
        )
      }
      return {
        segmentId: row.id,
        runId: row.run_id,
        bytes: verified.bytes,
        sha256: verified.sha256,
        contentType: 'video/x-matroska',
        data: verified.data,
        expiresAt: row.expires_at,
        mediaState: row.media_state,
      }
    })
  }

  async inspectPurgeFile(location, expectedBytes) {
    let info
    try {
      info = await lstat(location.path)
    } catch (error) {
      if (error.code === 'ENOENT') return { missing: true }
      throw retentionError('PURGE_FAILED')
    }
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.nlink !== 1 ||
      !Number.isSafeInteger(info.size) ||
      info.size > this.maxSegmentBytes ||
      (expectedBytes !== undefined && info.size !== expectedBytes)
    )
      return { invalid: true }
    const handle = await open(location.path, READ_FLAGS).catch(() => null)
    if (!handle) return { invalid: true }
    try {
      const opened = await handle.stat()
      if (
        !opened.isFile() ||
        opened.dev !== info.dev ||
        opened.ino !== info.ino ||
        opened.nlink !== 1 ||
        opened.size !== info.size
      )
        return { invalid: true }
      return { info }
    } finally {
      await handle.close().catch(() => {})
    }
  }

  async purgeFile(row) {
    const location = await this.safeSegmentPath(row)
    const inspected = await this.inspectPurgeFile(location, row.bytes)
    if (inspected.missing) return 'missing'
    if (inspected.invalid) return 'invalid'
    try {
      await readVerifiedLiveSegment({
        directory: location.runDirectory,
        fileName: row.file_name,
        expectedBytes: row.bytes,
        expectedSha256: row.sha256,
        maxBytes: this.maxSegmentBytes,
      })
    } catch {
      try {
        await lstat(location.path)
        return 'invalid'
      } catch (error) {
        return error.code === 'ENOENT' ? 'missing' : 'invalid'
      }
    }
    try {
      await unlink(location.path)
      return 'purged'
    } catch (error) {
      if (error.code === 'ENOENT') return 'missing'
      throw retentionError('PURGE_FAILED')
    }
  }

  async shouldPreserve(row, reason) {
    try {
      return (
        (await this.preservationHook({
          segment: { ...row },
          reason,
          now: this.clockIso(),
        })) === true
      )
    } catch {
      await this.audit({
        action: 'live_recording.preservation_failed',
        target: row.id,
        segmentId: row.id,
        runId: row.run_id,
        workspaceId: row.workspace_id,
        siteId: row.site_id,
        state: row.media_state,
        reason: 'review_hold_check_failed',
      })
      throw retentionError(
        'PRESERVATION_UNAVAILABLE',
        'The review hold could not be checked. Recording bytes remain preserved; retry after recovery.',
      )
    }
  }

  async purgeLocked(row, { automatic = false, reason = 'operator_delete', authorize } = {}) {
    authorize?.()
    const current = this.findSegment(row.id, {
      workspaceId: row.workspace_id,
      siteId: row.site_id,
    })
    if (!current) throw retentionError('NOT_FOUND', 'Live segment was not found.')
    if (current.media_state === 'purged' || current.media_state === 'unavailable')
      return { purged: false, segmentId: current.id, state: current.media_state }
    if (current.run_state && ['starting', 'running', 'stopping'].includes(current.run_state))
      throw retentionError(
        'LIVE_RECORDING_ACTIVE',
        'Stop the live run before purging its recording.',
      )
    if (automatic && (!current.expires_at || Date.parse(current.expires_at) > this.clock()))
      return { purged: false, segmentId: current.id, state: current.media_state, skipped: true }
    const preserved =
      current.media_state === 'retained' && (await this.shouldPreserve(current, reason))
    // Authorization is checked at the durable purge decision, after waiting for
    // the segment lock and the asynchronous review-hold policy.
    authorize?.()
    if (preserved)
      return {
        purged: false,
        segmentId: current.id,
        state: 'retained',
        preserved: true,
        auditRecorded: await this.audit({
          action: 'live_recording.preserved',
          target: current.id,
          segmentId: current.id,
          runId: current.run_id,
          workspaceId: current.workspace_id,
          siteId: current.site_id,
          state: 'retained',
          reason,
        }),
      }

    if (current.media_state === 'retained') {
      if (!this.updateState(current.id, 'retained', 'purge_pending'))
        return { purged: false, segmentId: current.id, state: 'purge_pending', skipped: true }
      const auditRecorded = await this.audit({
        action: 'live_recording.purge_pending',
        target: current.id,
        segmentId: current.id,
        runId: current.run_id,
        workspaceId: current.workspace_id,
        siteId: current.site_id,
        state: 'purge_pending',
        reason,
      })
      if (!auditRecorded)
        return {
          purged: false,
          segmentId: current.id,
          state: 'purge_pending',
          pending: true,
          auditRecorded: false,
        }
    }

    let outcome
    try {
      outcome = await this.purgeFile(current)
    } catch (error) {
      await this.audit({
        action: 'live_recording.purge_failed',
        target: current.id,
        segmentId: current.id,
        runId: current.run_id,
        workspaceId: current.workspace_id,
        siteId: current.site_id,
        state: 'purge_pending',
        reason,
      })
      if (error instanceof LiveRecordingRetentionError && error.code === 'PURGE_FAILED')
        return {
          purged: false,
          segmentId: current.id,
          state: 'purge_pending',
          pending: true,
        }
      throw error
    }
    if (outcome === 'purged') {
      const purgedAt = this.clockIso()
      try {
        if (!this.updateState(current.id, 'purge_pending', 'purged', purgedAt))
          return {
            purged: false,
            segmentId: current.id,
            state: 'purge_pending',
            pending: true,
            auditRecorded: false,
          }
      } catch {
        return {
          purged: false,
          segmentId: current.id,
          state: 'purge_pending',
          pending: true,
          auditRecorded: false,
        }
      }
      const auditRecorded = await this.audit({
        action: 'live_recording.purged',
        target: current.id,
        segmentId: current.id,
        runId: current.run_id,
        workspaceId: current.workspace_id,
        siteId: current.site_id,
        state: 'purged',
        reason,
      })
      if (!auditRecorded) {
        try {
          this.updateState(current.id, 'purged', 'unavailable', purgedAt)
        } catch {
          // The durable purge-pending state remains the safe fallback if the
          // database is unavailable after the file was removed.
          return {
            purged: false,
            segmentId: current.id,
            state: 'purged',
            bytes: current.bytes,
            auditRecorded: false,
          }
        }
        return {
          purged: false,
          segmentId: current.id,
          state: 'unavailable',
          bytes: 0,
          auditRecorded: false,
        }
      }
      return {
        purged: true,
        segmentId: current.id,
        state: 'purged',
        bytes: current.bytes,
      }
    }
    let unavailable = false
    try {
      unavailable = this.updateState(current.id, 'purge_pending', 'unavailable')
    } catch {
      return { purged: false, segmentId: current.id, state: 'purge_pending', pending: true }
    }
    if (unavailable) {
      const auditRecorded = await this.audit({
        action: 'live_recording.unavailable',
        target: current.id,
        segmentId: current.id,
        runId: current.run_id,
        workspaceId: current.workspace_id,
        siteId: current.site_id,
        state: 'unavailable',
        reason: outcome === 'missing' ? 'file_missing' : 'file_invalid',
      })
      return {
        purged: false,
        segmentId: current.id,
        state: 'unavailable',
        auditRecorded,
      }
    }
    return { purged: false, segmentId: current.id, state: 'unavailable' }
  }

  async purgeSegment(segmentId, { confirmed = false, authorize, ...scope } = {}) {
    if (confirmed !== true)
      throw retentionError(
        'CONFIRMATION_REQUIRED',
        'Explicit live recording purge confirmation is required.',
      )
    const row = this.requireSegment(segmentId, scope)
    if (row.media_state === 'purged' || row.media_state === 'unavailable')
      throw retentionError(
        'LIVE_SEGMENT_UNAVAILABLE',
        'This live source-video segment is no longer retained.',
      )
    return this.segmentLocks.run(String(segmentId), () =>
      this.purgeLocked(row, { reason: 'operator_delete', authorize }),
    )
  }

  deleteSegment(segmentId, options = {}) {
    return this.purgeSegment(segmentId, options)
  }

  storageProjection(scope = {}) {
    const { clauses, values } = scopeClauses(scope)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.database
      .prepare(
        `SELECT media_state, count(*) AS segments, COALESCE(sum(bytes),0) AS bytes
         FROM live_segments s ${where}
         GROUP BY media_state`,
      )
      .all(...values)
    const projection = Object.fromEntries(
      LIVE_RECORDING_MEDIA_STATES.flatMap((state) => [
        [`${state}Segments`, 0],
        [`${state}Bytes`, 0],
      ]),
    )
    for (const row of rows) {
      if (!LIVE_RECORDING_MEDIA_STATES.includes(row.media_state)) continue
      projection[`${row.media_state}Segments`] = Number(row.segments)
      projection[`${row.media_state}Bytes`] = Number(row.bytes)
    }
    projection.totalSegments = LIVE_RECORDING_MEDIA_STATES.reduce(
      (sum, state) => sum + projection[`${state}Segments`],
      0,
    )
    projection.totalBytes = LIVE_RECORDING_MEDIA_STATES.reduce(
      (sum, state) => sum + projection[`${state}Bytes`],
      0,
    )
    projection.storedSegments = projection.retainedSegments + projection.purge_pendingSegments
    projection.storedBytes = projection.retainedBytes + projection.purge_pendingBytes
    projection.accountedSegments = projection.storedSegments + projection.unavailableSegments
    projection.accountedBytes = projection.storedBytes + projection.unavailableBytes
    return projection
  }

  sweep(options = {}) {
    if (this.sweepPromise) return this.sweepPromise
    this.sweepPromise = this.runSweep(options).finally(() => {
      this.sweepPromise = null
    })
    return this.sweepPromise
  }

  sweepDue(options = {}) {
    return this.sweep(options)
  }

  async runSweep({ workspaceId, siteId, limit = this.maxSweepSegments } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > this.maxSweepSegments)
      throw new RangeError('Retention sweep limit is outside the bounded range.')
    const now = this.clock()
    const at = new Date(now).toISOString()
    const scope = scopeClauses({ workspaceId, siteId })
    const clauses = [
      `s.media_state IN ('retained','purge_pending')`,
      's.expires_at IS NOT NULL',
      's.expires_at <= ?',
      ...scope.clauses,
    ]
    const rows = this.database
      .prepare(
        `SELECT s.*,r.state AS run_state,r.recording_retention_ms
         FROM live_segments s
         JOIN live_runs r ON r.id=s.run_id AND r.workspace_id=s.workspace_id AND r.site_id=s.site_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY s.expires_at,s.id
         LIMIT ?`,
      )
      .all(at, ...scope.values, limit)
    const result = {
      result: 'completed',
      scanned: rows.length,
      purged: 0,
      preserved: 0,
      unavailable: 0,
      pending: 0,
      skipped: 0,
      truncated: rows.length === limit,
      at,
    }
    for (const row of rows) {
      let outcome
      try {
        outcome = await this.segmentLocks.run(String(row.id), () =>
          this.purgeLocked(row, { automatic: true, reason: 'retention_expired' }),
        )
      } catch (error) {
        if (
          error instanceof LiveRecordingRetentionError &&
          ['UNSAFE_PATH', 'PRESERVATION_UNAVAILABLE'].includes(error.code)
        ) {
          result.pending++
          continue
        }
        throw error
      }
      if (outcome.purged) result.purged++
      else if (outcome.preserved) result.preserved++
      else if (outcome.state === 'unavailable') result.unavailable++
      else if (outcome.pending) result.pending++
      else result.skipped++
    }
    return result
  }
}

export function createLiveRecordingRetention(options) {
  return new LiveRecordingRetention(options)
}
