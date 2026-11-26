'use strict'

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createActivationCode } = require('../src/device-activation.cjs')

async function main() {
  const deviceId = process.argv[2]
  if (!deviceId) throw new Error('Usage: npm run license:issue -- <device-id>')

  const privateKeyPath = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'Metrivo',
    'activation-private.pem',
  )
  const privateKey = await fs.readFile(privateKeyPath, 'utf8')
  process.stdout.write(`${createActivationCode(deviceId, privateKey)}\n`)
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
})
