'use strict'

const crypto = require('node:crypto')

const APP_ID = 'com.metrivo.desktop'
const TOKEN_PREFIX = 'mtr2'
const LEGACY_TOKEN_PREFIX = 'mtr1'

function getDeviceId(machineGuid) {
  if (typeof machineGuid !== 'string' || machineGuid.trim().length < 16) {
    throw new Error('تعذر قراءة معرّف جهاز Windows.')
  }
  return crypto
    .createHash('sha256')
    .update(`${APP_ID}:${machineGuid.trim().toLowerCase()}`, 'utf8')
    .digest('base64url')
}

function createActivationCode(deviceId, privateKey) {
  if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(deviceId)) {
    throw new Error('معرّف الجهاز غير صالح.')
  }
  const payload = Buffer.from(JSON.stringify({
    app: APP_ID,
    deviceId,
    issuedAt: new Date().toISOString(),
    version: 1,
  }), 'utf8').toString('base64url')
  const signature = crypto.sign(null, Buffer.from(payload, 'utf8'), privateKey)
    .toString('base64url')
  return `${LEGACY_TOKEN_PREFIX}.${payload}.${signature}`
}

function verifyActivationCode(code, deviceId, publicKey) {
  if (typeof code !== 'string' || typeof deviceId !== 'string') return false
  const parts = code.trim().split('.')
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return false

  try {
    const payloadBytes = Buffer.from(parts[1], 'base64url')
    const payload = JSON.parse(payloadBytes.toString('utf8'))
    if (
      payload.app !== APP_ID ||
      payload.deviceId !== deviceId ||
      payload.version !== 2 ||
      typeof payload.licenseId !== 'string' ||
      typeof payload.issuedAt !== 'string' ||
      !Number.isFinite(Date.parse(payload.issuedAt))
    ) {
      return false
    }
    return crypto.verify(
      null,
      Buffer.from(parts[1], 'utf8'),
      publicKey,
      Buffer.from(parts[2], 'base64url'),
    )
  } catch {
    return false
  }
}

module.exports = { createActivationCode, getDeviceId, verifyActivationCode }
