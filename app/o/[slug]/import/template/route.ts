import { loadOrg } from '@/lib/auth'
import { templateCsv, type Kind } from '@/lib/import/rows'

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  await loadOrg(slug, `/o/${slug}/import`)
  const kind = new URL(req.url).searchParams.get('kind') as Kind
  if (!['doctors', 'pharmacies', 'mappings', 'distributors', 'products', 'chemistcodes', 'hqs', 'territories', 'mrs', 'productmrs', 'doctormrs', 'mrtargets'].includes(kind)) return new Response('Unknown template', { status: 400 })
  return new Response(templateCsv(kind), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${kind === 'pharmacies' ? 'chemists' : kind === 'hqs' ? 'hq-cities' : kind}-template.csv"` } })
}
