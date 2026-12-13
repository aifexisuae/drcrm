import { loadScopedAliases } from '@/lib/statements/mappings'
import { refreshStatementStatuses } from '@/lib/statements/status'
import { pageAllWaves } from '@/lib/parallel'
import { isMissingColumn } from '@/lib/db-errors'
import Link from 'next/link'
import { Suspense } from 'react'
import { notFound } from 'next/navigation'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { chemistName, day, money } from '@/lib/format'
import { kindOf, readTable } from '@/lib/statements/read'
import { FIELD_LABEL, REQUIRED, autoMap, detectHeaderRow, mapFromSaved, missingRequired, type ColumnMap, type Field, type SavedMap } from '@/lib/statements/parse'
import { buildProductIndex } from '@/lib/statements/stocksale'
import { SS_LABEL, ssRequired, autoMapSs, detectSsHeader, missingSs, type SsField, type SsMap } from '@/lib/statements/stocksale'
import { normHeader } from '@/lib/statements/parse'
import { extractStatement, downloadOriginal, convertPdf, clearExtraction, deleteStatement, retryStatement } from '../actions'
import { reapStale, type AttemptDb } from '@/lib/statements/attempt'
import { AutoRefresh } from '@/components/AutoRefresh'
import { LocalTime } from '@/components/LocalTime'
import { Submit } from '@/components/Submit'
import { MatchReview } from './MatchReview'
import { SourceRows } from './SourceRows'
import { SalesTiles } from '@/components/SalesTiles'
import { salesTotals } from '@/lib/sales'
const CATEGORIES_VALUE = (t: Awaited<ReturnType<typeof salesTotals>>) => t.commissionable.value + t.no_doctor.value + t.floating.value + t.no_product.value
import { analyse, type Analysis } from '@/lib/statements/review'
import { StatementProgress } from '@/components/StatementProgress'
import { VerifyCard } from '@/components/VerifyCard'
import { statementProgress } from '@/lib/statements/progress'

export const maxDuration = 300

const FIELDS = Object.keys(FIELD_LABEL) as Field[]
const SS_FIELDS = Object.keys(SS_LABEL) as SsField[]
const mchip = (s: string) => s === 'matched' ? 'chip green' : s === 'exception' ? 'chip amber' : s === 'excluded' ? 'chip' : s === 'no_product' ? 'chip amber' : 'chip blue'

export default async function StatementDetail({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug, id } = await params
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/statements/${id}`)
  requirePerm(ctx, 'statements.view')
  // An import the host cut off is closed here, so the screen shows its outcome instead of "processing" for ever.
  await reapStale(supabaseAdmin() as unknown as AttemptDb, ctx.org.id, id).catch(() => 0)
  await refreshStatementStatuses(ctx.org.id, id)   // clears "needs review" once its exceptions are all cleared
  const { data: file } = await ctx.sb.from('statement_files').select('*').eq('id', id).eq('org_id', ctx.org.id).maybeSingle()
  if (!file) notFound()
  // The AI call log for this file (visible to people with ai.view; others get no rows).
  const { data: aiCalls } = await ctx.sb.from('ai_usage').select('id,created_at,purpose,provider,model,tier,status,prompt_tokens,completion_tokens,request_note,response_excerpt,error').eq('org_id', ctx.org.id).eq('file_id', id).order('created_at', { ascending: false }).limit(40)
  const { data: attempts } = await ctx.sb.from('statement_attempts').select('id,source,kind,triggered_by,trigger_label,status,started_at,finished_at,rows_published,exceptions_published,error,params,counts').eq('org_id', ctx.org.id).eq('file_id', id).order('started_at', { ascending: false }).limit(20)
  const whoIds = [...new Set([...(attempts ?? []).map(a => a.triggered_by), file.uploaded_by].filter(Boolean))] as string[]
  const { data: whoRows } = whoIds.length ? await ctx.sb.from('profiles').select('id,full_name,email').in('id', whoIds) : { data: [] as { id: string; full_name: string | null; email: string }[] }
  const who: Record<string, string> = Object.fromEntries((whoRows ?? []).map(w => [w.id, w.full_name || w.email]))
  const processing = file.status === 'processing'
  const latest = attempts?.[0]
  const canRetry = can(ctx, 'statements.upload') && (file.status === 'failed' || file.status === 'uploaded') && !file.row_count && !!latest && ['failed', 'abandoned'].includes(latest.status) && (latest.params as { headerIdx?: number } | null)?.headerIdx !== undefined
  const { data: dist } = await ctx.sb.from('distributors').select('name,statement_map').eq('id', file.distributor_id).maybeSingle()
  const cur = ctx.org.reporting_currency as string
  const extracted = (file.row_count ?? 0) > 0
  let ledger: Awaited<ReturnType<typeof salesTotals>> | null = null
  let awaiting = 0   // value of the lines still waiting for a person (shown in the outcome line)
  const isPdf = kindOf(file.filename) === 'pdf'
  const canExtract = can(ctx, 'statements.upload') && !extracted && !isPdf && !processing

  const stock = file.kind === 'stock_sale'

  // Extracted lines.
  let lines: Record<string, any>[] = [], phName: Record<string, string> = {}, prodOf: Record<string, { code: string; name: string; pack: string | null }> = {}, exOf: Record<string, { sug: string | null; conf: number | null; kind: string }> = {}, totals = { matched: 0, exception: 0, excluded: 0, floating: 0, value: 0 }   // eslint-disable-line @typescript-eslint/no-explicit-any
  if (extracted) {
    // The line preview, the category totals and the few lines still waiting for a person, all at once. No whole-table reads: only what this screen shows.
    const [{ data: l }, led, { data: open }] = await Promise.all([
      // product_raw and rate come from migration 44; until it is run the lines are read without them.
      (async () => {
        const q = (cols: string) => ctx.sb.from('statement_lines').select(cols).eq('file_id', id).order('line_no').limit(300)
        const r = await q('id,line_no,doc_type,invoice_ref,line_ref,txn_date,pharmacy_name_raw,value,match_status,match_method,match_confidence,pharmacy_id,sku,quantity,free_quantity,product_id,ptr_value,product_raw,rate')
        if (r.error && !isMissingColumn(r.error)) throw new Error('Could not read the statement lines: ' + r.error.message)
        return r.error ? q('id,line_no,doc_type,invoice_ref,line_ref,txn_date,pharmacy_name_raw,value,match_status,match_method,match_confidence,pharmacy_id,sku,quantity,free_quantity,product_id,ptr_value') : r
      })(),
      salesTotals(ctx.sb, { org: ctx.org.id, file: id }),
      ctx.sb.from('statement_lines').select('match_status,value').eq('file_id', id).not('match_status', 'in', '(matched,floating,no_product)').limit(50000),
    ])
    ledger = led
    lines = (l ?? []) as unknown as Record<string, any>[]
    const pids = [...new Set(lines.map(x => x.product_id).filter(Boolean))] as string[]
    if (pids.length) { const { data: pr } = await ctx.sb.from('products').select('id,code,name,pack').eq('org_id', ctx.org.id).in('id', pids); for (const x of pr ?? []) prodOf[x.id] = { code: x.code, name: x.name, pack: x.pack } }
    const lids = lines.map(x => x.id)
    if (lids.length) { const { data: ex } = await ctx.sb.from('match_exceptions').select('line_id,suggested_pharmacy_id,confidence,kind').eq('org_id', ctx.org.id).in('line_id', lids); for (const x of ex ?? []) exOf[x.line_id] = { sug: x.suggested_pharmacy_id, conf: x.confidence === null ? null : Number(x.confidence), kind: x.kind } }
    const nameIds = [...new Set([...lines.map(x => x.pharmacy_id), ...Object.values(exOf).map(x => x.sug)].filter(Boolean))] as string[]
    if (nameIds.length) { const { data: ph } = await ctx.sb.from('pharmacies').select('id,registered_name').eq('org_id', ctx.org.id).in('id', nameIds); for (const p of ph ?? []) phName[p.id] = p.registered_name }
    // Stock-and-sale lines are totals per chemist and product, and the line keeps our product code. The product as printed is on the first source row of each line.
    if (stock && lines.length) {
      const { data: srs } = await ctx.sb.from('statement_source_rows').select('row_no,detail').eq('file_id', id).in('row_no', lines.map(x => x.line_no))
      const byRow = new Map((srs ?? []).map(x => [x.row_no, (x.detail as { item?: string | null } | null)?.item ?? null]))
      for (const l of lines) l.printed_product = byRow.get(l.line_no) ?? null
    }
    // Invoice-style statements: the product on each line as printed, the product it is in our list, and the free quantity and rate read from the file.
    if (!stock && lines.length) {
      const [{ data: prs }, { data: srs }] = await Promise.all([
        ctx.sb.from('products').select('id,code,name,pack').eq('org_id', ctx.org.id).limit(5000),
        ctx.sb.from('statement_source_rows').select('row_no,rate,free_qty').eq('file_id', id).in('row_no', lines.map(x => x.line_no)),
      ])
      const pidx = buildProductIndex((prs ?? []).map(x => ({ id: x.id, code: x.code, name: x.name, pack: x.pack, aliases: [] as string[] })))
      const byCode = new Map((prs ?? []).map(x => [String(x.code).toLowerCase(), x]))
      const byId = new Map((prs ?? []).map(x => [x.id, x]))
      const sr = new Map((srs ?? []).map(x => [x.row_no, x]))
      for (const l of lines) {
        const hit = l.sku ? (pidx.find(String(l.sku)) ?? byCode.get(String(l.sku).toLowerCase())?.id ?? null) : null
        const pr = hit ? byId.get(hit) : null
        if (pr) prodOf[`inv:${l.id}`] = { code: pr.code, name: pr.name, pack: pr.pack }
        const r = sr.get(l.line_no)
        if (r) { l.free_quantity = l.free_quantity ?? r.free_qty; l.rate_printed = r.rate }
      }
    }
    totals.matched = led.commissionable.lines + led.no_doctor.lines
    totals.floating = led.floating.lines
    totals.value = CATEGORIES_VALUE(led)
    for (const x of open ?? []) { if (x.match_status === 'excluded') totals.excluded++; else { totals.exception++; awaiting += Number(x.value) } totals.value += Number(x.value) }
  }
  return (
    <main>
      <p className="sub"><Link href={`/o/${slug}/statements`}>← All statements</Link></p>
      <h1>{file.filename}</h1>
      <p className="sub">{dist?.name} · {day(file.period_start)} to {day(file.period_end)} · <span className="mono">sha256 {String(file.sha256).slice(0, 12)}…</span></p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {processing && (
        <div className="flash ok" role="status">
          <b>Processing.</b> {latest ? <>Started <LocalTime ts={latest.started_at} />{latest.triggered_by && who[latest.triggered_by] ? <> by {who[latest.triggered_by]}</> : latest.trigger_label ? <> by {latest.trigger_label}</> : null}.</> : null} Nothing is shown in the ledger until it finishes; this page updates by itself. If it stops, it is closed after about 10 minutes and you can retry.
          <AutoRefresh />
        </div>
      )}
      {file.status === 'failed' && (
        <div className="card" style={{ borderLeft: '4px solid var(--red, #c0392b)' }}>
          <h2 style={{ marginTop: 0 }}>This import did not finish. Nothing was saved.</h2>
          <p>{file.error || latest?.error || 'The import stopped before it finished.'}</p>
          <p className="sub">The original file is kept, so you do not need to upload it again. {canRetry ? 'Retry repeats the last extraction with the same column choices.' : 'Choose the columns below and extract again.'}</p>
          {canRetry && <form action={retryStatement.bind(null, slug, id)}><Submit className="btn pri">Retry this import</Submit></form>}
        </div>
      )}
      {extracted && !processing && (
        <div className={`flash ${totals.exception ? 'warn' : 'ok'}`} role="status">
          <b>Import succeeded:</b> {file.row_count} line(s) saved.{' '}
          {totals.exception ? <>{totals.exception} line(s) worth {money(awaiting, cur)} are waiting for review.</> : <>Nothing is waiting for review.</>}
        </div>
      )}
      {file.error && file.status !== 'failed' && !processing && <div className="flash error" role="status">{file.error}</div>}
      <div style={{ display: 'flex', gap: 10, marginBottom: 18, flexWrap: 'wrap' }}>
        <form action={downloadOriginal.bind(null, slug, id)}><Submit className="btn sm">Download original file</Submit></form>
        {can(ctx, 'statements.upload') && <form action={clearExtraction.bind(null, slug, id)}><Submit className="btn sm" title="Removes the extracted lines and your review draft so you can start again. Master data is not touched.">Clear imported data &amp; start again</Submit></form>}
        {can(ctx, 'statements.upload') && <details className="del"><summary className="btn sm danger">Delete this statement…</summary><form action={deleteStatement.bind(null, slug, id)} className="card" style={{ marginTop: 8 }}><p className="sub">This removes the uploaded file and everything extracted from it. It cannot be undone. Your products, chemists, aliases and codes are not touched.</p><Submit className="btn danger">Yes, delete the whole statement</Submit></form></details>}
      </div>

      <StatementProgress
        nextHref={can(ctx, 'exceptions.view') && totals.exception > 0 ? `/o/${slug}/exceptions?file=${id}` : undefined}
        p={statementProgress({
          file: { status: file.status, filed: file.filed ?? null, created_at: file.created_at, row_count: file.row_count, error: file.error },
          attempt: latest ? { status: latest.status, started_at: latest.started_at, finished_at: latest.finished_at, source: latest.source, trigger_label: latest.trigger_label, exceptions_published: latest.exceptions_published, error: latest.error } : null,
          uploadedBy: file.uploaded_by ? who[file.uploaded_by] ?? null : null,
          triggeredBy: latest?.triggered_by ? who[latest.triggered_by] ?? null : null,
          context: `${dist?.name ?? ''} · ${day(file.period_start)} to ${day(file.period_end)}`,
          saved: { withChemist: ledger ? ledger.commissionable.lines + ledger.no_doctor.lines : 0, floating: ledger?.floating.lines ?? 0, noProduct: ledger?.no_product.lines ?? 0 },
          heldBack: totals.exception, canResolve: can(ctx, 'exceptions.view'),
        })}
      />

      {extracted && !processing && ledger && (
        <Suspense fallback={<section className="card vf"><h2>Verification</h2><p className="sub">Checking the saved lines…</p><div className="skel" style={{ height: 80 }} /></section>}>
          <VerifyCard sb={ctx.sb} orgId={ctx.org.id} cur={cur} file={file} ledger={ledger} heldBack={totals.exception}
            counts={(latest as { counts?: { skipped?: number; repeated?: number; alreadyImported?: number; readNote?: string } } | undefined)?.counts ?? null} />
        </Suspense>
      )}

      {isPdf && !extracted && (
        <div className="card"><h2>PDF statement</h2>
          <p className="sub">Text-based PDFs can be read with AI. The AI only proposes rows: each one is checked against the PDF text, and you review the result before anything is imported. Scanned images are not supported; ask the distributor for Excel or CSV. Reading with AI can take a few minutes: you can stay on this page, or leave and come back later. The result, or the reason it did not work, is kept on this statement.</p>
          {can(ctx, 'statements.upload') && can(ctx, 'ai.use')
            ? <form action={convertPdf.bind(null, slug, id)}><Submit className="btn pri">Read PDF with AI</Submit></form>
            : <p><small>You need statement-upload and AI-use permissions to do this.</small></p>}
          {can(ctx, 'statements.upload') && <p style={{ marginTop: 10 }}><Link className="btn" href={`/o/${slug}/statements/${id}/layout`}>Set up the column layout (no AI)</Link> <small>Choose what each column is, prove it against the printed totals, and save it for this distributor so future PDFs are read automatically.</small></p>}
        </div>
      )}

      {canExtract && <Suspense fallback={<div className="card"><p className="sub">Reading the file and comparing it with your products and chemists…</p><div className="skel" style={{ height: 120 }} /></div>}><PreExtract ctx={ctx} file={file} dist={dist} slug={slug} id={id} cur={cur} stock={stock} /></Suspense>}

      {extracted && (
        <>
          <div className="kpis">
            <div className="kpi"><span>Lines</span><b>{file.row_count}</b></div>
            <div className="kpi"><span>Matched</span><b>{totals.matched}</b></div>
            <div className="kpi"><span>Need review</span><b>{totals.exception}</b></div>
            <div className="kpi"><span>Floating sales</span><b>{totals.floating}</b></div>
            <div className="kpi"><span>Net value</span><b>{money(totals.value, cur)}</b></div>
          </div>
          {ledger && (
            <div className="card">
              <h2 style={{ marginTop: 0 }}>Saved to the sales ledger</h2>
              <p className="sub">Every line below with a chemist is a permanent sale, in one of three categories. Only A earns doctor commission; B and C are kept for sales reporting. A line moves between categories by itself when you link a doctor or add the chemist.</p>
              <SalesTiles totals={ledger} currency={cur} href={c => `/o/${slug}/sales?file=${id}&cat=${c}`} />
              <p className="sub" style={{ margin: 0 }}>{totals.exception > 0 ? `${totals.exception} line(s) are held back in Exceptions and join the ledger once decided. ` : ''}<Link href={`/o/${slug}/sales?file=${id}`}>Open this statement in the sales ledger →</Link></p>
            </div>
          )}
          <p className="sub" style={{ margin: '0 0 8px' }}><b>Distributor:</b> {dist?.name ?? '—'} · <b>Period:</b> {day(file.period_start)} to {day(file.period_end)}</p>
          {totals.floating > 0 && <p className="sub"><Link href={`/o/${slug}/floating`}>{totals.floating} line(s) are floating sales: chemist not in master, kept apart from doctor settlement →</Link></p>}
          {totals.exception > 0 && can(ctx, 'exceptions.view') && <p className="sub"><Link href={`/o/${slug}/exceptions?file=${id}`}>Resolve {totals.exception} line(s) in Exceptions →</Link></p>}
          <div className="card scroll">
            <table>
              <thead><tr><th>Row</th><th>Name on statement</th><th>Chemist (our master)</th><th>Product on statement</th><th>Product (our list)</th><th className="num">Qty</th><th className="num">Free</th><th className="num">Rate</th><th>Value</th><th>Match</th></tr></thead>
              <tbody>
                {lines.map(l => {
                  const prod = stock ? (l.product_id ? prodOf[l.product_id] : undefined) : prodOf[`inv:${l.id}`]
                  const q = Number(l.quantity ?? 0), has = (v: unknown) => v !== null && v !== undefined && v !== ''
                  // Stock-and-sale statements print no rate: it is the value over the quantity (our list price), with the check against our list price under it.
                  let rate: React.ReactNode = ''
                  if (has(l.rate)) {
                    rate = <>{money(Number(l.rate), cur)}{stock && file.value_basis !== 'statement' ? <><br /><small>list price</small></> : null}</>
                  } else if (stock) {
                    const ptrTotal = has(l.ptr_value) ? Number(l.ptr_value) : null
                    if (q && ptrTotal && Number(l.value) > 0) {
                      const unit = Number(l.value) / q, ptr = ptrTotal / q, d = Math.abs(unit - ptr) / ptr * 100
                      rate = file.value_basis !== 'statement'
                        ? <>{money(unit, cur)}<br /><small>list price</small></>
                        : <>{money(unit, cur)}<br /><small>list {money(ptr, cur)} · {d.toFixed(1)}% off</small></>
                    } else if (q && Number(l.value) > 0) rate = <>{money(Number(l.value) / q, cur)}</>
                  } else if (has(l.rate_printed)) rate = money(Number(l.rate_printed), cur)
                  return (
                  <tr key={l.id}>
                    <td>{l.line_no}</td>
                    <td>{chemistName(l.pharmacy_name_raw)}</td>
                    <td>{l.pharmacy_id ? phName[l.pharmacy_id] ?? '—' : exOf[l.id]?.sug && phName[exOf[l.id].sug as string] ? <><small>suggested</small><br /><i>{phName[exOf[l.id].sug as string]}</i>{exOf[l.id].conf !== null ? <small> · {Math.round(exOf[l.id].conf as number)}%</small> : null}</> : <small>{exOf[l.id] ? 'no close chemist' : '—'}</small>}</td>
                    <td>{l.product_raw ?? (stock ? l.printed_product : l.sku) ?? <small>not on statement</small>}</td>
                    <td>{prod ? <>{prod.name}{prod.pack ? ` · ${prod.pack}` : ''}<br /><small>{prod.code}</small></> : (l.sku || l.printed_product) ? (stock ? <small>not matched</small> : <span className="chip amber">not in your list</span>) : <small>—</small>}</td>
                    <td className="num">{has(l.quantity) ? q : ''}</td>
                    <td className="num">{has(l.free_quantity) ? Number(l.free_quantity) : stock ? 0 : ''}</td>
                    <td className="num">{rate}</td>
                    <td>{money(l.value, cur)}</td>
                    <td><span className={mchip(l.match_status)}>{l.match_status}</span>{l.match_method ? <><br /><small>{l.match_method === 'alias' && l.pharmacy_id && phName[l.pharmacy_id] && normHeader(l.pharmacy_name_raw) === normHeader(phName[l.pharmacy_id]) ? 'exact name' : `${l.match_method}${l.match_confidence ? ` ${Number(l.match_confidence)}%` : ''}`}</small></> : null}</td>
                  </tr>
                  )})}
              </tbody>
            </table>
            {(file.row_count ?? 0) > lines.length && <p className="sub" style={{ marginTop: 12 }}>Showing the first {lines.length} of {file.row_count} lines.</p>}
          </div>
          <Suspense fallback={<div className="card"><div className="skel" style={{ height: 120 }} /></div>}><SourceRows ctx={ctx} id={id} slug={slug} cur={cur} sp={sp} /></Suspense>
        </>
      )}

      {(aiCalls?.length ?? 0) > 0 && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>AI calls for this statement</h2>
          <p className="sub">Each time the AI was asked about this file: what for, which model, how it went, and the start of its answer. Kept for 30 days.</p>
          <div className="scroll"><table>
            <thead><tr><th>When</th><th>Purpose</th><th>Model</th><th>Result</th><th className="num">Tokens</th><th>Request</th><th>Response / error</th></tr></thead>
            <tbody>{(aiCalls ?? []).map(c => (
              <tr key={c.id}>
                <td><LocalTime ts={c.created_at} /></td>
                <td>{c.purpose}</td>
                <td>{c.provider}/{c.model}<br /><small>{c.tier}</small></td>
                <td><span className={c.status === 'ok' ? 'chip green' : 'chip red'}>{c.status}</span></td>
                <td className="num">{(c.prompt_tokens ?? 0) + (c.completion_tokens ?? 0) || ''}</td>
                <td><small>{c.request_note ?? ''}</small></td>
                <td>{c.response_excerpt ? <details><summary><small>{String(c.response_excerpt).slice(0, 80)}…</small></summary><pre style={{ whiteSpace: 'pre-wrap', maxWidth: 520 }}>{c.response_excerpt}</pre></details> : <small>{c.error ?? ''}</small>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      )}

      {(attempts?.length ?? 0) > 0 && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Processing history</h2>
          <div className="scroll"><table>
            <thead><tr><th>Started</th><th>By</th><th>Type</th><th>Outcome</th><th className="num">Lines</th><th className="num">Review items</th><th>Note</th></tr></thead>
            <tbody>{(attempts ?? []).map(a => (
              <tr key={a.id}>
                <td><LocalTime ts={a.started_at} /></td>
                <td>{a.triggered_by && who[a.triggered_by] ? who[a.triggered_by] : a.trigger_label ?? a.source}<br /><small>{a.source}</small></td>
                <td>{a.kind === 'retry' ? 'Retry of the same file' : 'First attempt'}</td>
                <td><span className={a.status === 'succeeded' ? 'chip green' : a.status === 'processing' ? 'chip blue' : 'chip red'}>{a.status === 'abandoned' ? 'interrupted' : a.status}</span>{file.last_attempt_id === a.id ? <><br /><small>produced the current result</small></> : null}</td>
                <td className="num">{a.rows_published ?? ''}</td>
                <td className="num">{a.exceptions_published ?? ''}</td>
                <td><small>{a.error ?? ''}</small></td>
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      )}
    </main>
  )
}


/** Everything that needs the stored file read and compared with the master data. It streams in after the page frame, so the screen is usable at once. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function PreExtract({ ctx, file, dist, slug, id, cur, stock }: { ctx: Awaited<ReturnType<typeof loadOrg>>; file: any; dist: any; slug: string; id: string; cur: string; stock: boolean }) {
  // Preview and mapping (only before extraction).
  const canExtract = true   // only rendered when the page can extract
  let allRows: string[][] = [], headers: string[] = [], preview: string[][] = [], headerIdx = -1, map: ColumnMap = {}, ssMap: SsMap = {}, readError = ''
  if (canExtract) {
    try {
      const dl = await supabaseAdmin().storage.from('statements').download(file.storage_path)
      if (dl.error || !dl.data) throw new Error('The stored file could not be read.')
      const rows = (await readTable(Buffer.from(await dl.data.arrayBuffer()), file.filename)).map(r => r.map(c => (c instanceof Date ? c.toISOString().slice(0, 10) : String(c ?? ''))))
      allRows = rows
      headerIdx = stock ? detectSsHeader(rows) : detectHeaderRow(rows)
      if (headerIdx < 0) throw new Error('Could not recognise a header row. Check that the file has column titles such as Invoice No, Date, Customer and Amount.')
      headers = rows[headerIdx]
      preview = rows.slice(headerIdx + 1, headerIdx + 9)
      const saved = (dist?.statement_map ?? null) as SavedMap | null
      if (stock) {
        const ss = ((dist?.statement_map as { ss?: { headers: Record<string, string> } } | null)?.ss?.headers ?? {})
        const norm = headers.map(normHeader)
        const savedSs: SsMap = {}
        for (const [fld, h] of Object.entries(ss)) { const i = norm.indexOf(normHeader(h)); if (i >= 0) savedSs[fld as SsField] = i }
        ssMap = { ...autoMapSs(headers), ...savedSs }
      } else map = { ...autoMap(headers), ...mapFromSaved(headers, saved) }
    } catch (e) { readError = (e as Error).message }
  }
  // Match review (stock and sale files, before extraction): what the app understood, how sure it is, and what a person must decide.
  let saved: Record<string, { target: string | null; decision: string }> = {}
  let review: Analysis | null = null, reviewProducts: { id: string; code: string; name: string; pack: string | null }[] = []
  if (canExtract && stock && !readError && allRows.length && !missingSs(ssMap, file.value_basis).length) {
    try {
      const admin = supabaseAdmin()
      const pages = pageAllWaves   // several pages of 1000 rows at once
      const [prods, prices, phs, als0, dcs, { data: rule }, scoped] = await Promise.all([
        pages<{ id: string; code: string; name: string; pack: string | null; aliases: string[] | null }>((a, b) => admin.from('products').select('id,code,name,pack,aliases').eq('org_id', ctx.org.id).order('code').range(a, b)),
        pages<{ product_id: string; valid_from: string; nrv: number; ptr: number }>((a, b) => admin.from('product_prices').select('product_id,valid_from,nrv,ptr').eq('org_id', ctx.org.id).order('id').range(a, b)),
        pages<{ id: string; registered_name: string; trading_name: string | null; tax_id: string | null; active: boolean; address: string | null }>((a, b) => admin.from('pharmacies').select('id,registered_name,trading_name,tax_id,active,address').eq('org_id', ctx.org.id).order('id').range(a, b)),
        pages<{ pharmacy_id: string; normalized: string }>((a, b) => admin.from('pharmacy_aliases').select('pharmacy_id,normalized').eq('org_id', ctx.org.id).order('id').range(a, b)),
        pages<{ distributor_id: string; pharmacy_id: string; distributor_code: string | null }>((a, b) => admin.from('pharmacy_distributors').select('distributor_id,pharmacy_id,distributor_code').eq('org_id', ctx.org.id).eq('distributor_id', file.distributor_id).not('distributor_code', 'is', null).order('pharmacy_id').range(a, b)),
        admin.from('rule_versions').select('match_threshold').eq('org_id', ctx.org.id).eq('status', 'active').maybeSingle(),
        loadScopedAliases(admin, ctx.org.id, file.distributor_id),
      ])
      const als = [...als0, ...scoped]
      reviewProducts = prods.map(p => ({ id: p.id, code: p.code, name: p.name, pack: p.pack }))
      review = analyse({
        rows: allRows, headerIdx, map: ssMap, periodEnd: file.period_end, distributorId: file.distributor_id, threshold: Number(rule?.match_threshold ?? 85),
        products: prods.map(p => ({ id: p.id, code: p.code, name: p.name, pack: p.pack, aliases: p.aliases ?? [] })),
        prices: prices.map(p => ({ product_id: p.product_id, valid_from: p.valid_from, nrv: Number(p.nrv), ptr: Number(p.ptr) })),
        pharmacies: phs, aliases: als, codes: dcs,
      })
    } catch (e) { console.error('statement review could not be built', id, e); review = null }
    const { data: dd } = await ctx.sb.from('statement_match_decisions').select('kind,key,target_id,decision').eq('file_id', id).limit(20000)
    for (const d of dd ?? []) saved[`${d.kind}|${d.key}`] = { target: d.target_id, decision: d.decision }
  }
  const dateOrder = ((dist?.statement_map as SavedMap | null)?.dateOrder ?? 'dmy') as string
  const missing = stock ? [] : missingRequired(map)
  const missingSsF = stock ? missingSs(ssMap, file.value_basis) : []
  return (
    <>
      {canExtract && readError && <div className="flash error" role="alert">{readError}</div>}
      {review && <MatchReview slug={slug} fileId={id} distributor={dist?.name ?? ''} a={review} products={reviewProducts} saved={saved} currency={cur} canSave={can(ctx, 'statements.upload')} />}
      {canExtract && !readError && (
        <form className="card" action={extractStatement.bind(null, slug, id)}>
          <h2>Confirm the columns</h2>
          <p className="sub">We matched the columns below automatically{dist?.statement_map ? ', using what you confirmed last time for this distributor' : ''}. Fix any that are wrong. Nothing is imported until you click Extract.</p>
          <input type="hidden" name="header_row" value={headerIdx} />
          <div className="row">
            {stock
              ? SS_FIELDS.map(fld => (
                <label className="lbl" key={fld}>{SS_LABEL[fld]}{ssRequired(file.value_basis).includes(fld) ? ' *' : ''}
                  <select className="fld" name={`col_${fld}`} defaultValue={ssMap[fld] !== undefined ? String(ssMap[fld]) : ''}>
                    <option value="">{ssRequired(file.value_basis).includes(fld) ? '— choose —' : '— not in this file —'}</option>
                    {headers.map((h, i) => <option key={i} value={i}>{h || `(column ${i + 1})`}</option>)}
                  </select>
                </label>
              ))
              : FIELDS.map(fld => (
              <label className="lbl" key={fld}>{FIELD_LABEL[fld]}{REQUIRED.includes(fld) ? ' *' : ''}
                <select className="fld" name={`col_${fld}`} defaultValue={map[fld] !== undefined ? String(map[fld]) : ''}>
                  <option value="">{REQUIRED.includes(fld) ? '— choose —' : '— not in this file —'}</option>
                  {headers.map((h, i) => <option key={i} value={i}>{h || `(column ${i + 1})`}</option>)}
                </select>
              </label>
            ))}
            <label className="lbl">Date format
              <select className="fld" name="date_order" defaultValue={dateOrder}>
                <option value="dmy">Day / Month / Year (05/08/2026 = 5 Aug)</option>
                <option value="mdy">Month / Day / Year (05/08/2026 = 8 May)</option>
              </select>
            </label>
          </div>
          {stock && (
            <div style={{ marginTop: 14 }}>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" name="skip_unknown" defaultChecked /> <span><b>Leave out products that are not in my product list</b></span></label>
              <p className="sub" style={{ margin: '6px 0 0 26px' }}>
                How it works: every row is matched to your product list by code or name. When this is ticked, a row whose product is not in the list is left out of the import and everything else is imported, so one new product never blocks the whole statement. Nothing is lost: the left-out products are listed on this page after extraction, with their rows and value, so you can add each one under Products (or as an alias of an existing product) and extract again. Left-out rows are not counted in the sales ledger or in any settlement until then. When it is not ticked, nothing is imported until every product is in the list.
              </p>
            </div>
          )}
          {missing.length > 0 && <p className="sub" style={{ marginTop: 12 }}>Still needed: {missing.map(m => FIELD_LABEL[m]).join(', ')}.</p>}
          {missingSsF.length > 0 && <p className="sub" style={{ marginTop: 12 }}>Still needed: {missingSsF.map(m => SS_LABEL[m]).join(', ')}.</p>}
          {stock && <p className="sub" style={{ marginTop: 12 }}>Stock and sale file: {file.value_basis === 'statement' ? 'the value counted is the sale value printed by the distributor. Each product must still be in the product list, so it appears in the product-wise view; PTR and NRV are shown beside it when a price is in force. If a product is missing, nothing is imported and you are told which.' : `each product is valued from the product list (${file.value_basis === 'nrv' ? 'NRV' : 'PTR'} × sale quantity). If a product or price is missing, nothing is imported and you are told which.`}</p>}
          <h2 style={{ marginTop: 20 }}>First rows of the file</h2>
          <div className="scroll"><table>
            <thead><tr>{headers.map((h, i) => <th key={i}>{h || `col ${i + 1}`}</th>)}</tr></thead>
            <tbody>{preview.map((r, i) => <tr key={i}>{headers.map((_, j) => <td key={j}>{r[j] ?? ''}</td>)}</tr>)}</tbody>
          </table></div>
          <div style={{ marginTop: 16 }}><Submit className="btn pri">Extract and match</Submit></div>
        </form>
      )}
    </>
  )
}
