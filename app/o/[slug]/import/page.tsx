import { loadOrg, can } from '@/lib/auth'
import ImportForm from './form'
import UndoButton from './undo'

export const maxDuration = 300

export default async function ImportPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/import`)
  const allowed = ([can(ctx, 'distributors.manage') && 'distributors', can(ctx, 'doctors.manage') && 'hqs', can(ctx, 'doctors.manage') && 'territories', can(ctx, 'mrs.manage') && 'mrs', can(ctx, 'products.manage') && 'productmrs', can(ctx, 'doctors.manage') && 'doctormrs', can(ctx, 'mrs.manage') && 'mrtargets', can(ctx, 'doctors.manage') && 'doctors', can(ctx, 'pharmacies.manage') && 'pharmacies', can(ctx, 'pharmacies.manage') && 'chemistcodes', can(ctx, 'pharmacies.manage') && 'mappings', can(ctx, 'products.manage') && 'products'].filter(Boolean)) as ('doctors' | 'pharmacies' | 'mappings' | 'distributors' | 'products' | 'chemistcodes' | 'hqs' | 'territories' | 'mrs' | 'productmrs' | 'doctormrs' | 'mrtargets')[]
  const canUndo = can(ctx, 'doctors.manage')
  const { data: batches } = canUndo
    ? await ctx.sb.from('import_batches').select('id,kind,file_name,created_ids,created_at,undone_at').eq('org_id', ctx.org.id).order('created_at', { ascending: false }).limit(10)
    : { data: null }
  return (
    <main>
      <h1>Bulk import</h1>
      <p className="sub">Load your master data from a spreadsheet. Import in this order: distributors, HQ / Cities, doctors, chemists, then mappings. Every file is checked row by row; rows with problems are skipped and listed, and the rest are imported. Mappings come in as proposals, so the second-person approval still applies.</p>
      {!allowed.length ? <div className="card"><div className="empty">You do not have permission to import data.</div></div> : (
        <>
          <div className="card">
            <h2>Templates</h2>
            <p>
              {allowed.includes('distributors') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=distributors`}>Distributors template</a>{' '}</>}
              {allowed.includes('territories') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=territories`}>Areas template</a>{' '}</>}
              {allowed.includes('mrtargets') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=mrtargets`}>MR targets template</a>{' '}</>}
              {allowed.includes('productmrs') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=productmrs`}>Product to MR template</a>{' '}</>}
              {allowed.includes('doctormrs') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=doctormrs`}>Doctor to MR template</a>{' '}</>}
              {allowed.includes('mrs') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=mrs`}>MRs template</a>{' '}</>}
              {allowed.includes('hqs') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=hqs`}>HQ / Cities template</a>{' '}</>}
              {allowed.includes('doctors') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=doctors`}>Doctors template</a>{' '}</>}
              {allowed.includes('pharmacies') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=pharmacies`}>Chemists template</a>{' '}<a className="btn sm" href={`/o/${slug}/import/template?kind=chemistcodes`}>Chemist codes template</a>{' '}<a className="btn sm" href={`/o/${slug}/import/template?kind=mappings`}>Mappings template</a></>}
              {allowed.includes('products') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=products`}>Products and prices template</a>{' '}</>}
            </p>
            <p style={{ marginTop: -6 }}>
              <small className="muted">Existing records, with their codes (to copy into the Mappings file, or to edit and upload again): </small>
              {allowed.includes('doctors') && <><a className="btn sm" href={`/o/${slug}/doctors/export`}>Download current doctors</a>{' '}</>}
              {allowed.includes('pharmacies') && <><a className="btn sm" href={`/o/${slug}/pharmacies/export`}>Download current chemists</a>{' '}</>}
              {allowed.includes('mrs') && <><a className="btn sm" href={`/o/${slug}/import/export?kind=mrs`}>Download current MRs</a>{' '}</>}
              {allowed.includes('productmrs') && <><a className="btn sm" href={`/o/${slug}/import/export?kind=productmrs`}>Download Product to MR links</a>{' '}</>}
              {allowed.includes('doctormrs') && <><a className="btn sm" href={`/o/${slug}/import/export?kind=doctormrs`}>Download Doctor to MR links</a>{' '}</>}
              {allowed.includes('mrtargets') && <a className="btn sm" href={`/o/${slug}/import/export?kind=mrtargets`}>Download MR targets</a>}
            </p>
            <ul>
              <li><b>HQ / Cities</b>: load this list first. A doctor’s HQ / City must be one of the names in it (spelling and capital letters do not matter). Upload it again with new names at any time; names already in the list are skipped.</li>
              <li><b>Doctor code</b>: if the code is in the file and the doctor exists, that doctor is <b>updated</b> with the values in the row (empty cells are left as they are). If the code is not found, or the cell is blank, a <b>new doctor</b> is created (a blank code gets the next DR-number). A blank-code row whose name, Area and HQ / City already exist is skipped, so uploading the same file twice does not duplicate doctors. Area and HQ / City are required on every row. Chemist and product codes are optional; blank ones are numbered (PH-0001…). Mappings refer to doctors and chemists by code.</li>
              <li><b>Chemist codes</b>: the distributor’s own code for a chemist (the number printed in the distributor’s statement). Import them after chemists and distributors; statement lines are then matched by this code first. In Mappings you may give Distributor + Chemist code instead of a Chemist code.</li>
              <li><b>Doctors</b>: ASM email (optional) links the doctor to that login when the email belongs to a user here; any other email is ignored and the row is still imported. Doctors are linked to MRs with the MR links file below. Old files that still have MR name or MR email columns are still accepted.</li>
              <li><b>Chemists</b>: put other spellings in Aliases, separated by semicolons. They are used to match distributor statements. A code already in the system <b>updates</b> that chemist with the filled cells (blank cells are left as they are; new aliases are added), so you can download, edit and upload again.</li>
              <li><b>MRs, MR targets and links</b>: use the Download buttons, edit the file and upload it back. An MR code or a target (MR, product, month) already there is updated. For Product to MR and Doctor to MR links, put a date in <b>Valid to</b> on an existing row to end that link; a blank Valid to leaves it as it is. Add rows to start new links.</li>
              <li><b>Products</b>: NRV and PTR per unit. Importing the same code again with a new Valid from date adds a new price version; old prices are kept. Leave Valid from blank for “always”.</li>
              <li><b>Dates</b> as 2026-07-01 or 01/07/2026. Up to 5,000 rows per file.</li>
            </ul>
          </div>
          <ImportForm slug={slug} allowed={allowed} />
          {!!batches?.length && (
            <div className="card">
              <h2>Recent imports</h2>
              <p className="sub">New doctors and new HQ / Cities that an import created can be undone here, as long as nothing else uses them yet. Changes to existing doctors are not undone.</p>
              <div className="scroll"><table>
                <thead><tr><th>When</th><th>What</th><th>File</th><th>New records</th><th></th></tr></thead>
                <tbody>{batches.map(b => (
                  <tr key={b.id}>
                    <td>{new Date(b.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })} IST</td>
                    <td>{b.kind === 'doctors' ? 'Doctors' : 'HQ / Cities'}</td>
                    <td>{b.file_name}</td>
                    <td>{(b.created_ids as string[]).length}</td>
                    <td>{b.undone_at ? <span className="muted">Undone</span> : <UndoButton slug={slug} batchId={b.id} count={(b.created_ids as string[]).length} what={b.kind === 'doctors' ? 'doctor(s)' : 'HQ / City name(s)'} />}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            </div>
          )}
        </>
      )}
    </main>
  )
}
