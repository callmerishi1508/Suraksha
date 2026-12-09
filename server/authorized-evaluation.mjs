import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export const AUTHORIZED_EVALUATION_SCHEMA_VERSION = 2
export const AUTHORIZED_SCENARIO_IDS = Object.freeze([
  'indoor',
  'outdoor',
  'single_person',
  'multi_person',
  'crowded',
  'occluded',
  'low_light',
  'small_distant_subjects',
  'camera_angle_variation',
  'motion_blur',
  'long_sequence',
  'object_scene',
  'zone_entry_exit',
  'authorized_suppression',
  'no_authorization_review',
  'ambiguous_authorization',
])
export const AUTHORIZED_SCENARIO_STATUSES = Object.freeze([
  'fixture_only',
  'passed',
  'failed',
  'not_run',
  'blocked_by_environment',
])
export const AUTHORIZED_ACCESS_STATES = Object.freeze([
  'confirmed',
  'ambiguous',
  'not_authorized',
  'unknown',
])
const HEX = /^[a-f0-9]{64}$/u
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u

export function failAuthorized(message) {
  throw new Error(message)
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function safeEvidencePath(root, candidate, label) {
  if (typeof candidate !== 'string' || !candidate || candidate.includes('\0'))
    failAuthorized(`${label} path is required.`)
  const base = resolve(root)
  const path = resolve(base, candidate)
  const relativePath = relative(base, path)
  if (isAbsolute(relativePath) || relativePath === '..' || relativePath.startsWith(`..${sep}`))
    failAuthorized(`${label} path must remain inside its controlled root.`)
  return path
}

export async function hashedFile(root, candidate, label) {
  const path = safeEvidencePath(root, candidate, label)
  let bytes
  try {
    bytes = await readFile(path)
  } catch {
    failAuthorized(`${label} record is missing.`)
  }
  const digest = sha256(bytes)
  return { path, bytes, sha256: digest, size: (await stat(path)).size }
}

function text(value, label, max = 240) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
    failAuthorized(`${label} must be a bounded printable string.`)
  return value.trim()
}

function iso(value, label) {
  if (typeof value !== 'string' || !ISO.test(value) || !Number.isFinite(Date.parse(value)))
    failAuthorized(`${label} must be an ISO-8601 UTC timestamp.`)
  return value
}

function hash(value, label) {
  if (typeof value !== 'string' || !HEX.test(value)) failAuthorized(`${label} must be a SHA-256.`)
  return value
}

export function validateScenarioCoverage(coverage, { requireAll = true } = {}) {
  if (!Array.isArray(coverage)) failAuthorized('Scenario coverage must be an array.')
  const seen = new Set()
  const normalized = coverage.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      failAuthorized('Scenario coverage entries must be objects.')
    const id = text(entry.id, 'Scenario id', 80)
    if (!AUTHORIZED_SCENARIO_IDS.includes(id)) failAuthorized(`Unknown scenario id: ${id}.`)
    if (seen.has(id)) failAuthorized(`Scenario ${id} must be declared exactly once.`)
    seen.add(id)
    const status = text(entry.status, `Scenario ${id} status`, 40)
    if (!AUTHORIZED_SCENARIO_STATUSES.includes(status))
      failAuthorized(
        `Scenario ${id} has an invalid status; expected ${AUTHORIZED_SCENARIO_STATUSES.join(', ')}.`,
      )
    const sequenceIds = entry.sequenceIds === undefined ? [] : entry.sequenceIds
    if (!Array.isArray(sequenceIds) || sequenceIds.some((value) => typeof value !== 'string'))
      failAuthorized(`Scenario ${id} sequenceIds must be a list of strings.`)
    if (['passed', 'fixture_only'].includes(status) && sequenceIds.length === 0)
      failAuthorized(`Scenario ${id} with status ${status} requires sequenceIds.`)
    return { id, status, sequenceIds: [...new Set(sequenceIds)] }
  })
  if (requireAll) {
    for (const id of AUTHORIZED_SCENARIO_IDS)
      if (!seen.has(id)) failAuthorized(`Scenario ${id} is missing from scenario coverage.`)
  }
  return normalized
}

export function validateReviewEvidence(review, { requireAdjudicated = false } = {}) {
  if (!review || typeof review !== 'object' || Array.isArray(review))
    failAuthorized('Annotation review evidence is required.')
  if (requireAdjudicated && review.status !== 'adjudicated')
    failAuthorized(
      'Independent annotation adjudication is required before authorized sequence evaluation.',
    )
  if (review.status !== 'adjudicated') return { status: review.status || 'pending' }
  const reviewer = review.independentReviewer
  const adjudicator = review.adjudicator
  const disagreements = review.disagreements
  if (
    !review.annotator?.ref ||
    !review.annotator?.completedAt ||
    !reviewer?.ref ||
    reviewer.independentFromAnnotator !== true ||
    !reviewer.reviewedAt ||
    !reviewer.evidenceRef ||
    !reviewer.evidenceSha256 ||
    !adjudicator?.ref ||
    !adjudicator.adjudicatedAt ||
    adjudicator.decision !== 'accepted' ||
    !adjudicator.evidenceRef ||
    !adjudicator.evidenceSha256 ||
    !disagreements?.reportRef ||
    !disagreements.reportSha256 ||
    disagreements.materialOpenCount !== 0 ||
    !review.finalAnnotationManifest?.path ||
    !review.finalAnnotationManifest?.sha256
  )
    failAuthorized('Annotation review evidence is incomplete.')
  iso(review.annotator.completedAt, 'Annotator completion time')
  iso(reviewer.reviewedAt, 'Independent review time')
  iso(adjudicator.adjudicatedAt, 'Adjudication time')
  hash(reviewer.evidenceSha256, 'Independent review evidence hash')
  hash(adjudicator.evidenceSha256, 'Adjudication evidence hash')
  hash(disagreements.reportSha256, 'Disagreement report hash')
  hash(review.finalAnnotationManifest.sha256, 'Final annotation manifest hash')
  return review
}

export function validateAccessControlMetadata(accessControl = {}) {
  const events = accessControl?.events ?? []
  if (!Array.isArray(events)) failAuthorized('Access-control events must be an array.')
  const ids = new Set()
  return events.map((event) => {
    if (!event || typeof event !== 'object') failAuthorized('Access-control event is invalid.')
    const eventId = text(event.eventId ?? event.id, 'Access-control event id', 160)
    if (ids.has(eventId)) failAuthorized(`Access-control event ${eventId} is duplicated.`)
    ids.add(eventId)
    const state = event.authorizationState ?? (event.authorized === true ? 'confirmed' : null)
    if (!AUTHORIZED_ACCESS_STATES.includes(state))
      failAuthorized(`Access-control event ${eventId} has an invalid authorizationState.`)
    iso(event.occurredAt, `Access-control event ${eventId} occurredAt`)
    if (event.personId || event.trackId || event.identityId)
      failAuthorized(`Access-control event ${eventId} must not contain a visual identity claim.`)
    return { ...event, eventId, authorizationState: state }
  })
}

export function validateEventAnnotations(events = [], sequenceIds = new Set()) {
  if (!Array.isArray(events)) failAuthorized('Event annotations must be an array.')
  const ids = new Set()
  for (const event of events) {
    if (!event || typeof event !== 'object') failAuthorized('Event annotation is invalid.')
    const eventId = text(event.eventId, 'Event annotation id')
    if (ids.has(eventId)) failAuthorized(`Event annotation ${eventId} is duplicated.`)
    ids.add(eventId)
    if (!['zone_entry', 'zone_exit', 'zone_dwell'].includes(event.eventType))
      failAuthorized(`Event annotation ${eventId} has an invalid eventType.`)
    if (!sequenceIds.has(event.sequenceId))
      failAuthorized(`Event annotation ${eventId} references an unknown sequence.`)
    if (!Array.isArray(event.frameIds) || !event.frameIds.length)
      failAuthorized(`Event annotation ${eventId} requires frameIds.`)
  }
  return events
}

export function validateAnnotationEntries(entries, derivativeFrames, supportedClasses) {
  if (!Array.isArray(entries)) failAuthorized('Annotation manifest must contain frames.')
  const expected = new Set(derivativeFrames.map((frame) => frame.frameId || frame.id))
  const seen = new Set()
  for (const entry of entries) {
    if (!entry?.frameId || seen.has(entry.frameId))
      failAuthorized(
        `Annotation frame IDs must be unique and present: ${entry?.frameId || '<missing>'}.`,
      )
    seen.add(entry.frameId)
    if (!expected.has(entry.frameId))
      failAuthorized(`Annotation frame is not an evaluated derivative: ${entry.frameId}.`)
    const objects = Array.isArray(entry.objects) ? entry.objects : [entry]
    const tracks = new Set()
    for (const object of objects) {
      if (!supportedClasses.includes(object.category))
        failAuthorized(`Annotation ${entry.frameId} uses an unsupported class.`)
      const bbox = object.bboxNormalized ?? object.bbox
      if (
        !bbox ||
        ['x', 'y', 'width', 'height'].some(
          (key) => typeof bbox[key] !== 'number' || !Number.isFinite(bbox[key]) || bbox[key] < 0,
        ) ||
        bbox.width <= 0 ||
        bbox.height <= 0 ||
        bbox.x + bbox.width > 1 ||
        bbox.y + bbox.height > 1
      )
        failAuthorized(`Annotation ${entry.frameId} has an invalid normalized bounding box.`)
      const trackId = object.trackId ?? object.groundTruthTrackId
      if (!object.ignore && (typeof trackId !== 'string' || !trackId.trim()))
        failAuthorized(
          `Non-ignored annotation ${entry.frameId} requires a stable ground-truth track ID.`,
        )
      if (trackId) {
        if (typeof trackId !== 'string' || tracks.has(trackId))
          failAuthorized(`Annotation ${entry.frameId} contains duplicate or invalid track ID.`)
        tracks.add(trackId)
      }
    }
  }
  if (seen.size !== expected.size)
    failAuthorized('Every evaluated derivative must have an adjudicated annotation.')
  return true
}

export function validateAuthorizedManifestMetadata(manifest, options = {}) {
  if (!manifest || typeof manifest !== 'object') failAuthorized('Authorized manifest is required.')
  if (manifest.schemaVersion !== AUTHORIZED_EVALUATION_SCHEMA_VERSION)
    failAuthorized(
      `Authorized manifest schemaVersion must be ${AUTHORIZED_EVALUATION_SCHEMA_VERSION}.`,
    )
  if (manifest.kind !== 'authorized_local')
    failAuthorized('Only authorized_local datasets are supported.')
  if (!['intake_pending', 'registered'].includes(manifest.status))
    failAuthorized('Authorized manifest status must be intake_pending or registered.')
  if (manifest.promotionUse !== 'not_authorized')
    failAuthorized('Authorized evaluation promotionUse must remain not_authorized.')
  const scenarioCoverage = validateScenarioCoverage(manifest.scenarioCoverage)
  if (!Array.isArray(manifest.assets) || !manifest.assets.length)
    failAuthorized('Authorized manifest must contain assets.')
  if (!Array.isArray(manifest.sequences) || !manifest.sequences.length)
    failAuthorized('Authorized manifest must contain sequences.')
  const sequenceIds = new Set()
  for (const sequence of manifest.sequences) {
    const id = text(sequence.sequenceId, 'Sequence id')
    if (sequenceIds.has(id)) failAuthorized(`Sequence ${id} is duplicated.`)
    sequenceIds.add(id)
    if (!Array.isArray(sequence.scenarioIds) || !sequence.scenarioIds.length)
      failAuthorized(`Sequence ${id} requires scenarioIds.`)
    for (const scenarioId of sequence.scenarioIds)
      if (!AUTHORIZED_SCENARIO_IDS.includes(scenarioId))
        failAuthorized(`Unknown scenario id: ${scenarioId}.`)
  }
  for (const entry of scenarioCoverage) {
    for (const sequenceId of entry.sequenceIds)
      if (!sequenceIds.has(sequenceId))
        failAuthorized(`Scenario ${entry.id} references an unknown sequence: ${sequenceId}.`)
  }
  validateEventAnnotations(manifest.eventAnnotations, sequenceIds)
  const accessEvents = validateAccessControlMetadata(manifest.accessControl)
  const review = validateReviewEvidence(manifest.annotationReview, {
    requireAdjudicated: options.requireAdjudicated === true,
  })
  return { scenarioCoverage, sequenceIds, accessEvents, review }
}

export function stableDigest(value) {
  return sha256(Buffer.from(JSON.stringify(value)))
}
