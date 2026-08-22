/**
 * Pure, framework-free helpers for Doubao conversation import.
 *
 * These mirror the in-page extraction that previously lived inside an
 * `executeJavaScript` string, so the exact same logic can be unit-tested
 * offline (replaying recorded API responses) instead of requiring a live
 * import every time. Keep this module dependency-free (no Electron / DOM).
 */
import { normalizeConversationTitle } from './title'

export interface RawDoubaoMessage {
  tts_content?: string
  content?: unknown
  text?: string
  create_time?: number | string
  user_type?: number
  role?: string
}

/** Extract the displayable text of a single Doubao message. */
export function extractMessageText(m: RawDoubaoMessage): string {
  let text = ''
  if (typeof m.tts_content === 'string' && m.tts_content.trim()) {
    text = m.tts_content
  } else if (typeof m.content === 'string') {
    const c = m.content.trim()
    if (c.charAt(0) === '{') {
      try {
        const o = JSON.parse(c)
        if (o && typeof o.text === 'string') text = o.text
      } catch {
        /* ignore malformed content json */
      }
    } else {
      text = c
    }
  } else if (m.content && typeof (m.content as { text?: unknown }).text === 'string') {
    text = (m.content as { text: string }).text
  } else if (typeof m.text === 'string') {
    text = m.text
  }
  // Collapse newlines / control chars and excess whitespace into one clean line.
  return text.replace(/[\r\n\t\u0000-\u001f]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
}

/**
 * Pick the conversation title and start time from a raw message list.
 * Returns the UNNORMALIZED title — normalization (e.g. JSON-blob -> 未命名对话)
 * is applied later at the merge stage. `created` is the first message's
 * create_time as a string (empty when unknown).
 */
export function extractTitleAndCreateTime(messages: RawDoubaoMessage[]): { title: string; created: string } {
  const arr = (messages || []).map((m) => ({
    text: extractMessageText(m),
    user: m.user_type === 1 || m.role === 'user',
    ct: m.create_time != null ? Number(m.create_time) : NaN,
  }))
  // Oldest-first: the API returns newest-first, but a conversation's title is
  // its opening user message.
  arr.sort((a, b) => (isNaN(a.ct) ? 1e15 : a.ct) - (isNaN(b.ct) ? 1e15 : b.ct))

  let title = ''
  let created = ''
  for (const it of arr) {
    if (it.user && it.text) {
      title = it.text.slice(0, 120)
      if (!isNaN(it.ct)) created = String(it.ct)
      break
    }
  }
  if (!title) {
    for (const it of arr) {
      if (it.text) {
        title = it.text.slice(0, 120)
        if (!isNaN(it.ct)) created = String(it.ct)
        break
      }
    }
  }
  return { title, created }
}

export { normalizeConversationTitle }

/**
 * Resolve the title to store when upserting a conversation that already exists.
 *
 * The import layer may compute the unnamed-conversation fallback (`未命名对话`)
 * when a conversation has no usable title. We must NOT let that fallback clobber a
 * real existing title — but we MUST let it replace a junk/JSON-blob title left
 * behind by an earlier (pre-fix) import. So "keep the existing title" only applies
 * when the existing title is genuinely good (a real title that is not itself a
 * sanitized fallback or a JSON blob).
 */
export function resolveImportTitle(existingTitle: string, newTitle: string): string {
  const existing = existingTitle || ''
  const existingIsGood = existing !== '未命名对话' && normalizeConversationTitle(existing) !== '未命名对话'
  if (newTitle === '未命名对话' && existingIsGood) return existing
  return newTitle
}
