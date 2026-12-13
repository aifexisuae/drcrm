import { pageAllWaves } from '@/lib/parallel'
import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { chemistName, day, money, when } from '@/lib/format'
import { AiButton } from '@/components/AiButton'
import { assignException, excludeException, acknowledgeException, bulkExclude, investigateException, floatSimilar } from './actions'
import { isConfirmSimilar } from '@/lib/statements/match'
import { normalizeName } from '@/lib/forms'
import { BulkBar } from '@/components/BulkBar'
import { Submit } from '@/components/Submit'
import { ExcCard } from '@/components/ExcCard'
import { ChemistSelect } from '@/components/ChemistSelect'

const KIND: Record<string, { label: string; cls: string }> = {
  unmatched: { label: 'Not matched', cls: 'chip red' }, low_confidence: { label: 'Low confidence', cls: 'chip amber' },
  conflict: { label: 'Conflict', cls: 'chip red' }, duplicate: { label: 'Duplicate', cls: 'chip blue' },
}

export default async function Exceptions({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/exceptions`)
  requirePerm(ctx, 'exceptions.view')
  const resolve = can(ctx, 'exceptions.resolve')
  const ai = can(ctx, 'ai.use')
  const cur = ctx.org.reporting_currency as string
  // Opened from a statement ("?file=<id>"): show only that statement's open exceptions.
  const sp = await searchParams
  const file = /^[0-9a-f-]{36}$/i.test(String(sp.file ?? '')) ? String(sp.file) : ''
  const SEL = 'id,line_id,kind,suggested_pharmacy_id,confidence,detail,created_at'
  let exs: Record<string, any>[] | null, totalOpen: number | null, fileName = '', allOpen: number | null = null   // eslint-disable-line @typescript-eslint/no-explicit-any
  if (file) {
    const [{ data: sf }, lineRows, open] = await Promise.all([
      ctx.sb.from('statement_files').select('filename').eq('id', file).eq('org_id', ctx.org.id).maybeSingle(),
      pageAllWaves<{ id: string }>((a, b) => ctx.sb.from('statement_lines').select('id').eq('org_id', ctx.org.id).eq('file_id', file).order('id').range(a, b)),
      pageAllWaves<{ id: string; line_id: string | null }>((a, b) => ctx.sb.from('match_exceptions').select('id,line_id').eq('org_id', ctx.org.id).eq('status', 'open').order('created_at').order('id').range(a, b)),
    ])
    fileName = sf?.filename ?? 'this statement'
    const inFile = new Set(lineRows.map(l => l.id))
    const ids = open.filter(o => o.line_id && inFile.has(o.line_id)).map(o => o.id)
    totalOpen = ids.length; allOpen = open.length
    exs = ids.length ? (await ctx.sb.from('match_exceptions').select(SEL).eq('org_id', ctx.org.id).in('id', ids.slice(0, 200)).order('created_at').order('id')).data : []
  } else {
    exs = (await ctx.sb.from('match_exceptions').select(SEL).eq('org_id', ctx.org.id).eq('status', 'open').order('created_at').limit(200)).data
    totalOpen = (await ctx.sb.from('match_exceptions').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('status', 'open')).count
  }
  const lineIds = (exs ?? []).map(e => e.line_id).filter(Boolean) as string[]
  const [{ data: lines }, { data: phs }] = await Promise.all([
    lineIds.length ? ctx.sb.from('statement_lines').select('id,file_id,invoice_ref,txn_date,pharmacy_name_raw,pharmacy_tax_id_raw,value').in('id', lineIds) : Promise.resolve({ data: [] as Record<string, any>[] }),   // eslint-disable-line @typescript-eslint/no-explicit-any
    pageAllWaves<any>((a, b) => ctx.sb.from('pharmacies').select('id,code,registered_name').eq('org_id', ctx.org.id).eq('active', true).order('registered_name').order('id').range(a, b)).then(data => ({ data })),
  ])
  // What the Chemist Exception agent found for these lines (only for people allowed to see agents).
  const { data: cases } = can(ctx, 'agents.view') && lineIds.length
    ? await ctx.sb.from('agent_cases').select('subject_id,status,outcome,next_action').eq('org_id', ctx.org.id).eq('agent', 'chemist_exception').in('subject_id', lineIds)
    : { data: [] as Record<string, any>[] }
  const caseOf = (lineId: string | null) => (cases ?? []).find(c => c.subject_id === lineId)
  const L = (id: string | null) => (lines ?? []).find(l => l.id === id)
  const P = (id: string | null) => phs?.find(p => p.id === id)
  // Similar-name matches wait for one confirmation per chemist name: lines with the same printed name and the same suggested chemist form one card.
  const gKey = (e: Record<string, any>) => { const l = L(e.line_id); return isConfirmSimilar(e) && l ? `${normalizeName(l.pharmacy_name_raw)}|${e.suggested_pharmacy_id ?? ''}` : null }   // eslint-disable-line @typescript-eslint/no-explicit-any
  const groups = new Map<string, Record<string, any>[]>()   // eslint-disable-line @typescript-eslint/no-explicit-any
  for (const e of exs ?? []) { const k = gKey(e); if (k) groups.set(k, [...(groups.get(k) ?? []), e]) }
  const seen = new Set<string>()
  return (
    <main>
      <h1>Exceptions</h1>
      <p className="sub">Lines the system could not safely match to a chemist. Nothing here counts towards any doctor until a person resolves it. Assigning a chemist can also save the statement’s spelling as an alias, so it matches automatically next time.</p>
      {resolve && <script id="phs-json" type="application/json" dangerouslySetInnerHTML={{ __html: JSON.stringify((phs ?? []).map(p => [p.id, `${p.registered_name} (${p.code})`])).replace(/</g, '\\u003c') }} />}
      {file && (
        <div className="flash ok" role="status" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span style={{ flex: '1 1 320px' }}>Showing only the exceptions of <b>{fileName}</b> ({totalOpen ?? 0} open). <Link href={`/o/${slug}/statements/${file}`}>Back to the statement</Link></span>
          <Link className="btn sm" href={`/o/${slug}/exceptions`}>Show all exceptions{allOpen != null ? ` (${allOpen})` : ''}</Link>
        </div>
      )}
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {resolve && !!exs?.some(e => e.line_id) && (
        <BulkBar formId="bulk" action={bulkExclude.bind(null, slug)} file={file}
          kinds={Object.entries(KIND).map(([key, v]) => ({ key, label: v.label.toLowerCase(), count: exs.filter(e => e.kind === key && e.line_id).length })).filter(k => k.count > 0)} />
      )}
      {!!totalOpen && !!exs && totalOpen > exs.length && <p className="sub">Showing the first {exs.length} of {totalOpen} open items. Resolve these and the next ones appear.</p>}
      {!exs?.length ? <div className="card"><div className="empty">{file ? 'Nothing waiting for this statement. All its lines are matched.' : 'Nothing waiting. All extracted lines are matched.'}</div></div> : exs.map(e => {
        const l = L(e.line_id); const sug = P(e.suggested_pharmacy_id); const k = KIND[e.kind] ?? { label: e.kind, cls: 'chip' }
        const gk = gKey(e)
        if (gk) {
          if (seen.has(gk)) return null
          seen.add(gk)
          const g = groups.get(gk)!
          const total = g.reduce((t, x) => t + Number(L(x.line_id)?.value ?? 0), 0)
          const files = new Set(g.map(x => L(x.line_id)?.file_id)).size
          return (
            <ExcCard key={'g' + e.id + (f.error ? '!' : '')}>
              <div className="exc-head">
                <span className="chip amber">Confirm similar name</span><span className="chip">{Number(e.confidence)}% similar</span>
                <b className="exc-name">{chemistName(l!.pharmacy_name_raw)}</b>
                <small className="exc-meta"><b>{g.length}</b> line(s) · <b>{money(total, cur)}</b>{files > 1 ? ` · ${files} statements` : ''} · <Link href={`/o/${slug}/statements/${l!.file_id}`}>open statement</Link> · {when(e.created_at)}</small>
              </div>
              <div className="exc-sub"><span className="exc-why">Printed on the statement as above. Closest in your master: <b>{sug ? `${sug.registered_name} (${sug.code})` : 'unknown'}</b>. These lines do not count towards any doctor until you decide. Confirm once and the name is remembered, so it matches exactly next time.</span></div>
              {resolve && (
                <div className="exc-act">
                  {sug && (
                    <form action={assignException.bind(null, slug)} data-vanish>
                      <input type="hidden" name="id" value={e.id} /><input type="hidden" name="pharmacy_id" value={sug.id} /><input type="hidden" name="save_alias" value="on" />{file && <input type="hidden" name="file" value={file} />}
                      <Submit className="btn pri sm">Confirm: same chemist</Submit>
                    </form>
                  )}
                  <form action={assignException.bind(null, slug)} data-vanish>
                    <input type="hidden" name="id" value={e.id} />{file && <input type="hidden" name="file" value={file} />}
                    <ChemistSelect name="pharmacy_id" defaultId="" defaultLabel="" label="Another chemist" />
                    <label className="exc-alias"><input type="checkbox" name="save_alias" defaultChecked /> Save name as alias</label>
                    <Submit className="btn sm">Assign other chemist</Submit>
                  </form>
                  <form action={floatSimilar.bind(null, slug)} data-vanish>
                    {g.map(x => <input key={x.id} type="hidden" name="ids" value={x.id} />)}{file && <input type="hidden" name="file" value={file} />}
                    <Submit className="btn danger sm">Not in master</Submit>
                  </form>
                </div>
              )}
            </ExcCard>
          )
        }
        return (
          <ExcCard key={e.id + (f.error ? '!' : '')}>
            <div className="exc-head">
              {resolve && l && <input type="checkbox" className="bulk-pick" form="bulk" name="ids" value={e.id} data-kind={e.kind} aria-label="Select for bulk exclude" />}
              <span className={k.cls}>{k.label}</span>{e.confidence ? <span className="chip">{Number(e.confidence)}% similar</span> : null}
              {l ? <b className="exc-name">{chemistName(l.pharmacy_name_raw)}{l.pharmacy_tax_id_raw ? <> · <span className="mono">{l.pharmacy_tax_id_raw}</span></> : null}</b> : <b className="exc-name" />}
              <small className="exc-meta">{l ? <>Inv {l.invoice_ref} · {day(l.txn_date)} · <b>{money(l.value, cur)}</b> · <Link href={`/o/${slug}/statements/${l.file_id}`}>open statement</Link> · </> : null}{when(e.created_at)}</small>
            </div>
            <div className="exc-sub">
              <span className="exc-why">{e.detail}{sug ? <> · Closest: <b>{sug.registered_name}</b> ({sug.code})</> : null}</span>
              {resolve && l && (
                <form action={investigateException.bind(null, slug)}>
                  <input type="hidden" name="id" value={e.id} />{file && <input type="hidden" name="file" value={file} />}
                  <Submit className="btn sm">Investigate with AI agent</Submit>
                </form>
              )}
              {ai && l && <AiButton slug={slug} mode="match" id={e.id} label="Suggest a match" />}
            </div>
            {l && caseOf(l.id) && (() => { const c = caseOf(l.id)!; return (
              <p className="sub exc-case"><span className="chip blue">AI agent: {String(c.status).replace('_', ' ')}</span> {c.outcome}{c.next_action ? <> <small>({c.next_action})</small></> : null}</p>
            ) })()}
            {resolve && l && (
              <div className="exc-act">
                <form action={assignException.bind(null, slug)} data-vanish>
                  <input type="hidden" name="id" value={e.id} />{file && <input type="hidden" name="file" value={file} />}
                  <ChemistSelect name="pharmacy_id" defaultId={e.suggested_pharmacy_id ?? ''} defaultLabel={sug ? `${sug.registered_name} (${sug.code})` : ''} label="Belongs to" />
                  <label className="exc-alias" title={`Remember “${l.pharmacy_name_raw}” as an alias for this chemist`}><input type="checkbox" name="save_alias" defaultChecked /> Save name as alias</label>
                  <Submit className="btn pri sm">Assign chemist</Submit>
                </form>
                <form action={excludeException.bind(null, slug)} data-vanish>
                  <input type="hidden" name="id" value={e.id} />{file && <input type="hidden" name="file" value={file} />}
                  <input className="fld" name="reason" minLength={5} placeholder="Reason to exclude, e.g. not a chemist sale" aria-label="Reason to exclude this line" required />
                  <Submit className="btn danger sm">Exclude</Submit>
                </form>
              </div>
            )}
            {resolve && !l && (
              <form className="exc-act" style={{ marginTop: 8 }} action={acknowledgeException.bind(null, slug)} data-vanish>
                <input type="hidden" name="id" value={e.id} />{file && <input type="hidden" name="file" value={file} />}
                <input className="fld" name="note" placeholder="Note (optional)" aria-label="Note" />
                <Submit className="btn sm">Acknowledge</Submit>
              </form>
            )}
          </ExcCard>
        )
      })}
    </main>
  )
}

export const maxDuration = 300
