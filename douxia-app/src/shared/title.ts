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