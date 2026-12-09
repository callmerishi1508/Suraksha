import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectDist, safeFile } from '../desktop/frontend.mjs'
import { assertSafeDirectory } from '../server/installation-lock.mjs'
import { SCHEMA_VERSION } from '../server/database.mjs'
import { YOLOX_MODEL_BYTES, YOLOX_MODEL_SHA256 } from '../server/semantic-detector.mjs'
import { componentInventory } from './lib/component-inventory.mjs'
import { verifyRelease } from './lib/release-verification.mjs'
import {
  assertReleaseInputs,
  assertWindowsReleaseEnvironment,
  PROJECT_ELECTRON_VERSION,
} from './lib/release-policy.mjs'

assertWindowsReleaseEnvironment({
  electronVersion: PROJECT_ELECTRON_VERSION,
})
const root = fileURLToPath(new URL('../', import.meta.url))
const releaseRoot = join(root, 'release')
const output = join(releaseRoot, 'Suraksha-win32-x64')
const markerName = '.suraksha-desktop-build.json'
const owner = 'suraksha-portable-win32-x64-v1'
const runtimeFiles = [
  'main.cjs',
  'preload.cjs',
  'frontend.mjs',
  'security.mjs',
  'installations.mjs',
  'setup.mjs',
  'incident-export.mjs',
]
const distributionFiles = new Set([
  'electron.exe',
  'LICENSE',
  'LICENSES.chromium.html',
  'version',
  'chrome_100_percent.pak',
  'chrome_200_percent.pak',
  'd3dcompiler_47.dll',
  'dxcompiler.dll',
  'dxil.dll',
  'ffmpeg.dll',
  'icudtl.dat',
  'libEGL.dll',
  'libGLESv2.dll',
  'resources.pak',
  'snapshot_blob.bin',
  'v8_context_snapshot.bin',
  'vk_swiftshader.dll',
  'vk_swiftshader_icd.json',
  'vulkan-1.dll',
])
async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}
async function requireOwned(directory) {
  await assertSafeDirectory(directory)
  const marker = await safeFile(join(directory, markerName))
  if (
    (await lstat(marker)).size > 4096 ||
    JSON.parse(await readFile(marker, 'utf8')).owner !== owner
  )
    throw new Error('Refusing to replace an unowned release directory.')
}
await assertSafeDirectory(releaseRoot, { allowMissing: true })
if (await exists(output)) await requireOwned(output)
const electronRoot = join(root, 'node_modules', 'electron', 'dist')
const electronVersion = (await readFile(join(electronRoot, 'version'), 'utf8'))
  .trim()
  .replace(/^v/, '')
assertWindowsReleaseEnvironment({ electronVersion })
await safeFile(join(electronRoot, 'electron.exe'))
const semanticModelSource = join(
  root,
  '.local',
  'models',
  'opencv-yolox',
  'object_detection_yolox_2022nov.onnx',
)
const semanticModelBytes = await readFile(semanticModelSource)
if (
  semanticModelBytes.length !== YOLOX_MODEL_BYTES ||
  createHash('sha256').update(semanticModelBytes).digest('hex') !== YOLOX_MODEL_SHA256
)
  throw new Error('The installed semantic model is missing or fails its registered hash.')
const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const lockBytes = await readFile(join(root, 'package-lock.json'))
const lockfile = JSON.parse(lockBytes)
const runtimeReport = spawnSync(
  join(electronRoot, 'electron.exe'),
  ['-p', 'JSON.stringify(process.versions)'],
  {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 15_000,
  },
)
if (runtimeReport.status !== 0) throw new Error('Unable to measure the packaged Electron runtime.')
const versions = JSON.parse(runtimeReport.stdout.trim())
if (versions.electron !== electronVersion)
  throw new Error('Electron runtime report disagrees with distribution version.')
assertReleaseInputs({ packageJson, lockfile, versions, schemaVersion: SCHEMA_VERSION })
const builtAt = new Date().toISOString()
const inventory = componentInventory({
  lockBytes,
  versions,
  generatedAt: builtAt,
  version: packageJson.version,
})
const build = spawnSync(
  process.execPath,
  [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'],
  { cwd: root, stdio: 'inherit' },
)
if (build.status !== 0)
  throw new Error('Compiled frontend build failed; no portable release was replaced.')
const dist = await collectDist(join(root, 'dist'))
await mkdir(releaseRoot, { recursive: true })
const staging = join(releaseRoot, `.desktop-build-${randomUUID()}`)
await mkdir(staging)
async function copy(source, relative) {
  await safeFile(source)
  const destination = join(staging, relative)
  await mkdir(dirname(destination), { recursive: true })
  await copyFile(source, destination)
}
try {
  await writeFile(join(staging, markerName), JSON.stringify({ owner, version: 1 }))
  // Electron's own distribution only, never the application node_modules tree.
  for (const entry of await readdir(electronRoot, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('Unsafe Electron runtime.')
    if (entry.isFile()) {
      if (!distributionFiles.has(entry.name))
        throw new Error('Unexpected Electron distribution file.')
      await copy(
        join(electronRoot, entry.name),
        entry.name === 'electron.exe' ? 'Suraksha.exe' : entry.name,
      )
    } else if (entry.name === 'locales' && entry.isDirectory()) {
      for (const locale of await readdir(join(electronRoot, 'locales'))) {
        if (!/^[A-Za-z0-9_-]+\.pak$/.test(locale)) throw new Error('Unexpected Electron locale.')
        await copy(join(electronRoot, 'locales', locale), `locales/${locale}`)
      }
    } else if (entry.name !== 'resources' || !entry.isDirectory()) {
      throw new Error('Unexpected Electron distribution directory.')
    }
  }
  for (const required of [
    'Suraksha.exe',
    'LICENSE',
    'LICENSES.chromium.html',
    'icudtl.dat',
    'resources.pak',
  ])
    if (!(await exists(join(staging, required)))) throw new Error('Electron runtime is incomplete.')
  for (const file of runtimeFiles)
    await copy(join(root, 'desktop', file), `resources/app/desktop/${file}`)
  // Workers use actual file URLs, so no ASAR and no recursive server directory copy.
  for (const entry of await readdir(join(root, 'server'), { withFileTypes: true })) {
    if (entry.isFile() && /^[A-Za-z0-9_-]+\.mjs$/.test(entry.name))
      await copy(join(root, 'server', entry.name), `resources/app/server/${entry.name}`)
  }
  for (const [relative, file] of dist) await copy(file, `resources/app/dist${relative}`)
  await copy(semanticModelSource, 'resources/app/models/object_detection_yolox_2022nov.onnx')
  await writeFile(
    join(staging, 'resources/app/package.json'),
    JSON.stringify(
      {
        name: 'suraksha-desktop',
        productName: 'SURAKSHA',
        version: packageJson.version,
        private: true,
        type: 'module',
        main: 'desktop/main.cjs',
      },
      null,
      2,
    ) + '\n',
  )
  const files = []
  await writeFile(
    join(staging, 'component-inventory.json'),
    JSON.stringify(inventory, null, 2) + '\n',
  )
  async function hashDirectory(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = `${prefix}${entry.name}`
      if (entry.isSymbolicLink()) throw new Error('Unsafe staged release file.')
      if (entry.isDirectory()) await hashDirectory(join(directory, entry.name), `${relative}/`)
      else if (entry.isFile()) {
        const data = await readFile(join(directory, entry.name))
        files.push({
          path: relative,
          bytes: data.length,
          sha256: createHash('sha256').update(data).digest('hex'),
        })
      } else throw new Error('Unexpected staged release entry.')
    }
  }
  await hashDirectory(staging)
  files.sort((a, b) => a.path.localeCompare(b.path))
  const manifest = {
    manifestVersion: 1,
    product: 'SURAKSHA',
    version: packageJson.version,
    builtAt,
    platform: 'win32',
    arch: 'x64',
    electronVersion,
    schemaVersion: SCHEMA_VERSION,
    executable: 'Suraksha.exe',
    unsigned: true,
    installer: false,
    autoUpdate: false,
    asar: false,
    externalDecoderBundled: false,
    // ffmpeg.dll is Chromium's mandatory built-in codec, not the external ffmpeg.exe decoder.
    fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    hashExcludes: ['build-manifest.json'],
    files,
  }
  await writeFile(join(staging, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  // Refuse publication before replacing the previous owned artifact if any
  // staged file, hash, path or exact inventory fails offline verification.
  await verifyRelease(staging)
  let previous = null
  if (await exists(output)) {
    await requireOwned(output)
    previous = join(releaseRoot, `.desktop-build-old-${randomUUID()}`)
    await rename(output, previous)
  }
  try {
    await rename(staging, output)
  } catch (error) {
    if (previous) await rename(previous, output)
    throw error
  }
  if (previous) {
    await requireOwned(previous)
    await rm(previous, { recursive: true })
  }
  process.stdout.write(
    `Unsigned portable desktop: ${resolve(output, 'Suraksha.exe')}\nElectron ${electronVersion}; ${manifest.fileCount} hashed files; ${manifest.totalBytes} bytes (excluding manifest).\nKeep the whole folder together. No installer, Node installation or dev server is required.\n`,
  )
} catch (error) {
  if (await exists(staging)) {
    await requireOwned(staging)
    await rm(staging, { recursive: true })
  }
  throw error
}
