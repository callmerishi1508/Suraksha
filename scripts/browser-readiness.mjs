import { stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

export const DEFAULT_PLAYWRIGHT_BROWSERS_PATH = '.local/browsers'

const notRunLaunchability = (reason) => ({
  status: 'not-run',
  launched: false,
  reason,
})

export function resolveBrowserConfiguration({ root = process.cwd(), env = process.env } = {}) {
  const configuredBrowserPath = env.PLAYWRIGHT_BROWSERS_PATH
  const browserPath =
    configuredBrowserPath === '0'
      ? '0'
      : resolve(root, configuredBrowserPath || DEFAULT_PLAYWRIGHT_BROWSERS_PATH)
  const configuredExecutable = env.SURAKSHA_TEST_BROWSER_EXECUTABLE
  const executablePath = configuredExecutable
    ? isAbsolute(configuredExecutable)
      ? configuredExecutable
      : resolve(root, configuredExecutable)
    : null

  return {
    browserPath,
    browserPathSetting: configuredBrowserPath || DEFAULT_PLAYWRIGHT_BROWSERS_PATH,
    executablePath,
    executableSource: executablePath ? 'explicit' : 'playwright-managed',
  }
}

async function withPlaywrightBrowserPath(browserPath, work) {
  const previous = process.env.PLAYWRIGHT_BROWSERS_PATH
  process.env.PLAYWRIGHT_BROWSERS_PATH = browserPath
  try {
    return await work()
  } finally {
    if (previous === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH
    else process.env.PLAYWRIGHT_BROWSERS_PATH = previous
  }
}

async function resolvePlaywrightExecutable(browserPath) {
  return withPlaywrightBrowserPath(browserPath, async () => {
    const { chromium } = await import('@playwright/test')
    const chromiumExecutable = chromium.executablePath()
    const chromiumDirectory = dirname(dirname(chromiumExecutable))
    const chromiumRevisionDirectory = basename(chromiumDirectory)
    const headlessRevisionDirectory = chromiumRevisionDirectory.replace(
      /^chromium-/,
      'chromium_headless_shell-',
    )
    const executableByPlatform = {
      linux: ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
      darwin: ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'],
      win32: ['chrome-headless-shell-win64', 'chrome-headless-shell.exe'],
    }
    const executable = executableByPlatform[process.platform]
    if (!executable) throw new Error(`Unsupported browser readiness platform: ${process.platform}`)
    return join(dirname(chromiumDirectory), headlessRevisionDirectory, ...executable)
  })
}

export async function resolveConfiguredBrowser({ root = process.cwd(), env = process.env } = {}) {
  const configuration = resolveBrowserConfiguration({ root, env })
  return {
    ...configuration,
    executablePath:
      configuration.executablePath ||
      (await resolvePlaywrightExecutable(configuration.browserPath)),
  }
}

export async function launchBrowserExecutable(executablePath) {
  const { chromium } = await import('@playwright/test')
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    timeout: 15000,
    args: ['--disable-gpu'],
  })
  try {
    return { browserVersion: browser.version() }
  } finally {
    await browser.close()
  }
}

export async function checkBrowserReadiness({
  root = process.cwd(),
  env = process.env,
  executablePath: requestedExecutablePath,
  launch = launchBrowserExecutable,
} = {}) {
  let configuration
  try {
    const configured = resolveBrowserConfiguration({ root, env })
    configuration = requestedExecutablePath
      ? { ...configured, executablePath: requestedExecutablePath }
      : await resolveConfiguredBrowser({ root, env })
  } catch (error) {
    return {
      status: 'failed',
      browserPath: resolveBrowserConfiguration({ root, env }).browserPath,
      installedPath: null,
      installedPathExists: false,
      configuredExecutableSource: 'unresolved',
      launchability: notRunLaunchability('Configured browser executable could not be resolved.'),
      error: error instanceof Error ? error.message : String(error),
    }
  }

  const executablePath = requestedExecutablePath || configuration.executablePath
  const base = {
    browserPath: configuration.browserPath,
    browserPathSetting: configuration.browserPathSetting,
    installedPath: executablePath,
    configuredExecutablePath: executablePath,
    configuredExecutableSource: requestedExecutablePath
      ? 'test override'
      : configuration.executableSource,
  }

  let installedPathExists = false
  try {
    installedPathExists = (await stat(executablePath)).isFile()
  } catch {
    installedPathExists = false
  }
  if (!installedPathExists) {
    return {
      ...base,
      status: 'failed',
      installedPathExists,
      launchability: notRunLaunchability('Configured browser executable does not exist.'),
    }
  }

  try {
    const launchResult = await launch(executablePath)
    return {
      ...base,
      status: 'passed',
      installedPathExists,
      launchability: {
        status: 'passed',
        launched: true,
        ...launchResult,
      },
    }
  } catch (error) {
    return {
      ...base,
      status: 'failed',
      installedPathExists,
      launchability: {
        status: 'failed',
        launched: false,
        error: error instanceof Error ? error.message : String(error),
      },
    }
  }
}

export function createBrowserInstallReceipt({ installer, readiness }) {
  const normalizedReadiness = readiness || {
    status: 'failed',
    installedPath: null,
    installedPathExists: false,
    launchability: notRunLaunchability('Browser readiness was not executed.'),
  }
  return {
    status:
      installer.status === 'passed' && normalizedReadiness.status === 'passed'
        ? 'passed'
        : 'failed',
    installer,
    browserPath: normalizedReadiness.browserPath || null,
    installedPath: normalizedReadiness.installedPath || null,
    configuredExecutablePath: normalizedReadiness.configuredExecutablePath || null,
    configuredExecutableSource: normalizedReadiness.configuredExecutableSource || null,
    installedPathExists: Boolean(normalizedReadiness.installedPathExists),
    launchability: normalizedReadiness.launchability,
    readinessError: normalizedReadiness.error || null,
  }
}

export function parseBrowserInstallReceipt(output) {
  const lines = output.trim().split(/\r?\n/).reverse()
  for (const line of lines) {
    try {
      const value = JSON.parse(line)
      if (value && typeof value === 'object' && value.installer && 'installedPath' in value)
        return value
    } catch {
      // Playwright's progress output is not JSON; inspect the next line.
    }
  }
  return null
}

export function createBrowserTestReceipt({ installer, readiness, test, rejectSkips }) {
  const testRan = Boolean(test)
  return {
    browserInstaller: installer || {
      status: 'not-run',
      reason: 'Browser installation was not run in local inspection mode.',
    },
    browserPath: readiness?.browserPath || null,
    browserInstalledPath: readiness?.installedPath || null,
    browserInstalledPathExists: readiness?.installedPathExists ?? false,
    browserLaunchability:
      readiness?.launchability || notRunLaunchability('Browser readiness was not executed.'),
    browserTest: testRan
      ? {
          status: test.status,
          exitCode: test.exitCode,
          signal: test.signal,
          timedOut: test.timedOut,
          error: test.error,
        }
      : {
          status: 'unexecuted',
          reason: 'Browser test command did not run because browser readiness failed.',
        },
    browserSkips: testRan
      ? {
          count: test.skipCount,
          status: test.skipCount > 0 ? 'skipped' : 'none',
          rejected: Boolean(rejectSkips),
        }
      : {
          count: null,
          status: 'not-run',
          rejected: Boolean(rejectSkips),
        },
  }
}
