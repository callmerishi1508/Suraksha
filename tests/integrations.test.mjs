import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { request as httpRequest } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { createApp } from '../server/app.mjs'
import { openDatabase, bootstrap, provisionWorkspace, SCHEMA_VERSION } from '../server/database.mjs'
import { randomToken, hashToken } from '../server/credentials.mjs'

const ORIGIN = 'http://127.0.0.1:4173'
const ADMIN = {
  organization: 'Bridge test organization',
  name: 'Bridge operator',
  email: 'bridge@example.test',
  password: 'isolated-password-for-testing',
}
const CREATE = {
  authorized: true,
  name: 'Local operations feed',
  purpose: 'Authorized equipment event reporting',
  kind: 'operations',
  sourceId: null,
}
const REPORT = {
  externalId: 'alarm-1',
  type: 'equipment_alarm',
  occurredAt: '2001-02-03T04:05:06.000Z',
  summary: 'Equipment sensor reported an alarm.',
  location: 'Test loading zone',
}
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const INTEGRATION_FIELDS = [
  'id',
  'siteId',
  'sourceId',
  'name',
  'kind',
  'purpose',
  'state',
  'createdAt',
  'createdBy',
  'revokedAt',
  'lastReceivedAt',
]
const REPORT_FIELDS = [
  'id',
  'siteId',
  'sourceId',
  'integrationId',
  'integrationName',
  'integrationKind',
  'externalId',
  'type',
  'occurredAt',
  'receivedAt',
  'summary',
  'location',
  'classification',
  'state',
  'reviewedAt',
  'reviewedBy',
  'reviewNote',
]
const hash = (value) => createHash('sha256').update(value).digest('hex')

function responsePromise(start) {
  return new Promise((resolve, reject) => {
    const request = start((response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('error', reject)
      response.on('end', () => {
        const bytes = Buffer.concat(chunks),
          text = bytes.toString('utf8')
        resolve({
          status: response.statusCode,
          headers: response.headers,
          text,
          bytes,
          body:
            response.headers['content-type']?.includes('application/json') && text
              ? JSON.parse(text)
              : null,
        })
      })
    })
    request.on('error', reject)
  })
}
async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'suraksha-bridge-test-'))
  const databasePath = join(directory, 'bridge.sqlite'),
    mediaRoot = join(directory, 'sampled-frames')
  let app
  const f = { directory, databasePath, mediaRoot }
  t.after(async () => {
    try {
      await app?.close()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  f.reopen = async () => {
    await app?.close()
    app = createApp({ databasePath, mediaRoot, allowedOrigins: [ORIGIN], ...options })
    f.app = app
    const address = await app.listen(0)
    assert.equal(address.address, '127.0.0.1')
    f.base = `http://127.0.0.1:${address.port}`
  }
  await f.reopen()
  f.ids = await bootstrap(app.database, ADMIN)
  f.call = (
    path,
    { method = 'GET', body, raw, cookie, csrf, origin = ORIGIN, headers = {} } = {},
  ) => {
    const finalHeaders = { ...headers }
    if (origin !== null) finalHeaders.Origin = origin
    if (cookie) finalHeaders.Cookie = cookie
    if (csrf) finalHeaders['X-CSRF-Token'] = csrf
    const data = raw ?? (body === undefined ? undefined : JSON.stringify(body))
    if (data !== undefined) finalHeaders['Content-Type'] ??= 'application/json'
    return responsePromise((onResponse) => {
      const request = httpRequest(`${f.base}${path}`, { method, headers: finalHeaders }, onResponse)
      request.end(data)
      return request
    })
  }
  f.login = async (credentials = ADMIN) => {
    const response = await f.call('/api/login', {
      method: 'POST',
      body: { email: credentials.email, password: credentials.password },
    })
    assert.equal(response.status, 200, response.text)
    return {
      cookie: response.headers['set-cookie'][0].split(';')[0],
      csrf: response.body.csrfToken,
    }
  }
  f.site = async (session, name = 'Operations site') => {
    const response = await f.call('/api/sites', {
      ...session,
      method: 'POST',
      body: { name, region: 'Test region' },
    })
    assert.equal(response.status, 201, response.text)
    return response.body.site
  }
  f.source = async (siteId, session, name = 'Registered browser source') => {
    const response = await f.call(`/api/sites/${siteId}/sources`, {
      ...session,
      method: 'POST',
      body: { name, kind: 'browser_camera' },
    })
    assert.equal(response.status, 201, response.text)
    return response.body.source
  }
  f.issue = (siteId, session, body = CREATE) =>
    f.call(`/api/sites/${siteId}/integrations`, { ...session, method: 'POST', body })
  f.machine = (id, token, body = REPORT, overrides = {}) =>
    f.call(`/api/integrations/${id}/reports`, {
      method: 'POST',
      origin: null,
      body,
      ...overrides,
      headers: { Authorization: `Bearer ${token}`, ...overrides.headers },
    })
  f.setup = async () => {
    const session = await f.login(),
      site = await f.site(session),
      issued = await f.issue(site.id, session)
    assert.equal(issued.status, 201, issued.text)
    return { session, site, ...issued.body }
  }
  return f
}
function error(response, status, code) {
  assert.equal(response.status, status, response.text)
  assert.deepEqual(Object.keys(response.body), ['error'])
  assert.equal(response.body.error.code, code)
  assert.equal(response.headers['cache-control'], 'no-store')
}
function snapshot(
  database,
  tables = ['integrations', 'external_reports', 'audit', 'captures', 'capture_frames'],
) {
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
async function pending(f, path, options, change) {
  const serialized = JSON.stringify(options.body)
  const received = once(f.app.server, 'request')
  let request
  const completion = responsePromise((onResponse) => {
    request = httpRequest(
      `${f.base}${path}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', ...options.headers } },
      onResponse,
    )
    request.write(serialized.slice(0, 1))
    return request
  })
  // The application listener has already authenticated and reached its body await.
  await received
  await change()
  request.end(serialized.slice(1))
  return completion
}

// A frozen schema-3 fixture, not a schema-4 database with its version relabeled.
// It includes the real v1/v2/v3 constraints, indexes and append-only audit triggers.
const V3_SCHEMA = `
CREATE TABLE organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100), created_at TEXT NOT NULL) STRICT;
CREATE TABLE workspaces (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id), name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100), created_at TEXT NOT NULL) STRICT;
CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
CREATE TABLE memberships (user_id TEXT NOT NULL REFERENCES users(id), workspace_id TEXT NOT NULL REFERENCES workspaces(id), role TEXT NOT NULL CHECK(role IN ('admin','viewer')), created_at TEXT NOT NULL, PRIMARY KEY(user_id,workspace_id)) STRICT;
CREATE TABLE sites (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100), normalized_name TEXT NOT NULL, region TEXT NOT NULL CHECK(length(region) BETWEEN 2 AND 120), created_at TEXT NOT NULL, UNIQUE(workspace_id,normalized_name)) STRICT;
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, csrf_token TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at > created_at), FOREIGN KEY(user_id,workspace_id) REFERENCES memberships(user_id,workspace_id) ON DELETE CASCADE) STRICT;
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE INDEX sessions_user ON sessions(user_id,created_at);
CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL REFERENCES workspaces(id), actor_user_id TEXT NOT NULL REFERENCES users(id), occurred_at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, details TEXT NOT NULL) STRICT;
CREATE INDEX audit_workspace_latest ON audit(workspace_id,occurred_at DESC,id DESC);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'Audit records are append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'Audit records are append-only'); END;
CREATE TABLE sources (id TEXT PRIMARY KEY, site_id TEXT NOT NULL REFERENCES sites(id), name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100), normalized_name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind = 'browser_camera'), created_by TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, UNIQUE(site_id,normalized_name)) STRICT;
CREATE TABLE captures (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), site_id TEXT NOT NULL REFERENCES sites(id), source_id TEXT NOT NULL REFERENCES sources(id), created_by TEXT NOT NULL REFERENCES users(id), state TEXT NOT NULL CHECK(state IN ('open','closed','interrupted','expired','deleted')), frame_count INTEGER NOT NULL DEFAULT 0 CHECK(frame_count BETWEEN 0 AND 30), total_bytes INTEGER NOT NULL DEFAULT 0 CHECK(total_bytes >= 0), started_at TEXT NOT NULL, deadline_at TEXT NOT NULL, expires_at TEXT NOT NULL, finished_at TEXT, close_reason TEXT, purged_at TEXT, created_at TEXT NOT NULL) STRICT;
CREATE INDEX captures_workspace_latest ON captures(workspace_id,created_at DESC,id DESC);
CREATE UNIQUE INDEX captures_source_open ON captures(source_id) WHERE state = 'open';
CREATE INDEX captures_retention ON captures(expires_at,purged_at);
CREATE TABLE capture_frames (id TEXT PRIMARY KEY, capture_id TEXT NOT NULL REFERENCES captures(id), sequence INTEGER NOT NULL CHECK(sequence BETWEEN 1 AND 30), sha256 TEXT NOT NULL CHECK(length(sha256) = 64), bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 524288), width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 1280), height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 1280), client_captured_at TEXT NOT NULL, received_at TEXT NOT NULL, UNIQUE(capture_id,sequence), UNIQUE(capture_id,id)) STRICT;
CREATE INDEX capture_frames_capture_sequence ON capture_frames(capture_id,sequence);
PRAGMA user_version = 3;
`

test('real schema 3 migrates additively through 6, preserving accounts/sessions/audit/frame bytes and idempotent reopen', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'suraksha-bridge-v3-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'v3.sqlite'),
    old = new DatabaseSync(path)
  old.exec(`PRAGMA foreign_keys = ON; ${V3_SCHEMA}`)
  const ids = await bootstrap(old, ADMIN),
    at = new Date().toISOString()
  const siteId = randomUUID(),
    sourceId = randomUUID(),
    captureId = randomUUID(),
    frameId = randomUUID()
  old
    .prepare(
      'INSERT INTO sites (id,workspace_id,name,normalized_name,region,created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(siteId, ids.workspaceId, 'Legacy site', 'legacy site', 'West', at)
  old
    .prepare('INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(sourceId, siteId, 'Legacy source', 'legacy source', 'browser_camera', ids.userId, at)
  old
    .prepare(
      `INSERT INTO captures (id,workspace_id,site_id,source_id,created_by,state,frame_count,total_bytes,started_at,deadline_at,expires_at,finished_at,created_at)
    VALUES (?, ?, ?, ?, ?, 'closed', 1, ?, ?, ?, '2100-01-01T00:00:00.000Z', ?, ?)`,
    )
    .run(captureId, ids.workspaceId, siteId, sourceId, ids.userId, PNG.length, at, at, at, at)
  old
    .prepare('INSERT INTO capture_frames VALUES (?, ?, 1, ?, ?, 1, 1, ?, ?)')
    .run(frameId, captureId, hash(PNG), PNG.length, at, at)
  old
    .prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)')
    .run(
      hashToken(randomToken()),
      ids.userId,
      ids.workspaceId,
      randomToken(),
      Date.now(),
      Date.now() + 60000,
    )
  const tables = [
    'organizations',
    'workspaces',
    'users',
    'memberships',
    'sites',
    'sources',
    'sessions',
    'audit',
    'sqlite_sequence',
    'captures',
    'capture_frames',
  ]
  const before = snapshot(old, tables)
  old.close()
  const media = join(directory, 'sampled-frames', captureId)
  await mkdir(media, { recursive: true })
  await writeFile(join(media, `${frameId}.png`), PNG)
  for (let index = 0; index < 3; index++) {
    const database = openDatabase(path)
    try {
      assert.equal(SCHEMA_VERSION, 11)
      assert.equal(database.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
      assert.deepEqual(snapshot(database, tables), before)
      assert.equal(database.prepare('SELECT count(*) AS n FROM integrations').get().n, 0)
      assert.equal(database.prepare('SELECT count(*) AS n FROM external_reports').get().n, 0)
      assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), [])
      assert.deepEqual(await readFile(join(media, `${frameId}.png`)), PNG)
    } finally {
      database.close()
    }
  }
})

test('one-time hash-only issuance, exact serialization, software-only state, report persistence and review', async (t) => {
  let now = Date.now()
  const f = await fixture(t, { now: () => now })
  const session = await f.login(),
    site = await f.site(session),
    source = await f.source(site.id, session)
  const response = await f.issue(site.id, session, { ...CREATE, sourceId: source.id })
  assert.equal(response.status, 201, response.text)
  assert.deepEqual(Object.keys(response.body), ['integration', 'token'])
  const { integration, token } = response.body
  assert.match(token, /^suraksha_feed_[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(Object.keys(integration), INTEGRATION_FIELDS)
  assert.deepEqual(integration, {
    id: integration.id,
    siteId: site.id,
    sourceId: source.id,
    name: CREATE.name,
    kind: CREATE.kind,
    purpose: CREATE.purpose,
    state: 'active',
    createdAt: new Date(now).toISOString(),
    createdBy: ADMIN.name,
    revokedAt: null,
    lastReceivedAt: null,
  })
  const stored = f.app.database.prepare('SELECT * FROM integrations').get()
  assert.equal(stored.token_hash, hashToken(token))
  assert.ok(!JSON.stringify(stored).includes(token))
  assert.ok(!Object.keys(stored).includes('token'))
  assert.throws(
    () =>
      f.app.database
        .prepare(
          `INSERT INTO integrations
    (id, workspace_id, site_id, source_id, created_by, name, purpose, kind, token_hash, created_at)
    SELECT ?, workspace_id, site_id, source_id, created_by, name, purpose, kind, token_hash, created_at
    FROM integrations WHERE id = ?`,
        )
        .run(randomUUID(), integration.id),
    /UNIQUE/,
  )
  const listing = await f.call(`/api/sites/${site.id}/integrations`, session)
  assert.deepEqual(listing.body, { integrations: [integration] })
  assert.ok(!listing.text.includes(token))
  assert.ok(!listing.text.includes(ADMIN.email))
  const accepted = await f.machine(integration.id, token)
  assert.equal(accepted.status, 201, accepted.text)
  const report = accepted.body.report
  assert.deepEqual(Object.keys(report), REPORT_FIELDS)
  assert.deepEqual(report, {
    id: report.id,
    siteId: site.id,
    sourceId: source.id,
    integrationId: integration.id,
    integrationName: integration.name,
    integrationKind: integration.kind,
    ...REPORT,
    receivedAt: new Date(now).toISOString(),
    classification: 'external_report',
    state: 'new',
    reviewedAt: null,
    reviewedBy: null,
    reviewNote: null,
  })
  assert.deepEqual((await f.call(`/api/sites/${site.id}/reports`, session)).body, {
    reports: [report],
    counts: { new: 1, acknowledged: 0, dismissed: 0, total: 1 },
  })
  assert.equal(
    (await f.call(`/api/sites/${site.id}/integrations`, session)).body.integrations[0]
      .lastReceivedAt,
    report.receivedAt,
  )
  now += 1000
  const reviewed = await f.call(`/api/reports/${report.id}/review`, {
    ...session,
    method: 'POST',
    body: { state: 'acknowledged', note: 'Operator checked the local alarm panel.' },
  })
  assert.equal(reviewed.status, 200, reviewed.text)
  assert.equal(reviewed.body.report.reviewedBy, ADMIN.name)
  assert.equal(reviewed.body.report.reviewedAt, new Date(now).toISOString())
  const beforeRetry = snapshot(f.app.database)
  const retry = await f.call(`/api/reports/${report.id}/review`, {
    ...session,
    method: 'POST',
    body: { state: 'acknowledged', note: 'Operator checked the local alarm panel.' },
  })
  assert.deepEqual(retry.body, reviewed.body)
  assert.deepEqual(snapshot(f.app.database), beforeRetry)
  await f.reopen()
  assert.deepEqual((await f.call(`/api/reports/${report.id}`, session)).body, reviewed.body)
  assert.equal((await f.call(`/api/sites/${site.id}/reports`, session)).body.counts.acknowledged, 1)
  now += 1000
  const dismissed = await f.call(`/api/reports/${report.id}/review`, {
    ...session,
    method: 'POST',
    body: { state: 'dismissed', note: '' },
  })
  assert.equal(dismissed.status, 200, dismissed.text)
  assert.equal(dismissed.body.report.state, 'dismissed')
  assert.equal(dismissed.body.report.reviewNote, '')
  assert.deepEqual((await f.call(`/api/sites/${site.id}/reports`, session)).body.counts, {
    new: 0,
    acknowledged: 0,
    dismissed: 1,
    total: 1,
  })
  const audit = f.app.database.prepare('SELECT * FROM audit ORDER BY id').all()
  const received = audit.find((row) => row.action === 'external_report.received')
  assert.equal(received.actor, `External feed (${CREATE.name})`)
  assert.equal(received.actor_user_id, f.ids.userId)
  assert.match(received.details, /not an authenticated human publisher/)
  const auditText = JSON.stringify(audit)
  for (const privateValue of [
    token,
    REPORT.summary,
    REPORT.location,
    reviewed.body.report.reviewNote,
    CREATE.purpose,
    ADMIN.email,
  ])
    assert.ok(!auditText.includes(privateValue))
  assert.throws(
    () =>
      f.app.database
        .prepare('UPDATE external_reports SET summary = ? WHERE id = ?')
        .run('Changed text', report.id),
    /immutable/,
  )
})

test('browser management requires live admin, exact Origin/CSRF, strict authorized bounded fields and site/source isolation', async (t) => {
  const f = await fixture(t),
    session = await f.login(),
    site = await f.site(session)
  const otherSite = await f.site(session, 'Second site'),
    wrongSource = await f.source(otherSite.id, session)
  const baseline = snapshot(f.app.database)
  for (const body of [
    { ...CREATE, authorized: false },
    { ...CREATE, authorized: 'true' },
    { ...CREATE, name: 'x' },
    { ...CREATE, name: 'x'.repeat(81) },
    { ...CREATE, purpose: 'short' },
    { ...CREATE, purpose: 'x'.repeat(301) },
    { ...CREATE, name: 'Bad\nname' },
    { ...CREATE, purpose: 'Bad\u0000purpose' },
    { ...CREATE, kind: 'rtsp' },
    { ...CREATE, workspaceId: f.ids.workspaceId },
    { ...CREATE, path: 'C:/private/file' },
    { ...CREATE, tenant: 'chosen' },
    { ...CREATE, sourceId: 123 },
    [],
    null,
  ]) {
    const response = await f.issue(site.id, session, body)
    assert.ok([400, 404].includes(response.status), response.text)
    assert.deepEqual(snapshot(f.app.database), baseline)
  }
  const unknown = await f.issue(site.id, session, { ...CREATE, sourceId: randomUUID() })
  const foreignSource = await f.issue(site.id, session, { ...CREATE, sourceId: wrongSource.id })
  error(unknown, 404, 'NOT_FOUND')
  assert.deepEqual(foreignSource.body, unknown.body)
  for (const overrides of [
    { origin: null },
    { origin: 'http://example.test' },
    { csrf: undefined },
    { csrf: 'wrong' },
  ]) {
    const response = await f.issue(site.id, { ...session, ...overrides })
    assert.equal(response.status, 403, response.text)
  }
  error(await f.issue(site.id, {}), 401, 'AUTH_REQUIRED')
  for (const headers of [{ 'X-Workspace-Id': 'chosen' }, { 'X-Path': '../private' }])
    error(
      await f.call(`/api/sites/${site.id}/integrations`, {
        ...session,
        method: 'POST',
        headers,
        body: CREATE,
      }),
      400,
      'INVALID_BODY',
    )
  error(
    await f.call(`/api/sites/${site.id}/integrations?tenant=chosen`, session),
    400,
    'INVALID_BODY',
  )
  const issued = await f.issue(site.id, session, {
    authorized: true,
    name: CREATE.name,
    purpose: CREATE.purpose,
    kind: 'vms',
  })
  assert.equal(issued.status, 201, issued.text)
  assert.equal(issued.body.integration.sourceId, null)
  const ids = await provisionWorkspace(f.app.database, {
    ...ADMIN,
    email: 'other@example.test',
    organization: 'Other organization',
  })
  const foreignSession = await f.login({ ...ADMIN, email: 'other@example.test' }),
    foreignSite = await f.site(foreignSession, 'Foreign site')
  for (const suffix of ['integrations', 'reports']) {
    const foreign = await f.call(`/api/sites/${foreignSite.id}/${suffix}`, session)
    const absent = await f.call(`/api/sites/${randomUUID()}/${suffix}`, session)
    error(foreign, 404, 'NOT_FOUND')
    assert.deepEqual(foreign.body, absent.body)
  }
  assert.deepEqual(
    (await f.call(`/api/sites/${foreignSite.id}/integrations`, foreignSession)).body,
    { integrations: [] },
  )
  assert.throws(
    () =>
      f.app.database
        .prepare(
          'INSERT INTO integrations (id,workspace_id,site_id,source_id,created_by,name,purpose,kind,token_hash,created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          randomUUID(),
          ids.workspaceId,
          site.id,
          null,
          ids.userId,
          CREATE.name,
          CREATE.purpose,
          CREATE.kind,
          hashToken(randomToken()),
          new Date().toISOString(),
        ),
    /FOREIGN KEY/,
  )
  assert.throws(
    () =>
      f.app.database
        .prepare(
          'INSERT INTO integrations (id,workspace_id,site_id,source_id,created_by,name,purpose,kind,token_hash,created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          randomUUID(),
          f.ids.workspaceId,
          site.id,
          wrongSource.id,
          f.ids.userId,
          CREATE.name,
          CREATE.purpose,
          CREATE.kind,
          hashToken(randomToken()),
          new Date().toISOString(),
        ),
    /FOREIGN KEY/,
  )
  f.app.database
    .prepare('UPDATE memberships SET role = ? WHERE user_id = ? AND workspace_id = ?')
    .run('viewer', f.ids.userId, f.ids.workspaceId)
  error(await f.issue(site.id, session), 403, 'ACCESS_DENIED')
  assert.equal((await f.call(`/api/sites/${site.id}/integrations`, session)).status, 200)
  error(
    await f.call(`/api/integrations/${issued.body.integration.id}/revoke`, {
      ...session,
      method: 'POST',
      body: {},
    }),
    403,
    'ACCESS_DENIED',
  )
})

test('machine intake rejects browser headers/preflight, unsafe body and encoding, Host/tenant/path, while exempting no other mutation', async (t) => {
  const f = await fixture(t),
    { session, site, integration, token } = await f.setup()
  const path = `/api/integrations/${integration.id}/reports`,
    baseline = snapshot(f.app.database)
  for (const headers of [
    { Origin: ORIGIN },
    { Origin: 'http://untrusted.test' },
    { Origin: '' },
    { Cookie: session.cookie },
    { Cookie: '' },
    { 'Sec-Fetch-Mode': 'cors' },
    { 'Sec-Fetch-Site': 'none' },
    { 'Sec-Fetch-Dest': 'empty' },
    { 'Sec-Fetch-User': '?1' },
  ]) {
    const response = await f.machine(integration.id, token, REPORT, { headers })
    error(response, 403, 'MACHINE_ONLY')
    assert.equal(response.headers['access-control-allow-origin'], undefined)
  }
  const preflight = await f.call(path, {
    method: 'OPTIONS',
    headers: {
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  })
  error(preflight, 405, 'METHOD_NOT_ALLOWED')
  assert.equal(preflight.headers['access-control-allow-origin'], undefined)
  assert.equal(preflight.headers['access-control-allow-methods'], undefined)
  error(
    await f.call(path, {
      method: 'PUT',
      origin: null,
      headers: { Authorization: `Bearer ${token}` },
      body: REPORT,
    }),
    403,
    'INVALID_ORIGIN',
  )
  const unsupportedMutation = await f.call(path, { method: 'PUT', body: REPORT })
  error(unsupportedMutation, 405, 'METHOD_NOT_ALLOWED')
  assert.equal(unsupportedMutation.headers['access-control-allow-origin'], undefined)
  for (const encoding of ['gzip', 'identity', 'br'])
    error(
      await f.machine(integration.id, token, REPORT, { headers: { 'Content-Encoding': encoding } }),
      415,
      'UNSUPPORTED_MEDIA_TYPE',
    )
  error(
    await f.machine(integration.id, token, REPORT, { headers: { 'Content-Type': 'text/plain' } }),
    415,
    'UNSUPPORTED_MEDIA_TYPE',
  )
  error(
    await f.machine(integration.id, token, REPORT, { raw: Buffer.from([0xff]) }),
    400,
    'INVALID_JSON',
  )
  error(await f.machine(integration.id, token, REPORT, { raw: '{broken' }), 400, 'INVALID_JSON')
  error(
    await f.machine(integration.id, token, REPORT, { raw: ' '.repeat(16385) }),
    413,
    'BODY_TOO_LARGE',
  )
  error(
    await f.machine(integration.id, token, REPORT, { headers: { Host: 'attacker.test' } }),
    403,
    'INVALID_HOST',
  )
  for (const header of [
    'X-Tenant-Id',
    'X-Workspace-Id',
    'X-Organization-Id',
    'X-Path',
    'X-File-Path',
    'Content-Disposition',
  ])
    error(
      await f.machine(integration.id, token, REPORT, { headers: { [header]: 'forbidden' } }),
      400,
      'INVALID_BODY',
    )
  error(
    await f.call(`${path}?path=private`, {
      method: 'POST',
      origin: null,
      headers: { Authorization: `Bearer ${token}` },
      body: REPORT,
    }),
    400,
    'INVALID_BODY',
  )
  error(
    await f.call(`/api/sites/${site.id}/integrations`, {
      ...session,
      method: 'POST',
      origin: null,
      headers: { Authorization: `Bearer ${token}` },
      body: CREATE,
    }),
    403,
    'INVALID_ORIGIN',
  )
  assert.deepEqual(snapshot(f.app.database), baseline)
  // Credentials are checked before malformed/oversized JSON is read.
  error(
    await f.machine(integration.id, 'wrong', REPORT, { raw: ' '.repeat(20000) }),
    401,
    'INVALID_FEED_CREDENTIAL',
  )
  error(
    await f.call(path, { method: 'POST', origin: null, body: REPORT }),
    401,
    'INVALID_FEED_CREDENTIAL',
  )
  const padded = JSON.stringify(REPORT).padEnd(16384, ' ')
  assert.equal((await f.machine(integration.id, token, REPORT, { raw: padded })).status, 201)
  const oversizedChunked = await responsePromise((onResponse) => {
    const request = httpRequest(
      `${f.base}${path}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      },
      onResponse,
    )
    request.write(padded.slice(0, 8000))
    request.end(padded.slice(8000) + ' ')
    return request
  })
  error(oversizedChunked, 413, 'BODY_TOO_LARGE')
  assert.equal((await f.machine(integration.id, token)).status, 200)
})

test('reports have strict untrusted timestamp/text/type shape; no identities, payloads, inference or actions', async (t) => {
  const f = await fixture(t),
    { integration, token } = await f.setup(),
    baseline = snapshot(f.app.database)
  for (const body of [
    { ...REPORT, externalId: '' },
    { ...REPORT, externalId: 'x'.repeat(101) },
    { ...REPORT, externalId: '../file' },
    { ...REPORT, externalId: 'id with spaces' },
    { ...REPORT, type: 'criminality' },
    { ...REPORT, type: 'face_match' },
    { ...REPORT, occurredAt: 100 },
    { ...REPORT, occurredAt: 'invalid' },
    { ...REPORT, occurredAt: '2026-02-30T00:00:00.000Z' },
    { ...REPORT, occurredAt: '2026-01-01T00:00:00+00:00' },
    { ...REPORT, summary: 'tiny' },
    { ...REPORT, summary: 'x'.repeat(501) },
    { ...REPORT, summary: 'alarm\u0000text' },
    { ...REPORT, summary: 'alarm\u202etext' },
    { ...REPORT, location: 'x'.repeat(121) },
    { ...REPORT, location: { lat: 1, lon: 2 } },
    { ...REPORT, location: null },
    { ...REPORT, name: 'A person' },
    { ...REPORT, identity: 'person-id' },
    { ...REPORT, plate: 'ABC' },
    { ...REPORT, confidence: 0.9 },
    { ...REPORT, criminality: 0.5 },
    { ...REPORT, severity: 'high' },
    { ...REPORT, payloadUrl: 'http://example.test' },
    { ...REPORT, blob: PNG.toString('base64') },
    { ...REPORT, externalAction: 'enforce' },
    [],
    null,
  ]) {
    error(await f.machine(integration.id, token, body), 400, 'INVALID_BODY')
    assert.deepEqual(snapshot(f.app.database), baseline)
  }
  const withoutLocation = { ...REPORT }
  delete withoutLocation.location
  const accepted = await f.machine(integration.id, token, {
    ...withoutLocation,
    occurredAt: '0001-01-01T00:00:00Z',
    summary: 'First line\nSecond line',
  })
  assert.equal(accepted.status, 201, accepted.text)
  assert.equal(accepted.body.report.location, null)
  assert.equal(accepted.body.report.occurredAt, '0001-01-01T00:00:00Z')
  assert.equal(accepted.body.report.classification, 'external_report')
})

test('dedupe uses immutable payload digest: identical reordered retry stays same, changed body conflicts, counts/audit stay bounded', async (t) => {
  let now = Date.now()
  const f = await fixture(t, { now: () => now }),
    { session, site, integration, token } = await f.setup()
  const accepted = await f.machine(integration.id, token),
    before = snapshot(f.app.database)
  now += 1000
  const retry = await f.machine(integration.id, token, {
    summary: REPORT.summary,
    location: REPORT.location,
    occurredAt: REPORT.occurredAt,
    type: REPORT.type,
    externalId: REPORT.externalId,
  })
  assert.equal(retry.status, 200, retry.text)
  assert.deepEqual(retry.body, accepted.body)
  assert.deepEqual(snapshot(f.app.database), before)
  for (const changed of [
    { summary: 'Another report text' },
    { occurredAt: '2001-02-03T04:05:07.000Z' },
    { location: 'Other location' },
    { type: 'camera_offline' },
  ]) {
    error(await f.machine(integration.id, token, { ...REPORT, ...changed }), 409, 'REPORT_CONFLICT')
    assert.deepEqual(snapshot(f.app.database), before)
  }
  const second = await f.issue(site.id, session, { ...CREATE, name: 'Second external feed' })
  assert.equal(second.status, 201)
  assert.equal((await f.machine(second.body.integration.id, second.body.token)).status, 201)
  assert.equal((await f.call(`/api/sites/${site.id}/reports`, session)).body.counts.total, 2)
})

test('route-bound token and tenant-scoped reports/reviews; viewers can read; review/revoke Origin and CSRF remain required', async (t) => {
  const f = await fixture(t),
    { session, site, integration, token } = await f.setup()
  const accepted = await f.machine(integration.id, token),
    report = accepted.body.report
  await provisionWorkspace(f.app.database, {
    ...ADMIN,
    organization: 'Foreign workspace',
    email: 'foreign@example.test',
  })
  const other = await f.login({ ...ADMIN, email: 'foreign@example.test' }),
    otherSite = await f.site(other, 'Foreign site')
  const otherFeed = await f.issue(otherSite.id, other)
  const wrong = await f.machine(otherFeed.body.integration.id, token)
  error(wrong, 401, 'INVALID_FEED_CREDENTIAL')
  assert.deepEqual(wrong.body, (await f.machine(randomUUID(), token)).body)
  for (const [foreignPath, unknownPath, method, body] of [
    [`/api/reports/${report.id}`, `/api/reports/${randomUUID()}`, 'GET', undefined],
    [
      `/api/reports/${report.id}/review`,
      `/api/reports/${randomUUID()}/review`,
      'POST',
      { state: 'dismissed', note: '' },
    ],
    [
      `/api/integrations/${integration.id}/revoke`,
      `/api/integrations/${randomUUID()}/revoke`,
      'POST',
      {},
    ],
  ]) {
    const foreign = await f.call(foreignPath, { ...other, method, body }),
      unknown = await f.call(unknownPath, { ...other, method, body })
    error(foreign, 404, 'NOT_FOUND')
    assert.deepEqual(foreign.body, unknown.body)
  }
  assert.deepEqual((await f.call(`/api/sites/${otherSite.id}/reports`, other)).body.counts, {
    new: 0,
    acknowledged: 0,
    dismissed: 0,
    total: 0,
  })
  const baseline = snapshot(f.app.database)
  for (const [path, body] of [
    [`/api/reports/${report.id}/review`, { state: 'dismissed', note: '' }],
    [`/api/integrations/${integration.id}/revoke`, {}],
  ]) {
    for (const overrides of [
      { origin: null },
      { origin: 'http://example.test' },
      { csrf: undefined },
      { csrf: 'bad' },
    ])
      assert.equal(
        (await f.call(path, { ...session, ...overrides, method: 'POST', body })).status,
        403,
      )
  }
  for (const body of [
    { state: 'new', note: '' },
    { state: 'dismissed', note: 'x'.repeat(501) },
    { state: 'dismissed', note: 'Bad\u0000note' },
    { state: 'dismissed', note: '', externalAction: 'notify' },
    { state: 'dismissed', note: 123 },
  ])
    error(
      await f.call(`/api/reports/${report.id}/review`, { ...session, method: 'POST', body }),
      400,
      'INVALID_BODY',
    )
  error(
    await f.call(`/api/integrations/${integration.id}/revoke`, {
      ...session,
      method: 'POST',
      body: { reason: 'extra' },
    }),
    400,
    'INVALID_BODY',
  )
  assert.deepEqual(snapshot(f.app.database), baseline)
  f.app.database
    .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ? AND workspace_id = ?")
    .run(f.ids.userId, f.ids.workspaceId)
  assert.equal((await f.call(`/api/reports/${report.id}`, session)).status, 200)
  assert.equal((await f.call(`/api/sites/${site.id}/reports`, session)).body.counts.new, 1)
  error(
    await f.call(`/api/reports/${report.id}/review`, {
      ...session,
      method: 'POST',
      body: { state: 'dismissed', note: '' },
    }),
    403,
    'ACCESS_DENIED',
  )
  error(await f.machine(integration.id, token), 401, 'INVALID_FEED_CREDENTIAL')
})

test('body-await races recheck machine issuer role/membership/revocation and browser role/session expiry/review scope', async (t) => {
  let now = Date.now()
  const f = await fixture(t, { now: () => now }),
    { session, site, integration, token } = await f.setup()
  const machineHeaders = { Authorization: `Bearer ${token}` },
    path = `/api/integrations/${integration.id}/reports`
  const baseline = snapshot(f.app.database)
  const demoted = await pending(f, path, { headers: machineHeaders, body: REPORT }, () =>
    f.app.database
      .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ? AND workspace_id = ?")
      .run(f.ids.userId, f.ids.workspaceId),
  )
  error(demoted, 401, 'INVALID_FEED_CREDENTIAL')
  assert.deepEqual(snapshot(f.app.database), baseline)
  f.app.database
    .prepare("UPDATE memberships SET role = 'admin' WHERE user_id = ? AND workspace_id = ?")
    .run(f.ids.userId, f.ids.workspaceId)
  const revoked = await pending(f, path, { headers: machineHeaders, body: REPORT }, async () => {
    assert.equal(
      (
        await f.call(`/api/integrations/${integration.id}/revoke`, {
          ...session,
          method: 'POST',
          body: {},
        })
      ).status,
      200,
    )
  })
  error(revoked, 401, 'INVALID_FEED_CREDENTIAL')
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM external_reports').get().n, 0)
  const afterRevoke = snapshot(f.app.database)
  const repeat = await f.call(`/api/integrations/${integration.id}/revoke`, {
    ...session,
    method: 'POST',
    body: {},
  })
  assert.equal(repeat.status, 200)
  assert.deepEqual(snapshot(f.app.database), afterRevoke)
  error(await f.machine(integration.id, token), 401, 'INVALID_FEED_CREDENTIAL')
  const headers = { Origin: ORIGIN, Cookie: session.cookie, 'X-CSRF-Token': session.csrf }
  const createPath = `/api/sites/${site.id}/integrations`
  const expired = await pending(f, createPath, { headers, body: CREATE }, () => {
    now += 9 * 60 * 60 * 1000
  })
  error(expired, 401, 'AUTH_REQUIRED')
  assert.deepEqual(snapshot(f.app.database), afterRevoke)
  const fresh = await f.login(),
    issued = await f.issue(site.id, fresh)
  const accepted = await f.machine(issued.body.integration.id, issued.body.token)
  const reviewPath = `/api/reports/${accepted.body.report.id}/review`,
    beforeReview = snapshot(f.app.database)
  const reviewDenied = await pending(
    f,
    reviewPath,
    {
      headers: { Origin: ORIGIN, Cookie: fresh.cookie, 'X-CSRF-Token': fresh.csrf },
      body: { state: 'dismissed', note: 'Private note' },
    },
    () =>
      f.app.database
        .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ? AND workspace_id = ?")
        .run(f.ids.userId, f.ids.workspaceId),
  )
  error(reviewDenied, 403, 'ACCESS_DENIED')
  assert.deepEqual(snapshot(f.app.database), beforeReview)
  f.app.database
    .prepare("UPDATE memberships SET role = 'admin' WHERE user_id = ? AND workspace_id = ?")
    .run(f.ids.userId, f.ids.workspaceId)
  const missingMembership = await pending(
    f,
    `/api/integrations/${issued.body.integration.id}/reports`,
    {
      headers: { Authorization: `Bearer ${issued.body.token}` },
      body: { ...REPORT, externalId: 'alarm-2' },
    },
    () =>
      f.app.database
        .prepare('DELETE FROM memberships WHERE user_id = ? AND workspace_id = ?')
        .run(f.ids.userId, f.ids.workspaceId),
  )
  error(missingMembership, 401, 'INVALID_FEED_CREDENTIAL')
  assert.deepEqual(snapshot(f.app.database), beforeReview)
})

test('authority and site scope are rechecked after body for issue/revoke/review, including revoked browser sessions', async (t) => {
  const f = await fixture(t),
    { session, site, integration, token } = await f.setup()
  const headers = { Origin: ORIGIN, Cookie: session.cookie, 'X-CSRF-Token': session.csrf }
  const before = snapshot(f.app.database)
  const deniedIssue = await pending(
    f,
    `/api/sites/${site.id}/integrations`,
    { headers, body: CREATE },
    () =>
      f.app.database
        .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ? AND workspace_id = ?")
        .run(f.ids.userId, f.ids.workspaceId),
  )
  error(deniedIssue, 403, 'ACCESS_DENIED')
  assert.deepEqual(snapshot(f.app.database), before)
  f.app.database
    .prepare("UPDATE memberships SET role = 'admin' WHERE user_id = ? AND workspace_id = ?")
    .run(f.ids.userId, f.ids.workspaceId)
  const deniedRevoke = await pending(
    f,
    `/api/integrations/${integration.id}/revoke`,
    { headers, body: {} },
    () => f.app.database.prepare('DELETE FROM sessions').run(),
  )
  error(deniedRevoke, 401, 'AUTH_REQUIRED')
  assert.deepEqual(snapshot(f.app.database), before)
  const fresh = await f.login(),
    accepted = await f.machine(integration.id, token)
  const beforeReview = snapshot(f.app.database)
  await provisionWorkspace(f.app.database, {
    ...ADMIN,
    organization: 'Scope race workspace',
    email: 'scope@example.test',
  })
  const foreign = f.app.database
    .prepare('SELECT workspace_id FROM memberships WHERE user_id <> ?')
    .get(f.ids.userId)
  // Simulate out-of-band scope changes without bypassing the service's live rechecks.
  // Reparenting is impossible with FK enforcement enabled; turn it off only in this test.
  const deniedReview = await pending(
    f,
    `/api/reports/${accepted.body.report.id}/review`,
    {
      headers: { Origin: ORIGIN, Cookie: fresh.cookie, 'X-CSRF-Token': fresh.csrf },
      body: { state: 'dismissed', note: '' },
    },
    () => {
      f.app.database.exec('PRAGMA foreign_keys = OFF')
      f.app.database
        .prepare('UPDATE sites SET workspace_id = ? WHERE id = ?')
        .run(foreign.workspace_id, site.id)
      f.app.database.exec('PRAGMA foreign_keys = ON')
    },
  )
  // Report reads include live site workspace checks, not just stale report metadata.
  error(deniedReview, 404, 'NOT_FOUND')
  assert.deepEqual(
    f.app.database.prepare('SELECT * FROM external_reports').all(),
    beforeReview.external_reports,
  )
})

test('active feed/retained report caps, per-feed retries/malformed rate and bounded unauthenticated budget', async (t) => {
  let now = Date.now()
  const f = await fixture(t, {
    now: () => now,
    integrationLimits: { activePerWorkspace: 1, reportsPerWorkspace: 2 },
    integrationRateLimit: { perIntegration: 5, unauthenticated: 2, maxEntries: 3 },
  })
  const { session, site, integration, token } = await f.setup()
  error(await f.issue(site.id, session), 409, 'INTEGRATION_LIMIT')
  assert.equal((await f.machine(integration.id, token)).status, 201)
  assert.equal((await f.machine(integration.id, token)).status, 200)
  error(await f.machine(integration.id, token, REPORT, { raw: 'broken' }), 400, 'INVALID_JSON')
  assert.equal(
    (await f.machine(integration.id, token, { ...REPORT, externalId: 'second' })).status,
    201,
  )
  error(
    await f.machine(integration.id, token, { ...REPORT, externalId: 'third' }),
    409,
    'REPORT_LIMIT',
  )
  const limited = await f.machine(integration.id, token)
  error(limited, 429, 'RATE_LIMITED')
  assert.equal(limited.headers['retry-after'], '60')
  now += 60001
  assert.equal((await f.machine(integration.id, token)).status, 200)
  error(
    await f.machine(integration.id, token, { ...REPORT, externalId: 'third' }),
    409,
    'REPORT_LIMIT',
  )
  for (let index = 0; index < 2; index++)
    error(await f.machine(randomUUID(), 'wrong'), 401, 'INVALID_FEED_CREDENTIAL')
  error(await f.machine(randomUUID(), 'wrong'), 429, 'RATE_LIMITED')
  assert.equal((await f.call(`/api/sites/${site.id}/reports`, session)).body.counts.total, 2)
  assert.equal(
    (
      await f.call(`/api/integrations/${integration.id}/revoke`, {
        ...session,
        method: 'POST',
        body: {},
      })
    ).status,
    200,
  )
  const secondSite = await f.site(session, 'Another capacity site')
  const second = await f.issue(secondSite.id, session)
  assert.equal(second.status, 201)
  error(
    await f.machine(second.body.integration.id, second.body.token, {
      ...REPORT,
      externalId: 'other',
    }),
    409,
    'REPORT_LIMIT',
  )
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM integrations').get().n, 2)
})

test('retained registrations are bounded even through repeated issue/revoke, while feed credentials do not depend on browser session lifetime', async (t) => {
  let now = Date.now()
  const f = await fixture(t, { now: () => now, integrationLimits: { retainedPerWorkspace: 2 } })
  const { session, site, integration, token } = await f.setup()
  now += 9 * 60 * 60 * 1000
  assert.equal((await f.machine(integration.id, token)).status, 201)
  error(await f.issue(site.id, session), 401, 'AUTH_REQUIRED')
  const fresh = await f.login()
  assert.equal(
    (
      await f.call(`/api/integrations/${integration.id}/revoke`, {
        ...fresh,
        method: 'POST',
        body: {},
      })
    ).status,
    200,
  )
  const second = await f.issue(site.id, fresh)
  assert.equal(second.status, 201)
  assert.equal(
    (
      await f.call(`/api/integrations/${second.body.integration.id}/revoke`, {
        ...fresh,
        method: 'POST',
        body: {},
      })
    ).status,
    200,
  )
  const before = snapshot(f.app.database)
  error(await f.issue(site.id, fresh), 409, 'INTEGRATION_HISTORY_LIMIT')
  assert.deepEqual(snapshot(f.app.database), before)
  error(await f.machine(integration.id, token), 401, 'INVALID_FEED_CREDENTIAL')
  assert.equal(
    (await f.call(`/api/sites/${site.id}/integrations`, fresh)).body.integrations.length,
    2,
  )
})

test('lists return latest 100 with actual totals and all bridge reads leave expired sessions untouched', async (t) => {
  const f = await fixture(t, { integrationRateLimit: { perIntegration: 200 } }),
    { session, site, integration, token } = await f.setup()
  for (let index = 0; index < 105; index++)
    assert.equal(
      (await f.machine(integration.id, token, { ...REPORT, externalId: `report-${index}` })).status,
      201,
    )
  const expired = randomToken()
  f.app.database
    .prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)')
    .run(hashToken(expired), f.ids.userId, f.ids.workspaceId, randomToken(), 1, 2)
  const sessions = snapshot(f.app.database, ['sessions'])
  const listing = await f.call(`/api/sites/${site.id}/reports`, session)
  assert.equal(listing.body.reports.length, 100)
  assert.equal(listing.body.reports[0].externalId, 'report-104')
  assert.deepEqual(listing.body.counts, { new: 105, acknowledged: 0, dismissed: 0, total: 105 })
  await f.call(`/api/sites/${site.id}/integrations`, session)
  await f.call(`/api/reports/${listing.body.reports[0].id}`, session)
  error(
    await f.call(`/api/sites/${site.id}/reports`, { cookie: `suraksha_session=${expired}` }),
    401,
    'AUTH_REQUIRED',
  )
  assert.deepEqual(snapshot(f.app.database, ['sessions']), sessions)
})

test('issue/revoke/intake/review and audit are atomic; rejected/audit-failed reports never touch sampled frames', async (t) => {
  const f = await fixture(t),
    session = await f.login(),
    site = await f.site(session),
    source = await f.source(site.id, session)
  const capture = await f.call(`/api/sites/${site.id}/sources/${source.id}/captures`, {
    ...session,
    method: 'POST',
    body: { authorized: true },
  })
  assert.equal(capture.status, 201, capture.text)
  const upload = await f.call(`/api/captures/${capture.body.capture.id}/frames`, {
    ...session,
    method: 'POST',
    raw: PNG,
    headers: {
      'Content-Type': 'image/png',
      'X-Frame-Sequence': '1',
      'X-Client-Captured-At': new Date().toISOString(),
    },
  })
  assert.equal(upload.status, 201, upload.text)
  assert.equal(
    (
      await f.call(`/api/captures/${capture.body.capture.id}/stop`, {
        ...session,
        method: 'POST',
        body: {},
      })
    ).status,
    200,
  )
  const framePath = join(f.mediaRoot, capture.body.capture.id, `${upload.body.frame.id}.png`),
    frameBefore = await readFile(framePath)
  const noAudit = () =>
    f.app.database.exec(
      "CREATE TRIGGER fail_bridge_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;",
    )
  const allowAudit = () => f.app.database.exec('DROP TRIGGER fail_bridge_audit')
  const baseline = snapshot(f.app.database)
  noAudit()
  error(await f.issue(site.id, session, { ...CREATE, sourceId: source.id }), 500, 'INTERNAL_ERROR')
  assert.deepEqual(snapshot(f.app.database), baseline)
  allowAudit()
  const issued = await f.issue(site.id, session, { ...CREATE, sourceId: source.id }),
    { integration, token } = issued.body
  noAudit()
  const beforeIntake = snapshot(f.app.database)
  error(await f.machine(integration.id, token), 500, 'INTERNAL_ERROR')
  assert.deepEqual(snapshot(f.app.database), beforeIntake)
  error(
    await f.call(`/api/integrations/${integration.id}/revoke`, {
      ...session,
      method: 'POST',
      body: {},
    }),
    500,
    'INTERNAL_ERROR',
  )
  assert.deepEqual(snapshot(f.app.database), beforeIntake)
  allowAudit()
  const accepted = await f.machine(integration.id, token),
    beforeReview = snapshot(f.app.database)
  noAudit()
  error(
    await f.call(`/api/reports/${accepted.body.report.id}/review`, {
      ...session,
      method: 'POST',
      body: { state: 'dismissed', note: 'Private operator note' },
    }),
    500,
    'INTERNAL_ERROR',
  )
  assert.deepEqual(snapshot(f.app.database), beforeReview)
  allowAudit()
  assert.deepEqual(await readFile(framePath), frameBefore)
  assert.deepEqual(f.app.database.prepare('SELECT * FROM captures').all(), baseline.captures)
  assert.deepEqual(
    f.app.database.prepare('SELECT * FROM capture_frames').all(),
    baseline.capture_frames,
  )
  const insert = f.app.database.prepare(`INSERT INTO external_reports
    (id, workspace_id, site_id, source_id, integration_id, external_id, type, occurred_at, received_at, summary, body_digest)
    VALUES (?, ?, ?, ?, ?, 'direct-fixture', 'equipment_alarm', ?, ?, 'Direct fixture summary', ?)`)
  const at = new Date().toISOString()
  assert.throws(
    () =>
      insert.run(
        randomUUID(),
        f.ids.workspaceId,
        site.id,
        null,
        integration.id,
        at,
        at,
        hash('fixture'),
      ),
    /Report source must match integration/,
  )
  assert.throws(
    () =>
      insert.run(
        randomUUID(),
        randomUUID(),
        site.id,
        source.id,
        integration.id,
        at,
        at,
        hash('fixture'),
      ),
    /FOREIGN KEY/,
  )
  assert.throws(
    () =>
      insert.run(
        randomUUID(),
        f.ids.workspaceId,
        randomUUID(),
        source.id,
        integration.id,
        at,
        at,
        hash('fixture'),
      ),
    /FOREIGN KEY/,
  )
  assert.deepEqual(snapshot(f.app.database), beforeReview)
  assert.deepEqual(f.app.database.prepare('PRAGMA foreign_key_check').all(), [])
})

test('optional expected review prevents a stale human form from overwriting a newer disposition', async (t) => {
  const f = await fixture(t)
  const { session, integration, token } = await f.setup()
  const accepted = await f.machine(integration.id, token)
  const report = accepted.body.report
  const initial = { state: report.state, note: report.reviewNote, at: report.reviewedAt }
  const endpoint = `/api/reports/${report.id}/review`
  const first = await f.call(endpoint, {
    ...session,
    method: 'POST',
    body: { state: 'acknowledged', note: 'First authorized review', expectedReview: initial },
  })
  assert.equal(first.status, 200, first.text)
  const before = snapshot(f.app.database)
  const stale = await f.call(endpoint, {
    ...session,
    method: 'POST',
    body: { state: 'dismissed', note: 'Stale form must not overwrite', expectedReview: initial },
  })
  error(stale, 409, 'REVIEW_CONFLICT')
  assert.deepEqual(snapshot(f.app.database), before)
  const latest = first.body.report
  const second = await f.call(endpoint, {
    ...session,
    method: 'POST',
    body: {
      state: 'dismissed',
      note: 'Reviewed current record',
      expectedReview: { state: latest.state, note: latest.reviewNote, at: latest.reviewedAt },
    },
  })
  assert.equal(second.status, 200, second.text)
  assert.equal(second.body.report.state, 'dismissed')
  const invalid = await f.call(endpoint, {
    ...session,
    method: 'POST',
    body: {
      state: 'dismissed',
      note: '',
      expectedReview: { state: 'new', note: null, at: null, unexpected: true },
    },
  })
  error(invalid, 400, 'INVALID_BODY')
})
