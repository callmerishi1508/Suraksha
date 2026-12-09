import { constants } from 'node:fs'
import { access, lstat, mkdir, open, readdir, realpath } from 'node:fs/promises'
import { cpus } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { transaction, appendAudit } from './database.mjs'
import { RtspPngDecoder } from './rtsp-decoder.mjs'
import {
  LiveRecorder,
  DEFAULT_LIVE_RECORDER_LIMITS,
  LIVE_SEGMENT_FILE_PATTERN,
  inspectLiveSegment,
  readVerifiedLiveSegment,
} from './live-recorder.mjs'
import { LiveTracker, LIVE_TRACKER_LIMITATIONS } from './live-tracker.mjs'
import { SEMANTIC_DETECTOR_VERSION, SemanticDetector } from './semantic-detector.mjs'
import {
  LiveRecordingRetention,
  LiveRecordingRetentionError,
  normalizeRetentionMs,
  retentionExpiresAt,
  snapshotSiteLiveRecordingRetention,
} from './live-recording-retention.mjs'

const MIN_CADENCE_MS = 250
const MAX_CADENCE_MS = 5000
const MAX_POLYGON_POINTS = 16
const MAX_ACTIVE_RUNS = 4
const MAX_LATENCY_SAMPLES = 256
const LIVE_STALE_MS = 5000
const LIVE_INFERENCE_TIMEOUT_MS = 5000
const LIVE_PROCESSING_STOP_WAIT_MS = 1000
const MIN_LIVE_RETENTION_MS = 60_000
const MAX_LIVE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const INFERENCE_TIMEOUT = Symbol('live inference timeout')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
const ORPHAN_META_SUFFIX = '.orphan.json'
const ORPHAN_META_FORMAT = 'suraksha-live-orphan'
const MAX_ORPHAN_META_BYTES = 16384
const SAFE_RUNTIME_CODES = new Set([
  'SEMANTIC_MODEL_UNAVAILABLE',
  'SEMANTIC_MODEL_LOAD_FAILED',
  'SEMANTIC_FRAME_INVALID',
  'SEMANTIC_FRAME_DIMENSIONS',
])
const runtimeCode = (error, fallback) =>
  SAFE_RUNTIME_CODES.has(error?.code) ? error.code : fallback
const iso = (value) => new Date(value).toISOString()

async function boundedInference(operation) {
  let timeout
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((resolve) => {
        timeout = setTimeout(() => resolve(INFERENCE_TIMEOUT), LIVE_INFERENCE_TIMEOUT_MS)
        timeout.unref?.()
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

function waitForProcessing(job) {
  if (!job.processing) return Promise.resolve()
  return new Promise((resolve) => {
    let interval
    const timeout = setTimeout(() => {
      clearInterval(interval)
      resolve()
    }, LIVE_PROCESSING_STOP_WAIT_MS)
    timeout.unref?.()
    interval = setInterval(() => {
      if (!job.processing) {
        clearTimeout(timeout)
        clearInterval(interval)
        resolve()
      }
    }, 10)
    interval.unref?.()
  })
}

export class LiveAnalysisError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message)
    Object.assign(this, { status, code, headers })
  }
}

const fail = (status, code, message, headers) => {
  throw new LiveAnalysisError(status, code, message, headers)
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value)

function fields(body, keys) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !keys.includes(key))
  )
    fail(400, 'INVALID_BODY', 'Only the documented live-analysis fields are accepted.')
}

function text(value, minimum, maximum, message) {
  if (
    typeof value !== 'string' ||
    [...value.trim()].length < minimum ||
    [...value.trim()].length > maximum ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
    fail(400, 'INVALID_BODY', message)
  return value.trim()
}

function cadence(value) {
  if (!Number.isSafeInteger(value) || value < MIN_CADENCE_MS || value > MAX_CADENCE_MS)
    fail(
      400,
      'INVALID_CADENCE',
      `Live inference cadence must be between ${MIN_CADENCE_MS} and ${MAX_CADENCE_MS}ms.`,
    )
  return value
}

function polygon(value) {
  if (
    !Array.isArray(value) ||
    value.length < 3 ||
    value.length > MAX_POLYGON_POINTS ||
    value.some(
      (point) =>
        !point ||
        !finite(point.x) ||
        !finite(point.y) ||
        point.x < 0 ||
        point.x > 1 ||
        point.y < 0 ||
        point.y > 1,
    )
  )
    fail(400, 'INVALID_POLYGON', 'Live review polygon must contain bounded normalized points.')
  return value.map((point) => ({ x: point.x, y: point.y }))
}

function contains(point, shape) {
  let inside = false
  for (let index = 0, previous = shape.length - 1; index < shape.length; previous = index++) {
    const current = shape[index]
    const prior = shape[previous]
    const intersects =
      current.y > point.y !== prior.y > point.y &&
      point.x < ((prior.x - current.x) * (point.y - current.y)) / (prior.y - current.y) + current.x
    if (intersects) inside = !inside
  }
  return inside
}

function percentile(values, fraction) {
  if (!values.length) return 0
  const sorted = [...values].sort((first, second) => first - second)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))]
}

function boundedList(values, value, maximum = MAX_LATENCY_SAMPLES) {
  values.push(value)
  if (values.length > maximum) values.splice(0, values.length - maximum)
}

function compactDetection(detection) {
  return {
    id: detection.id,
    frameId: detection.frameId,
    category: detection.category,
    bbox: detection.bbox,
    trackId: detection.trackId ?? null,
    uncertainty: detection.uncertainty,
  }
}

function compactTrack(track) {
  return {
    id: track.id,
    category: track.category,
    bbox: track.bbox,
    confidence: track.confidence,
    state: track.state,
    quality: track.quality,
    trajectory: track.trajectory,
    firstObservedAt: track.firstObservedAt,
    lastObservedAt: track.lastObservedAt,
  }
}

export function liveRouteMethods(path) {
  if (/^\/api\/network-sources\/[^/]+\/live-start$/.test(path)) return ['POST']
  if (/^\/api\/network-sources\/[^/]+\/live-stop$/.test(path)) return ['POST']
  if (/^\/api\/network-sources\/[^/]+\/live-analysis$/.test(path)) return ['GET']
  if (/^\/api\/live-recordings\/[^/]+$/.test(path)) return ['GET']
  if (/^\/api\/live-recordings\/[^/]+\/delete$/.test(path)) return ['POST']
  if (/^\/api\/sites\/[^/]+\/live-recording-retention$/.test(path)) return ['GET', 'PUT']
  return null
}

export class LiveAnalysisService {
  constructor({
    database,
    databasePath,
    streams,
    now = Date.now,
    ffmpegPath,
    semanticFactory,
    semanticModelPath,
    liveDecoderFactory,
    liveRecorderFactory,
    liveRoot,
    liveLimits = {},
  }) {
    this.database = database
    this.streams = streams
    this.now = now
    this.ffmpegPath = ffmpegPath || null
    this.semanticFactory =
      semanticFactory || (() => new SemanticDetector({ modelPath: semanticModelPath }))
    this.decoderFactory = liveDecoderFactory || ((options) => new RtspPngDecoder(options))
    this.recorderFactory = liveRecorderFactory || ((options) => new LiveRecorder(options))
    this.liveRoot = resolve(
      liveRoot ??
        (databasePath === ':memory:'
          ? join(process.env.TMPDIR || '/tmp', `suraksha-live-${randomUUID()}`)
          : join(dirname(resolve(databasePath)), 'live-recordings')),
    )
    this.limits = {
      maxActive: MAX_ACTIVE_RUNS,
      maxDurationMs: DEFAULT_LIVE_RECORDER_LIMITS.maxDurationMs,
      segmentSeconds: DEFAULT_LIVE_RECORDER_LIMITS.segmentSeconds,
      maxBytes: DEFAULT_LIVE_RECORDER_LIMITS.maxBytes,
      ...liveLimits,
    }
    if (
      !Number.isSafeInteger(this.limits.maxActive) ||
      this.limits.maxActive < 1 ||
      this.limits.maxActive > MAX_ACTIVE_RUNS ||
      !Number.isSafeInteger(this.limits.maxDurationMs) ||
      this.limits.maxDurationMs < 1 ||
      !Number.isSafeInteger(this.limits.segmentSeconds) ||
      this.limits.segmentSeconds < 1 ||
      !Number.isSafeInteger(this.limits.maxBytes) ||
      this.limits.maxBytes < 1
    )
      throw new Error('Invalid live-analysis limits.')
    this.active = new Map()
    this.starting = new Set()
    this.closed = false
    this.retention = new LiveRecordingRetention({
      database,
      liveRoot: this.liveRoot,
      now,
      maxSegmentBytes: this.limits.maxBytes,
      preservationHook: ({ segment }) => this.hasIncidentRetentionHold(segment),
      audit: (event) => {
        const run = this.database
          .prepare('SELECT created_by FROM live_runs WHERE id=? AND workspace_id=?')
          .get(event.runId, event.workspaceId)
        if (!run) return
        appendAudit(this.database, {
          workspaceId: event.workspaceId,
          userId: run.created_by,
          actor: 'Live recording retention',
          action: event.action,
          target: event.target,
          details: `Live recording ${event.state || 'state'}: ${event.reason || 'retention lifecycle'}.`,
          occurredAt: event.occurredAt,
        })
      },
    })
    this.retentionSweepIntervalMs = liveLimits.retentionSweepIntervalMs ?? 60_000
    if (!Number.isSafeInteger(this.retentionSweepIntervalMs) || this.retentionSweepIntervalMs < 10)
      throw new Error('Invalid live retention sweep interval.')
    this.retentionSweepTimer = null
    this.orphanReconciliation = {
      status: 'pending',
      discovered: 0,
      changed: 0,
      unresolved: 0,
      reasons: [],
      checkedAt: null,
    }
    this.ready = this.initialize()
    this.ready.catch(() => {})
  }

  orphanMetadataPath(runDirectory, fileName) {
    return join(runDirectory, `${fileName}${ORPHAN_META_SUFFIX}`)
  }

  async openOrphanMetadata(path, writable = false) {
    const directory = dirname(path)
    const parent = await lstat(directory)
    if (
      !parent.isDirectory() ||
      parent.isSymbolicLink() ||
      resolve(await realpath(directory)) !== directory
    )
      throw new Error('Unsafe orphan metadata directory.')
    const before = await lstat(path).catch((error) => {
      if (writable && error.code === 'ENOENT') return null
      throw error
    })
    if (
      before &&
      (!before.isFile() ||
        before.isSymbolicLink() ||
        before.nlink !== 1 ||
        before.size > MAX_ORPHAN_META_BYTES)
    )
      throw new Error('Unsafe orphan metadata file.')
    const flags =
      (writable ? constants.O_RDWR : constants.O_RDONLY) |
      (constants.O_NOFOLLOW ?? 0) |
      (before ? 0 : constants.O_CREAT | constants.O_EXCL)
    const handle = await open(path, flags, 0o600)
    try {
      const opened = await handle.stat()
      const current = await lstat(path)
      const currentParent = await lstat(directory)
      if (
        !opened.isFile() ||
        opened.nlink !== 1 ||
        opened.size > MAX_ORPHAN_META_BYTES ||
        current.isSymbolicLink() ||
        current.nlink !== 1 ||
        current.dev !== opened.dev ||
        current.ino !== opened.ino ||
        (before && (before.dev !== opened.dev || before.ino !== opened.ino)) ||
        currentParent.isSymbolicLink() ||
        currentParent.dev !== parent.dev ||
        currentParent.ino !== parent.ino ||
        resolve(await realpath(directory)) !== directory
      )
        throw new Error('Orphan metadata changed during open.')
      return handle
    } catch (error) {
      await handle.close().catch(() => {})
      throw error
    }
  }

  async readOrphanMetadata(path) {
    const handle = await this.openOrphanMetadata(path)
    try {
      const buffer = Buffer.alloc(MAX_ORPHAN_META_BYTES + 1)
      let size = 0
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size)
        if (!bytesRead) break
        size += bytesRead
      }
      if (size > MAX_ORPHAN_META_BYTES) throw new Error('Orphan metadata exceeds its bound.')
      return JSON.parse(buffer.subarray(0, size).toString('utf8'))
    } finally {
      await handle.close()
    }
  }

  async writeOrphanMetadata(path, metadata) {
    const bytes = Buffer.from(`${JSON.stringify(metadata, null, 2)}\n`)
    if (bytes.length > MAX_ORPHAN_META_BYTES) throw new Error('Orphan metadata exceeds its bound.')
    const handle = await this.openOrphanMetadata(path, true)
    try {
      await handle.writeFile(bytes)
      await handle.truncate(bytes.length)
      await handle.sync()
    } finally {
      await handle.close()
    }
  }

  recordOrphanAudit(runId, fileName, action, details) {
    try {
      const run = this.database
        .prepare('SELECT workspace_id,created_by FROM live_runs WHERE id=?')
        .get(runId)
      if (!run) return
      appendAudit(this.database, {
        workspaceId: run.workspace_id,
        userId: run.created_by,
        actor: 'Live recording reconciliation',
        action,
        target: fileName,
        details,
        occurredAt: iso(this.now()),
      })
    } catch {
      // The sidecar remains the durable recovery record when audit storage is unavailable.
    }
  }

  async reconcileOrphans() {
    const result = {
      status: 'clean',
      discovered: 0,
      changed: 0,
      unresolved: 0,
      reasons: [],
      checkedAt: iso(this.now()),
    }
    const reasons = new Set()
    try {
      const referenced = new Set(
        this.database
          .prepare(
            `SELECT run_id,file_name FROM live_segments
             WHERE media_state IN ('retained','purge_pending')`,
          )
          .all()
          .map((row) => `${row.run_id}/${row.file_name}`),
      )
      const runDirectories = await readdir(this.liveRoot, { withFileTypes: true })
      for (const runDirectoryEntry of runDirectories) {
        if (
          !runDirectoryEntry.isDirectory() ||
          runDirectoryEntry.isSymbolicLink() ||
          !UUID.test(runDirectoryEntry.name)
        )
          continue
        const runDirectory = join(this.liveRoot, runDirectoryEntry.name)
        const entries = await readdir(runDirectory, { withFileTypes: true })
        const sidecars = new Set(
          entries
            .filter(
              (entry) =>
                entry.isFile() &&
                !entry.isSymbolicLink() &&
                entry.name.endsWith(ORPHAN_META_SUFFIX),
            )
            .map((entry) => entry.name.slice(0, -ORPHAN_META_SUFFIX.length)),
        )
        for (const entry of entries) {
          if (
            !entry.isFile() ||
            entry.isSymbolicLink() ||
            !LIVE_SEGMENT_FILE_PATTERN.test(entry.name) ||
            referenced.has(`${runDirectoryEntry.name}/${entry.name}`)
          )
            continue
          const metadataPath = this.orphanMetadataPath(runDirectory, entry.name)
          let inspected
          try {
            inspected = await inspectLiveSegment({
              directory: runDirectory,
              fileName: entry.name,
              maxBytes: this.limits.maxBytes,
            })
          } catch {
            reasons.add('unverified_orphan_media')
            result.unresolved++
            continue
          }
          let previous = null
          try {
            previous = await this.readOrphanMetadata(metadataPath)
          } catch {
            // A missing or malformed sidecar is repaired from the actual media bytes.
          }
          const changed =
            !previous ||
            previous.bytes !== inspected.bytes ||
            previous.sha256 !== inspected.sha256 ||
            previous.fileName !== entry.name ||
            previous.runId !== runDirectoryEntry.name
          const metadata = changed
            ? {
                format: ORPHAN_META_FORMAT,
                version: 1,
                state: previous ? 'changed' : 'unresolved',
                runId: runDirectoryEntry.name,
                fileName: entry.name,
                bytes: inspected.bytes,
                sha256: inspected.sha256,
                discoveredAt: previous?.discoveredAt ?? result.checkedAt,
                lastSeenAt: result.checkedAt,
                reason: previous
                  ? 'orphan_media_changed_after_previous_reconciliation'
                  : 'database_metadata_missing_after_recording_publication',
              }
            : previous
          if (changed) {
            try {
              await this.writeOrphanMetadata(metadataPath, metadata)
            } catch {
              reasons.add('orphan_metadata_unsafe')
              result.unresolved++
              sidecars.delete(entry.name)
              continue
            }
            if (previous) result.changed++
            else result.discovered++
            this.recordOrphanAudit(
              runDirectoryEntry.name,
              entry.name,
              previous ? 'live_recording.orphan_changed' : 'live_recording.orphan_discovered',
              previous
                ? 'An unindexed live recording changed after reconciliation; media was preserved and remains unresolved.'
                : 'A live recording file had no database segment metadata after startup; media was preserved and remains unresolved.',
            )
          }
          sidecars.delete(entry.name)
          result.unresolved++
        }
        for (const orphanName of sidecars) {
          reasons.add('orphan_metadata_without_media')
          result.unresolved++
          const metadataPath = this.orphanMetadataPath(runDirectory, orphanName)
          try {
            const metadata = await this.readOrphanMetadata(metadataPath)
            if (metadata?.runId !== runDirectoryEntry.name) reasons.add('orphan_metadata_invalid')
          } catch {
            reasons.add('orphan_metadata_invalid')
          }
        }
      }
    } catch {
      result.status = 'unavailable'
      reasons.add('reconciliation_scan_failed')
    }
    if (result.unresolved || reasons.size) result.status = 'attention'
    result.reasons = [...reasons]
    this.orphanReconciliation = result
    return result
  }

  orphanStatus() {
    return { ...this.orphanReconciliation, reasons: [...this.orphanReconciliation.reasons] }
  }

  recordingHealth(siteId, workspaceId) {
    const runs = this.database
      .prepare(
        `SELECT count(*) AS total,
           COALESCE(sum(CASE WHEN state IN ('starting','running','stopping') THEN 1 ELSE 0 END),0) AS active
         FROM live_runs WHERE site_id=? AND workspace_id=?`,
      )
      .get(siteId, workspaceId)
    const segments = this.database
      .prepare(
        `SELECT media_state,count(*) AS count,COALESCE(sum(bytes),0) AS bytes
         FROM live_segments WHERE site_id=? AND workspace_id=? GROUP BY media_state`,
      )
      .all(siteId, workspaceId)
    const byState = Object.fromEntries(segments.map((row) => [row.media_state, row]))
    return {
      runs: Number(runs.total),
      activeRuns: Number(runs.active),
      retainedSegments: Number(byState.retained?.count ?? 0),
      retainedBytes: Number(byState.retained?.bytes ?? 0),
      purgePendingSegments: Number(byState.purge_pending?.count ?? 0),
      unavailableSegments: Number(byState.unavailable?.count ?? 0),
      orphanReconciliation: this.orphanStatus(),
    }
  }

  async initialize() {
    transaction(this.database, () => {
      const at = iso(this.now())
      for (const run of this.database
        .prepare(
          "SELECT id,workspace_id,created_by FROM live_runs WHERE state IN ('starting','running','stopping')",
        )
        .all()) {
        this.database
          .prepare(
            "UPDATE live_runs SET state='failed',stopped_at=?,reason='server_restart' WHERE id=? AND workspace_id=?",
          )
          .run(at, run.id, run.workspace_id)
        appendAudit(this.database, {
          workspaceId: run.workspace_id,
          userId: run.created_by,
          actor: 'Live analysis service',
          action: 'live_analysis.interrupted',
          target: run.id,
          details:
            'Interrupted an active live run during server restart; decoder and recording were not resumed.',
          occurredAt: at,
        })
      }
    })
    await mkdir(this.liveRoot, { recursive: true, mode: 0o700 })
    await this.retention.sweepDue()
    await this.reconcileOrphans()
    if (!this.closed) {
      this.retentionSweepTimer = setInterval(
        () => this.retention.sweepDue().catch(() => {}),
        this.retentionSweepIntervalMs,
      )
      this.retentionSweepTimer.unref?.()
    }
  }

  member(session, admin = false) {
    return this.streams.member(session, admin)
  }

  hasIncidentRetentionHold(segment) {
    return Boolean(
      this.database
        .prepare(
          `SELECT 1
           FROM live_situations
           WHERE run_id=? AND state IN ('new','acknowledged','investigating')
           LIMIT 1`,
        )
        .get(segment.run_id),
    )
  }

  source(id, session) {
    return this.streams.source(id, session)
  }

  audit(job, action, details) {
    appendAudit(this.database, {
      workspaceId: job.workspaceId,
      userId: job.member.user_id,
      actor: job.member.name,
      action,
      target: job.id,
      details,
      occurredAt: iso(this.now()),
    })
  }

  config(body) {
    return {
      cadenceMs: cadence(body.cadenceMs),
      polygon: polygon(body.polygon),
      recordingAuthorized: body.recordingAuthorized === true,
    }
  }

  limitsFor(job) {
    return {
      maxQueueDepth: 1,
      maxDurationMs: this.limits.maxDurationMs,
      maxRecordingBytes: this.limits.maxBytes,
      staleFrameMs: job.staleFrameMs,
    }
  }

  metrics(job) {
    const elapsed = job.startedAtMs === null ? 0 : Math.max(0, this.now() - job.startedAtMs)
    const inferenceTotal = job.inferenceLatencies.reduce((sum, value) => sum + value, 0)
    const trackingTotal = job.trackingLatencies.reduce((sum, value) => sum + value, 0)
    const cpu = process.cpuUsage(job.cpuStarted)
    const cpuMs = (cpu.user + cpu.system) / 1000
    return {
      processedFrames: job.processedFrames,
      decodedFrames: job.decodedFrames,
      inferenceFps: elapsed ? (job.processedFrames * 1000) / elapsed : 0,
      averageInferenceMs: job.inferenceLatencies.length
        ? inferenceTotal / job.inferenceLatencies.length
        : 0,
      p95InferenceMs: percentile(job.inferenceLatencies, 0.95),
      averageTrackingMs: job.trackingLatencies.length
        ? trackingTotal / job.trackingLatencies.length
        : 0,
      p95TrackingMs: percentile(job.trackingLatencies, 0.95),
      averageEndToEndMs: job.endToEndLatencies.length
        ? job.endToEndLatencies.reduce((sum, value) => sum + value, 0) /
          job.endToEndLatencies.length
        : 0,
      p95EndToEndMs: percentile(job.endToEndLatencies, 0.95),
      queueDepth: job.queue.length + (job.processing ? 1 : 0),
      droppedFrames: job.droppedFrames,
      staleFrames: job.staleFrames,
      reconnects: job.reconnects,
      trackingLosses: job.trackingLosses,
      rssBytes: process.memoryUsage().rss,
      cpuPercent: elapsed ? (cpuMs / elapsed / Math.max(1, cpus().length)) * 100 : 0,
      decodeAgeMs:
        job.lastDecodedAtMs === null ? null : Math.max(0, this.now() - job.lastDecodedAtMs),
      runtime: job.detector?.runtime || 'unmeasured',
      provider: job.detector?.runtime || 'unmeasured',
      modelInferenceMs: inferenceTotal,
      elapsedMs: elapsed,
    }
  }

  recording(job) {
    const status = job.recorder?.status() || {
      state: 'unavailable',
      bytes: 0,
      segments: 0,
      reason: 'not_started',
    }
    return { ...status, retentionMs: job.recordingRetentionMs ?? null }
  }

  limitations(job) {
    return [
      ...LIVE_TRACKER_LIMITATIONS,
      'Live inference consumes bounded PNG samples from a separate decoder; it is not full-rate sensor inference.',
      'Original source-video segments are packet copies with receipt-time hashes; they are not legal authenticity or chain-of-custody certification.',
      'Temporary IDs are source-local and are never silently reused after loss, reset, reconnect or ambiguity.',
      ...(job.recordingFailure
        ? [`Original source-video recording failed: ${job.recordingFailure}.`]
        : []),
    ]
  }

  serialize(job, includeSnapshot = true) {
    const metrics = this.metrics(job)
    const result = {
      sourceId: job.sourceId,
      runId: job.id,
      state: job.state,
      reason: job.reason,
      config: { cadenceMs: job.config.cadenceMs },
      metrics,
      tracks: job.tracks.map(compactTrack),
      detections: job.detections.map(compactDetection),
      recording: this.recording(job),
      limitations: this.limitations(job),
      limits: this.limitsFor(job),
    }
    if (includeSnapshot && job.snapshot) result.snapshot = job.snapshot
    return result
  }

  persistRun(job, state = job.state, reason = job.reason, latest = null) {
    const metrics = JSON.stringify(this.metrics(job))
    const latestJson = latest
      ? JSON.stringify({
          sequence: latest.sequence,
          receivedAt: latest.receivedAt,
          completedAt: latest.completedAt,
          width: latest.width,
          height: latest.height,
          tracks: job.tracks.slice(0, 32).map((track) => ({
            ...compactTrack(track),
            trajectory: track.trajectory.slice(-12),
          })),
          detections: job.detections.slice(0, 64).map(compactDetection),
        })
      : null
    this.database
      .prepare(
        'UPDATE live_runs SET state=?,metrics_json=?,latest_json=?,stopped_at=?,reason=? WHERE id=? AND workspace_id=?',
      )
      .run(
        state,
        metrics,
        latestJson,
        ['completed', 'failed', 'canceled'].includes(state) ? iso(this.now()) : null,
        reason,
        job.id,
        job.workspaceId,
      )
  }

  // Called only inside the frame transaction, together with its run snapshot.
  insertEvent(job, kind, trackId, occurredAt, payload, situation = false) {
    const eventId = randomUUID()
    const eventIndex = job.eventIndex++
    const eventPayload = {
      recordType: 'live_event',
      layer: 'interpretation',
      kind,
      trackId: trackId || null,
      occurredAt,
      payload,
      uncertainty: {
        status: 'measured',
        confidence: null,
        reasons: [
          'This live event is derived from a bounded detector and anonymous same-source track; it does not establish identity, intent or safety.',
        ],
      },
    }
    this.database
      .prepare(
        `INSERT INTO live_events
           (id,run_id,workspace_id,site_id,source_id,event_index,kind,track_id,occurred_at,payload_json,created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        eventId,
        job.id,
        job.workspaceId,
        job.siteId,
        job.sourceId,
        eventIndex,
        kind,
        trackId || null,
        occurredAt,
        JSON.stringify(eventPayload),
        iso(this.now()),
      )
    if (situation) {
      const situationId = `live-situation-${randomUUID()}`
      this.database
        .prepare(
          `INSERT INTO live_situations
             (id,run_id,event_id,workspace_id,site_id) VALUES(?,?,?,?,?)`,
        )
        .run(situationId, job.id, eventId, job.workspaceId, job.siteId)
      this.audit(
        job,
        'live_situation.created',
        `Created live review lead ${situationId} from a measured anonymous track event; human review is required.`,
      )
    }
    return eventId
  }

  async persistSegment(job, segment) {
    try {
      const expiresAt = retentionExpiresAt(segment.endedAt, job.recordingRetentionMs)
      transaction(this.database, () => {
        const existing = this.database
          .prepare('SELECT * FROM live_segments WHERE run_id=? AND segment_index=?')
          .get(job.id, segment.index)
        if (existing) {
          if (
            existing.workspace_id !== job.workspaceId ||
            existing.site_id !== job.siteId ||
            existing.file_name !== segment.fileName ||
            existing.bytes !== segment.bytes ||
            existing.sha256 !== segment.sha256 ||
            existing.started_at !== segment.startedAt ||
            existing.ended_at !== segment.endedAt ||
            existing.expires_at !== expiresAt
          )
            throw new Error('Conflicting live segment metadata.')
          return
        }
        this.database
          .prepare(
            `INSERT INTO live_segments
             (id,run_id,workspace_id,site_id,segment_index,file_name,bytes,sha256,started_at,ended_at,expires_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            randomUUID(),
            job.id,
            job.workspaceId,
            job.siteId,
            segment.index,
            segment.fileName,
            segment.bytes,
            segment.sha256,
            segment.startedAt,
            segment.endedAt,
            expiresAt,
          )
      })
    } catch {
      job.recordingFailure = 'segment_metadata_persist_failed'
      void this.stop(job, 'recording_metadata_failed', true).catch(() => {})
    }
  }

  async verifySegment(runId, segment, includeBytes = false) {
    if (!UUID.test(runId)) return null
    try {
      if (!includeBytes) {
        const verified = await this.retention.readSegment(segment.id, {
          workspaceId: segment.workspace_id,
          siteId: segment.site_id,
        })
        return { bytes: verified.bytes, sha256: verified.sha256 }
      }
      return await readVerifiedLiveSegment({
        directory: join(this.liveRoot, runId),
        fileName: segment.file_name,
        expectedBytes: segment.bytes,
        expectedSha256: segment.sha256,
        maxBytes: this.limits.maxBytes,
        includeBytes,
      })
    } catch {
      return null
    }
  }

  async segment(id, session) {
    const row = this.database
      .prepare(
        `SELECT s.id,s.run_id,s.file_name,s.bytes,s.sha256
         FROM live_segments s
         JOIN live_runs r ON r.id=s.run_id AND r.workspace_id=s.workspace_id AND r.site_id=s.site_id
         JOIN sources src ON src.id=r.source_id AND src.site_id=r.site_id
         WHERE s.id=? AND s.workspace_id=? AND r.workspace_id=?`,
      )
      .get(id, session.workspace_id, session.workspace_id)
    if (!row) fail(404, 'NOT_FOUND', 'Record not found.')
    try {
      const verified = await this.retention.readSegment(id, { workspaceId: session.workspace_id })
      return { bytes: verified.data, contentType: verified.contentType }
    } catch (error) {
      if (error instanceof LiveRecordingRetentionError)
        fail(error.status, error.code, error.message)
      throw error
    }
  }

  async deleteSegment(id, session, body) {
    const member = this.member(session, true)
    fields(body, ['confirmed'])
    if (body.confirmed !== true)
      fail(400, 'CONFIRMATION_REQUIRED', 'Explicit recording deletion confirmation is required.')
    try {
      const segment = this.retention.requireSegment(id, { workspaceId: session.workspace_id })
      transaction(this.database, () =>
        appendAudit(this.database, {
          workspaceId: session.workspace_id,
          userId: member.user_id,
          actor: member.name,
          action: 'live_recording.deletion_requested',
          target: segment.id,
          details:
            'Requested explicit recording deletion; review holds, live authority and verified media determine the outcome.',
          occurredAt: iso(this.now()),
        }),
      )
      const result = await this.retention.deleteSegment(id, {
        confirmed: body.confirmed,
        workspaceId: session.workspace_id,
        authorize: () => this.member(session, true),
      })
      return {
        deleted: result.purged,
        segmentId: result.segmentId,
        bytes: result.bytes ?? 0,
        state: result.state,
        pending: result.pending === true,
        preserved: result.preserved === true,
        auditRecorded: result.auditRecorded !== false,
      }
    } catch (error) {
      if (error instanceof LiveRecordingRetentionError)
        fail(error.status, error.code, error.message)
      throw error
    }
  }

  async processFrame(job, frame) {
    const decoderGeneration = frame.decoderGeneration
    if (job.stopping || this.closed || decoderGeneration !== job.decoderGeneration) return
    if (this.now() - frame.receivedAt > job.staleFrameMs) {
      job.staleFrames++
      return
    }
    const startedAt = this.now()
    const observedAt = iso(frame.receivedAt)
    const frameId = `live-${job.id}-${frame.sequence}`
    const inferenceStarted = performance.now()
    let detectionResult
    try {
      detectionResult = await boundedInference(() =>
        job.detector.detect({
          bytes: frame.bytes,
          frameId,
          sourceId: job.sourceId,
          receivedAt: observedAt,
        }),
      )
    } catch (error) {
      if (job.stopping || this.closed || decoderGeneration !== job.decoderGeneration) return
      job.failureCode = runtimeCode(error, 'inference_failed')
      job.reason = job.failureCode
      void this.stop(job, job.failureCode, true).catch(() => {})
      return
    }
    if (job.stopping || this.closed || decoderGeneration !== job.decoderGeneration) return
    if (!this.streams.authorized(job.stream)) {
      void this.stop(job, 'authorization_or_lease_ended', true).catch(() => {})
      return
    }
    if (detectionResult === INFERENCE_TIMEOUT) {
      job.failureCode = 'inference_timeout'
      job.reason = job.failureCode
      void this.stop(job, job.failureCode, true).catch(() => {})
      return
    }
    const inferenceMs = performance.now() - inferenceStarted
    boundedList(job.inferenceLatencies, inferenceMs)
    const trackingStarted = performance.now()
    let tracked
    try {
      tracked = job.tracker.observe({
        detections: detectionResult.detections,
        frameId,
        observedAt,
      })
    } catch {
      job.failureCode = 'tracking_failed'
      job.reason = job.failureCode
      void this.stop(job, job.failureCode, true).catch(() => {})
      return
    }
    boundedList(job.trackingLatencies, performance.now() - trackingStarted)
    const completedAt = iso(this.now())
    // Stage the publication state. A failed write stops this tracker; neither
    // partial incidents nor an uncommitted overlay are exposed to the operator.
    const next = {
      ...job,
      processedFrames: job.processedFrames + 1,
      trackingLosses: job.trackingLosses + tracked.losses.length,
      tracks: tracked.tracks,
      detections: tracked.detections,
      insideByTrack: new Map(job.insideByTrack),
      reason: 'frames_received',
      lastSnapshotAtMs: this.now(),
      snapshot: {
        sequence: frame.sequence,
        receivedAt: observedAt,
        completedAt,
        width: frame.width,
        height: frame.height,
        pngBase64: frame.bytes.toString('base64'),
      },
    }
    boundedList(job.endToEndLatencies, this.now() - startedAt)
    transaction(this.database, () => {
      for (const loss of tracked.losses) {
        this.insertEvent(next, 'live_track_loss', loss.trackId, loss.observedAt, loss, false)
        next.insideByTrack.delete(loss.trackId)
      }
      for (const track of tracked.tracks) {
        if (!track.bbox || track.state === 'lost') continue
        const point = track.trajectory.at(-1)?.point
        if (!point) continue
        const inside = contains(point, next.config.polygon)
        const previous = next.insideByTrack.get(track.id) || false
        next.insideByTrack.set(track.id, inside)
        if (inside && !previous) {
          next.lastEventId = this.insertEvent(
            next,
            'live_zone_entry',
            track.id,
            observedAt,
            {
              category: track.category,
              frameId,
              bbox: track.bbox,
              explanation:
                'A temporary anonymous detector track centroid entered the configured image polygon. This is a human review lead, not an intrusion, identity or safety determination.',
            },
            true,
          )
        }
      }
      this.persistRun(next, 'running', next.reason, next.snapshot)
    })
    Object.assign(job, next)
  }

  drain(job) {
    if (job.processing || job.stopping) return
    const frame = job.queue.shift()
    if (!frame) return
    job.processing = true
    void this.processFrame(job, frame)
      .catch(() => {
        job.failureCode = 'live_processing_failed'
        void this.stop(job, job.failureCode, true).catch(() => {})
      })
      .finally(() => {
        job.processing = false
        if (!job.stopping) this.drain(job)
      })
  }

  frame(job, frame, decoderGeneration = job.decoderGeneration) {
    if (job.stopping || this.closed || decoderGeneration !== job.decoderGeneration) return
    const receivedAtMs = this.now()
    job.decodedFrames++
    job.lastDecodedAtMs = receivedAtMs
    if (receivedAtMs - job.lastAcceptedAtMs < job.config.cadenceMs) {
      job.droppedFrames++
      return
    }
    if (job.queue.length || job.processing) {
      job.droppedFrames++
      return
    }
    if (!this.streams.authorized(job.stream)) {
      void this.stop(job, 'authorization_or_lease_ended', true).catch(() => {})
      return
    }
    job.lastAcceptedAtMs = receivedAtMs
    job.queue.push({
      ...frame,
      sequence: job.nextFrame++,
      receivedAt: receivedAtMs,
      decoderGeneration,
    })
    this.drain(job)
  }

  async createDecoder(job) {
    if (job.stopping || this.closed || !this.streams.authorized(job.stream))
      fail(409, 'LIVE_START_CANCELED', 'The live camera authorization or operation ended.')
    const fps = Math.min(3, Math.max(1, 1000 / job.config.cadenceMs))
    const decoder = this.decoderFactory({
      executable: this.ffmpegPath,
      endpoint: job.stream.endpoint,
      fps,
    })
    const generation = job.decoderGeneration + 1
    job.decoderGeneration = generation
    job.decoder = decoder
    decoder.on('frame', (frame) => {
      if (
        job.decoderGeneration !== generation ||
        job.decoder !== decoder ||
        job.stopping ||
        this.closed
      )
        return
      this.frame(job, frame, generation)
    })
    decoder.on('failure', () => {
      if (
        job.decoderGeneration === generation &&
        job.decoder === decoder &&
        !job.stopping &&
        !this.closed
      )
        this.reconnect(job, generation, decoder)
    })
    decoder.on('closed', () => {
      if (
        job.decoderGeneration === generation &&
        job.decoder === decoder &&
        !job.stopping &&
        !this.closed
      )
        this.reconnect(job, generation, decoder)
    })
    return decoder
  }

  reconnect(job, generation = null, decoder = null) {
    if (generation !== null && (job.decoderGeneration !== generation || job.decoder !== decoder))
      return
    if (job.stopping || this.closed || job.reconnecting) return
    if (job.reconnects >= 3) {
      job.failureCode = 'reconnect_limit'
      void this.stop(job, job.failureCode, true).catch(() => {})
      return
    }
    job.reconnects++
    job.reconnecting = true
    job.reason = 'delivery_interrupted'
    job.tracker.reset('decoder_reconnect', iso(this.now()))
    job.insideByTrack.clear()
    job.queue.length = 0
    job.snapshot = null
    job.tracks = []
    job.detections = []
    job.lastSnapshotAtMs = null
    const currentDecoder = job.decoder
    job.decoder = null
    job.decoderGeneration++
    job.decoderClosing = Promise.resolve().then(() => currentDecoder?.stop())
    void job.decoderClosing
      .then(() => {
        if (job.stopping || this.closed) return
        if (!this.streams.authorized(job.stream)) {
          void this.stop(job, 'authorization_or_lease_ended', true).catch(() => {})
          return
        }
        try {
          this.persistRun(job)
        } catch {
          void this.stop(job, 'live_persistence_failed', true).catch(() => {})
          return
        }
        job.reconnectTimer = setTimeout(
          () => {
            job.reconnectTimer = null
            job.reconnecting = false
            if (job.stopping || this.closed) return
            if (!this.streams.authorized(job.stream)) {
              void this.stop(job, 'authorization_or_lease_ended', true).catch(() => {})
              return
            }
            void this.createDecoder(job).catch(() => this.reconnect(job))
          },
          Math.min(4000, 500 * 2 ** job.reconnects),
        )
        job.reconnectTimer.unref?.()
      })
      .catch(() => {
        if (!job.stopping) void this.stop(job, 'decoder_shutdown_failed', true).catch(() => {})
      })
  }

  async start(sourceId, session, body) {
    if (this.closed) fail(503, 'LIVE_CLOSED', 'The live analysis service is closed.')
    this.member(session, true)
    const source = this.source(sourceId, session)
    const recordingRetentionMs = snapshotSiteLiveRecordingRetention(this.database, {
      siteId: source.site_id,
      workspaceId: session.workspace_id,
    })
    const stream = this.streams.streams.get(sourceId)
    if (
      !stream ||
      stream.stopping ||
      stream.session.token_hash !== session.token_hash ||
      !this.streams.authorized(stream)
    )
      fail(409, 'LIVE_STREAM_NOT_READY', 'Start an owned fresh live camera lease first.')
    const streamStatus = this.streams.status(sourceId)
    if (streamStatus.phase !== 'live' || streamStatus.frameAgeMs === null)
      fail(409, 'LIVE_STREAM_NOT_READY', 'Start an owned fresh live camera lease first.')
    if (
      this.active.size + this.starting.size >= this.limits.maxActive ||
      this.active.has(sourceId) ||
      this.starting.has(sourceId)
    )
      fail(
        429,
        'LIVE_ANALYSIS_BUSY',
        'The bounded live analysis capacity is in use; no request was queued.',
      )
    fields(body, ['authorized', 'purpose', 'cadenceMs', 'recordingAuthorized', 'polygon'])
    if (body.authorized !== true || body.recordingAuthorized !== true)
      fail(
        400,
        'AUTHORIZATION_REQUIRED',
        'Live inference and original source-video recording require explicit authorization.',
      )
    const purpose = text(
      body.purpose,
      10,
      300,
      'A live tracking purpose of 10–300 characters is required.',
    )
    const config = this.config(body)
    if (!this.ffmpegPath || typeof this.ffmpegPath !== 'string')
      fail(
        503,
        'DECODER_UNAVAILABLE',
        'Select an approved local FFmpeg runtime before live tracking.',
      )
    this.starting.add(sourceId)
    try {
      await access(this.ffmpegPath)
    } catch {
      this.starting.delete(sourceId)
      fail(503, 'DECODER_UNAVAILABLE', 'The approved local decoder is unavailable.')
    }
    let member
    try {
      member = this.member(session, true)
      this.source(sourceId, session)
      if (this.closed || stream.stopping || !this.streams.authorized(stream))
        fail(409, 'LIVE_START_CANCELED', 'The live camera authorization or operation ended.')
    } catch (error) {
      this.starting.delete(sourceId)
      throw error
    }
    const id = randomUUID()
    const startedAt = iso(this.now())
    const run = {
      id,
      workspaceId: session.workspace_id,
      siteId: source.site_id,
      sourceId,
      sourceName: source.name,
      sourceKind: 'rtsp',
      member,
      stream,
      purpose,
      config,
      state: 'starting',
      reason: 'starting',
      failureCode: null,
      recordingFailure: null,
      startedAt,
      startedAtMs: this.now(),
      stoppedAt: null,
      staleFrameMs: Math.max(LIVE_STALE_MS, config.cadenceMs * 3),
      detector: null,
      decoder: null,
      recorder: null,
      recordingRetentionMs,
      tracker: new LiveTracker({ sourceId, idPrefix: `live-${id.slice(0, 8)}` }),
      queue: [],
      processing: false,
      decodedFrames: 0,
      processedFrames: 0,
      droppedFrames: 0,
      staleFrames: 0,
      reconnects: 0,
      trackingLosses: 0,
      nextFrame: 1,
      lastAcceptedAtMs: -Infinity,
      lastDecodedAtMs: null,
      lastSnapshotAtMs: null,
      inferenceLatencies: [],
      trackingLatencies: [],
      endToEndLatencies: [],
      insideByTrack: new Map(),
      eventIndex: 0,
      lastEventId: null,
      cpuStarted: process.cpuUsage(),
      snapshot: null,
      tracks: [],
      detections: [],
      reconnectTimer: null,
      reconnecting: false,
      decoderClosing: null,
      cleanupFailed: false,
      decoderGeneration: 0,
      segmentWrites: new Set(),
      stopping: false,
    }
    try {
      transaction(this.database, () => {
        this.database
          .prepare(
            `INSERT INTO live_runs
             (id,workspace_id,site_id,source_id,created_by,purpose,detector_version,config_json,state,metrics_json,started_at,recording_retention_ms)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            run.id,
            run.workspaceId,
            run.siteId,
            run.sourceId,
            member.user_id,
            run.purpose,
            SEMANTIC_DETECTOR_VERSION,
            JSON.stringify(run.config),
            run.state,
            JSON.stringify(this.metrics(run)),
            run.startedAt,
            run.recordingRetentionMs,
          )
        this.audit(
          run,
          'live_analysis.requested',
          'Authorized continuous local semantic inference with bounded original source-video recording; temporary anonymous IDs only.',
        )
      })
    } catch (error) {
      this.starting.delete(sourceId)
      throw error
    }
    this.active.set(sourceId, run)
    this.starting.delete(sourceId)
    try {
      await mkdir(join(this.liveRoot, run.id), { recursive: true, mode: 0o700 })
      if (run.stopping || this.closed || !this.streams.authorized(stream))
        fail(409, 'LIVE_START_CANCELED', 'The live camera authorization or operation ended.')
      run.detector = this.semanticFactory()
      run.recorder = this.recorderFactory({
        executable: this.ffmpegPath,
        endpoint: stream.endpoint,
        directory: join(this.liveRoot, run.id),
        segmentSeconds: this.limits.segmentSeconds,
        maxBytes: this.limits.maxBytes,
        maxDurationMs: this.limits.maxDurationMs,
      })
      run.recorder.on('segment', (segment) => {
        const write = this.persistSegment(run, segment)
        run.segmentWrites.add(write)
        write.finally(() => run.segmentWrites.delete(write)).catch(() => {})
      })
      run.recorder.on('failure', (code) => {
        run.recordingFailure = code
        void this.stop(run, `recording_${code}`, true).catch(() => {})
      })
      run.recorder.on('completed', () => {
        if (!run.stopping) void this.stop(run, 'recording_completed', false).catch(() => {})
      })
      await run.recorder.start()
      if (run.stopping || this.closed || !this.streams.authorized(stream))
        fail(409, 'LIVE_START_CANCELED', 'The live camera authorization or operation ended.')
      await this.createDecoder(run)
      if (run.stopping || this.closed)
        fail(409, 'LIVE_START_CANCELED', 'The live camera authorization or operation ended.')
      run.state = 'running'
      run.reason = 'frames_pending'
      this.persistRun(run)
      return this.serialize(run, true)
    } catch (error) {
      this.starting.delete(sourceId)
      if (!run.stopping) {
        run.failureCode = runtimeCode(error, 'live_start_failed')
        await this.stop(run, run.failureCode, true).catch(() => {})
      }
      if (error instanceof LiveAnalysisError) throw error
      fail(
        503,
        'LIVE_START_FAILED',
        'Live analysis could not start; no substitute frames were used.',
      )
    }
  }

  async stop(job, reason = 'operator_stop', failed = false) {
    if (!job) return null
    if (job.stopPromise) return job.stopPromise
    job.stopPromise = (async () => {
      job.stopping = true
      job.reason = reason
      job.failureCode = failed ? job.failureCode || reason : job.failureCode
      job.state = failed ? 'failed' : 'stopping'
      clearTimeout(job.reconnectTimer)
      job.reconnectTimer = null
      job.queue.length = 0
      const decoder = job.decoder
      job.decoder = null
      job.decoderGeneration++
      const cleanup = await Promise.allSettled([
        Promise.resolve().then(() => decoder?.stop()),
        job.decoderClosing,
      ])
      if (cleanup.some((result) => result.status === 'rejected')) {
        job.cleanupFailed = true
        failed = true
        job.failureCode = job.reason = 'decoder_shutdown_failed'
      }
      await job.recorder?.stop().catch(() => {})
      await waitForProcessing(job)
      await Promise.allSettled([...job.segmentWrites])
      await job.detector?.close().catch(() => {})
      job.stoppedAt = iso(this.now())
      job.state = failed ? 'failed' : reason === 'operator_stop' ? 'completed' : 'canceled'
      this.persistRun(job, job.state, job.reason, job.snapshot)
      try {
        this.audit(
          job,
          'live_analysis.stopped',
          `Stopped continuous live analysis scheduling: ${job.reason}. ${job.cleanupFailed ? 'Decoder termination is unconfirmed; its capacity slot remains reserved for operator recovery.' : 'Decoder cleanup completed.'} Original source-video recording remains in the owned live-recordings area; no identity or re-identification was asserted.`,
        )
      } catch {
        /* Preserve the run result if a final audit write cannot be completed. */
      }
      if (!job.cleanupFailed && this.active.get(job.sourceId) === job)
        this.active.delete(job.sourceId)
      return this.serialize(job, true)
    })()
    job.stopPromise.catch(() => {})
    return job.stopPromise
  }

  stopSource(sourceId, reason = 'stream_ended') {
    const job = this.active.get(sourceId)
    return job ? this.stop(job, reason, true) : Promise.resolve()
  }

  async route(path, request, session, readJson) {
    if (
      new URL(request.url, 'http://127.0.0.1').search ||
      ['x-workspace-id', 'x-tenant-id', 'x-organization-id', 'x-path', 'x-file-path'].some(
        (key) => request.headers[key] !== undefined,
      )
    )
      fail(400, 'INVALID_BODY', 'Live analysis does not accept client-selected scope or paths.')
    this.member(session)
    const retentionRoute = /^\/api\/sites\/([^/]+)\/live-recording-retention$/.exec(path)
    if (retentionRoute) {
      const siteId = retentionRoute[1]
      const site = this.database
        .prepare(
          'SELECT id,name,workspace_id,live_recording_retention_ms FROM sites WHERE id=? AND workspace_id=?',
        )
        .get(siteId, session.workspace_id)
      if (!site) fail(404, 'NOT_FOUND', 'Site not found.')
      if (request.method === 'GET')
        return {
          status: 200,
          body: {
            siteId: site.id,
            retentionMs: site.live_recording_retention_ms,
            retentionHours:
              site.live_recording_retention_ms === null
                ? null
                : site.live_recording_retention_ms / (60 * 60 * 1000),
            configured: site.live_recording_retention_ms !== null,
          },
        }
      this.member(session, true)
      const body = await readJson(request)
      fields(body, ['retentionMs'])
      let retentionMs
      try {
        retentionMs = normalizeRetentionMs(body.retentionMs)
      } catch {
        fail(400, 'INVALID_RETENTION', 'Retention must be a bounded millisecond value or null.')
      }
      if (
        retentionMs !== null &&
        (retentionMs < MIN_LIVE_RETENTION_MS || retentionMs > MAX_LIVE_RETENTION_MS)
      )
        fail(
          400,
          'INVALID_RETENTION',
          `Retention must be null or between ${MIN_LIVE_RETENTION_MS}ms and ${MAX_LIVE_RETENTION_MS}ms.`,
        )
      const at = iso(this.now())
      transaction(this.database, () => {
        const member = this.member(session, true)
        const current = this.database
          .prepare('SELECT id,live_recording_retention_ms FROM sites WHERE id=? AND workspace_id=?')
          .get(siteId, session.workspace_id)
        if (!current) fail(404, 'NOT_FOUND', 'Site not found.')
        this.database
          .prepare('UPDATE sites SET live_recording_retention_ms=? WHERE id=? AND workspace_id=?')
          .run(retentionMs, siteId, session.workspace_id)
        appendAudit(this.database, {
          workspaceId: session.workspace_id,
          userId: member.user_id,
          actor: member.name,
          action: 'live_recording_retention.updated',
          target: siteId,
          details: `Changed live recording retention from ${current.live_recording_retention_ms ?? 'disabled'} to ${retentionMs ?? 'disabled'} milliseconds. New live runs receive the updated policy; existing runs retain their snapshot.`,
          occurredAt: at,
        })
      })
      return {
        status: 200,
        body: {
          siteId,
          retentionMs,
          retentionHours: retentionMs === null ? null : retentionMs / (60 * 60 * 1000),
          configured: retentionMs !== null,
        },
      }
    }
    const recording = /^\/api\/live-recordings\/([^/]+)$/.exec(path)
    if (recording) return this.segment(recording[1], session)
    const deletion = /^\/api\/live-recordings\/([^/]+)\/delete$/.exec(path)
    if (deletion) {
      this.member(session, true)
      return {
        status: 200,
        body: await this.deleteSegment(deletion[1], session, await readJson(request)),
      }
    }
    const match = /^\/api\/network-sources\/([^/]+)\/live-(start|stop|analysis)$/.exec(path)
    if (!match) fail(404, 'NOT_FOUND', 'Live analysis route not found.')
    const [, sourceId, action] = match
    const source = this.source(sourceId, session)
    if (action === 'analysis') {
      const active = this.active.get(sourceId)
      if (active) return { status: 200, body: this.serialize(active, true) }
      const row = this.database
        .prepare(
          'SELECT * FROM live_runs WHERE source_id=? AND site_id=? AND workspace_id=? ORDER BY started_at DESC,id DESC LIMIT 1',
        )
        .get(sourceId, source.site_id, session.workspace_id)
      if (!row)
        return {
          status: 200,
          body: {
            sourceId,
            runId: null,
            state: 'idle',
            reason: 'not_started',
            config: {},
            metrics: {},
            tracks: [],
            detections: [],
            recording: { state: 'unavailable', segments: 0, bytes: 0, reason: 'not_started' },
            limitations: LIVE_TRACKER_LIMITATIONS,
          },
        }
      return {
        status: 200,
        body: {
          sourceId,
          runId: row.id,
          state: row.state,
          reason: row.reason,
          config: JSON.parse(row.config_json),
          metrics: JSON.parse(row.metrics_json),
          tracks: row.latest_json ? JSON.parse(row.latest_json).tracks : [],
          detections: row.latest_json ? JSON.parse(row.latest_json).detections : [],
          recording: {
            state: row.state === 'failed' ? 'failed' : 'stopped',
            segments: this.database
              .prepare('SELECT count(*) AS n FROM live_segments WHERE run_id=?')
              .get(row.id).n,
            bytes:
              this.database
                .prepare('SELECT COALESCE(sum(bytes),0) AS n FROM live_segments WHERE run_id=?')
                .get(row.id).n || 0,
            reason: row.reason,
          },
          limitations: LIVE_TRACKER_LIMITATIONS,
        },
      }
    }
    this.member(session, true)
    if (action === 'stop') {
      const active = this.active.get(sourceId)
      if (!active) return { status: 200, body: { stopped: true } }
      if (
        active.member.user_id !== session.user_id ||
        active.member.workspace_id !== session.workspace_id
      )
        fail(403, 'LIVE_ANALYSIS_OWNER', 'Only the live analysis author may stop this run.')
      return { status: 200, body: { stopped: true, analysis: await this.stop(active) } }
    }
    const body = await readJson(request)
    return {
      status: 202,
      body: { analysis: await this.start(sourceId, session, body) },
    }
  }

  listIncidents(siteId, session) {
    const rows = this.database
      .prepare(
        `SELECT s.id,s.run_id,s.state,s.review_note,s.reviewed_at,s.revision,
           r.purpose,r.started_at,r.detector_version,e.id AS event_id,e.kind,e.occurred_at,e.payload_json,
           src.id AS source_id,src.name AS source_name,src.kind AS source_kind
         FROM live_situations s
         JOIN live_runs r ON r.id=s.run_id AND r.workspace_id=s.workspace_id AND r.site_id=s.site_id
         JOIN live_events e ON e.id=s.event_id AND e.workspace_id=s.workspace_id AND e.site_id=s.site_id
         JOIN sources src ON src.id=r.source_id AND src.site_id=r.site_id
         WHERE s.site_id=? AND s.workspace_id=?
         ORDER BY e.occurred_at DESC,s.id DESC LIMIT 100`,
      )
      .all(siteId, session.workspace_id)
    return rows.map((row) => ({
      id: row.id,
      runId: row.run_id,
      siteId,
      captureId: null,
      sourceId: row.source_id,
      episodeIndex: 0,
      name: 'Live tracking review lead',
      state: row.state,
      reviewNote: row.review_note,
      reviewedAt: row.reviewed_at,
      revision: row.revision,
      sourceName: row.source_name,
      sourceKind: row.source_kind,
      event: {
        id: row.event_id,
        kind: row.kind,
        firstObservedAt: row.occurred_at,
        lastObservedAt: row.occurred_at,
        payload: JSON.parse(row.payload_json),
      },
    }))
  }

  async incident(id, session) {
    const row = this.database
      .prepare(
        `SELECT s.*,r.source_id,r.purpose,r.detector_version,r.config_json,r.started_at,
           e.kind,e.occurred_at,e.payload_json,src.name AS source_name,src.kind AS source_kind
         FROM live_situations s
         JOIN live_runs r ON r.id=s.run_id AND r.workspace_id=s.workspace_id AND r.site_id=s.site_id
         JOIN live_events e ON e.id=s.event_id AND e.workspace_id=s.workspace_id AND e.site_id=s.site_id
         JOIN sources src ON src.id=r.source_id AND src.site_id=r.site_id
         WHERE s.id=? AND s.workspace_id=?`,
      )
      .get(id, session.workspace_id)
    if (!row) fail(404, 'NOT_FOUND', 'Record not found.')
    const segments = this.database
      .prepare(
        'SELECT id,file_name,bytes,sha256,started_at,ended_at,expires_at,media_state,purged_at FROM live_segments WHERE run_id=? AND workspace_id=? AND site_id=? ORDER BY segment_index',
      )
      .all(row.run_id, row.workspace_id, row.site_id)
    const evidence = []
    for (const segment of segments) {
      const verified =
        segment.media_state === 'retained' ? await this.verifySegment(row.run_id, segment) : null
      const current =
        this.retention.findSegment(segment.id, {
          workspaceId: row.workspace_id,
          siteId: row.site_id,
        }) ?? segment
      const mediaStatus =
        current.media_state === 'retained' && verified
          ? 'retained'
          : current.media_state === 'purge_pending'
            ? 'purge_pending'
            : current.media_state === 'purged'
              ? 'purged'
              : 'unavailable'
      evidence.push({
        id: current.id,
        kind: 'source_video_segment',
        captureId: null,
        frameId: null,
        sha256: current.sha256,
        bytes: current.bytes,
        receivedAt: current.ended_at,
        fileName: current.file_name,
        mediaStatus,
        integrity: verified ? 'checked_on_read' : mediaStatus,
        expiresAt: current.expires_at,
        mediaState: current.media_state,
        purgedAt: current.purged_at,
      })
    }
    return {
      id: row.id,
      runId: row.run_id,
      siteId: row.site_id,
      captureId: null,
      sourceId: row.source_id,
      sourceName: row.source_name,
      sourceKind: row.source_kind,
      name: 'Live tracking review lead',
      purpose: row.purpose,
      episodeIndex: 0,
      createdAt: row.started_at,
      detectorVersion: row.detector_version,
      config: JSON.parse(row.config_json),
      mediaStatus:
        evidence.length && evidence.every((item) => item.mediaStatus === 'retained')
          ? 'retained'
          : evidence.length && evidence.every((item) => item.mediaStatus === 'purged')
            ? 'purged'
            : evidence.some((item) => item.mediaStatus === 'purge_pending')
              ? 'purge_pending'
              : 'unavailable',
      evidenceExpiresAt:
        evidence
          .map((item) => item.expiresAt)
          .filter(Boolean)
          .sort()[0] ?? null,
      state: row.state,
      reviewNote: row.review_note,
      reviewedAt: row.reviewed_at,
      reviewedBy: row.reviewed_by,
      revision: row.revision,
      event: {
        id: row.event_id,
        kind: row.kind,
        firstObservedAt: row.occurred_at,
        lastObservedAt: row.occurred_at,
        payload: JSON.parse(row.payload_json),
        observations: [],
        evidence,
      },
      limitations: [
        'This live event is a detector and anonymous same-source track review lead, not a person identity, breach, danger or intent determination.',
        'Original source-video segments are retained as packet-copy metadata and hashed files; no legal authenticity or chain of custody is certified.',
        'No cross-camera continuity or re-identification is performed.',
      ],
    }
  }

  async review(id, session, body) {
    this.member(session, true)
    fields(body, ['state', 'note', 'expectedRevision', 'action'])
    if (!['acknowledged', 'investigating', 'dismissed', 'resolved'].includes(body.state))
      fail(400, 'INVALID_BODY', 'Review state is invalid.')
    const note = body.note === undefined ? '' : text(body.note, 0, 500, 'Review note is bounded.')
    const row = this.database
      .prepare('SELECT * FROM live_situations WHERE id=? AND workspace_id=?')
      .get(id, session.workspace_id)
    if (!row) fail(404, 'NOT_FOUND', 'Record not found.')
    if (body.expectedRevision !== undefined && body.expectedRevision !== row.revision)
      fail(
        409,
        'REVIEW_CONFLICT',
        'This live review changed elsewhere. Load the latest record first.',
      )
    const at = iso(this.now())
    transaction(this.database, () => {
      const current = this.database
        .prepare('SELECT * FROM live_situations WHERE id=? AND workspace_id=?')
        .get(id, session.workspace_id)
      if (!current || current.revision !== row.revision)
        fail(409, 'REVIEW_CONFLICT', 'This live review changed elsewhere.')
      this.database
        .prepare(
          'UPDATE live_situations SET state=?,review_note=?,reviewed_by=?,reviewed_at=?,revision=revision+1 WHERE id=? AND workspace_id=?',
        )
        .run(body.state, note || null, session.user_id, at, id, session.workspace_id)
      appendAudit(this.database, {
        workspaceId: session.workspace_id,
        userId: session.user_id,
        actor: session.name,
        action: 'live_situation.reviewed',
        target: id,
        details: `Recorded live tracking review state ${body.state}; no identity or enforcement decision was made.`,
        occurredAt: at,
      })
    })
    return this.incident(id, session)
  }

  async close() {
    this.closed = true
    clearInterval(this.retentionSweepTimer)
    await this.ready.catch(() => {})
    await Promise.all(
      [...this.active.values()].map((job) => this.stop(job, 'application_closed', true)),
    )
    await this.retention.sweepDue().catch(() => {})
  }
}
