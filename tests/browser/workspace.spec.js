import { test, expect } from '@playwright/test'

async function signIn(page) {
  await page.goto('/')
  await page.getByLabel('Email address').fill('browser@example.test')
  await page.getByLabel('Password', { exact: true }).fill(process.env.SURAKSHA_TEST_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your operational footprint' })).toBeVisible()
}

test('registration persists, rejects duplicate, records audit and revokes session', async ({
  page,
}) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await signIn(page)
  await page.getByLabel('Search sites').fill('no-such-registry-record')
  await expect(page.getByRole('heading', { name: 'No matching sites' })).toBeVisible()
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await page.getByRole('button', { name: 'Register site', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(page.getByLabel('Site name')).toBeFocused()
  await page.getByLabel('Site name').fill('Pune integration site')
  await page.getByLabel('City / region').fill('Pune, Maharashtra')
  await dialog.getByRole('button', { name: 'Register site', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByRole('status')).toContainText('saved locally')
  await page.reload()
  await expect(page.getByRole('button', { name: 'Open Pune integration site' })).toBeVisible()
  await expect(page.getByLabel('Active site')).toHaveValue(/.+/)
  await page.screenshot({ path: 'test-results/site-registry-desktop.png', fullPage: true })
  await page.getByRole('button', { name: 'Register site', exact: true }).click()
  await page.getByLabel('Site name').fill('  PUNE integration site  ')
  await page.getByLabel('City / region').fill('Pune, Maharashtra')
  await dialog.getByRole('button', { name: 'Register site', exact: true }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(page.getByRole('button', { name: 'Register site', exact: true })).toBeFocused()
  await page.getByRole('button', { name: 'Administration', exact: true }).click()
  await page.getByRole('button', { name: 'Audit history', exact: true }).click()
  await expect(
    page
      .getByText('site registered', { exact: true })
      .or(page.getByText('site created', { exact: true }))
      .first(),
  ).toBeVisible()
  await expect(page.locator('.audit-list')).toContainText('Pune integration site')
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export visible events' }).click()
  expect((await downloadPromise).suggestedFilename()).toBe('suraksha-workspace-audit.json')
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Welcome to your workspace' })).toBeVisible()
  const response = await page.request.get('/api/workspace')
  expect(response.status()).toBe(401)
  expect(errors).toEqual([])
})

test('site operations never inherit sample telemetry; navigation works at mobile size', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await signIn(page)
  await page.getByRole('button', { name: 'Register site', exact: true }).click()
  await page.getByLabel('Site name').fill('Mobile visibility site')
  await page.getByLabel('City / region').fill('Mumbai, Maharashtra')
  await page.getByRole('dialog').getByRole('button', { name: 'Register site', exact: true }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await page.getByRole('button', { name: 'Command', exact: true }).click()
  await expect(page.getByText('VISIBILITY NOT ESTABLISHED', { exact: true })).toBeVisible()
  for (const section of ['Cameras', 'Analysis lab', 'Situations', 'Investigate', 'Evidence']) {
    await page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('button', { name: section, exact: true })
      .click()
    if (section === 'Cameras')
      await expect(
        page.getByRole('heading', { name: 'No camera preview is running' }),
      ).toBeVisible()
    else
      await expect(
        page.getByRole('heading', {
          name: section === 'Situations' ? 'No derived review leads' : 'No analyses have been run',
          exact: true,
        }),
      ).toBeVisible()
    await expect(page.getByText(/SIT-2041|CAM-041|47 \/ 48|Northstar/)).toHaveCount(0)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  }
  await page.getByRole('button', { name: 'Site registry', exact: true }).first().click()
  await page.getByLabel('Search sites').fill('does-not-exist')
  await expect(page.getByRole('heading', { name: 'No matching sites' })).toBeVisible()
  await page.getByRole('button', { name: 'Register site', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.screenshot({ path: 'test-results/mobile-registry.png', fullPage: true })
})

test('API outage is visible and never replaced by demo data', async ({ page }) => {
  await page.route('**/api/session', (route) => route.abort())
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('unavailable')
  await expect(page.getByRole('button', { name: 'Retry connection' })).toBeVisible()
  await expect(page.getByText(/SIT-2041|Northstar/)).toHaveCount(0)
  await page.unroute('**/api/session')
  await page.getByRole('button', { name: 'Retry connection' }).click()
  await expect(page.getByRole('heading', { name: 'Welcome to your workspace' })).toBeVisible()
  await page.screenshot({ path: 'test-results/access-desktop.png', fullPage: true })
})
