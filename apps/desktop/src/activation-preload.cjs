'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('metrivoActivationTool', Object.freeze({
  issueCode: (deviceId) => ipcRenderer.invoke('desktop:issue-activation-code', deviceId),
  copyCode: (code) => ipcRenderer.invoke('desktop:copy-activation-code', code),
}))
