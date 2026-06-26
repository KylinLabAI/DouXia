import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    include: ['tests/**/*.test.ts'],
    testTimeout: 10000,
    // Exclude tests that need native modules (run separately via electron)
    exclude: ['tests/database.test.ts']
  }
})
