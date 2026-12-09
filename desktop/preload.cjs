'use strict'
/* global process */
const { contextBridge, ipcRenderer } = require('electron')

// No generic IPC, filesystem, HTTP, shell, credentials, or event objects cross this boundary.
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld(
    'surakshaDesktop',
    Object.freeze({
      desktopInfo: () => ipcRenderer.invoke('suraksha:desktop-info'),
      setupNewInstallation: (fields) => ipcRenderer.invoke('suraksha:setup-new', fields),
      exportIncidentProvenance: (fields) => ipcRenderer.invoke('suraksha:export-incident', fields),
    }),
  )
}
