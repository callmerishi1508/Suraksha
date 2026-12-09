import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

if (process.platform !== 'win32' || Number(process.versions.node.split('.')[0]) !== 24)
  throw new Error(
    'Use Windows Node 24 for source desktop development, or launch the packaged Suraksha.exe directly.',
  )
const require = createRequire(import.meta.url)
const electron = require('electron')
const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(electron, [root], {
  cwd: root,
  env,
  stdio: 'inherit',
})
child.once('error', () => {
  process.stderr.write('Unable to launch the local Electron runtime.\n')
  process.exitCode = 1
})
child.once('exit', (code) => {
  process.exitCode = code ?? 1
})
