#!/usr/bin/env python3
"""Consume the KylinMask SDK binary in DouXia via kyart (consume-kylin-sdk skill).

This replaces the old hand-copy workflow (tools/pull-kylinmask.py), which used
`kyart pull --out` and then copied include/kylinmask.h + prebuilt/kylinmask.lib
into the vendored Node wrapper. That is the *incorrect* consumption method the
skill forbids: the binary must come from KylinArtifacts through the single
`kyart` entry point, be declared in kylinartifacts.json, and be linked (not
copied) into the vendor dir.

This script is the only place the product name is hard-coded. Devs and CI run it;
it never calls `kyart pull --out` / curl / git-clone by hand:

  python scripts/pull-kylinmask.py          # declare + install + link + lock
  python scripts/pull-kylinmask.py --frozen  # CI: strict, lock-pinned

It leaves the resolved SDK linked at `douxia-app/vendor/kylinmask` (A': the store's
`link` recorded in kylinartifacts.json) and prints the installed path. The wrapper
build (binding.gyp) and loader resolve the core relative to that package; no
module-location environment variable is required.

Verification (sha256, fail-closed) is built into kyart — we never re-implement it.
"""
import argparse
import json
import os
import platform as platform_mod
import shutil
import subprocess
import sys
from pathlib import Path

# Mirror the publish job's default KylinArtifacts remote.
KYLINARTIFACTS_REPO = "https://github.com/KylinLabAI/KylinArtifacts.git"
MANIFEST_SCHEMA_VERSION = "1.0.0"

# DouXia consumes kylinmask. The VERSION and the link path are owned by the
# committed kylinartifacts.json (+ lock): this script must never re-declare or
# overwrite them, or a stale pin here silently overrides the repo and breaks the
# build once that release is gone (exactly what happened when this said
# v0.1.0-rc1 after the store reset).
PRODUCT = "kylinmask"
# HISTORICAL ONLY — no longer authoritative and no longer a default.
VERSION = "v0.1.0-rc1"
# Linked package root — must match `link` in kylinartifacts.json. Under A' that is
# the store's VERSION directory (language-agnostic); the TS binding is at /ts.
LINK_DIR = Path("douxia-app") / "vendor" / "kylinmask"


def non_interactive_git_env(env=None, allow_gui_cred=None):
    """Scoped env that suppresses GUI Git credential helpers."""
    base = dict(os.environ if env is None else env)
    base["GIT_TERMINAL_PROMPT"] = "0"
    if allow_gui_cred is None:
        allow_gui_cred = os.environ.get("KYLIN_ALLOW_GUI_CRED") == "1"
    if allow_gui_cred:
        try:
            count = int(base.get("GIT_CONFIG_COUNT", "0") or 0)
        except ValueError:
            count = 0
        kept = []
        for i in range(count):
            key = base.get("GIT_CONFIG_KEY_%d" % i)
            value = base.get("GIT_CONFIG_VALUE_%d" % i, "")
            if key == "credential.helper" and value == "":
                continue
            kept.append((key, value))
        for i in range(count):
            base.pop("GIT_CONFIG_KEY_%d" % i, None)
            base.pop("GIT_CONFIG_VALUE_%d" % i, None)
        for i, (key, value) in enumerate(kept):
            base["GIT_CONFIG_KEY_%d" % i] = key
            base["GIT_CONFIG_VALUE_%d" % i] = value
        base["GIT_CONFIG_COUNT"] = str(len(kept))
        return base
    try:
        n = int(base.get("GIT_CONFIG_COUNT", "0") or 0)
    except ValueError:
        n = 0
    base["GIT_CONFIG_KEY_%d" % n] = "credential.helper"
    base["GIT_CONFIG_VALUE_%d" % n] = ""
    base["GIT_CONFIG_COUNT"] = str(n + 1)
    return base


def log(msg):
    print("[pull-kylinmask] " + str(msg), file=sys.stderr)


def resolve_kyart(explicit_dir):
    """Return the path to scripts/kyart.py or None.

    Resolution order (no package-manager install): --kylinartifacts-dir >
    KYLINARTIFACTS_DIR > $KYLIN_OPC_DIR/KylinArtifacts > auto-provision
    (one-off `git clone --depth 1` of the central repo into <repo>/.cache).
    """
    candidates = []
    if explicit_dir:
        candidates.append(Path(explicit_dir))
    env = os.environ.get("KYLINARTIFACTS_DIR", "").strip()
    if env:
        candidates.append(Path(env))
    opc = os.environ.get("KYLIN_OPC_DIR", "").strip()
    if opc:
        candidates.append(Path(opc) / "KylinArtifacts")
    for base in candidates:
        cli = base / "scripts" / "kyart.py"
        if cli.is_file():
            return cli
    # Auto-provision into <repo>/.cache/kylinartifacts.
    dest = Path.cwd() / ".cache" / "kylinartifacts"
    cli = dest / "scripts" / "kyart.py"
    if cli.is_file():
        return cli
    if not shutil.which("git"):
        return None
    dest.parent.mkdir(parents=True, exist_ok=True)
    log("provisioning KylinArtifacts tooling -> %s" % dest)
    r = subprocess.run(
        ["git", "clone", "--depth", "1", KYLINARTIFACTS_REPO, str(dest)],
        capture_output=True, text=True, check=False, env=non_interactive_git_env())
    if r.returncode != 0:
        log("git clone failed: " + (r.stderr or "").strip())
        return None
    return cli if cli.is_file() else None


def ensure_manifest(repo_root, product, version):
    """Ensure kylinartifacts.json declares the DIRECT dependency.

    Only DIRECT dependencies belong here; `kyart install` resolves the rest of
    the closure from each package's own in-package <product>.json. An existing
    entry (e.g. one that also carries a `link`) has its version updated in place;
    other fields are preserved.
    """
    path = repo_root / "kylinartifacts.json"
    data = {"schema_version": MANIFEST_SCHEMA_VERSION, "dependencies": []}
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            log("WARNING: %s is not valid JSON; leaving it untouched" % path)
            return
        if not isinstance(data.get("dependencies"), list):
            data["dependencies"] = []
        if "schema_version" not in data:
            data["schema_version"] = MANIFEST_SCHEMA_VERSION
    for d in data["dependencies"]:
        if isinstance(d, dict) and d.get("product") == product:
            # The committed manifest is the source of truth (version / link /
            # languages). Leave it COMPLETELY alone — never re-declare it here.
            log("keeping the committed declaration for %s in %s" % (product, path))
            return
    # Not declared yet: add it WITHOUT a version, so kyart resolves the latest
    # published release instead of a stale hardcoded pin.
    data["dependencies"].append({"product": product})
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n",
                    encoding="utf-8")
    log("declared %s@%s in %s" % (product, version, path))


def _dereference_link(link_dir):
    """Replace a Windows junction/symlink with a real copy in the workspace.

    kyart's A' link on Windows is a directory junction. npm resolves the
    `file:vendor/kylinmask/ts` dependency through its realpath, so `npm ci`
    runs the package's `node-gyp rebuild` *inside the store entry*, where
    node-gyp's own dependencies (proc-log, ...) are not installed. A real copy
    makes npm see ordinary workspace paths again (the same shape macOS already
    has). The copy is gitignored build output, so this is safe to recreate.
    """
    p = Path(link_dir)
    if not p.is_dir():
        return
    try:
        os.readlink(p)
    except OSError:
        return  # already a real directory (hardlink copy or prior dereference)
    tmp = p.with_name(p.name + ".deref")
    shutil.rmtree(tmp, ignore_errors=True)
    shutil.copytree(p, tmp)
    if p.is_symlink():
        p.unlink()
    else:
        os.rmdir(p)  # a junction: rmdir drops the link, never its target
    tmp.rename(p)
    for root, _dirs, files in os.walk(p):
        os.chmod(root, 0o755)
        for name in files:
            os.chmod(os.path.join(root, name), 0o644)
    log("dereferenced %s into a real copy (npm scripts must not run in the store)" % p)


def _slot_language(slot):
    if not slot or slot == "any":
        return None
    first = str(slot).split("-", 1)[0]
    return first if first in {"ts", "python", "rust", "go", "dart", "flutter", "kotlin",
                              "java", "swift", "c", "cplusplus", "objc", "objcplusplus",
                              "csharp", "wasm", "arkts", "data"} else None


def _first_file(path, skip_index=False):
    path = Path(path)
    if path.is_file():
        return path
    if not path.is_dir():
        return None
    for child in sorted(path.iterdir(), key=lambda p: p.name):
        if skip_index and child.name == ".kyart-store.json":
            continue
        found = _first_file(child)
        if found is not None:
            return found
    return None


def _slot_present(version_dir, slot):
    version_dir = Path(version_dir)
    lang = _slot_language(slot)
    if lang:
        d = version_dir / lang
        return d.is_dir() and any(d.iterdir())
    if (version_dir / "include").is_dir() or (version_dir / "lib" / slot).is_dir():
        return True
    if not version_dir.is_dir():
        return False
    return any(p.name != ".kyart-store.json" for p in version_dir.iterdir())


def _slot_anchor(version_dir, slot):
    version_dir = Path(version_dir)
    lang = _slot_language(slot)
    if lang:
        return _first_file(version_dir / lang)
    for candidate in (version_dir / "include", version_dir / "lib" / slot, version_dir):
        found = _first_file(candidate, skip_index=True)
        if found is not None:
            return found
    return None


def _vendor_link_proves_entry(link_path, entry_dir, slots):
    link_path, entry_dir = Path(link_path), Path(entry_dir)
    if not os.path.lexists(link_path) or not entry_dir.is_dir():
        return False
    if os.path.islink(link_path):
        return os.path.normcase(os.path.realpath(link_path)) == os.path.normcase(os.path.realpath(entry_dir))
    if not link_path.is_dir():
        return False
    for slot in slots:
        src = _slot_anchor(entry_dir, slot)
        if src is None:
            return False
        dst = link_path / src.relative_to(entry_dir)
        try:
            if not dst.is_file() or not os.path.samestat(os.stat(src), os.stat(dst)):
                return False
        except OSError:
            return False
    return True


def dependency_action(repo_root, force_install=False, skip_install=False):
    if skip_install:
        return "skip", "--skip-install (hard override, no readiness gate)"
    if force_install:
        return "install", "--force-install (restore even when ready)"
    ready, reason = dependency_readiness(repo_root)
    return ("skip" if ready else "install"), reason


def dependency_readiness(repo_root):
    manifest_path = Path(repo_root) / "kylinartifacts.json"
    lock_path = Path(repo_root) / "kylinartifacts.lock"
    if not manifest_path.is_file() or not lock_path.is_file():
        return False, "missing kylinartifacts manifest or lock"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        lock = json.loads(lock_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False, "unreadable kylinartifacts manifest or lock"
    declared = [d for d in manifest.get("dependencies", []) if isinstance(d, dict)]
    locked = {d.get("product"): d for d in lock.get("dependencies", []) if isinstance(d, dict)}
    configured_store = os.environ.get("KYLIN_ARTIFACTS_STORE")
    if configured_store:
        store = Path(os.path.abspath(os.path.expanduser(configured_store)))
    elif os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        store = Path(base, "kylin", "kylinartifacts-store")
    else:
        base = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
        store = Path(base, "kylin", "kylinartifacts-store")
    system = platform_mod.system().lower()
    if system == "darwin":
        arch = "arm64" if platform_mod.machine().lower() in ("arm64", "aarch64") else "x64"
        host = "darwin-" + arch
    elif system == "windows":
        host = "windows-x64"
    else:
        host = "linux-x64"
    for dep in declared:
        product = str(dep.get("product") or "")
        entry = locked.get(product)
        if not product or entry is None:
            return False, "the lock has no entry for %r" % (product or "an unnamed product")
        version = str(entry.get("version") or "")
        pinned = str(dep.get("version") or "")
        if pinned and pinned != version:
            return False, "%s: manifest pins %s but the lock holds %s" % (product, pinned, version)
        proof = (entry.get("platforms") or {}).get(host)
        if not isinstance(proof, dict) or not proof.get("slots"):
            return False, "%s: the lock has no usable proof for %s" % (product, host)
        sha = str(proof.get("sha256") or "").lower()
        if not sha:
            return False, "%s: the locked proof for %s carries no sha256" % (product, host)
        store_entry = str(entry.get("store_entry") or "store/%s/%s" % (product, version))
        parts = [p for p in store_entry.replace("\\", "/").split("/") if p]
        if parts != ["store", product, version]:
            return False, "%s: store_entry %r is not store/<product>/<version>" % (product, store_entry)
        entry_dir = store.joinpath(*parts)
        if not entry_dir.is_dir():
            return False, "%s: store entry missing at %s" % (product, entry_dir)
        try:
            index = json.loads((entry_dir / ".kyart-store.json").read_text(encoding="utf-8")).get("slots", {})
        except (OSError, ValueError, AttributeError):
            index = {}
        missing = sorted(set(proof.get("slots") or []) - set(index))
        if missing:
            return False, "%s: store index lacks locked slot(s) %s" % (product, ", ".join(missing))
        core = index.get(host) or index.get("ts-any")
        if not isinstance(core, dict) or str(core.get("sha256", "")).lower() != sha:
            return False, "%s: store sha256 does not match locked %s" % (product, host)
        missing_bytes = [slot for slot in (proof.get("slots") or []) if not _slot_present(entry_dir, slot)]
        if missing_bytes:
            return False, "%s: store bytes missing for slot(s) %s" % (product, ", ".join(missing_bytes))
        link = str(entry.get("link") or dep.get("link") or "")
        if not link:
            return False, "%s: the lock records no vendor link" % product
        link_path = Path(link) if os.path.isabs(link) else Path(repo_root) / link
        if not os.path.lexists(link_path):
            return False, "%s: vendor link missing at %s" % (product, link_path)
        if not _vendor_link_proves_entry(link_path, entry_dir, list(proof.get("slots") or [])):
            return False, "%s: %s does not resolve to %s" % (product, link_path, entry_dir)
    return True, "ready"


def main():
    ap = argparse.ArgumentParser(description="Consume the KylinMask SDK binary via kyart.")
    ap.add_argument("--product", default=PRODUCT)
    ap.add_argument("--version", default=None,
                    help="declaration hint only; the committed manifest owns it")
    ap.add_argument("--kylinartifacts-dir")
    ap.add_argument("--frozen", action="store_true",
                    help="CI: run `kyart install --frozen` (strict, lock-pinned)")
    ap.add_argument("--force-install", action="store_true",
                    help="restore even when the vendor tree proves the lock")
    ap.add_argument("--skip-install", action="store_true",
                    help="hard no-restore override; use the current vendor tree")
    args = ap.parse_args()

    repo_root = Path.cwd()
    if args.force_install and args.skip_install:
        log("ERROR: --force-install and --skip-install are mutually exclusive")
        return 2
    ensure_manifest(repo_root, args.product, args.version)
    action, reason = dependency_action(repo_root, args.force_install, args.skip_install)
    if action == "skip":
        log("==> kyart install skipped (%s)" % reason)
        return 0
    kyart = resolve_kyart(args.kylinartifacts_dir)
    if kyart is None:
        log("ERROR: KylinArtifacts CLI (kyart) not found. Set --kylinartifacts-dir, "
            "KYLINARTIFACTS_DIR, or KYLIN_OPC_DIR; git is required to auto-provision.")
        return 2

    # `install` reads the committed kylinartifacts.json, pulls + links the pinned
    # package at the `link` recorded in kylinartifacts.json
    # (douxia-app/vendor/kylinmask), and writes the lock. NON-frozen on purpose: a single
    # committed lock records one host platform, so `--frozen` would link THAT
    # platform's binary on every runner. Non-frozen resolves each host's own arch
    # and still verifies sha256 (fail-closed, built into kyart).
    if args.frozen:
        cmd = [sys.executable, str(kyart), "install", "--frozen"]
    else:
        cmd = [sys.executable, str(kyart), "install"]
    # On an agent without symlink privilege (the Windows builder) kyart materializes
    # the link as a real directory, and the next run refuses to replace it. The
    # vendor dir is gitignored build output, so let kyart overwrite it.
    if Path(LINK_DIR).exists() and not Path(LINK_DIR).is_symlink():
        log("link path %s is a real directory (prior copy-mode install); passing --force"
            % LINK_DIR)
        cmd.append("--force")
    log("running: " + " ".join(cmd))
    r = subprocess.run(cmd, check=False, env=non_interactive_git_env())
    if r.returncode != 0:
        log("ERROR: kyart failed (exit %d)" % r.returncode)
        return r.returncode

    _dereference_link(Path(LINK_DIR))

    # No module-location env contract is propagated: binding.gyp resolves the
    # core from the assembled version root (../lib/<slug>) relative to the TS
    # package. See docs/engineering/module-contract.md.
    link = Path(LINK_DIR)
    log("binary ready at %s (TS binding at %s/ts)" % (link, link))
    return 0


if __name__ == "__main__":
    sys.exit(main())
