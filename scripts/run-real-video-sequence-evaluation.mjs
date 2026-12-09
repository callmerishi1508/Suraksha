import { createHash } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  evaluateConfidenceCalibration,
  evaluateSemanticDetections,
  evaluateTracking,
  normalizeEvaluationConfig,
} from '../server/evaluation.mjs'
import { SemanticDetector, SEMANTIC_MODEL } from '../server/semantic-detector.mjs'
import { runSemanticPipeline } from '../server/semantic-pipeline.mjs'

const root = resolve(new URL('..', import.meta.url).pathname)
const datasetPath = resolve(root, 'evaluation/datasets/commons-real-video-sequence-v1.json')
const outputPath = resolve(
  process.argv[2] || resolve(root, 'evaluation/reports/commons-real-video-sequence-v1.json'),
)
const dataset = JSON.parse(await readFile(datasetPath, 'utf8'))
const manifest = JSON.parse(await readFile(resolve(root, dataset.derivativeManifest), 'utf8'))
if (manifest.mediaSha256 !== dataset.mediaSha256)
  throw new Error('Sequence annotation media hash does not match the derivative manifest.')
const annotationByFrame = new Map(dataset.frames.map((frame) => [frame.frameId, frame]))
if (annotationByFrame.size !== manifest.frames.length)
  throw new Error('Sequence annotations do not cover every reviewed derivative.')
const mediaBytes = await readFile(resolve(root, dataset.mediaPath))
const sourceMediaSha256 = createHash('sha256').update(mediaBytes).digest('hex')
if (sourceMediaSha256 !== dataset.mediaSha256)
  throw new Error('Sequence annotation source media hash does not match the registered manifest.')
const checkedFrames = await Promise.all(
  manifest.frames.map(async (frame) => {
    const bytes = await readFile(resolve(root, frame.path))
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (sha256 !== frame.sha256) throw new Error(`Derivative hash mismatch: ${frame.id}`)
    return {
      check: { frameId: frame.id, sha256, bytes: (await stat(resolve(root, frame.path))).size },
      frame: {
        ...frame,
        receivedAt: new Date(
          Date.parse('2026-10-09T00:00:00.000Z') + frame.timestampMs,
        ).toISOString(),
        bytes,
      },
    }
  }),
)
const hashChecks = checkedFrames.map((item) => item.check)
const frames = checkedFrames.map((item) => item.frame)
const detector = new SemanticDetector()
let result
try {
  result = await runSemanticPipeline({
    detector,
    sourceId: dataset.clipId,
    frames,
    polygon: [
      { x: 0.05, y: 0.05 },
      { x: 0.95, y: 0.05 },
      { x: 0.95, y: 0.95 },
      { x: 0.05, y: 0.95 },
    ],
    dwellMs: 5000,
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
const groundTruth = dataset.frames.map((frame) => ({
  frameId: frame.frameId,
  trackId: frame.trackId,
  category: frame.category,
  bbox: frame.bbox,
}))
const configuration = normalizeEvaluationConfig({
  id: 'commons-real-video-sequence-v1-config',
  version: '1.0.0',
  iouThreshold: 0.5,
  confidenceThreshold: 0.35,
  trackingIouThreshold: 0.5,
  expectedClasses: ['person'],
  operatingConditions: [
    'public Creative Commons video',
    'reviewed 1-second sampled sequence',
    'CPU-only',
  ],
  canonicalMappings: {},
})
const detection = evaluateSemanticDetections({ predictions, groundTruth, config: configuration })
const tracking = evaluateTracking({ predictions, groundTruth, config: configuration })
const calibration = evaluateConfidenceCalibration({
  predictions,
  groundTruth,
  config: configuration,
})
const report = {
  reportId: 'commons-real-video-sequence-v1',
  generatedAt: new Date().toISOString(),
  dataset: {
    id: dataset.id,
    version: dataset.version,
    license: dataset.license,
    source: dataset.source,
    mediaSha256: dataset.mediaSha256,
    sourceMediaSha256,
    derivativeManifest: dataset.derivativeManifest,
    annotationStatus: dataset.status,
    reviewedFrames: dataset.coverage.reviewedFrames,
    tracks: dataset.coverage.tracks,
  },
  provenance: {
    sourceFrameCount: manifest.sourceFrameCount,
    sampledDerivativeCount: manifest.frames.length,
    derivativeHashesVerified: hashChecks.length === manifest.frames.length,
    hashChecks,
    reviewerCount: dataset.annotationProtocol.independentReviewers,
    adjudication: dataset.annotationProtocol.adjudication,
  },
  model: SEMANTIC_MODEL,
  configuration,
  runtime: result.metrics,
  detection,
  tracking,
  calibration,
  annotationSummary: {
    groundTruthObjects: groundTruth.length,
    predictedObjects: predictions.length,
    classes: dataset.coverage.classes,
    missingClasses: dataset.coverage.objectClassesMissing,
  },
  limitations: dataset.coverage.limitations,
  promotion: {
    state: 'registered',
    eligible: false,
    reason:
      'One public single-person sequence with one reviewer is useful sequence evidence but is not representative authorized site evidence or promotion evidence.',
  },
}
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
await writeFile(
  outputPath.replace(/\.json$/u, '.md'),
  `# Reviewed public sequence evaluation\n\n` +
    `- Dataset: ${dataset.id} ${dataset.version}\n` +
    `- License: ${dataset.license}\n` +
    `- Reviewed frames: ${groundTruth.length}\n` +
    `- Predicted detections: ${predictions.length}\n` +
    `- Precision / recall / mean IoU: ${detection.overall.precision.toFixed(4)} / ${detection.overall.recall.toFixed(4)} / ${detection.overall.meanIoU.toFixed(4)}\n` +
    `- HOTA: ${tracking.hota.toFixed(4)}\n` +
    `- IDF1: ${tracking.idf1.toFixed(4)}\n` +
    `- Average inference: ${result.metrics.averageInferenceMs.toFixed(1)} ms\n` +
    `- Derivative hashes verified: ${report.provenance.derivativeHashesVerified}\n\n` +
    `This is public single-person sequence evidence with one reviewer. It is not representative authorized site evidence or model-promotion evidence.\n`,
  { mode: 0o600 },
)
console.log(`Wrote ${outputPath}`)
