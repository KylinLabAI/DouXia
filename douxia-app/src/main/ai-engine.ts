import { getPrompt } from './database'
import { ensureAiProfilesMigrated, getActiveProfile, BUILTIN_AGENT, type AiProfile } from './ai-profiles'
import { runAgentTurn, ZhixiaError } from './zhixia'
import { info as L_info, warn as L_warn } from '../shared/logger'

interface AiResponse {
  content: string
}

/**
 * AI task execution (TODO-044): every AI capability runs through the user's
 * selected ZhiXia agent profile via `runAgentTurn` — DouXia never calls a raw
 * provider HTTP endpoint. Profiles and their KylinKeystore credentials come
 * from ai-profiles (TODO-043); the legacy single-provider HTTP path is gone.
 *
 * Retry policy (tech design §6.2): the timeout class is the ONLY auto-retryable
 * failure class — one automatic retry, then the error surfaces. Missing binary,
 * config and auth failures are fatal and never retried (the CeXia claim-loop
 * lesson: fatal classes must stop immediately). Per-call budget follows the
 * documented AI 调用 policy: 60 s timeout, at most 2 attempts.
 */
const TASK_TIMEOUT_SECS = 60
const MAX_ATTEMPTS = 2

/** Compose the task brief: the task's existing instructions (which already
 * carry the output format), the task input, and an explicit output contract. */
function buildTaskBrief(systemPrompt: string, userPrompt: string): string {
  return [
    systemPrompt,
    '# 任务输入',
    userPrompt,
    '# 输出要求',
    '只输出符合上述指令所要求格式的最终内容，不要输出任何解释、思考过程或其他文字。'
  ].join('\n\n')
}

/** Map an AiProfile onto the runner's ProbeProfile shape. */
function profileToRunner(p: AiProfile) {
  return { agent: p.agent, useByok: p.useByok, provider: p.provider, baseUrl: p.baseUrl, model: p.model }
}

/** Resolve the active profile for a task run. Throws the sentinel
 * `AI_NOT_CONFIGURED` (mapped to a friendly message by the IPC layer) when no
 * usable profile exists. */
async function resolveTaskProfile(): Promise<AiProfile> {
  const migration = await ensureAiProfilesMigrated()
  if (!migration.ok) {
    throw new ZhixiaError('config', `AI 配置迁移失败：${migration.error ?? '未知原因'}。原配置保持不变，请在设置中检查 ZhiXia 后重试。`)
  }
  const profile = getActiveProfile()
  if (!profile) throw new Error('AI_NOT_CONFIGURED')
  // A key-consuming profile with no staged key cannot run: fail with the same
  // sentinel so the user is pointed at the settings page.
  if ((profile.agent === BUILTIN_AGENT || profile.useByok) && !profile.hasKey) {
    throw new Error('AI_NOT_CONFIGURED')
  }
  return profile
}

export async function callAi(systemPrompt: string, userPrompt: string): Promise<AiResponse> {
  const profile = await resolveTaskProfile()
  const prompt = buildTaskBrief(systemPrompt, userPrompt)
  const promptBytes = Buffer.byteLength(prompt, 'utf8')

  let lastError: unknown
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      L_info('ai-engine', '[ai] task run start', { profile: profile.name, agent: profile.agent, attempt, promptBytes })
      const { text } = await runAgentTurn(profileToRunner(profile), prompt, { timeoutSecs: TASK_TIMEOUT_SECS })
      L_info('ai-engine', '[ai] task run ok', { profile: profile.name, agent: profile.agent, attempt, resultBytes: Buffer.byteLength(text, 'utf8') })
      return { content: text }
    } catch (err: any) {
      lastError = err
      const retryable = err instanceof ZhixiaError && err.retryable
      L_warn('ai-engine', `[ai] task run failed: ${err?.message ?? err}`, {
        profile: profile.name,
        agent: profile.agent,
        attempt,
        retryable,
        errorKind: err instanceof ZhixiaError ? err.kind : 'unknown'
      })
      if (!retryable || attempt === MAX_ATTEMPTS) break
    }
  }
  throw lastError
}

export async function classifyConversations(
  conversations: { id: string; title: string; preview: string }[]
): Promise<{ id: string; suggestedTags: string[] }[]> {
  const systemPrompt = getPrompt('classify') || `你是一个对话分类助手。根据对话的标题和内容预览，为每条对话推荐1-3个分类标签。
返回JSON数组格式：[{"id": "xxx", "tags": ["标签1", "标签2"]}]
只返回JSON，不要其他文字。`

  const userPrompt = conversations
    .map((c) => `ID: ${c.id}\n标题: ${c.title}\n预览: ${c.preview.slice(0, 200)}`)
    .join('\n---\n')

  const result = await callAi(systemPrompt, userPrompt)

  try {
    const parsed = JSON.parse(result.content)
    return parsed.map((item: any) => ({
      id: item.id,
      suggestedTags: item.tags || []
    }))
  } catch {
    return conversations.map((c) => ({ id: c.id, suggestedTags: [] }))
  }
}

export async function summarizeConversation(messages: { role: string; content: string }[]): Promise<string> {
  const systemPrompt = getPrompt('summarize') || '你是一个摘要生成助手。根据对话内容生成一段简短的中文摘要（50-100字），概括对话的主题和关键结论。只返回摘要文字。'

  const userPrompt = messages.map((m) => `${m.role === 'user' ? '用户' : 'AI'}: ${m.content}`).join('\n')

  const result = await callAi(systemPrompt, userPrompt)
  return result.content.trim()
}

export async function suggestCleanup(
  conversations: { id: string; title: string; messageCount: number; createdAt: string }[]
): Promise<{ id: string; reason: string; score: number }[]> {
  const systemPrompt = getPrompt('cleanup') || `你是一个对话清理顾问。分析对话列表，推荐可以清理的低价值对话。
评估标准：消息数极少（1-2条）、时间久远的时事类问题、测试性质的对话。
返回JSON数组：[{"id": "xxx", "reason": "推荐清理理由", "score": 0.8}]
score 0-1表示清理建议的置信度。只返回JSON。`

  const userPrompt = conversations
    .map((c) => `ID: ${c.id} | 标题: ${c.title} | 消息数: ${c.messageCount} | 创建时间: ${c.createdAt}`)
    .join('\n')

  const result = await callAi(systemPrompt, userPrompt)

  try {
    return JSON.parse(result.content)
  } catch {
    return []
  }
}

export async function extractKnowledge(
  conversations: { title: string; messages: { role: string; content: string }[] }[]
): Promise<{ title: string; content: string }> {
  const systemPrompt = getPrompt('extract_knowledge') || `你是一个知识提炼助手。从多个相关对话中提炼出一篇结构化的Markdown笔记。
要求：
1. 生成一个合适的标题
2. 内容包含：概述、关键知识点、实用建议、注意事项
3. 使用Markdown格式，包含标题、列表、代码块等
4. 去除重复内容，保留精华
返回格式：第一行是标题（不含#），后面是Markdown正文。`

  const userPrompt = conversations
    .map(
      (c) =>
        `## 对话: ${c.title}\n${c.messages.map((m) => `${m.role === 'user' ? '问' : '答'}: ${m.content}`).join('\n')}`
    )
    .join('\n\n---\n\n')

  const result = await callAi(systemPrompt, userPrompt)
  const lines = result.content.trim().split('\n')
  const title = lines[0].replace(/^#+\s*/, '').trim()
  const content = lines.slice(1).join('\n').trim()

  return { title: title || '知识笔记', content: content || result.content }
}

export async function clusterTopics(
  conversations: { id: string; title: string; preview: string }[]
): Promise<{ topic: string; conversationIds: string[] }[]> {
  const systemPrompt = getPrompt('cluster') || `你是一个对话聚类助手。根据对话标题和预览内容，将对话按主题聚类分组。
每个主题用一个简短名称（2-6个字）描述。
返回JSON数组格式：[{"topic": "主题名称", "ids": ["id1", "id2"]}]
一条对话只能归入一个主题，主题数量控制在3-10个之间。只返回JSON。`

  const userPrompt = conversations
    .map((c) => `ID: ${c.id}\n标题: ${c.title}\n预览: ${c.preview.slice(0, 150)}`)
    .join('\n---\n')

  const result = await callAi(systemPrompt, userPrompt)

  try {
    const parsed = JSON.parse(result.content)
    return parsed.map((item: any) => ({
      topic: item.topic,
      conversationIds: item.ids || []
    }))
  } catch {
    return [{ topic: '未分类', conversationIds: conversations.map((c) => c.id) }]
  }
}
