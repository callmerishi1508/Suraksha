import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp } from '../server/app.mjs'
import { bootstrap, provisionWorkspace } from '../server/database.mjs'
import { CaptureWorker, WorkerBusyError } from '../server/capture-worker.mjs'
import { DEFAULT_TEST_FFMPEG } from './helpers/rtsp-fixture.mjs'

const ORIGIN = 'http://127.0.0.1:5173'
const ADMIN = {
  organization: 'Storage tests',
  name: 'Test admin',
  email: 'storage@example.test',
  password: 'Storage-test-password-only-2026',
}
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
function deferred() {
  let resolve
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}
async function fixture(t, options = {}) {
  const directory = await mkdtemp(
    join(fileURLToPath(new URL('../server/', import.meta.url)), '.api-test-storage-'),
  )
  const mediaRoot = join(directory, 'sampled-frames')
  const app = createApp({ databasePath: join(directory, 'db.sqlite'), mediaRoot, ...options })
  t.after(async () => {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  })
  const address = await app.listen(0)
  const ids = await bootstrap(app.database, ADMIN)
  const call = async (path, { method = 'GET', body, raw, cookie, csrf, headers = {} } = {}) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method,
      headers: {
        Origin: ORIGIN,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    })
    return { status: response.status, headers: response.headers, body: await response.json() }
  }
  const login = await call('/api/login', {
    method: 'POST',
    body: { email: ADMIN.email, password: ADMIN.password },
  })
  const session = {
    cookie: login.headers.get('set-cookie').split(';')[0],
    csrf: login.body.csrfToken,
  }
  const start = async (credentials = session) => {
    const site = (
      await call('/api/sites', {
        ...credentials,
        method: 'POST',
        body: { name: 'Test site', region: 'Synthetic' },
      })
    ).body.site
    const source = (
      await call(`/api/sites/${site.id}/sources`, {
        ...credentials,
        method: 'POST',
        body: { name: 'Test camera', kind: 'browser_camera' },
      })
    ).body.source
    return (
      await call(`/api/sites/${site.id}/sources/${source.id}/captures`, {
        ...credentials,
        method: 'POST',
        body: { authorized: true },
      })
    ).body.capture
  }
  const upload = (capture, credentials = session) =>
    call(`/api/captures/${capture.id}/frames`, {
      ...credentials,
      method: 'POST',
      raw: PNG,
      headers: {
        'Content-Type': 'image/png',
        'X-Frame-Sequence': '1',
        'X-Client-Captured-At': new Date().toISOString(),
      },
    })
  return { app, directory, mediaRoot, ids, session, call, start, upload }
}

test('storage health is administrator-only, read-only, no-store and rejects client-selected scope', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.call('/api/storage')).status, 401)
  const before = f.app.database.prepare('SELECT count(*) AS n FROM audit').get().n
  const result = await f.call('/api/storage', f.session)
  assert.equal(result.status, 200)
  assert.equal(result.headers.get('cache-control'), 'no-store')
  assert.deepEqual(result.body.storage.workspace, {
    retainedCaptures: 0,
    openCaptures: 0,
    storedFrames: 0,
    storedBytes: 0,
    pendingCleanupCaptures: 0,
    pendingCleanupBytes: 0,
    reservedBytes: 0,
  })
  assert.equal(result.body.storage.capacity.remainingBytes, 128 * 1024 * 1024)
  assert.equal(result.body.storage.worker.state, 'reachable')
  assert.ok(
    ['space_available', 'low_space', 'unmeasured'].includes(result.body.storage.volume.state),
  )
  assert.ok(result.body.storage.retention.lastCompletedAt)
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM audit').get().n, before)
  assert.equal((await f.call('/api/storage?workspaceId=other', f.session)).status, 400)
  assert.equal(
    (await f.call('/api/storage', { ...f.session, headers: { 'X-Workspace-Id': 'other' } })).status,
    400,
  )
  assert.equal(
    (await f.call('/api/storage', { ...f.session, method: 'POST', body: {} })).status,
    405,
  )
  f.app.database
    .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ?")
    .run(f.ids.userId)
  assert.equal((await f.call('/api/storage', f.session)).status, 403)
})

test('workspace totals follow committed frame bytes and deletion, not simulated usage', async (t) => {
  const f = await fixture(t)
  const capture = await f.start()
  assert.equal((await f.upload(capture)).status, 201)
  let storage = (await f.call('/api/storage', f.session)).body.storage
  assert.equal(storage.workspace.storedBytes, PNG.length)
  assert.equal(storage.workspace.storedFrames, 1)
  assert.equal(storage.workspace.retainedCaptures, 1)
  assert.equal(storage.workspace.openCaptures, 1)
  assert.equal(storage.capacity.remainingBytes, storage.limits.workspaceBytes - PNG.length)
  assert.equal(
    (await f.call(`/api/captures/${capture.id}/delete`, { ...f.session, method: 'POST', body: {} }))
      .status,
    200,
  )
  storage = (await f.call('/api/storage', f.session)).body.storage
  assert.equal(storage.workspace.storedBytes, 0)
  assert.equal(storage.workspace.retainedCaptures, 0)
})

test('health distinguishes reserved in-flight bytes from committed frames', async (t) => {
  const f = await fixture(t)
  const capture = await f.start()
  const entered = deferred(),
    gate = deferred()
  const original = CaptureWorker.prototype.run
  t.mock.method(CaptureWorker.prototype, 'run', async function (task) {
    if (task.op === 'stage') {
      entered.resolve()
      await gate.promise
    }
    return original.call(this, task)
  })
  const upload = f.upload(capture)
  await entered.promise
  try {
    const { storage } = (await f.call('/api/storage', f.session)).body
    assert.equal(storage.workspace.reservedBytes, PNG.length)
    assert.equal(storage.workspace.storedBytes, 0)
    assert.equal(storage.workspace.storedFrames, 0)
  } finally {
    gate.resolve()
  }
  assert.equal((await upload).status, 201)
})

test('other workspace media never enters the workspace counters or reveals identities', async (t) => {
  const f = await fixture(t)
  const capture = await f.start()
  await f.upload(capture)
  await provisionWorkspace(f.app.database, {
    ...ADMIN,
    organization: 'Private other organization',
    email: 'other@example.test',
  })
  const login = await f.call('/api/login', {
    method: 'POST',
    body: { email: 'other@example.test', password: ADMIN.password },
  })
  const other = {
    cookie: login.headers.get('set-cookie').split(';')[0],
    csrf: login.body.csrfToken,
  }
  const result = await f.call('/api/storage', other)
  assert.equal(result.status, 200)
  assert.equal(result.body.storage.workspace.storedBytes, 0)
  assert.equal(result.body.storage.workspace.storedFrames, 0)
  assert.ok(!JSON.stringify(result.body).includes(capture.id))
  assert.ok(!JSON.stringify(result.body).includes(f.directory))
  assert.ok(!JSON.stringify(result.body).includes(ADMIN.email))
})

test('authority is rechecked after the asynchronous worker probe', async (t) => {
  const f = await fixture(t)
  const entered = deferred(),
    gate = deferred()
  t.mock.method(CaptureWorker.prototype, 'run', async () => {
    entered.resolve()
    await gate.promise
    return { ok: true, volume: 'space_available' }
  })
  const response = f.call('/api/storage', f.session)
  await entered.promise
  f.app.database
    .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ?")
    .run(f.ids.userId)
  gate.resolve()
  assert.equal((await response).status, 403)
})

test('site diagnostics are scoped, read-only and reject caller-selected tenant/query/path fields', async (t) => {
  const f = await fixture(t, { ffmpegPath: DEFAULT_TEST_FFMPEG })
  const capture = await f.start()
  const path = `/api/sites/${capture.siteId}/health`
  assert.equal((await f.call(path)).status, 401)
  const before = f.app.database.prepare('SELECT count(*) AS n FROM audit').get().n
  f.app.database
    .prepare(
      'INSERT INTO sessions(token_hash,user_id,workspace_id,csrf_token,created_at,expires_at) SELECT ?,user_id,workspace_id,csrf_token,0,1 FROM sessions LIMIT 1',
    )
    .run('expired-health-test')
  assert.equal((await f.call(path, f.session)).headers.get('cache-control'), 'no-store')
  assert.ok(
    f.app.database.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get('expired-health-test'),
  )
  assert.equal((await f.call(`${path}?site=foreign`, f.session)).status, 400)
  for (const header of [
    'X-Workspace-Id',
    'X-Tenant-Id',
    'X-Organization-Id',
    'X-Path',
    'X-File-Path',
  ])
    assert.equal(
      (await f.call(path, { ...f.session, headers: { [header]: 'foreign' } })).status,
      400,
    )
  assert.equal((await f.call(path, { ...f.session, method: 'POST', body: {} })).status, 405)
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM audit').get().n, before)
  await provisionWorkspace(f.app.database, { ...ADMIN, email: 'foreign-health@example.test' })
  const login = await f.call('/api/login', {
    method: 'POST',
    body: { email: 'foreign-health@example.test', password: ADMIN.password },
  })
  const foreign = { cookie: login.headers.get('set-cookie').split(';')[0] }
  const hidden = await f.call(path, foreign)
  const unknown = await f.call('/api/sites/unknown-health-id/health', foreign)
  assert.equal(hidden.status, 404)
  assert.deepEqual(hidden.body, unknown.body)
  const beforeViewer = f.app.database.prepare('SELECT count(*) AS n FROM audit').get().n
  f.app.database.prepare("UPDATE memberships SET role='viewer' WHERE user_id=?").run(f.ids.userId)
  const viewer = await f.call(path, f.session)
  assert.equal(viewer.status, 200)
  assert.equal(viewer.body.status, 'not_measured')
  assert.deepEqual(viewer.body.storage, {
    status: 'not_exposed',
    measuredAt: null,
    reason: 'administrator_only',
  })
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM audit').get().n, beforeViewer)
})

test('site diagnostics cannot report healthy when the storage worker is unavailable or low on space', async (t) => {
  for (const condition of ['unavailable', 'low'])
    await t.test(condition, async (t) => {
      const f = await fixture(t, { ffmpegPath: DEFAULT_TEST_FFMPEG })
      const capture = await f.start()
      const original = CaptureWorker.prototype.run
      t.mock.method(CaptureWorker.prototype, 'run', function (task) {
        if (task.op !== 'health') return original.call(this, task)
        return condition === 'unavailable'
          ? Promise.resolve({ ok: false })
          : Promise.resolve({ ok: true, volume: 'low_space' })
      })
      const result = await f.call(`/api/sites/${capture.siteId}/health`, f.session)
      assert.equal(result.status, 200)
      assert.equal(result.body.status, condition === 'unavailable' ? 'unavailable' : 'degraded')
      assert.equal(
        result.body.service.status,
        condition === 'unavailable' ? 'unavailable' : 'degraded',
      )
      assert.ok(
        result.body.reasons.includes(
          condition === 'unavailable' ? 'storage_probe_unavailable' : 'host_disk_low',
        ),
      )
    })
})

test('site health rechecks authorization and site scope after the asynchronous storage probe', async (t) => {
  for (const boundary of ['role', 'session', 'site'])
    await t.test(boundary, async (t) => {
      const f = await fixture(t, { ffmpegPath: DEFAULT_TEST_FFMPEG })
      const { site } = (
        await f.call('/api/sites', {
          ...f.session,
          method: 'POST',
          body: { name: 'Probe scope race', region: 'Synthetic' },
        })
      ).body
      const foreign = await provisionWorkspace(f.app.database, {
        ...ADMIN,
        email: 'health-race@example.test',
      })
      const entered = deferred(),
        gate = deferred()
      const original = CaptureWorker.prototype.run
      t.mock.method(CaptureWorker.prototype, 'run', async function (task) {
        if (task.op !== 'health') return original.call(this, task)
        entered.resolve()
        await gate.promise
        return { ok: true, volume: 'space_available' }
      })
      const pending = f.call(`/api/sites/${site.id}/health`, f.session)
      await entered.promise
      try {
        if (boundary === 'role')
          f.app.database
            .prepare("UPDATE memberships SET role='viewer' WHERE user_id=?")
            .run(f.ids.userId)
        if (boundary === 'session')
          f.app.database.prepare('DELETE FROM sessions WHERE user_id=?').run(f.ids.userId)
        if (boundary === 'site')
          f.app.database
            .prepare('UPDATE sites SET workspace_id=? WHERE id=?')
            .run(foreign.workspaceId, site.id)
      } finally {
        gate.resolve()
      }
      const response = await pending
      assert.equal(response.status, boundary === 'role' ? 403 : boundary === 'session' ? 401 : 404)
      assert.equal(response.body.sources, undefined)
      assert.equal(response.body.storage, undefined)
    })
})

test('worker errors/low disk/capacity pressure are disclosed, not healthy placeholder metrics', async (t) => {
  for (const kind of ['unavailable', 'busy', 'low', 'unmeasured', 'budget']) {
    await t.test(kind, async (t) => {
      const f = await fixture(
        t,
        kind === 'budget'
          ? { captureLimits: { maxCaptures: 1, workspaceBytes: 100, globalBytes: 100 } }
          : {},
      )
      if (kind === 'budget') {
        const capture = await f.start()
        await f.upload(capture)
      }
      if (kind === 'unavailable')
        await rename(
          join(f.mediaRoot, '.suraksha-sampled-frames-root'),
          join(f.mediaRoot, 'marker-moved-for-test'),
        )
      if (kind === 'busy')
        t.mock.method(CaptureWorker.prototype, 'run', async () => {
          throw new WorkerBusyError()
        })
      if (kind === 'low' || kind === 'unmeasured')
        t.mock.method(CaptureWorker.prototype, 'run', async () => ({
          ok: true,
          volume: kind === 'low' ? 'low_space' : 'unmeasured',
        }))
      const result = await f.call('/api/storage', f.session)
      assert.equal(result.status, 200)
      assert.notEqual(result.body.storage.status, 'normal')
      const expected = {
        unavailable: 'storage_probe_unavailable',
        busy: 'storage_probe_unavailable',
        low: 'host_disk_low',
        unmeasured: 'host_disk_unmeasured',
        budget: 'workspace_capture_limit',
      }[kind]
      assert.ok(result.body.storage.reasons.includes(expected))
      assert.ok(!JSON.stringify(result.body).includes(f.directory))
    })
  }
})

test('health probes coalesce and cache rather than flood the worker', async (t) => {
  const f = await fixture(t)
  let probes = 0
  const original = CaptureWorker.prototype.run
  t.mock.method(CaptureWorker.prototype, 'run', function (task) {
    if (task.op === 'health') probes++
    return original.call(this, task)
  })
  const results = await Promise.all(
    Array.from({ length: 6 }, () => f.call('/api/storage', f.session)),
  )
  assert.ok(results.every((result) => result.status === 200))
  assert.equal(probes, 1)
  await f.call('/api/storage', f.session)
  assert.equal(probes, 1)
})

test('a stalled probe times out without reporting current health or queueing repeated probes', async (t) => {
  const f = await fixture(t)
  const gate = deferred()
  let probes = 0
  t.mock.method(CaptureWorker.prototype, 'run', async () => {
    probes++
    await gate.promise
    return { ok: true, volume: 'space_available' }
  })
  try {
    const responses = await Promise.all([
      f.call('/api/storage', f.session),
      f.call('/api/storage', f.session),
    ])
    assert.equal(probes, 1)
    for (const response of responses) {
      assert.equal(response.body.storage.worker.state, 'busy')
      assert.equal(response.body.storage.worker.checkedAt, null)
      assert.equal(response.body.storage.volume.state, 'unmeasured')
      assert.equal(response.body.storage.status, 'attention')
    }
  } finally {
    gate.resolve()
  }
})

test('an expired capture awaiting failed disk cleanup remains charged and visible as pending', async (t) => {
  let now = Date.now()
  const f = await fixture(t, { now: () => now, captureLimits: { retentionMs: 5000 } })
  const capture = await f.start()
  await f.upload(capture)
  const original = CaptureWorker.prototype.run
  t.mock.method(CaptureWorker.prototype, 'run', function (task) {
    return task.op === 'remove-capture'
      ? Promise.resolve({ code: 'IO_ERROR' })
      : original.call(this, task)
  })
  now += 6000
  // Trigger the existing retention path; the health read itself does not run cleanup.
  await f.call(`/api/captures/${capture.id}`, f.session)
  const { storage } = (await f.call('/api/storage', f.session)).body
  assert.equal(storage.workspace.pendingCleanupCaptures, 1)
  assert.equal(storage.workspace.pendingCleanupBytes, PNG.length)
  assert.equal(storage.workspace.storedBytes, PNG.length)
  assert.equal(storage.retention.result, 'retrying')
  assert.ok(storage.retention.lastFailedAt)
  assert.ok(storage.reasons.includes('cleanup_pending'))
})
