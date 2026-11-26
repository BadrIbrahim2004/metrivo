'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const vm = require('node:vm')
const { describe, it } = require('node:test')

async function loadSetupFlow(mode, saveResult, setupState = {}) {
  const source = await fs.readFile(
    path.join(__dirname, '..', 'src', 'setup.js'),
    'utf8',
  )
  const elements = new Map()
  const timers = []
  const calls = { finish: 0, restart: 0 }

  function createElement() {
    const listeners = new Map()
    return {
      addEventListener: (name, callback) => listeners.set(name, callback),
      listeners,
      hidden: false,
      disabled: false,
      required: false,
      textContent: '',
      value: '',
    }
  }

  const localMode = { ...createElement(), value: 'local', checked: mode === 'local' }
  const serverMode = { ...createElement(), value: 'server', checked: mode === 'server' }
  const api = {
    getSetupState: async () => ({ mode, localActivated: true, ...setupState }),
    saveConfiguration: async () => saveResult,
    finishSetup: () => { calls.finish += 1 },
    restartAfterLocalSetup: () => { calls.restart += 1 },
  }

  const document = {
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, createElement())
      return elements.get(selector)
    },
    querySelectorAll: () => [localMode, serverMode],
  }
  vm.runInNewContext(source, {
    document,
    window: { metrivoDesktopSetup: api },
    setTimeout: (callback) => timers.push(callback),
  }, { filename: 'setup.js' })

  return {
    calls,
    elements,
    localMode,
    serverMode,
    timers,
  }
}

describe('desktop setup completion flow', () => {
  it('moves to a dedicated local shop setup page after OTP activation', async () => {
    const flow = await loadSetupFlow('local', { activationRequired: true }, {
      localActivated: false,
    })
    const submit = flow.elements.get('#server-form').listeners.get('submit')

    await submit({ preventDefault() {} })

    assert.equal(flow.elements.get('#mode-setup-page').hidden, true)
    assert.equal(flow.elements.get('#local-owner-page').hidden, false)
    assert.equal(flow.elements.get('#owner-username').required, true)
    assert.equal(flow.elements.get('#owner-password').disabled, false)
  })

  it('shows a restart message before requesting the local setup restart', async () => {
    const flow = await loadSetupFlow('local', { restartRequired: true })
    const submit = flow.elements.get('#server-form').listeners.get('submit')

    await submit({ preventDefault() {} })

    assert.match(flow.elements.get('#form-status').textContent, /إعادة تشغيل/)
    assert.equal(flow.elements.get('#form-status').hidden, false)
    assert.equal(flow.timers.length, 1)
    assert.equal(flow.calls.finish, 0)
    flow.timers[0]()
    assert.equal(flow.calls.restart, 1)
  })

  it('closes the setup window only after server setup succeeds', async () => {
    const flow = await loadSetupFlow('server', true)
    const submit = flow.elements.get('#server-form').listeners.get('submit')

    await submit({ preventDefault() {} })

    assert.equal(flow.calls.finish, 1)
    assert.equal(flow.calls.restart, 0)
  })
})
