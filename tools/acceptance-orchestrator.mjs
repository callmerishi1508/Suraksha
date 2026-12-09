import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  checkBrowserReadiness,
  createBrowserTestReceipt,
  parseBrowserInstallReceipt,
} from '../scripts/browser-readiness.mjs'

export const APPROVAL_SCOPE = 'Current SURAKSHA schema-11 acceptance process only.'
export const SOURCE_MANIFEST_REL =
  'evaluation/reports/source-traceability-manifest-2026-10-24-detached-approval-required.json'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const SCHEMA_VERSION = 11
const ELECTRON_VERSION = '44.5.1'
const MODEL_SHA256 = 'c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063'
const FFMPEG_SHA256 = 'f2f10171723ce54438dad4a084bde1dfd79f17567a80169ad90ea98524ebc705'
const MEDIAMTX_SHA256 = '7de0b5c1060f716cc813c6fab302c938f1fe7faccbd92eba6567f3bf18c9054e'
const GATES = { release: 'BLOCKED', liveTracking: 'NOT GREEN', model: 'REGISTERED' }
const ORCHESTRATOR_FILES = [
  'tools/acceptance-orchestrator.mjs',
  'tools/run-schema11-acceptance.ps1',
  'tools/README.md',
]
const DEFAULT_SOURCE_EXCLUDES = [
  'server/data/**',
  'server/.api-test-*',
  'server/.maintenance-test-*',
]
const APPROVAL_ARTIFACT_VERSION = 1
const IDENTITY_HEX = /^[0-9a-f]{64}$/u

const timestamp = () => new Date().toISOString()
const digest = (value) => createHash('sha256').update(value).digest('hex')

export function classifyCommandResult(result, { rejectSkips = false } = {}) {
  if (result.error || result.timedOut || result.exitCode !== 0) return 'failed'
  if (rejectSkips && result.skipCount > 0) return 'skipped'
  return 'passed'
}

export function extractSkipCount(output) {
  const totals = []
  for (const match of output.matchAll(/\bskipped\s+([0-9]+)\b|\b([0-9]+)\s+skipped\b/gi)) {
    totals.push(Number(match[1] || match[2]))
  }
  const inlineSkips = (output.match(/#\s*SKIP/gi) || []).length
  return Math.max(inlineSkips, ...totals, 0)
}

export function decorateBrowserInstallResult(result, output) {
  const receipt = parseBrowserInstallReceipt(output)
  const browser = receipt || {
    status: 'failed',
    installer: {
      status: result.status,
      exitCode: result.exitCode,
      error: 'Browser installer did not emit a readiness receipt.',
    },
    browserPath: null,
    installedPath: null,
    configuredExecutablePath: null,
    configuredExecutableSource: null,
    installedPathExists: false,
    launchability: {
      status: 'not-run',
      launched: false,
      reason: 'Installer receipt was missing.',
    },
    readinessError: 'Browser installer did not emit a readiness receipt.',
  }
  return {
    ...result,
    status: result.status === 'passed' && browser.status !== 'passed' ? 'failed' : result.status,
    browser,
  }
}

function commandName(command, args) {
  return [command, ...args].map((value) => JSON.stringify(value)).join(' ')
}

function pathInside(base, candidate) {
  const relativePath = relative(resolve(base), resolve(candidate))
  return !isAbsolute(relativePath) && relativePath !== '..' && !relativePath.startsWith(`..${sep}`)
}

function portablePath(path) {
  return path.replaceAll('\\', '/')
}

function excludedSourcePath(path, excludes = []) {
  const normalized = portablePath(path)
  return excludes.some((pattern) => {
    const candidate = portablePath(pattern).replace(/\/+$/u, '')
    if (!candidate) return false
    if (candidate.endsWith('/**'))
      return normalized === candidate.slice(0, -3) || normalized.startsWith(candidate.slice(0, -2))
    if (!candidate.includes('*'))
      return normalized === candidate || normalized.startsWith(`${candidate}/`)
    const expression = new RegExp(
      `^${candidate
        .split('*')
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
        .join('.*')}(?:/|$)`,
    )
    return expression.test(normalized)
  })
}

async function hashFile(path) {
  const bytes = await readFile(path)
  return { path, bytes: bytes.length, sha256: digest(bytes) }
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${label} must be an object.`)
  const actual = Object.keys(value).sort()
  const keys = [...expected].sort()
  if (JSON.stringify(actual) !== JSON.stringify(keys))
    throw new Error(`${label} has unexpected or missing fields.`)
}

function identityShape(identity, label) {
  exactKeys(
    identity,
    ['fileCount', 'totalBytes', 'sourceTreeSha256', 'packageLockSha256', 'orchestratorSha256'],
    label,
  )
  for (const field of ['sourceTreeSha256', 'packageLockSha256', 'orchestratorSha256'])
    if (typeof identity[field] !== 'string' || !IDENTITY_HEX.test(identity[field]))
      throw new Error(`${label}.${field} must be a lowercase SHA-256 value.`)
  for (const field of ['fileCount', 'totalBytes'])
    if (!Number.isSafeInteger(identity[field]) || identity[field] < 1)
      throw new Error(`${label}.${field} must be a positive safe integer.`)
  return identity
}

async function readDetachedApproval(checkout, manifestPath, approvalPath) {
  if (!approvalPath) throw new Error('A detached approval artifact path is required.')
  const resolvedApprovalPath = resolve(approvalPath)
  if (pathInside(checkout, resolvedApprovalPath))
    throw new Error('Detached approval artifact must be outside the checkout.')
  const approvalMetadata = await lstat(resolvedApprovalPath)
  if (!approvalMetadata.isFile() || approvalMetadata.isSymbolicLink())
    throw new Error('Detached approval artifact must be a regular, non-symlink file.')
  const manifestBytes = await readFile(manifestPath)
  const artifactBytes = await readFile(resolvedApprovalPath)
  let manifest
  let approval
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'))
    approval = JSON.parse(artifactBytes.toString('utf8'))
  } catch {
    throw new Error('Manifest or detached approval artifact is not valid JSON.')
  }
  exactKeys(
    approval,
    [
      'approvalArtifactVersion',
      'artifactId',
      'status',
      'scope',
      'manifestId',
      'manifestSha256',
      'identity',
      'approval',
      'provenance',
    ],
    'Detached approval artifact',
  )
  if (approval.approvalArtifactVersion !== APPROVAL_ARTIFACT_VERSION)
    throw new Error('Detached approval artifact version is unsupported.')
  if (typeof approval.artifactId !== 'string' || approval.artifactId.length < 1)
    throw new Error('Detached approval artifact ID is required.')
  if (approval.status !== 'approved')
    throw new Error('Detached approval artifact status is not approved.')
  if (approval.scope !== APPROVAL_SCOPE)
    throw new Error('Detached approval artifact scope is not current acceptance scope.')
  if (approval.manifestId !== manifest.manifestId)
    throw new Error('Detached approval artifact targets a different manifest version.')
  if (!IDENTITY_HEX.test(approval.manifestSha256))
    throw new Error('Detached approval artifact manifest hash is malformed.')
  if (approval.manifestSha256 !== digest(manifestBytes))
    throw new Error('Detached approval artifact manifest hash does not match the manifest.')
  exactKeys(
    approval.approval,
    ['approvedAt', 'approvedBy', 'statement'],
    'Detached approval record',
  )
  if (
    typeof approval.approval.approvedAt !== 'string' ||
    Number.isNaN(Date.parse(approval.approval.approvedAt)) ||
    typeof approval.approval.approvedBy !== 'string' ||
    approval.approval.approvedBy.length < 1 ||
    typeof approval.approval.statement !== 'string' ||
    approval.approval.statement.length < 1
  )
    throw new Error('Detached approval record is malformed.')
  exactKeys(
    approval.provenance,
    ['kind', 'notDigitalSignature', 'suppliedOutsideCheckout'],
    'Detached approval provenance',
  )
  if (
    approval.provenance.kind !== 'detached_user_approval' ||
    approval.provenance.notDigitalSignature !== true ||
    approval.provenance.suppliedOutsideCheckout !== true
  )
    throw new Error('Detached approval provenance is not explicit and external.')
  if (manifest.authority?.approval?.status !== 'detached_approval_required')
    throw new Error('Manifest must delegate approval to a detached artifact.')
  const identity = identityShape(approval.identity, 'Detached approval identity')
  if (
    manifest.sourceTree.fileCount !== identity.fileCount ||
    manifest.sourceTree.totalBytes !== identity.totalBytes ||
    manifest.sourceTree.sourceTreeSha256 !== identity.sourceTreeSha256 ||
    manifest.componentHashes?.['package-lock.json']?.sha256 !== identity.packageLockSha256 ||
    manifest.orchestratorIdentity?.orchestratorSha256 !== identity.orchestratorSha256
  )
    throw new Error('Manifest identity does not match detached approval identity.')
  return {
    manifest,
    approval,
    manifestPath,
    approvalPath: resolvedApprovalPath,
    manifestSha256: digest(manifestBytes),
    approvalArtifactSha256: digest(artifactBytes),
  }
}

async function sourceFiles(root, sourceRoot, excludes = []) {
  const absolute = join(root, sourceRoot)
  if (excludedSourcePath(sourceRoot, excludes)) return []
  const metadata = await stat(absolute)
  if (!metadata.isDirectory()) return [sourceRoot.replaceAll(sep, '/')]
  const output = []
  async function visit(directory, prefix) {
    const entries = await readdir(directory, { withFileTypes: true })
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const child = join(directory, entry.name)
      const childPath = join(prefix, entry.name).replaceAll(sep, '/')
      if (excludedSourcePath(childPath, excludes)) continue
      if (entry.isSymbolicLink()) throw new Error(`Source identity refuses link: ${childPath}`)
      if (entry.isDirectory()) await visit(child, childPath)
      else if (entry.isFile()) output.push(childPath)
      else throw new Error(`Source identity refuses special file: ${childPath}`)
    }
  }
  await visit(absolute, sourceRoot)
  return output
}

export async function computeSourceIdentity(checkout, manifest) {
  const files = []
  const sourceExcludes = manifest.sourceTree.sourceExcludes || DEFAULT_SOURCE_EXCLUDES
  for (const sourceRoot of manifest.sourceTree.sourceRoots) {
    for (const path of await sourceFiles(checkout, sourceRoot, sourceExcludes)) {
      files.push({ ...(await hashFile(join(checkout, path))), path })
    }
  }
  files.sort((left, right) => left.path.localeCompare(right.path))
  const canonical =
    files.map((file) => `${file.path}\t${file.bytes}\t${file.sha256}`).join('\n') + '\n'
  return {
    fileCount: files.length,
    totalBytes: files.reduce((total, file) => total + file.bytes, 0),
    sourceTreeSha256: digest(Buffer.from(canonical)),
    packageLockSha256: (await hashFile(join(checkout, 'package-lock.json'))).sha256,
  }
}

export async function verifyApprovedSource(
  checkout,
  manifestPath = join(checkout, SOURCE_MANIFEST_REL),
  approvalPath,
) {
  const detached = await readDetachedApproval(checkout, manifestPath, approvalPath)
  const actual = await computeSourceIdentity(checkout, detached.manifest)
  const orchestrator = await computeOrchestratorIdentity(checkout)
  const expected = {
    fileCount: detached.approval.identity.fileCount,
    totalBytes: detached.approval.identity.totalBytes,
    sourceTreeSha256: detached.approval.identity.sourceTreeSha256,
    packageLockSha256: detached.approval.identity.packageLockSha256,
  }
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(`Source identity mismatch: ${JSON.stringify({ expected, actual })}`)
  if (orchestrator.orchestratorSha256 !== detached.approval.identity.orchestratorSha256)
    throw new Error(
      `Orchestrator identity mismatch: ${JSON.stringify({
        expected: detached.approval.identity.orchestratorSha256,
        actual: orchestrator.orchestratorSha256,
      })}`,
    )
  return {
    ...detached,
    expected,
    actual,
    orchestrator,
  }
}

export async function computeOrchestratorIdentity(checkout) {
  const files = []
  for (const path of ORCHESTRATOR_FILES)
    files.push({ ...(await hashFile(join(checkout, path))), path: portablePath(path) })
  files.sort((left, right) => left.path.localeCompare(right.path))
  const canonical =
    files.map((file) => `${file.path}\t${file.bytes}\t${file.sha256}`).join('\n') + '\n'
  return {
    fileCount: files.length,
    totalBytes: files.reduce((total, file) => total + file.bytes, 0),
    orchestratorSha256: digest(Buffer.from(canonical)),
    files,
  }
}

async function currentComponentHashes(checkout) {
  const paths = [
    'package.json',
    'package-lock.json',
    'server/database.mjs',
    'docs/WINDOWS_RELEASE_RTSP_ACCEPTANCE.md',
    'evaluation/datasets/authorized-representative-v1-plan.json',
  ]
  const entries = {}
  for (const path of paths)
    entries[path] = { sha256: (await hashFile(join(checkout, path))).sha256 }
  return entries
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
}

function parseArgs(args) {
  const values = {}
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (!argument.startsWith('--')) throw new Error(`Unexpected argument: ${argument}`)
    const key = argument.slice(2)
    if (['resume', 'no-report-update', 'smoke-only'].includes(key)) values[key] = true
    else {
      const value = args[index + 1]
      if (!value || value.startsWith('--')) throw new Error(`Missing value for --${key}`)
      values[key] = value
      index += 1
    }
  }
  return values
}

const DIRECT_PACKAGE_SCRIPTS = new Map([
  ['semantic:model:install', ['scripts/install-semantic-model.mjs']],
  ['media:install', ['scripts/install-media-runtime.mjs']],
  ['test:browser:install', ['scripts/install-browser.mjs']],
  ['format:check', ['node_modules/prettier/bin/prettier.cjs', '--check', '.']],
  ['lint', ['node_modules/eslint/bin/eslint.js', '.']],
  ['test:desktop', ['--test', 'tests/desktop.test.mjs', 'tests/desktop.electron.mjs']],
  ['test:browser', ['node_modules/@playwright/test/cli.js', 'test']],
  ['build', ['node_modules/vite/bin/vite.js', 'build']],
  ['build:desktop', ['scripts/build-desktop.mjs']],
  ['release:preflight', ['scripts/release-preflight.mjs']],
  ['backup', ['scripts/backup.mjs']],
  ['restore', ['scripts/restore.mjs']],
])

function nodePathFor(platform, execPath) {
  const pathApi = platform === 'win32' ? win32 : posix
  return pathApi.join(pathApi.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
}

export function resolveProcessInvocation({
  executable,
  args,
  platform = process.platform,
  execPath = process.execPath,
}) {
  if (platform !== 'win32' || executable !== 'npm') {
    return {
      file: executable,
      args,
      strategy: 'direct-executable',
      shell: false,
    }
  }

  const npmCli = nodePathFor(platform, execPath)
  if (args[0] === 'exec') {
    const separator = args.indexOf('--')
    const commandArgs = separator >= 0 ? args.slice(separator + 1) : []
    if (commandArgs[0] === 'node') {
      return {
        file: execPath,
        args: commandArgs.slice(1),
        strategy: 'direct-node-from-npm-exec',
        shell: false,
      }
    }
  }

  if (args[0] === 'run' && args[1]) {
    const scriptArgs = args.includes('--') ? args.slice(args.indexOf('--') + 1) : []
    const directScript = DIRECT_PACKAGE_SCRIPTS.get(args[1])
    if (directScript) {
      return {
        file: execPath,
        args: [...directScript, ...scriptArgs],
        strategy: 'direct-node-package-script',
        shell: false,
      }
    }
  }

  return {
    file: execPath,
    args: [npmCli, ...args],
    strategy: 'direct-node-npm-cli',
    shell: false,
  }
}

function runIdFor(path) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || 'run'
}

export class AcceptanceOrchestrator {
  constructor(options) {
    this.checkout = resolve(options.checkout)
    this.mode = options.mode
    this.evidence = resolve(options.evidence)
    this.resume = Boolean(options.resume)
    this.smokeOnly = Boolean(options.smokeOnly)
    this.shouldUpdateReports = options.updateReports !== false
    this.database = options.database || null
    this.sourceManifestPath = resolve(
      options.sourceManifest || join(this.checkout, SOURCE_MANIFEST_REL),
    )
    this.approvalPath = options.approval ? resolve(options.approval) : null
    this.authorized = {
      manifest: options.manifest || null,
      mediaRoot: options.mediaRoot || null,
      authorizationRoot: options.authorizationRoot || null,
    }
    this.stages = []
    this.stageById = new Map()
    this.before = null
    this.after = null
    this.sourceManifest = null
    this.approvalArtifact = null
    this.approvalArtifactSha256 = null
    this.orchestratorBefore = null
    this.orchestratorAfter = null
  }

  async initialize() {
    if (!['local-inspection', 'windows-acceptance'].includes(this.mode))
      throw new Error(`Unsupported mode: ${this.mode}`)
    if (pathInside(this.checkout, this.evidence))
      throw new Error('Evidence directory must be outside the checkout.')
    if (existsSync(this.evidence) && !this.resume)
      throw new Error(`Evidence directory already exists: ${this.evidence}`)
    for (const directory of ['logs', 'receipts', 'reports', 'package', 'backup'])
      await mkdir(join(this.evidence, directory), { recursive: true })
  }

  async saveStage(stage) {
    await writeJson(join(this.evidence, 'receipts', `${stage.id}.json`), stage)
    this.stages.push(stage)
    this.stageById.set(stage.id, stage)
    return stage
  }

  async stage(id, label, work, { resumeSafe = true } = {}) {
    const receiptPath = join(this.evidence, 'receipts', `${id}.json`)
    if (this.resume && resumeSafe && existsSync(receiptPath)) {
      const previous = JSON.parse(await readFile(receiptPath, 'utf8'))
      if (previous.status === 'passed') {
        return this.saveStage({ ...previous, resumed: true, resumedAt: timestamp() })
      }
    }
    let result
    try {
      result = await work()
    } catch (error) {
      result = { status: 'failed', error: error instanceof Error ? error.message : String(error) }
    }
    return this.saveStage({
      id,
      label,
      startedAt: result.startedAt || timestamp(),
      endedAt: timestamp(),
      ...result,
    })
  }

  async blocked(id, label, reason) {
    if (this.stageById.has(id)) return this.stageById.get(id)
    return this.saveStage({
      id,
      label,
      startedAt: timestamp(),
      endedAt: timestamp(),
      status: 'blocked',
      classification: 'blocked',
      reason,
    })
  }

  async unexecuted(id, label, reason) {
    if (this.stageById.has(id)) return this.stageById.get(id)
    return this.saveStage({
      id,
      label,
      startedAt: timestamp(),
      endedAt: timestamp(),
      status: 'unexecuted',
      classification: 'blocked_by_dependency',
      reason,
    })
  }

  async command(id, label, executable, args, options = {}) {
    const stdoutPath = join(this.evidence, 'logs', `${id}.stdout.log`)
    const stderrPath = join(this.evidence, 'logs', `${id}.stderr.log`)
    const stdout = []
    const stderr = []
    const startedAt = timestamp()
    const invocation = resolveProcessInvocation({
      executable,
      args,
      platform: process.platform,
      execPath: process.execPath,
    })
    const result = await new Promise((done) => {
      let child
      try {
        child = spawn(invocation.file, invocation.args, {
          cwd: this.checkout,
          env: { ...process.env, ...(options.env || {}) },
          shell: invocation.shell,
          windowsHide: true,
        })
      } catch (error) {
        done({ error: error.message, exitCode: null, signal: null, timedOut: false })
        return
      }
      let timedOut = false
      const timer = setTimeout(
        () => {
          timedOut = true
          child.kill('SIGTERM')
        },
        options.timeoutMs || 15 * 60 * 1000,
      )
      child.stdout.on('data', (chunk) => stdout.push(chunk))
      child.stderr.on('data', (chunk) => stderr.push(chunk))
      child.on('error', (error) => {
        clearTimeout(timer)
        done({ error: error.message, exitCode: null, signal: null, timedOut })
      })
      child.on('close', (exitCode, signal) => {
        clearTimeout(timer)
        done({ error: null, exitCode, signal, timedOut })
      })
    })
    const stdoutBytes = Buffer.concat(stdout)
    const stderrBytes = Buffer.concat(stderr)
    await writeFile(stdoutPath, stdoutBytes)
    await writeFile(stderrPath, stderrBytes)
    const output = Buffer.concat([stdoutBytes, stderrBytes]).toString('utf8')
    const skipCount = extractSkipCount(output)
    const status = classifyCommandResult(
      { ...result, skipCount },
      { rejectSkips: options.rejectSkips },
    )
    return {
      status,
      command: commandName(invocation.file, invocation.args),
      requestedCommand: commandName(executable, args),
      launch: {
        executable: invocation.file,
        args: invocation.args,
        cwd: this.checkout,
        shell: invocation.shell,
        windowsHide: true,
        strategy: invocation.strategy,
        platform: process.platform,
      },
      cwd: this.checkout,
      startedAt,
      endedAt: timestamp(),
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      error: result.error,
      skipCount,
      stdout: stdoutPath,
      stderr: stderrPath,
    }
  }

  async commandStage(id, label, args, options = {}) {
    const effective = ['desktop-tests', 'rtsp-fixture', 'browser-tests'].includes(id)
      ? { ...options, rejectSkips: true }
      : options
    if (['rtsp-fixture', 'browser-tests'].includes(id))
      return this.browserTestStage(id, label, args, effective)
    return this.stage(id, label, () => this.command(id, label, 'npm', args, effective), effective)
  }

  async browserTestStage(id, label, args, options) {
    const stageOptions = { ...options, resumeSafe: false }
    return this.stage(
      id,
      label,
      async () => {
        const install = this.stageById.get('install')
        const browserInstall = install?.results?.find((result) => result.id === 'browser-install')
        const installer = browserInstall?.browser?.installer
        const readiness = await checkBrowserReadiness({ root: this.checkout, env: process.env })
        if (readiness.status !== 'passed') {
          return {
            status: 'failed',
            classification: 'browser_readiness_failed',
            reason: 'Configured browser executable is missing or cannot launch.',
            ...createBrowserTestReceipt({
              installer,
              readiness,
              rejectSkips: options.rejectSkips,
            }),
          }
        }
        const test = await this.command(id, label, 'npm', args, options)
        return {
          ...test,
          ...createBrowserTestReceipt({
            installer,
            readiness,
            test,
            rejectSkips: options.rejectSkips,
          }),
        }
      },
      stageOptions,
    )
  }

  async sourceBefore() {
    const result = await this.stage(
      'source-before',
      'Verify approved source identity and copy manifest',
      async () => {
        const verified = await verifyApprovedSource(
          this.checkout,
          this.sourceManifestPath,
          this.approvalPath,
        )
        this.sourceManifest = verified.manifest
        this.approvalArtifact = verified.approval
        this.approvalArtifactSha256 = verified.approvalArtifactSha256
        this.orchestratorBefore = verified.orchestrator
        const destination = join(this.evidence, 'source-traceability-manifest.json')
        await copyFile(verified.manifestPath, destination)
        await copyFile(
          verified.approvalPath,
          join(this.evidence, 'detached-approval-artifact.json'),
        )
        const copied = await hashFile(destination)
        this.before = verified.actual
        await writeJson(join(this.evidence, 'source-traceability-manifest-sha256.json'), {
          receiptId: `source-traceability-before-${runIdFor(this.evidence)}`,
          phase: 'before',
          generatedAt: timestamp(),
          artifact: 'source-traceability-manifest.json',
          artifactBytes: copied.bytes,
          artifactSha256: copied.sha256,
          approvalScope: APPROVAL_SCOPE,
          approvalArtifact: {
            path: 'detached-approval-artifact.json',
            sha256: verified.approvalArtifactSha256,
            manifestSha256: verified.manifestSha256,
          },
          ...verified.actual,
          orchestratorIdentity: this.orchestratorBefore,
        })
        return {
          status: 'passed',
          sourceIdentity: verified.actual,
          orchestratorIdentity: this.orchestratorBefore,
          approvalArtifact: {
            sha256: verified.approvalArtifactSha256,
            manifestSha256: verified.manifestSha256,
          },
          manifest: destination,
        }
      },
      { resumeSafe: false },
    )
    this.before = result.sourceIdentity || this.before
    this.orchestratorBefore = result.orchestratorIdentity || this.orchestratorBefore
    return result
  }

  async prerequisites() {
    return this.stage('prerequisites', 'Verify runtime, schema and acceptance inputs', async () => {
      const packageJson = JSON.parse(await readFile(join(this.checkout, 'package.json'), 'utf8'))
      const checks = [
        {
          id: 'platform',
          expected: 'win32 x64',
          actual: `${process.platform} ${process.arch}`,
          passed: process.platform === 'win32' && process.arch === 'x64',
        },
        {
          id: 'node',
          expected: '24.x',
          actual: process.version,
          passed: Number(process.versions.node.split('.')[0]) === 24,
        },
        { id: 'schema', expected: SCHEMA_VERSION, actual: null, passed: false },
      ]
      const database = await import(
        `${pathToFileURL(join(this.checkout, 'server/database.mjs')).href}?acceptance=${Date.now()}`
      )
      checks[2].actual = database.SCHEMA_VERSION
      checks[2].passed = database.SCHEMA_VERSION === SCHEMA_VERSION
      if (!checks.every((check) => check.passed)) {
        return {
          status: 'blocked',
          classification: 'blocked_by_environment',
          nodeRequirement: packageJson.engines?.node,
          checks,
        }
      }
      return {
        status: 'passed',
        classification: 'host_ready_install_required',
        nodeRequirement: packageJson.engines?.node,
        checks,
      }
    })
  }

  async install() {
    if (this.mode !== 'windows-acceptance')
      return this.blocked(
        'install',
        'Install exact Windows dependencies',
        'Installers are not run in local inspection mode.',
      )
    const prerequisite = this.stageById.get('prerequisites')
    if (prerequisite?.status !== 'passed')
      return this.unexecuted(
        'install',
        'Install exact Windows dependencies',
        'Host prerequisites did not pass; dependency installation did not execute.',
      )
    if (this.stageById.get('launcher-smoke')?.status !== 'passed')
      return this.unexecuted(
        'install',
        'Install exact Windows dependencies',
        'Windows process-launch smoke test did not pass; dependency installation did not execute.',
      )
    return this.stage(
      'install',
      'Install exact Windows dependencies',
      async () => {
        const results = []
        for (const [id, executable, args] of [
          ['npm-ci', 'npm', ['ci']],
          ['electron-install', process.execPath, ['node_modules/electron/install.js']],
          ['model-install', 'npm', ['run', 'semantic:model:install']],
          ['media-install', 'npm', ['run', 'media:install']],
          ['browser-install', 'npm', ['run', 'test:browser:install']],
        ]) {
          const result = await this.command(id, id, executable, args)
          let entry = { id, ...result }
          if (id === 'browser-install') {
            const stdout = await readFile(result.stdout, 'utf8')
            entry = decorateBrowserInstallResult(entry, stdout)
          }
          results.push(entry)
          if (entry.status !== 'passed') return { status: 'failed', results }
        }
        return { status: 'passed', results }
      },
      { resumeSafe: false },
    )
  }

  async runtimeAssets() {
    if (this.mode !== 'windows-acceptance')
      return this.blocked(
        'runtime-assets',
        'Verify Windows runtime assets',
        'Runtime assets are not executed in local inspection mode.',
      )
    if (this.stageById.get('install')?.status !== 'passed')
      return this.unexecuted(
        'runtime-assets',
        'Verify Windows runtime assets',
        'Dependency installation did not pass; runtime asset verification did not execute.',
      )
    return this.stage('runtime-assets', 'Verify Windows runtime assets', async () => {
      const paths = {
        electron: join(this.checkout, 'node_modules/electron/dist/version'),
        electronExecutable: join(this.checkout, 'node_modules/electron/dist/electron.exe'),
        model: join(
          this.checkout,
          '.local/models/opencv-yolox/object_detection_yolox_2022nov.onnx',
        ),
        ffmpeg: join(
          this.checkout,
          '.local/media-tools/ffmpeg/ffmpeg-n9.0-latest-win64-lgpl-shared-9.0/bin/ffmpeg.exe',
        ),
        mediamtx: join(this.checkout, '.local/rtsp-test-tools-v1.21.1/extracted/mediamtx.exe'),
      }
      const checks = [
        {
          id: 'electron',
          actual: existsSync(paths.electron)
            ? (await readFile(paths.electron, 'utf8')).trim()
            : null,
          expected: ELECTRON_VERSION,
        },
        {
          id: 'electron-executable',
          actual: existsSync(paths.electronExecutable),
          expected: true,
        },
        {
          id: 'model',
          actual: existsSync(paths.model) ? (await hashFile(paths.model)).sha256 : null,
          expected: MODEL_SHA256,
        },
        {
          id: 'ffmpeg',
          actual: existsSync(paths.ffmpeg) ? (await hashFile(paths.ffmpeg)).sha256 : null,
          expected: FFMPEG_SHA256,
        },
        {
          id: 'mediamtx',
          actual: existsSync(paths.mediamtx) ? (await hashFile(paths.mediamtx)).sha256 : null,
          expected: MEDIAMTX_SHA256,
        },
      ].map((check) => ({ ...check, passed: check.actual === check.expected }))
      return {
        status: checks.every((check) => check.passed) ? 'passed' : 'blocked',
        checks,
      }
    })
  }

  async launcherSmoke() {
    if (this.mode !== 'windows-acceptance')
      return this.blocked(
        'launcher-smoke',
        'Windows child-process launch smoke test',
        'Native Windows launch smoke test is not executed in local inspection mode.',
      )
    return this.stage(
      'launcher-smoke',
      'Windows child-process launch smoke test',
      async () => {
        const result = await this.command(
          'launcher-smoke-run',
          'Direct Node launch smoke test',
          process.execPath,
          [
            '-e',
            "process.stdout.write(JSON.stringify({ smoke: 'ok', platform: process.platform, node: process.version }))",
          ],
        )
        const stdoutPath = join(this.evidence, 'logs/launcher-smoke-run.stdout.log')
        const stdout = existsSync(stdoutPath) ? await readFile(stdoutPath, 'utf8') : ''
        let report = null
        try {
          report = JSON.parse(stdout)
        } catch {
          // Invalid smoke output remains a failed launch check.
        }
        const valid =
          report?.smoke === 'ok' && report.platform === 'win32' && /^v24\./.test(report.node)
        return {
          status: result.status === 'passed' && valid ? 'passed' : 'failed',
          result,
          report,
          valid,
        }
      },
      { resumeSafe: false },
    )
  }

  async localChecks() {
    const checks = [
      ['format', 'Formatting', ['run', 'format:check']],
      ['lint', 'ESLint', ['run', 'lint']],
      [
        'focused-tests',
        'Focused schema-11/live/retention tests',
        [
          'exec',
          '--yes',
          '--package=node@24.21.0',
          '--',
          'node',
          '--test',
          '--test-concurrency=1',
          'tests/captures.test.mjs',
          'tests/sources.test.mjs',
          'tests/streams.test.mjs',
          'tests/integrations.test.mjs',
          'tests/live-analysis.test.mjs',
          'tests/live-recording-retention.test.mjs',
        ],
      ],
      [
        'full-regression',
        'Full regression',
        [
          'exec',
          '--yes',
          '--package=node@24.21.0',
          '--',
          'node',
          '--test',
          '--test-concurrency=1',
          'tests/*.test.mjs',
        ],
      ],
    ]
    if (this.mode === 'local-inspection') {
      checks.push(
        [
          'desktop-tests',
          'Desktop tests without skips',
          ['run', 'test:desktop'],
          { rejectSkips: true },
        ],
        ['browser-tests', 'Browser tests', ['run', 'test:browser'], { rejectSkips: true }],
      )
    }
    for (const [id, label, args, options] of checks)
      await this.commandStage(id, label, args, options)
  }

  async nativeAcceptance() {
    if (this.mode !== 'windows-acceptance') {
      for (const [id, label, reason] of [
        [
          'release-preflight',
          'Schema-11 release preflight',
          'Native Windows execution is unavailable in local inspection mode.',
        ],
        [
          'build-desktop',
          'Portable Windows build',
          'Native Windows execution is unavailable in local inspection mode.',
        ],
        [
          'release-verification',
          'Portable release verification',
          'No current schema-11 Windows package exists here.',
        ],
        ['rtsp-fixture', 'RTSP fixture', 'Native Windows FFmpeg/MediaMTX execution is required.'],
        [
          'operator-walkthrough',
          'Packaged operator walkthrough',
          'Fresh human operator receipts are required.',
        ],
        [
          'backup-restore',
          'Recording backup/restore',
          'Native Windows isolated database receipts are required.',
        ],
      ])
        await this.blocked(id, label, reason)
      return
    }
    const prerequisite = this.stageById.get('prerequisites')
    if (prerequisite?.status !== 'passed') {
      for (const [id, label] of [
        ['install', 'Install exact Windows dependencies'],
        ['runtime-assets', 'Verify Windows runtime assets'],
        ['release-preflight', 'Schema-11 release preflight'],
        ['build-desktop', 'Portable Windows build'],
        ['release-verification', 'Portable release verification'],
        ['rtsp-fixture', 'RTSP fixture'],
        ['operator-walkthrough', 'Packaged operator walkthrough'],
        ['backup-restore', 'Recording backup/restore'],
      ])
        await this.unexecuted(id, label, 'Native Windows runtime prerequisites did not pass.')
      return
    }
    if (this.stageById.get('runtime-assets')?.status !== 'passed') {
      for (const [id, label] of [
        ['release-preflight', 'Schema-11 release preflight'],
        ['build-desktop', 'Portable Windows build'],
        ['release-verification', 'Portable release verification'],
        ['rtsp-fixture', 'RTSP fixture'],
        ['operator-walkthrough', 'Packaged operator walkthrough'],
        ['backup-restore', 'Recording backup/restore'],
      ])
        await this.unexecuted(id, label, 'Windows runtime assets did not pass.')
      return
    }
    const requiredLocalChecks = ['format', 'lint', 'focused-tests', 'full-regression'].map((id) =>
      this.stageById.get(id),
    )
    const failedLocalCheck = requiredLocalChecks.find((stage) => stage?.status !== 'passed')
    if (failedLocalCheck) {
      for (const [id, label] of [
        ['release-preflight', 'Schema-11 release preflight'],
        ['build-desktop', 'Portable Windows build'],
        ['release-verification', 'Portable release verification'],
        ['rtsp-fixture', 'RTSP fixture'],
        ['operator-walkthrough', 'Packaged operator walkthrough'],
        ['backup-restore', 'Recording backup/restore'],
      ])
        await this.unexecuted(
          id,
          label,
          `Required source check did not pass: ${failedLocalCheck.id}.`,
        )
      return
    }
    const runtimeBinaries = await this.runtimeBinaries()
    if (runtimeBinaries.status !== 'passed') {
      for (const [id, label] of [
        ['release-preflight', 'Schema-11 release preflight'],
        ['build-desktop', 'Portable Windows build'],
        ['release-verification', 'Portable release verification'],
        ['rtsp-fixture', 'RTSP fixture'],
        ['operator-walkthrough', 'Packaged operator walkthrough'],
        ['backup-restore', 'Recording backup/restore'],
      ])
        await this.unexecuted(id, label, 'Approved runtime binary execution did not pass.')
      return
    }
    const preflight = await this.releasePreflight()
    if (preflight.status !== 'passed') {
      for (const [id, label] of [
        ['build-desktop', 'Portable Windows build'],
        ['release-verification', 'Portable release verification'],
        ['rtsp-fixture', 'RTSP fixture'],
        ['operator-walkthrough', 'Packaged operator walkthrough'],
        ['backup-restore', 'Recording backup/restore'],
      ])
        await this.unexecuted(id, label, 'Release preflight did not pass.')
      return
    }
    const build = await this.commandStage('build-desktop', 'Portable Windows build', [
      'run',
      'build:desktop',
    ])
    if (build.status !== 'passed') {
      for (const [id, label] of [
        ['release-verification', 'Portable release verification'],
        ['rtsp-fixture', 'RTSP fixture'],
        ['operator-walkthrough', 'Packaged operator walkthrough'],
        ['backup-restore', 'Recording backup/restore'],
      ])
        await this.unexecuted(id, label, 'Portable build did not pass.')
      return
    }
    await this.releaseVerification()
    await this.commandStage(
      'rtsp-fixture',
      'RTSP fixture browser acceptance',
      ['run', 'test:browser'],
      {
        env: {
          SURAKSHA_TEST_RTSP_FIXTURE: '1',
          SURAKSHA_TEST_ANALYSIS_FIXTURE: '1',
          SURAKSHA_TEST_PREVIEW: '1',
        },
        rejectSkips: true,
      },
    )
    await this.commandStage(
      'desktop-tests',
      'Packaged desktop tests without skips',
      ['run', 'test:desktop'],
      { rejectSkips: true },
    )
    await this.commandStage(
      'browser-tests',
      'Compiled browser tests without skips',
      ['run', 'test:browser'],
      {
        env: {
          SURAKSHA_TEST_RTSP_FIXTURE: '1',
          SURAKSHA_TEST_ANALYSIS_FIXTURE: '1',
          SURAKSHA_TEST_PREVIEW: '1',
        },
        rejectSkips: true,
      },
    )
    await this.operatorReceipt()
    await this.backupRestore()
  }

  async runtimeBinaries() {
    return this.stage('runtime-binaries', 'Execute approved FFmpeg and MediaMTX', async () => {
      const ffmpeg = await this.command(
        'ffmpeg-version',
        'FFmpeg version',
        join(
          this.checkout,
          '.local/media-tools/ffmpeg/ffmpeg-n9.0-latest-win64-lgpl-shared-9.0/bin/ffmpeg.exe',
        ),
        ['-version'],
      )
      const mediamtx = await this.command(
        'mediamtx-version',
        'MediaMTX version',
        join(this.checkout, '.local/rtsp-test-tools-v1.21.1/extracted/mediamtx.exe'),
        ['--version'],
      )
      const mediamtxOutput = existsSync(join(this.evidence, 'logs/mediamtx-version.stdout.log'))
        ? await readFile(join(this.evidence, 'logs/mediamtx-version.stdout.log'), 'utf8')
        : ''
      const versionVerified = /1\.21\.1/.test(mediamtxOutput)
      return {
        status:
          ffmpeg.status === 'passed' && mediamtx.status === 'passed' && versionVerified
            ? 'passed'
            : 'failed',
        ffmpeg,
        mediamtx,
        versionVerified,
      }
    })
  }

  async releasePreflight() {
    return this.stage(
      'release-preflight',
      'Schema-11 release preflight',
      async () => {
        const command = await this.command(
          'release-preflight-run',
          'Release preflight',
          process.execPath,
          ['scripts/release-preflight.mjs'],
        )
        const stdoutPath = join(this.evidence, 'logs/release-preflight-run.stdout.log')
        const stdout = existsSync(stdoutPath) ? await readFile(stdoutPath, 'utf8') : ''
        let report = null
        try {
          report = JSON.parse(stdout)
        } catch {
          /* invalid receipt is failed */
        }
        const verified = Boolean(
          report?.ready &&
          report.platform === 'win32' &&
          report.schemaVersion === SCHEMA_VERSION &&
          report.electron === ELECTRON_VERSION &&
          /^24\./.test(report.node),
        )
        return {
          status: command.status === 'passed' && verified ? 'passed' : 'failed',
          command,
          report,
          verified,
        }
      },
      { resumeSafe: false },
    )
  }

  async releaseVerification() {
    return this.stage(
      'release-verification',
      'Verify portable Windows application',
      async () => {
        const release = join(this.checkout, 'release/Suraksha-win32-x64')
        const manifestPath = join(release, 'build-manifest.json')
        if (!existsSync(manifestPath))
          return { status: 'failed', reason: 'Build manifest is missing.' }
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        const command = await this.command(
          'release-verification-run',
          'Portable verification',
          process.execPath,
          ['scripts/verify-release.mjs', '--directory', release],
        )
        const stdout = await readFile(
          join(this.evidence, 'logs/release-verification-run.stdout.log'),
          'utf8',
        )
        let verification = null
        try {
          verification = JSON.parse(stdout)
        } catch {
          /* receipt records invalid JSON */
        }
        const contract =
          manifest.platform === 'win32' &&
          manifest.arch === 'x64' &&
          manifest.schemaVersion === SCHEMA_VERSION &&
          manifest.electronVersion === ELECTRON_VERSION &&
          manifest.unsigned === true &&
          manifest.installer === false &&
          manifest.autoUpdate === false &&
          manifest.asar === false &&
          manifest.externalDecoderBundled === false
        const verified = Boolean(
          verification?.verified && verification.schemaVersion === SCHEMA_VERSION,
        )
        await writeJson(join(this.evidence, 'package/manifest-summary.json'), {
          version: manifest.version,
          platform: manifest.platform,
          arch: manifest.arch,
          electronVersion: manifest.electronVersion,
          schemaVersion: manifest.schemaVersion,
          unsigned: manifest.unsigned,
          installer: manifest.installer,
          autoUpdate: manifest.autoUpdate,
          asar: manifest.asar,
          externalDecoderBundled: manifest.externalDecoderBundled,
          fileCount: manifest.fileCount,
          totalBytes: manifest.totalBytes,
        })
        const packagedDatabasePath = join(release, 'resources/app/server/database.mjs')
        const packagedDatabase = existsSync(packagedDatabasePath)
          ? await readFile(packagedDatabasePath, 'utf8')
          : ''
        const packagedSchemaCheck =
          [
            `SCHEMA_VERSION = 11: ${/SCHEMA_VERSION\s*=\s*11/.test(packagedDatabase)}`,
            `PRAGMA user_version = 11: ${/PRAGMA\s+user_version\s*=\s*11/.test(packagedDatabase)}`,
          ].join('\n') + '\n'
        await writeFile(
          join(this.evidence, 'package/packaged-schema-check.txt'),
          packagedSchemaCheck,
        )
        return {
          status: command.status === 'passed' && contract && verified ? 'passed' : 'failed',
          manifest,
          verification,
          contract,
          command,
        }
      },
      { resumeSafe: false },
    )
  }

  async operatorReceipt() {
    const files = [
      'reports/rtsp-validation-schema11-v1.json',
      'reports/rtsp-validation-schema11-v1.md',
    ].map((path) => join(this.evidence, path))
    const screenshots = join(this.evidence, 'screenshots')
    const screenshotFiles = existsSync(screenshots)
      ? await readdir(screenshots, { withFileTypes: true })
      : []
    if (!files.every(existsSync) || screenshotFiles.filter((entry) => entry.isFile()).length === 0)
      return this.blocked(
        'operator-walkthrough',
        'Packaged operator walkthrough',
        'Operator receipts and screenshots are missing.',
      )
    return this.stage('operator-walkthrough', 'Packaged operator walkthrough', async () => ({
      status: 'passed',
      files: [...files, screenshots],
    }))
  }

  async backupRestore() {
    if (!this.database)
      return this.blocked(
        'backup-restore',
        'Recording backup/restore',
        'Provide an isolated database with --database after stopping every writer.',
      )
    const backup = join(this.evidence, 'backup/backup-001')
    const restore = join(this.evidence, 'backup/restore-001')
    const first = await this.command('backup', 'Offline backup', 'npm', [
      'run',
      'backup',
      '--',
      '--database',
      this.database,
      '--output',
      backup,
      '--confirm-service-stopped',
    ])
    if (first.status !== 'passed')
      return this.saveStage({
        id: 'backup-restore',
        label: 'Recording backup/restore',
        status: 'failed',
        backup: first,
      })
    const second = await this.command('restore', 'Offline restore', 'npm', [
      'run',
      'restore',
      '--',
      '--backup',
      backup,
      '--output',
      restore,
    ])
    const backupManifest = join(backup, 'manifest.json')
    const restoreDatabase = join(restore, 'suraksha.sqlite')
    const backupLiveRecordings = join(backup, 'live-recordings')
    const restoreLiveRecordings = join(restore, 'live-recordings')
    const verification = {
      backupManifest: existsSync(backupManifest),
      backupLiveRecordings: existsSync(backupLiveRecordings),
      restoreDatabase: existsSync(restoreDatabase),
      restoreLiveRecordings: existsSync(restoreLiveRecordings),
    }
    await writeJson(join(this.evidence, 'backup/backup-restore-verification.json'), verification)
    return this.saveStage({
      id: 'backup-restore',
      label: 'Recording backup/restore',
      status:
        second.status === 'passed' &&
        verification.backupManifest &&
        verification.backupLiveRecordings &&
        verification.restoreDatabase &&
        verification.restoreLiveRecordings
          ? 'passed'
          : 'failed',
      backup: first,
      restore: second,
      verification,
      paths: { backup, restore },
    })
  }

  async authorizedEvaluation() {
    const missing =
      !this.authorized.manifest || !this.authorized.mediaRoot || !this.authorized.authorizationRoot
    if (missing)
      return this.blocked(
        'authorized-evaluation',
        'Authorized evaluation and repeatability',
        'No authorized manifest, media root and authorization root were supplied.',
      )
    const outputRoot = join(this.evidence, 'authorized')
    await mkdir(outputRoot, { recursive: true })
    const registration = await this.command(
      'authorized-register',
      'Register authorized dataset',
      process.execPath,
      [
        'scripts/register-authorized-dataset.mjs',
        '--manifest',
        this.authorized.manifest,
        '--media-root',
        this.authorized.mediaRoot,
        '--authorization-root',
        this.authorized.authorizationRoot,
      ],
    )
    if (registration.status !== 'passed')
      return this.saveStage({
        id: 'authorized-evaluation',
        label: 'Authorized evaluation and repeatability',
        status: 'failed',
        registration,
      })
    let registeredManifestPath
    try {
      const output = await readFile(
        join(this.evidence, 'logs/authorized-register.stdout.log'),
        'utf8',
      )
      registeredManifestPath = JSON.parse(output).registeredManifestPath
    } catch {
      return this.saveStage({
        id: 'authorized-evaluation',
        label: 'Authorized evaluation and repeatability',
        status: 'failed',
        reason: 'Registration did not emit valid JSON.',
      })
    }
    const registeredDirectory = dirname(registeredManifestPath)
    await copyFile(registeredManifestPath, join(outputRoot, 'registered-manifest.json'))
    const registrationReceiptPath = join(registeredDirectory, 'registration-receipt.json')
    if (existsSync(registrationReceiptPath))
      await copyFile(registrationReceiptPath, join(outputRoot, 'registration-receipt.json'))
    const evaluate = async (id, output) => {
      const command = await this.command(
        id,
        'Authorized sequence evaluation',
        process.execPath,
        [
          'scripts/run-authorized-sequence-evaluation.mjs',
          '--manifest',
          registeredManifestPath,
          '--media-root',
          this.authorized.mediaRoot,
          '--authorization-root',
          this.authorized.authorizationRoot,
          '--output',
          output,
        ],
        { timeoutMs: 30 * 60 * 1000 },
      )
      if (command.status !== 'passed') return command
      try {
        const report = JSON.parse(await readFile(output, 'utf8'))
        const valid =
          report.schemaVersion === 2 &&
          report.detection &&
          report.tracking &&
          report.runtime &&
          report.provenance?.frameReceipts &&
          report.provenance?.rawPredictions
        return valid
          ? { ...command, output, reportValidated: true }
          : {
              ...command,
              status: 'failed',
              output,
              error:
                'Evaluation report is missing detection, tracking, runtime or prediction receipts.',
            }
      } catch (error) {
        return { ...command, status: 'failed', output, error: error.message }
      }
    }
    const first = await evaluate('authorized-evaluation-1', join(outputRoot, 'repeat-1.json'))
    const second =
      first.status === 'passed'
        ? await evaluate('authorized-evaluation-2', join(outputRoot, 'repeat-2.json'))
        : null
    let compare = null
    if (second?.status === 'passed') {
      compare = await this.command(
        'authorized-repeatability',
        'Compare repeatability',
        process.execPath,
        [
          'scripts/compare-sequence-repeats.mjs',
          join(outputRoot, 'repeat-1.json'),
          join(outputRoot, 'repeat-2.json'),
          join(outputRoot, 'repeatability.json'),
        ],
      )
      if (compare.status === 'passed') {
        try {
          const repeatability = JSON.parse(
            await readFile(join(outputRoot, 'repeatability.json'), 'utf8'),
          )
          if (repeatability.repeatability?.status !== 'repeatable_output_identity') {
            compare = {
              ...compare,
              status: 'failed',
              error: 'Repeatability output identity did not match.',
            }
          }
        } catch (error) {
          compare = { ...compare, status: 'failed', error: error.message }
        }
      }
    }
    const status =
      first.status === 'passed' && second?.status === 'passed' && compare?.status === 'passed'
        ? 'passed'
        : 'failed'
    return this.saveStage({
      id: 'authorized-evaluation',
      label: 'Authorized evaluation and repeatability',
      status,
      registeredManifestPath,
      registration,
      first,
      second,
      compare,
    })
  }

  async sourceAfter() {
    return this.stage('source-after', 'Reverify source identity after execution', async () => {
      let current
      let sourceVerificationError = null
      let approvalVerificationFailed = false
      try {
        const verified = await verifyApprovedSource(
          this.checkout,
          this.sourceManifestPath,
          this.approvalPath,
        )
        if (verified.approvalArtifactSha256 !== this.approvalArtifactSha256)
          throw new Error('Detached approval artifact changed after source-before verification.')
        current = verified.actual
      } catch (error) {
        sourceVerificationError = error instanceof Error ? error.message : String(error)
        approvalVerificationFailed = true
        if (!this.sourceManifest) throw error
        try {
          current = await computeSourceIdentity(this.checkout, this.sourceManifest)
        } catch (identityError) {
          const receipt = {
            receiptId: `source-traceability-after-${runIdFor(this.evidence)}`,
            phase: 'after',
            generatedAt: timestamp(),
            sourceChanged: true,
            sourceVerificationError,
            identityComputationError:
              identityError instanceof Error ? identityError.message : String(identityError),
            approved: {
              ...(this.approvalArtifact?.identity || {}),
            },
          }
          await writeJson(join(this.evidence, 'source-traceability-post-run.json'), receipt)
          await writeJson(join(this.evidence, 'RECEIPTS_INVALIDATED_SOURCE_CHANGED.json'), {
            status: 'INVALIDATED_SOURCE_CHANGED',
            invalidatedAt: timestamp(),
            instruction: 'Do not accept or reuse receipts tied to the previous identity.',
            receipt,
          })
          return {
            status: 'failed',
            classification: 'SOURCE_CHANGED_RECEIPTS_INVALIDATED',
            reason: 'Source identity could not be recomputed after execution.',
            receipt,
          }
        }
      }
      this.after = current
      this.orchestratorAfter = await computeOrchestratorIdentity(this.checkout)
      const sourceChanged = JSON.stringify(this.before) !== JSON.stringify(this.after)
      const orchestratorChanged =
        JSON.stringify(this.orchestratorBefore) !== JSON.stringify(this.orchestratorAfter)
      const changed = sourceChanged || orchestratorChanged || approvalVerificationFailed
      const receipt = {
        receiptId: `source-traceability-after-${runIdFor(this.evidence)}`,
        phase: 'after',
        generatedAt: timestamp(),
        sourceChanged,
        orchestratorChanged,
        approvalVerificationFailed,
        sourceVerificationError,
        approved: {
          ...(this.approvalArtifact?.identity || {}),
        },
        approvalArtifactSha256: this.approvalArtifactSha256,
        ...this.after,
      }
      await writeJson(join(this.evidence, 'source-traceability-post-run.json'), receipt)
      if (changed) {
        const invalidation = {
          status: 'INVALIDATED_SOURCE_CHANGED',
          invalidatedAt: timestamp(),
          approvedSourceTreeSha256: this.approvalArtifact?.identity?.sourceTreeSha256,
          observedSourceTreeSha256: this.after.sourceTreeSha256,
          approvedPackageLockSha256: this.approvalArtifact?.identity?.packageLockSha256,
          observedPackageLockSha256: this.after.packageLockSha256,
          approvedOrchestratorSha256: this.orchestratorBefore?.orchestratorSha256,
          observedOrchestratorSha256: this.orchestratorAfter.orchestratorSha256,
          instruction: 'Do not accept or reuse receipts tied to the previous identity.',
        }
        await writeJson(
          join(this.evidence, 'RECEIPTS_INVALIDATED_SOURCE_CHANGED.json'),
          invalidation,
        )
        const postRunManifest = {
          ...this.sourceManifest,
          manifestId: `suraksha-source-traceability-schema11-${runIdFor(this.evidence)}-post-run`,
          generatedAt: timestamp(),
          status: 'SOURCE_CHANGED_NEW_APPROVAL_REQUIRED',
          authority: {
            checkoutName: this.sourceManifest?.authority?.checkoutName || 'Suraksha',
            gitDirectoryPresent: existsSync(join(this.checkout, '.git')),
            revision: null,
            remote: null,
            approval: null,
          },
          sourceTree: {
            ...this.sourceManifest.sourceTree,
            fileCount: this.after.fileCount,
            totalBytes: this.after.totalBytes,
            sourceTreeSha256: this.after.sourceTreeSha256,
          },
          componentHashes: await currentComponentHashes(this.checkout),
        }
        await writeJson(
          join(this.evidence, 'source-traceability-manifest-post-run.json'),
          postRunManifest,
        )
        return {
          status: 'failed',
          classification: 'SOURCE_CHANGED_RECEIPTS_INVALIDATED',
          reason: 'Source or orchestration identity changed after execution.',
          receipt,
          invalidation,
          postRunManifest: join(this.evidence, 'source-traceability-manifest-post-run.json'),
        }
      }
      return { status: 'passed', receipt }
    })
  }

  async updateReports(report) {
    if (!this.shouldUpdateReports) return
    const ledgerPath = join(
      this.checkout,
      'evaluation/reports/external-evidence-blocker-ledger-v1.json',
    )
    if (existsSync(ledgerPath)) {
      const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'))
      ledger.latestAutonomousOrchestration = {
        report: join(this.evidence, 'reports/acceptance-report.json'),
        generatedAt: report.generatedAt,
        mode: report.mode,
        summary: report.summary,
        sourceTreeSha256: this.approvalArtifact?.identity?.sourceTreeSha256,
        packageLockSha256: this.approvalArtifact?.identity?.packageLockSha256,
        gateStates: GATES,
      }
      await writeJson(ledgerPath, ledger)
    }
    const alignmentPath = join(
      this.checkout,
      'evaluation/reports/schema11-external-acceptance-alignment-2026-10-17.md',
    )
    if (existsSync(alignmentPath)) {
      const current = await readFile(alignmentPath, 'utf8')
      const marker = '## Latest autonomous orchestration'
      const section = `${marker}\n\n- Report: ${join(this.evidence, 'reports/acceptance-report.json')}\n- Generated: ${report.generatedAt}\n- Mode: ${report.mode}\n- Summary: ${JSON.stringify(report.summary)}\n- Source tree: ${this.approvalArtifact?.identity?.sourceTreeSha256}\n- Package lock: ${this.approvalArtifact?.identity?.packageLockSha256}\n- Orchestrator: ${this.approvalArtifact?.identity?.orchestratorSha256}\n- Gate states remain: release **BLOCKED**, live tracking **NOT GREEN**, YOLOX-S **REGISTERED**.\n- External dependencies remain explicit; blocked, skipped, fixture-only and historical evidence do not close the gate.\n`
      await writeFile(alignmentPath, `${current.split(`\n${marker}`)[0].trimEnd()}\n\n${section}`)
    }
  }

  async report() {
    const summary = Object.fromEntries(
      ['passed', 'failed', 'blocked', 'skipped', 'unexecuted'].map((status) => [
        status,
        this.stages.filter((stage) => stage.status === status).length,
      ]),
    )
    const report = {
      reportId: `schema11-autonomous-acceptance-${runIdFor(this.evidence)}`,
      generatedAt: timestamp(),
      mode: this.mode,
      checkout: this.checkout,
      evidenceDirectory: this.evidence,
      sourceIdentity: {
        approved: {
          sourceTreeSha256: this.approvalArtifact?.identity?.sourceTreeSha256,
          packageLockSha256: this.approvalArtifact?.identity?.packageLockSha256,
          orchestratorSha256: this.approvalArtifact?.identity?.orchestratorSha256,
        },
        before: this.before,
        after: this.after,
        unchanged: JSON.stringify(this.before) === JSON.stringify(this.after),
      },
      orchestratorIdentity: {
        before: this.orchestratorBefore,
        after: this.orchestratorAfter,
        unchanged:
          JSON.stringify(this.orchestratorBefore) === JSON.stringify(this.orchestratorAfter),
      },
      stages: this.stages,
      summary,
      unexecuted: this.stages
        .filter((stage) => stage.status === 'unexecuted')
        .map((stage) => stage.id),
      gates: GATES,
      externalActionQueue: [
        {
          id: 'native-windows',
          status: this.mode === 'windows-acceptance' ? 'attempted' : 'blocked',
          action:
            'Run this entry point on native Windows x64 with fresh Node, Electron, FFmpeg, MediaMTX and zero-skip receipts.',
        },
        {
          id: 'authorized-footage',
          status: 'blocked',
          action:
            'Provide permitted local media, authorization/privacy records, hashes and the schema-2 manifest.',
        },
        {
          id: 'annotation-adjudication',
          status: 'blocked',
          action:
            'Provide independent reviewer evidence, disagreement report, adjudicator decision and final annotation hash.',
        },
        {
          id: 'real-camera',
          status: 'blocked',
          action:
            'Obtain source-owner authorization and run real RTSP, reconnect, recording and workload checks.',
        },
        {
          id: 'promotion',
          status: 'blocked',
          action: 'Keep YOLOX-S REGISTERED; do not invoke promotion.',
        },
      ],
      architecturalDeviation: false,
      limitations: [
        'Platform blocks, skips, fixture-only data and historical receipts are never acceptance.',
      ],
    }
    await writeJson(join(this.evidence, 'reports/acceptance-report.json'), report)
    await writeFile(
      join(this.evidence, 'reports/acceptance-report.md'),
      [
        '# SURAKSHA autonomous schema-11 acceptance report',
        '',
        `- **Generated:** ${report.generatedAt}`,
        `- **Mode:** ${report.mode}`,
        `- **Evidence:** ${report.evidenceDirectory}`,
        `- **Source tree:** \`${this.approvalArtifact?.identity?.sourceTreeSha256}\``,
        `- **Package lock:** \`${this.approvalArtifact?.identity?.packageLockSha256}\``,
        `- **Orchestrator:** \`${this.approvalArtifact?.identity?.orchestratorSha256}\``,
        '- **Release:** **BLOCKED**',
        '- **Live tracking:** **NOT GREEN**',
        '- **YOLOX-S:** **REGISTERED**',
        '',
        '## Summary',
        '',
        ...Object.entries(summary).map(([key, value]) => `- ${key}: ${value}`),
        '',
        '## Stages',
        '',
        ...this.stages.map(
          (stage) =>
            `- **${stage.id}** — ${stage.status}${stage.reason ? ` — ${stage.reason}` : ''}`,
        ),
        '',
        '## External action queue',
        '',
        ...report.externalActionQueue.map(
          (item) => `- **${item.id}** (${item.status}): ${item.action}`,
        ),
        '',
        'No architectural or product deviation was introduced by the orchestrator.',
      ].join('\n') + '\n',
    )
    await this.updateReports(report)
    return report
  }

  async run() {
    await this.initialize()
    const sourceBefore = await this.sourceBefore()
    if (sourceBefore.status !== 'passed') return this.report()
    const prerequisites = await this.prerequisites()
    if (this.mode === 'windows-acceptance' && prerequisites.status !== 'passed')
      return this.report()
    const launcherSmoke = await this.launcherSmoke()
    if (this.mode === 'windows-acceptance' && launcherSmoke.status !== 'passed')
      return this.report()
    if (this.smokeOnly) {
      await this.sourceAfter()
      return this.report()
    }
    await this.install()
    await this.runtimeAssets()
    await this.localChecks()
    await this.nativeAcceptance()
    await this.authorizedEvaluation()
    await this.sourceAfter()
    return this.report()
  }
}

export async function runOrchestrator(options) {
  const orchestrator = new AcceptanceOrchestrator(options)
  return orchestrator.run()
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const checkout = resolve(args.checkout || ROOT)
  const evidenceRoot = resolve(args['evidence-root'] || join(checkout, '..', 'SurakshaEvidence'))
  const runId = `${new Date().toISOString().replaceAll(/[-:.]/g, '')}-${Math.random().toString(16).slice(2)}`
  const evidence = resolve(args.evidence || join(evidenceRoot, `schema11-${runId}`))
  const report = await runOrchestrator({
    checkout,
    mode: args.mode || 'local-inspection',
    evidence,
    resume: args.resume,
    smokeOnly: args['smoke-only'],
    approval: args.approval,
    sourceManifest: args['source-manifest'],
    updateReports: !args['no-report-update'],
    database: args.database,
    manifest: args.manifest,
    mediaRoot: args['media-root'],
    authorizationRoot: args['authorization-root'],
  })
  process.stdout.write(
    JSON.stringify(
      {
        report: join(evidence, 'reports/acceptance-report.json'),
        summary: report.summary,
        gates: report.gates,
      },
      null,
      2,
    ) + '\n',
  )
  if (
    report.summary.failed > 0 ||
    (report.mode === 'windows-acceptance' &&
      (report.summary.blocked > 0 || report.summary.unexecuted > 0))
  )
    process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)))
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  })
