import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import { AnalysisWorker } from '../server/analysis-worker.mjs'
import { analyzeGrayFrames, DETECTOR_VERSION } from '../server/visual-change.mjs'
import { prototypePatterns, DEMO_ZONE } from '../scripts/lib/prototype-patterns.mjs'

const executable = resolve(
  '.local/media-tools/ffmpeg/ffmpeg-n9.0-latest-win64-lgpl-shared-9.0/bin/ffmpeg.exe',
)
const decoderAvailable =
  process.platform === 'win32' &&
  (await access(executable).then(
    () => true,
    () => false,
  ))
const config = {
  zone: DEMO_ZONE,
  deltaThreshold: 30,
  changedFraction: 0.12,
  maximumGapMs: 2500,
  minConsecutive: 2,
}
function metadata(frames) {
  return frames.map((frame, index) => ({
    id: `frame-${index + 1}`,
    sequence: index + 1,
    sha256: createHash('sha256').update(frame).digest('hex'),
    width: 160,
    height: 90,
    receivedAt: new Date(1700000000000 + index * 1000).toISOString(),
    clientCapturedAt: '2000-01-01T00:00:00.000Z',
  }))
}
function grayFrames(count = 8) {
  return Array.from({ length: count }, (_, index) => {
    const frame = Buffer.alloc(160 * 90, 20)
    if (index % 2) for (let y = 20; y < 60; y++) frame.fill(220, y * 160 + 24, y * 160 + 64)
    return frame
  })
}
const analyze = (frames, overrides = {}) =>
  analyzeGrayFrames({ frames, metadata: metadata(frames), config, ...overrides })

test('deterministic zone change yields ordered comparisons and exact supporting-frame provenance', () => {
  const frames = grayFrames()
  const result = analyze(frames)
  assert.equal(result.version, DETECTOR_VERSION)
  assert.equal(result.observations.length, 7)
  assert.equal(result.episodes.length, 1)
  assert.deepEqual(
    result.episodes[0].supportingFrameIds,
    metadata(frames).map((frame) => frame.id),
  )
  assert.equal(result.episodes[0].startAt, metadata(frames)[0].receivedAt)
  assert.equal(result.episodes[0].endAt, metadata(frames)[7].receivedAt)
  assert.equal(result.episodes[0].peakZoneChangedFraction, 1600 / (128 * 72))
  assert.deepEqual(analyze(frames), result)
  assert.ok(result.limitations.some((value) => value.includes('not evidence of no activity')))
})

test('static, outside-zone and subthreshold differences do not create review leads', () => {
  for (const kind of ['quiet', 'outside', 'subthreshold']) {
    const frames = Array.from({ length: 5 }, (_, index) => {
      const frame = Buffer.alloc(160 * 90, 20)
      if (kind === 'outside' && index % 2) frame.fill(220, 0, 160 * 8)
      if (kind === 'subthreshold' && index % 2) frame.fill(49)
      return frame
    })
    const result = analyze(frames)
    assert.equal(result.episodes.length, 0)
    assert.ok(result.observations.every((item) => item.reason === 'below_threshold'))
  }
})

test('global exposure changes are marked ambiguous and reset episode continuity', () => {
  const frames = grayFrames(7)
  frames[3].fill(240)
  const result = analyze(frames)
  assert.equal(result.observations[2].reason, 'global_change')
  assert.equal(result.observations[3].reason, 'global_change')
  assert.equal(result.episodes.length, 2)
  assert.deepEqual(
    result.episodes.map((item) => item.supportingFrameIds),
    [
      ['frame-1', 'frame-2', 'frame-3'],
      ['frame-5', 'frame-6', 'frame-7'],
    ],
  )
})

test('missing receipt intervals reset the baseline and cannot bridge two isolated changes', () => {
  const frames = grayFrames(4),
    records = metadata(frames)
  records[2].receivedAt = new Date(1700000005000).toISOString()
  records[3].receivedAt = new Date(1700000006000).toISOString()
  const result = analyze(frames, { metadata: records })
  assert.equal(result.episodes.length, 0)
  assert.equal(result.observations[1].reason, 'gap_reset')
  assert.equal(result.observations[1].zoneChangedFraction, null)
  assert.equal(result.observations[1].globalChangedFraction, null)
})

test('two adjacent qualifying comparisons are required; detector uses receipt time rather than client time', () => {
  const frames = grayFrames(3)
  frames[2].set(frames[1])
  assert.equal(analyze(frames).episodes.length, 0)
  const records = metadata(grayFrames(3))
  records[2].clientCapturedAt = '2099-01-01T00:00:00.000Z'
  assert.equal(
    analyze(grayFrames(3), { metadata: records }).episodes[0].endAt,
    records[2].receivedAt,
  )
})

test('invalid counts, geometry, order, identity, timestamps and pixel buffers are rejected', () => {
  const frames = grayFrames(3),
    records = metadata(frames)
  for (const change of [
    { frames: frames.slice(0, 2) },
    { frames: grayFrames(31) },
    { frames: [Buffer.alloc(1), ...frames.slice(1)] },
    { config: { ...config, zone: { ...DEMO_ZONE, x: 0.9 } } },
    { config: { ...config, minConsecutive: 1 } },
    { metadata: records.map((item) => ({ ...item, id: 'duplicate' })) },
    { metadata: records.toReversed() },
    { metadata: records.map((item) => ({ ...item, receivedAt: 'invalid' })) },
  ])
    assert.throws(() => analyze(frames, change), /Invalid visual-change input/)
})

test(
  'actual FFmpeg PNG decode produces measured positive/negative/ambiguity results off the main thread',
  { skip: !decoderAvailable },
  async (t) => {
    const worker = new AnalysisWorker({ executable })
    t.after(() => worker.close())
    let ticks = 0
    const timer = setInterval(() => ticks++, 2)
    t.after(() => clearInterval(timer))
    for (const kind of ['zone_change', 'quiet', 'global_change', 'outside_zone']) {
      const frames = prototypePatterns(kind)
      const result = await worker.analyze({ frames, metadata: metadata(frames), config })
      assert.equal(result.observations.length, 7)
      assert.ok(result.metrics.workerMs >= result.metrics.decodeMs)
      assert.ok(result.metrics.comparisonMs >= 0)
      assert.equal(
        result.metrics.inputBytes,
        frames.reduce((total, frame) => total + frame.length, 0),
      )
      assert.equal(result.episodes.length, kind === 'zone_change' ? 1 : 0)
      if (kind === 'global_change')
        assert.ok(result.observations.every((item) => item.reason === 'global_change'))
    }
    assert.ok(ticks > 0, 'decoder/CPU analysis must not block the API thread')
  },
)

test(
  'actual decoder rejects malformed, truncated, trailing and hash-mismatched input without substitute output',
  { skip: !decoderAvailable },
  async (t) => {
    const worker = new AnalysisWorker({ executable })
    t.after(() => worker.close())
    for (const kind of ['crc', 'truncated', 'trailing', 'hash']) {
      const frames = prototypePatterns('quiet', 3),
        records = metadata(frames)
      if (kind === 'crc') frames[1][45] ^= 1
      if (kind === 'truncated') frames[1] = frames[1].subarray(0, 40)
      if (kind === 'trailing') frames[1] = Buffer.concat([frames[1], Buffer.from('trailing')])
      if (kind !== 'hash') records[1].sha256 = createHash('sha256').update(frames[1]).digest('hex')
      else records[1].sha256 = '0'.repeat(64)
      await assert.rejects(worker.analyze({ frames, metadata: records, config }), {
        code: 'DECODE_FAILED',
      })
    }
  },
)

test(
  'worker rejects network/relative executables, unbounded input and a second concurrent job',
  { skip: !decoderAvailable },
  async (t) => {
    assert.throws(() => new AnalysisWorker({ executable: 'ffmpeg' }), {
      code: 'INVALID_EXECUTABLE',
    })
    const worker = new AnalysisWorker({ executable })
    t.after(() => worker.close())
    const frames = prototypePatterns('quiet', 3),
      input = { frames, metadata: metadata(frames), config }
    await assert.rejects(
      worker.analyze({ ...input, frames: [Buffer.alloc(512 * 1024 + 1), ...frames.slice(1)] }),
      { code: 'INVALID_INPUT' },
    )
    const operation = worker.analyze(input)
    await assert.rejects(worker.analyze(input), { code: 'BUSY' })
    await operation
  },
)

test(
  'worker timeout and explicit shutdown settle ownership and reject future analysis',
  { skip: !decoderAvailable },
  async () => {
    const frames = prototypePatterns('quiet', 30),
      input = { frames, metadata: metadata(frames), config }
    const timed = new AnalysisWorker({ executable, timeoutMs: 1 })
    await assert.rejects(timed.analyze(input), { code: 'TIMEOUT' })
    await timed.close()
    const canceled = new AnalysisWorker({ executable })
    const operation = canceled.analyze(input)
    await canceled.close()
    await assert.rejects(operation, { code: 'CLOSED' })
    await assert.rejects(canceled.analyze(input), { code: 'CLOSED' })
  },
)
