/**
 * CLI vendor specs — engine data (URLs) comes from the canonical registry,
 * capture/scrape profile (which page function to call, group handling mode)
 * is CLI-side metadata keyed by vendor name.
 */
import type { VendorEngine } from '../main/engines/types'
import { CliError } from './output'

export type SidebarFn = 'scrollAndScrapeSidebar' | 'scrapeSidebarConversations'
export type GroupMode = 'doubao-projects' | 'yuanbao-inline' | 'none'

export interface VendorSpec {
  name: string
  displayName: string
  homeUrl: string
  getChatPageUrl(vendorId: string): string
  parseConversationUrl(url: string): string | null
  sidebarFn: SidebarFn
  scrapeFn: 'scrapeCurrentConversation'
  /** gpt: DOM fallback when scrapeCurrentConversation returns no messages */
  scrollFallbackFn?: 'scrapeMessagesViaScroll'
  groupMode: GroupMode
}

interface CaptureProfile {
  sidebarFn: SidebarFn
  scrapeFn: 'scrapeCurrentConversation'
  scrollFallbackFn?: 'scrapeMessagesViaScroll'
  groupMode: GroupMode
}

const CAPTURE_PROFILES: Record<string, CaptureProfile> = {
  doubao: { sidebarFn: 'scrollAndScrapeSidebar', scrapeFn: 'scrapeCurrentConversation', groupMode: 'doubao-projects' },
  yuanbao: { sidebarFn: 'scrollAndScrapeSidebar', scrapeFn: 'scrapeCurrentConversation', groupMode: 'yuanbao-inline' },
  deepseek: { sidebarFn: 'scrapeSidebarConversations', scrapeFn: 'scrapeCurrentConversation', groupMode: 'none' },
  gpt: {
    sidebarFn: 'scrapeSidebarConversations',
    scrapeFn: 'scrapeCurrentConversation',
    scrollFallbackFn: 'scrapeMessagesViaScroll',
    groupMode: 'none'
  }
}

function toSpec(engine: VendorEngine): VendorSpec {
  const profile = CAPTURE_PROFILES[engine.name]
  if (!profile) throw new CliError('INTERNAL', `CLI capture profile missing for vendor "${engine.name}"`)
  return {
    name: engine.name,
    displayName: engine.displayName,
    homeUrl: engine.homeUrl,
    getChatPageUrl: (vendorId: string) => engine.getChatPageUrl(vendorId),
    parseConversationUrl: (url: string) => engine.parseConversationUrl(url),
    ...profile
  }
}

/** All registered engines as CLI specs (canonical order from registry). */
export async function loadVendorSpecs(): Promise<VendorSpec[]> {
  const registry = await import('../main/engines/registry')
  return registry.getAllEngines().map(toSpec)
}

export async function loadVendorSpec(name: string): Promise<VendorSpec> {
  const registry = await import('../main/engines/registry')
  const engine = registry.getEngine(name)
  if (!engine) {
    const known = registry.getEngineNames().join(', ')
    throw new CliError('USAGE', `unknown vendor "${name}" (known: ${known})`)
  }
  return toSpec(engine)
}
