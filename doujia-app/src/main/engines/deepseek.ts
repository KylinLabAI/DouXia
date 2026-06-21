import type { VendorEngine, DeleteRequest, DeleteResult } from './types'

/**
 * DeepSeek Chat engine (stub implementation).
 *
 * Platform: chat.deepseek.com
 * Full capture/scraping logic will be added after DOM analysis.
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
    _vendorIds: string[],
    _queryStr: string,
    _cookies: string
  ): DeleteRequest {
    // TODO: Implement after analyzing DeepSeek delete API
    return {
      url: '',
      method: 'POST',
      headers: {},
      body: ''
    }
  }

  parseDeleteResponse(_data: unknown): DeleteResult {
    return { success: false, results: {} }
  }

  getExtractQueryParamsScript(): string {
    return `''`
  }
}
