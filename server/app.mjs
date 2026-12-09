import { createServer } from 'node:http'
import { listenLoopback } from './http-listen.mjs'
import { randomUUID } from 'node:crypto'
import {
  openDatabase,
  setupRequired,
  transaction,
  appendAudit,
  normalizeSiteName,
  serializeSource,
  inspectDatabaseIntegrity,
  SCHEMA_VERSION,
} from './database.mjs'
import {
  normalizeEmail,
  verifyPassword,
  randomToken,
  hashToken,
  equalToken,
} from './credentials.mjs'
import {
  DEFAULT_ALLOWED_ORIGINS,
  DEFAULT_DATABASE_PATH,
  BODY_LIMIT,
  SESSION_COOKIE,
  SESSION_TTL_MS,
} from './config.mjs'
import { CaptureError, CaptureService, captureRouteMethods } from './captures.mjs'
import { WorkerBusyError } from './capture-worker.mjs'
import { StreamError, StreamService, streamRouteMethods } from './streams.mjs'
import { AnalysisError, AnalysisService, analysisRouteMethods } from './analyses.mjs'
import { HealthError, HealthService, healthRouteMethods } from './health.mjs'
import { NetworkCaptureService, networkCaptureRouteMethods } from './network-captures.mjs'
import { LiveAnalysisError, LiveAnalysisService, liveRouteMethods } from './live-analysis.mjs'
import { LiveRecordingRetentionError } from './live-recording-retention.mjs'
import {
  IntegrationError,
  IntegrationService,
  bridgeRouteMethods,
  machineReportMatch,
} from './integrations.mjs'

class ApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

function fail(status, code, message) {
  throw new ApiError(status, code, message)
}

function securityHeaders(response) {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Pragma', 'no-cache')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('X-Frame-Options', 'DENY')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; media-src 'self'; frame-ancestors 'none'",
  )
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0
    let exceeded = false
    const chunks = []
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > BODY_LIMIT) {
        if (!exceeded) reject(new ApiError(413, 'BODY_TOO_LARGE', 'Request body exceeds 16 KiB.'))
        exceeded = true
        chunks.length = 0
      } else if (!exceeded) chunks.push(chunk)
    })
    request.once('end', () => {
      if (!exceeded) resolve(Buffer.concat(chunks))
    })
    request.once('error', () =>
      reject(new ApiError(400, 'INVALID_BODY', 'Unable to read request body.')),
    )
    request.once('aborted', () =>
      reject(new ApiError(400, 'INVALID_BODY', 'Request body was interrupted.')),
    )
  })
}

async function readJson(request, optional = false) {
  const type = request.headers['content-type'] ?? ''
  if (!optional && !/^application\/json(?:\s*;\s*charset=utf-8)?\s*$/i.test(type)) {
    fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use application/json with UTF-8 encoding.')
  }
  if (request.headers['content-encoding'] && request.headers['content-encoding'] !== 'identity') {
    fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Compressed request bodies are not supported.')
  }
  const body = await readBody(request)
  if (optional && !body.length) return {}
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?\s*$/i.test(type)) {
    fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use application/json with UTF-8 encoding.')
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  } catch {
    fail(400, 'INVALID_JSON', 'Request body must be valid JSON.')
  }
}

function exactFields(body, fields) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !fields.includes(key))
  ) {
    fail(400, 'INVALID_BODY', `Only these fields are accepted: ${fields.join(', ') || '(none)'}.`)
  }
}

function siteLabel(value, label, maximum) {
  const cleaned = typeof value === 'string' ? value.trim() : ''
  if ([...cleaned].length < 2 || [...cleaned].length > maximum || /[\p{Cc}\p{Cs}]/u.test(cleaned)) {
    fail(
      400,
      'INVALID_BODY',
      `${label} must contain 2–${maximum} characters without control characters.`,
    )
  }
  return cleaned
}

function cookieToken(request) {
  const values = (request.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${SESSION_COOKIE}=`))
  if (values.length !== 1) return null
  const token = values[0].slice(SESSION_COOKIE.length + 1)
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null
}

function publicUser(row) {
  return { id: row.user_id, name: row.name, email: row.email, role: row.role }
}

function sessionPayload(row) {
  return { authenticated: true, csrfToken: row.csrf_token, user: publicUser(row) }
}

function loginLimiter({ now, windowMs, maxAttempts, maxEntries }) {
  const entries = new Map()
  return (key, response) => {
    const time = now()
    for (const [address, entry] of entries) {
      if (entry.resetAt <= time) entries.delete(address)
    }
    let entry = entries.get(key)
    if (!entry) {
      if (entries.size >= maxEntries) {
        response.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)))
        fail(429, 'RATE_LIMITED', 'Too many login attempts. Try again later.')
      }
      entry = { attempts: 0, resetAt: time + windowMs }
      entries.set(key, entry)
    }
    if (++entry.attempts > maxAttempts) {
      response.setHeader(
        'Retry-After',
        String(Math.max(1, Math.ceil((entry.resetAt - time) / 1000))),
      )
      fail(429, 'RATE_LIMITED', 'Too many login attempts. Try again later.')
    }
  }
}

/** Local API only. listen() always binds 127.0.0.1; no static hosting or network services. */
export function createApp({
  databasePath = DEFAULT_DATABASE_PATH,
  allowedOrigins = DEFAULT_ALLOWED_ORIGINS,
  secureCookies = false,
  sessionTtlMs = SESSION_TTL_MS,
  now = Date.now,
  rateLimit = {},
  mediaRoot,
  captureLimits = {},
  integrationLimits = {},
  integrationRateLimit = {},
  ffmpegPath = process.env.SURAKSHA_FFMPEG_PATH,
  decoderFactory,
  streamLimits = {},
  analysisFactory,
  networkDecoderFactory,
  liveDecoderFactory,
  liveRecorderFactory,
  liveRoot,
  liveLimits = {},
  semanticModelPath,
  semanticFactory,
} = {}) {
  const origins = new Set(allowedOrigins)
  if (
    !origins.size ||
    [...origins].some((origin) => {
      try {
        const parsed = new URL(origin)
        return (
          !['http:', 'https:'].includes(parsed.protocol) ||
          parsed.origin !== origin ||
          origin.includes('*')
        )
      } catch {
        return true
      }
    })
  )
    throw new Error(
      'allowedOrigins must contain exact HTTP(S) origins, without paths or wildcards.',
    )
  if (typeof secureCookies !== 'boolean')
    throw new Error('secureCookies must be an explicit boolean TLS setting.')
  if (
    !Number.isSafeInteger(sessionTtlMs) ||
    sessionTtlMs < 1 ||
    sessionTtlMs > 30 * 24 * 60 * 60 * 1000
  ) {
    throw new Error('Session lifetime must be between 1 millisecond and 30 days.')
  }
  const limits = { windowMs: 15 * 60 * 1000, maxAttempts: 10, maxEntries: 1000, ...rateLimit }
  if (Object.values(limits).some((value) => !Number.isSafeInteger(value) || value < 1)) {
    throw new Error('Rate limits must be positive integers.')
  }
  const database = openDatabase(databasePath)
  let captures
  let integrations
  let streams
  let analyses
  let health
  let networkCaptures
  let liveAnalyses
  try {
    streams = new StreamService({ database, now, ffmpegPath, decoderFactory, streamLimits })
    integrations = new IntegrationService({
      database,
      now,
      integrationLimits,
      integrationRateLimit,
    })
    analyses = new AnalysisService({
      database,
      now,
      ffmpegPath,
      analysisFactory,
      semanticFactory,
      semanticModelPath,
    })
    captures = new CaptureService({ database, databasePath, mediaRoot, now, captureLimits })
    analyses.captures = captures
    networkCaptures = new NetworkCaptureService({
      database,
      captures,
      streams,
      now,
      ffmpegPath,
      networkDecoderFactory,
    })
    liveAnalyses = new LiveAnalysisService({
      database,
      databasePath,
      streams,
      now,
      ffmpegPath,
      semanticFactory,
      semanticModelPath,
      liveDecoderFactory,
      liveRecorderFactory,
      liveRoot,
      liveLimits,
    })
    analyses.live = liveAnalyses
    streams.liveAnalyses = liveAnalyses
    health = new HealthService({
      database,
      captures,
      streams,
      networkCaptures,
      analyses,
      live: liveAnalyses,
      now,
      ffmpegPath,
      semanticModelPath,
    })
    streams.networkCaptures = networkCaptures
  } catch (error) {
    void streams?.close()
    database.close()
    throw error
  }
  const limitLogin = loginLimiter({ now, ...limits })
  let activeLogins = 0
  let closed = false

  async function readiness() {
    const [captureReady, liveReady] = await Promise.all([
      captures.ready.then(() => true).catch(() => false),
      liveAnalyses.ready.then(() => true).catch(() => false),
    ])
    const integrity = inspectDatabaseIntegrity(database)
    const ready = captureReady && liveReady && integrity.status === 'ok' && !closed
    return {
      status: ready ? 'ready' : 'not_ready',
      schemaVersion: SCHEMA_VERSION,
      database: {
        status: integrity.status,
        checks: integrity.status === 'ok' ? 'validated' : 'failed',
        foreignKeyViolations: integrity.foreignKeyViolations,
      },
      workers: {
        captures: captureReady ? 'ready' : 'failed',
        liveAnalysis: liveReady ? 'ready' : 'failed',
      },
    }
  }

  function setSessionCookie(response, token, clear = false) {
    response.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${clear ? 0 : Math.max(1, Math.floor(sessionTtlMs / 1000))}${secureCookies ? '; Secure' : ''}`,
    )
  }

  function getSession(request, response, { cleanupExpired = true } = {}) {
    const token = cookieToken(request)
    if (!token) return null
    const tokenHash = hashToken(token)
    if (cleanupExpired) database.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now())
    const session = database
      .prepare(
        `SELECT s.token_hash, s.csrf_token, s.user_id, s.workspace_id,
      u.name, u.email, m.role FROM sessions s
      JOIN users u ON u.id = s.user_id
      JOIN memberships m ON m.user_id = s.user_id AND m.workspace_id = s.workspace_id
      WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(tokenHash, now())
    if (!session) setSessionCookie(response, '', true)
    return session ?? null
  }

  function requireSession(request, response, options) {
    const session = getSession(request, response, options)
    if (!session) fail(401, 'AUTH_REQUIRED', 'Sign in to continue.')
    return session
  }

  async function login(request, response) {
    limitLogin(request.socket.remoteAddress ?? 'local', response)
    if (setupRequired(database))
      fail(409, 'SETUP_REQUIRED', 'Run local administrator setup before signing in.')
    const body = await readJson(request)
    exactFields(body, ['email', 'password'])
    let email
    try {
      email = normalizeEmail(body.email)
    } catch {
      fail(400, 'INVALID_BODY', 'A valid email is required.')
    }
    if (
      typeof body.password !== 'string' ||
      !body.password.length ||
      Buffer.byteLength(body.password) > 1024
    ) {
      fail(400, 'INVALID_BODY', 'A password of at most 1024 bytes is required.')
    }
    if (activeLogins >= 4) {
      response.setHeader('Retry-After', '1')
      fail(429, 'RATE_LIMITED', 'Too many simultaneous login attempts.')
    }
    const user = database.prepare('SELECT * FROM users WHERE email = ?').get(email)
    activeLogins++
    let verified
    try {
      verified = await verifyPassword(body.password, user)
    } finally {
      activeLogins--
    }
    if (!verified) fail(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.')
    const token = randomToken()
    const csrfToken = randomToken()
    const oldToken = cookieToken(request)
    const session = transaction(database, () => {
      // The client cannot choose a tenant. This increment uses the first local membership.
      const membership = database
        .prepare(
          `SELECT m.user_id, m.workspace_id, m.role, u.name, u.email
        FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.user_id = ? ORDER BY m.created_at, m.rowid LIMIT 1`,
        )
        .get(user.id)
      if (!membership) fail(403, 'ACCESS_DENIED', 'No workspace membership is available.')
      const timestamp = now()
      database.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(timestamp)
      if (oldToken)
        database.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(oldToken))
      // Bound stored active sessions per user, including repeated successful logins.
      database
        .prepare(
          `DELETE FROM sessions WHERE token_hash IN
        (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET 9)`,
        )
        .run(user.id)
      database
        .prepare(
          `INSERT INTO sessions
        (token_hash, user_id, workspace_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          hashToken(token),
          user.id,
          membership.workspace_id,
          csrfToken,
          timestamp,
          timestamp + sessionTtlMs,
        )
      return { ...membership, csrf_token: csrfToken }
    })
    setSessionCookie(response, token)
    json(response, 200, sessionPayload(session))
  }

  async function handle(request, response) {
    securityHeaders(response)
    // Validate the literal Host, not forwarded headers; reject DNS rebinding names.
    const port = request.socket.localPort
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host)) {
      fail(403, 'INVALID_HOST', 'Request host is not allowed.')
    }
    if (!request.url?.startsWith('/') || request.url.startsWith('//')) {
      fail(400, 'INVALID_URL', 'Invalid request URL.')
    }
    const path = new URL(request.url, 'http://127.0.0.1').pathname
    const machineRoute = machineReportMatch(path)
    // This is the only Origin exemption: a machine feed POST. Never advertise CORS
    // here (including failures or OPTIONS), and retain literal loopback Host checks.
    if (machineRoute) {
      if (request.method !== 'POST') {
        // OPTIONS is expressly rejected, not preflighted. Other HTTP mutations
        // retain the global exact-Origin requirement even on this machine path.
        const origin = request.headers.origin
        if (
          request.method !== 'OPTIONS' &&
          ((origin && !origins.has(origin)) ||
            (!['GET', 'HEAD'].includes(request.method) && !origin))
        )
          fail(403, 'INVALID_ORIGIN', 'Request origin is not allowed.')
        response.setHeader('Allow', 'POST')
        fail(405, 'METHOD_NOT_ALLOWED', 'Feed intake supports only machine POST requests.')
      }
      const result = await integrations.intake(machineRoute[1], request, readJson)
      return json(response, result.status, result.body)
    }
    const origin = request.headers.origin
    const mutation = !['GET', 'HEAD', 'OPTIONS'].includes(request.method)
    if (
      (origin && !origins.has(origin)) ||
      ((mutation || request.method === 'OPTIONS') && !origin)
    ) {
      fail(403, 'INVALID_ORIGIN', 'Request origin is not allowed.')
    }
    if (origin) {
      response.setHeader('Access-Control-Allow-Origin', origin)
      response.setHeader('Access-Control-Allow-Credentials', 'true')
      response.setHeader('Vary', 'Origin')
    }
    const routes = {
      '/health/live': 'GET',
      '/health/ready': 'GET',
      '/api/session': 'GET',
      '/api/login': 'POST',
      '/api/logout': 'POST',
      '/api/workspace': 'GET',
      '/api/sites': 'POST',
      '/api/audit': 'GET',
      '/api/storage': 'GET',
    }
    const sourceRoute = /^\/api\/sites\/([^/]+)\/sources$/.exec(path)
    const captureMethods = captureRouteMethods(path)
    const captureRoute = Boolean(captureMethods)
    const bridgeMethods = bridgeRouteMethods(path)
    const streamMethods = streamRouteMethods(path)
    const analysisMethods = analysisRouteMethods(path)
    const healthMethods = healthRouteMethods(path)
    const networkCaptureMethods = networkCaptureRouteMethods(path)
    const liveMethods = liveRouteMethods(path)
    const methods = sourceRoute
      ? ['GET', 'POST']
      : (networkCaptureMethods ??
        liveMethods ??
        healthMethods ??
        analysisMethods ??
        streamMethods ??
        bridgeMethods ??
        captureMethods ??
        (Object.hasOwn(routes, path) ? [routes[path]] : null))
    if (!methods) fail(404, 'NOT_FOUND', 'API route not found.')
    const frameUploadRoute = /^\/api\/captures\/[^/]+\/frames$/.test(path)
    // The raw route uses a streaming byte counter only AFTER session/role/scope checks.
    // Draining up to that bound also avoids resetting fixed-size uploads before their 413
    // response is readable on Windows. Every other route keeps its original JSON limit.
    if (
      !(frameUploadRoute && request.method === 'POST') &&
      Number(request.headers['content-length'] ?? 0) > BODY_LIMIT
    ) {
      fail(413, 'BODY_TOO_LARGE', 'Request body exceeds 16 KiB.')
    }
    if (request.method === 'OPTIONS') {
      const allowedHeaders = frameUploadRoute
        ? ['content-type', 'x-csrf-token', 'x-frame-sequence', 'x-client-captured-at']
        : ['content-type', 'x-csrf-token']
      const requestedHeaders = (request.headers['access-control-request-headers'] ?? '')
        .toLowerCase()
        .split(',')
        .map((header) => header.trim())
        .filter(Boolean)
      if (
        !methods.includes(request.headers['access-control-request-method']) ||
        requestedHeaders.some((header) => !allowedHeaders.includes(header))
      ) {
        fail(403, 'INVALID_PREFLIGHT', 'Requested method or headers are not allowed.')
      }
      response.setHeader('Access-Control-Allow-Methods', methods.join(', '))
      response.setHeader('Access-Control-Allow-Headers', allowedHeaders.join(', '))
      response.writeHead(204).end()
      return
    }
    if (!methods.includes(request.method)) {
      response.setHeader('Allow', `${methods.join(', ')}, OPTIONS`)
      fail(405, 'METHOD_NOT_ALLOWED', 'Method is not supported by this API route.')
    }
    if (path === '/api/login') return login(request, response)
    if (path === '/health/live') return json(response, 200, { status: 'alive' })
    if (path === '/health/ready') {
      const body = await readiness()
      return json(response, body.status === 'ready' ? 200 : 503, body)
    }
    if (path === '/api/session') {
      const session = getSession(request, response)
      return json(
        response,
        200,
        session
          ? sessionPayload(session)
          : { authenticated: false, setupRequired: setupRequired(database) },
      )
    }
    const session = requireSession(request, response, {
      // Listing registrations is read-only, even when another session has expired.
      cleanupExpired:
        !(
          sourceRoute ||
          captureRoute ||
          bridgeMethods ||
          streamMethods ||
          analysisMethods ||
          networkCaptureMethods ||
          liveMethods ||
          healthMethods ||
          path === '/api/storage'
        ) || request.method !== 'GET',
    })
    if (mutation && !equalToken(request.headers['x-csrf-token'], session.csrf_token)) {
      fail(403, 'INVALID_CSRF', 'A valid session CSRF token is required.')
    }
    if (analysisMethods) {
      const result = await analyses.route(path, request, session, readJson)
      return json(response, result.status, result.body)
    }
    if (healthMethods) return json(response, 200, await health.route(path, session, request))
    if (networkCaptureMethods)
      return json(
        response,
        path.endsWith('/capture') ? 201 : 200,
        await networkCaptures.route(path, request, session, readJson),
      )
    if (liveMethods) {
      const result = await liveAnalyses.route(path, request, session, readJson)
      if (result.bytes) {
        response.writeHead(result.status || 200, {
          'Content-Type': result.contentType,
          'Content-Length': result.bytes.length,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        response.end(result.bytes)
        return
      }
      return json(response, result.status, result.body)
    }
    if (bridgeMethods) {
      const result = await integrations.browser(path, request, session, readJson)
      return json(response, result.status, result.body)
    }
    if (
      (captureRoute || path === '/api/storage') &&
      (new URL(request.url, 'http://127.0.0.1').search ||
        [
          'x-workspace-id',
          'x-tenant-id',
          'x-organization-id',
          'x-path',
          'x-file-path',
          'content-disposition',
        ].some((header) => request.headers[header] !== undefined))
    )
      fail(400, 'INVALID_BODY', 'This request cannot supply tenant, path, or query parameters.')
    if (streamMethods) {
      const result = await streams.route(path, request, session, readJson)
      if (result.bytes) {
        response.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': result.bytes.length,
          'X-Frame-Sequence': String(result.sequence),
          'X-Decoded-At': result.decodedAt,
        })
        response.end(result.bytes)
        return
      }
      return json(
        response,
        request.method === 'POST' && path.endsWith('/network-sources') ? 201 : 200,
        result,
      )
    }
    if (path === '/api/storage') return json(response, 200, await captures.storageHealth(session))
    const sourceCaptureRoute = /^\/api\/sites\/([^/]+)\/sources\/([^/]+)\/captures$/.exec(path)
    const siteCaptureRoute = /^\/api\/sites\/([^/]+)\/captures$/.exec(path)
    const captureRouteMatch = /^\/api\/captures\/([^/]+)$/.exec(path)
    const captureFramesRoute = /^\/api\/captures\/([^/]+)\/frames$/.exec(path)
    const captureFrameRoute = /^\/api\/captures\/([^/]+)\/frames\/([^/]+)$/.exec(path)
    if (sourceCaptureRoute) {
      const [siteId, sourceId] = sourceCaptureRoute.slice(1)
      if (request.method === 'GET')
        return json(response, 200, await captures.listSourceCaptures(siteId, sourceId, session))
      const body = await readJson(request)
      return json(response, 201, await captures.start(siteId, sourceId, session, body))
    }
    if (siteCaptureRoute)
      return json(response, 200, await captures.listSiteCaptures(siteCaptureRoute[1], session))
    if (captureFramesRoute) {
      const result = await captures.upload(captureFramesRoute[1], request, session)
      return json(response, result.status, {
        frame: result.frame,
        capture: result.capture,
      })
    }
    if (captureFrameRoute) {
      const result = await captures.frame(captureFrameRoute[1], captureFrameRoute[2], session)
      response.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': result.bytes.length,
      })
      response.end(result.bytes)
      return
    }
    if (captureRouteMatch)
      return json(response, 200, await captures.getCapture(captureRouteMatch[1], session))
    const stopRoute = /^\/api\/captures\/([^/]+)\/stop$/.exec(path)
    const deleteRoute = /^\/api\/captures\/([^/]+)\/delete$/.exec(path)
    if (stopRoute) {
      const body = await readJson(request)
      return json(response, 200, await captures.stop(stopRoute[1], session, body))
    }
    if (deleteRoute) {
      const body = await readJson(request)
      return json(response, 200, await captures.delete(deleteRoute[1], session, body))
    }
    if (path === '/api/logout') {
      exactFields(await readJson(request, true), [])
      requireSession(request, response)
      database.prepare('DELETE FROM sessions WHERE token_hash = ?').run(session.token_hash)
      setSessionCookie(response, '', true)
      response.writeHead(204).end()
      return
    }
    if (path === '/api/workspace') {
      const workspace = database
        .prepare(
          `SELECT w.id, w.name, o.id AS organization_id, o.name AS organization_name
        FROM workspaces w JOIN organizations o ON o.id = w.organization_id WHERE w.id = ?`,
        )
        .get(session.workspace_id)
      const sites = database
        .prepare(
          `SELECT id, workspace_id AS workspaceId, name, region, created_at AS createdAt
        FROM sites WHERE workspace_id = ? ORDER BY created_at, rowid`,
        )
        .all(session.workspace_id)
      return json(response, 200, {
        organization: { id: workspace.organization_id, name: workspace.organization_name },
        workspace: { id: workspace.id, name: workspace.name },
        user: publicUser(session),
        sites,
      })
    }
    if (path === '/api/audit') {
      const events = database
        .prepare(
          `SELECT id, occurred_at AS occurredAt, actor, action, target, details
        FROM audit WHERE workspace_id = ? ORDER BY occurred_at DESC, id DESC LIMIT 100`,
        )
        .all(session.workspace_id)
      return json(response, 200, { events })
    }
    if (sourceRoute) {
      const siteId = sourceRoute[1]
      function requireSite() {
        const site = database
          .prepare('SELECT id FROM sites WHERE id = ? AND workspace_id = ?')
          .get(siteId, session.workspace_id)
        if (!site) fail(404, 'NOT_FOUND', 'Site not found.')
      }
      requireSite()
      if (request.method === 'GET') {
        const sources = database
          .prepare(
            `SELECT source.*, u.name AS created_by_name FROM sources source
          JOIN sites site ON site.id = source.site_id
          JOIN users u ON u.id = source.created_by
          WHERE site.id = ? AND site.workspace_id = ? AND source.kind='browser_camera'
          ORDER BY source.created_at, source.rowid`,
          )
          .all(siteId, session.workspace_id)
          .map(serializeSource)
        return json(response, 200, { sources })
      }
      if (session.role !== 'admin')
        fail(403, 'ACCESS_DENIED', 'Administrator membership is required to register sources.')
      const body = await readJson(request)
      exactFields(body, ['name', 'kind'])
      const name = siteLabel(body.name, 'Source name', 100)
      if (body.kind !== 'browser_camera')
        fail(400, 'INVALID_BODY', 'Source kind must be browser_camera.')
      const normalizedName = normalizeSiteName(name)
      const source = transaction(database, () => {
        // The body read yields: recheck authority and site scope before committing.
        const membership = database
          .prepare(
            `SELECT m.role, u.name FROM sessions s
          JOIN memberships m ON m.user_id = s.user_id AND m.workspace_id = s.workspace_id
          JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND s.expires_at > ? AND s.workspace_id = ? AND s.user_id = ?`,
          )
          .get(session.token_hash, now(), session.workspace_id, session.user_id)
        if (!membership) fail(401, 'AUTH_REQUIRED', 'Sign in to continue.')
        if (membership.role !== 'admin')
          fail(403, 'ACCESS_DENIED', 'Administrator membership is required to register sources.')
        requireSite()
        if (
          database
            .prepare(
              `SELECT 1 FROM sources source JOIN sites site ON site.id = source.site_id
            WHERE site.id = ? AND site.workspace_id = ? AND source.normalized_name = ? AND source.kind='browser_camera'`,
            )
            .get(siteId, session.workspace_id, normalizedName)
        ) {
          fail(409, 'SOURCE_EXISTS', 'A source with this name already exists in the site.')
        }
        const created = {
          id: randomUUID(),
          site_id: siteId,
          name,
          kind: 'browser_camera',
          created_by: session.user_id,
          created_by_name: membership.name,
          created_at: new Date(now()).toISOString(),
        }
        database
          .prepare(
            `INSERT INTO sources (id, site_id, name, normalized_name, kind, created_by, created_at)
          SELECT ?, site.id, ?, ?, ?, ?, ? FROM sites site
          WHERE site.id = ? AND site.workspace_id = ?`,
          )
          .run(
            created.id,
            name,
            normalizedName,
            created.kind,
            created.created_by,
            created.created_at,
            siteId,
            session.workspace_id,
          )
        appendAudit(database, {
          workspaceId: session.workspace_id,
          userId: session.user_id,
          occurredAt: created.created_at,
          actor: membership.name,
          action: 'source.registered',
          target: name,
          details: `Registered browser_camera source ${created.id} for site ${siteId}.`,
        })
        return serializeSource(created)
      })
      return json(response, 201, { source })
    }
    if (path === '/api/sites') {
      if (session.role !== 'admin')
        fail(403, 'ACCESS_DENIED', 'Administrator membership is required to create sites.')
      const body = await readJson(request)
      exactFields(body, ['name', 'region'])
      const name = siteLabel(body.name, 'Site name', 100)
      const region = siteLabel(body.region, 'Region', 120)
      const normalizedName = normalizeSiteName(name)
      const site = transaction(database, () => {
        // Recheck after reading the body: the session can expire or be revoked while awaiting it.
        const membership = database
          .prepare(
            `SELECT m.role FROM memberships m JOIN sessions s
          ON s.user_id = m.user_id AND s.workspace_id = m.workspace_id
          WHERE s.token_hash = ? AND s.expires_at > ?`,
          )
          .get(session.token_hash, now())
        if (!membership) fail(401, 'AUTH_REQUIRED', 'Sign in to continue.')
        if (membership.role !== 'admin')
          fail(403, 'ACCESS_DENIED', 'Administrator membership is required to create sites.')
        if (
          database
            .prepare('SELECT 1 FROM sites WHERE workspace_id = ? AND normalized_name = ?')
            .get(session.workspace_id, normalizedName)
        ) {
          fail(409, 'SITE_EXISTS', 'A site with this name already exists in the workspace.')
        }
        const created = {
          id: randomUUID(),
          workspaceId: session.workspace_id,
          name,
          region,
          createdAt: new Date(now()).toISOString(),
        }
        database
          .prepare(
            'INSERT INTO sites (id, workspace_id, name, normalized_name, region, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run(created.id, created.workspaceId, name, normalizedName, region, created.createdAt)
        appendAudit(database, {
          workspaceId: session.workspace_id,
          userId: session.user_id,
          occurredAt: created.createdAt,
          actor: session.name,
          action: 'site.created',
          target: name,
          details: `Created site in ${region}.`,
        })
        return created
      })
      return json(response, 201, { site })
    }
  }

  const server = createServer(
    { requestTimeout: 15_000, headersTimeout: 10_000, maxHeaderSize: 16 * 1024 },
    (request, response) => {
      handle(request, response).catch((error) => {
        if (response.headersSent || response.destroyed) return
        // Do not expose stack traces, database errors, credentials or request payloads.
        const known =
          error instanceof ApiError ||
          error instanceof CaptureError ||
          error instanceof IntegrationError ||
          error instanceof StreamError ||
          error instanceof AnalysisError ||
          error instanceof HealthError ||
          error instanceof LiveAnalysisError ||
          error instanceof LiveRecordingRetentionError ||
          error instanceof WorkerBusyError
        if (known && error.headers)
          for (const [name, value] of Object.entries(error.headers)) response.setHeader(name, value)
        response.setHeader('Connection', 'close')
        request.resume()
        json(response, known ? error.status : 500, {
          error: {
            code: known ? error.code : 'INTERNAL_ERROR',
            message: known ? error.message : 'The request could not be completed.',
          },
        })
      })
    },
  )
  server.maxRequestsPerSocket = 100
  server.keepAliveTimeout = 5_000
  server.on('clientError', (_error, socket) => {
    if (socket.writable && !socket.writableEnded) {
      const body = JSON.stringify({
        error: { code: 'INVALID_REQUEST', message: 'Malformed HTTP request.' },
      })
      socket.end(
        `HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      )
    } else socket.destroy()
  })

  return {
    server,
    database,
    streams,
    analyses,
    health,
    networkCaptures,
    liveAnalyses,
    async listen(port = 3001) {
      if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw new Error('listen accepts only a numeric TCP port.')
      if (closed) throw new Error('Application has been closed.')
      await captures.ready
      await liveAnalyses.ready
      if (closed) throw new Error('Application has been closed.')
      return listenLoopback(server, port)
    },
    async close() {
      if (closed) return
      closed = true
      if (server.listening)
        await new Promise((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        )
      await captures.ready.catch(() => {})
      await liveAnalyses.close()
      await networkCaptures.close()
      await streams.close()
      await analyses.close()
      await captures.close()
      database.close()
    },
  }
}
