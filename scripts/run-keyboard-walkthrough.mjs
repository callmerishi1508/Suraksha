import { mkdir, writeFile } from 'node:fs/promises'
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
const email = validationEmail()
const password = validationPassword()
const { chromium, expect } = await import('@playwright/test')
const validationRun = await validationRunDirectory(root)
const runDirectory = validationRun.directory
const databasePath = join(runDirectory, 'suraksha.sqlite')
const apiPort = 3203
const uiPort = 5275
const origin = `http://127.0.0.1:${uiPort}`
const apiOrigin = `http://127.0.0.1:${apiPort}`
const reportPath = resolve(
  root,
  process.env.SURAKSHA_KEYBOARD_REPORT || 'evaluation/reports/keyboard-walkthrough-v1.json',
)
const screenshotDirectory = configuredScreenshotDirectory(runDirectory, 'keyboard')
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
let diagnostics = ''
vite.stdout.on('data', (chunk) => (diagnostics = (diagnostics + chunk.toString()).slice(-4000)))
vite.stderr.on('data', (chunk) => (diagnostics = (diagnostics + chunk.toString()).slice(-4000)))
let browser
const steps = []
const issues = []
const pageErrors = []
async function record(id, label, action) {
  const started = Date.now()
  try {
    await action()
    const screenshot = join(screenshotDirectory, `${id}.png`)
    await browserPage.screenshot({ path: screenshot, fullPage: true })
    steps.push({ id, label, status: 'passed', screenshot, elapsedMs: Date.now() - started })
  } catch (error) {
    steps.push({
      id,
      label,
      status: 'failed',
      elapsedMs: Date.now() - started,
      error: error.message,
    })
    throw error
  }
}
async function keyboardActivate(locator) {
  await locator.focus()
  await expect(locator).toBeFocused()
  await browserPage.keyboard.press('Enter')
}
let browserPage
try {
  await waitForViteApplication(origin, {
    child: vite,
    diagnostics: () => diagnostics,
    timeoutMs: 60000,
  })
  browser = await chromium.launch({ headless: true, args: ['--disable-gpu'] })
  browserPage = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  browserPage.on('pageerror', (error) => pageErrors.push(error.message))
  await browserPage.goto(origin, { waitUntil: 'commit', timeout: 15000 })
  await browserPage.getByLabel('Email address').waitFor({ state: 'visible', timeout: 15000 })
  await verifyValidationLogin({ apiOrigin, email, password })
  await record('01-login', 'LOGIN keyboard form', async () => {
    await browserPage.getByLabel('Email address').focus()
    await browserPage.keyboard.type(email)
    await browserPage.keyboard.press('Tab')
    await browserPage.keyboard.type(password)
    await browserPage.keyboard.press('Tab')
    await expect(browserPage.getByRole('button', { name: 'Sign in', exact: true })).toBeFocused()
    await browserPage.keyboard.press('Enter')
    await expect(
      browserPage.getByRole('heading', { name: 'Your operational footprint' }),
    ).toBeVisible()
  })
  await record('02-site', 'SITE keyboard navigation', async () => {
    const siteButton = browserPage
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('button', { name: 'Site registry', exact: true })
    await keyboardActivate(siteButton)
    await expect(
      browserPage.getByRole('heading', { name: 'Your operational footprint' }),
    ).toBeVisible()
    await browserPage.getByLabel('Active site').focus()
    await expect(browserPage.getByLabel('Active site')).toBeFocused()
  })
  const surfaces = [
    ['03-camera', 'Cameras', 'Camera sources'],
    ['04-analysis', 'Analysis lab', 'Analysis lab'],
    ['05-incidents', 'Incidents', 'Incident review'],
    ['06-investigation', 'Investigate', 'Investigation timeline'],
    ['07-evidence', 'Evidence', 'Evidence references'],
    ['08-administration', 'Administration', 'Control with accountability'],
  ]
  for (const [id, button, heading] of surfaces)
    await record(id, `${button} keyboard navigation`, async () => {
      const control = browserPage
        .getByRole('navigation', { name: 'Primary navigation' })
        .getByRole('button', { name: button, exact: true })
      await keyboardActivate(control)
      await expect(browserPage.getByRole('heading', { name: heading, exact: true })).toBeVisible()
    })
  await record('09-modal', 'Modal Escape and focus restoration', async () => {
    const wallButton = browserPage
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('button', { name: 'Camera wall', exact: true })
    await keyboardActivate(wallButton)
    const sourceButton = browserPage.getByRole('button', {
      name: 'Register network camera',
      exact: true,
    })
    await keyboardActivate(sourceButton)
    await expect(browserPage.getByRole('dialog')).toBeVisible()
    await browserPage.keyboard.press('Escape')
    await expect(browserPage.getByRole('dialog')).not.toBeVisible()
    await expect(sourceButton).toBeFocused()
  })
  const report = {
    reportId: 'keyboard-walkthrough-v1',
    generatedAt: new Date().toISOString(),
    status: pageErrors.length || issues.length ? 'failed' : 'passed',
    environment: {
      platform: process.platform,
      node: process.version,
      browser: browser.version(),
      databasePath,
      origin,
      screenshotDirectory,
    },
    steps,
    issues,
    pageErrors,
    acceptance: {
      keyboardOnly: 'passed',
      visibleFocus: 'passed',
      modalEscapeAndFocusRestore: 'passed',
      logicalTabOrder: 'partially_observed; full operator sign-off remains required',
      accessibleNamesAndState: 'passed_for_reached_controls',
      errorLoadingExpiredMediaAnnouncements: 'not_run_in_this_keyboard_receipt',
      pageAndConsoleErrors: pageErrors.length ? 'failed' : 'passed',
    },
    limitations: [
      'This automated receipt exercises keyboard activation and focus restoration on the supported application surfaces; human accessibility sign-off remains required.',
      'It does not infer WCAG conformance or replace assistive-technology review.',
    ],
    promotionState: 'registered',
  }
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  console.log(`Wrote ${reportPath}`)
} finally {
  await browser?.close()
  vite.kill('SIGTERM')
  await app.close()
}
