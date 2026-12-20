import { describe, it, expect } from 'vitest'
import { parseTable, templateCsv } from '../../lib/import/rows'
import { parseCsv } from '../../lib/statements/parse'
import { resetDatabase, asUserCommit, newUser } from './helpers'

describe('product and doctor MR links (database)', () => {
  it('blocks two MRs for one doctor and product in the same period, from either side', async () => {
    const c = await resetDatabase()
    try {
      const u = await newUser(c, 'p@links.dev')
      await c.query('insert into platform_admins (user_id) values ($1)', [u])
      let o = ''
      await asUserCommit(c, u, async () => { o = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id })
      const mr = async (code: string) => (await c.query(`insert into mrs (org_id,code,name) values ($1,$2,$3) returning id`, [o, code, 'MR ' + code])).rows[0].id
      const [m1, m3] = [await mr('MR-1'), await mr('MR-3')]
      const dr = (await c.query(`insert into doctors (org_id,code,name,country) values ($1,'D1','Dr Kumar','IN') returning id`, [o])).rows[0].id
      const [pa, pb] = await Promise.all(['A', 'B'].map(async n => (await c.query(`insert into products (org_id,code,name) values ($1,$2,$3) returning id`, [o, 'P-' + n, 'Product ' + n])).rows[0].id))
      const pm = (p: string, m: string, from = '2026-01-01', to: string | null = null) => c.query(`insert into product_mrs (org_id,product_id,mr_id,valid_from,valid_to) values ($1,$2,$3,$4,$5)`, [o, p, m, from, to])
      const dm = (m: string, from = '2026-01-01', to: string | null = null) => c.query(`insert into doctor_mrs (org_id,doctor_id,mr_id,valid_from,valid_to) values ($1,$2,$3,$4,$5)`, [o, dr, m, from, to])

      // Dr Kumar: MR-1 handles Product A, MR-3 handles Product B -> allowed (the doctor splits products)
      await pm(pa, m1); await pm(pb, m3); await dm(m1); await dm(m3)

      // Now MR-3 is also given Product A -> the doctor would have two MRs for Product A -> refused
      await expect(pm(pa, m3)).rejects.toThrow(/Dr Kumar would have two MRs/)
      // From the doctor side: a third MR who handles Product A cannot be linked to the doctor
      const m4 = await mr('MR-4'); await pm(pa, m4)            // fine: this MR has no doctor yet
      await expect(dm(m4)).rejects.toThrow(/one MR per doctor|two MRs/)
      // Different periods do not clash
      await pm(pa, m3, '2027-01-01')                          // starts after... but MR-1 still open-ended -> clash
        .then(() => { throw new Error('should have been refused') }, e => expect(String(e.message)).toMatch(/two MRs/))
      await c.query(`update product_mrs set valid_to='2026-12-31' where product_id=$1 and mr_id=$2`, [pa, m1])   // MR-1 stops handling A at year end
      await c.query(`update doctor_mrs set valid_to='2026-12-31' where doctor_id=$1 and mr_id=$2`, [dr, m1])
      await pm(pa, m3, '2027-01-01')                          // now allowed: a handover
      expect((await c.query(`select count(*)::int n from product_mrs where product_id=$1`, [pa])).rows[0].n).toBe(3)
    } finally { await c.end() }
  })
})

describe('MR link import templates', () => {
  it('parse their own example', () => {
    for (const kind of ['productmrs', 'doctormrs'] as const) {
      const p = parseTable(kind, parseCsv(templateCsv(kind)))
      expect(p.errors, kind).toEqual([])
      expect(p.rows[0].v.mr_code).toBe('MR-0001')
    }
  })
})
