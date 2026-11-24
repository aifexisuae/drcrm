import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { PROVIDERS, QUICK_FREE } from '@/lib/ai/catalog'
import { saveSettings, addModel, quickAddModels, setKey, toggleModel, deleteModel, testAI } from './actions'
import { Submit } from '@/components/Submit'

export default async function AI({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/ai`)
  requirePerm(ctx, 'ai.view')
  const manage = can(ctx, 'ai.manage'), use = can(ctx, 'ai.use')
  const [{ data: s }, { data: models }, { data: usage }] = await Promise.all([
    ctx.sb.from('ai_settings').select('*').eq('org_id', ctx.org.id).maybeSingle(),
    ctx.sb.from('ai_model_configs').select('id,label,tier,provider,model,priority,enabled').eq('org_id', ctx.org.id).order('priority'),
    ctx.sb.rpc('ai_usage_this_month', { p_org: ctx.org.id }),
  ])
  const u = (t: string) => ((usage ?? []) as { tier: string; tokens: number; cost_usd: number }[]).find(x => x.tier === t)
  return (
    <main>
      <h1>AI models</h1>
      <p className="sub">Models are tried in priority order. With “free first”, paid models are used only when free ones are rate limited, out of quota or over your monthly free budget.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="kpis">
        <div className="kpi"><span>Free tokens this month</span><b>{Number(u('free')?.tokens ?? 0).toLocaleString()}</b></div>
        <div className="kpi"><span>Paid tokens this month</span><b>{Number(u('paid')?.tokens ?? 0).toLocaleString()}</b></div>
        <div className="kpi"><span>Paid spend (est. USD)</span><b>{Number(u('paid')?.cost_usd ?? 0).toFixed(2)}</b></div>
      </div>

      <form className="card row" action={saveSettings.bind(null, slug)}>
        <label className="lbl">Strategy<select className="fld" name="strategy" defaultValue={s?.strategy ?? 'free_first'} disabled={!manage}>
          <option value="free_first">Free first, then paid</option><option value="free_only">Free only</option><option value="paid_only">Paid only</option></select></label>
        <label className="lbl">Free token budget / month<input className="fld" type="number" min={0} name="free" defaultValue={s?.free_monthly_token_budget ?? ''} placeholder="no limit" disabled={!manage} /></label>
        <label className="lbl">Paid cap (USD / month)<input className="fld" type="number" min={0} step="0.01" name="paid" defaultValue={s?.paid_monthly_budget_usd ?? 50} disabled={!manage} /></label>
        <label className="perm"><input type="checkbox" name="redact" defaultChecked={s?.redact_pii ?? true} disabled={!manage} /><span>Redact emails, phone numbers and IDs before sending</span></label>
        {manage && <Submit className="btn pri">Save</Submit>}
      </form>

      <div className="card scroll"><h2>Model chain</h2><table>
        <thead><tr><th>#</th><th>Label</th><th>Tier</th><th>Provider / model</th><th>Status</th>{manage && <th>API key</th>}</tr></thead>
        <tbody>
          {models?.length === 0 && <tr><td colSpan={6} className="empty">No models yet. Add one below. Without an organisation key, the platform key for the provider is used if configured.</td></tr>}
          {models?.map(m => (
            <tr key={m.id}>
              <td>{m.priority}</td><td>{m.label}</td><td><span className={`chip ${m.tier}`}>{m.tier}</span></td><td className="mono">{m.provider} / {m.model}</td>
              <td>{manage ? (<div className="row">
                <form action={toggleModel.bind(null, slug, m.id, !m.enabled)}><Submit className="btn sm">{m.enabled ? 'Disable' : 'Enable'}</Submit></form>
                <form action={deleteModel.bind(null, slug, m.id)}><Submit className="btn sm danger">Remove</Submit></form></div>) : (m.enabled ? 'enabled' : 'disabled')}</td>
              {manage && <td><form className="row" action={setKey.bind(null, slug, m.id)}><input className="fld" type="password" name="key" placeholder="set / rotate key" autoComplete="off" aria-label={`API key for ${m.label}`} /><Submit className="btn sm">Save</Submit></form></td>}
            </tr>
          ))}
        </tbody>
      </table></div>

      {manage && (
        <>
        <form className="card stack" action={quickAddModels.bind(null, slug)}>
          <h2>Add free models</h2>
          <p className="sub" style={{ margin: 0 }}>Three steps. The models are tried top to bottom, and the next one is used when one is busy or out of free quota.</p>
          <div><b>1. Get a free key</b>
            <div className="sub" style={{ margin: '4px 0 0' }}>OpenRouter (covers the three Nemotron models): <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer">openrouter.ai/keys</a>. Google Gemini: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a>. You only need one of them to start.</div></div>
          <div><b>2. Paste the key</b>
            <div style={{ display: 'grid', gap: 10, marginTop: 8, maxWidth: 560 }}>
              <label className="lbl">OpenRouter key<input className="fld" type="password" name="key_openrouter" autoComplete="off" placeholder="sk-or-…" /></label>
              <label className="lbl">Google Gemini key<input className="fld" type="password" name="key_google" autoComplete="off" placeholder="AIza…" /></label>
            </div></div>
          <div><b>3. Choose models</b>
            <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
              {QUICK_FREE.map(q => (
                <label key={q.id} style={{ display: 'grid', gridTemplateColumns: '20px 1fr', gap: 10, alignItems: 'start' }}>
                  <input type="checkbox" name="m" value={q.id} defaultChecked={q.provider === 'openrouter'} style={{ marginTop: 3 }} />
                  <span><b>{q.label}</b> <span className="sub" style={{ margin: 0 }}>({q.provider}) {q.note}</span></span>
                </label>
              ))}
            </div></div>
          <div><Submit className="btn pri">Add selected models</Submit></div>
        </form>

        <details className="card">
          <summary style={{ cursor: 'pointer', fontWeight: 500 }}>Advanced: add any model manually</summary>
        <form className="stack" action={addModel.bind(null, slug)} style={{ marginTop: 12 }}>
          <h2>Add a model</h2>
          <div className="row">
            <label className="lbl">Label<input className="fld" name="label" required /></label>
            <label className="lbl">Tier<select className="fld" name="tier"><option value="free">free</option><option value="paid">paid</option></select></label>
            <label className="lbl">Provider<select className="fld" name="provider">{PROVIDERS.map(p => <option key={p.id} value={p.id}>{p.id}</option>)}</select></label>
            <label className="lbl">Model ID<input className="fld" name="model" required /></label>
            <label className="lbl">Priority<input className="fld" type="number" name="priority" defaultValue={100} min={1} max={1000} /></label>
          </div>
          <div className="row">
            <label className="lbl">Input USD / 1M tokens<input className="fld" type="number" step="0.0001" min={0} name="inp" /></label>
            <label className="lbl">Output USD / 1M tokens<input className="fld" type="number" step="0.0001" min={0} name="out" /></label>
            <label className="lbl">API key (optional)<input className="fld" type="password" name="key" autoComplete="off" /></label>
            <Submit className="btn pri">Add model</Submit>
          </div>
        </form>
        </details>
        </>
      )}

      {use && (
        <form className="card stack" action={testAI.bind(null, slug)}>
          <h2>Test the chain</h2>
          <textarea className="fld" name="prompt" rows={3} maxLength={2000} placeholder="Ask something short, e.g. Summarise what a settlement is in one sentence." required />
          <Submit className="btn">Run test</Submit>
        </form>
      )}
    </main>
  )
}
