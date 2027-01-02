import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import {
  buildAccountCardCopy,
  type AccountCardAccount,
  type AccountCardCopyInput,
  type AccountCardGates,
  type AccountCardLicense,
  type AccountCardProviderProbe,
} from '../src/renderer/src/views/account-copy'

/**
 * TODO-024 / TODO-026 / TODO-050 — the Account status card and its action gates
 * are derived by one pure module, so the wording, the fixed row order, the
 * identity/license gate matrix and the "no internal identifiers" rule are
 * pinned here instead of in a rendered-component smoke test.
 */

const OAUTH: AccountCardAccount = {
  registered: true,
  type: 'oauth',
  nickname: 'kylinlab',
  email: '12789828@qq.com',
}

const ANON: AccountCardAccount = {
  registered: true,
  type: 'anonymous',
  nickname: null,
  email: null,
}

const ACTIVE: AccountCardLicense = {
  status: 'active',
  allowed: true,
  verified: true,
  remainingDays: null,
  trialExpiresAt: null,
  officialExpiresAt: null,
  offlineGrace: false,
}

const TRIAL: AccountCardLicense = { ...ACTIVE, status: 'trial', remainingDays: 7 }

const AVAILABLE: AccountCardProviderProbe = {
  kind: 'available',
  providers: { github: false, wechat: false },
}

const HEALTHY_IDENTITY = { available: true, reason: 'none' as const }

function build(over: Partial<AccountCardCopyInput> = {}): ReturnType<typeof buildAccountCardCopy> {
  return buildAccountCardCopy({
    accountStatus: OAUTH,
    licenseStatus: ACTIVE,
    providerProbe: AVAILABLE,
    failedProviders: [],
    deviceIdentity: HEALTHY_IDENTITY,
    ...over,
  })
}

function valueOf(copy: ReturnType<typeof buildAccountCardCopy>, key: string): string {
  const row = copy.rows.find((r) => r.key === key)
  if (!row) throw new Error(`missing row ${key}`)
  return row.value
}

describe('account card — fixed rows and order', () => {
  it('renders the five signed-in rows in the fixed order', () => {
    const copy = build()
    expect(copy.rows.map((r) => r.label)).toEqual([
      '授权服务',
      '许可',
      '设备',
      '账号',
      '身份',
    ])
    expect(copy.rows.map((r) => r.key)).toEqual([
      'authorization-service',
      'license',
      'device',
      'account',
      'identity',
    ])
  })

  it('hides the identity row for an anonymous trial account', () => {
    const copy = build({ accountStatus: ANON, providerProbe: { kind: 'unknown' } })
    expect(copy.rows.map((r) => r.label)).toEqual(['授权服务', '许可', '设备', '账号'])
  })

  it('omits the identity row when no safe identity exists', () => {
    const copy = build({
      accountStatus: {
        ...OAUTH,
        nickname: '   ',
        displayName: '  ',
        email: null,
        maskedPhone: null,
      },
    })
    expect(copy.rows.map((r) => r.label)).toEqual(['授权服务', '许可', '设备', '账号'])
  })
})

describe('account card — 授权服务 row', () => {
  it('shows a loading state while the probe is not back yet', () => {
    const row = build({ providerProbe: null }).rows[0]
    expect(row.value).toBe('检测中…')
    expect(row.tone).toBe('info')
    expect(row.badge).toBe(true)
  })

  it('maps the three probe states onto reachability wording', () => {
    expect(build().rows[0]).toMatchObject({ value: '可连接', tone: 'success' })
    expect(build({ providerProbe: { kind: 'unreachable' } }).rows[0]).toMatchObject({
      value: '暂不可达',
      tone: 'danger',
    })
    expect(build({ providerProbe: { kind: 'unknown' } }).rows[0]).toMatchObject({
      value: '状态未知',
      tone: 'info',
    })
  })
})

describe('account card — 许可 row and offline hint', () => {
  it('maps the closed tone table: active green, trial amber, none/expired/revoked red, unknown gray', () => {
    expect(build().rows[1]).toMatchObject({ value: '正式许可 · 永久', tone: 'success' })
    expect(
      build({ licenseStatus: { ...TRIAL, remainingDays: 20 } }).rows[1],
    ).toMatchObject({ tone: 'warning' })
    expect(
      build({ licenseStatus: { ...ACTIVE, status: 'none', allowed: false } }).rows[1],
    ).toMatchObject({ value: '未获取许可', tone: 'danger' })
    expect(build({ licenseStatus: null }).rows[1]).toMatchObject({
      value: '未获取许可',
      tone: 'info',
    })
    expect(
      build({ licenseStatus: { ...ACTIVE, status: 'mystery' } }).rows[1],
    ).toMatchObject({ value: '状态未知', tone: 'info' })
  })

  it('shows a perpetual formal license when there is no official expiry', () => {
    expect(build().rows[1]).toMatchObject({ value: '正式许可 · 永久', tone: 'success' })
  })

  it('shows the official expiry date when the cache carries one', () => {
    const copy = build({ licenseStatus: { ...ACTIVE, officialExpiresAt: '2027-03-01T00:00:00Z' } })
    expect(valueOf(copy, 'license')).toBe('正式许可 · 有效期至 2027-03-01')
  })

  it('shows the remaining trial days online, falling back to the trial expiry', () => {
    const withDays = build({
      licenseStatus: { ...ACTIVE, status: 'trial', allowed: true, remainingDays: 7 },
    })
    expect(valueOf(withDays, 'license')).toBe('试用中 · 剩余 7 天')
    expect(withDays.rows[1].tone).toBe('warning')

    const withExpiry = build({
      licenseStatus: {
        ...ACTIVE,
        status: 'trial',
        allowed: true,
        remainingDays: null,
        trialExpiresAt: '2026-12-31T00:00:00Z',
      },
    })
    expect(valueOf(withExpiry, 'license')).toBe('试用中 · 有效期至 2026-12-31')

    const bare = build({
      licenseStatus: { ...ACTIVE, status: 'trial', allowed: true, remainingDays: null, trialExpiresAt: null },
    })
    expect(valueOf(bare, 'license')).toBe('试用中')
  })

  it('maps the unusable statuses onto plain danger wording', () => {
    for (const [status, wording] of [
      ['expired', '已过期'],
      ['revoked', '已吊销'],
      ['invalid', '许可校验失败'],
    ] as const) {
      const copy = build({ licenseStatus: { ...ACTIVE, status, allowed: false, verified: false } })
      expect(copy.rows[1]).toMatchObject({ value: wording, tone: 'danger' })
    }
    expect(build({ licenseStatus: { ...ACTIVE, status: 'none', allowed: false } }).rows[1]).toMatchObject({
      value: '未获取许可',
      tone: 'danger',
    })
    expect(build({ licenseStatus: null }).rows[1]).toMatchObject({ value: '未获取许可', tone: 'info' })
  })

  it('decouples offline grace: keeps the known tone and shows a separate hint line', () => {
    const copy = build({ licenseStatus: { ...ACTIVE, offlineGrace: true } })
    expect(valueOf(copy, 'license')).toBe('正式许可 · 永久')
    expect(copy.rows[1].tone).toBe('success')
    expect(copy.licenseHint).toBe('（离线结果）')
    expect(valueOf(copy, 'license')).not.toContain('离线结果')

    const trial = build({
      licenseStatus: {
        ...ACTIVE,
        status: 'trial',
        offlineGrace: true,
        remainingDays: 3,
        trialExpiresAt: '2026-12-01T00:00:00Z',
      },
    })
    // Offline grace omits the drifting day count: the row falls back to the
    // stable term date instead of 「剩余 3 天」, and stays amber.
    expect(valueOf(trial, 'license')).toBe('试用中 · 有效期至 2026-12-01')
    expect(trial.rows[1].tone).toBe('warning')
    expect(trial.licenseHint).toBe('（离线结果）')

    const expired = build({
      licenseStatus: { ...ACTIVE, status: 'expired', allowed: false, offlineGrace: true },
    })
    expect(expired.rows[1].tone).toBe('danger')
    expect(valueOf(expired, 'license')).toBe('已过期')
    expect(expired.licenseHint).toBe('（离线结果）')

    expect(build().licenseHint).toBeNull()
  })

  it('does not re-judge expiry: the row follows LicenseStatusView.status verbatim', () => {
    // The cache says `active` with a past-looking date; the row must not
    // second-guess the main-process verdict (TODO-025 owns expiry judgement).
    const copy = build({ licenseStatus: { ...ACTIVE, officialExpiresAt: '2026-11-05T05:19:38Z' } })
    expect(copy.rows[1].tone).toBe('success')
    expect(copy.rows[1].value).toContain('正式许可')
  })
})

describe('account card — device / account / identity rows', () => {
  it('derives the device tier from SDK identity availability, not the orphaned blob', () => {
    expect(valueOf(build(), 'device')).toBe('已连接服务')
    const copy = build({
      accountStatus: { ...ANON, registered: true },
      licenseStatus: { ...ACTIVE, verified: true },
      deviceIdentity: { available: false, reason: 'keychain_unavailable' },
    })
    expect(valueOf(copy, 'device')).toBe('未连接')
    expect(copy.rows[2].badge).toBe(false)
    expect(valueOf(build({
      accountStatus: { ...ANON, registered: false },
      deviceIdentity: { available: false, reason: 'app_not_provisioned' },
    }), 'device')).toBe('未连接')
    // Never claim a known device from the deprecated blob while identity is unknown.
    expect(valueOf(build({
      accountStatus: OAUTH,
      licenseStatus: ACTIVE,
      deviceIdentity: null,
    }), 'device')).toBe('未连接')
  })

  it('labels the account tier without license words', () => {
    expect(valueOf(build(), 'account')).toBe('完整账号')
    expect(valueOf(build({ accountStatus: ANON }), 'account')).toBe('仅限本机')
    expect(valueOf(build({ accountStatus: { ...ANON, type: null } }), 'account')).toBe('仅限本机')
    const tier = build({ accountStatus: ANON }).rows[3].value
    expect(tier).not.toMatch(/试用|正式|许可/)
  })

  it('renders one identity row with displayName > email > masked phone precedence', () => {
    expect(
      valueOf(build({
        accountStatus: {
          ...OAUTH,
          displayName: 'Jack',
          nickname: 'legacy',
          email: 'ada@example.com',
          maskedPhone: '138****1234',
        },
      }), 'identity'),
    ).toBe('Jack')
    expect(
      valueOf(build({
        accountStatus: { ...OAUTH, displayName: '  ', nickname: 'kylinlab' },
      }), 'identity'),
    ).toBe('kylinlab')
    expect(
      valueOf(build({
        accountStatus: {
          ...OAUTH,
          displayName: null,
          nickname: null,
          email: '12789828@qq.com',
          maskedPhone: '138****1234',
        },
      }), 'identity'),
    ).toBe('12789828@qq.com')
    expect(
      valueOf(build({
        accountStatus: {
          ...OAUTH,
          displayName: null,
          nickname: null,
          email: null,
          maskedPhone: '138****1234',
        },
      }), 'identity'),
    ).toBe('138****1234')
  })

  it('rejects raw phone values and omits identity for anonymous accounts', () => {
    const rawPhone = build({
      accountStatus: {
        ...OAUTH,
        displayName: null,
        nickname: null,
        email: null,
        maskedPhone: '13812341234',
      },
    })
    expect(rawPhone.rows.some((r) => r.key === 'identity')).toBe(false)
    expect(JSON.stringify(rawPhone)).not.toContain('13812341234')

    const anon = build({
      accountStatus: { ...ANON, email: 'ada@example.com', maskedPhone: '138****1234' },
    })
    expect(anon.rows.some((r) => r.key === 'identity')).toBe(false)
  })
})

describe('account card — capability hint', () => {
  it('points at the retry control when the service is unreachable', () => {
    expect(build({ providerProbe: { kind: 'unreachable' } }).hint).toBe(
      '暂时无法连接登录服务，请点击「重试」。',
    )
  })

  it('explains a disabled method only while the user is signed out', () => {
    expect(build({ accountStatus: ANON }).hint).toBe('管理员尚未启用该登录方式。')
    expect(build({ accountStatus: ANON, providerProbe: { kind: 'available', providers: { github: true, wechat: true } } }).hint).toBeNull()
    expect(build({ accountStatus: ANON, failedProviders: ['github'] }).hint).toBe('管理员尚未启用该登录方式。')
    // A signed-in user does not see sign-in entries, so no hint either.
    expect(build({ failedProviders: ['github'] }).hint).toBeNull()
  })

  it('has no hint while the probe is still loading or unknown', () => {
    expect(build({ accountStatus: ANON, providerProbe: null }).hint).toBeNull()
    expect(build({ accountStatus: ANON, providerProbe: { kind: 'unknown' } }).hint).toBeNull()
  })
})

describe('account card — action gates', () => {
  const ACTIVATION_HINT = '离线时仍可继续使用已验证的许可；许可过期或被吊销后，采集等功能会受限。'
  const CASES: Array<{
    name: string
    accountStatus: AccountCardAccount
    licenseStatus: AccountCardLicense | null
    gates: AccountCardGates
    label: string
    hint: string
  }> = [
    {
      name: 'ANON + trial',
      accountStatus: ANON,
      licenseStatus: TRIAL,
      gates: { signInEntries: true, upgrade: true, signOut: false, activation: true, licenseManagement: true },
      label: '激活码',
      hint: ACTIVATION_HINT,
    },
    {
      name: 'ANON + active',
      accountStatus: ANON,
      licenseStatus: ACTIVE,
      gates: { signInEntries: true, upgrade: true, signOut: false, activation: false, licenseManagement: true },
      label: '许可维护',
      hint: '正式许可已生效，无需再次兑换。',
    },
    {
      name: 'OAUTH + active',
      accountStatus: OAUTH,
      licenseStatus: ACTIVE,
      gates: { signInEntries: false, upgrade: false, signOut: true, activation: false, licenseManagement: true },
      label: '许可维护',
      hint: '正式许可已生效，无需再次兑换。',
    },
    {
      name: 'OAUTH + trial',
      accountStatus: OAUTH,
      licenseStatus: TRIAL,
      gates: { signInEntries: false, upgrade: false, signOut: true, activation: true, licenseManagement: true },
      label: '激活码',
      hint: ACTIVATION_HINT,
    },
    {
      name: 'license null',
      accountStatus: ANON,
      licenseStatus: null,
      gates: { signInEntries: true, upgrade: true, signOut: false, activation: false, licenseManagement: false },
      label: '激活码',
      hint: ACTIVATION_HINT,
    },
  ]

  it('covers every identity / license combination with the same gate rules', () => {
    for (const c of CASES) {
      const copy = build({ accountStatus: c.accountStatus, licenseStatus: c.licenseStatus })
      expect(copy.gates, c.name).toEqual(c.gates)
      expect(copy.licensePanel, c.name).toEqual({ label: c.label, hint: c.hint })
    }
  })
})

describe('account card — device-identity diagnostic (TODO-047)', () => {
  const NONE_LICENSE: AccountCardLicense = { ...ACTIVE, status: 'none', allowed: false, verified: false }

  for (const reason of ['keychain_unavailable', 'sdk_unavailable'] as const) {
    it(`shows honest device state and recovery steps for ${reason} with no license`, () => {
      const copy = build({ licenseStatus: NONE_LICENSE, deviceIdentity: { available: false, reason } })
      expect(valueOf(copy, 'device')).toBe('未连接')
      expect(valueOf(copy, 'license')).toBe('未获取许可')
      expect(copy.diagnostic).toContain('本机设备凭据无法读取')
      expect(copy.diagnostic).toContain('请勿重复兑换已使用的激活码')
      expect(copy.gates.activation).toBe(false)
      expect(copy.gates.licenseManagement).toBe(true)
      expect(copy.licensePanel.label).toBe('许可维护')
      expect(copy.licensePanel.hint).toContain('刷新')
      expect(copy.diagnostic).not.toMatch(/Keychain read failed|0x80131047|PasswordVault/i)
    })
  }

  it('drops the diagnostic when the license is active or the identity is healthy', () => {
    const active = build({
      licenseStatus: ACTIVE,
      deviceIdentity: { available: false, reason: 'keychain_unavailable' },
    })
    expect(active.diagnostic).toBeNull()
    expect(valueOf(active, 'device')).toBe('未连接')

    const healthy = build({ licenseStatus: NONE_LICENSE, deviceIdentity: HEALTHY_IDENTITY })
    expect(healthy.diagnostic).toBeNull()
    expect(valueOf(healthy, 'device')).toBe('已连接服务')
    expect(healthy.gates.activation).toBe(true)
  })

  it('shows 未连接 without recovery copy when the app is not provisioned', () => {
    const copy = build({
      licenseStatus: NONE_LICENSE,
      deviceIdentity: { available: false, reason: 'app_not_provisioned' },
    })
    expect(valueOf(copy, 'device')).toBe('未连接')
    expect(copy.diagnostic).toBeNull()
    expect(copy.gates.activation).toBe(true)
  })
})

describe('account card — no internal identifiers or vocabulary leak from the copy', () => {
  it('never exposes a UUID, token, platform name or verification jargon', () => {
    const copy = build()
    const serialized = JSON.stringify(copy)
    expect(serialized).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i)
    expect(serialized).not.toMatch(/token/i)
    expect(serialized).not.toContain('恋匣')
    expect(serialized).not.toContain('验签')
    expect(copy).not.toHaveProperty('accountId')

    const degraded = build({
      licenseStatus: { ...ACTIVE, status: 'none', allowed: false, verified: false },
      deviceIdentity: { available: false, reason: 'keychain_unavailable' },
    })
    const degradedSerialized = JSON.stringify(degraded)
    expect(degradedSerialized).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i)
    expect(degradedSerialized).not.toMatch(/token/i)
    expect(degradedSerialized).not.toContain('恋匣')
    expect(degradedSerialized).not.toContain('Keychain read failed')
    expect(degradedSerialized).not.toContain('PasswordVault')
  })

  it('rendered account copy contains no internal trial or integration vocabulary', () => {
    const banned = /试用账号|试用记录|lianxia|恋匣|匿名|anonymous|oauth|probe|transport|device_sn|fingerprint/i
    for (const accountStatus of [OAUTH, ANON]) {
      for (const licenseStatus of [ACTIVE, TRIAL, null]) {
        const copy = build({ accountStatus, licenseStatus })
        expect(JSON.stringify(copy)).not.toMatch(banned)
      }
    }

    const source = readFileSync('src/renderer/src/views/Account.vue', 'utf8')
    const template = /<template>([\s\S]*)<\/template>/.exec(source)?.[1] ?? ''
    expect(template).not.toMatch(/试用|lianxia|恋匣|匿名/i)
    expect(template).not.toContain('试用记录')
    expect(template).toContain('退出后本机已保存的对话和授权状态保持不变，下次登录可继续使用。')
    expect(template).toContain('data-testid="license-hint"')
    expect(template).toContain('accountCard?.licenseHint')
  })
})
