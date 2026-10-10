import { getConversation } from '../database'
import * as L from '../../shared/logger'

export interface MergedConversation {
  id: string
  title: string
  text: string
}

// knowledge-note-generation-plan.md §2.3:
//   ## 对话: <title>
//   问: <user message>
//   答: <assistant message>
// joined by \n---\n between conversations.
export function mergeConversations(conversationIds: string[]): MergedConversation[] {
  const merged: MergedConversation[] = []
  for (const id of conversationIds) {
    const conv = getConversation(id)
    if (!conv) {
      L.warn('notes', 'merge: conversation not found, skipped', { conversation_id: id })
      continue
    }
    const lines = conv.messages.map(
      (m) => `${m.role === 'user' ? '问' : '答'}: ${m.content}`
    )
    merged.push({
      id: conv.id,
      title: conv.title,
      text: `## 对话: ${conv.title}\n${lines.join('\n')}`
    })
  }
  return merged
}

export function mergedPromptText(items: MergedConversation[]): string {
  return items.map((i) => i.text).join('\n---\n')
}
