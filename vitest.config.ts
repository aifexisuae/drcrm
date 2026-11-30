import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
  test: { include: ['supabase/tests/**/*.test.ts'], testTimeout: 30000, hookTimeout: 60000, pool: 'forks', fileParallelism: false },
})
