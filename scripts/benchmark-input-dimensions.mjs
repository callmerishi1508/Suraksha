import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { SemanticDetector } from '../server/semantic-detector.mjs'
import { runSemanticPipeline } from '../server/semantic-pipeline.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(
  await readFile(
    resolve(root, '.local/evaluation/media/hong-kong-pasejo-frames/manifest.json'),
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
function resizePng(bytes, width, height) {
  const input = PNG.sync.read(bytes)
  const output = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    const sourceY = Math.min(input.height - 1, Math.floor((y * input.height) / height))
    for (let x = 0; x < width; x++) {
      const sourceX = Math.min(input.width - 1, Math.floor((x * input.width) / width))
      const sourceOffset = (sourceY * input.width + sourceX) * 4
      const outputOffset = (y * width + x) * 4
      output.data[outputOffset] = input.data[sourceOffset]
      output.data[outputOffset + 1] = input.data[sourceOffset + 1]
      output.data[outputOffset + 2] = input.data[sourceOffset + 2]
      output.data[outputOffset + 3] = input.data[sourceOffset + 3]
    }
  }
  return PNG.sync.write(output, { deflateLevel: 9 })
}
async function run(label, inputFrames) {
  const detector = new SemanticDetector()
  const startedAt = performance.now()
  try {
    const result = await runSemanticPipeline({
      detector,
      sourceId: manifest.id,
      frames: inputFrames,
      polygon,
      dwellMs: 5000,
    })
    return {
      label,
      status: 'completed',
      frames: result.metrics.frames,
      detections: result.metrics.detections,
      tracks: result.metrics.tracks,
      situations: result.metrics.situations,
      averageInferenceMs: result.metrics.averageInferenceMs,
      p95InferenceMs: result.metrics.latency.p95Ms,
      wallClockMs: performance.now() - startedAt,
      dimensions: {
        width: inputFrames[0].width,
        height: inputFrames[0].height,
      },
    }
  } catch (error) {
    return {
      label,
      status: 'failed',
      errorCode: error.code || 'INPUT_ROBUSTNESS_FAILED',
      error: error.message,
      wallClockMs: performance.now() - startedAt,
      dimensions: {
        width: inputFrames[0].width,
        height: inputFrames[0].height,
      },
    }
  } finally {
    await detector.close()
  }
}
const rejection = await run('bounded_rejection', frames)
const resizedFrames = frames.map((frame) => ({
  ...frame,
  width: 1280,
  height: 720,
  bytes: resizePng(frame.bytes, 1280, 720),
}))
const controlledResize = await run('controlled_resize_to_1280', resizedFrames)
const report = {
  reportId: 'input-robustness-v1',
  generatedAt: new Date().toISOString(),
  source: {
    id: manifest.id,
    license: manifest.license,
    author: manifest.author,
    mediaSha256: manifest.mediaSha256,
    sourceDimensions: { width: frames[0].width, height: frames[0].height },
  },
  comparison: [rejection, controlledResize],
  decision: {
    currentDefault: 'bounded_rejection',
    controlledResizeStatus: 'measured_runtime_only',
    accuracyComparison: 'not_available_without_matching annotations',
    rationale:
      'The current default remains fail-closed rejection. Controlled resize is measured as a separately labeled preprocessing experiment and is not silently applied or treated as an accuracy improvement.',
    nextStep:
      'Annotate matched original/resized keyframes before considering a configurable preprocessing policy.',
  },
  promotionState: 'registered',
}
const outputPath = resolve(root, 'evaluation/reports/input-robustness-v1.json')
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
await writeFile(
  outputPath.replace(/\.json$/u, '.md'),
  `# Input robustness comparison\n\n` +
    `- Source: ${manifest.id}\n` +
    `- Original dimensions: ${frames[0].width}×${frames[0].height}\n` +
    `- Bounded rejection: ${rejection.status} (${rejection.errorCode})\n` +
    `- Controlled resize: ${controlledResize.status}, ${controlledResize.detections ?? 0} detections, ${controlledResize.averageInferenceMs?.toFixed(1) ?? 'unmeasured'} ms average inference\n\n` +
    `The default remains bounded rejection. Resizing is a separately measured runtime experiment; no accuracy claim is made because matched annotations are not available.\n`,
  { mode: 0o600 },
)
process.stdout.write(`Wrote ${outputPath}\n`)
