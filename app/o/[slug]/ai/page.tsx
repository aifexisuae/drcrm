import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { PROVIDERS, MODEL_CHOICES } from '@/lib/ai/catalog'
import { readsPdfPages } from '@/lib/ai/providers'
import { saveSettings, addModel, addChosenModel, setKey, toggleModel, deleteModel, moveModel, testAI, testModel } from './actions'
import { fmtMs } from '@/lib/ai/modeltest'
import { CloseDetails } from '@/components/CloseDetails'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { Submit } from '@/components/Submit'

export const maxDuration = 60

export default async function AI({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const f = flash(sp)
  const tested = sp.t && (sp.r === 'ok' || sp.r === 'fail') ? { id: sp.t, ok: sp.r === 'ok', ms: Number(sp.ms) || 0, w: String(sp.w ?? ''), at: Number(sp.at) || 0 } : null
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
  const freeUsed = Number(u('free')?.tokens ?? 0), freeCap = s?.free_monthly_token_budget != null ? Number(s.free_monthly_token_budget) : null
  const paidUsed = Number(u('paid')?.cost_usd ?? 0), paidCap = Number(s?.paid_monthly_budget_usd ?? 50)
  const pct = (a: number, b: number | null) => (b && b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0)
  const pageReaders = list.filter(m => m.enabled && readsPdfPages(m.provider)).length
  return (
    <main>
      <h1>AI models</h1>
      <p className="sub">The first model is tried first. If it is busy or out of quota, the next one takes over. Nothing the AI reads is saved without your review.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {list.length > 0 && freeOn < 2 && !list.some(m => m.tier === 'paid' && m.enabled) && (
        <div className="flash error" role="status">No backup: only one model is active. If it runs out of quota, imports stop. Add a second model below.</div>
      )}

      <div className="aim">
        <div className="aim-main">
          <section className="card aim-list">
            <div className="aim-head"><div><b>Order of use</b><div className="sub" style={{ margin: 0 }}>Top to bottom. If one is busy or out of quota, the next takes over. Use the arrows to reorder.</div></div>
              {manage && (
                <details className="edit" open={list.length === 0}>
                  <summary className="btn pri aim-plus"><span>+</span> Add model</summary>
                  <div className="pane wide" style={{ maxWidth: 620 }}>
                    <div className="panehead"><h2>Add a model</h2><CloseDetails /></div>
                    <p className="sub" style={{ margin: 0 }}>Pick a model and paste its API key. It is added at the bottom of the order; use the arrows to move it up. Then press Test on its line to check the key works.</p>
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
                  </div>
                </details>
              )}
            </div>
            {list.length === 0 && <div className="empty">No models yet. Add one below. Without an organisation key, the platform key for the provider is used if configured.</div>}
            {list.map((m, i) => (
              <div key={m.id} className="aim-row" style={{ opacity: m.enabled ? 1 : 0.55 }}>
                <span className={`aim-n${i === 0 && m.enabled ? ' first' : ''}`}>{i + 1}</span>
                <div className="aim-body">
                  <div className="ent-n">{m.label}</div>
                  <div className="ent-s">
                    <span className={`chip ${m.tier === 'free' ? 'green' : 'blue'}`}>{m.tier === 'free' ? 'Free' : 'Paid'}</span>
                    <span className={`chip ${readsPdfPages(m.provider) ? 'green' : ''}`}>{readsPdfPages(m.provider) ? 'Reads PDF pages' : 'Text only'}</span>
                    <span>{!m.enabled ? 'Off' : i === 0 ? 'Primary' : 'Backup'} · {m.provider} · {hasKey.has(m.id) ? 'your key' : 'platform key'}</span>
                  </div>
                  {tested && tested.id === m.id
                    ? <div className={`aim-test ${tested.ok ? 'ok' : 'bad'}`}>{tested.ok ? `✓ Test passed · replied “${tested.w || 'OK'}” in ${fmtMs(tested.ms)}` : `✗ Test failed · ${tested.w}`}</div>
                    : <div className="aim-test none">Press Test to check this model</div>}
                </div>
                {use && <form action={testModel.bind(null, slug, m.id)}><Submit className="btn sm" aria-label={`Test ${m.label}`}>{tested && tested.id === m.id ? 'Test again' : 'Test'}</Submit></form>}
                {manage ? (
                  <div className="aim-act">
                    <form action={toggleModel.bind(null, slug, m.id, !m.enabled)}><Submit className={`aim-sw${m.enabled ? ' on' : ''}`} aria-label={m.enabled ? `Turn ${m.label} off` : `Turn ${m.label} on`} title={m.enabled ? 'On: click to turn off' : 'Off: click to turn on'}><i /></Submit></form>
                    <form action={moveModel.bind(null, slug, m.id, 'up')}><Submit className="btn sm" aria-label={`Move ${m.label} up`}>↑</Submit></form>
                    <form action={moveModel.bind(null, slug, m.id, 'down')}><Submit className="btn sm" aria-label={`Move ${m.label} down`}>↓</Submit></form>
                    <details className="edit">
                      <summary className="btn sm">More</summary>
                      <div className="pane">
                        <form className="stack" action={setKey.bind(null, slug, m.id)}>
                          <input className="fld" type="password" name="key" placeholder="Paste a new key" autoComplete="off" aria-label={`API key for ${m.label}`} /><Submit className="btn sm">Save key</Submit>
                        </form>
                        <form action={deleteModel.bind(null, slug, m.id)}><Submit className="btn sm danger">Remove</Submit></form>
                      </div>
                    </details>
                  </div>
                ) : <span className="chip">{m.enabled ? 'On' : 'Off'}</span>}
              </div>
            ))}
          </section>
        </div>

        <aside className="aim-rail">
          <section className="card">
            <h3>This month</h3>
            <div className="aim-meter"><div><b>Free tokens</b><span>{freeUsed.toLocaleString()}{freeCap ? ` of ${freeCap.toLocaleString()}` : ' · no limit set'}</span></div><div className="bar"><i style={{ width: `${freeCap ? pct(freeUsed, freeCap) : Math.min(100, freeUsed ? 12 : 0)}%`, background: '#22c55e' }} /></div></div>
            <div className="aim-meter"><div><b>Paid spend</b><span>${paidUsed.toFixed(2)} of ${paidCap.toFixed(2)}</span></div><div className="bar"><i style={{ width: `${pct(paidUsed, paidCap)}%`, background: '#f59e0b' }} /></div></div>
            <p className="sub" style={{ margin: '4px 0 0' }}>{list.filter(m => m.enabled).length} active model{list.filter(m => m.enabled).length === 1 ? '' : 's'} · {pageReaders} can read PDF pages{pageReaders === 0 ? ' (statements are read from text only)' : ''}</p>
          </section>

          <section className="card">
            <h3>Safeguards and limits</h3>
            <form className="stack" action={saveSettings.bind(null, slug)}>
              <label className="lbl">Order of use<select className="fld" name="strategy" defaultValue={s?.strategy ?? 'free_first'} disabled={!manage}>
                <option value="free_first">Free first, then paid</option><option value="free_only">Free only</option><option value="paid_only">Paid only</option></select></label>
              <label className="lbl">Free tokens / month<input className="fld" type="number" min={0} name="free" defaultValue={s?.free_monthly_token_budget ?? ''} placeholder="no limit" disabled={!manage} /></label>
              <label className="lbl">Paid cap (USD / month)<input className="fld" type="number" min={0} step="0.01" name="paid" defaultValue={s?.paid_monthly_budget_usd ?? 50} disabled={!manage} /></label>
              <label className="perm"><input type="checkbox" name="redact" defaultChecked={s?.redact_pii ?? true} disabled={!manage} /><span>Hide emails, phone numbers and IDs before sending</span></label>
              <label className="perm"><input type="checkbox" name="docs" defaultChecked={s?.allow_document_transfer ?? true} disabled={!manage} /><span>Allow sending statements and other documents to AI models. Turn off to keep them inside the app (statements then cannot be read by AI).</span></label>
              {manage && <div><Submit className="btn pri">Save</Submit></div>}
            </form>
            <p className="sub" style={{ margin: '10px 0 0' }}>Statement pages are always tried with a paid model first, whatever the order above.</p>
          </section>
        </aside>
      </div>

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
