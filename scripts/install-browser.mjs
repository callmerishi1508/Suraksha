import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, utimes } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  checkBrowserReadiness,
  createBrowserInstallReceipt,
  resolveBrowserConfiguration,
} from './browser-readiness.mjs'

async function runInstaller() {
  const root = process.cwd()
  const configuration = resolveBrowserConfiguration({ root, env: process.env })
  const browserPath =
    configuration.browserPath === '0'
      ? resolve(root, 'node_modules/playwright-core/.local-browsers')
      : configuration.browserPath
  process.env.PLAYWRIGHT_BROWSERS_PATH =
    configuration.browserPath === '0' ? '0' : configuration.browserPath

  await mkdir(browserPath, { recursive: true })
  const probe = await mkdtemp(join(browserPath, '.filesystem-probe-'))
  try {
    // Playwright's installer requires timestamp updates for its directory lock.
    // DrvFS can reject these; fail promptly rather than retrying silently for ten minutes.
    await utimes(probe, new Date(), new Date())
  } catch {
    const receipt = createBrowserInstallReceipt({
      installer: {
        status: 'failed',
        exitCode: null,
        command: 'playwright install chromium',
        error: 'Browser installation requires directory timestamp updates.',
      },
      readiness: {
        status: 'failed',
        browserPath,
        installedPath: null,
        installedPathExists: false,
        launchability: {
          status: 'not-run',
          launched: false,
          reason: 'Filesystem prerequisite failed before browser installation.',
        },
      },
    })
    process.stderr.write(
      'Browser installation requires a filesystem that supports directory timestamp updates. See README.md: WSL browser verification.\n',
    )
    process.stdout.write(`${JSON.stringify(receipt)}\n`)
    process.exitCode = 1
    return
  } finally {
    await rm(probe, { recursive: true, force: true })
  }

  const before = await checkBrowserReadiness({ root, env: process.env })
  const forceReinstall = before.status !== 'passed'
  const installArgs = [
    'node_modules/@playwright/test/cli.js',
    'install',
    ...(forceReinstall ? ['--force'] : []),
    'chromium',
  ]
  const installer = await new Promise((done) => {
    const child = spawn(process.execPath, installArgs, {
      stdio: 'inherit',
      env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH },
    })
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      done(result)
    }
    child.once('error', (error) =>
      finish({ status: 'failed', exitCode: null, error: error.message, forceReinstall }),
    )
    child.once('close', (exitCode, signal) =>
      finish({
        status: exitCode === 0 ? 'passed' : 'failed',
        exitCode,
        signal,
        error: null,
        forceReinstall,
      }),
    )
  })
  const readiness =
    installer.status === 'passed' ? await checkBrowserReadiness({ root, env: process.env }) : before
  const receipt = createBrowserInstallReceipt({
    installer: { ...installer, command: installArgs },
    readiness,
  })
  process.stdout.write(`${JSON.stringify(receipt)}\n`)
  if (receipt.status !== 'passed') process.exitCode = 1
}

runInstaller().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
