import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

test.skip(
  process.env.SURAKSHA_TEST_RTSP_FIXTURE !== '1',
  'Enable the isolated real-RTSP synthetic fixture.',
)

test('authorized RTSP sampler saves decoder-timestamped PNGs and hands them to analysis', async ({
  page,
}) => {
  test.setTimeout(90000)
  const { urls } = JSON.parse(
    await readFile(join(process.env.SURAKSHA_TEST_RUN, 'rtsp-fixture.json'), 'utf8'),
  )
  await page.goto('/')
  await page.getByLabel('Email address').fill('browser@example.test')
  await page.getByLabel('Password', { exact: true }).fill(process.env.SURAKSHA_TEST_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your operational footprint' })).toBeVisible()
  const session = await (await page.request.get('/api/session')).json()
  const headers = { Origin: new URL(page.url()).origin, 'X-CSRF-Token': session.csrfToken }
  const { site } = await (
    await page.request.post('/api/sites', {
      headers,
      data: { name: `Network capture ${randomUUID()}`, region: 'Synthetic loopback only' },
    })
  ).json()
  await page.reload()
  await page.getByLabel('Active site').selectOption(site.id)
  await page.getByRole('button', { name: 'Camera wall', exact: true }).click()
  await page.getByRole('button', { name: 'Register network camera', exact: true }).click()
  await page.getByLabel('Network camera name').fill('Synthetic sample camera')
  await page.getByLabel('RTSP endpoint', { exact: true }).fill(urls[0])
  await page
    .getByLabel('Authorized viewing purpose')
    .fill('Authorized synthetic network capture evaluation.')
  await page.getByRole('checkbox', { name: /I have approved access/ }).check()
  await page.getByRole('button', { name: 'Save network camera', exact: true }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  const tile = page.getByRole('region', {
    name: 'Camera tile Synthetic sample camera',
    exact: true,
  })
  await tile.getByRole('button', { name: 'Start camera', exact: true }).click()
  await page.getByRole('checkbox', { name: /I authorize live viewing/ }).check()
  await page.getByRole('button', { name: 'Authorize and start camera', exact: true }).click()
  await expect(
    tile.getByRole('img', { name: 'Live decoded preview Synthetic sample camera', exact: true }),
  ).toBeVisible({ timeout: 20000 })
  await tile.getByRole('button', { name: 'Save network samples', exact: true }).click()
  await page
    .getByLabel('Network capture purpose')
    .fill('Authorized synthetic network PNG analysis evaluation.')
  await page.getByRole('checkbox', { name: /I separately authorize saving/ }).check()
  await page
    .getByRole('button', { name: 'Authorize and save network samples', exact: true })
    .click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect
    .poll(
      async () => {
        const { streams } = await (await page.request.get(`/api/sites/${site.id}/streams`)).json()
        return streams[0].capture?.frameCount || 0
      },
      { timeout: 30000 },
    )
    .toBeGreaterThanOrEqual(3)
  await tile.getByRole('button', { name: 'Stop saving samples', exact: true }).click()
  await expect
    .poll(async () => {
      const { streams } = await (await page.request.get(`/api/sites/${site.id}/streams`)).json()
      return streams[0].capture
    })
    .toBeNull()
  const captures = await (await page.request.get(`/api/sites/${site.id}/captures`)).json()
  expect(captures.captures[0].sourceKind).toBe('rtsp')
  expect(captures.captures[0].frameCount).toBeGreaterThanOrEqual(3)
  await page.getByRole('button', { name: 'Captures', exact: true }).click()
  await expect(page.getByText('Decoder receipt time', { exact: true })).toBeVisible()
  await expect(page.getByText(/sensor capture time unavailable/)).toBeVisible()
  await page.getByRole('button', { name: 'Analyze saved samples', exact: true }).click()
  await page.getByRole('button', { name: 'Analyze saved capture', exact: true }).click()
  await page.getByLabel('Analysis mode').selectOption('visual_change')
  await page.getByLabel('Analysis name').fill('Synthetic RTSP sample analysis')
  await page
    .getByLabel('Authorized analysis purpose')
    .fill('Authorized synthetic RTSP sample analysis.')
  await page.getByRole('checkbox', { name: /I authorize local analysis/ }).check()
  await page.getByRole('button', { name: 'Authorize and analyze', exact: true }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect(page.getByText(/160×90 grayscale comparisons/)).toBeVisible({ timeout: 30000 })
  await expect
    .poll(
      async () => {
        const { runs } = await (await page.request.get(`/api/sites/${site.id}/analyses`)).json()
        return runs[0].state
      },
      { timeout: 30000 },
    )
    .toBe('completed')
  await expect(page.locator('.analysis-table tbody tr')).toHaveCount(
    captures.captures[0].frameCount - 1,
  )
  await expect(page.locator('.analysis-hash')).toContainText('camera capture time unavailable')
  await page.screenshot({
    path: 'test-results/network-capture-analysis-synthetic.png',
    fullPage: true,
  })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
})
