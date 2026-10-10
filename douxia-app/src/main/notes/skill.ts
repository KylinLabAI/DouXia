import { readFileSync } from 'fs'
import { join } from 'path'
import type { NoteShape } from './format'

const SKILL_DIR = 'create-knowledge-doc'

// Loaded lazily (not at module top level): ipc.ts imports this module chain at
// app startup, so a missing/unshipped asset must break only `notes:generate`,
// never app boot. Loaded via fs (not vite `?raw`) so the same code path works
// in the bundled app (out/main/skills, assets copied by the copySkillMarkdown vite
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

const FORMAT_REFERENCE: Record<NoteShape, string> = {
  brief: 'simple-brief-doc-format.md',
  single: 'single-doc-format.md',
  folder: 'folder-based-guide-format.md'
}

const cache = new Map<string, string>()
function cached(rel: string): string {
  let value = cache.get(rel)
  if (value === undefined) {
    value = loadSkillAsset(rel)
    cache.set(rel, value)
  }
  return value
}

export type PromptShape = NoteShape | 'auto'

// Plan §4.2/§4.3: the model must answer with a single JSON object, nothing
// else, in exactly the shape the requested format requires.
const CONTRACT_HEADER = `# 输出契约（必须严格遵守）

你必须只输出一个 JSON 对象，不要输出任何其他文字、解释或 Markdown 代码围栏（\`\`\`）。
JSON 对象结构：

{
  "format": "brief|single|folder",
  "title": "知识笔记标题（中文）",
  "topic_slug": "主题slug，仅小写字母/数字/连字符，如 web-security",
  "files": [
    { "rel_path": "文件相对路径，如 note.md（必须以 .md 结尾，不允许绝对路径或 ..）", "content": "完整 Markdown 文档内容" }
  ],
  "bottom_nav_required": false
}

技能文档中提到的工具调用（搜索/抓取/脚本）与未随本文提供的 references 文件一律忽略，不要在输出中提及或索要它们。`

const CONTRACT_RULES: Record<PromptShape, string> = {
  brief: `- 本次输出固定 "format": "brief"，files 数组必须恰好包含 1 个元素。
- 严格遵循 Simple Brief Doc Format：正文控制在 300 字以内，并包含 References。`,
  single: `- 本次输出固定 "format": "single"，files 数组必须恰好包含 1 个元素。`,
  folder: `- 本次输出固定 "format": "folder"。
- files 数组必须包含 \`README.md\`（阅读路径与文档索引），并至少包含一个编号文档（如 \`01-overview-and-context.md\`）。
- 不要自行编写文档底部的「上一篇/下一篇」导航区块：系统会在写盘前统一追加。此时输出 "bottom_nav_required": true。`,
  auto: `- 按技能的 Core Decision 自行判断并输出 "format"（brief / single / folder），再按对应格式产出 files。
- 若判断为 folder：files 数组必须包含 \`README.md\` 和至少一个编号文档；不要自行编写底部导航区块，并输出 "bottom_nav_required": true。
- 若判断为 brief 或 single：files 数组恰好 1 个元素。`
}

// Plan §4.3: an explicit shape loads only its own format reference; `auto`
// folds all three format references into the system prompt so the model's own
// Core Decision decides the shape in a single round.
export function buildSystemPrompt(shape: PromptShape = 'auto'): string {
  const parts = [cached('SKILL.md')]
  const references =
    shape === 'auto'
      ? (['brief', 'single', 'folder'] as NoteShape[]).map((s) => FORMAT_REFERENCE[s])
      : [FORMAT_REFERENCE[shape]]
  for (const ref of references) parts.push(cached(join('references', ref)))
  parts.push(CONTRACT_HEADER, CONTRACT_RULES[shape])
  return parts.join('\n\n')
}

// Plan §4.2: the user prompt is the merged transcript plus this explicit task
// instruction — the skill text alone is conditional ("when asked to create…")
// and would not make a real model produce the JSON note.
export const USER_TASK_INSTRUCTION =
  '请基于以上对话参考素材，按技能规范生成知识文档，仅返回 JSON。'
