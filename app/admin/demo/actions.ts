'use server'
import { z } from 'zod'
import { APP_NAME } from '@/lib/brand'
import { back, requirePlatformAdmin } from '@/lib/auth'
import { sendEmail } from '@/lib/notify'
import { DEMO_CONTACT_EMAIL } from '@/lib/demo/public-page'

export async function addGuest(formData: FormData) {
  const { sb } = await requirePlatformAdmin()
  const p = z.object({ email: z.string().trim().toLowerCase().email().max(254), company: z.string().trim().max(120).default('') }).safeParse(Object.fromEntries(formData))
  if (!p.success) back('/admin/demo', 'error', 'Enter a valid email address.')
  const { error } = await sb.rpc('platform_demo_add', { p_email: p.data.email, p_company: p.data.company })
  if (error) back('/admin/demo', 'error', error.message)
  if (formData.get('invite') !== 'on') back('/admin/demo', 'ok', `${p.data.email} can now open the demo. No email was sent.`)
  const url = `${(process.env.NEXT_PUBLIC_SITE_URL ?? '').replace(/\/$/, '')}/demo`
  const sent = await sendEmail(p.data.email, `Your ${APP_NAME} product demo`,
    `You are invited to see ${APP_NAME}, in seven short videos of the real application.\n\nOpen the demo with the button below and enter this email address. We will send you a 6-digit code to open it.\n\nQuestions? Write to ${DEMO_CONTACT_EMAIL}.`,
    { button: { label: 'Open the demo', url } }).catch(() => ({ ok: false, error: 'the email service did not answer' }))
  if (!sent.ok) back('/admin/demo', 'error', `${p.data.email} can open the demo, but the invitation email failed: ${sent.error}`)
  back('/admin/demo', 'ok', `Invitation sent to ${p.data.email}.`)
}

export async function removeGuest(id: string) {
  const { sb } = await requirePlatformAdmin()
  const { data, error } = await sb.rpc('platform_demo_remove', { p_id: id })
  if (error) back('/admin/demo', 'error', error.message)
  back('/admin/demo', 'ok', `${data} can no longer open the demo.`)
}
