import { mkdir, lstat, writeFile } from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'
import { setTimeout as pause } from 'node:timers/promises'
import { bootstrap, openDatabase } from '../server/database.mjs'
import { startServer } from '../server/index.mjs'
import { promptPassword } from '../server/setup.mjs'
import { normalizeEmail, validatePassword } from '../server/credentials.mjs'
import { assertSafeDirectory } from '../server/installation-lock.mjs'
import { prototypePatterns, DEMO_ZONE } from './lib/prototype-patterns.mjs'

function argumentsFor(args) {
  const options = {}
  for (let index = 0; index < args.length; index++) {
    const key = args[index]
    if (key === '--help') {
      if (args.length !== 1) throw new Error('Arguments')
      return { help: true }
    }
    if (key === '--confirm-synthetic-fixtures') {
      if (options.confirm) throw new Error('Arguments')
      options.confirm = true
      continue
    }
    if (
      !['--output', '--decoder'].includes(key) ||
      options[key.slice(2)] ||
      !args[index + 1] ||
      args[index + 1].startsWith('--')
    )
      throw new Error('Arguments')
    options[key.slice(2)] = args[++index]
  }
  if (!options.confirm || !options.output || !options.decoder) throw new Error('Arguments')
  return options
}
export async function createPrototypeDemo({ output, decoder, email, password, pauseMs = 850 }) {
  // This helper creates a NEW installation only. It never opens/defaults to an
  // existing installation, resets accounts, uses physical cameras or auto-opens UI.
  if (process.platform !== 'win32') throw new Error('Windows Node is required.')
  validatePassword(password)
  email = normalizeEmail(email)
  const target = resolve(output)
  await assertSafeDirectory(dirname(target))
  try {
    await lstat(target)
    throw new Error('Destination already exists.')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (pauseMs < 800) throw new Error('Real API receipt intervals are required.')
  await mkdir(target)
  await writeFile(
    join(target, '.suraksha-prototype-demo'),
    'SURAKSHA generated patterns only; not an operational installation.\n',
    { flag: 'wx' },
  )
  const databasePath = join(target, 'suraksha.sqlite')
  const database = openDatabase(databasePath)
  try {
    await bootstrap(database, {
      organization: 'SURAKSHA synthetic demonstration',
      name: 'Demo administrator',
      email,
      password,
      workspaceName: 'Generated-pattern prototype',
    })
  } finally {
    database.close()
  }
  const app = await startServer(
    {
      SURAKSHA_DATABASE_PATH: databasePath,
      SURAKSHA_ALLOWED_ORIGINS: 'http://127.0.0.1:5173',
      SURAKSHA_FFMPEG_PATH: resolve(decoder),
    },
    { port: 0 },
  )
  try {
    const base = `http://127.0.0.1:${app.server.address().port}`
    let cookie, csrf
    async function call(path, body, raw, headers = {}) {
      const response = await fetch(base + path, {
        method: body !== undefined || raw ? 'POST' : 'GET',
        headers: {
          Origin: 'http://127.0.0.1:5173',
          ...(cookie ? { Cookie: cookie, 'X-CSRF-Token': csrf } : {}),
          ...(raw
            ? { 'Content-Type': 'image/png' }
            : body !== undefined
              ? { 'Content-Type': 'application/json' }
              : {}),
          ...headers,
        },
        body: raw || (body === undefined ? undefined : JSON.stringify(body)),
      })
      const content = await response.text()
      const result = content ? JSON.parse(content) : null
      if (!response.ok) throw new Error('Synthetic demo operation failed.')
      return { result, response }
    }
    const login = await call('/api/login', { email, password })
    cookie = login.response.headers.get('set-cookie').split(';')[0]
    csrf = login.result.csrfToken
    const { site } = (
      await call('/api/sites', {
        name: '[SYNTHETIC] Prototype demonstration',
        region: 'Generated image patterns; not a real location',
      })
    ).result
    const summary = []
    for (const [kind, label] of [
      ['zone_change', 'Zone-change positive control'],
      ['quiet', 'Static negative control'],
      ['global_change', 'Exposure-change ambiguity control'],
    ]) {
      const { source } = (
        await call(`/api/sites/${site.id}/sources`, {
          name: `[SYNTHETIC] ${label}`,
          kind: 'browser_camera',
        })
      ).result
      const { capture } = (
        await call(`/api/sites/${site.id}/sources/${source.id}/captures`, { authorized: true })
      ).result
      const patterns = prototypePatterns(kind)
      for (let index = 0; index < patterns.length; index++) {
        if (index) await pause(pauseMs)
        await call(`/api/captures/${capture.id}/frames`, undefined, patterns[index], {
          'X-Frame-Sequence': String(index + 1),
          'X-Client-Captured-At': new Date().toISOString(),
        })
      }
      await call(`/api/captures/${capture.id}/stop`, {})
      const admitted = await call(`/api/sites/${site.id}/analyses`, {
        captureId: capture.id,
        name: label,
        purpose:
          'Explicit generated-pattern demonstration of the bounded prototype; no real footage or operational claims.',
        zone: DEMO_ZONE,
        authorized: true,
      })
      let run
      for (let attempt = 0; attempt < 150; attempt++) {
        run = (await call(`/api/analyses/${admitted.result.run.id}`)).result.run
        if (run.state !== 'processing') break
        await pause(200)
      }
      if (
        run.state !== 'completed' ||
        (kind === 'zone_change' ? run.episodeCount < 1 : run.episodeCount !== 0)
      )
        throw new Error('Synthetic prototype acceptance failed.')
      summary.push({
        scenario: kind,
        runId: run.id,
        comparisons: run.observationCount,
        derivedLeads: run.episodeCount,
        metrics: run.result.metrics,
      })
    }
    await call('/api/logout', {})
    await writeFile(
      join(target, 'DEMO_README.txt'),
      'SURAKSHA GENERATED-PATTERN DEMONSTRATION\nNo physical camera or real surveillance footage was accessed.\nOpen Suraksha.exe and deliberately select this suraksha.sqlite. Sign in with YOUR supplied credentials.\nOpen Analysis lab, Situations, Investigate and Evidence. Review a lead and inspect its supporting frames/provenance.\nSamples expire 24 hours after capture start. Regenerate into a different new directory when needed; never extend expiry by editing metadata.\nThis is not a person detector, threat classifier, VMS commissioning, signed evidence export or production readiness certification.\n',
      { flag: 'wx' },
    )
    return { databasePath, summary }
  } finally {
    await app.close()
  }
}
export async function runDemo({
  args = process.argv.slice(2),
  env = process.env,
  input = process.stdin,
  output = process.stdout,
} = {}) {
  try {
    const options = argumentsFor(args)
    if (options.help) {
      output.write(
        'Create NEW generated-pattern demonstration only (Windows Node 24):\nnode scripts/demo-prototype.mjs --output <NEW directory> --decoder <approved ffmpeg.exe> --confirm-synthetic-fixtures\nParent directory must exist. Never reads the default installation. Password is entered hidden or injected via SURAKSHA_ADMIN_PASSWORD; email via SURAKSHA_ADMIN_EMAIL. No default credentials. Frames use the actual bounded PNG API and expire after 24 hours.\n',
      )
      return 0
    }
    let email = env.SURAKSHA_ADMIN_EMAIL,
      password = env.SURAKSHA_ADMIN_PASSWORD
    if (!email) {
      if (!input.isTTY) throw new Error('Credentials')
      const reader = createInterface({ input, output })
      try {
        email = await reader.question('Demo administrator email: ')
      } finally {
        reader.close()
      }
    }
    if (!password) {
      password = await promptPassword(
        'New demonstration password (12+ characters, hidden): ',
        input,
        output,
      )
      if (password !== (await promptPassword('Confirm password (hidden): ', input, output)))
        throw new Error('Credentials')
    }
    output.write(
      'Creating only the explicitly selected NEW synthetic installation; no physical camera is opened.\n',
    )
    const result = await createPrototypeDemo({
      output: options.output,
      decoder: options.decoder,
      email,
      password,
    })
    output.write(
      `Prototype controls passed: ${result.summary.map((item) => `${item.scenario}: ${item.derivedLeads} derived leads`).join('; ')}.\nNEW demonstration installation: ${result.databasePath}\nOpen it deliberately in Suraksha.exe. No password/token was written to the demo notes.\n`,
    )
    return 0
  } catch {
    output.write(
      'Demonstration creation did not complete. Use --help; provide a NEW protected destination, approved decoder and your own credentials. No existing installation was adopted/reset. A failed NEW destination may contain partial data; inspect it before retrying into a different new directory.\n',
    )
    return 1
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await runDemo()
