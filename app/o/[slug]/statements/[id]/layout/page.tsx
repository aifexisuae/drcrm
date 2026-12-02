import Link from 'next/link'
import { notFound } from 'next/navigation'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { BUCKET } from '@/lib/statements/pipeline'
import { kindOf } from '@/lib/statements/read'
import { pdfToRuns, pdfToText } from '@/lib/statements/pdf-read'
import { FIELD_LABEL, FIELD_ORDER, draftFromForm, sampleLines, suggestDraft, testDraft, type Draft } from '@/lib/statements/layout-form'
import { money } from '@/lib/format'
import { testLayout, saveLayout } from '../../layout-actions'

export const maxDuration = 120

export default async function LayoutScreen({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug, id } = await params
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/statements/${id}/layout`)
  requirePerm(ctx, 'statements.view')
  const edit = can(ctx, 'statements.upload')
  const { data: file } = await ctx.sb.from('statement_files').select('id,filename,storage_path,distributor_id').eq('id', id).eq('org_id', ctx.org.id).maybeSingle()
  if (!file) notFound()
  const back = <p><Link href={`/o/${slug}/statements/${id}`}>← Back to the statement</Link></p>
  if (kindOf(file.filename) !== 'pdf') return <main><h1>Column mapping</h1>{back}<div className="card empty">This statement is not an unread PDF.</div></main>

  const dl = await supabaseAdmin().storage.from(BUCKET).download(file.storage_path)
  if (dl.error || !dl.data) return <main><h1>Column mapping</h1>{back}<div className="card empty">Could not read the stored file.</div></main>
  const buf = Buffer.from(await dl.data.arrayBuffer())
  let pages: Awaited<ReturnType<typeof pdfToRuns>> = [], text = ''
  try { [pages, text] = await Promise.all([pdfToRuns(buf), pdfToText(buf)]) } catch { /* shown below */ }
  if (!pages.some(p => p.length)) return <main><h1>Column mapping</h1>{back}<div className="card empty">The PDF has no readable text (it may be a scan). Ask the distributor for an Excel or CSV file.</div></main>

  let draft: Draft | null = null, note = ''
  if (sp.d) { try { draft = draftFromForm(flat(JSON.parse(Buffer.from(sp.d, 'base64url').toString('utf8')))) } catch { /* fall back to a suggestion */ } }
  if (!draft) {
    const s = suggestDraft(pages)
    if (s) { draft = s.draft; note = s.proved ? 'We suggested a layout from the column titles and it already adds up to the printed totals. Check it, then save.' : 'We suggested a layout from the column titles, but it does not add up yet. Adjust the column edges below and test again.' }
  }
  const sample = sampleLines(pages, 36)
  const tested = draft ? testDraft(pages, draft, text) : null

  return (
    <main>
      <h1>Teach the column layout</h1>
      {back}
      <p className="sub">For a PDF whose text sits in columns. You choose what each column is; the system reads every line and only accepts the layout if the lines add up to the totals printed on the report. Once saved for this distributor, next month’s PDF in the same layout is read automatically, with no AI. {file.filename}</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {!draft && <div className="card empty">No column titles were recognised on this PDF, so there is nothing to suggest. Use “Read PDF with AI” on the statement, or ask the distributor for an Excel or CSV file.</div>}
      {note && <div className="flash ok">{note}</div>}

      {tested && (tested.ok
        ? <div className="card"><h2>Result: proved</h2>
            <p>{tested.result.rows.length} lines for {tested.result.chemists || 'the'} chemist(s), value {money(tested.result.total, ctx.org.reporting_currency)}. This matches the printed totals{tested.detectOk ? '.' : ', but the “recognise this report” patterns do not match this PDF’s text, so fix them before saving.'}</p>
            <table><thead><tr><th>Invoice</th><th>Date</th><th>Chemist</th><th>Product</th><th>Qty</th><th>Value</th></tr></thead>
              <tbody>{tested.result.rows.slice(0, 8).map((r, i) => <tr key={i}><td>{r.invoice_ref}</td><td>{r.date}</td><td>{r.customer}</td><td>{r.product}</td><td>{r.qty}</td><td>{r.value.toFixed(2)}</td></tr>)}</tbody></table>
            <small>First 8 of {tested.result.rows.length} lines.</small></div>
        : <div className="card"><h2>Result: not proved</h2><p>{tested.reason}</p><p className="sub">Nothing is saved until the lines add up to the printed totals. Compare the cell positions below with the column edges.</p></div>)}

      {draft && edit && (
        <form className="card" id="layout-form">
          <input type="hidden" name="ncols" value={draft.columns.length} />
          <h2>1. Columns</h2>
          <p className="sub">Choose what each printed column is. “From” and “To” are the horizontal positions the column covers (compare with the cell positions below). Leave a column as “Ignore” if you do not need it.</p>
          <table><thead><tr><th>Printed title</th><th>This column is</th><th>From</th><th>To</th></tr></thead><tbody>
            {draft.columns.map((c, i) => (
              <tr key={i}>
                <td><input type="hidden" name={`col_${i}_title`} value={c.title} />{c.title}</td>
                <td><select className="fld" name={`col_${i}_field`} defaultValue={c.field}><option value="">Ignore</option>{FIELD_ORDER.map(k => <option key={k} value={k}>{FIELD_LABEL[k]}</option>)}</select></td>
                <td><input className="fld" type="number" step="any" name={`col_${i}_from`} defaultValue={c.from} style={{ width: 90 }} /></td>
                <td><input className="fld" type="number" step="any" name={`col_${i}_to`} defaultValue={c.to} style={{ width: 90 }} /></td>
              </tr>))}
          </tbody></table>
          <p className="sub">Required: invoice number, invoice date and value before tax.</p>

          <h2>2. Who bought</h2>
          <div className="row">
            <label className="lbl">Chemist is shown
              <select className="fld" name="chemist_mode" defaultValue={draft.chemistMode}><option value="heading">On a heading line above its invoices</option><option value="column">In a Customer column on every line</option></select>
            </label>
            <label className="lbl">Heading pattern (if a heading)<input className="fld" name="chemist_pattern" defaultValue={draft.chemistPattern} /></label>
            <label className="lbl">Heading starts left of<input className="fld" type="number" name="chemist_maxx" defaultValue={draft.chemistMaxX} style={{ width: 90 }} /></label>
          </div>
          <small>A heading pattern needs a group named <code>name</code> (and optionally <code>code</code>), for example <code>{'^(?<code>[A-Z0-9]{3,12}) - (?<name>.+)$'}</code>.</small>

          <h2>3. Proof against the printed totals</h2>
          <div className="row">
            <label className="lbl">Grand total line starts with<input className="fld" name="grand" defaultValue={draft.grand} /></label>
            <label className="lbl">Chemist subtotal line starts with (optional)<input className="fld" name="subtotal" defaultValue={draft.subtotal} /></label>
            <label className="lbl">Value to import
              <select className="fld" name="value_field" defaultValue={draft.valueField}><option value="value">Value before tax</option><option value="amount">Amount incl. tax</option></select>
            </label>
          </div>
          {[0, 1].map(j => { const c = draft!.checks[j] ?? { field: '', from: 0, to: 1, below: false }; return (
            <div className="row" key={j} style={{ marginTop: 8 }}>
              <label className="lbl">Printed total {j + 1} is the
                <select className="fld" name={`chk_${j}_field`} defaultValue={c.field}><option value="">Not used</option><option value="value">Value before tax</option><option value="amount">Amount incl. tax</option></select>
              </label>
              <label className="lbl">From<input className="fld" type="number" step="any" name={`chk_${j}_from`} defaultValue={c.from} style={{ width: 90 }} /></label>
              <label className="lbl">To<input className="fld" type="number" step="any" name={`chk_${j}_to`} defaultValue={c.to} style={{ width: 90 }} /></label>
              <label className="lbl"><span><input type="checkbox" name={`chk_${j}_below`} defaultChecked={c.below} /> number is on the line below</span></label>
            </div>) })}

          <h2>4. Recognise this report next time</h2>
          <label className="lbl">Layout name<input className="fld" name="name" defaultValue={draft.name} /></label>
          <label className="lbl">Every line below must appear in the report’s text (one pattern per line)
            <textarea className="fld" name="detect" rows={3} defaultValue={draft.detect.join('\n')} />
          </label>
          <div className="ag-actions" style={{ gap: 8 }}>
            <button className="btn" type="submit" formAction={testLayout.bind(null, slug, id)}>Test this layout</button>
            <button className="btn pri" type="submit" formAction={saveLayout.bind(null, slug, id)}>Save for this distributor and read the PDF</button>
          </div>
        </form>
      )}

      <div className="card scroll"><h2>Where the text sits (first page)</h2>
        <p className="sub">Each cell is shown as position:text. Use the positions to set the From and To of a column.</p>
        <table><tbody>{sample.map((r, i) => <tr key={i}><td>{r.cells.map((c, k) => <span key={k} style={{ marginRight: 14, whiteSpace: 'nowrap' }}><small>{Math.round(c.x)}:</small> {c.s}</span>)}</td></tr>)}</tbody></table>
      </div>
    </main>
  )
}

/** The saved draft is a plain object; its field names are mapped back to form names so draftFromForm can rebuild it. */
function flat(d: Draft): Record<string, string> {
  const o: Record<string, string> = { name: d.name, ncols: String(d.columns.length), value_field: d.valueField, chemist_mode: d.chemistMode, chemist_pattern: d.chemistPattern, chemist_maxx: String(d.chemistMaxX), subtotal: d.subtotal, grand: d.grand, detect: d.detect.join('\n') }
  d.columns.forEach((c, i) => { o[`col_${i}_title`] = c.title; o[`col_${i}_field`] = c.field; o[`col_${i}_from`] = String(c.from); o[`col_${i}_to`] = String(c.to) })
  d.checks.forEach((c, j) => { o[`chk_${j}_field`] = c.field; o[`chk_${j}_from`] = String(c.from); o[`chk_${j}_to`] = String(c.to); if (c.below) o[`chk_${j}_below`] = 'on' })
  return o
}
