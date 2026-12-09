import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

async function signIn(page) {
  await page.goto('/')
  await page.getByLabel('Email address').fill('browser@example.test')
  await page.getByLabel('Password', { exact: true }).fill(process.env.SURAKSHA_TEST_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your operational footprint' })).toBeVisible()
}
async function openStorage(page) {
  await page.getByRole('button', { name: 'Administration', exact: true }).click()
  await page.getByRole('button', { name: 'Storage & recovery', exact: true }).click()
  await expect(page.getByTestId('storage-bytes')).toBeVisible()
}

test('storage health reflects actual retained synthetic payload and provides a non-destructive recovery guide', async ({
  page,
}) => {
  await signIn(page)
  const session = await (await page.request.get('/api/session')).json()
  const headers = { Origin: new URL(page.url()).origin, 'X-CSRF-Token': session.csrfToken }
  const { site } = await (
    await page.request.post('/api/sites', {
      headers,
      data: { name: `Storage test ${randomUUID()}`, region: 'Synthetic test only' },
    })
  ).json()
  const { source } = await (
    await page.request.post(`/api/sites/${site.id}/sources`, {
      headers,
      data: { name: 'Stored synthetic frame', kind: 'browser_camera' },
    })
  ).json()
  const { capture } = await (
    await page.request.post(`/api/sites/${site.id}/sources/${source.id}/captures`, {
      headers,
      data: { authorized: true },
    })
  ).json()
  const frame = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const upload = await page.request.post(`/api/captures/${capture.id}/frames`, {
    headers: {
      ...headers,
      'Content-Type': 'image/png',
      'X-Frame-Sequence': '1',
      'X-Client-Captured-At': new Date().toISOString(),
    },
    data: frame,
  })
  expect(upload.status()).toBe(201)
  await page.request.post(`/api/captures/${capture.id}/stop`, { headers, data: {} })
  await page.reload()
  await page.getByLabel('Active site').selectOption(site.id)
  await openStorage(page)
  const { storage } = await (await page.request.get('/api/storage')).json()
  await expect(page.getByTestId('storage-frames')).toHaveText(
    String(storage.workspace.storedFrames),
  )
  await expect(page.getByTestId('storage-captures')).toHaveText(
    `${storage.workspace.retainedCaptures} / ${storage.limits.retainedCaptures}`,
  )
  expect(storage.workspace.storedBytes).toBeGreaterThanOrEqual(frame.length)
  await expect(page.getByRole('meter')).toHaveAttribute(
    'value',
    String(storage.workspace.storedBytes + storage.workspace.reservedBytes),
  )
  await expect(page.getByText('npm run backup -- --help', { exact: true })).toBeVisible()
  await expect(
    page.getByText(/This interface does not track whether you have made a recent backup/),
  ).toBeVisible()
  await page.screenshot({ path: 'test-results/storage-health-synthetic.png', fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.getByRole('button', { name: 'Review retained captures' }).click()
  await expect(page.getByRole('heading', { name: 'Sampled captures', exact: true })).toBeVisible()
})

test('storage outage removes stale values instead of displaying fake healthy metrics', async ({
  page,
}) => {
  await signIn(page)
  await openStorage(page)
  await page.route('**/api/storage', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'UNAVAILABLE', message: 'Storage service temporarily unavailable.' },
      }),
    }),
  )
  await page.getByRole('button', { name: 'Refresh storage', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('temporarily unavailable')
  await expect(page.getByTestId('storage-bytes')).not.toBeVisible()
  await expect(page.getByText('No reported storage pressure', { exact: true })).not.toBeVisible()
  await page.unroute('**/api/storage')
  await page.getByRole('button', { name: 'Refresh storage', exact: true }).click()
  await expect(page.getByTestId('storage-bytes')).toBeVisible()
  await expect(page.getByRole('alert')).not.toBeVisible()
})
