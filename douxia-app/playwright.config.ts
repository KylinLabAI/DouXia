import { join } from 'path'
import { tmpdir } from 'os'
import { defineConfig } from '@playwright/test'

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
    'notes-preview.e2e.spec.ts',
    'notes-regenerate.e2e.spec.ts',
    'settings-skill-sync.e2e.spec.ts',
    'settings-tabs.e2e.spec.ts',
    'about-version.e2e.spec.ts',
    'account-status.e2e.spec.ts',
    'activated-license-restart.e2e.spec.ts',
  ],
  // Runtime artifacts (traces/videos/failures) never belong in the repo tree —
  // AGENTS.md runtime & temp files rule.
  outputDir: join(tmpdir(), 'douxia-e2e'),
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
