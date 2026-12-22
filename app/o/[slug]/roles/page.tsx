import Link from 'next/link'
import { mrLoginOn } from '@/lib/workflow'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { createRole, savePermissions, deleteRole } from './actions'
import { Submit } from '@/components/Submit'

export default async function Roles({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/roles`)
  requirePerm(ctx, 'roles.view')
  const manage = can(ctx, 'roles.manage')
  const [{ data: roles }, { data: perms }, { data: counts }] = await Promise.all([
    ctx.sb.from('roles').select('id,name,description,is_system').eq('org_id', ctx.org.id).order('name'),
    ctx.sb.from('permissions').select('key,module,label,description,sort').order('sort'),
    ctx.sb.from('memberships').select('role_id').eq('org_id', ctx.org.id),
  ])
  const sel = roles?.find(r => r.id === sp.role) ?? roles?.[0]
  const { data: rp } = sel ? await ctx.sb.from('role_permissions').select('permission_key').eq('role_id', sel.id) : { data: [] }
  const granted = new Set((rp ?? []).map(x => x.permission_key))
  const shownPerms = (perms ?? []).filter(p => mrLoginOn(ctx.org) || p.key !== 'settlements.verify_mr')   // no "Verify as MR" while MR approval is off
  const mods = [...new Set(shownPerms.map(p => p.module))]
  const users = (id: string) => (counts ?? []).filter(c => c.role_id === id).length
  return (
    <main>
      <h1>Roles & permissions</h1>
      <p className="sub">Define what each role can do. You can only grant permissions you hold yourself.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="split">
        <div className="card">
          <div className="rolelist">
            {roles?.map(r => <Link key={r.id} href={`/o/${slug}/roles?role=${r.id}`} className={r.id === sel?.id ? 'on' : ''}>{r.name}{r.is_system && <span className="chip">system</span>} <small>{users(r.id)} users</small></Link>)}
          </div>
          {manage && (
            <form className="stack" action={createRole.bind(null, slug)}>
              <label className="lbl">New role<input className="fld" name="name" required minLength={2} maxLength={60} /></label>
              <label className="lbl">Description<input className="fld" name="description" maxLength={300} /></label>
              <Submit className="btn pri">Create role</Submit>
            </form>
          )}
        </div>
        {sel && (
          <form className="card" action={savePermissions.bind(null, slug, sel.id)}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div><h2>{sel.name}</h2><p className="sub">{sel.description || 'No description'}</p></div>
              {manage && <Submit className="btn pri">Save permissions</Submit>}
            </div>
            {mods.map(mod => (
              <fieldset key={mod} className="permgrp"><legend>{mod}</legend>
                {shownPerms.filter(p => p.module === mod).map(p => (
                  <label key={p.key} className="perm">
                    <input type="checkbox" name="perm" value={p.key} defaultChecked={granted.has(p.key)} disabled={!manage} />
                    <span><b>{p.label}</b><small> {p.description}</small></span>
                  </label>
                ))}
              </fieldset>
            ))}
            {manage && !sel.is_system && (
              <Submit className="btn danger"  formAction={deleteRole.bind(null, slug, sel.id)} formNoValidate>Delete role</Submit>
            )}
          </form>
        )}
      </div>
    </main>
  )
}
