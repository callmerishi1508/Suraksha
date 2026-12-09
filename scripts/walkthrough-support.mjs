import { access, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

export const DEFAULT_VALIDATION_EMAIL = 'real-validation@example.invalid'

export function validationEmail() {
  const email = process.env.SURAKSHA_VALIDATION_EMAIL || DEFAULT_VALIDATION_EMAIL
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email.trim()))
    throw new Error('SURAKSHA_VALIDATION_EMAIL must be a valid email address.')
  return email.trim().toLowerCase()
}

export function validationPassword() {
  const password = process.env.SURAKSHA_VALIDATION_PASSWORD
  if (!password || password.length < 12)
    throw new Error(
      'SURAKSHA_VALIDATION_PASSWORD must be provided through secure local configuration.',
    )
  return password
}

export async function validationRunDirectory(root) {
  const configured = process.env.SURAKSHA_VALIDATION_RUN_DIRECTORY
  if (configured) {
    const directory = resolve(configured)
    await access(join(directory, 'suraksha.sqlite'))
    return { directory, source: 'explicit' }
  }
  const directories = (await readdir(join(root, '.local/evaluation')))
    .filter((name) => /^real-api-validation-\d+$/u.test(name))
    .sort()
  if (!directories.length) throw new Error('No persisted real-video validation directory found.')
  return { directory: join(root, '.local/evaluation', directories.at(-1)), source: 'latest' }
}

export async function verifyValidationLogin({ apiOrigin, email, password }) {
  const response = await fetch(`${apiOrigin}/api/login`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: apiOrigin },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15000),
  })
  let body = null
  try {
    body = await response.json()
  } catch {
    // Do not retain an unreadable response body in diagnostics.
  }
  if (!response.ok)
    throw new Error(
      `Validation account authentication failed (${response.status}${body?.error?.code ? `, ${body.error.code}` : ''}).`,
    )
  if (!body?.authenticated || typeof body.csrfToken !== 'string' || !body.csrfToken)
    throw new Error('Validation account authentication returned an invalid session response.')
  return { status: response.status, authenticated: true }
}

export async function waitForHttp(url, { child, diagnostics = () => '', timeoutMs = 15000 } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = 'no response'
  while (Date.now() < deadline) {
    if (child?.exitCode !== null && child?.exitCode !== undefined)
      throw new Error(
        `Frontend process exited before readiness (code ${child.exitCode}): ${diagnostics()}`,
      )
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) })
      if (response.ok) return { status: response.status }
      lastError = `HTTP ${response.status}`
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    await pause(100)
  }
  throw new Error(`Frontend did not become ready at ${url} (${lastError}): ${diagnostics()}`)
}

export async function waitForViteApplication(origin, options = {}) {
  await waitForHttp(origin, options)
  await waitForHttp(`${origin}/node_modules/.vite/deps/react.js`, options)
}

export function screenshotDirectory(runDirectory, kind) {
  const configured =
    kind === 'browser'
      ? process.env.SURAKSHA_WALKTHROUGH_SCREENSHOT_DIRECTORY
      : process.env.SURAKSHA_KEYBOARD_SCREENSHOT_DIRECTORY
  return resolve(configured || join(runDirectory, `${kind}-${Date.now()}`))
}
