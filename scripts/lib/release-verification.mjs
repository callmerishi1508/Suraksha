import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { assertSafeDirectory } from '../../server/installation-lock.mjs'

const invalid = () => {
  throw new Error(
    'Release verification failed: invalid manifest, unsafe tree or changed/unlisted files.',
  )
}
const safePath = (path) =>
  typeof path === 'string' &&
  path.length <= 250 &&
  path
    .split('/')
    .every(
      (part) =>
        /^[A-Za-z0-9_.-]+$/.test(part) &&
        !['.', '..', ''].includes(part) &&
        !/[. ]$/.test(part) &&
        !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
    )

async function fileDigest(path, expectedBytes, keepBytes = false) {
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink() || info.size !== expectedBytes) invalid()
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat()
    if (
      !opened.isFile() ||
      opened.ino !== info.ino ||
      opened.dev !== info.dev ||
      opened.size !== info.size
    )
      invalid()
    const hash = createHash('sha256')
    const buffer = Buffer.alloc(64 * 1024)
    const chunks = []
    let bytes = 0
    while (true) {
      const read = await handle.read(buffer, 0, buffer.length, null)
      if (!read.bytesRead) break
      bytes += read.bytesRead
      if (bytes > expectedBytes) invalid()
      const data = buffer.subarray(0, read.bytesRead)
      hash.update(data)
      if (keepBytes) chunks.push(Buffer.from(data))
    }
    const after = await handle.stat()
    const named = await lstat(path)
    if (
      bytes !== expectedBytes ||
      after.size !== info.size ||
      after.mtimeMs !== info.mtimeMs ||
      named.isSymbolicLink() ||
      named.ino !== info.ino ||
      named.dev !== info.dev
    )
      invalid()
    return { sha256: hash.digest('hex'), bytes: keepBytes ? Buffer.concat(chunks) : undefined }
  } finally {
    await handle.close()
  }
}

// Read-only, offline verification. A separately trusted manifest digest can pin
// the inventory; no checksum is represented as a publisher signature.
export async function verifyRelease(directory, { expectedManifestSha256 } = {}) {
  const root = resolve(directory)
  await assertSafeDirectory(root)
  const manifestPath = join(root, 'build-manifest.json')
  const size = (await lstat(manifestPath)).size
  if (
    size < 1 ||
    size > 2 * 1024 * 1024 ||
    (expectedManifestSha256 !== undefined && !/^[a-f0-9]{64}$/.test(expectedManifestSha256))
  )
    invalid()
  const digest = await fileDigest(manifestPath, size, true)
  if (expectedManifestSha256 && digest.sha256 !== expectedManifestSha256) invalid()
  let manifest
  try {
    manifest = JSON.parse(digest.bytes)
  } catch {
    invalid()
  }
  if (
    !manifest ||
    manifest.manifestVersion !== 1 ||
    manifest.product !== 'SURAKSHA' ||
    typeof manifest.version !== 'string' ||
    !manifest.version.length ||
    manifest.platform !== 'win32' ||
    manifest.arch !== 'x64' ||
    typeof manifest.electronVersion !== 'string' ||
    !manifest.electronVersion.length ||
    !Number.isSafeInteger(manifest.schemaVersion) ||
    manifest.schemaVersion < 1 ||
    manifest.executable !== 'Suraksha.exe' ||
    manifest.unsigned !== true ||
    manifest.installer !== false ||
    manifest.autoUpdate !== false ||
    manifest.asar !== false ||
    manifest.externalDecoderBundled !== false ||
    JSON.stringify(manifest.hashExcludes) !== '["build-manifest.json"]' ||
    !Array.isArray(manifest.files) ||
    manifest.files.length < 1 ||
    manifest.files.length > 1000 ||
    manifest.fileCount !== manifest.files.length ||
    !Number.isSafeInteger(manifest.totalBytes) ||
    manifest.totalBytes < 0 ||
    manifest.totalBytes > 2 * 1024 ** 3
  )
    invalid()
  const expected = new Map(),
    names = new Set(),
    directories = new Set()
  let totalBytes = 0
  for (const file of manifest.files) {
    if (
      !file ||
      !safePath(file.path) ||
      file.path.toLowerCase() === 'build-manifest.json' ||
      names.has(file.path.toLowerCase()) ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes < 0 ||
      file.bytes > 512 * 1024 ** 2 ||
      !/^[a-f0-9]{64}$/.test(file.sha256)
    )
      invalid()
    names.add(file.path.toLowerCase())
    expected.set(file.path, file)
    const parts = file.path.split('/')
    for (let index = 1; index < parts.length; index++)
      directories.add(parts.slice(0, index).join('/'))
    totalBytes += file.bytes
  }
  if (!expected.has('Suraksha.exe') || totalBytes !== manifest.totalBytes) invalid()
  const visited = new Set()
  async function walk(path, prefix = '', depth = 0) {
    if (depth > 10) invalid()
    await assertSafeDirectory(path)
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const name = `${prefix}${entry.name}`
      if (entry.isSymbolicLink() || !safePath(name)) invalid()
      if (entry.isDirectory()) {
        if (!directories.has(name)) invalid()
        await walk(join(path, entry.name), `${name}/`, depth + 1)
      } else if (entry.isFile()) {
        if (name === 'build-manifest.json') continue
        const record = expected.get(name)
        if (!record) invalid()
        const file = await fileDigest(join(path, entry.name), record.bytes)
        if (file.sha256 !== record.sha256) invalid()
        visited.add(name)
      } else invalid()
    }
  }
  await walk(root)
  if (visited.size !== expected.size) invalid()
  // Ensure the inventory itself did not change while the artifact was checked.
  if ((await fileDigest(manifestPath, size)).sha256 !== digest.sha256) invalid()
  return {
    verified: true,
    manifestSha256: digest.sha256,
    manifestPinned: Boolean(expectedManifestSha256),
    version: manifest.version,
    builtAt: manifest.builtAt,
    schemaVersion: manifest.schemaVersion,
    files: visited.size,
    bytes: totalBytes,
    publisherAuthenticated: false,
  }
}
