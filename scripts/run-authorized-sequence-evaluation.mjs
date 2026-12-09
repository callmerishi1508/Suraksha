import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep, dirname } from 'node:path'
import {
  evaluateConfidenceCalibration,
  evaluateSemanticDetections,
  evaluateTracking,
  normalizeEvaluationConfig,
} from '../server/evaluation.mjs'
import {
  SemanticDetector,
  SEMANTIC_MODEL,
  SUPPORTED_SEMANTIC_CLASSES,
} from '../server/semantic-detector.mjs'
import { runSemanticPipeline } from '../server/semantic-pipeline.mjs'
import {
  failAuthorized,
  hashedFile,
  stableDigest,
  validateAnnotationEntries,
  validateAuthorizedManifestMetadata,
} from '../server/authorized-evaluation.mjs'

const args = process.argv.slice(2)
function flag(name) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : null
}
function inside(base, candidate, label) {
  const resolvedBase = resolve(base)
  const resolvedCandidate = resolve(base, candidate)
  const relativePath = relative(resolvedBase, resolvedCandidate)
  if (isAbsolute(relativePath) || relativePath === '..' || relativePath.startsWith(`..${sep}`))
    throw new Error(`${label} must remain inside the media root.`)
  return resolvedCandidate
}
const manifestPath = flag('--manifest')
const mediaRoot = flag('--media-root')
const outputPath = flag('--output')
const authorizationRootFlag = flag('--authorization-root')
if (!manifestPath || !mediaRoot || !outputPath)
  throw new Error(
    'Usage: node scripts/run-authorized-sequence-evaluation.mjs --manifest <manifest.json> --media-root <root> --output <report.json>',
  )
const manifest = JSON.parse(await readFile(resolve(manifestPath), 'utf8'))
if (manifest.kind !== 'authorized_local' || manifest.status !== 'registered')
  throw new Error('Authorized sequence manifest must be registered and authorized_local.')
const metadata = validateAuthorizedManifestMetadata(manifest, { requireAdjudicated: true })
const authorizationRoot = authorizationRootFlag || manifest.registration?.authorizationRoot
if (!authorizationRoot)
  failAuthorized('An authorization-root is required for review evidence verification.')
const review = manifest.annotationReview
for (const item of [review.independentReviewer, review.adjudicator]) {
  const evidence = await hashedFile(authorizationRoot, item.evidenceRef, 'Annotation review')
  if (evidence.sha256 !== item.evidenceSha256)
    failAuthorized('Annotation review evidence hash mismatch.')
}
const disagreement = await hashedFile(
  authorizationRoot,
  review.disagreements.reportRef,
  'Disagreement',
)
if (disagreement.sha256 !== review.disagreements.reportSha256)
  failAuthorized('Disagreement report hash mismatch.')
const mediaPath = manifest.mediaPath || manifest.assets?.[0]?.originalMedia?.path
const mediaSha256 = manifest.mediaSha256 || manifest.assets?.[0]?.originalMedia?.sha256
const derivativePath =
  typeof manifest.derivativeManifest === 'string'
    ? manifest.derivativeManifest
    : manifest.derivativeManifest?.path
if (!mediaPath || !mediaSha256 || !derivativePath)
  throw new Error('Manifest is missing immutable media or derivative provenance.')
const sourceBytes = await readFile(inside(mediaRoot, mediaPath, 'Original media'))
const sourceMediaSha256 = createHash('sha256').update(sourceBytes).digest('hex')
if (sourceMediaSha256 !== mediaSha256) throw new Error('Original media hash mismatch.')
if (!Array.isArray(manifest.requiredClasses) || !manifest.requiredClasses.length)
  throw new Error('Manifest must declare at least one required class.')
if (manifest.requiredClasses.some((category) => !SUPPORTED_SEMANTIC_CLASSES.includes(category)))
  throw new Error('Manifest declares an unsupported evaluation class.')
const derivativeManifest = JSON.parse(
  await readFile(inside(mediaRoot, derivativePath, 'Derivative manifest'), 'utf8'),
)
const annotationPath =
  manifest.annotationManifest && !String(manifest.annotationManifest).includes('REPLACE_WITH')
    ? inside(mediaRoot, manifest.annotationManifest, 'Annotation manifest')
    : null
if (annotationPath && !manifest.annotationManifestSha256)
  throw new Error('Registered external annotation manifests must include an immutable SHA-256.')
const annotationBytes = annotationPath ? await readFile(annotationPath) : null
if (
  annotationBytes &&
  manifest.annotationManifestSha256 &&
  createHash('sha256').update(annotationBytes).digest('hex') !== manifest.annotationManifestSha256
)
  throw new Error('Annotation manifest hash mismatch.')
const annotationDocument = annotationBytes
  ? JSON.parse(annotationBytes.toString('utf8'))
  : { frames: manifest.frames }
const annotationEntries = Array.isArray(annotationDocument)
  ? annotationDocument
  : annotationDocument.frames
if (!Array.isArray(annotationEntries)) throw new Error('Annotation manifest must contain frames.')
validateAnnotationEntries(annotationEntries, derivativeManifest.frames, SUPPORTED_SEMANTIC_CLASSES)
const annotations = new Map()
for (const entry of annotationEntries) {
  if (!entry?.frameId || annotations.has(entry.frameId))
    throw new Error(
      `Annotation frame IDs must be unique and present: ${entry?.frameId || '<missing>'}.`,
    )
  const objects = Array.isArray(entry.objects) ? entry.objects : [entry]
  annotations.set(
    entry.frameId,
    objects.map((object) => ({
      ...object,
      trackId: object.trackId ?? object.groundTruthTrackId,
      bbox: object.bbox ?? object.bboxNormalized,
    })),
  )
}
if (!derivativeManifest.frames?.length || annotations.size !== derivativeManifest.frames.length)
  throw new Error('Every evaluated derivative must have an adjudicated annotation.')
if (derivativeManifest.frames.some((frame) => !annotations.has(frame.frameId || frame.id)))
  throw new Error('Every evaluated derivative must have a matching adjudicated annotation.')
const derivativeIds = new Set()
const derivativePaths = new Set()
for (const frame of derivativeManifest.frames) {
  const frameId = frame.frameId || frame.id
  if (derivativeIds.has(frameId))
    throw new Error(`Derivative frame IDs must be unique: ${frameId}.`)
  if (derivativePaths.has(frame.path))
    throw new Error(`Derivative frame paths must be unique: ${frame.path}.`)
  derivativeIds.add(frameId)
  derivativePaths.add(frame.path)
}
for (const [frameId, objects] of annotations) {
  if (!objects.length)
    throw new Error(`Annotation ${frameId} has no objects; use ignore explicitly.`)
  for (const object of objects) {
    if (!SUPPORTED_SEMANTIC_CLASSES.includes(object.category))
      throw new Error(`Annotation ${frameId} uses an unsupported class.`)
    if (
      !object.bbox ||
      ['x', 'y', 'width', 'height'].some(
        (key) =>
          typeof object.bbox[key] !== 'number' ||
          !Number.isFinite(object.bbox[key]) ||
          object.bbox[key] < 0,
      ) ||
      object.bbox.x + object.bbox.width > 1 ||
      object.bbox.y + object.bbox.height > 1 ||
      object.bbox.width <= 0 ||
      object.bbox.height <= 0
    )
      throw new Error(`Annotation ${frameId} has an invalid normalized bounding box.`)
    if (!object.ignore && (typeof object.trackId !== 'string' || !object.trackId.trim()))
      throw new Error(`Non-ignored annotation ${frameId} requires a stable ground-truth track ID.`)
  }
}
const frames = await Promise.all(
  derivativeManifest.frames.map(async (frame) => {
    const frameId = frame.frameId || frame.id
    const path = inside(mediaRoot, frame.path, `Derivative ${frameId}`)
    const bytes = await readFile(path)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (sha256 !== frame.sha256) throw new Error(`Derivative hash mismatch: ${frameId}`)
    return {
      ...frame,
      id: frameId,
      frameId,
      receivedAt: new Date(
        Date.parse('2026-01-01T00:00:00.000Z') + frame.timestampMs,
      ).toISOString(),
      bytes,
    }
  }),
)
const detector = new SemanticDetector()
let result
try {
  result = await runSemanticPipeline({
    detector,
    sourceId:
      manifest.provenance?.sourceId || manifest.assets?.[0]?.source?.sourceId || manifest.id,
    frames,
    polygon: manifest.zone?.polygon || [
      { x: 0.05, y: 0.05 },
      { x: 0.95, y: 0.05 },
      { x: 0.95, y: 0.95 },
      { x: 0.05, y: 0.95 },
    ],
    dwellMs: manifest.zone?.dwellMs || 5000,
  })
} finally {
  await detector.close()
}
const predictions = result.detections.map((detection) => ({
  frameId: detection.frameId,
  trackId: detection.trackId,
  category: detection.category,
  score: detection.uncertainty.confidence,
  bbox: detection.bbox,
}))
const groundTruth = frames.flatMap((frame) =>
  annotations
    .get(frame.id)
    .filter((annotation) => !annotation.ignore)
    .map((annotation) => ({
      frameId: frame.id,
      trackId: annotation.trackId,
      category: annotation.category,
      bbox: annotation.bbox,
    })),
)
const configuration = normalizeEvaluationConfig({
  id: `${manifest.id}-config`,
  version: manifest.version,
  iouThreshold: 0.5,
  confidenceThreshold: 0.35,
  trackingIouThreshold: 0.5,
  expectedClasses: manifest.requiredClasses,
  operatingConditions: ['authorized local media', 'adjudicated sequence annotations', 'CPU-only'],
  canonicalMappings: {},
})
const detection = evaluateSemanticDetections({ predictions, groundTruth, config: configuration })
const tracking = evaluateTracking({ predictions, groundTruth, config: configuration })
const calibration = evaluateConfidenceCalibration({
  predictions,
  groundTruth,
  config: configuration,
})
const rawPredictionLines = []
const frameReceipts = frames.map((frame, index) => {
  const framePredictions = predictions.filter((prediction) => prediction.frameId === frame.id)
  rawPredictionLines.push(JSON.stringify({ frameId: frame.id, predictions: framePredictions }))
  return {
    frameId: frame.id,
    sequenceId: frame.sequenceId || null,
    status: 'completed',
    input: {
      path: frame.path,
      sha256: frame.sha256,
      bytes: frame.bytes.length,
      width: frame.width,
      height: frame.height,
      sourceFrameIndex: frame.sourceFrameIndex ?? null,
      timestampMs: frame.timestampMs ?? null,
      timestampBasis: frame.timestampBasis || 'source_media_timestamp',
      hashVerified: true,
    },
    annotation: {
      manifestSha256: manifest.annotationManifestSha256 || null,
      objectCount: annotations.get(frame.id).length,
      ignoredObjectCount: annotations.get(frame.id).filter((object) => object.ignore).length,
      reviewStatus: manifest.annotationReview.status,
    },
    rawPredictionRef: { line: index + 1 },
    predictionDigest: stableDigest(framePredictions),
    eventRefs: metadata.accessEvents.map((event) => event.eventId),
    error: null,
  }
})
const rawPredictionBytes = Buffer.from(`${rawPredictionLines.join('\n')}\n`)
const frameReceiptBytes = Buffer.from(
  `${frameReceipts.map((receipt) => JSON.stringify(receipt)).join('\n')}\n`,
)
const rawPredictionPath = `${outputPath}.raw-predictions.jsonl`
const frameReceiptPath = `${outputPath}.frame-receipts.jsonl`
await mkdir(dirname(resolve(rawPredictionPath)), { recursive: true })
await writeFile(resolve(rawPredictionPath), rawPredictionBytes, { mode: 0o600 })
await writeFile(resolve(frameReceiptPath), frameReceiptBytes, { mode: 0o600 })
const report = {
  reportId: `${manifest.id}-evaluation-${Date.now()}`,
  schemaVersion: 2,
  generatedAt: new Date().toISOString(),
  dataset: {
    id: manifest.id,
    version: manifest.version,
    kind: manifest.kind,
    mediaSha256,
    sourceMediaSha256,
    annotationReview: manifest.annotationReview,
  },
  model: SEMANTIC_MODEL,
  configuration,
  provenance: {
    derivativeManifest: derivativePath,
    derivativeCount: frames.length,
    derivativeHashesVerified: true,
    annotationManifest: manifest.annotationManifest || 'manifest.frames',
    annotationManifestSha256: manifest.annotationManifestSha256 || null,
    frameReceipts: {
      path: frameReceiptPath,
      sha256: createHash('sha256').update(frameReceiptBytes).digest('hex'),
      frameCount: frameReceipts.length,
    },
    rawPredictions: {
      path: rawPredictionPath,
      sha256: createHash('sha256').update(rawPredictionBytes).digest('hex'),
    },
  },
  runtime: result.metrics,
  detection,
  tracking,
  calibration,
  failures: [],
  promotion: {
    state: 'registered',
    eligible: false,
    reason: 'Promotion remains blocked until all ledger gates are accepted.',
  },
  limitations: [
    'Claims are limited to the registered authorized scenarios and independently adjudicated annotations.',
  ],
  frameReceipts,
}
await mkdir(dirname(resolve(outputPath)), { recursive: true })
await writeFile(resolve(outputPath), `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
console.log(
  JSON.stringify(
    {
      outputPath,
      reportId: report.reportId,
      frames: frames.length,
      detections: predictions.length,
    },
    null,
    2,
  ),
)
