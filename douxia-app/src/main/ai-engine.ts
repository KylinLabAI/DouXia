import { getSetting, getPrompt } from './database'

export type AiProvider = 'doubao' | 'qwen' | 'deepseek' | 'openai' | 'anthropic'

interface AiResponse {
  content: string
}

interface ProviderConfig {
  defaultBaseUrl: string
  defaultModel: string
  /** API format: 'openai' uses /chat/completions with Bearer auth; 'anthropic' uses /v1/messages with x-api-key */
  apiFormat: 'openai' | 'anthropic'
}

// Default models are the latest intended per-provider models. They are fully
// user-overridable per provider via 设置 → AI 引擎配置 → 模型.
const PROVIDER_CONFIGS: Record<AiProvider, ProviderConfig> = {
  doubao: {
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-seed-2.1-pro',
    apiFormat: 'openai'
  },
  qwen: {
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen3.7-max',
    apiFormat: 'openai'
  },
  deepseek: {
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-v4-pro',
    apiFormat: 'openai'
  },
  openai: {
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5.5',
    apiFormat: 'openai'
  },
  anthropic: {
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-fable-5',
    apiFormat: 'anthropic'
  }
}

export function getProviderDefaultBaseUrl(provider: AiProvider): string {
  return PROVIDER_CONFIGS[provider]?.defaultBaseUrl ?? ''
}

export function getProviderDefaultModel(provider: AiProvider): string {
  return PROVIDER_CONFIGS[provider]?.defaultModel ?? ''
}

export function getAiCredentialsMap(): Record<string, { apiKey?: string; baseUrl?: string; model?: string }> {
  try {
    const raw = getSetting('ai_credentials')
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, { apiKey?: string; baseUrl?: string; model?: string }>) : {}
  } catch {
    return {}
  }
}

export function getProviderConfig(): { provider: AiProvider; apiKey: string; baseUrl: string; model: string; apiFormat: 'openai' | 'anthropic' } {
  const provider = (getSetting('ai_provider') || 'deepseek') as AiProvider
  const pConfig = PROVIDER_CONFIGS[provider] ?? PROVIDER_CONFIGS.doubao
  const cred = getAiCredentialsMap()[provider] || {}

  const apiKey = cred.apiKey || ''
  const storedBaseUrl = cred.baseUrl || ''
  const baseUrl = storedBaseUrl || pConfig.defaultBaseUrl
  // User-overridden model wins; otherwise the provider default.
  const model = cred.model || pConfig.defaultModel
  const apiFormat = pConfig.apiFormat

  return { provider, apiKey, baseUrl, model, apiFormat }
}

export async function callAi(systemPrompt: string, userPrompt: string): Promise<AiResponse> {
  const { apiKey, baseUrl, model, apiFormat } = getProviderConfig()

  if (!apiKey) {
    throw new Error('AI_NOT_CONFIGURED')
  }

  if (apiFormat === 'anthropic') {
    const response = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }]
      })
    })

    if (!response.ok) {
      const text = await response.text()
      throw new Error(`AI_API_ERROR: ${response.status} ${text}`)
    }

    const data = await response.json()
    return { content: data.content?.[0]?.text || '' }
  }

  // OpenAI-compatible format
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.3
    })
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(`AI_API_ERROR: ${response.status} ${text}`)
  }

  const data = await response.json()
  return { content: data.choices?.[0]?.message?.content || '' }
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

export async function testConnection(
  provider: AiProvider,
  apiKey: string,
  baseUrl?: string,
  model?: string
): Promise<{ success: boolean; message: string }> {
  const pConfig = PROVIDER_CONFIGS[provider] ?? PROVIDER_CONFIGS.doubao
  const saved = getAiCredentialsMap()[provider] || {}
  const resolvedBaseUrl = baseUrl && baseUrl.trim() !== '' ? baseUrl : (saved.baseUrl || pConfig.defaultBaseUrl)
  // Explicitly passed model (from the settings field) wins, then the stored
  // per-provider override, then the provider default.
  const resolvedModel = (model && model.trim() !== '') ? model.trim() : (saved.model || pConfig.defaultModel)
  // When the renderer passes no key (e.g. the field is empty), fall back to the
  // stored per-provider key so "Test Connection" works without the user re-typing it.
  const key = apiKey && apiKey.trim() !== '' ? apiKey : (saved.apiKey || '')
  // Per-provider isolation: an unconfigured provider (no key here) must fail,
  // never silently reuse another provider's credentials.
  if (!key) {
    return { success: false, message: '请先配置该提供方的 API Key' }
  }

  try {
    if (pConfig.apiFormat === 'anthropic') {
      const response = await fetch(`${resolvedBaseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: resolvedModel,
          max_tokens: 5,
          messages: [{ role: 'user', content: 'Hi' }]
        })
      })

      if (response.ok) {
        return { success: true, message: '连接成功' }
      } else {
        const text = await response.text()
        return { success: false, message: `连接失败: ${response.status} ${text.slice(0, 200)}` }
      }
    }

    // OpenAI-compatible format
    const response = await fetch(`${resolvedBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify({
        model: resolvedModel,
        messages: [{ role: 'user', content: 'Hi' }],
        max_tokens: 5
      })
    })

    if (response.ok) {
      return { success: true, message: '连接成功' }
    } else {
      const text = await response.text()
      return { success: false, message: `连接失败: ${response.status} ${text.slice(0, 200)}` }
    }
  } catch (err: any) {
    return { success: false, message: `连接失败: ${err.message}` }
  }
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
