import test from 'node:test'
import assert from 'node:assert/strict'
import {
  evaluateDetections,
  intelligenceReadiness,
  intersectionOverUnion,
  makeBoundingBox,
  makeDetection,
  makeEvaluationReceipt,
  makeUncertainty,
  normalizeModelDescriptor,
} from '../server/intelligence-contracts.mjs'
import { SIMULATOR_MODEL, simulateScene } from '../server/intelligence-simulator.mjs'

const MODEL = {
  providerId: 'test-provider',
  modelId: 'test-detector',
  version: '1.0.0',
  artifactSha256: 'a'.repeat(64),
  status: 'validated',
  runtime: 'cpu',
  capabilities: ['detection'],
  input: { media: 'frame', colorSpace: 'rgb' },
  outputSchemaVersion: 'v1',
  license: {
    name: 'Test license',
    source: 'https://example.test/license',
    reviewStatus: 'reviewed',
    evidenceRef: 'review-001',
  },
  failureModes: ['Synthetic test only.'],
}

test('model descriptors preserve runtime, license and uncertainty boundaries', () => {
  const descriptor = normalizeModelDescriptor(MODEL)
  assert.equal(descriptor.contractVersion, 'suraksha-intelligence-contract-v1')
  assert.equal(descriptor.license.reviewStatus, 'reviewed')
  assert.throws(() => normalizeModelDescriptor({ ...MODEL, artifactSha256: 'not-a-hash' }))
  assert.doesNotThrow(() =>
    normalizeModelDescriptor({ ...MODEL, license: { ...MODEL.license, reviewStatus: 'cleared' } }),
  )
  assert.throws(() =>
    normalizeModelDescriptor({ ...MODEL, license: { ...MODEL.license, reviewStatus: 'bogus' } }),
  )
  assert.throws(() => makeUncertainty({ status: 'unmeasured' }))
  assert.deepEqual(makeUncertainty({ status: 'measured', confidence: 0.75 }), {
    status: 'measured',
    confidence: 0.75,
    reasons: [],
  })
})

test('bounding boxes and detections retain inference provenance without becoming facts', () => {
  const bbox = makeBoundingBox({ x: 0.1, y: 0.2, width: 0.3, height: 0.4 })
  assert.deepEqual(bbox, { x: 0.1, y: 0.2, width: 0.3, height: 0.4 })
  const detection = makeDetection({
    id: 'det-001',
    frameId: 'frame-001',
    sourceId: 'source-001',
    category: 'person',
    bbox,
    trackId: 'track-001',
    model: MODEL,
    uncertainty: makeUncertainty({ status: 'measured', confidence: 0.82 }),
    receivedAt: '2026-10-06T00:00:00.000Z',
  })
  assert.equal(detection.layer, 'inference')
  assert.equal(detection.provenance.frameId, 'frame-001')
  assert.equal(detection.uncertainty.confidence, 0.82)
  assert.throws(() => makeBoundingBox({ x: 0.8, y: 0, width: 0.3, height: 0.2 }))
})

test('deterministic simulator emits explicitly simulated tracks and spatial events', () => {
  const result = simulateScene({
    sourceId: 'sim-source',
    zone: { x: 0.4, y: 0, width: 0.4, height: 1 },
    frames: [
      {
        frameId: 'frame-001',
        receivedAt: '2026-10-06T00:00:00.000Z',
        objects: [
          {
            trackId: 'track-a',
            category: 'person',
            bbox: { x: 0.05, y: 0.4, width: 0.1, height: 0.2 },
          },
        ],
      },
      {
        frameId: 'frame-002',
        receivedAt: '2026-10-06T00:00:01.000Z',
        objects: [
          {
            trackId: 'track-a',
            category: 'person',
            bbox: { x: 0.5, y: 0.4, width: 0.1, height: 0.2 },
          },
        ],
      },
    ],
  })
  assert.equal(result.simulated, true)
  assert.equal(result.simulator.modelId, SIMULATOR_MODEL.modelId)
  assert.equal(result.detections.length, 2)
  assert.equal(result.tracks.length, 1)
  assert.deepEqual(
    result.events.map((event) => event.kind),
    ['zone_entry'],
  )
  assert.equal(result.events[0].uncertainty.status, 'simulated')
  assert.ok(result.limitations.length)
})

test('detection evaluation produces bounded precision, recall and IoU metrics', () => {
  assert.equal(
    intersectionOverUnion(
      { x: 0, y: 0, width: 0.5, height: 0.5 },
      { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
    ),
    1 / 7,
  )
  const metrics = evaluateDetections({
    predictions: [
      { frameId: 'f1', category: 'person', bbox: { x: 0, y: 0, width: 0.5, height: 0.5 } },
      { frameId: 'f1', category: 'vehicle', bbox: { x: 0.7, y: 0, width: 0.2, height: 0.2 } },
    ],
    groundTruth: [
      { frameId: 'f1', category: 'person', bbox: { x: 0, y: 0, width: 0.5, height: 0.5 } },
      { frameId: 'f2', category: 'person', bbox: { x: 0, y: 0, width: 0.2, height: 0.2 } },
    ],
  })
  assert.deepEqual(
    {
      truePositives: metrics.truePositives,
      falsePositives: metrics.falsePositives,
      falseNegatives: metrics.falseNegatives,
      precision: metrics.precision,
      recall: metrics.recall,
    },
    { truePositives: 1, falsePositives: 1, falseNegatives: 1, precision: 0.5, recall: 0.5 },
  )
})

test('evaluation receipt records dataset, model and operating limitations', () => {
  const receipt = makeEvaluationReceipt({
    model: MODEL,
    dataset: { id: 'authorized-set', version: '2026-10-06', frameCount: 12 },
    metrics: { precision: 0.9, recall: 0.8 },
    operatingConditions: ['synthetic control room', 'CPU only'],
    limitations: ['Does not establish pilot usefulness.'],
    generatedAt: '2026-10-06T00:00:00.000Z',
  })
  assert.equal(receipt.type, 'evaluation_receipt')
  assert.equal(receipt.dataset.frameCount, 12)
  assert.equal(receipt.model.license.reviewStatus, 'reviewed')
  assert.ok(receipt.limitations.includes('Does not establish pilot usefulness.'))
})

test('readiness distinguishes available contracts and simulator from an absent semantic model', () => {
  const readiness = intelligenceReadiness()
  assert.equal(readiness.status, 'foundation_ready')
  assert.equal(readiness.semanticModel.status, 'not_configured')
  assert.equal(readiness.simulator.status, 'available')
  assert.equal(readiness.evaluation.status, 'available')
})
