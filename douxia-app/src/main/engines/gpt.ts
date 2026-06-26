import type { VendorEngine, DeleteRequest, DeleteResult } from './types'

/**
 * ChatGPT engine.
 *
 * Platform: chatgpt.com
 * Delete strategy: PATCH /backend-api/conversation/{id} with {is_visible: false}
 * Authentication: Bearer token extracted from __Secure-next-auth.session-token cookie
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
    vendorIds: string[],
    queryStr: string,
    _cookies: string
  ): DeleteRequest {
    const vid = vendorIds[0]
    // queryStr contains the session token extracted from __Secure-next-auth.session-token cookie
    const sessionToken = queryStr || ''
    return {
      url: `https://chatgpt.com/backend-api/conversation/${vid}`,
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionToken}`
      },
      body: JSON.stringify({ is_visible: false })
    }
  }

  parseDeleteResponse(data: unknown): DeleteResult {
    // ChatGPT PATCH returns 200 with empty body on success (JSON parse fails)
    // Or 200 with success JSON. Check HTTP status from the result object.
    const d = data as any
    const success = d?.status >= 200 && d?.status < 300
    return { success, results: {} }
  }

  getExtractQueryParamsScript(): string {
    // Get the Bearer token captured from API calls by the preload script
    return `
      (() => {
        return window.__gptCapturedToken || '';
      })()
    `
  }
}
