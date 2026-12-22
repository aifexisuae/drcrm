'use client'
import { useState } from 'react'
import { STEPS, PRESETS, type Setting, type StepKey } from '@/lib/workflow'


type Role = { id: string; name: string }

export function WorkflowForm({ initial, roles, currency, canManage, action, mrLogin = false }: {
  mrLogin?: boolean; initial: Record<StepKey, Setting>; roles: Role[]; currency: string; canManage: boolean; action: (fd: FormData) => Promise<void>
}) {
  // Steps offered on screen: no country rule pack, and no MR step unless this organisation has MR login approval switched on.
  const SHOWN = STEPS.filter(s => !s.hidden && (s.key !== 'mr' || mrLogin))
  const [v, setV] = useState<Record<StepKey, Setting>>(initial)
  const set = (k: StepKey, patch: Partial<Setting>) => setV(p => ({ ...p, [k]: { ...p[k], ...patch } }))
  const preset = (n: 'strict' | 'standard' | 'lean') => setV(p => Object.fromEntries(STEPS.map(s => [s.key, { ...p[s.key], ...PRESETS[n][s.key] }])) as Record<StepKey, Setting>)
  const on = SHOWN.filter(s => v[s.key].enabled).length
  const multi = SHOWN.filter(s => v[s.key].enabled && v[s.key].approvals_required > 1).length
  const self = SHOWN.filter(s => v[s.key].enabled && v[s.key].allow_self_approval && !s.selfDefault).length
  const bothOff = !v.asm.enabled && !(mrLogin && v.mr.enabled)
  return (
    <form action={action}>
      <div className="row" style={{ alignItems: 'center', marginBottom: 12 }}>
        <span className="sub" style={{ margin: 0 }}>Start from a preset, then adjust any row.</span>
        {canManage && (['strict', 'standard', 'lean'] as const).map(n => <button key={n} type="button" className="btn sm" onClick={() => preset(n)}>{n[0].toUpperCase() + n.slice(1)}</button>)}
      </div>
      <div className="card scroll">
        <table>
          <thead><tr><th>Step</th><th>Check</th><th>Approvals</th><th>Who can approve</th><th>Maker may approve</th><th>Check applies above ({currency})</th></tr></thead>
          <tbody>
            {SHOWN.map(s => {
              const r = v[s.key]; const dis = !canManage
              return (
                <tr key={s.key} style={r.enabled ? undefined : { opacity: 0.6 }}>
                  <td><b>{s.label}</b><div className="sub" style={{ margin: 0, fontSize: 12 }}>{s.help}</div></td>
                  <td>{s.locked
                    ? <span className="chip" title="Payment authorisation cannot be switched off">locked on</span>
                    : <label><input type="checkbox" name={`${s.key}_enabled`} checked={r.enabled} disabled={dis} onChange={e => set(s.key, { enabled: e.target.checked })} aria-label={`Require check for ${s.label}`} /></label>}</td>
                  <td>{s.single
                    ? <span className="sub" style={{ margin: 0 }}>1 person</span>
                    : <select className="fld" name={`${s.key}_approvals`} value={r.approvals_required} disabled={dis || !r.enabled} onChange={e => set(s.key, { approvals_required: Number(e.target.value) })} aria-label={`Approvals for ${s.label}`}>
                        <option value={1}>1 approver</option><option value={2}>2 approvers</option><option value={3}>3 approvers</option></select>}</td>
                  <td><select className="fld" name={`${s.key}_role`} value={r.approver_role_id ?? ''} disabled={dis || !r.enabled} onChange={e => set(s.key, { approver_role_id: e.target.value || null })} aria-label={`Role for ${s.label}`}>
                    <option value="">Anyone with permission ({s.perm})</option>
                    {roles.map(x => <option key={x.id} value={x.id}>{x.name} only</option>)}</select></td>
                  <td>{s.locked
                    ? <span className="chip" title="Payment must always be authorised by a third person">never</span>
                    : <select className="fld" name={`${s.key}_self`} value={r.allow_self_approval ? 'on' : ''} disabled={dis || !r.enabled} onChange={e => set(s.key, { allow_self_approval: e.target.value === 'on' })} aria-label={`Maker may approve ${s.label}`}>
                        <option value="">Blocked</option><option value="on">Allowed</option></select>}</td>
                  <td>{s.amount
                    ? <input className="fld" type="number" min={0} step={1000} name={`${s.key}_threshold`} value={r.threshold_amount} disabled={dis || !r.enabled} onChange={e => set(s.key, { threshold_amount: Number(e.target.value) })} title={`0 means the check always applies. Otherwise it applies when the ${s.amount} is above this.`} aria-label={`Threshold for ${s.label}`} />
                    : <span className="sub" style={{ margin: 0 }}>n/a</span>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {/* Disabled controls are not submitted, so mirror the state in hidden fields. */}
      {SHOWN.map(s => { const r = v[s.key]; return (
        <span key={s.key}>
          {(!canManage || !r.enabled) && <>
            {r.enabled && <input type="hidden" name={`${s.key}_enabled`} value="on" />}
            <input type="hidden" name={`${s.key}_approvals`} value={r.approvals_required} />
            {r.approver_role_id && <input type="hidden" name={`${s.key}_role`} value={r.approver_role_id} />}
            {r.allow_self_approval && <input type="hidden" name={`${s.key}_self`} value="on" />}
            <input type="hidden" name={`${s.key}_threshold`} value={r.threshold_amount} />
          </>}
        </span>) })}
      <div className="card" style={{ marginTop: 12 }}>
        {bothOff
          ? <span style={{ color: 'var(--bad, #b42318)' }}>Keep at least one of MR verification and ASM verification switched on.</span>
          : <span>{on} of {SHOWN.length} steps require a check. {multi} need more than one approver. {self ? `${self} allow the maker to approve their own work.` : 'The maker can never approve their own work except in the verification steps, as before.'} Payment authorisation stays with a third person.</span>}
      </div>
      {canManage && <div className="row" style={{ marginTop: 12 }}><button className="btn pri" type="submit" disabled={bothOff}>Save workflow</button></div>}
    </form>
  )
}
