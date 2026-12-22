import { requirePlatformAdmin } from '@/lib/auth'
import { billMonth, loadBilling } from '@/lib/billing/data'
import { csvResponse } from '@/lib/csv'

export async function GET(req: Request) {
  const { sb } = await requirePlatformAdmin()
  const month = billMonth(new URL(req.url).searchParams.get('month'))
  const { orgs, bills } = await loadBilling(sb, month)
  return csvResponse(`bills-${month.slice(0, 7)}.csv`, [
    ['Month', 'Organisation', 'Status', 'Currency', 'Active doctors', 'Statements', 'Before tax', 'Tax', 'Total', 'Due date', 'Payment reference'],
    ...bills.map(b => [month.slice(0, 7), orgs.find(o => o.org_id === b.org_id)?.name ?? b.org_id, b.status, b.currency, b.doctors, b.statements, b.subtotal, b.tax, b.total, b.due_date, b.paid_ref]),
  ])
}
