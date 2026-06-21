import type { VendorEngine, DeleteRequest, DeleteResult } from './types'

/**
 * ChatGPT engine (stub implementation).
 *
 * Platform: chatgpt.com
 * Full capture/scraping logic will be added after DOM analysis.
 */
export class GptEngine implements VendorEngine {
  readonly name = 'gpt'
  readonly displayName = 'ChatGPT'
  readonly homeUrl = 'https://chatgpt.com'
  readonly preloadScript = 'gpt-capture.js'

  parseConversationUrl(url: string): string | null {
    // URL pattern: /c/{conversation-id}
    const m = url.match(/\/c\/([a-f0-9-]+)/i)
    if (m) return m[1]
    return null
  }

  getChatPageUrl(vendorId: string): string {
    return `https://chatgpt.com/c/${vendorId}`
  }

  buildDeleteRequest(
    _vendorIds: string[],
    _queryStr: string,
    _cookies: string
  ): DeleteRequest {
    // TODO: Implement after analyzing ChatGPT delete API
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
