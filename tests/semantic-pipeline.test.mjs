import test from 'node:test'
import assert from 'node:assert/strict'
import { makeDetection, makeUncertainty } from '../server/intelligence-contracts.mjs'
import { runSemanticPipeline, SEMANTIC_PIPELINE_VERSION } from '../server/semantic-pipeline.mjs'

const MODEL = {
  providerId: 'test-provider',
  modelId: 'test-semantic-detector',
  version: '1.0.0',
  artifactSha256: 'b'.repeat(64),
  status: 'validated',
  runtime: 'cpu',
  capabilities: ['detection'],
  input: { media: 'png-frame', colorSpace: 'rgb' },
  outputSchemaVersion: 'v1',
  license: {
    name: 'Test license',
    source: 'https://example.test/license',
    reviewStatus: 'reviewed',
    evidenceRef: 'test-license-review',
  },
  failureModes: ['Synthetic detector for a bounded pipeline test.'],
}

function fakeDetector() {
  return {
    model: MODEL,
    session: {},
    async detect({ frameId, sourceId, receivedAt }) {
      const positions = { f1: 0.1, f2: 0.5, f3: 0.55 }
      return {
        model: MODEL,
        runtime: 'cpu',
        providerAttempt: 'cpu',
        inferenceMs: 1.5,
        detections: [
          makeDetection({
            id: `det-${frameId}`,
            frameId,
            sourceId,
            category: 'person',
            bbox: { x: positions[frameId], y: 0.4, width: 0.1, height: 0.2 },
            model: MODEL,
            uncertainty: makeUncertainty({ status: 'measured', confidence: 0.9 }),
            receivedAt,
          }),
        ],
      }
    },
  }
}

test('semantic pipeline persists a track, polygon entry, dwell and temporal no-match WHY chain', async () => {
  const result = await runSemanticPipeline({
    sourceId: 'source-001',
    detector: fakeDetector(),
    polygon: [
      { x: 0.4, y: 0.2 },
      { x: 0.8, y: 0.2 },
      { x: 0.8, y: 0.8 },
      { x: 0.4, y: 0.8 },
    ],
    dwellMs: 1000,
    frames: [
      { id: 'f1', receivedAt: '2026-10-06T00:00:00.000Z', bytes: Buffer.from('1') },
      { id: 'f2', receivedAt: '2026-10-06T00:00:01.000Z', bytes: Buffer.from('2') },
      { id: 'f3', receivedAt: '2026-10-06T00:00:02.000Z', bytes: Buffer.from('3') },
    ],
  })
  assert.equal(result.version, SEMANTIC_PIPELINE_VERSION)
  assert.equal(result.detections.length, 3)
  assert.equal(result.tracks.length, 1)
  assert.equal(result.tracks[0].id, 'P-001')
  assert.equal(result.tracks[0].trajectory.length, 3)
  assert.equal(result.situations.length, 1)
  assert.equal(result.situations[0].why.humanDecision, 'pending')
  assert.equal(result.situations[0].risk.level, 'review_required')
  assert.ok(result.situations[0].relatedEvents.some((event) => event.kind === 'zone_entry'))
  assert.ok(result.situations[0].relatedEvents.some((event) => event.kind === 'zone_dwell'))
  assert.ok(result.situations[0].relatedEvents.some((event) => event.kind === 'access_no_match'))
  assert.equal(result.metrics.frames, 3)
  assert.ok(result.limitations.length)
})

test('semantic pipeline isolates multiple entities, records conservative object association and suppresses authorized entry', async () => {
  let frameIndex = 0
  const multiDetector = {
    model: MODEL,
    session: {},
    async detect({ frameId, sourceId, receivedAt }) {
      const firstPersonX = [0.1, 0.1, 0.4][frameIndex]
      const objects = [
        ['person', 'p1', firstPersonX, 0.4, 0.1, 0.2],
        ['person', 'p2', 0.7, 0.4, 0.1, 0.2],
        ['person', 'p3', 0.85, 0.4, 0.1, 0.2],
        ['backpack', 'bag1', firstPersonX + 0.03, 0.54, 0.08, 0.1],
      ]
      frameIndex++
      return {
        model: MODEL,
        runtime: 'cpu',
        providerAttempt: 'cpu',
        inferenceMs: 2,
        detections: objects.map(([category, id, x, y, width, height]) =>
          makeDetection({
            id: `det-${frameId}-${id}`,
            frameId,
            sourceId,
            category,
            bbox: { x, y, width, height },
            model: MODEL,
            uncertainty: makeUncertainty({ status: 'measured', confidence: 0.8 }),
            receivedAt,
          }),
        ),
      }
    },
  }
  const result = await runSemanticPipeline({
    sourceId: 'source-002',
    detector: multiDetector,
    polygon: [
      { x: 0.4, y: 0.2 },
      { x: 0.8, y: 0.2 },
      { x: 0.8, y: 0.8 },
      { x: 0.4, y: 0.8 },
    ],
    dwellMs: 1000,
    accessToleranceMs: 1000,
    accessEvents: [{ id: 'access-p2', occurredAt: '2026-10-06T00:00:00.000Z', authorized: true }],
    frames: [
      { id: 'f1', receivedAt: '2026-10-06T00:00:00.000Z', bytes: Buffer.from('1') },
      { id: 'f2', receivedAt: '2026-10-06T00:00:01.000Z', bytes: Buffer.from('2') },
      { id: 'f3', receivedAt: '2026-10-06T00:00:02.000Z', bytes: Buffer.from('3') },
    ],
  })
  assert.equal(result.tracks.length, 4)
  assert.deepEqual(
    result.tracks.map((track) => track.id),
    ['P-001', 'P-002', 'P-003', 'P-004'],
  )
  assert.equal(result.situations.length, 2)
  assert.deepEqual(
    result.situations.map((situation) => situation.trackId),
    ['P-001', 'P-004'],
  )
  assert.equal(result.suppressed.length, 1)
  assert.equal(result.suppressed[0].trackId, 'P-002')
  assert.match(result.suppressed[0].explanation, /suppressed/i)
  assert.ok(
    result.objectAssociations.some(
      (association) =>
        association.subjectTrackId === 'P-001' && association.objectTrackId === 'P-004',
    ),
  )
  assert.ok(
    result.objectAssociations.every(
      (association) => association.relation === 'spatially_associated',
    ),
  )
})
