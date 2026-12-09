import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { constants } from 'node:fs'
import { lstat, open, opendir, mkdir, mkdtemp, rename, rm, unlink } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  openDatabase,
  transaction,
  appendAudit,
  evidenceIntegrityViolations,
  SCHEMA_VERSION,
} from './database.mjs'
import { DEFAULT_DATABASE_PATH } from './config.mjs'
import { inspectPng } from './capture-worker.mjs'
import { DEFAULT_LIVE_RECORDER_LIMITS } from './live-recorder.mjs'
import {
  acquireInstallationLock,
  assertSafeDirectory,
  InstallationLockError,
} from './installation-lock.mjs'

export const MAINTENANCE_LIMITS = Object.freeze({
  manifestBytes: 4 * 1024 * 1024,
  databaseBytes: 512 * 1024 * 1024,
  frameBytes: 524288,
  mediaBytes: 512 * 1024 * 1024,
  frames: 10000,
  captures: 10000,
  files: 20002,
})
const DB = 'suraksha.sqlite'
const MANIFEST = 'manifest.json'
const MEDIA = 'sampled-frames'
const LIVE = 'live-recordings'
const ROOT_MARKER = `${MEDIA}/.suraksha-sampled-frames-root`
const ROOT_CONTENT = 'Suraksha sampled frame storage v1\n'
const ORPHAN_META_BYTES = 16 * 1024
// Schema 9 adds the persisted semantic detection/tracking/event/evidence tables
// to the bounded maintenance contract. Keep a generous fixed ceiling for
// sqlite_schema inspection while exact schema equality below rejects unknown
// objects and the database byte/resource limits remain enforced.
const MAX_SCHEMA_OBJECTS = 256
const UUID_TEXT = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const UUID = new RegExp(`^${UUID_TEXT}$`)
const FRAME_PATH = new RegExp(`^${MEDIA}/(${UUID_TEXT})/(${UUID_TEXT})\\.png$`)
const OWNER_PATH = new RegExp(`^${MEDIA}/(${UUID_TEXT})/\\.suraksha-capture$`)
const LIVE_FILE_NAME_TEXT = `suraksha-live-${UUID_TEXT}-(\\d{6})\\.mkv`
const LIVE_FILE_NAME = new RegExp(`^${LIVE_FILE_NAME_TEXT}$`)
const LIVE_PATH = new RegExp(`^${LIVE}/(${UUID_TEXT})/(suraksha-live-${UUID_TEXT}-\\d{6}\\.mkv)$`)
const ORPHAN_FILE_NAME = new RegExp(`^(${LIVE_FILE_NAME_TEXT})\\.orphan\\.json$`)
const ORPHAN_PATH = new RegExp(`^${LIVE}/(${UUID_TEXT})/(${LIVE_FILE_NAME_TEXT})\\.orphan\\.json$`)
const HASH = /^[0-9a-f]{64}$/
const ISO_TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
export const MAINTENANCE_CAVEATS =
  'Sensitive plaintext backup: protect credentials and media. SHA256 detects changes, not signed authenticity; no encryption. Files are flushed, but power-loss/filesystem durability is not guaranteed. Use trusted local directories only.'

export class MaintenanceError extends Error {}
function fail(
  message = 'Backup validation failed: missing, unexpected, unsafe, corrupt or unsupported input.',
) {
  throw new MaintenanceError(message)
}
export function maintenanceErrorMessage(error) {
  return error instanceof MaintenanceError || error instanceof InstallationLockError
    ? error.message
    : 'Operation failed. Check offline status, input integrity, permissions and available disk space. No destination was overwritten.'
}
function exactKeys(value, keys) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === keys.slice().sort().join(',')
  )
}
function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino
}
function timestamp(value) {
  return (
    typeof value === 'string' && ISO_TIMESTAMP.test(value) && Number.isFinite(Date.parse(value))
  )
}
async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}
async function safeFile(path, maximum) {
  await assertSafeDirectory(dirname(path))
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > maximum) fail()
  return info
}
// Bounded blocks only: never read a database or full image into memory.
async function processFile(path, maximum, { destination, expected, headerCheck } = {}) {
  const before = await safeFile(path, maximum)
  const input = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  let output
  try {
    const opened = await input.stat()
    if (!sameFile(before, opened) || opened.size !== before.size) fail()
    if (destination) output = await open(destination, 'wx', 0o600)
    const hash = createHash('sha256')
    const block = Buffer.alloc(64 * 1024)
    const header = Buffer.alloc(33)
    let length = 0
    while (true) {
      const { bytesRead } = await input.read(block, 0, block.length, null)
      if (!bytesRead) break
      if (length + bytesRead > maximum) fail()
      if (length < header.length)
        block.copy(header, length, 0, Math.min(bytesRead, header.length - length))
      hash.update(block.subarray(0, bytesRead))
      if (output) {
        let written = 0
        while (written < bytesRead) {
          const result = await output.write(block, written, bytesRead - written, null)
          if (!result.bytesWritten) fail()
          written += result.bytesWritten
        }
      }
      length += bytesRead
    }
    const after = await input.stat()
    const current = await safeFile(path, maximum)
    if (
      !sameFile(before, current) ||
      length !== before.size ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs
    )
      fail()
    const result = { bytes: length, sha256: hash.digest('hex') }
    if (expected && (result.bytes !== expected.bytes || result.sha256 !== expected.sha256)) fail()
    if (headerCheck) headerCheck(header.subarray(0, Math.min(length, header.length)))
    await output?.sync()
    return result
  } finally {
    await input.close()
    await output?.close()
  }
}
async function smallRead(path, maximum) {
  const info = await safeFile(path, maximum)
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (!sameFile(info, await handle.stat())) fail()
    const bytes = Buffer.alloc(info.size + 1)
    let count = 0
    while (count < bytes.length) {
      const result = await handle.read(bytes, count, bytes.length - count, null)
      if (!result.bytesRead) break
      count += result.bytesRead
    }
    if (count !== info.size || !sameFile(info, await safeFile(path, maximum))) fail()
    return bytes.subarray(0, count).toString('utf8')
  } finally {
    await handle.close()
  }
}
async function writeNew(path, text) {
  const handle = await open(path, 'wx', 0o600)
  try {
    await handle.writeFile(text)
    await handle.sync()
  } finally {
    await handle.close()
  }
}
function pathMaximum(path) {
  if (path === DB) return MAINTENANCE_LIMITS.databaseBytes
  if (path === ROOT_MARKER || OWNER_PATH.test(path)) return 128
  if (FRAME_PATH.test(path)) return MAINTENANCE_LIMITS.frameBytes
  if (LIVE_PATH.test(path)) return DEFAULT_LIVE_RECORDER_LIMITS.maxBytes
  if (ORPHAN_PATH.test(path)) return ORPHAN_META_BYTES
  fail()
}
function schema(database) {
  const size = database
    .prepare('SELECT count(*) AS count, max(length(sql)) AS length FROM sqlite_schema')
    .get()
  if (size.count > MAX_SCHEMA_OBJECTS || size.length > 16000) fail()
  return JSON.stringify(
    database
      .prepare('SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name')
      .all(),
  )
}
let expectedSchema
function validateDatabase(database) {
  database.exec(
    'PRAGMA trusted_schema = OFF; PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY;',
  )
  if (database.limits) database.limits.length = 1024 * 1024
  if (database.prepare('PRAGMA user_version').get().user_version !== SCHEMA_VERSION)
    fail(`Only the exact supported schema version ${SCHEMA_VERSION} can be backed up or restored.`)
  if (!expectedSchema) {
    const reference = openDatabase(':memory:')
    try {
      expectedSchema = schema(reference)
    } finally {
      reference.close()
    }
  }
  if (schema(database) !== expectedSchema)
    fail(`Only the exact supported schema version ${SCHEMA_VERSION} can be backed up or restored.`)
  const pages = database.prepare('PRAGMA page_count').get().page_count
  const size = database.prepare('PRAGMA page_size').get().page_size
  if (pages * size > MAINTENANCE_LIMITS.databaseBytes) fail('Maintenance resource limit exceeded.')
  for (const check of ['quick_check', 'integrity_check']) {
    const rows = database.prepare(`PRAGMA ${check}(1)`).all()
    if (rows.length !== 1 || rows[0][check] !== 'ok') fail()
  }
  if (database.prepare('PRAGMA foreign_key_check').get()) fail()
  if (evidenceIntegrityViolations(database) !== 0)
    fail('Database evidence relationship integrity failed.')
}
function mediaMapping(database) {
  const captures = new Map()
  for (const row of database
    .prepare('SELECT id, frame_count, total_bytes, purged_at FROM captures ORDER BY id')
    .iterate()) {
    if (captures.size >= MAINTENANCE_LIMITS.captures || !UUID.test(row.id))
      fail('Maintenance resource limit or identifier validation failed.')
    captures.set(row.id, { ...row, frames: [] })
  }
  const frames = []
  let bytes = 0
  for (const row of database
    .prepare(
      `SELECT f.id, f.capture_id, f.sha256, f.bytes, f.width, f.height, c.purged_at
    FROM capture_frames f JOIN captures c ON c.id = f.capture_id ORDER BY f.capture_id, f.id`,
    )
    .iterate()) {
    if (
      frames.length >= MAINTENANCE_LIMITS.frames ||
      !UUID.test(row.id) ||
      !UUID.test(row.capture_id) ||
      !HASH.test(row.sha256) ||
      row.purged_at !== null ||
      !Number.isSafeInteger(row.bytes) ||
      row.bytes < 33 ||
      row.bytes > MAINTENANCE_LIMITS.frameBytes ||
      !Number.isInteger(row.width) ||
      !Number.isInteger(row.height) ||
      row.width < 1 ||
      row.height < 1 ||
      row.width > 1280 ||
      row.height > 1280 ||
      row.width * row.height > 1280 * 720
    )
      fail()
    bytes += row.bytes
    if (bytes > MAINTENANCE_LIMITS.mediaBytes) fail('Maintenance resource limit exceeded.')
    row.path = `${MEDIA}/${row.capture_id}/${row.id}.png`
    captures.get(row.capture_id).frames.push(row)
    frames.push(row)
  }
  for (const capture of captures.values()) {
    if (
      capture.frame_count !== capture.frames.length ||
      capture.total_bytes !== capture.frames.reduce((sum, row) => sum + row.bytes, 0)
    )
      fail()
  }
  return { captures, frames, mediaBytes: bytes }
}
function liveMapping(database) {
  const runs = new Set()
  for (const row of database.prepare('SELECT id FROM live_runs ORDER BY id').iterate()) {
    if (runs.size >= MAINTENANCE_LIMITS.captures || !UUID.test(row.id))
      fail('Maintenance resource limit or identifier validation failed.')
    runs.add(row.id)
  }
  const segments = []
  const bytesByRun = new Map()
  let bytes = 0
  for (const row of database
    .prepare(
      `SELECT id,run_id,site_id,segment_index,file_name,bytes,sha256,started_at,ended_at,media_state
        FROM live_segments ORDER BY run_id,segment_index`,
    )
    .iterate()) {
    const match = LIVE_FILE_NAME.exec(row.file_name)
    if (
      segments.length >= MAINTENANCE_LIMITS.files ||
      !UUID.test(row.id) ||
      !UUID.test(row.run_id) ||
      !runs.has(row.run_id) ||
      !Number.isSafeInteger(row.segment_index) ||
      row.segment_index < 0 ||
      row.segment_index > 999999 ||
      !match ||
      Number(match[1]) !== row.segment_index ||
      !Number.isSafeInteger(row.bytes) ||
      row.bytes < 1 ||
      row.bytes > DEFAULT_LIVE_RECORDER_LIMITS.maxBytes ||
      !HASH.test(row.sha256) ||
      !timestamp(row.started_at) ||
      !timestamp(row.ended_at) ||
      Date.parse(row.ended_at) < Date.parse(row.started_at) ||
      !['retained', 'purge_pending', 'purged', 'unavailable'].includes(row.media_state)
    )
      fail()
    const runBytes = (bytesByRun.get(row.run_id) ?? 0) + row.bytes
    if (runBytes > DEFAULT_LIVE_RECORDER_LIMITS.maxBytes)
      fail('Maintenance resource limit exceeded.')
    bytesByRun.set(row.run_id, runBytes)
    bytes += row.bytes
    if (bytes > MAINTENANCE_LIMITS.mediaBytes) fail('Maintenance resource limit exceeded.')
    if (['retained', 'purge_pending'].includes(row.media_state ?? 'retained'))
      segments.push({
        ...row,
        path: `${LIVE}/${row.run_id}/${row.file_name}`,
      })
  }
  return { liveRuns: runs, liveSegments: segments, mediaBytes: bytes }
}
function maintenanceMapping(database) {
  const sampled = mediaMapping(database)
  const live = liveMapping(database)
  if (sampled.mediaBytes + live.mediaBytes > MAINTENANCE_LIMITS.mediaBytes)
    fail('Maintenance resource limit exceeded.')
  return { ...sampled, ...live }
}
function expectedFiles(mapping) {
  const files = new Map([
    [DB, null],
    [ROOT_MARKER, ROOT_CONTENT],
  ])
  for (const frame of mapping.frames) {
    files.set(`${MEDIA}/${frame.capture_id}/.suraksha-capture`, frame.capture_id)
    files.set(frame.path, frame)
  }
  for (const segment of mapping.liveSegments) files.set(segment.path, segment)
  for (const orphan of mapping.orphanFiles ?? []) {
    files.set(orphan.path, orphan)
    files.set(orphan.metadataPath, orphan.metadata)
  }
  return files
}
// Explicitly close every enumeration handle before Windows directory publication.
async function* directoryEntries(path) {
  const directory = await opendir(path)
  try {
    for (let entry; (entry = await directory.read()) !== null;) yield entry
  } finally {
    await directory.close()
  }
}
async function exactTree(root, files, { manifest = false } = {}) {
  await assertSafeDirectory(root)
  const allowed = new Map([...files.keys()].map((path) => [path, 'file']))
  if (manifest) allowed.set(MANIFEST, 'file')
  for (const path of [...allowed.keys()]) {
    const parts = path.split('/')
    while (parts.length > 1) {
      parts.pop()
      allowed.set(parts.join('/'), 'directory')
    }
  }
  let visited = 0
  async function walk(path, prefix = '') {
    for await (const entry of directoryEntries(path)) {
      if (++visited > MAINTENANCE_LIMITS.files + MAINTENANCE_LIMITS.captures + 2)
        fail('Maintenance resource limit exceeded.')
      const name = prefix ? `${prefix}/${entry.name}` : entry.name
      const kind = allowed.get(name)
      if (
        !kind ||
        entry.isSymbolicLink() ||
        (kind === 'directory' ? !entry.isDirectory() : !entry.isFile())
      )
        fail()
      allowed.delete(name)
      if (kind === 'directory') await walk(join(path, entry.name), name)
      else
        await safeFile(
          join(path, entry.name),
          name === MANIFEST ? MAINTENANCE_LIMITS.manifestBytes : pathMaximum(name),
        )
    }
  }
  await walk(root)
  if (allowed.size) fail()
}
async function validateSourceMedia(root, mapping) {
  if (!(await exists(root))) {
    if (mapping.frames.length) fail()
    return
  }
  await assertSafeDirectory(root)
  const files = new Map([['.suraksha-sampled-frames-root', ROOT_CONTENT]])
  for await (const entry of directoryEntries(root)) {
    if (entry.name === '.suraksha-sampled-frames-root') continue
    const capture = mapping.captures.get(entry.name)
    if (!capture || capture.purged_at !== null || !entry.isDirectory() || entry.isSymbolicLink())
      fail()
    files.set(`${entry.name}/.suraksha-capture`, entry.name)
    for (const frame of capture.frames) files.set(`${entry.name}/${frame.id}.png`, frame)
  }
  // Reuse strict tree checking with paths rooted at the installation, without
  // examining unrelated installation files or accepting untracked media.
  await assertSafeDirectory(root)
  for (const [path, value] of files) {
    if (typeof value === 'string' && (await smallRead(join(root, path), 128)) !== value) fail()
  }
  const expected = new Set(files.keys())
  let count = 0
  async function walk(path, prefix = '') {
    for await (const entry of directoryEntries(path)) {
      if (++count > MAINTENANCE_LIMITS.files + MAINTENANCE_LIMITS.captures) fail()
      const name = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) fail()
      if (!prefix && entry.isDirectory() && mapping.captures.has(entry.name))
        await walk(join(path, entry.name), entry.name)
      else if (!entry.isFile() || !expected.delete(name)) fail()
    }
  }
  await walk(root)
  if (expected.size) fail()
  for (const frame of mapping.frames) if (!files.has(`${frame.capture_id}/${frame.id}.png`)) fail()
}
async function validateLiveMedia(root, mapping) {
  if (!(await exists(root))) {
    if (mapping.liveSegments.length) fail()
    return []
  }
  await assertSafeDirectory(root)
  const expected = new Map(mapping.liveSegments.map((segment) => [segment.path, segment]))
  const orphans = []
  const orphanMediaPaths = new Set()
  let count = 0
  for await (const entry of directoryEntries(root)) {
    if (++count > MAINTENANCE_LIMITS.files + MAINTENANCE_LIMITS.captures)
      fail('Maintenance resource limit exceeded.')
    if (!UUID.test(entry.name) || entry.isSymbolicLink() || !entry.isDirectory()) fail()
    const children = []
    for await (const child of directoryEntries(join(root, entry.name))) children.push(child)
    children.sort(
      (left, right) =>
        Number(ORPHAN_FILE_NAME.test(right.name)) - Number(ORPHAN_FILE_NAME.test(left.name)),
    )
    const knownRun = mapping.liveRuns.has(entry.name)
    const orphanCountBefore = orphans.length
    for (const child of children) {
      if (++count > MAINTENANCE_LIMITS.files + MAINTENANCE_LIMITS.captures)
        fail('Maintenance resource limit exceeded.')
      const path = `${LIVE}/${entry.name}/${child.name}`
      if (child.isSymbolicLink() || !child.isFile()) fail()
      if (expected.has(path)) {
        await safeFile(join(root, entry.name, child.name), pathMaximum(path))
        expected.delete(path)
        continue
      }
      if (orphanMediaPaths.has(path)) {
        await safeFile(join(root, entry.name, child.name), pathMaximum(path))
        continue
      }
      const orphanMatch = ORPHAN_FILE_NAME.exec(child.name)
      if (!orphanMatch) fail()
      const metadataPath = join(root, entry.name, child.name)
      let metadata
      try {
        metadata = JSON.parse(await smallRead(metadataPath, ORPHAN_META_BYTES))
      } catch {
        fail()
      }
      if (
        !exactKeys(metadata, [
          'format',
          'version',
          'state',
          'runId',
          'fileName',
          'bytes',
          'sha256',
          'discoveredAt',
          'lastSeenAt',
          'reason',
        ]) ||
        metadata.format !== 'suraksha-live-orphan' ||
        metadata.version !== 1 ||
        !['unresolved', 'changed'].includes(metadata.state) ||
        metadata.runId !== entry.name ||
        metadata.fileName !== orphanMatch[1] ||
        !LIVE_FILE_NAME.test(metadata.fileName) ||
        !Number.isSafeInteger(metadata.bytes) ||
        metadata.bytes < 1 ||
        metadata.bytes > DEFAULT_LIVE_RECORDER_LIMITS.maxBytes ||
        !HASH.test(metadata.sha256) ||
        !timestamp(metadata.discoveredAt) ||
        !timestamp(metadata.lastSeenAt) ||
        Date.parse(metadata.lastSeenAt) < Date.parse(metadata.discoveredAt) ||
        typeof metadata.reason !== 'string' ||
        metadata.reason.length < 1 ||
        metadata.reason.length > 240
      )
        fail()
      const mediaPath = `${LIVE}/${entry.name}/${metadata.fileName}`
      const mediaRecord = {
        path: mediaPath,
        bytes: metadata.bytes,
        sha256: metadata.sha256,
      }
      await processFile(join(root, entry.name, metadata.fileName), pathMaximum(mediaPath), {
        expected: mediaRecord,
      })
      const metadataRecord = await processFile(metadataPath, ORPHAN_META_BYTES)
      orphans.push({
        ...mediaRecord,
        run_id: entry.name,
        metadataPath: path,
        metadata: metadataRecord,
      })
      orphanMediaPaths.add(mediaPath)
    }
    if (!knownRun && orphans.length === orphanCountBefore) fail()
  }
  if (expected.size) fail()
  const liveBytes = mapping.liveSegments.reduce((sum, segment) => sum + segment.bytes, 0)
  const orphanBytes = orphans.reduce((sum, orphan) => sum + orphan.bytes, 0)
  if (liveBytes + orphanBytes > MAINTENANCE_LIMITS.mediaBytes)
    fail('Maintenance resource limit exceeded.')
  return orphans
}
function pngCheck(frame) {
  return (header) => {
    const png = inspectPng(header, MAINTENANCE_LIMITS.frameBytes)
    if (png.code || png.width !== frame.width || png.height !== frame.height) fail()
  }
}
async function checkPayload(root, mapping, entries, { destination } = {}) {
  const files = expectedFiles(mapping)
  if (entries.size !== files.size) fail()
  if (destination) {
    await mkdir(join(destination, MEDIA), { mode: 0o700 })
    for (const capture of mapping.captures.values())
      if (capture.frames.length) await mkdir(join(destination, MEDIA, capture.id), { mode: 0o700 })
    if (mapping.liveSegments.length || mapping.orphanFiles.length) {
      await mkdir(join(destination, LIVE), { mode: 0o700 })
      for (const runId of new Set([
        ...mapping.liveSegments.map((segment) => segment.run_id),
        ...mapping.orphanFiles.map((orphan) => orphan.run_id),
      ]))
        await mkdir(join(destination, LIVE, runId), { mode: 0o700 })
    }
  }
  for (const [path, value] of files) {
    const record = entries.get(path)
    if (!record) fail()
    if (typeof value === 'string' && (await smallRead(join(root, path), 128)) !== value) fail()
    if (
      value &&
      typeof value === 'object' &&
      (record.sha256 !== value.sha256 || record.bytes !== value.bytes)
    )
      fail()
    await processFile(join(root, path), pathMaximum(path), {
      destination: destination && join(destination, path),
      expected: record,
      headerCheck:
        value && typeof value === 'object' && FRAME_PATH.test(path) ? pngCheck(value) : undefined,
    })
  }
}
export async function verifyBackup(backupDirectory) {
  const root = resolve(backupDirectory)
  await assertSafeDirectory(root)
  let manifest
  try {
    manifest = JSON.parse(await smallRead(join(root, MANIFEST), MAINTENANCE_LIMITS.manifestBytes))
  } catch {
    fail()
  }
  if (
    !exactKeys(manifest, ['format', 'version', 'schemaVersion', 'createdAt', 'files']) ||
    manifest.format !== 'suraksha-offline-backup' ||
    manifest.version !== 1 ||
    manifest.schemaVersion !== SCHEMA_VERSION ||
    typeof manifest.createdAt !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(manifest.createdAt) ||
    !Number.isFinite(Date.parse(manifest.createdAt)) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length > MAINTENANCE_LIMITS.files
  )
    fail()
  const entries = new Map()
  let total = 0
  for (const entry of manifest.files) {
    if (
      !exactKeys(entry, ['path', 'bytes', 'sha256']) ||
      typeof entry.path !== 'string' ||
      entries.has(entry.path) ||
      !Number.isSafeInteger(entry.bytes) ||
      entry.bytes < 1 ||
      entry.bytes > pathMaximum(entry.path) ||
      !HASH.test(entry.sha256)
    )
      fail()
    total += entry.bytes
    if (
      total >
      MAINTENANCE_LIMITS.databaseBytes +
        MAINTENANCE_LIMITS.mediaBytes +
        MAINTENANCE_LIMITS.captures * 128
    )
      fail()
    entries.set(entry.path, entry)
  }
  if (!entries.has(DB) || !entries.has(ROOT_MARKER)) fail()
  await exactTree(root, entries, { manifest: true })
  // Hash before opening SQLite, and require a standalone rollback-journal file.
  await processFile(join(root, DB), MAINTENANCE_LIMITS.databaseBytes, {
    expected: entries.get(DB),
    headerCheck: (header) => {
      if (
        header.toString('ascii', 0, 16) !== 'SQLite format 3\0' ||
        header[18] !== 1 ||
        header[19] !== 1
      )
        fail()
    },
  })
  const database = new DatabaseSync(join(root, DB), { readOnly: true })
  let mapping
  try {
    validateDatabase(database)
    mapping = maintenanceMapping(database)
  } finally {
    database.close()
  }
  mapping.orphanFiles = await validateLiveMedia(join(root, LIVE), mapping)
  await checkPayload(root, mapping, entries)
  return { manifest, entries, mapping }
}
function within(parent, child) {
  const path = relative(parent, child)
  return (
    !path ||
    (path !== '..' &&
      !path.startsWith(`..${sep}`) &&
      !resolve(child).startsWith('\\\\') &&
      !/^[A-Za-z]:/.test(path))
  )
}
async function destinationPath(output, forbiddenRoot) {
  if (typeof output !== 'string' || !output || output.includes('\0'))
    fail('A new output directory is required.')
  // Win32 treats trailing dots/spaces and device/ADS paths specially. Refuse
  // aliases rather than trusting textual containment checks on those names.
  const target = resolve(output)
  if (
    process.platform === 'win32' &&
    (target.startsWith('\\\\') ||
      target
        .slice(3)
        .split(/[\\/]/)
        .some(
          (part) =>
            /[. ]$/.test(part) ||
            /[:<>"|?*]/.test(part) ||
            /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
        ))
  )
    fail('Unsafe output directory.')
  if (within(forbiddenRoot, target))
    fail('Output must be outside the source installation or backup directory.')
  await assertSafeDirectory(dirname(target))
  if (await exists(target))
    fail('Output already exists. Choose a new nonexistent directory; nothing is overwritten.')
  if (process.platform !== 'win32')
    fail('Race-safe new-directory publication currently requires Windows Node.js.')
  return target
}
// On Windows MoveFileEx cannot replace an existing directory (even empty).
// POSIX rename can, so do not silently weaken the no-overwrite contract there.
export async function publishNewDirectory(stage, output) {
  if (process.platform !== 'win32')
    fail('Race-safe new-directory publication currently requires Windows Node.js.')
  // Antivirus/indexers may briefly hold newly verified files on Windows. Each
  // bounded retry repeats safety checks, and the OS rename still cannot replace
  // a directory that races the last check.
  for (let attempt = 0; ; attempt++) {
    await assertSafeDirectory(dirname(output))
    if (await exists(output))
      fail('Output already exists. Choose a new nonexistent directory; nothing is overwritten.')
    try {
      await rename(stage, output)
      return
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 5) throw error
      await delay(25 * 2 ** attempt)
    }
  }
}
async function staging(output, callback) {
  const owned = await mkdtemp(join(dirname(output), '.suraksha-maintenance-'))
  const identity = await lstat(owned)
  const stage = join(owned, 'payload')
  try {
    await mkdir(stage, { mode: 0o700 })
    const result = await callback(stage)
    await publishNewDirectory(stage, output)
    return result
  } finally {
    // Never recursively clean a caller-supplied path or a replaced temporary root.
    await assertSafeDirectory(dirname(owned))
    const current = await lstat(owned)
    if (current.isDirectory() && !current.isSymbolicLink() && sameFile(identity, current))
      await rm(owned, { recursive: true, force: true })
  }
}
async function standaloneDatabase(path) {
  const database = new DatabaseSync(path)
  try {
    database.exec('PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL;')
    validateDatabase(database)
  } finally {
    database.close()
  }
  const handle = await open(path, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}
export async function backupInstallation({
  databasePath = DEFAULT_DATABASE_PATH,
  output,
  confirmServiceStopped = false,
} = {}) {
  if (confirmServiceStopped !== true)
    fail(
      'Stop the service, then explicitly pass --confirm-service-stopped. Locks cannot detect older APIs or external SQLite writers.',
    )
  if (databasePath === ':memory:') fail('A file database is required.')
  const source = resolve(databasePath)
  await safeFile(source, MAINTENANCE_LIMITS.databaseBytes)
  const target = await destinationPath(output, dirname(source))
  const lock = await acquireInstallationLock(source)
  try {
    for (const suffix of ['-wal', '-shm', '-journal'])
      if (await exists(source + suffix))
        await safeFile(source + suffix, MAINTENANCE_LIMITS.databaseBytes)
    return await staging(target, async (stage) => {
      // Even a readOnly SQLite connection can create/write WAL coordination
      // sidecars. Never do that in the original installation. A checkpointed
      // source uses SQLite's immutable read-only URI. A WAL source is streamed
      // to a private scratch input first (offline confirmation + directory lock
      // are essential), then SQLite backup() snapshots its committed state.
      // The scratch input and its sidecars are never published.
      if (await exists(source + '-journal'))
        fail(
          'A rollback journal is present. Recover the installation with its normal API, stop it cleanly, then retry.',
        )
      let input = pathToFileURL(source).href + '?immutable=1'
      if (await exists(source + '-wal')) {
        const scratch = join(dirname(stage), 'snapshot-input')
        await mkdir(scratch, { mode: 0o700 })
        input = join(scratch, DB)
        const main = await processFile(source, MAINTENANCE_LIMITS.databaseBytes, {
          destination: input,
        })
        const wal = await processFile(source + '-wal', MAINTENANCE_LIMITS.databaseBytes, {
          destination: input + '-wal',
        })
        await processFile(source, MAINTENANCE_LIMITS.databaseBytes, { expected: main })
        await processFile(source + '-wal', MAINTENANCE_LIMITS.databaseBytes, { expected: wal })
      }
      const database = new DatabaseSync(input, { readOnly: true })
      try {
        validateDatabase(database)
        await sqliteBackup(database, join(stage, DB))
      } finally {
        database.close()
      }
      await standaloneDatabase(join(stage, DB))
      const snapshot = new DatabaseSync(join(stage, DB), { readOnly: true })
      let mapping
      try {
        mapping = maintenanceMapping(snapshot)
      } finally {
        snapshot.close()
      }
      await validateSourceMedia(join(dirname(source), MEDIA), mapping)
      mapping.orphanFiles = await validateLiveMedia(join(dirname(source), LIVE), mapping)
      await mkdir(join(stage, MEDIA), { mode: 0o700 })
      await writeNew(join(stage, ROOT_MARKER), ROOT_CONTENT)
      for (const capture of mapping.captures.values())
        if (capture.frames.length) {
          await mkdir(join(stage, MEDIA, capture.id), { mode: 0o700 })
          await writeNew(join(stage, MEDIA, capture.id, '.suraksha-capture'), capture.id)
        }
      for (const frame of mapping.frames)
        await processFile(join(dirname(source), frame.path), MAINTENANCE_LIMITS.frameBytes, {
          destination: join(stage, frame.path),
          expected: frame,
          headerCheck: pngCheck(frame),
        })
      if (mapping.liveSegments.length || mapping.orphanFiles.length) {
        await mkdir(join(stage, LIVE), { mode: 0o700 })
        for (const runId of new Set([
          ...mapping.liveSegments.map((segment) => segment.run_id),
          ...mapping.orphanFiles.map((orphan) => orphan.run_id),
        ]))
          await mkdir(join(stage, LIVE, runId), { mode: 0o700 })
      }
      for (const segment of mapping.liveSegments)
        await processFile(join(dirname(source), segment.path), pathMaximum(segment.path), {
          destination: join(stage, segment.path),
          expected: segment,
        })
      for (const orphan of mapping.orphanFiles) {
        await processFile(join(dirname(source), orphan.path), pathMaximum(orphan.path), {
          destination: join(stage, orphan.path),
          expected: orphan,
        })
        await processFile(
          join(dirname(source), orphan.metadataPath),
          pathMaximum(orphan.metadataPath),
          { destination: join(stage, orphan.metadataPath), expected: orphan.metadata },
        )
      }
      const files = []
      for (const path of expectedFiles(mapping).keys())
        files.push({ path, ...(await processFile(join(stage, path), pathMaximum(path))) })
      const manifest =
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
        ) + '\n'
      if (Buffer.byteLength(manifest) > MAINTENANCE_LIMITS.manifestBytes)
        fail('Maintenance resource limit exceeded.')
      await writeNew(join(stage, MANIFEST), manifest)
      await verifyBackup(stage)
      return { frames: mapping.frames.length, files: files.length }
    })
  } finally {
    await lock.release()
  }
}
export async function restoreInstallation({ backupDirectory, output } = {}) {
  if (typeof backupDirectory !== 'string' || !backupDirectory)
    fail('A backup directory is required.')
  const source = resolve(backupDirectory)
  const target = await destinationPath(output, source)
  const verified = await verifyBackup(source)
  return staging(target, async (stage) => {
    await checkPayload(source, verified.mapping, verified.entries, { destination: stage })
    await writeNew(join(stage, MANIFEST), JSON.stringify(verified.manifest) + '\n')
    await verifyBackup(stage)
    // The backup manifest verified the original bytes. It is NOT a checksum of
    // this deliberately changed installation, so never publish it as one.
    await unlink(join(stage, MANIFEST))
    const database = new DatabaseSync(join(stage, DB))
    let sessionsInvalidated = 0
    let integrationsRevoked = 0
    let auditEvents = 0
    try {
      database.exec(
        'PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF;',
      )
      transaction(database, () => {
        sessionsInvalidated = database.prepare('DELETE FROM sessions').run().changes
        integrationsRevoked = database
          .prepare('UPDATE integrations SET revoked_at = ? WHERE revoked_at IS NULL')
          .run(new Date().toISOString()).changes
        // A required FK needs an existing member; this is explicitly not a
        // claim that that member authenticated or requested the offline restore.
        const members = database
          .prepare(
            `SELECT workspace_id, min(user_id) AS user_id FROM memberships GROUP BY workspace_id`,
          )
          .iterate()
        for (const member of members) {
          if (++auditEvents > MAINTENANCE_LIMITS.captures)
            fail('Maintenance resource limit exceeded.')
          appendAudit(database, {
            workspaceId: member.workspace_id,
            userId: member.user_id,
            occurredAt: new Date().toISOString(),
            actor: 'Offline maintenance (operator not authenticated)',
            action: 'installation.restored',
            target: 'Local installation',
            details:
              'Verified offline backup restored to a new installation; all sessions invalidated and all restored external feed credentials revoked. Actor user reference is an existing workspace member for referential integrity, not an authenticated restoring operator. Capture expiry is unchanged; open captures await startup interruption recovery.',
          })
        }
      })
      validateDatabase(database)
      if (database.prepare('SELECT 1 FROM sessions LIMIT 1').get()) fail()
    } finally {
      database.close()
    }
    await standaloneDatabase(join(stage, DB))
    await exactTree(stage, expectedFiles(verified.mapping))
    for (const frame of verified.mapping.frames)
      await processFile(join(stage, frame.path), MAINTENANCE_LIMITS.frameBytes, {
        expected: frame,
        headerCheck: pngCheck(frame),
      })
    for (const segment of verified.mapping.liveSegments)
      await processFile(join(stage, segment.path), pathMaximum(segment.path), {
        expected: segment,
      })
    for (const orphan of verified.mapping.orphanFiles) {
      await processFile(join(stage, orphan.path), pathMaximum(orphan.path), {
        expected: orphan,
      })
      await processFile(join(stage, orphan.metadataPath), pathMaximum(orphan.metadataPath), {
        expected: orphan.metadata,
      })
    }
    return {
      frames: verified.mapping.frames.length,
      sessionsInvalidated,
      integrationsRevoked,
      auditEvents,
    }
  })
}

export function parseMaintenanceArguments(args, command) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) return { help: true }
  const allowed = new Set(
    command === 'backup'
      ? ['--database', '--output', '--confirm-service-stopped']
      : ['--backup', '--output'],
  )
  const options = {}
  for (let index = 0; index < args.length; index++) {
    const key = args[index]
    if (!allowed.has(key) || Object.hasOwn(options, key))
      fail('Invalid or duplicate arguments. Use --help.')
    if (key === '--confirm-service-stopped') options[key] = true
    else {
      const value = args[++index]
      if (!value || value.startsWith('--') || value.includes('\0'))
        fail('Missing argument value. Use --help.')
      options[key] = value
    }
  }
  if (!options['--output'] || (command === 'restore' && !options['--backup']))
    fail('Required arguments are missing. Use --help.')
  return options
}
