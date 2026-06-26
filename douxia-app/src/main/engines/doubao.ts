import type { VendorEngine, DeleteRequest, DeleteResult } from './types'

export class DoubaoEngine implements VendorEngine {
  readonly name = 'doubao'
  readonly displayName = '\u8c46\u5305'
  readonly homeUrl = 'https://www.doubao.com'
  readonly preloadScript = 'doubao-capture.js'

  parseConversationUrl(url: string): string | null {
    const m = url.match(/\/chat\/(\d+)/)
    return m ? m[1] : null
  }

  getChatPageUrl(vendorId: string): string {
    return `https://www.doubao.com/chat/${vendorId}`
  }

  buildDeleteRequest(
    vendorIds: string[],
    queryStr: string,
    _cookies: string
  ): DeleteRequest {
    const seqId =
      'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
      })

    return {
      url: '/im/conversation/batch_del_user_conv' + queryStr,
      method: 'POST',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/json; encoding=utf-8',
        'Agw-Js-Conv': 'str'
      },
      body: JSON.stringify({
        cmd: 4171,
        uplink_body: {
          batch_delete_user_conversation_uplink_body: {
            conversation_id: vendorIds,
            delete_all: false,
            conversation_type: 3
          }
        },
        sequence_id: seqId,
        channel: 2,
        version: '1'
      })
    }
  }

  parseDeleteResponse(data: unknown): DeleteResult {
    const d = data as any
    const success = d.status_code === 0
    const results: Record<string, boolean> = {}
    // doubao API deletes in batch, doesn't return per-id results
    // so we mark all as success if status_code === 0
    if (
      d.downlink_body?.batch_delete_user_conversation_downlink_body
        ?.result !== undefined
    ) {
      // result is available
    }
    return { success, results }
  }

  getExtractQueryParamsScript(): string {
    return `
      (() => {
        if (window.__capturedAPICalls) {
          for (const call of window.__capturedAPICalls) {
            if (call.url && call.url.includes('/im/')) {
              const qIdx = call.url.indexOf('?');
              if (qIdx > 0) return call.url.substring(qIdx);
            }
          }
        }
        const entries = performance.getEntriesByType('resource');
        for (const e of entries) {
          if (e.name && e.name.includes('/im/chain/recent_conv')) {
            const qIdx = e.name.indexOf('?');
            if (qIdx > 0) {
              const url = new URL(e.name, window.location.origin);
              return url.search;
            }
          }
        }
        for (const e of entries) {
          if (e.name && e.name.includes('version_code=') && e.name.includes('device_id=')) {
            const url = new URL(e.name, window.location.origin);
            return url.search;
          }
        }
        return '';
      })()
    `
  }
}
