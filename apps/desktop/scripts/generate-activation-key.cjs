'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('Generate the activation key on your Windows computer.')
  }

  const privateKeyPath = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'Metrivo',
    'activation-private.pem',
  )
  const publicKeyPath = path.join(__dirname, '..', 'src', 'activation-public.pem')
  await fs.mkdir(path.dirname(privateKeyPath), { recursive: true })

  try {
    await fs.access(privateKeyPath)
    throw new Error(`An activation key already exists at ${privateKeyPath}; refusing to replace it.`)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  let keyPair
  let privateKeyWritten = false
  try {
    keyPair = crypto.generateKeyPairSync('ed25519', {
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    })
    await fs.writeFile(privateKeyPath, keyPair.privateKey, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    privateKeyWritten = true
    await fs.writeFile(publicKeyPath, keyPair.publicKey, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if (privateKeyWritten) await fs.rm(privateKeyPath, { force: true })
    throw error
  }

  const identity = `${process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\` : ''}${process.env.USERNAME}`
  const permissions = spawnSync('icacls.exe', [
    privateKeyPath,
    '/inheritance:r',
    '/grant:r',
    `${identity}:(F)`,
  ], { encoding: 'utf8', windowsHide: true })
  if (permissions.error || permissions.status !== 0) {
    await fs.rm(privateKeyPath, { force: true })
    await fs.rm(publicKeyPath, { force: true })
    throw permissions.error || new Error('Could not restrict access to the private activation key.')
  }

  process.stdout.write(
    `Activation signing key created.\nPrivate key: ${privateKeyPath}\nPublic key: ${publicKeyPath}\n` +
    'Keep the private key offline and backed up. Never copy it to a customer computer or installer.\n',
  )
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
})
