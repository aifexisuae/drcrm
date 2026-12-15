import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'
import { THEMES, DEFAULT_THEME, isTheme, themeOf } from '@/lib/ui/themes'

describe('look registry', () => {
  it('Classic is the default and both looks are listed', () => {
    expect(DEFAULT_THEME).toBe('classic')
    expect(THEMES.map(t => t.id)).toEqual(['classic', 'workspace'])
  })
  it('unknown or missing values fall back to Classic', () => {
    expect(isTheme('workspace')).toBe(true)
    expect(isTheme('neon')).toBe(false)
    expect(themeOf('neon')).toBe('classic')
    expect(themeOf(undefined)).toBe('classic')
    expect(themeOf(null)).toBe('classic')
  })
  it('every listed look has its CSS block, and Classic has no override', () => {
    const css = readFileSync('app/globals.css', 'utf8')
    for (const t of THEMES.filter(t => t.id !== 'classic')) expect(css).toContain(`.shell[data-theme="${t.id}"]`)
    expect(css).not.toContain('.shell[data-theme="classic"]')
  })
})

describe('look wiring', () => {
  it('the layout sets the person\'s look on the shell', () => {
    const l = readFileSync('app/o/[slug]/layout.tsx', 'utf8')
    expect(l).toContain('myTheme(ctx.sb, ctx.user.id)')
    expect(l).toContain('data-theme={theme}')
  })
  it('the save action only accepts a listed look and is personal', () => {
    const a = readFileSync('app/o/[slug]/settings/actions.ts', 'utf8')
    expect(a).toContain('isTheme(theme)')
    expect(a).toContain('user_id: user.id')
  })
  it('My settings shows the Appearance picker', () => {
    expect(readFileSync('app/o/[slug]/settings/page.tsx', 'utf8')).toContain('<h2>Appearance</h2>')
  })
})

describe('user_preferences (database)', () => {
  let c: Client; let a = '', b = ''
  beforeAll(async () => { c = await resetDatabase(); a = await newUser(c, 'a@ui.dev'); b = await newUser(c, 'b@ui.dev') })
  afterAll(async () => { await c.end() })
  it('a person saves and reads their own look, and it defaults to classic', async () => {
    await asUserCommit(c, a, async () => { await c.query(`insert into user_preferences (user_id) values ($1)`, [a]) })
    expect(await asUser(c, a, async () => (await c.query('select ui_theme from user_preferences')).rows)).toEqual([{ ui_theme: 'classic' }])
    await asUserCommit(c, a, async () => { await c.query(`update user_preferences set ui_theme='workspace' where user_id=$1`, [a]) })
    expect(await asUser(c, a, async () => (await c.query('select ui_theme from user_preferences')).rows)).toEqual([{ ui_theme: 'workspace' }])
  })
  it('nobody can see or change someone else\'s choice', async () => {
    expect(await asUser(c, b, async () => (await c.query('select * from user_preferences')).rows)).toEqual([])
    await asUser(c, b, () => denied(c, () => c.query(`insert into user_preferences (user_id, ui_theme) values ($1,'workspace')`, [a]), /row-level security/))
    const n = await asUserCommit(c, b, async () => (await c.query(`update user_preferences set ui_theme='classic' where user_id=$1`, [a])).rowCount)
    expect(n).toBe(0)
  })
  it('a badly shaped look name is refused', async () => {
    await asUser(c, b, () => denied(c, () => c.query(`insert into user_preferences (user_id, ui_theme) values ($1,'Bad Name!')`, [b]), /ui_theme/))
  })
})
