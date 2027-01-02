<template>
  <div class="account-page">
    <h3>{{ $t('nav.account') }}</h3>

    <el-card shadow="never" class="account-section">
      <template #header>账号状态</template>
      <div v-if="accountCard" class="status-grid" data-testid="account-status-grid">
        <template v-for="row in accountCard.rows" :key="row.key">
          <div class="status-label" :data-testid="`account-status-label-${row.key}`">{{ row.label }}</div>
          <div class="status-value" :data-testid="`account-status-value-${row.key}`">
            <el-tag v-if="row.badge" :type="row.tone" size="small">{{ row.value }}</el-tag>
            <span v-else>{{ row.value }}</span>
          </div>
        </template>
      </div>
      <div v-else class="tip">加载中…</div>
      <div
        v-if="accountCard?.licenseHint"
        class="status-hint"
        data-testid="license-hint"
      >
        {{ accountCard.licenseHint }}
      </div>
      <div
        v-if="accountCard?.diagnostic"
        class="device-diagnostic"
        data-testid="account-device-diagnostic"
      >
        {{ accountCard.diagnostic }}
      </div>
    </el-card>

    <el-card shadow="never" class="account-section">
      <template #header>账号操作</template>
      <el-form label-width="120px">
        <el-form-item v-if="accountCard?.gates.signInEntries" :label="'第三方登录'">
          <div class="oauth-actions">
            <el-button
              type="primary"
              :loading="oauthBusy"
              :disabled="oauthProviderDisabled('github')"
              @click="startOAuth('github')"
            >GitHub 登录</el-button>
            <el-button
              type="success"
              :loading="oauthBusy"
              :disabled="oauthProviderDisabled('wechat')"
              @click="startOAuth('wechat')"
            >微信登录</el-button>
            <span class="tip">在系统浏览器中完成授权后，将授权回调中的 code 粘贴到下方完成登录。</span>
          </div>
          <div v-if="oauthCapabilityHint" class="oauth-capability-row">
            <span class="tip">{{ oauthCapabilityHint }}</span>
            <el-button size="small" :loading="providersBusy" @click="retryProviderCapability">重试</el-button>
          </div>
        </el-form-item>

        <el-form-item v-if="oauthPending" :label="'授权回调 Code'">
          <div class="oauth-callback-row">
            <el-input v-model="oauthCode" placeholder="粘贴浏览器回调地址中的 code（如所得 code）" style="max-width: 360px" />
            <el-button type="primary" :loading="oauthBusy" @click="completeOAuth">完成登录</el-button>
          </div>
        </el-form-item>

        <template v-if="accountCard?.gates.upgrade">
          <el-form-item v-if="!upgradeOpen" label="升级账号" data-testid="account-upgrade-row">
            <div class="oauth-actions">
              <el-button
                data-testid="account-upgrade-create"
                :disabled="oauthBusy || upgradeBusy"
                @click="openUpgrade('create')"
              >创建新账号升级</el-button>
              <el-button
                data-testid="account-upgrade-login"
                :disabled="oauthBusy || upgradeBusy"
                @click="openUpgrade('login')"
              >登录已有账号</el-button>
              <span class="tip">升级或登录后，本机已保存的对话与许可保持不变。</span>
            </div>
          </el-form-item>
          <template v-if="upgradeOpen">
            <template v-if="upgradeMode === 'create'">
              <el-form-item label="邮箱">
                <el-input v-model="upgradeEmail" placeholder="选填；例如 you@example.com" style="max-width: 360px" />
              </el-form-item>
              <el-form-item label="手机号">
                <el-input v-model="upgradePhone" placeholder="选填；11 位手机号（13800000000）" style="max-width: 360px" />
              </el-form-item>
              <el-form-item label="密码">
                <el-input
                  v-model="upgradePassword"
                  type="password"
                  show-password
                  placeholder="至少 8 位，包含字母和数字"
                  style="max-width: 360px"
                />
              </el-form-item>
              <el-form-item label="昵称">
                <el-input v-model="upgradeDisplayName" placeholder="选填；账号展示名称" style="max-width: 360px" />
              </el-form-item>
              <el-form-item>
                <div class="oauth-actions">
                  <el-button type="primary" :loading="upgradeBusy" @click="handleUpgrade">确认升级</el-button>
                  <el-button :disabled="upgradeBusy" @click="closeUpgrade">取消</el-button>
                  <span class="tip">邮箱与手机号至少填一项；升级后即可跨设备找回账号。</span>
                </div>
              </el-form-item>
            </template>
            <template v-else>
              <el-form-item label="邮箱或手机号">
                <el-input
                  ref="loginContactRef"
                  v-model="loginContact"
                  placeholder="邮箱或 11 位手机号"
                  style="max-width: 360px"
                />
              </el-form-item>
              <el-form-item label="密码">
                <el-input
                  ref="loginPasswordRef"
                  v-model="loginPassword"
                  type="password"
                  show-password
                  style="max-width: 360px"
                />
              </el-form-item>
              <el-form-item>
                <div class="oauth-actions">
                  <el-button type="primary" :loading="upgradeBusy" @click="handleSignIn">确认登录</el-button>
                  <el-button :disabled="upgradeBusy" @click="closeUpgrade">取消</el-button>
                </div>
              </el-form-item>
            </template>
            <el-form-item v-if="upgradeResult && !upgradeResult.ok">
              <div class="upgrade-error">{{ upgradeResult.message }}</div>
            </el-form-item>
          </template>
          <el-form-item v-if="upgradeResult && !upgradeOpen && upgradeResult.ok !== true">
            <div class="upgrade-error">{{ upgradeResult.message }}</div>
          </el-form-item>
        </template>

        <el-form-item v-if="accountCard?.gates.signOut" data-testid="account-signout-row">
          <el-button :disabled="oauthBusy" @click="handleLogout">
            退出登录
          </el-button>
          <span class="tip">退出后本机已保存的对话和授权状态保持不变，下次登录可继续使用。</span>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card
      v-if="accountCard?.gates.licenseManagement"
      shadow="never"
      class="account-section"
      data-testid="license-management"
    >
      <template #header>许可管理</template>
      <el-form label-width="120px">
        <el-form-item :label="accountCard?.licensePanel.label">
          <div class="oauth-callback-row">
            <el-input
              v-if="accountCard?.gates.activation"
              v-model="licenseKeyCode"
              data-testid="license-activate-input"
              placeholder="输入正式许可激活码"
              style="max-width: 360px"
              @keyup.enter="handleActivate"
            />
            <el-button
              v-if="accountCard?.gates.activation"
              data-testid="license-redeem"
              type="primary"
              :loading="licenseBusy"
              @click="handleActivate"
            >兑换</el-button>
            <el-button data-testid="license-refresh" :loading="licenseBusy" @click="handleRefreshLicense">刷新</el-button>
          </div>
          <div class="tip">{{ accountCard?.licensePanel.hint }}</div>
        </el-form-item>
      </el-form>
      <div v-if="licenseStatus && !licenseStatus.allowed" class="license-restricted" data-testid="license-restricted">
        当前许可不可用，采集、批量整理与导出已受限；兑换正式许可后恢复。
      </div>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { buildAccountCardCopy, type AccountCardDeviceIdentity } from './account-copy'

// ─── LianXia account & authorization (Phase 2) ─────────────────────
// Display identity for the 账号状态 card. Never contains a token; the main
// process only returns renderer-safe profile/status fields.
const accountStatus = ref<{
  registered: boolean
  type: 'anonymous' | 'oauth' | null
  userId: string | null
  nickname: string | null
  displayName?: string | null
  maskedPhone?: string | null
  avatarUrl: string | null
  email: string | null
} | null>(null)
const oauthBusy = ref(false)
const oauthPending = ref(false)
const oauthProvider = ref<'github' | 'wechat'>('github')
const oauthCode = ref('')

async function loadAccountStatus() {
  const result = await window.api.lianxia.oauthStatus()
  if (result.success) accountStatus.value = result.data
}

// ─── OAuth provider capability (TODO-021) ───────────────────────────
// The server reports which sign-in methods it actually has credentials
// for ({github, wechat}). Only a definitive verdict disables an entry:
// `available` with `false`, a transport-level failure (`unreachable` —
// the service is down right now), or a login attempt that already failed
// with "not configured". `unknown` (and a not-yet-loaded probe) keeps
// today's behaviour — the attempt is the only way to find out.
type OAuthProviderProbeView =
  | { kind: 'available'; providers: { github: boolean; wechat: boolean } }
  | { kind: 'unreachable' }
  | { kind: 'unknown' }

const providerProbe = ref<OAuthProviderProbeView | null>(null)
const failedProviders = ref<Array<'github' | 'wechat'>>([])
const providersBusy = ref(false)

async function loadProviderCapability(refresh = false) {
  const res = await window.api.lianxia.oauthProviders(refresh)
  if (res.success) providerProbe.value = (res.data || null) as OAuthProviderProbeView | null
}

function markProviderFailed(provider: 'github' | 'wechat') {
  if (!failedProviders.value.includes(provider)) {
    failedProviders.value = [...failedProviders.value, provider]
  }
}

function retryProviderCapability() {
  providersBusy.value = true
  loadProviderCapability(true).finally(() => {
    providersBusy.value = false
  })
}

function oauthProviderDisabled(provider: 'github' | 'wechat'): boolean {
  if (failedProviders.value.includes(provider)) return true
  if (providerProbe.value?.kind === 'unreachable') return true
  const caps = providerProbe.value?.kind === 'available' ? providerProbe.value.providers : null
  return !!caps && !caps[provider]
}

/** One reason line for the sign-in row (derived with the rest of the card). */
const oauthCapabilityHint = computed(() => accountCard.value?.hint ?? null)

async function startOAuth(provider: 'github' | 'wechat') {
  oauthBusy.value = true
  try {
    // Phase E: the main process records the flow (state binding) and opens
    // the system browser; the server redirects to `douxia://oauth/callback`,
    // which completes the sign-in automatically. The manual paste dialog
    // below stays as the fallback for installs without protocol registration.
    const res = await window.api.lianxia.login(provider)
    if (res.success) {
      // TODO-021: the main process classifies a 503 oauth-not-configured
      // answer as a capability fact (fixed wording lives here, not the raw
      // server text) — the provider counts as unavailable and greys out;
      // the attempt never opened a browser.
      if (res.data?.providerUnavailable) {
        markProviderFailed(provider)
        ElMessage.warning('该登录方式暂未在服务端开放，请改用其他登录方式。')
        return
      }
      oauthProvider.value = provider
      oauthCode.value = ''
      oauthPending.value = true
      ElMessage.success(res.data?.message || '已在浏览器中打开授权页面')
    } else {
      ElMessage.error(res.message || '获取授权链接失败')
    }
  } catch (err: any) {
    ElMessage.error(err?.message || '获取授权链接失败')
  } finally {
    oauthBusy.value = false
  }
}

async function completeOAuth() {
  const code = oauthCode.value.trim()
  if (!code) {
    ElMessage.warning('请粘贴授权回调中的 code')
    return
  }
  oauthBusy.value = true
  try {
    const res = await window.api.lianxia.oauthCallback(oauthProvider.value, code)
    if (res.success) {
      ElMessage.success('登录成功')
      oauthPending.value = false
      oauthCode.value = ''
      await loadAccountStatus()
    } else {
      ElMessage.error(res.message || '登录失败')
    }
  } catch (err: any) {
    ElMessage.error(err?.message || '登录失败')
  } finally {
    oauthBusy.value = false
  }
}

async function handleLogout() {
  oauthBusy.value = true
  try {
    const res = await window.api.lianxia.logout()
    if (res.success) {
      ElMessage.success('已退出登录')
      await loadAccountStatus()
    } else {
      ElMessage.error(res.message || '退出登录失败')
    }
  } finally {
    oauthBusy.value = false
  }
}

// ─── Anonymous → full-account upgrade (TODO-020) ────────────────────
// The main process validates locally first and never shows raw server text;
// the form stays open on a fixable error so the user keeps what they typed.
// `merged` means the contact already had an account and the anonymous row was
// merged into it. The main process reuses the typed credentials ONCE for an
// inline auto-login: `ok: true` → signed in (the success branch runs);
// `ok: false` → the typed password was not that account's, so the user signs
// in with the existing account (the anonymous cache is retained by design).
const upgradeOpen = ref(false)
const upgradeBusy = ref(false)
const upgradeEmail = ref('')
const upgradePhone = ref('')
const upgradePassword = ref('')
const upgradeDisplayName = ref('')
const upgradeResult = ref<{ ok: boolean; merged?: boolean; field?: string; message: string } | null>(null)

// TODO-023: the same upgrade block now offers a second way out of the
// anonymous trial — sign in with an existing account. Only these two values
// are allowed; switching drops the secret and the previous outcome.
const upgradeMode = ref<'create' | 'login'>('create')
const loginContact = ref('')
const loginPassword = ref('')
const loginContactRef = ref<{ focus: () => void } | null>(null)
const loginPasswordRef = ref<{ focus: () => void } | null>(null)

function openUpgrade(mode: 'create' | 'login') {
  upgradeMode.value = mode
  upgradeResult.value = null
  upgradePassword.value = ''
  loginPassword.value = ''
  upgradeOpen.value = true
}

function closeUpgrade() {
  upgradeOpen.value = false
  upgradePassword.value = ''
  upgradeResult.value = null
}

function upgradePayload(): Record<string, string> {
  const payload: Record<string, string> = {}
  const email = upgradeEmail.value.trim()
  const phone = upgradePhone.value.trim()
  const displayName = upgradeDisplayName.value.trim()
  if (email) payload.email = email
  if (phone) payload.phone = phone
  if (displayName) payload.displayName = displayName
  payload.password = upgradePassword.value
  return payload
}

async function handleSignIn() {
  upgradeBusy.value = true
  try {
    const res = await window.api.lianxia.signInWithPassword({
      contact: loginContact.value.trim(),
      password: loginPassword.value,
    })
    if (res.success) {
      const outcome = res.data as { ok: boolean; field?: 'contact' | 'password'; message: string }
      upgradeResult.value = outcome
      if (outcome.ok) {
        loginContact.value = ''
        loginPassword.value = ''
        upgradePassword.value = ''
        await loadAccountStatus()
        ElMessage.success('登录成功。')
      } else if (outcome.field === 'contact') {
        loginContactRef.value?.focus()
      } else if (outcome.field === 'password') {
        loginPasswordRef.value?.focus()
      }
    } else {
      upgradeResult.value = { ok: false, message: res.message || '登录失败，请稍后重试。' }
    }
  } catch (err: any) {
    upgradeResult.value = { ok: false, message: err?.message || '登录失败，请稍后重试。' }
  } finally {
    upgradeBusy.value = false
  }
}

async function handleUpgrade() {
  upgradeBusy.value = true
  try {
    const res = await window.api.lianxia.upgradeAccount(upgradePayload())
    if (res.success) {
      const outcome = res.data as { ok: boolean; merged?: boolean; field?: string; message: string }
      upgradeResult.value = outcome
      if (outcome.ok) {
        // Signed in as a full account: drop the secret and collapse the form.
        upgradePassword.value = ''
        upgradeOpen.value = false
        ElMessage.success(outcome.message || '升级成功')
      } else if (outcome.merged) {
        // The server merged the anonymous row into an existing account but the
        // inline auto-login with the typed credentials did NOT go through
        // (TODO-023 — transient failure, or an older server that merged by
        // contact ownership): hand the user straight to the sign-in mode
        // instead of collapsing the form into a dead end.
        upgradePassword.value = ''
        loginContact.value = upgradeEmail.value.trim() || upgradePhone.value.trim()
        loginPassword.value = ''
        upgradeMode.value = 'login'
        ElMessage.warning(outcome.message)
      }
    } else {
      ElMessage.error(res.message || '升级失败')
    }
  } catch (err: any) {
    ElMessage.error(err?.message || '升级失败')
  } finally {
    upgradeBusy.value = false
  }
  await loadAccountStatus()
}

// ─── LianXia license (Phase 3) ─────────────────────────────────────
// License/CRL are verified offline in the main process; the renderer only
// receives the sanitized status view (never a signature / token).
const licenseStatus = ref<{
  status: string
  allowed: boolean
  reason: string
  verified: boolean
  revoked: boolean
  trialExpiresAt: string | null
  officialExpiresAt: string | null
  offlineGrace: boolean
  remainingDays: number | null
  licenseId: string | null
} | null>(null)
const licenseBusy = ref(false)
const licenseKeyCode = ref('')

// TODO-047: bounded, renderer-safe device-identity status from the main process.
// The device row and recovery copy derive from this, never from the orphaned
// `lianxia_device` settings blob or the OAuth provider reachability probe.
const deviceIdentityStatus = ref<AccountCardDeviceIdentity | null>(null)

async function loadDeviceIdentityStatus() {
  try {
    const result = await window.api.lianxia.deviceIdentityStatus()
    deviceIdentityStatus.value = result.success
      ? result.data
      : { available: false, reason: 'none' }
  } catch {
    deviceIdentityStatus.value = { available: false, reason: 'none' }
  }
}

async function loadLicenseStatus() {
  const result = await window.api.lianxia.licenseStatus()
  if (result.success) licenseStatus.value = result.data
}

// Once a full license is in force the redemption input disappears, so drop any
// half-typed code with it instead of keeping a stale secret in renderer memory.
watch(
  () => licenseStatus.value?.status,
  (status) => {
    if (status === 'active') licenseKeyCode.value = ''
  },
)

// The whole status card is derived by a pure module so the wording and the
// row rules stay testable without mounting the component.
const accountCard = computed(() => {
  if (!accountStatus.value) return null
  return buildAccountCardCopy({
    accountStatus: accountStatus.value,
    licenseStatus: licenseStatus.value,
    providerProbe: providerProbe.value,
    failedProviders: failedProviders.value,
    deviceIdentity: deviceIdentityStatus.value,
  })
})

async function handleRefreshLicense() {
  licenseBusy.value = true
  try {
    const res = await window.api.lianxia.licenseRefresh()
    if (res.success) {
      licenseStatus.value = res.data
      await loadDeviceIdentityStatus()
      ElMessage.success('许可已刷新')
    } else {
      ElMessage.error(res.message || '刷新许可失败')
    }
  } catch (err: any) {
    ElMessage.error(err?.message || '刷新许可失败')
  } finally {
    licenseBusy.value = false
  }
}

async function handleActivate() {
  const code = licenseKeyCode.value.trim()
  if (!code) {
    ElMessage.warning('请输入激活码')
    return
  }
  licenseBusy.value = true
  try {
    const res = await window.api.lianxia.licenseActivate(code)
    if (res.success) {
      licenseStatus.value = res.data
      licenseKeyCode.value = ''
      if (res.data.allowed) {
        ElMessage.success('激活成功，正式许可已生效')
      } else {
        ElMessage.warning(res.data.reason || '激活结果异常，请检查激活码')
      }
    } else {
      ElMessage.error(res.message || '激活失败')
    }
  } catch (err: any) {
    ElMessage.error(err?.message || '激活失败')
  } finally {
    licenseBusy.value = false
  }
}

onMounted(async () => {
  loadAccountStatus()
  loadProviderCapability()
  loadLicenseStatus()
  loadDeviceIdentityStatus()
  // Deep-link OAuth completion + startup license refresh push this event;
  // reload the status views without a manual refresh. The provider probe is
  // re-read too, but `providers.ts` still serves its own short-lived cache
  // (OAUTH_PROVIDERS_TTL_MS), so a fresh network verdict may lag by that TTL.
  // Returns an unsubscribe (vue components are never unmounted here, but the
  // contract stays symmetric with the preload API).
  window.api.lianxia.onStatusChanged(() => {
    loadAccountStatus()
    loadProviderCapability()
    loadLicenseStatus()
    loadDeviceIdentityStatus()
  })
})
</script>

<style scoped>
.account-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 720px;
}

.account-section {
  margin-top: 0;
}

.status-grid {
  display: grid;
  grid-template-columns: 110px 1fr;
  row-gap: 12px;
  column-gap: 12px;
  align-items: center;
}

.status-label {
  font-size: 13px;
  color: #606266;
}

.status-value {
  display: flex;
  align-items: center;
  font-size: 13px;
  color: #303133;
}

.oauth-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.oauth-callback-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.oauth-capability-row {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
}

.upgrade-error {
  font-size: 12px;
  color: #f56c6c;
}

.license-restricted {
  font-size: 12px;
  color: #f56c6c;
}

.device-diagnostic {
  margin-top: 12px;
  font-size: 12px;
  color: #e6a23c;
}

.status-hint {
  margin-top: 8px;
  font-size: 12px;
  color: #909399;
}

.tip {
  margin-left: 12px;
  font-size: 12px;
  color: #909399;
}
</style>
