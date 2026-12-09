export const INTELLIGENCE_CONTRACT_VERSION = 'suraksha-intelligence-contract-v1'
export const TRUTH_LAYERS = Object.freeze(['fact', 'inference', 'interpretation', 'human_decision'])
export const UNCERTAINTY_STATUSES = Object.freeze([
  'measured',
  'unmeasured',
  'simulated',
  'not_applicable',
])
export const MODEL_LIFECYCLE_STATES = Object.freeze([
  'registered',
  'evaluating',
  'evaluated',
  'approved',
  'production',
  'rejected',
  'deprecated',
  'rolled_back',
  // Compatibility states for the existing simulator/readiness projections.
  'validated',
  'unavailable',
  'simulated',
])

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/
const SHA256 = /^[a-f0-9]{64}$/
const ISO = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value))
const hasControlCharacter = (value) =>
  [...value].some((character) => {
    const code = character.codePointAt(0)
    return code <= 0x1f || code === 0x7f
  })
const fail = (message) => {
  throw new Error(message)
}

function text(value, label, maximum = 200) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > maximum ||
    hasControlCharacter(value)
  )
    fail(`${label} must be a bounded printable string.`)
  return value.trim()
}

function identifier(value, label) {
  if (typeof value !== 'string' || !ID.test(value)) fail(`${label} must be a bounded identifier.`)
  return value
}

function list(values, label, maximum = 32) {
  if (
    !Array.isArray(values) ||
    values.length > maximum ||
    values.some((value) => typeof value !== 'string')
  )
    fail(`${label} must be a bounded list of strings.`)
  return [...new Set(values)]
}

function boundedNumber(value, label, minimum = 0, maximum = 1) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum)
    fail(`${label} must be between ${minimum} and ${maximum}.`)
  return value
}

export function normalizeModelDescriptor(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    fail('A model descriptor is required.')
  const license = input.license
  if (!license || typeof license !== 'object' || Array.isArray(license))
    fail('Model license metadata is required.')
  const reviewStatuses = ['not_applicable', 'not_reviewed', 'reviewed', 'cleared', 'restricted']
  if (!reviewStatuses.includes(license.reviewStatus))
    fail('Model license review status is invalid.')
  if (license.reviewStatus === 'cleared' && !license.evidenceRef)
    fail('A cleared model license requires an evidence reference.')
  const status = input.status || 'registered'
  if (!MODEL_LIFECYCLE_STATES.includes(status)) fail('Model status is invalid.')
  if (input.artifactSha256 !== null && !SHA256.test(input.artifactSha256))
    fail('Model artifactSha256 must be a lowercase SHA-256 or null.')
  return Object.freeze({
    contractVersion: INTELLIGENCE_CONTRACT_VERSION,
    providerId: identifier(input.providerId, 'Model provider'),
    modelId: identifier(input.modelId, 'Model'),
    version: text(input.version, 'Model version', 80),
    artifactSha256: input.artifactSha256 ?? null,
    status,
    runtime: ['cpu', 'gpu', 'external'].includes(input.runtime)
      ? input.runtime
      : fail('Model runtime is invalid.'),
    capabilities: list(input.capabilities || [], 'Model capabilities'),
    input: {
      media: text(input.input?.media || 'frame', 'Model input media', 40),
      colorSpace: text(input.input?.colorSpace || 'unknown', 'Model input color space', 40),
      minimumWidth: input.input?.minimumWidth ?? null,
      minimumHeight: input.input?.minimumHeight ?? null,
    },
    outputSchemaVersion: text(input.outputSchemaVersion || 'v1', 'Model output schema', 40),
    license: {
      name: text(license.name, 'Model license name', 120),
      source: text(license.source, 'Model license source', 300),
      reviewStatus: license.reviewStatus,
      evidenceRef: license.evidenceRef
        ? text(license.evidenceRef, 'License evidence reference', 200)
        : null,
    },
    failureModes: list(input.failureModes || [], 'Model failure modes'),
  })
}

export function makeUncertainty({ status = 'unmeasured', confidence = null, reasons = [] } = {}) {
  if (!UNCERTAINTY_STATUSES.includes(status)) fail('Uncertainty status is invalid.')
  if (confidence !== null) boundedNumber(confidence, 'Uncertainty confidence')
  const normalizedReasons = list(reasons, 'Uncertainty reasons', 16)
  if (['unmeasured', 'simulated'].includes(status) && !normalizedReasons.length)
    fail('Unmeasured or simulated uncertainty requires an explanation.')
  return Object.freeze({ status, confidence, reasons: normalizedReasons })
}

export function makeProvenance({ sourceId, frameId = null, receivedAt, references = [] } = {}) {
  identifier(sourceId, 'Provenance source')
  if (frameId !== null) identifier(frameId, 'Provenance frame')
  if (!ISO(receivedAt)) fail('Provenance receivedAt must be an ISO timestamp.')
  return Object.freeze({
    sourceId,
    frameId,
    receivedAt: new Date(receivedAt).toISOString(),
    references: list(references, 'Provenance references', 32),
  })
}

export function makeBoundingBox({ x, y, width, height } = {}) {
  boundedNumber(x, 'Bounding-box x')
  boundedNumber(y, 'Bounding-box y')
  boundedNumber(width, 'Bounding-box width', 0, 1)
  boundedNumber(height, 'Bounding-box height', 0, 1)
  if (x + width > 1 || y + height > 1)
    fail('Bounding box must fit inside normalized image coordinates.')
  return Object.freeze({ x, y, width, height })
}

export function makeDetection({
  id,
  frameId,
  sourceId,
  category,
  bbox,
  trackId = null,
  model,
  uncertainty,
  receivedAt,
} = {}) {
  const descriptor = normalizeModelDescriptor(model)
  if (descriptor.status === 'unavailable') fail('Unavailable models cannot emit detections.')
  identifier(id, 'Detection')
  identifier(frameId, 'Detection frame')
  identifier(sourceId, 'Detection source')
  if (trackId !== null) identifier(trackId, 'Detection track')
  return Object.freeze({
    id,
    recordType: 'detection',
    layer: 'inference',
    frameId,
    sourceId,
    category: text(category, 'Detection category', 80),
    bbox: makeBoundingBox(bbox),
    trackId,
    model: descriptor,
    uncertainty: makeUncertainty(
      uncertainty || {
        status: 'unmeasured',
        reasons: ['Detector did not provide uncertainty.'],
      },
    ),
    provenance: makeProvenance({ sourceId, frameId, receivedAt }),
  })
}

export function makeTrack({
  id,
  sourceId,
  category,
  detectionIds,
  firstObservedAt,
  lastObservedAt,
  uncertainty,
} = {}) {
  identifier(id, 'Track')
  identifier(sourceId, 'Track source')
  const detections = list(detectionIds, 'Track detections', 1000)
  if (!detections.length) fail('A track requires at least one detection reference.')
  if (!ISO(firstObservedAt) || !ISO(lastObservedAt))
    fail('Track observation times must be ISO timestamps.')
  return Object.freeze({
    id,
    recordType: 'track',
    layer: 'inference',
    sourceId,
    category: text(category, 'Track category', 80),
    detectionIds: detections,
    firstObservedAt: new Date(firstObservedAt).toISOString(),
    lastObservedAt: new Date(lastObservedAt).toISOString(),
    uncertainty: makeUncertainty(
      uncertainty || {
        status: 'unmeasured',
        reasons: ['Tracker did not provide uncertainty.'],
      },
    ),
  })
}

export function makeSpatialEvent({
  id,
  sourceId,
  kind,
  occurredAt,
  basis,
  uncertainty,
  simulated = false,
} = {}) {
  identifier(id, 'Spatial event')
  identifier(sourceId, 'Spatial event source')
  if (!ISO(occurredAt)) fail('Spatial event occurredAt must be an ISO timestamp.')
  return Object.freeze({
    id,
    recordType: 'spatial_event',
    layer: 'interpretation',
    sourceId,
    kind: text(kind, 'Spatial event kind', 80),
    occurredAt: new Date(occurredAt).toISOString(),
    basis: list(basis, 'Spatial event basis', 100),
    uncertainty: makeUncertainty(
      uncertainty || {
        status: 'unmeasured',
        reasons: ['Event uncertainty was not measured.'],
      },
    ),
    simulated,
  })
}

export function evaluateDetections({
  predictions = [],
  groundTruth = [],
  iouThreshold = 0.5,
} = {}) {
  boundedNumber(iouThreshold, 'IoU threshold', 0, 1)
  const matched = new Set()
  let truePositives = 0
  let totalIoU = 0
  for (const expected of groundTruth) {
    let best = null
    for (let index = 0; index < predictions.length; index++) {
      const candidate = predictions[index]
      if (
        matched.has(index) ||
        candidate.frameId !== expected.frameId ||
        candidate.category !== expected.category
      )
        continue
      const score = intersectionOverUnion(candidate.bbox, expected.bbox)
      if (!best || score > best.score) best = { index, score }
    }
    if (best && best.score >= iouThreshold) {
      matched.add(best.index)
      truePositives++
      totalIoU += best.score
    }
  }
  const falsePositives = predictions.length - matched.size
  const falseNegatives = groundTruth.length - truePositives
  const precision =
    truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : 0
  const recall =
    truePositives + falseNegatives ? truePositives / (truePositives + falseNegatives) : 0
  return Object.freeze({
    metric: 'frame-detection-iou',
    iouThreshold,
    truePositives,
    falsePositives,
    falseNegatives,
    precision,
    recall,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    meanIoU: truePositives ? totalIoU / truePositives : 0,
    evaluatedFrames: new Set([...predictions, ...groundTruth].map((item) => item.frameId)).size,
  })
}

export function intersectionOverUnion(first, second) {
  const a = makeBoundingBox(first)
  const b = makeBoundingBox(second)
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top)
  const union = a.width * a.height + b.width * b.height - intersection
  return union ? intersection / union : 0
}

export function makeEvaluationReceipt({
  model,
  dataset,
  metrics,
  operatingConditions = [],
  limitations = [],
  evaluationId = 'evaluation-receipt',
  evaluationVersion = INTELLIGENCE_CONTRACT_VERSION,
  configuration = null,
  runtime = null,
  hardware = null,
  failureTests = [],
  repeatability = null,
  generatedAt = new Date().toISOString(),
} = {}) {
  const descriptor = normalizeModelDescriptor(model)
  if (!dataset || typeof dataset !== 'object') fail('Evaluation dataset metadata is required.')
  return Object.freeze({
    contractVersion: INTELLIGENCE_CONTRACT_VERSION,
    type: 'evaluation_receipt',
    evaluationId: identifier(evaluationId, 'Evaluation'),
    evaluationVersion: text(evaluationVersion, 'Evaluation version', 80),
    generatedAt: new Date(generatedAt).toISOString(),
    model: descriptor,
    dataset: {
      id: identifier(dataset.id, 'Evaluation dataset'),
      version: text(dataset.version, 'Evaluation dataset version', 80),
      frameCount: dataset.frameCount ?? null,
    },
    metrics: { ...metrics },
    operatingConditions: list(operatingConditions, 'Evaluation operating conditions', 40),
    limitations: list(limitations, 'Evaluation limitations', 40),
    configuration: configuration ? { ...configuration } : null,
    runtime: runtime ? { ...runtime } : null,
    hardware: hardware ? { ...hardware } : null,
    failureTests: Array.isArray(failureTests) ? failureTests.map((item) => ({ ...item })) : [],
    repeatability: repeatability ? { ...repeatability } : null,
  })
}

export function intelligenceReadiness({ semanticModel = null } = {}) {
  return Object.freeze({
    contractVersion: INTELLIGENCE_CONTRACT_VERSION,
    status: 'foundation_ready',
    semanticModel: semanticModel || { status: 'not_configured', provider: null, model: null },
    simulator: { status: 'available', version: 'deterministic-scene-v1' },
    evaluation: {
      status: 'available',
      metrics: ['precision', 'recall', 'f1', 'mean_iou', 'map', 'idf1', 'mota', 'motp', 'ece'],
    },
    limitations: [
      ...(semanticModel?.status === 'available'
        ? ['The semantic model is locally available but still requires site-specific evaluation.']
        : ['No semantic model is loaded or cleared for operational use.']),
      'Simulator outputs are synthetic workflow fixtures, not accuracy evidence.',
      'The current production detector remains zone-pixel-change-v1.',
    ],
  })
}
