import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { pageAllWaves } from '@/lib/parallel'
import { chemistName, day, money } from '@/lib/format'
import { TableSearch } from '@/components/TableSearch'
import { Submit } from '@/components/Submit'
import { recheckFloating, floatUnmatched } from './actions'

type L = { id: string; distributor_id: string; file_id: string; pharmacy_name_raw: string; txn_date: string; value: string }

export default async function Floating({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const f = flash(sp)
  const tab = sp.tab === 'products' ? 'products' : sp.tab === 'mr' ? 'mr' : 'chemists'
  const ctx = await loadOrg(slug, `/o/${slug}/floating`)
  requirePerm(ctx, 'statements.view')
  const resolve = can(ctx, 'exceptions.resolve')
  const cur = ctx.org.reporting_currency as string
  const tabs = (
    <div className="cat-tabs" role="tablist">
      <Link className={tab === 'chemists' ? 'on' : ''} href={`/o/${slug}/floating`}>Chemist not in master</Link>
      <Link className={tab === 'products' ? 'on' : ''} href={`/o/${slug}/floating?tab=products`}>Product not in list</Link>
      <Link className={tab === 'mr' ? 'on' : ''} href={`/o/${slug}/floating?tab=mr`}>MR-unallocated</Link>
    </div>
  )
  if (tab === 'mr') {
    type U = { doctor_id: string; product_id: string | null; lines: number | string; quantity: number | string; value: number | string; first_date: string; last_date: string }
    const { data: ur } = await ctx.sb.rpc('mr_unallocated_summary', { p_org: ctx.org.id, p_from: null, p_to: null })
    const rows = (ur ?? []) as U[]
    const [{ data: drs }, { data: prs }] = await Promise.all([
      ctx.sb.from('doctors').select('id,name,code').eq('org_id', ctx.org.id).in('id', [...new Set(rows.map(r => r.doctor_id))].slice(0, 1000)),
      ctx.sb.from('products').select('id,name,code').eq('org_id', ctx.org.id).in('id', [...new Set(rows.map(r => r.product_id).filter(Boolean) as string[])].slice(0, 1000)),
    ])
    const dn = new Map((drs ?? []).map(d => [d.id as string, d]))
    const pn = new Map((prs ?? []).map(p => [p.id as string, p]))
    return (
      <main>
        <h1>Floating sales</h1>
        <p className="sub">The doctor is found, but no MR is linked to both the doctor and the product on the sale date. The doctor is still credited and commission is not affected. Link an MR to fix it; the sale then moves to that MR by itself.</p>
        {tabs}
        <div className="kpis">
          <div className="kpi"><span>Doctor and product pairs</span><b>{rows.length.toLocaleString()}</b></div>
          <div className="kpi"><span>Lines</span><b>{rows.reduce((n, r) => n + Number(r.lines), 0).toLocaleString()}</b></div>
          <div className="kpi"><span>Value</span><b>{money(rows.reduce((n, r) => n + Number(r.value), 0), cur)}</b></div>
        </div>
        <div className="card listcard scroll">
          {rows.length === 0 ? <div className="empty">Nothing here. Every sale with a doctor has an MR.</div> : (
            <table>
              <thead><tr><th>Doctor</th><th>Product</th><th>Lines</th><th>Quantity</th><th>Value</th><th>Sales from</th><th>To</th><th>Fix</th></tr></thead>
              <tbody>{rows.map(r => (
                <tr key={`${r.doctor_id}|${r.product_id}`}>
                  <td><Link href={`/o/${slug}/doctors/${r.doctor_id}`}>{dn.get(r.doctor_id)?.name ?? 'Doctor'}</Link></td>
                  <td>{r.product_id ? <Link href={`/o/${slug}/products/${r.product_id}`}>{pn.get(r.product_id)?.name ?? 'Product'}</Link> : '—'}</td>
                  <td>{Number(r.lines)}</td><td>{Number(r.quantity)}</td><td>{money(Number(r.value), cur)}</td><td>{day(r.first_date)}</td><td>{day(r.last_date)}</td>
                  <td><Link href={`/o/${slug}/doctors/${r.doctor_id}`}>Link an MR to the doctor</Link> · <Link href={`/o/${slug}/products/${r.product_id}`}>to the product</Link></td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
      </main>
    )
  }
  if (tab === 'products') {
    type P = { id: string; distributor_id: string; file_id: string; pharmacy_name_raw: string; sku: string | null; quantity: string | null; value: string }
    const [pl, { data: pd }] = await Promise.all([
      pageAllWaves<P>((a, b) => ctx.sb.from('statement_lines').select('id,distributor_id,file_id,pharmacy_name_raw,sku,quantity,value').eq('org_id', ctx.org.id).eq('match_status', 'no_product').order('id').range(a, b)),
      ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id),
    ])
    const pg = new Map<string, { product: string; lines: number; chemists: Set<string>; qty: number; value: number; file: string; distributor: string }>()
    for (const l of pl) {
      const k = `${l.distributor_id}|${(l.sku ?? '').toLowerCase()}`
      const g = pg.get(k) ?? { product: l.sku ?? '—', lines: 0, chemists: new Set<string>(), qty: 0, value: 0, file: l.file_id, distributor: pd?.find(d => d.id === l.distributor_id)?.name ?? '' }
      g.lines++; g.qty += Number(l.quantity ?? 0); g.value += Number(l.value); g.chemists.add(l.pharmacy_name_raw.trim().toLowerCase()); pg.set(k, g)
    }
    const prow = [...pg.values()].sort((a, b) => b.value - a.value)
    return (
      <main>
        <h1>Floating sales</h1>
        <p className="sub">Sales of products that are not in your product list. They were left out of the calculation when the statement was extracted, and are kept here (and in the sales ledger as D) for reporting only. Add the product under Products, or as an alias of an existing product, then extract the statement again: the lines become normal sales and leave this list.</p>
        {tabs}
        <div className="kpis">
          <div className="kpi"><span>Lines</span><b>{pl.length.toLocaleString()}</b></div>
          <div className="kpi"><span>Different products</span><b>{prow.length.toLocaleString()}</b></div>
          <div className="kpi"><span>Value printed on the statements</span><b>{money(prow.reduce((n, r) => n + r.value, 0), cur)}</b></div>
        </div>
        <div className="card listcard scroll">
          {prow.length === 0 ? <div className="empty">Nothing here. Every product on your statements is in the product list.</div> : (
            <table>
              <thead><tr><th>Product as printed</th><th>Distributor</th><th>Chemists</th><th>Lines</th><th>Quantity</th><th>Value</th><th></th></tr></thead>
              <tbody>{prow.map(r => (
                <tr key={r.distributor + r.product}>
                  <td><b>{r.product}</b></td><td>{r.distributor}</td><td>{r.chemists.size}</td><td>{r.lines}</td><td>{r.qty}</td><td>{money(r.value, cur)}</td>
                  <td><Link href={`/o/${slug}/statements/${r.file}`}>statement</Link> · <Link href={`/o/${slug}/products`}>Products</Link></td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
      </main>
    )
  }
  const [lines, { data: dist }, { count: oldUnmatched }] = await Promise.all([
    pageAllWaves<L>((a, b) => ctx.sb.from('statement_lines').select('id,distributor_id,file_id,pharmacy_name_raw,txn_date,value').eq('org_id', ctx.org.id).eq('match_status', 'floating').order('id').range(a, b)),
    ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id),
    ctx.sb.from('match_exceptions').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('status', 'open').eq('kind', 'unmatched'),
  ])
  const dn = (id: string) => dist?.find(d => d.id === id)?.name ?? ''
  const groups = new Map<string, { distributor: string; name: string; lines: number; net: number; from: string; to: string; file: string }>()
  for (const l of lines) {
    const k = `${l.distributor_id}|${l.pharmacy_name_raw.trim().toLowerCase()}`
    const g = groups.get(k) ?? { distributor: dn(l.distributor_id), name: chemistName(l.pharmacy_name_raw), lines: 0, net: 0, from: l.txn_date, to: l.txn_date, file: l.file_id }
    g.lines++; g.net += Number(l.value)
    if (l.txn_date < g.from) g.from = l.txn_date
    if (l.txn_date > g.to) g.to = l.txn_date
    groups.set(k, g)
  }
  const rows = [...groups.values()].sort((a, b) => b.net - a.net)
  const total = rows.reduce((s, r) => s + r.net, 0)
  return (
    <main>
      <h1>Floating sales</h1>
      <p className="sub">Sales from chemists that are not in your master, so no doctor is linked to them (for example a buyer travelling and buying from a chemist you do not know). They are kept here, apart from matching exceptions, and never count towards any doctor’s settlement. If a chemist is added later, press Re-check to bring their lines in.</p>
      {tabs}
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="kpis">
        <div className="kpi"><span>Floating lines</span><b>{lines.length.toLocaleString()}</b></div>
        <div className="kpi"><span>Different chemists</span><b>{rows.length.toLocaleString()}</b></div>
        <div className="kpi"><span>Net floating value</span><b>{money(total, cur)}</b></div>
      </div>
      {resolve && (
        <div className="card row" style={{ alignItems: 'center' }}>
          <form action={recheckFloating.bind(null, slug)}><Submit className="btn pri">Re-check against master</Submit></form>
          <span className="sub" style={{ margin: 0 }}>Run after adding chemists or aliases. A clear match becomes a normal line; an unclear one goes to Exceptions.</span>
        </div>
      )}
      {resolve && !!oldUnmatched && (
        <div className="card row" style={{ alignItems: 'center' }}>
          <form action={floatUnmatched.bind(null, slug)}><Submit className="btn">Move {oldUnmatched} “Not matched” exception(s) here</Submit></form>
          <span className="sub" style={{ margin: 0 }}>Older imports put unknown chemists in Exceptions. This moves them into floating sales.</span>
        </div>
      )}
      <div className="card listcard scroll">
        {rows.length === 0 ? <div className="empty">No floating sales. Every chemist on your statements is in the master.</div> : (
          <>
            <TableSearch placeholder="Search chemist or distributor" />
            <table>
              <thead><tr><th>Chemist as printed</th><th>Distributor</th><th>Lines</th><th>Net value</th><th>From</th><th>To</th><th></th></tr></thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.distributor + r.name}>
                    <td><b>{r.name}</b></td><td>{r.distributor}</td><td>{r.lines}</td><td>{money(r.net, cur)}</td><td>{day(r.from)}</td><td>{day(r.to)}</td>
                    <td><Link href={`/o/${slug}/statements/${r.file}`}>statement</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </main>
  )
}
