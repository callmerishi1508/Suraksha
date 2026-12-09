import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { startServer } from '../server/index.mjs'
import { acquireInstallationLock, INSTALLATION_LOCK_NAME } from '../server/installation-lock.mjs'
import { backupInstallation, verifyBackup } from '../server/maintenance.mjs'
import { bootstrap, evidenceIntegrityViolations, openDatabase } from '../server/database.mjs'

async function fixture(t) {
  const root = await mkdtemp(
    join(fileURLToPath(new URL('../server/', import.meta.url)), '.api-test-lifecycle-'),
  )
  const source = join(root, 'installation')
  await mkdir(source)
  const cleanups = []
  t.after(async () => {
    try {
      for (const cleanup of cleanups.reverse()) await cleanup()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  return { root, source, cleanups, databasePath: join(source, 'suraksha.sqlite') }
}

test('API startup holds the installation lock until close; backup then succeeds offline', async (t) => {
  const f = await fixture(t)
  const app = await startServer({ SURAKSHA_DATABASE_PATH: f.databasePath }, { port: 0 })
  f.cleanups.push(() => app.close())
  assert.ok((await lstat(join(f.source, INSTALLATION_LOCK_NAME))).isFile())
  const address = app.server.address()
  const response = await fetch(`http://127.0.0.1:${address.port}/api/session`)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).setupRequired, true)
  const output = join(f.root, 'backup')
  await assert.rejects(
    backupInstallation({ databasePath: f.databasePath, output, confirmServiceStopped: true }),
    /Installation is locked/,
  )
  await Promise.all([app.close(), app.close()])
  await assert.rejects(lstat(join(f.source, INSTALLATION_LOCK_NAME)), { code: 'ENOENT' })
  await backupInstallation({ databasePath: f.databasePath, output, confirmServiceStopped: true })
  assert.equal((await verifyBackup(output)).mapping.frames.length, 0)
})

test('failed bind on an isolated occupied port closes storage before releasing its lock', async (t) => {
  const f = await fixture(t)
  const blocker = createServer()
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve))
  f.cleanups.push(() => new Promise((resolve) => blocker.close(resolve)))
  await assert.rejects(
    startServer({ SURAKSHA_DATABASE_PATH: f.databasePath }, { port: blocker.address().port }),
    { code: 'EADDRINUSE' },
  )
  const lock = await acquireInstallationLock(f.databasePath)
  assert.equal(await lock.release(), true)
})

test('unsupported schema startup fails without retaining a lock or altering its version', async (t) => {
  const f = await fixture(t)
  const database = new DatabaseSync(f.databasePath)
  database.exec('PRAGMA user_version = 11')
  database.close()
  await assert.rejects(startServer({ SURAKSHA_DATABASE_PATH: f.databasePath }, { port: 0 }))
  const lock = await acquireInstallationLock(f.databasePath)
  assert.equal(await lock.release(), true)
  const reopened = new DatabaseSync(f.databasePath, { readOnly: true })
  try {
    assert.equal(reopened.prepare('PRAGMA user_version').get().user_version, 11)
  } finally {
    reopened.close()
  }
})

test('schema-valid but corrupt database fails startup integrity validation and releases its lock', async (t) => {
  const f = await fixture(t)
  const database = openDatabase(f.databasePath)
  await bootstrap(database, {
    organization: 'Integrity Test Organization',
    email: 'integrity@example.test',
    password: 'test-only-password-2026',
  })
  const workspaceId = database.prepare('SELECT id FROM workspaces LIMIT 1').get().id
  database.close()

  const corrupted = new DatabaseSync(f.databasePath)
  corrupted.exec('PRAGMA ignore_check_constraints = ON')
  corrupted
    .prepare(
      'INSERT INTO sites (id, workspace_id, name, normalized_name, region, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      '00000000-0000-4000-8000-000000000001',
      workspaceId,
      'Corrupt site',
      'corrupt site',
      'x',
      new Date().toISOString(),
    )
  corrupted.close()

  await assert.rejects(
    startServer({ SURAKSHA_DATABASE_PATH: f.databasePath }, { port: 0 }),
    /Database (?:quick_check|integrity_check) failed integrity validation\./,
  )
  const lock = await acquireInstallationLock(f.databasePath)
  assert.equal(await lock.release(), true)
})

test('failed schema 11 migration rolls back atomically and preserves the pre-migration file', async (t) => {
  const f = await fixture(t)
  const database = openDatabase(f.databasePath)
  await bootstrap(database, {
    organization: 'Migration Atomicity Test',
    email: 'migration-atomicity@example.test',
    password: 'migration-atomicity-password-2026',
  })
  database.exec(
    `DROP TRIGGER live_runs_retention_snapshot_immutable;
     DROP INDEX live_segments_retention;
     ALTER TABLE sites DROP COLUMN live_recording_retention_ms;
     ALTER TABLE live_runs DROP COLUMN recording_retention_ms;
     ALTER TABLE live_segments DROP COLUMN purged_at;
     ALTER TABLE live_segments DROP COLUMN media_state;
     ALTER TABLE live_segments DROP COLUMN expires_at;
     PRAGMA user_version=10;
     ALTER TABLE sites ADD COLUMN live_recording_retention_ms INTEGER;
     PRAGMA user_version=10;`,
  )
  database.close()
  const before = await import('node:fs/promises').then(({ readFile }) => readFile(f.databasePath))
  assert.throws(
    () => openDatabase(f.databasePath),
    /duplicate column name: live_recording_retention_ms/,
  )
  const after = await import('node:fs/promises').then(({ readFile }) => readFile(f.databasePath))
  assert.deepEqual(after, before)
  const unchanged = new DatabaseSync(f.databasePath, { readOnly: true })
  try {
    assert.equal(unchanged.prepare('PRAGMA user_version').get().user_version, 10)
    assert.ok(
      unchanged
        .prepare('PRAGMA table_info(sites)')
        .all()
        .some((column) => column.name === 'live_recording_retention_ms'),
    )
  } finally {
    unchanged.close()
  }
  const lock = await acquireInstallationLock(f.databasePath)
  assert.equal(await lock.release(), true)
})

test('startup fails closed when a live situation points to an event from another run', async (t) => {
  const f = await fixture(t)
  const database = openDatabase(f.databasePath)
  const ids = await bootstrap(database, {
    organization: 'Evidence Relationship Test',
    email: 'evidence-relationship@example.test',
    password: 'evidence-relationship-password-2026',
  })
  const siteId = '00000000-0000-4000-8000-000000000010'
  const sourceId = '00000000-0000-4000-8000-000000000011'
  const runOne = '00000000-0000-4000-8000-000000000012'
  const runTwo = '00000000-0000-4000-8000-000000000013'
  const eventId = '00000000-0000-4000-8000-000000000014'
  const situationId = '00000000-0000-4000-8000-000000000015'
  const at = new Date().toISOString()
  database
    .prepare(
      'INSERT INTO sites(id,workspace_id,name,normalized_name,region,created_at) VALUES(?,?,?,?,?,?)',
    )
    .run(siteId, ids.workspaceId, 'Evidence site', 'evidence site', 'Test region', at)
  database
    .prepare(
      'INSERT INTO sources(id,site_id,name,normalized_name,kind,created_by,created_at) VALUES(?,?,?,?,?,?,?)',
    )
    .run(sourceId, siteId, 'Evidence source', 'evidence source', 'browser_camera', ids.userId, at)
  for (const id of [runOne, runTwo])
    database
      .prepare(
        `INSERT INTO live_runs
        (id,workspace_id,site_id,source_id,created_by,purpose,detector_version,config_json,state,metrics_json,started_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        ids.workspaceId,
        siteId,
        sourceId,
        ids.userId,
        'Evidence relationship fixture run.',
        'test-v1',
        '{}',
        'completed',
        '{}',
        at,
      )
  database
    .prepare(
      `INSERT INTO live_events
      (id,run_id,workspace_id,site_id,source_id,event_index,kind,occurred_at,payload_json,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(eventId, runOne, ids.workspaceId, siteId, sourceId, 0, 'live_zone_entry', at, '{}', at)
  database
    .prepare(
      'INSERT INTO live_situations(id,run_id,event_id,workspace_id,site_id) VALUES(?,?,?,?,?)',
    )
    .run(situationId, runTwo, eventId, ids.workspaceId, siteId)
  assert.equal(evidenceIntegrityViolations(database), 1)
  database.close()
  assert.throws(() => openDatabase(f.databasePath), /evidence relationship integrity/)
  const lock = await acquireInstallationLock(f.databasePath)
  assert.equal(await lock.release(), true)
})
