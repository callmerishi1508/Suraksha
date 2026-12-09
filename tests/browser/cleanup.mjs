import { readFile, rm } from 'node:fs/promises'
import { resolve, dirname, basename, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const execFileAsync = promisify(execFile)

export default async function cleanup() {
  const path = process.env.SURAKSHA_TEST_RUN
  if (path && dirname(path) === resolve('.local') && basename(path).startsWith('browser-')) {
    // Playwright runs global teardown before stopping webServer processes. Windows
    // cannot unlink an open SQLite database, so stop only this run's marked API first.
    try {
      const pid = Number(await readFile(join(path, 'api.pid'), 'utf8'))
      if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) {
        if (process.platform === 'win32') {
          // Terminate only this marked test API's tree; Windows SIGTERM does not
          // execute Node shutdown handlers and would orphan synthetic publishers.
          await execFileAsync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
            windowsHide: true,
          })
        } else process.kill(pid, 'SIGTERM')
      }
    } catch (error) {
      if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error
    }
    await rm(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
}
