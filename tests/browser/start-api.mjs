import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { openDatabase, bootstrap } from '../../server/database.mjs'
import { createApp } from '../../server/app.mjs'
import { createRtspFixture, DEFAULT_TEST_FFMPEG } from '../helpers/rtsp-fixture.mjs'

if (!process.env.SURAKSHA_TEST_RUN || !process.env.SURAKSHA_TEST_PASSWORD)
  throw new Error('Isolated test configuration required')
const databasePath = join(process.env.SURAKSHA_TEST_RUN, 'test.sqlite')
const db = openDatabase(databasePath)
await bootstrap(db, {
  organization: 'Browser test organization',
  name: 'Test administrator',
  workspaceName: 'Browser test workspace',
  email: 'browser@example.test',
  password: process.env.SURAKSHA_TEST_PASSWORD,
})
db.close()
const rtsp = process.env.SURAKSHA_TEST_RTSP_FIXTURE === '1' ? await createRtspFixture() : null
if (rtsp)
  await writeFile(
    join(process.env.SURAKSHA_TEST_RUN, 'rtsp-fixture.json'),
    JSON.stringify({ urls: rtsp.urls }),
  )
const app = createApp({
  ffmpegPath:
    rtsp?.ffmpegPath ??
    (process.env.SURAKSHA_TEST_ANALYSIS_FIXTURE === '1' ? DEFAULT_TEST_FFMPEG : undefined),
  databasePath,
  allowedOrigins: [process.env.SURAKSHA_TEST_ORIGIN],
  rateLimit: { maxAttempts: 100 },
})
try {
  await app.listen(3101)
} catch (error) {
  await app.close()
  await rtsp?.close()
  throw error
}
// Own-process marker lets teardown release SQLite before unlinking it on Windows.
await writeFile(join(process.env.SURAKSHA_TEST_RUN, 'api.pid'), String(process.pid))
let closing = false
async function close() {
  if (!closing) {
    closing = true
    await app.close()
    await rtsp?.close()
  }
}
process.once('SIGINT', close)
process.once('SIGTERM', close)
