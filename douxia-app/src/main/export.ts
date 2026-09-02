import { getConversation, getKnowledgeCard } from './database'
import { dialog, BrowserWindow } from 'electron'
import { writeFileSync, mkdirSync, existsSync } from 'fs'
import { join, dirname } from 'path'

function sanitizeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, '_').substring(0, 200)
}

/**
 * Resolve the export file path. If defaultDir is set, save directly without dialog.
 * Otherwise show a save dialog.
 */
async function resolveExportPath(
  title: string,
  ext: string,
  filterName: string,
  defaultDir?: string
): Promise<string | null> {
  const fileName = `${sanitizeFilename(title || '对话')}.${ext}`

  if (defaultDir && existsSync(defaultDir)) {
    const filePath = join(defaultDir, fileName)
    mkdirSync(dirname(filePath), { recursive: true })
    return filePath
  }

  const window = BrowserWindow.getFocusedWindow()
  const result = await dialog.showSaveDialog(window!, {
    title: `导出 ${filterName}`,
    defaultPath: defaultDir ? join(defaultDir, fileName) : fileName,
    filters: [{ name: filterName, extensions: [ext] }]
  })

  if (result.canceled || !result.filePath) return null
  return result.filePath
}

function conversationToMarkdown(conv: NonNullable<ReturnType<typeof getConversation>>): string {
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

function conversationToHtml(conv: NonNullable<ReturnType<typeof getConversation>>): string {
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

export async function exportMarkdown(conversationId: string, defaultDir?: string): Promise<string | null> {
  const conv = getConversation(conversationId)
  if (!conv) throw new Error('CONVERSATION_NOT_FOUND')

  const filePath = await resolveExportPath(conv.title, 'md', 'Markdown', defaultDir)
  if (!filePath) return null

  const content = conversationToMarkdown(conv)
  writeFileSync(filePath, content, 'utf-8')
  return filePath
}

export async function exportHtml(conversationId: string, defaultDir?: string): Promise<string | null> {
  const conv = getConversation(conversationId)
  if (!conv) throw new Error('CONVERSATION_NOT_FOUND')

  const filePath = await resolveExportPath(conv.title, 'html', 'HTML', defaultDir)
  if (!filePath) return null

  const content = conversationToHtml(conv)
  writeFileSync(filePath, content, 'utf-8')
  return filePath
}

export async function exportPdf(conversationId: string, defaultDir?: string): Promise<string | null> {
  const conv = getConversation(conversationId)
  if (!conv) throw new Error('CONVERSATION_NOT_FOUND')

  const filePath = await resolveExportPath(conv.title, 'pdf', 'PDF', defaultDir)
  if (!filePath) return null

  // Create a hidden window to render HTML then print to PDF
  const htmlContent = conversationToHtml(conv)
  const printWin = new BrowserWindow({ show: false, width: 800, height: 600 })
  await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`)
  const pdfData = await printWin.webContents.printToPDF({
    printBackground: true,
    margins: { marginType: 'none' }
  })
  printWin.close()

  writeFileSync(filePath, pdfData)
  return filePath
}

export function generateSnippet(conversationId: string): string {
  const conv = getConversation(conversationId)
  if (!conv) throw new Error('CONVERSATION_NOT_FOUND')

  const firstQuestion = conv.messages.find((m) => m.role === 'user')?.content.slice(0, 100) || ''
  const summary = conv.summary || firstQuestion

  return `> **${conv.title}** (${conv.created_at})
> ${summary}
> 来源: 豆匣本地对话 #${conv.id.slice(0, 8)}`
}

export async function exportCardMarkdown(cardId: number, defaultDir?: string): Promise<string | null> {
  const card = getKnowledgeCard(cardId)
  if (!card) throw new Error('CARD_NOT_FOUND')

  const filePath = await resolveExportPath(card.title, 'md', 'Markdown', defaultDir)
  if (!filePath) return null

  const lines: string[] = []
  lines.push(`# ${card.title}`)
  lines.push('')
  lines.push(`> 创建时间: ${card.created_at}`)
  lines.push('')
  lines.push('---')
  lines.push('')
  lines.push(card.content)
  lines.push('')

  writeFileSync(filePath, lines.join('\n'), 'utf-8')
  return filePath
}

export async function batchExportMarkdown(conversationIds: string[], defaultDir?: string): Promise<string[]> {
  let dir = defaultDir

  if (!dir || !existsSync(dir)) {
    const window = BrowserWindow.getFocusedWindow()
    const result = await dialog.showOpenDialog(window!, {
      title: '选择导出目录',
      defaultPath: dir || undefined,
      properties: ['openDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return []
    dir = result.filePaths[0]
  }

  const filePaths: string[] = []
  for (const id of conversationIds) {
    const conv = getConversation(id)
    if (!conv) continue
    const fileName = `${sanitizeFilename(conv.title || id.slice(0, 8))}.md`
    const filePath = join(dir, fileName)
    const content = conversationToMarkdown(conv)
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, content, 'utf-8')
    filePaths.push(filePath)
  }

  return filePaths
}
