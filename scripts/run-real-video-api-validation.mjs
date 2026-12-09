import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { bootstrap, openDatabase } from '../server/database.mjs'
import { startServer } from '../server/index.mjs'
import { DEFAULT_VALIDATION_EMAIL, validationPassword } from './walkthrough-support.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const mediaRoot = resolve(root, '.local/evaluation/media/walking-in-sands-api-frames')
const runId = `real-api-validation-${Date.now()}`
const outputDirectory = resolve(root, `.local/evaluation/${runId}`)
const databasePath = resolve(outputDirectory, 'suraksha.sqlite')
const reportPath = resolve(outputDirectory, 'report.json')
const port = Number(process.env.SURAKSHA_VALIDATION_API_PORT || 3002)
const origin = `http://127.0.0.1:${process.env.SURAKSHA_VALIDATION_UI_PORT || 5174}`
const email = process.env.SURAKSHA_VALIDATION_EMAIL || DEFAULT_VALIDATION_EMAIL
const password = validationPassword()

const frameManifest = JSON.parse(await readFile(resolve(mediaRoot, 'manifest.json'), 'utf8'))
const frameBytes = await Promise.all(
  frameManifest.frames.map(async (frame) => {
    const bytes = await readFile(resolve(root, frame.path))
    if (createHash('sha256').update(bytes).digest('hex') !== frame.sha256)
      throw new Error(`Derivative hash mismatch: ${frame.id}`)
    return { ...frame, bytes }
  }),
)
await mkdir(outputDirectory, { recursive: true })
const database = openDatabase(databasePath)
await bootstrap(database, {
  organization: 'SURAKSHA real-video validation',
  workspaceName: 'Public benchmark validation',
  email,
  password,
  name: 'Validation operator',
})
database.close()

const app = await startServer(
  {
    SURAKSHA_DATABASE_PATH: databasePath,
    SURAKSHA_ALLOWED_ORIGINS: `${origin},http://127.0.0.1:3002,http://localhost:5174`,
  },
  { port },
)

let cookie
let csrf
async function call(path, body, { method, raw, headers = {} } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: method || (body === undefined && raw === undefined ? 'GET' : 'POST'),
    headers: {
      Origin: origin,
      Accept: 'application/json',
      ...(cookie ? { Cookie: cookie, 'X-CSRF-Token': csrf } : {}),
      ...(raw
        ? { 'Content-Type': 'image/png' }
        : body !== undefined
          ? { 'Content-Type': 'application/json' }
          : {}),
      ...headers,
    },
    body: raw || (body === undefined ? undefined : JSON.stringify(body)),
  })
  const content = await response.text()
  const result = content ? JSON.parse(content) : null
  if (!response.ok) {
    throw new Error(
      `${method || 'GET'} ${path} failed (${response.status}): ${JSON.stringify(result)}`,
    )
  }
  return { result, response }
}

async function login() {
  const result = await call('/api/login', { email, password })
  cookie = result.response.headers.get('set-cookie')?.split(';')[0]
  csrf = result.result.csrfToken
  if (!cookie || !csrf) throw new Error('Login did not return a session cookie and CSRF token.')
}

async function createCapture(siteId, sourceId) {
  const started = (
    await call(`/api/sites/${siteId}/sources/${sourceId}/captures`, { authorized: true })
  ).result.capture
  for (const [index, frame] of frameBytes.entries()) {
    await call(`/api/captures/${started.id}/frames`, undefined, {
      raw: frame.bytes,
      headers: {
        'X-Frame-Sequence': String(index + 1),
        'X-Client-Captured-At': new Date().toISOString(),
      },
    })
    if (index < frameBytes.length - 1) await pause(850)
  }
  await call(`/api/captures/${started.id}/stop`, {})
  return (await call(`/api/captures/${started.id}`)).result
}

async function analyze(siteId, captureId, accessEvents = []) {
  const admitted = (
    await call(`/api/sites/${siteId}/analyses`, {
      captureId,
      name: accessEvents.length
        ? 'Real public clip authorized-access control'
        : 'Real public clip no-match lead',
      purpose:
        'Measured public Creative Commons video validation through the persisted local semantic analysis workflow.',
      authorized: true,
      mode: 'semantic',
      polygon: [
        { x: 0.05, y: 0.05 },
        { x: 0.95, y: 0.05 },
        { x: 0.95, y: 0.95 },
        { x: 0.05, y: 0.95 },
      ],
      dwellMs: 1000,
      accessToleranceMs: 5000,
      accessEvents,
    })
  ).result.run
  let run = admitted
  for (let attempt = 0; attempt < 240 && run.state === 'processing'; attempt++) {
    await pause(500)
    run = (await call(`/api/analyses/${admitted.id}`)).result.run
  }
  if (run.state !== 'completed') throw new Error(`Analysis ${admitted.id} ended in ${run.state}.`)
  return run
}

async function verifyIncidentEvidence(incident) {
  const verified = []
  for (const evidence of incident.event.evidence) {
    const response = await fetch(
      `http://127.0.0.1:${port}/api/captures/${evidence.captureId}/frames/${evidence.frameId}`,
      { headers: { Origin: origin, Cookie: cookie } },
    )
    if (!response.ok)
      throw new Error(`Evidence read failed (${response.status}) for ${evidence.frameId}.`)
    const bytes = Buffer.from(await response.arrayBuffer())
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (sha256 !== evidence.sha256)
      throw new Error(`Evidence hash mismatch for ${evidence.frameId}.`)
    verified.push({ frameId: evidence.frameId, sha256, bytes: bytes.length })
  }
  return verified
}

try {
  await login()
  const site = (
    await call('/api/sites', {
      name: '[PUBLIC] Walking in the sands validation',
      region: 'Wikimedia Commons public benchmark; not an operational site',
    })
  ).result.site
  const source = (
    await call(`/api/sites/${site.id}/sources`, {
      name: '[PUBLIC] walking-in-sands.webm',
      kind: 'browser_camera',
    })
  ).result.source
  const noMatchCapture = await createCapture(site.id, source.id)
  const noMatchRun = await analyze(site.id, noMatchCapture.capture.id)
  const noMatchIncidentId = noMatchRun.situations[0]?.id ?? null
  if (!noMatchIncidentId)
    throw new Error('The real no-match run did not produce a persisted situation.')
  const noMatchIncident = (await call(`/api/incidents/${noMatchIncidentId}`)).result.incident
  const reviewed = (
    await call(`/api/situations/${noMatchIncidentId}/review`, {
      state: 'acknowledged',
      note: 'Operator reviewed the public-video validation lead and retained the machine evidence.',
      expectedRevision: noMatchIncident.revision,
      action: 'confirm',
    })
  ).result.run
  const reviewedIncident = (await call(`/api/incidents/${noMatchIncidentId}`)).result.incident
  const verifiedEvidence = await verifyIncidentEvidence(reviewedIncident)
  const listedIncidents = (await call(`/api/sites/${site.id}/incidents`)).result.incidents

  const authorizedCapture = await createCapture(site.id, source.id)
  const authorizedFrames = authorizedCapture.frames
  const authorizedRun = await analyze(site.id, authorizedCapture.capture.id, [
    {
      id: 'access-public-validation-001',
      occurredAt: authorizedFrames[0].receivedAt,
      authorized: true,
    },
  ])
  const ambiguousCapture = await createCapture(site.id, source.id)
  const ambiguousFrames = ambiguousCapture.frames
  const ambiguousRun = await analyze(site.id, ambiguousCapture.capture.id, [
    {
      id: 'access-public-validation-ambiguous-001',
      occurredAt: ambiguousFrames[0].receivedAt,
      authorized: true,
      authorizationState: 'ambiguous',
    },
  ])
  const staleCapture = await createCapture(site.id, source.id)
  const staleFrames = staleCapture.frames
  const staleRun = await analyze(site.id, staleCapture.capture.id, [
    {
      id: 'access-public-validation-stale-001',
      occurredAt: new Date(Date.parse(staleFrames[0].receivedAt) - 60000).toISOString(),
      authorized: true,
    },
  ])
  const audit = (await call('/api/audit')).result.events
  const result = {
    runId,
    databasePath,
    api: `http://127.0.0.1:${port}`,
    uiOrigin: origin,
    dataset: {
      id: frameManifest.id,
      license: frameManifest.license,
      author: frameManifest.author,
      source: frameManifest.source,
      frameCount: frameBytes.length,
    },
    noMatch: {
      captureId: noMatchCapture.capture.id,
      runId: noMatchRun.id,
      state: noMatchRun.state,
      situations: noMatchRun.situations.length,
      incidentId: noMatchIncidentId,
      eventKind: noMatchIncident.event.kind,
      evidenceCountBeforeReview: noMatchIncident.event.evidence.length,
      reviewedState: reviewedIncident.state,
      reviewRevision: reviewedIncident.revision,
      evidenceCountAfterReview: reviewedIncident.event.evidence.length,
      returnedRunId: reviewed.id,
      evidenceHashesVerified: verifiedEvidence.length === reviewedIncident.event.evidence.length,
      verifiedEvidence,
      listedIncidentCount: listedIncidents.length,
      listedIncidentIdsUnique:
        new Set(listedIncidents.map((incident) => incident.id)).size === listedIncidents.length,
    },
    authorizedControl: {
      captureId: authorizedCapture.capture.id,
      runId: authorizedRun.id,
      state: authorizedRun.state,
      situations: authorizedRun.situations.length,
      suppressed: authorizedRun.result.suppressed.length,
      suppressionExplanation: authorizedRun.result.suppressed[0]?.explanation ?? null,
    },
    ambiguousControl: {
      captureId: ambiguousCapture.capture.id,
      runId: ambiguousRun.id,
      state: ambiguousRun.state,
      situations: ambiguousRun.situations.length,
      suppressed: ambiguousRun.result.suppressed.length,
      correlationState: ambiguousRun.result.situations[0]?.event.accessCorrelation.state ?? null,
      explanation: ambiguousRun.result.situations[0]?.event.accessCorrelation.explanation ?? null,
    },
    staleControl: {
      captureId: staleCapture.capture.id,
      runId: staleRun.id,
      state: staleRun.state,
      situations: staleRun.situations.length,
      suppressed: staleRun.result.suppressed.length,
      correlationState: staleRun.result.situations[0]?.event.accessCorrelation.state ?? null,
      explanation: staleRun.result.situations[0]?.event.accessCorrelation.explanation ?? null,
    },
    audit: {
      count: audit.length,
      includesAnalysisRequested: audit.some((event) => event.action === 'analysis.requested'),
      includesReview: audit.some((event) => event.action === 'situation.reviewed'),
    },
  }
  await writeFile(reportPath, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 })
  process.stdout.write(`REAL_API_VALIDATION_REPORT=${reportPath}\n${JSON.stringify(result)}\n`)
  if (process.env.SURAKSHA_VALIDATION_ONESHOT === '1') await app.close()
  else
    await new Promise((resolvePromise) => {
      const shutdown = async () => {
        await app.close()
        resolvePromise()
      }
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
    })
} catch (error) {
  await app.close()
  throw error
}
