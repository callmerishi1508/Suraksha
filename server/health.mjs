import { HealthError } from './health-error.mjs'
import { intelligenceReadiness } from './intelligence-contracts.mjs'
import { semanticModelReadiness } from './semantic-detector.mjs'

export { HealthError } from './health-error.mjs'

const iso = (value) => new Date(value).toISOString()

const fail = (status, code, message) => {
  throw new HealthError(status, code, message)
}

export function healthRouteMethods(path) {
  return /^\/api\/sites\/[^/]+\/health$/.test(path) ? ['GET'] : null
}

/**
 * Read-only, site-scoped health projection. Every value is either measured from
 * the local process/database or explicitly labelled unavailable; it never
 * represents semantic model accuracy, camera coverage or AI readiness.
 */
export class HealthService {
  constructor({
    database,
    captures,
    streams,
    networkCaptures,
    analyses,
    live,
    now = Date.now,
    ffmpegPath,
    semanticModelPath,
  }) {
    Object.assign(this, {
      database,
      captures,
      streams,
      networkCaptures,
      analyses,
      live,
      now,
      ffmpegPath,
      semanticModelPath,
    })
  }

  member(session) {
    return this.captures.requireLiveMembership(session)
  }

  site(id, session) {
    const row = this.database
      .prepare('SELECT id,name,region FROM sites WHERE id=? AND workspace_id=?')
      .get(id, session.workspace_id)
    if (!row) fail(404, 'NOT_FOUND', 'Record not found.')
    return row
  }

  async route(path, session, request) {
    if (
      new URL(request.url, 'http://127.0.0.1').search ||
      [
        'x-workspace-id',
        'x-tenant-id',
        'x-organization-id',
        'x-path',
        'x-file-path',
        'content-disposition',
      ].some((header) => request.headers[header] !== undefined)
    )
      fail(
        400,
        'INVALID_BODY',
        'Client-selected scope, query parameters and paths are not accepted.',
      )
    const match = /^\/api\/sites\/([^/]+)\/health$/.exec(path)
    if (!match) fail(404, 'NOT_FOUND', 'Record not found.')
    const initialMember = this.member(session)
    this.site(match[1], session)
    const storage =
      initialMember.role === 'admin'
        ? (await this.captures.storageHealth(session)).storage
        : { status: 'not_exposed', measuredAt: null, reason: 'administrator_only' }
    // The probe awaits a worker. Authority and the site must still belong to the
    // same session/workspace when any counters or source status are projected.
    const member = this.member(session)
    const site = this.site(match[1], session)
    const checkedAt = iso(this.now())
    const sources = this.database
      .prepare(
        `SELECT id,name,kind FROM sources
         WHERE site_id=? AND EXISTS (SELECT 1 FROM sites s WHERE s.id=sources.site_id AND s.workspace_id=?)
         ORDER BY created_at,id`,
      )
      .all(site.id, member.workspace_id)
    const networkSources = this.database
      .prepare(
        'SELECT id FROM network_sources WHERE site_id=? AND workspace_id=? ORDER BY created_at,id',
      )
      .all(site.id, member.workspace_id)
    const streams = networkSources.map(({ id }) => {
      const status = this.streams.status(id)
      const stream = this.streams.streams.get(id)
      return stream && !this.streams.authorized(stream)
        ? {
            ...status,
            phase: 'unavailable',
            reason: 'authority_ended',
            frameAgeMs: null,
            lastFrameAt: null,
          }
        : status
    })
    const activeStreams = streams.filter((item) => item.phase === 'live').length
    const staleStreams = streams.filter((item) => item.phase === 'stale').length
    const browserSources = sources.filter((source) => source.kind === 'browser_camera').length
    const captures = this.database
      .prepare(
        `SELECT
           count(*) AS retained,
           COALESCE(sum(CASE WHEN state='open' THEN 1 ELSE 0 END),0) AS open,
           COALESCE(sum(CASE WHEN state IN ('expired','deleted') OR expires_at<=? THEN 1 ELSE 0 END),0) AS pendingCleanup,
           COALESCE(sum(frame_count),0) AS frames
         FROM captures WHERE site_id=? AND workspace_id=? AND purged_at IS NULL`,
      )
      .get(checkedAt, site.id, member.workspace_id)
    const analyses = this.database
      .prepare(
        `SELECT
           count(*) AS runs,
           COALESCE(sum(CASE WHEN state='processing' THEN 1 ELSE 0 END),0) AS processing,
           COALESCE(sum(CASE WHEN state='completed' THEN 1 ELSE 0 END),0) AS completed,
           COALESCE(sum(CASE WHEN state IN ('failed','interrupted','canceled') THEN 1 ELSE 0 END),0) AS incomplete
         FROM analysis_runs WHERE site_id=? AND workspace_id=?`,
      )
      .get(site.id, member.workspace_id)
    const incidents = this.database
      .prepare(
        `SELECT
           count(*) AS total,
           COALESCE(sum(CASE WHEN d.state IN ('new','acknowledged','investigating') THEN 1 ELSE 0 END),0) AS open,
           COALESCE(sum(CASE WHEN d.state='new' THEN 1 ELSE 0 END),0) AS new
         FROM derived_situations d
         WHERE d.site_id=? AND d.workspace_id=?`,
      )
      .get(site.id, member.workspace_id)
    const recording = this.live?.recordingHealth(site.id, member.workspace_id) ?? {
      runs: 0,
      activeRuns: 0,
      retainedSegments: 0,
      retainedBytes: 0,
      purgePendingSegments: 0,
      unavailableSegments: 0,
      orphanReconciliation: {
        status: 'unavailable',
        discovered: 0,
        changed: 0,
        unresolved: 0,
        reasons: ['live_recording_service_unavailable'],
        checkedAt: null,
      },
    }
    const analysisConfigured = Boolean(this.ffmpegPath || this.analyses?.injected)
    const previewConfigured = Boolean(this.ffmpegPath || this.streams?.injected)
    const decoderConfigured = analysisConfigured && previewConfigured
    const limitations = [
      'Browser preview health is client-local and is not measured by this server projection.',
      'No semantic model, identity, tracking, risk score or camera coverage claim is made.',
    ]
    if (sources.some((source) => source.kind === 'browser_camera'))
      limitations.push('At least one browser source has no server-side live health measurement.')
    if (!decoderConfigured)
      limitations.push(
        'Approved FFmpeg is not configured; RTSP sampling and analysis are unavailable.',
      )
    const reasons = []
    if (!analysisConfigured) reasons.push('analysis_decoder_not_configured')
    if (networkSources.length && !previewConfigured) reasons.push('preview_decoder_not_configured')
    if (captures.pendingCleanup) reasons.push('site_cleanup_pending')
    if (storage.status !== 'normal' && storage.status !== 'not_exposed')
      reasons.push(...storage.reasons)
    if (this.analyses.active?.shutdownFailed) reasons.push('analysis_worker_shutdown_failed')
    if (recording.orphanReconciliation.status !== 'clean')
      reasons.push('live_recording_reconciliation_attention')
    const serviceStatus =
      storage.status === 'unavailable' ? 'unavailable' : reasons.length ? 'degraded' : 'operational'
    const visibilityStatus = !sources.length
      ? 'unavailable'
      : !networkSources.length
        ? 'not_measured'
        : !activeStreams
          ? 'unavailable'
          : activeStreams < networkSources.length || browserSources > 0
            ? 'degraded'
            : 'live'
    if (visibilityStatus === 'unavailable') reasons.push('no_fresh_network_visibility')
    if (browserSources) reasons.push('browser_freshness_not_measured')
    if (staleStreams) reasons.push('stale_network_delivery')
    const status =
      serviceStatus === 'unavailable' || visibilityStatus === 'unavailable'
        ? 'unavailable'
        : serviceStatus === 'degraded' || visibilityStatus === 'degraded'
          ? 'degraded'
          : visibilityStatus === 'not_measured' || storage.status === 'not_exposed'
            ? 'not_measured'
            : 'operational'
    const semanticModel = await semanticModelReadiness(this.semanticModelPath)
    return {
      checkedAt,
      site: { id: site.id, name: site.name, region: site.region },
      status,
      reasons: [...new Set(reasons)],
      service: { status: serviceStatus },
      visibility: { status: visibilityStatus, browserFreshness: 'not_measured' },
      sources: {
        registered: sources.length,
        browser: browserSources,
        network: networkSources.length,
        activeNetworkLeases: activeStreams,
        staleNetworkLeases: staleStreams,
        statuses: streams,
      },
      captures: {
        retained: Number(captures.retained),
        open: Number(captures.open),
        pendingCleanup: Number(captures.pendingCleanup),
        frames: Number(captures.frames),
      },
      analysis: {
        runs: Number(analyses.runs),
        processing: Number(analyses.processing),
        completed: Number(analyses.completed),
        incomplete: Number(analyses.incomplete),
        detector: 'zone-pixel-change-v1',
        workerState:
          this.analyses.active?.row.site_id === site.id
            ? this.analyses.active.shutdownFailed
              ? 'shutdown_failed'
              : 'processing'
            : 'idle_for_site',
      },
      intelligence: intelligenceReadiness({ semanticModel }),
      incidents: {
        total: Number(incidents.total),
        open: Number(incidents.open),
        new: Number(incidents.new),
      },
      recording,
      decoder: {
        configured: decoderConfigured,
        analysisConfigured,
        previewConfigured,
        status: decoderConfigured ? 'configured' : 'unavailable',
        purpose: decoderConfigured
          ? 'Bounded RTSP PNG sampling and isolated saved-frame analysis'
          : 'No approved local decoder selected',
      },
      storage,
      limitations,
    }
  }
}
