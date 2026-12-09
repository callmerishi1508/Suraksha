import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

async function prepare(page) {
  await page.goto('/')
  await page.getByLabel('Email address').fill('browser@example.test')
  await page.getByLabel('Password', { exact: true }).fill(process.env.SURAKSHA_TEST_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your operational footprint' })).toBeVisible()
  const session = await (await page.request.get('/api/session')).json()
  const headers = { Origin: new URL(page.url()).origin, 'X-CSRF-Token': session.csrfToken }
  const siteResponse = await page.request.post('/api/sites', {
    headers,
    data: { name: `Capture site ${randomUUID()}`, region: 'Synthetic test location' },
  })
  const { site } = await siteResponse.json()
  await page.reload()
  await page.getByLabel('Active site').selectOption(site.id)
  await page.getByRole('button', { name: 'Cameras', exact: true }).click()
  await page.getByRole('button', { name: 'Register your first source' }).click()
  await page.getByLabel('Source name').fill('Synthetic sampled capture camera')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Register source', exact: true })
    .click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await page.getByRole('checkbox', { name: /I am authorized to use/ }).check()
  await page.getByRole('button', { name: 'Start local preview' }).click()
  await expect(page.locator('.preview-state')).toHaveText('LOCAL PREVIEW')
  return { site, headers }
}

async function begin(page) {
  await page.getByRole('checkbox', { name: /I authorize saving/ }).check()
  await page.getByRole('button', { name: 'Begin sampled capture' }).click()
  await expect(page.locator('.sample-capture-meter dd').first()).not.toHaveText('0')
}

test('preview saves nothing until separate opt-in; sampled frames survive reload and are deletable', async ({
  page,
}) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const { site } = await prepare(page)
  await expect(page.getByRole('button', { name: 'Begin sampled capture' })).toBeDisabled()
  expect(
    (await (await page.request.get(`/api/sites/${site.id}/captures`)).json()).captures,
  ).toHaveLength(0)
  await begin(page)
  await page.getByRole('button', { name: 'Stop sampled capture' }).click()
  await expect(page.getByRole('button', { name: 'Open capture history' })).toBeEnabled()
  await page.getByRole('button', { name: 'Open capture history' }).click()
  await expect(page.getByRole('img', { name: 'Saved sampled frame 1', exact: true })).toBeVisible()
  await expect(page.locator('.detail-list')).toContainText(['untrusted browser clock'])
  const history = await (await page.request.get(`/api/sites/${site.id}/captures`)).json()
  expect(history.captures[0].state).toBe('closed')
  expect(history.captures[0].frameCount).toBeGreaterThan(0)
  const captureId = history.captures[0].id
  const detail = await (await page.request.get(`/api/captures/${captureId}`)).json()
  expect(detail.frames[0].sha256).toMatch(/^[a-f0-9]{64}$/)
  await page.reload()
  await expect(page.getByRole('img', { name: 'Saved sampled frame 1', exact: true })).toBeVisible()
  await page.screenshot({
    path: 'test-results/sampled-capture-review-synthetic.png',
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Delete saved frames' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('button', { name: 'Confirm deletion' }).click()
  await expect(page.getByRole('heading', { name: 'Frames are no longer retained' })).toBeVisible()
  const mediaResponse = await page.request.get(
    `/api/captures/${captureId}/frames/${detail.frames[0].id}`,
  )
  expect(mediaResponse.ok()).toBe(false)
  expect(errors).toEqual([])
})

test('leaving a sampled capture stops further browser uploads and closes its record', async ({
  page,
}) => {
  const { site } = await prepare(page)
  await begin(page)
  await page.getByRole('button', { name: 'Captures', exact: true }).click()
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`/api/sites/${site.id}/captures`)).json()).captures[0].state,
    )
    .toBe('closed')
  await page.getByRole('button', { name: 'Refresh history' }).click()
  await expect(page.getByRole('img', { name: 'Saved sampled frame 1', exact: true })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
})

test('failed ingestion reports the error and does not continue frame uploads', async ({ page }) => {
  await prepare(page)
  let uploads = 0
  await page.route('**/api/captures/*/frames', async (route) => {
    uploads++
    await route.fulfill({
      status: 507,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'STORAGE_LIMIT', message: 'Local storage budget reached.' },
      }),
    })
  })
  await page.getByRole('checkbox', { name: /I authorize saving/ }).check()
  await page.getByRole('button', { name: 'Begin sampled capture' }).click()
  await expect(page.getByRole('alert')).toContainText('storage budget')
  await expect(page.getByRole('button', { name: 'Begin sampled capture' })).toBeEnabled()
  expect(uploads).toBe(1)
})
