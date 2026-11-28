'use strict'

/**
 * Which addresses the desktop window may show. The app is only a window onto a company's own Refay Management portal: anything else the portal links
 * to (a payment page, a document host, a help article) opens in the person's normal browser, never inside this window.
 */

function parse(value) {
  try { return new URL(String(value)) } catch { return null }
}

const isLocal = (host) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'

/**
 * Turns what a person typed into the portal's address. They may type a bare name ("portal.acme.com"), an address, or paste the invitation link they
 * were emailed. Anything on the internet must be https; plain http is only for this computer (loopback), for trying things out.
 * Returns { origin, invite } where `invite` is the one-time invitation token if the text was an invitation link.
 */
function resolvePortalUrl(input) {
  let text = String(input ?? '').trim()
  if (!text) throw new Error('Type your company\'s portal address, or paste the invitation link you were emailed')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `${/^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(text) ? 'http' : 'https'}://${text}`
  const url = parse(text)
  if (!url) throw new Error('That is not a valid web address')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal(url.hostname))) {
    throw new Error('The address must start with https:// (plain http is only allowed for localhost)')
  }
  if (url.username || url.password) throw new Error('The address must not contain a username or password')
  const invite = url.searchParams.get('invite')
  return { origin: url.origin, invite: invite && /^[A-Za-z0-9_-]{16,200}$/.test(invite) ? invite : null }
}

const sameOrigin = (a, b) => { const x = parse(a), y = parse(b); return Boolean(x && y && x.origin === y.origin) }

/** What to do with an address the window is asked to open: 'app' (show it here), 'browser' (hand to the normal browser) or 'block'. */
function decide(target, portalOrigin) {
  const url = parse(target)
  if (!url) return 'block'
  if (portalOrigin && url.origin === portalOrigin) return 'app'
  if (url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:' || url.protocol === 'tel:') return 'browser'
  return 'block'
}

module.exports = { resolvePortalUrl, sameOrigin, decide, parse }
