import { createHash } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { cpus, platform, release, totalmem } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  benchmarkLatency,
  evaluateConfidenceCalibration,
  evaluateSemanticDetections,
  evaluateTracking,
  makeBenchmarkReport,
  normalizeEvaluationConfig,
  normalizeEvaluationDataset,
  repeatabilityDigest,
} from '../server/evaluation.mjs'
import { SEMANTIC_MODEL, SemanticDetector } from '../server/semantic-detector.mjs'
import { runSemanticPipeline } from '../server/semantic-pipeline.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const datasetPath = resolve(root, 'evaluation/datasets/commons-real-video-v1.json')
const outputPath = resolve(
  process.argv[2] || resolve(root, 'evaluation/reports/commons-real-video-v1.json'),
)
const rawDataset = JSON.parse(await readFile(datasetPath, 'utf8'))
const baselineName = 'PUBLIC REAL-VIDEO CONTROL BASELINE'
const baselineInterpretation = {
  headline: 'USEFUL INITIAL BASELINE',
  limitation: 'NOT MODEL PROMOTION EVIDENCE',
  rationale:
    'The benchmark uses public footage and sparse manual keyframe annotations; it is not representative authorized local evidence.',
}
const acceptedBaseline = {
  clipsRegistered: 5,
  clipsCompleted: 4,
  clipsFailed: 1,
  precision: 0.6667,
  recall: 0.7273,
  meanIoU: 0.8205,
  idf1: 0.6957,
  mota: 0.3636,
  motp: 0.8205,
  averageInferenceMs: 261.7,
  p95InferenceMs: 384.4,
  annotatedObjects: 11,
  annotatedKeyframes: 6,
}
const dataset = normalizeEvaluationDataset({
  ...rawDataset,
  frameCount: rawDataset.clips.reduce((sum, clip) => sum + clip.annotationFrames.length, 0),
  videoCount: rawDataset.clips.length,
  scenarios: [...new Set(rawDataset.clips.flatMap((clip) => clip.scenario))].map((id) => ({
    id,
    status: 'registered',
  })),
})
const configuration = normalizeEvaluationConfig({
  id: 'commons-real-video-v1-config',
  version: '1.0.0',
  iouThreshold: 0.5,
  confidenceThreshold: 0.35,
  trackingIouThreshold: 0.5,
  expectedClasses: ['person', 'vehicle'],
  operatingConditions: ['public Creative Commons videos', 'PNG keyframe sampling', 'CPU-only'],
  canonicalMappings: { vehicle: 'car, motorcycle, bus, train, truck' },
})
const allPredictions = []
const allGroundTruth = []
const clipReports = []
const latencyValues = []
for (const clip of rawDataset.clips) {
  const frameManifestPath = resolve(root, `.local/evaluation/media/${clip.id}-frames/manifest.json`)
  const clipReport = {
    id: clip.id,
    license: clip.license,
    author: clip.author,
    scenario: clip.scenario,
    mediaSha256: clip.mediaSha256,
    annotationFrames: clip.annotationFrames,
  }
  try {
    const mediaPath = resolve(root, clip.mediaPath)
    const mediaDetails = await stat(mediaPath)
    const mediaDigest = createHash('sha256')
      .update(await readFile(mediaPath))
      .digest('hex')
    if (mediaDetails.size <= 0 || mediaDigest !== clip.mediaSha256) {
      const error = new Error(
        'Real-video media hash or size did not match the registered manifest.',
      )
      error.code = 'REAL_VIDEO_MEDIA_HASH_MISMATCH'
      throw error
    }
    const frameManifest = JSON.parse(await readFile(frameManifestPath, 'utf8'))
    const frames = await Promise.all(
      frameManifest.frames.map(async (frame) => ({
        id: frame.id,
        sequence: frame.sequence,
        receivedAt: new Date(
          Date.parse('2026-10-06T00:00:00.000Z') + frame.timestampMs,
        ).toISOString(),
        bytes: await readFile(resolve(root, frame.path)),
      })),
    )
    const detector = new SemanticDetector()
    let result
    try {
      result = await runSemanticPipeline({
        detector,
        sourceId: clip.id,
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
    const annotated = new Set(clip.annotationFrames)
    const predictions = result.detections
      .filter((detection) => annotated.has(detection.frameId))
      .map((detection) => ({
        frameId: `${clip.id}:${detection.frameId}`,
        trackId: `${clip.id}:${detection.trackId}`,
        category: detection.category,
        score: detection.uncertainty.confidence,
        bbox: detection.bbox,
      }))
    const groundTruth = clip.groundTruth.map((item) => ({
      ...item,
      frameId: `${clip.id}:${item.frameId}`,
      trackId: `${clip.id}:${item.trackId}`,
    }))
    allPredictions.push(...predictions)
    allGroundTruth.push(...groundTruth)
    latencyValues.push(...result.observations.map((observation) => observation.inferenceMs))
    clipReports.push({
      ...clipReport,
      status: 'passed',
      runtime: result.metrics,
      annotatedPredictionCount: predictions.length,
      annotatedGroundTruthCount: groundTruth.length,
      situationCount: result.situations.length,
      suppressionCount: result.suppressed.length,
    })
  } catch (error) {
    const failureClassification =
      error.code === 'SEMANTIC_FRAME_DIMENSIONS'
        ? {
            status: 'confirmed',
            category: 'unsupported_input_dimensions',
            layer: 'bounded_input_validation',
            rootCause:
              'The decoded PNG width or height exceeds the current 1280-pixel bounded frame contract before model inference.',
            operatorOutcome:
              'The clip fails closed with no detections, events, situations or evidence committed.',
            nextMeasurement:
              'Run a separately labeled resize-to-1280 comparison; do not silently resize the control baseline.',
          }
        : null
    clipReports.push({
      ...clipReport,
      status: 'failed',
      errorCode: error.code || 'REAL_VIDEO_FAILED',
      error: error.message,
      ...(failureClassification ? { failureClassification } : {}),
    })
  }
}
const detection = evaluateSemanticDetections({
  predictions: allPredictions,
  groundTruth: allGroundTruth,
  config: configuration,
})
const tracking = evaluateTracking({
  predictions: allPredictions,
  groundTruth: allGroundTruth,
  config: configuration,
})
const calibration = evaluateConfidenceCalibration({
  predictions: allPredictions,
  groundTruth: allGroundTruth,
  config: configuration,
})
const latency = benchmarkLatency(latencyValues)
const runtimeClips = clipReports.filter((clip) => clip.status === 'passed')
const runtime = {
  provider: 'cpu',
  selectedProvider: 'cpu',
  fallbackProvider: 'cpu',
  fallbackReason: 'cuda_unavailable_or_not_bundled',
  clipsPassed: runtimeClips.length,
  clipsFailed: clipReports.length - runtimeClips.length,
  frames: runtimeClips.reduce((sum, clip) => sum + clip.runtime.frames, 0),
  detections: runtimeClips.reduce((sum, clip) => sum + clip.runtime.detections, 0),
  aggregateFps: runtimeClips.length
    ? runtimeClips.reduce((sum, clip) => sum + clip.runtime.fps, 0) / runtimeClips.length
    : 0,
  averageCpuPercent: runtimeClips.length
    ? runtimeClips.reduce((sum, clip) => sum + clip.runtime.cpu.utilizationPercent, 0) /
      runtimeClips.length
    : 0,
  peakRssBytes: runtimeClips.length
    ? Math.max(...runtimeClips.map((clip) => clip.runtime.rssBytes))
    : 0,
  framesDropped: runtimeClips.reduce((sum, clip) => sum + clip.runtime.framesDropped, 0),
  queueDepth: runtimeClips.length
    ? Math.max(...runtimeClips.map((clip) => clip.runtime.queueDepth))
    : 0,
}
const hardware = {
  platform: platform(),
  kernel: release(),
  logicalCores: cpus().length,
  totalMemoryBytes: totalmem(),
  node: process.version,
}
const repeatability = {
  status: 'repeatability_pending_second_real_run',
  digest: repeatabilityDigest({ dataset, configuration, clipReports, detection, tracking }),
  repeats: 1,
}
const report = makeBenchmarkReport({
  model: SEMANTIC_MODEL,
  dataset,
  configuration,
  runtime,
  hardware,
  detection,
  tracking,
  calibration,
  latency,
  failureTests: clipReports.map((clip) => ({
    scenario: clip.id,
    status: clip.status === 'passed' ? 'passed' : 'failed',
    expected: 'Decode and run the current semantic pipeline; preserve failures explicitly.',
    errorCode: clip.errorCode || null,
    failureClassification: clip.failureClassification || null,
  })),
  repeatability,
  promotion: {
    state: 'registered',
    eligible: false,
    reason:
      'Public keyframe benchmark only; representative authorized local evaluation, second repeat and RTSP validation remain incomplete.',
  },
})
const output = {
  ...report,
  baselineName,
  baselineInterpretation,
  acceptedBaseline,
  sourceDataset: rawDataset,
  clips: clipReports,
  annotationScope:
    'Only manually annotated keyframes contribute detection/tracking metrics; all sampled frames contribute runtime results.',
}
await writeFile(outputPath, `${JSON.stringify(output, null, 2)}\n`, { mode: 0o600 })
await writeFile(
  outputPath.replace(/\.json$/u, '.md'),
  `# ${baselineName}\n\n` +
    `## Interpretation\n\n` +
    `**${baselineInterpretation.headline}**\n\n` +
    `**${baselineInterpretation.limitation}**\n\n` +
    `- Model: ${report.model.modelId} ${report.model.version}\n` +
    `- Dataset: ${report.dataset.id} ${report.dataset.version}\n` +
    `- ${acceptedBaseline.clipsRegistered} clips registered\n` +
    `- ${acceptedBaseline.clipsCompleted} completed\n` +
    `- ${acceptedBaseline.clipsFailed} preserved failure\n` +
    `- Precision: ${acceptedBaseline.precision.toFixed(4)}\n` +
    `- Recall: ${acceptedBaseline.recall.toFixed(4)}\n` +
    `- Mean IoU: ${acceptedBaseline.meanIoU.toFixed(4)}\n` +
    `- IDF1: ${acceptedBaseline.idf1.toFixed(4)}\n` +
    `- MOTA: ${acceptedBaseline.mota.toFixed(4)}\n` +
    `- MOTP: ${acceptedBaseline.motp.toFixed(4)}\n` +
    `- HOTA (current sparse sample): ${report.tracking.hota.toFixed(4)}\n` +
    `- Average inference/p95: ${acceptedBaseline.averageInferenceMs.toFixed(1)} / ${acceptedBaseline.p95InferenceMs.toFixed(1)} ms\n` +
    `- Promotion state: REGISTERED\n\n` +
    `Evaluation scope: ${acceptedBaseline.annotatedObjects} manually annotated objects across ${acceptedBaseline.annotatedKeyframes} keyframes.\n\n` +
    `${baselineInterpretation.rationale}\n\n` +
    `Metrics exclude unannotated frames. This public benchmark does not satisfy the authorized-local promotion gate.\n`,
  { mode: 0o600 },
)
process.stdout.write(`Wrote ${outputPath}\n`)
