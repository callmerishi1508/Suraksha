import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { request as httpRequest } from 'node:http'
import { randomUUID } from 'node:crypto'
import { createApp } from '../server/app.mjs'
import {
  openDatabase,
  bootstrap,
  provisionWorkspace,
  appendAudit,
  serializeSource,
  SCHEMA_VERSION,
} from '../server/database.mjs'
import { hashToken, randomToken } from '../server/credentials.mjs'
import { SESSION_COOKIE } from '../server/config.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const ORIGIN = 'http://127.0.0.1:5173'
const ADMIN = {
  organization: 'Registry test organization',
  email: 'registry-admin@example.test',
  password: 'test-only-source-password-2026',
  name: 'Registry Administrator',
}
const VALID = { name: 'Lobby camera', kind: 'browser_camera' }
const sourcePath = (siteId) => `/api/sites/${siteId}/sources`

// Frozen v1 schema: migration coverage must not construct v1 using the new migrator.
const V1_SCHEMA = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE organizations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100),
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100),
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE memberships (
    user_id TEXT NOT NULL REFERENCES users(id),
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    role TEXT NOT NULL CHECK(role IN ('admin', 'viewer')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, workspace_id)
  ) STRICT;
  CREATE TABLE sites (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100),
    normalized_name TEXT NOT NULL,
    region TEXT NOT NULL CHECK(length(region) BETWEEN 2 AND 120),
    created_at TEXT NOT NULL,
    UNIQUE(workspace_id, normalized_name)
  ) STRICT;
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
    csrf_token TEXT NOT NULL, created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK(expires_at > created_at),
    FOREIGN KEY (user_id, workspace_id) REFERENCES memberships(user_id, workspace_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX sessions_expiry ON sessions(expires_at);
  CREATE INDEX sessions_user ON sessions(user_id, created_at);
  CREATE TABLE audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    actor_user_id TEXT NOT NULL REFERENCES users(id),
    occurred_at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
    target TEXT NOT NULL, details TEXT NOT NULL
  ) STRICT;
  CREATE INDEX audit_workspace_latest ON audit(workspace_id, occurred_at DESC, id DESC);
  CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit
  BEGIN SELECT RAISE(ABORT, 'Audit records are append-only'); END;
  CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit
  BEGIN SELECT RAISE(ABORT, 'Audit records are append-only'); END;
  PRAGMA user_version = 1;
`

async function fixture(t, options = {}, prepare) {
  // No default installation or fixed port: every app/database belongs to this test.
  const directory = await mkdtemp(join(ROOT, 'server', '.api-test-sources-'))
  const databasePath = join(directory, 'registry.sqlite')
  const result = { directory, databasePath }
  let app
  t.after(async () => {
    try {
      await app?.close()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  if (prepare) result.ids = await prepare(databasePath)
  result.reopen = async () => {
    await app?.close()
    app = createApp({ databasePath, ...options })
    result.app = app
    const address = await app.listen(0)
    assert.equal(address.address, '127.0.0.1')
    result.base = `http://127.0.0.1:${address.port}`
  }
  await result.reopen()
  if (!prepare) result.ids = await bootstrap(app.database, ADMIN)
  result.call = async (
    path,
    { method = 'GET', body, raw, cookie, csrf, origin = ORIGIN, headers = {} } = {},
  ) => {
    const finalHeaders = { ...headers }
    if (origin !== null) finalHeaders.Origin = origin
    if (cookie) finalHeaders.Cookie = cookie
    if (csrf) finalHeaders['X-CSRF-Token'] = csrf
    if (body !== undefined || raw !== undefined) finalHeaders['Content-Type'] ??= 'application/json'
    const response = await fetch(`${result.base}${path}`, {
      method,
      headers: finalHeaders,
      body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    return {
      status: response.status,
      headers: response.headers,
      body: text ? JSON.parse(text) : null,
      text,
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
  result.site = async (session, name = 'Registry site') => {
    const response = await result.call('/api/sites', {
      ...session,
      method: 'POST',
      body: { name, region: 'Test region' },
    })
    assert.equal(response.status, 201, response.text)
    return response.body.site
  }
  result.register = (siteId, session, body = VALID) =>
    result.call(sourcePath(siteId), { ...session, method: 'POST', body })
  return result
}

function expectError(response, status, code) {
  assert.equal(response.status, status, response.text)
  assert.deepEqual(Object.keys(response.body), ['error'])
  assert.deepEqual(Object.keys(response.body.error).sort(), ['code', 'message'])
  assert.equal(response.body.error.code, code)
  assert.equal(typeof response.body.error.message, 'string')
  assert.ok(!response.text.includes(ADMIN.password))
  assert.equal(response.headers.get('cache-control'), 'no-store')
}

const V1_TABLES = [
  'organizations',
  'workspaces',
  'users',
  'memberships',
  'sites',
  'sessions',
  'audit',
  'sqlite_sequence',
]
function snapshot(database, tables = V1_TABLES) {
  return Object.fromEntries(
    tables.map((table) => [
      table,
      database
        .prepare(
          table === 'sites'
            ? 'SELECT id,workspace_id,name,normalized_name,region,created_at FROM sites ORDER BY rowid'
            : `SELECT * FROM ${table} ORDER BY rowid`,
        )
        .all(),
    ]),
  )
}

function counts(database) {
  return Object.fromEntries(
    ['sources', 'audit'].map((table) => [
      table,
      database.prepare(`SELECT count(*) AS count FROM ${table}`).get().count,
    ]),
  )
}

test('v1 reopening migrates to v6 without changing accounts, sites, sessions or audit; repeat opens are idempotent', async (t) => {
  let before
  let session
  let existingSiteId
  const f = await fixture(t, {}, async (path) => {
    const database = new DatabaseSync(path)
    try {
      database.exec(V1_SCHEMA)
      const ids = await bootstrap(database, ADMIN)
      const timestamp = Date.now()
      const createdAt = new Date(timestamp).toISOString()
      existingSiteId = randomUUID()
      database
        .prepare(
          'INSERT INTO sites (id,workspace_id,name,normalized_name,region,created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(existingSiteId, ids.workspaceId, 'Existing site', 'existing site', 'West', createdAt)
      const token = randomToken()
      const csrf = randomToken()
      database
        .prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)')
        .run(hashToken(token), ids.userId, ids.workspaceId, csrf, timestamp, timestamp + 60_000)
      session = { cookie: `${SESSION_COOKIE}=${token}`, csrf }
      appendAudit(database, {
        workspaceId: ids.workspaceId,
        userId: ids.userId,
        occurredAt: createdAt,
        actor: ADMIN.name,
        action: 'site.created',
        target: 'Existing site',
        details: 'Existing v1 audit entry.',
      })
      assert.equal(database.prepare('PRAGMA user_version').get().user_version, 1)
      before = snapshot(database)
      return ids
    } finally {
      database.close()
    }
  })
  for (let open = 0; open < 3; open++) {
    if (open) await f.reopen()
    assert.equal(f.app.database.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
    assert.deepEqual(snapshot(f.app.database), before)
    assert.deepEqual(f.app.database.prepare('PRAGMA foreign_key_check').all(), [])
    assert.deepEqual((await f.call(sourcePath(existingSiteId), session)).body, { sources: [] })
    assert.equal((await f.call('/api/session', session)).body.authenticated, true)
    assert.throws(() => f.app.database.exec("UPDATE audit SET target = 'changed'"), /append-only/)
    assert.throws(() => f.app.database.exec('DELETE FROM audit'), /append-only/)
  }
  const created = await f.register(existingSiteId, session)
  assert.equal(created.status, 201, created.text)
  assert.deepEqual((await f.call(sourcePath(existingSiteId), await f.login())).body.sources, [
    created.body.source,
  ])
})

test('newer schemas are rejected without changing their version or data', async (t) => {
  const f = await fixture(t)
  const before = snapshot(f.app.database, [...V1_TABLES, 'sources'])
  f.app.database.exec('PRAGMA user_version = 12')
  await f.app.close()
  assert.throws(() => openDatabase(f.databasePath), /newer than this server supports/)
  const database = new DatabaseSync(f.databasePath)
  try {
    assert.equal(database.prepare('PRAGMA user_version').get().user_version, 12)
    assert.deepEqual(snapshot(database, [...V1_TABLES, 'sources']), before)
  } finally {
    database.close()
  }
})

test('a conflicting v1 migration fails atomically rather than relabeling or deleting existing data', async (t) => {
  const f = await fixture(t)
  // An unexpected v1 table must not be silently accepted as the v2 registry schema.
  f.app.database.exec(`DROP TABLE sources;
    CREATE TABLE sources (legacy_value TEXT);
    INSERT INTO sources VALUES ('preserve this value');
    PRAGMA user_version = 1;`)
  const before = snapshot(f.app.database, [...V1_TABLES, 'sources'])
  await f.app.close()
  assert.throws(() => openDatabase(f.databasePath), /sources already exists/)
  const database = new DatabaseSync(f.databasePath)
  try {
    assert.equal(database.prepare('PRAGMA user_version').get().user_version, 1)
    assert.deepEqual(snapshot(database, [...V1_TABLES, 'sources']), before)
  } finally {
    database.close()
  }
})

test('source registration returns only registry metadata, appends a truthful event, and survives restart', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  const site = await f.site(session)
  assert.deepEqual((await f.call(sourcePath(site.id), session)).body, { sources: [] })
  const response = await f.register(site.id, session, {
    name: '  Lobby  camera  ',
    kind: 'browser_camera',
  })
  assert.equal(response.status, 201, response.text)
  const source = response.body.source
  assert.deepEqual(Object.keys(response.body), ['source'])
  assert.deepEqual(Object.keys(source).sort(), [
    'createdAt',
    'createdBy',
    'id',
    'kind',
    'name',
    'siteId',
  ])
  assert.match(source.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(source.siteId, site.id)
  assert.equal(source.name, 'Lobby  camera')
  assert.equal(source.kind, 'browser_camera')
  assert.equal(source.createdBy, ADMIN.name)
  assert.equal(new Date(source.createdAt).toISOString(), source.createdAt)
  const stored = f.app.database.prepare('SELECT * FROM sources WHERE id = ?').get(source.id)
  assert.deepEqual(Object.keys(stored).sort(), [
    'created_at',
    'created_by',
    'id',
    'kind',
    'name',
    'normalized_name',
    'site_id',
  ])
  assert.equal(stored.normalized_name, 'lobby camera')
  assert.equal(stored.created_by, f.ids.userId)
  assert.deepEqual(serializeSource({ ...stored, created_by_name: ADMIN.name }), source)
  const events = (await f.call('/api/audit', session)).body.events
  assert.equal(events.length, 3)
  assert.equal(events[0].action, 'source.registered')
  assert.equal(events[0].actor, ADMIN.name)
  assert.equal(events[0].target, source.name)
  assert.equal(events[0].occurredAt, source.createdAt)
  assert.equal(
    events[0].details,
    `Registered browser_camera source ${source.id} for site ${site.id}.`,
  )
  assert.doesNotMatch(events[0].details, /connected|online|healthy/i)
  await f.reopen()
  const readback = await f.call(sourcePath(site.id), session)
  assert.equal(readback.status, 200)
  assert.deepEqual(readback.body, { sources: [source] })
  assert.deepEqual((await f.call('/api/audit', session)).body.events, events)
  // createdBy is explicitly a current display name; the audit retains its actor snapshot.
  f.app.database
    .prepare('UPDATE users SET name = ? WHERE id = ?')
    .run('Renamed Admin', f.ids.userId)
  assert.equal(
    (await f.call(sourcePath(site.id), session)).body.sources[0].createdBy,
    'Renamed Admin',
  )
  assert.equal((await f.call('/api/audit', session)).body.events[0].actor, ADMIN.name)
})

test('source GET is read-only for viewers, including expired sessions and unknown sites', async (t) => {
  let timestamp = Date.now()
  const f = await fixture(t, { now: () => timestamp, sessionTtlMs: 1000 })
  const session = await f.login()
  const site = await f.site(session)
  assert.equal((await f.register(site.id, session)).status, 201)
  f.app.database
    .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ?")
    .run(f.ids.userId)
  // Leave an already-expired session in storage: GET must not prune it.
  f.app.database
    .prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)')
    .run(hashToken(randomToken()), f.ids.userId, f.ids.workspaceId, randomToken(), 1, 2)
  const before = snapshot(f.app.database, [...V1_TABLES, 'sources'])
  const changes = f.app.database.prepare('SELECT total_changes() AS count').get().count
  f.app.database.exec('PRAGMA query_only = ON')
  try {
    const response = await f.call(sourcePath(site.id), { cookie: session.cookie, origin: null })
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.sources.length, 1)
    expectError(await f.call(sourcePath(randomUUID()), session), 404, 'NOT_FOUND')
    timestamp += 1000
    const expired = await f.call(sourcePath(site.id), session)
    expectError(expired, 401, 'AUTH_REQUIRED')
    assert.match(expired.headers.get('set-cookie'), /Max-Age=0/)
    assert.equal(f.app.database.prepare('SELECT total_changes() AS count').get().count, changes)
    assert.deepEqual(snapshot(f.app.database, [...V1_TABLES, 'sources']), before)
  } finally {
    f.app.database.exec('PRAGMA query_only = OFF')
  }
})

test('source requests enforce authentication, exact Origin/Host, session-bound CSRF and live admin role', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  const second = await f.login()
  const site = await f.site(session)
  const path = sourcePath(site.id)
  expectError(await f.call(path), 401, 'AUTH_REQUIRED')
  expectError(await f.register(site.id, {}), 401, 'AUTH_REQUIRED')
  const invalidSession = { cookie: `${SESSION_COOKIE}=${'a'.repeat(43)}` }
  expectError(await f.call(path, invalidSession), 401, 'AUTH_REQUIRED')
  expectError(await f.register(site.id, invalidSession), 401, 'AUTH_REQUIRED')
  for (const csrf of [undefined, 'wrong-token', second.csrf]) {
    expectError(await f.register(site.id, { cookie: session.cookie, csrf }), 403, 'INVALID_CSRF')
  }
  for (const origin of [null, 'null', 'http://evil.test', `${ORIGIN}/`]) {
    expectError(
      await f.call(path, { ...session, method: 'POST', body: VALID, origin }),
      403,
      'INVALID_ORIGIN',
    )
  }
  expectError(await f.call(path, { ...session, origin: 'http://evil.test' }), 403, 'INVALID_ORIGIN')
  const badHost = await new Promise((resolve, reject) => {
    const request = httpRequest(
      `${f.base}${path}`,
      {
        method: 'POST',
        headers: {
          Host: 'evil.test',
          Origin: ORIGIN,
          Cookie: session.cookie,
          'X-CSRF-Token': session.csrf,
          'Content-Type': 'application/json',
        },
      },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () =>
          resolve({
            status: response.statusCode,
            body: JSON.parse(Buffer.concat(chunks).toString()),
          }),
        )
      },
    )
    request.on('error', reject)
    request.end(JSON.stringify(VALID))
  })
  assert.equal(badHost.status, 403)
  assert.equal(badHost.body.error.code, 'INVALID_HOST')
  f.app.database
    .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ?")
    .run(f.ids.userId)
  assert.equal((await f.call(path, session)).status, 200)
  expectError(
    await f.call(path, {
      ...session,
      method: 'POST',
      body: VALID,
      headers: { 'X-Role': 'admin' },
    }),
    403,
    'ACCESS_DENIED',
  )
  assert.deepEqual(counts(f.app.database), { sources: 0, audit: 2 })
})

test('foreign and unknown sites have the same GET/POST response and cannot expose or change another workspace', async (t) => {
  const f = await fixture(t)
  const other = { ...ADMIN, email: 'other-registry@example.test', name: 'Other Administrator' }
  const otherIds = await provisionWorkspace(f.app.database, other)
  const first = await f.login()
  const second = await f.login(other)
  const ownSite = await f.site(first)
  const foreignSite = await f.site(second)
  const own = await f.register(ownSite.id, first)
  const foreign = await f.register(foreignSite.id, second)
  assert.equal(own.status, 201)
  assert.equal(foreign.status, 201)
  const before = snapshot(f.app.database, [...V1_TABLES, 'sources'])
  for (const [session, site] of [
    [first, foreignSite],
    [second, ownSite],
  ]) {
    for (const method of ['GET', 'POST']) {
      const options = { ...session, method, ...(method === 'POST' ? { body: VALID } : {}) }
      const unknown = await f.call(sourcePath(randomUUID()), options)
      expectError(unknown, 404, 'NOT_FOUND')
      const denied = await f.call(sourcePath(site.id), options)
      expectError(denied, 404, 'NOT_FOUND')
      assert.deepEqual(denied.body, unknown.body)
      expectError(
        await f.call(sourcePath(encodeURIComponent("x' OR '1'='1")), options),
        404,
        'NOT_FOUND',
      )
    }
  }
  assert.deepEqual(snapshot(f.app.database, [...V1_TABLES, 'sources']), before)
  const injected = await f.call(
    `${sourcePath(foreignSite.id)}?workspaceId=${otherIds.workspaceId}`,
    {
      ...first,
      headers: { 'X-Workspace-Id': otherIds.workspaceId },
    },
  )
  expectError(injected, 404, 'NOT_FOUND')
  assert.deepEqual((await f.call(sourcePath(ownSite.id), first)).body, {
    sources: [own.body.source],
  })
  assert.deepEqual((await f.call(sourcePath(foreignSite.id), second)).body, {
    sources: [foreign.body.source],
  })
  const ownAudit = (await f.call('/api/audit', first)).body.events
  assert.equal(ownAudit.filter((event) => event.action === 'source.registered').length, 1)
  assert.ok(ownAudit.every((event) => event.actor === ADMIN.name))
  // Organization sharing still does not grant membership in another workspace.
  f.app.database
    .prepare('UPDATE workspaces SET organization_id = ? WHERE id = ?')
    .run(f.ids.organizationId, otherIds.workspaceId)
  for (const method of ['GET', 'POST']) {
    expectError(
      await f.call(sourcePath(foreignSite.id), {
        ...first,
        method,
        ...(method === 'POST' ? { body: VALID } : {}),
      }),
      404,
      'NOT_FOUND',
    )
  }
})

test('normalized duplicates conflict only within the same site, including concurrent requests', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  const first = await f.site(session, 'First site')
  const second = await f.site(session, 'Second site')
  assert.equal(
    (await f.register(first.id, session, { ...VALID, name: ' Lobby  Camera ' })).status,
    201,
  )
  for (const name of ['lobby camera', ' LOBBY CAMERA ', 'ＬＯＢＢＹ ＣＡＭＥＲＡ']) {
    expectError(await f.register(first.id, session, { ...VALID, name }), 409, 'SOURCE_EXISTS')
  }
  assert.equal((await f.register(second.id, session)).status, 201)
  const responses = await Promise.all(
    [1, 2].map(() => f.register(first.id, session, { ...VALID, name: 'Concurrent camera' })),
  )
  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409])
  assert.equal((await f.call(sourcePath(first.id), session)).body.sources.length, 2)
  assert.equal((await f.call(sourcePath(second.id), session)).body.sources.length, 1)
  assert.deepEqual(counts(f.app.database), { sources: 3, audit: 6 })
})

test('source payloads reject malformed fields, unsupported kinds and device/connection metadata', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  const site = await f.site(session)
  for (const body of [
    null,
    [],
    'text',
    42,
    {},
    { name: VALID.name },
    { kind: VALID.kind },
    ...['', ' ', 'x', 'a'.repeat(101), 42, null, ['camera'], 'Bad\u0000name', '\ud800x'].map(
      (name) => ({ ...VALID, name }),
    ),
    ...[
      'rtsp',
      'file',
      'url',
      'browser',
      'BROWSER_CAMERA',
      'browser_camera ',
      '',
      null,
      1,
      ['browser_camera'],
    ].map((kind) => ({ ...VALID, kind })),
    ...[
      'url',
      'credentials',
      'rawFrames',
      'deviceId',
      'fingerprint',
      'health',
      'status',
      'siteId',
      'workspaceId',
      'createdBy',
      'createdAt',
      'id',
      'role',
    ].map((field) => ({ ...VALID, [field]: 'forbidden' })),
  ]) {
    expectError(await f.register(site.id, session, body), 400, 'INVALID_BODY')
  }
  for (const raw of ['', '{', '{"name":"Camera",}']) {
    expectError(
      await f.call(sourcePath(site.id), { ...session, method: 'POST', raw }),
      400,
      'INVALID_JSON',
    )
  }
  expectError(
    await f.call(sourcePath(site.id), {
      ...session,
      method: 'POST',
      body: VALID,
      headers: { 'Content-Type': 'text/plain' },
    }),
    415,
    'UNSUPPORTED_MEDIA_TYPE',
  )
  assert.deepEqual(counts(f.app.database), { sources: 0, audit: 2 })
  for (const name of ['xy', 'z'.repeat(100), '📷'.repeat(100)]) {
    assert.equal((await f.register(site.id, session, { ...VALID, name })).status, 201)
  }
})

test('source routes advertise GET and POST in OPTIONS and reject unsupported methods', async (t) => {
  const f = await fixture(t)
  const path = sourcePath(randomUUID())
  for (const method of ['GET', 'POST']) {
    const response = await f.call(path, {
      method: 'OPTIONS',
      headers: {
        'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': 'content-type,x-csrf-token',
      },
    })
    assert.equal(response.status, 204)
    assert.equal(response.headers.get('access-control-allow-methods'), 'GET, POST')
    assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN)
    assert.equal(response.headers.get('access-control-allow-credentials'), 'true')
  }
  for (const headers of [
    { 'Access-Control-Request-Method': 'DELETE' },
    { 'Access-Control-Request-Method': 'GET, POST' },
    { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-role' },
    {},
  ]) {
    expectError(await f.call(path, { method: 'OPTIONS', headers }), 403, 'INVALID_PREFLIGHT')
  }
  expectError(await f.call(path, { method: 'OPTIONS', origin: null }), 403, 'INVALID_ORIGIN')
  for (const method of ['PUT', 'PATCH', 'DELETE', 'HEAD']) {
    const response = await f.call(path, { method })
    assert.equal(response.status, 405)
    assert.equal(response.headers.get('allow'), 'GET, POST, OPTIONS')
    if (method !== 'HEAD') expectError(response, 405, 'METHOD_NOT_ALLOWED')
  }
})

test('failed source audit insertion rolls back the source and suppresses database details', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  const site = await f.site(session)
  const before = snapshot(f.app.database, [...V1_TABLES, 'sources'])
  f.app.database.exec(`CREATE TRIGGER test_source_audit_failure BEFORE INSERT ON audit
    WHEN NEW.action = 'source.registered'
    BEGIN SELECT RAISE(ABORT, 'private source audit failure marker'); END;`)
  const response = await f.register(site.id, session)
  expectError(response, 500, 'INTERNAL_ERROR')
  assert.ok(!response.text.includes('private source audit failure marker'))
  assert.deepEqual(snapshot(f.app.database, [...V1_TABLES, 'sources']), before)
  assert.deepEqual((await f.call(sourcePath(site.id), session)).body, { sources: [] })
  f.app.database.exec('DROP TRIGGER test_source_audit_failure')
  assert.equal((await f.register(site.id, session)).status, 201)
  assert.deepEqual(counts(f.app.database), { sources: 1, audit: 3 })
})

test('source writes recheck authority and site scope after the asynchronous body read', async (t) => {
  for (const change of [
    'expire',
    'revoke',
    'downgrade',
    'remove membership',
    'move site',
    'move session',
  ]) {
    await t.test(change, async (t) => {
      let timestamp = Date.now()
      const f = await fixture(t, { now: () => timestamp, sessionTtlMs: 1000 })
      const session = await f.login()
      const site = await f.site(session)
      if (change === 'move site' || change === 'move session') {
        f.app.database
          .prepare('INSERT INTO workspaces VALUES (?, ?, ?, ?)')
          .run(
            'other-workspace',
            f.ids.organizationId,
            'Other workspace',
            new Date(timestamp).toISOString(),
          )
        f.app.database
          .prepare('INSERT INTO memberships VALUES (?, ?, ?, ?)')
          .run(f.ids.userId, 'other-workspace', 'admin', new Date(timestamp).toISOString())
      }
      let changed = false
      f.app.server.once('request', (request) => {
        request.once('data', () => {
          changed = true
          if (change === 'expire') timestamp += 1000
          if (change === 'revoke')
            f.app.database
              .prepare('DELETE FROM sessions WHERE token_hash = ?')
              .run(hashToken(session.cookie.split('=')[1]))
          if (change === 'downgrade')
            f.app.database
              .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ?")
              .run(f.ids.userId)
          if (change === 'remove membership')
            f.app.database.prepare('DELETE FROM memberships WHERE user_id = ?').run(f.ids.userId)
          if (change === 'move site')
            f.app.database
              .prepare('UPDATE sites SET workspace_id = ? WHERE id = ?')
              .run('other-workspace', site.id)
          if (change === 'move session')
            f.app.database
              .prepare('UPDATE sessions SET workspace_id = ? WHERE token_hash = ?')
              .run('other-workspace', hashToken(session.cookie.split('=')[1]))
        })
      })
      const response = await f.register(site.id, session)
      assert.ok(changed, 'fixture authority change ran during body delivery')
      const status = change === 'downgrade' ? 403 : change === 'move site' ? 404 : 401
      const code =
        change === 'downgrade'
          ? 'ACCESS_DENIED'
          : change === 'move site'
            ? 'NOT_FOUND'
            : 'AUTH_REQUIRED'
      expectError(response, status, code)
      assert.deepEqual(counts(f.app.database), { sources: 0, audit: 2 })
    })
  }
})

test('source table enforces site/creator foreign keys, allowed kind and per-site uniqueness', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  const site = await f.site(session)
  assert.equal((await f.register(site.id, session)).status, 201)
  const insert = f.app.database.prepare(`INSERT INTO sources
    (id, site_id, name, normalized_name, kind, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  for (const [siteId, userId] of [
    [randomUUID(), f.ids.userId],
    [site.id, randomUUID()],
  ]) {
    assert.throws(
      () =>
        insert.run(
          randomUUID(),
          siteId,
          'Other camera',
          'other camera',
          'browser_camera',
          userId,
          new Date().toISOString(),
        ),
      /FOREIGN KEY/,
    )
  }
  assert.throws(
    () =>
      insert.run(
        randomUUID(),
        site.id,
        'Duplicate',
        'lobby camera',
        'browser_camera',
        f.ids.userId,
        new Date().toISOString(),
      ),
    /UNIQUE/,
  )
  assert.throws(
    () =>
      insert.run(
        randomUUID(),
        site.id,
        'Unsupported',
        'unsupported',
        'file_import',
        f.ids.userId,
        new Date().toISOString(),
      ),
    /CHECK/,
  )
  assert.deepEqual(f.app.database.prepare('PRAGMA foreign_key_check').all(), [])
  assert.deepEqual(counts(f.app.database), { sources: 1, audit: 3 })
})
