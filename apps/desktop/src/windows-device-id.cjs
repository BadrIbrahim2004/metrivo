'use strict'

const { execFileSync } = require('node:child_process')
const { getDeviceId } = require('./device-activation.cjs')

function getWindowsDeviceId() {
  if (process.platform !== 'win32') {
    throw new Error('تفعيل وضع Local متاح على Windows فقط.')
  }

  let output
  try {
    output = execFileSync(
      'reg.exe',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    )
  } catch {
    throw new Error('تعذر قراءة معرّف جهاز Windows؛ لا يمكن تفعيل وضع Local.')
  }
  const machineGuid = output.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i)?.[1]
  return getDeviceId(machineGuid)
}

module.exports = { getWindowsDeviceId }
