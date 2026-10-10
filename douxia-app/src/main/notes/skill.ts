import { readFileSync } from 'fs'
import { join } from 'path'

const SKILL_DIR = 'create-knowledge-doc'

// Loaded lazily (not at module top level): ipc.ts imports this module chain at
// app startup, so a missing/unshipped asset must break only `notes:generate`,
// never app boot. Loaded via fs (not vite `?raw`) so the same code path works
// in the bundled app (out/main, assets copied by the copySkillMarkdown vite
// plugin), in vitest, and in the esbuild-register based IPC runner — plain
// Node require cannot resolve query-string imports.
function loadSkillAsset(rel: string): string {
  const candidates = [
    join(__dirname, 'skills', SKILL_DIR, rel), // bundled: out/main/skills/...
    join(__dirname, '..', 'skills', SKILL_DIR, rel) // source: src/main/notes → src/main/skills/...
  ]
  for (const p of candidates) {
    try {
      return readFileSync(p, 'utf-8')
    } catch {
      // try next candidate
    }
  }
  throw new Error(`create-knowledge-doc skill asset missing: ${rel}`)
}

let cachedSkillMd: string | null = null
let cachedFormatMd: string | null = null

// Phase 1 output contract (knowledge-note-generation-plan.md §4.2):
// the model must answer with a single JSON object, nothing else.
const CONTRACT_INSTRUCTIONS = `# 输出契约（必须严格遵守）

你必须只输出一个 JSON 对象，不要输出任何其他文字、解释或 Markdown 代码围栏（\`\`\`）。
JSON 对象结构：

{
  "title": "知识笔记标题（中文）",
  "topic_slug": "主题slug，仅小写字母/数字/连字符，如 web-security",
  "files": [
    {
      "rel_path": "文件相对路径，如 note.md（必须以 .md 结尾，不允许绝对路径或 ..）",
      "content": "完整 Markdown 文档内容"
    }
  ]
}

Phase 1 只支持单文档模式：files 数组必须恰好包含 1 个元素，忽略技能文档中「简报」「主题合集」等其他格式分支。
技能文档中提到的工具调用（搜索/抓取/脚本）与未随本文提供的 references 文件一律忽略，不要在输出中提及或索要它们。`

export function buildSystemPrompt(): string {
  if (!cachedSkillMd) cachedSkillMd = loadSkillAsset('SKILL.md')
  if (!cachedFormatMd) cachedFormatMd = loadSkillAsset(join('references', 'single-doc-format.md'))
  return [cachedSkillMd, cachedFormatMd, CONTRACT_INSTRUCTIONS].join('\n\n')
}

// Plan §4.2: the user prompt is the merged transcript plus this explicit task
// instruction — the skill text alone is conditional ("when asked to create…")
// and would not make a real model produce the JSON note.
export const USER_TASK_INSTRUCTION =
  '请基于以上对话参考素材，按技能规范生成知识文档，仅返回 JSON。'
