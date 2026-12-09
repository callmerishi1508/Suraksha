import { mkdir, readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { startServer } from '../server/index.mjs'
import {
  screenshotDirectory as configuredScreenshotDirectory,
  validationEmail,
  validationPassword,
  validationRunDirectory,
  verifyValidationLogin,
  waitForViteApplication,
} from './walkthrough-support.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
process.env.PLAYWRIGHT_BROWSERS_PATH ||= resolve(root, '.local/browsers')
const { chromium, expect } = await import('@playwright/test')
const email = validationEmail()
const password = validationPassword()
const validationRun = await validationRunDirectory(root)
const runDirectory = validationRun.directory
const databasePath = join(runDirectory, 'suraksha.sqlite')
const apiPort = 3202
const uiPort = 5274
const origin = `http://127.0.0.1:${uiPort}`
const apiOrigin = `http://127.0.0.1:${apiPort}`
const screenshotDirectory = configuredScreenshotDirectory(runDirectory, 'browser')
const reportPath = resolve(
  root,
  process.env.SURAKSHA_WALKTHROUGH_REPORT ||
    'evaluation/reports/operator-walkthrough-real-video-v1.json',
)
const reportId = process.env.SURAKSHA_WALKTHROUGH_REPORT_ID || 'operator-walkthrough-real-video-v1'
await mkdir(screenshotDirectory, { recursive: true })

const app = await startServer(
  {
    SURAKSHA_DATABASE_PATH: databasePath,
    SURAKSHA_ALLOWED_ORIGINS: `${origin},http://127.0.0.1:${apiPort}`,
  },
  { port: apiPort },
)
const vite = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--force', '--port', String(uiPort)],
  {
    cwd: root,
    env: { ...process.env, SURAKSHA_DEV_API_PORT: String(apiPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
)
let browser
let viteDiagnostics = ''
vite.stdout.on('data', (chunk) => {
  viteDiagnostics = (viteDiagnostics + chunk.toString()).slice(-4000)
})
vite.stderr.on('data', (chunk) => {
  viteDiagnostics = (viteDiagnostics + chunk.toString()).slice(-4000)
})
try {
  await waitForViteApplication(origin, {
    child: vite,
    diagnostics: () => viteDiagnostics,
    timeoutMs: 60000,
  })
  browser = await chromium.launch({
    headless: true,
    args: ['--disable-gpu'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  async function get(path) {
    const response = await page.request.get(`${origin}/api${path}`)
    assert.equal(response.status(), 200, path)
    return response.json()
  }
  const steps = []
  async function capture(id, label, assertion) {
    try {
      await assertion()
    } catch (error) {
      console.error(`Walkthrough failed at ${label}: ${error.message}`)
      throw error
    }
    await page.screenshot({ path: join(screenshotDirectory, `${id}.png`), fullPage: true })
    const screenshot = join(screenshotDirectory, `${id}.png`)
    steps.push({
      id,
      label,
      url: page.url(),
      screenshot,
      sha256: createHash('sha256')
        .update(await readFile(screenshot))
        .digest('hex'),
    })
  }
  await page.goto(origin, { waitUntil: 'commit', timeout: 15000 })
  await page.getByLabel('Email address').waitFor({ state: 'visible', timeout: 15000 })
  await verifyValidationLogin({ apiOrigin, email, password })
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await capture('01-login', 'LOGIN', async () => {
    await page.getByRole('navigation', { name: 'Primary navigation' }).waitFor()
    await page.getByLabel('Active site').waitFor()
    await page.getByRole('heading', { name: 'Your operational footprint', exact: true }).waitFor()
  })

  const workspace = await (await page.request.get(`${origin}/api/workspace`)).json()
  const site =
    workspace.sites.find((item) => item.name.includes('Walking in the sands')) || workspace.sites[0]
  if (!site) throw new Error('No persisted validation site is available.')
  await page
    .getByRole('navigation', { name: 'Primary navigation' })
    .getByRole('button', { name: 'Site registry', exact: true })
    .click()
  await capture('02-site', 'SITE', () =>
    page.getByRole('heading', { name: 'Your operational footprint', exact: true }).waitFor(),
  )
  await page.getByLabel('Active site').selectOption(site.id)

  const primary = page.getByRole('navigation', { name: 'Primary navigation' })
  async function openSurface(button, heading, id, label) {
    await primary.getByRole('button', { name: button, exact: true }).click()
    await capture(id, label, () =>
      page.getByRole('heading', { name: heading, exact: true }).waitFor(),
    )
  }
  await openSurface('Cameras', 'Camera sources', '03-camera', 'CAMERA')
  await openSurface('Analysis lab', 'Analysis lab', '04-analysis', 'ANALYSIS')
  const analyses = await (await page.request.get(`${origin}/api/sites/${site.id}/analyses`)).json()
  const selectedRun = analyses.runs.find((run) => run.name === 'Real public clip no-match lead')
  const incidentList = await (
    await page.request.get(`${origin}/api/sites/${site.id}/incidents`)
  ).json()
  const selectedIncident = incidentList.incidents.find(
    (incident) => incident.runId === selectedRun?.id && incident.name === selectedRun.name,
  )
  if (!selectedRun || !selectedIncident?.id)
    throw new Error('No persisted public-video no-match situation was found.')
  const selectedIncidentId = selectedIncident.id
  assert.equal(
    new Set(incidentList.incidents.map((item) => item.id)).size,
    incidentList.incidents.length,
  )
  assert.ok(incidentList.incidents.every((item) => item.event))
  const before = (await get(`/incidents/${selectedIncidentId}`)).incident
  assert.equal(
    before.mediaStatus,
    'retained',
    'Refresh the isolated public API run when evidence expires.',
  )
  const verifiedFrames = []
  for (const frame of before.event.evidence) {
    const response = await page.request.get(
      `${origin}/api/captures/${frame.captureId}/frames/${frame.frameId}`,
    )
    assert.equal(response.status(), 200)
    const sha256 = createHash('sha256')
      .update(await response.body())
      .digest('hex')
    assert.equal(sha256, frame.sha256)
    verifiedFrames.push({ frameId: frame.frameId, sha256 })
  }
  await page
    .getByRole('button', { name: /Real public clip no-match lead/ })
    .first()
    .click()
  await capture('05-detections', 'DETECTIONS', async () => {
    await page.getByText('Inference receipt', { exact: true }).waitFor()
    await expect(
      page.getByRole('img', { name: 'Saved sampled frame 1', exact: true }),
    ).toBeVisible()
    if (!(await page.locator('.semantic-detection').count()))
      throw new Error('No semantic detection overlay rendered.')
  })
  await capture('06-tracks', 'TRACKS', async () => {
    await page.locator('svg[aria-label="Temporary track trajectories"]').waitFor()
    if (!(await page.locator('[data-track-id]').count()))
      throw new Error('No temporary track trajectory rendered.')
  })
  await capture('07-events', 'EVENTS', async () => {
    await page.getByText('Semantic observation receipt', { exact: true }).waitFor()
    await page.getByText(/temporal access correlation/).waitFor()
  })

  await primary.getByRole('button', { name: 'Incidents', exact: true }).click()
  await page.getByRole('heading', { name: 'Incident review', exact: true }).waitFor()
  await page.goto(`${origin}/#incidents?incident=${selectedIncidentId}`)
  await page.getByRole('heading', { name: 'Incident review', exact: true }).waitFor()
  await page.getByText(selectedIncidentId, { exact: true }).waitFor()
  await capture('08-incident', 'INCIDENT', () =>
    expect(page.getByRole('img', { name: 'Saved sampled frame 1', exact: true })).toBeVisible(),
  )
  await capture('09-why', 'WHY', () =>
    page.getByRole('heading', { name: 'Why this incident exists', exact: true }).waitFor(),
  )
  const note =
    'Automated public-video browser validation: saved-frame workflow checked; not a human operational finding.'
  await page.getByLabel('Incident disposition').selectOption('investigating')
  await page.getByLabel('Incident review note').fill(note)
  await page.getByRole('button', { name: 'Save incident review', exact: true }).click()
  await expect
    .poll(async () => (await get(`/incidents/${selectedIncidentId}`)).incident.revision)
    .toBe(before.revision + 1)
  await page.reload()
  await capture('10-review', 'REVIEW', async () => {
    await expect(page.getByLabel('Incident review note')).toHaveValue(note)
    await expect(page.getByLabel('Incident disposition')).toHaveValue('investigating')
  })
  const after = (await get(`/incidents/${selectedIncidentId}`)).incident
  assert.deepEqual(
    after.event,
    before.event,
    'Review must preserve machine output and supporting references.',
  )
  assert.equal(after.evidenceExpiresAt, before.evidenceExpiresAt)
  await openSurface('Investigate', 'Investigation timeline', '11-investigation', 'INVESTIGATION')
  await openSurface('Evidence', 'Evidence references', '12-evidence', 'EVIDENCE')
  await expect(page.getByRole('heading', { name: selectedRun.name, exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Saved sampled frame 1', exact: true })).toBeVisible()
  await primary.getByRole('button', { name: 'Administration', exact: true }).click()
  await capture('13-audit', 'AUDIT', async () => {
    await page.getByRole('button', { name: 'Audit history', exact: true }).click()
    await page.getByRole('heading', { name: 'Audit history', exact: true }).waitFor()
    await expect(page.locator('.audit-list')).toContainText('situation reviewed')
  })
  const audit = (await get('/audit')).events
  assert.ok(
    audit.some((item) => item.action === 'situation.reviewed' && item.target === selectedRun.id),
  )
  assert.deepEqual(pageErrors, [])
  const report = {
    reportId,
    generatedAt: new Date().toISOString(),
    databasePath,
    origin,
    siteId: site.id,
    incidentId: selectedIncidentId,
    runId: selectedRun.id,
    runtime: { node: process.version, platform: process.platform, browser: browser.version() },
    review: {
      beforeRevision: before.revision,
      afterRevision: after.revision,
      state: after.state,
      note,
      persistedAfterReload: true,
    },
    verifiedFrames,
    pageErrors,
    steps,
    evidence: {
      detections: 'Rendered semantic-detection overlays from persisted semanticDetections.',
      tracks: 'Rendered temporary track trajectory SVG and data-track-id references.',
      events:
        'Rendered semantic observation receipt and temporal access correlation in the persisted run.',
      review:
        'Automated validation saved a revision-checked review via the UI, verified it after reload, and checked audit plus unchanged machine evidence. No human operational decision is claimed.',
      limitations:
        'The UI walkthrough is local browser evidence against a public-video validation database, not site commissioning or continuous RTSP acceptance.',
    },
  }
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  console.log(`Wrote ${reportPath}`)
} finally {
  await browser?.close()
  vite.kill('SIGTERM')
  await app.close()
}
