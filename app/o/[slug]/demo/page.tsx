import { loadOrg, requirePerm } from '@/lib/auth'

export default async function Demo({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/demo`)
  requirePerm(ctx, 'demo.view')
  return (
    <main>
      <h1>Guided demo</h1>
      <p className="sub">A narrated, self-playing walkthrough of the whole process, from set-up to payment. It uses sample data only and never touches your real records.</p>
      <div className="card">
        <h2>What you will see</h2>
        <p className="sub">Each person signs in in turn: administrator, finance, area manager, medical representative and compliance. Every spoken line is also shown on screen.</p>
        <p className="sub">Allow about 10 minutes. Sound needs a browser with speech support. Edge or Chrome gives the best voices.</p>
        <p><a className="btn primary" href={`/o/${slug}/demo/play`} target="_blank" rel="noopener">Start the demo</a></p>
      </div>
    </main>
  )
}
