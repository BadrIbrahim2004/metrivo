'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { startLocalWebServer } = require('./local-web-server.cjs')

async function waitForApi(child, port, logPath) {
  const deadline = Date.now() + 30_000
  let lastUnhealthyResponse = ''
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error('تعذر تشغيل خدمة Metrivo المحلية. راجع سجل api.log داخل بيانات التطبيق.')
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(1_000),
      })
      if (response.ok) return
      const body = await response.text()
      lastUnhealthyResponse =
        `Health endpoint returned HTTP ${response.status}: ${body.slice(0, 1_000)}\n`
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }
  await fs.appendFile(
    logPath,
    `\nAPI health check timed out.\n${lastUnhealthyResponse}`,
    'utf8',
  ).catch(() => {})
  throw new Error('استغرقت خدمة Metrivo المحلية وقتًا طويلًا في التشغيل. راجع سجل api.log داخل بيانات التطبيق.')
}

function stopChild(child) {
  if (!child || child.exitCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill()
      resolve()
    }, 5_000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    child.kill()
  })
}

async function startLocalServices({ electronPath, resourcesPath, userDataPath, databaseUrl, jwtSecret }) {
  const apiRoot = path.join(resourcesPath, 'api')
  const apiEntry = path.join(apiRoot, 'dist', 'src', 'main.js')
  const apiLogPath = path.join(userDataPath, 'logs', 'api.log')
  await fs.mkdir(path.dirname(apiLogPath), { recursive: true })
  const appendLog = (chunk) => {
    void fs.appendFile(apiLogPath, chunk, 'utf8').catch(() => {})
  }
  const portServer = require('node:net').createServer()
  await new Promise((resolve, reject) => {
    portServer.once('error', reject)
    portServer.listen(0, '127.0.0.1', resolve)
  })
  const address = portServer.address()
  await new Promise((resolve, reject) => {
    portServer.close((error) => error ? reject(error) : resolve())
  })
  if (!address || typeof address === 'string') {
    throw new Error('تعذر تحديد منفذ آمن لخدمة Metrivo المحلية.')
  }
  const apiPort = address.port
  const child = spawn(electronPath, [apiEntry], {
    cwd: apiRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      NODE_PATH: [path.join(apiRoot, 'vendor_modules'), process.env.NODE_PATH]
        .filter(Boolean)
        .join(path.delimiter),
      HOST: '127.0.0.1',
      PORT: String(apiPort),
      DATABASE_URL: databaseUrl,
      AUTH_ACCESS_TOKEN_SECRET: jwtSecret,
      AUTH_ACCESS_TOKEN_ISSUER: 'metrivo.api',
      AUTH_ACCESS_TOKEN_AUDIENCE: 'metrivo.app',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  child.stdout.on('data', appendLog)
  child.stderr.on('data', appendLog)

  try {
    await waitForApi(child, apiPort, apiLogPath)
    const webRoot = path.join(resourcesPath, 'web')
    const webServer = await startLocalWebServer(webRoot, apiPort)
    return {
      origin: webServer.origin,
      close: async () => {
        await webServer.close()
        await stopChild(child)
      },
    }
  } catch (error) {
    await stopChild(child)
    throw error
  }
}

module.exports = { startLocalServices }
