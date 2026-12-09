import { createInterface, emitKeypressEvents } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { openDatabase, bootstrap, setupRequired } from './database.mjs'
import { DEFAULT_DATABASE_PATH } from './config.mjs'
import { validatePassword } from './credentials.mjs'
import { acquireInstallationLock, InstallationLockError } from './installation-lock.mjs'

function promptText(question, input, output) {
  return new Promise((resolve, reject) => {
    const reader = createInterface({ input, output })
    let answered = false
    reader.question(question, (answer) => {
      answered = true
      reader.close()
      resolve(answer)
    })
    reader.once('close', () => {
      if (!answered) reject(new Error('Setup cancelled.'))
    })
  })
}

// Raw TTY input deliberately does not echo characters, including masking symbols.
export function promptPassword(question, input = process.stdin, output = process.stdout) {
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    throw new Error('A TTY or SURAKSHA_ADMIN_PASSWORD is required for password entry.')
  }
  return new Promise((resolve, reject) => {
    const wasRaw = Boolean(input.isRaw)
    const wasPaused = input.isPaused()
    let password = ''
    function finish(error) {
      input.off('keypress', onKey)
      input.off('end', onEnd)
      input.off('error', onError)
      input.setRawMode(wasRaw)
      if (wasPaused) input.pause()
      output.write('\n')
      if (error) reject(error)
      else resolve(password)
    }
    function onEnd() {
      finish(new Error('Setup cancelled.'))
    }
    function onError() {
      finish(new Error('Unable to read password.'))
    }
    function onKey(character, key = {}) {
      if (key.ctrl && ['c', 'd'].includes(key.name)) return finish(new Error('Setup cancelled.'))
      if (key.name === 'return' || key.name === 'enter') return finish()
      if (key.name === 'backspace') {
        password = [...password].slice(0, -1).join('')
        return
      }
      if (!key.ctrl && !key.meta && character && !/[\p{Cc}\p{Cs}]/u.test(character)) {
        password += character
        if (Buffer.byteLength(password) > 1024)
          finish(new Error('Password must be at most 1024 bytes.'))
      }
    }
    output.write(question)
    emitKeypressEvents(input)
    input.setRawMode(true)
    input.on('keypress', onKey)
    input.once('end', onEnd)
    input.once('error', onError)
    input.resume()
  })
}

export async function runSetup({
  env = process.env,
  input = process.stdin,
  output = process.stdout,
} = {}) {
  let database
  let lock
  try {
    let organization = env.SURAKSHA_ORGANIZATION
    let email = env.SURAKSHA_ADMIN_EMAIL
    let password = env.SURAKSHA_ADMIN_PASSWORD
    if ((!organization || !email || !password) && !input.isTTY) {
      throw new Error(
        'Set SURAKSHA_ORGANIZATION, SURAKSHA_ADMIN_EMAIL and SURAKSHA_ADMIN_PASSWORD, or run setup in an interactive terminal.',
      )
    }
    if (!organization) organization = await promptText('Organization: ', input, output)
    if (!email) email = await promptText('Administrator email: ', input, output)
    if (!password) {
      password = await promptPassword(
        'Administrator password (at least 12 characters, hidden): ',
        input,
        output,
      )
      const confirmation = await promptPassword('Confirm password (hidden): ', input, output)
      if (password !== confirmation) throw new Error('Passwords did not match.')
    }
    validatePassword(password)
    const databasePath = env.SURAKSHA_DATABASE_PATH || DEFAULT_DATABASE_PATH
    lock = await acquireInstallationLock(databasePath, { createDirectory: true })
    database = openDatabase(databasePath)
    if (!setupRequired(database)) throw new Error('Setup has already been completed.')
    const result = await bootstrap(database, {
      organization,
      email,
      password,
      name: env.SURAKSHA_ADMIN_NAME || 'Administrator',
      workspaceName: env.SURAKSHA_WORKSPACE || 'Main workspace',
    })
    output.write(
      'Local setup completed. No sites were created. Start the API with node server/index.mjs.\n',
    )
    return result
  } finally {
    database?.close()
    await lock?.release()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSetup().catch((error) => {
    // Validation messages are fixed strings. Never print payloads, password or stack.
    const safe =
      error instanceof InstallationLockError ||
      /^(Setup has already|Set SURAKSHA_|Password|Passwords|A valid administrator|Organization must|Workspace must|Name must|Setup cancelled|A TTY|Unable to read password)/.test(
        error.message,
      )
    process.stderr.write(
      `Setup failed: ${safe ? error.message : 'Unable to initialize local storage. Check configuration and file permissions.'}\n`,
    )
    process.exitCode = 1
  })
}
