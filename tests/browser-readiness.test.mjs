import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  checkBrowserReadiness,
  createBrowserInstallReceipt,
  createBrowserTestReceipt,
  parseBrowserInstallReceipt,
  resolveConfiguredBrowser,
  resolveBrowserConfiguration,
} from '../scripts/browser-readiness.mjs'

test('browser configuration resolves one Playwright cache path and explicit executable', () => {
  const configuration = resolveBrowserConfiguration({
    root: '/checkout',
    env: {
      PLAYWRIGHT_BROWSERS_PATH: '.local/windows-browsers',
      SURAKSHA_TEST_BROWSER_EXECUTABLE: '.local/windows-browsers/chrome.exe',
    },
  })
  assert.equal(configuration.browserPath, resolve('/checkout', '.local/windows-browsers'))
  assert.equal(configuration.browserPathSetting, '.local/windows-browsers')
  assert.equal(
    configuration.executablePath,
    resolve('/checkout', '.local/windows-browsers/chrome.exe'),
  )
  assert.equal(configuration.executableSource, 'explicit')
})

test('missing configured executable cannot be reported as launchable', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'suraksha-browser-readiness-'))
  try {
    let launchCalls = 0
    const readiness = await checkBrowserReadiness({
      root: directory,
      executablePath: resolve(directory, 'missing-browser.exe'),
      launch: async () => {
        launchCalls += 1
      },
    })
    assert.equal(readiness.status, 'failed')
    assert.equal(readiness.installedPathExists, false)
    assert.equal(readiness.launchability.status, 'not-run')
    assert.equal(launchCalls, 0)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('managed readiness resolves Playwright headless-shell layout, not full Chromium layout', async () => {
  const configuration = await resolveConfiguredBrowser({
    root: '/checkout',
    env: { PLAYWRIGHT_BROWSERS_PATH: '/checkout/.local/browsers' },
  })
  assert.match(configuration.executablePath, /chromium_headless_shell-1243/)
  const executablePattern =
    process.platform === 'win32'
      ? /chrome-headless-shell-win64[\\/]chrome-headless-shell\.exe$/
      : /chrome-headless-shell(-linux64)?[\\/]chrome-headless-shell$/
  assert.match(configuration.executablePath, executablePattern)
})

test('readiness separates an existing executable from its launch result', async () => {
  let launchedPath = null
  const readiness = await checkBrowserReadiness({
    executablePath: process.execPath,
    launch: async (path) => {
      launchedPath = path
      return { browserVersion: 'probe' }
    },
  })
  assert.equal(readiness.status, 'passed')
  assert.equal(readiness.installedPath, process.execPath)
  assert.equal(readiness.installedPathExists, true)
  assert.equal(readiness.launchability.status, 'passed')
  assert.equal(launchedPath, process.execPath)
})

test('browser receipts distinguish installer, path, launchability, tests and skips', () => {
  const install = createBrowserInstallReceipt({
    installer: { status: 'passed', exitCode: 0 },
    readiness: {
      status: 'passed',
      browserPath: '/checkout/.local/browsers',
      installedPath: '/checkout/.local/browsers/chrome.exe',
      configuredExecutablePath: '/checkout/.local/browsers/chrome.exe',
      configuredExecutableSource: 'playwright-managed',
      installedPathExists: true,
      launchability: { status: 'passed', launched: true },
    },
  })
  assert.equal(install.status, 'passed')
  assert.equal(install.installer.status, 'passed')
  assert.equal(install.installedPath, '/checkout/.local/browsers/chrome.exe')
  assert.equal(install.launchability.status, 'passed')

  const browser = createBrowserTestReceipt({
    installer: install.installer,
    readiness: install,
    test: { status: 'skipped', exitCode: 0, skipCount: 2 },
    rejectSkips: true,
  })
  assert.equal(browser.browserInstaller.status, 'passed')
  assert.equal(browser.browserInstalledPath, install.installedPath)
  assert.equal(browser.browserLaunchability.status, 'passed')
  assert.equal(browser.browserTest.status, 'skipped')
  assert.deepEqual(browser.browserSkips, { count: 2, status: 'skipped', rejected: true })
})

test('installer receipt parser ignores Playwright progress and reads the final receipt', () => {
  const receipt = {
    status: 'passed',
    installer: { status: 'passed', exitCode: 0 },
    installedPath: 'C:\\Suraksha\\.local\\browsers\\chrome.exe',
  }
  assert.deepEqual(
    parseBrowserInstallReceipt(`Downloading...\n${JSON.stringify(receipt)}\n`),
    receipt,
  )
  assert.equal(parseBrowserInstallReceipt('Downloading only\n'), null)
})
