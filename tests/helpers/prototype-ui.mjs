/* global document, window */
import { expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { prototypePatterns } from '../../scripts/lib/prototype-patterns.mjs'

export async function sampledPattern(call, site, kind = 'zone_change') {
  const sourceResponse = await call(`/api/sites/${site.id}/sources`, {
    name: `Synthetic ${kind} ${randomUUID()}`,
    kind: 'browser_camera',
  })
  expect(sourceResponse.status).toBe(201)
  const source = sourceResponse.body.source
  const response = await call(`/api/sites/${site.id}/sources/${source.id}/captures`, {
    authorized: true,
  })
  expect(response.status).toBe(201)
  const capture = response.body.capture
  const patterns = prototypePatterns(kind)
  for (let index = 0; index < patterns.length; index++) {
    if (index) await pause(850)
    const uploaded = await call(`/api/captures/${capture.id}/frames`, undefined, patterns[index], {
      'X-Frame-Sequence': String(index + 1),
      'X-Client-Captured-At': new Date().toISOString(),
    })
    expect(uploaded.status).toBe(201)
  }
  expect((await call(`/api/captures/${capture.id}/stop`, {})).status).toBe(200)
  return capture
}

export async function exercisePrototypeUi(
  page,
  call,
  { screenshot, captureScreenshot, onIncident } = {},
) {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const siteResponse = await call('/api/sites', {
    name: `Prototype UI ${randomUUID()}`,
    region: 'Generated PNG patterns only',
  })
  expect(siteResponse.status).toBe(201)
  const site = siteResponse.body.site
  const capture = await sampledPattern(call, site)
  await page.reload()
  await page.getByLabel('Active site').selectOption(site.id)
  await page
    .getByRole('navigation', { name: 'Primary navigation' })
    .getByRole('button', { name: 'Analysis lab', exact: true })
    .click()
  await page.getByRole('button', { name: 'Analyze saved capture', exact: true }).click()
  await page.getByLabel('Saved capture').selectOption(capture.id)
  // This helper validates the bounded visual-change control path. Semantic
  // evaluation is exercised by the dedicated model/sequence gates.
  await page.getByLabel('Analysis mode').selectOption('visual_change')
  await page.getByLabel('Analysis name').fill('Synthetic end-to-end zone review')
  await page
    .getByLabel('Authorized analysis purpose')
    .fill('Explicit bounded evaluation of generated patterns only.')
  await page.getByRole('checkbox', { name: /I authorize local analysis/ }).check()
  await page.getByRole('button', { name: 'Authorize and analyze', exact: true }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Configured-zone visual-change lead', exact: true }),
  ).toBeVisible({ timeout: 20000 })
  await expect(page.locator('.analysis-facts')).toContainText(
    '7 comparisons · 1 derived review leads',
  )
  await page.getByLabel('Human disposition').selectOption('investigating')
  await page
    .getByLabel('Human review note')
    .fill('Synthetic change inspected; human context still required.')
  await page.getByRole('button', { name: 'Save situation review', exact: true }).click()
  await expect(
    page.getByText('DERIVED / HUMAN STATE: INVESTIGATING', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Save situation review', exact: true }),
  ).toBeEnabled()
  await page.reload()
  await expect(page.getByLabel('Human review note')).toHaveValue(
    'Synthetic change inspected; human context still required.',
  )
  await page.getByRole('button', { name: 'Inspect frame 3', exact: true }).click()
  await expect(page.getByRole('img', { name: 'Saved sampled frame 3', exact: true })).toBeVisible()
  await page
    .getByRole('navigation', { name: 'Prototype workflow' })
    .getByRole('button', { name: 'Investigation timeline', exact: true })
    .click()
  await expect(page.locator('.analysis-table tbody tr')).toHaveCount(7)
  await page.getByRole('button', { name: 'To frame 4', exact: true }).click()
  await expect(page.getByRole('img', { name: 'Saved sampled frame 4', exact: true })).toBeVisible()
  await page
    .getByRole('navigation', { name: 'Prototype workflow' })
    .getByRole('button', { name: 'Evidence references', exact: true })
    .click()
  await expect(page.locator('.analysis-hash')).toContainText('SHA-256')
  await page.getByRole('button', { name: 'View provenance bundle', exact: true }).click()
  const bundle = JSON.parse(await page.getByLabel('Prototype provenance JSON').inputValue())
  expect(bundle.run.situations[0].state).toBe('investigating')
  expect(bundle.run.frames).toHaveLength(8)
  expect(
    bundle.run.result.episodes[0].supportingFrameIds.every((id) =>
      bundle.run.frames.some((frame) => frame.id === id),
    ),
  ).toBe(true)
  if (captureScreenshot) await captureScreenshot()
  await page.getByRole('button', { name: 'Close bundle', exact: true }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await page
    .getByRole('navigation', { name: 'Primary navigation' })
    .getByRole('button', { name: 'Command', exact: true })
    .click()
  await expect(page.getByRole('heading', { name: 'Incident queue', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Open full incident review', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Incident review', exact: true })).toBeVisible()
  await expect(page.locator('.incident-summary')).toContainText(bundle.run.situations[0].id)
  await expect(page.locator('.incident-comparisons tbody tr')).toHaveCount(6)
  await page.getByRole('button', { name: 'Inspect comparison to frame 4', exact: true }).click()
  await expect(page.getByRole('img', { name: 'Saved sampled frame 4', exact: true })).toBeVisible()
  await expect(page.getByLabel('Incident review note')).toHaveValue(
    'Synthetic change inspected; human context still required.',
  )
  if (onIncident) await onIncident(bundle.run.situations[0])
  await page
    .getByRole('navigation', { name: 'Primary navigation' })
    .getByRole('button', { name: 'Evidence', exact: true })
    .click()
  await expect(page.locator('.analysis-hash')).toContainText('SHA-256')
  if (screenshot)
    await page.screenshot({ path: screenshot, fullPage: true, animations: 'disabled' })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  expect((await call(`/api/captures/${capture.id}/delete`, {})).status).toBe(200)
  await expect(page.getByRole('img', { name: /Saved sampled frame/ })).toHaveCount(0, {
    timeout: 10000,
  })
  await expect(
    page.getByText('The referenced sample is no longer retained. No replacement image is shown.', {
      exact: true,
    }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Delete run', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm delete analysis', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'No analyses have been run', exact: true }),
  ).toBeVisible()
  expect(errors).toEqual([])
  return { site, runId: bundle.run.id }
}
