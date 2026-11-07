import { afterEach, describe, expect, it } from 'vitest'
import { twoStepRequired } from './access'

/** The one switch that lets a developer look at the console before two-step sign-in is finished. It must never weaken a real server. */
const keep = { env: process.env.NODE_ENV, flag: process.env.PLATFORM_ALLOW_NO_TWO_STEP }
afterEach(() => {
  if (keep.env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = keep.env
  if (keep.flag === undefined) delete process.env.PLATFORM_ALLOW_NO_TWO_STEP; else process.env.PLATFORM_ALLOW_NO_TWO_STEP = keep.flag
})
const withEnv = (nodeEnv: string | undefined, flag: string | undefined) => {
  if (nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = nodeEnv
  if (flag === undefined) delete process.env.PLATFORM_ALLOW_NO_TWO_STEP; else process.env.PLATFORM_ALLOW_NO_TWO_STEP = flag
  return twoStepRequired()
}

describe('twoStepRequired', () => {
  it('is required by default everywhere', () => {
    for (const env of [undefined, 'development', 'test', 'production']) expect(withEnv(env, undefined), String(env)).toBe(true)
  })
  it('can be switched off only on a developer\'s machine, and only by saying so exactly', () => {
    expect(withEnv(undefined, 'true')).toBe(false)
    expect(withEnv('development', 'true')).toBe(false)
    for (const flag of ['false', 'TRUE', '1', 'yes', '', ' true']) expect(withEnv('development', flag), flag).toBe(true)
  })
  it('is ignored on a production server, whatever it is set to', () => {
    expect(withEnv('production', 'true')).toBe(true)
  })
  it('is ignored in the automated tests, so it can never hide a failing test', () => {
    expect(withEnv('test', 'true')).toBe(true)
  })
})
