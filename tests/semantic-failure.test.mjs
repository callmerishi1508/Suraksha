import test from 'node:test'
import assert from 'node:assert/strict'
import {
  decodeSemanticOutput,
  SEMANTIC_MODEL,
  SemanticDetector,
} from '../server/semantic-detector.mjs'
import { runSemanticPipeline } from '../server/semantic-pipeline.mjs'

const frames = [
  { id: 'f1', receivedAt: '2026-10-06T00:00:00.000Z', bytes: Buffer.from('1') },
  { id: 'f2', receivedAt: '2026-10-06T00:00:01.000Z', bytes: Buffer.from('2') },
  { id: 'f3', receivedAt: '2026-10-06T00:00:02.000Z', bytes: Buffer.from('3') },
]

test('missing model is an explicit unavailable failure, never a simulated result', async () => {
  const detector = new SemanticDetector({ modelPath: '/definitely/missing/suraksha-model.onnx' })
  await assert.rejects(
    detector.detect({
      bytes: Buffer.from('not-a-png'),
      frameId: 'frame-001',
      sourceId: 'source-001',
      receivedAt: frames[0].receivedAt,
    }),
    { code: 'SEMANTIC_MODEL_UNAVAILABLE' },
  )
})

test('slow inference times out at the pipeline boundary', async () => {
  const detector = {
    model: { status: 'registered' },
    detect: async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100))
      throw new Error('late detector result')
    },
  }
  await assert.rejects(
    runSemanticPipeline({
      frames,
      sourceId: 'source-001',
      detector,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
      ],
      inferenceTimeoutMs: 1000,
    }),
    { code: 'SEMANTIC_INFERENCE_TIMEOUT' },
  )
})

test('invalid frame and bounded input failures remain explicit', async () => {
  const detector = {
    model: { status: 'registered' },
    detect: async () => {
      const error = new Error('invalid frame')
      error.code = 'SEMANTIC_FRAME_INVALID'
      throw error
    },
  }
  await assert.rejects(
    runSemanticPipeline({
      frames,
      sourceId: 'source-001',
      detector,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
      ],
    }),
    { code: 'SEMANTIC_FRAME_INVALID' },
  )
  await assert.rejects(
    runSemanticPipeline({
      frames: frames.slice(0, 2),
      sourceId: 'source-001',
      detector,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
      ],
    }),
    /requires 3–30 retained frames/,
  )
})

test('provider model-load failure is distinct from a missing model artifact', async () => {
  const detector = new SemanticDetector({
    readiness: async () => ({ status: 'available' }),
    runtime: {
      listSupportedBackends: async () => [{ name: 'cpu', bundled: true }],
      InferenceSession: {
        create: async () => {
          throw new Error('provider rejected model')
        },
      },
    },
  })
  await assert.rejects(
    detector.detect({
      bytes: Buffer.from('not-a-png'),
      frameId: 'frame-001',
      sourceId: 'source-001',
      receivedAt: frames[0].receivedAt,
    }),
    { code: 'SEMANTIC_MODEL_LOAD_FAILED' },
  )
})

test('low-confidence model candidates are filtered before semantic output', () => {
  const data = new Float32Array(8400 * 85)
  data[4] = 1
  data[5] = 0.2
  const lowOnly = decodeSemanticOutput({ data }, 320, 240, 2, 0.35, 0.5)
  assert.equal(lowOnly.length, 0)
  data[85 + 4] = 1
  data[85 + 5] = 0.9
  const mixed = decodeSemanticOutput({ data }, 320, 240, 2, 0.35, 0.5)
  assert.equal(mixed.length, 1)
  assert.ok(mixed[0].score >= 0.35)
})

test('tracking loss resets identity and records explicit recovery state', async () => {
  let index = 0
  const detector = {
    model: SEMANTIC_MODEL,
    detect: async ({ frameId, sourceId, receivedAt }) => ({
      model: detector.model,
      runtime: 'cpu',
      providerAttempt: 'cpu',
      inferenceMs: 1,
      detections: [
        {
          id: `d-${frameId}`,
          frameId,
          sourceId,
          category: 'person',
          bbox: { x: 0.2, y: 0.2, width: 0.2, height: 0.4 },
          uncertainty: { status: 'measured', confidence: 0.9, reasons: [] },
          model: detector.model,
          provenance: { sourceId, frameId, receivedAt },
        },
      ],
      index: index++,
    }),
  }
  const result = await runSemanticPipeline({
    frames: [
      { id: 'f1', receivedAt: '2026-10-06T00:00:00.000Z', bytes: Buffer.from('1') },
      { id: 'f2', receivedAt: '2026-10-06T00:00:01.000Z', bytes: Buffer.from('2') },
      { id: 'f3', receivedAt: '2026-10-06T00:00:05.000Z', bytes: Buffer.from('3') },
    ],
    sourceId: 'source-001',
    detector,
    polygon: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
    ],
  })
  assert.equal(result.metrics.trackLosses, 1)
  assert.equal(result.metrics.trackRecoveries, 0)
  assert.equal(result.tracks.length, 2)
  assert.ok(result.limitations.some((item) => item.includes('continuity gaps')))
})
