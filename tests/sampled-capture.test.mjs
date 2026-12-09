import test from 'node:test'
import assert from 'node:assert/strict'
import { SampledCapture } from '../src/lib/sampled-capture.js'

const limits = { maxFrames: 3, maxFrameBytes: 524288, minIntervalMs: 800, durationMs: 30000 }
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
function fixture(overrides = {}) {
  let capture = { id: 'test-capture', state: 'open', frameCount: 0, totalBytes: 0 }
  let timerId = 0
  const timers = new Map(),
    sent = [],
    stops = [],
    states = []
  const preview = { phase: 'previewing', frameAgeMs: 20, deliveredFrames: 1 }
  const controller = new SampledCapture({
    startRemote: async () => ({ capture, limits }),
    sendFrame: async (id, sequence, snapshot) => {
      sent.push({ id, sequence, snapshot })
      capture = { ...capture, frameCount: sequence, totalBytes: sequence * 100 }
      return { capture, frame: { sequence } }
    },
    stopRemote: async (id) => {
      stops.push(id)
      capture = { ...capture, state: 'closed' }
      return { capture }
    },
    sample: async () => ({
      blob: new Blob(['synthetic']),
      clientCapturedAt: '2026-10-02T00:00:00.000Z',
    }),
    getPreview: () => preview,
    onChange: (state) => states.push(state),
    setTimer: (fn, delay) => {
      const id = ++timerId
      timers.set(id, { fn, delay })
      return id
    },
    clearTimer: (id) => timers.delete(id),
    ...overrides,
  })
  return {
    controller,
    timers,
    sent,
    stops,
    states,
    preview,
    async tick(delay = 1000) {
      const [id, timer] = [...timers].find(([, timer]) => timer.delay === delay)
      timers.delete(id)
      timer.fn()
      await flush()
    },
  }
}

test('capture only starts explicitly and sends sequential samples without queueing repeated frames', async () => {
  const f = fixture()
  assert.equal(f.sent.length, 0)
  await f.controller.start()
  await flush()
  assert.equal(f.sent.length, 1)
  await f.tick()
  assert.equal(f.sent.length, 1)
  f.preview.deliveredFrames = 2
  await f.tick()
  assert.equal(f.sent[1].sequence, 2)
  f.controller.stop()
  await flush()
  assert.equal(f.controller.state.phase, 'closed')
  assert.equal(f.stops.length, 1)
  assert.equal(f.timers.size, 0)
})

test('late registration after cancellation is closed without ever sampling', async () => {
  const pending = deferred()
  const f = fixture({ startRemote: () => pending.promise })
  const start = f.controller.start()
  f.controller.stop()
  pending.resolve({ capture: { id: 'late', state: 'open' }, limits })
  await start
  await flush()
  assert.equal(f.sent.length, 0)
  assert.deepEqual(f.stops, ['late'])
  assert.equal(f.timers.size, 0)
})

test('unmount during pending encoding drops the sample and closes the server capture', async () => {
  const pending = deferred()
  const f = fixture({ sample: () => pending.promise })
  await f.controller.start()
  f.controller.dispose()
  const count = f.states.length
  pending.resolve({ blob: new Blob(['late']), clientCapturedAt: new Date().toISOString() })
  await flush()
  assert.equal(f.sent.length, 0)
  assert.equal(f.states.length, count)
  assert.equal(f.stops.length, 1)
})

test('stop waits for the one in-flight upload before closing and never schedules another', async () => {
  const pending = deferred()
  const f = fixture({ sendFrame: () => pending.promise })
  await f.controller.start()
  await flush()
  f.controller.stop()
  assert.equal(f.stops.length, 0)
  pending.resolve({
    frame: { sequence: 1 },
    capture: { id: 'test-capture', state: 'open', frameCount: 1 },
  })
  await flush()
  assert.equal(f.stops.length, 1)
  assert.equal(f.timers.size, 0)
})

test('frame quota and duration deadline both close bounded captures', async () => {
  const f = fixture()
  await f.controller.start()
  await flush()
  f.preview.deliveredFrames++
  await f.tick()
  f.preview.deliveredFrames++
  await f.tick()
  assert.equal(f.sent.length, 3)
  assert.equal(f.stops.length, 1)
  const g = fixture()
  await g.controller.start()
  await flush()
  await g.tick(30000)
  assert.equal(g.stops.length, 1)
  assert.equal(g.timers.size, 0)
})

test('stale or unmeasurable preview stops saving instead of sampling frozen imagery', async () => {
  for (const age of [null, 3000]) {
    const f = fixture()
    f.preview.frameAgeMs = age
    await f.controller.start()
    await flush()
    assert.equal(f.sent.length, 0)
    assert.equal(f.stops.length, 1)
  }
})

test('upload failure is visible, not retried, and releases capture timers', async () => {
  const f = fixture({
    sendFrame: async () => {
      throw new Error('Storage limit reached')
    },
  })
  await f.controller.start()
  await flush()
  assert.equal(f.controller.state.phase, 'error')
  assert.match(f.controller.state.message, /Storage limit/)
  assert.equal(f.stops.length, 1)
  assert.equal(f.timers.size, 0)
})

test('a failed close is reported honestly and cannot keep sampling', async () => {
  const f = fixture({
    stopRemote: async () => {
      throw new Error('Service unavailable')
    },
  })
  await f.controller.start()
  await flush()
  f.controller.stop()
  await flush()
  assert.equal(f.controller.state.phase, 'error')
  assert.match(f.controller.state.message, /server deadline/)
  assert.equal(f.timers.size, 0)
})

test('rapid repeated clicks cannot create concurrent capture sessions', async () => {
  const pending = deferred()
  let calls = 0
  const f = fixture({
    startRemote: () => {
      calls++
      return pending.promise
    },
  })
  const start = f.controller.start()
  await f.controller.start()
  assert.equal(calls, 1)
  f.controller.dispose()
  pending.resolve({ capture: { id: 'late', state: 'open' }, limits })
  await start
  await flush()
  assert.equal(f.stops.length, 1)
})
