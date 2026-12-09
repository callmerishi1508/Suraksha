import test from 'node:test'
import assert from 'node:assert/strict'
import {
  evaluateConfidenceCalibration,
  evaluateSemanticDetections,
  evaluateTracking,
  makeBenchmarkReport,
  normalizeEvaluationDataset,
  repeatabilityDigest,
} from '../server/evaluation.mjs'
import { SEMANTIC_MODEL } from '../server/semantic-detector.mjs'
import { makePromotionRecord, transitionModelState } from '../server/model-lifecycle.mjs'

const BOX = { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }
const DATASET = normalizeEvaluationDataset({
  id: 'evaluation-fixture',
  version: '1.0.0',
  title: 'Evaluation fixture',
  kind: 'synthetic_control',
  license: 'internal',
  provenance: 'test fixture',
  frameCount: 2,
  videoCount: 1,
  scenarios: [{ id: 'clear_indoor', status: 'fixture_only' }],
  classes: ['person', 'vehicle'],
})
const CONFIG = {
  id: 'evaluation-fixture-config',
  version: '1.0.0',
  iouThreshold: 0.5,
  trackingIouThreshold: 0.5,
  expectedClasses: ['person', 'vehicle'],
  canonicalMappings: { vehicle: 'car, bus, truck' },
}

test('evaluation harness reports overall, per-class, AP and confidence metrics', () => {
  const groundTruth = [
    { frameId: 'f1', trackId: 'P-001', category: 'person', bbox: BOX },
    { frameId: 'f1', trackId: 'V-001', category: 'vehicle', bbox: { ...BOX, x: 0.6 } },
  ]
  const predictions = [
    { frameId: 'f1', trackId: 'P-001', category: 'person', score: 0.9, bbox: BOX },
    { frameId: 'f1', trackId: 'V-001', category: 'vehicle', score: 0.7, bbox: { ...BOX, x: 0.6 } },
  ]
  const result = evaluateSemanticDetections({ predictions, groundTruth, config: CONFIG })
  assert.equal(result.overall.precision, 1)
  assert.equal(result.overall.recall, 1)
  assert.equal(result.overall.map, 1)
  assert.equal(result.perClass.person.truePositives, 1)
  assert.equal(result.perClass.vehicle.truePositives, 1)
  assert.equal(result.canonicalMappings.vehicle, 'car, bus, truck')
  const calibration = evaluateConfidenceCalibration({ predictions, groundTruth, config: CONFIG })
  assert.equal(
    calibration.bins.reduce((sum, bin) => sum + bin.count, 0),
    2,
  )
  assert.ok(calibration.expectedCalibrationError >= 0)
})

test('tracking harness reports IDF1, MOTA, MOTP, switches, loss and fragmentation', () => {
  const groundTruth = [
    { frameId: 'f1', trackId: 'P-001', category: 'person', bbox: BOX },
    { frameId: 'f2', trackId: 'P-001', category: 'person', bbox: { ...BOX, x: 0.2 } },
  ]
  const predictions = [
    { frameId: 'f1', trackId: 'P-001', category: 'person', bbox: BOX },
    { frameId: 'f2', trackId: 'P-002', category: 'person', bbox: { ...BOX, x: 0.2 } },
  ]
  const result = evaluateTracking({ predictions, groundTruth, config: CONFIG })
  assert.equal(result.idSwitches, 1)
  assert.equal(result.fragmentations, 0)
  assert.equal(result.evaluatedFrames, 2)
  assert.equal(result.groundTruthObjects, 2)
  assert.ok(result.idf1 < 1)
  assert.ok(result.hota > 0 && result.hota < 1)
  assert.ok(result.hotaAtConfiguredThreshold > 0)
  assert.ok(result.motp > 0)
})

test('tracking metrics known-answer fixtures preserve perfect identity and separate classes', () => {
  const perfectTruth = [
    { frameId: 'f1', trackId: 'P-001', category: 'person', bbox: BOX },
    { frameId: 'f2', trackId: 'P-001', category: 'person', bbox: { ...BOX, x: 0.2 } },
  ]
  const perfect = evaluateTracking({
    predictions: perfectTruth.map((item) => ({ ...item })),
    groundTruth: perfectTruth,
    config: CONFIG,
  })
  assert.equal(perfect.metricVersion, 'tracking-metrics-v2')
  assert.ok(Math.abs(perfect.hota - 1) < 1e-12)
  assert.ok(Math.abs(perfect.hotaAtConfiguredThreshold - 1) < 1e-12)
  assert.equal(perfect.idf1, 1)
  assert.equal(perfect.mota, 1)
  assert.ok(Math.abs(perfect.motp - 1) < 1e-12)
  const classSeparated = evaluateTracking({
    predictions: [{ frameId: 'f1', trackId: 'V-001', category: 'vehicle', bbox: BOX }],
    groundTruth: [{ frameId: 'f1', trackId: 'P-001', category: 'person', bbox: BOX }],
    config: CONFIG,
  })
  assert.equal(classSeparated.idTruePositive, 0)
  assert.equal(classSeparated.mota, -1)
  assert.equal(classSeparated.motp, 0)
})

test('promotion lifecycle requires measured evaluation references for approval', () => {
  assert.equal(transitionModelState('registered', 'evaluating'), 'evaluating')
  assert.throws(() => transitionModelState('registered', 'production'), /not permitted/)
  const record = makePromotionRecord({
    model: SEMANTIC_MODEL,
    fromState: 'evaluated',
    toState: 'approved',
    approvedBy: 'local-admin',
    approvedAt: '2026-10-06T00:00:00.000Z',
    evaluationId: 'evaluation-fixture',
    datasetId: DATASET.id,
    datasetVersion: DATASET.version,
    benchmarkId: 'benchmark-fixture',
    thresholds: { person: 0.5 },
    runtime: { provider: 'cpu' },
    reason: 'Fixture-only lifecycle test.',
  })
  assert.equal(record.toState, 'approved')
  assert.throws(
    () =>
      makePromotionRecord({ model: SEMANTIC_MODEL, fromState: 'evaluated', toState: 'approved' }),
    /require approver/,
  )
})

test('benchmark report preserves model, dataset, runtime, failure and repeatability identity', () => {
  const digest = repeatabilityDigest({ fixture: true, order: ['a', 'b'] })
  const report = makeBenchmarkReport({
    model: SEMANTIC_MODEL,
    dataset: DATASET,
    configuration: CONFIG,
    runtime: { provider: 'cpu' },
    hardware: { logicalCores: 12 },
    detection: { overall: { precision: 1 } },
    tracking: { idf1: 1 },
    calibration: { expectedCalibrationError: 0 },
    latency: { averageMs: 1 },
    failureTests: [{ scenario: 'bad_frame', status: 'passed' }],
    repeatability: { status: 'repeatable_input_digest', digest, repeats: 2 },
  })
  assert.equal(report.evaluationVersion, 'suraksha-evaluation-v1')
  assert.equal(report.model.artifactSha256, SEMANTIC_MODEL.artifactSha256)
  assert.equal(report.dataset.id, DATASET.id)
  assert.equal(report.repeatability.digest, digest)
  assert.equal(report.failureTests[0].status, 'passed')
})
