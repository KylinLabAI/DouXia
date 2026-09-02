/**
 * lianxia/index.ts — LianXia BaaS integration module (Phase 1).
 *
 * Exposes the Layer-1 client surface used by IPC handlers: resolved config,
 * device identity, and (from later phases) registration/login/licensing/upgrade.
 * All LianXia-specific code lives under this module per the multi-vendor
 * isolation rule (AGENTS.md) — nothing here touches engines/* or existing ipc
 * handler signatures.
 */
export { resolveConfig, type LianXiaConfig } from './config'
export { getOrCreateDevice, deriveDeviceSn, type DeviceInfo, LIANXIA_SETTING_DEVICE } from './dispath'
export { LianXiaClient, createClient, type UserTokenUpdater } from './client'