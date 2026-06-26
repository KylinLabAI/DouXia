import type { VendorEngine, DeleteRequest, DeleteResult } from './types'

/**
 * DeepSeek Chat engine.
 *
 * Platform: chat.deepseek.com
 * Delete strategy: POST /api/v0/chat/delete_session with chat_session_id
 * Authentication: Bearer token from localStorage (ds_session_token)
 */
export class DeepseekEngine implements VendorEngine {
  readonly name = 'deepseek'
  readonly displayName = 'DeepSeek'
  readonly homeUrl = 'https://chat.deepseek.com'
  readonly preloadScript = 'deepseek-capture.js'

  parseConversationUrl(url: string): string | null {
    // URL pattern: /a/chat/s/{uuid}
    const m = url.match(/\/a\/chat\/s\/([a-f0-9-]+)/i)
    if (m) return m[1]
    return null
  }

  getChatPageUrl(vendorId: string): string {
    return `https://chat.deepseek.com/a/chat/s/${vendorId}`
  }

  buildDeleteRequest(
    vendorIds: string[],
    queryStr: string,
    _cookies: string
  ): DeleteRequest {
    const vid = vendorIds[0]
    // queryStr contains the Bearer token extracted from localStorage (JSON parsed .value)
    const authToken = queryStr || ''
    return {
      url: 'https://chat.deepseek.com/api/v0/chat_session/delete',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`
      },
      body: JSON.stringify({ chat_session_id: vid })
    }
  }

  parseDeleteResponse(data: unknown): DeleteResult {
    // DeepSeek returns {"code":0,"data":{},"msg":"success"} on success
    const d = data as any
    const success = d?.code === 0 || d?.msg === 'success'
    return { success, results: {} }
  }

  getExtractQueryParamsScript(): string {
    // Get the Bearer token captured from localStorage by the preload script
    return `
      (() => {
        return window.__deepseekCapturedToken || '';
      })()
    `
  }
}
