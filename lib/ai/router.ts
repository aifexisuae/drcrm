import 'server-only'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { decryptSecret } from '@/lib/crypto'
import { PROVIDERS, type Provider, type Tier } from './catalog'
import { callProvider, ProviderError, CALL_TIMEOUT_MS, readsPdfPages, type ChatMessage } from './providers'
import { redact, redactLight, redactDocument } from './redact'
import { isDocumentPurpose, projectCostUsd } from './budget'
import { defer } from '@/lib/defer'

export type AIResult = {
  ok: boolean
  text?: string
  model?: string
  tier?: Tier
  /** The reply hit the model's output limit, so it is incomplete. */
  truncated?: boolean
  /** Every model tried, in order, and why it was skipped or failed. Shown to admins in the test panel. */
  trail: { label: string; tier: Tier; outcome: 'used' | 'skipped_budget' | 'no_key' | 'rate_limited' | 'quota' | 'error'; detail?: string }[]
}

/**
 * Runs a prompt through the organisation's model chain.
 * free_first: free models in priority order, then paid. A free model that is rate limited, out of quota or over the
 * organisation's monthly free budget is skipped, and the next model is tried. Paid models stop at the paid USD cap.
 * Callers MUST have authorised the user (ai.use) before calling this.
 */
/** Longest a whole run (all models together) may take when the caller sets no deadline of its own. */
const DEFAULT_TOTAL_MS = 100_000
/** A model is not started with less time than this left. */
const MIN_CALL_MS = 5_000

export async function runAI(opts: {
  orgId: string; userId: string | null; purpose: string; messages: ChatMessage[]; light?: boolean
  /** Epoch ms. After this no further model is tried, so a caller with a hard time limit gets an answer instead of a crash. */
  deadline?: number
  /** A person is waiting for the answer: no waiting-and-retrying on a busy model (the next model is tried at once), a shorter time limit per model, and a cap on the length of the reply. */
  interactive?: { timeoutMs: number; maxTokens: number }
  /** Optional: the statement file this call is for and a short note on the request (e.g. "chunk 3 of 12"). Only used for the AI call log. */
  context?: { fileId?: string; note?: string }
  /** The reply may be long (e.g. many statement rows): use at least this many output tokens even if the model is set lower. Capped at 32000. */
  minOutputTokens?: number
  /** Pages in the PDF attached to a message (counted as input tokens for the spend cap). Only models that read PDF pages are tried. */
  pdfPages?: number
}): Promise<AIResult> {
  const admin = supabaseAdmin()
  const { orgId, userId, purpose } = opts
  const trail: AIResult['trail'] = []
  // Every call has an overall time limit, so a slow or silent model ends in a clear message instead of an endless wait.
  const deadline = opts.deadline ?? Date.now() + DEFAULT_TOTAL_MS

  const [{ data: s, error: sErr }, { data: cfgs, error: cErr }, { data: usage, error: uErr }] = await Promise.all([
    admin.from('ai_settings').select('*').eq('org_id', orgId).maybeSingle(),
    admin.from('ai_model_configs').select('*').eq('org_id', orgId).eq('enabled', true).order('priority'),
    admin.rpc('ai_usage_this_month', { p_org: orgId }),
  ])
  if (cErr) return { ok: false, trail: [{ label: 'AI settings', tier: 'free', outcome: 'error', detail: 'The model list could not be read: ' + cErr.message.slice(0, 120) }] }
  // The documents switch: statement text and other documents are not sent to any provider when an administrator has turned it off.
  if (s && s.allow_document_transfer === false && isDocumentPurpose(purpose)) {
    return { ok: false, trail: [{ label: 'Documents', tier: 'free', outcome: 'skipped_budget', detail: 'Sending documents to AI is turned off for this organisation (AI settings).' }] }
  }
  // Without readable settings or usage the spend cannot be checked, so paid models are not used (free models cost nothing and still run).
  const spendUnknown = !!(sErr || uErr)
  const strategy: string = s?.strategy ?? 'free_first'
  const redactPii: boolean = s?.redact_pii ?? true
  const freeBudget: number | null = s?.free_monthly_token_budget ?? null
  const paidBudget: number = Number(s?.paid_monthly_budget_usd ?? 50)
  const used = { free: 0, paid: 0, paidCost: 0 }
  for (const u of (usage ?? []) as { tier: Tier; tokens: number; cost_usd: number }[]) {
    if (u.tier === 'free') used.free = Number(u.tokens)
    else { used.paid = Number(u.tokens); used.paidCost = Number(u.cost_usd) }
  }

  let chain = (cfgs ?? []) as Record<string, any>[]  // eslint-disable-line @typescript-eslint/no-explicit-any
  if (strategy === 'free_only') chain = chain.filter(c => c.tier === 'free')
  else if (strategy === 'paid_only') chain = chain.filter(c => c.tier === 'paid')
  else chain = [...chain.filter(c => c.tier === 'free'), ...chain.filter(c => c.tier === 'paid')]
  // Reading a statement (pages, text or layout) is where accuracy matters most, so a paid model is tried first even when the organisation's order is free-first. Free models still follow as a fallback.
  if (strategy === 'free_first' && purpose.startsWith('statement_')) chain = [...chain.filter(c => c.tier === 'paid'), ...chain.filter(c => c.tier === 'free')]

  // A call that carries a PDF goes only to models that can look at pages; the rest of the chain is skipped with a reason.
  const wantsPages = opts.messages.some(m => m.pdf)
  if (wantsPages) {
    for (const c of chain.filter(c => !readsPdfPages(c.provider as Provider))) trail.push({ label: c.label, tier: c.tier, outcome: 'skipped_budget', detail: 'This model cannot read PDF pages' })
    chain = chain.filter(c => readsPdfPages(c.provider as Provider))
  }
  const pageTokens = (opts.pdfPages ?? 0) * 3000
  const messages = redactPii ? opts.messages.map(m => ({ ...m, content: (isDocumentPurpose(purpose) ? redactDocument : opts.light ? redactLight : redact)(m.content) })) : opts.messages
  // What the call log keeps: which file it was for, a short note on the request (never the prompt itself), and later an excerpt of the answer.
  const requestNote = [opts.context?.note, `${messages.length} message(s), ${messages.reduce((t, m) => t + m.content.length, 0)} characters${wantsPages ? ', with PDF pages' : ''}`].filter(Boolean).join(' - ').slice(0, 300)
  const tag = { file_id: opts.context?.fileId ?? null, request_note: requestNote }
  const log = (c: Record<string, any>, status: string, extra: Record<string, unknown> = {}) =>   // eslint-disable-line @typescript-eslint/no-explicit-any
    admin.from('ai_usage').insert({ org_id: orgId, user_id: userId, model_config_id: c.id, provider: c.provider, model: c.model, tier: c.tier, purpose, status, ...tag, ...extra })

  // A model's own limit (default 1024) is far too small for a statement chunk, and reasoning models also spend it on thinking, which cuts the reply off mid-row.
  const outCap = (c: Record<string, any>) => Math.min(32000, Math.max(c.max_output_tokens ?? 1024, opts.minOutputTokens ?? 0))   // eslint-disable-line @typescript-eslint/no-explicit-any
  let freeExhaustedNotified = false
  for (const c of chain) {
    if (Date.now() > deadline - MIN_CALL_MS) { trail.push({ label: c.label, tier: c.tier, outcome: 'error', detail: 'Ran out of time' }); continue }
    if (c.tier === 'free' && freeBudget !== null && used.free >= freeBudget) {
      trail.push({ label: c.label, tier: c.tier, outcome: 'skipped_budget', detail: 'Monthly free token budget reached' })
      await log(c, 'skipped_budget')
      if (!freeExhaustedNotified) {
        freeExhaustedNotified = true
        await admin.rpc('notify_permission', { p_org: orgId, p_perm: 'ai.manage', p_type: 'ai.free_quota_exhausted', p_title: 'Free AI quota used up', p_body: 'Requests now fall back to paid models.', p_link: null, p_severity: 'warning' })
      }
      continue
    }
    if (c.tier === 'paid' && spendUnknown) {
      trail.push({ label: c.label, tier: c.tier, outcome: 'skipped_budget', detail: 'Paid models are not used because the settings or this month\'s usage could not be read' })
      continue
    }
    if (c.tier === 'paid' && used.paidCost >= paidBudget) {
      trail.push({ label: c.label, tier: c.tier, outcome: 'skipped_budget', detail: `Monthly paid cap of $${paidBudget} reached` })
      await log(c, 'skipped_budget')
      continue
    }
    // Reserve the worst-case cost of this call before making it, under a lock in the database, so parallel calls cannot spend past the cap together.
    let reservation: number | null = null
    if (c.tier === 'paid') {
      const projected = projectCostUsd(messages, { ...c, max_output_tokens: outCap(c) }, opts.interactive?.maxTokens, pageTokens)
      const { data: rid, error: rErr } = await admin.rpc('ai_reserve_paid', { p_org: orgId, p_user: userId, p_config: c.id, p_provider: c.provider, p_model: c.model, p_purpose: purpose, p_cap: paidBudget, p_projected: projected })
      if (rErr || rid === null || rid === undefined) {
        trail.push({ label: c.label, tier: c.tier, outcome: 'skipped_budget', detail: rErr ? 'The spend could not be reserved: ' + rErr.message.slice(0, 100) : `This call could cost up to $${projected.toFixed(4)} and would pass the monthly paid cap of $${paidBudget}` })
        if (!rErr) await log(c, 'skipped_budget')
        continue
      }
      reservation = Number(rid)
    }
    const settle = async (patch: Record<string, unknown>) => { if (reservation !== null) { const { error: e } = await admin.from('ai_usage').update(patch).eq('id', reservation).eq('status', 'reserved'); if (e) console.error('ai_usage reservation could not be settled', reservation, e.message) } }
    let key: string | undefined
    let undecryptable = false
    try { key = c.api_key_encrypted ? decryptSecret(c.api_key_encrypted) : process.env[PROVIDERS.find(p => p.id === c.provider)!.keyEnv] } catch { key = undefined; undecryptable = true }
    if (!key) {
      await settle({ status: 'error', cost_usd: 0, error: 'No API key' })
      trail.push({ label: c.label, tier: c.tier, outcome: 'no_key', detail: undecryptable ? 'The saved API key could not be read. Enter it again.' : 'No API key configured' })
      continue
    }
    try {
      // A busy model (HTTP 503 / 429 / 5xx) is usually back within seconds: retry it twice before moving to the next model.
      let r: Awaited<ReturnType<typeof callProvider>> | undefined
      for (let attempt = 0; ; attempt++) {
        try { r = await callProvider(c.provider as Provider, c.model, key, messages, Math.min(outCap(c), opts.interactive?.maxTokens ?? 1e9), Math.max(MIN_CALL_MS, Math.min(opts.interactive?.timeoutMs ?? CALL_TIMEOUT_MS, deadline - Date.now() - 1000)), isDocumentPurpose(purpose) ? 0 : undefined); break }
        catch (err) {
          const st = err instanceof ProviderError ? err.status : undefined
          const spent = err instanceof ProviderError && /exceeded your current quota|billing details|quota/i.test(err.message)  // out of quota: retrying only burns more of it
          const busy = !spent && (st === 408 || st === 429 || st === 503 || st === 502 || st === 504 || st === 500)
          const wait = [3000, 8000][attempt] + Math.floor(Math.random() * 1000)
          if (!busy || opts.interactive || attempt >= (st === 408 ? 1 : 2) || (Date.now() + wait + MIN_CALL_MS > deadline)) throw err
          await new Promise(res => setTimeout(res, wait))
        }
      }
      if (!r) throw new ProviderError('error', 'No response')
      const cost = c.tier === 'paid'
        ? (r.promptTokens * Number(c.input_cost_per_mtok ?? 0) + r.completionTokens * Number(c.output_cost_per_mtok ?? 0)) / 1e6
        : 0
      const done = r
      const excerpt = (done.text ?? '').slice(0, 2000)
      if (reservation !== null) await settle({ status: 'ok', prompt_tokens: done.promptTokens, completion_tokens: done.completionTokens, cost_usd: cost, ...tag, response_excerpt: excerpt })
      else await defer(() => log(c, 'ok', { prompt_tokens: done.promptTokens, completion_tokens: done.completionTokens, cost_usd: cost, response_excerpt: excerpt }))
      trail.push({ label: c.label, tier: c.tier, outcome: 'used' })
      return { ok: true, text: r.text, model: `${c.provider}/${c.model}`, tier: c.tier, trail, truncated: r.truncated }
    } catch (e) {
      const pe = e instanceof ProviderError ? e : new ProviderError('error', (e as Error).message)
      if (reservation !== null) await settle({ status: pe.kind, cost_usd: 0, error: pe.message.slice(0, 500), ...tag })
      else await log(c, pe.kind, { error: pe.message.slice(0, 500) })
      trail.push({ label: c.label, tier: c.tier, outcome: pe.kind, detail: pe.message.slice(0, 160) })
    }
  }
  return { ok: false, trail }
}
