import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

async function prepare(page) {
  await page.addInitScript(() => {
    window.__testStreams = []
    window.__cameraRequests = 0
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      window.__cameraRequests++
      if (window.__denyCamera) throw new DOMException('Test permission denial', 'NotAllowedError')
      const stream = await original(constraints)
      window.__testStreams.push(stream)
      return stream
    }
  })
  await page.goto('/')
  await page.getByLabel('Email address').fill('browser@example.test')
  await page.getByLabel('Password', { exact: true }).fill(process.env.SURAKSHA_TEST_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your operational footprint' })).toBeVisible()
  const session = await (await page.request.get('/api/session')).json()
  const origin = new URL(page.url()).origin
  const headers = { Origin: origin, 'X-CSRF-Token': session.csrfToken }
  const response = await page.request.post('/api/sites', {
    headers,
    data: { name: `Camera test ${randomUUID()}`, region: 'Authorized synthetic test region' },
  })
  expect(response.status()).toBe(201)
  const { site } = await response.json()
  const otherResponse = await page.request.post('/api/sites', {
    headers,
    data: { name: `Other test ${randomUUID()}`, region: 'Separate test site' },
  })
  const { site: otherSite } = await otherResponse.json()
  await page.reload()
  await page.getByLabel('Active site').selectOption(site.id)
  await page.getByRole('button', { name: 'Cameras', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'No camera preview is running' })).toBeVisible()
  return { site, otherSite, headers }
}

async function register(page, name = 'Synthetic camera · test only') {
  await page.getByRole('button', { name: 'Register source', exact: true }).click()
  await expect(page.getByLabel('Source name')).toBeFocused()
  await page.getByLabel('Source name').fill(name)
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Register source', exact: true })
    .click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
}
async function start(page) {
  await page.getByRole('checkbox', { name: /I am authorized/ }).check()
  await page.getByRole('button', { name: 'Start local preview', exact: true }).click()
  await expect(page.locator('.preview-state')).toHaveText('LOCAL PREVIEW')
}
async function allStopped(page) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__testStreams.every((stream) =>
          stream.getTracks().every((track) => track.readyState === 'ended'),
        ),
      ),
    )
    .toBe(true)
}

test('source persists without capturing; explicitly started preview measures synthetic browser frames', async ({
  page,
}) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const { site } = await prepare(page)
  await register(page)
  expect(await page.evaluate(() => window.__cameraRequests)).toBe(0)
  await expect(page.getByRole('button', { name: 'Start local preview' })).toBeDisabled()
  const saved = await (await page.request.get(`/api/sites/${site.id}/sources`)).json()
  expect(saved.sources).toHaveLength(1)
  expect(saved.sources[0]).toMatchObject({
    siteId: site.id,
    kind: 'browser_camera',
    createdBy: 'Test administrator',
  })
  const mutations = []
  page.on('request', (req) => {
    if (req.method() === 'POST') mutations.push(req.url())
  })
  await start(page)
  await expect
    .poll(() => page.locator('.preview-measurements dd').first().innerText())
    .not.toBe('0')
  await expect(page.locator('.preview-measurements dd').nth(3)).toHaveText(/\d+ × \d+/)
  expect(await page.evaluate(() => window.__testStreams[0].getAudioTracks().length)).toBe(0)
  expect(mutations).toEqual([])
  await page.screenshot({ path: 'test-results/camera-preview-synthetic.png', fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.screenshot({
    path: 'test-results/camera-preview-mobile-synthetic.png',
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Stop preview' }).click()
  await allStopped(page)
  expect(await page.locator('video').evaluate((video) => video.srcObject === null)).toBe(true)
  await page.reload()
  await expect(
    page.getByRole('heading', { name: 'Synthetic camera · test only', exact: true }),
  ).toBeVisible()
  await expect(page.locator('.preview-state')).toHaveText('STOPPED')
  expect(await page.evaluate(() => window.__cameraRequests)).toBe(0)
  expect(errors).toEqual([])
})

test('duplicate source stays in form; camera permission denial can be retried explicitly', async ({
  page,
}) => {
  await prepare(page)
  await register(page)
  await page.getByRole('button', { name: 'Register source', exact: true }).click()
  await page.getByLabel('Source name').fill('SYNTHETIC CAMERA · TEST ONLY')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Register source', exact: true })
    .click()
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    window.__denyCamera = true
  })
  await page.getByRole('checkbox', { name: /I am authorized/ }).check()
  await page.getByRole('button', { name: 'Start local preview' }).click()
  await expect(page.getByRole('alert')).toContainText('denied')
  expect(await page.evaluate(() => window.__testStreams.length)).toBe(0)
  await page.evaluate(() => {
    window.__denyCamera = false
  })
  await start(page)
  await page.getByRole('button', { name: 'Stop preview' }).click()
  await allStopped(page)
})

test('paused frame delivery raises a visibility gap and disconnection releases camera resources', async ({
  page,
}) => {
  await prepare(page)
  await register(page)
  await start(page)
  await page.locator('video').evaluate((video) => video.pause())
  await expect(page.getByText('Do not rely on this image', { exact: true })).toBeVisible({
    timeout: 7000,
  })
  await expect(page.locator('.preview-state')).toHaveText('VISIBILITY INTERRUPTED')
  await page.locator('video').evaluate((video) => video.play())
  await expect(page.locator('.preview-state')).toHaveText('LOCAL PREVIEW')
  // Browser boundary simulation: MediaStreamTrack.stop itself does not fire 'ended'.
  await page.evaluate(() => {
    const track = window.__testStreams.at(-1).getVideoTracks()[0]
    track.stop()
    track.dispatchEvent(new Event('ended'))
  })
  await expect(page.getByRole('alert')).toContainText('disconnected')
  await allStopped(page)
})

test('source/site changes, hidden tabs, navigation and sign-out stop every track', async ({
  page,
}) => {
  const { site, otherSite } = await prepare(page)
  await register(page, 'First synthetic camera')
  await start(page)
  await register(page, 'Second synthetic camera')
  await allStopped(page)
  await start(page)
  await page.getByRole('button', { name: /First synthetic camera Browser camera/ }).click()
  await allStopped(page)
  await start(page)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await allStopped(page)
  await expect(page.locator('.preview-state')).toHaveText('STOPPED')
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await start(page)
  await page.getByLabel('Active site').selectOption(otherSite.id)
  await allStopped(page)
  await page.getByRole('button', { name: 'Cameras', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'No camera preview is running' })).toBeVisible()
  await expect(page.getByText('First synthetic camera', { exact: true })).toHaveCount(0)
  await page.getByLabel('Active site').selectOption(site.id)
  await page.getByRole('button', { name: 'Cameras', exact: true }).click()
  await start(page)
  await page.getByRole('button', { name: 'Administration', exact: true }).click()
  await allStopped(page)
  await page.getByRole('button', { name: 'Cameras', exact: true }).click()
  await start(page)
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Welcome to your workspace' })).toBeVisible()
  await allStopped(page)
})

test('session revoked outside the preview returns to sign-in and stops captured tracks', async ({
  page,
}) => {
  const { headers } = await prepare(page)
  await register(page)
  await start(page)
  const response = await page.request.post('/api/logout', { headers })
  expect(response.status()).toBe(204)
  await expect(page.getByRole('heading', { name: 'Welcome to your workspace' })).toBeVisible({
    timeout: 22000,
  })
  await allStopped(page)
})

test('loss of server authorization checks stops the preview rather than staying apparently live', async ({
  page,
}) => {
  await prepare(page)
  await register(page)
  await start(page)
  await page.route('**/api/sites/*/sources', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Local test service unavailable.' },
      }),
    }),
  )
  await expect(page.getByRole('alert')).toContainText('access could not be verified', {
    timeout: 22000,
  })
  await allStopped(page)
})
