'use server'
import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const Def = z.object({
  id: z.string().uuid().optional(),
  pattern: z.string().trim().min(1).max(120),
  distributor_id: z.union([z.string().uuid(), z.literal('')]).optional().transform(v => v || null),
  kind: z.enum(['invoice', 'stock_sale']),
  value_basis: z.enum(['ptr', 'nrv', 'statement']).default('ptr'),
  period_mode: z.enum(['previous_month', 'current_month', 'from_filename', 'from_content', 'from_received_month']),
  autonomy: z.enum(['stage', 'read', 'extract']),
  allow_ai: z.enum(['on', 'off']).default('off'),
  position: z.coerce.number().int().min(1).max(9999).default(100),
})

// The upload card appears on the Statements page and on the Import agent page; the person returns to the page they were on.
const path = (slug: string, from?: string | null) => (from === 'agent' ? `/o/${slug}/agent?setup=defaults` : `/o/${slug}/statements`)

/** Adds or changes one of the signed-in person's own upload defaults. Row level security keeps each person's rows private. */
export async function saveUploadDefault(slug: string, fd: FormData) {
  const from = String(fd.get('from') ?? '')
  const path_ = path(slug, from)
  const { sb, org, user } = await loadOrg(slug, path_)
  try { await assertPerm(sb, org.id, 'statements.upload') } catch (e) { back(path_, 'error', (e as Error).message) }
  const p = Def.safeParse(fields(fd))
  if (!p.success) back(path_, 'error', 'Check the default: it needs a file name pattern, a type, a period rule and how far the agent goes.')
  const d = p.data
  if (d.pattern.replace(/[*|\s]/g, '').length < 2) back(path_, 'error', 'That pattern is too general. Use part of the file name, for example ABC*.')
  const row = { distributor_id: d.distributor_id, kind: d.kind, value_basis: d.kind === 'stock_sale' ? d.value_basis : 'ptr', period_mode: d.period_mode, autonomy: d.autonomy, allow_ai: d.allow_ai === 'on', position: d.position, pattern: d.pattern }
  const q = d.id
    ? sb.from('user_upload_defaults').update(row).eq('id', d.id).eq('org_id', org.id).eq('user_id', user.id)
    : sb.from('user_upload_defaults').insert({ ...row, org_id: org.id, user_id: user.id })
  const { error } = await q
  if (error) back(path_, 'error', friendly(error.message, { user_upload_defaults_org_id_user_id_pattern_key: 'You already have a default with that pattern.' }))
  revalidatePath(path_)
  back(path_, 'ok', d.id ? 'Default saved.' : 'Default added.')
}

export async function deleteUploadDefault(slug: string, id: string, from?: string) {
  const { sb, org, user } = await loadOrg(slug, path(slug, from))
  const { error } = await sb.from('user_upload_defaults').delete().eq('id', id).eq('org_id', org.id).eq('user_id', user.id)
  if (error) back(path(slug, from), 'error', friendly(error.message))
  back(path(slug, from), 'ok', 'Default removed.')
}
