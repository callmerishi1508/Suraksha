import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { request as httpRequest } from 'node:http'
import { spawnSync } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { createApp } from '../server/app.mjs'
import { openDatabase, bootstrap, provisionWorkspace, SCHEMA_VERSION } from '../server/database.mjs'
import { hashToken } from '../server/credentials.mjs'
import { SESSION_COOKIE, DEFAULT_ALLOWED_ORIGINS } from '../server/config.mjs'
import { promptPassword } from '../server/setup.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const ORIGIN = 'http://127.0.0.1:5173'
const ADMIN = {
  organization: 'Local Example',
  email: 'admin@example.test',
  password: 'test-only-password-2026',
  name: 'Test Administrator',
}

async function fixture(t, options = {}, provision = true) {
  // Temporary state stays inside the project; cleanup also removes SQLite WAL files.
  const directory = await mkdtemp(join(ROOT, 'server', '.api-test-'))
  const databasePath = join(directory, 'control.sqlite')
  let app
  const result = { directory, databasePath, options }
  t.after(async () => {
    try {
      await app?.close()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  result.reopen = async () => {
    await app?.close()
    app = createApp({ databasePath, ...options })
    result.app = app
    const address = await app.listen(0)
    assert.equal(address.address, '127.0.0.1')
    result.base = `http://127.0.0.1:${address.port}`
  }
  await result.reopen()
  if (provision) result.ids = await bootstrap(app.database, ADMIN)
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
  result.login = async (credentials = ADMIN, requestOptions = {}) => {
    const response = await result.call('/api/login', {
      method: 'POST',
      body: { email: credentials.email, password: credentials.password },
      ...requestOptions,
    })
    assert.equal(response.status, 200, response.text)
    return {
      cookie: response.headers.get('set-cookie').split(';')[0],
      csrf: response.body.csrfToken,
      response,
    }
  }
  return result
}

function expectError(response, status, code) {
  assert.equal(response.status, status, response.text)
  assert.deepEqual(Object.keys(response.body), ['error'])
  assert.deepEqual(Object.keys(response.body.error).sort(), ['code', 'message'])
  assert.equal(response.body.error.code, code)
  assert.equal(typeof response.body.error.message, 'string')
  assert.ok(!response.text.includes('Error:'))
  assert.ok(!response.text.includes(ADMIN.password))
  assert.equal(response.headers.get('cache-control'), 'no-store')
}

function rawRequest(
  base,
  { path = '/api/session', method = 'GET', headers = {}, chunks = [] } = {},
) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(`${base}${path}`, { method, headers }, (response) => {
      const received = []
      response.on('data', (chunk) => received.push(chunk))
      response.on('end', () =>
        resolve({
          status: response.statusCode,
          headers: response.headers,
          body: JSON.parse(Buffer.concat(received).toString()),
        }),
      )
    })
    request.on('error', reject)
    for (const chunk of chunks) request.write(chunk)
    request.end()
  })
}

function counts(database) {
  return Object.fromEntries(
    ['organizations', 'workspaces', 'users', 'memberships', 'sites', 'sessions', 'audit'].map(
      (table) => [table, database.prepare(`SELECT count(*) AS count FROM ${table}`).get().count],
    ),
  )
}

test('fresh installation requires explicit setup and protects all private routes', async (t) => {
  const f = await fixture(t, {}, false)
  const status = await f.call('/api/session')
  assert.deepEqual(status.body, { authenticated: false, setupRequired: true })
  expectError(
    await f.call('/api/login', {
      method: 'POST',
      body: { email: ADMIN.email, password: ADMIN.password },
    }),
    409,
    'SETUP_REQUIRED',
  )
  for (const path of ['/api/workspace', '/api/audit'])
    expectError(await f.call(path), 401, 'AUTH_REQUIRED')
  for (const path of ['/api/sites', '/api/logout']) {
    expectError(await f.call(path, { method: 'POST', body: {} }), 401, 'AUTH_REQUIRED')
  }
  assert.deepEqual(counts(f.app.database), {
    organizations: 0,
    workspaces: 0,
    users: 0,
    memberships: 0,
    sites: 0,
    sessions: 0,
    audit: 0,
  })
  assert.equal(status.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(status.headers.get('x-frame-options'), 'DENY')
  assert.equal(status.headers.get('referrer-policy'), 'no-referrer')
  assert.match(status.headers.get('content-security-policy'), /default-src 'none'/)
  expectError(await f.call('/'), 404, 'NOT_FOUND')
  expectError(await f.call('/api/session', { method: 'POST' }), 405, 'METHOD_NOT_ALLOWED')
})

test('loopback liveness and readiness disclose only bounded dependency state', async (t) => {
  const f = await fixture(t, {}, false)
  const live = await f.call('/health/live')
  assert.equal(live.status, 200)
  assert.deepEqual(live.body, { status: 'alive' })
  const ready = await f.call('/health/ready')
  assert.equal(ready.status, 200)
  assert.deepEqual(ready.body, {
    status: 'ready',
    schemaVersion: SCHEMA_VERSION,
    database: { status: 'ok', checks: 'validated', foreignKeyViolations: 0 },
    workers: { captures: 'ready', liveAnalysis: 'ready' },
  })
})

test('setup creates one organization/workspace/admin and only a real setup event', async (t) => {
  const f = await fixture(t, {}, false)
  await assert.rejects(
    bootstrap(f.app.database, { ...ADMIN, password: 'too-short' }),
    /at least 12/,
  )
  assert.equal(counts(f.app.database).organizations, 0)
  const ids = await bootstrap(f.app.database, {
    ...ADMIN,
    organization: '  Local Example  ',
    email: ' ADMIN@EXAMPLE.TEST ',
  })
  assert.ok(ids.workspaceId)
  assert.deepEqual(counts(f.app.database), {
    organizations: 1,
    workspaces: 1,
    users: 1,
    memberships: 1,
    sites: 0,
    sessions: 0,
    audit: 1,
  })
  assert.equal(f.app.database.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
  assert.equal(f.app.database.prepare('PRAGMA foreign_keys').get().foreign_keys, 1)
  const user = f.app.database.prepare('SELECT * FROM users').get()
  assert.equal(user.email, ADMIN.email)
  assert.equal(user.password_salt.length, 32)
  assert.equal(user.password_hash.length, 128)
  assert.notEqual(user.password_hash, ADMIN.password)
  assert.ok(!JSON.stringify(user).includes(ADMIN.password))
  await assert.rejects(bootstrap(f.app.database, ADMIN), /already been completed/)
  assert.deepEqual((await f.call('/api/session')).body, {
    authenticated: false,
    setupRequired: false,
  })
  const session = await f.login()
  const workspace = await f.call('/api/workspace', session)
  assert.deepEqual(workspace.body, {
    organization: { id: ids.organizationId, name: ADMIN.organization },
    workspace: { id: ids.workspaceId, name: 'Main workspace' },
    user: { id: ids.userId, name: ADMIN.name, email: ADMIN.email, role: 'admin' },
    sites: [],
  })
  const audit = await f.call('/api/audit', session)
  assert.equal(audit.body.events.length, 1)
  assert.equal(audit.body.events[0].action, 'workspace.created')
  assert.equal(audit.body.events[0].actor, ADMIN.name)
})

test('login uses opaque hashed sessions; session and logout follow the contract', async (t) => {
  const f = await fixture(t)
  for (const credentials of [
    { email: ADMIN.email, password: 'incorrect-password' },
    { email: 'absent@example.test', password: ADMIN.password },
  ])
    expectError(
      await f.call('/api/login', { method: 'POST', body: credentials }),
      401,
      'INVALID_CREDENTIALS',
    )
  const session = await f.login()
  const cookie = session.response.headers.get('set-cookie')
  assert.match(cookie, /; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800$/)
  assert.ok(!cookie.includes('Secure'))
  assert.match(session.cookie, new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{43}$`))
  assert.match(session.csrf, /^[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(session.response.body, {
    authenticated: true,
    csrfToken: session.csrf,
    user: { id: f.ids.userId, name: ADMIN.name, email: ADMIN.email, role: 'admin' },
  })
  const token = session.cookie.split('=')[1]
  const stored = f.app.database.prepare('SELECT * FROM sessions').get()
  assert.equal(stored.token_hash, hashToken(token))
  assert.ok(!JSON.stringify(stored).includes(token))
  assert.equal(stored.expires_at - stored.created_at, 8 * 60 * 60 * 1000)
  assert.deepEqual((await f.call('/api/session', session)).body, session.response.body)
  const out = await f.call('/api/logout', { ...session, method: 'POST' })
  assert.equal(out.status, 204)
  assert.equal(out.body, null)
  assert.match(out.headers.get('set-cookie'), /Max-Age=0/)
  assert.equal(counts(f.app.database).sessions, 0)
  assert.deepEqual((await f.call('/api/session', session)).body, {
    authenticated: false,
    setupRequired: false,
  })
  expectError(await f.call('/api/workspace', session), 401, 'AUTH_REQUIRED')
})

test('Origin and Host use exact allowlists, with credentialed non-wildcard CORS', async (t) => {
  const f = await fixture(t)
  for (const origin of [
    null,
    'null',
    'http://evil.test',
    'http://127.0.0.1:5173.evil.test',
    `${ORIGIN}/`,
    'https://127.0.0.1:5173',
  ]) {
    const response = await f.call('/api/login', {
      method: 'POST',
      body: { email: ADMIN.email, password: ADMIN.password },
      origin,
    })
    expectError(response, 403, 'INVALID_ORIGIN')
    assert.equal(response.headers.get('access-control-allow-origin'), null)
  }
  expectError(await f.call('/api/session', { origin: 'http://evil.test' }), 403, 'INVALID_ORIGIN')
  assert.equal((await f.call('/api/session', { origin: null })).status, 200)
  for (const origin of DEFAULT_ALLOWED_ORIGINS) {
    const response = await f.call('/api/session', { origin })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('access-control-allow-origin'), origin)
    assert.equal(response.headers.get('access-control-allow-credentials'), 'true')
    assert.equal(response.headers.get('vary'), 'Origin')
  }
  const preflight = await f.call('/api/sites', {
    method: 'OPTIONS',
    headers: {
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type,x-csrf-token',
    },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST')
  expectError(
    await f.call('/api/sites', {
      method: 'OPTIONS',
      headers: { 'Access-Control-Request-Method': 'DELETE' },
    }),
    403,
    'INVALID_PREFLIGHT',
  )
  for (const host of ['evil.test', '127.0.0.1:3002', '127.0.0.1.evil.test', 'localhost:5173']) {
    const response = await rawRequest(f.base, { headers: { Host: host } })
    assert.equal(response.status, 403)
    assert.equal(response.body.error.code, 'INVALID_HOST')
  }
  assert.throws(() => createApp({ databasePath: ':memory:', allowedOrigins: ['*'] }), /exact HTTP/)
  await assert.rejects(f.app.listen({ port: 0, host: '0.0.0.0' }), /numeric TCP port/)
  assert.throws(
    () => createApp({ databasePath: ':memory:', secureCookies: 'false' }),
    /explicit boolean TLS/,
  )
})

test('CSRF is mandatory, session-bound, and checked for logout as well as writes', async (t) => {
  const f = await fixture(t)
  const first = await f.login()
  const second = await f.login()
  assert.notEqual(first.csrf, second.csrf)
  const body = { name: 'North office', region: 'North' }
  for (const csrf of [undefined, 'wrong-token', second.csrf]) {
    expectError(
      await f.call('/api/sites', { cookie: first.cookie, csrf, method: 'POST', body }),
      403,
      'INVALID_CSRF',
    )
    expectError(
      await f.call('/api/logout', { cookie: first.cookie, csrf, method: 'POST' }),
      403,
      'INVALID_CSRF',
    )
  }
  for (const path of ['/api/sites', '/api/logout']) {
    expectError(
      await f.call(path, { ...first, method: 'POST', body, origin: null }),
      403,
      'INVALID_ORIGIN',
    )
  }
  assert.equal(counts(f.app.database).sites, 0)
  assert.equal((await f.call('/api/sites', { ...first, method: 'POST', body })).status, 201)
  const rotated = await f.login(ADMIN, { cookie: first.cookie })
  expectError(await f.call('/api/workspace', first), 401, 'AUTH_REQUIRED')
  assert.equal((await f.call('/api/workspace', rotated)).status, 200)
})

test('site creation trims input and rejects invalid, unknown and normalized duplicate fields', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  const valid = { name: '  North  Office  ', region: '  Northern region  ' }
  const created = await f.call('/api/sites', { ...session, method: 'POST', body: valid })
  assert.equal(created.status, 201)
  assert.deepEqual(Object.keys(created.body.site).sort(), [
    'createdAt',
    'id',
    'name',
    'region',
    'workspaceId',
  ])
  assert.equal(created.body.site.name, 'North  Office')
  assert.equal(created.body.site.region, 'Northern region')
  assert.equal(created.body.site.workspaceId, f.ids.workspaceId)
  assert.ok(Number.isFinite(Date.parse(created.body.site.createdAt)))
  for (const name of ['north office', ' NORTH OFFICE ', 'ＮＯＲＴＨ ＯＦＦＩＣＥ']) {
    expectError(
      await f.call('/api/sites', {
        ...session,
        method: 'POST',
        body: { name, region: 'Other region' },
      }),
      409,
      'SITE_EXISTS',
    )
  }
  for (const body of [
    null,
    [],
    'text',
    {},
    { name: 'A', region: 'North' },
    { name: 'Valid', region: 'N' },
    { name: 'a'.repeat(101), region: 'North' },
    { name: 'Valid', region: 'a'.repeat(121) },
    { name: 42, region: 'North' },
    { name: 'Valid', region: null },
    { name: 'Hidden\u0000office', region: 'North' },
    { name: '\ud800x', region: 'North' },
    { name: 'Valid', region: 'North', workspaceId: f.ids.workspaceId },
    { name: 'Valid', region: 'North', organizationId: f.ids.organizationId },
    { name: 'Valid', region: 'North', tenantId: 'other' },
    { name: 'Valid', region: 'North', role: 'admin' },
  ])
    expectError(
      await f.call('/api/sites', { ...session, method: 'POST', body }),
      400,
      'INVALID_BODY',
    )
  assert.equal(counts(f.app.database).sites, 1)
  const audit = (await f.call('/api/audit', session)).body.events
  assert.equal(audit.length, 2)
  assert.equal(audit[0].action, 'site.created')
  assert.equal(audit[0].target, 'North  Office')
  assert.equal(audit[0].actor, ADMIN.name)
  assert.deepEqual(Object.keys(audit[0]).sort(), [
    'action',
    'actor',
    'details',
    'id',
    'occurredAt',
    'target',
  ])
  assert.equal(typeof audit[0].details, 'string')
  assert.equal(
    (await f.call('/api/sites', { ...session, method: 'POST', body: { name: 'xy', region: 'ab' } }))
      .status,
    201,
  )
  assert.equal(
    (
      await f.call('/api/sites', {
        ...session,
        method: 'POST',
        body: { name: 'x'.repeat(100), region: 'y'.repeat(120) },
      })
    ).status,
    201,
  )
})

test('JSON parsing, content types, encoding, and both fixed and chunked body limits', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  for (const raw of ['{', '', '{"name":', '{"name":"Office",}']) {
    expectError(
      await f.call('/api/sites', { ...session, method: 'POST', raw }),
      400,
      'INVALID_JSON',
    )
  }
  for (const type of [
    'text/plain',
    'application/x-www-form-urlencoded',
    'application/json; charset=latin1',
  ]) {
    expectError(
      await f.call('/api/sites', {
        ...session,
        method: 'POST',
        raw: '{}',
        headers: { 'Content-Type': type },
      }),
      415,
      'UNSUPPORTED_MEDIA_TYPE',
    )
  }
  expectError(
    await f.call('/api/sites', {
      ...session,
      method: 'POST',
      raw: '{}',
      headers: { 'Content-Encoding': 'gzip' },
    }),
    415,
    'UNSUPPORTED_MEDIA_TYPE',
  )
  expectError(
    await f.call('/api/sites', {
      ...session,
      method: 'POST',
      raw: JSON.stringify({ name: 'a'.repeat(16 * 1024), region: 'North' }),
    }),
    413,
    'BODY_TOO_LARGE',
  )
  const chunked = await rawRequest(f.base, {
    path: '/api/sites',
    method: 'POST',
    headers: {
      Origin: ORIGIN,
      Cookie: session.cookie,
      'X-CSRF-Token': session.csrf,
      'Content-Type': 'application/json',
      'Transfer-Encoding': 'chunked',
    },
    chunks: ['{"name":"', 'a'.repeat(9 * 1024), 'a'.repeat(9 * 1024), '","region":"North"}'],
  })
  assert.equal(chunked.status, 413)
  assert.equal(chunked.body.error.code, 'BODY_TOO_LARGE')
  const malformedUtf8 = await rawRequest(f.base, {
    path: '/api/sites',
    method: 'POST',
    headers: {
      Origin: ORIGIN,
      Cookie: session.cookie,
      'X-CSRF-Token': session.csrf,
      'Content-Type': 'application/json',
    },
    chunks: [Buffer.from([0xff, 0xfe])],
  })
  assert.equal(malformedUtf8.status, 400)
  assert.equal(counts(f.app.database).sites, 0)
  expectError(
    await f.call('/api/login', {
      method: 'POST',
      body: { email: ADMIN.email, password: ADMIN.password, workspaceId: f.ids.workspaceId },
    }),
    400,
    'INVALID_BODY',
  )
})

test('sites, audit, credentials and active sessions persist after reopening the actual database', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  const created = await f.call('/api/sites', {
    ...session,
    method: 'POST',
    body: { name: 'Persistent office', region: 'East region' },
  })
  assert.equal(created.status, 201)
  const beforeWorkspace = (await f.call('/api/workspace', session)).body
  const beforeAudit = (await f.call('/api/audit', session)).body
  await f.reopen()
  assert.deepEqual((await f.call('/api/workspace', session)).body, beforeWorkspace)
  assert.deepEqual((await f.call('/api/audit', session)).body, beforeAudit)
  assert.deepEqual((await f.call('/api/session', session)).body, session.response.body)
  const freshSession = await f.login()
  assert.deepEqual((await f.call('/api/workspace', freshSession)).body.sites, [created.body.site])
  assert.equal(f.app.database.prepare('PRAGMA foreign_key_check').all().length, 0)
})

test('site plus audit is atomic, database errors do not leak, concurrent duplicates cannot commit', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  f.app.database.exec(`CREATE TRIGGER test_audit_failure BEFORE INSERT ON audit
    WHEN NEW.action = 'site.created' BEGIN SELECT RAISE(ABORT, 'private database failure marker'); END;`)
  const failed = await f.call('/api/sites', {
    ...session,
    method: 'POST',
    body: { name: 'Atomic site', region: 'West region' },
  })
  expectError(failed, 500, 'INTERNAL_ERROR')
  assert.ok(!failed.text.includes('private database failure marker'))
  assert.equal(counts(f.app.database).sites, 0)
  assert.equal(counts(f.app.database).audit, 1)
  f.app.database.exec('DROP TRIGGER test_audit_failure')
  const responses = await Promise.all(
    [1, 2].map(() =>
      f.call('/api/sites', {
        ...session,
        method: 'POST',
        body: { name: 'Atomic site', region: 'West region' },
      }),
    ),
  )
  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409])
  assert.equal(counts(f.app.database).sites, 1)
  assert.equal(counts(f.app.database).audit, 2)
})

test('audit database triggers prevent updates, deletes and replacement; foreign keys are active', async (t) => {
  const f = await fixture(t)
  assert.throws(() => f.app.database.exec("UPDATE audit SET details = 'changed'"), /append-only/)
  assert.throws(() => f.app.database.exec('DELETE FROM audit'), /append-only/)
  assert.throws(
    () => f.app.database.exec('INSERT OR REPLACE INTO audit SELECT * FROM audit'),
    /append-only/,
  )
  assert.throws(
    () =>
      f.app.database
        .prepare(
          'INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, ?, ?, ?)',
        )
        .run(f.ids.userId, 'nonexistent', 'admin', new Date().toISOString()),
    /FOREIGN KEY/,
  )
  assert.throws(
    () =>
      f.app.database
        .prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)')
        .run('test-hash', f.ids.userId, 'nonexistent', 'csrf', 1, 2),
    /FOREIGN KEY/,
  )
  assert.equal(counts(f.app.database).audit, 1)
})

test('membership alone scopes workspace, sites and audit across organizations', async (t) => {
  const f = await fixture(t)
  const other = {
    ...ADMIN,
    organization: 'Other Organization',
    email: 'other@example.test',
    name: 'Other Administrator',
  }
  const otherIds = await provisionWorkspace(f.app.database, other)
  const first = await f.login()
  const second = await f.login(other)
  const body = { name: 'Shared site name', region: 'North region' }
  const one = await f.call('/api/sites', { ...first, method: 'POST', body })
  const two = await f.call('/api/sites', { ...second, method: 'POST', body })
  assert.equal(one.status, 201)
  assert.equal(two.status, 201)
  assert.notEqual(one.body.site.id, two.body.site.id)
  for (const [session, ids, site] of [
    [first, f.ids, one.body.site],
    [second, otherIds, two.body.site],
  ]) {
    const workspace = await f.call(`/api/workspace?workspaceId=${otherIds.workspaceId}`, {
      ...session,
      headers: { 'X-Workspace-Id': otherIds.workspaceId },
    })
    assert.equal(workspace.body.organization.id, ids.organizationId)
    assert.equal(workspace.body.workspace.id, ids.workspaceId)
    assert.deepEqual(workspace.body.sites, [site])
    const audit = (await f.call(`/api/audit?workspaceId=${otherIds.workspaceId}`, session)).body
      .events
    assert.equal(audit.length, 2)
    assert.ok(audit.every((event) => event.actor === session.response.body.user.name))
  }
  expectError(
    await f.call('/api/sites', {
      ...first,
      method: 'POST',
      body: { ...body, workspaceId: otherIds.workspaceId },
    }),
    400,
    'INVALID_BODY',
  )
  // Privileged fixture arrangement also checks that sharing an organization never widens membership scope.
  f.app.database
    .prepare('UPDATE workspaces SET organization_id = ? WHERE id = ?')
    .run(f.ids.organizationId, otherIds.workspaceId)
  const sharedOrganization = (await f.call('/api/workspace', second)).body
  assert.equal(sharedOrganization.organization.id, f.ids.organizationId)
  assert.deepEqual(sharedOrganization.sites, [two.body.site])
  assert.deepEqual((await f.call('/api/workspace', first)).body.sites, [one.body.site])
  assert.ok(
    (await f.call('/api/audit', second)).body.events.every((event) => event.actor === other.name),
  )
  expectError(
    await f.call('/api/workspace', { cookie: `${SESSION_COOKIE}=${'a'.repeat(43)}` }),
    401,
    'AUTH_REQUIRED',
  )
  expectError(
    await f.call('/api/workspace', { cookie: `${first.cookie}; ${second.cookie}` }),
    401,
    'AUTH_REQUIRED',
  )
})

test('viewer role cannot write; live membership changes and revocation override session state', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  f.app.database
    .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ?")
    .run(f.ids.userId)
  assert.equal((await f.call('/api/session', session)).body.user.role, 'viewer')
  assert.equal((await f.call('/api/workspace', session)).status, 200)
  assert.equal((await f.call('/api/audit', session)).status, 200)
  expectError(
    await f.call('/api/sites', {
      ...session,
      method: 'POST',
      body: { name: 'Denied site', region: 'North' },
      headers: { 'X-Role': 'admin' },
    }),
    403,
    'ACCESS_DENIED',
  )
  assert.equal(counts(f.app.database).sites, 0)
  assert.equal(counts(f.app.database).audit, 1)
  assert.equal((await f.call('/api/logout', { ...session, method: 'POST' })).status, 204)
  const viewer = await f.login()
  assert.equal(viewer.response.body.user.role, 'viewer')
  f.app.database.prepare('DELETE FROM memberships WHERE user_id = ?').run(f.ids.userId)
  assert.equal(counts(f.app.database).sessions, 0)
  expectError(await f.call('/api/workspace', viewer), 401, 'AUTH_REQUIRED')
  expectError(
    await f.call('/api/login', {
      method: 'POST',
      body: { email: ADMIN.email, password: ADMIN.password },
    }),
    403,
    'ACCESS_DENIED',
  )
})

test('sessions expire on the server at the exact deadline and clear the cookie', async (t) => {
  let timestamp = Date.now()
  const f = await fixture(t, { now: () => timestamp, sessionTtlMs: 1000 })
  const session = await f.login()
  timestamp += 999
  assert.equal((await f.call('/api/session', session)).body.authenticated, true)
  timestamp += 1
  const expired = await f.call('/api/session', session)
  assert.deepEqual(expired.body, { authenticated: false, setupRequired: false })
  assert.match(expired.headers.get('set-cookie'), /Max-Age=0/)
  assert.equal(counts(f.app.database).sessions, 0)
  expectError(
    await f.call('/api/sites', {
      ...session,
      method: 'POST',
      body: { name: 'Expired site', region: 'North' },
    }),
    401,
    'AUTH_REQUIRED',
  )
})

test('site writes recheck session expiry, revocation and role after the body arrives', async (t) => {
  let timestamp = Date.now()
  const f = await fixture(t, { now: () => timestamp, sessionTtlMs: 1000 })
  for (const change of ['expire', 'revoke', 'downgrade']) {
    const session = await f.login()
    f.app.server.once('request', (request) => {
      request.once('data', () => {
        if (change === 'expire') timestamp += 1000
        if (change === 'revoke')
          f.app.database
            .prepare('DELETE FROM sessions WHERE token_hash = ?')
            .run(hashToken(session.cookie.split('=')[1]))
        if (change === 'downgrade')
          f.app.database
            .prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ?")
            .run(f.ids.userId)
      })
    })
    const response = await f.call('/api/sites', {
      ...session,
      method: 'POST',
      body: { name: 'Delayed write', region: 'North' },
    })
    expectError(
      response,
      change === 'downgrade' ? 403 : 401,
      change === 'downgrade' ? 'ACCESS_DENIED' : 'AUTH_REQUIRED',
    )
  }
  assert.equal(counts(f.app.database).sites, 0)
  assert.equal(counts(f.app.database).audit, 1)
})

test('login throttling is bounded and releases after the configured window', async (t) => {
  let timestamp = Date.now()
  const f = await fixture(t, {
    now: () => timestamp,
    rateLimit: { maxAttempts: 2, windowMs: 1000, maxEntries: 2 },
  })
  const body = { email: ADMIN.email, password: 'incorrect-password' }
  for (let attempt = 0; attempt < 2; attempt++)
    expectError(await f.call('/api/login', { method: 'POST', body }), 401, 'INVALID_CREDENTIALS')
  const limited = await f.call('/api/login', {
    method: 'POST',
    body: { email: ADMIN.email, password: ADMIN.password },
    headers: { 'X-Forwarded-For': '203.0.113.99' },
  })
  expectError(limited, 429, 'RATE_LIMITED')
  assert.equal(limited.headers.get('retry-after'), '1')
  timestamp += 1000
  await f.login()
})

test('active sessions per user are bounded and secure cookies require explicit TLS configuration', async (t) => {
  const f = await fixture(t, { secureCookies: true, rateLimit: { maxAttempts: 30 } })
  let first
  let last
  for (let index = 0; index < 12; index++) {
    last = await f.login()
    first ??= last
  }
  assert.match(last.response.headers.get('set-cookie'), /; Secure$/)
  assert.equal(counts(f.app.database).sessions, 10)
  expectError(await f.call('/api/workspace', first), 401, 'AUTH_REQUIRED')
  assert.equal((await f.call('/api/workspace', last)).status, 200)
})

test('audit returns the latest 100 actual actions in descending order', async (t) => {
  const f = await fixture(t)
  const session = await f.login()
  for (let index = 0; index < 105; index++) {
    const response = await f.call('/api/sites', {
      ...session,
      method: 'POST',
      body: { name: `Actual site ${index}`, region: 'Test region' },
    })
    assert.equal(response.status, 201)
  }
  const events = (await f.call('/api/audit', session)).body.events
  assert.equal(events.length, 100)
  assert.equal(events[0].target, 'Actual site 104')
  assert.equal(events.at(-1).target, 'Actual site 5')
  assert.ok(events.every((event, index) => index === 0 || event.id < events[index - 1].id))
  assert.equal(counts(f.app.database).audit, 106)
})

test('interactive password entry does not echo and restores raw terminal mode on completion or cancellation', async () => {
  const input = new PassThrough()
  input.isTTY = true
  input.setRawMode = (raw) => {
    input.isRaw = raw
  }
  input.pause()
  const output = new PassThrough()
  let printed = ''
  output.on('data', (chunk) => {
    printed += chunk.toString()
  })
  const pending = promptPassword('Hidden password: ', input, output)
  assert.equal(input.isRaw, true)
  input.write('private-passwoX\x7frd\r')
  assert.equal(await pending, 'private-password')
  assert.equal(input.isRaw, false)
  assert.equal(input.isPaused(), true)
  assert.equal(printed, 'Hidden password: \n')
  const cancelled = promptPassword('Hidden password: ', input, output)
  input.write('\x03')
  await assert.rejects(cancelled, /cancelled/)
  assert.equal(input.isRaw, false)
  assert.ok(!printed.includes('private-password'))
  assert.throws(() => promptPassword('Password: ', new PassThrough(), output), /TTY/)
  input.destroy()
  output.destroy()
})

test('setup CLI rejects missing/short credentials, creates no samples and never prints secrets', async (t) => {
  const directory = await mkdtemp(join(ROOT, 'server', '.api-test-cli-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const databasePath = join(directory, 'setup.sqlite')
  const env = { ...process.env, SURAKSHA_DATABASE_PATH: databasePath }
  for (const key of [
    'SURAKSHA_ADMIN_EMAIL',
    'SURAKSHA_ADMIN_PASSWORD',
    'SURAKSHA_ORGANIZATION',
    'SURAKSHA_ADMIN_NAME',
    'SURAKSHA_WORKSPACE',
  ])
    delete env[key]
  const invoke = (extra = {}) =>
    spawnSync(process.execPath, ['server/setup.mjs'], {
      cwd: ROOT,
      env: { ...env, ...extra },
      encoding: 'utf8',
    })
  const missing = invoke()
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /Set SURAKSHA_/)
  const credentials = {
    SURAKSHA_ADMIN_EMAIL: ADMIN.email,
    SURAKSHA_ADMIN_PASSWORD: ADMIN.password,
    SURAKSHA_ORGANIZATION: ADMIN.organization,
  }
  const short = invoke({ ...credentials, SURAKSHA_ADMIN_PASSWORD: 'short-key' })
  assert.equal(short.status, 1)
  assert.match(short.stderr, /at least 12/)
  assert.ok(!short.stderr.includes('short-key'))
  const success = invoke(credentials)
  assert.equal(success.status, 0, success.stderr)
  assert.match(success.stdout, /Local setup completed/)
  assert.ok(!`${success.stdout}${success.stderr}`.includes(ADMIN.password))
  const repeated = invoke(credentials)
  assert.equal(repeated.status, 1)
  assert.match(repeated.stderr, /already been completed/)
  const database = openDatabase(databasePath)
  try {
    assert.deepEqual(counts(database), {
      organizations: 1,
      workspaces: 1,
      users: 1,
      memberships: 1,
      sites: 0,
      sessions: 0,
      audit: 1,
    })
  } finally {
    database.close()
  }
})
