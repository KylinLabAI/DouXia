import type { VendorEngine, DeleteRequest, DeleteResult } from './types'

/**
 * \u817e\u8baf\u5143\u5b9d\u5f15\u64ce
 *
 * \u6ce8\u610f\uff1a\u5220\u9664 API \u7684\u5177\u4f53\u7aef\u70b9\u548c\u53c2\u6570\u683c\u5f0f\u9700\u8981\u901a\u8fc7\u7f51\u7edc\u62e6\u622a\u786e\u8ba4\u3002
 * \u4e0b\u9762\u7684\u5b9e\u73b0\u57fa\u4e8e\u5e38\u89c1\u7684\u817e\u8baf Web API \u6a21\u5f0f\uff0c\u53ef\u80fd\u9700\u8981\u6839\u636e\u5b9e\u9645\u62e6\u622a\u7ed3\u679c\u8c03\u6574\u3002
 */
export class YuanbaoEngine implements VendorEngine {
  readonly name = 'yuanbao'
  readonly displayName = '\u5143\u5b9d'
  readonly homeUrl = 'https://yuanbao.tencent.com'
  readonly preloadScript = 'yuanbao-capture.js'

  parseConversationUrl(url: string): string | null {
    // \u5143\u5b9d\u7684 URL \u683c\u5f0f\u5f85\u786e\u8ba4\uff0c\u5e38\u89c1\u6a21\u5f0f\u5982 /chat/{id}
    const m = url.match(/\/chat\/([a-zA-Z0-9_-]+)/)
    return m ? m[1] : null
  }

  getChatPageUrl(vendorId: string): string {
    return `https://yuanbao.tencent.com/chat/${vendorId}`
  }

  buildDeleteRequest(
    vendorIds: string[],
    _queryStr: string,
    _cookies: string
  ): DeleteRequest {
    // TODO: \u901a\u8fc7\u7f51\u7edc\u62e6\u622a\u786e\u8ba4\u5b9e\u9645\u7aef\u70b9\u548c\u53c2\u6570\u683c\u5f0f
    return {
      url: '/api/chat/conv_list/del',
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
    const d = data as any
    const success = d.ret === 0 || d.code === 0
    return { success, results: {} }
  }

  getExtractQueryParamsScript(): string {
    // \u5143\u5b9d\u53ef\u80fd\u4e0d\u9700\u8981\u989d\u5916\u7684 query params\uff0c\u4f46\u4fdd\u7559\u63a5\u53e3\u4ee5\u5907\u7528
    return `
      (() => {
        const entries = performance.getEntriesByType('resource');
        for (const e of entries) {
          if (e.name && e.name.includes('/api/chat/')) {
            const qIdx = e.name.indexOf('?');
            if (qIdx > 0) {
              const url = new URL(e.name, window.location.origin);
              return url.search;
            }
          }
        }
        return '';
      })()
    `
  }
}
