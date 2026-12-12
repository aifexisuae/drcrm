import { loadOrg, requirePerm } from '@/lib/auth'
import { csvResponse } from '@/lib/csv'
import { pageAllWaves } from '@/lib/parallel'
import { chemistExport, exportName, type ChemistRow } from '@/lib/export/rows'

// Downloads the chemists (all, or the current search) as a CSV that opens in Excel. Read-only.
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/pharmacies`)
  requirePerm(ctx, 'pharmacies.view')
  const term = String(new URL(req.url).searchParams.get('q') ?? '').trim().replace(/[%,()*\\]/g, ' ').slice(0, 80)
  const rows = await pageAllWaves<ChemistRow>((a, b) => {
    let q = ctx.sb.from('pharmacies').select('id,code,registered_name,trading_name,address,city,tax_id_type,tax_id').eq('org_id', ctx.org.id)
    for (const w of term.split(/\s+/).filter(Boolean).slice(0, 5)) q = q.or(`registered_name.ilike.%${w}%,trading_name.ilike.%${w}%,code.ilike.%${w}%,tax_id.ilike.%${w}%`)
    return q.order('code').order('id').range(a, b)
  })
  const als = await pageAllWaves<{ pharmacy_id: string; alias: string }>((a, b) => ctx.sb.from('pharmacy_aliases').select('pharmacy_id,alias').eq('org_id', ctx.org.id).order('id').range(a, b))
  const aliasesOf = new Map<string, string[]>()
  for (const a of als) aliasesOf.set(a.pharmacy_id, [...(aliasesOf.get(a.pharmacy_id) ?? []), a.alias])
  return csvResponse(exportName('chemists'), chemistExport(rows, aliasesOf))
}
