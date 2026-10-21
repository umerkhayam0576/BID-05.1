import { describe, expect, it } from 'vitest'
import { diffPulse } from './pulse'
import type { Pulse } from './pulse'

const pulse = (over: Partial<Pulse> = {}): Pulse => ({ serverTime: 'x', notifications: { unread: 0, latestAt: null }, chats: { latestAt: null }, domains: {}, ...over })

describe('what changed between two looks', () => {
  it('says nothing on the first look', () => {
    expect(diffPulse(null, pulse({ domains: { finance: '2026-10-21T10:00:00Z' } }))).toEqual({ areas: [], newNotice: false, newChat: false })
  })
  it('names the areas that moved, and a new notice or message', () => {
    const before = pulse({ domains: { finance: '2026-10-21T10:00:00Z', projects: '2026-10-21T09:00:00Z' }, notifications: { unread: 1, latestAt: '2026-10-21T09:30:00Z' } })
    const after = pulse({ domains: { finance: '2026-10-21T10:05:00Z', projects: '2026-10-21T09:00:00Z', people: '2026-10-21T10:01:00Z' }, notifications: { unread: 2, latestAt: '2026-10-21T10:06:00Z' }, chats: { latestAt: '2026-10-21T10:07:00Z' } })
    expect(diffPulse(before, after)).toEqual({ areas: ['finance', 'people'], newNotice: true, newChat: true })
  })
  it('stays quiet when nothing is newer', () => {
    const same = pulse({ domains: { finance: '2026-10-21T10:00:00Z' }, notifications: { unread: 3, latestAt: '2026-10-21T10:00:00Z' } })
    expect(diffPulse(same, { ...same })).toEqual({ areas: [], newNotice: false, newChat: false })
  })
})
