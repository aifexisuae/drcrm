'use server'
import { mrLoginOn } from '@/lib/workflow'
import { z } from 'zod'
import { loadOrg, assertPerm, back } from '@/lib/auth'

const Name = z.string().trim().min(2).max(60)

export async function createRole(slug: string, formData: FormData) {
  const path = `/o/${slug}/roles`
  const { sb, org } = await loadOrg(slug, path)
  const name = Name.safeParse(formData.get('name'))
  if (!name.success) back(path, 'error', 'Role name must be 2 to 60 characters.')
  const { data, error } = await sb.from('roles').insert({ org_id: org.id, name: name.data, description: String(formData.get('description') ?? '').slice(0, 300) }).select('id').single()
  if (error) back(path, 'error', error.message.includes('duplicate') ? 'A role with that name exists.' : error.message)
  back(`${path}?role=${data.id}`, 'ok', 'Role created. Choose its permissions.')
}

export async function savePermissions(slug: string, roleId: string, formData: FormData) {
  const path = `/o/${slug}/roles?role=${roleId}`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'roles.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const wanted = new Set(formData.getAll('perm').map(String))
  const { data: valid } = await sb.from('permissions').select('key')
  const all = new Set((valid ?? []).map(p => p.key))
  const keys = [...wanted].filter(k => all.has(k))
  const { data: cur } = await sb.from('role_permissions').select('permission_key').eq('role_id', roleId).eq('org_id', org.id)
  const have = new Set((cur ?? []).map(c => c.permission_key))
  const add = keys.filter(k => !have.has(k)), del = [...have].filter(k => !wanted.has(k) && !(k === 'settlements.verify_mr' && !mrLoginOn(org)))   // the MR right is hidden (not offered) while MR approval is off, so saving must not drop it
  // Removals first so a failed grant (no escalation) never leaves a role with more than intended.
  if (del.length) { const { error } = await sb.from('role_permissions').delete().eq('role_id', roleId).eq('org_id', org.id).in('permission_key', del); if (error) back(path, 'error', error.message) }
  if (add.length) { const { error } = await sb.from('role_permissions').insert(add.map(k => ({ role_id: roleId, org_id: org.id, permission_key: k }))); if (error) back(path, 'error', error.message) }
  await sb.rpc('log_event', { p_org: org.id, p_action: 'role.permissions_changed', p_entity: 'role', p_entity_id: roleId, p_details: { added: add, removed: del } })
  back(path, 'ok', 'Permissions saved.')
}

export async function deleteRole(slug: string, roleId: string) {
  const path = `/o/${slug}/roles`
  const { sb, org } = await loadOrg(slug, path)
  const { error } = await sb.from('roles').delete().eq('id', roleId).eq('org_id', org.id)
  if (error) back(path, 'error', error.message.includes('foreign key') ? 'Role is still assigned to users.' : error.message)
  back(path, 'ok', 'Role deleted.')
}
