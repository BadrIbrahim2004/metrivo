'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('metrivoDesktopSetup', Object.freeze({
  saveConfiguration: (configuration) =>
    ipcRenderer.invoke('desktop:save-configuration', configuration),
  getSetupState: () => ipcRenderer.invoke('desktop:get-setup-state'),
  requestActivationCode: (deviceId) =>
    ipcRenderer.invoke('desktop:request-activation-code', deviceId),
  finishSetup: () => ipcRenderer.send('desktop:finish-setup'),
  restartAfterLocalSetup: () => ipcRenderer.send('desktop:restart-after-local-setup'),
}))
