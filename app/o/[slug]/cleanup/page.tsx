import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { CleanupList } from '@/components/CleanupList'
import { KIND, KINDS, PAGE_SIZE, isKind, term, type Kind, type Params } from '@/lib/cleanup/config'
import { HEADERS, findMatches } from '@/lib/cleanup/query'
import { deactivateRecords, deleteRecords } from './actions'

const FILTER_KEYS = ['q', 'loc', 'status', 'distributor', 'usage', 'territory', 'specialty', 'country']

/** Administration: find chemists, doctors or distributors by filter, select them and delete the ones nothing uses. */
export default async function Cleanup({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/cleanup`)
  const allowed = KINDS.filter(k => can(ctx, KIND[k].perm))
  if (!allowed.length) requirePerm(ctx, KIND.chemist.perm)
  const kind: Kind = isKind(sp.kind) && allowed.includes(sp.kind) ? sp.kind : allowed[0]
  const p: Params = Object.fromEntries(FILTER_KEYS.map(k => [k, term(sp[k])]))
  const page = Math.max(1, Number(sp.page) || 1)

  const [{ rows, capped }, { data: dists }] = await Promise.all([
    findMatches(ctx.sb, ctx.org.id, kind, p),
    kind === 'chemist' ? ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id).order('name') : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ])
  const totalDeletable = rows.filter(r => !r.blocked).length
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const slice = rows.slice((Math.min(page, pages) - 1) * PAGE_SIZE, Math.min(page, pages) * PAGE_SIZE)
  const qs = (over: Record<string, string>) => { const u = new URLSearchParams({ kind }); for (const k of FILTER_KEYS) if (p[k]) u.set(k, p[k]); for (const [k, v] of Object.entries(over)) { if (v) u.set(k, v); else u.delete(k) } return `/o/${slug}/cleanup?${u.toString()}` }
  const sel = (name: string, label: string, opts: [string, string][]) => (
    <div><label className="lbl" htmlFor={name}>{label}</label>
      <select className="fld" id={name} name={name} defaultValue={p[name]}>{opts.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></div>
  )
  const txt = (name: string, label: string, ph = '') => (
    <div><label className="lbl" htmlFor={name}>{label}</label><input className="fld" id={name} name={name} defaultValue={p[name]} placeholder={ph} /></div>
  )

  return (
    <main>
      <h1>Data clean-up</h1>
      <p className="sub">Find records by filter, select them and delete. A record that already has statement lines, settlements, commitments or advances is never deleted: deactivate it instead.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <nav className="cl-tabs" aria-label="Record type">
        {allowed.map(k => <Link key={k} href={`/o/${slug}/cleanup?kind=${k}`} className={k === kind ? 'on' : ''}>{KIND[k].label}</Link>)}
      </nav>

      <form method="get" className="card">
        <input type="hidden" name="kind" value={kind} />
        <div className="cl-filters">
          {txt('q', kind === 'chemist' ? 'Search (name, code, address)' : kind === 'doctor' ? 'Search (name, code, MR)' : 'Search (name)')}
          {kind !== 'distributor' ? txt('loc', kind === 'chemist' ? 'Location (address or city)' : 'Territory or HQ contains') : null}
          {kind === 'doctor' && txt('specialty', 'Specialty')}
          {txt('country', 'Country')}
          {sel('status', 'Status', [['', 'All'], ['active', 'Active'], ['inactive', 'Inactive']])}
          {kind === 'chemist' && sel('distributor', 'Distributor', [['', 'Any'], ...(dists ?? []).map(d => [d.id, d.name] as [string, string])])}
          {sel('usage', 'Usage', [['', 'Any'], ['unused', 'Not used anywhere'], ['deletable', 'Can be deleted'], ['blocked', 'In use (blocked)']])}
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 12, justifyContent: 'flex-end' }}>
          <Link className="btn" href={`/o/${slug}/cleanup?kind=${kind}`}>Clear filters</Link>
          <button className="btn pri" type="submit">Apply filters</button>
        </div>
      </form>

      <div className="card">
        <p style={{ margin: '0 0 12px' }}><b>{rows.length.toLocaleString('en-IN')}</b> match · <span style={{ color: 'var(--green, #15803d)' }}>{totalDeletable.toLocaleString('en-IN')} can be deleted</span> · <span style={{ color: '#b45309' }}>{(rows.length - totalDeletable).toLocaleString('en-IN')} blocked (in use)</span>
          {capped && <span className="sub"> · showing the first 5,000: narrow the filters to see the rest</span>}</p>
        <CleanupList key={`${kind}|${JSON.stringify(p)}|${page}`} kind={kind} one={KIND[kind].one} headers={HEADERS[kind]} rows={slice} filters={p} totalMatches={rows.length} totalDeletable={totalDeletable}
          withText={KIND[kind].withText} deleteAction={deleteRecords.bind(null, slug)} deactivateAction={deactivateRecords.bind(null, slug)} />
        {pages > 1 && (
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 14, alignItems: 'center' }}>
            {page > 1 && <Link className="btn" href={qs({ page: String(page - 1) })}>← Previous</Link>}
            <span className="sub">Page {Math.min(page, pages)} of {pages}</span>
            {page < pages && <Link className="btn" href={qs({ page: String(page + 1) })}>Next →</Link>}
          </div>
        )}
      </div>
    </main>
  )
}
