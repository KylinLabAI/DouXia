/**
 * lianxia/update-lifecycle.ts — main-process state for the in-app update
 * lifecycle (plan Phase E; the FaXia counterpart keeps `lastUpdate` /
 * `pendingUpdatePath` as module state in `src/main/index.ts`, DouXia keeps
 * its handlers in `ipc.ts`, so the shared state lives here).
 *
 *  - `lastUpdate` is the newest check result of this run; the install handler
 *    refuses to act without one, so the renderer can never pass a package
 *    path or version of its own choosing.
 *  - `pendingUpdatePath` is where the verified package landed; set only by
 *    the download handler after the SDK's checksum-gated download succeeded.
 *  - `downloading` is a single-flight guard: two concurrent downloads of the
 *    same package (About card + banner) would interleave writes to one file.
 */
import type { NormalizedUpgradeResult } from '@lianxia/sdk'

let lastUpdate: NormalizedUpgradeResult | null = null
let pendingUpdatePath: string | null = null
let downloading = false

/** The newest check result of this run, or `null` before the first check. */
export function getLastUpdate(): NormalizedUpgradeResult | null {
  return lastUpdate
}

/** Record a fresh check result (or clear it on a failed/empty check). */
export function recordUpdate(update: NormalizedUpgradeResult | null): void {
  lastUpdate = update
}

/** Where the verified package landed, or `null` while nothing is downloaded. */
export function getPendingUpdatePath(): string | null {
  return pendingUpdatePath
}

/** Record the verified package path after a successful download. */
export function recordPendingUpdatePath(path: string | null): void {
  pendingUpdatePath = path
}

/** True while a package download is in flight (single-flight guard). */
export function isUpdateDownloading(): boolean {
  return downloading
}

export function setUpdateDownloading(value: boolean): void {
  downloading = value
}
