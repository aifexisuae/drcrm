'use server'
import { z } from 'zod'
import { QUICK_FREE, MODEL_CHOICES } from '@/lib/ai/catalog'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { encryptSecret } from '@/lib/crypto'
import { runAI } from '@/lib/ai/router'
import { redirect } from 'next/navigation'
import { decryptSecret } from '@/lib/crypto'
import { PROVIDERS, type Provider } from '@/lib/ai/catalog'
import { callProvider } from '@/lib/ai/providers'
import { runModelTest } from '@/lib/ai/modeltest'

const num = z.preprocess(v => (v === '' || v == null ? null : Number(v)), z.number().min(0).nullable())

export async function saveSettings(slug: string, formData: FormData) {
  const path = `/o/${slug}/ai`
  const { sb, org, user } = await loadOrg(slug, path)
  const p = z.object({ strategy: z.enum(['free_first', 'paid_only', 'free_only']), free: num, paid: z.preprocess(Number, z.number().min(0).max(1_000_000)) })
    .safeParse({ strategy: formData.get('strategy'), free: formData.get('free'), paid: formData.get('paid') })
  if (!p.success) back(path, 'error', 'Check the numbers you entered.')
  const { error } = await sb.from('ai_settings').upsert({
    org_id: org.id, strategy: p.data.strategy, free_monthly_token_budget: p.data.free, paid_monthly_budget_usd: p.data.paid,
    redact_pii: formData.get('redact') === 'on', allow_document_transfer: formData.get('docs') === 'on', updated_by: user.id, updated_at: new Date().toISOString(),
  })
  if (error) back(path, 'error', error.message)
  await sb.rpc('log_event', { p_org: org.id, p_action: 'ai.settings_changed', p_entity: 'ai_settings', p_entity_id: org.id, p_details: { strategy: p.data.strategy } })
  back(path, 'ok', 'AI settings saved.')
}

export async function addModel(slug: string, formData: FormData) {
  const path = `/o/${slug}/ai`
  const { sb, org } = await loadOrg(slug, path)
  const p = z.object({
    label: z.string().trim().min(1).max(80), tier: z.enum(['free', 'paid']), provider: z.enum(['openrouter', 'anthropic', 'openai', 'google']),
    model: z.string().trim().min(1).max(200), priority: z.preprocess(Number, z.number().int().min(1).max(1000)),
    inp: num, out: num, key: z.string().max(500).optional(),
  }).safeParse({ ...Object.fromEntries(formData), inp: formData.get('inp'), out: formData.get('out') })
  if (!p.success) back(path, 'error', 'Check the model details.')
  try { await assertPerm(sb, org.id, 'ai.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data, error } = await sb.from('ai_model_configs').insert({
    org_id: org.id, label: p.data.label, tier: p.data.tier, provider: p.data.provider, model: p.data.model, priority: p.data.priority,
    input_cost_per_mtok: p.data.inp, output_cost_per_mtok: p.data.out,
  }).select('id').single()
  if (error) back(path, 'error', error.message)
  if (p.data.key?.trim()) await supabaseAdmin().from('ai_model_configs').update({ api_key_encrypted: encryptSecret(p.data.key.trim()) }).eq('id', data.id).eq('org_id', org.id)
  await sb.rpc('log_event', { p_org: org.id, p_action: 'ai.model_added', p_entity: 'ai_model_config', p_entity_id: data.id, p_details: { label: p.data.label, key_set: !!p.data.key?.trim() } })
  back(path, 'ok', 'Model added.')
}

/** Adds the chosen free models in one go. One key per provider, shared by every model of that provider. */
export async function quickAddModels(slug: string, formData: FormData) {
  const path = `/o/${slug}/ai`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'ai.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const provider = String(formData.get('provider') ?? '')
  const picked = QUICK_FREE.filter(q => q.provider === provider)
  if (!picked.length) back(path, 'error', 'Choose a service.')
  const pasted = String(formData.get('key') ?? '').trim()
  if (pasted.length < 8) back(path, 'error', 'Paste the key you copied.')
  const { data: have } = await sb.from('ai_model_configs').select('provider,model,priority').eq('org_id', org.id)
  const exists = new Set((have ?? []).map(h => `${h.provider}/${h.model}`))
  let next = Math.max(90, ...(have ?? []).map(h => Number(h.priority))) + 10
  let added = 0
  for (const q of picked) {
    if (exists.has(`${q.provider}/${q.model}`)) continue
    const key = pasted
    if (key && (key.length < 8 || key.length > 500)) back(path, 'error', `The ${q.provider} key looks wrong.`)
    const { data, error } = await sb.from('ai_model_configs').insert({
      org_id: org.id, label: q.label, tier: 'free', provider: q.provider, model: q.model, priority: next, input_cost_per_mtok: 0, output_cost_per_mtok: 0,
    }).select('id').single()
    if (error) back(path, 'error', error.message)
    next += 10; added++
    if (key) await supabaseAdmin().from('ai_model_configs').update({ api_key_encrypted: encryptSecret(key) }).eq('id', data.id).eq('org_id', org.id)
    await sb.rpc('log_event', { p_org: org.id, p_action: 'ai.model_added', p_entity: 'ai_model_config', p_entity_id: data.id, p_details: { label: q.label, key_set: !!key, quick: true } })
  }
  back(path, 'ok', added ? `Connected: ${added} free model${added === 1 ? '' : 's'} added. Press Test below to check it answers.` : 'Those models are already added.')
}

export async function setKey(slug: string, id: string, formData: FormData) {
  const path = `/o/${slug}/ai`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'ai.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const key = String(formData.get('key') ?? '').trim()
  if (key.length < 8 || key.length > 500) back(path, 'error', 'Enter a valid API key.')
  const { data: own } = await sb.from('ai_model_configs').select('id').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!own) back(path, 'error', 'Model not found.')
  await supabaseAdmin().from('ai_model_configs').update({ api_key_encrypted: encryptSecret(key) }).eq('id', id).eq('org_id', org.id)
  await sb.rpc('log_event', { p_org: org.id, p_action: 'ai.key_rotated', p_entity: 'ai_model_config', p_entity_id: id, p_details: {} })
  back(path, 'ok', 'API key stored (encrypted).')
}

export async function toggleModel(slug: string, id: string, enabled: boolean) {
  const path = `/o/${slug}/ai`
  const { sb, org } = await loadOrg(slug, path)
  const { error } = await sb.from('ai_model_configs').update({ enabled }).eq('id', id).eq('org_id', org.id)
  if (error) back(path, 'error', error.message)
  back(path, 'ok', enabled ? 'Model enabled.' : 'Model disabled.')
}

export async function deleteModel(slug: string, id: string) {
  const path = `/o/${slug}/ai`
  const { sb, org } = await loadOrg(slug, path)
  const { error } = await sb.from('ai_model_configs').delete().eq('id', id).eq('org_id', org.id)
  if (error) back(path, 'error', error.message)
  back(path, 'ok', 'Model removed.')
}

export async function testAI(slug: string, formData: FormData) {
  const path = `/o/${slug}/ai`
  const { sb, org, user } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'ai.use') } catch (e) { back(path, 'error', (e as Error).message) }
  const prompt = String(formData.get('prompt') ?? '').slice(0, 2000)
  if (!prompt.trim()) back(path, 'error', 'Enter a prompt.')
  const r = await runAI({ orgId: org.id, userId: user.id, purpose: 'test', interactive: { timeoutMs: 15_000, maxTokens: 100 }, deadline: Date.now() + 50_000, messages: [{ role: 'user', content: prompt }] })
  const trail = r.trail.map(t => `${t.label} (${t.tier}): ${t.outcome}${t.detail ? ' - ' + t.detail : ''}`).join(' → ')
  if (!r.ok) back(path, 'error', `No model could answer. ${trail}`)
  back(path, 'ok', `${r.model} (${r.tier}) replied: ${(r.text ?? '').slice(0, 250)} | Trail: ${trail}`)
}

/** Moves a model one place up or down the chain. Priorities are renumbered 10, 20, 30… so ties never block a move. */
export async function moveModel(slug: string, id: string, dir: 'up' | 'down') {
  const path = `/o/${slug}/ai`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'ai.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data } = await sb.from('ai_model_configs').select('id').eq('org_id', org.id).order('priority').order('created_at')
  const ids = (data ?? []).map(r => r.id as string)
  const i = ids.indexOf(id), j = dir === 'up' ? i - 1 : i + 1
  if (i < 0 || j < 0 || j >= ids.length) back(path, 'ok', 'Already at the end of the list.')
  ;[ids[i], ids[j]] = [ids[j], ids[i]]
  for (let n = 0; n < ids.length; n++) {
    const { error } = await sb.from('ai_model_configs').update({ priority: (n + 1) * 10 }).eq('id', ids[n]).eq('org_id', org.id)
    if (error) back(path, 'error', error.message)
  }
  back(path, 'ok', 'Order updated.')
}

/** Adds one model picked from the dropdown. The key is optional when another model of the same provider already has one: it is reused. */
export async function addChosenModel(slug: string, formData: FormData) {
  const path = `/o/${slug}/ai`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'ai.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const pick = MODEL_CHOICES.find(c => c.id === String(formData.get('choice') ?? ''))
  if (!pick) back(path, 'error', 'Choose a model from the list.')
  const m = pick!
  const { data: have } = await sb.from('ai_model_configs').select('id,provider,model,priority').eq('org_id', org.id)
  if ((have ?? []).some(h => h.provider === m.provider && h.model === m.model)) back(path, 'error', `${m.label} is already in the list. Use "Change key" on it.`)
  let key = String(formData.get('key') ?? '').trim()
  let encrypted: string | null = null
  if (key) {
    if (key.length < 8 || key.length > 500) back(path, 'error', 'That key looks wrong.')
    encrypted = encryptSecret(key)
  } else {
    const sameProvider = (have ?? []).filter(h => h.provider === m.provider).map(h => h.id as string)
    if (sameProvider.length) {
      const { data: k } = await supabaseAdmin().from('ai_model_configs').select('api_key_encrypted').in('id', sameProvider).not('api_key_encrypted', 'is', null).limit(1)
      encrypted = (k?.[0]?.api_key_encrypted as string | undefined) ?? null
    }
    if (!encrypted) back(path, 'error', `Paste the ${m.provider} API key for this model.`)
  }
  key = ''
  const top = Math.max(90, ...(have ?? []).map(h => Number(h.priority)))
  const { data, error } = await sb.from('ai_model_configs').insert({
    org_id: org.id, label: m.label, tier: m.tier, provider: m.provider, model: m.model, priority: m.tier === 'paid' ? Math.max(top + 10, 900) : top + 10,
    ...(m.tier === 'free' ? { input_cost_per_mtok: 0, output_cost_per_mtok: 0 } : {}),
  }).select('id').single()
  if (error) back(path, 'error', error.message)
  await supabaseAdmin().from('ai_model_configs').update({ api_key_encrypted: encrypted }).eq('id', data!.id).eq('org_id', org.id)
  await sb.rpc('log_event', { p_org: org.id, p_action: 'ai.model_added', p_entity: 'ai_model_config', p_entity_id: data!.id, p_details: { label: m.label, key_set: true, picked: true } })
  back(path, 'ok', `${m.label} added at the end of the list. Press Run test to check it answers.`)
}

/** Tests one model on its own: a tiny question sent with that model's own key. Nothing is saved; the result comes back in the address so the page can show it on that model's line. */
export async function testModel(slug: string, id: string) {
  const path = `/o/${slug}/ai`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'ai.use') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: c } = await supabaseAdmin().from('ai_model_configs').select('id,provider,model,api_key_encrypted').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!c) back(path, 'error', 'Model not found.')
  const res = await runModelTest(async () => {
    let key: string | undefined
    try { key = c!.api_key_encrypted ? decryptSecret(c!.api_key_encrypted) : process.env[PROVIDERS.find(p => p.id === c!.provider)?.keyEnv ?? '']  } catch { throw new Error('The saved key could not be read. Enter it again.') }
    if (!key) throw new Error('No API key is set for this model.')
    return callProvider(c!.provider as Provider, c!.model, key, [{ role: 'user', content: 'Reply with the word OK.' }], 32, 30_000)
  })
  const u = new URL(path, 'http://x')
  u.searchParams.set('t', id); u.searchParams.set('r', res.ok ? 'ok' : 'fail'); u.searchParams.set('ms', String(res.ms))
  u.searchParams.set('w', (res.ok ? res.reply : res.why).slice(0, 160)); u.searchParams.set('at', String(Date.now()))
  redirect(u.pathname + u.search)
}
