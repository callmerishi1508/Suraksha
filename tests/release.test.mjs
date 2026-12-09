import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { verifyRelease } from '../scripts/lib/release-verification.mjs'
import { componentInventory } from '../scripts/lib/component-inventory.mjs'
import { SCHEMA_VERSION } from '../server/database.mjs'
import {
  assertReleaseInputs,
  assertWindowsReleaseEnvironment,
  PROJECT_ELECTRON_VERSION,
} from '../scripts/lib/release-policy.mjs'

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'suraksha-release-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'resources'))
  const files = []
  for (const [path, contents] of [
    ['Suraksha.exe', 'generated fixture, never executed'],
    ['resources/package.json', '{"synthetic":true}'],
  ]) {
    const bytes = Buffer.from(contents)
    await writeFile(join(root, path), bytes)
    files.push({ path, bytes: bytes.length, sha256: hash(bytes) })
  }
  const manifest = {
    manifestVersion: 1,
    product: 'SURAKSHA',
    version: '0.1.0',
    builtAt: '2026-10-05T00:00:00.000Z',
    platform: 'win32',
    arch: 'x64',
    electronVersion: PROJECT_ELECTRON_VERSION,
    schemaVersion: SCHEMA_VERSION,
    executable: 'Suraksha.exe',
    unsigned: true,
    installer: false,
    autoUpdate: false,
    asar: false,
    externalDecoderBundled: false,
    hashExcludes: ['build-manifest.json'],
    fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    files,
  }
  const save = () => writeFile(join(root, 'build-manifest.json'), JSON.stringify(manifest))
  await save()
  return { root, manifest, save }
}

test('offline verifier checks exact bytes and supports a separately trusted manifest digest without claiming authenticity', async (t) => {
  const f = await fixture(t)
  const digest = hash(await readFile(join(f.root, 'build-manifest.json')))
  const result = await verifyRelease(f.root, { expectedManifestSha256: digest })
  assert.equal(result.verified, true)
  assert.equal(result.manifestPinned, true)
  assert.equal(result.publisherAuthenticated, false)
  assert.equal(result.files, 2)
  assert.equal(result.bytes, f.manifest.totalBytes)
  assert.equal((await verifyRelease(f.root)).manifestPinned, false)
  await assert.rejects(verifyRelease(f.root, { expectedManifestSha256: '0'.repeat(64) }))
})

test('offline verifier requires the explicit unsigned portable release mode', async (t) => {
  for (const [field, value] of [
    ['unsigned', false],
    ['installer', true],
    ['autoUpdate', true],
    ['asar', true],
    ['externalDecoderBundled', true],
  ]) {
    await t.test(`${field}=${value}`, async (t) => {
      const f = await fixture(t)
      f.manifest[field] = value
      await f.save()
      await assert.rejects(verifyRelease(f.root))
    })
  }
})

test('offline verifier rejects changed, missing and unlisted files and unlisted empty directories', async (t) => {
  for (const change of ['changed', 'missing', 'extra', 'directory']) {
    await t.test(change, async (t) => {
      const f = await fixture(t)
      if (change === 'changed')
        await writeFile(join(f.root, 'Suraksha.exe'), 'x'.repeat(f.manifest.files[0].bytes))
      if (change === 'missing') await rm(join(f.root, 'Suraksha.exe'))
      if (change === 'extra') await writeFile(join(f.root, 'unexpected.json'), 'unlisted')
      if (change === 'directory') await mkdir(join(f.root, 'unexpected'))
      await assert.rejects(verifyRelease(f.root))
    })
  }
})

test('offline verifier rejects traversal, Windows alternate streams, case collisions, unsafe excludes and misleading totals', async (t) => {
  const f = await fixture(t)
  const original = structuredClone(f.manifest)
  for (const path of [
    '../outside',
    '/outside',
    'resources\\outside',
    'file:stream',
    'NUL.json',
    'resources/../Suraksha.exe',
    'file.',
  ]) {
    f.manifest.files[1].path = path
    await f.save()
    await assert.rejects(verifyRelease(f.root))
  }
  Object.assign(f.manifest, structuredClone(original))
  f.manifest.files[1].path = 'suraksha.EXE'
  await f.save()
  await assert.rejects(verifyRelease(f.root))
  Object.assign(f.manifest, structuredClone(original))
  f.manifest.hashExcludes.push('Suraksha.exe')
  await f.save()
  await assert.rejects(verifyRelease(f.root))
  Object.assign(f.manifest, structuredClone(original))
  f.manifest.totalBytes++
  await f.save()
  await assert.rejects(verifyRelease(f.root))
})

test('offline verifier refuses directory links even when linked bytes match the inventory', async (t) => {
  const f = await fixture(t)
  const other = await mkdtemp(join(tmpdir(), 'suraksha-release-link-'))
  t.after(() => rm(other, { recursive: true, force: true }))
  await writeFile(
    join(other, 'package.json'),
    await readFile(join(f.root, 'resources', 'package.json')),
  )
  await rm(join(f.root, 'resources'), { recursive: true })
  await symlink(other, join(f.root, 'resources'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(verifyRelease(f.root))
})

test('component inventory exposes unknown licenses and optional/build provenance rather than asserting shipping or clearance', () => {
  const lockBytes = Buffer.from(
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { version: '0.1.0' },
        'node_modules/@example/optional': {
          version: '1.2.3',
          optional: true,
          dev: true,
          license: 'MIT',
          integrity: 'synthetic',
        },
        'node_modules/example': { version: '2.0.0' },
      },
    }),
  )
  const inventory = componentInventory({
    lockBytes,
    versions: { electron: '44.5.1', chrome: 'synthetic', node: '24.21.0' },
    version: '0.1.0',
    generatedAt: '2026-10-05T00:00:00.000Z',
  })
  assert.equal(inventory.lockfileSha256, hash(lockBytes))
  assert.equal(inventory.lockPackageCount, 2)
  assert.equal(inventory.packages[0].name, '@example/optional')
  assert.equal(inventory.packages[0].optional, true)
  assert.equal(inventory.packages[0].development, true)
  assert.equal(inventory.packages[1].declaredLicense, null)
  assert.ok(inventory.limitations.some((item) => item.includes('Not a complete')))
  assert.throws(() => componentInventory({ lockBytes, versions: {}, version: '0.1.0' }))
  assert.throws(() =>
    componentInventory({ lockBytes, versions: inventory.runtimeVersions, version: '0.2.0' }),
  )
})

test('release preflight centralizes the supported Windows runtime and lockfile boundaries', () => {
  assert.doesNotThrow(() =>
    assertWindowsReleaseEnvironment({
      platform: 'win32',
      nodeVersion: '24.21.0',
      electronVersion: PROJECT_ELECTRON_VERSION,
    }),
  )
  for (const input of [
    { platform: 'linux', nodeVersion: '24.21.0', electronVersion: PROJECT_ELECTRON_VERSION },
    { platform: 'win32', nodeVersion: '23.11.0', electronVersion: PROJECT_ELECTRON_VERSION },
    { platform: 'win32', nodeVersion: '24.21.0', electronVersion: '45.0.0' },
  ])
    assert.throws(() => assertWindowsReleaseEnvironment(input))

  const packageJson = { version: '0.1.0' }
  const lockfile = { lockfileVersion: 3, packages: { '': { version: '0.1.0' } } }
  const versions = { electron: PROJECT_ELECTRON_VERSION, chrome: '152.0.0', node: '24.21.0' }
  assert.doesNotThrow(() =>
    assertReleaseInputs({ packageJson, lockfile, versions, schemaVersion: SCHEMA_VERSION }),
  )
  assert.throws(() =>
    assertReleaseInputs({
      packageJson,
      lockfile: { ...lockfile, packages: { '': { version: '0.2.0' } } },
      versions,
      schemaVersion: SCHEMA_VERSION,
    }),
  )
})
