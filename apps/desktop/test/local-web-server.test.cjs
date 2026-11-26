'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { after, describe, it } = require('node:test')
const { startLocalWebServer } = require('../src/local-web-server.cjs')

function request(urlPath, port) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}${urlPath}`, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => resolve({
        status: response.statusCode,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    }).on('error', reject)
  })
}

describe('local web server', () => {
  let directory
  let appServer
  let apiServer

  after(async () => {
    await appServer?.close()
    await new Promise((resolve) => apiServer?.close(resolve) ?? resolve())
    if (directory) await fs.rm(directory, { recursive: true, force: true })
  })

  it('serves the SPA and proxies API requests without binding outside loopback', async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'metrivo-web-test-'))
    await fs.writeFile(path.join(directory, 'index.html'), '<main>Metrivo local</main>')
    await fs.writeFile(path.join(directory, 'asset.js'), 'window.local=true')
    apiServer = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end('{"status":"ok"}')
    })
    await new Promise((resolve) => apiServer.listen(0, '127.0.0.1', resolve))
    const apiPort = apiServer.address().port
    appServer = await startLocalWebServer(directory, apiPort)

    const origin = new URL(appServer.origin)
    assert.equal(origin.hostname, '127.0.0.1')
    assert.match((await request('/', origin.port)).body, /Metrivo local/)
    assert.equal((await request('/missing-route', origin.port)).status, 200)
    assert.equal((await request('/api/health', origin.port)).body, '{"status":"ok"}')
    assert.equal((await request('/asset.js', origin.port)).body, 'window.local=true')
  })
})
