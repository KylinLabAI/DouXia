import { describe, it, expect } from 'vitest'
import zhCN from '../../src/renderer/src/i18n/zh-CN'
import en from '../../src/renderer/src/i18n/en'

// Collect the full set of dotted keys from a (possibly nested) i18n object.
function collectKeys(obj: any, prefix = ''): Set<string> {
  const keys = new Set<string>()
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const child of collectKeys(v, key)) keys.add(child)
    } else {
      keys.add(key)
    }
  }
  return keys
}

describe('i18n parity (zh-CN ↔ en)', () => {
  const zhKeys = collectKeys(zhCN)
  const enKeys = collectKeys(en)

  it('zh-CN and en expose the exact same key set', () => {
    const onlyZh = [...zhKeys].filter((k) => !enKeys.has(k))
    const onlyEn = [...enKeys].filter((k) => !zhKeys.has(k))
    expect(onlyZh, `keys only in zh-CN: ${onlyZh.join(', ')}`).toEqual([])
    expect(onlyEn, `keys only in en: ${onlyEn.join(', ')}`).toEqual([])
  })

  it('exposes UI strings for the new UX features', () => {
    // F1 — empty trash
    expect(zhCN.conversationList.emptyTrash).toBeTruthy()
    expect(zhCN.conversationList.confirmEmptyTrash).toBeTruthy()
    expect(zhCN.conversationList.emptiedCount).toBeTruthy()
    // F2 — stop import
    expect(zhCN.conversationList.stopImport).toBeTruthy()
    expect(zhCN.conversationList.importStopping).toBeTruthy()
    expect(zhCN.conversationList.importCancelled).toBeTruthy()
    // F4 — restore default for path settings
    expect(zhCN.settings.restoreDefault).toBeTruthy()
    // TODO-009 — missing on-disk note → actionable guidance (zh + en parity
    // enforced by the test above)
    expect(zhCN.knowledgeNotes.history.fileMissing).toBeTruthy()
    expect(zhCN.knowledgeNotes.history.folderMissing).toBeTruthy()
    expect(en.knowledgeNotes.history.fileMissing).toBeTruthy()
    expect(en.knowledgeNotes.history.folderMissing).toBeTruthy()
    // TODO-018 — About page shows the build commit next to the version
    expect(zhCN.settings.commit).toBeTruthy()
    expect(en.settings.commit).toBeTruthy()
    // TODO-036 — vendor page loading / failure / retry copy (parity test above
    // enforces the same keys in en)
    expect(zhCN.vendorChat.loading).toBeTruthy()
    expect(zhCN.vendorChat.loadFailed).toBeTruthy()
    expect(zhCN.vendorChat.retryLoad).toBeTruthy()
    expect(en.vendorChat.loading).toBeTruthy()
    expect(en.vendorChat.loadFailed).toBeTruthy()
    expect(en.vendorChat.retryLoad).toBeTruthy()
  })

  // TODO-045 — batch delete success/count and failure copy used by the list UI.
  it('exposes localized batch-delete success/count and failure copy (TODO-045)', () => {
    expect(zhCN.conversationList.deleted).toBeTruthy()
    expect(zhCN.conversationList.deletedCount).toContain('{count}')
    expect(zhCN.conversationList.deleteFailed).toBeTruthy()
    expect(en.conversationList.deleted).toBeTruthy()
    expect(en.conversationList.deletedCount).toContain('{count}')
    expect(en.conversationList.deleteFailed).toBeTruthy()
  })
})
