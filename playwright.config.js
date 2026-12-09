import { defineConfig } from '@playwright/test'
import { randomBytes, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

const configuredBrowserPath = process.env.PLAYWRIGHT_BROWSERS_PATH
process.env.PLAYWRIGHT_BROWSERS_PATH =
  configuredBrowserPath === '0' ? '0' : resolve(configuredBrowserPath || '.local/browsers')
const configuredBrowserExecutable = process.env.SURAKSHA_TEST_BROWSER_EXECUTABLE
  ? resolve(process.env.SURAKSHA_TEST_BROWSER_EXECUTABLE)
  : null

// Isolated test database and ephemeral credentials. Never reuse a customer workspace.
process.env.SURAKSHA_TEST_RUN ||= resolve('.local', `browser-${randomUUID()}`)
process.env.SURAKSHA_TEST_PASSWORD ||= randomBytes(24).toString('base64url')

const builtAssets = process.env.SURAKSHA_TEST_PREVIEW === '1'
const webPort = builtAssets ? 4174 : 5174
const baseURL = `http://127.0.0.1:${webPort}`
process.env.SURAKSHA_TEST_ORIGIN = baseURL
process.env.SURAKSHA_DEV_API_PORT = '3101'

export default defineConfig({
  testDir: './tests/browser',
  workers: 1,
  fullyParallel: false,
  timeout: 30000,
  reporter: 'list',
  use: {
    baseURL,
    browserName: 'chromium',
    launchOptions: {
      ...(configuredBrowserExecutable ? { executablePath: configuredBrowserExecutable } : {}),
      // Synthetic browser device only: tests must never open an operator's physical camera.
      // Software rendering also keeps tests independent of workstation GPU/driver state.
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--disable-gpu',
      ],
    },
    screenshot: 'only-on-failure',
    trace: 'off',
  },
  globalTeardown: './tests/browser/cleanup.mjs',
  webServer: [
    {
      command: 'node tests/browser/start-api.mjs',
      url: 'http://127.0.0.1:3101/api/session',
      reuseExistingServer: false,
      timeout: 30000,
    },
    {
      command: `${builtAssets ? 'npm run preview' : 'npm run dev'} -- --port ${webPort}`,
      url: baseURL,
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
})
