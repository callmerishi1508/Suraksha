import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

// One lock per installation directory, not per SQLite filename: the directory
// also owns sampled-frames. createApp() embedders must enforce this themselves.
export const INSTALLATION_LOCK_NAME = '.suraksha-installation.lock'
export const LOCK_MESSAGE =
  'Installation is locked. Stop its API/setup/maintenance process first. After an abnormal exit, independently verify every such process is stopped before manually removing .suraksha-installation.lock from the database directory. Never remove a live or unknown lock.'

export class InstallationLockError extends Error {
  constructor() {
    super(LOCK_MESSAGE)
    this.code = 'INSTALLATION_LOCKED'
  }
}

export async function assertSafeDirectory(path, { allowMissing = false } = {}) {
  for (let current = resolve(path); ; current = dirname(current)) {
    try {
      const info = await lstat(current)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe directory.')
    } catch (error) {
      if (!allowMissing || error.code !== 'ENOENT') throw error
    }
    if (dirname(current) === current) return
  }
}

export async function acquireInstallationLock(databasePath, { createDirectory = false } = {}) {
  if (!databasePath || databasePath === ':memory:') throw new Error('A file database is required.')
  const directory = dirname(resolve(databasePath))
  await assertSafeDirectory(directory, { allowMissing: createDirectory })
  if (createDirectory) await mkdir(directory, { recursive: true, mode: 0o700 })
  await assertSafeDirectory(directory)
  const path = join(directory, INSTALLATION_LOCK_NAME)
  const token = randomUUID()
  let handle
  try {
    handle = await open(path, 'wx', 0o600)
  } catch (error) {
    if (['EEXIST', 'EISDIR'].includes(error.code)) throw new InstallationLockError()
    throw error
  }
  const identity = await handle.stat()
  let released = false
  // Keep the descriptor: a replaced path never becomes ours merely by having
  // the same name. Unknown, malformed and stale locks are never auto-stolen.
  async function release() {
    if (released) return false
    released = true
    try {
      await assertSafeDirectory(directory)
      const info = await lstat(path)
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.dev !== identity.dev ||
        info.ino !== identity.ino ||
        info.size > 1024
      )
        return false
      const current = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const opened = await current.stat()
        if (opened.dev !== identity.dev || opened.ino !== identity.ino || opened.size > 1024)
          return false
        const bytes = Buffer.alloc(1025)
        const { bytesRead } = await current.read(bytes, 0, bytes.length, 0)
        if (bytesRead > 1024 || JSON.parse(bytes.subarray(0, bytesRead).toString()).token !== token)
          return false
        await unlink(path)
        return true
      } finally {
        await current.close()
      }
    } catch {
      return false
    } finally {
      await handle.close()
    }
  }
  try {
    await handle.writeFile(
      JSON.stringify({ version: 1, token, pid: process.pid, startedAt: new Date().toISOString() }) +
        '\n',
    )
    await handle.sync()
  } catch (error) {
    // An incomplete lock is deliberately left for operator inspection.
    await handle.close()
    throw error
  }
  return { path, release }
}
