import { test, expect } from '@playwright/test'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

test('development assets never expose private server or local-storage files', async ({ page }) => {
  // Synthetic markers only. Never read the user's database, media, or private notes.
  const directories = [
    join(resolve('server'), `.api-test-private-${randomUUID()}`),
    join(process.env.SURAKSHA_TEST_RUN, 'private-marker'),
  ]
  const marker = `SYNTHETIC_PRIVATE_BOUNDARY_${randomUUID()}`
  try {
    for (const directory of directories) {
      await mkdir(directory)
      await writeFile(join(directory, 'marker.txt'), marker)
    }
    await page.goto('/')
    for (const directory of directories) {
      const path =
        '/' + relative(process.cwd(), join(directory, 'marker.txt')).replaceAll('\\', '/')
      const paths = [
        path,
        path.toUpperCase(),
        `${path}?raw`,
        `${path}?import`,
        '/@fs/' + join(directory, 'marker.txt').replaceAll('\\', '/'),
      ]
      for (const candidate of paths) {
        const response = await page.request.get(candidate)
        expect(await response.text()).not.toContain(marker)
        // Import requests may return a module wrapper or SPA fallback without file bytes.
        // Ordinary/direct-filesystem requests must be denied explicitly.
        if (process.env.SURAKSHA_TEST_PREVIEW !== '1' && !candidate.includes('?'))
          expect(response.status()).toBe(403)
      }
    }
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  } finally {
    for (const directory of directories) await rm(directory, { recursive: true, force: true })
  }
})
