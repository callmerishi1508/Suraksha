import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { appendAudit, transaction } from './database.mjs'
import { hashToken, randomToken } from './credentials.mjs'

const KINDS = ['vms', 'traffic', 'access_control', 'operations']
const TYPES = ['camera_offline', 'zone_entry', 'line_crossing', 'traffic_queue', 'equipment_alarm']
const FORBIDDEN_HEADERS = [
  'x-workspace-id',
  'x-tenant-id',
  'x-organization-id',
  'x-path',
  'x-file-path',
  'content-disposition',
]
const INTEGRATIONS = `SELECT i.*, u.name AS created_by_name FROM integrations i
  JOIN sites s ON s.id = i.site_id AND s.workspace_id = i.workspace_id
  JOIN users u ON u.id = i.created_by`
const REPORTS = `SELECT r.*, i.name AS integration_name, i.kind AS integration_kind,
  u.name AS reviewed_by_name FROM external_reports r
  JOIN integrations i ON i.id = r.integration_id AND i.site_id = r.site_id AND i.workspace_id = r.workspace_id
  JOIN sites s ON s.id = r.site_id AND s.workspace_id = r.workspace_id
  LEFT JOIN users u ON u.id = r.reviewed_by`

export class IntegrationError extends Error {
  constructor(status, code, message, headers) {
    super(message)
    Object.assign(this, { status, code, headers })
  }
}
function fail(status, code, message) {
  throw new IntegrationError(status, code, message)
}
function invalid(message) {
  fail(400, 'INVALID_BODY', message)
}
function missing() {
  fail(404, 'NOT_FOUND', 'Record not found.')
}
function unauthorized() {
  fail(401, 'INVALID_FEED_CREDENTIAL', 'A valid active feed credential is required.')
}
function fields(body, required, optional = []) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    required.some((key) => !Object.hasOwn(body, key)) ||
    Object.keys(body).some((key) => ![...required, ...optional].includes(key))
  )
    invalid(`Only these fields are accepted: ${[...required, ...optional].join(', ') || '(none)'}.`)
}
function text(value, label, minimum, maximum, multiline = false) {
  if (
    typeof value !== 'string' ||
    [...value].length < minimum ||
    [...value].length > maximum ||
    /[\p{Cc}\p{Cs}\p{Cf}\p{Zl}\p{Zp}]/u.test(multiline ? value.replaceAll('\n', '') : value) ||
    (minimum > 0 && value.trim().length < minimum)
  )
    invalid(
      `${label} must contain ${minimum}–${maximum} characters without prohibited control characters.`,
    )
  return value
}
function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value))
    invalid('occurredAt must be a finite UTC ISO timestamp (four-digit year).')
  const millis = Date.parse(value)
  const normalized = value.replace(
    /(?:\.(\d{1,3}))?Z$/,
    (_match, fraction) => `.${(fraction ?? '').padEnd(3, '0')}Z`,
  )
  if (!Number.isFinite(millis) || new Date(millis).toISOString() !== normalized)
    invalid('occurredAt must be a finite UTC ISO timestamp (four-digit year).')
  return value // Publisher assertion, deliberately not a source-capture or freshness claim.
}
export function serializeIntegration(row) {
  return {
    id: row.id,
    siteId: row.site_id,
    sourceId: row.source_id,
    name: row.name,
    kind: row.kind,
    purpose: row.purpose,
    state: row.revoked_at === null ? 'active' : 'revoked',
    createdAt: row.created_at,
    createdBy: row.created_by_name,
    revokedAt: row.revoked_at,
    lastReceivedAt: row.last_received_at,
  }
}
export function serializeReport(row) {
  return {
    id: row.id,
    siteId: row.site_id,
    sourceId: row.source_id,
    integrationId: row.integration_id,
    integrationName: row.integration_name,
    integrationKind: row.integration_kind,
    externalId: row.external_id,
    type: row.type,
    occurredAt: row.occurred_at,
    receivedAt: row.received_at,
    summary: row.summary,
    location: row.location,
    classification: 'external_report',
    state: row.state,
    reviewedAt: row.reviewed_at,
    reviewedBy: row.reviewed_by_name ?? null,
    reviewNote: row.review_note,
  }
}
export function machineReportMatch(path) {
  return /^\/api\/integrations\/([^/]+)\/reports$/.exec(path)
}
export function bridgeRouteMethods(path) {
  if (/^\/api\/sites\/[^/]+\/integrations$/.test(path)) return ['GET', 'POST']
  if (/^\/api\/sites\/[^/]+\/reports$/.test(path) || /^\/api\/reports\/[^/]+$/.test(path))
    return ['GET']
  if (
    /^\/api\/integrations\/[^/]+\/revoke$/.test(path) ||
    /^\/api\/reports\/[^/]+\/review$/.test(path)
  )
    return ['POST']
  return null
}
export function assertBridgeRequest(request) {
  if (
    new URL(request.url, 'http://127.0.0.1').search ||
    FORBIDDEN_HEADERS.some((header) => request.headers[header] !== undefined)
  )
    invalid('This request cannot supply tenant, path, or query parameters.')
}

// Bounded in-memory attempt accounting. Unknown IDs never allocate per-feed entries.
function limiter(now, options) {
  const entries = new Map()
  return (key, maximum) => {
    const time = now()
    for (const [id, entry] of entries) if (entry.resetAt <= time) entries.delete(id)
    let entry = entries.get(key)
    if (!entry && entries.size < options.maxEntries) {
      entry = { attempts: 0, resetAt: time + options.windowMs }
      entries.set(key, entry)
    }
    if (!entry || ++entry.attempts > maximum) {
      const retry = Math.max(
        1,
        Math.ceil(((entry?.resetAt ?? time + options.windowMs) - time) / 1000),
      )
      throw new IntegrationError(
        429,
        'RATE_LIMITED',
        'Too many feed intake attempts. Try again later.',
        { 'Retry-After': String(retry) },
      )
    }
  }
}

/** Software-only local event bridge. No network camera, identity or enforcement integration. */
export class IntegrationService {
  constructor({ database, now, integrationLimits = {}, integrationRateLimit = {} }) {
    this.database = database
    this.now = now
    this.limits = {
      activePerWorkspace: 20,
      retainedPerWorkspace: 1000,
      reportsPerWorkspace: 5000,
      ...integrationLimits,
    }
    this.rate = {
      windowMs: 60000,
      perIntegration: 60,
      unauthenticated: 120,
      maxEntries: 1001,
      ...integrationRateLimit,
    }
    if (
      [...Object.values(this.limits), ...Object.values(this.rate)].some(
        (value) => !Number.isSafeInteger(value) || value < 1,
      )
    )
      throw new Error('Integration limits must be positive integers.')
    this.attempt = limiter(now, this.rate)
  }
  site(id, session) {
    if (
      !this.database
        .prepare('SELECT 1 FROM sites WHERE id = ? AND workspace_id = ?')
        .get(id, session.workspace_id)
    )
      missing()
  }
  integration(id, session) {
    const row = this.database
      .prepare(`${INTEGRATIONS} WHERE i.id = ? AND i.workspace_id = ?`)
      .get(id, session.workspace_id)
    if (!row) missing()
    return row
  }
  report(id, session) {
    const row = this.database
      .prepare(`${REPORTS} WHERE r.id = ? AND r.workspace_id = ?`)
      .get(id, session.workspace_id)
    if (!row) missing()
    return row
  }
  admin(session) {
    if (session.role !== 'admin')
      fail(
        403,
        'ACCESS_DENIED',
        'Administrator membership is required to manage external feeds and review reports.',
      )
  }
  liveSession(session) {
    const row = this.database
      .prepare(
        `SELECT m.role, u.name FROM sessions s
      JOIN memberships m ON m.user_id = s.user_id AND m.workspace_id = s.workspace_id
      JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?
      AND s.user_id = ? AND s.workspace_id = ?`,
      )
      .get(session.token_hash, this.now(), session.user_id, session.workspace_id)
    if (!row) fail(401, 'AUTH_REQUIRED', 'Sign in to continue.')
    this.admin(row)
    return row
  }
  audit(row, actor, action, target, details, occurredAt = new Date(this.now()).toISOString()) {
    appendAudit(this.database, {
      workspaceId: row.workspace_id,
      userId: row.user_id ?? row.created_by,
      occurredAt,
      actor,
      action,
      target,
      details,
    })
  }
  source(id, siteId) {
    if (
      id !== null &&
      (typeof id !== 'string' ||
        !this.database
          .prepare("SELECT 1 FROM sources WHERE id = ? AND site_id = ? AND kind = 'browser_camera'")
          .get(id, siteId))
    )
      missing()
  }
  async browser(path, request, session, readJson) {
    assertBridgeRequest(request)
    const siteIntegrations = /^\/api\/sites\/([^/]+)\/integrations$/.exec(path)
    if (siteIntegrations) {
      const siteId = siteIntegrations[1]
      this.site(siteId, session)
      if (request.method === 'GET')
        return {
          status: 200,
          body: {
            integrations: this.database
              .prepare(
                `${INTEGRATIONS} WHERE i.site_id = ? AND i.workspace_id = ? ORDER BY i.created_at DESC, i.rowid DESC`,
              )
              .all(siteId, session.workspace_id)
              .map(serializeIntegration),
          },
        }
      this.admin(session)
      const body = await readJson(request)
      fields(body, ['authorized', 'name', 'purpose', 'kind'], ['sourceId'])
      const sourceId = body.sourceId === undefined ? null : body.sourceId
      if (body.authorized !== true) invalid('Explicit authorization confirmation is required.')
      const name = text(body.name, 'Name', 2, 80)
      const purpose = text(body.purpose, 'Purpose', 10, 300)
      if (!KINDS.includes(body.kind)) invalid('Unsupported integration kind.')
      const token = `suraksha_feed_${randomToken()}`
      const integration = transaction(this.database, () => {
        const member = this.liveSession(session)
        this.site(siteId, session)
        this.source(sourceId, siteId)
        if (
          this.database
            .prepare(
              'SELECT count(*) AS n FROM integrations WHERE workspace_id = ? AND revoked_at IS NULL',
            )
            .get(session.workspace_id).n >= this.limits.activePerWorkspace
        )
          fail(
            409,
            'INTEGRATION_LIMIT',
            'Active feed limit reached for this workspace. Revoke an unused feed first.',
          )
        if (
          this.database
            .prepare('SELECT count(*) AS n FROM integrations WHERE workspace_id = ?')
            .get(session.workspace_id).n >= this.limits.retainedPerWorkspace
        )
          fail(
            409,
            'INTEGRATION_HISTORY_LIMIT',
            'Retained feed registration limit reached for this workspace. Registration deletion is not implemented.',
          )
        const id = randomUUID(),
          at = new Date(this.now()).toISOString()
        this.database
          .prepare(
            `INSERT INTO integrations
          (id, workspace_id, site_id, source_id, created_by, name, purpose, kind, token_hash, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            session.workspace_id,
            siteId,
            sourceId,
            session.user_id,
            name,
            purpose,
            body.kind,
            hashToken(token),
            at,
          )
        this.audit(
          session,
          member.name,
          'integration.created',
          name,
          `Issued a local feed credential for integration ${id}, site ${siteId}; operator explicitly confirmed authorized use. No connectivity is asserted.`,
          at,
        )
        return serializeIntegration(this.integration(id, session))
      })
      return { status: 201, body: { integration, token } }
    }
    const revoke = /^\/api\/integrations\/([^/]+)\/revoke$/.exec(path)
    if (revoke) {
      this.integration(revoke[1], session)
      this.admin(session)
      fields(await readJson(request), [])
      const integration = transaction(this.database, () => {
        const member = this.liveSession(session),
          row = this.integration(revoke[1], session)
        if (row.revoked_at === null) {
          const at = new Date(this.now()).toISOString()
          this.database
            .prepare('UPDATE integrations SET revoked_at = ? WHERE id = ?')
            .run(at, row.id)
          this.audit(
            session,
            member.name,
            'integration.revoked',
            row.name,
            `Revoked local feed credential for integration ${row.id}; pending intake is invalidated.`,
            at,
          )
        }
        return serializeIntegration(this.integration(row.id, session))
      })
      return { status: 200, body: { integration } }
    }
    const list = /^\/api\/sites\/([^/]+)\/reports$/.exec(path)
    if (list) {
      this.site(list[1], session)
      const counts = { new: 0, acknowledged: 0, dismissed: 0, total: 0 }
      for (const row of this.database
        .prepare(
          'SELECT state, count(*) AS n FROM external_reports WHERE site_id = ? AND workspace_id = ? GROUP BY state',
        )
        .all(list[1], session.workspace_id)) {
        counts[row.state] = row.n
        counts.total += row.n
      }
      return {
        status: 200,
        body: {
          reports: this.database
            .prepare(
              `${REPORTS} WHERE r.site_id = ? AND r.workspace_id = ? ORDER BY r.received_at DESC, r.rowid DESC LIMIT 100`,
            )
            .all(list[1], session.workspace_id)
            .map(serializeReport),
          counts,
        },
      }
    }
    const get = /^\/api\/reports\/([^/]+)$/.exec(path)
    if (get) return { status: 200, body: { report: serializeReport(this.report(get[1], session)) } }
    const review = /^\/api\/reports\/([^/]+)\/review$/.exec(path)
    this.report(review[1], session)
    this.admin(session)
    const body = await readJson(request)
    fields(body, ['state', 'note'], ['expectedReview'])
    if (!['acknowledged', 'dismissed'].includes(body.state))
      invalid('Review state must be acknowledged or dismissed.')
    const note = text(body.note, 'Review note', 0, 500, true)
    if (Object.hasOwn(body, 'expectedReview')) {
      fields(body.expectedReview, ['state', 'note', 'at'])
      if (!['new', 'acknowledged', 'dismissed'].includes(body.expectedReview.state))
        invalid('Expected review state is invalid.')
      if (body.expectedReview.note !== null)
        text(body.expectedReview.note, 'Expected review note', 0, 500, true)
      if (body.expectedReview.at !== null) timestamp(body.expectedReview.at)
    }
    const report = transaction(this.database, () => {
      const member = this.liveSession(session),
        row = this.report(review[1], session)
      if (
        body.expectedReview &&
        (row.state !== body.expectedReview.state ||
          row.review_note !== body.expectedReview.note ||
          row.reviewed_at !== body.expectedReview.at)
      )
        fail(
          409,
          'REVIEW_CONFLICT',
          'This report was reviewed again. Refresh and load its latest review before making a new disposition.',
        )
      if (row.state !== body.state || row.review_note !== note) {
        const at = new Date(this.now()).toISOString()
        this.database
          .prepare(
            'UPDATE external_reports SET state = ?, reviewed_at = ?, reviewed_by = ?, review_note = ? WHERE id = ?',
          )
          .run(body.state, at, session.user_id, note, row.id)
        this.audit(
          session,
          member.name,
          'external_report.reviewed',
          row.id,
          `Reviewed external report ${row.id}; state ${body.state}. No external action was performed.`,
          at,
        )
      }
      return serializeReport(this.report(row.id, session))
    })
    return { status: 200, body: { report } }
  }
  authorize(id, token) {
    // Token material is hashed before lookup, never stored or logged. Compare fixed-length
    // digests in constant time even on misses; also bind the credential to this route ID.
    const digest = hashToken(token ?? '')
    const row = this.database
      .prepare(
        `SELECT i.* FROM integrations i
      JOIN sites s ON s.id = i.site_id AND s.workspace_id = i.workspace_id
      JOIN memberships m ON m.user_id = i.created_by AND m.workspace_id = i.workspace_id
      WHERE i.token_hash = ? AND i.id = ? AND i.revoked_at IS NULL AND m.role = 'admin'
      AND (i.source_id IS NULL OR EXISTS (SELECT 1 FROM sources source WHERE source.id = i.source_id
        AND source.site_id = i.site_id AND source.kind = 'browser_camera'))`,
      )
      .get(digest, id)
    const equal = timingSafeEqual(
      Buffer.from(digest, 'hex'),
      Buffer.from(row?.token_hash ?? '0'.repeat(64), 'hex'),
    )
    if (!row || !equal || !/^suraksha_feed_[A-Za-z0-9_-]{43}$/.test(token ?? '')) unauthorized()
    return row
  }
  async intake(id, request, readJson) {
    const known = this.database.prepare('SELECT 1 FROM integrations WHERE id = ?').get(id)
    // Invalid known-feed attempts count as attempts too, without allocating unknown-ID entries.
    if (known) this.attempt(id, this.rate.perIntegration)
    if (
      request.headers.origin !== undefined ||
      request.headers.cookie !== undefined ||
      Object.keys(request.headers).some((key) => key.startsWith('sec-fetch-'))
    ) {
      this.attempt('unauthenticated', this.rate.unauthenticated)
      fail(
        403,
        'MACHINE_ONLY',
        'Feed intake accepts only a local machine publisher without browser headers.',
      )
    }
    const authorization = request.headers.authorization
    const token =
      typeof authorization === 'string'
        ? /^Bearer (suraksha_feed_[A-Za-z0-9_-]{43})$/.exec(authorization)?.[1]
        : undefined
    try {
      this.authorize(id, token)
    } catch (error) {
      this.attempt('unauthenticated', this.rate.unauthenticated)
      throw error
    }
    assertBridgeRequest(request)
    if (request.headers['content-encoding'] !== undefined)
      fail(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'Encoded request bodies are not supported for feed intake.',
      )
    const body = await readJson(request)
    this.authorize(id, token)
    fields(body, ['externalId', 'type', 'occurredAt', 'summary'], ['location'])
    if (
      typeof body.externalId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(body.externalId)
    )
      invalid('externalId must contain 1–100 conservative printable ASCII identifier characters.')
    if (!TYPES.includes(body.type)) invalid('Unsupported external report type.')
    const occurredAt = timestamp(body.occurredAt)
    const summary = text(body.summary, 'Summary', 5, 500, true)
    const location = Object.hasOwn(body, 'location')
      ? text(body.location, 'Location', 1, 120)
      : null
    const digest = createHash('sha256')
      .update(
        JSON.stringify({
          externalId: body.externalId,
          type: body.type,
          occurredAt,
          summary,
          location,
        }),
      )
      .digest('hex')
    return transaction(this.database, () => {
      // No transaction spans body streaming. Live issuer authority and revocation are
      // checked again after that await, before dedupe or any write/audit.
      const row = this.authorize(id, token)
      const prior = this.database
        .prepare(
          'SELECT id, body_digest FROM external_reports WHERE integration_id = ? AND external_id = ?',
        )
        .get(id, body.externalId)
      if (prior) {
        if (prior.body_digest !== digest)
          fail(
            409,
            'REPORT_CONFLICT',
            'This externalId was already accepted with a different immutable report body.',
          )
        return {
          status: 200,
          body: {
            report: serializeReport(this.report(prior.id, { workspace_id: row.workspace_id })),
          },
        }
      }
      if (
        this.database
          .prepare('SELECT count(*) AS n FROM external_reports WHERE workspace_id = ?')
          .get(row.workspace_id).n >= this.limits.reportsPerWorkspace
      )
        fail(
          409,
          'REPORT_LIMIT',
          'Retained report limit reached for this workspace. Report deletion and automatic expiry are not implemented.',
        )
      const reportId = randomUUID(),
        receivedAt = new Date(this.now()).toISOString()
      this.database
        .prepare(
          `INSERT INTO external_reports
        (id, workspace_id, site_id, source_id, integration_id, external_id, type, occurred_at, received_at, summary, location, body_digest)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          reportId,
          row.workspace_id,
          row.site_id,
          row.source_id,
          row.id,
          body.externalId,
          body.type,
          occurredAt,
          receivedAt,
          summary,
          location,
          digest,
        )
      this.database
        .prepare('UPDATE integrations SET last_received_at = ? WHERE id = ?')
        .run(receivedAt, row.id)
      this.audit(
        row,
        `External feed (${row.name})`,
        'external_report.received',
        reportId,
        `Accepted unverified external report ${reportId} from integration ${row.id}, site ${row.site_id}. Actor user reference is the credential issuer for referential integrity, not an authenticated human publisher. No connectivity or source capture is asserted.`,
        receivedAt,
      )
      return {
        status: 201,
        body: {
          report: serializeReport(this.report(reportId, { workspace_id: row.workspace_id })),
        },
      }
    })
  }
}
