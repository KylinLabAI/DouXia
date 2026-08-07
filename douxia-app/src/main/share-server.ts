import * as L from "../shared/logger";
import { createServer, Server, IncomingMessage, ServerResponse } from 'http'
import { getConversation, listConversations } from './database'
import { networkInterfaces } from 'os'

let server: Server | null = null
let sharePort = 0

function getLocalIp(): string {
  const nets = networkInterfaces()
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]!) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address
      }
    }
  }
  return '127.0.0.1'
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderConversationHtml(id: string): string {
  const conv = getConversation(id)
  if (!conv) {
    return '<html><body><h1>对话不存在</h1></body></html>'
  }

  const messages = conv.messages
    .map(
      (m) =>
        `<div class="msg ${m.role}">
          <div class="role">${m.role === 'user' ? '👤 用户' : '🤖 AI'}</div>
          <div class="content">${escapeHtml(m.content)}</div>
        </div>`
    )
    .join('')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(conv.title)} - 豆匣分享</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 800px; margin: 0 auto; padding: 20px; background: #f5f7fa; color: #333; }
    h1 { font-size: 20px; padding: 16px 0; border-bottom: 2px solid #409eff; margin-bottom: 16px; }
    .meta { font-size: 12px; color: #909399; margin-bottom: 16px; }
    .msg { padding: 12px 16px; border-radius: 8px; margin-bottom: 12px; }
    .msg.user { background: #ecf5ff; margin-left: 40px; }
    .msg.assistant { background: #fff; border: 1px solid #e4e7ed; margin-right: 40px; }
    .role { font-size: 12px; color: #909399; margin-bottom: 6px; }
    .content { font-size: 14px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }
    .footer { margin-top: 24px; text-align: center; font-size: 12px; color: #c0c4cc; }
  </style>
</head>
<body>
  <h1>${escapeHtml(conv.title)}</h1>
  <div class="meta">${conv.created_at} · ${conv.messages.length} 条消息</div>
  ${messages}
  <div class="footer">由 豆匣(DouXia) 分享</div>
</body>
</html>`
}

function renderIndexHtml(): string {
  const convs = listConversations({ status: 'active', page: 1, pageSize: 50 })
  const items = convs.items
    .map(
      (c) =>
        `<li><a href="/conversation/${encodeURIComponent(c.id)}">${escapeHtml(c.title || '未命名对话')}</a>
         <span class="date">${c.created_at?.slice(0, 10) || ''}</span></li>`
    )
    .join('')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>豆匣 - 对话分享</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; }
    h1 { font-size: 20px; margin-bottom: 16px; color: #409eff; }
    ul { list-style: none; }
    li { padding: 10px 0; border-bottom: 1px solid #eee; display: flex; justify-content: space-between; align-items: center; }
    a { color: #303133; text-decoration: none; }
    a:hover { color: #409eff; }
    .date { font-size: 12px; color: #c0c4cc; }
  </style>
</head>
<body>
  <h1>豆匣 对话分享</h1>
  <ul>${items}</ul>
</body>
</html>`
}

function handleRequest(req: IncomingMessage, res: ServerResponse): void {
  const url = req.url || '/'

  if (url === '/' || url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(renderIndexHtml())
    return
  }

  const match = url.match(/^\/conversation\/(.+)$/)
  if (match) {
    const id = decodeURIComponent(match[1])
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(renderConversationHtml(id))
    return
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end('Not Found')
}

export function startShareServer(port = 8230): { url: string; port: number } {
  if (server) {
    return { url: `http://${getLocalIp()}:${sharePort}`, port: sharePort }
  }

  server = createServer(handleRequest)
  server.listen(port, '0.0.0.0', () => {
    L.clog("share-server", `[share] LAN share server started on port ${port}`)
  })
  sharePort = port
  return { url: `http://${getLocalIp()}:${port}`, port }
}

export function stopShareServer(): void {
  if (server) {
    server.close()
    server = null
    sharePort = 0
    L.clog("share-server", '[share] LAN share server stopped')
  }
}

export function isShareServerRunning(): boolean {
  return server !== null
}

export function getShareUrl(): string {
  if (!server) return ''
  return `http://${getLocalIp()}:${sharePort}`
}
