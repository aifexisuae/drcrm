import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { PROVIDERS } from '@/lib/ai/catalog'
import { saveSettings, addModel, quickAddModels, setKey, toggleModel, deleteModel, moveModel, testAI } from './actions'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { Submit } from '@/components/Submit'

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
  const slot = { display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' as const }
  return (
    <main>
      <h1>AI models</h1>
      <p className="sub">The first model is tried first. If it is busy or out of quota, the next one takes over. Nothing the AI reads is saved without your review.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {list.length > 0 && freeOn < 2 && !list.some(m => m.tier === 'paid' && m.enabled) && (
        <div className="flash error" role="status">No backup: only one model is active. If it runs out of quota, imports stop. Add a second model below.</div>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <div style={{ flex: '999 1 620px', minWidth: 0, display: 'grid', gap: 12 }}>
          <h2 style={{ margin: 0 }}>Tried in this order</h2>
          {list.length === 0 && <div className="card empty">No models yet. Connect one below. Without an organisation key, the platform key for the provider is used if configured.</div>}
          {list.map((m, i) => (
            <div key={m.id} className="card" style={{ ...slot, opacity: m.enabled ? 1 : 0.6 }}>
              <b style={{ fontSize: 22, width: 28 }}>{i + 1}</b>
              <div style={{ flex: 1, minWidth: 200 }}>
                <b>{m.label}</b> <span className={`chip ${m.tier}`}>{m.tier}</span>{!m.enabled && <span className="chip"> off</span>}
                <div className="sub" style={{ margin: 0 }}>{m.provider} / {m.model} · {hasKey.has(m.id) ? 'organisation key set' : 'platform key'}</div>
              </div>
              {manage ? (
                <div className="row">
                  <form action={toggleModel.bind(null, slug, m.id, !m.enabled)}><Submit className="btn sm">{m.enabled ? 'Turn off' : 'Turn on'}</Submit></form>
                  <form action={moveModel.bind(null, slug, m.id, 'up')}><Submit className="btn sm" aria-label={`Move ${m.label} up`}>↑</Submit></form>
                  <form action={moveModel.bind(null, slug, m.id, 'down')}><Submit className="btn sm" aria-label={`Move ${m.label} down`}>↓</Submit></form>
                  <form action={deleteModel.bind(null, slug, m.id)}><Submit className="btn sm danger">Remove</Submit></form>
                </div>
              ) : <span>{m.enabled ? 'on' : 'off'}</span>}
              {manage && (
                <details style={{ flexBasis: '100%' }}>
                  <summary style={{ cursor: 'pointer' }}>Change key</summary>
                  <form className="row" style={{ marginTop: 8 }} action={setKey.bind(null, slug, m.id)}>
                    <input className="fld" type="password" name="key" placeholder="paste new key" autoComplete="off" aria-label={`API key for ${m.label}`} /><Submit className="btn sm">Save key</Submit>
                  </form>
                </details>
              )}
            </div>
          ))}

          {manage && (
            <>
            <form className="card" action={quickAddModels.bind(null, slug)} style={slot}>
              <b style={{ fontSize: 22, width: 28 }}>{list.length + 1}</b>
              <div style={{ flex: 1, minWidth: 200 }}><b>Add a free backup</b><div className="sub" style={{ margin: 0 }}>Get a key: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google Gemini</a> or <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer">OpenRouter</a>. Added to the end of the list.</div></div>
              <select className="fld" name="provider" defaultValue="openrouter" aria-label="Service"><option value="openrouter">OpenRouter (free Nemotron)</option><option value="google">Google Gemini</option></select>
              <input className="fld" type="password" name="key" autoComplete="off" required placeholder="API key" aria-label="API key" />
              <Submit className="btn pri">Add</Submit>
            </form>
            <details className="card">
              <summary style={{ cursor: 'pointer', fontWeight: 500 }}>Add a paid safety net (optional)</summary>
              <form className="stack" action={addModel.bind(null, slug)} style={{ marginTop: 12 }}>
                <input type="hidden" name="tier" value="paid" /><input type="hidden" name="priority" value="900" />
                <div className="row">
                  <label className="lbl">Name<input className="fld" name="label" required placeholder="Claude Sonnet" /></label>
                  <label className="lbl">Provider<select className="fld" name="provider">{PROVIDERS.map(p => <option key={p.id} value={p.id}>{p.id}</option>)}</select></label>
                  <label className="lbl">Model ID<input className="fld" name="model" required /></label>
                  <label className="lbl">API key<input className="fld" type="password" name="key" autoComplete="off" /></label>
                </div>
                <div className="row">
                  <label className="lbl">Input USD / 1M tokens<input className="fld" type="number" step="0.0001" min={0} name="inp" /></label>
                  <label className="lbl">Output USD / 1M tokens<input className="fld" type="number" step="0.0001" min={0} name="out" /></label>
                  <Submit className="btn pri">Add paid model</Submit>
                </div>
                <p className="sub" style={{ margin: 0 }}>Used only when free models fail, and only up to the paid cap on the right. Then move it where you want with the arrows.</p>
              </form>
            </details>
            </>
          )}

          {use && (
            <form className="card stack" action={testAI.bind(null, slug)}>
              <h2>Test the chain</h2>
              <textarea className="fld" name="prompt" rows={2} maxLength={2000} defaultValue="Reply with the word OK." required />
              <Submit className="btn">Run test</Submit>
            </form>
          )}
        </div>

        <form className="card stack" action={saveSettings.bind(null, slug)} style={{ flex: '1 1 300px', minWidth: 260 }}>
          <h2>Limits</h2>
          <label className="lbl">Order of use<select className="fld" name="strategy" defaultValue={s?.strategy ?? 'free_first'} disabled={!manage}>
            <option value="free_first">Free first, then paid</option><option value="free_only">Free only</option><option value="paid_only">Paid only</option></select></label>
          <label className="lbl">Free tokens / month<input className="fld" type="number" min={0} name="free" defaultValue={s?.free_monthly_token_budget ?? ''} placeholder="no limit" disabled={!manage} /></label>
          <label className="lbl">Paid cap (USD / month)<input className="fld" type="number" min={0} step="0.01" name="paid" defaultValue={s?.paid_monthly_budget_usd ?? 50} disabled={!manage} /></label>
          <label className="perm"><input type="checkbox" name="redact" defaultChecked={s?.redact_pii ?? true} disabled={!manage} /><span>Hide emails, phone numbers and IDs before sending</span></label>
          {manage && <Submit className="btn pri">Save</Submit>}
          <hr />
          <div className="sub" style={{ margin: 0 }}>This month: {Number(u('free')?.tokens ?? 0).toLocaleString()} free tokens · {Number(u('paid')?.tokens ?? 0).toLocaleString()} paid tokens · ${Number(u('paid')?.cost_usd ?? 0).toFixed(2)} paid spend</div>
        </form>
      </div>
    </main>
  )
}
