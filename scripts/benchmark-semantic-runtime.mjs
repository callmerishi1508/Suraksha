import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { cpus, platform, release, totalmem } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { SemanticDetector, SEMANTIC_MODEL } from '../server/semantic-detector.mjs'
import { runSemanticPipeline } from '../server/semantic-pipeline.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outputPath = resolve(
  process.argv[2] || resolve(root, 'evaluation/reports/semantic-runtime-baseline.json'),
)
const png = new PNG({ width: 320, height: 240 })
png.data.fill(128)
const bytes = PNG.sync.write(png)
const frameDigest = createHash('sha256').update(bytes).digest('hex')
const frames = (stream) =>
  [0, 1, 2].map((index) => ({
    id: `runtime-${stream}-${index + 1}`,
    receivedAt: `2026-10-06T00:00:0${index}.000Z`,
    bytes,
  }))
const polygon = [
  { x: 0.1, y: 0.1 },
  { x: 0.9, y: 0.1 },
  { x: 0.9, y: 0.9 },
  { x: 0.1, y: 0.9 },
]
const measureIdle = async () => {
  const started = performance.now()
  const cpu = process.cpuUsage()
  await new Promise((resolve) => setTimeout(resolve, 250))
  const elapsed = performance.now() - started
  const usage = process.cpuUsage(cpu)
  return {
    elapsedMs: elapsed,
    cpuPercent: ((usage.user + usage.system) / 1000 / elapsed / Math.max(1, cpus().length)) * 100,
    rssBytes: process.memoryUsage().rss,
  }
}
const runStreams = async (streamCount) => {
  const detectors = Array.from({ length: streamCount }, () => new SemanticDetector())
  const started = performance.now()
  const cpu = process.cpuUsage()
  try {
    const results = await Promise.all(
      detectors.map((detector, index) =>
        runSemanticPipeline({
          detector,
          sourceId: `runtime-source-${index + 1}`,
          frames: frames(index + 1),
          polygon,
        }),
      ),
    )
    const elapsedMs = performance.now() - started
    const usage = process.cpuUsage(cpu)
    const allLatencies = results.flatMap((result) =>
      result.observations.map((item) => item.inferenceMs),
    )
    return {
      streams: streamCount,
      frames: results.reduce((sum, result) => sum + result.metrics.frames, 0),
      detections: results.reduce((sum, result) => sum + result.metrics.detections, 0),
      wallClockMs: elapsedMs,
      aggregateFps:
        (results.reduce((sum, result) => sum + result.metrics.frames, 0) * 1000) / elapsedMs,
      averageInferenceMs:
        allLatencies.reduce((sum, value) => sum + value, 0) / Math.max(1, allLatencies.length),
      p95InferenceMs:
        [...allLatencies].sort((a, b) => a - b)[
          Math.min(allLatencies.length - 1, Math.floor(allLatencies.length * 0.95))
        ] || 0,
      cpuPercent:
        ((usage.user + usage.system) / 1000 / elapsedMs / Math.max(1, cpus().length)) * 100,
      rssBytes: process.memoryUsage().rss,
      runtime: results[0]?.metrics.runtime || 'unknown',
      provider: results[0]?.metrics.provider || 'unknown',
      providerTelemetry: results[0]?.observations[0]?.providerTelemetry || null,
      framesDropped: results.reduce((sum, result) => sum + result.metrics.framesDropped, 0),
      queueDepth: Math.max(...results.map((result) => result.metrics.queueDepth)),
    }
  } finally {
    await Promise.all(detectors.map((detector) => detector.close()))
  }
}

const idle = await measureIdle()
const workloads = []
for (const count of [1, 2, 4]) workloads.push(await runStreams(count))
const report = {
  reportVersion: 'semantic-runtime-benchmark-v1',
  generatedAt: new Date().toISOString(),
  model: SEMANTIC_MODEL,
  input: {
    width: 320,
    height: 240,
    frameCountPerStream: 3,
    bytesSha256: frameDigest,
    kind: 'synthetic-flat-frame-runtime-control',
  },
  hardware: {
    platform: platform(),
    kernel: release(),
    logicalCores: cpus().length,
    totalMemoryBytes: totalmem(),
    node: process.version,
  },
  idle,
  workloads,
  limitations: [
    'Synthetic flat frames measure runtime overhead only; they do not represent scene complexity or accuracy.',
    'CPU percentage is process CPU time normalized by logical CPU count, not a host-wide utilization guarantee.',
    'The workload uses retained-frame-like bytes and one local process; RTSP decode, storage and UI latency are excluded.',
  ],
  promotion: { state: 'registered', eligible: false },
}
await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 })
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
await writeFile(
  outputPath.replace(/\.json$/u, '.md'),
  `# SURAKSHA semantic runtime baseline\n\n` +
    `Model: ${report.model.modelId} ${report.model.version}\n\n` +
    `Provider and workload results are measured on synthetic flat frames and are not accuracy or RTSP capacity claims.\n\n` +
    report.workloads
      .map(
        (workload) =>
          `- ${workload.streams} stream(s): ${workload.aggregateFps.toFixed(2)} aggregate FPS, ${workload.averageInferenceMs.toFixed(1)} ms average inference, ${workload.p95InferenceMs.toFixed(1)} ms p95, ${workload.cpuPercent.toFixed(1)}% normalized process CPU, ${Math.round(workload.rssBytes / 1024 / 1024)} MB RSS, provider ${workload.provider}`,
      )
      .join('\n') +
    '\n',
  { mode: 0o600 },
)
process.stdout.write(`Wrote ${outputPath}\n`)
