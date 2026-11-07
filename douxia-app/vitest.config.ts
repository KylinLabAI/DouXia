import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    include: ['tests/**/*.test.ts'],
    // git-spawning specs (notes-git/notes-generate) take 2-3s locally but exceed
    // 10s on the shared Windows builder while other builds run; keep headroom.
    testTimeout: 30000,
    // Exclude tests that need native modules (run separately via electron)
    exclude: ['tests/database.test.ts']
  }
})
