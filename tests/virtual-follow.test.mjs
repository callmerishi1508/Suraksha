import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clampCrop,
  createFollowState,
  cropForBox,
  manuallyAdjust,
  resetFollow,
  selectTarget,
  setFollowPaused,
  smoothCrop,
  stepFollow,
} from '../src/lib/virtual-follow.js'

const person = (id, bbox, observedAt = '2026-10-14T00:00:00.000Z') => ({
  id,
  category: 'person',
  bbox,
  observedAt,
})

test('crop clamping keeps a minimum crop inside the normalized frame', () => {
  const crop = cropForBox({ x: 0.94, y: 0.91, width: 0.06, height: 0.09 }, { minCrop: 0.3 })
  assert.equal(crop.x, 0.7)
  assert.equal(crop.y, 0.7)
  assert.equal(crop.width, 0.3)
  assert.equal(crop.height, 0.3)
  assert.deepEqual(clampCrop({ x: -2, y: 3, width: 0.01, height: 0.01 }, 0.4), {
    x: 0,
    y: 0.6,
    width: 0.4,
    height: 0.4,
  })
})

test('smoothing moves toward a target without jumping past it', () => {
  const current = { x: 0, y: 0, width: 1, height: 1 }
  const target = { x: 0.5, y: 0.4, width: 0.25, height: 0.25 }
  const next = smoothCrop(current, target, 0.2)
  assert.deepEqual(next, { x: 0.1, y: 0.08000000000000002, width: 0.85, height: 0.85 })
  assert.ok(next.x > current.x && next.x < target.x)
  assert.ok(next.width > target.width && next.width < current.width)
})

test('follow smoothing is time-based rather than dependent on polling frequency', () => {
  let state = selectTarget(createFollowState({ smoothingMs: 400 }), 'person-1')
  state = stepFollow(state, {
    now: 1000,
    tracks: [person('person-1', { x: 0.1, y: 0.2, width: 0.2, height: 0.4 })],
  })
  const afterShortInterval = stepFollow(state, {
    now: 1050,
    tracks: [person('person-1', { x: 0.7, y: 0.2, width: 0.2, height: 0.4 })],
  })
  const afterLongInterval = stepFollow(state, {
    now: 1400,
    tracks: [person('person-1', { x: 0.7, y: 0.2, width: 0.2, height: 0.4 })],
  })
  assert.ok(afterShortInterval.crop.x < afterLongInterval.crop.x)
  assert.ok(afterLongInterval.crop.x < cropForBox({ x: 0.7, y: 0.2, width: 0.2, height: 0.4 }).x)
})

test('follow remains on the explicitly selected person and never auto-switches', () => {
  let state = selectTarget(createFollowState(), 'person-1')
  state = stepFollow(state, {
    now: 1000,
    tracks: [person('person-1', { x: 0.1, y: 0.2, width: 0.2, height: 0.4 })],
  })
  const trackedCrop = state.crop
  state = stepFollow(state, {
    now: 1100,
    tracks: [person('person-2', { x: 0.7, y: 0.1, width: 0.2, height: 0.5 })],
  })
  assert.equal(state.selectedTrackId, 'person-1')
  assert.equal(state.status, 'occluded')
  assert.deepEqual(state.crop, trackedCrop)
  state = selectTarget(state, 'person-2')
  assert.equal(state.selectedTrackId, 'person-2')
})

test('occluded or lost selected tracks are not fresh visible observations', () => {
  let state = selectTarget(createFollowState({ occlusionGraceMs: 500 }), 'person-1')
  state = stepFollow(state, {
    now: 1000,
    tracks: [person('person-1', { x: 0.1, y: 0.2, width: 0.2, height: 0.4 })],
  })
  const trackedCrop = state.crop
  const lastObservedAt = state.lastObservedAt

  state = stepFollow(state, {
    now: 1100,
    tracks: [
      {
        ...person('person-1', { x: 0.7, y: 0.2, width: 0.2, height: 0.4 }),
        state: 'occluded',
      },
    ],
  })
  assert.equal(state.status, 'occluded')
  assert.deepEqual(state.crop, trackedCrop)
  assert.equal(state.lastObservedAt, lastObservedAt)

  state = stepFollow(state, {
    now: 1200,
    tracks: [{ ...person('person-1', { x: 0.8, y: 0.2, width: 0.2, height: 0.4 }), state: 'lost' }],
  })
  assert.equal(state.status, 'occluded')
  assert.deepEqual(state.crop, trackedCrop)
  assert.equal(state.lastObservedAt, lastObservedAt)

  state = stepFollow(state, { now: 1601, tracks: [] })
  assert.equal(state.status, 'lost')
  assert.equal(state.paused, true)
  assert.deepEqual(state.crop, trackedCrop)
})

test('occlusion pauses briefly, then becomes permanently lost until reset', () => {
  let state = selectTarget(createFollowState({ occlusionGraceMs: 500 }), 'person-1')
  state = stepFollow(state, {
    now: 1000,
    tracks: [person('person-1', { x: 0.25, y: 0.2, width: 0.2, height: 0.4 })],
  })
  state = stepFollow(state, { now: 1200, tracks: [] })
  assert.equal(state.status, 'occluded')
  assert.equal(state.paused, false)
  state = stepFollow(state, { now: 1801, tracks: [] })
  assert.equal(state.status, 'lost')
  assert.equal(state.paused, true)
  const lostCrop = state.crop
  state = stepFollow(state, {
    now: 1700,
    tracks: [person('person-1', { x: 0.7, y: 0.2, width: 0.2, height: 0.4 })],
  })
  assert.equal(state.status, 'lost')
  assert.deepEqual(state.crop, lostCrop)
  state = resetFollow(state)
  assert.equal(state.status, 'paused')
  assert.equal(state.paused, true)
  assert.deepEqual(state.crop, { x: 0, y: 0, width: 1, height: 1 })
  state = stepFollow(state, {
    now: 1800,
    tracks: [person('person-1', { x: 0.7, y: 0.2, width: 0.2, height: 0.4 })],
  })
  assert.equal(state.status, 'paused')
  assert.deepEqual(state.crop, { x: 0, y: 0, width: 1, height: 1 })
  state = setFollowPaused(state, false)
  state = stepFollow(state, {
    now: 1800,
    tracks: [person('person-1', { x: 0.7, y: 0.2, width: 0.2, height: 0.4 })],
  })
  assert.equal(state.status, 'tracking')
})

test('manual pan and zoom override follow until an explicit full-frame reset', () => {
  let state = selectTarget(createFollowState(), 'person-1')
  state = manuallyAdjust(state, { panX: 0.1, panY: -0.1, zoom: 2 })
  assert.equal(state.status, 'manual')
  assert.equal(state.manualOverride, true)
  const manualCrop = state.crop
  state = stepFollow(state, {
    now: 1000,
    tracks: [person('person-1', { x: 0.05, y: 0.05, width: 0.2, height: 0.4 })],
  })
  assert.deepEqual(state.crop, manualCrop)
  state = setFollowPaused(state, true)
  assert.equal(state.status, 'paused')
  state = resetFollow(state)
  assert.deepEqual(state.crop, { x: 0, y: 0, width: 1, height: 1 })
  assert.equal(state.selectedTrackId, 'person-1')
  assert.equal(state.manualOverride, false)
})
