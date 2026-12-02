// The Chemist Exception agent: works out which outlet an unmatched or ambiguous sale belongs to, or asks for the one thing it needs.
// It never guesses: a NEW match is only ever proposed to a reviewer. It may apply, on its own, only a mapping a person already approved
// for this distributor and printed name (and PIN), and only if nothing has changed since.
import { z } from 'zod'
import type { AgentDef, ToolDef } from '../types'
import { dataOf } from './data'
import { applicableMapping, decisive, mappingKey, pinFromSource, rankCandidates } from './pure'

const lineOf = async (ctx: { db: unknown; orgId: string; subject: { id: string } }) => {
  const line = await dataOf(ctx.db).line(ctx.orgId, ctx.subject.id)
  if (!line) throw new Error('The sale line was not found in this organisation.')
  return line
}
const evidenceOf = async (ctx: { db: unknown; orgId: string; subject: { id: string } }) => {
  const d = dataOf(ctx.db), line = await lineOf(ctx)
  const texts = await d.sourceTexts(ctx.orgId, line.id)
  return { d, line, texts, pin: pinFromSource(line.pharmacy_name_raw, texts), address: texts.join(' ') }
}

const inspect: ToolDef<Record<string, never>> = {
  name: 'inspect_line', access: 'read', args: z.object({}).strict(),
  description: 'Read the sale line this case is about: the chemist as printed, the distributor, the file and invoice, and any PIN found in the source rows.',
  run: async ctx => {
    const { line, texts, pin } = await evidenceOf(ctx)
    return {
      summary: `"${line.pharmacy_name_raw}" on ${line.distributor_name ?? 'the distributor'}'s statement ${line.filename ?? ''}, invoice ${line.invoice_ref}${pin ? `, PIN ${pin}` : ', no PIN in the source'}`,
      data: { printed_name: line.pharmacy_name_raw, name_key: mappingKey(line.pharmacy_name_raw), tax_id_printed: line.pharmacy_tax_id_raw, distributor: line.distributor_name, invoice: line.invoice_ref, date: line.txn_date, value: line.value, status: line.match_status, already_assigned: line.pharmacy_id, pin, source_text: texts.slice(0, 8).map(t => t.slice(0, 120)) },
      evidence: [{ type: 'statement_line', id: line.id, label: line.pharmacy_name_raw }],
    }
  },
}

const search: ToolDef<{ name?: string; pin?: string }> = {
  name: 'search_chemists', access: 'read', args: z.object({ name: z.string().min(2).max(120).optional(), pin: z.string().regex(/^[1-9]\d{5}$/).optional() }),
  description: 'Search the chemist master (active outlets) for the printed name, optionally with a PIN. Returns the closest outlets with name score, address score, whether the PIN agrees, and whether the outlet is linked to this distributor. Defaults to the line\'s own name and PIN.',
  run: async (ctx, a) => {
    const { d, line, pin } = await evidenceOf(ctx)
    const usePin = a.pin ?? pin
    const [master, links, maps] = await Promise.all([d.master(ctx.orgId), d.distributorLinks(ctx.orgId, line.distributor_id), d.mappings(ctx.orgId, line.distributor_id)])
    const { rejectedIds } = applicableMapping(maps, line.pharmacy_name_raw, usePin, line.distributor_id)
    const cands = rankCandidates({
      rawName: a.name ?? line.pharmacy_name_raw, pin: usePin, master,
      linkedIds: new Set(links.map(l => l.pharmacy_id)), codes: new Map(links.map(l => [l.pharmacy_id, l.distributor_code])), rejectedIds,
    })
    const verdict = decisive(cands, usePin)
    return {
      summary: `${cands.length} candidate(s)${verdict.ok ? `; one stands out: ${verdict.candidate.name} (${verdict.candidate.code})` : `; none decisive: ${verdict.reason}`}`,
      data: { pin_used: usePin, candidates: cands.map(c => ({ pharmacy_id: c.id, code: c.code, name: c.name, address: c.address, name_score: c.nameScore, address_score: c.addressScore, pin: c.pinMatch, linked_to_distributor: c.distributorLinked, distributor_code: c.distributorCode, previously_rejected: c.rejected })), decisive: verdict.ok ? { pharmacy_id: verdict.candidate.id } : { reason: verdict.reason } },
      evidence: cands.slice(0, 3).map(c => ({ type: 'pharmacy', id: c.id, label: c.name })),
    }
  },
}

const lookup: ToolDef<Record<string, never>> = {
  name: 'lookup_mappings', access: 'read', args: z.object({}).strict(),
  description: 'Look for a mapping a person already approved (or rejected) for this distributor and this printed name. An approved mapping made for a different PIN does not apply.',
  run: async ctx => {
    const { d, line, pin } = await evidenceOf(ctx)
    const maps = await d.mappings(ctx.orgId, line.distributor_id)
    const r = applicableMapping(maps, line.pharmacy_name_raw, pin, line.distributor_id)
    return {
      summary: r.approved ? `An approved mapping exists (mapping ${r.approved.id}).` : r.conflict ?? 'No approved mapping for this distributor, name and PIN.',
      data: { approved_mapping_id: r.approved?.id ?? null, pharmacy_id: r.approved?.pharmacy_id ?? null, rejected_pharmacy_ids: [...r.rejectedIds], note: r.conflict },
      evidence: r.approved ? [{ type: 'chemist_mapping', id: r.approved.id }] : [],
    }
  },
}

const reuse: ToolDef<{ mapping_id: string }> = {
  name: 'apply_approved_mapping', access: 'write', systemAllowed: true, perm: 'exceptions.resolve', args: z.object({ mapping_id: z.string().uuid() }),
  description: 'Assign this line to the outlet of a mapping that a person already approved. Only works for an approved mapping that applies to this distributor, name and PIN.',
  key: (a, ctx) => `reuse:${ctx.subject.id}:${a.mapping_id}`,
  recheck: async (ctx, a) => {
    const { d, line, pin } = await evidenceOf(ctx)
    if (line.match_status === 'matched' || line.match_status === 'excluded') return { ok: false, reason: 'The line was already resolved by someone else.' }
    const r = applicableMapping(await d.mappings(ctx.orgId, line.distributor_id), line.pharmacy_name_raw, pin, line.distributor_id)
    if (!r.approved || r.approved.id !== a.mapping_id) return { ok: false, reason: 'That mapping is no longer the approved one for this name and PIN.' }
    if (!(await d.master(ctx.orgId)).some(p => p.id === r.approved!.pharmacy_id && p.active)) return { ok: false, reason: 'The mapped outlet is no longer active.' }
    return { ok: true }
  },
  run: async (ctx, a) => {
    const { d, line, pin } = await evidenceOf(ctx)
    const m = applicableMapping(await d.mappings(ctx.orgId, line.distributor_id), line.pharmacy_name_raw, pin, line.distributor_id).approved
    if (!m || m.id !== a.mapping_id) throw new Error('The mapping no longer applies.')
    const ok = await d.assign(ctx.orgId, line.id, m.pharmacy_id, 'alias', `Reused approved mapping ${m.id} (AI agent case ${ctx.caseId})`, ctx.userId)
    if (!ok) throw new Error('The line changed meanwhile and was not assigned.')
    return { summary: `Assigned using approved mapping ${m.id}.`, data: { mapping_id: m.id, pharmacy_id: m.pharmacy_id }, evidence: [{ type: 'chemist_mapping', id: m.id }, { type: 'statement_line', id: line.id }] }
  },
}

const propose: ToolDef<{ pharmacy_id: string; reason: string }> = {
  name: 'propose_mapping', access: 'write', systemAllowed: true, args: z.object({ pharmacy_id: z.string().uuid(), reason: z.string().min(10).max(400) }),
  description: 'Propose the outlet this line belongs to, with the reason. Changes nothing in the ledger: a reviewer approves it on the Exceptions screen. Only propose an outlet from search_chemists that is not previously_rejected and whose PIN is not "different".',
  key: (a, ctx) => `propose:${ctx.subject.id}:${a.pharmacy_id}`,
  recheck: async (ctx, a) => {
    const { d, line, pin } = await evidenceOf(ctx)
    if (line.match_status === 'matched' || line.match_status === 'excluded') return { ok: false, reason: 'The line was already resolved by someone else.' }
    const p = (await d.master(ctx.orgId)).find(x => x.id === a.pharmacy_id)
    if (!p) return { ok: false, reason: 'That outlet is not an active outlet of this organisation.' }
    const maps = await d.mappings(ctx.orgId, line.distributor_id)
    if (applicableMapping(maps, line.pharmacy_name_raw, pin, line.distributor_id).rejectedIds.has(p.id)) return { ok: false, reason: 'A reviewer already rejected this outlet for this name.' }
    return { ok: true }
  },
  run: async (ctx, a) => {
    const d = dataOf(ctx.db), p = (await d.master(ctx.orgId)).find(x => x.id === a.pharmacy_id)
    return { summary: `Proposed ${p?.registered_name ?? a.pharmacy_id} (${p?.code ?? ''}) for a reviewer to approve: ${a.reason}`, data: { pharmacy_id: a.pharmacy_id, reason: a.reason }, evidence: [{ type: 'pharmacy', id: a.pharmacy_id, label: p?.registered_name }] }
  },
}

export const chemistAgent: AgentDef = {
  key: 'chemist_exception',
  title: 'Chemist Exception',
  instructions: [
    'You resolve ONE unmatched or ambiguous chemist sale line to the right outlet in the chemist master, or you get the one piece of information needed to decide.',
    'Order of work: inspect_line, then lookup_mappings. If an approved mapping applies, use apply_approved_mapping and finish "resolved".',
    'Otherwise search_chemists. If exactly one outlet stands out (decisive), call propose_mapping with a short factual reason and finish "awaiting_approval" so a reviewer decides. Never present a proposal as done.',
    'If several outlets share the name and the PIN or address does not separate them, or nothing matches, do NOT guess: use "ask" for the single identifier that would settle it (the source row\'s PIN, locality or the distributor\'s customer code) and stay unresolved.',
    'The same printed name can be two different outlets, so a mapping approved for another PIN never applies. A previously rejected outlet is never proposed again. If the evidence conflicts, finish "escalated" and say why.',
  ].join('\n'),
  tools: [inspect, search, lookup, reuse, propose],
  verifyResolved: async ctx => {
    const line = await lineOf(ctx)
    return line.match_status === 'matched' && line.pharmacy_id ? { ok: true } : { ok: false, reason: `the sale line is still ${line.match_status} with no outlet assigned.` }
  },
}
