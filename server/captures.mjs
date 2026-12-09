import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { appendAudit, transaction } from './database.mjs'
import { CaptureWorker, WorkerBusyError } from './capture-worker.mjs'

export const CAPTURE_LIMIT_DEFAULTS = Object.freeze({
  maxFrames: 30,
  maxFrameBytes: 524288,
  maxCaptureBytes: 12582912,
  durationMs: 30000,
  minIntervalMs: 800,
  retentionMs: 86400000,
  workspaceBytes: 128 * 1024 * 1024,
  globalBytes: 256 * 1024 * 1024,
  maxCaptures: 100,
  queueLimit: 8,
  workerDelayMs: 0,
})
const PUBLIC_LIMITS = [
  'maxFrames',
  'maxFrameBytes',
  'maxCaptureBytes',
  'durationMs',
  'minIntervalMs',
  'retentionMs',
]
const iso = (time) => new Date(time).toISOString()

export class CaptureError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message)
    Object.assign(this, { status, code, headers })
  }
}
function fail(status, code, message, headers) {
  throw new CaptureError(status, code, message, headers)
}
function busy(message = 'Capture storage is busy. Try again shortly.') {
  fail(429, 'CAPTURE_BUSY', message, { 'Retry-After': '1' })
}
function exactFields(body, fields) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !fields.includes(key))
  )
    fail(400, 'INVALID_BODY', `Only these fields are accepted: ${fields.join(', ') || '(none)'}.`)
}
function serializeCapture(row) {
  return {
    id: row.id,
    siteId: row.site_id,
    sourceId: row.source_id,
    sourceName: row.source_name,
    state: row.state,
    frameCount: row.frame_count,
    totalBytes: row.total_bytes,
    startedAt: row.started_at,
    deadlineAt: row.deadline_at,
    expiresAt: row.expires_at,
    finishedAt: row.finished_at,
    createdBy: row.created_by,
    closeReason: row.close_reason,
    ...(row.source_kind === 'rtsp'
      ? {
          sourceKind: 'rtsp',
          purpose: row.capture_purpose,
          timestampBasis: 'decoder_receipt',
          decodedFrames: row.decoded_frames ?? 0,
          skippedFrames: row.skipped_frames ?? 0,
        }
      : {}),
  }
}
function serializeFrame(row) {
  return {
    id: row.id,
    sequence: row.sequence,
    sha256: row.sha256,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    clientCapturedAt: row.decoder_received_at ? null : row.client_captured_at,
    receivedAt: row.received_at,
    ...(row.decoder_received_at
      ? { decoderReceivedAt: row.decoder_received_at, decoderSequence: row.decoder_sequence }
      : {}),
  }
}
function readFrameBody(request, limit) {
  return new Promise((resolvePromise, reject) => {
    let size = 0,
      failed = false
    const chunks = []
    const rejectOnce = (error) => {
      if (!failed) {
        failed = true
        chunks.length = 0
        reject(error)
      }
    }
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > limit)
        rejectOnce(new CaptureError(413, 'FRAME_TOO_LARGE', `Frame body exceeds ${limit} bytes.`))
      else if (!failed) chunks.push(chunk)
    })
    request.once('end', () => {
      if (!failed) resolvePromise(Buffer.concat(chunks))
    })
    request.once('error', () =>
      rejectOnce(new CaptureError(400, 'INVALID_BODY', 'Unable to read frame body.')),
    )
    request.once('aborted', () =>
      rejectOnce(new CaptureError(400, 'INVALID_BODY', 'Frame body was interrupted.')),
    )
  })
}
export function captureRouteMethods(path) {
  if (/^\/api\/sites\/[^/]+\/sources\/[^/]+\/captures$/.test(path)) return ['GET', 'POST']
  if (/^\/api\/sites\/[^/]+\/captures$/.test(path)) return ['GET']
  if (/^\/api\/captures\/[^/]+$/.test(path)) return ['GET']
  if (/^\/api\/captures\/[^/]+\/frames$/.test(path)) return ['POST']
  if (/^\/api\/captures\/[^/]+\/frames\/[^/]+$/.test(path)) return ['GET']
  if (/^\/api\/captures\/[^/]+\/(?:stop|delete)$/.test(path)) return ['POST']
  return null
}

export class CaptureService {
  constructor({ database, databasePath, mediaRoot, now = Date.now, captureLimits = {} }) {
    this.database = database
    this.now = now
    this.limits = { ...CAPTURE_LIMIT_DEFAULTS, ...captureLimits }
    for (const [key, value] of Object.entries(this.limits)) {
      if (
        !Object.hasOwn(CAPTURE_LIMIT_DEFAULTS, key) ||
        !Number.isSafeInteger(value) ||
        value < (key === 'workerDelayMs' ? 0 : 1) ||
        (key !== 'workerDelayMs' && value > CAPTURE_LIMIT_DEFAULTS[key]) ||
        (key === 'workerDelayMs' && value > 5000)
      )
        throw new Error('Invalid capture limits.')
    }
    this.mediaRoot = resolve(
      mediaRoot ??
        (databasePath === ':memory:'
          ? join(tmpdir(), `suraksha-sampled-${randomUUID()}`)
          : join(dirname(resolve(databasePath)), 'sampled-frames')),
    )
    this.worker = new CaptureWorker(this.mediaRoot, { queueLimit: this.limits.queueLimit })
    this.pendingCaptures = new Set()
    this.orphans = new Map()
    this.reservedWorkspaceBytes = new Map()
    this.reservedGlobalBytes = 0
    this.closed = false
    this.sweepPromise = null
    this.sweepHealth = { lastCompletedAt: null, lastFailedAt: null, result: 'not_run' }
    this.healthProbe = null
    this.healthCache = null
    this.ready = this.initialize()
    // Preserve the rejected readiness promise for listen(), without an unhandled rejection
    // when a caller creates the app before attaching listen/close.
    this.ready.catch(() => {})
  }

  async initialize() {
    const knownFrames = {}
    for (const row of this.database
      .prepare(
        `SELECT c.id, f.id AS frame_id FROM captures c
      LEFT JOIN capture_frames f ON f.capture_id = c.id WHERE c.purged_at IS NULL`,
      )
      .all()) {
      knownFrames[row.id] ??= []
      if (row.frame_id) knownFrames[row.id].push(row.frame_id)
    }
    const initialized = await this.worker.run({ op: 'init', knownFrames })
    if (!initialized?.ok) throw new Error('Unable to initialize sampled frame storage.')
    transaction(this.database, () => {
      for (const capture of this.database
        .prepare("SELECT * FROM captures WHERE state = 'open'")
        .all()) {
        this.database
          .prepare(
            "UPDATE captures SET state = 'interrupted', finished_at = ?, close_reason = 'server_restart' WHERE id = ?",
          )
          .run(iso(this.now()), capture.id)
        this.audit(
          capture,
          null,
          'capture.interrupted',
          'Interrupted open sampled frame capture during server restart.',
        )
      }
    })
    await this.sweepDue(true)
    if (this.closed) return
    this.sweepTimer = setInterval(
      () => this.sweepDue().catch(() => {}),
      Math.min(1000, Math.max(10, Math.floor(this.limits.durationMs / 4))),
    )
    this.sweepTimer.unref()
  }

  async close() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.sweepTimer)
    await this.sweepPromise?.catch(() => {})
    await this.worker.close()
  }

  audit(capture, member, action, details) {
    appendAudit(this.database, {
      workspaceId: capture.workspace_id,
      userId: member?.user_id ?? capture.created_by,
      occurredAt: iso(this.now()),
      actor: member?.name ?? 'Capture service',
      action,
      target: capture.id,
      details,
    })
  }

  requireLiveMembership(session, role = null) {
    const member = this.database
      .prepare(
        `SELECT s.user_id, s.workspace_id, u.name, m.role
      FROM sessions s JOIN users u ON u.id = s.user_id
      JOIN memberships m ON m.user_id = s.user_id AND m.workspace_id = s.workspace_id
      WHERE s.token_hash = ? AND s.user_id = ? AND s.workspace_id = ? AND s.expires_at > ?`,
      )
      .get(session.token_hash, session.user_id, session.workspace_id, this.now())
    if (!member) fail(401, 'AUTH_REQUIRED', 'Sign in to continue.')
    if (role && member.role !== role)
      fail(403, 'ACCESS_DENIED', 'Administrator membership is required.')
    return member
  }
  requireSource(siteId, sourceId, session) {
    const source = this.database
      .prepare(
        `SELECT s.* FROM sources s JOIN sites site ON site.id = s.site_id
      WHERE s.id = ? AND s.site_id = ? AND site.workspace_id = ?`,
      )
      .get(sourceId, siteId, session.workspace_id)
    if (!source) fail(404, 'NOT_FOUND', 'Source not found.')
    return source
  }
  requireCapture(captureId, session) {
    const capture = this.database
      .prepare(
        `SELECT c.*, s.name AS source_name,s.kind AS source_kind,n.purpose AS capture_purpose,n.decoded_frames,n.skipped_frames FROM captures c
        LEFT JOIN network_capture_origins n ON n.capture_id=c.id
      JOIN sources s ON s.id = c.source_id JOIN sites site ON site.id = c.site_id
      WHERE c.id = ? AND c.workspace_id = ? AND site.workspace_id = ? AND s.site_id = c.site_id`,
      )
      .get(captureId, session.workspace_id, session.workspace_id)
    if (!capture) fail(404, 'NOT_FOUND', 'Capture not found.')
    return capture
  }
  creator(capture, member) {
    if (capture.created_by !== member.user_id)
      fail(403, 'ACCESS_DENIED', 'Only the capture creator may upload or stop this capture.')
  }
  accepting(capture) {
    if (this.now() >= Date.parse(capture.deadline_at))
      fail(409, 'CAPTURE_DEADLINE', 'The capture acceptance deadline has passed.')
    if (capture.state !== 'open') fail(409, 'CAPTURE_NOT_OPEN', 'The capture is not open.')
    if (this.now() >= Date.parse(capture.expires_at))
      fail(409, 'CAPTURE_EXPIRED', 'The capture retention has expired.')
  }
  available(capture) {
    if (
      ['expired', 'deleted'].includes(capture.state) ||
      this.now() >= Date.parse(capture.expires_at)
    )
      fail(410, 'FRAME_UNAVAILABLE', 'This capture frame is no longer available.')
  }

  sweepDue(strict = false) {
    if (this.closed) return Promise.resolve()
    if (this.sweepPromise) return this.sweepPromise
    this.sweepPromise = this.sweep(strict)
      .then((clean) => {
        this.sweepHealth.lastCompletedAt = iso(this.now())
        this.sweepHealth.result = clean ? 'ok' : 'retrying'
        if (!clean) this.sweepHealth.lastFailedAt = iso(this.now())
      })
      .catch((error) => {
        this.sweepHealth.lastFailedAt = iso(this.now())
        this.sweepHealth.result = 'retrying'
        throw error
      })
      .finally(() => {
        this.sweepPromise = null
      })
    return this.sweepPromise
  }
  async sweep(strict) {
    let clean = true
    const at = iso(this.now())
    const due = this.database
      .prepare(
        `SELECT * FROM captures WHERE
      (state = 'open' AND deadline_at <= ?) OR (state NOT IN ('expired', 'deleted') AND expires_at <= ?)`,
      )
      .all(at, at)
    if (due.length)
      transaction(this.database, () => {
        for (const capture of due) {
          const expired = capture.expires_at <= at
          this.database
            .prepare(
              'UPDATE captures SET state = ?, finished_at = COALESCE(finished_at, ?), close_reason = ? WHERE id = ?',
            )
            .run(expired ? 'expired' : 'closed', at, expired ? 'retention' : 'deadline', capture.id)
          this.audit(
            capture,
            null,
            expired ? 'capture.expired' : 'capture.deadline',
            expired
              ? 'Sampled frame retention expired; payload cleanup pending.'
              : 'Closed sampled frame capture at its acceptance deadline.',
          )
        }
      })
    for (const [frameId, orphan] of this.orphans) {
      const result = await this.worker.run({
        op: 'remove-frame',
        captureId: orphan.captureId,
        frameId,
      })
      if (result?.ok) {
        orphan.release()
        this.orphans.delete(frameId)
      } else {
        clean = false
        if (strict) throw new Error('Unable to remove staged sampled frame.')
      }
    }
    const expired = this.database
      .prepare("SELECT * FROM captures WHERE state IN ('expired', 'deleted') AND purged_at IS NULL")
      .all()
    for (const capture of expired) {
      if (this.pendingCaptures.has(capture.id)) continue
      const removed = await this.worker.run({ op: 'remove-capture', captureId: capture.id })
      // Failed cleanup remains charged to disk and metadata budgets, and retries next sweep.
      // Expired payload is never served even while cleanup is failing.
      if (!removed?.ok) {
        clean = false
        if (strict) throw new Error('Unable to purge expired sampled frames.')
        continue
      }
      transaction(this.database, () => {
        this.database.prepare('DELETE FROM capture_frames WHERE capture_id = ?').run(capture.id)
        this.database
          .prepare(
            'UPDATE captures SET purged_at = ?, frame_count = 0, total_bytes = 0 WHERE id = ?',
          )
          .run(iso(this.now()), capture.id)
        this.audit(
          capture,
          null,
          'capture.purged',
          'Removed expired sampled frame payload; retained a tombstone.',
        )
      })
    }
    return clean
  }

  async probeStorage() {
    if (this.worker.closed || this.closed)
      return { state: 'unavailable', volume: 'unmeasured', checkedAt: null }
    if (!this.worker.canAccept()) return { state: 'busy', volume: 'unmeasured', checkedAt: null }
    if (this.healthCache && performance.now() - this.healthCache.cachedAt < 5000)
      return this.healthCache.result
    if (!this.healthProbe) {
      this.healthProbe = this.worker
        .run({ op: 'health' })
        .then((result) => ({
          state: result?.ok ? 'reachable' : 'unavailable',
          volume: result?.ok ? result.volume : 'unmeasured',
          checkedAt: iso(this.now()),
        }))
        .catch(() => ({
          state: this.worker.closed ? 'unavailable' : 'busy',
          volume: 'unmeasured',
          checkedAt: null,
        }))
        .then((result) => {
          this.healthCache = { result, cachedAt: performance.now() }
          return result
        })
        .finally(() => {
          this.healthProbe = null
        })
    }
    // A queued/stalled worker must not block the health endpoint or grow a probe backlog.
    let timer
    try {
      return await Promise.race([
        this.healthProbe,
        new Promise((resolve) => {
          timer = setTimeout(
            () => resolve({ state: 'busy', volume: 'unmeasured', checkedAt: null }),
            2000,
          )
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  async storageHealth(session) {
    this.requireLiveMembership(session, 'admin')
    const probe = await this.probeStorage()
    const member = this.requireLiveMembership(session, 'admin')
    const workspace = this.database
      .prepare(
        `SELECT
      count(*) AS retainedCaptures,
      COALESCE(sum(CASE WHEN state = 'open' THEN 1 ELSE 0 END), 0) AS openCaptures,
      COALESCE(sum(frame_count), 0) AS storedFrames,
      COALESCE(sum(total_bytes), 0) AS storedBytes,
      COALESCE(sum(CASE WHEN state IN ('expired', 'deleted') OR expires_at <= ? THEN 1 ELSE 0 END), 0) AS pendingCleanupCaptures,
      COALESCE(sum(CASE WHEN state IN ('expired', 'deleted') OR expires_at <= ? THEN total_bytes ELSE 0 END), 0) AS pendingCleanupBytes
      FROM captures WHERE workspace_id = ? AND purged_at IS NULL`,
      )
      .get(iso(this.now()), iso(this.now()), member.workspace_id)
    workspace.reservedBytes = this.reservedWorkspaceBytes.get(member.workspace_id) ?? 0
    const remainingBytes = Math.max(
      0,
      this.limits.workspaceBytes - workspace.storedBytes - workspace.reservedBytes,
    )
    // Only a shared admission warning is exposed: never another workspace's counters/identifiers.
    const globalBytes = this.database
      .prepare(
        'SELECT COALESCE(sum(total_bytes), 0) AS bytes FROM captures WHERE purged_at IS NULL',
      )
      .get().bytes
    const reasons = []
    if (probe.state !== 'reachable') reasons.push('storage_probe_unavailable')
    if (probe.volume === 'low_space') reasons.push('host_disk_low')
    if (probe.volume === 'unmeasured') reasons.push('host_disk_unmeasured')
    if (remainingBytes < this.limits.maxFrameBytes) reasons.push('workspace_payload_pressure')
    if (workspace.retainedCaptures >= this.limits.maxCaptures)
      reasons.push('workspace_capture_limit')
    if (
      globalBytes + this.reservedGlobalBytes + this.limits.maxFrameBytes >
      this.limits.globalBytes
    )
      reasons.push('shared_payload_pressure')
    if (
      workspace.pendingCleanupCaptures ||
      this.orphans.size ||
      this.sweepHealth.result === 'retrying'
    )
      reasons.push('cleanup_pending')
    return {
      storage: {
        measuredAt: iso(this.now()),
        status:
          probe.state === 'unavailable' ? 'unavailable' : reasons.length ? 'attention' : 'normal',
        workspace,
        capacity: { remainingBytes },
        reasons,
        limits: {
          workspaceBytes: this.limits.workspaceBytes,
          retainedCaptures: this.limits.maxCaptures,
          maxFrameBytes: this.limits.maxFrameBytes,
          maxCaptureBytes: this.limits.maxCaptureBytes,
          retentionMs: this.limits.retentionMs,
        },
        worker: { state: probe.state, checkedAt: probe.checkedAt },
        volume: { state: probe.volume, warningThresholdBytes: 16777216 },
        retention: { ...this.sweepHealth, running: this.sweepPromise !== null },
      },
    }
  }

  async listSourceCaptures(siteId, sourceId, session) {
    await this.sweepDue()
    this.requireSource(siteId, sourceId, this.requireLiveMembership(session))
    return {
      captures: this.database
        .prepare(
          `SELECT c.*, s.name AS source_name,s.kind AS source_kind,n.purpose AS capture_purpose,n.decoded_frames,n.skipped_frames FROM captures c
        JOIN sources s ON s.id = c.source_id LEFT JOIN network_capture_origins n ON n.capture_id=c.id
      WHERE c.source_id = ? AND c.site_id = ? AND c.workspace_id = ?
      ORDER BY c.created_at DESC, c.rowid DESC LIMIT 100`,
        )
        .all(sourceId, siteId, session.workspace_id)
        .map(serializeCapture),
    }
  }
  async listSiteCaptures(siteId, session) {
    await this.sweepDue()
    this.requireLiveMembership(session)
    if (
      !this.database
        .prepare('SELECT id FROM sites WHERE id = ? AND workspace_id = ?')
        .get(siteId, session.workspace_id)
    )
      fail(404, 'NOT_FOUND', 'Site not found.')
    return {
      captures: this.database
        .prepare(
          `SELECT c.*, s.name AS source_name,s.kind AS source_kind,n.purpose AS capture_purpose,n.decoded_frames,n.skipped_frames FROM captures c
          JOIN sources s ON s.id = c.source_id LEFT JOIN network_capture_origins n ON n.capture_id=c.id
      WHERE c.site_id = ? AND s.site_id = c.site_id AND c.workspace_id = ?
      ORDER BY c.created_at DESC, c.rowid DESC LIMIT 100`,
        )
        .all(siteId, session.workspace_id)
        .map(serializeCapture),
    }
  }
  async start(siteId, sourceId, session, body, internal = {}) {
    exactFields(body, ['authorized'])
    if (body.authorized !== true)
      fail(400, 'AUTHORIZATION_REQUIRED', 'Explicit capture authorization is required.')
    await this.sweepDue()
    return transaction(this.database, () => {
      const source = this.requireSource(siteId, sourceId, session)
      const member = this.requireLiveMembership(session, 'admin')
      if (source.kind !== (internal.kind ?? 'browser_camera'))
        fail(
          409,
          'SOURCE_KIND',
          'Network saving requires the separately authorized network-capture endpoint.',
        )
      internal.verify?.()
      if (
        this.database
          .prepare("SELECT 1 FROM captures WHERE source_id = ? AND state = 'open'")
          .get(sourceId)
      )
        fail(409, 'ACTIVE_CAPTURE', 'This source already has an active capture.')
      if (
        this.database
          .prepare(
            'SELECT count(*) AS count FROM captures WHERE workspace_id = ? AND purged_at IS NULL',
          )
          .get(member.workspace_id).count >= this.limits.maxCaptures
      )
        fail(409, 'CAPTURE_LIMIT', 'The workspace has reached its retained capture limit.')
      const time = this.now(),
        id = randomUUID()
      this.database
        .prepare(
          `INSERT INTO captures
        (id, workspace_id, site_id, source_id, created_by, state, started_at, deadline_at, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
        )
        .run(
          id,
          member.workspace_id,
          siteId,
          sourceId,
          member.user_id,
          iso(time),
          iso(time + this.limits.durationMs),
          iso(time + this.limits.retentionMs),
          iso(time),
        )
      internal.prepare?.({
        id,
        workspace_id: member.workspace_id,
        site_id: siteId,
        source_id: sourceId,
        created_by: member.user_id,
      })
      const capture = this.requireCapture(id, member)
      this.audit(
        capture,
        member,
        'capture.started',
        `Started authorized sampled frame capture for source ${source.id}.`,
      )
      return {
        capture: serializeCapture(capture),
        limits: Object.fromEntries(PUBLIC_LIMITS.map((key) => [key, this.limits[key]])),
      }
    })
  }
  async stop(captureId, session, body) {
    exactFields(body, [])
    const capture = this.requireCapture(captureId, session)
    const member = this.requireLiveMembership(session, 'admin')
    this.creator(capture, member)
    if (capture.state === 'closed') return { capture: serializeCapture(capture) }
    if (capture.state !== 'open') fail(409, 'CAPTURE_NOT_OPEN', 'The capture is not open.')
    // Stop is synchronous and invalidates any in-flight frame before its commit.
    return transaction(this.database, () => {
      this.database
        .prepare(
          "UPDATE captures SET state = 'closed', finished_at = ?, close_reason = 'client' WHERE id = ?",
        )
        .run(iso(this.now()), captureId)
      this.audit(
        capture,
        member,
        'capture.stopped',
        'Stopped sampled frame capture without adding frames.',
      )
      return { capture: serializeCapture(this.requireCapture(captureId, member)) }
    })
  }
  async delete(captureId, session, body) {
    exactFields(body, [])
    const capture = this.requireCapture(captureId, session)
    this.requireLiveMembership(session, 'admin')
    if (capture.state === 'deleted' && capture.purged_at)
      return { capture: serializeCapture(capture) }
    if (this.pendingCaptures.has(captureId)) busy('A frame upload is still being processed.')
    this.pendingCaptures.add(captureId)
    try {
      const removed = await this.worker.run({ op: 'remove-capture', captureId })
      if (!removed?.ok)
        fail(
          500,
          'MEDIA_CLEANUP_FAILED',
          'Capture files could not be removed; capture was not deleted.',
        )
      return transaction(this.database, () => {
        const member = this.requireLiveMembership(session, 'admin')
        const current = this.requireCapture(captureId, member)
        const at = iso(this.now())
        this.database
          .prepare(
            "UPDATE captures SET state = 'deleted', purged_at = ?, frame_count = 0, total_bytes = 0, finished_at = ?, close_reason = 'deleted' WHERE id = ?",
          )
          .run(at, at, captureId)
        this.database.prepare('DELETE FROM capture_frames WHERE capture_id = ?').run(captureId)
        this.audit(
          current,
          member,
          'capture.deleted',
          'Deleted sampled frame payload and retained a tombstone.',
        )
        return { capture: serializeCapture(this.requireCapture(captureId, member)) }
      })
      // If this commit/audit fails, files are already removed; return an error, never deletion
      // success. Metadata remains charged until a successful retry, expiry, or local repair.
    } finally {
      this.pendingCaptures.delete(captureId)
    }
  }
  async getCapture(captureId, session) {
    await this.sweepDue()
    this.requireLiveMembership(session)
    const capture = this.requireCapture(captureId, session)
    return {
      capture: serializeCapture(capture),
      frames: ['deleted', 'expired'].includes(capture.state)
        ? []
        : this.database
            .prepare(
              'SELECT f.*,n.decoder_received_at,n.decoder_sequence FROM capture_frames f LEFT JOIN network_capture_frames n ON n.frame_id=f.id WHERE f.capture_id = ? ORDER BY f.sequence',
            )
            .all(captureId)
            .map(serializeFrame),
    }
  }
  async frame(captureId, frameId, session) {
    this.available(this.requireCapture(captureId, session))
    const frame = this.database
      .prepare('SELECT * FROM capture_frames WHERE id = ? AND capture_id = ?')
      .get(frameId, captureId)
    if (!frame) fail(404, 'NOT_FOUND', 'Frame not found.')
    const result = await this.worker.run({
      op: 'read',
      captureId,
      frameId,
      expectedSha256: frame.sha256,
      expectedBytes: frame.bytes,
      maxBytes: this.limits.maxFrameBytes,
    })
    const member = this.requireLiveMembership(session)
    this.available(this.requireCapture(captureId, member))
    if (!result?.ok)
      fail(410, 'FRAME_UNAVAILABLE', 'Stored frame is missing or corrupt and cannot be used.')
    return { bytes: Buffer.from(result.bytes) }
  }

  reserve(workspaceId, bytes) {
    const workspaceTotal = this.database
      .prepare(
        'SELECT COALESCE(sum(total_bytes), 0) AS total FROM captures WHERE workspace_id = ? AND purged_at IS NULL',
      )
      .get(workspaceId).total
    const globalTotal = this.database
      .prepare(
        'SELECT COALESCE(sum(total_bytes), 0) AS total FROM captures WHERE purged_at IS NULL',
      )
      .get().total
    const reserved = this.reservedWorkspaceBytes.get(workspaceId) ?? 0
    if (workspaceTotal + reserved + bytes > this.limits.workspaceBytes)
      fail(507, 'WORKSPACE_STORAGE_LIMIT', 'Workspace sampled frame storage budget is exhausted.')
    if (globalTotal + this.reservedGlobalBytes + bytes > this.limits.globalBytes)
      fail(507, 'GLOBAL_STORAGE_LIMIT', 'Global sampled frame storage budget is exhausted.')
    this.reservedWorkspaceBytes.set(workspaceId, reserved + bytes)
    this.reservedGlobalBytes += bytes
    return () => {
      const remaining = this.reservedWorkspaceBytes.get(workspaceId) - bytes
      if (remaining) this.reservedWorkspaceBytes.set(workspaceId, remaining)
      else this.reservedWorkspaceBytes.delete(workspaceId)
      this.reservedGlobalBytes -= bytes
    }
  }

  async upload(captureId, request, session) {
    const capture = this.requireCapture(captureId, session)
    if (capture.source_kind === 'rtsp')
      fail(
        409,
        'SOURCE_KIND',
        'Network frame bytes are accepted only from the owned server-side decoder.',
      )
    if (
      request.headers['content-type']?.toLowerCase() !== 'image/png' ||
      (request.headers['content-encoding'] && request.headers['content-encoding'] !== 'identity')
    )
      fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Capture frames must use uncompressed image/png.')
    return this.store(captureId, session, {
      sequenceHeader: request.headers['x-frame-sequence'],
      clientCapturedAt: request.headers['x-client-captured-at'],
      readBytes: () => readFrameBody(request, this.limits.maxFrameBytes),
    })
  }
  async store(
    captureId,
    session,
    { sequenceHeader, clientCapturedAt, readBytes, verify = () => {}, provenance },
  ) {
    const initial = this.requireCapture(captureId, session)
    this.creator(initial, this.requireLiveMembership(session, 'admin'))
    this.accepting(initial)
    if (this.orphans.size)
      fail(507, 'MEDIA_CLEANUP_PENDING', 'Staged media cleanup must finish before further uploads.')
    if (this.pendingCaptures.has(captureId))
      busy('Only one frame upload may be in flight for a capture.')
    if (this.pendingCaptures.size >= this.limits.queueLimit + 1 || !this.worker.canAccept())
      throw new WorkerBusyError()
    if (typeof sequenceHeader !== 'string' || !/^(?:[1-9]|[12]\d|30)$/.test(sequenceHeader))
      fail(400, 'INVALID_SEQUENCE', 'X-Frame-Sequence must be an integer from 1 through 30.')
    const sequence = Number(sequenceHeader)
    if (
      typeof clientCapturedAt !== 'string' ||
      clientCapturedAt.length > 32 ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(clientCapturedAt) ||
      !Number.isFinite(Date.parse(clientCapturedAt)) ||
      iso(Date.parse(clientCapturedAt)).slice(0, 19) !== clientCapturedAt.slice(0, 19)
    )
      fail(400, 'INVALID_CLIENT_TIMESTAMP', 'X-Client-Captured-At must be a UTC ISO timestamp.')
    verify()
    this.pendingCaptures.add(captureId)
    let release = () => {},
      staged = null
    try {
      const body = await readBytes()
      if (!Buffer.isBuffer(body) || body.length > this.limits.maxFrameBytes)
        fail(413, 'FRAME_TOO_LARGE', 'Frame body exceeds the storage limit.')
      const member = this.requireLiveMembership(session, 'admin')
      verify()
      const capture = this.requireCapture(captureId, member)
      this.creator(capture, member)
      this.accepting(capture)
      const existing = this.database
        .prepare('SELECT * FROM capture_frames WHERE capture_id = ? AND sequence = ?')
        .get(captureId, sequence)
      if (!existing) {
        if (capture.frame_count >= this.limits.maxFrames)
          fail(409, 'FRAME_QUOTA', 'The capture has reached its frame limit.')
        if (sequence !== capture.frame_count + 1)
          fail(
            409,
            'SEQUENCE_OUT_OF_ORDER',
            `The next frame sequence must be ${capture.frame_count + 1}.`,
          )
        if (capture.total_bytes + body.length > this.limits.maxCaptureBytes)
          fail(409, 'CAPTURE_BYTE_LIMIT', 'The capture has reached its byte limit.')
        const last = this.database
          .prepare(
            'SELECT received_at FROM capture_frames WHERE capture_id = ? ORDER BY sequence DESC LIMIT 1',
          )
          .get(captureId)
        const remaining = last
          ? this.limits.minIntervalMs - (this.now() - Date.parse(last.received_at))
          : 0
        if (remaining > 0)
          fail(
            429,
            'FRAME_INTERVAL',
            `Frames must be at least ${this.limits.minIntervalMs}ms apart.`,
            { 'Retry-After': String(Math.max(1, Math.ceil(remaining / 1000))) },
          )
        release = this.reserve(capture.workspace_id, body.length)
        staged = randomUUID()
      }
      const stored = await this.worker.run({
        op: existing ? 'inspect' : 'stage',
        captureId,
        frameId: staged,
        bytes: body,
        maxBytes: this.limits.maxFrameBytes,
        delayMs: this.limits.workerDelayMs,
      })
      if (!stored?.ok) {
        if (stored?.code === 'INVALID_DIMENSIONS')
          fail(422, 'INVALID_FRAME', 'PNG dimensions exceed the allowed header limits.')
        if (stored?.code === 'INVALID_PNG')
          fail(
            422,
            'INVALID_FRAME',
            'Frame does not have a supported PNG header (not full decode validation).',
          )
        fail(507, 'FRAME_STORAGE_FAILURE', 'The sampled frame could not be stored.')
      }
      const result = transaction(this.database, () => {
        const currentMember = this.requireLiveMembership(session, 'admin')
        const current = this.requireCapture(captureId, currentMember)
        this.creator(current, currentMember)
        this.accepting(current)
        verify()
        if (existing) {
          if (
            existing.sha256 !== stored.sha256 ||
            existing.bytes !== stored.bytes ||
            existing.client_captured_at !== clientCapturedAt
          )
            fail(
              409,
              'SEQUENCE_CONFLICT',
              'That frame sequence already contains different content or a different browser timestamp.',
            )
          const total = this.database
            .prepare(
              'SELECT sum(bytes) AS total FROM capture_frames WHERE capture_id = ? AND sequence <= ?',
            )
            .get(captureId, sequence).total
          return {
            status: 200,
            frame: serializeFrame(existing),
            capture: serializeCapture({ ...current, frame_count: sequence, total_bytes: total }),
          }
        }
        if (sequence !== current.frame_count + 1)
          fail(409, 'SEQUENCE_OUT_OF_ORDER', 'Frame sequence changed before commit.')
        const receivedAt = iso(this.now())
        this.database
          .prepare(
            `INSERT INTO capture_frames
          (id, capture_id, sequence, sha256, bytes, width, height, client_captured_at, received_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            staged,
            captureId,
            sequence,
            stored.sha256,
            stored.bytes,
            stored.width,
            stored.height,
            clientCapturedAt,
            receivedAt,
          )
        this.database
          .prepare(
            'UPDATE captures SET frame_count = frame_count + 1, total_bytes = total_bytes + ? WHERE id = ?',
          )
          .run(stored.bytes, captureId)
        if (provenance)
          this.database
            .prepare(
              'INSERT INTO network_capture_frames(frame_id,capture_id,decoder_received_at,decoder_sequence) VALUES(?,?,?,?)',
            )
            .run(staged, captureId, provenance.decodedAt, provenance.sequence)
        this.audit(
          current,
          currentMember,
          'capture.frame.received',
          `Stored sampled frame ${sequence} for capture ${captureId}.`,
        )
        return {
          status: 201,
          frame: serializeFrame({
            id: staged,
            sequence,
            ...stored,
            client_captured_at: clientCapturedAt,
            received_at: receivedAt,
            ...(provenance
              ? { decoder_received_at: provenance.decodedAt, decoder_sequence: provenance.sequence }
              : {}),
          }),
          capture: serializeCapture(this.requireCapture(captureId, currentMember)),
        }
      })
      staged = null
      return result
    } finally {
      if (staged) {
        const removed = await this.worker
          .run({ op: 'remove-frame', captureId, frameId: staged })
          .catch(() => null)
        if (!removed?.ok) {
          this.orphans.set(staged, { captureId, release })
          release = () => {}
        }
      }
      release()
      this.pendingCaptures.delete(captureId)
    }
  }
}
