import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApp } from '../server/app.mjs'
import { bootstrap, provisionWorkspace } from '../server/database.mjs'
import { makeDetection, makeUncertainty } from '../server/intelligence-contracts.mjs'
import { SEMANTIC_MODEL } from '../server/semantic-detector.mjs'

const ADMIN = {
  organization: 'Live analysis test',
  name: 'Live test admin',
  email: 'live-analysis@example.test',
  password: 'Live-analysis-password-2026',
}
const ORIGIN = 'http://127.0.0.1:5173'
const PNG = Buffer.from('synthetic-png-frame')

class FakeDecoder extends EventEmitter {
  constructor() {
    super()
    this.closed = false
  }
  emitFrame(frame = { bytes: PNG, width: 320, height: 240 }) {
    this.emit('frame', frame)
  }
  frame(frame = { bytes: PNG, width: 320, height: 240 }) {
    if (!this.closed) this.emitFrame(frame)
  }
  async stop() {
    if (this.closed) return
    this.closed = true
    this.emit('closed')
  }
}

class FakeRecorder extends EventEmitter {
  constructor(options) {
    super()
    this.options = options
    this.current = { state: 'idle', bytes: 0, segments: 0, reason: null }
  }
  async start() {
    this.current.state = 'recording'
    return this.current
  }
  async stop() {
    this.current.state = 'stopped'
    this.current.reason = 'operator_stop'
    return this.current
  }
  status() {
    return { ...this.current }
  }
}

function detector() {
  return {
    runtime: 'cpu',
    async detect({ frameId, sourceId, receivedAt }) {
      return {
        model: SEMANTIC_MODEL,
        runtime: 'cpu',
        providerAttempt: 'cpu',
        inferenceMs: 1,
        detections: [
          makeDetection({
            id: `det-${frameId}`,
            frameId,
            sourceId,
            category: 'person',
            bbox: { x: 0.4, y: 0.4, width: 0.1, height: 0.2 },
            model: SEMANTIC_MODEL,
            uncertainty: makeUncertainty({ status: 'measured', confidence: 0.9 }),
            receivedAt,
          }),
        ],
      }
    },
    async close() {},
  }
}

async function startLive(f) {
  assert.equal(
    (
      await f.call(`/api/network-sources/${f.sourceId}/start`, {
        method: 'POST',
        ...f.session,
        body: { authorized: true, username: '', password: '' },
      })
    ).status,
    200,
  )
  f.previewDecoders[0].frame()
  const response = await f.call(`/api/network-sources/${f.sourceId}/live-start`, {
    method: 'POST',
    ...f.session,
    body: {
      authorized: true,
      recordingAuthorized: true,
      purpose: 'Controlled lifecycle regression fixture.',
      cadenceMs: 250,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
    },
  })
  assert.equal(response.status, 202, JSON.stringify(response.body))
  return f.app.liveAnalyses.active.get(f.sourceId)
}

async function settled(condition) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail('Controlled operation did not settle')
}

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'suraksha-live-analysis-test-'))
  const previewDecoders = []
  const liveDecoders = []
  const app = createApp({
    databasePath: join(directory, 'db.sqlite'),
    ffmpegPath: process.execPath,
    decoderFactory: () => {
      const decoder = new FakeDecoder()
      previewDecoders.push(decoder)
      return decoder
    },
    liveDecoderFactory: () => {
      const decoder = new FakeDecoder()
      liveDecoders.push(decoder)
      return decoder
    },
    liveRecorderFactory: (options) => new FakeRecorder(options),
    semanticFactory: detector,
    ...options,
  })
  t.after(async () => {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  })
  const address = await app.listen(0)
  await bootstrap(app.database, ADMIN)
  async function call(path, options = {}) {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: options.method || 'GET',
      headers: {
        Origin: ORIGIN,
        ...(options.cookie ? { Cookie: options.cookie } : {}),
        ...(options.csrf ? { 'X-CSRF-Token': options.csrf } : {}),
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
    return { status: response.status, body: await response.json() }
  }
  const session = {
    cookie: null,
  }
  // Login cookies are read from the response headers, so use a direct fetch for this call.
  const loginResponse = await fetch(`http://127.0.0.1:${address.port}/api/login`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ADMIN.email, password: ADMIN.password }),
  })
  const loginBody = await loginResponse.json()
  session.cookie = loginResponse.headers.get('set-cookie').split(';')[0]
  session.csrf = loginBody.csrfToken
  const site = await call('/api/sites', {
    method: 'POST',
    ...session,
    body: { name: 'Live test site', region: 'Synthetic test region' },
  })
  const siteId = site.body.site.id
  const source = await call(`/api/sites/${siteId}/network-sources`, {
    method: 'POST',
    ...session,
    body: {
      name: 'Live camera',
      endpoint: 'rtsp://127.0.0.1:8554/live',
      purpose: 'Authorized continuous tracking test.',
      authorized: true,
    },
  })
  async function register(name) {
    const response = await call(`/api/sites/${siteId}/network-sources`, {
      method: 'POST',
      ...session,
      body: {
        name,
        endpoint: `rtsp://127.0.0.1:8554/${name.toLowerCase().replace(/\s+/gu, '-')}`,
        purpose: 'Authorized continuous tracking test.',
        authorized: true,
      },
    })
    return response.body.source.id
  }
  return {
    app,
    call,
    session,
    siteId,
    sourceId: source.body.source.id,
    register,
    previewDecoders,
    liveDecoders,
  }
}

test('retention updates recheck authority after body reads and roll back on audit failure', async (t) => {
  const f = await fixture(t)
  const db = f.app.database
  const session = db
    .prepare('SELECT s.*,u.name FROM sessions s JOIN users u ON u.id=s.user_id')
    .get()
  const path = `/api/sites/${f.siteId}/live-recording-retention`
  for (const revoke of ['role', 'session']) {
    await assert.rejects(
      f.app.liveAnalyses.route(
        path,
        { url: path, headers: {}, method: 'PUT' },
        session,
        async () => {
          if (revoke === 'role') db.prepare("UPDATE memberships SET role='viewer'").run()
          else db.prepare('DELETE FROM sessions').run()
          return { retentionMs: 60000 }
        },
      ),
      (error) => error.code === (revoke === 'role' ? 'ACCESS_DENIED' : 'AUTH_REQUIRED'),
    )
    assert.equal(
      db.prepare('SELECT live_recording_retention_ms FROM sites').get().live_recording_retention_ms,
      null,
    )
    assert.equal(
      db
        .prepare("SELECT count(*) AS n FROM audit WHERE action='live_recording_retention.updated'")
        .get().n,
      0,
    )
    db.prepare("UPDATE memberships SET role='admin'").run()
  }
})

test('retention API enforces viewer and foreign-site boundaries and audits allowed updates atomically', async (t) => {
  const f = await fixture(t)
  const db = f.app.database
  const path = `/api/sites/${f.siteId}/live-recording-retention`
  const put = (url = path) =>
    f.call(url, { method: 'PUT', ...f.session, body: { retentionMs: 60000 } })
  assert.equal((await f.call(path)).status, 401)
  db.prepare("UPDATE memberships SET role='viewer'").run()
  assert.equal((await f.call(path, f.session)).status, 200)
  assert.equal((await put()).status, 403)
  db.prepare("UPDATE memberships SET role='admin'").run()
  const foreign = await provisionWorkspace(db, { ...ADMIN, email: 'foreign@example.test' })
  const siteId = randomUUID()
  db.prepare(
    'INSERT INTO sites(id,workspace_id,name,normalized_name,region,created_at) VALUES(?,?,?,?,?,?)',
  ).run(
    siteId,
    foreign.workspaceId,
    'Foreign site',
    'foreign site',
    'Fixture',
    new Date().toISOString(),
  )
  assert.equal((await put(`/api/sites/${siteId}/live-recording-retention`)).status, 404)
  db.exec(
    "CREATE TRIGGER deny_retention_audit BEFORE INSERT ON audit WHEN NEW.action='live_recording_retention.updated' BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END",
  )
  assert.equal((await put()).status, 500)
  assert.equal(
    db.prepare('SELECT live_recording_retention_ms FROM sites WHERE id=?').get(f.siteId)
      .live_recording_retention_ms,
    null,
  )
  db.exec('DROP TRIGGER deny_retention_audit')
  assert.equal((await put()).status, 200)
  assert.equal(
    db
      .prepare("SELECT count(*) AS n FROM audit WHERE action='live_recording_retention.updated'")
      .get().n,
    1,
  )
})

test('recording deletion rechecks authority after the body and after waiting on a review hold', async (t) => {
  const f = await fixture(t)
  const job = await startLive(f)
  const db = f.app.database
  const session = db
    .prepare('SELECT s.*,u.name FROM sessions s JOIN users u ON u.id=s.user_id')
    .get()
  const bytes = Buffer.from('controlled deletion authorization evidence')
  const fileName = `suraksha-live-${randomUUID()}-000000.mkv`
  const path = join(job.recorder.options.directory, fileName)
  await writeFile(path, bytes)
  await f.app.liveAnalyses.persistSegment(job, {
    index: 0,
    fileName,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    startedAt: job.startedAt,
    endedAt: new Date().toISOString(),
  })
  await f.app.liveAnalyses.stop(job)
  const id = db.prepare('SELECT id FROM live_segments').get().id
  const route = `/api/live-recordings/${id}/delete`
  await assert.rejects(
    f.app.liveAnalyses.route(
      route,
      { url: route, headers: {}, method: 'POST' },
      session,
      async () => {
        db.prepare("UPDATE memberships SET role='viewer'").run()
        return { confirmed: true }
      },
    ),
    (error) => error.code === 'ACCESS_DENIED',
  )
  db.prepare("UPDATE memberships SET role='admin'").run()
  f.app.liveAnalyses.retention.preservationHook = async () => {
    db.prepare("UPDATE memberships SET role='viewer'").run()
    return false
  }
  const denied = await f.call(route, { method: 'POST', ...f.session, body: { confirmed: true } })
  assert.equal(denied.status, 403)
  assert.equal(db.prepare('SELECT media_state FROM live_segments').get().media_state, 'retained')
  assert.deepEqual(await readFile(path), bytes)
  db.prepare("UPDATE memberships SET role='admin'").run()
  f.app.liveAnalyses.retention.preservationHook = () => false
  db.exec(
    "CREATE TRIGGER deny_delete_audit BEFORE INSERT ON audit WHEN NEW.action='live_recording.deletion_requested' BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END",
  )
  assert.equal(
    (await f.call(route, { method: 'POST', ...f.session, body: { confirmed: true } })).status,
    500,
  )
  assert.deepEqual(await readFile(path), bytes)
  db.exec('DROP TRIGGER deny_delete_audit')
  assert.equal(
    (await f.call(route, { method: 'POST', ...f.session, body: { confirmed: true } })).body.deleted,
    true,
  )
  assert.ok(
    db.prepare("SELECT 1 FROM audit WHERE action='live_recording.purged' AND target=?").get(id),
  )
  assert.equal(
    db
      .prepare(
        "SELECT actor_user_id FROM audit WHERE action='live_recording.deletion_requested' AND target=? ORDER BY id DESC LIMIT 1",
      )
      .get(id).actor_user_id,
    session.user_id,
  )
})

test('authority loss during inference prevents incident and snapshot publication', async (t) => {
  let release
  t.after(() => release?.())
  const base = detector()
  const f = await fixture(t, {
    semanticFactory: () => ({
      ...base,
      async detect(input) {
        await new Promise((resolve) => {
          release = resolve
        })
        return base.detect(input)
      },
    }),
  })
  const job = await startLive(f)
  f.liveDecoders[0].frame()
  await settled(() => !!release)
  f.app.database.prepare("UPDATE memberships SET role='viewer'").run()
  release()
  await settled(() => !f.app.liveAnalyses.active.size)
  assert.equal(job.reason, 'authorization_or_lease_ended')
  assert.equal(job.processedFrames, 0)
  assert.equal(job.snapshot, null)
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM live_events').get().n, 0)
})

test('live inference diagnostics discard untrusted runtime codes', async (t) => {
  const secret = 'rtsp://fixture-user:fixture-password@127.0.0.1/private?token=fixture-token'
  const f = await fixture(t, {
    semanticFactory: () => ({
      async detect() {
        throw Object.assign(new Error(secret), { code: secret })
      },
      async close() {},
    }),
  })
  const job = await startLive(f)
  f.liveDecoders[0].frame()
  await settled(() => !f.app.liveAnalyses.active.size)
  assert.equal(job.state, 'failed')
  assert.equal(job.reason, 'inference_failed')
  const status = await f.call(`/api/network-sources/${f.sourceId}/live-analysis`, f.session)
  const diagnostics = JSON.stringify({
    status,
    audit: f.app.database.prepare('SELECT * FROM audit').all(),
  })
  assert.equal(diagnostics.includes(secret), false)
  assert.equal(diagnostics.includes('fixture-password'), false)
})

test('a failed frame commit leaves no partial incidents, events or published snapshot', async (t) => {
  for (const failure of ['second_incident', 'snapshot']) {
    await t.test(failure, async (t) => {
      const f = await fixture(t, {
        semanticFactory: () => {
          const base = detector()
          return {
            ...base,
            async detect(input) {
              const result = await base.detect(input)
              result.detections.push({
                ...result.detections[0],
                id: `second-${input.frameId}`,
                bbox: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 },
              })
              return result
            },
          }
        },
      })
      const job = await startLive(f)
      const db = f.app.database
      db.exec(
        failure === 'snapshot'
          ? "CREATE TRIGGER fail_frame BEFORE UPDATE ON live_runs WHEN NEW.state='running' AND NEW.latest_json IS NOT NULL BEGIN SELECT RAISE(ABORT,'fixture snapshot failure'); END"
          : "CREATE TRIGGER fail_frame BEFORE INSERT ON live_situations WHEN (SELECT count(*) FROM live_situations)>0 BEGIN SELECT RAISE(ABORT,'fixture incident failure'); END",
      )
      f.liveDecoders[0].frame()
      await settled(() => !f.app.liveAnalyses.active.size)
      assert.equal(job.state, 'failed')
      assert.equal(job.reason, 'live_processing_failed')
      assert.equal(db.prepare('SELECT count(*) AS n FROM live_situations').get().n, 0)
      assert.equal(db.prepare('SELECT count(*) AS n FROM live_events').get().n, 0)
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM audit WHERE action='live_situation.created'").get().n,
        0,
      )
      assert.equal(job.snapshot, null)
      assert.equal(job.processedFrames, 0)
      assert.equal(job.eventIndex, 0)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
      db.exec('DROP TRIGGER fail_frame')
      f.previewDecoders[0].frame()
      const restarted = await f.call(`/api/network-sources/${f.sourceId}/live-start`, {
        method: 'POST',
        ...f.session,
        body: {
          authorized: true,
          recordingAuthorized: true,
          purpose: 'Recovery after controlled commit failure.',
          cadenceMs: 250,
          polygon: [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
            { x: 1, y: 1 },
            { x: 0, y: 1 },
          ],
        },
      })
      assert.equal(restarted.status, 202)
      f.liveDecoders[1].frame()
      await settled(() => db.prepare('SELECT count(*) AS n FROM live_situations').get().n === 2)
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM audit WHERE action='live_situation.created'").get().n,
        2,
      )
    })
  }
})

test('repeated in-zone frames keep one incident and one creation audit for the same track', async (t) => {
  let clock = Date.now()
  const f = await fixture(t, { now: () => clock })
  const job = await startLive(f)
  f.liveDecoders[0].frame()
  await settled(() => job.processedFrames === 1)
  const trackId = job.tracks[0].id
  f.liveDecoders[0].frame()
  clock += 1000
  f.liveDecoders[0].frame()
  await settled(() => job.processedFrames === 2)
  assert.equal(job.tracks[0].id, trackId)
  assert.equal(job.droppedFrames, 1)
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM live_situations').get().n, 1)
  assert.equal(
    f.app.database
      .prepare("SELECT count(*) AS n FROM audit WHERE action='live_situation.created'")
      .get().n,
    1,
  )
})

test('duplicate segment notifications are idempotent but conflicting metadata fails closed', async (t) => {
  const f = await fixture(t)
  const job = await startLive(f)
  const segment = {
    index: 0,
    fileName: `suraksha-live-${randomUUID()}-000000.mkv`,
    bytes: 4,
    sha256: createHash('sha256').update('test').digest('hex'),
    startedAt: job.startedAt,
    endedAt: job.startedAt,
  }
  await writeFile(join(job.recorder.options.directory, segment.fileName), 'test')
  await f.app.liveAnalyses.persistSegment(job, segment)
  const original = f.app.database.prepare('SELECT * FROM live_segments').get()
  await f.app.liveAnalyses.persistSegment(job, { ...segment })
  assert.equal(job.stopping, false)
  assert.deepEqual(f.app.database.prepare('SELECT * FROM live_segments').all(), [original])
  await f.app.liveAnalyses.persistSegment(job, { ...segment, sha256: '0'.repeat(64) })
  await settled(() => !f.app.liveAnalyses.active.size)
  assert.equal(job.reason, 'recording_metadata_failed')
  assert.deepEqual(f.app.database.prepare('SELECT * FROM live_segments').all(), [original])
  assert.equal(
    (await readFile(join(job.recorder.options.directory, segment.fileName))).toString(),
    'test',
  )
})

test('continuous live analysis produces overlays, temporary IDs, source-video status and review incidents', async (t) => {
  const f = await fixture(t)
  const started = await f.call(`/api/network-sources/${f.sourceId}/start`, {
    method: 'POST',
    ...f.session,
    body: { authorized: true, username: '', password: '' },
  })
  assert.equal(started.status, 200)
  f.previewDecoders[0].frame()

  const live = await f.call(`/api/network-sources/${f.sourceId}/live-start`, {
    method: 'POST',
    ...f.session,
    body: {
      authorized: true,
      purpose: 'Authorized continuous person tracking test.',
      cadenceMs: 250,
      recordingAuthorized: true,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
    },
  })
  assert.equal(live.status, 202, JSON.stringify(live))
  assert.equal(live.body.analysis.state, 'running')
  f.liveDecoders[0].frame({ bytes: PNG, width: 320, height: 240 })
  await new Promise((resolve) => setTimeout(resolve, 30))

  const analysis = await f.call(`/api/network-sources/${f.sourceId}/live-analysis`, {
    ...f.session,
  })
  assert.equal(analysis.status, 200)
  assert.equal(analysis.body.state, 'running')
  assert.equal(analysis.body.metrics.processedFrames, 1)
  assert.equal(analysis.body.tracks[0].category, 'person')
  assert.match(analysis.body.tracks[0].id, /^live-/)
  assert.equal(analysis.body.detections[0].trackId, analysis.body.tracks[0].id)
  assert.ok(analysis.body.snapshot.pngBase64)
  assert.equal(analysis.body.recording.state, 'recording')

  const incidents = await f.call(`/api/sites/${f.siteId}/incidents`, f.session)
  assert.equal(incidents.status, 200)
  assert.equal(incidents.body.incidents.length, 1)
  const incidentId = incidents.body.incidents[0].id
  assert.match(incidentId, /^live-situation-/)
  const detail = await f.call(`/api/incidents/${incidentId}`, f.session)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.incident.event.payload.trackId, analysis.body.tracks[0].id)
  assert.match(detail.body.incident.limitations.join(' '), /not a person identity/i)

  const review = await f.call(`/api/situations/${incidentId}/review`, {
    method: 'POST',
    ...f.session,
    body: { state: 'acknowledged', note: 'Operator reviewed the live lead.', expectedRevision: 0 },
  })
  assert.equal(review.status, 200)
  assert.equal(review.body.incident.state, 'acknowledged')

  const stopped = await f.call(`/api/network-sources/${f.sourceId}/live-stop`, {
    method: 'POST',
    ...f.session,
    body: {},
  })
  assert.equal(stopped.status, 200)
  assert.equal(stopped.body.analysis.state, 'completed')
})

test('orphan reconciliation refuses linked and oversized sidecars without touching their targets', async (t) => {
  const f = await fixture(t)
  for (const kind of ['symlink', 'hardlink', 'oversized']) {
    const directory = join(f.app.liveAnalyses.liveRoot, randomUUID())
    await mkdir(directory)
    const fileName = `suraksha-live-${randomUUID()}-000000.mkv`
    const path = join(directory, fileName)
    const sidecar = `${path}.orphan.json`
    const target = join(f.app.liveAnalyses.liveRoot, `${kind}-fixture.txt`)
    const bytes = Buffer.from(kind === 'oversized' ? 'x'.repeat(20000) : 'outside sidecar target')
    await writeFile(path, 'controlled unindexed media')
    await writeFile(target, bytes)
    if (kind === 'symlink') await symlink(target, sidecar)
    else if (kind === 'hardlink') await link(target, sidecar)
    else await writeFile(sidecar, bytes)
    const result = await f.app.liveAnalyses.reconcileOrphans()
    assert.equal(result.status, 'attention')
    assert.deepEqual(await readFile(target), bytes)
    assert.deepEqual(await readFile(sidecar), bytes)
    assert.equal((await readFile(path)).toString(), 'controlled unindexed media')
    assert.ok(result.reasons.includes('orphan_metadata_unsafe'))
  }
})

test('startup inventories unindexed live media without deleting the source file', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'suraksha-live-orphan-test-'))
  const databasePath = join(directory, 'db.sqlite')
  const liveRoot = join(directory, 'live-recordings')
  const app = createApp({ databasePath, liveRoot, ffmpegPath: process.execPath })
  t.after(async () => {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  })
  await app.listen(0)
  const ids = await bootstrap(app.database, ADMIN)
  const siteId = randomUUID()
  const sourceId = randomUUID()
  const runId = randomUUID()
  const at = new Date().toISOString()
  app.database
    .prepare(
      'INSERT INTO sites (id,workspace_id,name,normalized_name,region,created_at) VALUES(?,?,?,?,?,?)',
    )
    .run(siteId, ids.workspaceId, 'Orphan test site', 'orphan test site', 'Synthetic', at)
  app.database
    .prepare(
      'INSERT INTO sources (id,site_id,name,normalized_name,kind,created_by,created_at) VALUES(?,?,?,?,?,?,?)',
    )
    .run(
      sourceId,
      siteId,
      'Orphan test source',
      'orphan test source',
      'browser_camera',
      ids.userId,
      at,
    )
  app.database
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
      'Verify orphan live recording recovery.',
      'orphan-test-v1',
      '{}',
      'failed',
      '{}',
      at,
    )
  await app.close()

  const fileName = `suraksha-live-${randomUUID()}-000000.mkv`
  const bytes = Buffer.from('unindexed source-video bytes')
  const runDirectory = join(liveRoot, runId)
  await mkdir(runDirectory, { recursive: true })
  const mediaPath = join(runDirectory, fileName)
  await writeFile(mediaPath, bytes)

  const reopened = createApp({ databasePath, liveRoot, ffmpegPath: process.execPath })
  t.after(() => reopened.close())
  await reopened.liveAnalyses.ready
  assert.deepEqual(reopened.liveAnalyses.orphanStatus(), {
    status: 'attention',
    discovered: 1,
    changed: 0,
    unresolved: 1,
    reasons: [],
    checkedAt: reopened.liveAnalyses.orphanStatus().checkedAt,
  })
  assert.equal((await readFile(mediaPath)).equals(bytes), true)
  const metadata = JSON.parse(await readFile(`${mediaPath}.orphan.json`, 'utf8'))
  assert.deepEqual(
    {
      format: metadata.format,
      state: metadata.state,
      runId: metadata.runId,
      fileName: metadata.fileName,
      bytes: metadata.bytes,
    },
    { format: 'suraksha-live-orphan', state: 'unresolved', runId, fileName, bytes: bytes.length },
  )
  assert.ok(
    reopened.database
      .prepare("SELECT 1 FROM audit WHERE action='live_recording.orphan_discovered' AND target=?")
      .get(fileName),
  )
  const changedBytes = Buffer.concat([bytes, Buffer.from('-changed')])
  await writeFile(mediaPath, changedBytes)
  assert.equal((await reopened.liveAnalyses.reconcileOrphans()).changed, 1)
  const updated = JSON.parse(await readFile(`${mediaPath}.orphan.json`, 'utf8'))
  assert.equal(updated.sha256, createHash('sha256').update(changedBytes).digest('hex'))
  assert.equal(updated.firstSeenAt, metadata.firstSeenAt)
  assert.equal((await reopened.liveAnalyses.reconcileOrphans()).changed, 0)
})

test('site live-recording retention is administrator-configurable and snapshotted on new runs', async (t) => {
  const f = await fixture(t)
  const initial = await f.call(`/api/sites/${f.siteId}/live-recording-retention`, f.session)
  assert.equal(initial.status, 200)
  assert.equal(initial.body.configured, false)
  const updated = await f.call(`/api/sites/${f.siteId}/live-recording-retention`, {
    method: 'PUT',
    ...f.session,
    body: { retentionMs: 60 * 60 * 1000 },
  })
  assert.equal(updated.status, 200)
  assert.equal(updated.body.retentionMs, 60 * 60 * 1000)
  const readBack = await f.call(`/api/sites/${f.siteId}/live-recording-retention`, f.session)
  assert.equal(readBack.body.retentionHours, 1)

  const started = await f.call(`/api/network-sources/${f.sourceId}/start`, {
    method: 'POST',
    ...f.session,
    body: { authorized: true, username: '', password: '' },
  })
  assert.equal(started.status, 200)
  f.previewDecoders[0].frame()
  const live = await f.call(`/api/network-sources/${f.sourceId}/live-start`, {
    method: 'POST',
    ...f.session,
    body: {
      authorized: true,
      purpose: 'Authorized retention snapshot test.',
      cadenceMs: 250,
      recordingAuthorized: true,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
    },
  })
  assert.equal(live.status, 202)
  assert.equal(live.body.analysis.recording.retentionMs, 60 * 60 * 1000)
})

test('live incident detail and playback require the retained segment to match its metadata', async (t) => {
  const f = await fixture(t)
  const started = await f.call(`/api/network-sources/${f.sourceId}/start`, {
    method: 'POST',
    ...f.session,
    body: { authorized: true, username: '', password: '' },
  })
  assert.equal(started.status, 200)
  f.previewDecoders[0].frame()
  const live = await f.call(`/api/network-sources/${f.sourceId}/live-start`, {
    method: 'POST',
    ...f.session,
    body: {
      authorized: true,
      purpose: 'Authorized retained segment verification test.',
      cadenceMs: 250,
      recordingAuthorized: true,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
    },
  })
  assert.equal(live.status, 202)
  f.liveDecoders[0].frame()
  await new Promise((resolve) => setTimeout(resolve, 30))
  const incidentId = (await f.call(`/api/sites/${f.siteId}/incidents`, f.session)).body.incidents[0]
    .id
  const job = f.app.liveAnalyses.active.get(f.sourceId)
  const fileName = `suraksha-live-${randomUUID()}-000000.mkv`
  const bytes = Buffer.from('verified-source-video-segment')
  await writeFile(join(job.recorder.options.directory, fileName), bytes)
  job.recorder.emit('segment', {
    index: 0,
    fileName,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
  })
  for (let attempt = 0; attempt < 20; attempt++) {
    if (f.app.database.prepare('SELECT count(*) AS n FROM live_segments').get().n) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  const retained = await f.call(`/api/incidents/${incidentId}`, f.session)
  assert.equal(retained.status, 200)
  assert.equal(retained.body.incident.mediaStatus, 'retained')
  assert.deepEqual(retained.body.incident.event.evidence[0], {
    id: retained.body.incident.event.evidence[0].id,
    kind: 'source_video_segment',
    captureId: null,
    frameId: null,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    receivedAt: retained.body.incident.event.evidence[0].receivedAt,
    fileName,
    mediaStatus: 'retained',
    integrity: 'checked_on_read',
    expiresAt: null,
    mediaState: 'retained',
    purgedAt: null,
  })
  const playback = await fetch(
    `http://127.0.0.1:${f.app.server.address().port}/api/live-recordings/${retained.body.incident.event.evidence[0].id}`,
    {
      headers: { Origin: ORIGIN, Cookie: f.session.cookie },
    },
  )
  assert.equal(playback.status, 200)
  assert.equal(playback.headers.get('content-type'), 'video/x-matroska')
  assert.deepEqual(Buffer.from(await playback.arrayBuffer()), bytes)
  const unscoped = await f.call(
    `/api/live-recordings/${retained.body.incident.event.evidence[0].id}?path=outside`,
    f.session,
  )
  assert.equal(unscoped.status, 400)
  assert.equal(unscoped.body.error.code, 'INVALID_BODY')

  const stopped = await f.call(`/api/network-sources/${f.sourceId}/live-stop`, {
    method: 'POST',
    ...f.session,
    body: {},
  })
  assert.equal(stopped.status, 200)
  assert.equal(stopped.body.analysis.state, 'completed')

  await writeFile(join(job.recorder.options.directory, fileName), Buffer.alloc(bytes.length))
  const corrupted = await f.call(`/api/incidents/${incidentId}`, f.session)
  assert.equal(corrupted.body.incident.mediaStatus, 'unavailable')
  assert.equal(corrupted.body.incident.event.evidence[0].integrity, 'unavailable')
  await writeFile(join(job.recorder.options.directory, fileName), bytes)
  const deleted = await f.call(
    `/api/live-recordings/${retained.body.incident.event.evidence[0].id}/delete`,
    {
      method: 'POST',
      ...f.session,
      body: { confirmed: true },
    },
  )
  assert.equal(deleted.status, 410)
  assert.equal(deleted.body.error.code, 'LIVE_SEGMENT_UNAVAILABLE')
  const unavailable = await f.call(`/api/incidents/${incidentId}`, f.session)
  assert.equal(unavailable.body.incident.mediaStatus, 'unavailable')
  assert.equal(unavailable.body.incident.event.evidence[0].mediaStatus, 'unavailable')
  assert.equal(unavailable.body.incident.event.evidence[0].integrity, 'unavailable')
  const missingPlayback = await f.call(
    `/api/live-recordings/${retained.body.incident.event.evidence[0].id}`,
    f.session,
  )
  assert.equal(missingPlayback.status, 410)
})

test('open live incidents preserve expired recordings until the review hold is released', async (t) => {
  const f = await fixture(t)
  const started = await f.call(`/api/network-sources/${f.sourceId}/start`, {
    method: 'POST',
    ...f.session,
    body: { authorized: true, username: '', password: '' },
  })
  assert.equal(started.status, 200)
  f.previewDecoders[0].frame()
  const live = await f.call(`/api/network-sources/${f.sourceId}/live-start`, {
    method: 'POST',
    ...f.session,
    body: {
      authorized: true,
      purpose: 'Authorized incident retention hold test.',
      cadenceMs: 250,
      recordingAuthorized: true,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
    },
  })
  assert.equal(live.status, 202)
  f.liveDecoders[0].frame()
  await new Promise((resolve) => setTimeout(resolve, 30))
  const incidentId = (await f.call(`/api/sites/${f.siteId}/incidents`, f.session)).body.incidents[0]
    .id
  const job = f.app.liveAnalyses.active.get(f.sourceId)
  const fileName = `suraksha-live-${randomUUID()}-000000.mkv`
  const bytes = Buffer.from('incident-retention-hold-segment')
  await writeFile(join(job.recorder.options.directory, fileName), bytes)
  job.recorder.emit('segment', {
    index: 0,
    fileName,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
  })
  for (let attempt = 0; attempt < 20; attempt++) {
    if (f.app.database.prepare('SELECT count(*) AS n FROM live_segments').get().n) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  await f.call(`/api/network-sources/${f.sourceId}/live-stop`, {
    method: 'POST',
    ...f.session,
    body: {},
  })
  f.app.database.prepare("UPDATE live_segments SET expires_at='2000-01-01T00:00:00.000Z'").run()

  const held = await f.call(`/api/incidents/${incidentId}`, f.session)
  assert.equal(held.body.incident.mediaStatus, 'retained')
  assert.equal(held.body.incident.event.evidence[0].mediaState, 'retained')
  assert.ok(
    f.app.database
      .prepare("SELECT 1 FROM audit WHERE action='live_recording.preserved' AND target=?")
      .get(held.body.incident.event.evidence[0].id),
  )
  const heldDelete = await f.call(
    `/api/live-recordings/${held.body.incident.event.evidence[0].id}/delete`,
    {
      method: 'POST',
      ...f.session,
      body: { confirmed: true },
    },
  )
  assert.equal(heldDelete.status, 200)
  assert.deepEqual(heldDelete.body, {
    deleted: false,
    segmentId: held.body.incident.event.evidence[0].id,
    bytes: 0,
    state: 'retained',
    pending: false,
    preserved: true,
    auditRecorded: true,
  })

  const released = await f.call(`/api/situations/${incidentId}/review`, {
    method: 'POST',
    ...f.session,
    body: { state: 'resolved', note: 'Retention hold released.', expectedRevision: 0 },
  })
  assert.equal(released.status, 200)
  const purged = await f.call(`/api/incidents/${incidentId}`, f.session)
  assert.equal(purged.body.incident.mediaStatus, 'purged')
  assert.equal(purged.body.incident.event.evidence[0].mediaState, 'purged')
  assert.equal(purged.body.incident.event.evidence[0].integrity, 'purged')
})

test('live reconnect waits for decoder termination and exposes interruption without duplicate workers', async (t) => {
  let release
  t.after(() => release?.())
  const f = await fixture(t)
  const job = await startLive(f)
  const first = f.liveDecoders[0]
  first.stop = () =>
    new Promise((resolve) => {
      release = resolve
    })
  first.emit('failure', 'controlled_disconnect')
  first.emit('closed')
  first.emit('failure', 'duplicate_notification')
  await new Promise((resolve) => setTimeout(resolve, 1100))
  assert.equal(f.liveDecoders.length, 1, 'no replacement may start while the old decoder is alive')
  const interrupted = await f.call(`/api/network-sources/${f.sourceId}/live-analysis`, f.session)
  assert.equal(interrupted.body.reason, 'delivery_interrupted')
  assert.equal(interrupted.body.metrics.reconnects, 1)
  assert.equal(interrupted.body.snapshot, undefined)
  release()
  await settled(() => f.liveDecoders.length === 2)
  first.emitFrame()
  assert.equal(job.decodedFrames, 0)
  f.liveDecoders[1].frame()
  await settled(() => job.processedFrames === 1)
  assert.equal(job.reason, 'frames_received')
})

test('stop during reconnect waits for the retiring decoder and prevents replacement', async (t) => {
  let release
  t.after(() => release?.())
  const f = await fixture(t)
  const job = await startLive(f)
  f.liveDecoders[0].stop = () =>
    new Promise((resolve) => {
      release = resolve
    })
  f.liveDecoders[0].emit('failure')
  await settled(() => !!release)
  let stopped = false
  const stop = f.app.liveAnalyses.stop(job).then(() => {
    stopped = true
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(stopped, false, 'shutdown must retain ownership until old decoder cleanup completes')
  release()
  await stop
  assert.equal(job.state, 'completed')
  assert.equal(f.app.liveAnalyses.active.size, 0)
  assert.equal(f.liveDecoders.length, 1)
  assert.equal(job.reconnectTimer, null)
})

test('canceling pending recorder startup cannot resurrect a run or strand the source reservation', async (t) => {
  let release
  t.after(() => release?.())
  let first = true
  const f = await fixture(t, {
    liveRecorderFactory: (options) => {
      const recorder = new FakeRecorder(options)
      if (first) {
        first = false
        recorder.start = () =>
          new Promise((resolve) => {
            release = resolve
          })
      }
      return recorder
    },
  })
  assert.equal(
    (
      await f.call(`/api/network-sources/${f.sourceId}/start`, {
        method: 'POST',
        ...f.session,
        body: { authorized: true },
      })
    ).status,
    200,
  )
  f.previewDecoders[0].frame()
  const path = `/api/network-sources/${f.sourceId}/live-start`
  const options = {
    method: 'POST',
    ...f.session,
    body: {
      authorized: true,
      recordingAuthorized: true,
      purpose: 'Controlled pending startup test.',
      cadenceMs: 250,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 0, y: 1 },
      ],
    },
  }
  const pending = f.call(path, options)
  await settled(() => !!release)
  assert.equal((await f.call(path, options)).status, 429)
  const job = f.app.liveAnalyses.active.get(f.sourceId)
  await f.app.liveAnalyses.stop(job)
  release()
  assert.equal((await pending).status, 409)
  assert.equal(f.liveDecoders.length, 0)
  assert.equal(job.state, 'completed')
  assert.equal(
    f.app.database.prepare('SELECT state FROM live_runs WHERE id=?').get(job.id).state,
    'completed',
  )
  assert.equal((await f.call(path, options)).status, 202)
  assert.equal(f.liveDecoders.length, 1)
})

test('failed decoder cleanup fails the live run without starting a replacement', async (t) => {
  const f = await fixture(t)
  const job = await startLive(f)
  f.liveDecoders[0].stop = async () => {
    throw new Error('controlled shutdown failure')
  }
  f.liveDecoders[0].emit('failure')
  await settled(() => !!job.stopPromise)
  await job.stopPromise
  assert.equal(job.state, 'failed')
  assert.equal(job.reason, 'decoder_shutdown_failed')
  assert.equal(job.recorder.status().state, 'stopped')
  const retry = await f.call(`/api/network-sources/${f.sourceId}/live-start`, {
    method: 'POST',
    ...f.session,
    body: { ...job.config, authorized: true, purpose: job.purpose },
  })
  assert.equal(
    retry.status,
    429,
    'unconfirmed decoder termination must retain its capacity reservation',
  )
  assert.equal(f.app.liveAnalyses.active.get(f.sourceId), job)
  assert.equal(f.liveDecoders.length, 1)
})

test('two owned sources can run bounded live analysis independently', async (t) => {
  const f = await fixture(t)
  const secondSourceId = await f.register('Second live camera')
  for (const sourceId of [f.sourceId, secondSourceId]) {
    const started = await f.call(`/api/network-sources/${sourceId}/start`, {
      method: 'POST',
      ...f.session,
      body: { authorized: true, username: '', password: '' },
    })
    assert.equal(started.status, 200)
  }
  f.previewDecoders[0].frame()
  f.previewDecoders[1].frame()
  for (const sourceId of [f.sourceId, secondSourceId]) {
    const started = await f.call(`/api/network-sources/${sourceId}/live-start`, {
      method: 'POST',
      ...f.session,
      body: {
        authorized: true,
        purpose: 'Authorized multi-camera tracking test.',
        cadenceMs: 1000,
        recordingAuthorized: true,
        polygon: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ],
      },
    })
    assert.equal(started.status, 202)
  }
  f.liveDecoders[0].frame()
  f.liveDecoders[1].frame()
  await new Promise((resolve) => setTimeout(resolve, 30))
  for (const sourceId of [f.sourceId, secondSourceId]) {
    const analysis = await f.call(`/api/network-sources/${sourceId}/live-analysis`, f.session)
    assert.equal(analysis.status, 200)
    assert.equal(analysis.body.metrics.processedFrames, 1)
    assert.equal(analysis.body.tracks.length, 1)
  }
})

test('live analysis refuses an owned lease until a fresh preview frame exists', async (t) => {
  const f = await fixture(t)
  const started = await f.call(`/api/network-sources/${f.sourceId}/start`, {
    method: 'POST',
    ...f.session,
    body: { authorized: true, username: '', password: '' },
  })
  assert.equal(started.status, 200)
  const live = await f.call(`/api/network-sources/${f.sourceId}/live-start`, {
    method: 'POST',
    ...f.session,
    body: {
      authorized: true,
      purpose: 'Authorized fresh-frame admission test.',
      cadenceMs: 250,
      recordingAuthorized: true,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
    },
  })
  assert.equal(live.status, 409)
  assert.equal(live.body.error.code, 'LIVE_STREAM_NOT_READY')
})

test('a detector deadline fails a run instead of leaving processing active forever', async (t) => {
  let detectorStarted
  const detectorReady = new Promise((resolve) => {
    detectorStarted = resolve
  })
  const f = await fixture(t, {
    semanticFactory: () => ({
      runtime: 'cpu',
      detect: async () => {
        detectorStarted()
        return new Promise(() => {})
      },
      async close() {},
    }),
  })
  const stream = await f.call(`/api/network-sources/${f.sourceId}/start`, {
    method: 'POST',
    ...f.session,
    body: { authorized: true, username: '', password: '' },
  })
  assert.equal(stream.status, 200)
  f.previewDecoders[0].frame()
  const live = await f.call(`/api/network-sources/${f.sourceId}/live-start`, {
    method: 'POST',
    ...f.session,
    body: {
      authorized: true,
      purpose: 'Authorized detector deadline test.',
      cadenceMs: 250,
      recordingAuthorized: true,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
    },
  })
  assert.equal(live.status, 202)
  f.liveDecoders[0].frame()
  await detectorReady
  await new Promise((resolve) => setTimeout(resolve, 5200))

  const analysis = await f.call(`/api/network-sources/${f.sourceId}/live-analysis`, f.session)
  assert.equal(analysis.status, 200)
  assert.equal(analysis.body.state, 'failed')
  assert.equal(analysis.body.reason, 'inference_timeout')
  assert.equal(analysis.body.metrics.processedFrames, 0)
})

test('stopping suppresses a late detector result and does not wait indefinitely for processing', async (t) => {
  let detectorStarted
  const detectorReady = new Promise((resolve) => {
    detectorStarted = resolve
  })
  let resolveDetection
  const f = await fixture(t, {
    semanticFactory: () => ({
      runtime: 'cpu',
      detect: async () => {
        detectorStarted()
        return new Promise((resolve) => {
          resolveDetection = resolve
        })
      },
      async close() {},
    }),
  })
  const stream = await f.call(`/api/network-sources/${f.sourceId}/start`, {
    method: 'POST',
    ...f.session,
    body: { authorized: true, username: '', password: '' },
  })
  assert.equal(stream.status, 200)
  f.previewDecoders[0].frame()
  const live = await f.call(`/api/network-sources/${f.sourceId}/live-start`, {
    method: 'POST',
    ...f.session,
    body: {
      authorized: true,
      purpose: 'Authorized late-result suppression test.',
      cadenceMs: 250,
      recordingAuthorized: true,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
    },
  })
  assert.equal(live.status, 202)
  f.liveDecoders[0].frame()
  await detectorReady
  const stoppedAt = performance.now()
  const stopped = await f.call(`/api/network-sources/${f.sourceId}/live-stop`, {
    method: 'POST',
    ...f.session,
    body: {},
  })
  assert.ok(performance.now() - stoppedAt < 2000)
  resolveDetection({ detections: [] })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(stopped.status, 200)
  assert.equal(stopped.body.analysis.state, 'completed')
  assert.equal(stopped.body.analysis.metrics.processedFrames, 0)
  assert.equal(stopped.body.analysis.detections.length, 0)
  assert.equal(stopped.body.analysis.snapshot, undefined)
})

test('callbacks from a replaced decoder cannot enqueue frames from an older generation', async (t) => {
  let detectorStarted
  const detectorReady = new Promise((resolve) => {
    detectorStarted = resolve
  })
  let resolveFirstDetection
  const f = await fixture(t, {
    semanticFactory: () => {
      const normal = detector()
      let calls = 0
      return {
        runtime: normal.runtime,
        async detect(input) {
          if (calls++ === 0) {
            detectorStarted()
            return new Promise((resolve) => {
              resolveFirstDetection = () => resolve(normal.detect(input))
            })
          }
          return normal.detect(input)
        },
        close: normal.close,
      }
    },
  })
  const stream = await f.call(`/api/network-sources/${f.sourceId}/start`, {
    method: 'POST',
    ...f.session,
    body: { authorized: true, username: '', password: '' },
  })
  assert.equal(stream.status, 200)
  f.previewDecoders[0].frame()
  const live = await f.call(`/api/network-sources/${f.sourceId}/live-start`, {
    method: 'POST',
    ...f.session,
    body: {
      authorized: true,
      purpose: 'Authorized decoder reconnect generation test.',
      cadenceMs: 250,
      recordingAuthorized: true,
      polygon: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
    },
  })
  assert.equal(live.status, 202)
  const first = f.liveDecoders[0]
  first.frame()
  await detectorReady
  first.emit('failure')
  await new Promise((resolve) => setTimeout(resolve, 1100))
  assert.equal(f.liveDecoders.length, 2)
  resolveFirstDetection()
  await new Promise((resolve) => setTimeout(resolve, 30))
  first.emitFrame()
  f.liveDecoders[1].frame()
  await new Promise((resolve) => setTimeout(resolve, 30))

  const analysis = await f.call(`/api/network-sources/${f.sourceId}/live-analysis`, f.session)
  assert.equal(analysis.status, 200)
  assert.equal(analysis.body.metrics.decodedFrames, 2)
  assert.equal(analysis.body.metrics.processedFrames, 1)
})
