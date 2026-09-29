/**
 * Conversation → Markdown / HTML rendering, shared by the Electron GUI export
 * flow (src/main/export.ts) and the headless CLI (src/cli).
 *
 * Pure text generation only: no Electron `dialog`/`BrowserWindow`, no DOM, no
 * filesystem. Path resolution and file writing stay with each entry point.
 */

/** Structural view of a stored conversation — matches `database.getConversation()` without importing it. */
export interface ExportableConversation {
  id: string
  title: string
  created_at: string
  summary?: string | null
  tags?: { name: string }[] | null
  messages: { role: string; content: string }[]
}

export function sanitizeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, '_').substring(0, 200)
}

export function conversationToMarkdown(conv: ExportableConversation): string {
  const lines: string[] = []
  lines.push(`# ${conv.title || '未命名对话'}`)
  lines.push('')
  lines.push(`> 创建时间: ${conv.created_at}`)
  if (conv.tags && conv.tags.length > 0) {
    lines.push(`> 标签: ${conv.tags.map((t) => t.name).join(', ')}`)
  }
  if (conv.summary) {
    lines.push(`> 摘要: ${conv.summary}`)
  }
  lines.push('')
  lines.push('---')
  lines.push('')

  for (const msg of conv.messages) {
    if (msg.role === 'user') {
      lines.push(`## 🧑 提问`)
      lines.push('')
      lines.push(msg.content)
    } else {
      lines.push(`## 🤖 回答`)
      lines.push('')
      lines.push(msg.content)
    }
    lines.push('')
  }

  return lines.join('\n')
}

export function conversationToHtml(conv: ExportableConversation): string {
  const md = conversationToMarkdown(conv)
  // Simple markdown-to-html (basic conversion)
  let html = md
    .replace(/^### (.+)$/gm, '<h3>$1</h3>')
    .replace(/^## (.+)$/gm, '<h2>$1</h2>')
    .replace(/^# (.+)$/gm, '<h1>$1</h1>')
    .replace(/^> (.+)$/gm, '<blockquote>$1</blockquote>')
    .replace(/^---$/gm, '<hr>')
    .replace(/```(\w*)\n([\s\S]*?)```/gm, '<pre><code class="$1">$2</code></pre>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n\n/g, '</p><p>')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>${conv.title}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 800px; margin: 40px auto; padding: 0 20px; line-height: 1.6; color: #333; }
  h1 { border-bottom: 2px solid #409EFF; padding-bottom: 8px; }
  h2 { color: #409EFF; margin-top: 24px; }
  blockquote { border-left: 4px solid #ddd; margin: 0; padding: 8px 16px; color: #666; background: #f9f9f9; }
  pre { background: #f5f5f5; padding: 16px; border-radius: 4px; overflow-x: auto; }
  code { background: #f0f0f0; padding: 2px 6px; border-radius: 3px; font-size: 0.9em; }
  pre code { background: none; padding: 0; }
  hr { border: none; border-top: 1px solid #eee; margin: 24px 0; }
</style>
</head>
<body>
<p>${html}</p>
</body>
</html>`
}
