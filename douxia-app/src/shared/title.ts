/**
 * Conversation-title normalization shared by main-process import (ipc.ts) and
 * the doubao preload capture script.
 *
 * doubao sidebar items sometimes render the conversation name several times
 * inside a single anchor (title + truncation-measurement clone, etc.), so the
 * scraped `textContent` becomes the title concatenated N times with no
 * separator, e.g. "DeepSeek API Support List" x3. Importing that string
 * verbatim stores a corrupted, tripled title in the DB.
 *
 * Collapse a title ONLY when the entire trimmed string is an exact repetition
 * of a base string (k >= 2, base length >= 3) and the base contains at least
 * two distinct characters — that combination can only be a scrape artifact,
 * never a real user-created conversation title. Homogeneous runs that are
 * legitimate titles ("哈哈哈" x2), 1-2 char bases, and space-separated copies
 * ("AI助手 AI助手 AI助手") are all left untouched to stay conservative.
 */
export function normalizeConversationTitle(title: string): string {
  const s = (title ?? '').trim()
  if (!s) return s
  // A conversation whose title is a raw JSON/config blob is not a usable title.
  // This covers both a bare `{...}`/`[...]` and a pasted config that arrived
  // quoted/truncated (e.g. `" { "hooks": ... }`, which can happen when the
  // first message is a JSON string and the title was truncated to 120 chars
  // before normalization). Try to recover a human-readable label from common
  // fields; otherwise fall back to the unnamed placeholder so we never store
  // the raw blob.
  if (s[0] === '{' || s[0] === '[' || isQuotedJsonBlob(s)) {
    const recovered = recoverTitleFromJson(s)
    return recovered ?? '未命名对话'
  }
  const len = s.length
  for (let baseLen = 3; baseLen * 2 <= len; baseLen++) {
    if (len % baseLen !== 0) continue
    const base = s.slice(0, baseLen)
    const k = len / baseLen
    if (k < 2) continue
    let isRepeat = true
    for (let i = baseLen; i < len; i++) {
      if (s.charCodeAt(i) !== base.charCodeAt(i % baseLen)) {
        isRepeat = false
        break
      }
    }
    if (!isRepeat) continue
    // A real user title is never a repetition of a single repeated char
    // ("哈"x6). Only collapse when the base itself is non-homogeneous.
    if (new Set(base).size < 2) continue
    return base
  }
  return title
}

/** True when `s` is a JSON/config blob wrapped in a leading quote, e.g. `" { "hooks": ... }`. */
function isQuotedJsonBlob(s: string): boolean {
  if (s[0] !== '"') return false
  const inner = s.slice(1).trimStart()
  return inner[0] === '{' || inner[0] === '['
}

/**
 * Best-effort extraction of a readable label from a JSON/config title blob.
 * Handles bare objects/arrays, quoted JSON strings, nested JSON strings, and
 * truncated blobs (via a naming-field regex). Returns null when nothing usable
 * is found.
 */
function recoverTitleFromJson(s: string): string | null {
  const candidates: string[] = [s]
  const t = s.trim()
  // A quoted blob `" {...} "` — the inner value may itself be a JSON string.
  if (t.startsWith('"') && t.endsWith('"')) {
    try {
      const inner = JSON.parse(t)
      if (typeof inner === 'string') candidates.push(inner)
    } catch {
      /* truncated quoted blob — fall through to regex recovery */
    }
  }
  for (const src of candidates) {
    let o: unknown
    try {
      o = JSON.parse(src)
    } catch {
      continue
    }
    if (typeof o === 'string') {
      const it = o.trim()
      if (it && (it[0] === '{' || it[0] === '[')) {
        try {
          o = JSON.parse(it)
        } catch {
          continue
        }
      } else {
        continue
      }
    }
    if (o && typeof o === 'object') {
      const obj = o as Record<string, unknown>
      // Only explicit naming fields are safe to use as a title. Walking arbitrary
      // values would surface config internals (e.g. a command string) as the title.
      for (const key of ['name', 'title', 'summary', 'topic', 'description']) {
        const v = obj[key]
        if (typeof v === 'string' && v.trim() && v.trim()[0] !== '{' && v.trim()[0] !== '[') {
          return v.trim()
        }
      }
    }
  }
  // Truncated blob (parse failed): rescue a naming field if present.
  const m = s.match(/"name"\s*:\s*"([^"]+)"/) || s.match(/"title"\s*:\s*"([^"]+)"/)
  if (m && m[1] && m[1][0] !== '{' && m[1][0] !== '[') return m[1]
  return null
}