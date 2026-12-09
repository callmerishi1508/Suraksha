import { transaction } from './database.mjs'
import { StreamError } from './streams.mjs'
import { RtspPngDecoder } from './rtsp-decoder.mjs'

const iso = (value) => new Date(value).toISOString()
const fail = (status, code, message) => {
  throw new StreamError(status, code, message)
}
export function networkCaptureRouteMethods(path) {
  return /^\/api\/network-sources\/[^/]+\/(capture|capture-stop)$/.test(path) ? ['POST'] : null
}

// One separately authorized foreground PNG sampling decoder. No queued captures,
// browser-supplied bytes, credentials on disk, background resumption or reconnect.
export class NetworkCaptureService {
  constructor({ database, captures, streams, now = Date.now, ffmpegPath, networkDecoderFactory }) {
    Object.assign(this, { database, captures, streams, now, ffmpegPath })
    this.factory = networkDecoderFactory ?? ((options) => new RtspPngDecoder(options))
    this.active = null
    this.closed = false
    this.timer = setInterval(() => this.watch(), 250)
    this.timer.unref()
  }
  status(sourceId) {
    const job = this.active
    if (!job || job.source.id !== sourceId || !job.capture) return null
    const row = this.database
      .prepare('SELECT state,frame_count,total_bytes,deadline_at FROM captures WHERE id=?')
      .get(job.capture.id)
    return {
      id: job.capture.id,
      state: job.stopping ? 'stopping' : row.state,
      frameCount: row.frame_count,
      totalBytes: row.total_bytes,
      deadlineAt: row.deadline_at,
      decodedFrames: job.decoded,
      skippedFrames: job.skipped,
    }
  }
  verify(job) {
    if (
      this.closed ||
      job.stopping ||
      this.active !== job ||
      this.streams.streams.get(job.source.id) !== job.stream ||
      job.stream.stopping ||
      !this.streams.authorized(job.stream)
    )
      fail(
        409,
        'CAPTURE_AUTHORITY_ENDED',
        'The stream authorization ended. No further samples can be committed.',
      )
    const source = this.streams.source(job.source.id, job.session)
    if (
      source.site_id !== job.source.site_id ||
      source.endpoint !== job.source.endpoint ||
      source.purpose !== job.source.purpose
    )
      fail(409, 'CAPTURE_AUTHORITY_ENDED', 'Network source configuration changed.')
  }
  async route(path, request, session, readJson) {
    if (
      new URL(request.url, 'http://127.0.0.1').search ||
      [
        'x-workspace-id',
        'x-tenant-id',
        'x-organization-id',
        'x-path',
        'x-file-path',
        'content-disposition',
      ].some((key) => request.headers[key] !== undefined)
    )
      fail(400, 'INVALID_BODY', 'Client-selected scope or paths are not accepted.')
    this.streams.member(session, true)
    const [, id, action] = /^\/api\/network-sources\/([^/]+)\/(capture|capture-stop)$/.exec(path)
    const source = this.streams.source(id, session)
    const body = await readJson(request)
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some(
        (key) => !(action === 'capture' ? ['authorized', 'purpose'] : []).includes(key),
      )
    )
      fail(400, 'INVALID_BODY', 'Use only the documented network capture fields.')
    this.streams.member(session, true)
    this.streams.source(id, session)
    if (action === 'capture-stop') {
      const job = this.active
      if (!job || job.source.id !== id) return { stopped: true }
      if (job.session.token_hash !== session.token_hash)
        fail(403, 'CAPTURE_OWNER', 'Only the capture session may stop its owned sampler.')
      await this.stop(job, 'operator_stop', true)
      this.streams.member(session, true)
      return {
        stopped: true,
        capture: (await this.captures.getCapture(job.capture.id, session)).capture,
      }
    }
    if (body.authorized !== true)
      fail(400, 'AUTHORIZATION_REQUIRED', 'Separately authorize saving network-camera PNG samples.')
    if (
      typeof body.purpose !== 'string' ||
      [...body.purpose.trim()].length < 10 ||
      [...body.purpose.trim()].length > 300 ||
      /[\p{Cc}\p{Cf}\p{Cs}]/u.test(body.purpose)
    )
      fail(400, 'INVALID_BODY', 'A bounded capture purpose of 10–300 characters is required.')
    const stream = this.streams.streams.get(id)
    if (
      !stream ||
      stream.stopping ||
      !this.streams.authorized(stream) ||
      !stream.frame ||
      this.now() - stream.frame.at > this.streams.limits.staleMs
    )
      fail(
        409,
        'STREAM_NOT_READY',
        'Start an authorized stream and wait for fresh delivery before saving samples.',
      )
    if (stream.session.token_hash !== session.token_hash)
      fail(403, 'CAPTURE_OWNER', 'Only the live lease owner may authorize saving.')
    if (this.active || this.closed)
      fail(
        429,
        'NETWORK_CAPTURE_BUSY',
        'One bounded network sampler is already active. No request was queued.',
      )
    const job = {
      source,
      stream,
      session: { ...session },
      purpose: body.purpose.trim(),
      decoded: 0,
      skipped: 0,
      startedAt: this.now(),
      lastFrameAt: null,
      dimensions: null,
      pending: null,
      nextAt: 0,
      stopping: false,
      decoder: null,
    }
    this.active = job
    try {
      const result = await this.captures.start(
        source.site_id,
        id,
        session,
        { authorized: true },
        {
          kind: 'rtsp',
          verify: () => this.verify(job),
          prepare: (row) =>
            this.database
              .prepare(
                'INSERT INTO network_capture_origins(capture_id,workspace_id,site_id,network_source_id,purpose) VALUES(?,?,?,?,?)',
              )
              .run(row.id, row.workspace_id, row.site_id, id, job.purpose),
        },
      )
      job.capture = result.capture
      this.verify(job)
      job.decoder = this.factory({ executable: this.ffmpegPath, endpoint: stream.endpoint })
      job.decoder.on('frame', (frame) => this.frame(job, frame))
      job.decoder.on('failure', () => {
        void this.stop(job, 'decoder_failed').catch(() => {})
      })
      job.decoder.on('closed', () => {
        void this.stop(job, 'decoder_ended').catch(() => {})
      })
      return result
    } catch (error) {
      await this.stop(job, 'start_failed')
      if (!job.capture && !(error instanceof StreamError) && !error.status)
        throw new StreamError(
          500,
          'NETWORK_CAPTURE_START_FAILED',
          'Network sample capture could not be admitted. No capture record was retained.',
        )
      throw error instanceof StreamError || error.status
        ? error
        : new StreamError(
            503,
            'DECODER_UNAVAILABLE',
            'The network sampler could not start. No samples were substituted.',
          )
    }
  }
  frame(job, frame) {
    if (job.stopping || this.closed) return
    const decodedAt = iso(this.now()),
      sequence = ++job.decoded
    job.lastFrameAt = this.now()
    if (
      job.dimensions &&
      (frame.width !== job.dimensions.width || frame.height !== job.dimensions.height)
    ) {
      void this.stop(job, 'dimensions_changed').catch(() => {})
      return
    }
    job.dimensions ??= { width: frame.width, height: frame.height }
    if (job.pending || this.now() < job.nextAt) {
      job.skipped++
      return
    }
    try {
      this.verify(job)
    } catch {
      void this.stop(job, 'authorization_ended').catch(() => {})
      return
    }
    const capture = this.database.prepare('SELECT * FROM captures WHERE id=?').get(job.capture.id)
    if (capture.state !== 'open' || this.now() >= Date.parse(capture.deadline_at)) {
      void this.stop(job, 'deadline', true).catch(() => {})
      return
    }
    job.pending = this.captures
      .store(capture.id, job.session, {
        sequenceHeader: String(capture.frame_count + 1),
        clientCapturedAt: decodedAt,
        readBytes: async () => Buffer.from(frame.bytes),
        verify: () => this.verify(job),
        provenance: { decodedAt, sequence },
      })
      .then((result) => {
        job.nextAt = this.now() + this.captures.limits.minIntervalMs
        if (result.capture.frameCount >= this.captures.limits.maxFrames)
          void this.stop(job, 'frame_limit', true).catch(() => {})
      })
      .catch(() => {
        if (!job.stopping) void this.stop(job, 'storage_or_authority_failed').catch(() => {})
      })
      .finally(() => {
        job.pending = null
      })
  }
  watch() {
    const job = this.active
    if (!job || job.stopping || !job.capture) return
    try {
      this.verify(job)
    } catch {
      void this.stop(job, 'authorization_ended').catch(() => {})
      return
    }
    const row = this.database.prepare('SELECT * FROM captures WHERE id=?').get(job.capture.id)
    if (
      job.lastFrameAt === null
        ? this.now() - job.startedAt > 10000
        : this.now() - job.lastFrameAt > 5000
    ) {
      void this.stop(job, 'sampling_delivery_stale').catch(() => {})
      return
    }
    if (row.state !== 'open' || this.now() >= Date.parse(row.deadline_at))
      void this.stop(
        job,
        row.state === 'closed' ? 'capture_closed' : 'deadline',
        row.state === 'closed' || this.now() >= Date.parse(row.deadline_at),
      ).catch(() => {})
  }
  stopSource(sourceId, reason) {
    return this.active?.source.id === sourceId ? this.stop(this.active, reason) : Promise.resolve()
  }
  stop(job, reason, complete = false) {
    if (job.stopPromise) return job.stopPromise
    job.stopping = true
    job.stopPromise = Promise.resolve().then(async () => {
      await job.decoder?.stop()
      await job.pending
      if (job.capture)
        transaction(this.database, () => {
          const row = this.database.prepare('SELECT * FROM captures WHERE id=?').get(job.capture.id)
          this.database
            .prepare(
              'UPDATE network_capture_origins SET decoded_frames=?,skipped_frames=? WHERE capture_id=?',
            )
            .run(job.decoded, job.skipped, row.id)
          if (row.state === 'open')
            this.database
              .prepare('UPDATE captures SET state=?,finished_at=?,close_reason=? WHERE id=?')
              .run(complete ? 'closed' : 'interrupted', iso(this.now()), reason, row.id)
          this.captures.audit(
            row,
            null,
            'network_capture.stopped',
            `Stopped bounded server-side PNG sampler: ${reason}. Committed samples retain their existing expiry; sensor timing is unavailable.`,
          )
        })
      if (this.active === job) this.active = null
    })
    job.stopPromise.catch(() => {})
    return job.stopPromise
  }
  async close() {
    this.closed = true
    clearInterval(this.timer)
    if (this.active) await this.stop(this.active, 'application_closed')
  }
}
