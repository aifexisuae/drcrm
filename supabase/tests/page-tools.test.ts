import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('Back and Export PDF buttons', () => {
  const layout = readFileSync('app/o/[slug]/layout.tsx', 'utf8')
  const tools = readFileSync('components/PageTools.tsx', 'utf8')
  it('are on the shared page frame, so every page has them', () => {
    expect(layout).toContain('<BackButton slug={slug} />')
    expect(layout).toContain('<ExportPdfButton />')
  })
  it('Back stays inside the app and is hidden on the cockpit', () => {
    expect(tools).toContain('path === `/o/${slug}`')
    expect(tools).toContain('document.referrer')
    expect(tools).toContain('router.push(`/o/${slug}`)')
  })
  it('Export PDF opens the print box', () => {
    expect(tools).toContain('window.print()')
  })
  it('the buttons are hidden when printing (they live in the top bar)', () => {
    expect(readFileSync('app/globals.css', 'utf8')).toMatch(/@media print\{\.side,\.top/)
  })
})
