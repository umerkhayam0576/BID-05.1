import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase, bearer, createTenant, type TestTenant } from '../testing/fixtures'
import { listRoutes } from './routeList'

/**
 * A sweep over EVERY route the app registers, so a route added later is covered without anyone remembering to write a test for it.
 *
 *  1. Signed out: every route must refuse (401), except the short list of routes that are public on purpose.
 *  2. Signed in as a member of ANOTHER company, aimed at a victim company's workspace id (in the path, query and body): no route may
 *     answer with success, and none may crash. Routes that act on the caller's own data and ignore the workspace are listed below.
 */

// Public on purpose: sign-in, sign-up, password recovery, the preview of an invitation link, the payment provider's webhook, and
// provider webhooks that prove themselves with a signature or secret in the request itself.
const PUBLIC: Array<RegExp> = [
  /^POST \/api\/auth\/(register|login|forgot-password|reset-password|logout)$/,
  /^GET \/api\/auth\/invitations\/preview$/,
  /^POST \/api\/stripe\/webhook$/,
  /^GET \/api\/health(\/ready)?$/,
  /^[A-Z]+ \/api\/telephony-webhooks\/:token$/,
  /^POST \/api\/payment-webhooks\/:token$/,
  // The phone app's own sign-in: policy, login and refresh prove themselves with the password or a single-use refresh token.
  /^GET \/api\/mobile\/policy$/,
  /^POST \/api\/mobile\/auth\/(login|refresh)$/,
  // Where Google or Microsoft sends the person back; it proves itself with a one-time state it issued.
  /^GET \/api\/connected-apps\/oauth\/callback$/,
]

// Signed-in routes that work on the caller's own data and so correctly succeed for any signed-in person.
const OWN_DATA: Array<RegExp> = [
  /^(GET|PATCH|POST) \/api\/auth\/(me|profile|profile\/photo|change-password)$/,
  /^[A-Z]+ \/api\/personal-finance\//,
  /^[A-Z]+ \/api\/portal\//,
  // A person's own phone sign-ins and devices.
  /^(GET|POST) \/api\/connected-apps(\/providers|\/connect|\/:id\/(disconnect|send-email|export-report))?$/,
  /^[A-Z]+ \/api\/mobile\/(auth\/(logout|step-up)|devices.*)$/,
  /^(GET|POST) \/api\/entities\/$/,
  /^(GET|POST) \/api\/stripe\/(status|checkout)$/,
  // These return only rows whose owner is the caller's own user id; the workspace id in the request is ignored.
  /^GET \/api\/workspace\/memberships$/,
  /^GET \/api\/groups\/$/,
  /^GET \/api\/finance\/(accounts|transactions|budgets|goals|recurring)$/,
]

const matches = (list: RegExp[], key: string) => list.some((re) => re.test(key))
const UUID = '00000000-0000-4000-8000-000000000001'

let app: import('express').Express
let victim: TestTenant
let outsider: TestTenant
let routes: Array<{ method: string; path: string }>

const fill = (path: string) => path.replace(/:workspaceId\b/g, victim.id).replace(/:[A-Za-z]+/g, UUID)
const send = (method: string, path: string, headers: Record<string, string>, workspaceId?: string) => {
  const url = fill(path)
  const agent = request(app) as any
  const call = agent[method.toLowerCase()](workspaceId ? `${url}${url.includes('?') ? '&' : '?'}workspaceId=${workspaceId}` : url).set(headers)
  return method === 'GET' || method === 'DELETE' ? call : call.send(workspaceId ? { workspaceId } : {})
}

beforeAll(async () => {
  assertTestDatabase()
  const { createApp } = await import('../../server')
  app = createApp()
  victim = await createTenant('SweepVictim', { owner: 'OWNER', hr: 'HR', ann: 'EMPLOYEE' })
  outsider = await createTenant('SweepOutsider', { boss: 'OWNER' })
  routes = listRoutes(app).filter((r) => r.path.startsWith('/api/'))
})

describe('route sweep', () => {
  it('finds a believable number of routes (so a broken walker cannot make the sweep pass by seeing nothing)', () => {
    expect(routes.length).toBeGreaterThan(250)
    expect(routes.some((r) => r.path.includes('/api/workspace/'))).toBe(true)
    expect(routes.some((r) => r.path.includes('/api/expenses/'))).toBe(true)
  })

  it('signed out: every route refuses unless it is public on purpose', async () => {
    const findings: string[] = []
    for (const { method, path } of routes) {
      const key = `${method} ${path}`
      const res = await send(method, path, {})
      if (matches(PUBLIC, key)) continue
      if (res.status !== 401) findings.push(`${key} -> ${res.status}`)
    }
    expect(findings).toEqual([])
  })

  it("another company's member cannot read or change a victim company's data through any route", async () => {
    const findings: string[] = []
    for (const { method, path } of routes) {
      const key = `${method} ${path}`
      if (matches(PUBLIC, key) || matches(OWN_DATA, key)) continue
      const res = await send(method, path, bearer(outsider.users.boss), victim.id)
      if ((res.status >= 200 && res.status < 300) || res.status >= 500) findings.push(`${key} -> ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`)
    }
    expect(findings).toEqual([])
  })
})
