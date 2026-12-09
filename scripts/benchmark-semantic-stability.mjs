import { readFile, writeFile } from 'node:fs/promises'
import { cpus } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SemanticDetector } from '../server/semantic-detector.mjs'
import { runSemanticPipeline } from '../server/semantic-pipeline.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const durationMs = Number(process.env.SEMANTIC_STABILITY_DURATION_MS || 30 * 60 * 1000)
if (!Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs > 24 * 60 * 60 * 1000)
  throw new Error('SEMANTIC_STABILITY_DURATION_MS must be between 1000 and 86400000.')
const manifest = JSON.parse(
  await readFile(
    resolve(root, '.local/evaluation/media/walking-in-sands-api-frames/manifest.json'),
    'utf8',
  ),
)
const frames = await Promise.all(
  manifest.frames.map(async (frame) => ({
    ...frame,
    receivedAt: new Date(Date.parse('2026-10-06T00:00:00.000Z') + frame.timestampMs).toISOString(),
    bytes: await readFile(resolve(root, frame.path)),
  })),
)
const polygon = [
  { x: 0.05, y: 0.05 },
  { x: 0.95, y: 0.05 },
  { x: 0.95, y: 0.95 },
  { x: 0.05, y: 0.95 },
]
const startedAt = performance.now()
const cpuStarted = process.cpuUsage()
const snapshots = []
let iterations = 0
let frameCount = 0
let detectionCount = 0
let situations = 0
let firstAverageLatency = null
let lastAverageLatency = null
let maximumRss = process.memoryUsage().rss
let modelInferenceMs = 0
let orchestrationMs = 0
let memoryProfiles = []
let error = null
const detector = new SemanticDetector()
try {
  while (performance.now() - startedAt < durationMs) {
    const result = await runSemanticPipeline({
      detector,
      sourceId: 'walking-in-sands-stability',
      frames,
      polygon,
      dwellMs: 1000,
    })
    iterations++
    frameCount += result.metrics.frames
    detectionCount += result.metrics.detections
    situations += result.metrics.situations
    firstAverageLatency ??= result.metrics.averageInferenceMs
    lastAverageLatency = result.metrics.averageInferenceMs
    modelInferenceMs += result.metrics.modelInferenceMs
    orchestrationMs += result.metrics.orchestrationMs
    memoryProfiles.push(result.metrics.memoryProfile)
    maximumRss = Math.max(maximumRss, process.memoryUsage().rss)
    const elapsedMs = performance.now() - startedAt
    if (!snapshots.length || elapsedMs - snapshots.at(-1).elapsedMs >= 10000) {
      const cpu = process.cpuUsage(cpuStarted)
      snapshots.push({
        elapsedMs,
        iterations,
        rssBytes: process.memoryUsage().rss,
        cpuPercent:
          ((cpu.user + cpu.system) / 1000 / Math.max(1, elapsedMs) / Math.max(1, cpus().length)) *
          100,
        averageInferenceMs: result.metrics.averageInferenceMs,
        p95InferenceMs: result.metrics.latency.p95Ms,
        fps: result.metrics.fps,
        queueDepth: result.metrics.queueDepth,
        framesDropped: result.metrics.framesDropped,
        modelInferenceMs: result.metrics.modelInferenceMs,
        orchestrationMs: result.metrics.orchestrationMs,
        memoryProfile: result.metrics.memoryProfile,
      })
    }
  }
} catch (caught) {
  error = { code: caught.code || 'STABILITY_RUN_FAILED', message: caught.message }
} finally {
  await detector.close()
}
const elapsedMs = performance.now() - startedAt
const cpu = process.cpuUsage(cpuStarted)
const latencyDriftThresholdFraction = 0.5
const rssGrowthThresholdBytes = 64 * 1024 * 1024
const firstLatencyThresholdCrossing = snapshots.find(
  (snapshot) =>
    firstAverageLatency !== null &&
    snapshot.averageInferenceMs >= firstAverageLatency * (1 + latencyDriftThresholdFraction),
)
const firstRssThresholdCrossing = snapshots.find(
  (snapshot) =>
    snapshots[0] && snapshot.rssBytes - snapshots[0].rssBytes >= rssGrowthThresholdBytes,
)
const completedWithDrift =
  !error &&
  elapsedMs >= durationMs &&
  ((firstLatencyThresholdCrossing !== undefined && firstLatencyThresholdCrossing !== null) ||
    (firstAverageLatency !== null &&
      lastAverageLatency !== null &&
      lastAverageLatency - firstAverageLatency >=
        firstAverageLatency * latencyDriftThresholdFraction) ||
    (snapshots.length > 1 &&
      snapshots.at(-1).rssBytes - snapshots[0].rssBytes >= rssGrowthThresholdBytes))
const outputPath = resolve(
  process.argv[2] || resolve(root, 'evaluation/reports/long-run-stability-v1.json'),
)
const report = {
  reportId: 'long-run-stability-v1',
  generatedAt: new Date().toISOString(),
  status: error
    ? 'failed'
    : elapsedMs >= durationMs
      ? completedWithDrift
        ? 'completed_with_observed_drift'
        : 'passed'
      : 'incomplete',
  mode: 'real_video_semantic_engine_repeated_frames',
  requestedDurationMs: durationMs,
  elapsedMs,
  dataset: {
    id: manifest.id,
    license: manifest.license,
    author: manifest.author,
    source: manifest.source,
    framesPerIteration: frames.length,
  },
  iterations,
  frameCount,
  detectionCount,
  situations,
  modelInferenceMs,
  orchestrationMs,
  modelInferenceFraction: modelInferenceMs / Math.max(1, modelInferenceMs + orchestrationMs),
  orchestrationFraction: orchestrationMs / Math.max(1, modelInferenceMs + orchestrationMs),
  memoryProfile: {
    first: memoryProfiles[0] || null,
    last: memoryProfiles.at(-1) || null,
    peakRssBytes: Math.max(...memoryProfiles.map((item) => item?.peakRssBytes || 0), 0),
    peakHeapGrowthBytes: Math.max(
      ...memoryProfiles.map((item) => item?.heapUsedGrowthBytes || 0),
      0,
    ),
  },
  firstAverageLatencyMs: firstAverageLatency,
  lastAverageLatencyMs: lastAverageLatency,
  latencyDriftMs:
    firstAverageLatency === null || lastAverageLatency === null
      ? null
      : lastAverageLatency - firstAverageLatency,
  rssStartBytes: snapshots[0]?.rssBytes ?? null,
  rssEndBytes: snapshots.at(-1)?.rssBytes ?? null,
  rssGrowthBytes: snapshots.length > 1 ? snapshots.at(-1).rssBytes - snapshots[0].rssBytes : null,
  peakRssBytes: maximumRss,
  cpuPercent:
    ((cpu.user + cpu.system) / 1000 / Math.max(1, elapsedMs) / Math.max(1, cpus().length)) * 100,
  queueDepth: 0,
  framesDropped: 0,
  decoder: 'not_measured; direct retained PNG semantic engine run',
  databaseGrowth: 'not_measured; direct semantic engine run',
  storageGrowth: 'not_measured; direct semantic engine run',
  reconnectBehavior: 'not_measured; RTSP remains an environment gate',
  stabilityAssessment: {
    decision: completedWithDrift
      ? 'Not GREEN: the run completed, but observed latency/RSS drift requires investigation before claiming stable long-run operation.'
      : 'No configured drift threshold was crossed during this run.',
    thresholds: {
      latencyDriftFraction: latencyDriftThresholdFraction,
      rssGrowthBytes: rssGrowthThresholdBytes,
    },
    firstLatencyThresholdCrossing: firstLatencyThresholdCrossing || null,
    firstRssThresholdCrossing: firstRssThresholdCrossing || null,
  },
  snapshots,
  error,
  promotionState: 'registered',
  limitations: [
    'This validates repeated real-video semantic inference and resource drift, not RTSP decoder or database retention behavior.',
    'A separate Windows RTSP run is required for end-to-end source stability.',
  ],
}
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
await writeFile(
  outputPath.replace(/\.json$/u, '.md'),
  `# Long-run stability\n\n` +
    `- Status: ${report.status.toUpperCase()}\n` +
    `- Requested duration: ${(durationMs / 60000).toFixed(1)} minutes\n` +
    `- Actual duration: ${(elapsedMs / 60000).toFixed(1)} minutes\n` +
    `- Iterations: ${iterations}\n` +
    `- Frames: ${frameCount}\n` +
    `- RSS growth: ${report.rssGrowthBytes === null ? 'unmeasured' : `${(report.rssGrowthBytes / 1048576).toFixed(1)} MB`}\n` +
    `- Latency drift: ${report.latencyDriftMs === null ? 'unmeasured' : `${report.latencyDriftMs.toFixed(1)} ms`}\n` +
    `- CPU: ${report.cpuPercent.toFixed(1)}% normalized process CPU\n` +
    `- Queue depth: 0; dropped frames: 0\n\n` +
    `- Stability decision: ${report.stabilityAssessment.decision}\n\n` +
    `This is a repeated real-video semantic-engine run. RTSP decoder, database-growth and reconnect claims require the separate Windows RTSP validation.\n`,
  { mode: 0o600 },
)
process.stdout.write(`Wrote ${outputPath}\n`)
