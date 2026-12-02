// Statement Follow-up agent: the data it reads and writes. One interface, a Supabase implementation here and a database one in tests.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Expected, FileCand, ItemCand } from './pure'

export type ReminderRow = { audience: string; title: string; sent_at: string }
export type DraftRow = { id: string; kind: string; status: string; created_at: string }
export type FollowupData = {
  expected(orgId: string, id: string): Promise<Expected | null>
  files(orgId: string, distributorId: string, sinceDays: number): Promise<FileCand[]>
  items(orgId: string, sinceDays: number): Promise<ItemCand[]>
  failureReasons(orgId: string, fileIds: string[]): Promise<{ file_id: string; error: string | null }[]>
  reminders(orgId: string, expectedId: string, sinceDays: number): Promise<ReminderRow[]>
  drafts(orgId: string, expectedId: string, sinceDays: number): Promise<DraftRow[]>
  createDraft(orgId: string, d: { expectedId: string; caseId: string; kind: string; subject: string; body: string; evidence: unknown[] }): Promise<string | null>
}

export function dataOf(db: unknown): FollowupData {
  const d = db as { followup?: FollowupData }
  return d?.followup ?? supabaseData(db as SupabaseClient)
}

const ago = (days: number) => new Date(Date.now() - days * 86400_000).toISOString()

export function supabaseData(sb: SupabaseClient): FollowupData {
  const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message) }
  return {
    async expected(org, id) {
      const { data, error } = await sb.from('expected_statement_status').select('id,distributor_id,period_start,period_end,due_date,state,days_overdue,file_id,filename').eq('org_id', org).eq('id', id).maybeSingle()
      fail(error); if (!data) return null
      const [{ data: d }, { data: r }] = await Promise.all([
        sb.from('distributors').select('name').eq('org_id', org).eq('id', data.distributor_id).maybeSingle(),
        sb.from('distributor_reporting').select('owner_user_id').eq('org_id', org).eq('distributor_id', data.distributor_id).maybeSingle(),
      ])
      return { ...data, days_overdue: Number(data.days_overdue), distributor_name: d?.name ?? null, owner_user_id: r?.owner_user_id ?? null } as Expected
    },
    async files(org, dist, since) {
      const { data, error } = await sb.from('statement_files').select('id,filename,period_start,period_end,status,created_at').eq('org_id', org).eq('distributor_id', dist).gte('created_at', ago(since)).order('created_at', { ascending: false }).limit(25)
      fail(error); return (data ?? []) as FileCand[]
    },
    async items(org, since) {
      const { data, error } = await sb.from('agent_items').select('id,filename,subject,sender,received_at,status,reason,statement_file_id').eq('org_id', org).gte('created_at', ago(since)).order('created_at', { ascending: false }).limit(200)
      fail(error); return (data ?? []) as ItemCand[]
    },
    async failureReasons(org, ids) {
      if (!ids.length) return []
      const { data, error } = await sb.from('statement_files').select('id,error').eq('org_id', org).in('id', ids)
      fail(error); return (data ?? []).map(r => ({ file_id: r.id as string, error: (r.error as string | null) ?? null }))
    },
    async reminders(org, expectedId, since) {
      const { data, error } = await sb.from('reminder_log').select('audience,title,sent_at').eq('org_id', org).eq('expected_id', expectedId).gte('sent_at', ago(since)).order('sent_at', { ascending: false }).limit(20)
      fail(error); return (data ?? []) as ReminderRow[]
    },
    async drafts(org, expectedId, since) {
      const { data, error } = await sb.from('followup_drafts').select('id,kind,status,created_at').eq('org_id', org).eq('expected_id', expectedId).gte('created_at', ago(since)).order('created_at', { ascending: false }).limit(20)
      fail(error); return (data ?? []) as DraftRow[]
    },
    async createDraft(org, d) {
      const { data, error } = await sb.rpc('followup_draft_create', { p_org: org, p_expected: d.expectedId, p_case: d.caseId, p_kind: d.kind, p_subject: d.subject, p_body: d.body, p_evidence: d.evidence })
      fail(error); return (data as string | null) ?? null
    },
  }
}
