import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { exercisePrototypeUi, sampledPattern } from '../helpers/prototype-ui.mjs'
import { DEMO_ZONE } from '../../scripts/lib/prototype-patterns.mjs'

test.skip(
  process.env.SURAKSHA_TEST_RTSP_FIXTURE !== '1' &&
    process.env.SURAKSHA_TEST_ANALYSIS_FIXTURE !== '1',
  'Enable the approved local analysis runtime.',
)
async function prepare(page) {
  await page.goto('/')
  await page.getByLabel('Email address').fill('browser@example.test')
  await page.getByLabel('Password', { exact: true }).fill(process.env.SURAKSHA_TEST_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your operational footprint' })).toBeVisible()
  const session = await (await page.request.get('/api/session')).json()
  return async (path, body, raw, frameHeaders = {}) => {
    const response = await page.request.fetch(path, {
      method: body !== undefined || raw ? 'POST' : 'GET',
      headers: {
        Origin: new URL(page.url()).origin,
        'X-CSRF-Token': session.csrfToken,
        ...(raw ? { 'Content-Type': 'image/png' } : {}),
        ...frameHeaders,
      },
      ...(raw ? { data: raw } : body !== undefined ? { data: body } : {}),
    })
    return {
      status: response.status(),
      body: response.status() === 204 ? null : await response.json(),
    }
  }
}

test('analysis → measured episode → supporting frames → persistent human review → provenance → deletion', async ({
  page,
}) => {
  test.setTimeout(90000)
  await exercisePrototypeUi(page, await prepare(page), {
    screenshot: 'test-results/prototype-evidence-synthetic.png',
  })
})

test('selected incident survives reload, preserves conflicting drafts, drops deleted media and exposes diagnostic failures', async ({
  page,
}) => {
  test.setTimeout(120000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const call = await prepare(page)
  const { site } = (
    await call('/api/sites', {
      name: `Incident workstation ${randomUUID()}`,
      region: 'Generated derivatives only',
    })
  ).body
  const runs = []
  for (const index of [1, 2]) {
    const capture = await sampledPattern(call, site)
    const admitted = await call(`/api/sites/${site.id}/analyses`, {
      captureId: capture.id,
      name: `Incident workstation lead ${index}`,
      purpose: 'Explicit synthetic evidence-workspace evaluation.',
      zone: DEMO_ZONE,
      authorized: true,
    })
    expect(admitted.status).toBe(202)
    await expect
      .poll(async () => (await call(`/api/analyses/${admitted.body.run.id}`)).body.run.state)
      .toBe('completed')
    runs.push((await call(`/api/analyses/${admitted.body.run.id}`)).body.run)
  }
  const first = runs[0],
    id = first.situations[0].id
  await page.reload()
  await page.getByLabel('Active site').selectOption(site.id)
  await page
    .getByRole('button', { name: /Incident workstation lead 1 zone_pixel_change_episode/ })
    .click()
  await page.getByRole('button', { name: 'Open full incident review', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`#incidents\\?incident=${id}$`))
  await expect(page.locator('.incident-summary')).toContainText(id)
  await page.reload()
  await expect(page.locator('.incident-summary')).toContainText(id)
  await page.getByRole('button', { name: 'Inspect comparison to frame 3', exact: true }).click()
  await expect(page.getByRole('img', { name: 'Saved sampled frame 3', exact: true })).toBeVisible()
  await page.getByLabel('Incident review note').fill('Uncommitted investigation draft')
  expect(
    (
      await call(`/api/situations/${id}/review`, {
        state: 'dismissed',
        note: 'Second operator changed the disposition.',
        expectedRevision: 0,
      })
    ).status,
  ).toBe(200)
  await page.getByRole('button', { name: 'Refresh incidents', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Load latest incident review', exact: true }),
  ).toBeVisible()
  await expect(page.getByLabel('Incident review note')).toHaveValue(
    'Uncommitted investigation draft',
  )
  await expect(
    page.getByRole('button', { name: 'Save incident review', exact: true }),
  ).toBeDisabled()
  await page.getByRole('button', { name: 'Load latest incident review', exact: true }).click()
  await page.getByLabel('Incident disposition').selectOption('investigating')
  await page
    .getByLabel('Incident review note')
    .fill('Supporting frames reviewed; physical context remains unknown.')
  await page.getByRole('button', { name: 'Save incident review', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Save incident review', exact: true }),
  ).toBeEnabled()
  expect((await call(`/api/incidents/${id}`)).body.incident.revision).toBe(2)
  await page.screenshot({ path: 'test-results/incident-workspace-synthetic.png', fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.screenshot({
    path: 'test-results/incident-workspace-mobile-synthetic.png',
    fullPage: true,
  })
  expect((await call(`/api/captures/${first.captureId}/delete`, {})).status).toBe(200)
  await expect(page.getByRole('img', { name: /Saved sampled frame/ })).toHaveCount(0)
  await expect(page.getByText(/supporting media is deleted/)).toBeVisible()
  await page
    .getByRole('button', { name: /Open complete analysis and suppressed comparisons/ })
    .click()
  await expect(page.locator('.analysis-facts')).toContainText(
    '7 comparisons · 1 derived review leads',
  )
  await expect(page.getByRole('heading', { name: first.name, exact: true })).toBeVisible()
  await page
    .getByRole('navigation', { name: 'Primary navigation' })
    .getByRole('button', { name: 'System', exact: true })
    .click()
  await expect(page.getByRole('heading', { name: 'System visibility', exact: true })).toBeVisible()
  await expect(page.getByText('not measured', { exact: true }).first()).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.screenshot({
    path: 'test-results/system-diagnostics-mobile-synthetic.png',
    fullPage: true,
  })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.screenshot({ path: 'test-results/system-diagnostics-synthetic.png', fullPage: true })
  await page.route('**/api/sites/*/health', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'UNAVAILABLE', message: 'Synthetic diagnostics outage.' },
      }),
    }),
  )
  await page.getByRole('button', { name: 'Refresh diagnostics', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Previous health values are hidden')
  await expect(page.locator('.system-status-grid')).toHaveCount(0)
  await page.unroute('**/api/sites/*/health')
  await page.getByRole('button', { name: 'Refresh diagnostics', exact: true }).click()
  await expect(page.locator('.system-status-grid')).toBeVisible()
  expect(errors).toEqual([])
})

test('static/exposure controls stay quiet; stale review preserves operator draft until explicit refresh', async ({
  page,
}) => {
  test.setTimeout(90000)
  const call = await prepare(page)
  const { site } = (
    await call('/api/sites', {
      name: `Prototype controls ${randomUUID()}`,
      region: 'Generated patterns only',
    })
  ).body
  let positive
  for (const kind of ['quiet', 'global_change', 'zone_change']) {
    const capture = await sampledPattern(call, site, kind)
    const admitted = await call(`/api/sites/${site.id}/analyses`, {
      captureId: capture.id,
      name: `Synthetic ${kind}`,
      purpose: 'Explicit synthetic prototype control evaluation.',
      zone: DEMO_ZONE,
      authorized: true,
    })
    expect(admitted.status).toBe(202)
    await expect
      .poll(async () => (await call(`/api/analyses/${admitted.body.run.id}`)).body.run.state)
      .toBe('completed')
    const run = (await call(`/api/analyses/${admitted.body.run.id}`)).body.run
    expect(run.episodeCount).toBe(kind === 'zone_change' ? 1 : 0)
    if (kind === 'zone_change') positive = run
  }
  await page.reload()
  await page.getByLabel('Active site').selectOption(site.id)
  await page
    .getByRole('navigation', { name: 'Primary navigation' })
    .getByRole('button', { name: 'Analysis lab', exact: true })
    .click()
  await page.getByRole('button', { name: /Synthetic quiet completed/ }).click()
  await expect(page.getByText(/No qualifying visual-change episode was derived/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save situation review' })).toHaveCount(0)
  await page.getByRole('button', { name: /Synthetic zone_change completed/ }).click()
  await page.getByLabel('Human review note').fill('Unsaved operator draft')
  expect(
    (
      await call(`/api/situations/${positive.situations[0].id}/review`, {
        state: 'dismissed',
        note: 'Saved by a second operator.',
        expectedRevision: 0,
      })
    ).status,
  ).toBe(200)
  await expect(
    page.getByRole('button', { name: 'Load latest situation review', exact: true }),
  ).toBeVisible()
  await expect(page.getByLabel('Human review note')).toHaveValue('Unsaved operator draft')
  await expect(
    page.getByRole('button', { name: 'Save situation review', exact: true }),
  ).toBeDisabled()
  await page.getByRole('button', { name: 'Load latest situation review', exact: true }).click()
  await expect(page.getByLabel('Human review note')).toHaveValue('Saved by a second operator.')
  await expect(
    page.getByRole('button', { name: 'Save situation review', exact: true }),
  ).toBeEnabled()
})
