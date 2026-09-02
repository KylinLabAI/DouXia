<template>
  <div class="settings-page">
    <h3>{{ $t('settings.title') }}</h3>

    <el-alert
      v-if="secretWarning"
      :title="secretWarning"
      type="error"
      show-icon
      :closable="false"
      class="settings-section"
    />

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.aiEngine') }}</template>
      <el-form label-width="120px" :model="settingsStore">
        <el-form-item :label="$t('settings.aiProvider')">
          <el-select
            v-model="settingsStore.aiProvider"
            @change="onProviderChange"
            style="max-width: 400px"
          >
            <el-option
              v-for="p in providerOptions"
              :key="p.value"
              :label="p.label"
              :value="p.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item :label="$t('settings.baseUrl')">
          <el-input
            v-model="settingsStore.activeBaseUrl"
            :placeholder="$t('settings.baseUrlPlaceholder')"
            style="max-width: 400px"
          />
        </el-form-item>
        <el-form-item :label="$t('settings.model')">
          <el-input
            v-model="settingsStore.activeModel"
            :placeholder="modelPlaceholder"
            style="max-width: 400px"
          />
        </el-form-item>
        <el-form-item :label="$t('settings.apiKey')">
          <el-input
            v-model="settingsStore.activeApiKey"
            :placeholder="$t('settings.apiKeyPlaceholder')"
            style="max-width: 400px"
          />
        </el-form-item>
        <el-form-item>
          <el-button @click="testConnection" :loading="testing">{{ $t('settings.testConnection') }}</el-button>
          <el-button type="primary" @click="saveAiSettings">{{ $t('settings.save') }}</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.dataManagement') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.storagePath')">
          <div class="db-path-row">
            <el-input :model-value="dbPath" readonly style="max-width: 400px" />
            <el-button @click="changeDbPath">{{ $t('settings.changePath') }}</el-button>
            <el-button v-if="dbPathIsCustom" @click="restoreDefaultPath">{{ $t('settings.restoreDefault') }}</el-button>
          </div>
          <div class="tip">{{ $t('settings.changePathTip') }}</div>
        </el-form-item>
        <el-form-item :label="$t('settings.dbInfo')">
          <div v-if="dbStats" class="db-stats">
            <span>{{ $t('settings.conversations', { count: dbStats.conversations }) }}</span>
            <span>{{ $t('settings.messages', { count: dbStats.messages }) }}</span>
            <span>{{ $t('settings.tagsCount', { count: dbStats.tags }) }}</span>
            <span>{{ $t('settings.cardsCount', { count: dbStats.cards }) }}</span>
          </div>
        </el-form-item>
        <el-form-item>
          <el-button @click="handleBackup">{{ $t('settings.backup') }}</el-button>
          <el-button @click="handleRestore">{{ $t('settings.restore') }}</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.platformManagement') }}</template>
      <el-form label-width="120px">
        <el-form-item v-for="vendor in allVendors" :key="vendor.name" :label="vendor.displayName">
          <el-switch
            :model-value="vendor.enabled"
            @change="(val: boolean) => toggleVendor(vendor.name, val)"
            :active-text="$t('settings.enable')"
            :inactive-text="$t('settings.disable')"
          />
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.captureSettings') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.autoCapture')">
          <el-switch
            v-model="settingsStore.autoCapture"
            :active-text="$t('settings.on')"
            :inactive-text="$t('settings.off')"
          />
          <span class="tip">{{ $t('settings.autoCaptureTip') }}</span>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" @click="saveCaptureSettings">{{ $t('settings.save') }}</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.exportSettings') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.defaultExportDir')">
          <div class="db-path-row">
            <el-input :model-value="exportDefaultDir" readonly :placeholder="$t('settings.defaultExportDirPlaceholder')" style="max-width: 400px" />
            <el-button @click="changeExportDir">{{ $t('settings.selectDir') }}</el-button>
            <el-button v-if="exportDirIsCustom" @click="restoreExportDefault" type="danger" plain>{{ $t('settings.restoreDefault') }}</el-button>
          </div>
          <div class="tip">{{ $t('settings.exportDirTip') }}</div>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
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
            <el-button type="primary" :loading="oauthBusy" @click="startOAuth('github')">GitHub 登录</el-button>
            <el-button type="success" :loading="oauthBusy" @click="startOAuth('wechat')">微信登录</el-button>
            <span class="tip">在系统浏览器中完成授权后，将授权回调中的 code 粘贴到下方完成登录。</span>
          </div>
        </el-form-item>

        <el-form-item v-if="oauthPending" :label="'授权回调 Code'">
          <div class="oauth-callback-row">
            <el-input v-model="oauthCode" placeholder="粘贴浏览器回调地址中的 code（如所得 code）" style="max-width: 360px" />
            <el-button type="primary" :loading="oauthBusy" @click="completeOAuth">完成登录</el-button>
          </div>
        </el-form-item>

        <el-form-item>
          <el-button v-if="accountStatus && accountStatus.registered" :disabled="oauthBusy" @click="handleLogout">
            退出登录
          </el-button>
          <span class="tip">退出仅清除当前会话令牌，保留匿名身份以便后续升级合并。</span>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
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

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.lanShare') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.shareStatus')">
          <el-switch
            :model-value="shareRunning"
            @change="toggleShare"
            :active-text="$t('settings.shareOn')"
            :inactive-text="$t('settings.shareOff')"
          />
        </el-form-item>
        <el-form-item v-if="shareRunning && shareUrl" :label="$t('settings.shareLink')">
          <el-input :model-value="shareUrl" readonly style="max-width: 360px">
            <template #append>
              <el-button @click="copyShareUrl">{{ $t('settings.copy') }}</el-button>
            </template>
          </el-input>
          <div class="tip">{{ $t('settings.shareTip') }}</div>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.languageSettings') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.language')">
          <el-radio-group :model-value="currentLocale" @change="changeLanguage">
            <el-radio value="zh-CN">中文</el-radio>
            <el-radio value="en">English</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.logSettings') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.logLevel')">
          <el-select v-model="logLevel" style="max-width: 200px" @change="changeLogLevel">
            <el-option v-for="lv in logLevels" :key="lv.value" :label="lv.label" :value="lv.value" />
          </el-select>
          <span class="tip">{{ $t('settings.logLevelTip') }}</span>
        </el-form-item>
      </el-form>
    </el-card>

  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { useSettingsStore } from '@/stores/settings'
import { useI18n } from 'vue-i18n'
import { setLocale, getLocale } from '@/i18n'

const settingsStore = useSettingsStore()
const { t } = useI18n()

const testing = ref(false)
const dbStats = ref<{ conversations: number; messages: number; tags: number; cards: number } | null>(null)
const dbPath = ref('')
const dbPathIsCustom = ref(false)
const allVendors = ref<{ name: string; displayName: string; enabled: boolean }[]>([])
const shareRunning = ref(false)
const shareUrl = ref('')
const exportDefaultDir = ref('')
const exportDirIsCustom = ref(false)
const currentLocale = ref(getLocale())
const logLevel = ref('INFO')
const logLevels = [
  { value: 'TRACE', label: 'TRACE' },
  { value: 'DEBUG', label: 'DEBUG' },
  { value: 'INFO', label: 'INFO' },
  { value: 'WARN', label: 'WARN' },
  { value: 'ERROR', label: 'ERROR' }
]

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

async function startOAuth(provider: 'github' | 'wechat') {
  oauthBusy.value = true
  try {
    const res = await window.api.lianxia.oauthAuthorizeUrl(provider)
    if (res.success && res.data?.authorizeUrl) {
      oauthProvider.value = provider
      oauthCode.value = ''
      oauthPending.value = true
      // Routed to the system browser by the main process window-open handler.
      window.open(res.data.authorizeUrl, '_blank', 'noopener')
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

// Secret-storage health (encryption-at-rest status). Surfaced so a plaintext
// fallback (or unrecoverable key) is never silent. (Security guideline.)
const secretHealth = ref<{ encryptionActive: boolean; decryptFailed: boolean } | null>(null)

const secretWarning = computed(() => {
  const h = secretHealth.value
  if (!h) return null
  if (h.decryptFailed) {
    return '安全警告：已保存的密钥当前无法解密（系统钥匙串缺失或已变更），请重新在「AI 引擎」中填写密钥。'
  }
  if (!h.encryptionActive) {
    return '安全警告：密钥未加密存储（明文）。请在系统中启用钥匙串（macOS 钥匙串 / Windows 凭据管理器 / Linux libsecret）以保护您的 API 密钥。'
  }
  return null
})

async function loadSecretHealth() {
  const result = await window.api.settings.secretHealth()
  if (result.success) secretHealth.value = result.data
}

const providerOptions = computed(() => [
  { value: 'doubao', label: t('settings.doubao') },
  { value: 'qwen', label: t('settings.qwen') },
  { value: 'deepseek', label: t('settings.deepseek') },
  { value: 'openai', label: t('settings.openai') },
  { value: 'anthropic', label: t('settings.anthropic') }
])

// Placeholder for the Model field: show the provider's default model so the user
// knows what they get when they leave it blank (the field is user-overridable).
const modelPlaceholder = computed(() => {
  const d = settingsStore.providerDefaults[settingsStore.aiProvider]
  return d ? `默认: ${d.defaultModel}（可自定义）` : '默认模型（可自定义）'
})

function onProviderChange(provider: string) {
  // Switch the active provider; the store resets the editable field to reflect
  // the new provider's configured state (mask if configured, empty if not).
  settingsStore.setActiveProvider(provider)
}

function changeLanguage(locale: string) {
  setLocale(locale)
  currentLocale.value = locale
  ElMessage.success(t('settings.languageSettings'))
  // Reload to apply Element Plus locale change
  setTimeout(() => window.location.reload(), 500)
}
async function testConnection() {
  testing.value = true
  try {
    const res = await settingsStore.testAiConnection()
    // The IPC wrapper returns { success, data: { success, message } }.
    // `res.success` is the transport flag; the actual test outcome lives in `res.data`.
    const result = res && res.data ? res.data : res
    if (result.success) {
      ElMessage.success(t('settings.connectionSuccess'))
    } else {
      ElMessage.error(result.message || t('settings.connectionFailed'))
    }
  } finally {
    testing.value = false
  }
}

async function saveAiSettings() {
  await settingsStore.saveSettings()
  ElMessage.success(t('settings.aiSaved'))
}

async function saveCaptureSettings() {
  await settingsStore.saveSettings()
  ElMessage.success(t('settings.captureSaved'))
}

async function loadExportDir() {
  const result = await window.api.export.getDefaultDir()
  if (result.success) {
    exportDefaultDir.value = result.data.path || ''
    exportDirIsCustom.value = !!result.data.isCustom
  }
}

async function changeExportDir() {
  const result = await window.api.export.setDefaultDir()
  if (result.success && result.data.changed) {
    exportDefaultDir.value = result.data.path
    exportDirIsCustom.value = true
    ElMessage.success(t('settings.exportDirSet'))
  }
}

async function restoreExportDefault() {
  await window.api.export.clearDefaultDir()
  await loadExportDir()
  ElMessage.success(t('settings.exportDirCleared'))
}

async function loadDbStats() {
  const result = await window.api.db.stats()
  if (result.success) {
    dbStats.value = result.data
  }
}

async function handleBackup() {
  const result = await window.api.db.backup()
  if (result.success) {
    ElMessage.success(t('settings.backupSuccess') + ': ' + result.data.path)
  }
}

async function handleRestore() {
  const result = await window.api.db.restore()
  if (result.success) {
    ElMessage.success(t('settings.restoreSuccess'))
  }
}

async function loadDbPath() {
  const result = await window.api.db.getPath()
  if (result.success) {
    dbPath.value = result.data.path
    dbPathIsCustom.value = !!result.data.isCustom
  }
}

async function changeDbPath() {
  const result = await window.api.db.setPath()
  if (result.success && result.data.changed) {
    dbPath.value = result.data.path
    dbPathIsCustom.value = true
    ElMessage.success(t('settings.changePathTip'))
  }
}

async function restoreDefaultPath() {
  const result = await window.api.db.restoreDefaultPath()
  if (result.success) {
    dbPath.value = result.data.path
    dbPathIsCustom.value = false
    ElMessage.success(t('settings.changePathTip'))
  }
}

async function loadVendors() {
  const result = await window.api.vendor.list()
  if (result.success) {
    allVendors.value = result.data
  }
}

async function toggleVendor(name: string, enabled: boolean) {
  await window.api.vendor.setEnabled(name, enabled)
  const v = allVendors.value.find((v) => v.name === name)
  if (v) v.enabled = enabled
  ElMessage.success(`${v?.displayName || name} ${enabled ? t('settings.enable') : t('settings.disable')}`)
}

async function loadShareStatus() {
  const result = await window.api.share.status()
  if (result.success) {
    shareRunning.value = result.data.running
    shareUrl.value = result.data.url || ''
  }
}

async function toggleShare(val: boolean) {
  if (val) {
    const result = await window.api.share.start()
    if (result.success) {
      shareRunning.value = true
      shareUrl.value = result.data.url
      ElMessage.success(t('settings.shareOn'))
    }
  } else {
    await window.api.share.stop()
    shareRunning.value = false
    shareUrl.value = ''
    ElMessage.success(t('settings.shareOff'))
  }
}

function copyShareUrl() {
  navigator.clipboard.writeText(shareUrl.value)
  ElMessage.success(t('settings.copy'))
}

async function loadLogLevel() {
  const result = await window.api.settings.get('log_level')
  if (result.success && result.data) {
    logLevel.value = result.data
  }
}

async function changeLogLevel(level: string) {
  await window.api.settings.set('log_level', level)
  logLevel.value = level
  ElMessage.success(t('settings.logLevelSaved'))
}

onMounted(async () => {
  await settingsStore.loadSettings()
  loadDbStats()
  loadDbPath()
  loadVendors()
  loadShareStatus()
  loadExportDir()
  loadLogLevel()
  loadAccountStatus()
  loadLicenseStatus()
  // Run after loadSettings() so getAll()/decryptSecret has populated
  // getSecretStorageStatus().decryptFailed before we read the health signal.
  await loadSecretHealth()
})</script>

<style scoped>
.settings-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 720px;
}

.settings-section {
  margin-top: 0;
}

.db-stats {
  display: flex;
  gap: 16px;
  font-size: 13px;
  color: #606266;
}

.db-path-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.tip {
  margin-left: 12px;
  font-size: 12px;
  color: #909399;
}

.provider-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.provider-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid #dcdfe6;
  border-radius: 14px;
  font-size: 13px;
  color: #606266;
  cursor: pointer;
  user-select: none;
}

.provider-chip.active {
  border-color: #409eff;
  color: #409eff;
  background: #ecf5ff;
}

.chip-dot {
  font-size: 11px;
  padding: 0 6px;
  border-radius: 8px;
  line-height: 16px;
}

.chip-dot.configured {
  color: #67c23a;
  background: #f0f9eb;
}

.chip-dot.unset {
  color: #909399;
  background: #f4f4f5;
}
</style>
