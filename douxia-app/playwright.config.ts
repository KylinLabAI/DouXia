import { defineConfig } from '@playwright/test'
import { join } from 'path'

export default defineConfig({
  testDir: './tests',
  testMatch: [
    'e2e.spec.ts',
    'yuanbao-import.spec.ts',
    'import-pagination.spec.ts',
    'doubao-import.e2e.spec.ts',
    'group-filter.spec.ts',
    'attachments-e2e.spec.ts',
    'notes-generate.e2e.spec.ts',
    'notes-history.e2e.spec.ts',
  ],
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  timeout: 60000,

  use: {
    trace: 'on-first-retry',
    video: 'retain-on-failure',
  },
})
