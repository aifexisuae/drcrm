import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { people, nameOf } from '@/lib/members'
import { day, when } from '@/lib/format'
import { proposeRule, approveRule, rejectRule } from './actions'
import { Submit } from '@/components/Submit'
import { settingHelp } from '@/lib/rules-guide'

const BASE: Record<string, string> = {
  gross: 'Gross invoiced business (invoices only; returns and credit notes ignored)',
  net: 'Net business (invoices less returns / credit notes, per the setting below)',
  collections: 'Collected business (only the value actually collected)',
}

export default async function Rules({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/rules`)
  requirePerm(ctx, 'rules.view')
  const manage = can(ctx, 'rules.manage'), approve = can(ctx, 'rules.approve')
  const [{ data: rows }, team] = await Promise.all([
    ctx.sb.from('rule_versions').select('*').eq('org_id', ctx.org.id).order('version', { ascending: false }),
    people(ctx),
  ])
  const active = rows?.find(r => r.status === 'active')
  return (
    <main>
      <h1>Business rules</h1>
      <p className="sub">The organisation-wide rule that decides which part of a distributor’s sales counts as eligible business. Changes are versioned and need a second person’s approval; every settlement records the version it used.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      <div className="card">
        <h2>Active rule {active ? `· version ${active.version}` : ''}</h2>
        {active ? (
          <ul>
            <li><b>Business base:</b> {BASE[active.business_base]}</li>
            <li><b>Credit notes and returns deducted:</b> {active.credit_notes_deducted ? 'Yes' : 'No'}</li>
            <li><b>Statement values include tax:</b> {active.taxes_included ? 'Yes (recorded for reference)' : 'No (recorded for reference)'}</li>
            <li><b>Chemist matching threshold:</b> {Number(active.match_threshold)}%</li>
            <li><small>Active since {day(active.active_from)} · approved by {nameOf(team, active.approved_by)}</small></li>
          </ul>
        ) : <div className="empty">No active rule. Propose one below.</div>}
      </div>


      <div className="card">
        <h2>How to choose each setting</h2>
        <p className="sub">Plain-language help with a worked example for each setting. Figures use one sample month and a 5% commitment.</p>
        {settingHelp().map(h => (
          <details key={h.key} style={{ marginTop: 10 }}>
            <summary><b>{h.title}</b></summary>
            <p style={{ margin: '8px 0' }}>{h.what}</p>
            <ul>{h.choices.map(c => <li key={c.label}><b>{c.label}:</b> {c.when}</li>)}</ul>
            <div style={{ background: 'var(--soft, #f4f6fa)', borderRadius: 8, padding: '8px 12px', margin: '8px 0' }}>
              <small><b>Example</b></small>
              {h.example.map((e, i) => <div key={i}><small>{e}</small></div>)}
            </div>
            {h.caution && <small>⚠ {h.caution}</small>}
          </details>
        ))}
      </div>

      {manage && (
        <form className="card" action={proposeRule.bind(null, slug)}>
          <h2>Propose a new version</h2>
          <div className="row">
            <label className="lbl">Business base
              <select className="fld" name="business_base" defaultValue={active?.business_base ?? 'net'}>
                <option value="net">Net (invoices less returns)</option>
                <option value="gross">Gross (invoices only)</option>
                <option value="collections">Collections (value collected)</option>
              </select>
            </label>
            <label className="lbl">Matching threshold (%)<input className="fld" name="match_threshold" type="number" min={50} max={100} step="0.5" defaultValue={Number(active?.match_threshold ?? 85)} required /></label>
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <label><input type="checkbox" name="credit_notes_deducted" defaultChecked={active?.credit_notes_deducted ?? true} /> Deduct credit notes, returns and cancellations (net base)</label>
            <label><input type="checkbox" name="taxes_included" defaultChecked={active?.taxes_included ?? false} /> Statement values already include tax</label>
            <Submit className="btn pri auto">Propose version</Submit>
          </div>
        </form>
      )}

      <div className="card scroll">
        <h2>Version history</h2>
        <table>
          <thead><tr><th>Version</th><th>Base</th><th>Credit notes</th><th>Threshold</th><th>Status</th><th>Proposed by</th><th>Approved by</th><th /></tr></thead>
          <tbody>
            {rows?.map(r => (
              <tr key={r.id}>
                <td>v{r.version}<br /><small>{when(r.created_at)}</small></td>
                <td>{r.business_base}</td><td>{r.credit_notes_deducted ? 'Deducted' : 'Not deducted'}</td><td>{Number(r.match_threshold)}%</td>
                <td><span className={r.status === 'active' ? 'chip green' : r.status === 'pending' ? 'chip amber' : 'chip'}>{r.status}</span></td>
                <td>{nameOf(team, r.created_by)}</td><td>{nameOf(team, r.approved_by)}</td>
                <td>
                  {r.status === 'pending' && approve && (r.created_by === ctx.user.id
                    ? <small>You proposed this, so someone else must approve.</small>
                    : <form action={approveRule.bind(null, slug)}><input type="hidden" name="id" value={r.id} /><Submit className="btn sm pri">Approve</Submit></form>)}
                  {r.status === 'pending' && manage && (
                    <form action={rejectRule.bind(null, slug)} style={{ marginTop: 6 }}><input type="hidden" name="id" value={r.id} /><Submit className="btn sm">Withdraw</Submit></form>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  )
}

export const maxDuration = 300
