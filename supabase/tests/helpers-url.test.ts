import { describe, it, expect } from 'vitest'
import { testDbUrl } from './helpers'

describe('test database URL', () => {
  it('replaces the database name in the CI form that ends in /postgres', () => {
    expect(testDbUrl('postgres://postgres:postgres@localhost:5432/postgres')).toBe('postgres://postgres:postgres@localhost:5432/nemus_rls_test')
  })
  it('replaces it in the socket form with query parameters', () => {
    expect(testDbUrl('postgres://postgres@/postgres?host=/tmp&port=54329')).toBe('postgres://postgres@/nemus_rls_test?host=/tmp&port=54329')
  })
  it('adds it when the URL has no database', () => {
    expect(testDbUrl('postgres://u:p@h:5432')).toBe('postgres://u:p@h:5432/nemus_rls_test')
  })
})
