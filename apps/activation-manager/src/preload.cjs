'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('metrivoActivationTool', Object.freeze({
  issueCode: (deviceId) => ipcRenderer.invoke('activation:issue', deviceId),
  copyCode: (code) => ipcRenderer.invoke('activation:copy', code),
}))
