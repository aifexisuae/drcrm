import { APP_NAME } from '@/lib/brand'
import 'server-only'

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))

function senderAddress(): string {
  if (process.env.EMAIL_FROM_ADDRESS) return process.env.EMAIL_FROM_ADDRESS
  const m = process.env.EMAIL_FROM?.match(/<([^>]+)>/)
  return m?.[1] ?? process.env.EMAIL_FROM ?? 'onboarding@resend.dev'
}

/** Sends through Resend. `fromName` is the display name (e.g. the organisation), the address is one verified domain address. */
export async function sendEmail(to: string, subject: string, text: string, opts?: { fromName?: string; button?: { label: string; url: string }; idempotencyKey?: string }): Promise<{ ok: boolean; error?: string }> {
  const key = process.env.RESEND_API_KEY
  if (!key) return { ok: false, error: 'RESEND_API_KEY not configured' }
  const name = (opts?.fromName ?? APP_NAME).replace(/[<>",\r\n]/g, '').slice(0, 80) || APP_NAME
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2937;max-width:520px">`
    + text.split('\n\n').map(p => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('')
    + (opts?.button ? `<p><a href="${esc(opts.button.url)}" style="display:inline-block;background:#233876;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${esc(opts.button.label)}</a></p><p style="font-size:12px;color:#6b7280">If the button does not work, copy this link into your browser:<br>${esc(opts.button.url)}</p>` : '')
    + `</div>`
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(opts?.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {}) },
    body: JSON.stringify({ from: `${name} <${senderAddress()}>`, to: [to], subject, text: opts?.button ? `${text}\n\n${opts.button.url}` : text, html }),
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) return { ok: false, error: `Resend ${res.status}: ${(await res.text()).slice(0, 200)}` }
  return { ok: true }
}
