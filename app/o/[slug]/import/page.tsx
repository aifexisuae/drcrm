import { loadOrg, can } from '@/lib/auth'
import ImportForm from './form'

export const maxDuration = 300

export default async function ImportPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/import`)
  const allowed = ([can(ctx, 'distributors.manage') && 'distributors', can(ctx, 'doctors.manage') && 'hqs', can(ctx, 'doctors.manage') && 'doctors', can(ctx, 'pharmacies.manage') && 'pharmacies', can(ctx, 'pharmacies.manage') && 'chemistcodes', can(ctx, 'pharmacies.manage') && 'mappings', can(ctx, 'products.manage') && 'products'].filter(Boolean)) as ('doctors' | 'pharmacies' | 'mappings' | 'distributors' | 'products' | 'chemistcodes' | 'hqs')[]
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
              {allowed.includes('hqs') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=hqs`}>HQ / Cities template</a>{' '}</>}
              {allowed.includes('doctors') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=doctors`}>Doctors template</a>{' '}</>}
              {allowed.includes('pharmacies') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=pharmacies`}>Chemists template</a>{' '}<a className="btn sm" href={`/o/${slug}/import/template?kind=chemistcodes`}>Chemist codes template</a>{' '}<a className="btn sm" href={`/o/${slug}/import/template?kind=mappings`}>Mappings template</a></>}
              {allowed.includes('products') && <><a className="btn sm" href={`/o/${slug}/import/template?kind=products`}>Products and prices template</a></>}
            </p>
            <ul>
              <li><b>HQ / Cities</b>: load this list first. A doctor’s HQ / City must be one of the names in it (spelling and capital letters do not matter). Upload it again with new names at any time; names already in the list are skipped.</li>
              <li><b>Doctor code</b>: if the code is in the file and the doctor exists, that doctor is <b>updated</b> with the values in the row (empty cells are left as they are). If the code is not found, or the cell is blank, a <b>new doctor</b> is created (a blank code gets the next DR-number). A blank-code row whose name, Territory and HQ / City already exist is skipped, so uploading the same file twice does not duplicate doctors. Territory and HQ / City are required on every row. Chemist and product codes are optional; blank ones are numbered (PH-0001…). Mappings refer to doctors and chemists by code.</li>
              <li><b>Chemist codes</b>: the distributor’s own code for a chemist (the number printed in the distributor’s statement). Import them after chemists and distributors; statement lines are then matched by this code first. In Mappings you may give Distributor + Chemist code instead of a Chemist code.</li>
              <li><b>Doctors</b>: MR name is plain text, so doctors can be loaded before the MR has a login. MR and ASM email (optional) link to a user.</li>
              <li><b>Chemists</b>: put other spellings in Aliases, separated by semicolons. They are used to match distributor statements.</li>
              <li><b>Products</b>: NRV and PTR per unit. Importing the same code again with a new Valid from date adds a new price version; old prices are kept. Leave Valid from blank for “always”.</li>
              <li><b>Dates</b> as 2026-07-01 or 01/07/2026. Up to 5,000 rows per file.</li>
            </ul>
          </div>
          <ImportForm slug={slug} allowed={allowed} />
        </>
      )}
    </main>
  )
}
