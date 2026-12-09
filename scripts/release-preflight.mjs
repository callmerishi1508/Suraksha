import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  assertReleaseInputs,
  assertWindowsReleaseEnvironment,
  PROJECT_ELECTRON_VERSION,
} from './lib/release-policy.mjs'
import { SCHEMA_VERSION } from '../server/database.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const lockfile = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
const electronRoot = join(root, 'node_modules', 'electron', 'dist')
const electronVersion = (await readFile(join(electronRoot, 'version'), 'utf8'))
  .trim()
  .replace(/^v/, '')

assertWindowsReleaseEnvironment({ electronVersion })
const runtime = spawnSync(
  join(electronRoot, 'electron.exe'),
  ['-p', 'JSON.stringify(process.versions)'],
  {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 15_000,
  },
)
if (runtime.status !== 0) throw new Error('Unable to measure the packaged Electron runtime.')
const runtimeReport = JSON.parse(runtime.stdout.trim())
assertReleaseInputs({
  packageJson,
  lockfile,
  versions: runtimeReport,
  schemaVersion: SCHEMA_VERSION,
})
process.stdout.write(
  JSON.stringify(
    {
      ready: true,
      platform: process.platform,
      node: runtimeReport.node,
      electron: PROJECT_ELECTRON_VERSION,
      chrome: runtimeReport.chrome,
      schemaVersion: SCHEMA_VERSION,
      packageVersion: packageJson.version,
    },
    null,
    2,
  ) + '\n',
)
