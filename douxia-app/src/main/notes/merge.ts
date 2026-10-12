import type { Conversation, Message } from '../database'

export interface MergedConversation {
  id: string
  title: string
  text: string
}

type ConversationWithMessages = Conversation & { messages: Message[] }

// Plan §2.3 formatting for one conversation — callers hand in rows they
// already hold (avoids re-querying getConversation).
export function formatConversation(conv: ConversationWithMessages): MergedConversation {
  const lines = conv.messages.map((m) => `${m.role === 'user' ? '问' : '答'}: ${m.content}`)
  return {
    id: conv.id,
    title: conv.title,
    text: `## 对话: ${conv.title}\n${lines.join('\n')}`
  }
}

// knowledge-note-generation.md §2.3 (设计文档；原计划文档已删除):
//   ## 对话: <title>
//   问: <user message>
//   答: <assistant message>
// joined by \n---\n between conversations.
export function mergeConversationList(conversations: ConversationWithMessages[]): MergedConversation[] {
  return conversations.map(formatConversation)
}

export function mergedPromptText(items: MergedConversation[]): string {
  return items.map((i) => i.text).join('\n---\n')
}
