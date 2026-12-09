import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { createApp } from '../server/app.mjs'
import { openDatabase, bootstrap, provisionWorkspace, SCHEMA_VERSION } from '../server/database.mjs'
import { backupInstallation, restoreInstallation } from '../server/maintenance.mjs'
import { prototypePatterns, DEMO_ZONE } from '../scripts/lib/prototype-patterns.mjs'
import {
  createRtspFixture,
  rtspToolsAvailable,
  DEFAULT_TEST_FFMPEG,
} from './helpers/rtsp-fixture.mjs'
import { samplingArguments } from '../server/rtsp-decoder.mjs'

const ADMIN = {
  organization: 'Synthetic network capture',
  name: 'Sampler admin',
  email: 'sampler@example.test',
  password: 'network-capture-test-password-2026',
}
const ORIGIN = 'http://127.0.0.1:5173'
class Decoder extends EventEmitter {
  async stop() {
    this.closed = true
    this.emit('closed')
  }
  frame(bytes = prototypePatterns()[0]) {
    if (!this.closed) this.emit('frame', { bytes, width: 160, height: 90 })
  }
}
async function fixture(
  t,
  { real = false, endpoint = 'rtsp://127.0.0.1:8554/synthetic', ...options } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'suraksha-network-capture-')),
    databasePath = join(root, 'installation', 'suraksha.sqlite')
  let clock = Date.now(),
    app
  const previews = [],
    samplers = []
  const f = {
    root,
    databasePath,
    previews,
    samplers,
    tick: (ms = 1100) => {
      clock += ms
    },
  }
  f.reopen = async () => {
    await app?.close()
    app = createApp({
      databasePath,
      ffmpegPath: DEFAULT_TEST_FFMPEG,
      ...(!real
        ? {
            now: () => clock,
            decoderFactory: () => {
              const decoder = new Decoder()
              previews.push(decoder)
              return decoder
            },
            networkDecoderFactory: () => {
              const decoder = new Decoder()
              samplers.push(decoder)
              return decoder
            },
          }
        : {}),
      ...options,
    })
    f.app = app
    const address = await app.listen(0)
    f.base = `http://127.0.0.1:${address.port}`
  }
  t.after(async () => {
    await app?.close()
    await rm(root, { recursive: true, force: true })
  })
  await f.reopen()
  f.ids = await bootstrap(app.database, ADMIN)
  f.call = async (
    path,
    {
      body,
      method = body === undefined ? 'GET' : 'POST',
      session = f.session,
      csrf = session?.csrf,
      origin = ORIGIN,
      headers = {},
    } = {},
  ) => {
    const response = await fetch(f.base + path, {
      method,
      headers: {
        ...(origin ? { Origin: origin } : {}),
        ...(session ? { Cookie: session.cookie } : {}),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    return {
      status: response.status,
      body: text ? JSON.parse(text) : null,
      headers: response.headers,
    }
  }
  f.login = async (credentials = ADMIN) => {
    const response = await f.call('/api/login', {
      session: null,
      body: { email: credentials.email, password: credentials.password },
    })
    assert.equal(response.status, 200)
    return {
      cookie: response.headers.get('set-cookie').split(';')[0],
      csrf: response.body.csrfToken,
    }
  }
  f.session = await f.login()
  f.site = (
    await f.call('/api/sites', {
      body: { name: 'Network sampled source test', region: 'Synthetic loopback only' },
    })
  ).body.site
  f.source = (
    await f.call(`/api/sites/${f.site.id}/network-sources`, {
      body: {
        name: 'Synthetic RTSP camera',
        endpoint,
        purpose: 'Authorized synthetic protocol evaluation.',
        authorized: true,
      },
    })
  ).body.source
  f.startPreview = async () => {
    assert.equal(
      (
        await f.call(`/api/network-sources/${f.source.id}/start`, {
          body: { authorized: true, username: '', password: '' },
        })
      ).status,
      200,
    )
    if (!real) previews.at(-1).frame()
    else
      await until(
        async () =>
          (await f.call(`/api/sites/${f.site.id}/streams`)).body.streams[0].phase === 'live',
      )
  }
  f.start = (
    body = { authorized: true, purpose: 'Explicit authorized network PNG saving.' },
    request = {},
  ) => f.call(`/api/network-sources/${f.source.id}/capture`, { body, ...request })
  f.stop = () => f.call(`/api/network-sources/${f.source.id}/capture-stop`, { body: {} })
  f.samples = async (capture, count = 8) => {
    for (let index = 0; index < count; index++) {
      f.tick()
      previews.at(-1).frame()
      samplers.at(-1).frame(prototypePatterns()[index])
      await until(
        () =>
          app.database.prepare('SELECT frame_count FROM captures WHERE id=?').get(capture.id)
            .frame_count ===
          index + 1,
      )
    }
  }
  return f
}
async function until(condition) {
  for (let attempt = 0; attempt < 250; attempt++) {
    if (await condition()) return
    await pause(40)
  }
  assert.fail('Bounded operation did not reach expected state')
}
function expectError(response, status, code) {
  assert.equal(response.status, status, JSON.stringify(response.body))
  assert.equal(response.body.error.code, code)
}

test('separate network authorization persists true source, decoder time, PNG hashes and analysis/review linkage', async (t) => {
  const f = await fixture(t)
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM captures').get().n, 0)
  assert.equal(f.samplers.length, 0)
  assert.equal(
    (await f.call(`/api/sites/${f.site.id}/sources`)).body.sources.length,
    0,
    'RTSP must not appear as a browser camera',
  )
  expectError(await f.start(), 409, 'STREAM_NOT_READY')
  await f.startPreview()
  const started = await f.start()
  assert.equal(started.status, 201, JSON.stringify(started.body))
  const capture = started.body.capture
  assert.equal(capture.sourceKind, 'rtsp')
  assert.equal(capture.sourceId, f.source.id)
  await f.samples(capture)
  assert.equal((await f.stop()).status, 200)
  assert.equal(f.samplers[0].closed, true)
  const detail = (await f.call(`/api/captures/${capture.id}`)).body
  assert.equal(detail.capture.state, 'closed')
  assert.equal(detail.capture.timestampBasis, 'decoder_receipt')
  assert.equal(detail.frames.length, 8)
  assert.equal(detail.frames[0].clientCapturedAt, null)
  assert.ok(detail.frames[0].decoderReceivedAt)
  assert.equal(detail.frames[0].decoderSequence, 1)
  const path = join(
    f.databasePath,
    '..',
    'sampled-frames',
    capture.id,
    `${detail.frames[0].id}.png`,
  )
  assert.deepEqual(await readFile(path), prototypePatterns()[0])
  const admitted = await f.call(`/api/sites/${f.site.id}/analyses`, {
    body: {
      captureId: capture.id,
      name: 'Network zone-change review',
      purpose: 'Explicit synthetic network derivation review.',
      zone: DEMO_ZONE,
      authorized: true,
    },
  })
  assert.equal(admitted.status, 202)
  await until(
    () =>
      f.app.database.prepare('SELECT state FROM analysis_runs WHERE id=?').get(admitted.body.run.id)
        .state !== 'processing',
  )
  const run = (await f.call(`/api/analyses/${admitted.body.run.id}`)).body.run
  assert.equal(run.state, 'completed')
  assert.equal(run.sourceKind, 'rtsp')
  assert.equal(run.episodeCount, 1)
  assert.ok(run.frames[0].decoderReceivedAt)
  assert.equal(
    (
      await f.call(`/api/situations/${run.situations[0].id}/review`, {
        body: {
          state: 'investigating',
          note: 'Generated network sample reviewed.',
          expectedRevision: 0,
        },
      })
    ).status,
    200,
  )
  await f.reopen()
  assert.equal(f.app.streams.streams.size, 0)
  assert.equal(f.app.networkCaptures.active, null)
  assert.equal((await f.call(`/api/captures/${capture.id}`)).body.frames.length, 8)
  assert.equal(
    (await f.call(`/api/analyses/${run.id}`)).body.run.situations[0].reviewNote,
    'Generated network sample reviewed.',
  )
})

test('network saving rejects missing consent, unknown fields, Origin/CSRF, viewers and another lease session', async (t) => {
  const f = await fixture(t)
  await f.startPreview()
  expectError(
    await f.start({ authorized: false, purpose: 'Explicit authorized evaluation.' }),
    400,
    'AUTHORIZATION_REQUIRED',
  )
  expectError(await f.start({ authorized: true, purpose: 'short' }), 400, 'INVALID_BODY')
  expectError(
    await f.start({
      authorized: true,
      purpose: 'Explicit authorized evaluation.',
      path: 'private',
    }),
    400,
    'INVALID_BODY',
  )
  expectError(await f.start(undefined, { csrf: null }), 403, 'INVALID_CSRF')
  expectError(
    await f.start(undefined, { origin: 'https://foreign.invalid' }),
    403,
    'INVALID_ORIGIN',
  )
  expectError(await f.start(undefined, { session: await f.login() }), 403, 'CAPTURE_OWNER')
  const other = { ...ADMIN, email: 'foreign-sampler@example.test', organization: 'Foreign sampler' }
  await provisionWorkspace(f.app.database, other)
  expectError(await f.start(undefined, { session: await f.login(other) }), 404, 'NOT_FOUND')
  f.app.database.prepare("UPDATE memberships SET role='viewer' WHERE user_id=?").run(f.ids.userId)
  expectError(await f.start(), 403, 'ACCESS_DENIED')
  assert.equal(f.samplers.length, 0)
})

test('HTTP cannot inject network frames or open a network capture via browser routes; one sampler has no queue', async (t) => {
  const f = await fixture(t)
  await f.startPreview()
  const started = await f.start(),
    capture = started.body.capture
  expectError(await f.start(), 429, 'NETWORK_CAPTURE_BUSY')
  expectError(
    await f.call(`/api/sites/${f.site.id}/sources/${f.source.id}/captures`, {
      body: { authorized: true },
    }),
    409,
    'SOURCE_KIND',
  )
  expectError(await f.call(`/api/captures/${capture.id}/frames`, { body: {} }), 409, 'SOURCE_KIND')
  assert.equal(
    f.app.database.prepare('SELECT frame_count FROM captures WHERE id=?').get(capture.id)
      .frame_count,
    0,
  )
  assert.equal((await f.stop()).status, 200)
})

test('source/authority/lease ends terminate sampling without resumption or late commits', async (t) => {
  for (const reason of ['stop', 'role', 'logout', 'lease', 'purpose', 'delete'])
    await t.test(reason, async (t) => {
      const f = await fixture(t)
      await f.startPreview()
      const capture = (await f.start()).body.capture
      await f.samples(capture, 3)
      if (reason === 'stop') await f.call(`/api/network-sources/${f.source.id}/stop`, { body: {} })
      if (reason === 'role')
        f.app.database
          .prepare("UPDATE memberships SET role='viewer' WHERE user_id=?")
          .run(f.ids.userId)
      if (reason === 'logout') await f.call('/api/logout', { body: {} })
      if (reason === 'lease') f.tick(30001)
      if (reason === 'purpose')
        f.app.database
          .prepare('UPDATE network_sources SET purpose=? WHERE id=?')
          .run('Changed authorized purpose.', f.source.id)
      if (reason === 'delete')
        assert.equal((await f.call(`/api/captures/${capture.id}/delete`, { body: {} })).status, 200)
      await until(() => f.app.networkCaptures.active === null)
      assert.equal(f.samplers[0].closed, true)
      f.samplers[0].frame()
      const row = f.app.database.prepare('SELECT * FROM captures WHERE id=?').get(capture.id)
      assert.notEqual(row.state, 'open')
      assert.equal(row.frame_count, reason === 'delete' ? 0 : 3)
      assert.equal(f.samplers.length, 1)
    })
})

test('quota/deadline closes sampler; decoder/storage failure preserves honest partial state; slow writes drop delivery', async (t) => {
  await t.test('quota', async (t) => {
    const f = await fixture(t, { captureLimits: { maxFrames: 3 } })
    await f.startPreview()
    const capture = (await f.start()).body.capture
    await f.samples(capture, 3)
    await until(() => f.app.networkCaptures.active === null)
    assert.equal(
      f.app.database.prepare('SELECT state FROM captures WHERE id=?').get(capture.id).state,
      'closed',
    )
  })
  await t.test('deadline', async (t) => {
    const f = await fixture(t)
    await f.startPreview()
    const capture = (await f.start()).body.capture
    f.tick(30001)
    await until(() => f.app.networkCaptures.active === null)
    assert.notEqual(
      f.app.database.prepare('SELECT state FROM captures WHERE id=?').get(capture.id).state,
      'open',
    )
  })
  await t.test('decoder', async (t) => {
    const f = await fixture(t)
    await f.startPreview()
    const capture = (await f.start()).body.capture
    await f.samples(capture, 3)
    f.samplers[0].emit('failure')
    await until(() => f.app.networkCaptures.active === null)
    assert.equal(
      f.app.database.prepare('SELECT state FROM captures WHERE id=?').get(capture.id).state,
      'interrupted',
    )
  })
  await t.test('backpressure', async (t) => {
    const f = await fixture(t, { captureLimits: { workerDelayMs: 100 } })
    await f.startPreview()
    const capture = (await f.start()).body.capture
    f.samplers[0].frame()
    f.samplers[0].frame()
    await until(
      () =>
        f.app.database.prepare('SELECT frame_count FROM captures WHERE id=?').get(capture.id)
          .frame_count === 1,
    )
    assert.equal((await f.stop()).status, 200)
    assert.equal(
      f.app.database
        .prepare('SELECT skipped_frames FROM network_capture_origins WHERE capture_id=?')
        .get(capture.id).skipped_frames,
      1,
    )
  })
  await t.test('audit', async (t) => {
    const f = await fixture(t)
    await f.startPreview()
    const capture = (await f.start()).body.capture
    f.app.database.exec(
      "CREATE TRIGGER deny_network_frame BEFORE INSERT ON audit WHEN NEW.action='capture.frame.received' BEGIN SELECT RAISE(ABORT,'test failure'); END",
    )
    f.samplers[0].frame()
    await until(() => f.app.networkCaptures.active === null)
    assert.equal(
      f.app.database.prepare('SELECT frame_count FROM captures WHERE id=?').get(capture.id)
        .frame_count,
      0,
    )
    assert.equal(
      f.app.database.prepare('SELECT count(*) AS n FROM network_capture_frames').get().n,
      0,
    )
  })
})

test('offline network-sample recovery preserves provenance/media and never reconnects a source', async (t) => {
  const f = await fixture(t)
  await f.startPreview()
  const capture = (await f.start()).body.capture
  await f.samples(capture, 3)
  await f.stop()
  await f.app.close()
  const backup = join(f.root, 'backup'),
    restoredRoot = join(f.root, 'restored')
  await backupInstallation({
    databasePath: f.databasePath,
    output: backup,
    confirmServiceStopped: true,
  })
  await restoreInstallation({ backupDirectory: backup, output: restoredRoot })
  const app = createApp({ databasePath: join(restoredRoot, 'suraksha.sqlite') })
  await app.listen(0)
  try {
    assert.equal(
      app.database.prepare('SELECT count(*) AS n FROM network_capture_frames').get().n,
      3,
    )
    assert.equal(app.database.prepare('SELECT count(*) AS n FROM sessions').get().n, 0)
    assert.equal(app.streams.streams.size, 0)
    assert.equal(app.networkCaptures.active, null)
  } finally {
    await app.close()
  }
})

test('site health distinguishes stopped, fresh, stale and revoked network visibility', async (t) => {
  const f = await fixture(t)
  const path = `/api/sites/${f.site.id}/health`
  const stopped = (await f.call(path)).body
  assert.equal(stopped.visibility.status, 'unavailable')
  await f.startPreview()
  const live = (await f.call(path)).body
  assert.equal(live.visibility.status, 'live')
  assert.equal(live.sources.activeNetworkLeases, 1)
  f.tick(3000)
  const stale = (await f.call(path)).body
  assert.equal(stale.visibility.status, 'unavailable')
  assert.equal(stale.sources.staleNetworkLeases, 1)
  f.previews.at(-1).frame()
  assert.equal((await f.call(path)).body.visibility.status, 'live')
  f.app.database.prepare("UPDATE memberships SET role='viewer' WHERE user_id=?").run(f.ids.userId)
  const revoked = (await f.call(path)).body
  assert.equal(revoked.visibility.status, 'unavailable')
  assert.equal(revoked.sources.activeNetworkLeases, 0)
  assert.ok(revoked.sources.statuses.every((item) => item.phase !== 'live'))
})

test('sampling FFmpeg arguments are pipe-only video output with fixed 1FPS PNG resolution and no shell', () => {
  const args = samplingArguments('rtsp://127.0.0.1:8554/synthetic')
  assert.equal(args[args.indexOf('-c:v') + 1], 'png')
  assert.equal(
    args[args.indexOf('-vf') + 1],
    'fps=1,scale=640:360:force_original_aspect_ratio=decrease',
  )
  assert.ok(args.includes('-an'))
  assert.equal(args.at(-1), 'pipe:1')
})

test(
  'actual synthetic RTSP feeds produce retained PNGs that complete real analysis',
  { skip: !(await rtspToolsAvailable()), timeout: 60000 },
  async (t) => {
    const rtsp = await createRtspFixture({ count: 1 })
    t.after(() => rtsp.close())
    const f = await fixture(t, { real: true, endpoint: rtsp.urls[0] })
    await f.startPreview()
    const started = await f.start()
    assert.equal(started.status, 201, JSON.stringify(started.body))
    const capture = started.body.capture
    await until(
      () =>
        f.app.database.prepare('SELECT frame_count FROM captures WHERE id=?').get(capture.id)
          .frame_count >= 3,
    )
    assert.equal((await f.stop()).status, 200)
    const detail = (await f.call(`/api/captures/${capture.id}`)).body
    assert.ok(detail.frames[0].decoderReceivedAt)
    assert.ok(detail.frames[0].bytes > 33)
    const admitted = await f.call(`/api/sites/${f.site.id}/analyses`, {
      body: {
        captureId: capture.id,
        name: 'Real RTSP analysis',
        purpose: 'Authorized generated RTSP protocol evaluation.',
        zone: DEMO_ZONE,
        authorized: true,
      },
    })
    assert.equal(admitted.status, 202)
    await until(
      () =>
        f.app.database
          .prepare('SELECT state FROM analysis_runs WHERE id=?')
          .get(admitted.body.run.id).state !== 'processing',
    )
    assert.equal(
      (await f.call(`/api/analyses/${admitted.body.run.id}`)).body.run.state,
      'completed',
    )
  },
)

test('genuine schema6 source rebuild preserves capture, analysis and account references atomically', async (t) => {
  const f = await fixture(t)
  const browser = (
    await f.call(`/api/sites/${f.site.id}/sources`, {
      body: { name: 'Preserved browser source', kind: 'browser_camera' },
    })
  ).body.source
  const captureId = '10000000-0000-4000-8000-000000000001',
    runId = '10000000-0000-4000-8000-000000000002'
  const at = new Date().toISOString()
  f.app.database
    .prepare(
      "INSERT INTO captures(id,workspace_id,site_id,source_id,created_by,state,started_at,deadline_at,expires_at,created_at) VALUES(?,?,?,?,?,'closed',?,?,?,?)",
    )
    .run(
      captureId,
      f.ids.workspaceId,
      f.site.id,
      browser.id,
      f.ids.userId,
      at,
      at,
      '2100-01-01T00:00:00.000Z',
      at,
    )
  f.app.database
    .prepare(
      "INSERT INTO analysis_runs(id,workspace_id,site_id,capture_id,created_by,name,purpose,detector_version,config_json,frame_manifest_json,state,created_at) VALUES(?,?,?,?,?,'Preserved analysis','Preserved authorized purpose','zone-pixel-change-v1','{}','[]','failed',?)",
    )
    .run(runId, f.ids.workspaceId, f.site.id, captureId, f.ids.userId, at)
  await f.app.close()
  const old = openDatabase(f.databasePath)
  old.exec(
    "PRAGMA foreign_keys=OFF; DROP TABLE intelligence_evidence; DROP TABLE intelligence_event_observations; DROP TABLE intelligence_situation_events; DROP TABLE intelligence_events; DROP TABLE intelligence_observations; DROP TABLE network_capture_frames; DROP TABLE network_capture_origins; DROP INDEX network_sources_scope; DROP TRIGGER sources_rtsp_scope; DROP TRIGGER IF EXISTS live_runs_retention_snapshot_immutable; DROP INDEX IF EXISTS live_segments_retention; ALTER TABLE sites DROP COLUMN live_recording_retention_ms; ALTER TABLE live_runs DROP COLUMN recording_retention_ms; ALTER TABLE live_segments DROP COLUMN purged_at; ALTER TABLE live_segments DROP COLUMN media_state; ALTER TABLE live_segments DROP COLUMN expires_at; CREATE TABLE old_sources(id TEXT PRIMARY KEY,site_id TEXT NOT NULL REFERENCES sites(id),name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100),normalized_name TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind='browser_camera'),created_by TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,UNIQUE(site_id,normalized_name)) STRICT; INSERT INTO old_sources SELECT * FROM sources WHERE kind='browser_camera'; DROP TABLE sources; ALTER TABLE old_sources RENAME TO sources; CREATE UNIQUE INDEX sources_site_scope ON sources(id,site_id); PRAGMA user_version=6;",
  )
  const snapshot = (db) =>
    JSON.stringify(
      [
        'users',
        'sessions',
        'audit',
        'captures',
        'analysis_runs',
        'integrations',
        'external_reports',
      ].map((name) => db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()),
    )
  const before = snapshot(old)
  old.close()
  const migrated = openDatabase(f.databasePath)
  try {
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
    assert.equal(snapshot(migrated), before)
    assert.equal(
      migrated.prepare('SELECT source_id FROM captures WHERE id=?').get(captureId).source_id,
      browser.id,
    )
    assert.equal(
      migrated.prepare('SELECT kind FROM sources WHERE id=?').get(browser.id).kind,
      'browser_camera',
    )
    assert.equal(
      migrated.prepare('SELECT kind FROM sources WHERE id=?').get(f.source.id).kind,
      'rtsp',
    )
    assert.deepEqual(migrated.prepare('PRAGMA foreign_key_check').all(), [])
  } finally {
    migrated.close()
  }
})

test('independent sampler freshness and changed dimensions interrupt instead of reusing old frames', async (t) => {
  for (const boundary of ['no_first_frame', 'stale', 'dimensions'])
    await t.test(boundary, async (t) => {
      const f = await fixture(t)
      await f.startPreview()
      const capture = (await f.start()).body.capture
      if (boundary !== 'no_first_frame') await f.samples(capture, 3)
      if (boundary === 'dimensions')
        f.samplers[0].emit('frame', { bytes: prototypePatterns()[0], width: 159, height: 90 })
      else {
        f.tick(boundary === 'stale' ? 5100 : 10100)
        f.previews[0].frame()
      }
      await until(() => f.app.networkCaptures.active === null)
      const row = f.app.database.prepare('SELECT * FROM captures WHERE id=?').get(capture.id)
      assert.equal(row.state, 'interrupted')
      assert.equal(row.frame_count, boundary === 'no_first_frame' ? 0 : 3)
      assert.equal(
        row.close_reason,
        boundary === 'dimensions' ? 'dimensions_changed' : 'sampling_delivery_stale',
      )
    })
})

test('network start and origin audit are atomic; decoder-start error does not retain an active slot', async (t) => {
  const f = await fixture(t)
  await f.startPreview()
  f.app.database.exec(
    "CREATE TRIGGER deny_network_start BEFORE INSERT ON audit WHEN NEW.action='capture.started' BEGIN SELECT RAISE(ABORT,'test failure'); END",
  )
  assert.equal((await f.start()).status, 500)
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM captures').get().n, 0)
  assert.equal(
    f.app.database.prepare('SELECT count(*) AS n FROM network_capture_origins').get().n,
    0,
  )
  assert.equal(f.samplers.length, 0)
  assert.equal(f.app.networkCaptures.active, null)
  f.app.database.exec('DROP TRIGGER deny_network_start')
  f.app.networkCaptures.factory = () => {
    throw new Error('test startup failure')
  }
  expectError(await f.start(), 503, 'DECODER_UNAVAILABLE')
  assert.equal(f.app.networkCaptures.active, null)
  assert.equal(f.app.database.prepare('SELECT state FROM captures').get().state, 'interrupted')
})
