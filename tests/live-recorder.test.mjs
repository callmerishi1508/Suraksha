import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { LiveRecorder, LiveRecorderError, recorderArguments } from '../server/live-recorder.mjs'
import { createRtspFixture, rtspToolsAvailable } from './helpers/rtsp-fixture.mjs'

const REAL_RTSP_AVAILABLE = await rtspToolsAvailable()
const ENDPOINT = 'rtsp://operator:secret@127.0.0.1:8554/private-camera'
const EXECUTABLE = '/approved/ffmpeg'

class FakeChild extends EventEmitter {
  constructor({ closeOnKill = true, exitCode = 0 } = {}) {
    super()
    this.closeOnKill = closeOnKill
    this.exitCode = exitCode
    this.killCalls = []
    this.closed = false
  }

  spawn() {
    queueMicrotask(() => this.emit('spawn'))
  }

  close(code = this.exitCode, signal = null) {
    if (this.closed) return
    this.closed = true
    this.emit('close', code, signal)
  }

  kill(signal) {
    this.killCalls.push(signal)
    if (this.closeOnKill) queueMicrotask(() => this.close(this.exitCode, signal))
    return true
  }
}

function fakeProcess(options = {}) {
  const child = new FakeChild(options)
  const calls = []
  return {
    child,
    calls,
    spawnProcess(executable, args, spawnOptions) {
      calls.push({ executable, args, spawnOptions })
      child.spawn()
      return child
    },
  }
}

async function temporaryDirectory(t, name = 'suraksha-live-recorder-test-') {
  const directory = await mkdtemp(join(tmpdir(), name))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

async function waitFor(check, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await pause(10)
  }
  assert.fail('Timed out waiting for recorder state.')
}

function outputFile(recorder, index) {
  return recorder.outputPattern.replace('%06d', String(index).padStart(6, '0'))
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

test('recorder arguments copy only the RTSP video stream into bounded Matroska segments', () => {
  const args = recorderArguments({
    endpoint: ENDPOINT,
    outputPattern: '/owned/evidence/suraksha-live-random-%06d.mkv',
    segmentSeconds: 10,
    maxBytes: 134217728,
    maxDurationMs: 1800000,
  })
  assert.deepEqual(
    {
      transport: args[args.indexOf('-rtsp_transport') + 1],
      map: args[args.indexOf('-map') + 1],
      videoCodec: args[args.indexOf('-c:v') + 1],
      format: args[args.indexOf('-f') + 1],
      segmentFormat: args[args.indexOf('-segment_format') + 1],
      maxBytes: args[args.indexOf('-fs') + 1],
      maxSeconds: args[args.indexOf('-t') + 1],
    },
    {
      transport: 'tcp',
      map: '0:v:0',
      videoCodec: 'copy',
      format: 'segment',
      segmentFormat: 'matroska',
      maxBytes: '134217728',
      maxSeconds: '1800',
    },
  )
  assert.equal(args[args.indexOf('-allowed_media_types') + 1], 'video')
  assert.ok(args.includes('-an'))
  assert.ok(args.includes('-sn'))
  assert.ok(args.includes('-dn'))
  assert.ok(!args.includes('-vf'))
  assert.ok(!args.includes('-filter_complex'))
  assert.ok(!args.includes('scale'))
  assert.ok(!args.includes('mjpeg'))
  assert.ok(!args.includes('image2pipe'))
  assert.equal(args.at(-1), '/owned/evidence/suraksha-live-random-%06d.mkv')
})

test('start and stop index verified source-video segments without returning endpoint credentials', async (t) => {
  const directory = await temporaryDirectory(t)
  const process = fakeProcess()
  const recorder = new LiveRecorder({
    executable: EXECUTABLE,
    endpoint: ENDPOINT,
    directory,
    segmentSeconds: 1,
    maxBytes: 1000,
    maxDurationMs: 2000,
    spawnProcess: process.spawnProcess,
  })
  const segments = [],
    failures = []
  recorder.on('segment', (segment) => segments.push(segment))
  recorder.on('failure', (code) => failures.push(code))

  assert.deepEqual((await recorder.start()).state, 'recording')
  const first = Buffer.from('unmodified-packet-segment-zero')
  const second = Buffer.from('unmodified-packet-segment-one')
  await writeFile(outputFile(recorder, 0), first)
  await writeFile(outputFile(recorder, 1), second)
  await waitFor(() => segments.length >= 1)

  const stopped = await recorder.stop()
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.reason, 'operator_stop')
  assert.equal(stopped.segments, 2)
  assert.equal(stopped.bytes, first.length + second.length)
  assert.deepEqual(failures, [])
  assert.deepEqual(
    segments.map(({ index, fileName, bytes, sha256: digest }) => ({
      index,
      fileName,
      bytes,
      sha256: digest,
    })),
    [
      {
        index: 0,
        fileName: segments[0].fileName,
        bytes: first.length,
        sha256: sha256(first),
      },
      {
        index: 1,
        fileName: segments[1].fileName,
        bytes: second.length,
        sha256: sha256(second),
      },
    ],
  )
  assert.match(segments[0].startedAt, /^\d{4}-\d\d-\d\dT/)
  assert.match(segments[0].endedAt, /^\d{4}-\d\d-\d\dT/)
  assert.ok(Date.parse(segments[0].endedAt) >= Date.parse(segments[0].startedAt))
  assert.ok(
    segments.every((segment) => /^suraksha-live-[0-9a-f-]+-\d{6}\.mkv$/u.test(segment.fileName)),
  )
  assert.ok(!JSON.stringify({ status: stopped, segments }).includes('secret'))
  assert.deepEqual(process.child.killCalls, ['SIGTERM'])
  assert.equal(process.calls[0].spawnOptions.shell, false)
  assert.deepEqual(process.calls[0].spawnOptions.stdio, ['ignore', 'ignore', 'ignore'])
})

test('spawn failure is explicit and does not invent a recording', async (t) => {
  const directory = await temporaryDirectory(t)
  const failures = []
  const recorder = new LiveRecorder({
    executable: EXECUTABLE,
    endpoint: ENDPOINT,
    directory,
    spawnProcess() {
      throw new Error(`ffmpeg failed for ${ENDPOINT}`)
    },
  })
  recorder.on('failure', (code) => failures.push(code))
  let error
  try {
    await recorder.start()
    assert.fail('Expected startup failure.')
  } catch (caught) {
    error = caught
  }
  assert.ok(error instanceof LiveRecorderError)
  assert.equal(error.code, 'startup_failed')
  assert.deepEqual(failures, ['startup_failed'])
  assert.deepEqual(recorder.status(), {
    state: 'failed',
    bytes: 0,
    segments: 0,
    reason: 'startup_failed',
  })
  assert.ok(!JSON.stringify({ error: error.message, status: recorder.status() }).includes('secret'))
})

test('unexpected child exit emits a safe failure and retains no unverified final segment', async (t) => {
  const directory = await temporaryDirectory(t)
  const process = fakeProcess({ closeOnKill: false })
  const recorder = new LiveRecorder({
    executable: EXECUTABLE,
    endpoint: ENDPOINT,
    directory,
    maxDurationMs: 1000,
    spawnProcess: process.spawnProcess,
  })
  const failures = []
  recorder.on('failure', (code) => failures.push(code))
  await recorder.start()
  process.child.close(7, 'SIGTERM')
  await waitFor(() => recorder.status().state === 'failed')
  assert.deepEqual(failures, ['process_exit'])
  assert.deepEqual(recorder.status(), {
    state: 'failed',
    bytes: 0,
    segments: 0,
    reason: 'process_exit',
  })
})

test('duration watchdog performs a controlled stop and final segment indexing', async (t) => {
  const directory = await temporaryDirectory(t)
  const process = fakeProcess()
  const recorder = new LiveRecorder({
    executable: EXECUTABLE,
    endpoint: ENDPOINT,
    directory,
    segmentSeconds: 1,
    maxBytes: 1000,
    maxDurationMs: 80,
    spawnProcess: process.spawnProcess,
  })
  const failures = []
  recorder.on('failure', (code) => failures.push(code))
  await recorder.start()
  const bytes = Buffer.from('duration-bounded-source-packets')
  await writeFile(outputFile(recorder, 0), bytes)
  await waitFor(() => recorder.status().state === 'stopped')
  assert.deepEqual(recorder.status(), {
    state: 'stopped',
    bytes: bytes.length,
    segments: 1,
    reason: 'duration_limit',
  })
  assert.deepEqual(failures, [])
  assert.deepEqual(process.child.killCalls, ['SIGTERM'])
})

test('controlled stop removes only an empty trailing FFmpeg segment', async (t) => {
  const directory = await temporaryDirectory(t)
  const process = fakeProcess()
  const recorder = new LiveRecorder({
    executable: EXECUTABLE,
    endpoint: ENDPOINT,
    directory,
    segmentSeconds: 1,
    maxBytes: 1000,
    maxDurationMs: 10000,
    spawnProcess: process.spawnProcess,
  })
  await recorder.start()
  const first = Buffer.from('verified-segment-before-empty-trailing-file')
  await writeFile(outputFile(recorder, 0), first)
  const trailing = outputFile(recorder, 1)
  await writeFile(trailing, Buffer.alloc(0))
  await waitFor(() => recorder.status().segments === 1)

  const stopped = await recorder.stop()

  assert.deepEqual(stopped, {
    state: 'stopped',
    bytes: first.length,
    segments: 1,
    reason: 'operator_stop',
  })
  await assert.rejects(() => lstat(trailing), { code: 'ENOENT' })
})

test('an empty non-trailing segment still fails strict verification', async (t) => {
  const directory = await temporaryDirectory(t)
  const process = fakeProcess()
  const recorder = new LiveRecorder({
    executable: EXECUTABLE,
    endpoint: ENDPOINT,
    directory,
    segmentSeconds: 1,
    maxBytes: 1000,
    maxDurationMs: 2000,
    spawnProcess: process.spawnProcess,
  })
  await recorder.start()
  await writeFile(outputFile(recorder, 0), Buffer.alloc(0))
  await writeFile(outputFile(recorder, 1), Buffer.from('later-segment'))

  const stopped = await recorder.stop()

  assert.deepEqual(stopped, {
    state: 'failed',
    bytes: 0,
    segments: 0,
    reason: 'segment_verification_failed',
  })
})

test('directory validation rejects symlink traversal and generated output collisions', async (t) => {
  const parent = await temporaryDirectory(t, 'suraksha-live-recorder-safety-')
  const realDirectory = await mkdtemp(join(parent, 'owned-'))
  const linkedDirectory = join(parent, 'linked')
  await symlink(realDirectory, linkedDirectory)
  const linkedRecorder = new LiveRecorder({
    executable: EXECUTABLE,
    endpoint: ENDPOINT,
    directory: linkedDirectory,
    spawnProcess: fakeProcess().spawnProcess,
  })
  const linkedFailures = []
  linkedRecorder.on('failure', (code) => linkedFailures.push(code))
  let linkedError
  try {
    await linkedRecorder.start()
    assert.fail('Expected symlinked directory rejection.')
  } catch (error) {
    linkedError = error
  }
  assert.equal(linkedError.code, 'directory_invalid')
  assert.deepEqual(linkedFailures, ['directory_invalid'])

  const collisionProcess = fakeProcess()
  const collisionRecorder = new LiveRecorder({
    executable: EXECUTABLE,
    endpoint: ENDPOINT,
    directory: realDirectory,
    spawnProcess: collisionProcess.spawnProcess,
  })
  const collisionPath = outputFile(collisionRecorder, 0)
  await writeFile(collisionPath, Buffer.from('preexisting'))
  const collisionFailures = []
  collisionRecorder.on('failure', (code) => collisionFailures.push(code))
  let collisionError
  try {
    await collisionRecorder.start()
    assert.fail('Expected generated output collision rejection.')
  } catch (error) {
    collisionError = error
  }
  assert.equal(collisionError.code, 'output_exists')
  assert.deepEqual(collisionFailures, ['output_exists'])
})

test('a generated segment symlink is rejected before FFmpeg starts', async (t) => {
  const directory = await temporaryDirectory(t, 'suraksha-live-recorder-symlink-')
  const recorderProcess = fakeProcess()
  const recorder = new LiveRecorder({
    executable: EXECUTABLE,
    endpoint: ENDPOINT,
    directory,
    spawnProcess: recorderProcess.spawnProcess,
  })
  const target = join(directory, 'outside-payload')
  const output = outputFile(recorder, 0)
  await writeFile(target, Buffer.from('outside'))
  await symlink(target, output)
  const failures = []
  recorder.on('failure', (code) => failures.push(code))
  let error
  try {
    await recorder.start()
    assert.fail('Expected output symlink rejection.')
  } catch (caught) {
    error = caught
  }
  assert.equal(error.code, 'output_symlink')
  assert.deepEqual(failures, ['output_symlink'])
  assert.equal(recorderProcess.calls.length, 0)
})

test(
  'real FFmpeg/TCP RTSP fixture writes a source-video Matroska segment',
  {
    skip: REAL_RTSP_AVAILABLE
      ? false
      : 'Requires the approved local FFmpeg and MediaMTX RTSP fixture runtimes.',
    timeout: 30000,
  },
  async (t) => {
    const directory = await temporaryDirectory(t, 'suraksha-live-recorder-real-')
    const fixture = await createRtspFixture({ count: 1 })
    const recorder = new LiveRecorder({
      executable: fixture.ffmpegPath,
      endpoint: fixture.urls[0],
      directory,
      segmentSeconds: 1,
      maxBytes: 2 * 1024 * 1024,
      maxDurationMs: 15000,
    })
    t.after(async () => {
      await recorder.stop().catch(() => {})
      await fixture.close()
    })
    await recorder.start()
    await waitFor(() => recorder.status().bytes > 0, 12000)
    const status = await recorder.stop()
    assert.equal(status.state, 'stopped')
    assert.ok(status.segments >= 1)
    assert.ok(status.bytes > 0)
  },
)

test('storage watchdog fails safely, stops the child, and removes an over-limit segment', async (t) => {
  const directory = await temporaryDirectory(t)
  const process = fakeProcess()
  const recorder = new LiveRecorder({
    executable: EXECUTABLE,
    endpoint: ENDPOINT,
    directory,
    maxBytes: 8,
    maxDurationMs: 1000,
    spawnProcess: process.spawnProcess,
  })
  const failures = []
  recorder.on('failure', (code) => failures.push(code))
  await recorder.start()
  const path = outputFile(recorder, 0)
  await writeFile(path, Buffer.from('too-large'))
  await waitFor(() => recorder.status().state === 'failed')
  assert.deepEqual(failures, ['storage_limit'])
  assert.equal(recorder.status().bytes, 0)
  assert.equal(recorder.status().segments, 0)
  await assert.rejects(() => unlink(path), { code: 'ENOENT' })
  assert.deepEqual(process.child.killCalls, ['SIGTERM'])
})
