/**
 * Doubao「项目」folder-name extraction — TODO-005.
 *
 * Doubao renders a folder row's label several times inside the row: one
 * visible copy plus `visibility: hidden` measurement clones. Reading the row's
 * `textContent` therefore returns the name repeated N times
 * ("Daily-ToolDaily-ToolDaily-Tool"), and once the folder is expanded the
 * subtree also carries chrome text such as「展开更多对话」. Both forms used to
 * be written straight into `conversations.group_name`.
 *
 * This module owns the fix: take the FIRST VISIBLE label inside the row (never
 * the subtree `textContent`) and reject whatever still looks like a scrape
 * artifact. It needs a DOM (`getComputedStyle`) but nothing else, so the same
 * code runs in the doubao preload script and in an offline jsdom unit test.
 */

// nodeType constants (avoids depending on a global `Node`).
const ELEMENT_NODE = 1
const TEXT_NODE = 3

/**
 * Date-group headers (今天 / 昨天 / doubao's「7天内 / 30天内 / 更早」buckets)
 * that live in the recent list. The「项目」section never contains them — if one
 * shows up, the section was mis-detected and its name must not be written.
 */
const DATE_HEADER_NAME =
  /^(今天|昨天|前天|本周|上周|本周[一-日]|上周[一-日]|本月|上月|星期[一二三四五六日天]|周[一二三四五六日天]|\d{1,3}天内|半年内|一年内|更早|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/i

/**
 * Sidebar chrome that is never part of a folder name. Deliberately limited to
 * button/action phrases: a shorter entry such as「更多项目」could also be a
 * real folder name, and dropping it would lose data for no gain.
 */
const GROUP_CHROME_TEXT = ['展开更多对话', '展开更多项目', '加载更多', '显示更多']

/**
 * True when `s` contains the same substring repeated back-to-back (period >= 2
 * chars). Doubao's duplicated label renders as an exact concatenation with no
 * separator, so a name carrying one is treated as an artifact. The check is
 * conservative on purpose: it can reject a legitimate doubled-word name
 * ("coco"), which is the accepted side of "write nothing rather than wrong".
 */
function hasRepeatedRun(s: string): boolean {
  const n = s.length
  for (let p = 2; p * 2 <= n; p++) {
    for (let i = 0; i + 2 * p <= n; i++) {
      if (s.slice(i, i + p) === s.slice(i + p, i + 2 * p)) return true
    }
  }
  return false
}

/**
 * Second guard rail: a name that is still a scrape artifact is dropped rather
 * than stored. Wrong data is worse than no data — the importer then leaves the
 * stored group untouched.
 */
export function isPlausibleGroupName(name: string): boolean {
  const n = (name || '').trim()
  if (!n) return false
  // A bare item count is never a name.
  if (/^\d+$/.test(n)) return false
  if (GROUP_CHROME_TEXT.some((t) => n.includes(t))) return false
  if (DATE_HEADER_NAME.test(n)) return false
  // Interior count ("Daily-Tool 3 IndieDev-Project") = a merged container.
  if (/\s\d{1,4}\s/.test(n)) return false
  return !hasRepeatedRun(n)
}

/**
 * True when `el` (and every ancestor up to, but excluding, `stopAt`) is
 * actually rendered. Hidden measurement clones, `aria-hidden` subtrees and the
 * conversation links of an expanded folder are all excluded.
 */
function isRendered(el: Element, stopAt: Element | null, view: Window): boolean {
  let node: Element | null = el
  while (node && node !== stopAt) {
    // An expanded folder's conversation links must never contribute text.
    if (node.matches('a[href*="/chat/"]')) return false
    if (node.getAttribute('aria-hidden') === 'true') return false
    if ((node as HTMLElement).hidden) return false
    const style = view.getComputedStyle(node)
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse')) {
      return false
    }
    node = node.parentElement
  }
  return true
}

/** The first visible text in document order, or '' when the row renders none. */
function firstVisibleText(node: Node, root: HTMLElement, view: Window): string {
  if (node.nodeType === TEXT_NODE) {
    const text = (node.nodeValue || '').replace(/\s+/g, ' ').trim()
    if (!text) return ''
    const parent = node.parentElement
    return parent && isRendered(parent, root.parentElement, view) ? text : ''
  }
  if (node.nodeType === ELEMENT_NODE) {
    const el = node as Element
    if (!isRendered(el, root.parentElement, view)) return ''
    for (let i = 0; i < el.childNodes.length; i++) {
      const found = firstVisibleText(el.childNodes[i], root, view)
      if (found) return found
    }
  }
  return ''
}

/**
 * A row's own visible label — the fix for the tripled-name bug.
 *
 * Unlike `textContent`, hidden duplicates and chrome text are excluded, and a
 * row that renders no visible label yields '' (callers then skip the group).
 */
export function visibleRowLabel(root: HTMLElement): string {
  const view = root.ownerDocument?.defaultView
  if (!view) return ''
  return firstVisibleText(root, root, view)
}

/**
 * A row's own text with chat links (expanded conversations) stripped out.
 *
 * Used ONLY to decide which element *is* the folder row (it must carry a name
 * of its own); the value that gets stored is `folderRowName`'s visible label.
 * Keeping the two apart is deliberate — the folder-selection logic is out of
 * scope for this fix and must keep behaving exactly as before it.
 */
export function rowOwnText(el: HTMLElement): string {
  const clone = el.cloneNode(true) as HTMLElement
  clone.querySelectorAll('a[href*="/chat/"]').forEach((a) => a.remove())
  return (clone.textContent || '').replace(/\s+/g, ' ').trim()
}

/**
 * A folder row's name: its visible label with a trailing bare item count
 * ("Daily-Tool 3") removed. Pass the result through `isPlausibleGroupName`
 * before storing it.
 */
export function folderRowName(row: HTMLElement): string {
  return visibleRowLabel(row)
    .replace(/\s+\d{1,4}$/, '')
    .trim()
    .slice(0, 60)
}
