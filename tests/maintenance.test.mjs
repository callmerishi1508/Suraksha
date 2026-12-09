import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite'
import { request as httpRequest } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  readdir,
  cp,
  symlink,
  open,
  rename,
  watch,
  link,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { openDatabase, bootstrap, SCHEMA_VERSION } from '../server/database.mjs'
import { hashToken, randomToken } from '../server/credentials.mjs'
import { createApp } from '../server/app.mjs'
import { CaptureWorker } from '../server/capture-worker.mjs'
import { acquireInstallationLock, INSTALLATION_LOCK_NAME } from '../server/installation-lock.mjs'
import {
  backupInstallation,
  restoreInstallation,
  verifyBackup,
  publishNewDirectory,
  MAINTENANCE_LIMITS,
} from '../server/maintenance.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const ROOT_CONTENT = 'Suraksha sampled frame storage v1\n'
const ADMIN = {
  organization: 'Private maintenance fixture',
  email: 'secret-backup@example.test',
  password: 'not-a-real-password-only-fixture-2026',
}
const SESSION = 'private-fixture-session-token'
const FEED = `suraksha_feed_${randomToken()}`
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const shaFile = async (path) => digest(await readFile(path))

async function directory(t, beforeCleanup = () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'suraksha-maintenance-test-'))
  t.after(async () => {
    await beforeCleanup()
    await rm(root, { recursive: true, force: true })
  })
  return root
}
async function fixture(t, { keepOpen = false } = {}) {
  let database
  const root = await directory(t, () => {
    if (database?.isOpen) database.close()
  })
  const source = join(root, 'source')
  await mkdir(source)
  const databasePath = join(source, 'original.sqlite')
  database = openDatabase(databasePath)
  const ids = await bootstrap(database, ADMIN)
  const siteId = randomUUID(),
    sourceId = randomUUID(),
    captureId = randomUUID(),
    frameId = randomUUID()
  const now = new Date().toISOString()
  const expiry = '2100-01-01T00:00:00.000Z'
  database
    .prepare(
      'INSERT INTO sites (id,workspace_id,name,normalized_name,region,created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      siteId,
      ids.workspaceId,
      'Sensitive site label',
      'sensitive site label',
      'Private region',
      now,
    )
  database
    .prepare('INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(
      sourceId,
      siteId,
      'Sensitive camera label',
      'sensitive camera label',
      'browser_camera',
      ids.userId,
      now,
    )
  database
    .prepare(
      `INSERT INTO captures (id, workspace_id, site_id, source_id, created_by, state, frame_count, total_bytes, started_at, deadline_at, expires_at, finished_at, close_reason, created_at)
    VALUES (?, ?, ?, ?, ?, 'closed', 1, ?, ?, ?, ?, ?, 'user_stopped', ?)`,
    )
    .run(
      captureId,
      ids.workspaceId,
      siteId,
      sourceId,
      ids.userId,
      PNG.length,
      now,
      now,
      expiry,
      now,
      now,
    )
  database
    .prepare('INSERT INTO capture_frames VALUES (?, ?, 1, ?, ?, 1, 1, ?, ?)')
    .run(frameId, captureId, digest(PNG), PNG.length, now, now)
  database
    .prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)')
    .run(
      hashToken(SESSION),
      ids.userId,
      ids.workspaceId,
      'fixture-csrf-secret',
      Date.now(),
      Date.now() + 600000,
    )
  const integrationId = randomUUID(),
    reportId = randomUUID()
  database
    .prepare(
      `INSERT INTO integrations
    (id, workspace_id, site_id, source_id, created_by, name, purpose, kind, token_hash, created_at, last_received_at)
    VALUES (?, ?, ?, ?, ?, 'Private feed label', 'Authorized fixture event intake', 'operations', ?, ?, ?)`,
    )
    .run(integrationId, ids.workspaceId, siteId, sourceId, ids.userId, hashToken(FEED), now, now)
  database
    .prepare(
      `INSERT INTO external_reports
    (id, workspace_id, site_id, source_id, integration_id, external_id, type, occurred_at, received_at, summary, body_digest)
    VALUES (?, ?, ?, ?, ?, 'fixture-1', 'equipment_alarm', ?, ?, 'Private report text', ?)`,
    )
    .run(
      reportId,
      ids.workspaceId,
      siteId,
      sourceId,
      integrationId,
      now,
      now,
      digest('private-body'),
    )
  database
    .prepare('INSERT INTO network_sources VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(
      randomUUID(),
      ids.workspaceId,
      siteId,
      'Network recovery fixture',
      'network recovery fixture',
      'rtsp://10.23.45.1/private-camera-path',
      'Authorized recovery evaluation only.',
      ids.userId,
      now,
    )
  const records = {}
  for (const table of [
    'organizations',
    'workspaces',
    'users',
    'memberships',
    'sites',
    'sources',
    'network_sources',
    'captures',
    'capture_frames',
    'integrations',
    'external_reports',
    'audit',
  ])
    records[table] = database.prepare(`SELECT * FROM ${table}`).all()
  if (!keepOpen) database.close()

  const media = join(source, 'sampled-frames')
  await mkdir(join(media, captureId), { recursive: true })
  await writeFile(join(media, '.suraksha-sampled-frames-root'), ROOT_CONTENT)
  await writeFile(join(media, captureId, '.suraksha-capture'), captureId)
  const framePath = join(media, captureId, `${frameId}.png`)
  await writeFile(framePath, PNG)
  const output = join(root, 'backup')
  const backup = () => backupInstallation({ databasePath, output, confirmServiceStopped: true })
  return {
    root,
    source,
    databasePath,
    database,
    ids,
    siteId,
    sourceId,
    captureId,
    frameId,
    integrationId,
    reportId,
    framePath,
    output,
    backup,
    records,
    expiry,
  }
}
async function assertClean(f, target = f.output) {
  assert.equal(
    (await readdir(f.root)).some((name) => name.startsWith('.suraksha-maintenance-')),
    false,
  )
  await assert.rejects(readFile(join(f.source, INSTALLATION_LOCK_NAME)), { code: 'ENOENT' })
  await assert.rejects(readFile(join(target, 'manifest.json')), { code: 'ENOENT' })
}
async function addLiveSegment(f) {
  const runId = randomUUID()
  const segmentId = randomUUID()
  const fileName = `suraksha-live-${randomUUID()}-000000.mkv`
  const bytes = Buffer.from('offline-live-source-segment')
  const at = new Date().toISOString()
  const database = new DatabaseSync(f.databasePath)
  database
    .prepare(
      `INSERT INTO live_runs
       (id,workspace_id,site_id,source_id,created_by,purpose,detector_version,config_json,state,metrics_json,started_at,stopped_at,reason)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      runId,
      f.ids.workspaceId,
      f.siteId,
      f.sourceId,
      f.ids.userId,
      'Authorized offline live recording fixture.',
      'semantic-test-v1',
      JSON.stringify({ cadenceMs: 250, polygon: [], recordingAuthorized: true }),
      'completed',
      '{}',
      at,
      at,
      'operator_stop',
    )
  database
    .prepare(
      `INSERT INTO live_segments
       (id,run_id,workspace_id,site_id,segment_index,file_name,bytes,sha256,started_at,ended_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      segmentId,
      runId,
      f.ids.workspaceId,
      f.siteId,
      0,
      fileName,
      bytes.length,
      digest(bytes),
      at,
      at,
    )
  database.close()
  const filePath = join(f.source, 'live-recordings', runId, fileName)
  await mkdir(join(f.source, 'live-recordings', runId), { recursive: true })
  await writeFile(filePath, bytes)
  return { runId, segmentId, fileName, filePath, bytes }
}
async function makeManualBackupWithLive(f, live) {
  const backup = join(f.root, 'manual-live-backup')
  await mkdir(join(backup, 'sampled-frames', f.captureId), { recursive: true })
  await mkdir(join(backup, 'live-recordings', live.runId), { recursive: true })
  const sourceDatabase = new DatabaseSync(f.databasePath, { readOnly: true })
  await sqliteBackup(sourceDatabase, join(backup, 'suraksha.sqlite'))
  sourceDatabase.close()
  const standalone = new DatabaseSync(join(backup, 'suraksha.sqlite'))
  standalone.exec('PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL;')
  standalone.close()
  await writeFile(join(backup, 'sampled-frames', '.suraksha-sampled-frames-root'), ROOT_CONTENT)
  await writeFile(join(backup, 'sampled-frames', f.captureId, '.suraksha-capture'), f.captureId)
  await cp(f.framePath, join(backup, 'sampled-frames', f.captureId, `${f.frameId}.png`))
  await cp(live.filePath, join(backup, 'live-recordings', live.runId, live.fileName))
  const paths = [
    'suraksha.sqlite',
    'sampled-frames/.suraksha-sampled-frames-root',
    `sampled-frames/${f.captureId}/.suraksha-capture`,
    `sampled-frames/${f.captureId}/${f.frameId}.png`,
    ['live-recordings', live.runId, live.fileName].join('/'),
  ]
  const files = []
  for (const path of paths) {
    const bytes = await readFile(join(backup, path))
    files.push({ path, bytes: bytes.length, sha256: digest(bytes) })
  }
  await writeFile(
    join(backup, 'manifest.json'),
    JSON.stringify(
      {
        format: 'suraksha-offline-backup',
        version: 1,
        schemaVersion: SCHEMA_VERSION,
        createdAt: new Date().toISOString(),
        files,
      },
      null,
      2,
    ),
  )
  return backup
}
async function updateManifest(root, mutate) {
  const path = join(root, 'manifest.json')
  const value = JSON.parse(await readFile(path, 'utf8'))
  mutate(value)
  await writeFile(path, JSON.stringify(value))
}
async function rehashDatabase(root) {
  const bytes = await readFile(join(root, 'suraksha.sqlite'))
  await updateManifest(root, (manifest) =>
    Object.assign(
      manifest.files.find((file) => file.path === 'suraksha.sqlite'),
      { bytes: bytes.length, sha256: digest(bytes) },
    ),
  )
}
function cli(script, args, env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 30000,
  })
}
function secretFree(result) {
  for (const secret of [
    ADMIN.organization,
    ADMIN.email,
    ADMIN.password,
    SESSION,
    FEED,
    'Private report text',
    'Sensitive site label',
    'Sensitive camera label',
    'private-camera-path',
    PNG.toString('base64'),
  ])
    assert.ok(!`${result.stdout}${result.stderr}`.includes(secret))
  assert.doesNotMatch(result.stderr, /\bat .*\(.*:\d+:\d+\)/)
}

test('offline round trip preserves accounts/reports/closed frames and expiry, invalidates sessions and feed credentials, and never changes source', async (t) => {
  const f = await fixture(t)
  const before = await shaFile(f.databasePath)
  const sourceEntries = await readdir(f.source)
  const result = await f.backup()
  assert.deepEqual(result, { frames: 1, files: 4 })
  assert.equal(await shaFile(f.databasePath), before)
  assert.deepEqual(await readdir(f.source), sourceEntries)
  assert.equal(await shaFile(f.framePath), digest(PNG))
  const manifest = JSON.parse(await readFile(join(f.output, 'manifest.json'), 'utf8'))
  assert.equal(manifest.schemaVersion, SCHEMA_VERSION)
  const backupDatabase = new DatabaseSync(join(f.output, 'suraksha.sqlite'), { readOnly: true })
  assert.equal(
    backupDatabase.prepare('SELECT token_hash FROM integrations').get().token_hash,
    hashToken(FEED),
  )
  assert.equal(backupDatabase.prepare('SELECT revoked_at FROM integrations').get().revoked_at, null)
  assert.equal(backupDatabase.prepare('SELECT count(*) AS n FROM sessions').get().n, 1)
  backupDatabase.close()
  const restored = join(f.root, 'restored')
  const restoration = await restoreInstallation({ backupDirectory: f.output, output: restored })
  assert.deepEqual(restoration, {
    frames: 1,
    sessionsInvalidated: 1,
    integrationsRevoked: 1,
    auditEvents: 1,
  })
  assert.deepEqual((await readdir(restored)).sort(), ['sampled-frames', 'suraksha.sqlite'])
  assert.equal(await shaFile(f.databasePath), before)
  const restoredPath = join(restored, 'suraksha.sqlite')
  const database = new DatabaseSync(restoredPath, { readOnly: true })
  try {
    for (const table of Object.keys(f.records).filter(
      (name) => !['audit', 'integrations'].includes(name),
    ))
      assert.deepEqual(database.prepare(`SELECT * FROM ${table}`).all(), f.records[table])
    const restoredFeed = database.prepare('SELECT * FROM integrations').get()
    assert.equal(typeof restoredFeed.revoked_at, 'string')
    assert.deepEqual({ ...restoredFeed, revoked_at: null }, { ...f.records.integrations[0] })
    assert.equal(database.prepare('SELECT count(*) AS n FROM sessions').get().n, 0)
    assert.equal(database.prepare('SELECT expires_at FROM captures').get().expires_at, f.expiry)
    const audit = database.prepare('SELECT * FROM audit ORDER BY id').all()
    assert.deepEqual(audit.slice(0, -1), f.records.audit)
    assert.equal(audit.at(-1).action, 'installation.restored')
    assert.match(audit.at(-1).details, /not an authenticated restoring operator/)
    assert.match(audit.at(-1).details, /all restored external feed credentials revoked/)
  } finally {
    database.close()
  }
  const worker = new CaptureWorker(join(restored, 'sampled-frames'))
  try {
    assert.deepEqual(
      await worker.run({ op: 'init', knownFrames: { [f.captureId]: [f.frameId] } }),
      { ok: true },
    )
    const frame = await worker.run({
      op: 'read',
      captureId: f.captureId,
      frameId: f.frameId,
      expectedBytes: PNG.length,
      expectedSha256: digest(PNG),
      maxBytes: 524288,
    })
    assert.equal(frame.ok, true)
    assert.equal(digest(frame.bytes), digest(PNG))
  } finally {
    await worker.close()
  }
  const app = createApp({ databasePath: restoredPath })
  try {
    const address = await app.listen(0)
    const base = `http://127.0.0.1:${address.port}`
    const stale = await fetch(`${base}/api/session`, {
      headers: { Cookie: `suraksha_session=${SESSION}` },
    })
    assert.equal((await stale.json()).authenticated, false)
    const denied = await new Promise((resolve, reject) => {
      const request = httpRequest(
        `${base}/api/integrations/${f.integrationId}/reports`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${FEED}`, 'Content-Type': 'application/json' },
        },
        (response) => {
          response.resume()
          response.on('end', () => resolve(response.statusCode))
        },
      )
      request.on('error', reject)
      request.end('{}')
    })
    assert.equal(denied, 401)
    const response = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:5173', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: ADMIN.email, password: ADMIN.password }),
    })
    assert.equal(response.status, 200)
  } finally {
    await app.close()
  }
  await verifyBackup(f.output)
})

test('strict backup verification includes owned live-recording files and rejects a missing segment', async (t) => {
  const f = await fixture(t)
  const live = await addLiveSegment(f)
  const backup = await makeManualBackupWithLive(f, live)
  const verified = await verifyBackup(backup)
  assert.equal(verified.mapping.liveSegments.length, 1)
  assert.equal(
    verified.entries.get(`live-recordings/${live.runId}/${live.fileName}`).bytes,
    live.bytes.length,
  )
  await rm(join(backup, 'live-recordings', live.runId, live.fileName))
  await assert.rejects(verifyBackup(backup))
})

test('backup verification rejects impossible live-segment timestamps before copying media', async (t) => {
  const f = await fixture(t)
  const live = await addLiveSegment(f)
  const database = new DatabaseSync(f.databasePath)
  database
    .prepare(
      "UPDATE live_segments SET started_at='2026-10-27T00:00:02.000Z', ended_at='2026-10-27T00:00:01.000Z'",
    )
    .run()
  database.close()
  const backup = await makeManualBackupWithLive(f, live)
  await assert.rejects(verifyBackup(backup))
  await assert.rejects(
    (async () => {
      const restored = join(f.root, 'invalid-live-restore')
      await restoreInstallation({ backupDirectory: backup, output: restored })
    })(),
  )
  assert.equal(await readFile(live.filePath, 'utf8'), 'offline-live-source-segment')
})

test('backup verification preserves an unindexed live segment and its reconciliation sidecar', async (t) => {
  const f = await fixture(t)
  const live = await addLiveSegment(f)
  const backup = await makeManualBackupWithLive(f, live)
  const orphanFileName = `suraksha-live-${randomUUID()}-000001.mkv`
  const orphanBytes = Buffer.from('unindexed-live-recording')
  const orphanDirectory = join(backup, 'live-recordings', live.runId)
  const orphanMetadata = {
    format: 'suraksha-live-orphan',
    version: 1,
    state: 'unresolved',
    runId: live.runId,
    fileName: orphanFileName,
    bytes: orphanBytes.length,
    sha256: digest(orphanBytes),
    discoveredAt: '2026-10-26T00:00:00.000Z',
    lastSeenAt: '2026-10-26T00:00:00.000Z',
    reason: 'database_metadata_missing_after_recording_publication',
  }
  await writeFile(join(orphanDirectory, orphanFileName), orphanBytes)
  await writeFile(
    join(orphanDirectory, `${orphanFileName}.orphan.json`),
    `${JSON.stringify(orphanMetadata, null, 2)}\n`,
  )
  await updateManifest(backup, (manifest) => {
    for (const path of [
      `live-recordings/${live.runId}/${orphanFileName}`,
      `live-recordings/${live.runId}/${orphanFileName}.orphan.json`,
    ]) {
      const bytes = path.endsWith('.json')
        ? Buffer.from(`${JSON.stringify(orphanMetadata, null, 2)}\n`)
        : orphanBytes
      manifest.files.push({ path, bytes: bytes.length, sha256: digest(bytes) })
    }
  })
  const verified = await verifyBackup(backup)
  assert.equal(verified.mapping.orphanFiles.length, 1)
  assert.equal(verified.mapping.orphanFiles[0].bytes, orphanBytes.length)
  assert.equal(
    verified.mapping.orphanFiles[0].metadataPath,
    `live-recordings/${live.runId}/${orphanFileName}.orphan.json`,
  )
})

test('backup verification rejects malformed orphan timestamps and leaves the source media intact', async (t) => {
  const f = await fixture(t)
  const live = await addLiveSegment(f)
  const backup = await makeManualBackupWithLive(f, live)
  const orphanFileName = `suraksha-live-${randomUUID()}-000001.mkv`
  const orphanBytes = Buffer.from('orphan timestamp fixture')
  const directory = join(backup, 'live-recordings', live.runId)
  const metadata = {
    format: 'suraksha-live-orphan',
    version: 1,
    state: 'unresolved',
    runId: live.runId,
    fileName: orphanFileName,
    bytes: orphanBytes.length,
    sha256: digest(orphanBytes),
    discoveredAt: 'not-a-timestamp',
    lastSeenAt: '2026-10-27T00:00:00.000Z',
    reason: 'fixture',
  }
  await writeFile(join(directory, orphanFileName), orphanBytes)
  await writeFile(join(directory, `${orphanFileName}.orphan.json`), JSON.stringify(metadata))
  await updateManifest(backup, (manifest) => {
    manifest.files.push(
      {
        path: `live-recordings/${live.runId}/${orphanFileName}`,
        bytes: orphanBytes.length,
        sha256: digest(orphanBytes),
      },
      {
        path: `live-recordings/${live.runId}/${orphanFileName}.orphan.json`,
        bytes: Buffer.byteLength(JSON.stringify(metadata)),
        sha256: digest(JSON.stringify(metadata)),
      },
    )
  })
  await assert.rejects(verifyBackup(backup))
  assert.equal(await readFile(live.filePath, 'utf8'), 'offline-live-source-segment')
})

test(
  'offline backup and restore round trip preserves live-recording bytes under the strict tree contract',
  {
    skip:
      process.platform !== 'win32' ? 'Race-safe maintenance publication is Windows-only.' : false,
  },
  async (t) => {
    const f = await fixture(t)
    const live = await addLiveSegment(f)
    const result = await f.backup()
    assert.deepEqual(result, { frames: 1, files: 5 })
    const manifest = JSON.parse(await readFile(join(f.output, 'manifest.json'), 'utf8'))
    assert.ok(
      manifest.files.some((file) => file.path === `live-recordings/${live.runId}/${live.fileName}`),
    )
    assert.ok(manifest.files.every((file) => !file.path.includes('\\')))
    const restored = join(f.root, 'restored-live')
    await restoreInstallation({ backupDirectory: f.output, output: restored })
    assert.deepEqual(
      await readFile(join(restored, 'live-recordings', live.runId, live.fileName)),
      live.bytes,
    )
  },
)

test('built-in SQLite snapshot includes uncheckpointed WAL without changing source DB or WAL', async (t) => {
  const f = await fixture(t, { keepOpen: true })
  const before = await shaFile(f.databasePath)
  const walBefore = await shaFile(`${f.databasePath}-wal`)
  const shmBefore = await shaFile(`${f.databasePath}-shm`)
  await f.backup()
  assert.equal(await shaFile(f.databasePath), before)
  assert.equal(await shaFile(`${f.databasePath}-wal`), walBefore)
  assert.equal(await shaFile(`${f.databasePath}-shm`), shmBefore)
  const database = new DatabaseSync(join(f.output, 'suraksha.sqlite'), { readOnly: true })
  try {
    assert.equal(database.prepare('SELECT count(*) AS n FROM capture_frames').get().n, 1)
  } finally {
    database.close()
  }
  assert.deepEqual((await readdir(f.output)).sort(), [
    'manifest.json',
    'sampled-frames',
    'suraksha.sqlite',
  ])
})

test('backup and restore reject missing, tampered, corrupt, unexpected, traversal and malformed inputs', async (t) => {
  const f = await fixture(t)
  await f.backup()
  const cases = [
    ['missing manifest', async (root) => rm(join(root, 'manifest.json'))],
    ['missing database', async (root) => rm(join(root, 'suraksha.sqlite'))],
    [
      'missing PNG',
      async (root) => rm(join(root, 'sampled-frames', f.captureId, `${f.frameId}.png`)),
    ],
    [
      'tampered PNG',
      async (root) =>
        writeFile(
          join(root, 'sampled-frames', f.captureId, `${f.frameId}.png`),
          Buffer.alloc(PNG.length),
        ),
    ],
    [
      'tampered database',
      async (root) => writeFile(join(root, 'suraksha.sqlite'), 'not-a-database'),
    ],
    [
      'corrupt database with updated checksum',
      async (root) => {
        await writeFile(join(root, 'suraksha.sqlite'), Buffer.alloc(512))
        await rehashDatabase(root)
      },
    ],
    [
      'bad ownership marker',
      async (root) =>
        writeFile(join(root, 'sampled-frames', f.captureId, '.suraksha-capture'), 'not-owned'),
    ],
    [
      'extra file',
      async (root) => writeFile(join(root, 'private-extra.txt'), 'unrelated sentinel'),
    ],
    [
      'extra nested file',
      async (root) =>
        writeFile(join(root, 'sampled-frames', f.captureId, 'extra.txt'), 'unrelated sentinel'),
    ],
    ['extra empty directory', async (root) => mkdir(join(root, 'extra'))],
    ['WAL sidecar', async (root) => writeFile(join(root, 'suraksha.sqlite-wal'), 'untrusted WAL')],
    [
      'path traversal',
      async (root) =>
        updateManifest(root, (manifest) => {
          manifest.files[0].path = '../outside.sqlite'
        }),
    ],
    [
      'absolute path',
      async (root) =>
        updateManifest(root, (manifest) => {
          manifest.files[0].path = f.databasePath
        }),
    ],
    [
      'older schema-3 manifest',
      async (root) =>
        updateManifest(root, (manifest) => {
          manifest.schemaVersion = 3
        }),
    ],
    [
      'unknown manifest key',
      async (root) =>
        updateManifest(root, (manifest) => {
          manifest.payload = 'secret'
        }),
    ],
    [
      'duplicate file',
      async (root) =>
        updateManifest(root, (manifest) => {
          manifest.files.push(manifest.files[0])
        }),
    ],
    [
      'oversized declared frame',
      async (root) =>
        updateManifest(root, (manifest) => {
          manifest.files.find((file) => file.path.endsWith('.png')).bytes =
            MAINTENANCE_LIMITS.frameBytes + 1
        }),
    ],
    [
      'too many entries',
      async (root) =>
        updateManifest(root, (manifest) => {
          manifest.files = Array.from({ length: MAINTENANCE_LIMITS.files + 1 }, () => ({}))
        }),
    ],
    [
      'oversized manifest',
      async (root) =>
        writeFile(join(root, 'manifest.json'), ' '.repeat(MAINTENANCE_LIMITS.manifestBytes + 1)),
    ],
    [
      'oversized PNG',
      async (root) =>
        writeFile(
          join(root, 'sampled-frames', f.captureId, `${f.frameId}.png`),
          Buffer.alloc(MAINTENANCE_LIMITS.frameBytes + 1),
        ),
    ],
    [
      'unsupported schema version',
      async (root) => {
        const db = new DatabaseSync(join(root, 'suraksha.sqlite'))
        db.exec(`PRAGMA user_version=${SCHEMA_VERSION + 1}`)
        db.close()
        await rehashDatabase(root)
      },
    ],
    [
      'unexpected trigger',
      async (root) => {
        const db = new DatabaseSync(join(root, 'suraksha.sqlite'))
        db.exec("CREATE TRIGGER extra AFTER DELETE ON sessions BEGIN SELECT 'secret'; END;")
        db.close()
        await rehashDatabase(root)
      },
    ],
    [
      'foreign key corruption',
      async (root) => {
        const db = new DatabaseSync(join(root, 'suraksha.sqlite'))
        db.exec('PRAGMA foreign_keys=OFF')
        db.prepare('UPDATE sources SET site_id=?').run(randomUUID())
        db.close()
        await rehashDatabase(root)
      },
    ],
    [
      'unsafe capture identifier',
      async (root) => {
        const db = new DatabaseSync(join(root, 'suraksha.sqlite'))
        db.exec('PRAGMA foreign_keys=OFF')
        db.prepare('UPDATE captures SET id=?').run('../escape')
        db.prepare('UPDATE capture_frames SET capture_id=?').run('../escape')
        db.close()
        await rehashDatabase(root)
      },
    ],
  ]
  for (const [name, mutate] of cases)
    await t.test(name, async () => {
      const altered = join(f.root, `altered-${randomUUID()}`)
      const target = join(f.root, `restore-${randomUUID()}`)
      await cp(f.output, altered, { recursive: true })
      await mutate(altered)
      await assert.rejects(restoreInstallation({ backupDirectory: altered, output: target }))
      assert.ok(!(await readdir(f.root)).includes(target.split(/[/\\]/).at(-1)))
      assert.ok(!(await readdir(f.root)).some((path) => path.startsWith('.suraksha-maintenance-')))
      await rm(altered, { recursive: true, force: true })
    })
})

test('invalid PNG header rejected even with matching database and manifest hashes', async (t) => {
  const f = await fixture(t)
  const invalid = Buffer.alloc(PNG.length)
  await writeFile(f.framePath, invalid)
  const database = new DatabaseSync(f.databasePath)
  database.prepare('UPDATE capture_frames SET sha256=?').run(digest(invalid))
  database.close()
  await assert.rejects(f.backup())
  await assertClean(f)
})

test('failed media backup cleans only owned staging and preserves unrelated source and destination siblings', async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.root, 'keep.txt'), 'unrelated destination sibling')
  await writeFile(join(f.source, 'keep.txt'), 'unrelated installation file')
  await rm(f.framePath)
  await assert.rejects(f.backup())
  await assertClean(f)
  assert.equal(await readFile(join(f.root, 'keep.txt'), 'utf8'), 'unrelated destination sibling')
  assert.equal(await readFile(join(f.source, 'keep.txt'), 'utf8'), 'unrelated installation file')
})

test('backup rejects unknown media files, invalid markers and resource oversized database', async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.source, 'sampled-frames', 'unknown.txt'), 'unrelated')
  await assert.rejects(f.backup())
  assert.equal(await readFile(join(f.source, 'sampled-frames', 'unknown.txt'), 'utf8'), 'unrelated')
  await rm(join(f.source, 'sampled-frames', 'unknown.txt'))
  await writeFile(join(f.source, 'sampled-frames', '.suraksha-sampled-frames-root'), 'not ours')
  await assert.rejects(f.backup())
  await assertClean(f)
  const large = join(f.source, 'large.sqlite')
  const handle = await open(large, 'wx')
  await handle.truncate(MAINTENANCE_LIMITS.databaseBytes + 1)
  await handle.close()
  await assert.rejects(
    backupInstallation({ databasePath: large, output: f.output, confirmServiceStopped: true }),
  )
  await assertClean(f)
})

test('backup requires explicit offline confirmation and rejects output within the source installation', async (t) => {
  const f = await fixture(t)
  await assert.rejects(
    backupInstallation({ databasePath: f.databasePath, output: f.output }),
    /confirm-service-stopped/,
  )
  await assert.rejects(
    backupInstallation({
      databasePath: f.databasePath,
      output: join(f.source, 'backup'),
      confirmServiceStopped: true,
    }),
    /outside/,
  )
  await assertClean(f)
})

test('existing files, nonempty directories and empty directories are never overwritten', async (t) => {
  const f = await fixture(t)
  await f.backup()
  for (const kind of ['empty', 'nonempty', 'file']) {
    const target = join(f.root, kind)
    if (kind === 'file') await writeFile(target, 'keep')
    else {
      await mkdir(target)
      if (kind === 'nonempty') await writeFile(join(target, 'keep.txt'), 'keep')
    }
    await assert.rejects(
      restoreInstallation({ backupDirectory: f.output, output: target }),
      /already exists/,
    )
    await assert.rejects(
      backupInstallation({
        databasePath: f.databasePath,
        output: target,
        confirmServiceStopped: true,
      }),
      /already exists/,
    )
    if (kind === 'file') assert.equal(await readFile(target, 'utf8'), 'keep')
    else assert.deepEqual(await readdir(target), kind === 'empty' ? [] : ['keep.txt'])
  }
  await assert.rejects(
    restoreInstallation({ backupDirectory: f.output, output: join(f.output, 'nested') }),
    /outside/,
  )
})

test('Windows publication refuses an empty target created after initial destination validation', async (t) => {
  const f = await fixture(t)
  const abort = new AbortController()
  const observer = (async () => {
    try {
      for await (const event of watch(f.root, { signal: abort.signal })) {
        if (event.filename?.startsWith('.suraksha-maintenance-')) {
          await mkdir(f.output)
          return
        }
      }
    } catch (error) {
      if (error.name !== 'AbortError') throw error
    }
  })()
  try {
    await assert.rejects(f.backup(), /already exists/)
    await observer
  } finally {
    abort.abort()
  }
  assert.deepEqual(await readdir(f.output), [])
  assert.ok(!(await readdir(f.root)).some((path) => path.startsWith('.suraksha-maintenance-')))
  const stage = join(f.root, 'stage')
  await mkdir(stage)
  await writeFile(join(stage, 'keep'), 'owned stage')
  await assert.rejects(publishNewDirectory(stage, f.output), /already exists/)
  assert.equal(await readFile(join(stage, 'keep'), 'utf8'), 'owned stage')
})

test('symlink/junction media, backup roots and destination ancestors are rejected without traversal', async (t) => {
  const f = await fixture(t)
  await f.backup()
  const alias = join(f.root, 'alias')
  await symlink(f.output, alias, 'junction')
  await assert.rejects(
    restoreInstallation({ backupDirectory: alias, output: join(f.root, 'restored') }),
  )
  await assert.rejects(
    backupInstallation({
      databasePath: f.databasePath,
      output: join(alias, 'nested'),
      confirmServiceStopped: true,
    }),
  )
  const media = join(f.output, 'sampled-frames')
  await rename(media, join(f.root, 'held-media'))
  await symlink(join(f.root, 'held-media'), media, 'junction')
  await assert.rejects(
    restoreInstallation({ backupDirectory: f.output, output: join(f.root, 'restored') }),
  )
  assert.equal(
    await readFile(join(f.root, 'held-media', f.captureId, `${f.frameId}.png`), 'base64'),
    PNG.toString('base64'),
  )
  const originalMedia = join(f.source, 'sampled-frames')
  await rename(originalMedia, join(f.root, 'source-held-media'))
  await symlink(join(f.root, 'source-held-media'), originalMedia, 'junction')
  await assert.rejects(
    backupInstallation({
      databasePath: f.databasePath,
      output: join(f.root, 'second-backup'),
      confirmServiceStopped: true,
    }),
  )
})

test('installation directory lock excludes different database names and release never deletes a replacement or unknown lock', async (t) => {
  const root = await directory(t)
  const databasePath = join(root, 'one.sqlite')
  const first = await acquireInstallationLock(databasePath)
  assert.equal(first.path, join(root, INSTALLATION_LOCK_NAME))
  await assert.rejects(acquireInstallationLock(join(root, 'two.sqlite')), /Installation is locked/)
  const old = join(root, 'old-lock')
  await rename(first.path, old)
  const second = await acquireInstallationLock(databasePath)
  assert.equal(await first.release(), false)
  assert.equal(JSON.parse(await readFile(second.path, 'utf8')).pid, process.pid)
  assert.equal(await second.release(), true)
  assert.equal(await second.release(), false)
  await writeFile(join(root, INSTALLATION_LOCK_NAME), 'unknown stale lock')
  await assert.rejects(acquireInstallationLock(databasePath), /Never remove a live or unknown lock/)
  assert.equal(await readFile(join(root, INSTALLATION_LOCK_NAME), 'utf8'), 'unknown stale lock')
})

test('backup, setup and API entry points refuse a busy lock before opening a database or port', async (t) => {
  const f = await fixture(t)
  const before = await shaFile(f.databasePath)
  const lock = await acquireInstallationLock(f.databasePath)
  try {
    await assert.rejects(f.backup(), /Installation is locked/)
    for (const script of ['server/setup.mjs', 'server/index.mjs']) {
      const result = cli(script, [], {
        SURAKSHA_DATABASE_PATH: f.databasePath,
        SURAKSHA_ORGANIZATION: ADMIN.organization,
        SURAKSHA_ADMIN_EMAIL: ADMIN.email,
        SURAKSHA_ADMIN_PASSWORD: ADMIN.password,
      })
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, /Installation is locked/)
      secretFree(result)
    }
    assert.equal(await shaFile(f.databasePath), before)
  } finally {
    await lock.release()
  }
})

test('API startup failures release only their own lock before any port is opened', async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.source, 'sampled-frames', '.suraksha-sampled-frames-root'), 'not owned')
  // Capture readiness is awaited before server.listen, so no API port is bound.
  const result = cli('server/index.mjs', [], { SURAKSHA_DATABASE_PATH: f.databasePath })
  assert.equal(result.status, 1)
  secretFree(result)
  await assert.rejects(readFile(join(f.source, INSTALLATION_LOCK_NAME)), { code: 'ENOENT' })
  const lock = await acquireInstallationLock(f.databasePath)
  assert.equal(await lock.release(), true)
})

test('source schema refusal never migrates, hard links cannot bypass ownership, and journal recovery is never attempted', async (t) => {
  const f = await fixture(t)
  for (const version of [2, 3, 4]) {
    const database = new DatabaseSync(f.databasePath)
    database.exec(`PRAGMA user_version=${version}`)
    database.close()
    const before = await shaFile(f.databasePath)
    await assert.rejects(f.backup(), new RegExp(`schema version ${SCHEMA_VERSION}`))
    assert.equal(await shaFile(f.databasePath), before)
    await assertClean(f)
  }
  const before = await shaFile(f.databasePath)
  const alias = join(f.root, 'hard-linked.sqlite')
  await link(f.databasePath, alias)
  await assert.rejects(f.backup())
  await rm(alias)
  await writeFile(f.databasePath + '-journal', 'must not be recovered by backup')
  await assert.rejects(f.backup(), /rollback journal/)
  assert.equal(
    await readFile(f.databasePath + '-journal', 'utf8'),
    'must not be recovered by backup',
  )
  assert.equal(await shaFile(f.databasePath), before)
  await assertClean(f)
})

test('abnormal process death retains a lock and never automatically steals it', async (t) => {
  const root = await directory(t)
  const path = join(root, 'unused.sqlite')
  // The owned child exits itself; no user process is started or killed.
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { acquireInstallationLock } from './server/installation-lock.mjs'; await acquireInstallationLock(process.argv[1]); process.exit(7);`,
      path,
    ],
    { cwd: ROOT, stdio: 'ignore' },
  )
  const [code] = await once(child, 'exit')
  assert.equal(code, 7)
  await assert.rejects(acquireInstallationLock(path), /Installation is locked/)
  assert.ok((await readFile(join(root, INSTALLATION_LOCK_NAME), 'utf8')).includes('token'))
})

test('CLI strict arguments, backup/restore success, sanitized failures, and setup preflight do not expose secrets', async (t) => {
  const f = await fixture(t)
  for (const [script, args] of [
    ['scripts/backup.mjs', []],
    ['scripts/backup.mjs', ['--output', f.output]],
    ['scripts/backup.mjs', ['--unknown', ADMIN.password]],
    ['scripts/backup.mjs', ['--output', f.output, '--output', f.output]],
    ['scripts/restore.mjs', ['--backup', f.output]],
    ['scripts/restore.mjs', ['--backup', f.output, '--output', join(f.root, 'bad')]],
  ]) {
    const result = cli(script, args)
    assert.equal(result.status, 1)
    secretFree(result)
  }
  for (const script of ['scripts/backup.mjs', 'scripts/restore.mjs']) {
    const help = cli(script, ['--help'])
    assert.equal(help.status, 0)
    assert.match(help.stdout, /Usage:/)
    assert.match(help.stdout, /not signed authenticity/)
    secretFree(help)
  }
  const backed = cli('scripts/backup.mjs', [
    '--database',
    f.databasePath,
    '--output',
    f.output,
    '--confirm-service-stopped',
  ])
  assert.equal(backed.status, 0, backed.stderr)
  assert.match(backed.stdout, /verified and published/)
  secretFree(backed)
  const restored = cli('scripts/restore.mjs', [
    '--backup',
    f.output,
    '--output',
    join(f.root, 'restored'),
  ])
  assert.equal(restored.status, 0, restored.stderr)
  assert.match(restored.stdout, /all sessions invalidated/)
  assert.match(restored.stdout, /expiry is unchanged/)
  secretFree(restored)
  const missing = join(f.root, 'not-created', 'database.sqlite')
  const setup = cli('server/setup.mjs', [], {
    SURAKSHA_DATABASE_PATH: missing,
    SURAKSHA_ORGANIZATION: ADMIN.organization,
    SURAKSHA_ADMIN_EMAIL: ADMIN.email,
    SURAKSHA_ADMIN_PASSWORD: 'short-key',
  })
  assert.equal(setup.status, 1)
  assert.ok(!(await readdir(f.root)).includes('not-created'))
})

test('empty installation without media can round trip, and open captures retain state for startup recovery', async (t) => {
  const root = await directory(t)
  await mkdir(join(root, 'source'))
  const path = join(root, 'source', 'empty.sqlite')
  const database = openDatabase(path)
  database.close()
  await backupInstallation({
    databasePath: path,
    output: join(root, 'backup'),
    confirmServiceStopped: true,
  })
  const result = await restoreInstallation({
    backupDirectory: join(root, 'backup'),
    output: join(root, 'restored'),
  })
  assert.deepEqual(result, {
    frames: 0,
    sessionsInvalidated: 0,
    integrationsRevoked: 0,
    auditEvents: 0,
  })
  const f = await fixture(t)
  const openCapture = new DatabaseSync(f.databasePath)
  openCapture.exec("UPDATE captures SET state='open', finished_at=NULL, close_reason=NULL")
  openCapture.close()
  await f.backup()
  const target = join(f.root, 'restored')
  await restoreInstallation({ backupDirectory: f.output, output: target })
  const restored = new DatabaseSync(join(target, 'suraksha.sqlite'), { readOnly: true })
  try {
    assert.equal(restored.prepare('SELECT state FROM captures').get().state, 'open')
  } finally {
    restored.close()
  }
})
