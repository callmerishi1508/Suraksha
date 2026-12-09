import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { isIP } from 'node:net'
import { isAbsolute } from 'node:path'
import { transaction, appendAudit } from './database.mjs'
import { RtspDecoder } from './rtsp-decoder.mjs'

export class StreamError extends Error {
  constructor(status, code, message) {
    super(message)
    Object.assign(this, { status, code })
  }
}
const fail = (status, code, message) => {
  throw new StreamError(status, code, message)
}
const invalid = (message = 'Only the documented bounded fields are accepted.') =>
  fail(400, 'INVALID_BODY', message)
const iso = (value) => new Date(value).toISOString()
function fields(body, keys) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !keys.includes(key))
  )
    invalid()
}
function text(value, minimum, maximum, preserve = false) {
  if (
    typeof value !== 'string' ||
    [...value].length < minimum ||
    [...value].length > maximum ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value) ||
    value.trim().length < minimum
  )
    invalid('Text length or control characters are invalid.')
  return preserve ? value : value.trim()
}
export function validateRtspEndpoint(value) {
  if (typeof value !== 'string' || value.length > 500 || /[\s\p{Cc}\p{Cf}]/u.test(value))
    invalid('A bounded private-network RTSP endpoint is required.')
  let url
  try {
    url = new URL(value)
  } catch {
    invalid('A valid RTSP endpoint is required.')
  }
  const parts = url.hostname.split('.').map(Number)
  const privateHost =
    isIP(url.hostname) === 4 &&
    (parts[0] === 10 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) ||
      url.hostname === '127.0.0.1')
  if (
    url.protocol !== 'rtsp:' ||
    !privateHost ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    invalid(
      'Use RTSP with an authorized private IPv4 or loopback host. No embedded credentials, queries, fragments or public/link-local hosts.',
    )
  let decodedPath
  try {
    decodedPath = decodeURIComponent(url.pathname)
  } catch {
    invalid('RTSP path encoding is invalid.')
  }
  if (/[\p{Cc}\p{Cf}]/u.test(decodedPath)) invalid('RTSP path contains invalid characters.')
  const port = url.port ? Number(url.port) : 554
  if (!Number.isInteger(port) || port < 1 || port > 65535) invalid('RTSP port is invalid.')
  return url.href
}
function serializeSource(row) {
  return {
    id: row.id,
    siteId: row.site_id,
    name: row.name,
    kind: 'rtsp',
    endpointHost: new URL(row.endpoint).hostname,
    purpose: row.purpose,
    createdAt: row.created_at,
    createdBy: row.creator_name,
  }
}
export function streamRouteMethods(path) {
  if (/^\/api\/sites\/[^/]+\/network-sources$/.test(path)) return ['GET', 'POST']
  if (
    /^\/api\/sites\/[^/]+\/streams$/.test(path) ||
    /^\/api\/network-sources\/[^/]+\/frame$/.test(path)
  )
    return ['GET']
  if (/^\/api\/network-sources\/[^/]+\/(start|renew|stop)$/.test(path)) return ['POST']
  return null
}

export class StreamService {
  constructor({ database, now = Date.now, ffmpegPath, decoderFactory, streamLimits = {} }) {
    this.database = database
    this.now = now
    this.ffmpegPath = ffmpegPath || null
    this.factory = decoderFactory || ((options) => new RtspDecoder(options))
    this.injected = !!decoderFactory
    this.limits = {
      maxActive: 4,
      maxRegistered: 128,
      leaseMs: 30000,
      staleMs: 2500,
      startupMs: 10000,
      reconnects: 3,
      ...streamLimits,
    }
    if (Object.values(this.limits).some((value) => !Number.isSafeInteger(value) || value < 1))
      throw new Error('Invalid stream limits.')
    this.streams = new Map()
    this.closed = false
    this.timer = setInterval(() => this.watch(), 250)
    this.timer.unref()
  }
  member(session, admin = false) {
    const row = this.database
      .prepare(
        `SELECT s.user_id, s.workspace_id, u.name, m.role FROM sessions s JOIN memberships m ON m.user_id=s.user_id AND m.workspace_id=s.workspace_id JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.user_id=? AND s.workspace_id=? AND s.expires_at>?`,
      )
      .get(session.token_hash, session.user_id, session.workspace_id, this.now())
    if (!row) fail(401, 'AUTH_REQUIRED', 'Sign in to continue.')
    if (admin && row.role !== 'admin')
      fail(403, 'ACCESS_DENIED', 'Administrator authorization is required to operate streams.')
    return row
  }
  site(id, session) {
    if (
      !this.database
        .prepare('SELECT 1 FROM sites WHERE id=? AND workspace_id=?')
        .get(id, session.workspace_id)
    )
      fail(404, 'NOT_FOUND', 'Record not found.')
  }
  source(id, session) {
    const row = this.database
      .prepare(
        `SELECT n.*, u.name AS creator_name FROM network_sources n JOIN sites s ON s.id=n.site_id AND s.workspace_id=n.workspace_id JOIN users u ON u.id=n.created_by WHERE n.id=? AND n.workspace_id=?`,
      )
      .get(id, session.workspace_id)
    if (!row) fail(404, 'NOT_FOUND', 'Record not found.')
    return row
  }
  audit(row, member, action, details) {
    appendAudit(this.database, {
      workspaceId: row.workspace_id,
      userId: member.user_id,
      actor: member.name,
      action,
      target: row.id,
      details,
      occurredAt: iso(this.now()),
    })
  }
  status(id) {
    const stream = this.streams.get(id)
    if (!stream)
      return {
        sourceId: id,
        phase: 'stopped',
        receivedFrames: 0,
        lastFrameAt: null,
        frameAgeMs: null,
        width: null,
        height: null,
        restarts: 0,
        expiresAt: null,
        reason: 'not_started',
      }
    const age = stream.frame ? Math.max(0, this.now() - stream.frame.at) : null
    return {
      sourceId: id,
      phase: stream.stopping
        ? 'stopping'
        : stream.phase === 'live' && age > this.limits.staleMs
          ? 'stale'
          : stream.phase,
      receivedFrames: stream.receivedFrames,
      lastFrameAt: stream.frame ? iso(stream.frame.at) : null,
      frameAgeMs: age,
      width: stream.frame?.width ?? null,
      height: stream.frame?.height ?? null,
      restarts: stream.restarts,
      expiresAt: iso(stream.expiresAt),
      reason: stream.reason,
    }
  }
  async route(path, request, session, readJson) {
    if (
      new URL(request.url, 'http://127.0.0.1').search ||
      ['x-workspace-id', 'x-tenant-id', 'x-path', 'x-file-path'].some(
        (key) => request.headers[key] !== undefined,
      )
    )
      invalid('Client-selected scope, query parameters and paths are not accepted.')
    this.member(session)
    const collection = /^\/api\/sites\/([^/]+)\/network-sources$/.exec(path)
    if (collection) {
      this.site(collection[1], session)
      if (request.method === 'GET')
        return {
          sources: this.database
            .prepare(
              `SELECT n.*,u.name AS creator_name FROM network_sources n JOIN users u ON u.id=n.created_by WHERE n.site_id=? AND n.workspace_id=? ORDER BY n.created_at,n.rowid`,
            )
            .all(collection[1], session.workspace_id)
            .map(serializeSource),
        }
      this.member(session, true)
      const body = await readJson(request)
      fields(body, ['name', 'endpoint', 'purpose', 'authorized'])
      if (body.authorized !== true) invalid('Explicit authorized source access must be confirmed.')
      const name = text(body.name, 2, 80),
        endpoint = validateRtspEndpoint(body.endpoint),
        purpose = text(body.purpose, 10, 300)
      return transaction(this.database, () => {
        const member = this.member(session, true)
        this.site(collection[1], session)
        if (
          this.database
            .prepare('SELECT count(*) AS n FROM network_sources WHERE workspace_id=?')
            .get(session.workspace_id).n >= this.limits.maxRegistered
        )
          fail(409, 'SOURCE_LIMIT', 'Network source registry capacity reached.')
        const normalized = name.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ')
        if (
          this.database
            .prepare('SELECT 1 FROM network_sources WHERE site_id=? AND normalized_name=?')
            .get(collection[1], normalized)
        )
          fail(409, 'DUPLICATE_SOURCE', 'This source name is already registered at the site.')
        const id = randomUUID()
        this.database
          .prepare(
            'INSERT INTO network_sources(id,workspace_id,site_id,name,normalized_name,endpoint,purpose,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
          )
          .run(
            id,
            session.workspace_id,
            collection[1],
            name,
            normalized,
            endpoint,
            purpose,
            member.user_id,
            iso(this.now()),
          )
        const row = this.source(id, session)
        this.database
          .prepare(
            'INSERT INTO sources(id,site_id,name,normalized_name,kind,created_by,created_at) VALUES(?,?,?,?,?,?,?)',
          )
          .run(id, collection[1], name, normalized, 'rtsp', member.user_id, iso(this.now()))
        this.audit(
          row,
          member,
          'network_source.registered',
          'Registered an explicitly authorized network source. No connection or hardware identity is asserted.',
        )
        return { source: serializeSource(row) }
      })
    }
    const list = /^\/api\/sites\/([^/]+)\/streams$/.exec(path)
    if (list) {
      this.site(list[1], session)
      return {
        streams: this.database
          .prepare('SELECT id FROM network_sources WHERE site_id=? AND workspace_id=?')
          .all(list[1], session.workspace_id)
          .map((row) => ({
            ...this.status(row.id),
            owned: this.streams.get(row.id)?.session.token_hash === session.token_hash,
            capture: this.networkCaptures?.status(row.id) ?? null,
          })),
        limits: {
          maxActive: this.limits.maxActive,
          leaseMs: this.limits.leaseMs,
          staleMs: this.limits.staleMs,
          previewFps: 3,
          maxWidth: 640,
          maxHeight: 360,
        },
        decoderConfigured: this.injected || !!this.ffmpegPath,
      }
    }
    const matched = /^\/api\/network-sources\/([^/]+)\/(frame|start|renew|stop)$/.exec(path)
    const row = this.source(matched[1], session),
      action = matched[2]
    if (action === 'frame') {
      const stream = this.streams.get(row.id)
      if (
        !stream ||
        stream.stopping ||
        !stream.frame ||
        this.now() - stream.frame.at > this.limits.staleMs ||
        !this.authorized(stream)
      )
        fail(503, 'FRAME_UNAVAILABLE', 'No fresh authorized decoded frame is available.')
      return {
        bytes: Buffer.from(stream.frame.bytes),
        sequence: stream.receivedFrames,
        decodedAt: iso(stream.frame.at),
      }
    }
    this.member(session, true)
    const body = await readJson(request)
    fields(body, action === 'start' ? ['authorized', 'username', 'password'] : [])
    const member = this.member(session, true)
    this.source(row.id, session)
    if (action === 'start') {
      if (body.authorized !== true) invalid('Explicit camera and scene authorization is required.')
      const username = text(body.username ?? '', 0, 100, true),
        password = text(body.password ?? '', 0, 200, true)
      if (this.streams.has(row.id))
        fail(
          409,
          'STREAM_IN_USE',
          'This source already has a stream lease. Stop it before starting again.',
        )
      if (this.streams.size >= this.limits.maxActive)
        fail(
          429,
          'STREAM_CAPACITY',
          'The bounded decoder pool is full. Stop a stream before starting another.',
        )
      if (!this.injected) {
        if (!this.ffmpegPath || !isAbsolute(this.ffmpegPath))
          fail(
            503,
            'DECODER_UNAVAILABLE',
            'Select an approved FFmpeg runtime before starting network cameras.',
          )
        try {
          await access(this.ffmpegPath)
        } catch {
          fail(503, 'DECODER_UNAVAILABLE', 'The configured media runtime is unavailable.')
        }
        this.member(session, true)
        this.source(row.id, session)
        if (this.streams.has(row.id) || this.streams.size >= this.limits.maxActive)
          fail(
            429,
            'STREAM_CAPACITY',
            'The decoder pool changed while starting; try after a stream stops.',
          )
      }
      const url = new URL(row.endpoint)
      url.username = username
      url.password = password
      const stream = {
        row,
        session: { ...session },
        member,
        endpoint: url.href,
        phase: 'connecting',
        receivedFrames: 0,
        frame: null,
        restarts: 0,
        startedAt: this.now(),
        expiresAt: this.now() + this.limits.leaseMs,
        reason: 'awaiting_frames',
        generation: 0,
        stopping: false,
        decoder: null,
      }
      this.streams.set(row.id, stream)
      try {
        transaction(this.database, () =>
          this.audit(
            row,
            member,
            'stream.requested',
            'Requested a leased local RTSP decode. Credentials stay in process memory; no recording or inference is started.',
          ),
        )
        this.launch(stream)
      } catch {
        await this.stop(stream, 'start_failed', false)
        fail(500, 'STREAM_START_FAILED', 'Stream startup failed safely. No frames are substituted.')
      }
      return { stream: this.status(row.id) }
    }
    const stream = this.streams.get(row.id)
    if (!stream) return { stream: this.status(row.id) }
    if (stream.session.token_hash !== session.token_hash)
      fail(403, 'STREAM_OWNER', 'Only this lease owner may renew or stop the stream.')
    if (action === 'renew') {
      if (this.now() >= stream.expiresAt) {
        await this.stop(stream, 'lease_expired')
        fail(
          409,
          'LEASE_ENDED',
          'The previous lease expired. Start an authorized stream again explicitly.',
        )
      }
      stream.expiresAt = this.now() + this.limits.leaseMs
      return { stream: this.status(row.id) }
    }
    await this.stop(stream, 'operator_stop')
    this.member(session, true)
    return { stream: this.status(row.id) }
  }
  authorized(stream) {
    try {
      this.member(stream.session, true)
      const current = this.source(stream.row.id, stream.session)
      return (
        current.endpoint === stream.row.endpoint &&
        current.site_id === stream.row.site_id &&
        current.purpose === stream.row.purpose &&
        this.now() < stream.expiresAt &&
        !this.closed
      )
    } catch {
      return false
    }
  }
  launch(stream) {
    if (stream.stopping || !this.authorized(stream)) {
      void this.stop(stream, 'authorization_or_lease_ended').catch(() => {})
      return
    }
    const generation = ++stream.generation
    stream.startedAt = this.now()
    stream.phase = stream.restarts ? 'reconnecting' : 'connecting'
    try {
      const decoder = this.factory({ executable: this.ffmpegPath, endpoint: stream.endpoint })
      stream.decoder = decoder
      decoder.on('frame', (frame) => {
        if (stream.generation !== generation || stream.stopping || !this.authorized(stream)) return
        stream.frame = { ...frame, at: this.now() }
        stream.receivedFrames++
        stream.phase = 'live'
        stream.reason = 'frames_received'
      })
      decoder.on('failure', () => {
        if (stream.generation === generation) void this.retry(stream)
      })
      decoder.on('closed', () => {
        if (stream.generation === generation) void this.retry(stream)
      })
    } catch {
      void this.retry(stream)
    }
  }
  async retry(stream) {
    if (stream.stopping || stream.retrying) return
    stream.retrying = true
    stream.generation++
    stream.frame = null
    const decoder = stream.decoder
    stream.decoder = null
    stream.decoderClosing = decoder?.stop()
    try {
      await stream.decoderClosing
    } catch {
      stream.phase = 'error'
      stream.reason = 'decoder_shutdown_failed'
      stream.retrying = false
      return
    }
    if (!this.authorized(stream) || stream.stopping) {
      stream.retrying = false
      void this.stop(stream, 'authorization_or_lease_ended').catch(() => {})
      return
    }
    if (stream.restarts >= this.limits.reconnects) {
      stream.phase = 'error'
      stream.reason = 'reconnect_limit'
      stream.retrying = false
      return
    }
    stream.restarts++
    stream.phase = 'reconnecting'
    stream.reason = 'delivery_interrupted'
    stream.retryTimer = setTimeout(
      () => {
        stream.retrying = false
        this.launch(stream)
      },
      Math.min(4000, 500 * 2 ** stream.restarts),
    )
  }
  watch() {
    for (const stream of this.streams.values()) {
      if (stream.stopping) continue
      if (!this.authorized(stream)) {
        void this.stop(stream, 'authorization_or_lease_ended').catch(() => {})
        continue
      }
      if (
        stream.decoder &&
        !stream.retrying &&
        (stream.frame
          ? this.now() - stream.frame.at > 5000
          : this.now() - stream.startedAt > this.limits.startupMs)
      )
        void this.retry(stream)
    }
  }
  async stop(stream, reason, audit = true) {
    if (stream.stopPromise) return stream.stopPromise
    stream.stopping = true
    stream.generation++
    clearTimeout(stream.retryTimer)
    stream.frame = null
    stream.stopPromise = (async () => {
      await this.networkCaptures?.stopSource(stream.row.id, 'stream_ended')
      await this.liveAnalyses?.stopSource(stream.row.id, 'stream_ended')
      await Promise.all([stream.decoder?.stop(), stream.decoderClosing])
      stream.decoder = null
      stream.endpoint = ''
      if (this.streams.get(stream.row.id) === stream) this.streams.delete(stream.row.id)
      if (audit)
        transaction(this.database, () =>
          this.audit(
            stream.row,
            stream.member,
            'stream.stopped',
            `Stopped leased preview decode: ${reason}. Separately authorized captures retain their own lifecycle.`,
          ),
        )
    })()
    return stream.stopPromise
  }
  async close() {
    this.closed = true
    clearInterval(this.timer)
    await Promise.all(
      [...this.streams.values()].map((stream) => this.stop(stream, 'application_closed')),
    )
  }
}
