import { describe, expect, it } from 'vitest'
import { contentSecurityPolicy, inlineScriptHashes } from './securityHeaders'

const page = `<!doctype html><html><head>
<script>window.a = 1</script>
<script type="module" src="/assets/app.js"></script>
<script>   </script>
<script type="application/json">{"x":1}</script>
</head><body></body></html>`

describe('inlineScriptHashes', () => {
  it('hashes each non-empty inline script and ignores external ones', () => {
    const hashes = inlineScriptHashes(page)
    expect(hashes).toHaveLength(2)
    expect(hashes.every((h) => /^'sha256-[A-Za-z0-9+/]+=*'$/.test(h))).toBe(true)
    // sha256 of the exact text "window.a = 1", base64
    expect(hashes[0]).toBe("'sha256-" + require('node:crypto').createHash('sha256').update('window.a = 1').digest('base64') + "'")
  })
})

describe('contentSecurityPolicy', () => {
  const policy = contentSecurityPolicy(page)
  const directive = (name: string) => policy.split('; ').find((d) => d.startsWith(`${name} `))

  it('lets scripts come only from this site and the page\'s own inline script, never eval or arbitrary inline code', () => {
    const scripts = directive('script-src')!
    expect(scripts).toContain("'self'")
    expect(scripts).toContain("'sha256-")
    expect(scripts).not.toContain("'unsafe-inline'")
    expect(scripts).not.toContain("'unsafe-eval'")
    expect(scripts).not.toMatch(/https?:/)
  })

  it('forbids framing, plugins, foreign forms and a rewritten base URL', () => {
    expect(directive('frame-ancestors')).toBe("frame-ancestors 'none'")
    expect(directive('object-src')).toBe("object-src 'none'")
    expect(directive('base-uri')).toBe("base-uri 'self'")
    expect(directive('form-action')).toBe("form-action 'self'")
    expect(directive('connect-src')).toBe("connect-src 'self'")
  })

  it('allows only the font provider the page already uses', () => {
    expect(directive('style-src')).toContain('https://fonts.googleapis.com')
    expect(directive('font-src')).toContain('https://fonts.gstatic.com')
  })
})
