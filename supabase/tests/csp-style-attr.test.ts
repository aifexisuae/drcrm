import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('content security policy', () => {
  const src = readFileSync('proxy.ts', 'utf8')
  it('allows inline style attributes (bars, widths) without loosening scripts', () => {
    expect(src).toContain("style-src-attr 'unsafe-inline'")
    expect(src).toContain("script-src 'self' 'nonce-${nonce}' 'strict-dynamic'")
    expect(src.split('const headers')[0]).not.toMatch(/script-src[^`]*unsafe-inline/)
  })
})
