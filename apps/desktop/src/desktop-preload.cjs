'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('metrivoDesktop', Object.freeze({
  authenticated: () => ipcRenderer.send('desktop:authenticated'),
}))
