import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootstrap, openDatabase, SCHEMA_VERSION } from '../server/database.mjs'
import {
  LiveRecordingRetention,
  LiveRecordingRetentionError,
  retentionExpiresAt,
  snapshotLiveRunRecordingRetention,
  snapshotSiteLiveRecordingRetention,
} from '../server/live-recording-retention.mjs'

const ADMIN = {
  organization: 'Retention tests',
  email: 'retention@example.test',
  password: 'retention-test-password-2026',
}
const payload = Buffer.from('verified live recording segment')

async function fixture(t, { retentionMs = null, now = Date.now } = {}) {
  const database = openDatabase(':memory:')
  const ids = await bootstrap(database, ADMIN)
  const siteId = randomUUID()
  const sourceId = randomUUID()
  const runId = randomUUID()
  const at = new Date(now()).toISOString()
  database
    .prepare(
      `INSERT INTO sites
       (id,workspace_id,name,normalized_name,region,created_at,live_recording_retention_ms)
       VALUES(?,?,?,?,?,?,?)`,
    )
    .run(
      siteId,
      ids.workspaceId,
      'Retention site',
      'retention site',
      'Test region',
      at,
      retentionMs,
    )
  database
    .prepare(
      `INSERT INTO sources
       (id,site_id,name,normalized_name,kind,created_by,created_at)
       VALUES(?,?,?,?,?,?,?)`,
    )
    .run(sourceId, siteId, 'Retention source', 'retention source', 'browser_camera', ids.userId, at)
  database
    .prepare(
      `INSERT INTO live_runs
       (id,workspace_id,site_id,source_id,created_by,purpose,detector_version,config_json,state,metrics_json,started_at,recording_retention_ms)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      runId,
      ids.workspaceId,
      siteId,
      sourceId,
      ids.userId,
      'Retention foundation unit test run.',
      'retention-test-v1',
      '{}',
      'completed',
      '{}',
      at,
      retentionMs,
    )
  const root = await mkdtemp(join(tmpdir(), 'suraksha-live-retention-test-'))
  t.after(async () => {
    database.close()
    await rm(root, { recursive: true, force: true })
  })
  return { database, ids, siteId, sourceId, runId, at, root, now }
}

async function addSegment(f, { expiresAt = null, fileBytes = payload, segmentIndex = 0 } = {}) {
  const segmentId = randomUUID()
  const fileName = `suraksha-live-${randomUUID()}-${String(segmentIndex).padStart(6, '0')}.mkv`
  const directory = join(f.root, f.runId)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, fileName), fileBytes)
  const at = new Date(f.now()).toISOString()
  f.database
    .prepare(
      `INSERT INTO live_segments
       (id,run_id,workspace_id,site_id,segment_index,file_name,bytes,sha256,started_at,ended_at,expires_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      segmentId,
      f.runId,
      f.ids.workspaceId,
      f.siteId,
      segmentIndex,
      fileName,
      fileBytes.length,
      createHash('sha256').update(fileBytes).digest('hex'),
      at,
      at,
      expiresAt,
    )
  return { segmentId, fileName, path: join(directory, fileName), bytes: fileBytes }
}

test('unavailable review-hold policy preserves bytes and metadata until a successful retry', async (t) => {
  const f = await fixture(t)
  const segment = await addSegment(f, { expiresAt: '2000-01-01T00:00:00.000Z' })
  const events = []
  const retention = new LiveRecordingRetention({
    database: f.database,
    liveRoot: f.root,
    now: f.now,
    preservationHook: () => {
      throw new Error('private fixture failure details')
    },
    audit: (event) => events.push(event),
  })
  await assert.rejects(
    retention.deleteSegment(segment.segmentId, { confirmed: true }),
    (error) => error.code === 'PRESERVATION_UNAVAILABLE' && error.status === 503,
  )
  assert.equal((await retention.sweepDue()).purged, 0)
  assert.deepEqual(await readFile(segment.path), payload)
  assert.equal(
    f.database.prepare('SELECT media_state FROM live_segments').get().media_state,
    'retained',
  )
  assert.ok(events.some((event) => event.action === 'live_recording.preservation_failed'))
  assert.equal(JSON.stringify(events).includes('private fixture failure'), false)
  retention.preservationHook = () => false
  assert.equal((await retention.sweepDue()).purged, 1)
  assert.equal(
    f.database.prepare('SELECT media_state FROM live_segments').get().media_state,
    'purged',
  )
})

test('schema 11 is additive, defaults live media to retained, and freezes run snapshots', async (t) => {
  const f = await fixture(t, { retentionMs: 5000 })
  assert.equal(SCHEMA_VERSION, 11)
  assert.equal(f.database.prepare('PRAGMA user_version').get().user_version, 11)
  assert.equal(
    f.database.prepare('SELECT live_recording_retention_ms FROM sites').get()
      .live_recording_retention_ms,
    5000,
  )
  assert.equal(snapshotSiteLiveRecordingRetention(f.database, { siteId: f.siteId }), 5000)
  f.database.prepare('UPDATE sites SET live_recording_retention_ms=NULL WHERE id=?').run(f.siteId)
  assert.equal(snapshotLiveRunRecordingRetention(f.database, { runId: f.runId }), 5000)
  assert.throws(
    () =>
      f.database
        .prepare('UPDATE live_runs SET recording_retention_ms=NULL WHERE id=?')
        .run(f.runId),
    /immutable/,
  )
  const segment = await addSegment(f)
  const row = f.database
    .prepare('SELECT expires_at,media_state,purged_at FROM live_segments WHERE id=?')
    .get(segment.segmentId)
  assert.deepEqual({ ...row }, { expires_at: null, media_state: 'retained', purged_at: null })
  assert.deepEqual(f.database.prepare('PRAGMA foreign_key_check').all(), [])
})

test('a real schema 10 database migrates retention columns without losing live rows', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'suraksha-live-retention-v10-'))
  const path = join(directory, 'schema.sqlite')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const database = openDatabase(path)
  const ids = await bootstrap(database, ADMIN)
  const siteId = randomUUID()
  const sourceId = randomUUID()
  const runId = randomUUID()
  const segmentId = randomUUID()
  const at = '2026-10-15T12:00:00.000Z'
  database
    .prepare(
      'INSERT INTO sites (id,workspace_id,name,normalized_name,region,created_at) VALUES(?,?,?,?,?,?)',
    )
    .run(siteId, ids.workspaceId, 'Legacy retention site', 'legacy retention site', 'Test', at)
  database
    .prepare(
      'INSERT INTO sources (id,site_id,name,normalized_name,kind,created_by,created_at) VALUES(?,?,?,?,?,?,?)',
    )
    .run(
      sourceId,
      siteId,
      'Legacy retention source',
      'legacy retention source',
      'browser_camera',
      ids.userId,
      at,
    )
  database
    .prepare(
      `INSERT INTO live_runs
       (id,workspace_id,site_id,source_id,created_by,purpose,detector_version,config_json,state,metrics_json,started_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      runId,
      ids.workspaceId,
      siteId,
      sourceId,
      ids.userId,
      'Legacy retention migration fixture.',
      'retention-test-v1',
      '{}',
      'completed',
      '{}',
      at,
    )
  database
    .prepare(
      `INSERT INTO live_segments
       (id,run_id,workspace_id,site_id,segment_index,file_name,bytes,sha256,started_at,ended_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      segmentId,
      runId,
      ids.workspaceId,
      siteId,
      0,
      `suraksha-live-${randomUUID()}-000000.mkv`,
      payload.length,
      createHash('sha256').update(payload).digest('hex'),
      at,
      at,
    )
  database.exec(
    'DROP TRIGGER live_runs_retention_snapshot_immutable; DROP INDEX live_segments_retention; ALTER TABLE sites DROP COLUMN live_recording_retention_ms; ALTER TABLE live_runs DROP COLUMN recording_retention_ms; ALTER TABLE live_segments DROP COLUMN purged_at; ALTER TABLE live_segments DROP COLUMN media_state; ALTER TABLE live_segments DROP COLUMN expires_at; PRAGMA user_version=10',
  )
  database.close()

  const migrated = openDatabase(path)
  try {
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 11)
    assert.equal(
      migrated.prepare('SELECT live_recording_retention_ms FROM sites').get()
        .live_recording_retention_ms,
      null,
    )
    assert.equal(
      migrated.prepare('SELECT recording_retention_ms FROM live_runs').get().recording_retention_ms,
      null,
    )
    assert.deepEqual(
      { ...migrated.prepare('SELECT expires_at,media_state,purged_at FROM live_segments').get() },
      { expires_at: null, media_state: 'retained', purged_at: null },
    )
    assert.equal(migrated.prepare('SELECT count(*) AS count FROM live_segments').get().count, 1)
  } finally {
    migrated.close()
  }
})

test('retention reads verify bounded owned files and explicit purge is locked and auditable', async (t) => {
  const f = await fixture(t)
  const segment = await addSegment(f)
  const audit = []
  const retention = new LiveRecordingRetention({
    database: f.database,
    liveRoot: f.root,
    now: f.now,
    audit: (event) => audit.push(event),
  })
  const read = await retention.readSegment(segment.segmentId, { workspaceId: f.ids.workspaceId })
  assert.deepEqual(read.data, payload)
  assert.equal(read.mediaState, 'retained')
  assert.equal(retention.storageProjection().storedBytes, payload.length)
  await assert.rejects(
    retention.purgeSegment(segment.segmentId),
    (error) =>
      error instanceof LiveRecordingRetentionError && error.code === 'CONFIRMATION_REQUIRED',
  )
  const result = await retention.deleteSegment(segment.segmentId, {
    confirmed: true,
    workspaceId: f.ids.workspaceId,
  })
  assert.deepEqual(result, {
    purged: true,
    segmentId: segment.segmentId,
    state: 'purged',
    bytes: payload.length,
  })
  await assert.rejects(readFile(segment.path), { code: 'ENOENT' })
  assert.equal(
    f.database
      .prepare('SELECT media_state,purged_at FROM live_segments WHERE id=?')
      .get(segment.segmentId).media_state,
    'purged',
  )
  assert.deepEqual(
    audit.map((event) => event.action),
    ['live_recording.purge_pending', 'live_recording.purged'],
  )
})

test('audit failure leaves a purge pending and permits a later safe retry', async (t) => {
  const f = await fixture(t)
  const segment = await addSegment(f)
  const retention = new LiveRecordingRetention({
    database: f.database,
    liveRoot: f.root,
    audit: () => {
      throw new Error('audit database unavailable')
    },
  })
  const pending = await retention.deleteSegment(segment.segmentId, {
    confirmed: true,
    workspaceId: f.ids.workspaceId,
  })
  assert.deepEqual(pending, {
    purged: false,
    segmentId: segment.segmentId,
    state: 'purge_pending',
    pending: true,
    auditRecorded: false,
  })
  assert.equal((await readFile(segment.path)).equals(payload), true)
  assert.equal(
    f.database.prepare('SELECT media_state FROM live_segments WHERE id=?').get(segment.segmentId)
      .media_state,
    'purge_pending',
  )
  retention.auditHook = () => {}
  const retried = await retention.deleteSegment(segment.segmentId, {
    confirmed: true,
    workspaceId: f.ids.workspaceId,
  })
  assert.equal(retried.purged, true)
  await assert.rejects(readFile(segment.path), { code: 'ENOENT' })
})

test('expired reads transition through purge before media can be returned', async (t) => {
  const f = await fixture(t, { now: () => Date.parse('2026-10-15T12:00:00.000Z') })
  const segment = await addSegment(f, { expiresAt: '2026-10-15T11:59:00.000Z' })
  const retention = new LiveRecordingRetention({
    database: f.database,
    liveRoot: f.root,
    now: () => Date.parse('2026-10-15T12:00:00.000Z'),
  })
  await assert.rejects(
    retention.readSegment(segment.segmentId),
    (error) =>
      error instanceof LiveRecordingRetentionError && error.code === 'LIVE_SEGMENT_UNAVAILABLE',
  )
  assert.equal(
    f.database.prepare('SELECT media_state FROM live_segments WHERE id=?').get(segment.segmentId)
      .media_state,
    'purged',
  )
})

test('expired tampered media becomes unavailable instead of being silently purged', async (t) => {
  const f = await fixture(t, { now: () => Date.parse('2026-10-15T12:00:00.000Z') })
  const segment = await addSegment(f, { expiresAt: '2026-10-15T11:59:00.000Z' })
  const audit = []
  await writeFile(segment.path, Buffer.alloc(segment.bytes.length, 7))
  const retention = new LiveRecordingRetention({
    database: f.database,
    liveRoot: f.root,
    now: () => Date.parse('2026-10-15T12:00:00.000Z'),
    audit: (event) => audit.push(event),
  })
  const result = await retention.sweep()
  assert.equal(result.unavailable, 1)
  assert.equal(
    f.database.prepare('SELECT media_state FROM live_segments WHERE id=?').get(segment.segmentId)
      .media_state,
    'unavailable',
  )
  assert.equal((await readFile(segment.path)).equals(Buffer.alloc(segment.bytes.length, 7)), true)
  assert.deepEqual(
    audit.map((event) => event.action),
    ['live_recording.purge_pending', 'live_recording.unavailable'],
  )
})

test('expired sweep coalesces, honors the in-memory preservation hook, and only accounts bytes', async (t) => {
  let now = Date.parse('2026-10-15T12:00:00.000Z')
  const f = await fixture(t, { now: () => now })
  const expired = await addSegment(f, {
    expiresAt: '2026-10-15T11:59:00.000Z',
  })
  const preserved = await addSegment(f, {
    expiresAt: '2026-10-15T11:58:00.000Z',
    segmentIndex: 1,
  })
  const retention = new LiveRecordingRetention({
    database: f.database,
    liveRoot: f.root,
    now: () => now,
    preservationHook: ({ segment }) => segment.id === preserved.segmentId,
  })
  const first = retention.sweep({ workspaceId: f.ids.workspaceId })
  const second = retention.sweep({ workspaceId: f.ids.workspaceId })
  assert.strictEqual(first, second)
  assert.deepEqual(await first, {
    result: 'completed',
    scanned: 2,
    purged: 1,
    preserved: 1,
    unavailable: 0,
    pending: 0,
    skipped: 0,
    truncated: false,
    at: '2026-10-15T12:00:00.000Z',
  })
  assert.equal(
    f.database.prepare('SELECT media_state FROM live_segments WHERE id=?').get(expired.segmentId)
      .media_state,
    'purged',
  )
  assert.equal(
    f.database.prepare('SELECT media_state FROM live_segments WHERE id=?').get(preserved.segmentId)
      .media_state,
    'retained',
  )
  const projection = retention.storageProjection({ siteId: f.siteId })
  assert.equal(projection.storedBytes, payload.length)
  assert.equal(projection.totalBytes, payload.length * 2)
  assert.equal(retention.sweepPromise, null)
})

test('missing media transitions to unavailable during the bounded sweep', async (t) => {
  const f = await fixture(t)
  const segment = await addSegment(f, { expiresAt: '2026-10-15T11:59:00.000Z' })
  await rm(segment.path)
  const retention = new LiveRecordingRetention({
    database: f.database,
    liveRoot: f.root,
    now: () => Date.parse('2026-10-15T12:00:00.000Z'),
  })
  const result = await retention.sweep()
  assert.equal(result.unavailable, 1)
  assert.equal(
    f.database.prepare('SELECT media_state FROM live_segments WHERE id=?').get(segment.segmentId)
      .media_state,
    'unavailable',
  )
})

test('unsafe directory links never become purge targets', async (t) => {
  const f = await fixture(t)
  const segment = await addSegment(f, { expiresAt: '2026-10-15T11:59:00.000Z' })
  const outside = await mkdtemp(join(tmpdir(), 'suraksha-live-retention-outside-'))
  t.after(() => rm(outside, { recursive: true, force: true }))
  const original = join(f.root, f.runId)
  const moved = join(outside, f.runId)
  await rename(original, moved)
  await symlink(moved, original)
  const retention = new LiveRecordingRetention({
    database: f.database,
    liveRoot: f.root,
    now: () => Date.parse('2026-10-15T12:00:00.000Z'),
  })
  const result = await retention.sweep()
  assert.equal(result.pending, 1)
  assert.equal(
    f.database.prepare('SELECT media_state FROM live_segments WHERE id=?').get(segment.segmentId)
      .media_state,
    'purge_pending',
  )
  assert.deepEqual(await readFile(join(moved, segment.fileName)), payload)
})

test('retention expiration uses milliseconds and null remains disabled', () => {
  assert.equal(retentionExpiresAt('2026-10-15T12:00:00.000Z', null), null)
  assert.equal(retentionExpiresAt('2026-10-15T12:00:00.000Z', 1500), '2026-10-15T12:00:01.500Z')
})
