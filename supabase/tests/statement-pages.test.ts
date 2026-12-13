import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { anthropicBody, googleBody, readsPdfPages, wasTruncated } from '../../lib/ai/providers'
import { projectCostUsd, isDocumentPurpose } from '../../lib/ai/budget'
import { arithmeticDoubt, crossCheck, halve, pageRanges, doubtPrompt } from '../../lib/statements/vision'
import type { URow } from '../../lib/statements/unified'

const PROOF = ['CANARA PHARA UDUPI,GB PANTH ROAD',
  '26000730073952 14/11/26 | SLC WAT SOLUTION 10ML 5 1 | 247.62 | 309.52 1238.10',
  '26000730074605 17/11/26 | KEYZ SYNDENT BAR 75 GM 75GM 10 2 | 132.20 | 165.25 1322.00',
  '26000730076081 20/11/26 | NEGRIBEST CREAM 60GM 4 0 | 423.73 | 529.66 1694.92'].join('\n')
const row = (o: Partial<URow>): URow => ({ chemist: 'CANARA PHARA UDUPI', product: 'SLC WAT SOLUTION 10ML', qty: 5, free_qty: 1, rate: 247.62, amount: 1238.1, invoice_ref: '26000730073952', ...o })

describe('page input to the AI providers', () => {
  const msgs = [{ role: 'system' as const, content: 'sys' }, { role: 'user' as const, content: 'read', pdf: { base64: 'QUJD' } }]
  it('Anthropic gets the PDF as a document block before the text', () => {
    const b = anthropicBody('m', 100, msgs) as any
    expect(b.system).toBe('sys'); expect(b.messages).toHaveLength(1)
    expect(b.messages[0].content[0]).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'QUJD' } })
    expect(b.messages[0].content[1]).toEqual({ type: 'text', text: 'read' })
  })
  it('Google gets inline PDF data', () => {
    const b = googleBody(100, msgs) as any
    expect(b.contents[0].parts[0]).toEqual({ inlineData: { mimeType: 'application/pdf', data: 'QUJD' } })
  })
  it('plain messages are unchanged', () => {
    expect((anthropicBody('m', 5, [{ role: 'user', content: 'hi' }]) as any).messages[0]).toEqual({ role: 'user', content: 'hi' })
  })
  it('only providers that see pages are used for page reading', () => {
    expect(['anthropic', 'google'].every(p => readsPdfPages(p as never))).toBe(true)
    expect(['openrouter', 'openai'].some(p => readsPdfPages(p as never))).toBe(false)
  })
  it('page reading is a document purpose (the "documents" switch stops it) and its pages count towards the spend cap', () => {
    expect(isDocumentPurpose('statement_pages')).toBe(true)
    const cfg = { input_cost_per_mtok: 3, output_cost_per_mtok: 15, max_output_tokens: 1000 }
    expect(projectCostUsd([{ content: 'x' }], cfg, undefined, 15000)).toBeGreaterThan(projectCostUsd([{ content: 'x' }], cfg))
  })
  it('the router skips models that cannot read pages and never sends a PDF to them', () => {
    const src = readFileSync('lib/ai/router.ts', 'utf8')
    expect(src).toContain('readsPdfPages'); expect(src).toContain('This model cannot read PDF pages')
  })
})

describe('model order for page reading', () => {
  it('a paid model is tried first for page reads, even when the organisation is set to free-first', () => {
    const src = readFileSync('lib/ai/router.ts', 'utf8')
    expect(src).toContain("purpose.startsWith('statement_')")
    expect(src).toMatch(/chain\.filter\(c => c\.tier === 'paid'\), \.\.\.chain\.filter\(c => c\.tier === 'free'\)\]\n/)
  })
})

describe('batches and arithmetic', () => {
  it('splits pages into short batches', () => {
    expect(pageRanges(7, 5)).toEqual([{ from: 1, to: 5 }, { from: 6, to: 7 }]); expect(pageRanges(1)).toEqual([{ from: 1, to: 1 }]); expect(pageRanges(10, 5)).toHaveLength(2)
  })
  it('qty x rate must come to the amount', () => {
    expect(arithmeticDoubt(row({}))).toBe(false)
    expect(arithmeticDoubt(row({ qty: 6 }))).toBe(true)
    expect(arithmeticDoubt(row({ qty: null }))).toBe(false)
    expect(arithmeticDoubt(row({ qty: 0, amount: 0 }))).toBe(false)
  })
})

describe('cross-check: prove, go back to the pages, correct', () => {
  it('rows that are all proven need no second look', async () => {
    let asked = 0
    const r = await crossCheck([row({}), row({ product: 'KEYZ SYNDENT BAR 75 GM', qty: 10, free_qty: 2, rate: 132.2, amount: 1322, invoice_ref: '26000730074605' })], PROOF, async () => { asked++; return [] })
    expect(asked).toBe(0); expect(r.ok).toHaveLength(2); expect(r.doubted).toBe(0)
  })
  it('a misread quantity is sent back and the corrected row replaces it', async () => {
    const wrong = row({ qty: 6 })   // the page says 5
    let sent: URow[] = []
    const r = await crossCheck([wrong], PROOF, async d => { sent = d; return [row({})] })
    expect(sent).toHaveLength(1); expect(r.fixed).toBe(1)
    expect(r.ok).toHaveLength(1); expect(r.ok[0].qty).toBe(5); expect(r.unproven).toHaveLength(0)
  })
  it('if the second look still cannot prove it, the row keeps only its proven fields (nothing is guessed)', async () => {
    const r = await crossCheck([row({ qty: 6 })], PROOF, async () => [row({ qty: 6 })])
    expect(r.fixed).toBe(0); expect(r.ok).toHaveLength(1); expect(r.ok[0].qty).toBeNull(); expect(r.ok[0].amount).toBe(1238.1)
    expect(r.unproven).toHaveLength(1)
  })
  it('a row that is not in the PDF is dropped, but comes back if the second look finds it correctly', async () => {
    const ghost = row({ product: 'NEGRIBEST CREAM 60GM', qty: 4, free_qty: 0, rate: 423.73, amount: 1694.92, invoice_ref: '26000730076999' })   // wrong bill number
    const gone = await crossCheck([ghost], PROOF, null)
    expect(gone.ok).toHaveLength(0); expect(gone.rejected).toHaveLength(1)
    const back = await crossCheck([ghost], PROOF, async () => [{ ...ghost, invoice_ref: '26000730076081' }])
    expect(back.ok).toHaveLength(1); expect(back.ok[0].invoice_ref).toBe('26000730076081'); expect(back.fixed).toBe(1)
  })
  it('the second look cannot introduce a row that is not printed', async () => {
    const r = await crossCheck([row({ qty: 6 })], PROOF, async () => [row({ qty: 6 }), row({ product: 'MADE UP 10ML', invoice_ref: '1' })])
    expect(r.ok.map(x => x.product)).toEqual(['SLC WAT SOLUTION 10ML'])
  })
  it('a failed second look leaves the first result intact', async () => {
    const r = await crossCheck([row({}), row({ qty: 6, invoice_ref: '26000730073952', product: 'SLC WAT SOLUTION 10ML' })], PROOF, async () => { throw new Error('down') })
    expect(r.ok.length).toBeGreaterThan(0)
  })
  it('the re-check prompt lists only the doubtful rows and forbids guessing', () => {
    const p = doubtPrompt([row({})]); expect(p).toContain('Do not guess'); expect(p).toContain('26000730073952')
  })
})

describe('wiring', () => {
  it('the pipeline tries the page reader first and falls back to the text reader', () => {
    const src = readFileSync('lib/statements/pipeline.ts', 'utf8')
    expect(src).toContain('readByPages'); expect(src).toContain('so the text was read instead')
    expect(src).toContain("purpose: 'statement_pdf'")
  })
})

describe('a reply cut off by the output limit is never trusted', () => {
  it('reads three pages at a time by default', () => {
    expect(pageRanges(7)).toEqual([{ from: 1, to: 3 }, { from: 4, to: 6 }, { from: 7, to: 7 }])
  })
  it('splits a batch in two, and a single page cannot be split', () => {
    expect(halve({ from: 1, to: 3 })).toEqual([{ from: 1, to: 2 }, { from: 3, to: 3 }])
    expect(halve({ from: 4, to: 5 })).toEqual([{ from: 4, to: 4 }, { from: 5, to: 5 }])
    expect(halve({ from: 7, to: 7 })).toBeNull()
  })
  it('knows each provider\'s way of saying "stopped at the limit"', () => {
    expect(wasTruncated('anthropic', { stop_reason: 'max_tokens' })).toBe(true)
    expect(wasTruncated('anthropic', { stop_reason: 'end_turn' })).toBe(false)
    expect(wasTruncated('google', { candidates: [{ finishReason: 'MAX_TOKENS' }] })).toBe(true)
    expect(wasTruncated('google', { candidates: [{ finishReason: 'STOP' }] })).toBe(false)
    expect(wasTruncated('openrouter', { choices: [{ finish_reason: 'length' }] })).toBe(true)
    expect(wasTruncated('openrouter', { choices: [{ finish_reason: 'stop' }] })).toBe(false)
  })
})

describe('the same PDF takes the same path every time', () => {
  const pipe = readFileSync('lib/statements/pipeline.ts', 'utf8')
  it('does not let an AI learn a layout (that made a different result whenever Gemini happened to answer)', () => {
    expect(pipe).toContain('const LEARN_LAYOUTS_WITH_AI = false')
    expect(pipe).toContain('if (stockSale && LEARN_LAYOUTS_WITH_AI)')
  })
  it('only layouts a person set up by hand are reused', () => {
    expect((pipe.match(/\.eq\('origin', 'manual'\)/g) ?? []).length).toBe(2)
  })
})
