import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { publishLocalReport } from '../../scripts/lib/local-feed-client.mjs'

async function prepare(page) {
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
      data: { name: `Command test ${randomUUID()}`, region: 'Authorized synthetic control room' },
    })
  ).json()
  await page.reload()
  await page.getByLabel('Active site').selectOption(site.id)
  await expect(page.getByRole('heading', { name: 'Operational command.' })).toBeVisible()
  await expect(page.getByTestId('new-report-count')).toHaveText('0')
  await page.getByRole('button', { name: /Find a workspace surface/ }).click()
  const palette = page.getByRole('dialog', { name: 'Workspace navigation', exact: true })
  await expect(palette).toBeVisible()
  await palette.getByLabel('Search workspace surfaces').fill('system')
  await palette.getByRole('button', { name: 'System', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'System visibility', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Command', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Operational command.', exact: true }),
  ).toBeVisible()
  return { site, headers }
}
async function issue(page, site) {
  await page.getByRole('button', { name: 'Integrations', exact: true }).click()
  await page.getByRole('button', { name: 'Register event feed', exact: true }).click()
  await page.getByLabel('Feed name').fill('Synthetic traffic adapter')
  await page.getByLabel('Existing system').selectOption('traffic')
  await page
    .getByLabel('Authorized operational purpose')
    .fill('Authorized synthetic queue reports for isolated operator review.')
  await page.getByRole('checkbox', { name: /I am authorized to enable/ }).check()
  await page.getByRole('button', { name: 'Issue feed credential', exact: true }).click()
  await expect(page.getByText('ADAPTER CONNECTION KIT', { exact: true })).toBeVisible()
  const tokenInput = page.getByLabel('One-time feed credential')
  await expect(tokenInput).toHaveAttribute('type', 'password')
  const token = await tokenInput.inputValue()
  await page.getByRole('checkbox', { name: /I have stored the credential securely/ }).check()
  await page.getByRole('button', { name: 'Finish credential setup', exact: true }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  const { integrations } = await (
    await page.request.get(`/api/sites/${site.id}/integrations`)
  ).json()
  expect(integrations).toHaveLength(1)
  expect(JSON.stringify(integrations)).not.toContain(token)
  return { token, integrationId: integrations[0].id, port: 3101 }
}

test('cinematic command shows real external reports, persists human review, and revokes intake', async ({
  page,
}) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const { site } = await prepare(page)
  await expect(page.getByText('VISIBILITY NOT ESTABLISHED', { exact: true })).toBeVisible()
  await expect(page.getByText('No reports awaiting review', { exact: true })).toBeVisible()
  const feed = await issue(page, site)
  const report = {
    externalId: `synthetic-${randomUUID()}`,
    type: 'traffic_queue',
    occurredAt: '2026-10-02T00:00:00.000Z',
    summary: 'Synthetic queue description for controlled adapter evaluation.',
    location: 'Synthetic test zone',
  }
  const accepted = await publishLocalReport({ ...feed, report })
  expect(accepted.duplicate).toBe(false)
  expect((await publishLocalReport({ ...feed, report })).duplicate).toBe(true)
  await page.getByRole('button', { name: 'Command', exact: true }).click()
  await expect(page.getByTestId('new-report-count')).toHaveText('1')
  await expect(page.getByText('EXTERNAL REPORT / UNVERIFIED', { exact: true })).toBeVisible()
  await expect(page.getByText('Reported event time', { exact: true })).toBeVisible()
  await expect(page.getByText(/upstream clock, unverified/)).toBeVisible()
  await page
    .getByLabel('Review note')
    .fill('Reviewed the synthetic upstream description; no external action dispatched.')
  await page.getByRole('button', { name: 'Acknowledge report', exact: true }).click()
  await expect(page.getByTestId('new-report-count')).toHaveText('0')
  await page.getByRole('button', { name: 'Acknowledged', exact: true }).click()
  await expect(page.locator('.review-state-text')).toHaveText('Acknowledged')
  await page.reload()
  await page.getByRole('button', { name: 'Acknowledged', exact: true }).click()
  await expect(page.getByLabel('Review note')).toHaveValue(/Reviewed the synthetic upstream/)
  await expect(page.getByText('EXTERNAL REPORT / UNVERIFIED', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'test-results/operator-command-synthetic.png', fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.screenshot({
    path: 'test-results/operator-command-mobile-synthetic.png',
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Dismiss report', exact: true }).click()
  await page.getByRole('button', { name: 'Dismissed', exact: true }).click()
  await expect(page.locator('.review-state-text')).toHaveText('Dismissed')
  await page.getByRole('button', { name: 'Integrations', exact: true }).click()
  await page.getByRole('button', { name: 'Revoke credential', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm revocation', exact: true }).click()
  await expect(page.getByText('CREDENTIAL REVOKED', { exact: true })).toBeVisible()
  await expect(page.getByLabel('One-time feed credential')).not.toBeVisible()
  await expect(
    publishLocalReport({ ...feed, report: { ...report, externalId: 'after-revocation' } }),
  ).rejects.toThrow()
  expect(errors).toEqual([])
})

test('a changed saved review preserves the local draft but requires loading the latest record', async ({
  page,
}) => {
  const { site, headers } = await prepare(page)
  const feed = await issue(page, site)
  const { report } = await publishLocalReport({
    ...feed,
    report: {
      externalId: 'concurrent-test',
      type: 'equipment_alarm',
      occurredAt: '2026-10-02T00:00:00.000Z',
      summary: 'Synthetic equipment event for concurrent review testing.',
    },
  })
  await page.getByRole('button', { name: 'Command', exact: true }).click()
  await page.getByRole('button', { name: 'All', exact: true }).click()
  await page.getByLabel('Review note').fill('Uncommitted local draft')
  const changed = await page.request.post(`/api/reports/${report.id}/review`, {
    headers,
    data: { state: 'acknowledged', note: 'Another client reviewed this record.' },
  })
  expect(changed.status()).toBe(200)
  await page.getByRole('button', { name: 'Refresh command', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Load latest review', exact: true })).toBeVisible()
  await expect(page.getByLabel('Review note')).toHaveValue('Uncommitted local draft')
  await expect(page.getByRole('button', { name: 'Dismiss report', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Load latest review', exact: true }).click()
  await expect(page.getByLabel('Review note')).toHaveValue('Another client reviewed this record.')
  await page.getByRole('button', { name: 'Dismiss report', exact: true }).click()
  await expect(page.locator('.review-state-text')).toHaveText('Dismissed')
})

test('command intake failure hides unverified previous values and never substitutes demo reports', async ({
  page,
}) => {
  await prepare(page)
  await page.route('**/api/sites/*/reports', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'UNAVAILABLE', message: 'Operational intake unavailable.' },
      }),
    }),
  )
  await page.getByRole('button', { name: 'Refresh command', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Operational intake unavailable')
  await expect(page.getByTestId('new-report-count')).not.toBeVisible()
  await expect(page.getByText(/SIT-2041|CAM-041|Northstar|Threat detected/)).toHaveCount(0)
  await page.unroute('**/api/sites/*/reports')
  await page.getByRole('button', { name: 'Refresh command', exact: true }).click()
  await expect(page.getByTestId('new-report-count')).toHaveText('0')
})

test('saved sample in command is labelled a derivative, not a live surveillance feed', async ({
  page,
}) => {
  const { site, headers } = await prepare(page)
  const { source } = await (
    await page.request.post(`/api/sites/${site.id}/sources`, {
      headers,
      data: { name: 'Synthetic saved source', kind: 'browser_camera' },
    })
  ).json()
  const { capture } = await (
    await page.request.post(`/api/sites/${site.id}/sources/${source.id}/captures`, {
      headers,
      data: { authorized: true },
    })
  ).json()
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  expect(
    (
      await page.request.post(`/api/captures/${capture.id}/frames`, {
        headers: {
          ...headers,
          'Content-Type': 'image/png',
          'X-Frame-Sequence': '1',
          'X-Client-Captured-At': new Date().toISOString(),
        },
        data: bytes,
      })
    ).status(),
  ).toBe(201)
  await page.request.post(`/api/captures/${capture.id}/stop`, { headers, data: {} })
  await page.getByRole('button', { name: 'Refresh command', exact: true }).click()
  await expect(page.getByRole('img', { name: 'Saved sampled frame 1', exact: true })).toBeVisible()
  await expect(page.getByText('SAVED DERIVATIVE / NOT LIVE', { exact: true })).toBeVisible()
  await expect(page.getByText('VISIBILITY NOT ESTABLISHED', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Open saved capture review', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sampled captures', exact: true })).toBeVisible()
})
