import test from 'node:test'
import assert from 'node:assert/strict'
import { CameraPreview, STALE_FRAME_MS, cameraErrorMessage } from '../src/lib/camera-preview.js'

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
function makeStream() {
  const track = new EventTarget()
  Object.assign(track, {
    readyState: 'live',
    muted: false,
    stops: 0,
    stop() {
      this.stops++
      this.readyState = 'ended'
    },
  })
  return { track, getTracks: () => [track], getVideoTracks: () => [track] }
}
function fixture(options = {}) {
  let time = 0,
    nextId = 1
  const callbacks = new Map(),
    timers = new Map(),
    changes = []
  const stream = makeStream()
  const video = {
    srcObject: null,
    pauses: 0,
    play: async () => {},
    pause() {
      this.pauses++
    },
    requestVideoFrameCallback(callback) {
      const id = nextId++
      callbacks.set(id, callback)
      return id
    },
    cancelVideoFrameCallback(id) {
      callbacks.delete(id)
    },
  }
  const calls = []
  const controller = new CameraPreview({
    video,
    getMedia: async (constraints) => {
      calls.push(constraints)
      return stream
    },
    authorize: async () => {},
    clock: () => time,
    wallClock: () => new Date(time).toISOString(),
    onChange: (state) => changes.push(state),
    setTimer: (callback) => {
      const id = nextId++
      timers.set(id, callback)
      return id
    },
    clearTimer: (id) => timers.delete(id),
    ...options,
  })
  return {
    controller,
    stream,
    video,
    callbacks,
    timers,
    changes,
    calls,
    frame(at) {
      time = at
      const [id, callback] = [...callbacks][0]
      callbacks.delete(id)
      callback(time, { width: 640, height: 480 })
    },
    tick(at) {
      time = at
      for (const callback of [...timers.values()]) callback()
    },
  }
}

test('preview is opt-in and sends no audio constraint; metrics come from delivered frames', async () => {
  const f = fixture()
  assert.equal(f.calls.length, 0)
  await f.controller.start()
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].audio, false)
  assert.equal(f.video.srcObject, f.stream)
  assert.equal(f.controller.state.phase, 'starting')
  assert.equal(f.controller.state.callbackFps, null)
  f.frame(20)
  f.tick(500)
  assert.equal(f.controller.state.phase, 'previewing')
  assert.equal(f.controller.state.deliveredFrames, 1)
  assert.equal(f.controller.state.frameAgeMs, 480)
  assert.equal(f.controller.state.width, 640)
  f.frame(950)
  f.tick(1000)
  assert.equal(f.controller.state.callbackFps, 2)
  f.controller.dispose()
})

test('stale delivery is not shown as current and can recover when frames resume', async () => {
  const f = fixture()
  await f.controller.start()
  f.frame(10)
  f.tick(STALE_FRAME_MS + 11)
  assert.equal(f.controller.state.phase, 'stale')
  assert.equal(f.controller.state.frameAgeMs, STALE_FRAME_MS + 1)
  f.frame(3000)
  f.tick(3100)
  assert.equal(f.controller.state.phase, 'previewing')
  f.stream.track.muted = true
  f.tick(3200)
  assert.equal(f.controller.state.phase, 'stale')
  f.controller.dispose()
})

test('no first frame is a visibility gap, not an empty scene', async () => {
  const f = fixture()
  await f.controller.start()
  f.tick(STALE_FRAME_MS + 1)
  assert.equal(f.controller.state.phase, 'stale')
  assert.equal(f.controller.state.frameAgeMs, null)
  assert.equal(f.controller.state.deliveredFrames, 0)
  f.controller.dispose()
})

test('stop cancels frame callbacks, timer, all tracks, and clears the displayed stream', async () => {
  const f = fixture()
  await f.controller.start()
  const lateCallback = [...f.callbacks.values()][0]
  f.controller.stop()
  assert.equal(f.stream.track.stops, 1)
  assert.equal(f.video.srcObject, null)
  assert.equal(f.callbacks.size, 0)
  assert.equal(f.timers.size, 0)
  lateCallback(100, { width: 640, height: 480 })
  assert.equal(f.callbacks.size, 0)
  assert.equal(f.controller.state.phase, 'idle')
})

test('permission resolving after cancellation or unmount never revives the camera', async () => {
  for (const dispose of [false, true]) {
    const permission = deferred()
    const f = fixture({ getMedia: () => permission.promise })
    const start = f.controller.start()
    await Promise.resolve()
    if (dispose) f.controller.dispose()
    else f.controller.stop()
    const count = f.changes.length
    permission.resolve(f.stream)
    await start
    assert.equal(f.stream.track.stops, 1)
    assert.equal(f.video.srcObject, null)
    assert.equal(f.changes.length, count)
    assert.equal(f.timers.size, 0)
  }
})

test('access must be verified before asking for the camera', async () => {
  const f = fixture({
    authorize: async () => {
      throw new Error('Access denied')
    },
  })
  await f.controller.start()
  assert.equal(f.calls.length, 0)
  assert.equal(f.controller.state.phase, 'error')
  assert.match(f.controller.state.message, /Access denied/)
})

test('permission denial stays recoverable and repeated start requests are not concurrent', async () => {
  const permission = deferred()
  let calls = 0
  const f = fixture({
    getMedia: () => {
      calls++
      return permission.promise
    },
  })
  const start = f.controller.start()
  await Promise.resolve()
  await f.controller.start()
  assert.equal(calls, 1)
  permission.reject(Object.assign(new Error(), { name: 'NotAllowedError' }))
  await start
  assert.equal(f.controller.state.phase, 'error')
  assert.match(f.controller.state.message, /denied/)
  assert.equal(f.video.srcObject, null)
})

test('disconnect and playback failure release resources instead of preserving a live state', async () => {
  const f = fixture()
  await f.controller.start()
  f.stream.track.dispatchEvent(new Event('ended'))
  assert.equal(f.controller.state.phase, 'error')
  assert.equal(f.video.srcObject, null)
  assert.equal(f.timers.size, 0)
  const g = fixture()
  g.video.play = async () => {
    throw new Error('Playback blocked')
  }
  await g.controller.start()
  assert.equal(g.controller.state.phase, 'error')
  assert.equal(g.stream.track.stops, 1)
  assert.equal(g.callbacks.size, 0)
})

test('periodic authorization failure releases an already running preview', async () => {
  let calls = 0
  const f = fixture({
    authorize: async () => {
      if (++calls > 2) throw new Error('Expired')
    },
  })
  await f.controller.start()
  f.frame(10)
  f.tick(15000)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(calls, 3)
  assert.equal(f.controller.state.phase, 'error')
  assert.equal(f.stream.track.stops, 1)
  assert.equal(f.video.srcObject, null)
})

test('access revoked while the permission prompt was open releases the acquired camera before display', async () => {
  let calls = 0
  const f = fixture({
    authorize: async () => {
      if (++calls > 1) throw new Error('Access expired during permission prompt')
    },
  })
  await f.controller.start()
  assert.equal(f.stream.track.stops, 1)
  assert.equal(f.video.srcObject, null)
  assert.equal(f.controller.state.phase, 'error')
  assert.equal(f.callbacks.size, 0)
})

test('unsupported frame callbacks are disclosed without inventing metrics', async () => {
  const f = fixture()
  delete f.video.requestVideoFrameCallback
  await f.controller.start()
  f.tick(1000)
  assert.equal(f.controller.state.callbackFps, null)
  assert.equal(f.controller.state.frameAgeMs, null)
  assert.match(f.controller.state.message, /not supported/)
  f.controller.dispose()
})

test('camera errors are actionable without implying a functioning gateway', () => {
  for (const name of ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'SecurityError']) {
    assert.match(cameraErrorMessage({ name }), /camera|Camera|browser/)
  }
})
