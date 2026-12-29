import { existsSync, readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Client } from 'pg'
import { asUser, asUserCommit, denied, newUser, resetDatabase } from './helpers'
import { demoGateHtml } from '../../lib/demo/gate-page'
import { publicDemoHtml } from '../../lib/demo/public-page'
import { DEMO_SECTIONS } from '../../lib/demo/public-sections'

describe('client demo page', () => {
  it('has a video and a picture for every section', () => {
    for (const s of DEMO_SECTIONS) for (const ext of ['mp4', 'jpg']) expect(existsSync(`public/demo/${s.slug}.${ext}`), `${s.slug}.${ext}`).toBe(true)
  })
  it('keeps every narration line inside its video, in order', () => {
    for (const s of DEMO_SECTIONS) { const t = s.lines.map(l => l[0]); expect(t).toEqual([...t].sort((a, b) => a - b)); expect(t.at(-1)!).toBeLessThan(s.seconds) }
  })
  it('lists every section as a numbered step, starting with the overview', () => {
    const html = publicDemoHtml('https://example.com')
    expect(DEMO_SECTIONS[0].slug).toBe('process')
    DEMO_SECTIONS.forEach((s, i) => expect(html).toContain(`<i>${i + 1}</i><b>${s.title}</b>`))
    expect(() => new Function(html.split('<script>')[1].split('</script>')[0])).not.toThrow()
  })
  it('names no real customer', () => { expect(publicDemoHtml('https://example.com')).not.toMatch(/nemus|sysconic/i) })
})

describe('client demo access', () => {
  let c: Client, admin: string, orgUser: string
  const one = async (sql: string, args: unknown[] = []) => Object.values((await c.query(sql, args)).rows[0])[0]
  const add = (email: string) => asUserCommit(c, admin, () => one("select platform_demo_add($1,'Acme')", [email])) as Promise<string>
  const later = (email: string) => c.query("update platform_demo_guests set code_sent_at = now() - interval '2 minutes' where email=$1", [email])
  const start = (email: string, code = 'right') => one('select demo_code_start($1,$2)', [email, code])
  const verify = (email: string, code: string, token: string) => one('select demo_code_verify($1,$2,$3)', [email, code, token])
  beforeAll(async () => {
    c = await resetDatabase()
    admin = await newUser(c, 'boss@platform.test'); orgUser = await newUser(c, 'someone@client.test')
    await c.query('insert into public.platform_admins (user_id) values ($1)', [admin])
  }, 120000)
  afterAll(async () => { await c?.end() })

  it('is closed to visitors, organisation users and an admin without MFA', async () => {
    const admins = [() => c.query('select * from platform_demo_list()'), () => c.query("select platform_demo_add('a@b.co')"), () => c.query('select platform_demo_remove(gen_random_uuid())')]
    const server = [() => c.query("select demo_code_start('a@b.co','x')"), () => c.query("select demo_code_verify('a@b.co','x','t')"), () => c.query("select demo_session_check('t')"), () => c.query("select demo_mail_failed(gen_random_uuid(),'x')")]
    const tables = ['guests', 'sessions', 'views'].map(t => () => c.query(`select * from platform_demo_${t}`))
    for (const [uid, aal] of [[orgUser, 'aal2'], [admin, 'aal1'], [null, 'aal1']] as const)
      await asUser(c, uid, async () => { for (const call of [...admins, ...server, ...tables]) await denied(c, call, /permission denied|Platform admin/) }, aal)
  })
  it('sends codes to approved addresses only, one a minute and ten a day', async () => {
    await add(' Buyer@Client.test ')
    expect(await start('stranger@client.test')).toBeNull()
    expect(await start('BUYER@client.test')).not.toBeNull()
    expect(await start('buyer@client.test')).toBeNull()
    for (let i = 0; i < 9; i++) { await later('buyer@client.test'); expect(await start('buyer@client.test')).not.toBeNull() }
    await later('buyer@client.test'); expect(await start('buyer@client.test')).toBeNull()
  })
  it('accepts a code once, within 10 minutes and 5 tries', async () => {
    await add('a@x.test'); await start('a@x.test')
    expect(await verify('a@x.test', 'wrong', 't0')).toBe(false)
    expect(await verify('a@x.test', 'right', 't1')).toBe(true)
    expect(await verify('a@x.test', 'right', 't2')).toBe(false)
    await later('a@x.test'); await start('a@x.test')
    for (let i = 0; i < 5; i++) expect(await verify('a@x.test', 'wrong', 't3')).toBe(false)
    expect(await verify('a@x.test', 'right', 't3')).toBe(false)
    await later('a@x.test'); await start('a@x.test')
    await c.query("update platform_demo_guests set code_expires_at = now() - interval '1 second' where email='a@x.test'")
    expect(await verify('a@x.test', 'right', 't4')).toBe(false)
  })
  it('notes the videos opened, and ends access the moment a guest is removed', async () => {
    const id = await add('b@x.test'); await start('b@x.test'); await verify('b@x.test', 'right', 'tok')
    for (let i = 0; i < 3; i++) expect(await one("select demo_session_check('tok','import-agent')")).toBe(true)
    expect(await one("select demo_session_check('other')")).toBe(false)
    const row = await asUser(c, admin, async () => (await c.query('select * from platform_demo_list()')).rows.find(r => r.email === 'b@x.test'))
    expect(row.sections).toEqual({ 'import-agent': 1 })
    await later('b@x.test'); await start('b@x.test', 'pending')
    await asUserCommit(c, admin, () => c.query('select platform_demo_remove($1)', [id]))
    expect(await one("select demo_session_check('tok')")).toBe(false)
    expect(await verify('b@x.test', 'pending', 'tok2')).toBe(false)
    await later('b@x.test'); expect(await start('b@x.test')).toBeNull()
    await add('b@x.test')   // access given back: the old session stays closed
    expect(await one("select demo_session_check('tok')")).toBe(false)
    expect(await start('b@x.test')).not.toBeNull()
  })
  it('can be installed twice without losing guests', async () => {
    const n = await one('select count(*)::int from platform_demo_guests')
    await c.query(readFileSync('supabase/migrations/20260101000070_demo_access.sql', 'utf8'))
    expect(await one('select count(*)::int from platform_demo_guests')).toBe(n)
  })
  it('asks for the email first and never shows a video address before that', () => {
    const html = demoGateHtml('https://example.com', { step: 'code', email: '"><script>x@y.zz' })
    expect(html).not.toContain('.mp4'); expect(html).not.toContain('<script>')
  })
})
