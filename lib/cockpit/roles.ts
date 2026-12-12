import type { SupabaseClient } from '@supabase/supabase-js'
import { chunk, mapPool } from '@/lib/parallel'

/* eslint-disable @typescript-eslint/no-explicit-any */
export type RoleTile = { l: string; v: number; s: string; k: string; href: string }
export type RoleSection = { name: string; note: string; tiles: RoleTile[] }

/**
 * Extra cockpit tiles that match what the person does. Each tile appears only if they hold the permission behind it, so a person
 * with several roles sees every group that applies and a person with none sees nothing extra. Read-only counts; same rules as the Approval inbox.
 */
export async function loadRoleTiles(sb: SupabaseClient, o: { org: string; userId: string; base: string; can: (p: string) => boolean }): Promise<RoleSection[]> {
  const { org, userId, base, can } = o
  const count = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0
  const head = (t: string) => sb.from(t).select('id', { count: 'exact', head: true }).eq('org_id', org)
  const out: RoleSection[] = []

  // Field team: only the doctors this person looks after.
  const wantsField = can('settlements.verify_asm') || can('settlements.verify_mr') || can('doctors.view')
  if (wantsField) {
    const { data: mine } = await sb.from('doctors').select('id').eq('org_id', org).or(`asm_user_id.eq.${userId},mr_user_id.eq.${userId}`).limit(5000)
    const ids = (mine ?? []).map((d: any) => d.id as string)
    const tiles: RoleTile[] = []
    if (ids.length) {
      if (can('settlements.verify_asm') || can('settlements.verify_mr')) {
        const toConfirm = (await mapPool(chunk(ids, 150), 4, part => count(head('settlements').eq('status', 'pending_verification').in('doctor_id', part)))).reduce((a, b) => a + b, 0)
        tiles.push({ l: 'To confirm', v: toConfirm, s: 'settlements for your doctors', k: '#6366f1', href: `${base}/settlements?status=pending_verification` })
        const { data: dis } = await sb.from('settlement_approvals').select('settlement_id').eq('org_id', org).eq('user_id', userId).eq('decision', 'discrepancy').limit(500)
        const sids = [...new Set((dis ?? []).map((r: any) => r.settlement_id as string))]
        const back = sids.length ? (await mapPool(chunk(sids, 150), 4, part => count(head('settlements').eq('status', 'draft').in('id', part)))).reduce((a, b) => a + b, 0) : 0
        tiles.push({ l: 'Sent back', v: back, s: 'you reported a discrepancy; being corrected', k: '#f59e0b', href: `${base}/settlements?status=draft` })
      }
      if (can('doctors.view')) tiles.push({ l: 'My doctors', v: ids.length, s: 'assigned to you', k: '#14b8a6', href: `${base}/doctors` })
    }
    if (can('doctors.view')) {
      const none = await count(head('doctors').or('asm_user_id.is.null,mr_user_id.is.null'))
      tiles.push({ l: 'Doctors without MR / ASM', v: none, s: 'no one is assigned to verify', k: '#ec4899', href: `${base}/doctors` })
    }
    if (tiles.length) out.push({ name: 'Your doctors', note: 'Settlements and doctors you are responsible for', tiles })
  }

  // Finance.
  {
    const tiles: RoleTile[] = []
    if (can('settlements.authorise_payment')) tiles.push({ l: 'To authorise', v: await count(head('settlements').eq('status', 'approved').is('authorised_by', null)), s: 'approved, payment not yet authorised', k: '#f59e0b', href: `${base}/settlements?status=approved` })
    if (can('settlements.record_payment')) tiles.push({ l: 'Ready to pay', v: await count(head('settlements').eq('status', 'approved').not('authorised_by', 'is', null)), s: 'authorised, not yet paid', k: '#22c55e', href: `${base}/settlements?status=approved` })
    if (can('advances.approve')) tiles.push({ l: 'Advances pending', v: await count(head('advances').eq('status', 'pending')), s: 'waiting for approval', k: '#6366f1', href: `${base}/advances` })
    if (can('settlements.approve')) tiles.push({ l: 'Adjustments pending', v: await count(head('manual_adjustments').eq('status', 'pending')), s: 'manual changes to approve', k: '#ec4899', href: `${base}/inbox` })
    if (tiles.length) out.push({ name: 'Finance', note: 'Payments and money approvals', tiles })
  }

  // Compliance / admin.
  {
    const tiles: RoleTile[] = []
    if (can('mappings.approve')) tiles.push({ l: 'Mappings to approve', v: await count(head('doctor_pharmacy_map').eq('status', 'proposed')), s: 'doctor to chemist links', k: '#6366f1', href: `${base}/inbox` })
    if (can('rules.approve')) tiles.push({ l: 'Rule versions', v: await count(head('rule_versions').eq('status', 'pending')), s: 'waiting for approval', k: '#f59e0b', href: `${base}/inbox` })
    if (can('commitments.approve')) tiles.push({ l: 'Commitments', v: await count(head('commitments').eq('status', 'pending')), s: 'waiting for approval', k: '#14b8a6', href: `${base}/inbox` })
    if (can('statements.view')) tiles.push({ l: 'Failed statements', v: await count(head('statement_files').eq('status', 'failed')), s: 'need a retry or new upload', k: '#dc2626', href: `${base}/statements` })
    if (tiles.length) out.push({ name: 'Compliance and control', note: 'Approvals and problems that need an owner', tiles })
  }
  return out
}
