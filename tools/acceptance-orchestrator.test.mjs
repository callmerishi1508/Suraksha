import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AcceptanceOrchestrator,
  classifyCommandResult,
  computeOrchestratorIdentity,
  computeSourceIdentity,
  decorateBrowserInstallResult,
  extractSkipCount,
  resolveProcessInvocation,
  verifyApprovedSource,
} from './acceptance-orchestrator.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const MANIFEST = join(ROOT, 'evaluation/reports/source-traceability-manifest-2026-10-17.json')
const CANDIDATE_MANIFEST = join(
  ROOT,
  'evaluation/reports/source-traceability-manifest-2026-10-24-detached-approval-required.json',
)

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function detachedApproval(root, manifestPath, directory, overrides = {}) {
  const manifestBytes = await readFile(manifestPath)
  const manifest = JSON.parse(manifestBytes)
  const source = await computeSourceIdentity(root, manifest)
  const orchestrator = await computeOrchestratorIdentity(root)
  const approval = {
    approvalArtifactVersion: 1,
    artifactId: 'test-detached-approval',
    status: 'approved',
    scope: 'Current SURAKSHA schema-11 acceptance process only.',
    manifestId: manifest.manifestId,
    manifestSha256: sha256(manifestBytes),
    identity: {
      ...source,
      orchestratorSha256: orchestrator.orchestratorSha256,
    },
    approval: {
      approvedAt: '2026-10-23T00:00:00.000Z',
      approvedBy: 'test source owner',
      statement: 'I approve this exact identity for the current acceptance process only.',
    },
    provenance: {
      kind: 'detached_user_approval',
      notDigitalSignature: true,
      suppliedOutsideCheckout: true,
    },
    ...overrides,
  }
  const path = join(directory, 'detached-approval.json')
  await writeFile(path, `${JSON.stringify(approval, null, 2)}\n`)
  return { path, approval, manifest }
}

test('legacy and pending manifests fail closed without a detached approval artifact', async () => {
  await assert.rejects(
    () => verifyApprovedSource(ROOT, MANIFEST),
    /detached approval artifact path is required/i,
  )
  const candidate = JSON.parse(await readFile(CANDIDATE_MANIFEST, 'utf8'))
  await assert.rejects(
    () => verifyApprovedSource(ROOT, CANDIDATE_MANIFEST),
    /detached approval artifact path is required/i,
  )
  assert.deepEqual(await computeSourceIdentity(ROOT, candidate), {
    fileCount: candidate.sourceTree.fileCount,
    totalBytes: candidate.sourceTree.totalBytes,
    sourceTreeSha256: candidate.sourceTree.sourceTreeSha256,
    packageLockSha256: candidate.componentHashes['package-lock.json'].sha256,
  })
})

test('source identity recomputation is deterministic', async () => {
  const manifest = JSON.parse(await readFile(CANDIDATE_MANIFEST, 'utf8'))
  const first = await computeSourceIdentity(ROOT, manifest)
  const second = await computeSourceIdentity(ROOT, manifest)
  assert.deepEqual(first, second)
})

test('orchestrator identity is portable and deterministic', async () => {
  const first = await computeOrchestratorIdentity(ROOT)
  const second = await computeOrchestratorIdentity(ROOT)
  assert.deepEqual(first, second)
  assert.deepEqual(
    first.files.map((file) => file.path),
    ['tools/acceptance-orchestrator.mjs', 'tools/README.md', 'tools/run-schema11-acceptance.ps1'],
  )
})

test('detached approval verifies the exact identity and rejects altered identity', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'suraksha-orchestrator-'))
  try {
    const { path } = await detachedApproval(ROOT, CANDIDATE_MANIFEST, directory)
    const verified = await verifyApprovedSource(ROOT, CANDIDATE_MANIFEST, path)
    assert.equal(verified.actual.sourceTreeSha256, verified.approval.identity.sourceTreeSha256)
    const altered = JSON.parse(await readFile(path, 'utf8'))
    altered.identity.sourceTreeSha256 = '0'.repeat(64)
    await writeFile(path, `${JSON.stringify(altered)}\n`)
    await assert.rejects(
      () => verifyApprovedSource(ROOT, CANDIDATE_MANIFEST, path),
      /manifest identity does not match detached approval identity/i,
    )
    const lockAltered = JSON.parse(await readFile(path, 'utf8'))
    const original = await detachedApproval(ROOT, CANDIDATE_MANIFEST, directory)
    lockAltered.identity = { ...original.approval.identity, packageLockSha256: '1'.repeat(64) }
    await writeFile(path, `${JSON.stringify(lockAltered)}\n`)
    await assert.rejects(
      () => verifyApprovedSource(ROOT, CANDIDATE_MANIFEST, path),
      /manifest identity does not match detached approval identity/i,
    )
    const manifestAltered = JSON.parse(await readFile(CANDIDATE_MANIFEST, 'utf8'))
    manifestAltered.manifestId = `${manifestAltered.manifestId}-altered`
    const alteredManifestPath = join(directory, 'altered-manifest.json')
    await writeFile(alteredManifestPath, `${JSON.stringify(manifestAltered)}\n`)
    await assert.rejects(
      () => verifyApprovedSource(ROOT, alteredManifestPath, original.path),
      /manifest hash does not match|different manifest version/i,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('detached approval rejects missing, pending, malformed and checkout-local artifacts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'suraksha-orchestrator-'))
  try {
    await assert.rejects(
      () => verifyApprovedSource(ROOT, CANDIDATE_MANIFEST, join(directory, 'missing.json')),
      /ENOENT|no such file/i,
    )
    const pending = await detachedApproval(ROOT, CANDIDATE_MANIFEST, directory, {
      status: 'pending_user_approval',
    })
    await assert.rejects(
      () => verifyApprovedSource(ROOT, CANDIDATE_MANIFEST, pending.path),
      /status is not approved/i,
    )
    const malformed = join(directory, 'malformed.json')
    await writeFile(malformed, '{}\n')
    await assert.rejects(
      () => verifyApprovedSource(ROOT, CANDIDATE_MANIFEST, malformed),
      /unexpected or missing fields/i,
    )
    const local = join(ROOT, 'tools', 'test-detached-approval.json')
    await writeFile(local, '{}\n')
    try {
      await assert.rejects(
        () => verifyApprovedSource(ROOT, CANDIDATE_MANIFEST, local),
        /outside the checkout/i,
      )
    } finally {
      await rm(local, { force: true })
    }
    const valid = await detachedApproval(ROOT, CANDIDATE_MANIFEST, directory)
    const symlinkPath = join(directory, 'symlinked-approval.json')
    await symlink(valid.path, symlinkPath)
    await assert.rejects(
      () => verifyApprovedSource(ROOT, CANDIDATE_MANIFEST, symlinkPath),
      /regular, non-symlink file/i,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('source and orchestrator changes fail closed before and after verification', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'suraksha-orchestrator-copy-'))
  const checkout = join(parent, 'checkout')
  const approvalDirectory = join(parent, 'approval')
  const evidence = join(parent, 'evidence')
  try {
    await mkdir(approvalDirectory, { recursive: true })
    const manifest = JSON.parse(await readFile(CANDIDATE_MANIFEST, 'utf8'))
    for (const sourceRoot of manifest.sourceTree.sourceRoots) {
      const source = join(ROOT, sourceRoot)
      const destination = join(checkout, sourceRoot)
      if ((await import('node:fs/promises')).stat(source).then((result) => result.isDirectory()))
        await cp(source, destination, { recursive: true })
      else {
        await mkdir(join(destination, '..'), { recursive: true })
        await cp(source, destination)
      }
    }
    for (const path of [
      'tools/acceptance-orchestrator.mjs',
      'tools/run-schema11-acceptance.ps1',
      'tools/README.md',
    ]) {
      const destination = join(checkout, path)
      await mkdir(join(destination, '..'), { recursive: true })
      await cp(join(ROOT, path), destination)
    }
    const copyManifest = join(approvalDirectory, 'manifest.json')
    await writeFile(copyManifest, `${JSON.stringify(manifest, null, 2)}\n`)
    const detached = await detachedApproval(checkout, copyManifest, approvalDirectory)
    const orchestrator = new AcceptanceOrchestrator({
      checkout,
      mode: 'local-inspection',
      evidence,
      sourceManifest: copyManifest,
      approval: detached.path,
      updateReports: false,
    })
    await orchestrator.initialize()
    const before = await orchestrator.sourceBefore()
    assert.equal(before.status, 'passed')
    await writeFile(
      join(checkout, 'package.json'),
      `${await readFile(join(checkout, 'package.json'), 'utf8')}\n`,
    )
    const afterSource = await orchestrator.sourceAfter()
    assert.equal(afterSource.status, 'failed')
    assert.match(afterSource.classification, /SOURCE_CHANGED/)

    await cp(join(ROOT, 'package.json'), join(checkout, 'package.json'))
    const orchestratorCopy = new AcceptanceOrchestrator({
      checkout,
      mode: 'local-inspection',
      evidence: join(parent, 'evidence-orchestrator'),
      sourceManifest: copyManifest,
      approval: detached.path,
      updateReports: false,
    })
    await orchestratorCopy.initialize()
    await orchestratorCopy.sourceBefore()
    await writeFile(
      join(checkout, 'tools/README.md'),
      `${await readFile(join(checkout, 'tools/README.md'), 'utf8')}\n`,
    )
    const afterOrchestrator = await orchestratorCopy.sourceAfter()
    assert.equal(afterOrchestrator.status, 'failed')
    assert.match(afterOrchestrator.classification, /SOURCE_CHANGED/)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test('command classification treats skips as non-pass when required', () => {
  assert.equal(
    classifyCommandResult({ exitCode: 0, skipCount: 0 }, { rejectSkips: true }),
    'passed',
  )
  assert.equal(
    classifyCommandResult({ exitCode: 0, skipCount: 1 }, { rejectSkips: true }),
    'skipped',
  )
  assert.equal(
    classifyCommandResult({ exitCode: 1, skipCount: 0 }, { rejectSkips: true }),
    'failed',
  )
})

test('skip extraction records TAP summary totals in either output order', () => {
  assert.equal(extractSkipCount('ℹ skipped 8'), 8)
  assert.equal(extractSkipCount('ℹ 6 skipped'), 6)
  assert.equal(extractSkipCount('# SKIP platform\nℹ skipped 1'), 1)
  assert.equal(extractSkipCount('no skips'), 0)
})

test('browser installer exit status cannot hide missing readiness', () => {
  const result = decorateBrowserInstallResult(
    { status: 'passed', exitCode: 0, stdout: 'install.stdout.log' },
    JSON.stringify({
      status: 'failed',
      installer: { status: 'passed', exitCode: 0 },
      installedPath: 'C:\\Suraksha\\.local\\browsers\\chrome-headless-shell.exe',
      installedPathExists: false,
      launchability: { status: 'not-run', launched: false },
    }),
  )
  assert.equal(result.status, 'failed')
  assert.equal(result.browser.installer.status, 'passed')
  assert.equal(result.browser.installedPathExists, false)
  assert.equal(result.browser.launchability.status, 'not-run')

  const ready = decorateBrowserInstallResult(
    { status: 'passed', exitCode: 0, stdout: 'install.stdout.log' },
    JSON.stringify({
      status: 'passed',
      installer: { status: 'passed', exitCode: 0 },
      installedPath: 'C:\\Suraksha\\.local\\browsers\\chrome-headless-shell.exe',
      installedPathExists: true,
      launchability: { status: 'passed', launched: true },
    }),
  )
  assert.equal(ready.status, 'passed')
  assert.equal(ready.browser.installer.status, 'passed')
  assert.equal(ready.browser.launchability.status, 'passed')
})

test('browser test receipt records readiness failure without claiming a test skip', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'suraksha-browser-stage-'))
  const evidence = join(parent, 'evidence')
  const previousExecutable = process.env.SURAKSHA_TEST_BROWSER_EXECUTABLE
  process.env.SURAKSHA_TEST_BROWSER_EXECUTABLE = join(evidence, 'missing-browser.exe')
  try {
    await mkdir(join(evidence, 'receipts'), { recursive: true })
    await writeFile(
      join(evidence, 'receipts', 'browser-tests.json'),
      JSON.stringify({ id: 'browser-tests', status: 'passed' }),
    )
    const orchestrator = new AcceptanceOrchestrator({
      checkout: ROOT,
      mode: 'local-inspection',
      evidence,
      resume: true,
      updateReports: false,
    })
    await orchestrator.initialize()
    const result = await orchestrator.commandStage(
      'browser-tests',
      'Browser tests',
      ['run', 'test:browser'],
      { rejectSkips: true },
    )
    assert.equal(result.status, 'failed')
    assert.equal(result.classification, 'browser_readiness_failed')
    assert.equal(result.browserInstalledPathExists, false)
    assert.equal(result.browserLaunchability.status, 'not-run')
    assert.equal(result.browserTest.status, 'unexecuted')
    assert.deepEqual(result.browserSkips, { count: null, status: 'not-run', rejected: true })
  } finally {
    if (previousExecutable === undefined) delete process.env.SURAKSHA_TEST_BROWSER_EXECUTABLE
    else process.env.SURAKSHA_TEST_BROWSER_EXECUTABLE = previousExecutable
    await rm(parent, { recursive: true, force: true })
  }
})

test('Windows npm commands resolve without npm.cmd and preserve arguments', () => {
  const node = 'C:\\Program Files\\nodejs\\node.exe'
  const format = resolveProcessInvocation({
    executable: 'npm',
    args: ['run', 'format:check'],
    platform: 'win32',
    execPath: node,
  })
  assert.equal(format.file, node)
  assert.deepEqual(format.args, ['node_modules/prettier/bin/prettier.cjs', '--check', '.'])
  assert.equal(format.strategy, 'direct-node-package-script')
  assert.equal(format.shell, false)

  const exec = resolveProcessInvocation({
    executable: 'npm',
    args: ['exec', '--yes', '--package=node@24.21.0', '--', 'node', '--test', 'tests/example.mjs'],
    platform: 'win32',
    execPath: node,
  })
  assert.equal(exec.file, node)
  assert.deepEqual(exec.args, ['--test', 'tests/example.mjs'])
  assert.equal(exec.strategy, 'direct-node-from-npm-exec')

  const ci = resolveProcessInvocation({
    executable: 'npm',
    args: ['ci'],
    platform: 'win32',
    execPath: node,
  })
  assert.equal(ci.file, node)
  assert.deepEqual(ci.args, ['C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js', 'ci'])
  assert.equal(ci.strategy, 'direct-node-npm-cli')
})

test('Electron installer resolves as a direct Node script', () => {
  const node = 'C:\\Program Files\\nodejs\\node.exe'
  const install = resolveProcessInvocation({
    executable: node,
    args: ['node_modules/electron/install.js'],
    platform: 'win32',
    execPath: node,
  })
  assert.equal(install.file, node)
  assert.deepEqual(install.args, ['node_modules/electron/install.js'])
  assert.equal(install.strategy, 'direct-executable')
  assert.equal(install.shell, false)
})

test('command launch errors preserve resolved invocation and exit classification', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'suraksha-orchestrator-command-'))
  const evidence = join(parent, 'evidence')
  try {
    const orchestrator = new AcceptanceOrchestrator({
      checkout: ROOT,
      mode: 'local-inspection',
      evidence,
      updateReports: false,
    })
    await orchestrator.initialize()
    const result = await orchestrator.command(
      'missing-command',
      'Missing command',
      join(evidence, 'does-not-exist'),
      [],
    )
    assert.equal(result.status, 'failed')
    assert.match(result.error, /ENOENT|not found/i)
    assert.equal(result.launch.shell, false)
    assert.equal(result.launch.cwd, ROOT.replace(/[\\/]$/, ''))
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test('resume reuses only a prior passed stage receipt', async () => {
  const evidence = await mkdtemp(join(tmpdir(), 'suraksha-orchestrator-resume-'))
  try {
    const orchestrator = new AcceptanceOrchestrator({
      checkout: ROOT,
      mode: 'local-inspection',
      evidence,
      resume: true,
      updateReports: false,
    })
    await orchestrator.initialize()
    await mkdir(join(evidence, 'receipts'), { recursive: true })
    await writeFile(
      join(evidence, 'receipts', 'resume-stage.json'),
      JSON.stringify({ id: 'resume-stage', label: 'Resume stage', status: 'passed' }),
    )
    const result = await orchestrator.stage('resume-stage', 'Resume stage', async () => {
      throw new Error('The passed receipt should have been reused.')
    })
    assert.equal(result.status, 'passed')
    assert.equal(result.resumed, true)
  } finally {
    await rm(evidence, { recursive: true, force: true })
  }
})

test('operator entry point uses the native Windows mode and does not promote', async () => {
  const script = await readFile(join(ROOT, 'tools/run-schema11-acceptance.ps1'), 'utf8')
  assert.match(script, /tools\/acceptance-orchestrator\.mjs/)
  assert.match(script, /windows-acceptance/)
  assert.match(script, /--approval/)
  assert.match(script, /--source-manifest/)
  assert.match(script, /SmokeOnly/)
  assert.match(script, /no-report-update/)
  assert.doesNotMatch(script, /semantic:promote|promote-semantic-model/)
})
