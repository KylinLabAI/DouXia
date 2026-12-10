/**
 * ai-profiles.ts — named AI profile storage and fail-closed migration.
 *
 * A profile captures one complete AI setup: the selected ZhiXia agent, the
 * model, whether BYOK is enabled, and (for BYOK) the provider + base URL.
 * The API key itself is NEVER stored here — `hasKey` only records that a key
 * was staged into KylinKeystore via `zhixia --secret-set <agent>` (the built-in
 * agent uses DouXia's own `--profile douxia` namespace). DouXia's
 * plaintext/credential-map storage is retired by migration: after successful
 * staging the key is removed from DouXia's settings database entirely.
 *
 * Deliberately absent: CeXia's tri-state `model_source`. DouXia users never
 * see it — built-in `zhixia` is BYOK-only; external agents are model-only
 * unless the user explicitly enables BYOK.
 *
 * Migration is fail-closed: on first load the current single-provider setup is
 * seeded into one profile, the stored key is staged to KylinKeystore, and only
 * after successful staging is the old credential map deleted. Any failure
 * keeps the previous configuration fully intact and surfaces an actionable
 * error — never a partial migration.
 */

import { getSetting, setSetting, deleteSetting } from './database'
import { stageZhixiaSecret } from './zhixia'
import { error as L_error, info as L_info } from '../shared/logger'

// ─── Legacy single-provider config (migration input only) ────────────────────
// TODO-044 removed the raw-HTTP engine, so these helpers live here purely to
// seed the first profile from the pre-TODO-043 configuration. Nothing outside
// the migration reads them.

type AiProvider = 'doubao' | 'qwen' | 'deepseek' | 'openai' | 'anthropic'

interface ProviderConfig {
  defaultBaseUrl: string
  defaultModel: string
}

const PROVIDER_CONFIGS: Record<AiProvider, ProviderConfig> = {
  doubao: { defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3', defaultModel: 'doubao-seed-2.1-pro' },
  qwen: { defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen3.7-max' },
  deepseek: { defaultBaseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-v4-pro' },
  openai: { defaultBaseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-5.5' },
  anthropic: { defaultBaseUrl: 'https://api.anthropic.com', defaultModel: 'claude-fable-5' }
}

function getProviderDefaultBaseUrl(provider: AiProvider): string {
  return PROVIDER_CONFIGS[provider]?.defaultBaseUrl ?? ''
}

function getProviderDefaultModel(provider: AiProvider): string {
  return PROVIDER_CONFIGS[provider]?.defaultModel ?? ''
}

function getAiCredentialsMap(): Record<string, { apiKey?: string; baseUrl?: string; model?: string }> {
  try {
    const raw = getSetting('ai_credentials')
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, { apiKey?: string; baseUrl?: string; model?: string }>) : {}
  } catch {
    return {}
  }
}

export const BUILTIN_AGENT = 'zhixia'
/** The two providers ZhiXia's built-in agent accepts. */
export const BUILTIN_PROVIDERS = ['openai-compatible', 'anthropic'] as const

const PROFILES_KEY = 'ai_profiles'
const ACTIVE_KEY = 'ai_active_profile'
const DEFAULT_PROFILE_NAME = '默认'

export interface AiProfile {
  /** Stable, unique profile name. */
  name: string
  /** ZhiXia agent id: the built-in `zhixia` or a discovered external tool. */
  agent: string
  /** Bring-your-own-key enabled. Built-in `zhixia` is always BYOK. */
  useByok: boolean
  /** Built-in agent only: 'openai-compatible' | 'anthropic'. */
  provider: string
  /** BYOK endpoint. Empty for model-only external agents. */
  baseUrl: string
  /** Model id ('' lets an external agent use its own default). */
  model: string
  /** Key staged in KylinKeystore — presence marker only, never the value. */
  hasKey: boolean
}

function readProfiles(): AiProfile[] {
  try {
    const raw = getSetting(PROFILES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as AiProfile[]) : []
  } catch {
    return []
  }
}

function writeProfiles(profiles: AiProfile[]): void {
  setSetting(PROFILES_KEY, JSON.stringify(profiles))
}

export function getAiProfiles(): { profiles: AiProfile[]; activeProfile: string | null } {
  const profiles = readProfiles()
  const activeProfile = getSetting(ACTIVE_KEY)
  return { profiles, activeProfile: activeProfile && profiles.some((p) => p.name === activeProfile) ? activeProfile : profiles[0]?.name ?? null }
}

export function getActiveProfile(): AiProfile | null {
  const { profiles, activeProfile } = getAiProfiles()
  return profiles.find((p) => p.name === activeProfile) ?? null
}

// ─── Migration ───────────────────────────────────────────────────────────────

export interface MigrationResult {
  ok: boolean
  seeded?: boolean
  error?: string
}

/**
 * Seed one profile from the current single-provider setup on first load.
 * Marker: presence of `ai_profiles` means migration already ran. Fail-closed:
 * a staging failure leaves `ai_provider` / `ai_credentials` untouched.
 */
export async function ensureAiProfilesMigrated(): Promise<MigrationResult> {
  if (getSetting(PROFILES_KEY)) return { ok: true }

  const provider = (getSetting('ai_provider') || 'deepseek') as AiProvider
  const cred = getAiCredentialsMap()[provider] || {}
  const profile: AiProfile = {
    name: DEFAULT_PROFILE_NAME,
    agent: BUILTIN_AGENT,
    useByok: true, // built-in zhixia is BYOK-only
    provider: provider === 'anthropic' ? 'anthropic' : 'openai-compatible',
    baseUrl: cred.baseUrl || getProviderDefaultBaseUrl(provider),
    model: cred.model || getProviderDefaultModel(provider),
    hasKey: false
  }

  const key = cred.apiKey || ''
  if (key) {
    try {
      await stageZhixiaSecret(BUILTIN_AGENT, key)
    } catch (err: any) {
      // Fail-closed: keep the old config fully intact, surface an actionable
      // error. Never migrate partially.
      L_error('ai-profiles', `[ai-profiles] migration failed at secret staging — old config kept: ${err?.message ?? err}`)
      return { ok: false, error: err?.message ?? String(err) }
    }
    profile.hasKey = true
  }

  writeProfiles([profile])
  setSetting(ACTIVE_KEY, profile.name)
  // The staged key (and any other provider's leftover credential) now lives
  // only in KylinKeystore — remove the whole credential map from DouXia's DB
  // so no API key remains after a successful migration (review R1 #3).
  deleteSetting('ai_credentials')
  L_info('ai-profiles', '[ai-profiles] migration complete', { seeded: profile.name, hasKey: profile.hasKey, agent: profile.agent })
  return { ok: true, seeded: true }
}

// ─── Validation ──────────────────────────────────────────────────────────────

/**
 * Capability-aware validation. `hasKeyNow` reflects an already-staged key for
 * this profile+agent combination or a draft key being saved together.
 * Returns a Chinese, user-actionable message or null when valid.
 */
export function validateProfileDraft(
  draft: { name: string; agent: string; useByok: boolean; provider?: string; baseUrl?: string; model?: string },
  { hasKeyNow }: { hasKeyNow: boolean }
): string | null {
  if (!draft.name || !draft.name.trim()) return '配置名称不能为空'
  if (!draft.agent) return '请选择 AI Agent'
  if (draft.agent === BUILTIN_AGENT) {
    if (!draft.provider || !BUILTIN_PROVIDERS.includes(draft.provider as any)) {
      return '内置 zhixia 必须选择 provider（openai-compatible 或 anthropic）'
    }
    if (!draft.baseUrl || !draft.baseUrl.trim()) return '内置 zhixia 必须填写 Base URL'
    if (!draft.model || !draft.model.trim()) return '内置 zhixia 必须填写模型'
    if (!hasKeyNow) return '内置 zhixia 必须配置 API Key'
  } else if (draft.useByok) {
    if (!draft.baseUrl || !draft.baseUrl.trim()) return 'BYOK 外部 Agent 必须填写 Base URL'
    if (!hasKeyNow) return 'BYOK 外部 Agent 必须配置 API Key'
  }
  return null
}

// ─── Profile lifecycle ───────────────────────────────────────────────────────

export interface SaveResult {
  ok: boolean
  error?: string
  /** True when the caller must explicitly confirm a key overwrite (review R1 #1). */
  needsKeyOverwriteConfirm?: boolean
}

/**
 * Create or update a profile. When `draftKey` is non-null it is staged into
 * KylinKeystore FIRST; a staging failure persists nothing (fail-closed).
 * `draftKey === null` means "use the agent's already-staged key".
 *
 * Keystore entries are scoped to the AGENT, not the UI profile: the built-in
 * agent uses `zhixia.zhixia.douxia`, external agents use `zhixia.<tool>`.
 * A key staged for an agent serves every profile of that agent and survives
 * save-as under a new name (review R1 #2). Conversely, saving a new key
 * overwrites that single per-agent entry — other profiles of the same agent
 * will silently start using it — so that destructive side effect requires the
 * caller's explicit `confirmKeyOverwrite` confirmation (review R1 #1).
 */
export async function saveAiProfile(
  draft: { name: string; agent: string; useByok: boolean; provider?: string; baseUrl?: string; model?: string },
  draftKey: string | null,
  { confirmKeyOverwrite = false }: { confirmKeyOverwrite?: boolean } = {}
): Promise<SaveResult> {
  const profiles = readProfiles()
  const existing = profiles.find((p) => p.name === draft.name.trim())
  const hasKeyNow = profiles.some((p) => p.agent === draft.agent && p.hasKey) || !!draftKey

  const overwritesOther =
    !!draftKey && profiles.some((p) => p.agent === draft.agent && p.name !== draft.name.trim() && p.hasKey)
  if (overwritesOther && !confirmKeyOverwrite) {
    return {
      ok: false,
      needsKeyOverwriteConfirm: true,
      error: '该 Agent 已保存过密钥，继续保存将覆盖它（同一 Agent 的所有配置共用同一个密钥）。'
    }
  }

  const invalid = validateProfileDraft(draft, { hasKeyNow })
  if (invalid) return { ok: false, error: invalid }

  if (draftKey) {
    try {
      await stageZhixiaSecret(draft.agent, draftKey)
    } catch (err: any) {
      return { ok: false, error: err?.message ?? String(err) }
    }
  }

  const isByok = draft.agent === BUILTIN_AGENT ? true : !!draft.useByok
  const profile: AiProfile = {
    name: draft.name.trim(),
    agent: draft.agent,
    useByok: isByok,
    provider: draft.agent === BUILTIN_AGENT ? draft.provider || 'openai-compatible' : '',
    baseUrl: isByok ? (draft.baseUrl || '').trim() : '',
    model: (draft.model || '').trim(),
    hasKey: hasKeyNow
  }

  if (existing) {
    const idx = profiles.indexOf(existing)
    profiles[idx] = profile
  } else {
    profiles.push(profile)
  }
  writeProfiles(profiles)
  if (!getSetting(ACTIVE_KEY)) setSetting(ACTIVE_KEY, profile.name)
  L_info('ai-profiles', '[ai-profiles] profile saved', { name: profile.name, agent: profile.agent, useByok: profile.useByok, hasKey: profile.hasKey })
  return { ok: true }
}

export function switchAiProfile(name: string): SaveResult {
  const profiles = readProfiles()
  if (!profiles.some((p) => p.name === name)) {
    return { ok: false, error: `配置「${name}」不存在` }
  }
  setSetting(ACTIVE_KEY, name)
  L_info('ai-profiles', '[ai-profiles] active profile switched', { name })
  return { ok: true }
}

/**
 * Delete a profile. The KylinKeystore entry is deliberately left alone: the
 * key is scoped to the AGENT, so other profiles using the same agent keep
 * working after this profile is gone.
 */
export function deleteAiProfile(name: string): SaveResult {
  const profiles = readProfiles()
  const idx = profiles.findIndex((p) => p.name === name)
  if (idx < 0) return { ok: false, error: `配置「${name}」不存在` }
  profiles.splice(idx, 1)
  writeProfiles(profiles)
  if (getSetting(ACTIVE_KEY) === name) {
    if (profiles.length > 0) setSetting(ACTIVE_KEY, profiles[0].name)
    else deleteSetting(ACTIVE_KEY)
  }
  L_info('ai-profiles', '[ai-profiles] profile deleted', { name })
  return { ok: true }
}
