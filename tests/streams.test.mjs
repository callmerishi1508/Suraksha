import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { request as httpRequest } from 'node:http'
import { setTimeout as pause } from 'node:timers/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/app.mjs'
import { bootstrap, provisionWorkspace, openDatabase, SCHEMA_VERSION } from '../server/database.mjs'
import { validateRtspEndpoint } from '../server/streams.mjs'
import { inspectJpeg, decoderArguments, RtspDecoder } from '../server/rtsp-decoder.mjs'

const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAEoAAQAAAAAAAAAAAAAAAAAAAAABAQAAAAAAAAAAAAAAAAAAAAAQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAIAAgDASIAAhEAAxEA/9oADAMBAAIRAxEAPwAAD//Z',
  'base64',
)
const ADMIN = {
  organization: 'Synthetic stream test',
  name: 'Test admin',
  email: 'stream@example.test',
  password: 'Synthetic-test-password-only-2026',
}
const ORIGIN = 'http://127.0.0.1:5173'
class FakeDecoder extends EventEmitter {
  constructor(options) {
    super()
    this.options = options
    this.closed = false
  }
  async stop() {
    this.closed = true
    this.emit('closed')
  }
  frame() {
    if (!this.closed) this.emit('frame', { bytes: JPEG, width: 8, height: 8 })
  }
}
async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'suraksha-stream-test-'))
  const decoders = []
  const databasePath = join(directory, 'db.sqlite')
  const app = createApp({
    databasePath,
    decoderFactory: (args) => {
      const decoder = new FakeDecoder(args)
      decoders.push(decoder)
      return decoder
    },
    ...options,
  })
  t.after(async () => {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  })
  const address = await app.listen(0)
  const ids = await bootstrap(app.database, ADMIN)
  async function call(
    path,
    { method = 'GET', body, cookie, csrf, origin = ORIGIN, headers = {} } = {},
  ) {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method,
      headers: {
        ...(origin ? { Origin: origin } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return {
      status: response.status,
      headers: response.headers,
      body: response.headers.get('content-type')?.startsWith('image/jpeg')
        ? Buffer.from(await response.arrayBuffer())
        : await response.json(),
    }
  }
  async function login(credentials = ADMIN) {
    const response = await call('/api/login', {
      method: 'POST',
      body: { email: credentials.email, password: credentials.password },
    })
    assert.equal(response.status, 200)
    return {
      cookie: response.headers.get('set-cookie').split(';')[0],
      csrf: response.body.csrfToken,
    }
  }
  const session = await login()
  const site = (
    await call('/api/sites', {
      ...session,
      method: 'POST',
      body: { name: 'Test site', region: 'Synthetic test region' },
    })
  ).body.site
  async function register(name = 'Network test camera', credentials = session, siteId = site.id) {
    return call(`/api/sites/${siteId}/network-sources`, {
      ...credentials,
      method: 'POST',
      body: {
        name,
        purpose: 'Authorized synthetic operational testing.',
        endpoint: 'rtsp://127.0.0.1:8554/test',
        authorized: true,
      },
    })
  }
  const start = (id, extra = {}) =>
    call(`/api/network-sources/${id}/start`, {
      ...session,
      method: 'POST',
      body: { authorized: true, username: '', password: '', ...extra },
    })
  return {
    app,
    directory,
    databasePath,
    ids,
    site,
    session,
    call,
    login,
    register,
    start,
    decoders,
  }
}

test('private IPv4 RTSP registration is bounded and rejects credentials, public hosts, metadata, paths and unsupported protocols', () => {
  for (const endpoint of [
    'rtsp://10.1.2.3/a',
    'rtsp://192.168.1.3:8554/a',
    'rtsp://172.16.0.1/a',
    'rtsp://127.0.0.1:554/a',
  ])
    assert.equal(validateRtspEndpoint(endpoint), endpoint)
  for (const endpoint of [
    'https://10.0.0.1/a',
    'file:///private',
    'rtsp://8.8.8.8/a',
    'rtsp://169.254.169.254/a',
    'rtsp://example.test/a',
    'rtsp://user:secret@10.0.0.1/a',
    'rtsp://10.0.0.1/a?token=secret',
    'rtsp://10.0.0.1/a#x',
    'rtsp://[::1]/a',
    'rtsp://10.0.0.1/%0a',
    'rtsp://10.0.0.1/%GG',
  ])
    assert.throws(() => validateRtspEndpoint(endpoint))
})

test('registration alone does not spawn a decoder; credential input never persists or leaks in metadata/audit', async (t) => {
  const f = await fixture(t)
  const registered = await f.register()
  assert.equal(registered.status, 201)
  assert.equal(f.decoders.length, 0)
  assert.equal((await f.register(' NETWORK TEST CAMERA ')).status, 409)
  const source = registered.body.source
  assert.deepEqual(
    Object.keys(source).sort(),
    ['id', 'siteId', 'name', 'kind', 'endpointHost', 'purpose', 'createdAt', 'createdBy'].sort(),
  )
  assert.equal(
    (await f.start(source.id, { username: 'name@test', password: ' secret / @ ' })).status,
    200,
  )
  assert.equal(decodeURIComponent(new URL(f.decoders[0].options.endpoint).password), ' secret / @ ')
  const stored =
    JSON.stringify(f.app.database.prepare('SELECT * FROM network_sources').all()) +
    JSON.stringify(f.app.database.prepare('SELECT * FROM audit').all())
  assert.ok(!stored.includes('secret / @'))
  assert.ok(!stored.includes('name@test'))
  assert.equal(
    (await f.call(`/api/sites/${f.site.id}/streams`, f.session)).body.streams[0].receivedFrames,
    0,
  )
})

test('decoded frames are scoped, measured, non-cacheable and cleared on explicit stop', async (t) => {
  const f = await fixture(t),
    source = (await f.register()).body.source
  await f.start(source.id)
  assert.equal((await f.call(`/api/network-sources/${source.id}/frame`, f.session)).status, 503)
  f.decoders[0].frame()
  const response = await f.call(`/api/network-sources/${source.id}/frame`, f.session)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('content-type'), 'image/jpeg')
  assert.ok(response.body.equals(JPEG))
  assert.equal(response.headers.get('x-frame-sequence'), '1')
  const status = (await f.call(`/api/sites/${f.site.id}/streams`, f.session)).body.streams[0]
  assert.equal(status.phase, 'live')
  assert.equal(status.width, 8)
  assert.equal(status.receivedFrames, 1)
  assert.equal(
    (
      await f.call(`/api/network-sources/${source.id}/stop`, {
        ...f.session,
        method: 'POST',
        body: {},
      })
    ).status,
    200,
  )
  assert.equal(f.decoders[0].closed, true)
  assert.equal((await f.call(`/api/network-sources/${source.id}/frame`, f.session)).status, 503)
})

test('authorization/CSRF/site isolation and live viewer reads cannot be overridden by client scope', async (t) => {
  const f = await fixture(t),
    source = (await f.register()).body.source
  assert.equal((await f.call(`/api/sites/${f.site.id}/network-sources`)).status, 401)
  assert.equal(
    (
      await f.call(`/api/network-sources/${source.id}/start`, {
        ...f.session,
        csrf: 'wrong',
        method: 'POST',
        body: { authorized: true },
      })
    ).status,
    403,
  )
  assert.equal(
    (await f.call(`/api/sites/${f.site.id}/streams?workspaceId=other`, f.session)).status,
    400,
  )
  await f.start(source.id)
  f.decoders[0].frame()
  const viewer = { ...ADMIN, email: 'viewer@example.test' }
  const viewerIds = await provisionWorkspace(f.app.database, {
    ...viewer,
    organization: 'Viewer organization',
    role: 'viewer',
  })
  f.app.database
    .prepare('INSERT INTO memberships(user_id,workspace_id,role,created_at) VALUES(?,?,?,?)')
    .run(viewerIds.userId, f.ids.workspaceId, 'viewer', new Date().toISOString())
  // Move the test session to the authorized workspace; normal HTTP has no tenant override.
  const viewerSession = await f.login(viewer)
  f.app.database
    .prepare('UPDATE sessions SET workspace_id=? WHERE user_id=?')
    .run(f.ids.workspaceId, viewerIds.userId)
  assert.equal((await f.call(`/api/network-sources/${source.id}/frame`, viewerSession)).status, 200)
  assert.equal(
    (
      await f.call(`/api/network-sources/${source.id}/stop`, {
        ...viewerSession,
        method: 'POST',
        body: {},
      })
    ).status,
    403,
  )
  const foreign = await provisionWorkspace(f.app.database, {
    ...ADMIN,
    email: 'foreign@example.test',
    organization: 'Foreign organization',
  })
  const foreignSession = await f.login({ ...ADMIN, email: 'foreign@example.test' })
  assert.ok(foreign.workspaceId !== f.ids.workspaceId)
  assert.equal(
    (await f.call(`/api/network-sources/${source.id}/frame`, foreignSession)).status,
    404,
  )
})

test('leases expire without browser cleanup, role revocation closes decoders, stale pixels are never served', async (t) => {
  let now = Date.now()
  const f = await fixture(t, { now: () => now, streamLimits: { leaseMs: 1000 } }),
    source = (await f.register()).body.source
  // This test advances a logical clock. Drive expiry cleanup explicitly so a
  // real 250 ms timer cannot race the renew request or make the result depend
  // on the host's HTTP scheduling.
  clearInterval(f.app.streams.timer)
  await f.start(source.id)
  f.decoders[0].frame()
  now += 1001
  assert.equal(
    (
      await f.call(`/api/network-sources/${source.id}/renew`, {
        ...f.session,
        method: 'POST',
        body: {},
      })
    ).status,
    409,
  )
  assert.equal(f.decoders[0].closed, true)
  assert.equal((await f.call(`/api/network-sources/${source.id}/frame`, f.session)).status, 503)
  await f.start(source.id)
  f.decoders[1].frame()
  f.app.database.prepare("UPDATE memberships SET role='viewer' WHERE user_id=?").run(f.ids.userId)
  assert.equal((await f.call(`/api/network-sources/${source.id}/frame`, f.session)).status, 503)
  const decoderClosed = once(f.decoders[1], 'closed')
  f.app.streams.watch()
  await decoderClosed
  assert.equal(f.decoders[1].closed, true)
})

test('decoder lease and registry caps apply across sources; second browser session cannot take ownership', async (t) => {
  const f = await fixture(t, { streamLimits: { maxActive: 1, maxRegistered: 2 } })
  const first = (await f.register('First camera')).body.source,
    second = (await f.register('Second camera')).body.source
  assert.equal((await f.register('Third camera')).status, 409)
  await f.start(first.id)
  assert.equal((await f.start(second.id)).status, 429)
  assert.equal((await f.start(first.id)).status, 409)
  const otherSession = await f.login()
  assert.equal(
    (
      await f.call(`/api/network-sources/${first.id}/stop`, {
        ...otherSession,
        method: 'POST',
        body: {},
      })
    ).status,
    403,
  )
})

test('schema4 structure migrates to6 without changing account/source/capture/report state and does not resume decoders', async (t) => {
  const f = await fixture(t)
  await f.app.close()
  const old = openDatabase(f.databasePath)
  old.exec(
    'DROP TABLE intelligence_evidence; DROP TABLE intelligence_event_observations; DROP TABLE intelligence_situation_events; DROP TABLE intelligence_events; DROP TABLE intelligence_observations; DROP TABLE network_capture_frames; DROP TABLE network_capture_origins; DROP TABLE derived_situations; DROP TABLE analysis_runs; DROP INDEX captures_scope; DROP TRIGGER IF EXISTS sources_rtsp_scope; DROP TABLE network_sources; DROP TRIGGER IF EXISTS live_runs_retention_snapshot_immutable; DROP INDEX IF EXISTS live_segments_retention; ALTER TABLE sites DROP COLUMN live_recording_retention_ms; ALTER TABLE live_runs DROP COLUMN recording_retention_ms; ALTER TABLE live_segments DROP COLUMN purged_at; ALTER TABLE live_segments DROP COLUMN media_state; ALTER TABLE live_segments DROP COLUMN expires_at; PRAGMA user_version = 4',
  )
  const before =
    JSON.stringify(old.prepare('SELECT * FROM users').all()) +
    JSON.stringify(
      old.prepare('SELECT id,workspace_id,name,normalized_name,region,created_at FROM sites').all(),
    )
  old.close()
  const migrated = openDatabase(f.databasePath)
  try {
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
    assert.equal(
      JSON.stringify(migrated.prepare('SELECT * FROM users').all()) +
        JSON.stringify(
          migrated
            .prepare('SELECT id,workspace_id,name,normalized_name,region,created_at FROM sites')
            .all(),
        ),
      before,
    )
    assert.equal(migrated.prepare('SELECT count(*) AS n FROM network_sources').get().n, 0)
  } finally {
    migrated.close()
  }
})

test('JPEG inspection/parser is bounded and decoder arguments cannot enable audio, shell, files or unbounded resolution', () => {
  assert.deepEqual(inspectJpeg(JPEG), { width: 8, height: 8 })
  assert.equal(inspectJpeg(Buffer.alloc(600000)), null)
  const emitter = new EventEmitter()
  emitter.buffer = Buffer.alloc(0)
  emitter.closed = false
  emitter.stop = async () => {
    emitter.closed = true
  }
  const received = []
  emitter.on('frame', (frame) => received.push(frame))
  RtspDecoder.prototype.consume.call(emitter, JPEG.subarray(0, 20))
  RtspDecoder.prototype.consume.call(emitter, Buffer.concat([JPEG.subarray(20), JPEG]))
  assert.equal(received.length, 2)
  const args = decoderArguments('rtsp://127.0.0.1/test')
  assert.ok(args.includes('-allowed_media_types'))
  assert.ok(args.includes('video'))
  assert.ok(args.includes('rtsp,tcp,rtp'))
  assert.ok(args.includes('-an'))
  assert.ok(args.includes('-nostdin'))
  assert.ok(args.includes('fps=3,scale=640:360:force_original_aspect_ratio=decrease'))
  assert.ok(!args.includes('file,http,https'))
})

test('network registration/start audit failures roll back admission without spawning or leaking a slot', async (t) => {
  const f = await fixture(t)
  f.app.database.exec(
    "CREATE TRIGGER deny_network_audit BEFORE INSERT ON audit WHEN NEW.action='network_source.registered' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END",
  )
  assert.equal((await f.register()).status, 500)
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM network_sources').get().n, 0)
  f.app.database.exec('DROP TRIGGER deny_network_audit')
  const source = (await f.register()).body.source
  f.app.database.exec(
    "CREATE TRIGGER deny_stream_audit BEFORE INSERT ON audit WHEN NEW.action='stream.requested' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END",
  )
  assert.equal((await f.start(source.id)).status, 500)
  assert.equal(f.decoders.length, 0)
  assert.equal(f.app.streams.streams.size, 0)
})

test('start authority is rechecked after a partial body arrives before any decoder is created', async (t) => {
  const f = await fixture(t),
    source = (await f.register()).body.source
  const body = JSON.stringify({ authorized: true })
  const request = httpRequest({
    hostname: '127.0.0.1',
    port: f.app.server.address().port,
    path: `/api/network-sources/${source.id}/start`,
    method: 'POST',
    headers: {
      Origin: ORIGIN,
      Cookie: f.session.cookie,
      'X-CSRF-Token': f.session.csrf,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    },
  })
  const completed = new Promise((resolve, reject) => {
    request.once('error', reject)
    request.once('response', (response) => {
      response.resume()
      response.once('end', () => resolve(response.statusCode))
    })
  })
  request.write(body.slice(0, -1))
  await pause(40)
  f.app.database.prepare("UPDATE memberships SET role='viewer' WHERE user_id=?").run(f.ids.userId)
  request.end(body.slice(-1))
  assert.equal(await completed, 403)
  assert.equal(f.decoders.length, 0)
})

test('purpose changes invalidate active pixels; concurrent starts cannot exceed the pool', async (t) => {
  const f = await fixture(t, { streamLimits: { maxActive: 1 } })
  const first = (await f.register('Concurrent first')).body.source,
    second = (await f.register('Concurrent second')).body.source
  const results = await Promise.all([f.start(first.id), f.start(second.id)])
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 429])
  assert.equal(f.decoders.length, 1)
  const active = results[0].status === 200 ? first : second
  f.decoders[0].frame()
  f.app.database
    .prepare(
      "UPDATE network_sources SET purpose='Changed authority requires new consent.' WHERE id=?",
    )
    .run(active.id)
  assert.equal((await f.call(`/api/network-sources/${active.id}/frame`, f.session)).status, 503)
  await pause(350)
  assert.equal(f.decoders[0].closed, true)
})

test('retry clears old pixels, rejects late frames, and an explicit stop prevents a pending retry', async (t) => {
  const f = await fixture(t),
    source = (await f.register()).body.source
  await f.start(source.id)
  f.decoders[0].frame()
  f.decoders[0].emit('failure')
  await pause(20)
  f.decoders[0].emit('frame', { bytes: JPEG, width: 8, height: 8 })
  assert.equal((await f.call(`/api/network-sources/${source.id}/frame`, f.session)).status, 503)
  for (let attempts = 0; attempts < 20 && f.decoders.length < 2; attempts++) await pause(100)
  assert.equal(f.decoders.length, 2)
  f.decoders[1].frame()
  assert.equal((await f.call(`/api/network-sources/${source.id}/frame`, f.session)).status, 200)
  f.decoders[1].emit('failure')
  await f.call(`/api/network-sources/${source.id}/stop`, { ...f.session, method: 'POST', body: {} })
  await pause(1100)
  assert.equal(f.decoders.length, 2)
  assert.equal(f.app.streams.streams.size, 0)
})

export { JPEG }
