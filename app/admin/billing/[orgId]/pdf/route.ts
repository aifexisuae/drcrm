import { notFound } from 'next/navigation'
import { requirePlatformAdmin } from '@/lib/auth'
import { billMonth, loadBilling } from '@/lib/billing/data'
import { billPdf } from '@/lib/billing/pdf'

export async function GET(req: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params
  const { sb } = await requirePlatformAdmin()
  const month = billMonth(new URL(req.url).searchParams.get('month'))
  const { orgs, bills } = await loadBilling(sb, month)
  const org = orgs.find(o => o.org_id === orgId), bill = bills.find(b => b.org_id === orgId)
  if (!org || !bill) notFound()
  return new Response(Buffer.from(await billPdf(bill, org.name)), {
    headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="bill-${month.slice(0, 7)}-${orgId.slice(0, 8)}.pdf"`, 'Cache-Control': 'no-store' },
  })
}
