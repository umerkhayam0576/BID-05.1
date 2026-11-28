'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { resolvePortalUrl, decide, sameOrigin } = require('../src/urlPolicy')

test('a packaged app only accepts an https portal', () => {
  assert.equal(resolvePortalUrl('https://portal.example.com/anything?x=1', { packaged: true }), 'https://portal.example.com')
  assert.throws(() => resolvePortalUrl('http://portal.example.com', { packaged: true }))
  assert.throws(() => resolvePortalUrl('http://localhost:3000', { packaged: true }))
  assert.throws(() => resolvePortalUrl('file:///c:/x', { packaged: true }))
  assert.throws(() => resolvePortalUrl('not a url', { packaged: true }))
  assert.throws(() => resolvePortalUrl('https://user:pw@portal.example.com', { packaged: true }))
})

test('while developing, localhost over http is allowed', () => {
  assert.equal(resolvePortalUrl('http://localhost:3000', { packaged: false }), 'http://localhost:3000')
  assert.throws(() => resolvePortalUrl('http://example.com', { packaged: false }))
})

test('the portal opens in the window; other websites open in the browser; anything else is blocked', () => {
  const portal = 'https://portal.example.com'
  assert.equal(decide('https://portal.example.com/projects/1', portal), 'app')
  assert.equal(decide('https://pay.stripe.com/c/pay/abc', portal), 'browser')
  assert.equal(decide('https://portal.example.com.evil.test/', portal), 'browser')
  assert.equal(decide('http://portal.example.com/', portal), 'browser')
  assert.equal(decide('mailto:ann@example.com', portal), 'browser')
  for (const bad of ['file:///c:/Windows/system.ini', 'javascript:alert(1)', 'data:text/html,hi', 'ftp://x.test', 'chrome://gpu', '']) assert.equal(decide(bad, portal), 'block', bad)
})

test('same-origin check is exact', () => {
  assert.equal(sameOrigin('https://a.test/x', 'https://a.test/y'), true)
  assert.equal(sameOrigin('https://a.test', 'https://a.test:8443'), false)
})
