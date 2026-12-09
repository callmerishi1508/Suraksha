import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { mkdtemp, readFile, writeFile, rm, mkdir, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../server/app.mjs'
import { bootstrap, openDatabase, provisionWorkspace, SCHEMA_VERSION } from '../server/database.mjs'
import { analyzeGrayFrames } from '../server/visual-change.mjs'
import { backupInstallation, restoreInstallation } from '../server/maintenance.mjs'
import { prototypePatterns, DEMO_ZONE } from '../scripts/lib/prototype-patterns.mjs'
import { DEFAULT_TEST_FFMPEG } from './helpers/rtsp-fixture.mjs'
import { createIncidentExport } from '../desktop/incident-export.mjs'
import { hashToken } from '../server/credentials.mjs'
import { makeDetection, makeUncertainty } from '../server/intelligence-contracts.mjs'
import { SemanticDetector } from '../server/semantic-detector.mjs'

const ADMIN = {
  organization: 'Isolated analysis fixture',
  name: 'Analysis administrator',
  email: 'analysis@example.test',
  password: 'analysis-test-only-password-2026',
}
const ORIGIN = 'http://127.0.0.1:5173'
const configuration = {
  zone: DEMO_ZONE,
  deltaThreshold: 30,
  changedFraction: 0.12,
  maximumGapMs: 2500,
  minConsecutive: 2,
}
function positiveResult(metadata) {
  const frames = metadata.map((_, index) => {
    const pixels = Buffer.alloc(160 * 90, 20)
    if (index % 2) for (let y = 20; y < 60; y++) pixels.fill(220, y * 160 + 24, y * 160 + 64)
    return pixels
  })
  return analyzeGrayFrames({ frames, metadata, config: configuration })
}
function heldWorker() {
  let resolve, reject, entered
  const started = new Promise((done) => {
    entered = done
  })
  const worker = {
    closed: false,
    started,
    analyze(input) {
      worker.input = input
      entered()
      return new Promise((done, fail) => {
        resolve = done
        reject = fail
      })
    },
    async close() {
      worker.closed = true
      reject?.(new Error('Closed'))
    },
    release(result = positiveResult(worker.input.metadata)) {
      resolve(result)
    },
  }
  return worker
}

const SEMANTIC_TEST_MODEL = {
  providerId: 'test-provider',
  modelId: 'test-semantic-detector',
  version: '1.0.0',
  artifactSha256: 'c'.repeat(64),
  status: 'validated',
  runtime: 'cpu',
  capabilities: ['detection'],
  input: { media: 'png-frame', colorSpace: 'rgb' },
  outputSchemaVersion: 'v1',
  license: {
    name: 'Test license',
    source: 'https://example.test/license',
    reviewStatus: 'reviewed',
    evidenceRef: 'semantic-test-license',
  },
  failureModes: ['Synthetic detector for route coverage.'],
}
function semanticFactory() {
  let index = 0
  return {
    model: SEMANTIC_TEST_MODEL,
    session: {},
    async detect({ frameId, sourceId, receivedAt }) {
      const position = [0.1, 0.5, 0.55][index++] ?? 0.55
      return {
        model: SEMANTIC_TEST_MODEL,
        runtime: 'cpu',
        providerAttempt: 'cpu',
        inferenceMs: 1,
        detections: [
          makeDetection({
            id: `det-${frameId}`,
            frameId,
            sourceId,
            category: 'person',
            bbox: { x: position, y: 0.4, width: 0.1, height: 0.2 },
            model: SEMANTIC_TEST_MODEL,
            uncertainty: makeUncertainty({ status: 'measured', confidence: 0.9 }),
            receivedAt,
          }),
        ],
      }
    },
    async close() {},
  }
}
function semanticLoadFailureFactory() {
  return {
    model: SEMANTIC_TEST_MODEL,
    async detect() {
      const error = new Error('Provider rejected the verified model session.')
      error.code = 'SEMANTIC_MODEL_LOAD_FAILED'
      throw error
    },
    async close() {},
  }
}
function semanticTrackingGapFactory() {
  return {
    model: SEMANTIC_TEST_MODEL,
    async detect({ frameId, sourceId, receivedAt }) {
      return {
        model: SEMANTIC_TEST_MODEL,
        runtime: 'cpu',
        providerAttempt: 'cpu',
        inferenceMs: 1,
        detections: [
          makeDetection({
            id: `det-${frameId}`,
            frameId,
            sourceId,
            category: 'person',
            bbox: { x: 0.1, y: 0.4, width: 0.1, height: 0.2 },
            model: SEMANTIC_TEST_MODEL,
            uncertainty: makeUncertainty({ status: 'measured', confidence: 0.9 }),
            receivedAt,
          }),
        ],
      }
    },
    async close() {},
  }
}
async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'suraksha-analysis-test-'))
  const databasePath = join(root, 'installation', 'suraksha.sqlite')
  let clock = Date.now(),
    app
  const f = {
    root,
    databasePath,
    tick: (ms = 1000) => {
      clock += ms
    },
  }
  t.after(async () => {
    await app?.close()
    await rm(root, { recursive: true, force: true })
  })
  f.reopen = async () => {
    await app?.close()
    app = createApp({ databasePath, now: () => clock, ffmpegPath: DEFAULT_TEST_FFMPEG, ...options })
    f.app = app
    const address = await app.listen(0)
    f.base = `http://127.0.0.1:${address.port}`
  }
  await f.reopen()
  f.ids = await bootstrap(app.database, ADMIN)
  f.call = async (
    path,
    {
      method = 'GET',
      body,
      raw,
      session = f.session,
      origin = ORIGIN,
      csrf = session?.csrf,
      headers = {},
    } = {},
  ) => {
    const response = await fetch(f.base + path, {
      method,
      headers: {
        ...(origin ? { Origin: origin } : {}),
        ...(session ? { Cookie: session.cookie } : {}),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        ...(raw
          ? { 'Content-Type': 'image/png' }
          : body === undefined
            ? {}
            : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    })
    const content = await response.text()
    const value = content ? JSON.parse(content) : null
    return { status: response.status, body: value, headers: response.headers }
  }
  f.login = async (credentials = ADMIN) => {
    const response = await f.call('/api/login', {
      method: 'POST',
      body: { email: credentials.email, password: credentials.password },
      session: null,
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
      method: 'POST',
      body: { name: 'Generated-pattern analysis site', region: 'Not a real camera location' },
    })
  ).body.site
  f.capture = async (kind = 'zone_change', count = 8, stop = true) => {
    const source = (
      await f.call(`/api/sites/${f.site.id}/sources`, {
        method: 'POST',
        body: { name: `Synthetic ${kind} ${randomUUID()}`, kind: 'browser_camera' },
      })
    ).body.source
    const capture = (
      await f.call(`/api/sites/${f.site.id}/sources/${source.id}/captures`, {
        method: 'POST',
        body: { authorized: true },
      })
    ).body.capture
    const patterns = prototypePatterns(kind)
    for (let index = 0; index < count; index++) {
      f.tick()
      const response = await f.call(`/api/captures/${capture.id}/frames`, {
        method: 'POST',
        raw: patterns[index % patterns.length],
        headers: {
          'X-Frame-Sequence': String(index + 1),
          'X-Client-Captured-At': '2000-01-01T00:00:00.000Z',
        },
      })
      assert.equal(response.status, 201, JSON.stringify(response.body))
    }
    if (stop)
      assert.equal(
        (await f.call(`/api/captures/${capture.id}/stop`, { method: 'POST', body: {} })).status,
        200,
      )
    return capture
  }
  f.start = (capture, overrides = {}, request = {}) =>
    f.call(`/api/sites/${f.site.id}/analyses`, {
      method: 'POST',
      body: {
        captureId: capture.id,
        name: 'Generated change review',
        purpose: 'Explicit authorized synthetic visual-change evaluation.',
        zone: DEMO_ZONE,
        authorized: true,
        ...overrides,
      },
      ...request,
    })
  f.wait = async (id) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const row = app.database.prepare('SELECT state FROM analysis_runs WHERE id=?').get(id)
      if (row.state !== 'processing') return (await f.call(`/api/analyses/${id}`)).body.run
      await delay(50)
    }
    assert.fail('Bounded analysis failed to settle')
  }
  return f
}
function expectError(response, status, code) {
  assert.equal(response.status, status, JSON.stringify(response.body))
  assert.equal(response.body.error.code, code)
  assert.equal(response.headers.get('cache-control'), 'no-store')
}

async function exportFixture(t) {
  const worker = heldWorker()
  const f = await fixture(t, { analysisFactory: () => worker })
  const admitted = await f.start(await f.capture())
  await worker.started
  worker.release()
  const run = await f.wait(admitted.body.run.id)
  assert.equal(run.state, 'completed')
  f.incidentId = run.situations[0].id
  f.output = join(f.root, 'incident.json')
  f.exportFields = { incidentId: f.incidentId, expectedRevision: 0, csrfToken: f.session.csrf }
  f.liveSession = () =>
    f.app.database
      .prepare('SELECT * FROM sessions WHERE token_hash=?')
      .get(hashToken(f.session.cookie.split('=')[1]))
  f.bridge = (options = {}) =>
    createIncidentExport({
      analyses: f.app.analyses,
      installationPath: f.databasePath,
      getSession: async () => f.liveSession(),
      pickDestination: async () => f.output,
      active: () => true,
      ...options,
    })
  f.exportAudits = () =>
    f.app.database.prepare("SELECT * FROM audit WHERE action='incident.provenance_exported'").all()
  return f
}

test('native incident export saves a scoped metadata snapshot with an audited byte hash, without freezing retention', async (t) => {
  const f = await exportFixture(t)
  const result = await f.bridge()(f.exportFields)
  assert.equal(result.ok, true, JSON.stringify(result))
  const bytes = await readFile(f.output)
  const bundle = JSON.parse(bytes)
  assert.equal(bundle.format, 'suraksha-incident-provenance-v1')
  assert.equal(bundle.incident.id, f.incidentId)
  assert.equal(bundle.incident.event.observations.length, 7)
  assert.equal(bundle.incident.event.evidence.length, 8)
  assert.equal(result.sha256, createHash('sha256').update(bytes).digest('hex'))
  assert.equal(result.bytes, bytes.length)
  assert.equal(f.exportAudits().length, 1)
  assert.match(f.exportAudits()[0].details, new RegExp(result.sha256))
  assert.doesNotMatch(
    bytes.toString(),
    /token_hash|csrfToken|password_hash|installationPath|data:image|base64/,
  )
  assert.equal(f.exportAudits()[0].target, f.incidentId)
  assert.ok(!f.exportAudits()[0].details.includes(f.root))
  f.tick(24 * 60 * 60 * 1000)
  f.session = await f.login()
  const after = await f.call(`/api/incidents/${f.incidentId}`)
  assert.equal(after.body.incident.mediaStatus, 'expired')
  assert.deepEqual(await readFile(f.output), bytes)
})

test('native export denies untrusted fields, missing CSRF, changed revision and foreign workspace before opening a picker', async (t) => {
  const f = await exportFixture(t)
  let picks = 0
  const exportIncident = f.bridge({
    pickDestination: async () => {
      picks++
      return f.output
    },
  })
  for (const fields of [
    { ...f.exportFields, path: f.output },
    { ...f.exportFields, csrfToken: 'wrong' },
    { ...f.exportFields, expectedRevision: 1 },
    { ...f.exportFields, incidentId: randomUUID() },
  ])
    assert.equal((await exportIncident(fields)).ok, false)
  const other = await provisionWorkspace(f.app.database, {
    organization: 'Foreign export scope',
    name: 'Foreign operator',
    email: 'foreign-export@example.test',
    password: 'foreign-export-test-password',
  })
  const original = f.liveSession()
  f.app.database
    .prepare('UPDATE sessions SET workspace_id=?,user_id=? WHERE token_hash=?')
    .run(other.workspaceId, other.userId, original.token_hash)
  assert.equal((await exportIncident(f.exportFields)).ok, false)
  assert.equal(picks, 0)
  assert.equal(f.exportAudits().length, 0)
  await assert.rejects(readFile(f.output), { code: 'ENOENT' })
})

test('native export rechecks revocation, viewer downgrade, site scope, review and shutdown after the native picker', async (t) => {
  for (const change of ['revocation', 'viewer', 'site', 'review', 'shutdown']) {
    await t.test(change, async (t) => {
      const f = await exportFixture(t)
      let active = true
      const result = await f.bridge({
        active: () => active,
        pickDestination: async () => {
          if (change === 'revocation') f.app.database.prepare('DELETE FROM sessions').run()
          if (change === 'viewer')
            f.app.database.prepare("UPDATE memberships SET role='viewer'").run()
          if (change === 'site') {
            // Deliberately simulate inconsistent scope metadata; normal FK-protected
            // APIs cannot perform this reassignment. The read join must still deny it.
            f.app.database.exec('PRAGMA foreign_keys=OFF')
            f.app.database
              .prepare('UPDATE sites SET workspace_id=? WHERE id=?')
              .run(randomUUID(), f.site.id)
            f.app.database.exec('PRAGMA foreign_keys=ON')
          }
          if (change === 'review')
            f.app.database
              .prepare('UPDATE derived_situations SET revision=revision+1 WHERE id=?')
              .run(f.incidentId)
          if (change === 'shutdown') active = false
          return f.output
        },
      })(f.exportFields)
      assert.equal(result.ok, false)
      assert.equal(f.exportAudits().length, 0)
      await assert.rejects(readFile(f.output), { code: 'ENOENT' })
    })
  }
})

test('native export protects existing files, links, installation subdirectories, reserved names and canceled picks', async (t) => {
  const f = await exportFixture(t)
  await writeFile(f.output, 'existing operator work')
  assert.equal((await f.bridge()(f.exportFields)).ok, false)
  assert.equal(await readFile(f.output, 'utf8'), 'existing operator work')
  const linkedDirectory = join(f.root, 'linked')
  await symlink(
    join(f.root, 'installation'),
    linkedDirectory,
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  await mkdir(join(f.root, 'installation', '..nested'))
  for (const path of [
    join(linkedDirectory, 'metadata.json'),
    join(f.root, 'installation', '..nested', 'metadata.json'),
    join(f.root, 'NUL.json'),
    join(f.root, 'metadata.txt'),
  ])
    assert.equal((await f.bridge({ pickDestination: async () => path })(f.exportFields)).ok, false)
  assert.deepEqual(await f.bridge({ pickDestination: async () => null })(f.exportFields), {
    ok: false,
    canceled: true,
  })
  assert.equal(f.exportAudits().length, 0)
})

test('native export removes only its newly created output when audit insertion fails', async (t) => {
  const f = await exportFixture(t)
  f.app.database.exec(
    "CREATE TRIGGER reject_export BEFORE INSERT ON audit WHEN NEW.action='incident.provenance_exported' BEGIN SELECT RAISE(ABORT, 'fixture export audit failure'); END;",
  )
  assert.equal((await f.bridge()(f.exportFields)).ok, false)
  await assert.rejects(readFile(f.output), { code: 'ENOENT' })
  assert.equal(f.exportAudits().length, 0)
})

test('native export refuses concurrent pickers and removes output if authority ends after file creation', async (t) => {
  const f = await exportFixture(t)
  let resolvePick, entered
  const picked = new Promise((resolve) => {
    entered = resolve
  })
  const exportIncident = f.bridge({
    pickDestination: () => {
      entered()
      return new Promise((resolve) => {
        resolvePick = resolve
      })
    },
  })
  const pending = exportIncident(f.exportFields)
  await picked
  assert.equal((await exportIncident(f.exportFields)).code, 'EXPORT_BUSY')
  resolvePick(null)
  assert.equal((await pending).canceled, true)
  let checks = 0
  const result = await f.bridge({
    getSession: async () => {
      if (++checks === 4) f.app.database.prepare('DELETE FROM sessions').run()
      return f.liveSession()
    },
  })(f.exportFields)
  assert.equal(result.ok, false)
  await assert.rejects(readFile(f.output), { code: 'ENOENT' })
  assert.equal(f.exportAudits().length, 0)
})

test('actual decoder to episode to human review to provenance persists through application restart', async (t) => {
  const f = await fixture(t),
    capture = await f.capture()
  const admitted = await f.start(capture)
  assert.equal(admitted.status, 202, JSON.stringify(admitted.body))
  const run = await f.wait(admitted.body.run.id)
  assert.equal(run.state, 'completed')
  assert.equal(run.observationCount, 7)
  assert.equal(run.episodeCount, 1)
  assert.equal(run.situations[0].state, 'new')
  assert.equal(run.situations[0].revision, 0)
  assert.equal(
    f.app.database
      .prepare('SELECT count(*) AS n FROM intelligence_observations WHERE run_id=?')
      .get(run.id).n,
    7,
  )
  assert.equal(
    f.app.database
      .prepare('SELECT count(*) AS n FROM intelligence_events WHERE run_id=?')
      .get(run.id).n,
    1,
  )
  assert.equal(
    f.app.database
      .prepare('SELECT count(*) AS n FROM intelligence_evidence WHERE run_id=?')
      .get(run.id).n,
    run.result.episodes[0].supportingFrameIds.length,
  )
  assert.ok(
    run.result.episodes[0].supportingFrameIds.every((id) =>
      run.frames.some((frame) => frame.id === id),
    ),
  )
  const review = await f.call(`/api/situations/${run.situations[0].id}/review`, {
    method: 'POST',
    body: {
      state: 'investigating',
      note: 'Measured pixels need operator context.',
      expectedRevision: 0,
    },
  })
  assert.equal(review.status, 200)
  assert.equal(review.body.run.situations[0].revision, 1)
  const bundle = (await f.call(`/api/analyses/${run.id}/bundle`)).body.bundle
  assert.equal(bundle.format, 'suraksha-prototype-provenance-v1')
  assert.equal(bundle.run.situations[0].reviewNote, 'Measured pixels need operator context.')
  assert.ok(!JSON.stringify(bundle).includes(ADMIN.password))
  assert.ok(!JSON.stringify(bundle).includes(f.root))
  await f.reopen()
  assert.deepEqual((await f.call(`/api/analyses/${run.id}`)).body.run, review.body.run)
  assert.equal((await f.call(`/api/sites/${f.site.id}/situations`)).body.runs[0].id, run.id)
  const incidents = await f.call(`/api/sites/${f.site.id}/incidents`)
  assert.equal(incidents.status, 200)
  assert.equal(incidents.body.incidents[0].id, run.situations[0].id)
  const incident = await f.call(`/api/incidents/${run.situations[0].id}`)
  assert.equal(incident.status, 200)
  assert.equal(incident.body.incident.reviewedBy, ADMIN.name)
  assert.equal(incident.body.incident.captureId, capture.id)
  assert.deepEqual(incident.body.incident.config, configuration)
  assert.ok(
    incident.body.incident.event.evidence.every(
      (item) => item.mediaStatus === 'retained' && item.integrity === 'checked_on_read',
    ),
  )
  assert.equal(incident.body.incident.event.observations.length, 6)
  assert.equal(
    incident.body.incident.event.evidence.length,
    run.result.episodes[0].supportingFrameIds.length,
  )
  assert.ok(f.app.database.prepare("SELECT 1 FROM audit WHERE action='analysis.completed'").get())
  assert.ok(f.app.database.prepare("SELECT 1 FROM audit WHERE action='situation.reviewed'").get())
})

test('semantic analysis persists detections, track trajectory, polygon events, WHY and human review', async (t) => {
  const f = await fixture(t, { semanticFactory })
  const capture = await f.capture('zone_change', 3)
  const admitted = await f.start(capture, {
    mode: 'semantic',
    name: 'Semantic restricted-zone review',
    purpose: 'Explicit authorized synthetic semantic intelligence evaluation.',
    zone: { x: 0.4, y: 0.2, width: 0.4, height: 0.6 },
  })
  assert.equal(admitted.status, 202, JSON.stringify(admitted.body))
  const run = await f.wait(admitted.body.run.id)
  assert.equal(run.state, 'completed')
  assert.equal(run.detectorVersion, 'semantic-yolox-s-opencv-zoo-v1')
  assert.equal(run.situations.length, 1)
  const situationId = run.situations[0].id
  const listed = (await f.call(`/api/sites/${f.site.id}/incidents`)).body.incidents
  assert.equal(
    listed.length,
    1,
    'semantic incidents must not also appear as legacy null-event rows',
  )
  assert.equal(listed[0].id, situationId)
  assert.equal(listed[0].event.kind, 'semantic_situation')
  const incident = await f.call(`/api/incidents/${situationId}`)
  assert.equal(incident.status, 200, JSON.stringify(incident.body))
  assert.equal(incident.body.incident.event.payload.trackId, 'P-001')
  assert.equal(incident.body.incident.event.detections.length, 3)
  assert.equal(incident.body.incident.event.track.trajectory.length, 3)
  assert.ok(incident.body.incident.event.relatedEvents.some((event) => event.kind === 'zone_entry'))
  assert.ok(
    incident.body.incident.event.relatedEvents.some((event) => event.kind === 'access_no_match'),
  )
  assert.equal(
    f.app.database
      .prepare('SELECT count(*) AS n FROM semantic_detections WHERE run_id=?')
      .get(run.id).n,
    3,
  )
  const reviewed = await f.call(`/api/situations/${situationId}/review`, {
    method: 'POST',
    body: { state: 'investigating', note: 'Human review required.', expectedRevision: 0 },
  })
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body))
  assert.equal(reviewed.body.run.situations[0].state, 'investigating')
  assert.match(
    f.app.database.prepare("SELECT details FROM audit WHERE action='situation.reviewed'").get()
      .details,
    /Human action correct/,
  )
  const second = await f.start(capture, {
    mode: 'semantic',
    name: 'Semantic repeat review',
    purpose: 'Repeat authorized semantic intelligence evaluation.',
    zone: { x: 0.4, y: 0.2, width: 0.4, height: 0.6 },
  })
  const secondRun = await f.wait(second.body.run.id)
  assert.equal(secondRun.state, 'completed')
  const accessAt = f.app.database
    .prepare('SELECT received_at FROM capture_frames WHERE capture_id=? ORDER BY sequence LIMIT 1')
    .get(capture.id).received_at
  const authorized = await f.start(capture, {
    mode: 'semantic',
    name: 'Semantic authorized suppression',
    purpose: 'Repeat authorized semantic suppression evaluation.',
    zone: { x: 0.4, y: 0.2, width: 0.4, height: 0.6 },
    accessEvents: [{ id: 'access-authorized', occurredAt: accessAt, authorized: true }],
  })
  const authorizedRun = await f.wait(authorized.body.run.id)
  assert.equal(authorizedRun.state, 'completed')
  assert.equal(authorizedRun.situations.length, 0)
  assert.equal(authorizedRun.result.suppressed.length, 1)
  const ambiguous = await f.start(capture, {
    mode: 'semantic',
    name: 'Semantic ambiguous access review',
    purpose: 'Repeat authorized semantic ambiguous access evaluation.',
    zone: { x: 0.4, y: 0.2, width: 0.4, height: 0.6 },
    accessEvents: [
      {
        id: 'access-ambiguous',
        occurredAt: accessAt,
        authorized: true,
        authorizationState: 'ambiguous',
      },
    ],
  })
  const ambiguousRun = await f.wait(ambiguous.body.run.id)
  assert.equal(ambiguousRun.state, 'completed')
  assert.equal(ambiguousRun.situations.length, 1)
  assert.equal(ambiguousRun.result.suppressed.length, 0)
  assert.equal(ambiguousRun.result.situations[0].event.accessCorrelation.state, 'ambiguous')
  const stale = await f.start(capture, {
    mode: 'semantic',
    name: 'Semantic stale access review',
    purpose: 'Repeat authorized semantic stale access evaluation.',
    zone: { x: 0.4, y: 0.2, width: 0.4, height: 0.6 },
    accessEvents: [
      {
        id: 'access-stale',
        occurredAt: new Date(Date.parse(accessAt) - 60000).toISOString(),
        authorized: true,
      },
    ],
  })
  const staleRun = await f.wait(stale.body.run.id)
  assert.equal(staleRun.state, 'completed')
  assert.equal(staleRun.situations.length, 1)
  assert.equal(staleRun.result.suppressed.length, 0)
  assert.equal(staleRun.result.situations[0].event.accessCorrelation.state, 'no_match')
})

test('semantic analysis records model-unavailable failure without committing inference', async (t) => {
  const f = await fixture(t, { semanticModelPath: '/definitely/missing/suraksha-yolox.onnx' })
  const admitted = await f.start(await f.capture('zone_change', 3), {
    mode: 'semantic',
    name: 'Missing model semantic test',
    purpose: 'Explicit authorized semantic failure-injection evaluation.',
  })
  const run = await f.wait(admitted.body.run.id)
  assert.equal(run.state, 'failed')
  assert.equal(run.errorCode, 'SEMANTIC_MODEL_UNAVAILABLE')
  assert.equal(
    f.app.database
      .prepare('SELECT count(*) AS n FROM semantic_detections WHERE run_id=?')
      .get(run.id).n,
    0,
  )
})

test('semantic analysis records provider model-load failure, closes ownership and audits it', async (t) => {
  let recovered = false
  let closed = 0
  const f = await fixture(t, {
    semanticFactory: () => ({
      ...(recovered ? semanticFactory() : semanticLoadFailureFactory()),
      async close() {
        closed++
      },
    }),
  })
  const capture = await f.capture('zone_change', 3)
  const admitted = await f.start(capture, {
    mode: 'semantic',
    name: 'Provider load failure test',
    purpose: 'Explicit authorized provider model-load failure evaluation.',
  })
  const run = await f.wait(admitted.body.run.id)
  assert.equal(run.state, 'failed')
  assert.equal(run.errorCode, 'SEMANTIC_MODEL_LOAD_FAILED')
  assert.equal(
    f.app.database
      .prepare('SELECT count(*) AS n FROM semantic_detections WHERE run_id=?')
      .get(run.id).n,
    0,
  )
  assert.ok(
    f.app.database
      .prepare("SELECT 1 FROM audit WHERE action='analysis.failed' AND target=?")
      .get(run.id),
  )
  assert.equal(closed, 1, 'failed provider session is released')
  assert.equal(run.situations.length, 0)
  recovered = true
  const retried = await f.start(capture, {
    mode: 'semantic',
    name: 'Explicit provider recovery retry',
    purpose: 'Verify ownership release, successful retry and distinct audit records.',
    zone: { x: 0.4, y: 0.2, width: 0.4, height: 0.6 },
  })
  assert.equal(retried.status, 202, JSON.stringify(retried.body))
  const recoveredRun = await f.wait(retried.body.run.id)
  assert.equal(recoveredRun.state, 'completed')
  assert.notEqual(recoveredRun.id, run.id)
  assert.equal(recoveredRun.situations.length, 1)
  assert.equal(closed, 2)
  assert.equal((await f.call(`/api/analyses/${run.id}`)).body.run.state, 'failed')
  for (const action of ['analysis.requested', 'analysis.completed'])
    assert.ok(
      f.app.database
        .prepare('SELECT 1 FROM audit WHERE action=? AND target=?')
        .get(action, recoveredRun.id),
    )
  assert.equal(
    f.app.database
      .prepare('SELECT count(*) AS n FROM semantic_detections WHERE run_id=?')
      .get(run.id).n,
    0,
  )
})

test('semantic low-confidence candidates create no downstream rows and recover on an explicit retry', async (t) => {
  let score = 0.2
  const f = await fixture(t, {
    semanticFactory: () =>
      new SemanticDetector({
        readiness: async () => ({ status: 'available' }),
        runtime: {
          listSupportedBackends: async () => [{ name: 'cpu', bundled: true }],
          InferenceSession: {
            create: async () => ({
              async run() {
                // Inject only raw ONNX output; exercise the real confidence/NMS decoder,
                // pipeline, persistence and API rather than bypassing detection filtering.
                const data = new Float32Array(8400 * 85)
                data[0] = 40
                data[1] = 20
                data[2] = Math.log(8)
                data[3] = Math.log(12)
                data[4] = 1
                data[5] = score
                return { output: { data } }
              },
            }),
          },
        },
      }),
  })
  const capture = await f.capture('quiet', 3)
  const configuration = {
    mode: 'semantic',
    name: 'Low-confidence no-event control',
    purpose: 'Injected raw output tests the unchanged confidence boundary and audited recovery.',
    zone: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
  }
  const admitted = await f.start(capture, configuration)
  assert.equal(admitted.status, 202)
  const quiet = await f.wait(admitted.body.run.id)
  assert.equal(quiet.state, 'completed')
  assert.equal(quiet.situations.length, 0)
  for (const table of ['semantic_detections', 'semantic_tracks', 'semantic_events'])
    assert.equal(
      f.app.database.prepare(`SELECT count(*) AS n FROM ${table} WHERE run_id=?`).get(quiet.id).n,
      0,
    )
  assert.ok(
    f.app.database
      .prepare("SELECT 1 FROM audit WHERE action='analysis.completed' AND target=?")
      .get(quiet.id),
  )
  score = 0.9
  const retry = await f.start(capture, { ...configuration, name: 'Confidence recovery control' })
  assert.equal(retry.status, 202)
  const recovered = await f.wait(retry.body.run.id)
  assert.equal(recovered.state, 'completed')
  assert.equal(recovered.semanticDetections.length, 3)
  assert.equal(recovered.situations.length, 1)
  assert.ok(
    f.app.database
      .prepare("SELECT 1 FROM audit WHERE action='analysis.completed' AND target=?")
      .get(recovered.id),
  )
  assert.equal((await f.call(`/api/analyses/${quiet.id}`)).body.run.situations.length, 0)
})

test('semantic tracking loss persists new temporary identity, metrics and completion audit', async (t) => {
  const f = await fixture(t, { semanticFactory: semanticTrackingGapFactory })
  const capture = await f.capture('zone_change', 3)
  const first = f.app.database
    .prepare('SELECT received_at FROM capture_frames WHERE capture_id=? ORDER BY sequence LIMIT 1')
    .get(capture.id).received_at
  f.app.database
    .prepare('UPDATE capture_frames SET received_at=? WHERE capture_id=? AND sequence=3')
    .run(new Date(Date.parse(first) + 5000).toISOString(), capture.id)
  const admitted = await f.start(capture, {
    mode: 'semantic',
    name: 'Persisted tracking loss evaluation',
    purpose: 'Verify explicit track-loss state and audit through the persisted API.',
    zone: { x: 0, y: 0, width: 1, height: 1 },
  })
  const run = await f.wait(admitted.body.run.id)
  assert.equal(run.state, 'completed')
  assert.equal(run.result.metrics.trackLosses, 1)
  assert.equal(run.result.metrics.trackRecoveries, 0)
  assert.equal(
    f.app.database.prepare('SELECT count(*) AS n FROM semantic_tracks WHERE run_id=?').get(run.id)
      .n,
    2,
  )
  assert.ok(
    f.app.database
      .prepare("SELECT 1 FROM audit WHERE action='analysis.completed' AND target=?")
      .get(run.id),
  )
  assert.ok(run.result.limitations.some((item) => item.includes('continuity gaps')))
})

test('site health exposes measured pipeline state without semantic or coverage claims', async (t) => {
  const f = await fixture(t)
  const empty = await f.call(`/api/sites/${f.site.id}/health`)
  assert.equal(empty.status, 200, JSON.stringify(empty.body))
  assert.equal(empty.body.status, 'unavailable')
  assert.deepEqual(empty.body.sources, {
    registered: 0,
    browser: 0,
    network: 0,
    activeNetworkLeases: 0,
    staleNetworkLeases: 0,
    statuses: [],
  })
  assert.equal(empty.body.incidents.open, 0)
  assert.equal(empty.body.decoder.configured, true)
  assert.equal(empty.body.intelligence.status, 'foundation_ready')
  assert.equal(empty.body.intelligence.semanticModel.status, 'not_configured')
  assert.equal(empty.body.intelligence.simulator.status, 'available')
  assert.equal(empty.body.intelligence.evaluation.status, 'available')
  assert.ok(empty.body.limitations.some((item) => item.includes('semantic model')))

  const capture = await f.capture()
  const sampled = await f.call(`/api/sites/${f.site.id}/health`)
  assert.equal(sampled.body.status, 'not_measured')
  assert.equal(sampled.body.service.status, 'operational')
  assert.equal(sampled.body.visibility.status, 'not_measured')
  assert.equal(sampled.body.sources.registered, 1)
  assert.equal(sampled.body.sources.browser, 1)
  assert.ok(sampled.body.limitations.some((item) => item.includes('Browser preview')))

  const admitted = await f.start(capture)
  const run = await f.wait(admitted.body.run.id)
  const incident = await f.call(`/api/sites/${f.site.id}/health`)
  assert.equal(incident.body.analysis.completed, 1)
  assert.equal(incident.body.incidents.total, 1)
  assert.equal(incident.body.incidents.open, 1)
  assert.equal(incident.body.sources.network, 0)
  assert.equal(run.situations.length, 1)
})

test('incident references disclose expiry before cleanup and retain provenance across restart', async (t) => {
  const f = await fixture(t)
  const capture = await f.capture()
  const run = await f.wait((await f.start(capture)).body.run.id)
  const id = run.situations[0].id
  const before = (await f.call(`/api/incidents/${id}`)).body.incident
  f.tick(24 * 60 * 60 * 1000)
  f.session = await f.login()
  const expired = (await f.call(`/api/incidents/${id}`)).body.incident
  assert.equal(expired.mediaStatus, 'expired')
  assert.equal(expired.event.observations.length, before.event.observations.length)
  assert.ok(expired.event.evidence.every((item) => item.mediaStatus === 'expired'))
  assert.deepEqual(
    expired.event.evidence.map((item) => item.sha256),
    before.event.evidence.map((item) => item.sha256),
  )
  await f.reopen()
  const restarted = (await f.call(`/api/incidents/${id}`)).body.incident
  assert.deepEqual(restarted, expired)
  expectError(await f.call(`/api/incidents/${id}?workspaceId=foreign`), 400, 'INVALID_BODY')
  expectError(
    await f.call(`/api/incidents/${id}`, { headers: { 'X-Tenant-Id': 'foreign' } }),
    400,
    'INVALID_BODY',
  )
})

test('genuine v7 migration preserves a reviewed legacy situation without inventing a normalized event', async (t) => {
  const f = await fixture(t)
  const run = await f.wait((await f.start(await f.capture())).body.run.id)
  const id = run.situations[0].id
  const reviewed = await f.call(`/api/situations/${id}/review`, {
    method: 'POST',
    body: { state: 'investigating', note: 'Preserved legacy review.', expectedRevision: 0 },
  })
  assert.equal(reviewed.status, 200)
  await f.app.close()
  const legacy = openDatabase(f.databasePath)
  legacy.exec(
    'DROP TABLE intelligence_evidence; DROP TABLE intelligence_situation_events; DROP TABLE intelligence_event_observations; DROP TABLE intelligence_events; DROP TABLE intelligence_observations; DROP TABLE semantic_evidence; DROP TABLE semantic_situation_events; DROP TABLE semantic_events; DROP TABLE semantic_tracks; DROP TABLE semantic_detections; DROP TABLE live_situations; DROP TABLE live_events; DROP TABLE live_segments; DROP TABLE live_runs; ALTER TABLE sites DROP COLUMN live_recording_retention_ms; PRAGMA user_version=7;',
  )
  for (const table of ['intelligence_observations', 'semantic_detections', 'live_runs'])
    assert.equal(
      legacy.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table),
      undefined,
    )
  const snapshot = JSON.stringify(
    [
      'users',
      'sessions',
      'audit',
      'captures',
      'capture_frames',
      'analysis_runs',
      'derived_situations',
    ].map((table) => legacy.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()),
  )
  legacy.close()
  await f.reopen()
  assert.equal(f.app.database.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
  assert.equal(
    JSON.stringify(
      [
        'users',
        'sessions',
        'audit',
        'captures',
        'capture_frames',
        'analysis_runs',
        'derived_situations',
      ].map((table) => f.app.database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()),
    ),
    snapshot,
  )
  const incident = (await f.call(`/api/incidents/${id}`)).body.incident
  assert.equal(incident.event, null)
  assert.equal(incident.revision, 1)
  assert.equal(incident.reviewNote, 'Preserved legacy review.')
  assert.equal((await f.call(`/api/analyses/${run.id}`)).body.run.result.observations.length, 7)
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM intelligence_events').get().n, 0)
  assert.deepEqual(f.app.database.prepare('PRAGMA foreign_key_check').all(), [])
})

test('real static and broad-exposure controls create observations but no situations', async (t) => {
  const f = await fixture(t)
  for (const kind of ['quiet', 'global_change', 'outside_zone']) {
    const admitted = await f.start(await f.capture(kind))
    assert.equal(admitted.status, 202)
    const run = await f.wait(admitted.body.run.id)
    assert.equal(run.state, 'completed')
    assert.equal(run.episodeCount, 0)
    assert.equal(run.situations.length, 0)
    if (kind === 'global_change')
      assert.ok(run.result.observations.every((item) => item.reason === 'global_change'))
  }
})

test('admission requires a closed retained capture with at least three consistent samples', async (t) => {
  const f = await fixture(t)
  expectError(await f.start(await f.capture('quiet', 2)), 409, 'INSUFFICIENT_FRAMES')
  expectError(await f.start(await f.capture('quiet', 3, false)), 409, 'CAPTURE_NOT_CLOSED')
  const capture = await f.capture('quiet', 3)
  f.app.database
    .prepare('UPDATE capture_frames SET width=159 WHERE capture_id=? AND sequence=2')
    .run(capture.id)
  expectError(await f.start(capture), 409, 'CHANGING_DIMENSIONS')
  f.tick(24 * 60 * 60 * 1000)
  f.session = await f.login()
  expectError(await f.start(capture), 410, 'FRAME_UNAVAILABLE')
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM analysis_runs').get().n, 0)
})

test('analysis accepts exact bounded fields, explicit authorization, CSRF and local Origin only', async (t) => {
  const f = await fixture(t),
    capture = await f.capture('quiet', 3)
  for (const body of [
    { authorized: false },
    { workspaceId: 'foreign' },
    { name: 'x' },
    { purpose: 'short' },
    { zone: { ...DEMO_ZONE, x: 0.9 } },
    { zone: { ...DEMO_ZONE, width: 0.01 } },
    { zone: { ...DEMO_ZONE, path: 'private' } },
    {
      mode: 'semantic',
      accessEvents: [
        { id: 'duplicate-access', occurredAt: new Date().toISOString(), authorized: true },
        { id: 'duplicate-access', occurredAt: new Date().toISOString(), authorized: true },
      ],
    },
  ]) {
    expectError(
      await f.start(capture, body),
      400,
      body.authorized === false ? 'AUTHORIZATION_REQUIRED' : 'INVALID_BODY',
    )
  }
  expectError(await f.start(capture, {}, { csrf: null }), 403, 'INVALID_CSRF')
  expectError(
    await f.start(capture, {}, { origin: 'https://foreign.invalid' }),
    403,
    'INVALID_ORIGIN',
  )
  expectError(
    await f.call(`/api/sites/${f.site.id}/analyses?workspaceId=foreign`),
    400,
    'INVALID_BODY',
  )
  expectError(
    await f.call(`/api/sites/${f.site.id}/analyses`, { headers: { 'X-Workspace-Id': 'foreign' } }),
    400,
    'INVALID_BODY',
  )
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM analysis_runs').get().n, 0)
})

test('viewer can inspect actual scoped results but cannot analyze, review or delete; foreign IDs are hidden', async (t) => {
  const f = await fixture(t),
    capture = await f.capture()
  const run = await f.wait((await f.start(capture)).body.run.id)
  const other = {
    ...ADMIN,
    email: 'foreign-analysis@example.test',
    organization: 'Foreign analysis workspace',
  }
  await provisionWorkspace(f.app.database, other)
  const foreign = await f.login(other)
  for (const path of [
    `/api/analyses/${run.id}`,
    `/api/analyses/${run.id}/bundle`,
    `/api/sites/${f.site.id}/analyses`,
    `/api/sites/${f.site.id}/situations`,
    `/api/sites/${f.site.id}/incidents`,
    `/api/incidents/${run.situations[0].id}`,
  ])
    expectError(await f.call(path, { session: foreign }), 404, 'NOT_FOUND')
  expectError(
    await f.call(`/api/situations/${run.situations[0].id}/review`, {
      session: foreign,
      method: 'POST',
      body: { state: 'resolved', note: '', expectedRevision: 0 },
    }),
    404,
    'NOT_FOUND',
  )
  f.app.database.prepare("UPDATE memberships SET role='viewer' WHERE user_id=?").run(f.ids.userId)
  assert.equal((await f.call(`/api/analyses/${run.id}`)).status, 200)
  assert.equal((await f.call(`/api/incidents/${run.situations[0].id}`)).status, 200)
  expectError(await f.start(capture), 403, 'ACCESS_DENIED')
  expectError(
    await f.call(`/api/analyses/${run.id}/delete`, { method: 'POST', body: { confirmed: true } }),
    403,
    'ACCESS_DENIED',
  )
  expectError(
    await f.call(`/api/situations/${run.situations[0].id}/review`, {
      method: 'POST',
      body: { state: 'resolved', note: '', expectedRevision: 0 },
    }),
    403,
    'ACCESS_DENIED',
  )
})

test('concurrent reviews preserve the first result and reject a stale draft', async (t) => {
  const f = await fixture(t),
    run = await f.wait((await f.start(await f.capture())).body.run.id)
  const path = `/api/situations/${run.situations[0].id}/review`
  assert.equal(
    (
      await f.call(path, {
        method: 'POST',
        body: { state: 'dismissed', note: 'Reviewed with context.', expectedRevision: 0 },
      })
    ).status,
    200,
  )
  expectError(
    await f.call(path, {
      method: 'POST',
      body: { state: 'resolved', note: 'Stale draft.', expectedRevision: 0 },
    }),
    409,
    'REVIEW_CONFLICT',
  )
  assert.equal(
    (await f.call(`/api/analyses/${run.id}`)).body.run.situations[0].reviewNote,
    'Reviewed with context.',
  )
  assert.equal(
    f.app.database
      .prepare("SELECT count(*) AS n FROM audit WHERE action='situation.reviewed'")
      .get().n,
    1,
  )
})

test('missing/corrupt PNG bytes fail analysis without committed observations or situations', async (t) => {
  const f = await fixture(t),
    capture = await f.capture()
  const frame = f.app.database
    .prepare('SELECT * FROM capture_frames WHERE capture_id=? LIMIT 1')
    .get(capture.id)
  await writeFile(
    join(f.databasePath, '..', 'sampled-frames', capture.id, `${frame.id}.png`),
    Buffer.alloc(frame.bytes),
  )
  const run = await f.wait((await f.start(capture)).body.run.id)
  assert.equal(run.state, 'failed')
  assert.equal(run.errorCode, 'FRAME_UNAVAILABLE')
  assert.equal(run.result, null)
  assert.equal(run.situations.length, 0)
})

test('one active job has no queue; explicit cancellation closes ownership and permits a fresh run', async (t) => {
  const workers = [heldWorker(), heldWorker()],
    f = await fixture(t, { analysisFactory: () => workers.shift() })
  const worker = workers[0],
    capture = await f.capture(),
    first = (await f.start(capture)).body.run
  await worker.started
  expectError(await f.start(capture), 429, 'ANALYSIS_BUSY')
  expectError(
    await f.call(`/api/analyses/${first.id}/delete`, { method: 'POST', body: { confirmed: true } }),
    409,
    'ANALYSIS_RUNNING',
  )
  const canceled = await f.call(`/api/analyses/${first.id}/cancel`, { method: 'POST', body: {} })
  assert.equal(canceled.body.run.state, 'canceled')
  assert.equal(worker.closed, true)
  assert.equal(canceled.body.run.result, null)
  const next = await f.start(capture)
  assert.equal(next.status, 202)
})

test('authority/media ending mid-analysis prevents late results from being committed', async (t) => {
  for (const boundary of ['logout', 'membership', 'expiry', 'deletion'])
    await t.test(boundary, async (t) => {
      const worker = heldWorker(),
        f = await fixture(t, { analysisFactory: () => worker }),
        capture = await f.capture()
      const run = (await f.start(capture)).body.run
      await worker.started
      if (boundary === 'logout') await f.call('/api/logout', { method: 'POST', body: {} })
      if (boundary === 'membership')
        f.app.database
          .prepare("UPDATE memberships SET role='viewer' WHERE user_id=?")
          .run(f.ids.userId)
      if (boundary === 'expiry') f.tick(24 * 60 * 60 * 1000)
      if (boundary === 'deletion')
        await f.call(`/api/captures/${capture.id}/delete`, { method: 'POST', body: {} })
      worker.release()
      for (
        let attempt = 0;
        attempt < 100 &&
        f.app.database.prepare('SELECT state FROM analysis_runs WHERE id=?').get(run.id).state ===
          'processing';
        attempt++
      )
        await delay(20)
      const row = f.app.database.prepare('SELECT * FROM analysis_runs WHERE id=?').get(run.id)
      assert.notEqual(row.state, 'completed')
      assert.notEqual(row.state, 'processing')
      assert.equal(row.result_json, null)
      assert.equal(
        f.app.database.prepare('SELECT count(*) AS n FROM derived_situations').get().n,
        0,
      )
      assert.equal(worker.closed, true)
    })
})

test('bounded result validation rejects dangling supporting frames instead of inventing provenance', async (t) => {
  const worker = heldWorker(),
    f = await fixture(t, { analysisFactory: () => worker }),
    capture = await f.capture()
  const run = (await f.start(capture)).body.run
  await worker.started
  const invalid = positiveResult(worker.input.metadata)
  invalid.episodes[0].supportingFrameIds.push('unrelated-frame')
  worker.release(invalid)
  assert.equal((await f.wait(run.id)).state, 'failed')
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM derived_situations').get().n, 0)
})

test('audit rejection rolls back admission, result commit, reviews and deletion', async (t) => {
  const worker = heldWorker(),
    f = await fixture(t, { analysisFactory: () => worker }),
    capture = await f.capture()
  f.app.database.exec(
    "CREATE TRIGGER deny_analysis_request BEFORE INSERT ON audit WHEN NEW.action='analysis.requested' BEGIN SELECT RAISE(ABORT,'test audit failure'); END",
  )
  assert.equal((await f.start(capture)).status, 500)
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM analysis_runs').get().n, 0)
  f.app.database.exec('DROP TRIGGER deny_analysis_request')
  const run = (await f.start(capture)).body.run
  await worker.started
  f.app.database.exec(
    "CREATE TRIGGER deny_analysis_result BEFORE INSERT ON audit WHEN NEW.action='analysis.completed' BEGIN SELECT RAISE(ABORT,'test audit failure'); END",
  )
  worker.release()
  assert.equal((await f.wait(run.id)).state, 'failed')
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM derived_situations').get().n, 0)
  f.app.database.exec('DROP TRIGGER deny_analysis_result')
  await f.reopen()
  // Use a deterministic injected result for the remaining transaction checks.
  f.app.analyses.factory = () => ({
    analyze: async (input) => positiveResult(input.metadata),
    close: async () => {},
  })
  const completed = await f.wait((await f.start(capture)).body.run.id)
  f.app.database.exec(
    "CREATE TRIGGER deny_review BEFORE INSERT ON audit WHEN NEW.action='situation.reviewed' BEGIN SELECT RAISE(ABORT,'test audit failure'); END",
  )
  assert.equal(
    (
      await f.call(`/api/situations/${completed.situations[0].id}/review`, {
        method: 'POST',
        body: { state: 'resolved', note: 'Not committed.', expectedRevision: 0 },
      })
    ).status,
    500,
  )
  assert.equal((await f.call(`/api/analyses/${completed.id}`)).body.run.situations[0].revision, 0)
  f.app.database.exec(
    "CREATE TRIGGER deny_delete BEFORE INSERT ON audit WHEN NEW.action='analysis.deleted' BEGIN SELECT RAISE(ABORT,'test audit failure'); END",
  )
  assert.equal(
    (
      await f.call(`/api/analyses/${completed.id}/delete`, {
        method: 'POST',
        body: { confirmed: true },
      })
    ).status,
    500,
  )
  assert.equal((await f.call(`/api/analyses/${completed.id}`)).status, 200)
})

test('decoder configuration and retained-run bounds refuse work before creating observations', async (t) => {
  const f = await fixture(t, { ffmpegPath: '' }),
    capture = await f.capture('quiet', 3)
  expectError(await f.start(capture), 503, 'DECODER_UNAVAILABLE')
  assert.equal((await f.call(`/api/sites/${f.site.id}/analyses`)).body.decoderConfigured, false)
  f.app.analyses.injected = true
  f.app.analyses.factory = () => ({
    analyze: async (input) => positiveResult(input.metadata),
    close: async () => {},
  })
  const first = await f.wait((await f.start(capture)).body.run.id)
  const insert = f.app.database.prepare(
    "INSERT INTO analysis_runs SELECT ?,workspace_id,site_id,capture_id,created_by,name,purpose,detector_version,config_json,frame_manifest_json,'failed',NULL,'TEST_ONLY',created_at,completed_at FROM analysis_runs WHERE id=?",
  )
  for (let index = 1; index < 100; index++) insert.run(randomUUID(), first.id)
  expectError(await f.start(capture), 409, 'ANALYSIS_LIMIT')
  assert.equal((await f.call(`/api/sites/${f.site.id}/analyses`)).body.runs.length, 100)
  expectError(
    await f.call(`/api/analyses/${first.id}/delete`, {
      method: 'POST',
      body: { confirmed: false },
    }),
    400,
    'INVALID_BODY',
  )
  assert.equal(
    (
      await f.call(`/api/analyses/${first.id}/delete`, {
        method: 'POST',
        body: { confirmed: true },
      })
    ).status,
    200,
  )
  assert.equal((await f.start(capture)).status, 202)
})

test('database protects immutable origins and review revision; watchdog stops a revoked job without late output', async (t) => {
  const worker = heldWorker(),
    f = await fixture(t, { analysisFactory: () => worker }),
    capture = await f.capture()
  const run = (await f.start(capture)).body.run
  await worker.started
  assert.throws(
    () =>
      f.app.database.prepare('UPDATE analysis_runs SET config_json=? WHERE id=?').run('{}', run.id),
    /immutable/,
  )
  worker.release()
  const completed = await f.wait(run.id)
  assert.throws(
    () =>
      f.app.database.prepare('UPDATE analysis_runs SET result_json=? WHERE id=?').run('{}', run.id),
    /immutable/,
  )
  assert.throws(
    () =>
      f.app.database
        .prepare("UPDATE derived_situations SET state='resolved' WHERE id=?")
        .run(completed.situations[0].id),
    /reviews must advance/,
  )
  const waiting = heldWorker()
  f.app.analyses.factory = () => waiting
  const pending = (await f.start(capture)).body.run
  await waiting.started
  f.app.database.prepare("UPDATE memberships SET role='viewer' WHERE user_id=?").run(f.ids.userId)
  const result = await f.wait(pending.id)
  assert.equal(result.state, 'canceled')
  assert.equal(result.result, null)
  assert.equal(waiting.closed, true)
})

test('analysis deletion cascades only derived metadata; capture deletion keeps an honest reference manifest', async (t) => {
  const f = await fixture(t),
    capture = await f.capture(),
    run = await f.wait((await f.start(capture)).body.run.id)
  await f.call(`/api/captures/${capture.id}/delete`, { method: 'POST', body: {} })
  const retained = (await f.call(`/api/analyses/${run.id}`)).body.run
  assert.equal(retained.evidenceAvailable, false)
  assert.equal(retained.frames.length, 8)
  assert.equal(retained.result.episodes.length, 1)
  const incident = (await f.call(`/api/incidents/${run.situations[0].id}`)).body.incident
  assert.equal(incident.mediaStatus, 'deleted')
  assert.equal(incident.event.evidence.length, run.result.episodes[0].supportingFrameIds.length)
  assert.ok(
    incident.event.evidence.every(
      (item) => item.mediaStatus === 'deleted' && item.frame && item.sha256 === item.frame.sha256,
    ),
  )
  assert.deepEqual(f.app.database.prepare('PRAGMA foreign_key_check').all(), [])
  expectError(
    await f.call(`/api/analyses/${run.id}/delete`, { method: 'POST', body: {} }),
    400,
    'INVALID_BODY',
  )
  assert.equal(
    (await f.call(`/api/analyses/${run.id}/delete`, { method: 'POST', body: { confirmed: true } }))
      .status,
    200,
  )
  expectError(await f.call(`/api/analyses/${run.id}`), 404, 'NOT_FOUND')
  expectError(await f.call(`/api/incidents/${run.situations[0].id}`), 404, 'NOT_FOUND')
  assert.equal(f.app.database.prepare('SELECT count(*) AS n FROM derived_situations').get().n, 0)
  assert.equal(
    f.app.database.prepare('SELECT state FROM captures WHERE id=?').get(capture.id).state,
    'deleted',
  )
})

test('schema5 migration preserves accounts, capture payload, session and audit; unfinished work is interrupted', async (t) => {
  const f = await fixture(t),
    capture = await f.capture()
  const tables = [
    'users',
    'sessions',
    'audit',
    'sources',
    'captures',
    'capture_frames',
    'network_sources',
    'external_reports',
  ]
  const snapshot = (db) =>
    Object.fromEntries(
      tables.map((name) => [name, db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]),
    )
  const before = snapshot(f.app.database)
  await f.app.close()
  const old = openDatabase(f.databasePath)
  old.exec(
    'DROP TABLE intelligence_evidence; DROP TABLE intelligence_event_observations; DROP TABLE intelligence_situation_events; DROP TABLE intelligence_events; DROP TABLE intelligence_observations; DROP TABLE network_capture_frames; DROP TABLE network_capture_origins; DROP INDEX network_sources_scope; DROP TABLE derived_situations; DROP TABLE analysis_runs; DROP INDEX captures_scope; DROP TRIGGER IF EXISTS live_runs_retention_snapshot_immutable; DROP INDEX IF EXISTS live_segments_retention; ALTER TABLE sites DROP COLUMN live_recording_retention_ms; ALTER TABLE live_runs DROP COLUMN recording_retention_ms; ALTER TABLE live_segments DROP COLUMN purged_at; ALTER TABLE live_segments DROP COLUMN media_state; ALTER TABLE live_segments DROP COLUMN expires_at; PRAGMA user_version=5',
  )
  old.close()
  await f.reopen()
  assert.equal(f.app.database.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
  assert.deepEqual(snapshot(f.app.database), before)
  const completed = await f.wait((await f.start(capture)).body.run.id)
  const pendingId = randomUUID()
  f.app.database
    .prepare(
      "INSERT INTO analysis_runs SELECT ?,workspace_id,site_id,capture_id,created_by,name,purpose,detector_version,config_json,frame_manifest_json,'processing',NULL,NULL,created_at,NULL FROM analysis_runs WHERE id=?",
    )
    .run(pendingId, completed.id)
  await f.reopen()
  const pending = (await f.call(`/api/analyses/${pendingId}`)).body.run
  assert.equal(pending.state, 'interrupted')
  assert.equal(pending.errorCode, 'APPLICATION_RESTART')
  assert.equal(pending.result, null)
  assert.equal(pending.situations.length, 0)
})

test('offline backup/restore preserves measured runs, review revisions and PNGs while revoking authority', async (t) => {
  const f = await fixture(t),
    capture = await f.capture(),
    run = await f.wait((await f.start(capture)).body.run.id)
  await f.call(`/api/situations/${run.situations[0].id}/review`, {
    method: 'POST',
    body: { state: 'dismissed', note: 'Synthetic recovery review.', expectedRevision: 0 },
  })
  const pendingId = randomUUID()
  f.app.database
    .prepare(
      "INSERT INTO analysis_runs SELECT ?,workspace_id,site_id,capture_id,created_by,name,purpose,detector_version,config_json,frame_manifest_json,'processing',NULL,NULL,created_at,NULL FROM analysis_runs WHERE id=?",
    )
    .run(pendingId, run.id)
  await f.app.close()
  const backup = join(f.root, 'backup'),
    restoredRoot = join(f.root, 'restored')
  await backupInstallation({
    databasePath: f.databasePath,
    output: backup,
    confirmServiceStopped: true,
  })
  await restoreInstallation({ backupDirectory: backup, output: restoredRoot })
  const restored = createApp({
    databasePath: join(restoredRoot, 'suraksha.sqlite'),
    ffmpegPath: DEFAULT_TEST_FFMPEG,
  })
  t.after(() => restored.close())
  await restored.listen(0)
  assert.equal(restored.database.prepare('SELECT count(*) AS n FROM sessions').get().n, 0)
  assert.equal(
    restored.database.prepare('SELECT state FROM analysis_runs WHERE id=?').get(pendingId).state,
    'interrupted',
  )
  assert.deepEqual(
    JSON.parse(
      restored.database.prepare('SELECT result_json FROM analysis_runs WHERE id=?').get(run.id)
        .result_json,
    ),
    run.result,
  )
  const review = restored.database
    .prepare('SELECT * FROM derived_situations WHERE run_id=?')
    .get(run.id)
  assert.equal(review.revision, 1)
  assert.equal(review.review_note, 'Synthetic recovery review.')
  const png = await readFile(
    join(restoredRoot, 'sampled-frames', capture.id, `${run.frames[0].id}.png`),
  )
  assert.deepEqual(png, prototypePatterns()[0])
  await restored.close()
})
