'use strict'

const ORDER_TYPES = new Set(['TAKEAWAY', 'DINE_IN', 'DELIVERY'])

function normalizeServerUrl(value) {
  if (typeof value !== 'string') throw new Error('أدخل رابطًا صحيحًا يبدأ بـ https://')

  let url
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error('أدخل رابطًا صحيحًا يبدأ بـ https://')
  }

  const isLocalHost = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    (url.protocol !== 'https:' && !isLocalHost) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('استخدم رابط الموقع الأساسي عبر HTTPS، أو عنوان localhost للتطوير.')
  }

  return url.origin
}

function isOrderPopupUrl(targetUrl, serverOrigin) {
  try {
    const url = new URL(targetUrl)
    return url.origin === serverOrigin && ORDER_TYPES.has(url.searchParams.get('metrivoOrderType'))
  } catch {
    return false
  }
}

module.exports = { normalizeServerUrl, isOrderPopupUrl }
