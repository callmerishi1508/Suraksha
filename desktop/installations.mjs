import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { assertSafeDirectory } from '../server/installation-lock.mjs'
import { safeFile } from './frontend.mjs'

export async function loadSettings(userData) {
  const file = join(userData, 'desktop-settings.json')
  try {
    await safeFile(file)
    const info = await lstat(file)
    if (info.size > 16_384) throw new Error('Invalid desktop settings.')
    const value = JSON.parse(await readFile(file, 'utf8'))
    if (
      !value ||
      Array.isArray(value) ||
      Object.keys(value).some((key) => !['installationPath', 'ffmpegPath'].includes(key))
    )
      throw new Error('Invalid desktop settings.')
    if (typeof value.installationPath !== 'string' || !isAbsolute(value.installationPath))
      throw new Error('Invalid desktop settings.')
    if (
      value.ffmpegPath !== undefined &&
      (typeof value.ffmpegPath !== 'string' || !isAbsolute(value.ffmpegPath))
    )
      throw new Error('Invalid desktop settings.')
    return value
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error(
      'Unable to read desktop settings. Use the installation selector; no default database was opened.',
    )
  }
}
export async function saveSettings(userData, settings) {
  await assertSafeDirectory(userData, { allowMissing: true })
  await mkdir(userData, { recursive: true, mode: 0o700 })
  await assertSafeDirectory(userData)
  const temporary = join(userData, `desktop-settings-${randomUUID()}.tmp`)
  // Only selected paths persist. Sessions remain in an in-memory Chromium partition.
  const value = { installationPath: settings.installationPath }
  if (settings.ffmpegPath) value.ffmpegPath = settings.ffmpegPath
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
  await rename(temporary, join(userData, 'desktop-settings.json'))
}

async function existingFile(file) {
  const path = await safeFile(file)
  if (!/\.(?:sqlite|sqlite3|db)$/i.test(path)) throw new Error('Choose a SQLite database file.')
  // This is only a header check, not a database open/migration.
  const { open } = await import('node:fs/promises')
  const handle = await open(path, 'r')
  try {
    const header = Buffer.alloc(16)
    const { bytesRead } = await handle.read(header, 0, 16, 0)
    if (bytesRead !== 16 || header.toString('ascii') !== 'SQLite format 3\0')
      throw new Error('Choose an existing SQLite installation.')
  } finally {
    await handle.close()
  }
  return path
}

export async function pickInstallation(dialog, userData, window) {
  const { response } = await dialog.showMessageBox(window, {
    type: 'question',
    title: 'Choose a SURAKSHA installation',
    message: 'Create a NEW installation or open an existing one?',
    detail:
      'An existing organization and account are preserved. No default project database is read or reset.',
    buttons: ['Create NEW installation', 'Open existing installation', 'Cancel'],
    defaultId: 2,
    cancelId: 2,
    noLink: true,
  })
  if (response === 2) return null
  if (response === 0) {
    const directory = join(userData, 'installations', randomUUID())
    const confirm = await dialog.showMessageBox(window, {
      type: 'question',
      title: 'Confirm NEW local installation',
      message: 'Create an empty installation in your protected Windows user profile?',
      detail: `Location: ${directory}\nNo sample data or administrator password is supplied. You will create your own administrator next. Windows profile access permissions apply; protect this profile and backups.`,
      buttons: ['Create NEW installation', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    })
    if (confirm.response !== 0) return null
    await assertSafeDirectory(directory, { allowMissing: true })
    await mkdir(directory, { recursive: true, mode: 0o700 })
    return { installationPath: join(directory, 'suraksha.sqlite') }
  }
  const warning = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Preserve your existing installation',
    message: 'Stop the existing API/setup/maintenance process manually before continuing.',
    detail:
      'Protect an up-to-date backup before opening. The selected SQLite database may be migrated to the current schema; no account, organization or password is reset. Never remove or steal a live installation lock.',
    buttons: ['Choose SQLite file', 'Choose installation directory', 'Cancel'],
    defaultId: 2,
    cancelId: 2,
    noLink: true,
  })
  if (warning.response === 2) return null
  const directoryChoice = warning.response === 1
  const selection = await dialog.showOpenDialog(window, {
    title: directoryChoice
      ? 'Select existing installation directory'
      : 'Select existing SQLite installation',
    properties: [directoryChoice ? 'openDirectory' : 'openFile', 'dontAddToRecent'],
    ...(directoryChoice
      ? {}
      : { filters: [{ name: 'SQLite database', extensions: ['sqlite', 'sqlite3', 'db'] }] }),
  })
  if (selection.canceled || selection.filePaths.length !== 1) return null
  let file = resolve(selection.filePaths[0])
  if (directoryChoice) {
    await assertSafeDirectory(file)
    const candidates = (await readdir(file)).filter((name) =>
      /\.(?:sqlite|sqlite3|db)$/i.test(name),
    )
    if (candidates.length !== 1)
      throw new Error(
        'Choose the specific SQLite file when a directory has zero or multiple databases.',
      )
    file = join(file, candidates[0])
  }
  return { installationPath: await existingFile(file) }
}

export async function validateSelectedInstallation(path, { allowMissing = false } = {}) {
  if (!isAbsolute(path) || !/\.(?:sqlite|sqlite3|db)$/i.test(path))
    throw new Error('Invalid selected installation.')
  await assertSafeDirectory(dirname(path))
  try {
    await safeFile(path)
  } catch (error) {
    if (!allowMissing || error.code !== 'ENOENT') throw error
  }
}

export async function pickDecoder(dialog, window) {
  const selected = await dialog.showOpenDialog(window, {
    title: 'Select approved FFmpeg decoder (not downloaded by SURAKSHA)',
    properties: ['openFile', 'dontAddToRecent'],
    filters: [{ name: 'FFmpeg executable', extensions: ['exe'] }],
  })
  if (selected.canceled || selected.filePaths.length !== 1) return null
  const file = await validateDecoderPath(selected.filePaths[0])
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Approve local decoder',
    message: 'Only approve a trusted FFmpeg executable you have independently verified.',
    detail:
      'The decoder is an external runtime with its own license. SURAKSHA does not download it or connect a camera automatically. Restart is required to apply this selection.',
    buttons: ['Approve and restart', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  })
  return response === 0 ? file : null
}

export async function validateDecoderPath(path) {
  const file = await safeFile(path)
  if (!/(?:^|[\\/])ffmpeg\.exe$/i.test(file))
    throw new Error('Select an approved ffmpeg.exe executable.')
  return file
}
