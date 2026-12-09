export function ownDocument(url, origin) {
  try {
    const parsed = new URL(url)
    return (
      parsed.origin === origin &&
      !parsed.username &&
      !parsed.password &&
      (parsed.pathname === '/' || parsed.pathname === '/index.html') &&
      !parsed.search
    )
  } catch {
    return false
  }
}

export function validSender(event, window, origin) {
  const frame = event?.senderFrame
  return Boolean(
    window &&
    !window.isDestroyed() &&
    event.sender === window.webContents &&
    frame &&
    frame === event.sender.mainFrame &&
    frame.origin === origin &&
    ownDocument(frame.url, origin),
  )
}

export function videoRequestAllowed(contents, owner, origin, details) {
  return Boolean(
    contents &&
    contents === owner &&
    ownDocument(contents.getURL(), origin) &&
    details?.isMainFrame === true &&
    ownDocument(details.requestingUrl, origin) &&
    Array.isArray(details.mediaTypes) &&
    details.mediaTypes.length === 1 &&
    details.mediaTypes[0] === 'video',
  )
}

export function secureWindowOptions(preload, session, hidden = false) {
  return {
    title: 'SURAKSHA',
    width: 1440,
    height: 940,
    minWidth: 960,
    minHeight: 680,
    show: !hidden,
    backgroundColor: '#101719',
    webPreferences: {
      preload,
      session,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: false,
      webviewTag: false,
      experimentalFeatures: false,
      spellcheck: false,
      navigateOnDragDrop: false,
    },
  }
}
