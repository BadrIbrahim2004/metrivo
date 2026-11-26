'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { describe, it } = require('node:test')
const {
  createActivationCode,
  getDeviceId,
  verifyActivationCode,
} = require('../src/device-activation.cjs')

describe('offline device activation', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
  const deviceId = getDeviceId('9a0f4e3a-6c47-41ec-a65a-d441d0c12554')

  function createServerLicense(targetDeviceId) {
    const payload = Buffer.from(JSON.stringify({
      app: 'com.metrivo.desktop',
      deviceId: targetDeviceId,
      issuedAt: new Date().toISOString(),
      licenseId: crypto.randomUUID(),
      version: 2,
    }), 'utf8').toString('base64url')
    const signature = crypto.sign(null, Buffer.from(payload, 'utf8'), privateKey)
      .toString('base64url')
    return `mtr2.${payload}.${signature}`
  }

  it('accepts a server-signed offline license only for its signed device', () => {
    const code = createServerLicense(deviceId)
    assert.equal(verifyActivationCode(code, deviceId, publicKey), true)
    assert.equal(
      verifyActivationCode(code, getDeviceId('another-windows-machine-guid'), publicKey),
      false,
    )
  })

  it('rejects altered, legacy, malformed, and incorrectly signed codes', () => {
    const code = createServerLicense(deviceId)
    const legacyCode = createActivationCode(deviceId, privateKey)
    assert.equal(verifyActivationCode(`${code}x`, deviceId, publicKey), false)
    assert.equal(verifyActivationCode(legacyCode, deviceId, publicKey), false)
    assert.equal(verifyActivationCode('not-a-license', deviceId, publicKey), false)

    const otherKey = crypto.generateKeyPairSync('ed25519').publicKey
    assert.equal(verifyActivationCode(code, deviceId, otherKey), false)
  })

  it('derives a stable, opaque device identifier from the Windows machine id', () => {
    assert.equal(getDeviceId(' ABCD-1234-EFGH-5678 '), getDeviceId('abcd-1234-efgh-5678'))
    assert.notEqual(getDeviceId('abcd-1234-efgh-5678'), getDeviceId('abcd-1234-efgh-5679'))
    assert.throws(() => getDeviceId('short'), /معرّف جهاز Windows/)
  })
})
