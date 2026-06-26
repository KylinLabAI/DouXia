import { describe, it, expect, beforeEach } from 'vitest'
import { JSDOM } from 'jsdom'

/**
 * Tests for the doubao DOM message scraping logic.
 *
 * These tests simulate the doubao virtual list DOM structure
 * and verify the scraping heuristics produce correct results.
 */

// Simulate the scraping function used in ipc.ts executeJavaScript
function scrapeMessages(document: Document): { role: string; content: string }[] {
  const msgs: { role: string; content: string }[] = []

  // ═══ Find .list_items virtual list container ═══
  const listItems = document.querySelector('.list_items')
  if (listItems) {
    const rows = listItems.children
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      const text = (row.textContent || '').trim()
      if (text.length < 2) continue
      // Skip padding/indicator rows
      if (row.innerHTML.indexOf('v_list_top_indicator') !== -1) continue
      if (row.innerHTML.indexOf('v_list_bottom_indicator') !== -1) continue
      // Determine role: assistant messages have data-copy-telemetry attribute
      // (justify-end exists in ALL rows via a hidden spacer, so it's unreliable)
      let role = 'user'
      if (row.querySelector('[data-copy-telemetry]')) role = 'assistant'
      msgs.push({ role, content: text.slice(0, 30000) })
    }
  }

  return msgs
}

function createDoubaoDOM(messages: { role: 'user' | 'assistant'; text: string }[]): Document {
  const msgDivs = messages.map((msg) => {
    // Real doubao DOM: ALL rows have a hidden justify-end spacer element
    // User messages have justify-end on the content container + no data-copy-telemetry
    // Assistant messages have data-copy-telemetry on the content div
    const justifyClass = msg.role === 'user' ? 'flex flex-row w-full justify-end' : 'flex flex-row w-full'
    const copyAttr = msg.role === 'assistant' ? ' data-copy-telemetry="right_click_copy"' : ''
    // Every row has this hidden spacer with justify-end (opacity-0, pointer-events-none)
    const hiddenSpacer = '<div class="flex flex-col justify-end h-40 w-full select-none opacity-0 pointer-events-none"></div>'
    return `<div class=" v_list_row"><div><div class="pl-8 pr-0 w-full"><div class="my-0 w-full mx-auto"><div class="w-full inner-item-BjaxFt" data-target-id="message-box-target-id"><div class="w-full"><div${copyAttr} class="${justifyClass} max-w-full s-font-base">${msg.text}</div></div></div></div></div>${hiddenSpacer}</div></div>`
  })

  const html = `
    <html><body>
      <main>
        <div class="scroller v_list_scroller">
          <div class="scroller_content">
            <div class="list_items">
              <div class="v_list_row"><div><div class="v_list_top_indicator" style="width:0;height:50px"></div></div></div>
              ${msgDivs.join('\n')}
              <div class="v_list_row"><div><div class="v_list_bottom_indicator" style="width:0;height:50px"></div></div></div>
            </div>
          </div>
        </div>
      </main>
    </body></html>
  `
  const dom = new JSDOM(html)
  return dom.window.document
}

describe('doubao message scraping', () => {
  it('extracts 4 messages with correct alternating roles', () => {
    const doc = createDoubaoDOM([
      { role: 'user', text: '测试下，你用的是什么model？' },
      { role: 'assistant', text: '我是豆包，由字节跳动基于自研 Seed 大模型基座独立研发。' },
      { role: 'user', text: '当前在市场上model 性能排名是怎样的？' },
      { role: 'assistant', text: '2026 年最新大模型性能排名...' }
    ])

    const msgs = scrapeMessages(doc)
    expect(msgs).toHaveLength(4)
    expect(msgs[0]).toEqual({ role: 'user', content: '测试下，你用的是什么model？' })
    expect(msgs[1]).toEqual({ role: 'assistant', content: '我是豆包，由字节跳动基于自研 Seed 大模型基座独立研发。' })
    expect(msgs[2]).toEqual({ role: 'user', content: '当前在市场上model 性能排名是怎样的？' })
    expect(msgs[3]).toEqual({ role: 'assistant', content: '2026 年最新大模型性能排名...' })
  })

  it('correctly identifies roles by data-copy-telemetry attribute', () => {
    const doc = createDoubaoDOM([
      { role: 'user', text: 'Hello' },
      { role: 'assistant', text: 'Hi there' }
    ])

    const msgs = scrapeMessages(doc)
    expect(msgs).toHaveLength(2)
    expect(msgs[0].role).toBe('user')
    expect(msgs[1].role).toBe('assistant')
  })

  it('skips top and bottom indicator rows', () => {
    const doc = createDoubaoDOM([
      { role: 'user', text: 'Only message' }
    ])

    const msgs = scrapeMessages(doc)
    // Should get only 1 message, not 3 (top indicator + message + bottom indicator)
    expect(msgs).toHaveLength(1)
    expect(msgs[0].content).toBe('Only message')
  })

  it('skips empty text rows', () => {
    const doc = createDoubaoDOM([
      { role: 'user', text: '' },
      { role: 'user', text: 'Real message' },
      { role: 'assistant', text: 'Response' }
    ])

    const msgs = scrapeMessages(doc)
    expect(msgs).toHaveLength(2)
    expect(msgs[0].content).toBe('Real message')
  })

  it('handles single message conversation', () => {
    const doc = createDoubaoDOM([
      { role: 'user', text: '你好' }
    ])

    const msgs = scrapeMessages(doc)
    expect(msgs).toHaveLength(1)
    expect(msgs[0].role).toBe('user')
  })

  it('returns empty array when no list_items found', () => {
    const dom = new JSDOM('<html><body><main><div>No chat here</div></main></body></html>')
    const msgs = scrapeMessages(dom.window.document)
    expect(msgs).toHaveLength(0)
  })

  it('handles long assistant response with mixed content', () => {
    const longText = '搜索 3 个关键词，参考 18 篇资料\n' +
      '2026 年最新大模型性能排名（依据 LMSYS Chatbot Arena、MT-Bench、SuperCLUE 权威榜单）\n' +
      'Claude Opus 4.6（Anthropic）：综合榜第 1\n' +
      'Gemini Preview（Google）：第 2\n' +
      'GPT-5.5 Thinking（OpenAI）：第 3'

    const doc = createDoubaoDOM([
      { role: 'user', text: '当前在市场上model 性能排名是怎样的？' },
      { role: 'assistant', text: longText }
    ])

    const msgs = scrapeMessages(doc)
    expect(msgs).toHaveLength(2)
    expect(msgs[0].role).toBe('user')
    expect(msgs[1].role).toBe('assistant')
    expect(msgs[1].content).toContain('Claude Opus')
    expect(msgs[1].content).toContain('GPT-5.5')
  })

  it('never assigns all messages the same role when there are multiple', () => {
    // This is the specific regression that was reported
    const doc = createDoubaoDOM([
      { role: 'user', text: 'Q1' },
      { role: 'assistant', text: 'A1' },
      { role: 'user', text: 'Q2' },
      { role: 'assistant', text: 'A2' }
    ])

    const msgs = scrapeMessages(doc)
    expect(msgs.length).toBeGreaterThanOrEqual(2)
    const roles = new Set(msgs.map(m => m.role))
    expect(roles.size).toBe(2) // Must have BOTH 'user' and 'assistant'
  })

  it('does not misdetect roles when all rows contain hidden justify-end spacer', () => {
    // Real doubao DOM bug: every row has a hidden spacer with justify-end class
    // Old code used [class*="justify-end"] → all rows matched → all "user"
    // New code uses [data-copy-telemetry] to detect assistant → correct roles
    const doc = createDoubaoDOM([
      { role: 'user', text: 'Question about models' },
      { role: 'assistant', text: 'I am Doubao, built on Seed foundation model.' },
      { role: 'user', text: 'How does it rank?' },
      { role: 'assistant', text: 'Here are the latest rankings...' }
    ])

    const msgs = scrapeMessages(doc)
    expect(msgs).toHaveLength(4)
    // Verify the hidden spacer doesn't cause all to be user
    expect(msgs[0].role).toBe('user')
    expect(msgs[1].role).toBe('assistant')
    expect(msgs[2].role).toBe('user')
    expect(msgs[3].role).toBe('assistant')

    // Verify justify-end is present in ALL content rows (proving old detection was wrong)
    const dom = new JSDOM(doc.documentElement.outerHTML)
    const rows = dom.window.document.querySelectorAll('.v_list_row')
    let justifyEndCount = 0
    rows.forEach((row) => {
      if (row.querySelector('[class*="justify-end"]')) justifyEndCount++
    })
    // All 4 content rows should have justify-end (via hidden spacer)
    // (indicator rows don't have the spacer)
    expect(justifyEndCount).toBe(4)
  })
})
