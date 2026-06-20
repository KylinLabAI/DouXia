import type { VendorEngine, DeleteRequest, DeleteResult } from './types'

/**
 * Yuanbao (腾讯元宝) engine.
 *
 * Platform details (analyzed from yuanbao.tencent.com):
 * - Next.js SPA with TDesign components
 * - URL: /chat/{agentId}/{conversationId}
 * - Sidebar: .yb-recent-conv-list with data-item-id attributes
 * - Messages: .agent-chat__bubble--human / .agent-chat__bubble--ai
 * - Delete API: POST /api/conv/delete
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
    return {
      url: '/api/conv/delete',
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        conversation_ids: vendorIds
      })
    }
  }

  parseDeleteResponse(data: unknown): DeleteResult {
    const d = data as Record<string, unknown>
    // Yuanbao typically returns { code: 0, message: 'success', data: ... }
    const success = d?.code === 0 || d?.ret === 0 || d?.status_code === 0
    const results: Record<string, boolean> = {}
    // If the API returns per-id results, map them
    if (d?.data && typeof d.data === 'object') {
      const dataObj = d.data as Record<string, unknown>
      if (Array.isArray(dataObj.failed_ids)) {
        const failedIds = new Set<string>(
          (dataObj.failed_ids as string[]).map(String)
        )
        // All IDs succeed unless listed in failed_ids
        // We don't know which IDs were requested here, so leave results empty
        void failedIds
      }
    }
    return { success, results }
  }

  getExtractQueryParamsScript(): string {
    // Yuanbao delete API doesn't require extra query params
    return `''`
  }
}
