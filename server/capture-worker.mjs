import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, readdir, rename, rm, rmdir, lstat, open, writeFile, statfs } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Worker, isMainThread, parentPort } from 'node:worker_threads'

const UUID_TEXT = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const UUID = new RegExp(`^${UUID_TEXT}$`)
const FRAME = new RegExp(`^${UUID_TEXT}\\.png$`)
const TEMP = new RegExp(`^\\.${UUID_TEXT}\\.${UUID_TEXT}\\.tmp$`)
const MARKER = '.suraksha-sampled-frames-root'
const OWNER = '.suraksha-capture'
const ROOT_CONTENT = 'Suraksha sampled frame storage v1\n'
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function safeId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error('unsafe id')
  return value
}

function captureDirectory(root, captureId) {
  return join(root, safeId(captureId))
}

// Header validation only, NOT PNG decoding, image authenticity or certified evidence.
export function inspectPng(bytes, maxBytes) {
  bytes = Buffer.from(bytes)
  if (bytes.length < 33 || bytes.length > maxBytes) return { code: 'INVALID_PNG' }
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return { code: 'INVALID_PNG' }
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR')
    return { code: 'INVALID_PNG' }
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (width < 1 || height < 1 || width > 1280 || height > 1280 || width * height > 1280 * 720)
    return { code: 'INVALID_DIMENSIONS' }
  const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
  if (!depths[bytes[25]]?.includes(bytes[24]) || bytes[26] || bytes[27] || bytes[28] > 1)
    return { code: 'INVALID_PNG' }
  return { width, height }
}

async function noSymlinkAncestors(path) {
  for (let current = resolve(path); ; current = dirname(current)) {
    try {
      const info = await lstat(current)
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('unsafe directory')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    if (dirname(current) === current) return
  }
}

async function boundedRead(file, maxBytes) {
  const info = await lstat(file)
  if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes)
    throw new Error('unsafe file')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || opened.size > maxBytes) throw new Error('unsafe file')
    const bytes = Buffer.alloc(maxBytes + 1)
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > maxBytes) throw new Error('oversized file')
    return bytes.subarray(0, length)
  } finally {
    await handle.close()
  }
}

async function ownedRoot(root, create = false) {
  await noSymlinkAncestors(root)
  if (create) await mkdir(root, { recursive: true, mode: 0o700 })
  const marker = join(root, MARKER)
  try {
    if ((await boundedRead(marker, 128)).toString() !== ROOT_CONTENT)
      throw new Error('invalid root')
  } catch (error) {
    if (!create || error.code !== 'ENOENT') throw error
    // Never take ownership of an existing nonempty directory.
    if ((await readdir(root)).length) throw new Error('media root is not empty')
    await writeFile(marker, ROOT_CONTENT, { flag: 'wx', mode: 0o600 })
  }
}

async function ownedCapture(root, captureId, create = false) {
  const directory = captureDirectory(root, captureId)
  if (create) {
    try {
      await mkdir(directory, { mode: 0o700 })
      await writeFile(join(directory, OWNER), captureId, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  const info = await lstat(directory)
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('unsafe capture directory')
  if ((await boundedRead(join(directory, OWNER), 64)).toString() !== captureId)
    throw new Error('unowned capture directory')
  return directory
}

async function removeFrame(root, captureId, frameId) {
  try {
    const directory = await ownedCapture(root, captureId)
    // unlinking a symlink never follows its target; do not traverse any subdirectories.
    await rm(join(directory, `${safeId(frameId)}.png`), { force: true })
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (TEMP.test(entry.name) && entry.name.startsWith(`.${frameId}.`) && !entry.isDirectory())
        await rm(join(directory, entry.name), { force: true })
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return { ok: true }
}

async function removeCapture(root, captureId) {
  let directory
  try {
    directory = await ownedCapture(root, captureId)
  } catch (error) {
    if (error.code === 'ENOENT') {
      // A missing owner marker in an existing directory is NOT an absent capture.
      const exists = await lstat(captureDirectory(root, captureId)).catch(() => null)
      if (!exists) return { ok: true }
    }
    throw error
  }
  const entries = await readdir(directory, { withFileTypes: true })
  // Only files with our generated names are owned. Leave unrelated content alone.
  for (const entry of entries) {
    if ((FRAME.test(entry.name) || TEMP.test(entry.name)) && !entry.isDirectory())
      await rm(join(directory, entry.name), { force: true })
  }
  const remaining = await readdir(directory)
  if (remaining.length === 1 && remaining[0] === OWNER) {
    await rm(join(directory, OWNER))
    await rmdir(directory)
  }
  return { ok: true }
}

async function cleanup(root, knownFrames) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!UUID.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) continue
    let directory
    try {
      directory = await ownedCapture(root, entry.name)
    } catch {
      // Unowned or linked entries belong to the operator, never the sweeper.
      continue
    }
    if (!Object.hasOwn(knownFrames, entry.name)) {
      await removeCapture(root, entry.name)
      continue
    }
    const expected = new Set(knownFrames[entry.name].map((id) => `${safeId(id)}.png`))
    for (const frame of await readdir(directory, { withFileTypes: true })) {
      if (
        !frame.isDirectory() &&
        (TEMP.test(frame.name) || (FRAME.test(frame.name) && !expected.has(frame.name)))
      )
        await rm(join(directory, frame.name), { force: true })
    }
  }
  return { ok: true }
}

async function processTask(root, task) {
  await ownedRoot(root, task.op === 'init')
  if (task.op === 'init') return cleanup(root, task.knownFrames)
  if (task.op === 'health') {
    // No payload scan or write probe. Never expose host paths/volume sizes to a workspace.
    try {
      const stats = await statfs(root, { bigint: true })
      if (stats.bsize <= 0n || stats.bavail < 0n) return { ok: true, volume: 'unmeasured' }
      return {
        ok: true,
        volume: stats.bavail * stats.bsize < 16777216n ? 'low_space' : 'space_available',
      }
    } catch {
      return { ok: true, volume: 'unmeasured' }
    }
  }
  if (task.op === 'inspect' || task.op === 'stage') {
    const bytes = Buffer.from(task.bytes)
    const png = inspectPng(bytes, task.maxBytes)
    if (png.code) return png
    const metadata = {
      ok: true,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      width: png.width,
      height: png.height,
    }
    if (task.op === 'inspect') return metadata
    const directory = await ownedCapture(root, task.captureId, true)
    const frameId = safeId(task.frameId)
    const temporary = join(directory, `.${frameId}.${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
      if (task.delayMs) await new Promise((done) => setTimeout(done, task.delayMs))
      await ownedCapture(root, task.captureId)
      await rename(temporary, join(directory, `${frameId}.png`))
    } finally {
      await rm(temporary, { force: true })
    }
    return metadata
  }
  if (task.op === 'remove-frame') return removeFrame(root, task.captureId, task.frameId)
  if (task.op === 'remove-capture') return removeCapture(root, task.captureId)
  if (task.op === 'read') {
    const directory = await ownedCapture(root, task.captureId)
    const bytes = await boundedRead(join(directory, `${safeId(task.frameId)}.png`), task.maxBytes)
    if (
      bytes.length !== task.expectedBytes ||
      createHash('sha256').update(bytes).digest('hex') !== task.expectedSha256
    )
      return { code: 'CORRUPT' }
    if (inspectPng(bytes, task.maxBytes).code) return { code: 'CORRUPT' }
    return { ok: true, bytes }
  }
  throw new Error('unknown operation')
}

if (!isMainThread) {
  // Parent dispatches exactly one task at a time: no DB, network or native decoder in this worker.
  parentPort.on('message', async ({ id, root, task }) => {
    try {
      parentPort.postMessage({ id, result: await processTask(root, task) })
    } catch {
      parentPort.postMessage({ id, result: { code: 'IO_ERROR' } })
    }
  })
}

export class WorkerBusyError extends Error {
  constructor() {
    super('Capture storage is busy. Try again shortly.')
    this.status = 429
    this.code = 'CAPTURE_BACKPRESSURE'
    this.headers = { 'Retry-After': '1' }
  }
}

export class CaptureWorker {
  constructor(root, { queueLimit = 8 } = {}) {
    this.root = resolve(root)
    this.queueLimit = queueLimit
    this.queue = []
    this.active = null
    this.closed = false
    this.counter = 0
    this.worker = new Worker(new URL('./capture-worker.mjs', import.meta.url), { execArgv: [] })
    this.worker.on('message', (message) => this.#finish(message))
    this.worker.on('error', () => this.#failAll())
    this.worker.on('exit', () => this.#failAll())
  }

  canAccept() {
    return !this.closed && this.queue.length < this.queueLimit
  }

  run(task) {
    if (this.closed) return Promise.reject(new Error('Capture storage is closed.'))
    if (!this.canAccept()) return Promise.reject(new WorkerBusyError())
    return new Promise((resolvePromise, reject) => {
      this.queue.push({ id: ++this.counter, task, resolve: resolvePromise, reject })
      this.#pump()
    })
  }

  #pump() {
    if (this.active || this.closed || !this.queue.length) return
    this.active = this.queue.shift()
    this.worker.postMessage({ id: this.active.id, root: this.root, task: this.active.task })
  }

  #finish(message) {
    if (!this.active || message.id !== this.active.id) return
    const task = this.active
    this.active = null
    task.resolve(message.result)
    this.#pump()
  }

  #failAll() {
    this.closed = true
    const error = new Error('Capture storage worker failed.')
    if (this.active) this.active.reject(error)
    this.active = null
    for (const task of this.queue.splice(0)) task.reject(error)
  }

  async close() {
    this.#failAll()
    await this.worker.terminate()
  }
}
