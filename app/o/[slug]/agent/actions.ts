'use server'
import { randomBytes, createHash } from 'node:crypto'
import { z } from 'zod'
import { redirect } from 'next/navigation'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'
import { encryptSecret, decryptSecret } from '@/lib/crypto'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { cleanConfig, type SourceType } from '@/lib/agent/rules'
import { resetFiles } from '@/lib/statements/reset'
import { runSource, testSource, ensureLocalSource } from '@/lib/agent/run'

const root = (slug: string, part?: 'sources' | 'needs') => `/o/${slug}/agent${part === 'sources' ? '?setup=sources' : part === 'needs' ? '?show=needs' : ''}`
const here = (slug: string, id: string) => `/o/${slug}/agent/${id}`
const TYPES = ['imap', 'sftp', 'gdrive', 'webhook'] as const

async function manage(slug: string, path: string) {
  const ctx = await loadOrg(slug, path)
  try { await assertPerm(ctx.sb, ctx.org.id, 'agent.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  return ctx
}
const newToken = () => randomBytes(32).toString('base64url')
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')

// ---------------------------------------------------------------- sources

const Create = z.object({ name: z.string().trim().min(1).max(80), type: z.enum(TYPES) })

export async function createSource(slug: string, fd: FormData) {
  const path = root(slug, 'sources')
  const { sb, org } = await manage(slug, path)
  const p = Create.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Enter a name and choose the kind of source.')
  const { data, error } = await sb.from('agent_sources').insert({ org_id: org.id, name: p.data.name, type: p.data.type, config: {}, enabled: false }).select('id').single()
  if (error) back(path, 'error', friendly(error.message, { agent_sources_org_id_name_key: `There is already a source called “${p.data.name}”.` }))
  if (p.data.type === 'webhook') {
    const t = newToken()
    const { error: e2 } = await supabaseAdmin().from('agent_source_secrets').insert({ source_id: data.id, org_id: org.id, secret_encrypted: encryptSecret(JSON.stringify({ webhook_token: t })), webhook_token_hash: hashToken(t) })
    if (e2) back(path, 'error', 'The source was created but its upload address could not be made: ' + friendly(e2.message))
  }
  redirect(`${here(slug, data.id)}?ok=${encodeURIComponent('Source created. Fill in its settings, add a rule, then switch it on.')}`)
}

const Settings = z.object({
  name: z.string().trim().min(1).max(80),
  interval_minutes: z.coerce.number().int().min(5).max(1440),
  max_files_per_run: z.coerce.number().int().min(1).max(50),
  ai_fallback: z.enum(['on', 'off']).default('off'),
})

export async function saveSource(slug: string, id: string, fd: FormData) {
  const path = here(slug, id)
  const { sb, org } = await manage(slug, path)
  const raw = fields(fd)
  const s = Settings.safeParse(raw)
  if (!s.success) back(path, 'error', 'Check the name, the interval (5 to 1440 minutes) and the files per run (1 to 50).')
  const { data: cur } = await sb.from('agent_sources').select('type').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!cur) back(path, 'error', 'Source not found.')
  const c = cleanConfig(cur.type as SourceType, raw)
  if (!c.ok) back(path, 'error', c.error)
  const { error } = await sb.from('agent_sources').update({ name: s.data.name, interval_minutes: s.data.interval_minutes, max_files_per_run: s.data.max_files_per_run, ai_fallback: s.data.ai_fallback === 'on', config: c.config }).eq('id', id).eq('org_id', org.id)
  if (error) back(path, 'error', friendly(error.message, { agent_sources_org_id_name_key: `There is already a source called “${s.data.name}”.` }))
  back(path, 'ok', 'Settings saved.')
}

const Secret = z.object({ password: z.string().max(500).optional(), private_key: z.string().max(8000).optional(), passphrase: z.string().max(500).optional(), service_account_json: z.string().max(10000).optional() })

/** Credentials are write-only: they are encrypted here and never shown again. Blank fields keep what is stored. */
export async function saveSecret(slug: string, id: string, fd: FormData) {
  const path = here(slug, id)
  const { sb, org } = await manage(slug, path)
  const p = Secret.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Those credentials are too long.')
  const { data: src } = await sb.from('agent_sources').select('type').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!src) back(path, 'error', 'Source not found.')
  const admin = supabaseAdmin()
  const { data: old } = await admin.from('agent_source_secrets').select('secret_encrypted,webhook_token_hash').eq('source_id', id).maybeSingle()
  let cur: Record<string, string> = {}
  try { cur = old?.secret_encrypted ? JSON.parse(decryptSecret(old.secret_encrypted)) : {} } catch { cur = {} }
  const next = { ...cur }
  for (const [k, v] of Object.entries(p.data)) if (v && v.trim()) next[k] = v
  if (src.type === 'gdrive' && next.service_account_json) {
    try { const j = JSON.parse(next.service_account_json); if (!j.client_email || !j.private_key) throw new Error('x') } catch { back(path, 'error', 'That is not a service account key file. Paste the whole JSON file.') }
  }
  const { error } = await admin.from('agent_source_secrets').upsert({ source_id: id, org_id: org.id, secret_encrypted: encryptSecret(JSON.stringify(next)), webhook_token_hash: old?.webhook_token_hash ?? null, updated_at: new Date().toISOString() })
  if (error) back(path, 'error', friendly(error.message))
  await sb.rpc('log_event', { p_org: org.id, p_action: 'agent.secret_changed', p_entity: 'agent_source', p_entity_id: id, p_details: { fields: Object.keys(p.data).filter(k => (p.data as Record<string, string | undefined>)[k]?.trim()) } })
  back(path, 'ok', 'Credentials saved (encrypted). They are not shown again.')
}

export async function newUploadAddress(slug: string, id: string) {
  const path = here(slug, id)
  const { sb, org } = await manage(slug, path)
  const { data: src } = await sb.from('agent_sources').select('type').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (src?.type !== 'webhook') back(path, 'error', 'Only an upload endpoint has an upload address.')
  const t = newToken()
  const { error } = await supabaseAdmin().from('agent_source_secrets').upsert({ source_id: id, org_id: org.id, secret_encrypted: encryptSecret(JSON.stringify({ webhook_token: t })), webhook_token_hash: hashToken(t), updated_at: new Date().toISOString() })
  if (error) back(path, 'error', friendly(error.message))
  await sb.rpc('log_event', { p_org: org.id, p_action: 'agent.webhook_token_created', p_entity: 'agent_source', p_entity_id: id, p_details: {} })
  back(path, 'ok', 'New upload address created. The old one no longer works.')
}

export async function setSourceEnabled(slug: string, id: string, fd: FormData) {
  const path = (fd.get('from') === 'list' ? root(slug, 'sources') : here(slug, id))
  const { sb, org } = await manage(slug, path)
  const on = fd.get('enabled') === 'true'
  const { data: src } = await sb.from('agent_sources').select('type,config').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!src) back(path, 'error', 'Source not found.')
  if (on && src.type !== 'webhook') {
    const c = cleanConfig(src.type as SourceType, Object.fromEntries(Object.entries(src.config ?? {}).map(([k, v]) => [k, typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v)])))
    if (!c.ok) back(path, 'error', `Not switched on: ${c.error}`)
    const { data: sec } = await supabaseAdmin().from('agent_source_secrets').select('secret_encrypted').eq('source_id', id).maybeSingle()
    if (!sec?.secret_encrypted) back(path, 'error', 'Not switched on: enter the credentials first.')
  }
  const { error } = await sb.from('agent_sources').update({ enabled: on, next_run_at: on ? new Date().toISOString() : null }).eq('id', id).eq('org_id', org.id)
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', on ? 'Switched on. It runs at the next daily check, or use Run now.' : 'Switched off.')
}

export async function deleteSource(slug: string, id: string) {
  const path = here(slug, id)
  const { sb, org } = await manage(slug, path)
  const { error } = await sb.from('agent_sources').delete().eq('id', id).eq('org_id', org.id)
  if (error) back(path, 'error', friendly(error.message))
  back(root(slug, 'sources'), 'ok', 'Source deleted. Files it already imported are kept.')
}

export async function runNow(slug: string, id: string, fd: FormData) {
  const path = (fd.get('from') === 'list' ? root(slug, 'sources') : here(slug, id))
  const { sb, org } = await manage(slug, path)
  const { data: src } = await sb.from('agent_sources').select('id').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!src) back(path, 'error', 'Source not found.')
  await sb.rpc('log_event', { p_org: org.id, p_action: 'agent.run_now', p_entity: 'agent_source', p_entity_id: id, p_details: {} })
  const r = await runSource(supabaseAdmin(), id, 'manual')
  back(path, r.ok ? 'ok' : 'error', r.message)
}

/** Forgets what this source has imported (extracted lines, the stored files and the item list) and runs it again from scratch. Master data is not touched. */
export async function clearAndRerun(slug: string, id: string) {
  const path = here(slug, id)
  const { sb, org } = await manage(slug, path)
  const { data: src } = await sb.from('agent_sources').select('id').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!src) back(path, 'error', 'Source not found.')
  const admin = supabaseAdmin()
  const { data: items } = await admin.from('agent_items').select('id,statement_file_id').eq('org_id', org.id).eq('source_id', id).limit(5000)
  const fileIds = [...new Set((items ?? []).map(i => i.statement_file_id).filter((x): x is string => !!x))]
  const r = await resetFiles(admin, org.id, fileIds, false)
  if (!r.ok) back(path, 'error', r.message)
  await admin.from('agent_items').delete().eq('org_id', org.id).eq('source_id', id)
  await sb.rpc('log_event', { p_org: org.id, p_action: 'agent.cleared_and_rerun', p_entity: 'agent_source', p_entity_id: id, p_details: { files: r.files, lines: r.lines } })
  const run = await runSource(admin, id, 'manual')
  back(path, run.ok ? 'ok' : 'error', `Cleared ${r.files} file(s) and ${r.lines} line(s). ${run.message}`)
}

/** Checks every switched-on source of this organisation now (webhook sources act on upload, so they are not polled). */
export async function runAllNow(slug: string) {
  const path = root(slug, 'sources')
  const { sb, org } = await manage(slug, path)
  const { data: srcs } = await sb.from('agent_sources').select('id,name').eq('org_id', org.id).eq('enabled', true).neq('type', 'webhook').order('name')
  if (!srcs?.length) back(path, 'error', 'No source is switched on. Turn one on first (webhook sources act as soon as a file arrives).')
  await sb.rpc('log_event', { p_org: org.id, p_action: 'agent.run_all_now', p_entity: 'organization', p_entity_id: org.id, p_details: { sources: srcs.length } })
  const started = Date.now()
  let ok = 0, failed = 0, left = 0
  for (const s of srcs) {
    if (Date.now() - started > 200_000) { left++; continue }
    const r = await runSource(supabaseAdmin(), s.id, 'manual')
    if (r.ok) ok++; else failed++
  }
  const msg = `Checked ${ok + failed} source(s): ${ok} ok${failed ? `, ${failed} failed (see each source)` : ''}${left ? `. ${left} not reached in time, press again` : ''}.`
  back(path, failed || left ? 'error' : 'ok', msg)
}

export async function testConnection(slug: string, id: string) {
  const path = here(slug, id)
  const { sb, org } = await manage(slug, path)
  const { data: src } = await sb.from('agent_sources').select('id').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!src) back(path, 'error', 'Source not found.')
  const r = await testSource(supabaseAdmin(), id)
  back(path, r.ok ? 'ok' : 'error', r.message)
}

// ---------------------------------------------------------------- rules

const Rule = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(80),
  priority: z.coerce.number().int().min(1).max(9999).default(100),
  match_sender: z.string().max(200).optional(), match_subject: z.string().max(200).optional(),
  match_filename: z.string().max(200).optional(), match_folder: z.string().max(200).optional(),
  distributor_id: z.union([z.literal(''), z.string().uuid()]).optional(),
  kind: z.enum(['invoice', 'stock_sale']),
  value_basis: z.enum(['ptr', 'nrv', 'statement']).default('ptr'),
  period_mode: z.enum(['previous_month', 'current_month', 'from_filename', 'from_content', 'from_received_month']),
  autonomy: z.enum(['stage', 'read', 'extract']),
  allow_ai: z.enum(['on', 'off']).default('off'),
})

export async function saveRule(slug: string, sourceId: string, fd: FormData) {
  const path = here(slug, sourceId)
  const { sb, org } = await manage(slug, path)
  const p = Rule.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Check the rule: it needs a name, a statement type, how to find the period, and how far the agent may go.')
  const d = p.data
  const row = {
    name: d.name, priority: d.priority, enabled: true, distributor_id: d.distributor_id || null, kind: d.kind, value_basis: d.kind === 'stock_sale' ? d.value_basis : 'ptr',
    period_mode: d.period_mode, autonomy: d.autonomy, allow_ai: d.allow_ai === 'on',
    match_sender: d.match_sender?.trim() || null, match_subject: d.match_subject?.trim() || null, match_filename: d.match_filename?.trim() || null, match_folder: d.match_folder?.trim() || null,
  }
  const q = d.id
    ? sb.from('agent_rules').update(row).eq('id', d.id).eq('org_id', org.id).eq('source_id', sourceId)
    : sb.from('agent_rules').insert({ ...row, org_id: org.id, source_id: sourceId })
  const { error } = await q
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', d.id ? 'Rule saved.' : 'Rule added.')
}

export async function setRuleEnabled(slug: string, sourceId: string, ruleId: string, fd: FormData) {
  const path = here(slug, sourceId)
  const { sb, org } = await manage(slug, path)
  const { error } = await sb.from('agent_rules').update({ enabled: fd.get('enabled') === 'true' }).eq('id', ruleId).eq('org_id', org.id)
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', 'Rule updated.')
}

export async function deleteRule(slug: string, sourceId: string, ruleId: string) {
  const path = here(slug, sourceId)
  const { sb, org } = await manage(slug, path)
  const { error } = await sb.from('agent_rules').delete().eq('id', ruleId).eq('org_id', org.id)
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', 'Rule deleted.')
}

// ---------------------------------------------------------------- inbox

export async function itemAction(slug: string, itemId: string, fd: FormData) {
  const path = root(slug, 'needs')
  const { sb, org } = await manage(slug, path)
  const act = fd.get('action')
  if (act !== 'retry' && act !== 'dismiss') back(path, 'error', 'Unknown action.')
  const patch = act === 'retry' ? { status: 'new', attempts: 0, reason: null } : { status: 'dismissed' }
  const { error } = await sb.from('agent_items').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', itemId).eq('org_id', org.id)
  if (error) back(path, 'error', friendly(error.message))
  await sb.rpc('log_event', { p_org: org.id, p_action: 'agent.item_action', p_entity: 'agent_item', p_entity_id: itemId, p_details: { action: act } })
  back(path, 'ok', act === 'retry' ? 'It will be tried again at the next daily check (or use Run now).' : 'Dismissed.')
}

/** Switches the automatic daily check on or off for the organisation. Running by hand and uploading are not affected. */
export async function setAutoRun(slug: string, fd: FormData) {
  const path = root(slug)
  const { sb, org } = await manage(slug, path)
  const on = fd.get('enabled') === 'true'
  const { error } = await supabaseAdmin().from('organizations').update({ agent_auto: on }).eq('id', org.id)
  if (error) back(path, 'error', friendly(error.message))
  await sb.rpc('log_event', { p_org: org.id, p_action: 'agent.auto_run_changed', p_entity: 'organization', p_entity_id: org.id, p_details: { on } })
  back(path, 'ok', on ? 'The automatic check is on.' : 'The automatic check is off. Use Run now or upload a file.')
}

/** Whether the AI helps with files uploaded from a computer (on unless switched off). Kept on the upload channel's own settings. */
export async function setUploadAi(slug: string, fd: FormData) {
  const path = `/o/${slug}/agent?setup=uploads`
  const { sb, org } = await manage(slug, path)
  const on = fd.get('ai_help') === 'on'
  const admin = supabaseAdmin()
  const id = await ensureLocalSource(admin, org.id).catch(() => '')
  if (!id) back(path, 'error', 'Could not prepare the upload channel.')
  const { data: src } = await admin.from('agent_sources').select('config').eq('id', id).eq('org_id', org.id).single()
  const { error } = await admin.from('agent_sources').update({ config: { ...((src?.config as object) ?? {}), ai_help: on } }).eq('id', id).eq('org_id', org.id)
  if (error) back(path, 'error', friendly(error.message))
  await sb.rpc('log_event', { p_org: org.id, p_action: 'agent.upload_ai_changed', p_entity: 'organization', p_entity_id: org.id, p_details: { on } })
  back(path, 'ok', on ? 'The AI will help with uploaded files.' : 'The AI will not help with uploaded files.')
}
