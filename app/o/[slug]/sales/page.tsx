import Link from 'next/link'
import { isMissingColumn } from '@/lib/db-errors'
import { Suspense } from 'react'
import { loadOrg, requirePerm, type OrgCtx } from '@/lib/auth'
import { chemistName, day, money } from '@/lib/format'
import { CATEGORIES, catOf, salesTotals, type Category } from '@/lib/sales'
import { SalesTiles } from '@/components/SalesTiles'
import { MrSplit } from '@/components/MrSplit'

export const maxDuration = 60
const PAGE = 50
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Row = { id: string; txn_date: string; distributor_id: string; pharmacy_id: string | null; pharmacy_name_raw: string; sku: string | null; product_id: string | null; quantity: string | null; free_quantity?: string | null; rate?: string | null; product_raw?: string | null; value: string; doc_type: string; category: Category }
type F = { slug: string; org: string; cur: string; month: string; dist: string; file: string; cat: Category | ''; q: string; page: number; from: string | null; to: string | null }

const linkOf = (f: F, over: Record<string, string>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries({ month: f.month, dist: f.dist, file: f.file, cat: f.cat, q: f.q, ...over })) if (v) p.set(k, v)
  const s = p.toString()
  return `/o/${f.slug}/sales${s ? `?${s}` : ''}`
}

/** The permanent record of sales from distributor statements. The heading and filters show at once; the totals and the table stream in as their queries finish. */
export default async function SalesLedger({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const ctx = await loadOrg(slug, `/o/${slug}/sales`)
  requirePerm(ctx, 'statements.view')

  const month = /^\d{4}-\d{2}$/.test(sp.month ?? '') ? sp.month : ''
  const f: F = {
    slug, org: ctx.org.id, cur: ctx.org.reporting_currency as string, month,
    dist: uuid.test(sp.dist ?? '') ? sp.dist : '', file: uuid.test(sp.file ?? '') ? sp.file : '',
    cat: CATEGORIES.some(c => c.key === sp.cat) ? (sp.cat as Category) : '', q: (sp.q ?? '').trim().slice(0, 80),
    page: Math.max(1, Number.parseInt(sp.page ?? '1', 10) || 1),
    from: month ? `${month}-01` : null,
    to: month ? new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10) : null,
  }
  const { data: dists } = await ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id).order('name')

  return (
    <main>
      <h1>Sales ledger</h1>
      <p className="sub">Every sale from your saved distributor statements. Only <b>A</b> earns doctor commission; <b>B</b>, <b>C</b> and <b>D</b> are kept for sales reporting. A line moves between categories by itself when you link a doctor or add the chemist. Lines waiting in Exceptions join once they are decided.</p>

      <form className="filters" method="get">
        {f.file && <input type="hidden" name="file" value={f.file} />}
        <label>Month<input className="fld" type="month" name="month" defaultValue={f.month} /></label>
        <label>Distributor<select className="fld" name="dist" defaultValue={f.dist}><option value="">All distributors</option>{(dists ?? []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Chemist name<input className="fld" name="q" defaultValue={f.q} placeholder="e.g. Plazza" /></label>
        {f.cat && <input type="hidden" name="cat" value={f.cat} />}
        <button className="btn pri" type="submit">Apply</button>
        {(f.month || f.dist || f.q || f.file || f.cat) && <Link className="btn" href={`/o/${slug}/sales`}>Clear filters</Link>}
      </form>
      {f.file && <p className="sub">Showing one statement only. <Link href={linkOf(f, { file: '' })}>Show all statements</Link></p>}

      <Suspense key={`s-${f.month}-${f.dist}-${f.file}-${f.cat}`} fallback={<SummarySkeleton />}><Summary ctx={ctx} f={f} /></Suspense>
      <Suspense key={`m-${f.month}-${f.dist}`} fallback={null}><MrSplit sb={ctx.sb} orgId={ctx.org.id} slug={slug} cur={f.cur} from={f.from} to={f.to} dist={f.dist || null} /></Suspense>
      <Suspense key={`t-${f.month}-${f.dist}-${f.file}-${f.cat}-${f.q}-${f.page}`} fallback={<div className="card"><div className="skel" style={{ height: 320 }} /></div>}><Table ctx={ctx} f={f} dists={dists ?? []} /></Suspense>
    </main>
  )
}

function SummarySkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading totals">
      <div className="cats">{[0, 1, 2].map(n => <div key={n} className="cat"><div className="skel" style={{ height: 16, width: '50%' }} /><div className="skel" style={{ height: 26, width: '70%' }} /><div className="skel" style={{ height: 12, width: '60%' }} /></div>)}</div>
    </div>
  )
}

async function Summary({ ctx, f }: { ctx: OrgCtx; f: F }) {
  const totals = await salesTotals(ctx.sb, { org: f.org, from: f.from, to: f.to, dist: f.dist || null, file: f.file || null })
  const all = CATEGORIES.reduce((n, c) => n + totals[c.key].lines, 0)
  const allValue = CATEGORIES.reduce((n, c) => n + totals[c.key].value, 0)
  return (
    <>
      <div className="kpis">
        <div className="kpi"><span>All sales</span><b>{money(allValue, f.cur)}</b><small>{all.toLocaleString()} lines</small></div>
      </div>
      <SalesTiles totals={totals} currency={f.cur} href={c => linkOf(f, { cat: c, page: '' })} />
      <div className="cat-tabs" role="tablist">
        <Link className={f.cat === '' ? 'on' : ''} href={linkOf(f, { cat: '', page: '' })}>All ({all.toLocaleString()})</Link>
        {CATEGORIES.map(c => <Link key={c.key} className={f.cat === c.key ? 'on' : ''} href={linkOf(f, { cat: c.key, page: '' })}>{c.letter} · {c.label} ({totals[c.key].lines.toLocaleString()})</Link>)}
      </div>
    </>
  )
}

async function Table({ ctx, f, dists }: { ctx: OrgCtx; f: F; dists: { id: string; name: string }[] }) {
  // The free quantity, rate and printed product come from migration 44; until it is run the page reads without them.
  const query = (cols: string) => {
    let qb = ctx.sb.from('sales_ledger').select(cols, { count: 'exact' }).eq('org_id', f.org)
    if (f.from && f.to) qb = qb.gte('txn_date', f.from).lte('txn_date', f.to)
    if (f.dist) qb = qb.eq('distributor_id', f.dist)
    if (f.file) qb = qb.eq('file_id', f.file)
    if (f.cat) qb = qb.eq('category', f.cat)
    if (f.q) qb = qb.ilike('pharmacy_name_raw', `%${f.q.replace(/[%_,()]/g, ' ')}%`)
    return qb.order('txn_date', { ascending: false }).order('id').range((f.page - 1) * PAGE, f.page * PAGE - 1)
  }
  const BASE = 'id,txn_date,distributor_id,pharmacy_id,pharmacy_name_raw,sku,product_id,quantity,value,doc_type,category'
  let res = await query(`${BASE},free_quantity,rate,product_raw`)
  if (res.error && isMissingColumn(res.error)) res = await query(BASE)
  if (res.error) throw new Error('Could not read the sales ledger: ' + res.error.message)
  const { data: rows, count } = res
  const list = (rows ?? []) as unknown as Row[]

  // Names for this page only: our chemist, our product, and the doctors linked to the chemist.
  const phIds = [...new Set(list.map(r => r.pharmacy_id).filter(Boolean))] as string[]
  const prIds = [...new Set(list.map(r => r.product_id).filter(Boolean))] as string[]
  const [{ data: phs }, { data: prs }, { data: maps }] = await Promise.all([
    phIds.length ? ctx.sb.from('pharmacies').select('id,registered_name').eq('org_id', f.org).in('id', phIds) : Promise.resolve({ data: [] as { id: string; registered_name: string }[] }),
    prIds.length ? ctx.sb.from('products').select('id,code,name').eq('org_id', f.org).in('id', prIds) : Promise.resolve({ data: [] as { id: string; code: string; name: string }[] }),
    phIds.length ? ctx.sb.from('doctor_pharmacy_map').select('pharmacy_id,doctor_id').eq('org_id', f.org).eq('status', 'approved').in('pharmacy_id', phIds) : Promise.resolve({ data: [] as { pharmacy_id: string; doctor_id: string }[] }),
  ])
  const docIds = [...new Set((maps ?? []).map(m => m.doctor_id))]
  const { data: docs } = docIds.length ? await ctx.sb.from('doctors').select('id,name').eq('org_id', f.org).in('id', docIds) : { data: [] as { id: string; name: string }[] }
  const phName = new Map((phs ?? []).map(p => [p.id, p.registered_name]))
  const prName = new Map((prs ?? []).map(p => [p.id, { code: p.code, name: p.name }]))
  const dn = (id: string) => dists.find(d => d.id === id)?.name ?? ''
  const docOf = (ph: string | null) => ph ? (maps ?? []).filter(m => m.pharmacy_id === ph).map(m => (docs ?? []).find(d => d.id === m.doctor_id)?.name).filter(Boolean).join(', ') : ''
  const pages = Math.max(1, Math.ceil((count ?? 0) / PAGE))

  return (
    <div className="card scroll">
      {list.length === 0 ? <div className="empty">No sales match these filters yet. Sales appear here when a statement is extracted.</div> : (
        <table>
          <thead><tr><th>Date</th><th>Distributor</th><th>Chemist</th><th>Product on statement</th><th>Product (our list)</th><th className="num">Qty</th><th className="num">Free</th><th className="num">Rate</th><th>Value</th><th>Category</th><th>Doctor / what is missing</th></tr></thead>
          <tbody>
            {list.map(r => {
              const c = catOf(r.category)
              const doc = r.category === 'commissionable' ? docOf(r.pharmacy_id) : ''
              return (
                <tr key={r.id}>
                  <td>{day(r.txn_date)}</td>
                  <td>{dn(r.distributor_id)}</td>
                  <td>{chemistName(r.pharmacy_id ? phName.get(r.pharmacy_id) ?? r.pharmacy_name_raw : r.pharmacy_name_raw)}{r.pharmacy_id && chemistName(phName.get(r.pharmacy_id)) !== chemistName(r.pharmacy_name_raw) ? <><br /><small>on statement: {chemistName(r.pharmacy_name_raw)}</small></> : null}</td>
                  <td>{r.product_raw ?? (r.product_id ? '—' : r.sku) ?? '—'}</td>
                  <td>{r.product_id && prName.get(r.product_id) ? <>{prName.get(r.product_id)!.name}<br /><small>{prName.get(r.product_id)!.code}</small></> : r.sku && !r.product_id ? <small>not in your list</small> : '—'}</td>
                  <td className="num">{r.quantity === null ? '—' : Number(r.quantity)}</td>
                  <td className="num">{r.free_quantity === null || r.free_quantity === undefined ? '' : Number(r.free_quantity)}</td>
                  <td className="num">{r.rate === null || r.rate === undefined ? '' : money(r.rate, f.cur)}</td>
                  <td>{money(r.value, f.cur)}{r.doc_type !== 'invoice' ? <><br /><small>{r.doc_type.replace('_', ' ')}</small></> : null}</td>
                  <td><span className={`cat-pill ${c?.cls}`}>{c?.letter} · {c?.label}</span></td>
                  <td>{r.category === 'commissionable' ? (doc || 'doctor linked') : r.category === 'no_doctor' ? <small>Link a doctor to this chemist</small> : r.category === 'no_product' ? <small>Add this product to the product list, then extract the statement again</small> : <small>Add this chemist to the chemist master</small>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <p className="sub" style={{ marginTop: 12, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{(count ?? 0).toLocaleString()} line(s) · page {f.page} of {pages}</span>
        {f.page > 1 && <Link className="btn sm" href={linkOf(f, { page: String(f.page - 1) })}>← Previous</Link>}
        {f.page < pages && <Link className="btn sm" href={linkOf(f, { page: String(f.page + 1) })}>Next →</Link>}
      </p>
    </div>
  )
}
