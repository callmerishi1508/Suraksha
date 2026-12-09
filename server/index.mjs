import { pathToFileURL } from 'node:url'
import { createApp } from './app.mjs'
import { DEFAULT_DATABASE_PATH, DEFAULT_ALLOWED_ORIGINS } from './config.mjs'
import { DEFAULT_SEMANTIC_MODEL_PATH } from './semantic-detector.mjs'
import { acquireInstallationLock, InstallationLockError } from './installation-lock.mjs'

export { createApp } from './app.mjs'

// The optional port allows isolated lifecycle tests; the CLI still uses loopback 3001.
export async function startServer(env = process.env, { port = 3001 } = {}) {
  const databasePath = env.SURAKSHA_DATABASE_PATH || DEFAULT_DATABASE_PATH
  const lock = await acquireInstallationLock(databasePath, { createDirectory: true })
  let app
  try {
    app = createApp({
      databasePath,
      ffmpegPath: env.SURAKSHA_FFMPEG_PATH,
      semanticModelPath: env.SURAKSHA_SEMANTIC_MODEL_PATH || DEFAULT_SEMANTIC_MODEL_PATH,
      allowedOrigins: env.SURAKSHA_ALLOWED_ORIGINS
        ? env.SURAKSHA_ALLOWED_ORIGINS.split(',').map((origin) => origin.trim())
        : DEFAULT_ALLOWED_ORIGINS,
      // Set ONLY for an explicitly configured TLS-terminating local proxy.
      // Forwarded headers never enable Secure cookies or widen the bind address.
      secureCookies: env.SURAKSHA_TLS === '1',
    })
    const close = app.close.bind(app)
    let closing
    app.close = () => {
      closing ??= (async () => {
        await close()
        await lock.release()
      })()
      return closing
    }
    await app.listen(port)
    return app
  } catch (error) {
    if (app) await app.close()
    else await lock.release()
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer()
    .then((app) => {
      process.stdout.write(
        'Suraksha local API listening on http://127.0.0.1:3001 (no cloud services).\n' +
          'This port serves API endpoints, not the interface.\n' +
          'In a second terminal, run npm run dev, then open http://127.0.0.1:5173.\n',
      )
      let stopping = false
      const shutdown = async () => {
        if (stopping) return
        stopping = true
        const timeout = setTimeout(() => process.exit(1), 20_000)
        timeout.unref()
        try {
          await app.close()
          clearTimeout(timeout)
        } catch {
          // A failed close retains the lock; never announce storage is free.
          process.stderr.write(
            'Unable to close local storage cleanly; installation lock retained.\n',
          )
          process.exitCode = 1
        }
      }
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
    })
    .catch((error) => {
      process.stderr.write(
        error instanceof InstallationLockError
          ? `${error.message}\n`
          : 'Unable to start local API. Check database configuration, permissions and port 3001.\n',
      )
      process.exitCode = 1
    })
}
