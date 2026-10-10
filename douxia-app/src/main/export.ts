import { getConversation, getKnowledgeCard } from './database'
import { dialog, BrowserWindow } from 'electron'
import { writeFileSync, mkdirSync, existsSync } from 'fs'
import { join, dirname } from 'path'
import { sanitizeFilename, conversationToMarkdown, conversationToHtml } from '../shared/conversation-export'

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
    margins: { top: 0, bottom: 0, left: 0, right: 0 }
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
