import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startFrontend, collectDist, DESKTOP_CSP } from '../desktop/frontend.mjs'
import {
  ownDocument,
  validSender,
  videoRequestAllowed,
  secureWindowOptions,
} from '../desktop/security.mjs'
import { createSetupBridge, validateSetupFields } from '../desktop/setup.mjs'
import { openDatabase, setupRequired } from '../server/database.mjs'
import { acquireInstallationLock } from '../server/installation-lock.mjs'
import { startServer } from '../server/index.mjs'
import {
  loadSettings,
  saveSettings,
  validateSelectedInstallation,
  pickInstallation,
  pickDecoder,
} from '../desktop/installations.mjs'
import { randomBytes } from 'node:crypto'

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'suraksha-desktop-unit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
async function fakeDist(root) {
  const dist = join(root, 'dist')
  await mkdir(join(dist, 'assets'), { recursive: true })
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>Own application</title>')
  await writeFile(join(dist, 'NOTICE.txt'), 'Application notices')
  await writeFile(join(dist, 'assets', 'index-test.js'), 'export default 1')
  return dist
}
async function send(origin, path, { headers = {}, method = 'GET', body } = {}) {
  const url = new URL(origin)
  return new Promise((resolve, reject) => {
    const outgoing = request(
      { hostname: url.hostname, port: url.port, path, method, headers },
      (incoming) => {
        const chunks = []
        incoming.on('data', (data) => chunks.push(data))
        incoming.on('end', () =>
          resolve({
            status: incoming.statusCode,
            headers: incoming.headers,
            body: Buffer.concat(chunks).toString(),
          }),
        )
        incoming.once('error', reject)
      },
    )
    outgoing.once('error', reject)
    outgoing.end(body)
  })
}

test('desktop static host serves only compiled allowlisted assets and refuses traversal/private requests', async (t) => {
  const root = await temporary(t)
  const frontend = await startFrontend(await fakeDist(root))
  t.after(() => frontend.close())
  const response = await send(frontend.origin, '/')
  assert.equal(response.status, 200)
  assert.equal(response.headers['content-security-policy'], DESKTOP_CSP)
  assert.match(response.headers['permissions-policy'], /microphone=\(\)/)
  assert.doesNotMatch(DESKTOP_CSP, /unsafe-inline|unsafe-eval|https:/)
  assert.equal((await send(frontend.origin, '/assets/index-test.js')).status, 200)
  for (const path of [
    '/server/data/suraksha.sqlite',
    '/.local/private',
    '/src/App.jsx',
    '/desktop/main.cjs',
    '/package.json',
    '/unknown',
    '/assets/index-test.js.map',
  ])
    assert.equal((await send(frontend.origin, path)).status, 404)
  for (const path of [
    '/../server/data/private.db',
    '/%2e%2e/private',
    '/assets/%252e%252e/private',
    '//attacker.test/private',
    '/assets\\private',
    '/assets/%5cprivate',
    '/%00',
    '/@fs/C:/private',
  ])
    assert.equal((await send(frontend.origin, path)).status, 400)
  assert.equal((await send(frontend.origin, '/', { headers: { host: 'localhost' } })).status, 403)
  assert.equal(
    (await send(frontend.origin, '/', { headers: { origin: 'https://attacker.test' } })).status,
    403,
  )
  assert.equal((await send(frontend.origin, '/', { method: 'POST' })).status, 405)
  await frontend.close()
  await frontend.close()
  await assert.rejects(send(frontend.origin, '/'), { code: 'ECONNREFUSED' })
})

test('asset collection refuses private files and symlink/junction directories', async (t) => {
  const root = await temporary(t)
  const dist = await fakeDist(root)
  await writeFile(join(dist, 'private.sqlite'), 'not an application asset')
  await assert.rejects(collectDist(dist), /Unexpected application asset/)
  await rm(join(dist, 'private.sqlite'))
  await rm(join(dist, 'assets'), { recursive: true })
  const privateDirectory = join(root, 'private')
  await mkdir(privateDirectory)
  await writeFile(join(privateDirectory, 'private.js'), 'PRIVATE')
  await symlink(
    privateDirectory,
    join(dist, 'assets'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  await assert.rejects(collectDist(dist), /Unsafe application asset/)
})

test('owned API proxy preserves Origin/cookies, rewrites only target Host, and bounds bodies', async (t) => {
  const root = await temporary(t)
  let received
  const api = createServer(async (incoming, response) => {
    const chunks = []
    for await (const chunk of incoming) chunks.push(chunk)
    received = {
      host: incoming.headers.host,
      origin: incoming.headers.origin,
      cookie: incoming.headers.cookie,
      body: Buffer.concat(chunks).toString(),
    }
    response.setHeader('Set-Cookie', 'fixture=temporary; HttpOnly; SameSite=Strict')
    response.end('owned')
  })
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve))
  t.after(
    () =>
      new Promise((resolve) => {
        api.close(resolve)
        api.closeAllConnections()
      }),
  )
  const frontend = await startFrontend(await fakeDist(root))
  t.after(() => frontend.close())
  assert.equal((await send(frontend.origin, '/api/session')).status, 503)
  frontend.connectBackend(api.address().port)
  const response = await send(frontend.origin, '/api/session', {
    method: 'POST',
    headers: {
      origin: frontend.origin,
      cookie: 'fixture=temporary',
      'content-type': 'application/json',
    },
    body: '{}',
  })
  assert.equal(response.body, 'owned')
  assert.equal(received.host, `127.0.0.1:${api.address().port}`)
  assert.equal(received.origin, frontend.origin)
  assert.equal(received.cookie, 'fixture=temporary')
  assert.equal(received.body, '{}')
  assert.match(response.headers['set-cookie'][0], /HttpOnly/)
  assert.equal(
    (
      await send(frontend.origin, '/api/session', {
        method: 'POST',
        headers: { 'content-length': 2 * 1024 * 1024 + 1 },
      })
    ).status,
    413,
  )
  assert.equal(
    (await send(frontend.origin, '/api/session', { headers: { host: '127.0.0.1:1' } })).status,
    403,
  )
  for (const name of ['origin', 'cookie', 'authorization', 'x-csrf-token', 'sec-fetch-site']) {
    assert.equal(
      (
        await send(frontend.origin, '/api/session', {
          headers: { origin: frontend.origin, cookie: 'fixture=temporary', connection: name },
        })
      ).status,
      403,
    )
  }
  assert.equal(received.cookie, 'fixture=temporary')
  assert.throws(() => frontend.connectBackend(42))
})

test('window, navigation, IPC and video policy reject privileged or unrelated content', () => {
  const origin = 'http://127.0.0.1:40000'
  const options = secureWindowOptions('preload.cjs', {}, true).webPreferences
  assert.deepEqual(
    [
      options.sandbox,
      options.contextIsolation,
      options.nodeIntegration,
      options.webSecurity,
      options.devTools,
      options.webviewTag,
    ],
    [true, true, false, true, false, false],
  )
  assert.equal(ownDocument(`${origin}/#sites`, origin), true)
  for (const url of [
    'file:///C:/private',
    'https://attacker.test',
    'javascript:alert(1)',
    `${origin}/api/session`,
    `${origin}/?remote=1`,
    'http://127.0.0.1:40001/',
  ])
    assert.equal(ownDocument(url, origin), false)
  const frame = { origin, url: `${origin}/` }
  const contents = { mainFrame: frame, getURL: () => `${origin}/` }
  const window = { isDestroyed: () => false, webContents: contents }
  assert.equal(validSender({ sender: contents, senderFrame: frame }, window, origin), true)
  assert.equal(validSender({ sender: contents, senderFrame: { ...frame } }, window, origin), false)
  assert.equal(validSender({ sender: {}, senderFrame: frame }, window, origin), false)
  assert.equal(validSender({ sender: contents, senderFrame: null }, window, origin), false)
  const details = { isMainFrame: true, requestingUrl: `${origin}/`, mediaTypes: ['video'] }
  assert.equal(videoRequestAllowed(contents, contents, origin, details), true)
  for (const patch of [
    { mediaTypes: ['audio'] },
    { mediaTypes: ['video', 'audio'] },
    { isMainFrame: false },
    { requestingUrl: 'https://attacker.test' },
    { mediaTypes: [] },
  ])
    assert.equal(videoRequestAllowed(contents, contents, origin, { ...details, ...patch }), false)
})

test('local setup validates exact fields, rechecks setup, and never overwrites an administrator', async (t) => {
  let database
  t.after(() => database?.close())
  const root = await temporary(t)
  database = openDatabase(join(root, 'installation', 'suraksha.sqlite'))
  const bridge = createSetupBridge(database)
  const password = randomBytes(24).toString('base64url')
  const fields = {
    organization: 'Isolated organization',
    name: 'Fixture administrator',
    email: 'fixture@example.test',
    password,
    confirmPassword: password,
  }
  assert.equal(setupRequired(database), true)
  for (const bad of [
    { ...fields, password: 'short' },
    { ...fields, confirmPassword: 'mismatch' },
    { ...fields, role: 'admin' },
    { ...fields, organization: '\n' },
    null,
  ]) {
    assert.throws(() => validateSetupFields(bad))
    assert.equal((await bridge(bad)).code, 'INVALID_SETUP')
  }
  const first = bridge(fields)
  assert.equal((await bridge(fields)).code, 'SETUP_UNAVAILABLE')
  assert.deepEqual(await first, { ok: true })
  const hash = database.prepare('SELECT password_hash FROM users').get().password_hash
  assert.equal(setupRequired(database), false)
  assert.equal((await bridge(fields)).code, 'SETUP_UNAVAILABLE')
  assert.equal(database.prepare('SELECT count(*) AS n FROM users').get().n, 1)
  assert.equal(database.prepare('SELECT password_hash FROM users').get().password_hash, hash)
  assert.equal(database.prepare('SELECT count(*) AS n FROM sites').get().n, 0)
})

test('desktop selected installation uses backend-owned lock and closes before releasing it', async (t) => {
  const root = await temporary(t)
  const databasePath = join(root, 'installation', 'suraksha.sqlite')
  const lock = await acquireInstallationLock(databasePath, { createDirectory: true })
  await assert.rejects(startServer({ SURAKSHA_DATABASE_PATH: databasePath }, { port: 0 }), {
    code: 'INSTALLATION_LOCKED',
  })
  await assert.rejects(readFile(databasePath), { code: 'ENOENT' })
  await lock.release()
  const app = await startServer(
    { SURAKSHA_DATABASE_PATH: databasePath, SURAKSHA_ALLOWED_ORIGINS: 'http://127.0.0.1:40000' },
    { port: 0 },
  )
  const origin = `http://127.0.0.1:${app.server.address().port}`
  await app.close()
  await app.close()
  await assert.rejects(readFile(lock.path), { code: 'ENOENT' })
  await assert.rejects(send(origin, '/api/session'), { code: 'ECONNREFUSED' })
})

test('desktop settings contain only chosen paths and refuse missing previously selected database', async (t) => {
  const root = await temporary(t)
  const userData = join(root, 'userData')
  assert.equal(await loadSettings(userData), null)
  const installation = join(root, 'installation', 'suraksha.sqlite')
  await mkdir(join(root, 'installation'))
  await saveSettings(userData, {
    installationPath: installation,
    ignoredSecret: 'must-not-persist',
  })
  assert.deepEqual(await loadSettings(userData), { installationPath: installation })
  assert.doesNotMatch(
    await readFile(join(userData, 'desktop-settings.json'), 'utf8'),
    /secret|token|password/i,
  )
  await assert.rejects(validateSelectedInstallation(installation), { code: 'ENOENT' })
  await validateSelectedInstallation(installation, { allowMissing: true })
  await writeFile(
    join(userData, 'desktop-settings.json'),
    JSON.stringify({ installationPath: installation, token: 'not-allowed' }),
  )
  await assert.rejects(loadSettings(userData), /Unable to read desktop settings/)
})

test('native existing installation selector warns about API/backup/migration and resolves exactly one explicit SQLite file', async (t) => {
  const root = await temporary(t)
  const directory = join(root, 'owned-existing')
  const file = join(directory, 'suraksha.sqlite')
  const database = openDatabase(file)
  database.close()
  const original = await readFile(file)
  const messages = []
  const selections = []
  const responses = [1, 1]
  const dialog = {
    async showMessageBox(_window, options) {
      messages.push(options)
      return { response: responses.shift() }
    },
    async showOpenDialog(_window, options) {
      selections.push(options)
      return { canceled: false, filePaths: [directory] }
    },
  }
  assert.deepEqual(await pickInstallation(dialog, join(root, 'userData')), {
    installationPath: file,
  })
  assert.match(messages[1].message, /Stop the existing API/)
  assert.match(messages[1].detail, /backup/)
  assert.match(messages[1].detail, /migrated/)
  assert.ok(selections[0].properties.includes('openDirectory'))
  assert.deepEqual(await readFile(file), original)
  await writeFile(join(directory, 'other.sqlite'), 'not selected')
  responses.push(1, 1)
  await assert.rejects(pickInstallation(dialog, join(root, 'userData')), /specific SQLite file/)
})

test('native decoder selector requires a trusted ffmpeg.exe confirmation and never executes/downloads it', async (t) => {
  const root = await temporary(t)
  const decoder = join(root, 'ffmpeg.exe')
  await writeFile(decoder, 'isolated selector fixture; not executable')
  let approvals = 0
  let selectedPath = decoder
  const dialog = {
    async showOpenDialog() {
      return { canceled: false, filePaths: [selectedPath] }
    },
    async showMessageBox(_window, options) {
      approvals++
      assert.match(options.detail, /does not download/)
      assert.match(options.detail, /Restart is required/)
      return { response: 0 }
    },
  }
  assert.equal(await pickDecoder(dialog), decoder)
  assert.equal(approvals, 1)
  selectedPath = join(root, 'not-ffmpeg.exe')
  await writeFile(selectedPath, 'isolated non-decoder fixture')
  await assert.rejects(pickDecoder(dialog), /approved ffmpeg.exe/)
  assert.equal(approvals, 1)
})
