<template>
  <div class="account-page">
    <h3>{{ $t('nav.account') }}</h3>

    <el-card shadow="never" class="account-section">
      <template #header>账号与授权</template>
      <el-form label-width="120px">
        <el-form-item label="当前身份">
          <template v-if="accountStatus">
            <div class="account-row">
              <el-tag :type="accountStatus.type === 'oauth' ? 'success' : 'info'" size="small">
                {{ accountStatus.type === 'oauth' ? '正式账号' : accountStatus.type === 'anonymous' ? '匿名试用' : '未注册' }}
              </el-tag>
              <template v-if="accountStatus.nickname">
                <span class="account-name">{{ accountStatus.nickname }}</span>
              </template>
              <span v-if="accountStatus.userId" class="tip">ID: {{ accountStatus.userId }}</span>
              <span v-if="!accountStatus.registered" class="tip">尚未认领恋匣账号（离线可用，许可受限）</span>
            </div>
          </template>
          <div v-else class="tip">加载中…</div>
        </el-form-item>

        <el-form-item v-if="!accountStatus || accountStatus.type !== 'oauth'" :label="'第三方登录'">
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

        <template v-if="canUpgrade">
          <el-form-item label="升级账号">
            <div class="oauth-actions">
              <el-radio-group v-model="upgradeMode" @change="onUpgradeModeChange">
                <el-radio-button value="create">创建新账号升级</el-radio-button>
                <el-radio-button value="login">登录已有账号</el-radio-button>
              </el-radio-group>
              <el-button v-if="!upgradeOpen" :disabled="oauthBusy || upgradeBusy" @click="openUpgrade">
                {{ upgradeMode === 'login' ? '登录已有账号' : '升级为正式账号' }}
              </el-button>
              <span class="tip">{{ upgradeMode === 'login' ? '使用已有恋匣账号登录；试用记录与设备绑定不受影响。' : '绑定邮箱或手机号并设置密码；试用记录与设备绑定不受影响。' }}</span>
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
                  <el-button type="primary" :loading="upgradeBusy" @click="handleSignIn">登录已有账号</el-button>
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

        <el-form-item>
          <el-button v-if="accountStatus && accountStatus.registered" :disabled="oauthBusy" @click="handleLogout">
            退出登录
          </el-button>
          <span class="tip">退出仅清除当前会话令牌，保留匿名身份以便后续升级合并。</span>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="account-section">
      <template #header>许可证</template>
      <el-form label-width="120px">
        <el-form-item label="当前许可">
          <template v-if="licenseStatus">
            <div class="account-row">
              <el-tag :type="licenseTagType" size="small">{{ licenseStatus.reason }}</el-tag>
              <template v-if="licenseStatus.status === 'trial' && licenseStatus.remainingDays != null">
                <span class="tip">剩余 {{ licenseStatus.remainingDays }} 天</span>
              </template>
              <template v-if="licenseStatus.trialExpiresAt">
                <span class="tip">有效期至 {{ formatDate(licenseStatus.trialExpiresAt) }}</span>
              </template>
              <span v-if="!licenseStatus.allowed" class="tip">核心功能（采集 / 批量整理 / 导出）已受限，兑换正式许可后解锁。</span>
            </div>
          </template>
          <div v-else class="tip">加载中…</div>
        </el-form-item>

        <el-form-item label="激活码">
          <div class="oauth-callback-row">
            <el-input
              v-model="licenseKeyCode"
              placeholder="输入恋匣正式许可激活码"
              style="max-width: 360px"
              @keyup.enter="handleActivate"
            />
            <el-button type="primary" :loading="licenseBusy" @click="handleActivate">兑换</el-button>
            <el-button :loading="licenseBusy" @click="handleRefreshLicense">刷新</el-button>
          </div>
          <div class="tip">断网时仍可离线验签；过期 / 被吊销的许可会第一时间限制核心功能。</div>
        </el-form-item>
      </el-form>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus'

// ─── LianXia account & authorization (Phase 2) ─────────────────────
// Display identity for the 账号与授权 section. Never contains a token;
// the main process only returns renderer-safe profile/status fields.
const accountStatus = ref<{
  registered: boolean
  type: 'anonymous' | 'oauth' | null
  userId: string | null
  nickname: string | null
  avatarUrl: string | null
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

// One reason line for the whole row (a disabled button swallows pointer
// events, so the explanation runs as text under the buttons), or null
// while every entry stays enabled.
const oauthCapabilityHint = computed(() => {
  if (providerProbe.value?.kind === 'unreachable') {
    return '登录服务暂时不可达，请稍后点击「重试」重新探测。'
  }
  const anyDisabled = oauthProviderDisabled('github') || oauthProviderDisabled('wechat')
  return anyDisabled ? '部分登录方式暂未开放；服务端放行后将自动启用，无需更新应用。' : null
})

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
// merged into it — the session was cleared, so the user signs in with that
// account (the anonymous cache is retained by design).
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

const canUpgrade = computed(() => accountStatus.value?.type === 'anonymous')

function openUpgrade() {
  upgradeResult.value = null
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

function onUpgradeModeChange() {
  upgradePassword.value = ''
  upgradeResult.value = null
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
        // The server merged the anonymous row into an existing account and
        // cleared the local session (TODO-023): hand the user straight to the
        // sign-in mode instead of collapsing the form into a dead end.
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
  remainingDays: number | null
  licenseId: string | null
} | null>(null)
const licenseBusy = ref(false)
const licenseKeyCode = ref('')

const licenseTagType = computed(() => {
  if (!licenseStatus.value) return 'info'
  const s = licenseStatus.value.status
  if (s === 'active') return 'success'
  if (s === 'trial') return 'primary'
  if (s === 'none' || s === 'invalid') return 'info'
  return 'danger' // expired / revoked
})

async function loadLicenseStatus() {
  const result = await window.api.lianxia.licenseStatus()
  if (result.success) licenseStatus.value = result.data
}

async function handleRefreshLicense() {
  licenseBusy.value = true
  try {
    const res = await window.api.lianxia.licenseRefresh()
    if (res.success) {
      licenseStatus.value = res.data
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

function formatDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
}

onMounted(async () => {
  loadAccountStatus()
  loadProviderCapability()
  loadLicenseStatus()
  // Deep-link OAuth completion + startup license refresh push this event;
  // reload both views so the card reflects the new state without a manual
  // refresh. Returns an unsubscribe (vue components are never unmounted here,
  // but the contract stays symmetric with the preload API).
  window.api.lianxia.onStatusChanged(() => {
    loadAccountStatus()
    loadLicenseStatus()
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

.account-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.account-name {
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

.tip {
  margin-left: 12px;
  font-size: 12px;
  color: #909399;
}
</style>