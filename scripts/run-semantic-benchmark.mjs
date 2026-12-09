import { mkdir, readFile, writeFile } from 'node:fs/promises'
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
import { SEMANTIC_MODEL } from '../server/semantic-detector.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const datasetPath = resolve(
  root,
  process.env.SURAKSHA_EVALUATION_DATASET || 'evaluation/datasets/semantic-golden-v1.json',
)
const predictionPath = resolve(
  root,
  process.env.SURAKSHA_EVALUATION_PREDICTIONS ||
    'evaluation/datasets/semantic-golden-predictions.json',
)
const failurePath = resolve(root, 'evaluation/failure-cases-v1.json')
const outputPath = resolve(
  process.argv[2] || resolve(root, 'evaluation/reports/semantic-baseline.json'),
)
const rawDataset = JSON.parse(await readFile(datasetPath, 'utf8'))
const dataset = normalizeEvaluationDataset(rawDataset)
const predictions = JSON.parse(await readFile(predictionPath, 'utf8'))
const groundTruth = rawDataset.groundTruth || []
const failureTests = JSON.parse(await readFile(failurePath, 'utf8'))
const configuration = normalizeEvaluationConfig({
  id: rawDataset.evaluationId || `${dataset.id}-config`,
  version: rawDataset.evaluationVersion || '1.0.0',
  iouThreshold: 0.5,
  confidenceThreshold: 0.35,
  trackingIouThreshold: 0.5,
  operatingConditions: [
    `${dataset.kind} dataset`,
    'CPU-only metric harness',
    ...(rawDataset.operatingConditions || []),
  ],
  expectedClasses: dataset.classes,
  canonicalMappings: rawDataset.canonicalMappings || {
    vehicle: 'car, motorcycle, bus, train, truck',
    phone: 'cell phone',
  },
})
const detection = evaluateSemanticDetections({ predictions, groundTruth, config: configuration })
const tracking = evaluateTracking({ predictions, groundTruth, config: configuration })
const calibration = evaluateConfidenceCalibration({
  predictions,
  groundTruth,
  config: configuration,
})
const latency = benchmarkLatency([])
const runtime = {
  provider: 'fixture_predictions',
  selectedProvider: 'cpu',
  fallbackProvider: null,
  fallbackReason: null,
  detectorVersion: 'fixture-predictions-v1',
}
const hardware = {
  platform: platform(),
  kernel: release(),
  logicalCores: cpus().length,
  totalMemoryBytes: totalmem(),
  process: process.version,
}
const repeatableBody = {
  dataset,
  configuration,
  predictions,
  groundTruth,
  detection,
  tracking,
  calibration,
}
const digest = repeatabilityDigest(repeatableBody)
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
  failureTests,
  repeatability: { status: 'repeatable_input_digest', digest, repeats: 1 },
  promotion: {
    state: 'registered',
    eligible: false,
    reason:
      'Synthetic control fixture only; representative local video evaluation is not complete.',
  },
})
await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 })
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
const markdownPath = outputPath.replace(/\.json$/u, '.md')
await writeFile(
  markdownPath,
  `# SURAKSHA semantic benchmark baseline\n\n` +
    `- Evaluation: ${report.evaluationVersion}\n` +
    `- Model: ${report.model.modelId} ${report.model.version}\n` +
    `- Weights SHA-256: ${report.model.artifactSha256}\n` +
    `- Dataset: ${report.dataset.id} ${report.dataset.version} (${report.dataset.kind})\n` +
    `- Runtime: ${report.runtime.selectedProvider}\n` +
    `- Repeatability digest: ${report.repeatability.digest}\n` +
    `- Promotion state: ${report.promotion.state.toUpperCase()}\n\n` +
    `## Detection\n\n` +
    `- Precision: ${report.detection.overall.precision.toFixed(4)}\n` +
    `- Recall: ${report.detection.overall.recall.toFixed(4)}\n` +
    `- Mean IoU: ${report.detection.overall.meanIoU.toFixed(4)}\n` +
    `- mAP (11-point): ${report.detection.overall.map.toFixed(4)}\n\n` +
    `## Tracking\n\n` +
    `- IDF1: ${report.tracking.idf1.toFixed(4)}\n` +
    `- MOTA: ${report.tracking.mota.toFixed(4)}\n` +
    `- MOTP: ${report.tracking.motp.toFixed(4)}\n` +
    `- ID switches: ${report.tracking.idSwitches}\n` +
    `- Fragmentations: ${report.tracking.fragmentations}\n\n` +
    `This is a synthetic control report. It validates the evaluation harness and repeatability only; it is not evidence for site accuracy or promotion.\n`,
  { mode: 0o600 },
)
process.stdout.write(`Wrote ${outputPath}\nWrote ${markdownPath}\n`)
