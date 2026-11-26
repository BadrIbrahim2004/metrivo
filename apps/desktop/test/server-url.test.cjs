'use strict'

const assert = require('node:assert/strict')
const { describe, it } = require('node:test')
const { isOrderPopupUrl, normalizeServerUrl } = require('../src/server-url.cjs')

describe('desktop server URL policy', () => {
  it('normalizes an HTTPS origin and allows local development origins', () => {
    assert.equal(normalizeServerUrl(' https://metrivo.example.com/ '), 'https://metrivo.example.com')
    assert.equal(normalizeServerUrl('http://localhost:5173'), 'http://localhost:5173')
    assert.equal(normalizeServerUrl('http://127.0.0.1:5173'), 'http://127.0.0.1:5173')
  })

  it('rejects insecure, credentialed, and path-based server URLs', () => {
    for (const value of [
      'http://metrivo.example.com',
      'https://user:password@metrivo.example.com',
      'https://metrivo.example.com/app',
      'https://metrivo.example.com/?other=1',
      'file:///C:/private',
    ]) {
      assert.throws(() => normalizeServerUrl(value), Error)
    }
  })

  it('only opens cashier windows for supported order types on the configured origin', () => {
    assert.equal(
      isOrderPopupUrl('https://metrivo.example.com/?metrivoOrderType=DELIVERY', 'https://metrivo.example.com'),
      true,
    )
    assert.equal(
      isOrderPopupUrl('https://other.example.com/?metrivoOrderType=DELIVERY', 'https://metrivo.example.com'),
      false,
    )
    assert.equal(
      isOrderPopupUrl('https://metrivo.example.com/?metrivoOrderType=UNKNOWN', 'https://metrivo.example.com'),
      false,
    )
  })
})
