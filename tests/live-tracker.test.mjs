import test from 'node:test'
import assert from 'node:assert/strict'
import { LIVE_TRACKER_LIMITATIONS, LiveTracker } from '../server/live-tracker.mjs'

const at = (seconds) =>
  new Date(Date.parse('2026-10-14T00:00:00.000Z') + seconds * 1000).toISOString()
const detection = (category, x, confidence = 0.9, y = 0.4) => ({
  category,
  bbox: { x, y, width: 0.1, height: 0.2 },
  confidence,
})

function observe(tracker, second, detections, frameId = `f${second}`) {
  return tracker.observe({ detections, frameId, observedAt: at(second) })
}

test('tracks one person incrementally and returns bounded trajectory snapshots', () => {
  const tracker = new LiveTracker({ sourceId: 'source-001', idPrefix: 'cam' })
  const first = observe(tracker, 0, [detection('person', 0.1)])
  const trackId = first.detections[0].trackId

  assert.equal(trackId, 'cam-001')
  assert.equal(first.tracks[0].state, 'active')
  assert.equal(first.tracks[0].category, 'person')
  assert.equal(first.tracks[0].confidence, 0.9)
  assert.equal(first.tracks[0].trajectory[0].frameId, 'f0')
  assert.equal(first.tracks[0].trajectory[0].observedAt, at(0))
  assert.ok(Math.abs(first.tracks[0].trajectory[0].point.x - 0.15) < Number.EPSILON)
  assert.equal(first.tracks[0].trajectory[0].point.y, 0.5)

  const second = observe(tracker, 1, [detection('person', 0.13)])
  assert.equal(second.detections[0].trackId, trackId)
  assert.equal(second.tracks[0].id, trackId)
  assert.equal(second.tracks[0].trajectory.length, 2)
  assert.equal(second.tracks[0].lastObservedAt, at(1))
  assert.equal(second.metrics.assignedDetections, 1)
})

test('associates three persons independently and never crosses category boundaries', () => {
  const tracker = new LiveTracker({ sourceId: 'source-002', idPrefix: 'scene' })
  const first = observe(tracker, 0, [
    detection('person', 0.05),
    detection('person', 0.45),
    detection('person', 0.8),
    detection('backpack', 0.45, 0.7, 0.65),
  ])
  const firstIds = new Map(first.tracks.map((track) => [track.category + track.bbox.x, track.id]))

  const second = observe(tracker, 1, [
    detection('person', 0.07),
    detection('person', 0.43),
    detection('person', 0.78),
    detection('backpack', 0.47, 0.7, 0.65),
  ])

  assert.equal(second.tracks.length, 4)
  assert.equal(second.detections.filter((item) => item.trackId).length, 4)
  assert.deepEqual(
    second.tracks.filter((track) => track.category === 'person').map((track) => track.id),
    [firstIds.get('person0.05'), firstIds.get('person0.45'), firstIds.get('person0.8')],
  )
  assert.equal(
    second.tracks.find((track) => track.category === 'backpack').id,
    firstIds.get('backpack0.45'),
  )

  const categoryChange = observe(tracker, 2, [detection('vehicle', 0.43)])
  assert.notEqual(categoryChange.detections[0].trackId, firstIds.get('person0.45'))
  assert.equal(categoryChange.tracks.find((track) => track.category === 'vehicle').state, 'active')
})

test('marks short misses occluded, then expires and gives reentry a new ID', () => {
  const tracker = new LiveTracker({ sourceId: 'source-003', idPrefix: 'person', maxGapMs: 1000 })
  const first = observe(tracker, 0, [detection('person', 0.2)])
  const originalId = first.detections[0].trackId

  const missed = observe(tracker, 0.5, [])
  assert.equal(missed.tracks[0].id, originalId)
  assert.equal(missed.tracks[0].state, 'occluded')
  assert.equal(missed.tracks[0].lastObservedAt, at(0))
  assert.equal(missed.losses.length, 0)

  const recovered = observe(tracker, 0.8, [detection('person', 0.21)])
  assert.equal(recovered.detections[0].trackId, originalId)
  assert.equal(recovered.tracks[0].state, 'active')

  const exited = observe(tracker, 2, [detection('person', 0.7)])
  assert.equal(exited.losses.length, 1)
  assert.equal(exited.losses[0].trackId, originalId)
  assert.equal(exited.losses[0].reason, 'gap')
  assert.equal(exited.tracks.find((track) => track.state === 'lost').id, originalId)
  assert.notEqual(exited.detections[0].trackId, originalId)
})

test('reset invalidates continuity and keeps IDs unique across reconnects', () => {
  const tracker = new LiveTracker({ sourceId: 'source-004', idPrefix: 'feed' })
  const first = observe(tracker, 0, [detection('person', 0.2)])
  const firstId = first.detections[0].trackId

  const reset = tracker.reset('reconnect', at(1))
  assert.equal(reset.reason, 'reconnect')
  assert.equal(reset.losses[0].trackId, firstId)
  assert.equal(reset.losses[0].reason, 'reconnect')

  const afterReset = observe(tracker, 1, [detection('person', 0.2)])
  assert.equal(afterReset.losses.length, 1)
  assert.equal(afterReset.losses[0].reason, 'reconnect')
  assert.notEqual(afterReset.detections[0].trackId, firstId)
  assert.equal(afterReset.detections[0].trackId, 'feed-002')
})

test('bounds active tracks, emitted detections and trajectory history', () => {
  const tracker = new LiveTracker({
    sourceId: 'source-005',
    idPrefix: 'bounded',
    maxTracks: 2,
    maxTrajectoryPoints: 2,
  })
  const first = observe(tracker, 0, [
    detection('person', 0.05),
    detection('person', 0.4),
    detection('person', 0.75),
  ])
  assert.equal(first.detections.length, 2)
  assert.ok(first.metrics.droppedDetections >= 1)
  assert.ok(first.tracks.length <= 2)

  for (let second = 1; second <= 8; second++) observe(tracker, second, [detection('person', 0.05)])
  const bounded = observe(tracker, 9, [detection('person', 0.05)])
  assert.ok(bounded.tracks.length <= 2)
  assert.ok(bounded.metrics.memory.trackCount <= 2)
  assert.ok(bounded.tracks.every((track) => track.trajectory.length <= 2))
  assert.ok(bounded.metrics.trajectoryPoints <= 4)
})

test('does not assert identity through ambiguous ties or apparent crossings', () => {
  const tracker = new LiveTracker({ sourceId: 'source-006', idPrefix: 'cross' })
  const first = observe(tracker, 0, [detection('person', 0.15), detection('person', 0.75)])
  const oldIds = first.detections.map((item) => item.trackId)

  const tied = observe(tracker, 1, [detection('person', 0.45), detection('person', 0.45)])
  assert.deepEqual(
    tied.detections.map((item) => item.trackId),
    [null, null],
  )
  assert.ok(tied.metrics.ambiguousDetections > 0)
  assert.ok(
    tied.tracks
      .filter((track) => oldIds.includes(track.id))
      .every((track) => track.state === 'occluded'),
  )
  assert.ok(
    tied.tracks
      .filter((track) => oldIds.includes(track.id))
      .every((track) => track.quality.status === 'ambiguous'),
  )

  const separated = observe(tracker, 2, [detection('person', 0.75), detection('person', 0.15)])
  assert.ok(separated.detections.every((item) => !oldIds.includes(item.trackId)))
})

test('invalidates continuity explicitly for out-of-order timestamps', () => {
  const tracker = new LiveTracker({ sourceId: 'source-007', idPrefix: 'ordered' })
  const first = observe(tracker, 10, [detection('person', 0.2)], 'newer')
  const result = tracker.observe({
    detections: [detection('person', 0.21)],
    frameId: 'older',
    observedAt: '2026-10-14T00:00:09.000Z',
  })

  assert.equal(result.metrics.outOfOrder, true)
  assert.equal(result.metrics.timestampOrder, 'out_of_order_reset')
  assert.equal(result.losses[0].reason, 'out_of_order_timestamp')
  assert.notEqual(result.detections[0].trackId, first.detections[0].trackId)
})

test('exports limitations for integrations to surface without adding a service or model', () => {
  assert.ok(LIVE_TRACKER_LIMITATIONS.some((item) => /re-identification/i.test(item)))
  assert.ok(LIVE_TRACKER_LIMITATIONS.some((item) => /crossing/i.test(item)))
})
