import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { transaction, appendAudit } from './database.mjs'
import { AnalysisWorker } from './analysis-worker.mjs'
import { DETECTOR_VERSION } from './visual-change.mjs'
import {
  DEFAULT_SEMANTIC_MODEL_PATH,
  SEMANTIC_DETECTOR_VERSION,
  SemanticDetector,
} from './semantic-detector.mjs'
import { runSemanticPipeline, SEMANTIC_PIPELINE_VERSION } from './semantic-pipeline.mjs'

export class AnalysisError extends Error {
  constructor(status, code, message) {
    super(message)
    Object.assign(this, { status, code })
  }
}
const fail = (status, code, message) => {
  throw new AnalysisError(status, code, message)
}
const invalid = () => fail(400, 'INVALID_BODY', 'Use only the documented, bounded analysis fields.')
const iso = (time) => new Date(time).toISOString()
function validateResult(result, frames, config) {
  const invalidResult = () => {
    throw new Error('Invalid bounded worker result')
  }
  if (
    !result ||
    result.version !== DETECTOR_VERSION ||
    result.width !== 160 ||
    result.height !== 90 ||
    !Array.isArray(result.observations) ||
    result.observations.length !== frames.length - 1 ||
    !Array.isArray(result.episodes) ||
    result.episodes.length > 14 ||
    !Array.isArray(result.limitations) ||
    !result.limitations.length ||
    result.limitations.length > 10 ||
    result.limitations.some((item) => typeof item !== 'string' || item.length > 1000) ||
    Buffer.byteLength(JSON.stringify(result)) > 100000
  )
    invalidResult()
  const expectedEpisodes = []
  if (
    result.metrics &&
    (!['decodeMs', 'comparisonMs', 'workerMs'].every(
      (key) =>
        Number.isFinite(result.metrics[key]) &&
        result.metrics[key] >= 0 &&
        result.metrics[key] <= 120000,
    ) ||
      result.metrics.inputBytes !== frames.reduce((sum, frame) => sum + frame.bytes, 0))
  )
    invalidResult()
  let episode = null
  const finish = () => {
    if (episode && episode.supportingFrameIds.length - 1 >= config.minConsecutive)
      expectedEpisodes.push(episode)
    episode = null
  }
  for (let index = 0; index < result.observations.length; index++) {
    const observation = result.observations[index],
      previous = frames[index],
      current = frames[index + 1]
    const gap = Date.parse(current.receivedAt) - Date.parse(previous.receivedAt)
    if (
      !observation ||
      observation.previousFrameId !== previous.id ||
      observation.frameId !== current.id ||
      observation.sequence !== current.sequence ||
      observation.receivedAt !== current.receivedAt ||
      observation.gapMs !== gap
    )
      invalidResult()
    const fraction = (value) =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    if (gap > config.maximumGapMs) {
      if (
        observation.reason !== 'gap_reset' ||
        observation.qualified !== false ||
        observation.zoneChangedFraction !== null ||
        observation.globalChangedFraction !== null
      )
        invalidResult()
    } else {
      if (
        !fraction(observation.zoneChangedFraction) ||
        !fraction(observation.globalChangedFraction)
      )
        invalidResult()
      const reason =
        observation.globalChangedFraction >= 0.65
          ? 'global_change'
          : observation.zoneChangedFraction >= config.changedFraction
            ? 'zone_change'
            : 'below_threshold'
      if (observation.reason !== reason || observation.qualified !== (reason === 'zone_change'))
        invalidResult()
    }
    if (!observation.qualified) {
      finish()
      continue
    }
    if (!episode)
      episode = {
        firstFrameId: previous.id,
        lastFrameId: current.id,
        supportingFrameIds: [previous.id, current.id],
        startAt: previous.receivedAt,
        endAt: current.receivedAt,
        peakZoneChangedFraction: observation.zoneChangedFraction,
      }
    else {
      episode.lastFrameId = current.id
      episode.supportingFrameIds.push(current.id)
      episode.endAt = current.receivedAt
      episode.peakZoneChangedFraction = Math.max(
        episode.peakZoneChangedFraction,
        observation.zoneChangedFraction,
      )
    }
  }
  finish()
  if (JSON.stringify(result.episodes) !== JSON.stringify(expectedEpisodes)) invalidResult()
}
function fields(body, allowed) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !allowed.includes(key))
  )
    invalid()
}
function text(value, min, max) {
  if (
    typeof value !== 'string' ||
    [...value.trim()].length < min ||
    [...value.trim()].length > max ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
    invalid()
  return value.trim()
}
function configuration(zone) {
  fields(zone, ['x', 'y', 'width', 'height'])
  if (
    ['x', 'y', 'width', 'height'].some(
      (key) =>
        typeof zone[key] !== 'number' ||
        !Number.isFinite(zone[key]) ||
        zone[key] < 0 ||
        zone[key] > 1,
    ) ||
    zone.width < 0.05 ||
    zone.height < 0.05 ||
    zone.x + zone.width > 1 ||
    zone.y + zone.height > 1
  )
    invalid()
  return { zone, deltaThreshold: 30, changedFraction: 0.12, maximumGapMs: 2500, minConsecutive: 2 }
}

function semanticConfiguration(body) {
  const rectangle = body.zone ? configuration(body.zone).zone : { x: 0, y: 0, width: 1, height: 1 }
  const polygon = body.polygon ?? [
    { x: rectangle.x, y: rectangle.y },
    { x: rectangle.x + rectangle.width, y: rectangle.y },
    { x: rectangle.x + rectangle.width, y: rectangle.y + rectangle.height },
    { x: rectangle.x, y: rectangle.y + rectangle.height },
  ]
  if (
    !Array.isArray(polygon) ||
    polygon.length < 3 ||
    polygon.length > 12 ||
    polygon.some(
      (point) =>
        !point ||
        typeof point !== 'object' ||
        ['x', 'y'].some(
          (key) =>
            typeof point[key] !== 'number' ||
            !Number.isFinite(point[key]) ||
            point[key] < 0 ||
            point[key] > 1,
        ),
    )
  )
    invalid()
  const accessEvents = body.accessEvents ?? []
  const accessEventIds = new Set()
  if (
    !Array.isArray(accessEvents) ||
    accessEvents.length > 100 ||
    accessEvents.some((event) => {
      const duplicate = typeof event?.id === 'string' && accessEventIds.has(event.id)
      if (typeof event?.id === 'string') accessEventIds.add(event.id)
      return (
        duplicate ||
        !event ||
        typeof event !== 'object' ||
        Object.keys(event).some(
          (key) => !['id', 'occurredAt', 'authorized', 'authorizationState'].includes(key),
        ) ||
        typeof event.id !== 'string' ||
        event.id.length < 1 ||
        event.id.length > 100 ||
        !Number.isFinite(Date.parse(event.occurredAt)) ||
        event.authorized !== true ||
        (event.authorizationState !== undefined &&
          !['confirmed', 'ambiguous'].includes(event.authorizationState))
      )
    })
  )
    invalid()
  return {
    mode: 'semantic',
    zone: rectangle,
    polygon,
    dwellMs:
      typeof body.dwellMs === 'number' && Number.isSafeInteger(body.dwellMs)
        ? Math.min(60000, Math.max(1000, body.dwellMs))
        : 5000,
    accessToleranceMs:
      typeof body.accessToleranceMs === 'number' && Number.isSafeInteger(body.accessToleranceMs)
        ? Math.min(30000, Math.max(1000, body.accessToleranceMs))
        : 5000,
    inferenceTimeoutMs:
      typeof body.inferenceTimeoutMs === 'number' && Number.isSafeInteger(body.inferenceTimeoutMs)
        ? Math.min(120000, Math.max(1000, body.inferenceTimeoutMs))
        : 120000,
    accessEvents: accessEvents.map((event) => ({
      id: event.id.trim(),
      occurredAt: new Date(event.occurredAt).toISOString(),
      authorized: true,
      authorizationState: event.authorizationState || 'confirmed',
    })),
  }
}

function validateSemanticResult(result, frames) {
  if (
    !result ||
    result.version !== SEMANTIC_PIPELINE_VERSION ||
    !Array.isArray(result.detections) ||
    result.detections.length > frames.length * 100 ||
    !Array.isArray(result.tracks) ||
    result.tracks.length > result.detections.length ||
    !Array.isArray(result.observations) ||
    result.observations.length !== frames.length ||
    !Array.isArray(result.situations) ||
    result.situations.length > 29 ||
    !Array.isArray(result.limitations) ||
    !result.limitations.length ||
    Buffer.byteLength(JSON.stringify(result)) > 900000
  )
    throw new Error('Invalid bounded semantic worker result')
  if (result.observations.some((observation, index) => observation.frameId !== frames[index].id))
    throw new Error('Semantic observations must preserve frame order.')
}

function compactSemanticResult(result) {
  return {
    version: result.version,
    model: result.model ?? result.detections[0]?.model ?? null,
    observations: result.observations,
    objectAssociations: result.objectAssociations,
    suppressed: result.suppressed,
    metrics: result.metrics,
    situations: result.situations,
    episodes: result.episodes,
    limitations: result.limitations,
  }
}
export function analysisRouteMethods(path) {
  if (/^\/api\/sites\/[^/]+\/analyses$/.test(path)) return ['GET', 'POST']
  if (
    /^\/api\/sites\/[^/]+\/situations$/.test(path) ||
    /^\/api\/analyses\/[^/]+(?:\/bundle)?$/.test(path)
  )
    return ['GET']
  if (/^\/api\/sites\/[^/]+\/incidents$/.test(path) || /^\/api\/incidents\/[^/]+$/.test(path))
    return ['GET']
  if (
    /^\/api\/analyses\/[^/]+\/(cancel|delete)$/.test(path) ||
    /^\/api\/situations\/[^/]+\/review$/.test(path)
  )
    return ['POST']
  return null
}

export class AnalysisService {
  constructor({
    database,
    captures,
    now = Date.now,
    ffmpegPath,
    analysisFactory,
    semanticFactory,
    semanticModelPath = DEFAULT_SEMANTIC_MODEL_PATH,
  }) {
    Object.assign(this, { database, captures, now, ffmpegPath, semanticModelPath })
    this.factory = analysisFactory || (() => new AnalysisWorker({ executable: ffmpegPath }))
    this.injected = Boolean(analysisFactory)
    this.semanticFactory =
      semanticFactory || (() => new SemanticDetector({ modelPath: semanticModelPath }))
    this.semanticInjected = Boolean(semanticFactory)
    this.active = null
    this.closed = false
    transaction(database, () => {
      for (const row of database
        .prepare("SELECT * FROM analysis_runs WHERE state='processing'")
        .all()) {
        database
          .prepare(
            "UPDATE analysis_runs SET state='interrupted',error_code='APPLICATION_RESTART',completed_at=? WHERE id=?",
          )
          .run(iso(now()), row.id)
        this.audit(
          row,
          null,
          'analysis.interrupted',
          'Interrupted unfinished analysis on restart. No inference was resumed.',
        )
      }
    })
  }
  member(session, admin = false) {
    return this.captures.requireLiveMembership(session, admin ? 'admin' : null)
  }
  audit(row, member, action, details) {
    appendAudit(this.database, {
      workspaceId: row.workspace_id,
      userId: member?.user_id ?? row.created_by,
      actor: member?.name ?? 'Local analysis service',
      action,
      target: row.id,
      details,
      occurredAt: iso(this.now()),
    })
  }
  site(id, session) {
    if (
      !this.database
        .prepare('SELECT 1 FROM sites WHERE id=? AND workspace_id=?')
        .get(id, session.workspace_id)
    )
      fail(404, 'NOT_FOUND', 'Record not found.')
  }
  run(id, session) {
    const row = this.database
      .prepare(
        'SELECT r.*,u.name AS creator_name FROM analysis_runs r JOIN sites s ON s.id=r.site_id AND s.workspace_id=r.workspace_id JOIN users u ON u.id=r.created_by WHERE r.id=? AND r.workspace_id=?',
      )
      .get(id, session.workspace_id)
    if (!row) fail(404, 'NOT_FOUND', 'Record not found.')
    return row
  }
  manifest(captureId, session) {
    const capture = this.captures.requireCapture(captureId, session)
    this.captures.available(capture)
    if (capture.state !== 'closed')
      fail(
        409,
        'CAPTURE_NOT_CLOSED',
        'Stop and close the sampled capture before analysis. Interrupted or open captures are not accepted.',
      )
    const frames = this.database
      .prepare(
        'SELECT f.*,n.decoder_received_at,n.decoder_sequence FROM capture_frames f LEFT JOIN network_capture_frames n ON n.frame_id=f.id WHERE f.capture_id=? ORDER BY f.sequence',
      )
      .all(captureId)
      .map((row) => ({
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
      }))
    if (frames.length < 3 || frames.length > 30)
      fail(
        409,
        'INSUFFICIENT_FRAMES',
        'A closed capture containing 3–30 retained samples is required.',
      )
    if (
      frames.some((frame) => frame.width !== frames[0].width || frame.height !== frames[0].height)
    )
      fail(
        409,
        'CHANGING_DIMENSIONS',
        'Changing sample dimensions require a new capture; no comparisons were made.',
      )
    return { capture, frames }
  }
  valid(job) {
    if (this.closed || job.canceled) return false
    try {
      this.member(job.session, true)
      const current = this.manifest(job.row.capture_id, job.session)
      return (
        current.capture.site_id === job.row.site_id &&
        JSON.stringify(current.frames) === job.row.frame_manifest_json
      )
    } catch {
      return false
    }
  }
  serialize(row, detail = false) {
    const capture = this.database
      .prepare(
        'SELECT c.*,s.name AS source_name,s.kind AS source_kind FROM captures c JOIN sources s ON s.id=c.source_id WHERE c.id=?',
      )
      .get(row.capture_id)
    let situations =
      row.detector_version === SEMANTIC_DETECTOR_VERSION
        ? []
        : this.database
            .prepare(
              `SELECT d.*,u.name AS reviewer_name,e.id AS event_id,e.kind AS event_kind,e.first_observed_at,e.last_observed_at,e.detector_version AS event_detector_version
               FROM derived_situations d LEFT JOIN users u ON u.id=d.reviewed_by
               LEFT JOIN intelligence_situation_events se ON se.situation_id=d.id
               LEFT JOIN intelligence_events e ON e.id=se.event_id
               WHERE d.run_id=? ORDER BY episode_index`,
            )
            .all(row.id)
            .map((item) => ({
              id: item.id,
              runId: item.run_id,
              episodeIndex: item.episode_index,
              state: item.state,
              reviewNote: item.review_note,
              reviewedAt: item.reviewed_at,
              reviewedBy: item.reviewer_name,
              revision: item.revision,
              event: item.event_id
                ? {
                    id: item.event_id,
                    kind: item.event_kind,
                    firstObservedAt: item.first_observed_at,
                    lastObservedAt: item.last_observed_at,
                    detectorVersion: item.event_detector_version,
                    evidenceCount: this.database
                      .prepare(
                        'SELECT count(*) AS n FROM intelligence_evidence WHERE situation_id=?',
                      )
                      .get(item.id).n,
                  }
                : null,
            }))
    if (row.detector_version === SEMANTIC_DETECTOR_VERSION) {
      const semanticSituations = this.database
        .prepare(
          `SELECT d.*,u.name AS reviewer_name,se.event_id,e.kind AS event_kind,
             e.first_observed_at,e.last_observed_at,e.payload_json
           FROM derived_situations d
           LEFT JOIN users u ON u.id=d.reviewed_by
           JOIN semantic_situation_events se ON se.situation_id=d.id
           JOIN semantic_events e ON e.id=se.event_id
           WHERE d.run_id=? ORDER BY d.episode_index`,
        )
        .all(row.id)
        .map((item) => ({
          id: item.id,
          runId: item.run_id,
          episodeIndex: item.episode_index,
          state: item.state,
          reviewNote: item.review_note,
          reviewedAt: item.reviewed_at,
          reviewedBy: item.reviewer_name,
          revision: item.revision,
          event: {
            id: item.event_id,
            kind: item.event_kind,
            firstObservedAt: item.first_observed_at,
            lastObservedAt: item.last_observed_at,
            payload: JSON.parse(item.payload_json),
            evidenceCount: this.database
              .prepare('SELECT count(*) AS n FROM semantic_evidence WHERE situation_id=?')
              .get(item.id).n,
          },
        }))
      situations = [...situations, ...semanticSituations].sort(
        (first, second) => first.episodeIndex - second.episodeIndex,
      )
    }
    const result = row.result_json ? JSON.parse(row.result_json) : null
    const semanticDetail =
      detail && row.detector_version === SEMANTIC_DETECTOR_VERSION
        ? {
            semanticDetections: this.database
              .prepare(
                'SELECT payload_json FROM semantic_detections WHERE run_id=? ORDER BY observed_at,detection_index',
              )
              .all(row.id)
              .map((item) => JSON.parse(item.payload_json)),
            semanticTracks: this.database
              .prepare('SELECT payload_json FROM semantic_tracks WHERE run_id=? ORDER BY id')
              .all(row.id)
              .map((item) => JSON.parse(item.payload_json)),
          }
        : {}
    return {
      id: row.id,
      siteId: row.site_id,
      captureId: row.capture_id,
      sourceName: capture?.source_name ?? 'Source unavailable',
      sourceKind: capture?.source_kind ?? 'unavailable',
      name: row.name,
      purpose: row.purpose,
      state: row.state,
      detectorVersion: row.detector_version,
      creatorId: row.created_by,
      createdBy: row.creator_name,
      createdAt: row.created_at,
      completedAt: row.completed_at,
      errorCode: row.error_code,
      evidenceAvailable: Boolean(
        capture &&
        !['expired', 'deleted'].includes(capture.state) &&
        this.now() < Date.parse(capture.expires_at),
      ),
      evidenceExpiresAt: capture?.expires_at ?? null,
      config: JSON.parse(row.config_json),
      observationCount: result?.observations.length ?? 0,
      episodeCount: result?.episodes.length ?? 0,
      situations,
      ...(detail ? { frames: JSON.parse(row.frame_manifest_json), result, ...semanticDetail } : {}),
    }
  }

  semanticIncident(row, session) {
    const manifest = JSON.parse(row.frame_manifest_json)
    const mediaStatus =
      row.capture_state === 'deleted'
        ? 'deleted'
        : row.capture_state === 'expired' || this.now() >= Date.parse(row.expires_at)
          ? 'expired'
          : 'retained'
    const event = this.database
      .prepare(
        `SELECT e.* FROM semantic_situation_events se
         JOIN semantic_events e ON e.id=se.event_id
         WHERE se.situation_id=?`,
      )
      .get(row.id)
    if (!event) fail(404, 'NOT_FOUND', 'Record not found.')
    const payload = JSON.parse(event.payload_json)
    const track = this.database
      .prepare('SELECT * FROM semantic_tracks WHERE run_id=? AND payload_json LIKE ?')
      .get(row.run_id, `%"id":"${payload.trackId}"%`)
    const detections = this.database
      .prepare(
        'SELECT * FROM semantic_detections WHERE run_id=? AND payload_json LIKE ? ORDER BY observed_at,detection_index',
      )
      .all(row.run_id, `%"trackId":"${payload.trackId}"%`)
      .map((item) => JSON.parse(item.payload_json))
    const relatedEvents = this.database
      .prepare('SELECT * FROM semantic_events WHERE run_id=? ORDER BY episode_index')
      .all(row.run_id)
      .map((item) => JSON.parse(item.payload_json))
      .filter((item) => item.basis?.includes(payload.trackId))
    const evidence = this.database
      .prepare(
        `SELECT e.id,e.kind,e.capture_id,e.frame_id,e.sha256,e.received_at,f.id AS retained_frame_id
         FROM semantic_evidence e LEFT JOIN capture_frames f ON f.id=e.frame_id AND f.capture_id=e.capture_id
         WHERE e.situation_id=? AND e.workspace_id=? AND e.site_id=? ORDER BY e.received_at,e.id`,
      )
      .all(row.id, session.workspace_id, row.site_id)
      .map((item) => {
        const frame = manifest.find((candidate) => candidate.id === item.frame_id)
        return {
          id: item.id,
          kind: item.kind,
          captureId: item.capture_id,
          frameId: item.frame_id,
          sha256: item.sha256,
          receivedAt: item.received_at,
          frame: frame ?? null,
          mediaStatus:
            mediaStatus === 'retained' && !item.retained_frame_id ? 'unavailable' : mediaStatus,
          integrity: 'checked_on_read',
          expiresAt: row.expires_at,
        }
      })
    return {
      id: row.id,
      runId: row.run_id,
      siteId: row.site_id,
      captureId: row.capture_id,
      sourceId: row.source_id,
      sourceName: row.source_name,
      sourceKind: row.source_kind,
      name: row.run_name,
      purpose: row.purpose,
      episodeIndex: row.episode_index,
      createdAt: row.run_created_at,
      detectorVersion: row.detector_version,
      config: JSON.parse(row.config_json),
      mediaStatus,
      evidenceExpiresAt: row.expires_at,
      state: row.state,
      reviewNote: row.review_note,
      reviewedAt: row.reviewed_at,
      reviewedBy: row.reviewer_name,
      revision: row.revision,
      event: {
        id: event.id,
        kind: event.kind,
        firstObservedAt: event.first_observed_at,
        lastObservedAt: event.last_observed_at,
        payload,
        relatedEvents,
        detections,
        track: track ? JSON.parse(track.payload_json) : null,
        evidence,
      },
      limitations: [
        'This is a detector and track-derived review lead, not a person identity, breach, danger or intent determination.',
        'The access correlation in this slice uses a local simulated stream; no external access-control system was queried.',
        'Detector confidence and track continuity are measured outputs with unmeasured site-specific uncertainty.',
      ],
    }
  }

  incident(id, session) {
    const row = this.database
      .prepare(
        `SELECT d.*,r.name AS run_name,r.purpose,r.capture_id,r.config_json,r.frame_manifest_json,
           r.created_at AS run_created_at,r.detector_version,c.source_id,c.state AS capture_state,c.expires_at,
           src.name AS source_name,src.kind AS source_kind,u.name AS reviewer_name,
          se.event_id,e.kind AS event_kind,e.first_observed_at,e.last_observed_at,
          e.detector_version AS event_detector_version,e.payload_json AS event_payload
         FROM derived_situations d
          JOIN sites s ON s.id=d.site_id AND s.workspace_id=d.workspace_id
          JOIN analysis_runs r ON r.id=d.run_id AND r.workspace_id=d.workspace_id AND r.site_id=d.site_id
          JOIN captures c ON c.id=r.capture_id AND c.workspace_id=r.workspace_id AND c.site_id=r.site_id
          JOIN sources src ON src.id=c.source_id AND src.site_id=c.site_id
          LEFT JOIN users u ON u.id=d.reviewed_by
         LEFT JOIN intelligence_situation_events se ON se.situation_id=d.id
         LEFT JOIN intelligence_events e ON e.id=se.event_id
         WHERE d.id=? AND d.workspace_id=?`,
      )
      .get(id, session.workspace_id)
    if (!row) fail(404, 'NOT_FOUND', 'Record not found.')
    if (row.detector_version === SEMANTIC_DETECTOR_VERSION)
      return this.semanticIncident(row, session)
    const manifest = JSON.parse(row.frame_manifest_json)
    const mediaStatus =
      row.capture_state === 'deleted'
        ? 'deleted'
        : row.capture_state === 'expired' || this.now() >= Date.parse(row.expires_at)
          ? 'expired'
          : 'retained'
    const evidence = this.database
      .prepare(
        `SELECT e.id,e.kind,e.capture_id,e.frame_id,e.sha256,e.received_at,f.id AS retained_frame_id
         FROM intelligence_evidence e LEFT JOIN capture_frames f ON f.id=e.frame_id AND f.capture_id=e.capture_id
         WHERE e.situation_id=? AND e.workspace_id=? AND e.site_id=? ORDER BY e.received_at,e.id`,
      )
      .all(id, session.workspace_id, row.site_id)
      .map((item) => {
        const frame = manifest.find((frame) => frame.id === item.frame_id)
        return {
          id: item.id,
          kind: item.kind,
          captureId: item.capture_id,
          frameId: item.frame_id,
          sha256: item.sha256,
          receivedAt: item.received_at,
          frame: frame ?? null,
          mediaStatus:
            mediaStatus === 'retained' && !item.retained_frame_id ? 'unavailable' : mediaStatus,
          integrity: 'checked_on_read',
          expiresAt: row.expires_at,
        }
      })
    const observations = this.database
      .prepare(
        'SELECT o.* FROM intelligence_observations o JOIN intelligence_event_observations eo ON eo.observation_id=o.id WHERE eo.event_id=? AND o.run_id=? AND o.workspace_id=? AND o.site_id=? ORDER BY eo.ordinal',
      )
      .all(row.event_id || '', row.run_id, session.workspace_id, row.site_id)
      .map((item) => ({
        id: item.id,
        ordinal: item.ordinal,
        kind: item.kind,
        quality: item.quality,
        observedAt: item.observed_at,
        receivedAt: item.received_at,
        detectorVersion: item.detector_version,
        payload: JSON.parse(item.payload_json),
      }))
    return {
      id: row.id,
      runId: row.run_id,
      siteId: row.site_id,
      captureId: row.capture_id,
      sourceId: row.source_id,
      sourceName: row.source_name,
      sourceKind: row.source_kind,
      name: row.run_name,
      purpose: row.purpose,
      episodeIndex: row.episode_index,
      createdAt: row.run_created_at,
      detectorVersion: row.detector_version,
      config: JSON.parse(row.config_json),
      mediaStatus,
      evidenceExpiresAt: row.expires_at,
      state: row.state,
      reviewNote: row.review_note,
      reviewedAt: row.reviewed_at,
      reviewedBy: row.reviewer_name,
      revision: row.revision,
      event: row.event_id
        ? {
            id: row.event_id,
            kind: row.event_kind,
            firstObservedAt: row.first_observed_at,
            lastObservedAt: row.last_observed_at,
            detectorVersion: row.event_detector_version,
            payload: JSON.parse(row.event_payload),
            observations,
            evidence,
          }
        : null,
      limitations: [
        'This is a derived configured-zone pixel-change event, not person/object identification or intent.',
        'Sampling, camera movement and lighting can mislead; no lead is not proof of safety.',
      ],
    }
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
      invalid()
    this.member(session)
    const collection = /^\/api\/sites\/([^/]+)\/(analyses|situations)$/.exec(path)
    if (collection) {
      this.site(collection[1], session)
      if (request.method === 'GET') {
        const rows = this.database
          .prepare(
            'SELECT r.*,u.name AS creator_name FROM analysis_runs r JOIN users u ON u.id=r.created_by WHERE r.site_id=? AND r.workspace_id=? ORDER BY r.created_at DESC,r.rowid DESC LIMIT 100',
          )
          .all(collection[1], session.workspace_id)
        return {
          status: 200,
          body: {
            runs: rows.map((row) => this.serialize(row)),
            decoderConfigured: this.injected || Boolean(this.ffmpegPath),
            limits: {
              maximumFrames: 30,
              activeJobs: 1,
              retainedRuns: 100,
              analysisWidth: 160,
              analysisHeight: 90,
            },
          },
        }
      }
      this.member(session, true)
      const body = await readJson(request)
      fields(body, [
        'captureId',
        'name',
        'purpose',
        'zone',
        'authorized',
        'mode',
        'polygon',
        'dwellMs',
        'accessToleranceMs',
        'accessEvents',
        'inferenceTimeoutMs',
      ])
      if (body.authorized !== true)
        fail(
          400,
          'AUTHORIZATION_REQUIRED',
          'Separately authorize the selected local analysis for this purpose.',
        )
      if (body.mode !== undefined && !['visual_change', 'semantic'].includes(body.mode)) invalid()
      const captureId = text(body.captureId, 1, 100),
        name = text(body.name, 2, 80),
        purpose = text(body.purpose, 10, 300),
        semantic = body.mode === 'semantic',
        config = semantic ? semanticConfiguration(body) : configuration(body.zone)
      if (!semantic && !this.injected) {
        if (!this.ffmpegPath || !isAbsolute(this.ffmpegPath))
          fail(
            503,
            'DECODER_UNAVAILABLE',
            'Select an approved local FFmpeg runtime before analyzing saved PNG samples.',
          )
        try {
          await access(this.ffmpegPath)
        } catch {
          fail(503, 'DECODER_UNAVAILABLE', 'The approved local decoder is unavailable.')
        }
      }
      const member = this.member(session, true)
      this.site(collection[1], session)
      const { capture, frames } = this.manifest(captureId, session)
      if (capture.site_id !== collection[1]) fail(404, 'NOT_FOUND', 'Record not found.')
      if (this.active || this.closed)
        fail(
          429,
          'ANALYSIS_BUSY',
          'One bounded analysis job is already running. No request was queued.',
        )
      if (
        this.database
          .prepare('SELECT count(*) AS n FROM analysis_runs WHERE workspace_id=?')
          .get(session.workspace_id).n >= 100 ||
        this.database.prepare('SELECT count(*) AS n FROM analysis_runs').get().n >= 1000
      )
        fail(
          409,
          'ANALYSIS_LIMIT',
          'Retained analysis capacity reached. Delete an unneeded run before starting another.',
        )
      const row = {
        id: randomUUID(),
        workspace_id: session.workspace_id,
        site_id: capture.site_id,
        capture_id: capture.id,
        created_by: member.user_id,
        name,
        purpose,
        detector_version: semantic ? SEMANTIC_DETECTOR_VERSION : DETECTOR_VERSION,
        config_json: JSON.stringify(config),
        frame_manifest_json: JSON.stringify(frames),
        state: 'processing',
        created_at: iso(this.now()),
      }
      transaction(this.database, () => {
        this.database
          .prepare(
            'INSERT INTO analysis_runs(id,workspace_id,site_id,capture_id,created_by,name,purpose,detector_version,config_json,frame_manifest_json,state,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
          )
          .run(
            row.id,
            row.workspace_id,
            row.site_id,
            row.capture_id,
            row.created_by,
            row.name,
            row.purpose,
            row.detector_version,
            row.config_json,
            row.frame_manifest_json,
            row.state,
            row.created_at,
          )
        this.audit(
          row,
          member,
          'analysis.requested',
          semantic
            ? 'Authorized local semantic detector evaluation of retained PNG derivatives with persistent tracking and configured-zone review leads; no identity, intent or threat classification.'
            : 'Authorized bounded configured-zone visual-change analysis of retained PNG derivatives; no person/object identity or intent classification.',
        )
      })
      const job = { row, session: { ...session }, member, canceled: false, worker: null }
      this.active = job
      job.promise = this.execute(job)
        .catch(() => {})
        .finally(() => {
          if (!job.shutdownFailed && this.active === job) this.active = null
        })
      return { status: 202, body: { run: this.serialize(this.run(row.id, session), true) } }
    }
    const incidents = /^\/api\/sites\/([^/]+)\/incidents$/.exec(path)
    if (incidents) {
      this.site(incidents[1], session)
      const rows = this.database
        .prepare(
          `SELECT d.id,d.state,d.review_note,d.reviewed_at,d.revision,d.episode_index,r.id AS run_id,r.name,r.capture_id,
            e.id AS event_id,e.kind,e.first_observed_at,e.last_observed_at,e.payload_json,
            src.name AS source_name,src.kind AS source_kind,c.source_id
           FROM derived_situations d JOIN sites s ON s.id=d.site_id AND s.workspace_id=d.workspace_id
           JOIN analysis_runs r ON r.id=d.run_id AND r.workspace_id=d.workspace_id AND r.site_id=d.site_id
           LEFT JOIN intelligence_situation_events se ON se.situation_id=d.id
           LEFT JOIN intelligence_events e ON e.id=se.event_id
           JOIN captures c ON c.id=r.capture_id AND c.workspace_id=r.workspace_id AND c.site_id=r.site_id
           JOIN sources src ON src.id=c.source_id AND src.site_id=c.site_id
            WHERE d.site_id=? AND d.workspace_id=? AND r.detector_version<>?
            ORDER BY COALESCE(e.last_observed_at,r.created_at) DESC,d.id DESC LIMIT 100`,
        )
        .all(incidents[1], session.workspace_id, SEMANTIC_DETECTOR_VERSION)
      const semanticRows = this.database
        .prepare(
          `SELECT d.id,d.state,d.review_note,d.reviewed_at,d.revision,d.episode_index,r.id AS run_id,r.name,r.capture_id,
             e.id AS event_id,e.kind,e.first_observed_at,e.last_observed_at,e.payload_json,
             src.name AS source_name,src.kind AS source_kind,c.source_id
           FROM derived_situations d JOIN sites s ON s.id=d.site_id AND s.workspace_id=d.workspace_id
           JOIN analysis_runs r ON r.id=d.run_id AND r.workspace_id=d.workspace_id AND r.site_id=d.site_id
           JOIN semantic_situation_events se ON se.situation_id=d.id
           JOIN semantic_events e ON e.id=se.event_id
           JOIN captures c ON c.id=r.capture_id AND c.workspace_id=r.workspace_id AND c.site_id=r.site_id
           JOIN sources src ON src.id=c.source_id AND src.site_id=c.site_id
           WHERE d.site_id=? AND d.workspace_id=? AND r.detector_version=?
           ORDER BY e.last_observed_at DESC,d.id DESC LIMIT 100`,
        )
        .all(incidents[1], session.workspace_id, SEMANTIC_DETECTOR_VERSION)
      rows.push(...semanticRows)
      rows.sort((first, second) =>
        String(second.last_observed_at || second.created_at || '').localeCompare(
          String(first.last_observed_at || first.created_at || ''),
        ),
      )
      const liveRows = this.live ? this.live.listIncidents(incidents[1], session) : []
      return {
        status: 200,
        body: {
          incidents: [
            ...rows.slice(0, 100).map((item) => ({
              id: item.id,
              runId: item.run_id,
              siteId: incidents[1],
              captureId: item.capture_id,
              sourceId: item.source_id,
              episodeIndex: item.episode_index,
              name: item.name,
              state: item.state,
              reviewNote: item.review_note,
              reviewedAt: item.reviewed_at,
              revision: item.revision,
              sourceName: item.source_name,
              sourceKind: item.source_kind,
              event: item.event_id
                ? {
                    id: item.event_id,
                    kind: item.kind,
                    firstObservedAt: item.first_observed_at,
                    lastObservedAt: item.last_observed_at,
                    payload: JSON.parse(item.payload_json),
                  }
                : null,
            })),
            ...liveRows,
          ]
            .sort((first, second) =>
              String(second.event?.lastObservedAt || '').localeCompare(
                String(first.event?.lastObservedAt || ''),
              ),
            )
            .slice(0, 100),
        },
      }
    }
    const incidentMatch = /^\/api\/incidents\/([^/]+)$/.exec(path)
    if (incidentMatch && incidentMatch[1].startsWith('live-situation-') && this.live)
      return {
        status: 200,
        body: { incident: await this.live.incident(incidentMatch[1], session) },
      }
    if (incidentMatch)
      return { status: 200, body: { incident: this.incident(incidentMatch[1], session) } }
    const review = /^\/api\/situations\/([^/]+)\/review$/.exec(path)
    if (review) {
      if (review[1].startsWith('live-situation-') && this.live) {
        const body = await readJson(request)
        return {
          status: 200,
          body: { incident: await this.live.review(review[1], session, body) },
        }
      }
      this.member(session, true)
      const body = await readJson(request)
      fields(body, ['state', 'note', 'expectedRevision', 'action'])
      if (
        !['acknowledged', 'investigating', 'dismissed', 'resolved'].includes(body.state) ||
        !Number.isSafeInteger(body.expectedRevision) ||
        body.expectedRevision < 0
      )
        invalid()
      const note = text(body.note ?? '', 0, 500)
      const action =
        body.action ??
        (body.state === 'acknowledged'
          ? 'confirm'
          : body.state === 'dismissed'
            ? 'dismiss'
            : body.state === 'investigating'
              ? 'correct'
              : 'confirm')
      if (!['confirm', 'reject', 'correct', 'dismiss'].includes(action)) invalid()
      return transaction(this.database, () => {
        const member = this.member(session, true)
        const situation = this.database
          .prepare(
            'SELECT d.* FROM derived_situations d JOIN sites s ON s.id=d.site_id AND s.workspace_id=d.workspace_id WHERE d.id=? AND d.workspace_id=?',
          )
          .get(review[1], session.workspace_id)
        if (!situation) fail(404, 'NOT_FOUND', 'Record not found.')
        if (situation.revision !== body.expectedRevision)
          fail(
            409,
            'REVIEW_CONFLICT',
            'This review changed elsewhere. Load the latest record before saving; your draft has not been applied.',
          )
        const row = this.run(situation.run_id, session)
        this.database
          .prepare(
            'UPDATE derived_situations SET state=?,review_note=?,reviewed_by=?,reviewed_at=?,revision=revision+1 WHERE id=?',
          )
          .run(body.state, note, member.user_id, iso(this.now()), situation.id)
        this.audit(
          row,
          member,
          'situation.reviewed',
          `Human action ${action} recorded for a derived lead. Review does not establish a person, breach, danger or intent; machine output remains preserved.`,
        )
        return { status: 200, body: { run: this.serialize(this.run(row.id, session), true) } }
      })
    }
    const matched = /^\/api\/analyses\/([^/]+)(?:\/(bundle|cancel|delete))?$/.exec(path)
    const row = this.run(matched[1], session),
      action = matched[2]
    if (request.method === 'GET') {
      const run = this.serialize(row, true)
      if (action === 'bundle')
        return {
          status: 200,
          body: {
            bundle: {
              format: 'suraksha-prototype-provenance-v1',
              exportedAt: iso(this.now()),
              classification: 'derived_visual_change',
              scope:
                'One analysis run; metadata and references only, no media bytes or legal evidence certification',
              run,
              limitations: [
                'PNG derivatives may expire or be deleted; references do not freeze retention.',
                'Stored hashes detect byte changes, not camera authenticity.',
                'Sampling can miss activity; quiet output is not scene safety.',
                'No person/object identification, threat score or automatic enforcement.',
              ],
            },
          },
        }
      return { status: 200, body: { run } }
    }
    this.member(session, true)
    const body = await readJson(request)
    fields(body, action === 'delete' ? ['confirmed'] : [])
    if (action === 'cancel') {
      if (row.state !== 'processing')
        return { status: 200, body: { run: this.serialize(row, true) } }
      if (row.created_by !== session.user_id)
        fail(403, 'ANALYSIS_OWNER', 'Only the analysis creator may cancel a running job.')
      const job = this.active
      if (job?.row.id === row.id) {
        job.canceled = true
        await job.worker?.close()
        await job.promise
      }
      this.member(session, true)
      return { status: 200, body: { run: this.serialize(this.run(row.id, session), true) } }
    }
    if (body.confirmed !== true) invalid()
    if (row.state === 'processing')
      fail(409, 'ANALYSIS_RUNNING', 'Cancel and finish a running analysis before deletion.')
    transaction(this.database, () => {
      const member = this.member(session, true)
      this.run(row.id, session)
      this.database.prepare('DELETE FROM analysis_runs WHERE id=?').run(row.id)
      this.audit(
        row,
        member,
        'analysis.deleted',
        'Deleted analysis metadata, derived leads and review notes. Source capture retention is unchanged; external copies are not retracted.',
      )
    })
    return { status: 200, body: { deleted: true } }
  }
  async execute(job) {
    let watch
    let semanticDetector
    try {
      const metadata = JSON.parse(job.row.frame_manifest_json)
      const frames = []
      for (const frame of metadata) {
        if (!this.valid(job))
          fail(409, 'AUTHORIZATION_ENDED', 'Analysis authorization or media availability ended.')
        frames.push((await this.captures.frame(job.row.capture_id, frame.id, job.session)).bytes)
      }
      if (!this.valid(job)) fail(409, 'AUTHORIZATION_ENDED', 'Analysis authorization ended.')
      const config = JSON.parse(job.row.config_json)
      if (config.mode === 'semantic') {
        semanticDetector = this.semanticFactory()
        job.semanticDetector = semanticDetector
        const result = await runSemanticPipeline({
          frames: metadata.map((frame, index) => ({ ...frame, bytes: frames[index] })),
          sourceId: this.database
            .prepare('SELECT source_id FROM captures WHERE id=?')
            .get(job.row.capture_id).source_id,
          detector: semanticDetector,
          polygon: config.polygon,
          dwellMs: config.dwellMs,
          accessEvents: config.accessEvents,
          accessToleranceMs: config.accessToleranceMs,
          inferenceTimeoutMs: config.inferenceTimeoutMs,
        })
        if (!this.valid(job))
          fail(
            409,
            'AUTHORIZATION_ENDED',
            'Analysis authority/media ended before semantic completion; results were not committed.',
          )
        validateSemanticResult(result, metadata)
        this.commitSemanticResult(job, metadata, result)
        return
      }
      job.worker = this.factory()
      watch = setInterval(() => {
        if (!this.valid(job)) {
          job.canceled = true
          void job.worker.close().catch(() => {
            job.shutdownFailed = true
          })
        }
      }, 250)
      watch.unref()
      const result = await job.worker.analyze({
        frames,
        metadata,
        config,
      })
      if (!this.valid(job))
        fail(
          409,
          'AUTHORIZATION_ENDED',
          'Analysis authority/media ended before completion; results were not committed.',
        )
      validateResult(result, metadata, JSON.parse(job.row.config_json))
      transaction(this.database, () => {
        if (!this.valid(job)) fail(409, 'AUTHORIZATION_ENDED', 'Analysis authority ended.')
        this.database
          .prepare(
            "UPDATE analysis_runs SET state='completed',result_json=?,completed_at=? WHERE id=? AND state='processing'",
          )
          .run(JSON.stringify(result), iso(this.now()), job.row.id)
        const sourceId = this.database
          .prepare('SELECT source_id FROM captures WHERE id=?')
          .get(job.row.capture_id).source_id
        const observationIds = []
        for (let index = 0; index < result.observations.length; index++) {
          const observation = result.observations[index]
          const current = metadata[index + 1]
          const quality =
            observation.reason === 'gap_reset'
              ? 'gap_reset'
              : observation.reason === 'global_change'
                ? 'ambiguous_global_change'
                : 'measured'
          const observationId = randomUUID()
          observationIds.push(observationId)
          this.database
            .prepare(
              `INSERT INTO intelligence_observations
               (id,workspace_id,site_id,source_id,capture_id,run_id,frame_id,ordinal,kind,quality,observed_at,received_at,detector_version,payload_json,created_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              observationId,
              job.row.workspace_id,
              job.row.site_id,
              sourceId,
              job.row.capture_id,
              job.row.id,
              current.id,
              index,
              'visual_change_comparison',
              quality,
              current.receivedAt,
              current.receivedAt,
              DETECTOR_VERSION,
              JSON.stringify(observation),
              iso(this.now()),
            )
        }
        for (let index = 0; index < result.episodes.length; index++) {
          const episode = result.episodes[index]
          const eventId = randomUUID()
          const situationId = randomUUID()
          this.database
            .prepare(
              `INSERT INTO intelligence_events
               (id,workspace_id,site_id,source_id,capture_id,run_id,episode_index,kind,first_observed_at,last_observed_at,detector_version,payload_json,created_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              eventId,
              job.row.workspace_id,
              job.row.site_id,
              sourceId,
              job.row.capture_id,
              job.row.id,
              index,
              'zone_pixel_change_episode',
              episode.startAt,
              episode.endAt,
              DETECTOR_VERSION,
              JSON.stringify(episode),
              iso(this.now()),
            )
          this.database
            .prepare(
              'INSERT INTO derived_situations(id,workspace_id,site_id,run_id,episode_index) VALUES(?,?,?,?,?)',
            )
            .run(situationId, job.row.workspace_id, job.row.site_id, job.row.id, index)
          this.database
            .prepare('INSERT INTO intelligence_situation_events(situation_id,event_id) VALUES(?,?)')
            .run(situationId, eventId)
          for (const [ordinal, observation] of result.observations.entries())
            if (observation.qualified && episode.supportingFrameIds.includes(observation.frameId))
              this.database
                .prepare(
                  'INSERT INTO intelligence_event_observations(event_id,observation_id,ordinal) VALUES(?,?,?)',
                )
                .run(eventId, observationIds[ordinal], ordinal)
          for (const frameId of episode.supportingFrameIds) {
            const frame = metadata.find((item) => item.id === frameId)
            if (!frame) continue
            this.database
              .prepare(
                `INSERT INTO intelligence_evidence
                 (id,workspace_id,site_id,run_id,event_id,situation_id,capture_id,frame_id,kind,sha256,received_at,created_at)
                 VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
              )
              .run(
                randomUUID(),
                job.row.workspace_id,
                job.row.site_id,
                job.row.id,
                eventId,
                situationId,
                job.row.capture_id,
                frame.id,
                'supporting_frame',
                frame.sha256,
                frame.receivedAt,
                iso(this.now()),
              )
          }
        }
        this.audit(
          job.row,
          job.member,
          'analysis.completed',
          'Completed measured configured-zone comparisons; derived leads require human review. No semantic identity, intent or scene-safety determination.',
        )
      })
    } catch (error) {
      try {
        transaction(this.database, () => {
          const row = this.database
            .prepare('SELECT * FROM analysis_runs WHERE id=?')
            .get(job.row.id)
          if (row?.state === 'processing') {
            const state = job.canceled || this.closed ? 'canceled' : 'failed'
            const code =
              state === 'canceled'
                ? 'CANCELED'
                : error instanceof AnalysisError
                  ? error.code
                  : error.code === 'FRAME_UNAVAILABLE'
                    ? 'FRAME_UNAVAILABLE'
                    : typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{2,80}$/.test(error.code)
                      ? error.code
                      : 'DECODE_OR_ANALYSIS_FAILED'
            this.database
              .prepare('UPDATE analysis_runs SET state=?,error_code=?,completed_at=? WHERE id=?')
              .run(state, code, iso(this.now()), row.id)
            this.audit(
              row,
              null,
              `analysis.${state}`,
              'Bounded analysis ended without committed observations or leads. No stale/substitute results were used.',
            )
          }
        })
      } catch {
        /* An audit/database failure is not success; restart marks remaining processing rows interrupted. */
      }
    } finally {
      clearInterval(watch)
      try {
        await job.worker?.close()
      } catch {
        job.shutdownFailed = true
      }
      try {
        await semanticDetector?.close()
      } catch {
        job.shutdownFailed = true
      }
    }
  }

  commitSemanticResult(job, metadata, result) {
    transaction(this.database, () => {
      if (!this.valid(job)) fail(409, 'AUTHORIZATION_ENDED', 'Analysis authority ended.')
      const sourceId = this.database
        .prepare('SELECT source_id FROM captures WHERE id=?')
        .get(job.row.capture_id).source_id
      this.database
        .prepare(
          "UPDATE analysis_runs SET state='completed',result_json=?,completed_at=? WHERE id=? AND state='processing'",
        )
        .run(JSON.stringify(compactSemanticResult(result)), iso(this.now()), job.row.id)
      for (const [frameIndex, observation] of result.observations.entries()) {
        for (const [detectionIndex, detection] of result.detections
          .filter((item) => item.frameId === metadata[frameIndex].id)
          .entries()) {
          this.database
            .prepare(
              `INSERT INTO semantic_detections
               (id,workspace_id,site_id,source_id,capture_id,run_id,frame_id,detection_index,category,confidence,payload_json,observed_at,created_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              `${job.row.id}:${detection.id}`,
              job.row.workspace_id,
              job.row.site_id,
              sourceId,
              job.row.capture_id,
              job.row.id,
              detection.frameId,
              detectionIndex,
              detection.category,
              detection.uncertainty.confidence ?? 0,
              JSON.stringify({ ...detection, trackId: detection.trackId }),
              observation.receivedAt,
              iso(this.now()),
            )
        }
      }
      for (const track of result.tracks) {
        this.database
          .prepare(
            `INSERT INTO semantic_tracks
             (id,workspace_id,site_id,source_id,run_id,category,first_observed_at,last_observed_at,payload_json,created_at)
             VALUES(?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            `${job.row.id}:${track.id}`,
            job.row.workspace_id,
            job.row.site_id,
            sourceId,
            job.row.id,
            track.category,
            track.firstObservedAt,
            track.lastObservedAt,
            // Detailed detections are persisted in semantic_detections. Keep
            // the track payload bounded so a dense real clip cannot exceed
            // the schema's 24 KiB track contract.
            JSON.stringify(track),
            iso(this.now()),
          )
      }
      const eventIds = new Map()
      for (const [eventIndex, event] of result.events.entries()) {
        const eventId = randomUUID()
        eventIds.set(event.id, eventId)
        this.database
          .prepare(
            `INSERT INTO semantic_events
             (id,workspace_id,site_id,source_id,capture_id,run_id,episode_index,kind,first_observed_at,last_observed_at,payload_json,created_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            eventId,
            job.row.workspace_id,
            job.row.site_id,
            sourceId,
            job.row.capture_id,
            job.row.id,
            eventIndex,
            event.kind,
            event.occurredAt,
            event.occurredAt,
            JSON.stringify(event),
            iso(this.now()),
          )
      }
      for (const [situationIndex, situation] of result.situations.entries()) {
        const situationId = randomUUID()
        const primaryEventId = eventIds.get(situation.event.id)
        if (!primaryEventId) throw new Error('Semantic situation event was not persisted.')
        this.database
          .prepare(
            'INSERT INTO derived_situations(id,workspace_id,site_id,run_id,episode_index) VALUES(?,?,?,?,?)',
          )
          .run(situationId, job.row.workspace_id, job.row.site_id, job.row.id, situationIndex)
        this.database
          .prepare('INSERT INTO semantic_situation_events(situation_id,event_id) VALUES(?,?)')
          .run(situationId, primaryEventId)
        for (const frameId of situation.supportingFrameIds) {
          const frame = metadata.find((item) => item.id === frameId)
          if (!frame) continue
          this.database
            .prepare(
              `INSERT INTO semantic_evidence
               (id,workspace_id,site_id,run_id,event_id,situation_id,capture_id,frame_id,kind,sha256,received_at,created_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              randomUUID(),
              job.row.workspace_id,
              job.row.site_id,
              job.row.id,
              primaryEventId,
              situationId,
              job.row.capture_id,
              frame.id,
              'supporting_frame',
              frame.sha256,
              frame.receivedAt,
              iso(this.now()),
            )
        }
      }
      this.audit(
        job.row,
        job.member,
        'analysis.completed',
        'Completed local semantic detection, persistent track association, polygon-zone correlation and human review leads. No identity, intent, threat or automatic enforcement decision was produced.',
      )
    })
  }
  async close() {
    this.closed = true
    const job = this.active
    if (job) {
      job.canceled = true
      await job.worker?.close()
      await job.semanticDetector?.close()
      await job.promise
      if (job.shutdownFailed) throw new Error('Owned analysis worker shutdown incomplete.')
    }
  }
}
