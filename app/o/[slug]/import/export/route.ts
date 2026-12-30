import { loadOrg, requirePerm } from '@/lib/auth'
import { csvResponse } from '@/lib/csv'
import { pageAllWaves } from '@/lib/parallel'
import { exportName } from '@/lib/export/rows'
import { mrExport, linkExport, targetExport, type MrRow, type LinkRow, type TargetRow } from '@/lib/export/mr-rows'

const VIEW = { mrs: 'mrs.view', productmrs: 'products.view', doctormrs: 'doctors.view', mrtargets: 'mrs.view' } as const
type K = keyof typeof VIEW

// Downloads the current MR lists in the import template's own columns, so the file can be edited and uploaded back. Read-only.
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const kind = new URL(req.url).searchParams.get('kind') as K
  if (!(kind in VIEW)) return new Response('Unknown download', { status: 400 })
  const ctx = await loadOrg(slug, `/o/${slug}/import`)
  requirePerm(ctx, VIEW[kind])
  const { sb, org } = ctx
  const mrs = await pageAllWaves<MrRow>((a, b) => sb.from('mrs').select('id,code,name,joined_on,left_on').eq('org_id', org.id).order('code').order('id').range(a, b))
  const mrCode = new Map(mrs.map(m => [m.id, m.code]))

  if (kind === 'mrs') {
    const links = await pageAllWaves<{ mr_id: string; territory: { name: string } | { name: string }[] | null }>((a, b) => sb.from('mr_hqs').select('mr_id,territory:hq_cities(name)').eq('org_id', org.id).is('valid_to', null).order('id').range(a, b) as never)
    const of = new Map<string, string[]>()
    for (const l of links) { const t = Array.isArray(l.territory) ? l.territory[0] : l.territory; if (t) of.set(l.mr_id, [...(of.get(l.mr_id) ?? []), t.name]) }
    return csvResponse(exportName('mrs'), mrExport(mrs, of))
  }
  if (kind === 'productmrs' || kind === 'doctormrs') {
    const isP = kind === 'productmrs'
    const owners = await pageAllWaves<{ id: string; code: string }>((a, b) => sb.from(isP ? 'products' : 'doctors').select('id,code').eq('org_id', org.id).order('id').range(a, b))
    const oc = new Map(owners.map(o => [o.id, o.code]))
    const col = isP ? 'product_id' : 'doctor_id'
    const rows = await pageAllWaves<Record<string, string | null>>((a, b) => sb.from(isP ? 'product_mrs' : 'doctor_mrs').select(`${col},mr_id,valid_from,valid_to`).eq('org_id', org.id).order('valid_from').order('id').range(a, b) as never)
    const out: LinkRow[] = rows.map(r => ({ owner_code: oc.get(String(r[col])) ?? '', mr_code: mrCode.get(String(r.mr_id)) ?? '', valid_from: String(r.valid_from), valid_to: r.valid_to }))
    // The MR file reads MR by MR, so keep each MR's products together.
    if (isP) out.sort((a, b) => a.mr_code.localeCompare(b.mr_code) || a.owner_code.localeCompare(b.owner_code) || a.valid_from.localeCompare(b.valid_from))
    return csvResponse(exportName(isP ? 'product-mr-links' : 'doctor-mr-links'), linkExport(kind, out))
  }
  const prods = await pageAllWaves<{ id: string; code: string }>((a, b) => sb.from('products').select('id,code').eq('org_id', org.id).order('id').range(a, b))
  const pc = new Map(prods.map(p => [p.id, p.code]))
  const t = await pageAllWaves<{ mr_id: string; product_id: string; month: string; target_value: string | null; target_qty: string | null }>((a, b) => sb.from('mr_targets').select('mr_id,product_id,month,target_value,target_qty').eq('org_id', org.id).order('month').order('id').range(a, b))
  const out: TargetRow[] = t.map(r => ({ mr_code: mrCode.get(r.mr_id) ?? '', product_code: pc.get(r.product_id) ?? '', month: r.month, target_value: r.target_value, target_qty: r.target_qty }))
  return csvResponse(exportName('mr-targets'), targetExport(out))
}
