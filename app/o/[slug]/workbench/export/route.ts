import { loadOrg, requirePerm, can } from '@/lib/auth'
import { csvResponse } from '@/lib/csv'
import { loadWorkbench } from '@/lib/workbench/load'
import { applyFilters, sortItems, toRows } from '@/lib/workbench/items'
import { parseQuery } from '@/lib/workbench/query'

// Downloads what the workbench is showing (with the same filters) as a CSV. Read-only; each source is included only if the person may see it.
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/workbench`)
  if (!(can(ctx, 'exceptions.view') || can(ctx, 'statements.view') || can(ctx, 'settlements.view'))) requirePerm(ctx, 'exceptions.view')
  const sp = Object.fromEntries(new URL(req.url).searchParams)
  const q = parseQuery(sp, new Date().toISOString().slice(0, 10), String(ctx.org.country))
  const { items } = await loadWorkbench(ctx)
  const rows = sortItems(applyFilters(items, q.filters), q.sort)
  return csvResponse(`workbench-${new Date().toISOString().slice(0, 10)}.csv`, toRows(rows, Date.now()))
}
