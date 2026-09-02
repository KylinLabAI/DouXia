/**
 * lianxia/dispath.ts — stable device identity for LianXia anonymous flows (Phase 1).
 *
 * LianXia anonymous flows (registerAnonymous / anonymousTrialCheck / upgrade)
 * are bound to a device. DouXia mints a stable identity once on first run and
 * persists it in settings so upgrades keep the same device_id — this is what
 * anchors a user's trial entitlement across restarts (it is NOT unique per
 * install; uninstall loses it, which is acceptable for a desktop client).
 *
 * `device_sn` is a stable hash of the host identity, `device_id` is a random UUID.
 * Both are derived through injected accessors to keep this module testable
 * outside Electron and node's `os`/`crypto` are accessed at the call site.
 */
import { createHash, randomUUID } from 'crypto'
import { info } from '../../shared/logger'

/** Persisted device identity blob (JSON) under this settings key. */
export const LIANXIA_SETTING_DEVICE = 'lianxia_device'

/** Stable per-host device identity sent to LianXia. */
export interface DeviceInfo {
  device_id: string
  device_sn: string
  os_type: string
}

/** Minimal settings accessor (bound to the app DB in main, a stub in tests). */
export interface SettingsLike {
  get(key: string): string | null
  set(key: string, value: string): void
}

/** Derive a stable, non-identifying device serial from a host identity string. */
export function deriveDeviceSn(hostname: string): string {
  return createHash('sha256').update(hostname || 'unknown').digest('hex').slice(0, 16)
}

/**
 * Return the persisted device identity, or mint and persist one on first call.
 * Injection keeps this pure and unit-testable (no Electron / live os dependency).
 * @param settings settings accessor for read/write
 * @param osType node `os.platform()`-style OS token (e.g. 'darwin' | 'win32' | 'linux')
 * @param hostname stable host name to hash into device_sn
 */
export function getOrCreateDevice(settings: SettingsLike, osType: string, hostname: string): DeviceInfo {
  const existing = settings.get(LIANXIA_SETTING_DEVICE)
  if (existing) {
    try {
      const parsed = JSON.parse(existing) as DeviceInfo
      // Guard against a malformed/partial stored blob rather than trusting it blindly.
      if (parsed && typeof parsed.device_id === 'string' && parsed.device_id && parsed.device_sn) {
        return parsed
      }
    } catch {
      // fall through to re-create below
    }
  }

  const device: DeviceInfo = {
    device_id: randomUUID(),
    device_sn: deriveDeviceSn(hostname),
    os_type: osType,
  }
  settings.set(LIANXIA_SETTING_DEVICE, JSON.stringify(device))
  info('lianxia', '[lianxia] device identity minted', {
    device_id: device.device_id,
    device_sn: device.device_sn,
    os_type: device.os_type,
  })
  return device
}