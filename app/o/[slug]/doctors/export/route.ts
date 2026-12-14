import { loadOrg, requirePerm } from '@/lib/auth'
import { csvResponse } from '@/lib/csv'
import { pageAllWaves } from '@/lib/parallel'
import { doctorExport, exportName, type DoctorRow } from '@/lib/export/rows'

// Downloads the doctors you can see (all, or the current search / filters) as a CSV that opens in Excel. Read-only.
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/doctors`)
  requirePerm(ctx, 'doctors.view')
  const sp = new URL(req.url).searchParams
  const term = String(sp.get('q') ?? '').trim().replace(/[%,()*\\]/g, ' ').slice(0, 80)
  const status = sp.get('status') === 'active' || sp.get('status') === 'inactive' ? sp.get('status') : ''
  const territory = String(sp.get('territory') ?? '').slice(0, 120)
  const hq = String(sp.get('hq') ?? '').slice(0, 120)
  const COLS = 'code,name,specialty,territory,hq,scheme,country,mr_name,cleared_till,settlement_cycle,mr_user_id,asm_user_id'
  const docs = await pageAllWaves<DoctorRow>((a, b) => {
    let q = ctx.sb.from('doctors').select(COLS).eq('org_id', ctx.org.id)
    for (const w of term.split(/\s+/).filter(Boolean).slice(0, 5)) q = q.or(`name.ilike.%${w}%,code.ilike.%${w}%,territory.ilike.%${w}%,hq.ilike.%${w}%,specialty.ilike.%${w}%`)
    if (status) q = q.eq('active', status === 'active')
    if (territory) q = q.eq('territory', territory)
    if (hq) q = q.eq('hq', hq)
    return q.order('code').order('id').range(a, b)
  })
  const { data: mem } = await ctx.sb.from('memberships').select('user_id,profile:profiles!memberships_user_id_fkey(email)').eq('org_id', ctx.org.id)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const emailOf = new Map((mem ?? []).map(m => [m.user_id as string, String((m as any).profile?.email ?? '')]))
  return csvResponse(exportName('doctors'), doctorExport(docs, emailOf))
}
