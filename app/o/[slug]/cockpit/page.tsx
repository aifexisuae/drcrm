import Link from 'next/link'
import { loadOrg, can, flash } from '@/lib/auth'
import { money } from '@/lib/format'
import { loadSettings } from '@/lib/workflow'
import { loadInbox } from '@/lib/approvals/inbox'
import { loadCockpit } from '@/lib/cockpit/load'
import { resolvePeriod, PERIODS } from '@/lib/cockpit/period'
import { readiness, type Tone } from '@/lib/cockpit/readiness'

type Tile = { l: string; v: number; s: string; k: string; href: string }
const TONE: Record<Tone, string> = { green: '#16a34a', amber: '#d97706', red: '#dc2626', grey: '#94a3b8' }

export default async function Cockpit({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/cockpit`)
  const { org } = ctx
  const cur = String(org.reporting_currency).toUpperCase()
  const p = resolvePeriod(sp, new Date().toISOString().slice(0, 10), String(org.country))
  const ok = (perm: string) => can(ctx, perm)
  const base = `/o/${slug}`
  const [d, inbox] = await Promise.all([
    loadCockpit(ctx.sb, { org: org.id, cur, from: p.from, to: p.to, can: ok }),
    loadSettings(ctx.sb, org.id).then(wf => loadInbox({ sb: ctx.sb, orgId: org.id, userId: ctx.user.id, perms: ctx.perms, wf })).catch(() => []),
  ])
  const T = d.totals
  const sett = (s: string) => d.settlements[s] ?? { n: 0, payable: 0 }
  const settTotal = Object.entries(d.settlements).filter(([s]) => s !== 'void').reduce((a, [, v]) => a + v.n, 0)
  const r = readiness({
    expected: d.expected?.total ?? 0, received: (d.expected?.received ?? 0) + (d.expected?.processing ?? 0),
    filesTotal: Object.values(d.files).reduce((a, b) => a + b, 0), filesExtracted: d.files.extracted,
    matchedValue: T.commissionable.value + T.no_doctor.value + T.no_product.value, unmatchedValue: T.floating.value + d.unmatched.value,
    knownProductValue: T.commissionable.value + T.no_doctor.value + T.floating.value, noProductValue: T.no_product.value,
    critical: d.files.failed + d.exceptions.critical,
    settlementsTotal: settTotal, settlementsMoving: sett('verified').n + sett('approved').n + sett('paid').n,
  })
  const q = (extra = '') => [p.qs, extra].filter(Boolean).join('&')
  const salesHref = (cat: string) => `${base}/sales?cat=${cat}${p.month ? `&month=${p.month}` : ''}`
  const val = (n: number) => money(n, cur)

  const showStm = ok('statements.view')
  const sections: { name: string; note: string; tiles: Tile[] }[] = []
  if (showStm && d.expected) sections.push({ name: 'Statements from distributors', note: `${d.expected.total} expected for ${p.label}`, tiles: [
    { l: 'Expected', v: d.expected.total, s: 'from the statement schedule', k: '#6366f1', href: `${base}/reporting` },
    { l: 'Received', v: d.expected.received + d.expected.processing, s: d.netSales ? `${val(d.netSales)} net sales` : 'none yet', k: '#0ea5e9', href: `${base}/reporting?state=received` },
    { l: 'Overdue', v: d.expected.overdue, s: d.expected.overdue ? 'past the due date and grace days' : 'none late', k: '#dc2626', href: `${base}/reporting?state=overdue` },
    { l: 'Awaiting', v: d.expected.awaiting, s: 'due, not yet late', k: '#f59e0b', href: `${base}/reporting?state=awaiting` },
  ] })
  if (showStm) sections.push({ name: 'Statement files', note: 'Uploaded statements covering this period', tiles: [
    { l: 'Awaiting extraction', v: d.files.uploaded, s: 'uploaded, not read yet', k: '#f59e0b', href: `${base}/statements` },
    { l: 'Processing now', v: d.files.processing, s: 'being read', k: '#6366f1', href: `${base}/statements` },
    { l: 'Extracted', v: d.files.extracted, s: 'read and published', k: '#22c55e', href: `${base}/statements` },
    { l: 'Needs review', v: d.files.needs_review, s: 'a person must check these', k: '#f59e0b', href: `${base}/statements` },
    { l: 'Failed', v: d.files.failed, s: d.files.failed ? 'needs a new upload or a retry' : 'none failed', k: '#dc2626', href: `${base}/statements` },
  ] })
  if (showStm) sections.push({ name: 'Sales to resolve', note: r.ready ? 'All sales are final for this period' : 'Not final yet: these amounts can still change', tiles: [
    ...(ok('exceptions.view') ? [{ l: 'Unmatched chemists', v: d.exceptions.open, s: `${val(d.unmatched.value)} of sales (${d.unmatched.lines} lines)`, k: '#f59e0b', href: `${base}/exceptions` }] : []),
    { l: 'Floating sales', v: T.floating.lines, s: `${val(T.floating.value)}, chemist not in master`, k: '#ec4899', href: `${base}/floating` },
    { l: 'Products not in list', v: T.no_product.lines, s: `${val(T.no_product.value)} left out`, k: '#ec4899', href: `${base}/floating?tab=products` },
    { l: 'Chemist, no doctor', v: T.no_doctor.lines, s: `${val(T.no_doctor.value)}, reporting only`, k: '#14b8a6', href: salesHref('no_doctor') },
    { l: 'Counted in settlement', v: T.commissionable.lines, s: val(T.commissionable.value), k: '#22c55e', href: salesHref('commissionable') },
  ] })
  if (ok('settlements.view')) sections.push({ name: 'Verification and approval', note: `Settlements for ${p.label}`, tiles: [
    { l: 'Pending verification', v: sett('pending_verification').n, s: `${val(sett('pending_verification').payable)} with ASM / MR`, k: '#6366f1', href: `${base}/settlements?status=pending_verification` },
    { l: 'Pending approval', v: sett('verified').n, s: `${val(sett('verified').payable)} verified`, k: '#f59e0b', href: `${base}/settlements?status=verified` },
    { l: 'Awaiting payment', v: sett('approved').n, s: `${val(sett('approved').payable)} approved`, k: '#22c55e', href: `${base}/settlements?status=approved` },
    { l: 'Paid', v: sett('paid').n, s: val(sett('paid').payable), k: '#14b8a6', href: `${base}/settlements?status=paid` },
  ] })

  const actions: { n: number; t: string; s: string; go: string; href: string; c: string }[] = []
  if (inbox.length) actions.push({ n: inbox.length, t: inbox.length === 1 ? 'approval waiting for you' : 'approvals waiting for you', s: 'In your Approval inbox', go: 'Open Approval inbox', href: `${base}/inbox`, c: '#4338ca' })
  if ((d.expected?.overdue ?? 0) > 0) actions.push({ n: d.expected!.overdue, t: d.expected!.overdue === 1 ? 'statement overdue' : 'statements overdue', s: 'Past the due date and grace days', go: 'See who is late', href: `${base}/reporting?state=overdue`, c: '#dc2626' })
  if (d.files.failed > 0) actions.push({ n: d.files.failed, t: d.files.failed === 1 ? 'statement failed' : 'statements failed', s: 'Upload again or retry', go: 'Open statements', href: `${base}/statements`, c: '#dc2626' })
  if (d.exceptions.open > 0 && ok('exceptions.view')) actions.push({ n: d.exceptions.open, t: d.exceptions.open === 1 ? 'chemist to match' : 'chemists to match', s: 'One confirmed match fixes every line with that name', go: 'Open exceptions', href: `${base}/exceptions`, c: '#b45309' })
  const next = actions.slice(0, 3)

  return (
    <main>
      <div className="ck-head">
        <div><h1>Business cockpit</h1><p className="sub" style={{ margin: 0 }}>Where the period stands, what is stuck, and what needs you next. Each number opens the list behind it.</p></div>
        <div className="ck-period">
          <div className="ck-seg" role="group" aria-label="Reporting period">
            {PERIODS.filter(x => x.key !== 'custom').map(x => <Link key={x.key} href={`${base}/cockpit${x.key === 'month' ? '' : `?p=${x.key}`}`} className={p.key === x.key ? 'on' : ''} aria-current={p.key === x.key ? 'true' : undefined}>{x.label}</Link>)}
          </div>
          <form className="ck-custom" action={`${base}/cockpit`}>
            <input type="hidden" name="p" value="custom" />
            <label>From <input className="fld" type="date" name="from" defaultValue={p.from} required /></label>
            <label>To <input className="fld" type="date" name="to" defaultValue={p.to} required /></label>
            <button className={`btn sm ${p.key === 'custom' ? 'pri' : ''}`}>Show</button>
          </form>
          <small className="ck-note">Showing {p.label}{p.isDefault ? '' : ' · not the current month'}</small>
        </div>
      </div>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}

      <section className="card">
        <div className="ck-row"><h2>Your next actions</h2>{inbox.length > 0 && <Link className="btn pri sm" href={`${base}/inbox`}>Open Approval inbox</Link>}</div>
        {next.length === 0 ? <p className="sub" style={{ margin: '8px 0 0' }}>Nothing needs you right now.</p> : (
          <div className="ck-next">{next.map(a => (
            <Link key={a.t} href={a.href} className="ck-act"><div><span style={{ color: a.c }}>{a.n}</span> <b>{a.t}</b></div><small>{a.s}</small><em>{a.go} →</em></Link>
          ))}</div>
        )}
      </section>

      {showStm && (
        <section className="card">
          <div className="ck-row"><div><h2>Is {p.label} ready to settle?</h2><p className="sub" style={{ margin: '2px 0 0' }}>Sales for this period are <b>not final</b> until every check below is complete.</p></div>
            <span className={`chip ${r.ready ? 'green' : 'amber'}`}>{r.ready ? 'Ready: all checks complete' : `Not final · ${r.blockers.slice(0, 2).join(', ') || 'nothing to check yet'}${r.blockers.length > 2 ? ` +${r.blockers.length - 2} more` : ''}`}</span></div>
          <div className="ck-ready">{r.rows.map(x => (
            <div key={x.key}><div className="ck-rl"><span>{x.label}</span><span style={{ color: TONE[x.tone] }}>{x.text}</span></div>
              <div className="ck-bar"><i style={{ width: `${x.pct ?? (x.tone === 'green' ? 100 : 0)}%`, background: TONE[x.tone] }} /></div><small>{x.hint}</small></div>
          ))}</div>
          <details className="ck-how"><summary>How this is calculated</summary>
            <p>Each bar is a plain count for the period, by fixed rules (no AI). <b>Statements received</b> = statements received ÷ statements the schedule expects (statements marked “not expected” are left out). <b>Data extracted</b> = files fully extracted ÷ files uploaded for the period. <b>Chemists reconciled</b> = sales value where the chemist was found ÷ all sales value. <b>Products reconciled</b> = sales value whose product is in your list ÷ all sales value. <b>Critical exceptions</b> = failed statements plus open conflicts and duplicates; it must be 0. <b>Approval readiness</b> = settlements verified or further ÷ all settlements for the period; it does not decide whether sales are final.</p></details>
        </section>
      )}

      {sections.map(s => (
        <div key={s.name}>
          <div className="ck-sec"><h2>{s.name}</h2><small>{s.note}</small></div>
          <div className="ck-tiles">{s.tiles.map(t => (
            <Link key={t.l} href={t.href} className="ck-tile" style={{ ['--k' as string]: t.k }}><div className="l">{t.l}</div><div className="v">{t.v.toLocaleString('en-IN')}</div><div className="s">{t.s}</div><div className="go">View list →</div></Link>
          ))}</div>
        </div>
      ))}
      {sections.length === 0 && <div className="card empty">Your role has no statement, sales or settlement figures to show here. Use the menu to open the screens you work in.</div>}
      <p className="sub" style={{ fontSize: 12.5 }}>Sales values count each statement line once, even when it has more than one issue. Lists open in their own screens; the sales ledger follows the month shown here, other lists show everything open.</p>
    </main>
  )
}
