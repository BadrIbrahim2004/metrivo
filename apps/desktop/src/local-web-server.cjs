'use strict'

const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')

const MIME_TYPES = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
])

function startLocalWebServer(webRoot, apiPort) {
  const root = path.resolve(webRoot)
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const proxy = http.request({
        host: '127.0.0.1',
        port: apiPort,
        method: request.method,
        path: `${url.pathname}${url.search}`,
        headers: { ...request.headers, host: `127.0.0.1:${apiPort}` },
      }, (upstream) => {
        response.writeHead(upstream.statusCode ?? 502, upstream.headers)
        upstream.pipe(response)
      })
      proxy.on('error', () => {
        if (!response.headersSent) response.writeHead(502)
        response.end('Metrivo API is unavailable')
      })
      request.pipe(proxy)
      return
    }

    let pathname
    try {
      pathname = decodeURIComponent(url.pathname)
    } catch {
      response.writeHead(400).end('Invalid URL')
      return
    }
    const requestedPath = path.resolve(root, `.${pathname}`)
    if (requestedPath !== root && !requestedPath.startsWith(`${root}${path.sep}`)) {
      response.writeHead(403).end('Forbidden')
      return
    }
    const filePath = pathname === '/' ? path.join(root, 'index.html') : requestedPath
    fs.stat(filePath, (error, stats) => {
      const target = !error && stats.isFile()
        ? filePath
        : path.join(root, 'index.html')
      const stream = fs.createReadStream(target)
      stream.on('error', () => response.writeHead(404).end('Not found'))
      response.setHeader(
        'Content-Type',
        MIME_TYPES.get(path.extname(target).toLowerCase()) ?? 'application/octet-stream',
      )
      response.setHeader('X-Content-Type-Options', 'nosniff')
      stream.pipe(response)
    })
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('Could not bind the local Metrivo web server'))
        return
      }
      resolve({
        origin: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((closeResolve, closeReject) => {
          server.close((error) => error ? closeReject(error) : closeResolve())
        }),
      })
    })
  })
}

module.exports = { startLocalWebServer }
