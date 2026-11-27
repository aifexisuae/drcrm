import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { AUTO_CRON, autoRunClock, nextAutoRun } from '../../lib/agent/schedule'

describe('automatic daily check', () => {
  it('the time shown on screen is the time the cron entry fires', () => {
    const v = JSON.parse(readFileSync('vercel.json', 'utf8')) as { crons: { path: string; schedule: string }[] }
    expect(v.crons.find(c => c.path === '/api/cron/agent')?.schedule).toBe(AUTO_CRON)
  })
  it('shows the end of the working day in Dubai time', () => { expect(autoRunClock()).toBe('23:30') })
  it('works out the next run', () => {
    expect(nextAutoRun(new Date('2026-11-27T10:00:00Z')).toISOString()).toBe('2026-11-27T19:30:00.000Z')
    expect(nextAutoRun(new Date('2026-11-27T19:30:00Z')).toISOString()).toBe('2026-11-28T19:30:00.000Z')
    expect(nextAutoRun(new Date('2026-11-27T23:59:00Z')).toISOString()).toBe('2026-11-28T19:30:00.000Z')
  })
})
