import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { PROVIDERS, MODEL_CHOICES } from '@/lib/ai/catalog'
import { saveSettings, addModel, addChosenModel, setKey, toggleModel, deleteModel, moveModel, testAI } from './actions'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { Submit } from '@/components/Submit'

export const maxDuration = 60

export default async function AI({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/ai`)
  requirePerm(ctx, 'ai.view')
  const manage = can(ctx, 'ai.manage'), use = can(ctx, 'ai.use')
  const [{ data: s }, { data: models }, { data: usage }, { data: keyed }] = await Promise.all([
    ctx.sb.from('ai_settings').select('*').eq('org_id', ctx.org.id).maybeSingle(),
    ctx.sb.from('ai_model_configs').select('id,label,tier,provider,model,priority,enabled').eq('org_id', ctx.org.id).order('priority').order('created_at'),
    ctx.sb.rpc('ai_usage_this_month', { p_org: ctx.org.id }),
    supabaseAdmin().from('ai_model_configs').select('id').eq('org_id', ctx.org.id).not('api_key_encrypted', 'is', null),
  ])
  const hasKey = new Set((keyed ?? []).map(k => k.id as string))
  const list = models ?? []
  const freeOn = list.filter(m => m.tier === 'free' && m.enabled).length
  const u = (t: string) => ((usage ?? []) as { tier: string; tokens: number; cost_usd: number }[]).find(x => x.tier === t)
  return (
    <main>
      <h1>AI models</h1>
      <p className="sub">The first model is tried first. If it is busy or out of quota, the next one takes over. Nothing the AI reads is saved without your review.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {list.length > 0 && freeOn < 2 && !list.some(m => m.tier === 'paid' && m.enabled) && (
        <div className="flash error" role="status">No backup: only one model is active. If it runs out of quota, imports stop. Add a second model below.</div>
      )}

      <div className="kpis">
        <div className="kpi"><span>Active models</span><b>{list.filter(m => m.enabled).length}</b></div>
        <div className="kpi"><span>Free tokens this month</span><b>{Number(u('free')?.tokens ?? 0).toLocaleString()}</b></div>
        <div className="kpi"><span>Paid spend this month</span><b>${Number(u('paid')?.cost_usd ?? 0).toFixed(2)}</b></div>
      </div>

      <div className="card listcard">
        <div className="toolbar"><b>Order of use</b><span className="sub" style={{ margin: 0 }}>Top to bottom. If one is busy or out of quota, the next takes over.</span></div>
        {list.length === 0 && <div className="empty">No models yet. Add one below. Without an organisation key, the platform key for the provider is used if configured.</div>}
        <table>
          <tbody>
            {list.map((m, i) => (
              <tr key={m.id} style={{ opacity: m.enabled ? 1 : 0.55 }}>
                <td style={{ width: 56 }}><span className={`av av-md tone-${i % 6}`}>{i + 1}</span></td>
                <td>
                  <div className="ent-n">{m.label}</div>
                  <div className="ent-s">
                    <span className={`chip ${m.tier === 'free' ? 'green' : 'blue'}`}>{m.tier === 'free' ? 'Free' : 'Paid'}</span>
                    <span className={`chip ${m.enabled ? (i === 0 ? 'green' : '') : 'red'}`}>{!m.enabled ? 'Off' : i === 0 ? 'Primary' : 'Backup'}</span>
                    <span>{m.provider} · {hasKey.has(m.id) ? 'your key' : 'platform key'}</span>
                  </div>
                </td>
                <td className="act">
                  {manage ? (
                    <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                      <form action={moveModel.bind(null, slug, m.id, 'up')}><Submit className="btn sm" aria-label={`Move ${m.label} up`}>↑</Submit></form>
                      <form action={moveModel.bind(null, slug, m.id, 'down')}><Submit className="btn sm" aria-label={`Move ${m.label} down`}>↓</Submit></form>
                      <details className="edit">
                        <summary className="btn sm">More</summary>
                        <div className="pane">
                          <form action={toggleModel.bind(null, slug, m.id, !m.enabled)}><Submit className="btn sm">{m.enabled ? 'Turn off' : 'Turn on'}</Submit></form>
                          <form className="stack" action={setKey.bind(null, slug, m.id)}>
                            <input className="fld" type="password" name="key" placeholder="Paste a new key" autoComplete="off" aria-label={`API key for ${m.label}`} /><Submit className="btn sm">Save key</Submit>
                          </form>
                          <form action={deleteModel.bind(null, slug, m.id)}><Submit className="btn sm danger">Remove</Submit></form>
                        </div>
                      </details>
                    </div>
                  ) : <span>{m.enabled ? 'on' : 'off'}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {manage && (
        <details className="card" open={list.length === 0}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Add a model</summary>
          <form className="stack" action={addChosenModel.bind(null, slug)} style={{ marginTop: 12 }}>
            <div className="row">
              <label className="lbl">Model
                <select className="fld" name="choice" defaultValue="" required>
                  <option value="" disabled>Choose a model…</option>
                  <optgroup label="Free">{MODEL_CHOICES.filter(c => c.tier === 'free').map(c => <option key={c.id} value={c.id}>{c.label} ({c.provider})</option>)}</optgroup>
                  <optgroup label="Paid">{MODEL_CHOICES.filter(c => c.tier === 'paid').map(c => <option key={c.id} value={c.id}>{c.label} ({c.provider})</option>)}</optgroup>
                </select></label>
              <label className="lbl">API key<input className="fld" type="password" name="key" autoComplete="off" placeholder="Paste key (blank = reuse this provider’s key)" /></label>
              <Submit className="btn pri">Add</Submit>
            </div>
            <p className="sub" style={{ margin: 0 }}>Get a key: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google Gemini</a>, <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer">OpenRouter</a> or <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">Anthropic</a>. One key works for every model of the same provider. Paid models are used only after the free ones, up to the paid cap.</p>
          </form>
          <details style={{ marginTop: 12 }}>
            <summary style={{ cursor: 'pointer' }}>Other model not in the list</summary>
            <form className="stack" action={addModel.bind(null, slug)} style={{ marginTop: 12 }}>
              <input type="hidden" name="priority" value="900" />
              <div className="row">
                <label className="lbl">Name<input className="fld" name="label" required /></label>
                <label className="lbl">Tier<select className="fld" name="tier"><option value="free">free</option><option value="paid">paid</option></select></label>
                <label className="lbl">Provider<select className="fld" name="provider">{PROVIDERS.map(p => <option key={p.id} value={p.id}>{p.id}</option>)}</select></label>
                <label className="lbl">Model ID<input className="fld" name="model" required /></label>
                <label className="lbl">API key<input className="fld" type="password" name="key" autoComplete="off" /></label>
              </div>
              <div className="row">
                <label className="lbl">Input USD / 1M tokens<input className="fld" type="number" step="0.0001" min={0} name="inp" /></label>
                <label className="lbl">Output USD / 1M tokens<input className="fld" type="number" step="0.0001" min={0} name="out" /></label>
                <Submit className="btn pri">Add model</Submit>
              </div>
            </form>
          </details>
        </details>
      )}

      <details className="card">
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Limits</summary>
        <p className="sub" style={{ margin: '8px 0 12px' }}>Paid tokens used this month: {Number(u('paid')?.tokens ?? 0).toLocaleString()}</p>
        <form className="stack" action={saveSettings.bind(null, slug)}>
          <div className="row">
            <label className="lbl">Order of use<select className="fld" name="strategy" defaultValue={s?.strategy ?? 'free_first'} disabled={!manage}>
              <option value="free_first">Free first, then paid</option><option value="free_only">Free only</option><option value="paid_only">Paid only</option></select></label>
            <label className="lbl">Free tokens / month<input className="fld" type="number" min={0} name="free" defaultValue={s?.free_monthly_token_budget ?? ''} placeholder="no limit" disabled={!manage} /></label>
            <label className="lbl">Paid cap (USD / month)<input className="fld" type="number" min={0} step="0.01" name="paid" defaultValue={s?.paid_monthly_budget_usd ?? 50} disabled={!manage} /></label>
          </div>
          <label className="perm"><input type="checkbox" name="redact" defaultChecked={s?.redact_pii ?? true} disabled={!manage} /><span>Hide emails, phone numbers and IDs before sending</span></label>
          <label className="perm"><input type="checkbox" name="docs" defaultChecked={s?.allow_document_transfer ?? true} disabled={!manage} /><span>Allow sending statements and other documents to AI models. Turn off to keep all document text inside the platform: PDFs are then not read by AI. Chemist names, product names, numbers and addresses are sent when this is on; emails, bank accounts, phone numbers and tax ids are hidden.</span></label>
          {manage && <div><Submit className="btn pri">Save</Submit></div>}
        </form>
      </details>

      {use && (
        <details className="card">
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Test the models</summary>
          <form className="stack" action={testAI.bind(null, slug)} style={{ marginTop: 12 }}>
            <textarea className="fld" name="prompt" rows={2} maxLength={2000} defaultValue="Reply with the word OK." required />
            <div><Submit className="btn">Run test</Submit></div>
          </form>
        </details>
      )}
    </main>
  )
}
