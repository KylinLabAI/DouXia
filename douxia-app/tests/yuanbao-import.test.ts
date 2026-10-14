/**
 * Yuanbao (元宝) Import & Multi-Vendor Tests
 *
 * Tests the Yuanbao engine, multi-vendor data structures, and business logic.
 * Runs with vitest (no Electron/native modules needed).
 *
 * Run: npx vitest run tests/yuanbao-import.test.ts
 */
import { describe, it, expect } from 'vitest'
import { JSDOM } from 'jsdom'
import type { VendorEngine, VendorInfo } from '../src/main/engines/types'
import { YuanbaoEngine } from '../src/main/engines/yuanbao'
import { DoubaoEngine } from '../src/main/engines/doubao'
import { scrapeGroupConversations, expandAllSidebarSections, parseGroupRowUrl } from '../src/shared/yuanbao-import'

// ═══════════════════════════════════════════════════
// Helper: Create a mini registry for testing
// ═══════════════════════════════════════════════════
function createTestRegistry(): Map<string, VendorEngine> {
  const engines = new Map<string, VendorEngine>()
  engines.set('doubao', new DoubaoEngine())
  engines.set('yuanbao', new YuanbaoEngine())
  return engines
}

// ═══════════════════════════════════════════════════
// 1. Engine Registration
// ═══════════════════════════════════════════════════
describe('Engine Registration', () => {
  const registry = createTestRegistry()

  it('yuanbao engine is registered with correct properties', () => {
    const engine = registry.get('yuanbao')
    expect(engine).toBeDefined()
    expect(engine!.name).toBe('yuanbao')
    expect(engine!.displayName).toBe('元宝')
    expect(engine!.homeUrl).toBe('https://yuanbao.tencent.com')
    expect(engine!.preloadScript).toBe('yuanbao-capture.js')
  })

  it('doubao engine is registered with correct properties', () => {
    const engine = registry.get('doubao')
    expect(engine).toBeDefined()
    expect(engine!.name).toBe('doubao')
    expect(engine!.displayName).toBe('豆包')
    expect(engine!.homeUrl).toBe('https://www.doubao.com')
    expect(engine!.preloadScript).toBe('doubao-capture.js')
  })

  it('registry contains all expected vendors', () => {
    expect(registry.has('yuanbao')).toBe(true)
    expect(registry.has('doubao')).toBe(true)
    expect(registry.size).toBe(2)
  })

  it('getEngine returns undefined for unknown vendor', () => {
    expect(registry.get('chatgpt')).toBeUndefined()
    expect(registry.get('nonexistent')).toBeUndefined()
  })

  it('all registered engines implement VendorEngine interface', () => {
    for (const [, engine] of registry) {
      expect(engine.name).toBeTruthy()
      expect(engine.displayName).toBeTruthy()
      expect(engine.homeUrl).toBeTruthy()
      expect(engine.preloadScript).toBeTruthy()
      expect(typeof engine.parseConversationUrl).toBe('function')
      expect(typeof engine.getChatPageUrl).toBe('function')
      expect(typeof engine.buildDeleteRequest).toBe('function')
      expect(typeof engine.parseDeleteResponse).toBe('function')
      expect(typeof engine.getExtractQueryParamsScript).toBe('function')
    }
  })
})

// ═══════════════════════════════════════════════════
// 2. YuanbaoEngine URL Parsing
// ═══════════════════════════════════════════════════
describe('YuanbaoEngine URL handling', () => {
  const engine = new YuanbaoEngine()

  it('parses conversation URL with alphanumeric ID', () => {
    expect(engine.parseConversationUrl('https://yuanbao.tencent.com/chat/naQivTmsDa/abc123')).toBe('abc123')
  })

  it('parses conversation URL with dashes and underscores', () => {
    expect(engine.parseConversationUrl('https://yuanbao.tencent.com/chat/naQivTmsDa/xyz-456_789')).toBe('xyz-456_789')
  })

  it('parses relative conversation URL', () => {
    expect(engine.parseConversationUrl('/chat/naQivTmsDa/test-id')).toBe('test-id')
  })

  it('returns null for homepage', () => {
    expect(engine.parseConversationUrl('https://yuanbao.tencent.com/')).toBeNull()
  })

  it('returns null for non-chat pages', () => {
    expect(engine.parseConversationUrl('https://yuanbao.tencent.com/settings')).toBeNull()
    expect(engine.parseConversationUrl('https://yuanbao.tencent.com/chat/')).toBeNull()
    expect(engine.parseConversationUrl('https://yuanbao.tencent.com/search')).toBeNull()
  })

  it('returns null for completely unrelated URLs', () => {
    expect(engine.parseConversationUrl('https://other-site.com/')).toBeNull()
    expect(engine.parseConversationUrl('https://www.doubao.com/settings')).toBeNull()
  })

  it('generates chat page URL correctly', () => {
    expect(engine.getChatPageUrl('my-chat-id')).toBe('https://yuanbao.tencent.com/chat/naQivTmsDa/my-chat-id')
    expect(engine.getChatPageUrl('test_123')).toBe('https://yuanbao.tencent.com/chat/naQivTmsDa/test_123')
  })

  it('handles edge cases in URL parsing', () => {
    // Very long ID
    expect(engine.parseConversationUrl('https://yuanbao.tencent.com/chat/naQivTmsDa/' + 'a'.repeat(100))).toBe('a'.repeat(100))

    // URL with query params
    expect(engine.parseConversationUrl('https://yuanbao.tencent.com/chat/naQivTmsDa/abc123?foo=bar')).toBe('abc123')

    // URL with hash
    expect(engine.parseConversationUrl('https://yuanbao.tencent.com/chat/naQivTmsDa/abc123#section')).toBe('abc123')
  })
})

// ═══════════════════════════════════════════════════
// 3. DoubaoEngine URL Parsing
// ═══════════════════════════════════════════════════
describe('DoubaoEngine URL handling', () => {
  const engine = new DoubaoEngine()

  it('parses numeric conversation IDs', () => {
    expect(engine.parseConversationUrl('https://www.doubao.com/chat/1234567890123')).toBe('1234567890123')
  })

  it('returns null for non-chat pages', () => {
    expect(engine.parseConversationUrl('https://www.doubao.com/')).toBeNull()
    expect(engine.parseConversationUrl('https://www.doubao.com/settings')).toBeNull()
  })

  it('returns null for yuanbao URLs', () => {
    expect(engine.parseConversationUrl('https://yuanbao.tencent.com/chat/abc123')).toBeNull()
  })

  it('generates doubao chat page URL', () => {
    expect(engine.getChatPageUrl('9876543210')).toBe('https://www.doubao.com/chat/9876543210')
  })
})

// ═══════════════════════════════════════════════════
// 4. YuanbaoEngine Delete API
// ═══════════════════════════════════════════════════
describe('YuanbaoEngine Delete API', () => {
  const engine = new YuanbaoEngine()

  it('buildDeleteRequest returns POST with correct URL', () => {
    const req = engine.buildDeleteRequest(['id1'], '', '')
    expect(req.method).toBe('POST')
    expect(req.url).toBe('https://yuanbao.tencent.com/api/user/agent/conversation/v1/clear')
  })

  it('buildDeleteRequest includes conversation IDs in body', () => {
    const req = engine.buildDeleteRequest(['id1', 'id2', 'id3'], '', '')
    const body = JSON.parse(req.body)
    expect(body.conversationIds).toEqual(['id1', 'id2', 'id3'])
  })

  it('buildDeleteRequest sets correct headers', () => {
    const req = engine.buildDeleteRequest(['id1'], '', '')
    expect(req.headers['Content-Type']).toBe('application/json')
  })

  it('buildDeleteRequest handles single id', () => {
    const req = engine.buildDeleteRequest(['single_id'], '', '')
    const body = JSON.parse(req.body)
    expect(body.conversationIds).toEqual(['single_id'])
  })

  it('parseDeleteResponse handles ret=0 as success', () => {
    const result = engine.parseDeleteResponse({ ret: 0 })
    expect(result.success).toBe(true)
    expect(result.results).toEqual({})
  })

  it('parseDeleteResponse handles code=0 as success', () => {
    const result = engine.parseDeleteResponse({ code: 0 })
    expect(result.success).toBe(true)
  })

  it('parseDeleteResponse handles failure codes', () => {
    expect(engine.parseDeleteResponse({ ret: -1 }).success).toBe(false)
    expect(engine.parseDeleteResponse({ code: 500 }).success).toBe(false)
  })

  it('parseDeleteResponse handles unexpected data shapes', () => {
    // Empty object or string — fails gracefully
    expect(engine.parseDeleteResponse({}).success).toBe(false)
    expect(engine.parseDeleteResponse('error' as any).success).toBe(false)
  })

  it('getExtractQueryParamsScript returns a string (Yuanbao needs no extra params)', () => {
    const script = engine.getExtractQueryParamsScript()
    expect(typeof script).toBe('string')
    expect(script).toBe('')
  })
})

// ═══════════════════════════════════════════════════
// 5. DoubaoEngine Delete API (backward compat)
// ═══════════════════════════════════════════════════
describe('DoubaoEngine Delete API', () => {
  const engine = new DoubaoEngine()

  it('buildDeleteRequest includes cmd and sequence_id', () => {
    const req = engine.buildDeleteRequest(['12345'], '', '')
    expect(req.method).toBe('POST')
    const body = JSON.parse(req.body)
    expect(body.cmd).toBe(4171)
    expect(body.sequence_id).toBeTruthy()
    expect(body.uplink_body.batch_delete_user_conversation_uplink_body.conversation_id).toEqual(['12345'])
  })

  it('parseDeleteResponse handles status_code=0', () => {
    const result = engine.parseDeleteResponse({ status_code: 0 })
    expect(result.success).toBe(true)
  })

  it('parseDeleteResponse handles failure', () => {
    const result = engine.parseDeleteResponse({ status_code: 1 })
    expect(result.success).toBe(false)
  })
})

// ═══════════════════════════════════════════════════
// 6. VendorInfo interface
// ═══════════════════════════════════════════════════
describe('VendorInfo structure', () => {
  it('can construct VendorInfo from VendorEngine', () => {
    const registry = createTestRegistry()
    const vendorInfos: VendorInfo[] = []
    for (const [_, engine] of registry) {
      vendorInfos.push({
        name: engine.name,
        displayName: engine.displayName,
        homeUrl: engine.homeUrl,
        enabled: true
      })
    }

    expect(vendorInfos).toHaveLength(2)
    const names = vendorInfos.map(v => v.name).sort()
    expect(names).toEqual(['doubao', 'yuanbao'])

    for (const info of vendorInfos) {
      expect(info.name).toBeTruthy()
      expect(info.displayName).toBeTruthy()
      expect(info.homeUrl).toBeTruthy()
      expect(typeof info.enabled).toBe('boolean')
    }
  })
})

// ═══════════════════════════════════════════════════
// 7. Preload Script Configuration
// ═══════════════════════════════════════════════════
describe('Preload Script Configuration', () => {
  it('each vendor has a unique preload script', () => {
    const registry = createTestRegistry()
    const preloadScripts = new Set<string>()
    for (const [_, engine] of registry) {
      preloadScripts.add(engine.preloadScript)
    }
    expect(preloadScripts.size).toBe(2)
  })

  it('yuanbao preload script name matches build output', () => {
    const r = createTestRegistry()
    const engine = r.get('yuanbao')
    expect(engine!.preloadScript).toBe('yuanbao-capture.js')
  })

  it('doubao preload script name matches build output', () => {
    const r = createTestRegistry()
    const engine = r.get('doubao')
    expect(engine!.preloadScript).toBe('doubao-capture.js')
  })
})

// ═══════════════════════════════════════════════════
// 8. Conversation Data Model (simulated)
// ═══════════════════════════════════════════════════
describe('Multi-Vendor Conversation Data Model', () => {
  // Simulate what upsertConversation does with vendor + vendor_id
  interface SimulatedConversation {
    id: string
    vendor: string
    vendor_id: string
    doubao_id: string | null
    title: string
    message_count: number
  }

  function simulatedUpsert(
    store: Map<string, SimulatedConversation>,
    data: {
      vendor: string
      vendor_id: string
      doubao_id?: string
      title: string
      messages: { role: string; content: string }[]
    }
  ): SimulatedConversation {
    // Look up by vendor + vendor_id
    let existing: SimulatedConversation | undefined
    for (const conv of store.values()) {
      if (conv.vendor === data.vendor && conv.vendor_id === data.vendor_id) {
        existing = conv
        break
      }
    }

    if (existing) {
      existing.title = data.title
      existing.message_count = data.messages.length
      return existing
    }

    const newConv: SimulatedConversation = {
      id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      vendor: data.vendor,
      vendor_id: data.vendor_id,
      doubao_id: data.vendor === 'doubao' ? (data.doubao_id || null) : null,
      title: data.title,
      message_count: data.messages.length
    }
    store.set(newConv.id, newConv)
    return newConv
  }

  let store: Map<string, SimulatedConversation>

  beforeEach(() => {
    store = new Map()
  })

  it('stores yuanbao conversation with vendor + vendor_id', () => {
    const conv = simulatedUpsert(store, {
      vendor: 'yuanbao',
      vendor_id: 'yb_001',
      title: '元宝对话',
      messages: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello!' }]
    })

    expect(conv.vendor).toBe('yuanbao')
    expect(conv.vendor_id).toBe('yb_001')
    expect(conv.doubao_id).toBeNull()
    expect(conv.title).toBe('元宝对话')
    expect(conv.message_count).toBe(2)
  })

  it('stores doubao conversation with doubao_id', () => {
    const conv = simulatedUpsert(store, {
      vendor: 'doubao',
      vendor_id: '123456',
      doubao_id: '123456',
      title: '豆包对话',
      messages: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hi!' }]
    })

    expect(conv.vendor).toBe('doubao')
    expect(conv.vendor_id).toBe('123456')
    expect(conv.doubao_id).toBe('123456')
  })

  it('updates existing conversation on re-import', () => {
    const conv1 = simulatedUpsert(store, {
      vendor: 'yuanbao',
      vendor_id: 'yb_002',
      title: '原始标题',
      messages: [{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }]
    })

    const conv2 = simulatedUpsert(store, {
      vendor: 'yuanbao',
      vendor_id: 'yb_002',
      title: '更新标题',
      messages: [{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'Q2' }]
    })

    expect(conv2.id).toBe(conv1.id) // Same local ID
    expect(conv2.title).toBe('更新标题')
    expect(conv2.message_count).toBe(3)
    expect(store.size).toBe(1) // No duplicates
  })

  it('different vendors can share same vendor_id', () => {
    const yb = simulatedUpsert(store, {
      vendor: 'yuanbao',
      vendor_id: 'same123',
      title: '元宝',
      messages: [{ role: 'user', content: 'A' }, { role: 'assistant', content: 'B' }]
    })

    const db = simulatedUpsert(store, {
      vendor: 'doubao',
      vendor_id: 'same123',
      doubao_id: 'same123',
      title: '豆包',
      messages: [{ role: 'user', content: 'C' }, { role: 'assistant', content: 'D' }]
    })

    expect(yb.id).not.toBe(db.id)
    expect(store.size).toBe(2)

    // Both retrievable by vendor + vendor_id
    const ybFound = Array.from(store.values()).find(c => c.vendor === 'yuanbao' && c.vendor_id === 'same123')
    const dbFound = Array.from(store.values()).find(c => c.vendor === 'doubao' && c.vendor_id === 'same123')
    expect(ybFound).toBeDefined()
    expect(dbFound).toBeDefined()
  })
})

// ═══════════════════════════════════════════════════
// 9. Import Flow - Vendor-Specific Logic
// ═══════════════════════════════════════════════════
describe('Import Flow Vendor Routing', () => {
  const registry = createTestRegistry()

  it('each vendor engine provides unique homeUrl', () => {
    const urls = new Set<string>()
    for (const [_, engine] of registry) {
      urls.add(engine.homeUrl)
    }
    expect(urls.size).toBe(2)
  })

  it('yuanbao engine navigates to yuanbao.tencent.com', () => {
    const engine = registry.get('yuanbao')!
    expect(engine.homeUrl).toContain('yuanbao.tencent.com')
  })

  it('doubao engine navigates to doubao.com', () => {
    const engine = registry.get('doubao')!
    expect(engine.homeUrl).toContain('doubao.com')
  })

  it('each vendor has distinct chat URL patterns', () => {
    const yuanbaoUrl = registry.get('yuanbao')!.getChatPageUrl('test')
    const doubaoUrl = registry.get('doubao')!.getChatPageUrl('test')

    expect(yuanbaoUrl).toContain('yuanbao.tencent.com')
    expect(doubaoUrl).toContain('doubao.com')
    expect(yuanbaoUrl).not.toBe(doubaoUrl)
  })
})

// ═══════════════════════════════════════════════════
// 10. Auto-Capture Payload Structure (simulated)
// ═══════════════════════════════════════════════════
describe('Auto-Capture Payload Structure', () => {
  it('yuanbao capture includes vendor field', () => {
    // Simulate what yuanbao-capture.ts sends
    const payload = {
      id: 'yb_test_123',
      title: '测试对话',
      url: 'https://yuanbao.tencent.com/chat/yb_test_123',
      vendor: 'yuanbao',
      messages: [
        { role: 'user', content: '你好' },
        { role: 'assistant', content: '你好！有什么可以帮助你的？' }
      ]
    }

    expect(payload.vendor).toBe('yuanbao')
    expect(payload.id).toBeTruthy()
    expect(payload.messages.length).toBeGreaterThan(0)
  })

  it('doubao capture includes vendor field', () => {
    // Simulate what doubao-capture.ts sends
    const payload = {
      id: '1234567890',
      title: '豆包对话',
      url: 'https://www.doubao.com/chat/1234567890',
      vendor: 'doubao',
      messages: [
        { role: 'user', content: '你好豆包' },
        { role: 'assistant', content: '你好！我是豆包。' }
      ]
    }

    expect(payload.vendor).toBe('doubao')
    expect(payload.id).toBe('1234567890')
  })

  it('vendor-aware upsert routes to correct vendor column', () => {
    // Simulate the logic in ipc.ts capture:auto-captured handler
    function routeUpsert(payload: { vendor?: string; id: string; title: string; messages: any[] }) {
      const vendor = payload.vendor || 'doubao'
      return {
        vendor: vendor,
        vendor_id: payload.id,
        doubao_id: vendor === 'doubao' ? payload.id : undefined
      }
    }

    const ybResult = routeUpsert({
      vendor: 'yuanbao',
      id: 'yb_001',
      title: 'Test',
      messages: []
    })
    expect(ybResult.vendor).toBe('yuanbao')
    expect(ybResult.vendor_id).toBe('yb_001')
    expect(ybResult.doubao_id).toBeUndefined()

    const dbResult = routeUpsert({
      vendor: 'doubao',
      id: '12345',
      title: 'Test',
      messages: []
    })
    expect(dbResult.vendor).toBe('doubao')
    expect(dbResult.vendor_id).toBe('12345')
    expect(dbResult.doubao_id).toBe('12345')
  })
})

// ═══════════════════════════════════════════════════════════
// 11. Sidebar Group Scraping (TODO-015 / TODO-017: new-framework DOM)
//
// The 2026-10 yuanbao redesign inlines groups and their conversations in the
// sidebar (.yb-projects-section__item--expanded headers, --child rows).
// TODO-017 (2026-10-14 live DOM inspection) proved that group-row
// conversation IDs are NOT in DOM attributes and NOT in readable Fiber
// props — they only appear in the URL AFTER the row is clicked
// (/chat/{agentId}/{convId}?projectId={pid}). The fixtures below mirror that
// live structure; the SPA is simulated with history.pushState (click) and
// history.back (JSDOM traverses asynchronously — the scraper polls).
// ═══════════════════════════════════════════════════════════


/** Install a JSDOM document/window as the globals the shared scrapers use. */
function installGroupTestDom(html: string): Document {
  const dom = new JSDOM(html, { url: 'https://yuanbao.tencent.com/chat/naQivTmsDa' })
  ;(globalThis as unknown as { document: Document }).document = dom.window.document
  ;(globalThis as unknown as { window: unknown }).window = dom.window
  return dom.window.document
}

/** Mock React Fiber on an element: memoizedProps + return chain.
 *  NOTE: Fiber `sessions[]` on group headers is a HISTORICAL ASSUMPTION the
 *  2026-10-14 live DOM inspection disproved — kept only to assert the
 *  scraper no longer trusts it (TODO-017). */
function attachFiberProps(el: Element, props: unknown): void {
  ;(el as unknown as Record<string, unknown>)['__reactFiber$test'] = {
    memoizedProps: props,
    return: null
  }
}

const GROUP_ROW_TARGETS: Record<string, { convId: string; projectId: string }> = {
  'Creating Agent for ClaudeCode': { convId: 'convA1', projectId: 'p1' },
  'Second Session': { convId: 'convA2', projectId: 'p1' },
  'Lieu 的中文释义': { convId: 'convB1', projectId: 'p2' }
}

const GROUP_SIDEBAR_HTML = `
<div class="yb-nav__content">
  <div class="yb-projects-section yb-projects-section--new-framework">
    <div class="yb-projects-section__item yb-projects-section__item--expanded" id="grp1">
      <div class="yb-projects-section__item-hit">
        <div class="yb-projects-section__item-content">
          <span class="yb-projects-section__item-name">ClaudeCode</span>
        </div>
      </div>
    </div>
    <div class="yb-projects-section__item yb-projects-section__item--child" id="rowA1">
      <div class="yb-projects-section__item-hit">
        <div class="yb-projects-section__item-content">
          <span class="yb-projects-section__item-name">Creating Agent for ClaudeCode</span>
        </div>
      </div>
    </div>
    <div class="yb-projects-section__item yb-projects-section__item--child" id="rowA2">
      <div class="yb-projects-section__item-hit">
        <div class="yb-projects-section__item-content">
          <span class="yb-projects-section__item-name">Second Session</span>
        </div>
      </div>
    </div>
    <div class="yb-projects-section__item yb-projects-section__item--child yb-projects-section__more-sessions" id="rowMore">
      <div class="yb-projects-section__item-content">
        <span class="yb-projects-section__item-name">More</span>
      </div>
    </div>
    <div class="yb-projects-section__item yb-projects-section__item--expanded" id="grp2">
      <div class="yb-projects-section__item-hit">
        <div class="yb-projects-section__item-content">
          <span class="yb-projects-section__item-name">Translator</span>
        </div>
      </div>
    </div>
    <div class="yb-projects-section__item yb-projects-section__item--child" id="rowB1">
      <div class="yb-projects-section__item-hit">
        <div class="yb-projects-section__item-content">
          <span class="yb-projects-section__item-name">Lieu 的中文释义</span>
        </div>
      </div>
    </div>
  </div>
  <div class="yb-recent-conv-list yb-recent-conv-list--new-framework">
    <div class="yb-recent-conv-list__item">
      <div class="yb-recent-conv-list__item-name" data-item-id="recentA" data-item-name="Recent Conv A">Recent Conv A</div>
    </div>
  </div>
</div>`

/**
 * Simulate the yuanbao SPA: clicking a group row routes to
 * /chat/{agentId}/{convId}?projectId={pid} via history.pushState.
 * Returns the click log (row titles); `skipTitles` leaves those rows inert
 * (click yields no navigation — the live failure mode).
 */
function wireFakeSpa(doc: Document, skipTitles: string[] = []): string[] {
  const clickLog: string[] = []
  for (const row of doc.querySelectorAll('.yb-projects-section__item--child')) {
    if (row.classList.contains('yb-projects-section__more-sessions')) continue
    const title = row.querySelector('.yb-projects-section__item-name')?.textContent?.trim() || ''
    row.addEventListener('click', () => {
      clickLog.push(title)
      const target = GROUP_ROW_TARGETS[title]
      if (!target || skipTitles.includes(title)) return
      ;(globalThis as unknown as { window: Window }).window.history.pushState(
        null, '', `https://yuanbao.tencent.com/chat/naQivTmsDa/${target.convId}?projectId=${target.projectId}`
      )
    })
  }
  return clickLog
}

const EXPECTED_GROUP_ITEMS = [
  { id: 'convA1', title: 'Creating Agent for ClaudeCode' },
  { id: 'convA2', title: 'Second Session' },
  { id: 'convB1', title: 'Lieu 的中文释义' }
]

const EXPECTED_PROJECT_GROUPS = [
  { name: 'ClaudeCode', start: 0, count: 2 },
  { name: 'Translator', start: 2, count: 1 }
]

// ═══════════════════════════════════════════════════════════

// 11a. parseGroupRowUrl (TODO-017) — pure URL parsing, no DOM / no Fiber
// ═══════════════════════════════════════════════════════════


describe('parseGroupRowUrl (TODO-017)', () => {
  it('parses the canonical post-click URL into convId + projectId', () => {
    expect(parseGroupRowUrl(
      'https://yuanbao.tencent.com/chat/naQivTmsDa/0OnRqcbdWNM?projectId=8c4edadb91794256a67e35e91002c1a5'
    )).toEqual({ convId: '0OnRqcbdWNM', projectId: '8c4edadb91794256a67e35e91002c1a5' })
  })

  it('parses when projectId is not the first query param', () => {
    expect(parseGroupRowUrl(
      'https://yuanbao.tencent.com/chat/naQivTmsDa/conv-1_x?foo=bar&projectId=pid123'
    )).toEqual({ convId: 'conv-1_x', projectId: 'pid123' })
  })

  it('returns null when projectId is missing', () => {
    expect(parseGroupRowUrl('https://yuanbao.tencent.com/chat/naQivTmsDa/0OnRqcbdWNM')).toBeNull()
    expect(parseGroupRowUrl('https://yuanbao.tencent.com/chat/naQivTmsDa/0OnRqcbdWNM?foo=bar')).toBeNull()
  })

  it('returns null for the sidebar/home URL and non-chat URLs', () => {
    expect(parseGroupRowUrl('https://yuanbao.tencent.com/')).toBeNull()
    expect(parseGroupRowUrl('https://yuanbao.tencent.com/chat/naQivTmsDa')).toBeNull()
    expect(parseGroupRowUrl('https://yuanbao.tencent.com/settings')).toBeNull()
  })

  it('returns null for single-segment /chat/{id} URLs (no agentId split)', () => {
    expect(parseGroupRowUrl('https://yuanbao.tencent.com/chat/someId?projectId=p1')).toBeNull()
  })

  it('returns null when projectId value is empty', () => {
    expect(parseGroupRowUrl('https://yuanbao.tencent.com/chat/naQivTmsDa/conv1?projectId=')).toBeNull()
  })
})

// ═══════════════════════════════════════════════════════════

// 11b. Click-navigation scraping (TODO-017)
// ═══════════════════════════════════════════════════════════


describe('Sidebar Group Scraping (TODO-017 click-navigation)', () => {
  it('clicks group rows and reads the post-click URL (IDs + membership)', async () => {
    const doc = installGroupTestDom(GROUP_SIDEBAR_HTML)
    const clicks = wireFakeSpa(doc)

    const result = await scrapeGroupConversations({ sectionTimeoutMs: 0 })

    // Group items come first (contract: ipc.ts/headless.ts index into this order)
    expect(result.items).toEqual(EXPECTED_GROUP_ITEMS)
    expect(result.projectGroups).toEqual(EXPECTED_PROJECT_GROUPS)
    // Every real child row clicked exactly once; the "More" row never clicked
    expect(clicks).toEqual([
      'Creating Agent for ClaudeCode', 'Second Session', 'Lieu 的中文释义'
    ])
    // Sidebar URL restored after the last row (history.back worked)
    expect((globalThis as unknown as { window: Window }).window.location.href)
      .toBe('https://yuanbao.tencent.com/chat/naQivTmsDa')
  })

  it('Fiber sessions[] cannot seed entries or short-circuit the click path (TODO-017)', async () => {
    const doc = installGroupTestDom(GROUP_SIDEBAR_HTML)
    wireFakeSpa(doc)
    // Historical (disproven) Fiber shape: includes a "ghost" conversation
    // that no clickable row can confirm — it must NOT leak into the result.
    attachFiberProps(doc.querySelector('#grp1')!, {
      item: { project_id: 'p1', name: 'ClaudeCode' },
      sessions: [
        { id: 'ghostConv', title: 'Ghost Session' },
        { id: 'convA1', title: 'Fiber Title' }
      ]
    })

    const result = await scrapeGroupConversations({ sectionTimeoutMs: 0 })

    expect(result.items).toEqual(EXPECTED_GROUP_ITEMS)
    expect(result.items.some((i) => i.id === 'ghostConv')).toBe(false)
    expect(result.projectGroups).toEqual(EXPECTED_PROJECT_GROUPS)
  })

  it('skips a row whose click yields no group-row URL and continues (no hang)', async () => {
    const doc = installGroupTestDom(GROUP_SIDEBAR_HTML)
    const clicks = wireFakeSpa(doc, ['Creating Agent for ClaudeCode'])

    const result = await scrapeGroupConversations({ sectionTimeoutMs: 0, clickTimeoutMs: 300 })

    expect(result.items).toEqual([
      { id: 'convA2', title: 'Second Session' },
      { id: 'convB1', title: 'Lieu 的中文释义' }
    ])
    expect(result.projectGroups).toEqual([
      { name: 'ClaudeCode', start: 0, count: 1 },
      { name: 'Translator', start: 1, count: 1 }
    ])
    // The dead row was still clicked once (attempted), then skipped
    expect(clicks[0]).toBe('Creating Agent for ClaudeCode')
  })

  it('retries history.back() when one back leaves a chat URL, then continues', async () => {
    const doc = installGroupTestDom(GROUP_SIDEBAR_HTML)
    wireFakeSpa(doc)
    // Simulate a click that pushes TWO chat entries: a single back() lands on
    // another chat URL; the scraper must back again to reach the sidebar.
    doc.querySelector('#rowA1')!.addEventListener('click', () => {
      const w = (globalThis as unknown as { window: Window }).window
      w.history.pushState(null, '', 'https://yuanbao.tencent.com/chat/naQivTmsDa/convA1?projectId=p1')
      w.history.pushState(null, '', 'https://yuanbao.tencent.com/chat/naQivTmsDa/convA1?projectId=p1')
    })

    const result = await scrapeGroupConversations({ sectionTimeoutMs: 0, backTimeoutMs: 1000 })

    expect(result.items).toEqual(EXPECTED_GROUP_ITEMS)
    expect(result.projectGroups).toEqual(EXPECTED_PROJECT_GROUPS)
    expect((globalThis as unknown as { window: Window }).window.location.href)
      .toBe('https://yuanbao.tencent.com/chat/naQivTmsDa')
  })

  it('a group whose rows all yield no URL produces no projectGroups entry', async () => {
    const doc = installGroupTestDom(GROUP_SIDEBAR_HTML)
    wireFakeSpa(doc, ['Creating Agent for ClaudeCode', 'Second Session'])

    const result = await scrapeGroupConversations({ sectionTimeoutMs: 0, clickTimeoutMs: 300 })

    // ClaudeCode produced nothing → no entry and no sparse hole: Translator's
    // start is 0 because items stay contiguous (ipc.ts slices start..start+count).
    expect(result.items).toEqual([{ id: 'convB1', title: 'Lieu 的中文释义' }])
    expect(result.projectGroups).toEqual([{ name: 'Translator', start: 0, count: 1 }])
  })

  it('dedupes a convId that two rows navigate to', async () => {
    const doc = installGroupTestDom(GROUP_SIDEBAR_HTML)
    wireFakeSpa(doc)
    // The second row ends up navigating to the SAME conversation as the first:
    // the id must be recorded once, under the first row's group.
    doc.querySelector('#rowA2')!.addEventListener('click', () => {
      ;(globalThis as unknown as { window: Window }).window.history.pushState(
        null, '', 'https://yuanbao.tencent.com/chat/naQivTmsDa/convA1?projectId=p1'
      )
    })

    const result = await scrapeGroupConversations({ sectionTimeoutMs: 0 })

    expect(result.items).toEqual([
      { id: 'convA1', title: 'Creating Agent for ClaudeCode' },
      { id: 'convB1', title: 'Lieu 的中文释义' }
    ])
    expect(result.projectGroups).toEqual([
      { name: 'ClaudeCode', start: 0, count: 1 },
      { name: 'Translator', start: 1, count: 1 }
    ])
  })
})

// ═══════════════════════════════════════════════════════════

// 12. Legacy DOM + guards (TODO-015 preserved)
// ═══════════════════════════════════════════════════════════


describe('Sidebar Group Scraping (legacy + guards)', () => {
  it('keeps scraping the legacy click-based DOM (old fixture preserved)', async () => {
    installGroupTestDom(`
      <div class="yb-nav__content">
        <div class="yb-project-list">
          <div class="yb-project-list__item">OldGroup</div>
        </div>
        <div class="yb-project-page">
          <div class="yb-project-chat-item" id="oldconv1">
            <div class="yb-project-chat-item-title">Old Conv 1</div>
          </div>
        </div>
      </div>`)

    const result = await scrapeGroupConversations({ sectionTimeoutMs: 0 })

    expect(result.items).toEqual([{ id: 'oldconv1', title: 'Old Conv 1' }])
    expect(result.projectGroups).toEqual([{ name: 'OldGroup', start: 0, count: 1 }])
  })

  it('returns empty (no throw) when the Group section exists but nothing matches', async () => {
    installGroupTestDom(`
      <div class="yb-nav__content">
        <div class="yb-projects-section">
          <div class="yb-projects-section__title">Group</div>
        </div>
      </div>`)

    const result = await scrapeGroupConversations({ sectionTimeoutMs: 0 })

    expect(result.items).toEqual([])
    expect(result.projectGroups).toEqual([])
  })

  it('expandAllSidebarSections does not click group headers or sidebar triggers (TODO-015)', async () => {
    const doc = installGroupTestDom(`
      <div>
        <div class="yb-common-nav__trigger" data-desc="fold" aria-label="Hide Sidebar">H</div>
        <div class="yb-projects-section__item yb-projects-section__item--expanded">GroupHeader</div>
        <button class="other-expander" aria-expanded="false">x</button>
      </div>`)
    let headerClicks = 0
    let triggerClicks = 0
    let expanderClicks = 0
    doc.querySelector('.yb-projects-section__item--expanded')!.addEventListener('click', () => { headerClicks++ })
    doc.querySelector('.yb-common-nav__trigger')!.addEventListener('click', () => { triggerClicks++ })
    doc.querySelector('.other-expander')!.addEventListener('click', () => { expanderClicks++ })

    await expandAllSidebarSections()

    // `--expanded` headers match [class*="expand"] and the Hide-Sidebar
    // trigger matches [class*="fold"]; clicking either mid-scrape folds/hides
    // sections and breaks the capture (TODO-015 recon evidence).
    expect(headerClicks).toBe(0)
    expect(triggerClicks).toBe(0)
    expect(expanderClicks).toBeGreaterThan(0)
  })
})
