import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

test.skip(
  process.env.SURAKSHA_TEST_RTSP_FIXTURE !== '1',
  'Enable the isolated real-RTSP synthetic fixture and approved runtimes.',
)
async function prepare(page, count = 4) {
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
      data: { name: `Wall test ${randomUUID()}`, region: 'Synthetic loopback streams only' },
    })
  ).json()
  await page.reload()
  await page.getByLabel('Active site').selectOption(site.id)
  await page.getByRole('button', { name: 'Camera wall', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'No network cameras registered', exact: true }),
  ).toBeVisible()
  for (let i = 0; i < count; i++) {
    await page.getByRole('button', { name: 'Register network camera', exact: true }).click()
    await page.getByLabel('Network camera name').fill(`Synthetic network camera ${i + 1}`)
    await page.getByLabel('RTSP endpoint', { exact: true }).fill(urls[i])
    await page
      .getByLabel('Authorized viewing purpose')
      .fill('Authorized synthetic protocol and camera-wall evaluation.')
    await page.getByRole('checkbox', { name: /I have approved access/ }).check()
    await page.getByRole('button', { name: 'Save network camera', exact: true }).click()
    await expect(page.getByRole('dialog')).not.toBeVisible()
  }
  const { sources } = await (await page.request.get(`/api/sites/${site.id}/network-sources`)).json()
  return { site, sources }
}
async function start(page, index) {
  const tile = page.getByRole('region', {
    name: `Camera tile Synthetic network camera ${index + 1}`,
    exact: true,
  })
  await tile.getByRole('button', { name: 'Start camera', exact: true }).click()
  await page.getByRole('checkbox', { name: /I authorize live viewing/ }).check()
  await page.getByRole('button', { name: 'Authorize and start camera', exact: true }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect(
    tile.getByRole('img', {
      name: `Live decoded preview Synthetic network camera ${index + 1}`,
      exact: true,
    }),
  ).toBeVisible({ timeout: 15000 })
}

test('four-camera wall receives real synthetic RTSP frames and navigation stops the owned decoder pool', async ({
  page,
}) => {
  test.setTimeout(60000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const { site, sources } = await prepare(page)
  expect(
    (await (await page.request.get(`/api/sites/${site.id}/streams`)).json()).streams.every(
      (stream) => stream.phase === 'stopped',
    ),
  ).toBe(true)
  for (let i = 0; i < 4; i++) await start(page, i)
  await expect(
    page.getByRole('img', { name: /Live decoded preview Synthetic network camera/ }),
  ).toHaveCount(4)
  await page.getByRole('button', { name: 'Fullscreen wall', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Exit focused wall', exact: true })).toBeVisible()
  const wallLayout = await page.evaluate(() => ({
    viewport: { width: window.innerWidth, height: window.innerHeight },
    focused: document.querySelector('.wall-workspace')?.className,
    grid: (() => {
      const element = document.querySelector('.camera-wall-grid')
      const style = element ? getComputedStyle(element) : null
      const box = element?.getBoundingClientRect()
      return {
        box: box && { top: box.top, bottom: box.bottom, height: box.height },
        gridTemplateRows: style?.gridTemplateRows,
        flex: style?.flex,
        minHeight: style?.minHeight,
      }
    })(),
    tiles: [...document.querySelectorAll('.live-tile')].map((tile) => {
      const picture = tile.querySelector('.live-picture')
      const pictureStyle = picture ? getComputedStyle(picture) : null
      const box = picture?.getBoundingClientRect()
      return {
        tile: (() => {
          const tileBox = tile.getBoundingClientRect()
          return { top: tileBox.top, bottom: tileBox.bottom, height: tileBox.height }
        })(),
        picture: box && { top: box.top, bottom: box.bottom, height: box.height },
        pictureFlex: pictureStyle?.flex,
        pictureMinHeight: pictureStyle?.minHeight,
        pictureAspectRatio: pictureStyle?.aspectRatio,
      }
    }),
    images: [...document.querySelectorAll('.live-picture img')].map((image) => {
      const box = image.getBoundingClientRect()
      return { top: box.top, bottom: box.bottom, height: box.height }
    }),
    narrowHeight: window.matchMedia('(max-height: 600px)').matches,
  }))
  if (
    !wallLayout.images.every(
      ({ height, top, bottom }) => height > 30 && top >= 0 && bottom <= wallLayout.viewport.height,
    )
  )
    throw new Error(`Focused wall layout is outside the viewport: ${JSON.stringify(wallLayout)}`)
  await page.screenshot({
    path: 'test-results/live-camera-wall-synthetic-rtsp.png',
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Exit focused wall', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.getByRole('button', { name: 'Command', exact: true }).first().click()
  await expect
    .poll(async () =>
      (await (await page.request.get(`/api/sites/${site.id}/streams`)).json()).streams.every(
        (stream) => stream.phase === 'stopped',
      ),
    )
    .toBe(true)
  for (const source of sources)
    expect((await page.request.get(`/api/network-sources/${source.id}/frame`)).status()).toBe(503)
  expect(errors).toEqual([])
})

test('media delivery failures hide old pixels and hidden-tab handling stops the lease without resuming', async ({
  page,
}) => {
  const { site } = await prepare(page, 1)
  await start(page, 0)
  await page.route('**/api/network-sources/*/frame', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'FRAME_UNAVAILABLE', message: 'Test delivery interruption.' },
      }),
    }),
  )
  await expect(page.getByRole('img', { name: /Live decoded preview/ })).not.toBeVisible()
  await expect(
    page.getByText('No fresh authorized decoded frame is available.', { exact: true }),
  ).toBeVisible()
  await page.unroute('**/api/network-sources/*/frame')
  await expect(page.getByRole('img', { name: /Live decoded preview/ })).toBeVisible()
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect
    .poll(async () =>
      (await (await page.request.get(`/api/sites/${site.id}/streams`)).json()).streams.every(
        (stream) => stream.phase === 'stopped',
      ),
    )
    .toBe(true)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.getByRole('button', { name: 'Start camera', exact: true })).toBeEnabled()
  await expect(page.getByRole('img', { name: /Live decoded preview/ })).not.toBeVisible()
})
