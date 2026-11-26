const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const { isOrderPopupUrl, normalizeServerUrl } = require('./server-url.cjs')
const { createLocalSecrets, findAvailablePort, startLocalDatabase } = require('./local-database.cjs')
const { startLocalServices } = require('./local-services.cjs')
const { verifyActivationCode } = require('./device-activation.cjs')
const { getWindowsDeviceId } = require('./windows-device-id.cjs')

const ORDER_TYPES = new Set(['TAKEAWAY', 'DINE_IN', 'DELIVERY'])
const SERVER_PARTITION = 'persist:metrivo'
const DESKTOP_PRELOAD_PATH = path.join(__dirname, 'desktop-preload.cjs')
const SETUP_PRELOAD_PATH = path.join(__dirname, 'setup-preload.cjs')

let mainWindow
let setupWindow
let serverOrigin
let mainClosePromptOpen = false
let localDatabase
let localServices
let isQuitting = false
let shutdownPromise

function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json')
}

async function readConfiguration() {
  try {
    const config = JSON.parse(await fs.readFile(getConfigPath(), 'utf8'))
    if (config.mode === 'local' || config.mode === 'server') return config
    if (typeof config.serverUrl === 'string') {
      return { mode: 'server', serverUrl: normalizeServerUrl(config.serverUrl) }
    }
    return null
  } catch (error) {
    if (error.code === 'ENOENT') return null
    if (error instanceof SyntaxError) throw new Error('إعداد تطبيق Metrivo غير صالح. أعد اختيار طريقة التشغيل.')
    throw error
  }
}

function getResourcesPath() {
  return app.isPackaged
    ? process.resourcesPath
    : path.resolve(__dirname, '..', '.runtime')
}

async function writeConfiguration(config) {
  const configPath = getConfigPath()
  await fs.mkdir(path.dirname(configPath), { recursive: true })
  await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8')
}

async function hasValidLocalActivation(code, deviceId) {
  if (!code) return false
  const publicKey = await fs.readFile(path.join(__dirname, 'activation-public.pem'), 'utf8')
  return verifyActivationCode(code, deviceId, publicKey)
}

async function getActivationApiOrigin() {
  const configPath = path.join(getResourcesPath(), 'activation-config.json')
  const configuration = JSON.parse(await fs.readFile(configPath, 'utf8'))
  const url = new URL(configuration.apiUrl)
  if (
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('إعداد خدمة التفعيل غير صالح. أعد تثبيت نسخة Metrivo مهيأة.')
  }
  return url.origin
}

async function callActivationApi(pathname, body) {
  const origin = await getActivationApiOrigin()
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15_000)
  let response
  try {
    response = await fetch(new URL(pathname, origin), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } catch (error) {
    throw new Error(
      error.name === 'AbortError'
        ? 'انتهت مهلة الاتصال بخدمة التفعيل. تحقق من الإنترنت وحاول مرة أخرى.'
        : 'تعذر الاتصال بخدمة التفعيل. تحقق من الإنترنت وحاول مرة أخرى.',
    )
  } finally {
    clearTimeout(timeout)
  }

  if (response.status === 429) {
    throw new Error('محاولات كثيرة. انتظر قليلًا ثم اطلب رمزًا جديدًا.')
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 400) {
      throw new Error('رمز التفعيل غير صحيح أو انتهت صلاحيته. اطلب رمزًا جديدًا.')
    }
    throw new Error('خدمة التفعيل غير متاحة حاليًا. حاول مرة أخرى لاحقًا.')
  }
  return response.json()
}

async function requestActivationCode(event, deviceId) {
  if (!setupWindow || event.sender !== setupWindow.webContents) {
    throw new Error('طلب التفعيل غير متاح من هذه النافذة.')
  }
  if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(deviceId)) {
    throw new Error('معرّف الجهاز غير صالح.')
  }
  return callActivationApi('/api/activation/request', { deviceId })
}

async function runBootstrap(resourcesPath, databaseUrl, credentials) {
  const bootstrapPath = path.join(resourcesPath, 'api', 'dist', 'scripts', 'bootstrap-local-admin.js')
  const apiRoot = path.join(resourcesPath, 'api')
  const child = spawn(process.execPath, [bootstrapPath], {
    cwd: apiRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      NODE_PATH: [path.join(apiRoot, 'vendor_modules'), process.env.NODE_PATH]
        .filter(Boolean)
        .join(path.delimiter),
      DATABASE_URL: databaseUrl,
      BOOTSTRAP_OWNER_ROLE: 'metrivo_local_owner',
      BOOTSTRAP_ADMIN_EMAIL: credentials.email,
      BOOTSTRAP_ADMIN_USERNAME: credentials.username,
      BOOTSTRAP_ADMIN_PASSWORD: credentials.password,
      BOOTSTRAP_ADMIN_NAME: credentials.ownerName,
      BOOTSTRAP_TENANT_NAME: credentials.storeName,
      BOOTSTRAP_BRANCH_NAME: credentials.branchName,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })

  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk.toString() })
  child.stderr.on('data', (chunk) => { output += chunk.toString() })
  const exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', resolve)
  })
  if (exitCode !== 0) {
    throw new Error(`تعذر إنشاء حساب مدير Metrivo المحلي. ${output.trim()}`)
  }
}

async function startLocalMode(config, credentials) {
  if (localServices) return localServices

  const resourcesPath = getResourcesPath()
  localDatabase = await startLocalDatabase({
    userDataPath: app.getPath('userData'),
    resourcesPath,
    config,
  })

  try {
    if (!config.localOwnerCreated) {
      if (!credentials?.email || !credentials?.username || !credentials?.password) {
        throw new Error('أدخل البريد واسم المستخدم وكلمة المرور لإنشاء حساب مدير الجهاز المحلي.')
      }
      await runBootstrap(
        resourcesPath,
        localDatabase.migratorDatabaseUrl,
        credentials,
      )
      config.localOwnerCreated = true
      config.localOwnerEmail = credentials.email.trim().toLowerCase()
      config.localOwnerUsername = credentials.username
      await writeConfiguration(config)
    }

    localServices = await startLocalServices({
      electronPath: process.execPath,
      resourcesPath,
      userDataPath: app.getPath('userData'),
      databaseUrl: localDatabase.databaseUrl,
      jwtSecret: config.jwtSecret,
    })
    return localServices
  } catch (error) {
    await localDatabase.database.stop()
    localDatabase = null
    throw error
  }
}

function createWindowOptions(isPrimary = false) {
  return {
    width: isPrimary ? 700 : 1440,
    height: isPrimary ? 660 : 900,
    minWidth: isPrimary ? 540 : 1024,
    minHeight: isPrimary ? 500 : 700,
    center: isPrimary,
    show: false,
    backgroundColor: '#f7f7f2',
    autoHideMenuBar: true,
    webPreferences: {
      partition: SERVER_PARTITION,
      preload: DESKTOP_PRELOAD_PATH,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
    },
  }
}

function attachNavigationPolicy(window) {
  window.webContents.on('did-create-window', (childWindow) => {
    attachNavigationPolicy(childWindow)
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isOrderPopupUrl(url, serverOrigin)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { ...createWindowOptions(), show: true },
      }
    }

    try {
      const target = new URL(url)
      if (target.origin !== serverOrigin && ['https:', 'http:'].includes(target.protocol)) {
        openExternalUrl(target.toString())
      }
    } catch {
      return { action: 'deny' }
    }
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (event, targetUrl) => {
    let target
    try {
      target = new URL(targetUrl)
    } catch {
      event.preventDefault()
      return
    }
    if (target.origin !== serverOrigin) {
      event.preventDefault()
      if (['https:', 'http:'].includes(target.protocol)) openExternalUrl(target.toString())
    }
  })

  window.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3 && !window.isDestroyed()) {
      void dialog.showMessageBox(window, {
        type: 'error',
        title: 'تعذر الاتصال بـ Metrivo',
        message: 'تعذر فتح الموقع. تحقق من اتصال الإنترنت ورابط السيرفر، ثم أعد المحاولة.',
        detail: description,
        buttons: ['إعادة المحاولة', 'إعدادات السيرفر'],
      }).then(({ response }) => {
        if (response === 0) window.webContents.reload()
        else openSetupWindow()
      })
    }
  })
}

function openExternalUrl(url) {
  void shell.openExternal(url).catch((error) => {
    void dialog.showErrorBox('تعذر فتح الرابط', error.message)
  })
}

async function openMainWindow(orderType) {
  const config = await readConfiguration()
  if (!config) return openSetupWindow()
  if (config.mode === 'server') {
    serverOrigin = normalizeServerUrl(config.serverUrl)
  } else {
    const deviceId = getWindowsDeviceId()
    if (!(await hasValidLocalActivation(config.localActivationCode, deviceId)) ||
        !config.localOwnerCreated) {
      return openSetupWindow()
    }
    const services = await startLocalMode(config)
    serverOrigin = services.origin
  }

  const window = new BrowserWindow(createWindowOptions(true))
  mainWindow = window
  mainClosePromptOpen = false
  attachNavigationPolicy(window)
  window.on('close', (event) => {
    if (window !== mainWindow || window.allowCloseAfterConfirmation) return
    event.preventDefault()
    confirmMainWindowClose(window)
  })
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })
  window.once('ready-to-show', () => window.show())

  const url = new URL(serverOrigin)
  url.searchParams.set('metrivoDesktop', '1')
  if (ORDER_TYPES.has(orderType)) url.searchParams.set('metrivoOrderType', orderType)
  await window.loadURL(url.toString())
}

function confirmMainWindowClose(window) {
  if (mainClosePromptOpen) return
  mainClosePromptOpen = true

  void dialog.showMessageBox(window, {
    type: 'warning',
    title: 'إغلاق Metrivo',
    message: 'إغلاق الصفحة الرئيسية سيغلق كل الصفحات المفتوحة.',
    detail: 'هل تريد إغلاق التطبيق؟',
    buttons: ['إلغاء', 'إغلاق التطبيق'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  }).then(({ response }) => {
    if (response !== 1) return
    window.allowCloseAfterConfirmation = true
    for (const otherWindow of BrowserWindow.getAllWindows()) {
      if (otherWindow !== window) otherWindow.destroy()
    }
    window.close()
  }).catch((error) => {
    void dialog.showErrorBox('تعذر إغلاق Metrivo', error.message)
  }).finally(() => {
    mainClosePromptOpen = false
  })
}

async function openSetupWindow() {
  if (setupWindow && !setupWindow.isDestroyed()) {
    setupWindow.focus()
    return
  }

  setupWindow = new BrowserWindow({
    width: 620,
    height: 760,
    minWidth: 520,
    minHeight: 620,
    resizable: true,
    autoHideMenuBar: true,
    backgroundColor: '#f7f7f2',
    webPreferences: {
      preload: SETUP_PRELOAD_PATH,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  })
  setupWindow.on('closed', () => { setupWindow = null })
  await setupWindow.loadFile(path.join(__dirname, 'setup.html'))
}

async function saveConfiguration(event, input) {
  if (!setupWindow || event.sender !== setupWindow.webContents) {
    throw new Error('إعداد التشغيل غير متاح من هذه النافذة.')
  }
  if (!input || (input.mode !== 'server' && input.mode !== 'local')) {
    throw new Error('اختر التشغيل على جهازك أو على سيرفر.')
  }

  if (input.mode === 'server') {
    const origin = normalizeServerUrl(input.serverUrl)
    const existing = await readConfiguration()
    await writeConfiguration({
      ...(existing?.mode === 'local' ? existing : {}),
      mode: 'server',
      serverUrl: origin,
    })
    serverOrigin = origin
  } else {
    const existing = await readConfiguration()
    const localConfig = existing?.mode === 'local' ? existing : {}
    const submittedActivation = typeof input.activationCode === 'string'
      ? input.activationCode.trim()
      : ''
    const deviceId = getWindowsDeviceId()
    const activationCode = submittedActivation || localConfig.localActivationCode
    if (!(await hasValidLocalActivation(activationCode, deviceId))) {
      if (!/^\d{6}$/.test(submittedActivation)) {
        throw new Error('اطلب رمز التفعيل على بريد المالك ثم أدخل الرمز المكوّن من 6 أرقام.')
      }
      const result = await callActivationApi('/api/activation/verify', {
        deviceId,
        code: submittedActivation,
      })
      if (typeof result.activationCode !== 'string' ||
          !(await hasValidLocalActivation(result.activationCode, deviceId))) {
        throw new Error('تعذر التحقق من رخصة هذا الجهاز. اطلب رمزًا جديدًا.')
      }
      await writeConfiguration({
        ...localConfig,
        mode: 'local',
        localActivationCode: result.activationCode,
      })
      return { activationRequired: true }
    }

    const credentials = {
      email: typeof input.ownerEmail === 'string' ? input.ownerEmail.trim() : '',
      username: typeof input.ownerUsername === 'string'
        ? input.ownerUsername.trim().toLowerCase()
        : '',
      password: typeof input.ownerPassword === 'string' ? input.ownerPassword : '',
      ownerName: typeof input.ownerName === 'string' ? input.ownerName.trim() : '',
      storeName: typeof input.storeName === 'string' ? input.storeName.trim() : '',
      branchName: typeof input.branchName === 'string' ? input.branchName.trim() : '',
    }
    if (!localConfig.localOwnerCreated) {
      if (!credentials.storeName || credentials.storeName.length > 200) {
        throw new Error('أدخل اسم المحل (بحد أقصى 200 حرف).')
      }
      if (!credentials.branchName || credentials.branchName.length > 200) {
        throw new Error('أدخل اسم الفرع (بحد أقصى 200 حرف).')
      }
      if (credentials.ownerName.length > 200) {
        throw new Error('اسم صاحب المحل يجب ألا يتجاوز 200 حرف.')
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(credentials.email) ||
          credentials.email.length > 254) {
        throw new Error('أدخل بريدًا إلكترونيًا صحيحًا لحساب مدير الجهاز.')
      }
      if (!/^[a-z0-9._-]{3,32}$/.test(credentials.username)) {
        throw new Error('اسم المستخدم يجب أن يكون من 3 إلى 32 حرفًا إنجليزيًا أو رقمًا أو نقطة أو شرطة.')
      }
      if (credentials.password.length < 6) {
        throw new Error('كلمة المرور يجب ألا تقل عن 6 أحرف.')
      }
    }

    const secrets = createLocalSecrets()
    const config = {
      ...localConfig,
      mode: 'local',
      localActivationCode: activationCode,
      localStoreName: localConfig.localStoreName ?? credentials.storeName,
      localBranchName: localConfig.localBranchName ?? credentials.branchName,
      localOwnerName: localConfig.localOwnerName ?? credentials.ownerName,
      localOwnerUsername: localConfig.localOwnerUsername ?? credentials.username,
      databasePassword: localConfig.databasePassword ?? secrets.databasePassword,
      migratorPassword: localConfig.migratorPassword ?? secrets.migratorPassword,
      appPassword: localConfig.appPassword ?? secrets.appPassword,
      jwtSecret: localConfig.jwtSecret ?? secrets.jwtSecret,
      postgresPort: localConfig.postgresPort ?? await findAvailablePort(),
    }
    await writeConfiguration(config)
    const restartRequired = !config.localOwnerCreated
    const services = await startLocalMode(config, credentials)
    serverOrigin = services.origin
    return { restartRequired }
  }

  const previousWindow = mainWindow
  await openMainWindow()
  if (previousWindow && previousWindow !== mainWindow && !previousWindow.isDestroyed()) {
    previousWindow.allowCloseAfterConfirmation = true
    previousWindow.close()
  }
  return true
}

async function getSetupState(event) {
  if (!setupWindow || event.sender !== setupWindow.webContents) {
    throw new Error('إعداد التشغيل غير متاح من هذه النافذة.')
  }
  const config = await readConfiguration()
  const deviceId = process.platform === 'win32' ? getWindowsDeviceId() : ''
  return {
    mode: config?.mode ?? '',
    serverUrl: config?.mode === 'server' ? config.serverUrl : '',
    localDeviceId: deviceId,
    localActivated: deviceId
      ? await hasValidLocalActivation(config?.localActivationCode, deviceId)
      : false,
    localOwnerCreated: Boolean(config?.localOwnerCreated),
    localOwnerUsername: config?.localOwnerUsername ?? '',
    localOwnerEmail: config?.localOwnerEmail ?? '',
    localOwnerName: config?.localOwnerName ?? '',
    localStoreName: config?.localStoreName ?? '',
    localBranchName: config?.localBranchName ?? '',
  }
}

function installApplicationMenu() {
  const template = [
    {
      label: 'Metrivo',
      submenu: [
        { label: 'تغيير إعداد التشغيل', click: () => { void openSetupWindow() } },
        { type: 'separator' },
        { role: 'quit', label: 'إغلاق التطبيق' },
      ],
    },
    {
      label: 'عرض',
      submenu: [
        { role: 'reload', label: 'إعادة تحميل' },
        { role: 'togglefullscreen', label: 'ملء الشاشة' },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

app.setName('Metrivo')
app.setAppUserModelId('com.metrivo.desktop')
ipcMain.handle('desktop:save-configuration', saveConfiguration)
ipcMain.handle('desktop:get-setup-state', getSetupState)
ipcMain.handle('desktop:request-activation-code', requestActivationCode)
ipcMain.on('desktop:finish-setup', (event) => {
  if (!setupWindow || setupWindow.isDestroyed() || event.sender !== setupWindow.webContents) return
  setupWindow.close()
})
ipcMain.on('desktop:restart-after-local-setup', (event) => {
  if (!setupWindow || setupWindow.isDestroyed() || event.sender !== setupWindow.webContents) return
  app.relaunch()
  app.quit()
})
ipcMain.on('desktop:authenticated', (event) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return
  mainWindow.setMinimumSize(1024, 700)
  mainWindow.maximize()
})

const hasSingleInstance = app.requestSingleInstanceLock()
if (!hasSingleInstance) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus()
    else void openSetupWindow()
  })

  app.whenReady().then(async () => {
    installApplicationMenu()
    try {
      await openMainWindow()
    } catch (error) {
      await dialog.showErrorBox('تعذر تشغيل Metrivo', error.message)
      await openSetupWindow()
    }
  })

  app.on('activate', () => {
    if (!mainWindow && !setupWindow) void openMainWindow()
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', (event) => {
  if (isQuitting) return
  event.preventDefault()
  if (shutdownPromise) return
  shutdownPromise = (async () => {
    if (localServices) {
      await localServices.close()
      localServices = null
    }
    if (localDatabase?.database) {
      await localDatabase.database.stop()
      localDatabase = null
    }
  })().catch(async (error) => {
    await dialog.showErrorBox('تعذر إيقاف Metrivo', error.message)
  }).finally(() => {
    isQuitting = true
    app.quit()
  })
})
