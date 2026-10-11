import { describe, it, expect, beforeEach } from 'vitest'

import { mergeConversationList, mergedPromptText } from '../src/main/notes/merge'

const conversations: Record<string, any> = {}

describe('mergeConversationList', () => {
  beforeEach(() => {
    Object.keys(conversations).forEach((k) => delete conversations[k])
  })

  it('formats each conversation as 问/答 blocks joined by ---', () => {
    conversations['c1'] = {
      id: 'c1',
      title: '对话一',
      messages: [
        { role: 'user', content: 'Q1', seq_order: 0 },
        { role: 'assistant', content: 'A1', seq_order: 1 }
      ]
    }
    conversations['c2'] = {
      id: 'c2',
      title: '对话二',
      messages: [
        { role: 'user', content: 'Q2', seq_order: 0 },
        { role: 'assistant', content: 'A2', seq_order: 1 }
      ]
    }

    const merged = mergeConversationList([conversations['c1'], conversations['c2']])
    expect(merged).toHaveLength(2)
    expect(merged[0].text).toBe('## 对话: 对话一\n问: Q1\n答: A1')
    expect(mergedPromptText(merged)).toBe('## 对话: 对话一\n问: Q1\n答: A1\n---\n## 对话: 对话二\n问: Q2\n答: A2')
  })

  it('formats exactly the rows it is given, in order', () => {
    conversations['c1'] = {
      id: 'c1',
      title: '仅存对话',
      messages: [{ role: 'user', content: 'Q', seq_order: 0 }]
    }
    const merged = mergeConversationList([conversations['c1']])
    expect(merged).toHaveLength(1)
    expect(merged[0].id).toBe('c1')
  })

  it('treats non-user roles as 答', () => {
    conversations['c1'] = {
      id: 'c1',
      title: 't',
      messages: [{ role: 'system', content: 'S', seq_order: 0 }]
    }
    expect(mergeConversationList([conversations['c1']])[0].text).toBe('## 对话: t\n答: S')
  })
})
