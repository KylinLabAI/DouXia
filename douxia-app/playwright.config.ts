import { mkdtempSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { defineConfig } from '@playwright/test'

// E2E silent mode (TODO-027): the main process reads these. A scratch userData
// per test run keeps specs off the developer's real app data; creating it here
// guarantees the folder exists before Electron opens the database. Specs that
// manage their own wrapper keep their explicit DOUXIA_E2E_USER_DATA.
process.env.DOUXIA_E2E = '1'
if (!process.env.DOUXIA_E2E_USER_DATA) {
  process.env.DOUXIA_E2E_USER_DATA = mkdtempSync(join(tmpdir(), 'douxia-e2e-userdata-'))
}

// E2E credential isolation (TODO-028): identity-less defaults keep the LianXia
// SDK inert, so a cold start never reaches the OS keychain or the account API.
// Assigned unconditionally: an ambient developer export must not silently
// re-enable the real identity for the whole suite. Specs that seed their own
// defaults file still override this per launch.
process.env.LIANXIA_DEFAULTS_PATH = join(__dirname, 'tests/fixtures/lianxia.defaults.e2e.json')

export default defineConfig({
  testDir: './tests',
  testMatch: [
    'e2e.spec.ts',
    'yuanbao-import.spec.ts',
    'import-pagination.spec.ts',
    'doubao-import.e2e.spec.ts',
    'group-filter.spec.ts',
    'doubao-group-capture.e2e.spec.ts',
    'chinese-substring-search.e2e.spec.ts',
    'attachments-e2e.spec.ts',
    'notes-generate.e2e.spec.ts',
    'notes-history.e2e.spec.ts',
    'notes-preview.e2e.spec.ts',
    'notes-regenerate.e2e.spec.ts',
    'settings-skill-sync.e2e.spec.ts',
    'settings-tabs.e2e.spec.ts',
    'about-version.e2e.spec.ts',
    'boot-navigation.e2e.spec.ts',
    'boot-active-vendor.e2e.spec.ts',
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
  // The Windows CI builder is shared with other projects; a cold Electron launch
  // (and beforeAll seeding) can exceed 60s there. Keep the local default tight.
  timeout: process.env.CI ? 120000 : 60000,

  use: {
    // Hidden Electron windows emit no screencast frames, so Playwright writes no
    // video at all (verified with a deliberate failure, 2026-11-07). Record only
    // when the debug escape hatch shows the window; otherwise keep the trace on
    // every failure so a local (retries=0) failure is still inspectable.
    trace: process.env.DOUXIA_E2E_SHOW_WINDOW === '1' ? 'on-first-retry' : 'retain-on-failure',
    video: process.env.DOUXIA_E2E_SHOW_WINDOW === '1' ? 'retain-on-failure' : 'off',
  },
})
