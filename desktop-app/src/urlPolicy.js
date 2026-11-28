'use strict'

/**
 * Which addresses the desktop window may show. The app is only a window onto the company's own portal: anything else the portal links
 * to (a payment page, a document host, a help article) opens in the person's normal browser, never inside this window.
 */

function parse(value) {
  try { return new URL(String(value)) } catch { return null }
}

const isLocal = (host) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'

/** The portal address the app was built or started for. Real (packaged) installs must use https; plain http is for this computer only. */
function resolvePortalUrl(candidate, { packaged }) {
  const url = parse(candidate)
  if (!url) throw new Error('The portal address is not a valid web address')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal(url.hostname) && !packaged)) {
    throw new Error('The portal address must start with https:// (http:// is only allowed for localhost while developing)')
  }
  if (url.username || url.password) throw new Error('The portal address must not contain a username or password')
  return url.origin
}

const sameOrigin = (a, b) => { const x = parse(a), y = parse(b); return Boolean(x && y && x.origin === y.origin) }

/** What to do with an address the window is asked to open: 'app' (show it here), 'browser' (hand to the normal browser) or 'block'. */
function decide(target, portalOrigin) {
  const url = parse(target)
  if (!url) return 'block'
  if (url.origin === portalOrigin) return 'app'
  if (url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:' || url.protocol === 'tel:') return 'browser'
  return 'block'
}

module.exports = { resolvePortalUrl, sameOrigin, decide, parse }
