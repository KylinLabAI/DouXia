/**
 * Minimal version-string comparison for the RENDERER (semver-lite).
 *
 * The SDK's `compareVersions` calls into the native core (koffi) and cannot
 * be imported in the renderer bundle, so the renderer guards (UpdateNotice /
 * About) use this pure comparator instead. It covers the only shape the
 * updater produces (`v?MAJOR[.MINOR[.PATCH]][-pre]`), is intentionally
 * one-way (`>0` means "newer") and is pinned by tests — the main process
 * remains the authoritative guard (SDK `compareVersions` in upgrade.ts).
 */
export function compareVersionStrings(a: string, b: string): number {
  const parse = (v: string): [number, number, number, string] => {
    const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([\s\S]+))?$/.exec(v.trim())
    if (!m) return [0, 0, 0, v]
    return [Number(m[1]), Number(m[2] ?? '0'), Number(m[3] ?? '0'), m[4] ?? '']
  }
  const [aMaj, aMin, aPat, aPre] = parse(a)
  const [bMaj, bMin, bPat, bPre] = parse(b)
  if (aMaj !== bMaj) return Math.sign(aMaj - bMaj)
  if (aMin !== bMin) return Math.sign(aMin - bMin)
  if (aPat !== bPat) return Math.sign(aPat - bPat)
  // A pre-release sorts BEFORE its release (1.2.3-rc.1 < 1.2.3).
  if (aPre && !bPre) return -1
  if (!aPre && bPre) return 1
  return aPre === bPre ? 0 : aPre < bPre ? -1 : 1
}
