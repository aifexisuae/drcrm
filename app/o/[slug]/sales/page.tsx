import Link from 'next/link'
import { loadOrg, requirePerm } from '@/lib/auth'
import { day, money } from '@/lib/format'
import { CATEGORIES, catOf, salesTotals, type Category } from '@/lib/sales'
import { SalesTiles } from '@/components/SalesTiles'

export const maxDuration = 60
const PAGE = 50
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Row = { id: string; txn_date: string; distributor_id: string; pharmacy_id: string | null; pharmacy_name_raw: string; sku: string | null; product_id: string | null; quantity: string | null; value: string; doc_type: string; category: Category }

/** The permanent record of sales from distributor statements, in three categories that the database keeps up to date. */
export default async function SalesLedger({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const ctx = await loadOrg(slug, `/o/${slug}/sales`)
  requirePerm(ctx, 'statements.view')
  const cur = ctx.org.reporting_currency as string

  const month = /^\d{4}-\d{2}$/.test(sp.month ?? '') ? sp.month : ''
  const dist = uuid.test(sp.dist ?? '') ? sp.dist : ''
  const file = uuid.test(sp.file ?? '') ? sp.file : ''
  const cat = CATEGORIES.some(c => c.key === sp.cat) ? (sp.cat as Category) : ''
  const q = (sp.q ?? '').trim().slice(0, 80)
  const page = Math.max(1, Number.parseInt(sp.page ?? '1', 10) || 1)
  const from = month ? `${month}-01` : null
  const to = month ? new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10) : null

  const { data: dists } = await ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id).order('name')
  const dn = (id: string) => dists?.find(d => d.id === id)?.name ?? ''
  const totals = await salesTotals(ctx.sb, { org: ctx.org.id, from, to, dist: dist || null, file: file || null })
  const all = CATEGORIES.reduce((n, c) => n + totals[c.key].lines, 0)
  const allValue = CATEGORIES.reduce((n, c) => n + totals[c.key].value, 0)

  let qb = ctx.sb.from('sales_ledger').select('id,txn_date,distributor_id,pharmacy_id,pharmacy_name_raw,sku,product_id,quantity,value,doc_type,category', { count: 'exact' }).eq('org_id', ctx.org.id)
  if (from && to) qb = qb.gte('txn_date', from).lte('txn_date', to)
  if (dist) qb = qb.eq('distributor_id', dist)
  if (file) qb = qb.eq('file_id', file)
  if (cat) qb = qb.eq('category', cat)
  if (q) qb = qb.ilike('pharmacy_name_raw', `%${q.replace(/[%_,()]/g, ' ')}%`)
  const { data: rows, count } = await qb.order('txn_date', { ascending: false }).order('id').range((page - 1) * PAGE, page * PAGE - 1)
  const list = (rows ?? []) as Row[]

  // Names for this page only: our chemist, our product, and the doctors linked to the chemist.
  const phIds = [...new Set(list.map(r => r.pharmacy_id).filter(Boolean))] as string[]
  const prIds = [...new Set(list.map(r => r.product_id).filter(Boolean))] as string[]
  const [{ data: phs }, { data: prs }, { data: maps }] = await Promise.all([
    phIds.length ? ctx.sb.from('pharmacies').select('id,name').eq('org_id', ctx.org.id).in('id', phIds) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    prIds.length ? ctx.sb.from('products').select('id,code,name').eq('org_id', ctx.org.id).in('id', prIds) : Promise.resolve({ data: [] as { id: string; code: string; name: string }[] }),
    phIds.length ? ctx.sb.from('doctor_pharmacy_map').select('pharmacy_id,doctor_id').eq('org_id', ctx.org.id).eq('status', 'approved').in('pharmacy_id', phIds) : Promise.resolve({ data: [] as { pharmacy_id: string; doctor_id: string }[] }),
  ])
  const docIds = [...new Set((maps ?? []).map(m => m.doctor_id))]
  const { data: docs } = docIds.length ? await ctx.sb.from('doctors').select('id,name').eq('org_id', ctx.org.id).in('id', docIds) : { data: [] as { id: string; name: string }[] }
  const phName = new Map((phs ?? []).map(p => [p.id, p.name]))
  const prName = new Map((prs ?? []).map(p => [p.id, `${p.code} · ${p.name}`]))
  const docOf = (ph: string | null) => ph ? (maps ?? []).filter(m => m.pharmacy_id === ph).map(m => (docs ?? []).find(d => d.id === m.doctor_id)?.name).filter(Boolean).join(', ') : ''

  const link = (over: Record<string, string>) => {
    const p = new URLSearchParams()
    for (const [k, v] of Object.entries({ month, dist, file, cat, q, ...over })) if (v) p.set(k, v)
    const s = p.toString()
    return `/o/${slug}/sales${s ? `?${s}` : ''}`
  }
  const pages = Math.max(1, Math.ceil((count ?? 0) / PAGE))

  return (
    <main>
      <h1>Sales ledger</h1>
      <p className="sub">Every sale from your saved distributor statements. Only <b>A</b> earns doctor commission; <b>B</b> and <b>C</b> are kept for sales reporting. A line moves between categories by itself when you link a doctor or add the chemist. Lines waiting in Exceptions join once they are decided.</p>

      <form className="filters" method="get">
        {file && <input type="hidden" name="file" value={file} />}
        <label>Month<input className="fld" type="month" name="month" defaultValue={month} /></label>
        <label>Distributor<select className="fld" name="dist" defaultValue={dist}><option value="">All distributors</option>{(dists ?? []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Chemist name<input className="fld" name="q" defaultValue={q} placeholder="e.g. Plazza" /></label>
        {cat && <input type="hidden" name="cat" value={cat} />}
        <button className="btn pri" type="submit">Apply</button>
        {(month || dist || q || file || cat) && <Link className="btn" href={`/o/${slug}/sales`}>Clear filters</Link>}
      </form>
      {file && <p className="sub">Showing one statement only. <Link href={link({ file: '' })}>Show all statements</Link></p>}

      <div className="kpis">
        <div className="kpi"><span>All sales</span><b>{money(allValue, cur)}</b><small>{all.toLocaleString()} lines</small></div>
      </div>
      <SalesTiles totals={totals} currency={cur} href={c => link({ cat: c, page: '' })} />

      <div className="cat-tabs" role="tablist">
        <Link className={cat === '' ? 'on' : ''} href={link({ cat: '', page: '' })}>All ({all.toLocaleString()})</Link>
        {CATEGORIES.map(c => <Link key={c.key} className={cat === c.key ? 'on' : ''} href={link({ cat: c.key, page: '' })}>{c.letter} · {c.label} ({totals[c.key].lines.toLocaleString()})</Link>)}
      </div>
      <div className="card scroll">
        {list.length === 0 ? <div className="empty">No sales match these filters yet. Sales appear here when a statement is extracted.</div> : (
          <table>
            <thead><tr><th>Date</th><th>Distributor</th><th>Chemist</th><th>Product</th><th>Qty</th><th>Value</th><th>Category</th><th>Doctor / what is missing</th></tr></thead>
            <tbody>
              {list.map(r => {
                const c = catOf(r.category)
                const doc = r.category === 'commissionable' ? docOf(r.pharmacy_id) : ''
                return (
                  <tr key={r.id}>
                    <td>{day(r.txn_date)}</td>
                    <td>{dn(r.distributor_id)}</td>
                    <td>{r.pharmacy_id ? phName.get(r.pharmacy_id) ?? r.pharmacy_name_raw : r.pharmacy_name_raw}{r.pharmacy_id && phName.get(r.pharmacy_id) !== r.pharmacy_name_raw ? <><br /><small>on statement: {r.pharmacy_name_raw}</small></> : null}</td>
                    <td>{r.product_id ? prName.get(r.product_id) ?? r.sku : r.sku ?? '—'}</td>
                    <td>{r.quantity === null ? '—' : Number(r.quantity)}</td>
                    <td>{money(r.value, cur)}{r.doc_type !== 'invoice' ? <><br /><small>{r.doc_type.replace('_', ' ')}</small></> : null}</td>
                    <td><span className={`cat-pill ${c?.cls}`}>{c?.letter} · {c?.label}</span></td>
                    <td>{r.category === 'commissionable' ? (doc || 'doctor linked') : r.category === 'no_doctor' ? <small>Link a doctor to this chemist</small> : <small>Add this chemist to the chemist master</small>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
        <p className="sub" style={{ marginTop: 12, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span>{(count ?? 0).toLocaleString()} line(s) · page {page} of {pages}</span>
          {page > 1 && <Link className="btn sm" href={link({ page: String(page - 1) })}>← Previous</Link>}
          {page < pages && <Link className="btn sm" href={link({ page: String(page + 1) })}>Next →</Link>}
        </p>
      </div>
    </main>
  )
}
