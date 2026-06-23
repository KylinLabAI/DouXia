import type { VendorEngine, DeleteRequest, DeleteResult } from './types'

/**
 * Yuanbao (腾讯元宝) engine.
 *
 * Platform details (analyzed from yuanbao.tencent.com):
 * - Next.js SPA with TDesign components
 * - URL: /chat/{agentId}/{conversationId}
 * - Sidebar: .yb-recent-conv-list with data-item-id attributes
 * - Messages: .agent-chat__bubble--human / .agent-chat__bubble--ai
 * - Delete API: POST /api/user/agent/conversation/v1/clear
 *   Body: { conversationIds: [id], uiOptions: { noToast: true } }
 */
export class YuanbaoEngine implements VendorEngine {
  readonly name = 'yuanbao'
  readonly displayName = '元宝'
  readonly homeUrl = 'https://yuanbao.tencent.com'
  readonly preloadScript = 'yuanbao-capture.js'

  parseConversationUrl(url: string): string | null {
    // URL pattern: /chat/{agentId}/{conversationId} or /chat/{conversationId}
    const m = url.match(/\/chat\/[a-zA-Z0-9_-]+\/([a-zA-Z0-9_-]+)/)
    if (m) return m[1]
    // Fallback: single-segment /chat/{id}
    const m2 = url.match(/\/chat\/([a-zA-Z0-9_-]+)\/?$/)
    if (m2) return m2[1]
    return null
  }

  getChatPageUrl(vendorId: string): string {
    // Yuanbao URL format: /chat/{agentId}/{conversationId}
    // The agent ID is fixed for the default agent
    return `https://yuanbao.tencent.com/chat/naQivTmsDa/${vendorId}`
  }

  buildDeleteRequest(
    vendorIds: string[],
    _queryStr: string,
    _cookies: string
  ): DeleteRequest {
    // Yuanbao delete API: POST /api/user/agent/conversation/v1/clear
    // Body: { conversationIds: [id], uiOptions: { noToast: true } }
    return {
      url: 'https://yuanbao.tencent.com/api/user/agent/conversation/v1/clear',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationIds: vendorIds, uiOptions: { noToast: true } })
    }
  }

  parseDeleteResponse(data: unknown): DeleteResult {
    const d = data as Record<string, unknown>
    // Yuanbao returns { code: 0, data: ... } on success
    const success = d?.code === 0 || d?.ret === 0
    return { success, results: {} }
  }

  getExtractQueryParamsScript(): string {
    // Yuanbao delete API doesn't require extra query params
    return `''`
  }
}
