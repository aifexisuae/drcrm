import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { pageAllWaves } from '@/lib/parallel'
import { day, money } from '@/lib/format'
import { TableSearch } from '@/components/TableSearch'
import { Submit } from '@/components/Submit'
import { recheckFloating, floatUnmatched } from './actions'

type L = { id: string; distributor_id: string; file_id: string; pharmacy_name_raw: string; txn_date: string; value: string }

export default async function Floating({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/floating`)
  requirePerm(ctx, 'statements.view')
  const resolve = can(ctx, 'exceptions.resolve')
  const cur = ctx.org.reporting_currency as string
  const [lines, { data: dist }, { count: oldUnmatched }] = await Promise.all([
    pageAllWaves<L>((a, b) => ctx.sb.from('statement_lines').select('id,distributor_id,file_id,pharmacy_name_raw,txn_date,value').eq('org_id', ctx.org.id).eq('match_status', 'floating').order('id').range(a, b)),
    ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id),
    ctx.sb.from('match_exceptions').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('status', 'open').eq('kind', 'unmatched'),
  ])
  const dn = (id: string) => dist?.find(d => d.id === id)?.name ?? ''
  const groups = new Map<string, { distributor: string; name: string; lines: number; net: number; from: string; to: string; file: string }>()
  for (const l of lines) {
    const k = `${l.distributor_id}|${l.pharmacy_name_raw.trim().toLowerCase()}`
    const g = groups.get(k) ?? { distributor: dn(l.distributor_id), name: l.pharmacy_name_raw, lines: 0, net: 0, from: l.txn_date, to: l.txn_date, file: l.file_id }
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
      <p className="sub">Sales from chemists that are not in your master, so no doctor is linked to them (for example a buyer travelling and buying from a pharmacy you do not know). They are kept here, apart from matching exceptions, and never count towards any doctor’s settlement. If a chemist is added later, press Re-check to bring their lines in.</p>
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
