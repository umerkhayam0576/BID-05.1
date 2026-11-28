'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { resolvePortalUrl, decide, sameOrigin } = require('../src/urlPolicy')

test('people can type a bare name, an address, or paste an invitation link', () => {
  assert.deepEqual(resolvePortalUrl('portal.acme.com'), { origin: 'https://portal.acme.com', invite: null })
  assert.deepEqual(resolvePortalUrl('  https://portal.acme.com/projects/1?x=1 '), { origin: 'https://portal.acme.com', invite: null })
  const token = 'abcdEFGH1234567890_-abcdEFGH1234567890'
  assert.deepEqual(resolvePortalUrl(`https://portal.acme.com/?invite=${token}`), { origin: 'https://portal.acme.com', invite: token })
})

test('an invitation value that does not look like a token is ignored, never trusted', () => {
  assert.equal(resolvePortalUrl('https://portal.acme.com/?invite=short').invite, null)
  assert.equal(resolvePortalUrl('https://portal.acme.com/?invite=<script>alert(1)</script>aaaaaaaaaaaaaaaa').invite, null)
})

test('anything on the internet must be https; plain http is only for this computer', () => {
  assert.throws(() => resolvePortalUrl('http://portal.acme.com'))
  assert.throws(() => resolvePortalUrl('file:///c:/x'))
  assert.throws(() => resolvePortalUrl('javascript:alert(1)'))
  assert.throws(() => resolvePortalUrl('https://user:pw@portal.acme.com'))
  assert.throws(() => resolvePortalUrl(''))
  assert.throws(() => resolvePortalUrl('not a url with spaces'))
  assert.equal(resolvePortalUrl('http://localhost:3000').origin, 'http://localhost:3000')
  assert.equal(resolvePortalUrl('localhost:3000').origin, 'http://localhost:3000')
  assert.equal(resolvePortalUrl('127.0.0.1:3000').origin, 'http://127.0.0.1:3000')
})

test('the portal opens in the window; other websites open in the browser; anything else is blocked', () => {
  const portal = 'https://portal.example.com'
  assert.equal(decide('https://portal.example.com/projects/1', portal), 'app')
  assert.equal(decide('https://pay.stripe.com/c/pay/abc', portal), 'browser')
  assert.equal(decide('https://portal.example.com.evil.test/', portal), 'browser')
  assert.equal(decide('http://portal.example.com/', portal), 'browser')
  assert.equal(decide('mailto:ann@example.com', portal), 'browser')
  for (const bad of ['file:///c:/Windows/system.ini', 'javascript:alert(1)', 'data:text/html,hi', 'ftp://x.test', 'chrome://gpu', '']) assert.equal(decide(bad, portal), 'block', bad)
  // Before a company is chosen nothing counts as "the portal".
  assert.equal(decide('https://portal.example.com/', null), 'browser')
})

test('same-origin check is exact', () => {
  assert.equal(sameOrigin('https://a.test/x', 'https://a.test/y'), true)
  assert.equal(sameOrigin('https://a.test', 'https://a.test:8443'), false)
})
