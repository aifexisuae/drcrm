import type { SupabaseClient } from '@supabase/supabase-js'
import type { ItemStatus, Outcome } from './run'

// ---------------------------------------------------------------- live trace
// Every stage a file passes through is written to agent_item_events so the screen can show it as it happens. A failure to write never stops the import.
export type Stage = 'receive' | 'rule' | 'ai' | 'store' | 'read' | 'extract' | 'match' | 'move' | 'result'
export type StageState = 'running' | 'ok' | 'skip' | 'warn' | 'fail'
export type Trace = { emit: (stage: Stage, state: StageState, message?: string, data?: Record<string, unknown>) => Promise<void>; finish: (o: Outcome) => Promise<void>; tokensSince: (since: Date) => Promise<number> }
const ORDER: Stage[] = ['receive', 'rule', 'ai', 'store', 'read', 'extract', 'match', 'move']
const RESULT_STATE: Record<ItemStatus, StageState> = { staged: 'ok', read: 'ok', extracted: 'ok', needs_review: 'warn', duplicate: 'warn', skipped: 'warn', failed: 'fail' }

export function makeTrace(admin: SupabaseClient, o: { orgId: string; sourceId: string; itemId: string }): Trace {
  const seen = new Set<Stage>(), ran = new Set<Stage>()
  const emit: Trace['emit'] = async (stage, state, message, data) => {
    if (state === 'running') ran.add(stage); else seen.add(stage)
    await Promise.resolve(admin.from('agent_item_events').insert({ org_id: o.orgId, source_id: o.sourceId, item_id: o.itemId, stage, state, message: message?.slice(0, 300) ?? null, data: data ?? {} })).then(() => null, () => null)
  }
  return {
    emit,
    // Any stage the file never reached is closed as skipped, then the result is written.
    async finish(oc) {
      for (const st of ORDER) if (!seen.has(st)) await (ran.has(st) ? emit(st, RESULT_STATE[oc.status] === 'fail' ? 'fail' : 'warn', oc.reason) : emit(st, 'skip', st === 'move' ? 'Not set up' : 'Not reached'))
      await emit('result', RESULT_STATE[oc.status], oc.reason ?? oc.status, { status: oc.status, ...(oc.detail ?? {}) })
    },
    async tokensSince(since) {
      try {
        const { data } = await admin.from('ai_usage').select('prompt_tokens,completion_tokens').eq('org_id', o.orgId).gte('created_at', since.toISOString())
        return (data ?? []).reduce((n, r) => n + Number(r.prompt_tokens ?? 0) + Number(r.completion_tokens ?? 0), 0)
      } catch (e) {
        // Counting fails open (0 used), so say so instead of silently letting the AI budget go unchecked.
        console.error('agent: could not read AI usage for the budget check', e)
        return 0
      }
    },
  }
}
