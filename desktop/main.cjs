'use strict'
/* global process, __dirname */
const { app, BrowserWindow, dialog, ipcMain, Menu, session } = require('electron')
const { join, resolve, dirname } = require('node:path')
const { tmpdir } = require('node:os')
const { URL } = require('node:url')
const { lstatSync, readFileSync, writeFileSync, mkdirSync } = require('node:fs')

app.setName('SURAKSHA')
app.enableSandbox()
let testRoot = null
// Testing changes only window visibility/userData, never authentication, permissions, setup or API routes.
try {
  if (process.env.SURAKSHA_DESKTOP_TEST_ROOT) {
    const root = resolve(process.env.SURAKSHA_DESKTOP_TEST_ROOT)
    const temporary = resolve(tmpdir())
    if (
      dirname(root).toLowerCase() !== temporary.toLowerCase() ||
      !/^suraksha-desktop-test-[A-Za-z0-9_-]+$/.test(root.slice(dirname(root).length + 1))
    )
      throw new Error('Invalid isolated desktop test directory.')
    for (let current = root; ; current = dirname(current)) {
      const info = lstatSync(current)
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new Error('Invalid isolated desktop test directory.')
      if (dirname(current) === current) break
    }
    const marker = join(root, '.desktop-test-root')
    if (
      !lstatSync(marker).isFile() ||
      lstatSync(marker).isSymbolicLink() ||
      readFileSync(marker, 'utf8') !== 'SURAKSHA isolated desktop tests\n'
    )
      throw new Error('Invalid isolated desktop test directory.')
    testRoot = root
  }
  const userData = testRoot ? join(testRoot, 'userData') : join(app.getPath('appData'), 'SURAKSHA')
  function assertProfileDirectory(path, allowMissing = false) {
    for (let current = path; ; current = dirname(current)) {
      try {
        const info = lstatSync(current)
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe desktop profile.')
      } catch (error) {
        if (!allowMissing || error.code !== 'ENOENT') throw error
      }
      if (dirname(current) === current) break
    }
  }
  // Electron requires the overridden profile path to exist before app.setPath().
  // This creates configuration/cache directories only; NEW database creation still requires native confirmation.
  assertProfileDirectory(userData, true)
  mkdirSync(userData, { recursive: true, mode: 0o700 })
  assertProfileDirectory(userData)
  const chromiumData = join(userData, 'chromium')
  assertProfileDirectory(chromiumData, true)
  mkdirSync(chromiumData, { recursive: true, mode: 0o700 })
  assertProfileDirectory(chromiumData)
  app.setPath('userData', userData)
  app.setPath('sessionData', chromiumData)
  if (testRoot && process.env.SURAKSHA_DESKTOP_TEST_DISABLE_GPU === '1')
    app.disableHardwareAcceleration()
} catch {
  const message =
    'Unable to initialize the protected SURAKSHA desktop profile. No installation was opened.'
  process.stderr.write(`${message}\n`)
  if (!process.env.SURAKSHA_DESKTOP_TEST_ROOT)
    dialog.showErrorBox('SURAKSHA desktop profile', message)
  app.exit(1) // No server, window, database or installation lock exists at this point.
}

let window = null
let frontend = null
let backend = null
let settings = null
let stopping = false
let stopped = false
let shutdownPromise = null
let restart = false
let initialStartup = null
let started = false
let startupErrorCode = null
let setupBridge
const setupRequests = new Set()
function testStatus(value) {
  if (testRoot) writeFileSync(join(testRoot, 'desktop-status.json'), JSON.stringify(value))
}
function ownedWindow() {
  return window && !window.isDestroyed() ? window : undefined
}
function errorText(code) {
  if (code === 'INSTALLATION_LOCKED')
    return 'This installation is busy. Stop its existing API/setup/maintenance process manually, then reopen SURAKSHA. Never remove a live or unknown installation lock. No database was opened by this desktop process.'
  return 'Unable to start the selected local installation. Check its backup, database permissions, desktop settings and approved decoder. No default installation was opened. No account or password was reset.'
}
async function notifyError(code) {
  startupErrorCode = code
  testStatus({ state: 'error', code })
  if (!testRoot)
    await dialog.showMessageBox(ownedWindow(), {
      type: 'error',
      title: 'SURAKSHA local installation',
      message: errorText(code),
      buttons: ['Close'],
      noLink: true,
    })
}

async function stopOwnedResources() {
  stopping = true
  if (ownedWindow()) window.destroy()
  window = null
  // Stop ingress and renderer activity first; then wait for setup and the owned API's workers/database/lock.
  if (frontend) {
    await frontend.close()
    frontend = null
  }
  await Promise.allSettled([...setupRequests])
  if (backend) {
    await backend.close()
    backend = null
  }
}
function shutdown() {
  if (shutdownPromise) return shutdownPromise
  stopping = true
  shutdownPromise = (async () => {
    try {
      if (initialStartup) await initialStartup.catch(() => {})
      await stopOwnedResources()
      stopped = true
      testStatus({ state: 'closed', ...(startupErrorCode ? { code: startupErrorCode } : {}) })
      if (restart) app.relaunch()
      app.quit()
    } catch {
      restart = false
      testStatus({ state: 'error', code: 'CLOSE_FAILED' })
      if (!testRoot)
        await dialog.showMessageBox({
          type: 'error',
          title: 'SURAKSHA shutdown incomplete',
          message:
            'Local storage could not be closed safely. The installation lock is retained. Do not start another process or remove an unknown lock.',
          buttons: ['Keep application stopped'],
          noLink: true,
        })
      // Deliberately do not force-exit, release a lock, or kill unknown processes.
    }
  })()
  return shutdownPromise
}
app.on('before-quit', (event) => {
  if (!stopped) {
    event.preventDefault()
    void shutdown()
  }
})
app.on('window-all-closed', () => {
  if (!stopping) void shutdown()
})
process.once('SIGINT', () => {
  void shutdown()
})
process.once('SIGTERM', () => {
  void shutdown()
})

if (!app.requestSingleInstanceLock()) {
  stopped = true
  app.quit()
} else {
  app.on('second-instance', () => {
    if (ownedWindow()) {
      if (window.isMinimized()) window.restore()
      window.focus()
    }
  })
  initialStartup = app
    .whenReady()
    .then(start)
    .catch(async (error) => {
      await notifyError(
        error?.code === 'INSTALLATION_LOCKED' ? 'INSTALLATION_LOCKED' : 'START_FAILED',
      )
    })
  initialStartup.then(() => {
    if (!started && !stopping) void shutdown()
  })
}

async function start() {
  const { startFrontend } = await import('./frontend.mjs')
  const { startServer } = await import('../server/index.mjs')
  const { setupRequired } = await import('../server/database.mjs')
  const { createSetupBridge } = await import('./setup.mjs')
  const { createIncidentExport } = await import('./incident-export.mjs')
  const { SESSION_COOKIE } = await import('../server/config.mjs')
  const { hashToken } = await import('../server/credentials.mjs')
  const {
    loadSettings,
    saveSettings,
    pickInstallation,
    pickDecoder,
    validateSelectedInstallation,
    validateDecoderPath,
  } = await import('./installations.mjs')
  const { validSender, ownDocument, videoRequestAllowed, secureWindowOptions } =
    await import('./security.mjs')
  if (stopping) return
  const userData = app.getPath('userData')
  const semanticModelPath = app.isPackaged
    ? join(__dirname, '..', 'models', 'object_detection_yolox_2022nov.onnx')
    : join(
        __dirname,
        '..',
        '.local',
        'models',
        'opencv-yolox',
        'object_detection_yolox_2022nov.onnx',
      )
  let newlySelected = false
  try {
    settings = await loadSettings(userData)
  } catch {
    if (!testRoot)
      await dialog.showMessageBox({
        type: 'warning',
        title: 'Choose installation again',
        message:
          'Desktop settings are unavailable. Select your installation explicitly; no default database will be opened.',
        buttons: ['Choose installation'],
        noLink: true,
      })
  }
  if (!settings) {
    settings = await pickInstallation(dialog, userData)
    newlySelected = true
  }
  if (!settings || stopping) return
  await validateSelectedInstallation(settings.installationPath, { allowMissing: newlySelected })
  if (settings.ffmpegPath) await validateDecoderPath(settings.ffmpegPath)
  frontend = await startFrontend(join(__dirname, '..', 'dist'))
  if (stopping) return
  // Do not inherit arbitrary API/database/origin/TLS settings from a terminal or attach to another API.
  // Decoder is deliberately selected in a native picker and takes effect on restart only.
  backend = await startServer(
    {
      SURAKSHA_DATABASE_PATH: settings.installationPath,
      SURAKSHA_ALLOWED_ORIGINS: frontend.origin,
      SURAKSHA_SEMANTIC_MODEL_PATH: semanticModelPath,
      ...(settings.ffmpegPath ? { SURAKSHA_FFMPEG_PATH: settings.ffmpegPath } : {}),
    },
    { port: 0 },
  )
  frontend.connectBackend(backend.server.address().port)
  await saveSettings(userData, settings)
  setupBridge = createSetupBridge(backend.database)
  if (stopping) return
  const browserSession = session.fromPartition('suraksha-local', { cache: false })
  await browserSession.setProxy({ mode: 'direct' })
  browserSession.setSpellCheckerEnabled(false)
  let videoApproved = false
  const isOwner = (contents) => ownedWindow() && contents === window.webContents
  browserSession.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    Boolean(
      permission === 'media' &&
      videoApproved &&
      isOwner(contents) &&
      requestingOrigin === frontend.origin &&
      details.isMainFrame === true &&
      details.mediaType === 'video' &&
      ownDocument(details.requestingUrl, frontend.origin),
    ),
  )
  browserSession.setPermissionRequestHandler(async (contents, permission, callback, details) => {
    if (
      stopping ||
      !frontend ||
      permission !== 'media' ||
      !videoRequestAllowed(contents, window?.webContents, frontend.origin, details)
    )
      return callback(false)
    try {
      const { response } = await dialog.showMessageBox(ownedWindow(), {
        type: 'question',
        title: 'Allow local VIDEO preview?',
        message: 'Allow this local SURAKSHA window to request camera VIDEO for this session?',
        detail:
          'Microphone/audio, location and screen capture stay blocked. No camera is opened until you explicitly start its preview in the application. This approval is not saved.',
        buttons: ['Allow video for this session', 'Deny'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      })
      videoApproved = response === 0 && !stopping && isOwner(contents)
      callback(videoApproved)
    } catch {
      callback(false)
    }
  })
  browserSession.setDevicePermissionHandler(() => false)
  browserSession.setDisplayMediaRequestHandler((_request, callback) => callback({}))
  browserSession.on('will-download', (event) => event.preventDefault())
  browserSession.on('file-system-access-restricted', (_event, _details, callback) =>
    callback('deny'),
  )
  browserSession.webRequest.onBeforeRequest((details, callback) => {
    // Renderer traffic is local application content only. No external URLs, file reads, or API target chosen by the renderer.
    let allowed = false
    try {
      const url = new URL(details.url)
      allowed = url.origin === frontend.origin && !url.username && !url.password
      if (
        ['image', 'media'].includes(details.resourceType) &&
        ['blob:', 'data:'].includes(url.protocol)
      )
        allowed = true
    } catch {
      /* deny */
    }
    callback({ cancel: !allowed })
  })
  window = new BrowserWindow(
    secureWindowOptions(join(__dirname, 'preload.cjs'), browserSession, Boolean(testRoot)),
  )
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  const denyNavigation = (event, details) => {
    const url = typeof details === 'string' ? details : details.url
    if (!ownDocument(url, frontend.origin)) event.preventDefault()
  }
  window.webContents.on('will-navigate', denyNavigation)
  window.webContents.on('will-frame-navigate', (event, details) => {
    if (!details.isMainFrame || !ownDocument(details.url, frontend.origin)) event.preventDefault()
  })
  window.webContents.on('will-redirect', denyNavigation)
  window.webContents.on('render-process-gone', () => {
    void shutdown()
  })
  window.on('close', (event) => {
    if (!stopping) {
      event.preventDefault()
      void shutdown()
    }
  })
  const denied = { ok: false, code: 'IPC_DENIED', message: 'Desktop request denied.' }
  ipcMain.handle('suraksha:desktop-info', (event) => {
    if (stopping || !validSender(event, window, frontend.origin)) return denied
    return {
      desktop: true,
      version: app.getVersion(),
      platform: process.platform,
      setupRequired: setupRequired(backend.database),
      decoderConfigured: Boolean(settings.ffmpegPath),
      runtime: {
        electron: process.versions.electron,
        chromium: process.versions.chrome,
        node: process.versions.node,
      },
    }
  })
  ipcMain.handle('suraksha:setup-new', (event, fields) => {
    if (stopping || !validSender(event, window, frontend.origin)) return denied
    const task = setupBridge(fields)
    setupRequests.add(task)
    void task.finally(() => setupRequests.delete(task))
    return task
  })
  const exportIncident = createIncidentExport({
    analyses: backend.analyses,
    installationPath: settings.installationPath,
    active: () => !stopping && Boolean(ownedWindow()),
    getSession: async () => {
      const cookies = await browserSession.cookies.get({
        url: frontend.origin,
        name: SESSION_COOKIE,
      })
      if (cookies.length !== 1) return null
      return backend.database
        .prepare('SELECT * FROM sessions WHERE token_hash=?')
        .get(hashToken(cookies[0].value))
    },
    pickDestination: async (defaultPath) => {
      const result = await dialog.showSaveDialog(ownedWindow(), {
        title: 'Save incident metadata and references',
        defaultPath,
        filters: [{ name: 'Incident provenance JSON', extensions: ['json'] }],
      })
      return result.canceled ? null : result.filePath
    },
  })
  ipcMain.handle('suraksha:export-incident', (event, fields) => {
    if (stopping || !validSender(event, window, frontend.origin)) return denied
    const task = exportIncident(fields)
    setupRequests.add(task)
    void task.finally(() => setupRequests.delete(task))
    return task
  })
  async function chooseInstallation() {
    if (stopping) return
    try {
      const selection = await pickInstallation(dialog, userData, ownedWindow())
      if (!selection) return
      const confirm = await dialog.showMessageBox(ownedWindow(), {
        type: 'warning',
        title: 'Restart to switch installations',
        message: 'Close the current owned API and restart with the selected installation?',
        detail:
          'The current account/data are not reset or overwritten. The other installation opens only after this process closes its own workers, database and lock.',
        buttons: ['Switch and restart', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      })
      if (confirm.response !== 0) return
      await saveSettings(userData, {
        ...selection,
        ...(settings.ffmpegPath ? { ffmpegPath: settings.ffmpegPath } : {}),
      })
      restart = true
      void shutdown()
    } catch {
      await dialog.showMessageBox(ownedWindow(), {
        type: 'error',
        message:
          'Unable to select that installation. Choose a safe SQLite file or a directory containing exactly one SQLite database. No data was reset.',
        buttons: ['Close'],
      })
    }
  }
  async function chooseDecoder() {
    if (stopping) return
    try {
      const file = await pickDecoder(dialog, ownedWindow())
      if (!file) return
      await saveSettings(userData, { ...settings, ffmpegPath: file })
      restart = true
      void shutdown()
    } catch {
      await dialog.showMessageBox(ownedWindow(), {
        type: 'error',
        message:
          'Decoder selection was not accepted. Choose an independently approved local ffmpeg.exe. No executable was downloaded or run.',
        buttons: ['Close'],
      })
    }
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Installation',
        submenu: [
          {
            label: 'Choose installation…',
            click: () => {
              void chooseInstallation()
            },
          },
          {
            label: 'Select approved decoder…',
            click: () => {
              void chooseDecoder()
            },
          },
          { type: 'separator' },
          {
            label: 'Exit SURAKSHA',
            accelerator: 'Alt+F4',
            click: () => {
              void shutdown()
            },
          },
        ],
      },
      {
        label: 'View',
        submenu: [
          {
            label: 'Toggle fullscreen',
            accelerator: 'F11',
            click: () => {
              if (ownedWindow()) window.setFullScreen(!window.isFullScreen())
            },
          },
        ],
      },
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      },
    ]),
  )
  await window.loadURL(`${frontend.origin}/`)
  started = true
  testStatus({
    state: 'ready',
    frontendPort: frontend.server.address().port,
    backendPort: backend.server.address().port,
    runtime: {
      electron: process.versions.electron,
      chromium: process.versions.chrome,
      node: process.versions.node,
    },
  })
}
