/* global window, location, document */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, expect } from '@playwright/test'
import { bootstrap, openDatabase, SCHEMA_VERSION } from '../server/database.mjs'
import { acquireInstallationLock } from '../server/installation-lock.mjs'
import { createRtspFixture, rtspToolsAvailable } from './helpers/rtsp-fixture.mjs'
import { DEFAULT_TEST_FFMPEG } from './helpers/rtsp-fixture.mjs'
import { exercisePrototypeUi } from './helpers/prototype-ui.mjs'
import { verifyRelease } from '../scripts/lib/release-verification.mjs'

const require = createRequire(import.meta.url)
const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const supported = process.platform === 'win32'
const executable = supported ? require('electron') : null
const portableRoot = join(root, 'release', 'Suraksha-win32-x64')
const portableExe = join(portableRoot, 'Suraksha.exe')
const skip = supported ? false : 'Real Windows Electron tests require Windows Node 24.'
const liveAvailable = await rtspToolsAvailable()

async function isolated(t, { existing = false, busy = false, empty = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'suraksha-desktop-test-'))
  await writeFile(join(directory, '.desktop-test-root'), 'SURAKSHA isolated desktop tests\n')
  if (existing || busy || empty) await mkdir(join(directory, 'userData'))
  const password = randomBytes(24).toString('base64url')
  const fixture = { directory, password, email: 'desktop-fixture@example.test', cleanupTasks: [] }
  if (existing || busy || empty) {
    const installation = join(directory, 'owned-installation')
    await mkdir(installation)
    fixture.databasePath = join(installation, 'suraksha.sqlite')
    if (busy) await writeFile(fixture.databasePath, 'BUSY: not opened as SQLite')
    else {
      const database = openDatabase(fixture.databasePath)
      if (!empty) {
        await bootstrap(database, {
          organization: 'Desktop fixture organization',
          name: 'Fixture administrator',
          email: fixture.email,
          password,
        })
        fixture.passwordHash = database
          .prepare('SELECT password_hash FROM users')
          .get().password_hash
      }
      database.close()
    }
    await writeFile(
      join(directory, 'userData', 'desktop-settings.json'),
      JSON.stringify({ installationPath: fixture.databasePath }),
    )
  }
  fixture.env = {
    ...process.env,
    SURAKSHA_DESKTOP_TEST_ROOT: directory,
    SURAKSHA_DESKTOP_TEST_DISABLE_GPU:
      process.env.SURAKSHA_DESKTOP_TEST_DISABLE_GPU === '1' ? '1' : '0',
  }
  delete fixture.env.ELECTRON_RUN_AS_NODE
  // Never inherit a real application path, API port, TLS mode or camera credentials.
  delete fixture.env.SURAKSHA_DATABASE_PATH
  delete fixture.env.SURAKSHA_ALLOWED_ORIGINS
  delete fixture.env.SURAKSHA_FFMPEG_PATH
  delete fixture.env.SURAKSHA_TLS
  t.after(async () => {
    for (const cleanup of fixture.cleanupTasks.reverse()) await cleanup()
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  return fixture
}
async function launch(t, fixture, { packaged = false, firstLaunch = false } = {}) {
  const application = await _electron.launch({
    executablePath: packaged ? portableExe : executable,
    args: packaged ? [] : [firstLaunch ? join(root, 'tests', 'desktop-harness.cjs') : root],
    env: fixture.env,
    timeout: 45_000,
  })
  let closed = false
  fixture.cleanupTasks.push(async () => {
    if (!closed) await application.close()
  })
  const page = await application.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await expect
    .poll(
      async () => {
        try {
          return JSON.parse(await readFile(join(fixture.directory, 'desktop-status.json'), 'utf8'))
            .state
        } catch (error) {
          if (error.code === 'ENOENT') return 'starting'
          throw error
        }
      },
      { timeout: 20_000 },
    )
    .toBe('ready')
  const status = JSON.parse(await readFile(join(fixture.directory, 'desktop-status.json'), 'utf8'))
  fixture.databasePath = JSON.parse(
    await readFile(join(fixture.directory, 'userData', 'desktop-settings.json'), 'utf8'),
  ).installationPath
  return {
    application,
    page,
    status,
    async close() {
      await application.close()
      closed = true
    },
  }
}
async function signIn(page, fixture) {
  await page.getByLabel('Email address', { exact: true }).fill(fixture.email)
  await page.getByLabel('Password', { exact: true }).fill(fixture.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Site registry', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Site registry', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your operational footprint' })).toBeVisible()
}
async function assertStopped(fixture, status) {
  await assert.rejects(readFile(join(fixture.databasePath, '..', '.suraksha-installation.lock')), {
    code: 'ENOENT',
  })
  for (const port of [status.frontendPort, status.backendPort])
    await assert.rejects(fetch(`http://127.0.0.1:${port}/api/session`))
  assert.equal(
    JSON.parse(await readFile(join(fixture.directory, 'desktop-status.json'), 'utf8')).state,
    'closed',
  )
}

test(
  'real Electron NEW installation: native confirmations, masked admin setup, login, site persistence, native exit',
  { skip, timeout: 90_000 },
  async (t) => {
    const fixture = await isolated(t)
    const launched = await launch(t, fixture, { firstLaunch: true })
    const { page, application, status } = launched
    assert.equal(
      JSON.parse(await readFile(join(fixture.directory, 'native-confirmations.json'), 'utf8'))
        .confirmations,
      2,
    )
    assert.ok(fixture.databasePath.startsWith(join(fixture.directory, 'userData', 'installations')))
    await expect(page.getByRole('form', { name: 'Create local administrator' })).toBeVisible()
    assert.deepEqual(await page.evaluate(() => Object.keys(window.surakshaDesktop).sort()), [
      'desktopInfo',
      'exportIncidentProvenance',
      'setupNewInstallation',
    ])
    assert.equal(
      (
        await page.evaluate(() =>
          window.surakshaDesktop.exportIncidentProvenance({
            incidentId: '00000000-0000-0000-0000-000000000000',
            expectedRevision: 0,
            csrfToken: 'not-authenticated',
          }),
        )
      ).ok,
      false,
    )
    assert.equal(
      (await page.evaluate(() => window.surakshaDesktop.desktopInfo())).setupRequired,
      true,
    )
    await page.getByLabel('Organization name').fill('Isolated desktop organization')
    await page.getByLabel('Administrator name').fill('Fixture administrator')
    await page.getByLabel('Administrator email').fill(fixture.email)
    await page.getByLabel('Create password').fill(fixture.password)
    await page.getByLabel('Confirm password').fill(`${fixture.password}x`)
    assert.equal(await page.getByLabel('Create password').getAttribute('type'), 'password')
    assert.equal(await page.getByLabel('Confirm password').getAttribute('type'), 'password')
    await page.getByRole('button', { name: 'Create local administrator', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Passwords must match')
    await page.getByLabel('Confirm password').fill(fixture.password)
    await page.getByRole('button', { name: 'Create local administrator', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Welcome to your workspace' })).toBeVisible()
    await signIn(page, fixture)
    await page.getByRole('button', { name: 'Register site', exact: true }).click()
    await page.getByLabel('Site name').fill('Desktop persistence fixture')
    await page.getByLabel('City / region').fill('Isolated region')
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Register site', exact: true })
      .click()
    await expect(page.getByRole('dialog')).not.toBeVisible()
    await page.reload()
    await expect(
      page.getByRole('button', { name: 'Open Desktop persistence fixture' }),
    ).toBeVisible()
    assert.equal(
      (await page.evaluate(() => window.surakshaDesktop.setupNewInstallation({}))).code,
      'SETUP_UNAVAILABLE',
    )
    await application.evaluate(({ Menu }) => {
      const view = Menu.getApplicationMenu().items.find((item) => item.label === 'View')
      view.submenu.items.find((item) => item.label === 'Toggle fullscreen').click()
    })
    await expect
      .poll(() =>
        application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].isFullScreen(),
        ),
      )
      .toBe(true)
    await launched.close()
    await assertStopped(fixture, status)
    const reopened = await launch(t, fixture)
    await expect(
      reopened.page.getByRole('heading', { name: 'Welcome to your workspace' }),
    ).toBeVisible()
    // Session cookie/token did not persist into this new Electron process.
    await expect(
      reopened.page.getByRole('form', { name: 'Create local administrator' }),
    ).toHaveCount(0)
    await signIn(reopened.page, fixture)
    await expect(
      reopened.page.getByRole('button', { name: 'Open Desktop persistence fixture' }),
    ).toBeVisible()
    await reopened.application.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()
        .items.find((item) => item.label === 'Installation')
        .submenu.items.find((item) => item.label === 'Exit SURAKSHA')
        .click()
    })
    await reopened.application.waitForEvent('close')
    await reopened.close()
    await assertStopped(fixture, reopened.status)
  },
)

test(
  'real Electron existing account is preserved; sandbox, navigation, private assets and narrow IPC are enforced',
  { skip, timeout: 90_000 },
  async (t) => {
    const fixture = await isolated(t, { existing: true })
    const launched = await launch(t, fixture)
    const { page, application, status } = launched
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(error))
    await expect(page.getByRole('heading', { name: 'Welcome to your workspace' })).toBeVisible()
    await expect(page.getByRole('form', { name: 'Create local administrator' })).toHaveCount(0)
    const info = await page.evaluate(() => window.surakshaDesktop.desktopInfo())
    assert.equal(info.setupRequired, false)
    assert.equal(info.decoderConfigured, false)
    assert.equal(info.runtime.electron, '44.5.1')
    assert.equal(info.platform, 'win32')
    const second = spawn(executable, [root], { env: fixture.env, stdio: 'ignore' })
    fixture.cleanupTasks.push(async () => {
      if (second.exitCode === null) {
        second.kill()
        await new Promise((resolve) => second.once('exit', resolve))
      }
    })
    const secondCode = await new Promise((resolve, reject) => {
      second.once('error', reject)
      second.once('exit', resolve)
    })
    assert.equal(secondCode, 0)
    assert.equal(
      JSON.parse(await readFile(join(fixture.directory, 'desktop-status.json'), 'utf8'))
        .backendPort,
      status.backendPort,
    )
    assert.deepEqual(
      await page.evaluate(() => [
        typeof window.require,
        typeof window.process,
        typeof window.surakshaDesktop.invoke,
      ]),
      ['undefined', 'undefined', 'undefined'],
    )
    const preferences = await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(),
    )
    assert.deepEqual(
      [
        preferences.sandbox,
        preferences.contextIsolation,
        preferences.nodeIntegration,
        preferences.webSecurity,
        Boolean(preferences.devTools),
        preferences.webviewTag,
      ],
      [true, true, false, true, false, false],
    )
    const origin = new URL(page.url()).origin
    const initial = page.url()
    await page.evaluate(() => {
      window.open('https://example.invalid/')
      location.href = 'file:///C:/private'
    })
    await page.waitForTimeout(200)
    assert.equal(page.url(), initial)
    assert.equal(
      await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
      1,
    )
    assert.equal(
      await page.evaluate(() =>
        fetch('https://example.invalid/')
          .then(() => false)
          .catch(() => true),
      ),
      true,
    )
    assert.equal(
      await page.evaluate(() =>
        navigator.permissions.query({ name: 'geolocation' }).then((permission) => permission.state),
      ),
      'denied',
    )
    for (const path of [
      '/server/data/suraksha.sqlite',
      '/desktop/main.cjs',
      '/.local/private',
      '/src/App.jsx',
      '/package.json',
    ])
      assert.equal((await fetch(`${origin}${path}`)).status, 404)
    const denied = await application.evaluate(async ({ BrowserWindow, ipcMain }) => {
      const owner = BrowserWindow.getAllWindows()[0]
      const frame = owner.webContents.mainFrame
      // Main-process test instrumentation invokes the real registered handlers with a forged non-main frame.
      const event = {
        sender: owner.webContents,
        senderFrame: { origin: frame.origin, url: frame.url },
      }
      return [
        await ipcMain._invokeHandlers.get('suraksha:desktop-info')(event),
        await ipcMain._invokeHandlers.get('suraksha:setup-new')(event, {}),
      ]
    })
    assert.deepEqual(
      denied.map((result) => result.code),
      ['IPC_DENIED', 'IPC_DENIED'],
    )
    assert.equal(
      await application.evaluate(({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows()[0].webContents
        contents.openDevTools()
        return contents.isDevToolsOpened()
      }),
      false,
    )
    assert.equal(
      (await page.evaluate(() => window.surakshaDesktop.setupNewInstallation({}))).code,
      'SETUP_UNAVAILABLE',
    )
    await signIn(page, fixture)
    await page.getByRole('button', { name: 'Administration', exact: true }).click()
    await page.getByRole('button', { name: 'Audit history', exact: true }).click()
    await expect(
      page.getByRole('button', { name: 'Export visible events', exact: true }),
    ).toBeDisabled()
    await expect(page.getByText(/Native audit export is not yet available/)).toBeVisible()
    assert.equal(pageErrors.length, 0)
    await launched.close()
    await assertStopped(fixture, status)
    const database = openDatabase(fixture.databasePath)
    try {
      assert.equal(database.prepare('SELECT count(*) AS n FROM users').get().n, 1)
      assert.equal(
        database.prepare('SELECT password_hash FROM users').get().password_hash,
        fixture.passwordHash,
      )
      assert.equal(
        database.prepare('SELECT name FROM organizations').get().name,
        'Desktop fixture organization',
      )
    } finally {
      database.close()
    }
    const settings = await readFile(
      join(fixture.directory, 'userData', 'desktop-settings.json'),
      'utf8',
    )
    assert.doesNotMatch(settings, /password|token|email/i)
    process.stdout.write(
      `Verified Electron ${info.runtime.electron}; Chromium ${info.runtime.chromium}; embedded Node ${info.runtime.node}.\n`,
    )
  },
)

test(
  'real Electron refuses busy installation before SQLite open and never steals its lock',
  { skip, timeout: 60_000 },
  async (t) => {
    const fixture = await isolated(t, { busy: true })
    const lock = await acquireInstallationLock(fixture.databasePath)
    fixture.cleanupTasks.push(() => lock.release())
    const before = await readFile(fixture.databasePath)
    const lockBefore = await readFile(lock.path)
    const child = spawn(executable, [root], { env: fixture.env, stdio: 'ignore' })
    fixture.cleanupTasks.push(async () => {
      if (child.exitCode === null) {
        child.kill()
        await new Promise((resolve) => child.once('exit', resolve))
      }
    })
    await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', resolve)
    })
    const status = JSON.parse(
      await readFile(join(fixture.directory, 'desktop-status.json'), 'utf8'),
    )
    assert.equal(status.code, 'INSTALLATION_LOCKED')
    assert.deepEqual(await readFile(fixture.databasePath), before)
    assert.deepEqual(await readFile(lock.path), lockBefore)
  },
)

test(
  'portable package manifest hashes, executable and allowlists contain no private/source/dependency trees',
  { skip, timeout: 60_000 },
  async () => {
    const manifest = JSON.parse(await readFile(join(portableRoot, 'build-manifest.json'), 'utf8'))
    assert.equal(manifest.electronVersion, '44.5.1')
    assert.equal(manifest.schemaVersion, SCHEMA_VERSION)
    assert.equal(manifest.unsigned, true)
    assert.equal(manifest.installer, false)
    assert.equal(manifest.asar, false)
    assert.equal(manifest.externalDecoderBundled, false)
    assert.equal(manifest.fileCount, manifest.files.length)
    let bytes = 0
    for (const file of manifest.files) {
      assert.doesNotMatch(
        file.path,
        /(?:^|\/)(?:node_modules|data|\.local|\.remember|src|tests|logs|snapshots)(?:\/|$)|\.(?:sqlite|db|log)$|ffmpeg\.exe$/i,
      )
      const data = await readFile(join(portableRoot, file.path))
      assert.equal(createHash('sha256').update(data).digest('hex'), file.sha256)
      bytes += data.length
    }
    assert.equal(bytes, manifest.totalBytes)
    assert.ok(manifest.files.some((file) => file.path === 'Suraksha.exe'))
    assert.ok(manifest.files.some((file) => file.path === 'LICENSE'))
    assert.ok(manifest.files.some((file) => file.path === 'LICENSES.chromium.html'))
    assert.ok(manifest.files.some((file) => file.path === 'resources/app/dist/NOTICE.txt'))
    assert.ok(manifest.files.some((file) => file.path === 'component-inventory.json'))
    const inventory = JSON.parse(
      await readFile(join(portableRoot, 'component-inventory.json'), 'utf8'),
    )
    assert.equal(inventory.runtimeVersions.electron, manifest.electronVersion)
    assert.equal(inventory.runtimeVersions.node, '24.21.0')
    assert.equal(inventory.runtimeVersions.chrome, '152.0.7977.130')
    assert.equal(inventory.lockPackageCount, inventory.packages.length)
    assert.ok(inventory.packages.length > 0)
    assert.equal((await verifyRelease(portableRoot)).files, manifest.fileCount)
    const runtimePackage = JSON.parse(
      await readFile(join(portableRoot, 'resources/app/package.json'), 'utf8'),
    )
    assert.equal(runtimePackage.main, 'desktop/main.cjs')
    assert.equal(runtimePackage.dependencies, undefined)
    assert.equal((await readdir(join(portableRoot, 'resources'))).includes('app.asar'), false)
  },
)

test(
  'packaged Suraksha.exe really launches without Node/dev server; existing fixture login and clean teardown',
  { skip, timeout: 90_000 },
  async (t) => {
    const fixture = await isolated(t, { existing: true })
    const launched = await launch(t, fixture, { packaged: true })
    await expect(
      launched.page.getByRole('heading', { name: 'Welcome to your workspace' }),
    ).toBeVisible()
    const info = await launched.page.evaluate(() => window.surakshaDesktop.desktopInfo())
    assert.equal(info.runtime.electron, '44.5.1')
    assert.equal(info.setupRequired, false)
    assert.equal(await launched.application.evaluate(({ app }) => app.isPackaged), true)
    await signIn(launched.page, fixture)
    await launched.close()
    await assertStopped(fixture, launched.status)
  },
)

test(
  'packaged desktop receives four real RTSP fixtures, separately saves network PNGs and stops its decoder pool on exit',
  {
    skip:
      supported && liveAvailable
        ? false
        : 'Requires the Windows desktop and approved synthetic RTSP test runtimes.',
    timeout: 90000,
  },
  async (t) => {
    const fixture = await isolated(t, { existing: true })
    const rtsp = await createRtspFixture()
    fixture.cleanupTasks.push(() => rtsp.close())
    await writeFile(
      join(fixture.directory, 'userData', 'desktop-settings.json'),
      JSON.stringify({ installationPath: fixture.databasePath, ffmpegPath: rtsp.ffmpegPath }),
    )
    const launched = await launch(t, fixture, { packaged: true })
    // Exercise the live wall in an actual foreground native window. Hidden/
    // occluded Electron rendering can throttle animation frames used by click
    // stability checks while the independently bounded sampler continues.
    await launched.application.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      window.show()
      window.focus()
    })
    const page = launched.page
    await page.getByLabel('Email address', { exact: true }).fill(fixture.email)
    await page.getByLabel('Password', { exact: true }).fill(fixture.password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Camera wall.', exact: true })).toBeVisible()
    // Renderer fetch uses Electron's isolated session partition. Playwright's
    // default APIRequestContext does not share that partition's HttpOnly cookie.
    const call = (path, body) =>
      page.evaluate(
        async ({ path, body }) => {
          const session = await (await fetch('/api/session')).json()
          const response = await fetch(path, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
            body: JSON.stringify(body),
          })
          return { status: response.status, body: await response.json() }
        },
        { path, body },
      )
    const created = await call('/api/sites', {
      name: 'Packaged four-camera fixture',
      region: 'Synthetic loopback feeds only',
    })
    assert.equal(created.status, 201)
    const { site } = created.body
    let firstSource
    for (let index = 0; index < 4; index++) {
      const registration = await call(`/api/sites/${site.id}/network-sources`, {
        name: `Desktop synthetic camera ${index + 1}`,
        endpoint: rtsp.urls[index],
        purpose: 'Authorized packaged desktop protocol validation.',
        authorized: true,
      })
      assert.equal(registration.status, 201)
      const { source } = registration.body
      if (index === 0) firstSource = source
      assert.equal(
        (
          await call(`/api/network-sources/${source.id}/start`, {
            authorized: true,
            username: '',
            password: '',
          })
        ).status,
        200,
      )
    }
    await page.reload()
    await expect(
      page.getByRole('img', { name: /Live decoded preview Desktop synthetic camera/ }),
    ).toHaveCount(4, { timeout: 20000 })
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            [...document.querySelectorAll('.live-picture img')].length === 4 &&
            [...document.querySelectorAll('.live-picture img')].every(
              (image) => image.complete && image.naturalWidth > 0,
            ),
        ),
      )
      .toBe(true)
    await page.getByRole('button', { name: 'Fullscreen wall', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Exit focused wall', exact: true })).toBeVisible()
    const wallLayout = await page.evaluate(() => ({
      viewport: { width: window.innerWidth, height: window.innerHeight },
      focused: document.querySelector('.wall-workspace')?.className,
      images: [...document.querySelectorAll('.live-picture img')].map((image) => {
        const box = image.getBoundingClientRect()
        return { top: box.top, bottom: box.bottom, height: box.height }
      }),
      narrowHeight: window.matchMedia('(max-height: 600px)').matches,
    }))
    assert.equal(
      wallLayout.images.every(
        ({ height, top, bottom }) =>
          height > 30 && top >= 0 && bottom <= wallLayout.viewport.height,
      ),
      true,
      JSON.stringify(wallLayout),
    )
    const wallImage = await launched.application.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0].webContents.capturePage({}, { stayAwake: true }))
        .toPNG()
        .toString('base64'),
    )
    await writeFile(
      join(root, 'test-results', 'packaged-desktop-live-wall-synthetic.png'),
      Buffer.from(wallImage, 'base64'),
    )
    await page.getByRole('button', { name: 'Exit focused wall', exact: true }).click()
    const tile = page.getByRole('region', {
      name: 'Camera tile Desktop synthetic camera 1',
      exact: true,
    })
    await tile.getByRole('button', { name: 'Save network samples', exact: true }).click()
    await page
      .getByLabel('Network capture purpose')
      .fill('Explicit packaged synthetic network saving evaluation.')
    await page.getByRole('checkbox', { name: /I separately authorize saving/ }).check()
    await page
      .getByRole('button', { name: 'Authorize and save network samples', exact: true })
      .click()
    await expect(page.getByRole('dialog')).not.toBeVisible()
    await expect
      .poll(
        () =>
          page.evaluate(
            async ({ siteId }) => {
              const { streams } = await (await fetch(`/api/sites/${siteId}/streams`)).json()
              return streams[0].capture?.frameCount || 0
            },
            { siteId: site.id },
          ),
        { timeout: 30000 },
      )
      .toBeGreaterThanOrEqual(3)
    await tile.getByRole('button', { name: 'Stop saving samples', exact: true }).click()
    await expect(
      tile.getByRole('button', { name: 'Save network samples', exact: true }),
    ).toBeEnabled()
    await page.getByRole('button', { name: 'Captures', exact: true }).click()
    await expect(page.getByText('Decoder receipt time', { exact: true })).toBeVisible()
    await expect(page.getByText(/sensor capture time unavailable/)).toBeVisible()
    const capture = await page.evaluate(
      async ({ siteId }) =>
        (await (await fetch(`/api/sites/${siteId}/captures`)).json()).captures[0],
      { siteId: site.id },
    )
    assert.equal(capture.sourceId, firstSource.id)
    await page.getByRole('button', { name: 'Analyze saved samples', exact: true }).click()
    await page.getByRole('button', { name: 'Analyze saved capture', exact: true }).click()
    await page.getByLabel('Analysis name').fill('Packaged RTSP analysis')
    await page
      .getByLabel('Authorized analysis purpose')
      .fill('Authorized generated RTSP analysis evaluation.')
    await page.getByRole('checkbox', { name: /I authorize local analysis/ }).check()
    await page.getByRole('button', { name: 'Authorize and analyze', exact: true }).click()
    await expect(page.getByRole('dialog')).not.toBeVisible()
    await expect
      .poll(
        () =>
          page.evaluate(
            async ({ siteId }) =>
              (await (await fetch(`/api/sites/${siteId}/analyses`)).json()).runs[0].state,
            { siteId: site.id },
          ),
        { timeout: 30000 },
      )
      .toBe('completed')
    await expect(page.locator('.analysis-hash')).toContainText('camera capture time unavailable')
    await launched.close()
    await assertStopped(fixture, launched.status)
    const database = openDatabase(fixture.databasePath)
    try {
      assert.equal(database.prepare('SELECT count(*) AS n FROM network_sources').get().n, 4)
      assert.equal(database.prepare('SELECT count(*) AS n FROM captures').get().n, 1)
      assert.ok(database.prepare('SELECT count(*) AS n FROM network_capture_frames').get().n >= 3)
      assert.equal(
        database.prepare("SELECT count(*) AS n FROM analysis_runs WHERE state='completed'").get().n,
        1,
      )
      assert.equal(
        database.prepare("SELECT count(*) AS n FROM audit WHERE action='stream.stopped'").get().n,
        4,
      )
    } finally {
      database.close()
    }
  },
)

test(
  'packaged desktop runs the actual PNG analysis, evidence and human-review prototype end to end',
  {
    skip:
      supported && liveAvailable
        ? false
        : 'Requires Windows Electron and the approved test decoder.',
    timeout: 90000,
  },
  async (t) => {
    const fixture = await isolated(t, { existing: true })
    await writeFile(
      join(fixture.directory, 'userData', 'desktop-settings.json'),
      JSON.stringify({ installationPath: fixture.databasePath, ffmpegPath: DEFAULT_TEST_FFMPEG }),
    )
    const launched = await launch(t, fixture, { packaged: true })
    await signIn(launched.page, fixture)
    const call = (path, body, raw, headers = {}) =>
      launched.page.evaluate(
        async ({ path, body, bytes, headers }) => {
          const session = await (await fetch('/api/session')).json()
          const response = await fetch(path, {
            method: body !== undefined || bytes ? 'POST' : 'GET',
            credentials: 'same-origin',
            headers: {
              'X-CSRF-Token': session.csrfToken,
              ...(bytes
                ? { 'Content-Type': 'image/png' }
                : body !== undefined
                  ? { 'Content-Type': 'application/json' }
                  : {}),
              ...headers,
            },
            body: bytes
              ? new Uint8Array(bytes)
              : body === undefined
                ? undefined
                : JSON.stringify(body),
          })
          return {
            status: response.status,
            body: response.status === 204 ? null : await response.json(),
          }
        },
        { path, body, bytes: raw ? [...raw] : null, headers },
      )
    await exercisePrototypeUi(launched.page, call, {
      onIncident: async (incident) => {
        const destination = join(fixture.directory, 'selected-incident.json')
        // Automate only the native picker. Production authorization, scoped
        // snapshot, filesystem protection and audit execute unchanged.
        await launched.application.evaluate(({ dialog }, destination) => {
          dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination })
        }, destination)
        await launched.page
          .getByRole('button', { name: 'Save incident provenance JSON', exact: true })
          .click()
        await expect(launched.page.getByText(/Export recorded in audit/)).toBeVisible()
        const bytes = await readFile(destination)
        const exported = JSON.parse(bytes)
        assert.equal(exported.incident.id, incident.id)
        assert.equal(exported.incident.state, 'investigating')
        assert.equal(exported.incident.revision, 1)
        assert.equal(exported.incident.event.observations.length, 6)
        assert.equal(exported.incident.event.evidence.length, 7)
        assert.doesNotMatch(bytes.toString(), /csrfToken|token_hash|password_hash|base64/)
        const audit = (await call('/api/audit')).body.events
        assert.ok(
          audit.some(
            (item) =>
              item.action === 'incident.provenance_exported' &&
              item.target === incident.id &&
              item.details.includes(createHash('sha256').update(bytes).digest('hex')),
          ),
        )
        await launched.application.evaluate(async ({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0]
          window.setSize(960, 940)
          window.show()
          window.focus()
        })
        assert.equal(
          await launched.page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
          true,
        )
        const screenshot = await launched.application.evaluate(async ({ BrowserWindow }) =>
          (await BrowserWindow.getAllWindows()[0].webContents.capturePage({}, { stayAwake: true }))
            .toPNG()
            .toString('base64'),
        )
        await writeFile(
          join(root, 'test-results', 'packaged-incident-export-synthetic.png'),
          Buffer.from(screenshot, 'base64'),
        )
        await launched.page
          .getByRole('button', { name: 'Save incident provenance JSON', exact: true })
          .click()
        await expect(launched.page.getByText(/Export did not complete/)).toBeVisible()
        assert.deepEqual(await readFile(destination), bytes)
      },
      // Capture the visible bundle with Electron's native-window API. CDP page
      // capture stalls in this Electron runtime; browser tests use full pages.
      captureScreenshot: async () => {
        const png = await launched.application.evaluate(async ({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0]
          window.show()
          window.focus()
          const image = await window.webContents.capturePage({}, { stayAwake: true })
          return image.toPNG().toString('base64')
        })
        assert.ok(png.length > 1000)
        await writeFile(
          join(root, 'test-results', 'packaged-prototype-synthetic.png'),
          Buffer.from(png, 'base64'),
        )
      },
    })
    await launched.close()
    await assertStopped(fixture, launched.status)
  },
)

test(
  'packaged Suraksha.exe provisions only its deliberately selected empty fixture and signs in',
  { skip, timeout: 90_000 },
  async (t) => {
    const fixture = await isolated(t, { empty: true })
    const launched = await launch(t, fixture, { packaged: true })
    const page = launched.page
    await expect(page.getByRole('form', { name: 'Create local administrator' })).toBeVisible()
    await page.getByLabel('Organization name').fill('Packaged empty fixture organization')
    await page.getByLabel('Administrator name').fill('Fixture administrator')
    await page.getByLabel('Administrator email').fill(fixture.email)
    await page.getByLabel('Create password').fill(fixture.password)
    await page.getByLabel('Confirm password').fill(fixture.password)
    await page.getByRole('button', { name: 'Create local administrator', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Welcome to your workspace' })).toBeVisible()
    await signIn(page, fixture)
    assert.equal(
      (await page.evaluate(() => window.surakshaDesktop.desktopInfo())).setupRequired,
      false,
    )
    await launched.close()
    await assertStopped(fixture, launched.status)
  },
)
