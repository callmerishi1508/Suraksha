import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile, symlink } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createApp } from '../server/app.mjs'
import { CaptureWorker, WorkerBusyError } from '../server/capture-worker.mjs'
import { bootstrap, openDatabase, provisionWorkspace, SCHEMA_VERSION } from '../server/database.mjs'
import { hashToken, randomToken } from '../server/credentials.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const ORIGIN = 'http://127.0.0.1:5173'
const ADMIN = {
  organization: 'Capture test organization',
  email: 'capture-admin@example.test',
  password: 'test-only-capture-password-2026',
  name: 'Capture Administrator',
}
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(ROOT, 'server', '.api-test-captures-'))
  const databasePath = join(directory, 'captures.sqlite')
  const mediaRoot = join(directory, 'owned-media')
  let app
  const result = { directory, databasePath, mediaRoot }
  t.after(async () => {
    try {
      await app?.close()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  result.reopen = async () => {
    await app?.close()
    app = createApp({ databasePath, mediaRoot, ...options })
    result.app = app
    const address = await app.listen(0)
    result.base = `http://127.0.0.1:${address.port}`
  }
  await result.reopen()
  result.ids = await bootstrap(app.database, ADMIN)
  result.call = async (
    path,
    { method = 'GET', body, raw, cookie, csrf, origin = ORIGIN, headers = {} } = {},
  ) => {
    const finalHeaders = { ...headers }
    if (origin !== null) finalHeaders.Origin = origin
    if (cookie) finalHeaders.Cookie = cookie
    if (csrf) finalHeaders['X-CSRF-Token'] = csrf
    if (body !== undefined) finalHeaders['Content-Type'] ??= 'application/json'
    const response = await fetch(`${result.base}${path}`, {
      method,
      headers: finalHeaders,
      body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
    })
    const contentType = response.headers.get('content-type') ?? ''
    const bodyValue = contentType.startsWith('image/png')
      ? Buffer.from(await response.arrayBuffer())
      : await response.text()
    return {
      status: response.status,
      headers: response.headers,
      body: Buffer.isBuffer(bodyValue) ? bodyValue : bodyValue ? JSON.parse(bodyValue) : null,
      text: Buffer.isBuffer(bodyValue) ? bodyValue.toString('latin1') : bodyValue,
    }
  }
  result.login = async (credentials = ADMIN) => {
    const response = await result.call('/api/login', {
      method: 'POST',
      body: { email: credentials.email, password: credentials.password },
    })
    assert.equal(response.status, 200, response.text)
    return {
      cookie: response.headers.get('set-cookie').split(';')[0],
      csrf: response.body.csrfToken,
    }
  }
  result.resources = async (session) => {
    const siteResponse = await result.call('/api/sites', {
      ...session,
      method: 'POST',
      body: { name: 'Capture site', region: 'Test region' },
    })
    assert.equal(siteResponse.status, 201, siteResponse.text)
    const sourceResponse = await result.call(`/api/sites/${siteResponse.body.site.id}/sources`, {
      ...session,
      method: 'POST',
      body: { name: 'Lobby camera', kind: 'browser_camera' },
    })
    assert.equal(sourceResponse.status, 201, sourceResponse.text)
    return { site: siteResponse.body.site, source: sourceResponse.body.source }
  }
  return result
}

function expectError(response, status, code) {
  assert.equal(response.status, status, response.text)
  assert.equal(response.body.error.code, code)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.ok(!response.text.includes('password'))
}

function frameHeaders(sequence, capturedAt = new Date().toISOString()) {
  return {
    'Content-Type': 'image/png',
    'X-Frame-Sequence': String(sequence),
    'X-Client-Captured-At': capturedAt,
  }
}

async function startCapture(f, session, resources) {
  const response = await f.call(
    `/api/sites/${resources.site.id}/sources/${resources.source.id}/captures`,
    { ...session, method: 'POST', body: { authorized: true } },
  )
  assert.equal(response.status, 201, response.text)
  assert.deepEqual(Object.keys(response.body).sort(), ['capture', 'limits'])
  assert.deepEqual(Object.keys(response.body.limits).sort(), [
    'durationMs',
    'maxCaptureBytes',
    'maxFrameBytes',
    'maxFrames',
    'minIntervalMs',
    'retentionMs',
  ])
  return response.body.capture
}

test('authorized sampled PNG frames persist, hash, read back, retry idempotently, and delete', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  const resources = await f.resources(session)
  const capture = await startCapture(f, session, resources)
  assert.deepEqual(capture, {
    id: capture.id,
    siteId: resources.site.id,
    sourceId: resources.source.id,
    sourceName: 'Lobby camera',
    state: 'open',
    frameCount: 0,
    totalBytes: 0,
    startedAt: capture.startedAt,
    deadlineAt: capture.deadlineAt,
    expiresAt: capture.expiresAt,
    finishedAt: null,
    createdBy: f.ids.userId,
    closeReason: null,
  })
  assert.deepEqual(
    (
      await f.call(
        `/api/sites/${resources.site.id}/sources/${resources.source.id}/captures`,
        session,
      )
    ).body.captures,
    [capture],
  )
  const clientCapturedAt = '2000-01-01T00:00:00.000Z'
  const uploaded = await f.call(`/api/captures/${capture.id}/frames`, {
    ...session,
    method: 'POST',
    raw: PNG,
    headers: frameHeaders(1, clientCapturedAt),
  })
  assert.equal(uploaded.status, 201, uploaded.text)
  assert.deepEqual(Object.keys(uploaded.body), ['frame', 'capture'])
  assert.equal(uploaded.body.frame.bytes, PNG.length)
  assert.equal(uploaded.body.frame.sha256, createHash('sha256').update(PNG).digest('hex'))
  assert.equal(uploaded.body.frame.width, 1)
  assert.equal(uploaded.body.frame.height, 1)
  assert.equal(uploaded.body.frame.clientCapturedAt, clientCapturedAt)
  const retry = await f.call(`/api/captures/${capture.id}/frames`, {
    ...session,
    method: 'POST',
    raw: PNG,
    headers: frameHeaders(1, clientCapturedAt),
  })
  assert.equal(retry.status, 200, retry.text)
  assert.deepEqual(retry.body, uploaded.body)
  const read = await f.call(`/api/captures/${capture.id}`, session)
  assert.equal(read.status, 200)
  assert.equal(read.body.frames.length, 1)
  assert.deepEqual(read.body.frames[0], uploaded.body.frame)
  const media = await f.call(
    `/api/captures/${capture.id}/frames/${uploaded.body.frame.id}`,
    session,
  )
  assert.equal(media.status, 200, media.text)
  assert.equal(media.headers.get('content-type'), 'image/png')
  assert.equal(media.headers.get('cache-control'), 'no-store')
  assert.equal(media.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(media.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.deepEqual(media.body, PNG)
  const stored = f.app.database.prepare('SELECT * FROM capture_frames').get()
  assert.equal(stored.sha256, uploaded.body.frame.sha256)
  assert.equal(f.app.database.prepare('SELECT count(*) AS count FROM audit').get().count, 5)
  const stopped = await f.call(`/api/captures/${capture.id}/stop`, {
    ...session,
    method: 'POST',
    body: {},
  })
  assert.equal(stopped.status, 200, stopped.text)
  const deleted = await f.call(`/api/captures/${capture.id}/delete`, {
    ...session,
    method: 'POST',
    body: {},
  })
  assert.equal(deleted.status, 200, deleted.text)
  assert.equal(deleted.body.capture.state, 'deleted')
  assert.equal(deleted.body.capture.frameCount, 0)
  assert.equal(
    f.app.database.prepare('SELECT count(*) AS count FROM capture_frames').get().count,
    0,
  )
  assert.deepEqual((await f.call(`/api/captures/${capture.id}`, session)).body.frames, [])
  expectError(
    await f.call(`/api/captures/${capture.id}/frames/${uploaded.body.frame.id}`, session),
    410,
    'FRAME_UNAVAILABLE',
  )
  const files = await readdir(f.mediaRoot)
  assert.deepEqual(files, ['.suraksha-sampled-frames-root'])
})

test('capture writes require authorization, CSRF, creator admin, and exact PNG frame headers', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  const resources = await f.resources(session)
  for (const body of [{ authorized: false }, {}, { authorized: true, workspaceId: 'foreign' }]) {
    expectError(
      await f.call(`/api/sites/${resources.site.id}/sources/${resources.source.id}/captures`, {
        ...session,
        method: 'POST',
        body,
      }),
      400,
      body?.authorized === true ? 'INVALID_BODY' : 'AUTHORIZATION_REQUIRED',
    )
  }
  const capture = await startCapture(f, session, resources)
  expectError(
    await f.call(`/api/captures/${capture.id}/frames`, {
      ...session,
      method: 'POST',
      raw: PNG,
      headers: frameHeaders(1),
      csrf: undefined,
    }),
    403,
    'INVALID_CSRF',
  )
  expectError(
    await f.call(`/api/captures/${capture.id}/frames`, {
      ...session,
      method: 'POST',
      raw: PNG,
      headers: { ...frameHeaders(1), 'Content-Type': 'application/octet-stream' },
    }),
    415,
    'UNSUPPORTED_MEDIA_TYPE',
  )
  expectError(
    await f.call(`/api/captures/${capture.id}/frames`, {
      ...session,
      method: 'POST',
      raw: Buffer.from('not-png'),
      headers: frameHeaders(1),
    }),
    422,
    'INVALID_FRAME',
  )
  expectError(
    await f.call(`/api/captures/${capture.id}/frames`, {
      ...session,
      method: 'POST',
      raw: PNG,
      headers: { ...frameHeaders(1), 'X-Client-Captured-At': 'not-a-date' },
    }),
    400,
    'INVALID_CLIENT_TIMESTAMP',
  )
  expectError(
    await f.call(`/api/captures/${capture.id}/frames`, {
      ...session,
      method: 'POST',
      raw: PNG,
      headers: frameHeaders(3),
    }),
    409,
    'SEQUENCE_OUT_OF_ORDER',
  )
  assert.equal(
    f.app.database.prepare('SELECT count(*) AS count FROM capture_frames').get().count,
    0,
  )
  assert.equal(
    f.app.database
      .prepare("SELECT count(*) AS count FROM audit WHERE action LIKE 'capture.frame.%'")
      .get().count,
    0,
  )
})

test('viewer and foreign workspace capture access are scoped without tenant parameters', async (t) => {
  const f = await fixture(t)
  const first = await f.login()
  const own = await f.resources(first)
  const capture = await startCapture(f, first, own)
  const otherCredentials = {
    organization: 'Other capture organization',
    email: 'other-capture@example.test',
    password: 'other-test-capture-password-2026',
    name: 'Other Capture Administrator',
  }
  const otherIds = await provisionWorkspace(f.app.database, otherCredentials)
  const second = await f.login(otherCredentials)
  const other = await f.resources(second)
  const unknown = randomUUID()
  for (const session of [second]) {
    for (const path of [
      `/api/captures/${capture.id}`,
      `/api/captures/${capture.id}/frames/no-frame`,
      `/api/sites/${own.site.id}/captures`,
      `/api/sites/${own.site.id}/sources/${own.source.id}/captures`,
    ])
      expectError(await f.call(path, session), 404, 'NOT_FOUND')
    expectError(
      await f.call(`/api/sites/${own.site.id}/sources/${own.source.id}/captures`, {
        ...session,
        method: 'POST',
        body: { authorized: true },
      }),
      404,
      'NOT_FOUND',
    )
  }
  for (const action of ['stop', 'delete']) {
    const foreign = await f.call(`/api/captures/${capture.id}/${action}`, {
      ...second,
      method: 'POST',
      body: {},
    })
    const missing = await f.call(`/api/captures/${unknown}/${action}`, {
      ...second,
      method: 'POST',
      body: {},
    })
    expectError(foreign, 404, 'NOT_FOUND')
    assert.deepEqual(foreign.body, missing.body)
  }
  expectError(await upload(f, second, capture), 404, 'NOT_FOUND')
  expectError(
    await f.call(`/api/sites/${other.site.id}/sources/${own.source.id}/captures`, {
      ...first,
      method: 'POST',
      body: { authorized: true },
    }),
    404,
    'NOT_FOUND',
  )
  assert.equal(otherIds.workspaceId, other.site.workspaceId)
  expectError(await f.call(`/api/captures/${unknown}`, first), 404, 'NOT_FOUND')
  f.app.database
    .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ?")
    .run(f.ids.userId)
  assert.equal((await f.call(`/api/captures/${capture.id}`, first)).status, 200)
  expectError(
    await f.call(`/api/captures/${capture.id}/stop`, { ...first, method: 'POST', body: {} }),
    403,
    'ACCESS_DENIED',
  )
})

test('quotas and deadline are injectable and do not fabricate frames', async (t) => {
  let timestamp = Date.now()
  const f = await fixture(t, {
    now: () => timestamp,
    captureLimits: {
      maxFrames: 1,
      maxFrameBytes: PNG.length,
      maxCaptureBytes: PNG.length,
      durationMs: 10,
      retentionMs: 20,
      minIntervalMs: 1,
    },
  })
  const session = await f.login()
  const resources = await f.resources(session)
  const capture = await startCapture(f, session, resources)
  timestamp += 11
  const late = await f.call(`/api/captures/${capture.id}/frames`, {
    ...session,
    method: 'POST',
    raw: PNG,
    headers: frameHeaders(1),
  })
  expectError(late, 409, 'CAPTURE_DEADLINE')
  const summary = await f.call(`/api/captures/${capture.id}`, session)
  assert.equal(summary.body.capture.state, 'closed')
  assert.equal(summary.body.capture.frameCount, 0)
  assert.equal(summary.body.frames.length, 0)
  assert.deepEqual(summary.body.capture.closeReason, 'deadline')
})

test('open captures recover as interrupted and v6 reopening is idempotent', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  const resources = await f.resources(session)
  const capture = await startCapture(f, session, resources)
  assert.equal(f.app.database.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
  const before = f.app.database
    .prepare(
      'SELECT id, workspace_id, site_id, source_id, created_by, state, frame_count, total_bytes FROM captures',
    )
    .all()
  await f.reopen()
  assert.equal(f.app.database.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
  assert.deepEqual(
    f.app.database
      .prepare(
        'SELECT id, workspace_id, site_id, source_id, created_by, state, frame_count, total_bytes FROM captures',
      )
      .all()
      .map((row) => ({ ...Object.fromEntries(Object.entries(row)) })),
    before.map((row) => ({ ...Object.fromEntries(Object.entries(row)), state: 'interrupted' })),
  )
  const read = await f.call(`/api/captures/${capture.id}`, session)
  assert.equal(read.body.capture.state, 'interrupted')
  expectError(
    await f.call(`/api/captures/${capture.id}/frames`, {
      ...session,
      method: 'POST',
      raw: PNG,
      headers: frameHeaders(1),
    }),
    409,
    'CAPTURE_NOT_OPEN',
  )
})

test('missing or corrupted stored media is never served as an image', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  const resources = await f.resources(session)
  const capture = await startCapture(f, session, resources)
  const uploaded = await f.call(`/api/captures/${capture.id}/frames`, {
    ...session,
    method: 'POST',
    raw: PNG,
    headers: frameHeaders(1),
  })
  const file = join(f.mediaRoot, capture.id, `${uploaded.body.frame.id}.png`)
  const original = await readFile(file)
  await writeFile(file, Buffer.from('bad'))
  const bad = await f.call(`/api/captures/${capture.id}/frames/${uploaded.body.frame.id}`, session)
  expectError(bad, 410, 'FRAME_UNAVAILABLE')
  await writeFile(file, original)
})

const upload = (
  f,
  session,
  capture,
  sequence = 1,
  bytes = PNG,
  capturedAt = '2000-01-01T00:00:00.000Z',
) =>
  f.call(`/api/captures/${capture.id}/frames`, {
    ...session,
    method: 'POST',
    raw: bytes,
    headers: frameHeaders(sequence, capturedAt),
  })
const changeCapture = (f, session, capture, action) =>
  f.call(`/api/captures/${capture.id}/${action}`, { ...session, method: 'POST', body: {} })
const auditCount = (f) => f.app.database.prepare('SELECT count(*) AS count FROM audit').get().count
const framesCount = (f) =>
  f.app.database.prepare('SELECT count(*) AS count FROM capture_frames').get().count
async function payloadFiles(root) {
  return (await readdir(root, { recursive: true })).filter((name) => /\.(png|tmp)$/.test(name))
}
async function secondSource(f, session, site) {
  const response = await f.call(`/api/sites/${site.id}/sources`, {
    ...session,
    method: 'POST',
    body: { name: `Second camera ${randomUUID()}`, kind: 'browser_camera' },
  })
  assert.equal(response.status, 201, response.text)
  return { site, source: response.body.source }
}

test('raw admission stays restricted to authenticated frame POST; Origin, CSRF, fixed/chunked limits and tenant/path rejection', async (t) => {
  const f = await fixture(t)
  const session = await f.login(),
    resources = await f.resources(session)
  const capture = await startCapture(f, session, resources)
  const path = `/api/captures/${capture.id}/frames`
  expectError(await upload(f, {}, capture), 401, 'AUTH_REQUIRED')
  for (const origin of [null, 'http://evil.test'])
    expectError(
      await f.call(path, {
        ...session,
        method: 'POST',
        raw: PNG,
        origin,
        headers: frameHeaders(1),
      }),
      403,
      'INVALID_ORIGIN',
    )
  expectError(await upload(f, session, capture, 1, Buffer.alloc(524289)), 413, 'FRAME_TOO_LARGE')
  expectError(
    await f.call(`/api/captures/${capture.id}/stop`, {
      ...session,
      method: 'POST',
      raw: ' '.repeat(16385),
      headers: { 'Content-Type': 'application/json' },
    }),
    413,
    'BODY_TOO_LARGE',
  )
  expectError(
    await f.call(path, {
      ...session,
      method: 'POST',
      raw: PNG,
      headers: { ...frameHeaders(1), 'Content-Encoding': 'gzip' },
    }),
    415,
    'UNSUPPORTED_MEDIA_TYPE',
  )
  for (const header of ['X-Workspace-Id', 'X-Path', 'X-File-Path', 'X-Tenant-Id'])
    expectError(
      await f.call(path, {
        ...session,
        method: 'POST',
        raw: PNG,
        headers: { ...frameHeaders(1), [header]: '../forbidden' },
      }),
      400,
      'INVALID_BODY',
    )
  expectError(
    await f.call(`${path}?workspaceId=other`, {
      ...session,
      method: 'POST',
      raw: PNG,
      headers: frameHeaders(1),
    }),
    400,
    'INVALID_BODY',
  )
  const chunked = await new Promise((resolve, reject) => {
    const request = httpRequest(
      `${f.base}${path}`,
      {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Cookie: session.cookie,
          'X-CSRF-Token': session.csrf,
          ...frameHeaders(1),
          'Transfer-Encoding': 'chunked',
        },
      },
      (response) => {
        const parts = []
        response.on('data', (part) => parts.push(part))
        response.on('end', () =>
          resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(parts)) }),
        )
      },
    )
    request.on('error', reject)
    request.write(Buffer.alloc(300000))
    request.end(Buffer.alloc(300000))
  })
  assert.equal(chunked.status, 413)
  assert.equal(chunked.body.error.code, 'FRAME_TOO_LARGE')
  const preflight = await f.call(path, {
    method: 'OPTIONS',
    headers: {
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers':
        'content-type,x-csrf-token,x-frame-sequence,x-client-captured-at',
    },
  })
  assert.equal(preflight.status, 204)
  assert.match(preflight.headers.get('access-control-allow-headers'), /x-frame-sequence/)
  assert.equal(framesCount(f), 0)
  assert.equal(auditCount(f), 4)
  // Raw frame route alone may accept >16KiB. Header validation intentionally does not decode.
  const large = Buffer.concat([PNG, Buffer.alloc(20000)])
  assert.equal((await upload(f, session, capture, 1, large)).status, 201)
})

test('bad PNG headers, portrait bounds, sequence conflicts and minimum successful-frame interval', async (t) => {
  let now = Date.now()
  const f = await fixture(t, { now: () => now })
  const session = await f.login(),
    resources = await f.resources(session)
  const capture = await startCapture(f, session, resources)
  for (const sequence of ['0', '-1', '31', '01', '1.0', '1e0', 'x'])
    expectError(
      await f.call(`/api/captures/${capture.id}/frames`, {
        ...session,
        method: 'POST',
        raw: PNG,
        headers: frameHeaders(sequence),
      }),
      400,
      'INVALID_SEQUENCE',
    )
  for (const timestamp of [
    '2026-02-30T00:00:00Z',
    '2026-01-01T00:00:00+00:00',
    '2026-01-01',
    'x'.repeat(80),
  ])
    expectError(
      await upload(f, session, capture, 1, PNG, timestamp),
      400,
      'INVALID_CLIENT_TIMESTAMP',
    )
  for (const [width, height] of [
    [0, 1],
    [1281, 1],
    [1000, 1000],
    [1, 1281],
  ]) {
    const bytes = Buffer.from(PNG)
    bytes.writeUInt32BE(width, 16)
    bytes.writeUInt32BE(height, 20)
    expectError(await upload(f, session, capture, 1, bytes), 422, 'INVALID_FRAME')
  }
  const ihdr = Buffer.from(PNG)
  ihdr.write('BAD!', 12)
  expectError(await upload(f, session, capture, 1, ihdr), 422, 'INVALID_FRAME')
  assert.equal(auditCount(f), 4)
  const first = await upload(f, session, capture)
  assert.equal(first.status, 201, first.text)
  expectError(
    await upload(f, session, capture, 1, PNG, '2001-01-01T00:00:00.000Z'),
    409,
    'SEQUENCE_CONFLICT',
  )
  expectError(
    await upload(f, session, capture, 1, Buffer.concat([PNG, Buffer.from([0])])),
    409,
    'SEQUENCE_CONFLICT',
  )
  expectError(await upload(f, session, capture, 3), 409, 'SEQUENCE_OUT_OF_ORDER')
  const early = await upload(f, session, capture, 2)
  expectError(early, 429, 'FRAME_INTERVAL')
  assert.equal(early.headers.get('retry-after'), '1')
  assert.equal(auditCount(f), 5)
  now += 800
  const portrait = Buffer.from(PNG)
  portrait.writeUInt32BE(720, 16)
  portrait.writeUInt32BE(1280, 20)
  assert.equal((await upload(f, session, capture, 2, portrait)).status, 201)
  const retry = await upload(f, session, capture)
  assert.equal(retry.status, 200)
  assert.deepEqual(retry.body, first.body)
  assert.equal(framesCount(f), 2)
  assert.equal(auditCount(f), 6)
})

test('frame/capture/workspace/global byte budgets and retained capture counts are bounded', async (t) => {
  for (const [name, limits, expected] of [
    ['frames', { maxFrames: 1 }, 'FRAME_QUOTA'],
    ['capture bytes', { maxCaptureBytes: PNG.length }, 'CAPTURE_BYTE_LIMIT'],
    ['workspace bytes', { workspaceBytes: PNG.length }, 'WORKSPACE_STORAGE_LIMIT'],
    ['global bytes', { globalBytes: PNG.length }, 'GLOBAL_STORAGE_LIMIT'],
  ])
    await t.test(name, async (t) => {
      let now = Date.now()
      const f = await fixture(t, { now: () => now, captureLimits: limits })
      const session = await f.login(),
        resources = await f.resources(session)
      const capture = await startCapture(f, session, resources)
      assert.equal((await upload(f, session, capture)).status, 201)
      now += 800
      expectError(
        await upload(f, session, capture, 2),
        name.includes('space') || name.includes('global') ? 507 : 409,
        expected,
      )
      assert.equal(framesCount(f), 1)
      assert.equal(auditCount(f), 5)
    })
  await t.test('metadata and one open capture per source', async (t) => {
    const f = await fixture(t, { captureLimits: { maxCaptures: 1 } })
    const session = await f.login(),
      resources = await f.resources(session)
    const capture = await startCapture(f, session, resources)
    const start = () =>
      f.call(`/api/sites/${resources.site.id}/sources/${resources.source.id}/captures`, {
        ...session,
        method: 'POST',
        body: { authorized: true },
      })
    expectError(await start(), 409, 'ACTIVE_CAPTURE')
    assert.equal((await changeCapture(f, session, capture, 'stop')).status, 200)
    const audit = auditCount(f)
    assert.equal((await changeCapture(f, session, capture, 'stop')).status, 200)
    assert.equal(auditCount(f), audit)
    expectError(await start(), 409, 'CAPTURE_LIMIT')
    assert.equal((await changeCapture(f, session, capture, 'delete')).status, 200)
    assert.equal((await start()).status, 201)
  })
})

test('concurrent uploads bound one in-flight per capture and reserve shared byte budgets', async (t) => {
  const f = await fixture(t, { captureLimits: { workerDelayMs: 150, workspaceBytes: PNG.length } })
  const session = await f.login(),
    resources = await f.resources(session)
  const first = await startCapture(f, session, resources)
  const second = await startCapture(f, session, await secondSource(f, session, resources.site))
  const results = await Promise.all([
    upload(f, session, first),
    upload(f, session, first),
    upload(f, session, second),
  ])
  assert.deepEqual(results.map((response) => response.status).sort(), [201, 429, 507])
  assert.equal(results.find((response) => response.status === 429).headers.get('retry-after'), '1')
  assert.equal(framesCount(f), 1)
  assert.equal((await payloadFiles(f.mediaRoot)).length, 1)
})

test('live role/session/source scope is rechecked after body and actual worker write; failures clean payload and audit', async (t) => {
  for (const phase of ['body', 'worker'])
    for (const change of ['role', 'session', 'source'])
      await t.test(`${phase}: ${change}`, async (t) => {
        const f = await fixture(t)
        const session = await f.login(),
          resources = await f.resources(session)
        const capture = await startCapture(f, session, resources)
        const otherSite = randomUUID()
        f.app.database
          .prepare(
            'INSERT INTO sites (id,workspace_id,name,normalized_name,region,created_at) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run(
            otherSite,
            f.ids.workspaceId,
            'Moved site',
            'moved site',
            'North',
            new Date().toISOString(),
          )
        const revoke = () => {
          if (change === 'role')
            f.app.database
              .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ?")
              .run(f.ids.userId)
          if (change === 'session')
            f.app.database
              .prepare('DELETE FROM sessions WHERE token_hash = ?')
              .run(hashToken(session.cookie.split('=')[1]))
          if (change === 'source')
            f.app.database
              .prepare('UPDATE sources SET site_id = ? WHERE id = ?')
              .run(otherSite, resources.source.id)
        }
        if (phase === 'body')
          f.app.server.once('request', (request) => request.once('data', revoke))
        else {
          const run = CaptureWorker.prototype.run
          t.mock.method(CaptureWorker.prototype, 'run', async function (task) {
            const result = await run.call(this, task)
            if (task.op === 'stage') {
              assert.equal(result.ok, true)
              revoke()
            }
            return result
          })
        }
        const response = await upload(f, session, capture)
        expectError(
          response,
          change === 'role' ? 403 : change === 'session' ? 401 : 404,
          change === 'role'
            ? 'ACCESS_DENIED'
            : change === 'session'
              ? 'AUTH_REQUIRED'
              : 'NOT_FOUND',
        )
        assert.equal(framesCount(f), 0)
        assert.equal(auditCount(f), 4)
        assert.deepEqual(await payloadFiles(f.mediaRoot), [])
      })
})

test('failed start/frame audit is atomic; failed media cleanup never claims deletion success', async (t) => {
  const f = await fixture(t)
  const session = await f.login(),
    resources = await f.resources(session)
  f.app.database.exec(
    "CREATE TRIGGER fail_start BEFORE INSERT ON audit WHEN NEW.action = 'capture.started' BEGIN SELECT RAISE(ABORT, 'private marker'); END",
  )
  const start = await f.call(
    `/api/sites/${resources.site.id}/sources/${resources.source.id}/captures`,
    { ...session, method: 'POST', body: { authorized: true } },
  )
  expectError(start, 500, 'INTERNAL_ERROR')
  assert.doesNotMatch(start.text, /private marker/)
  assert.equal(f.app.database.prepare('SELECT count(*) AS count FROM captures').get().count, 0)
  f.app.database.exec('DROP TRIGGER fail_start')
  const capture = await startCapture(f, session, resources)
  f.app.database.exec(
    "CREATE TRIGGER fail_frame BEFORE INSERT ON audit WHEN NEW.action = 'capture.frame.received' BEGIN SELECT RAISE(ABORT, 'private marker'); END",
  )
  const rejected = await upload(f, session, capture)
  expectError(rejected, 500, 'INTERNAL_ERROR')
  assert.equal(framesCount(f), 0)
  assert.equal(auditCount(f), 4)
  assert.deepEqual(await payloadFiles(f.mediaRoot), [])
  f.app.database.exec('DROP TRIGGER fail_frame')
  assert.equal((await upload(f, session, capture)).status, 201)
  const marker = join(f.mediaRoot, '.suraksha-sampled-frames-root')
  const original = await readFile(marker)
  await writeFile(marker, 'not owned')
  expectError(await changeCapture(f, session, capture, 'delete'), 500, 'MEDIA_CLEANUP_FAILED')
  assert.equal(framesCount(f), 1)
  assert.equal(auditCount(f), 5)
  await writeFile(marker, original)
  assert.equal((await changeCapture(f, session, capture, 'delete')).status, 200)
  assert.deepEqual(await payloadFiles(f.mediaRoot), [])
})

test('storage failures and HTTP backpressure remain sanitized and recover without rejected-frame mutations', async (t) => {
  const f = await fixture(t)
  const session = await f.login(),
    resources = await f.resources(session)
  const capture = await startCapture(f, session, resources)
  const originalRun = CaptureWorker.prototype.run
  const mock = t.mock.method(CaptureWorker.prototype, 'run', function (task) {
    if (task.op === 'stage') return Promise.reject(new WorkerBusyError())
    return originalRun.call(this, task)
  })
  const busy = await upload(f, session, capture)
  expectError(busy, 429, 'CAPTURE_BACKPRESSURE')
  assert.equal(busy.headers.get('retry-after'), '1')
  mock.mock.restore()
  const marker = join(f.mediaRoot, '.suraksha-sampled-frames-root')
  const original = await readFile(marker)
  await writeFile(marker, 'storage unavailable')
  expectError(await upload(f, session, capture), 507, 'FRAME_STORAGE_FAILURE')
  assert.equal(framesCount(f), 0)
  assert.equal(auditCount(f), 4)
  await writeFile(marker, original)
  await f.call(`/api/captures/${capture.id}`, session)
  assert.equal((await upload(f, session, capture)).status, 201)
})

test('retention denies media even before sweep, retries failed cleanup, removes files and leaves a tombstone', async (t) => {
  let now = Date.now()
  const f = await fixture(t, {
    now: () => now,
    captureLimits: { durationMs: 1000, retentionMs: 2000 },
  })
  const session = await f.login(),
    resources = await f.resources(session)
  const capture = await startCapture(f, session, resources)
  const uploaded = await upload(f, session, capture)
  const marker = join(f.mediaRoot, '.suraksha-sampled-frames-root'),
    original = await readFile(marker)
  await writeFile(marker, 'temporarily unavailable')
  now += 2000
  expectError(
    await f.call(`/api/captures/${capture.id}/frames/${uploaded.body.frame.id}`, session),
    410,
    'FRAME_UNAVAILABLE',
  )
  const pending = await f.call(`/api/captures/${capture.id}`, session)
  assert.equal(pending.body.capture.state, 'expired')
  assert.equal(pending.body.frames.length, 0)
  assert.equal(pending.body.capture.totalBytes, PNG.length, 'failed cleanup remains charged')
  assert.equal((await payloadFiles(f.mediaRoot)).length, 1)
  await writeFile(marker, original)
  const purged = await f.call(`/api/captures/${capture.id}`, session)
  assert.equal(purged.body.capture.totalBytes, 0)
  assert.equal(purged.body.capture.frameCount, 0)
  assert.deepEqual(await payloadFiles(f.mediaRoot), [])
})

test('deadline and retention timers run without capture requests, and restart preserves closed bytes while cleaning owned orphans', async (t) => {
  let now = Date.now()
  const f = await fixture(t, {
    now: () => now,
    captureLimits: { durationMs: 100, retentionMs: 300 },
  })
  const session = await f.login(),
    resources = await f.resources(session)
  const capture = await startCapture(f, session, resources)
  const uploaded = await upload(f, session, capture)
  now += 100
  await delay(100)
  assert.equal(
    f.app.database.prepare('SELECT state FROM captures WHERE id = ?').get(capture.id).state,
    'closed',
  )
  await f.reopen()
  const persisted = await f.call(
    `/api/captures/${capture.id}/frames/${uploaded.body.frame.id}`,
    session,
  )
  assert.deepEqual(persisted.body, PNG)
  const worker = new CaptureWorker(f.mediaRoot)
  const orphanId = randomUUID(),
    orphanFrame = randomUUID()
  try {
    assert.equal(
      (
        await worker.run({
          op: 'stage',
          captureId: orphanId,
          frameId: orphanFrame,
          bytes: PNG,
          maxBytes: 524288,
        })
      ).ok,
      true,
    )
  } finally {
    await worker.close()
  }
  const unrelated = join(f.mediaRoot, randomUUID())
  await mkdir(unrelated)
  await writeFile(join(unrelated, 'keep.txt'), 'operator data')
  await writeFile(join(f.mediaRoot, capture.id, 'keep.txt'), 'operator capture data')
  await writeFile(
    join(f.mediaRoot, capture.id, `.${randomUUID()}.${randomUUID()}.tmp`),
    'orphan temp',
  )
  await f.reopen()
  assert.equal((await payloadFiles(f.mediaRoot)).length, 1)
  assert.equal(await readFile(join(unrelated, 'keep.txt'), 'utf8'), 'operator data')
  now += 200
  await delay(100)
  assert.equal(
    f.app.database.prepare('SELECT state FROM captures WHERE id = ?').get(capture.id).state,
    'expired',
  )
  // Expiry denies reads immediately; asynchronous worker cleanup has no 100 ms SLA.
  // Observe the background timer only (no API request or manual sweep to force progress).
  const cleanupStarted = performance.now()
  while (
    !f.app.database.prepare('SELECT purged_at FROM captures WHERE id = ?').get(capture.id)
      .purged_at &&
    performance.now() - cleanupStarted < 10000
  )
    await delay(25)
  assert.ok(
    f.app.database.prepare('SELECT purged_at FROM captures WHERE id = ?').get(capture.id).purged_at,
    'background retention cleanup must complete within the bounded observation window',
  )
  t.diagnostic(
    `Observed background purge after ${Math.round(performance.now() - cleanupStarted)} ms additional wait`,
  )
  assert.deepEqual(await payloadFiles(f.mediaRoot), [])
  assert.equal(
    await readFile(join(f.mediaRoot, capture.id, 'keep.txt'), 'utf8'),
    'operator capture data',
  )
})

test('creator binding permits other admins to delete but not upload/stop; viewers can read metadata and images', async (t) => {
  const f = await fixture(t)
  const first = await f.login(),
    resources = await f.resources(first)
  const capture = await startCapture(f, first, resources)
  const uploaded = await upload(f, first, capture)
  const credentials = { ...ADMIN, email: 'capture-colleague@example.test' }
  const colleague = await provisionWorkspace(f.app.database, credentials)
  f.app.database
    .prepare('INSERT INTO memberships VALUES (?, ?, ?, ?)')
    .run(colleague.userId, f.ids.workspaceId, 'admin', new Date().toISOString())
  const second = await f.login(credentials)
  f.app.database
    .prepare('UPDATE sessions SET workspace_id = ? WHERE token_hash = ?')
    .run(f.ids.workspaceId, hashToken(second.cookie.split('=')[1]))
  expectError(await upload(f, second, capture), 403, 'ACCESS_DENIED')
  expectError(await changeCapture(f, second, capture, 'stop'), 403, 'ACCESS_DENIED')
  f.app.database
    .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ? AND workspace_id = ?")
    .run(colleague.userId, f.ids.workspaceId)
  assert.equal((await f.call(`/api/captures/${capture.id}`, second)).status, 200)
  assert.deepEqual(
    (await f.call(`/api/captures/${capture.id}/frames/${uploaded.body.frame.id}`, second)).body,
    PNG,
  )
  for (const action of ['stop', 'delete'])
    expectError(await changeCapture(f, second, capture, action), 403, 'ACCESS_DENIED')
  f.app.database
    .prepare("UPDATE memberships SET role = 'admin' WHERE user_id = ? AND workspace_id = ?")
    .run(colleague.userId, f.ids.workspaceId)
  assert.equal((await changeCapture(f, second, capture, 'delete')).status, 200)
})

test('worker queue, worker death, symlinks and failed pre-listen initialization fail safely', async (t) => {
  const f = await fixture(t)
  const worker = new CaptureWorker(f.mediaRoot, { queueLimit: 1 })
  const captureId = randomUUID()
  const task = {
    op: 'stage',
    captureId,
    frameId: randomUUID(),
    bytes: PNG,
    maxBytes: 524288,
    delayMs: 100,
  }
  const one = worker.run(task),
    two = worker.run({ ...task, frameId: randomUUID() })
  await assert.rejects(worker.run(task), WorkerBusyError)
  assert.equal((await one).ok, true)
  assert.equal((await two).ok, true)
  await worker.close()
  await assert.rejects(worker.run(task), /closed/)
  const dying = new CaptureWorker(f.mediaRoot)
  const pending = dying.run({ op: 'read', captureId, frameId: task.frameId, maxBytes: 524288 })
  const rejected = assert.rejects(pending, /worker failed/)
  await dying.worker.terminate()
  await rejected
  await assert.rejects(dying.run(task), /closed/)
  await dying.close()
  const linked = join(f.directory, 'linked-root')
  await symlink(f.mediaRoot, linked, 'junction')
  const failed = createApp({
    databasePath: join(f.directory, 'separate.sqlite'),
    mediaRoot: linked,
  })
  await assert.rejects(failed.listen(0), /initialize/)
  await failed.close()
  await failed.close()
  assert.equal((await payloadFiles(f.mediaRoot)).length, 2)
  const unsafeCapture = randomUUID()
  await symlink(f.mediaRoot, join(f.mediaRoot, unsafeCapture), 'junction')
  const safeWorker = new CaptureWorker(f.mediaRoot)
  try {
    const bad = await safeWorker.run({ ...task, captureId: unsafeCapture })
    assert.equal(bad.code, 'IO_ERROR')
    assert.equal(
      (await safeWorker.run({ op: 'remove-capture', captureId: unsafeCapture })).code,
      'IO_ERROR',
    )
    assert.equal(
      (await safeWorker.run({ op: 'remove-capture', captureId: '../escape' })).code,
      'IO_ERROR',
    )
  } finally {
    await safeWorker.close()
  }
})

// Keep a direct v2 fixture assertion separate from the v1 migration test in sources.test.mjs.
test('schema 2 data migrates to current schema 11 without losing source and session rows', async (t) => {
  const directory = await mkdtemp(join(ROOT, 'server', '.api-test-captures-v2-'))
  const path = join(directory, 'v2.sqlite')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const database = new DatabaseSync(path)
  try {
    database.exec(`
      CREATE TABLE organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
      CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
      CREATE TABLE memberships (user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, role TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(user_id, workspace_id)) STRICT;
      CREATE TABLE sites (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, name TEXT NOT NULL, normalized_name TEXT NOT NULL, region TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
      CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, csrf_token TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) STRICT;
      CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, actor_user_id TEXT NOT NULL, occurred_at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, details TEXT NOT NULL) STRICT;
      CREATE TABLE sources (id TEXT PRIMARY KEY, site_id TEXT NOT NULL, name TEXT NOT NULL, normalized_name TEXT NOT NULL, kind TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
      PRAGMA user_version = 2;
    `)
    const ids = await bootstrap(database, ADMIN)
    const siteId = randomUUID()
    const sourceId = randomUUID()
    const at = new Date().toISOString()
    database
      .prepare(
        'INSERT INTO sites (id,workspace_id,name,normalized_name,region,created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(siteId, ids.workspaceId, 'Old site', 'old site', 'North', at)
    database
      .prepare('INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(sourceId, siteId, 'Old source', 'old source', 'browser_camera', ids.userId, at)
    const token = randomToken()
    database
      .prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)')
      .run(
        hashToken(token),
        ids.userId,
        ids.workspaceId,
        randomToken(),
        Date.now(),
        Date.now() + 60_000,
      )
    const snapshot = (db) =>
      Object.fromEntries(
        [
          'organizations',
          'workspaces',
          'users',
          'memberships',
          'sites',
          'sources',
          'sessions',
          'audit',
          'sqlite_sequence',
        ].map((table) => [
          table,
          db
            .prepare(
              table === 'sites'
                ? 'SELECT id,workspace_id,name,normalized_name,region,created_at FROM sites ORDER BY rowid'
                : `SELECT * FROM ${table} ORDER BY rowid`,
            )
            .all(),
        ]),
      )
    const before = snapshot(database)
    database.close()
    const migrated = openDatabase(path)
    try {
      assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
      assert.equal(migrated.prepare('SELECT count(*) AS count FROM sources').get().count, 1)
      assert.equal(migrated.prepare('SELECT count(*) AS count FROM sessions').get().count, 1)
      assert.equal(migrated.prepare('SELECT count(*) AS count FROM captures').get().count, 0)
      assert.deepEqual(snapshot(migrated), before)
      assert.deepEqual(migrated.prepare('PRAGMA foreign_key_check').all(), [])
    } finally {
      migrated.close()
    }
    const reopened = openDatabase(path)
    assert.equal(reopened.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
    assert.deepEqual(snapshot(reopened), before)
    reopened.close()
  } finally {
    try {
      database.close()
    } catch (error) {
      void error
    }
  }
})
