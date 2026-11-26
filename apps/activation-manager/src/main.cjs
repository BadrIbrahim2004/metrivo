'use strict'

const { app, BrowserWindow, clipboard, dialog, ipcMain } = require('electron')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createActivationCode } = require('./device-activation.cjs')

function getPrivateKeyPath() {
  const localAppData = process.env.LOCALAPPDATA ||
    path.join(os.homedir(), 'AppData', 'Local')
  return path.join(localAppData, 'Metrivo', 'activation-private.pem')
}

function createWindow() {
  const window = new BrowserWindow({
    width: 620,
    height: 620,
    minWidth: 520,
    minHeight: 520,
    resizable: true,
    autoHideMenuBar: true,
    backgroundColor: '#f7f7f2',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  })

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== `file://${path.join(__dirname, 'index.html').replaceAll('\\', '/')}`) {
      event.preventDefault()
    }
  })
  void window.loadFile(path.join(__dirname, 'index.html'))
  return window
}

function registerActivationHandlers(window) {
  ipcMain.handle('activation:issue', async (event, deviceId) => {
    if (event.sender !== window.webContents || window.isDestroyed()) {
      throw new Error('نافذة إصدار الأكواد غير متاحة.')
    }
    if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(deviceId.trim())) {
      throw new Error('معرّف الجهاز غير صالح. انسخه كما يظهر في شاشة التفعيل.')
    }
    const privateKey = await fs.readFile(getPrivateKeyPath(), 'utf8')
    return createActivationCode(deviceId.trim(), privateKey)
  })

  ipcMain.handle('activation:copy', (event, code) => {
    if (event.sender !== window.webContents || window.isDestroyed()) {
      throw new Error('نافذة إصدار الأكواد غير متاحة.')
    }
    if (typeof code !== 'string' || !/^mtr1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(code)) {
      throw new Error('كود التفعيل غير صالح للنسخ.')
    }
    clipboard.writeText(code)
    return true
  })
}

app.setName('Metrivo Code Issuer')
app.setAppUserModelId('com.metrivo.activation')

const hasSingleInstance = app.requestSingleInstanceLock()
if (!hasSingleInstance) {
  app.quit()
} else {
  app.whenReady().then(async () => {
    try {
      await fs.access(getPrivateKeyPath())
    } catch (error) {
      const message = error.code === 'ENOENT'
        ? 'مفتاح إصدار الأكواد غير موجود على هذا الجهاز. ثبّت أداة الإصدار على الجهاز الذي يحتوي المفتاح الخاص.'
        : `تعذر فتح مفتاح إصدار الأكواد: ${error.message}`
      await dialog.showErrorBox('تعذر فتح أداة تفعيل Metrivo', message)
      app.quit()
      return
    }

    const window = createWindow()
    registerActivationHandlers(window)
  })

  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows()
    if (window) {
      if (window.isMinimized()) window.restore()
      window.focus()
    }
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
