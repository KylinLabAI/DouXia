#!/usr/bin/env python3
"""Consume the LianXia SDK (@lianxia/sdk) for DouXia through the KylinArtifacts store.

The SDK is consumed as a **store link**, not a copied tarball: `kyart install`
pulls the `lianxia` artifact (platform `ts-any`, the TypeScript npm binding) into
the machine-local, content-addressed store and symlinks
`douxia-app/vendor/lianxia` to it. The npm package root is
`douxia-app/vendor/lianxia/ts`.
npm installs the app-owned copy prepared by scripts/pull-lianxia.mjs
(`file:vendor/lianxia-app`), never the shared store link; `postinstall`
replaces it with the store-derived real package — see
scripts/materialize-lianxia.mjs.
Verification (sha256, fail-closed) is built into kyart — this script only invokes
it, never re-implements it.

Default = latest published: with no `--version` it restores what
`kylinartifacts.json` declares (an unpinned declaration => the latest published
version). Pass `--version vX.Y.Z` to pin (declares + installs via `kyart add`).

Dev loop (same-host co-development): `--dev` links `vendor/lianxia` to the
locally-staged dev SDK (resolved from the host dev registry) instead of
installing from the remote — no commit, no CI, no remote publish.

Usage:
  python3 scripts/pull-lianxia.py [--version v0.1.0] [--kylinartifacts-dir DIR] [--dev]

Env:
  KYLIN_OPC_DIR       workspace anchor pointing at the KylinLab.OPC checkout
  KYLINARTIFACTS_DIR  explicit path to the KylinArtifacts checkout
  KYLINARTIFACTS_FROZEN=1  restore strictly from the lock + machine store
  KYLINARTIFACTS_SKIP_PULL=1  do not touch the SDK link at all (offline builds)
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

PRODUCT = "lianxia"
# The TypeScript npm binding publishes at platform `ts-any` (language token in the
# platform slot), so the store key is unambiguous among the SDK's other bindings.
PLATFORM = "ts-any"
REPO_ROOT = Path(__file__).resolve().parent.parent
APP_DIR = REPO_ROOT / "douxia-app"
LINK_DIR = APP_DIR / "vendor" / "lianxia"
KYLINARTIFACTS_REPO = "https://github.com/KylinLabAI/KylinArtifacts.git"
# Hard ceilings: a flaky/rate-limited remote must fail the install rather than
# hang it forever (the remote index query has been observed to stall ~25 min).
KYART_TIMEOUT = 900
MATERIALIZE_TIMEOUT = 120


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
    print("[pull-lianxia] " + str(msg), file=sys.stderr)


def _load_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def resolve_kyart(cli_dir):
    """Return the path to scripts/kyart.py, auto-provisioning when needed.

    Resolution order (no package-manager install): --kylinartifacts-dir >
    KYLINARTIFACTS_DIR > $KYLIN_OPC_DIR/KylinArtifacts > a one-off
    `git clone --depth 1` into <repo>/.cache/kylinartifacts. The fallback keeps
    `npm ci` working on a clean runner that has no KylinArtifacts checkout.
    """
    candidates = []
    if cli_dir:
        candidates.append(Path(cli_dir))
    env = os.environ.get("KYLINARTIFACTS_DIR", "").strip()
    if env:
        candidates.append(Path(env))
    opc = os.environ.get("KYLIN_OPC_DIR", "").strip()
    if opc:
        candidates.append(Path(opc).expanduser() / "KylinArtifacts")
    for base in candidates:
        cli = base / "scripts" / "kyart.py"
        if cli.is_file():
            return cli
    dest = Path(tempfile.gettempdir()) / "kylinartifacts-autoprov" / hashlib.sha1(
        str(REPO_ROOT).encode("utf-8")).hexdigest()[:12]
    cli = dest / "scripts" / "kyart.py"
    if cli.is_file():
        return cli
    if not shutil.which("git"):
        sys.exit("error: cannot locate KylinArtifacts tooling (scripts/kyart.py) "
                 "and `git` is unavailable to auto-provision it. Set "
                 "KYLIN_OPC_DIR, KYLINARTIFACTS_DIR, or --kylinartifacts-dir.")
    if dest.exists():
        shutil.rmtree(dest, ignore_errors=True)
    dest.parent.mkdir(parents=True, exist_ok=True)
    log("provisioning KylinArtifacts tooling -> %s" % dest)
    try:
        result = subprocess.run(
            ["git", "clone", "--depth", "1", KYLINARTIFACTS_REPO, str(dest)],
            capture_output=True, text=True, check=False, timeout=KYART_TIMEOUT,
            env=non_interactive_git_env())
    except subprocess.TimeoutExpired:
        sys.exit("error: auto-provision git clone timed out after %ds — check "
                 "network access to %s, or set KYLIN_OPC_DIR / KYLINARTIFACTS_DIR."
                 % (KYART_TIMEOUT, KYLINARTIFACTS_REPO))
    if result.returncode != 0:
        sys.exit("error: auto-provision git clone failed: "
                 + (result.stderr or "").strip())
    if not cli.is_file():
        sys.exit("error: auto-provisioned KylinArtifacts tooling missing kyart.py")
    return cli


def _run_kyart(cmd):
    """Run a kyart command from the repo root; fail cleanly instead of hanging."""
    try:
        return subprocess.run(cmd, check=False, cwd=str(REPO_ROOT),
                              timeout=KYART_TIMEOUT, env=non_interactive_git_env())
    except subprocess.TimeoutExpired:
        sys.exit("error: `%s` timed out after %ds — check network/credentials to "
                 "the KylinArtifacts remote (or set KYLINARTIFACTS_FROZEN=1 to "
                 "restore from the lock only)."
                 % (" ".join(str(c) for c in cmd[:3]), KYART_TIMEOUT))


def _materialize_sdk():
    """Copy the linked SDK into node_modules (cf. scripts/materialize-lianxia.mjs).

    The dev loop must end in the same shape as a normal install: a *symlink* into
    the store would make Node resolve the SDK's own `koffi` dependency along the
    store realpath (never the app's node_modules), so dev-mode imports would fail
    with `Cannot find module 'koffi'`. The postinstall script owns that logic.
    """
    script = REPO_ROOT / "scripts" / "materialize-lianxia.mjs"
    try:
        result = subprocess.run(["node", str(script)], check=False,
                                cwd=str(REPO_ROOT), timeout=MATERIALIZE_TIMEOUT)
    except subprocess.TimeoutExpired:
        log("WARNING: node_modules materialization timed out")
        return False
    if result.returncode != 0:
        log("WARNING: node_modules materialization failed (rc=%d)"
            % result.returncode)
        return False
    return True


def _dev_override_active(kyart):
    """True when a dev override for PRODUCT is currently registered.

    Checks both the host registry and the per-repo `.kylinartifacts.dev.json`
    fallback (C-4).
    """
    dev_file = REPO_ROOT / ".kylinartifacts.dev.json"
    if dev_file.is_file():
        try:
            data = json.loads(dev_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = None
        if isinstance(data, dict) and data.get("product") == PRODUCT:
            return True
    try:
        r = subprocess.run([sys.executable, str(kyart), "dev", "list"],
                           capture_output=True, text=True, cwd=str(REPO_ROOT),
                           timeout=KYART_TIMEOUT, env=non_interactive_git_env())
    except (OSError, subprocess.TimeoutExpired):
        return False
    out = (r.stdout or "") + "\n" + (r.stderr or "")
    return any(line.startswith(PRODUCT + " ") for line in out.splitlines())


def _ci_fast_link(kyart):
    """CI fast path: link the declared version straight from the machine store.

    When CI is detected and the declared lianxia version is already materialized
    in the machine store, symlink vendor/lianxia directly and skip kyart
    entirely. The store slot was sha256-verified when kyart materialized it; the
    alternative path (frozen install) re-queries the remote index and downloads
    assets through `gh`, which stalls indefinitely on a rate-limited or
    access-restricted GitHub route (observed 25-minute hangs on the mac agent,
    and 404s for identities the private repo is not visible to). A CI build
    needs a verified link, not kyart's dev-loop bookkeeping. Returns True when
    the link was created.
    """
    if not os.environ.get("CI", "").strip():
        return False
    try:
        sys.path.insert(0, str(Path(kyart).parent))
        import dedup  # the kyart checkout's own module — reuse its store model
        manifest = dedup.load_manifest(REPO_ROOT)
        version = None
        for dep in manifest.get("dependencies", []):
            if dep.get("product") == PRODUCT:
                version = dep.get("version")
                break
        if not version:
            log("CI fast path: %s not declared in the manifest" % PRODUCT)
            return False
        entry = Path(dedup.entry_dir(dedup.store_root(), PRODUCT, version))
        # The ts binding materializes under <entry>/ts — npm consumes
        # douxia-app/vendor/lianxia/ts.
        if not (entry / "ts" / "package.json").is_file():
            log("CI fast path: store slot missing ts package (%s) — falling back to kyart" % entry)
            return False
        # Fail-closed integrity check: the store records the sha256 of the artifact
        # it materialized; it must match the sha256 the committed lock pins. A
        # mismatch means the machine store holds different bytes than CI expects —
        # do not link it, fall back to kyart (which re-verifies from the remote).
        lock = _load_json(REPO_ROOT / "kylinartifacts.lock")
        expected = (lock or {}).get("dependencies") or []
        expected_sha = None
        for dep in expected:
            if dep.get("product") == PRODUCT:
                expected_sha = (dep.get("platforms") or {}).get(PLATFORM, {}).get("sha256")
                break
        record = _load_json(entry / ".kyart-store.json")
        actual_sha = (((record or {}).get("slots") or {}).get(PLATFORM) or {}).get("sha256")
        if not expected_sha or not actual_sha or expected_sha != actual_sha:
            log("CI fast path: sha256 mismatch/unknown for %s@%s "
                "(lock=%s store=%s) — falling back to kyart"
                % (PRODUCT, version, expected_sha, actual_sha))
            return False
        LINK_DIR.parent.mkdir(parents=True, exist_ok=True)
        if LINK_DIR.is_symlink() or LINK_DIR.is_file():
            LINK_DIR.unlink()
        elif LINK_DIR.exists():
            shutil.rmtree(LINK_DIR)
        if os.name == "nt":
            # Windows symlinks need privileges; a junction is what kyart itself uses.
            result = subprocess.run(["cmd", "/c", "mklink", "/J", str(LINK_DIR), str(entry)],
                                    capture_output=True, text=True, check=False)
            if result.returncode != 0:
                log("CI fast path: mklink failed: %s" % (result.stderr or "").strip())
                return False
        else:
            os.symlink(entry, LINK_DIR)
    except Exception as exc:  # any store/tooling drift must not break the CI pull
        log("CI fast path failed (%s) — falling back to kyart" % exc)
        return False
    log("CI fast path: %s -> %s (pre-verified store slot, no remote query)" % (LINK_DIR, entry))
    return True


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
    product = PRODUCT
    dep = next((d for d in declared if d.get("product") == product), None)
    entry = locked.get(product)
    if dep is None or entry is None:
        return False, "the manifest/lock has no entry for %s" % product
    version = str(entry.get("version") or "")
    pinned = str(dep.get("version") or "")
    if pinned and pinned != version:
        return False, "%s: manifest pins %s but the lock holds %s" % (product, pinned, version)
    proof_map = entry.get("platforms") or {}
    proof = proof_map.get(PLATFORM) or proof_map.get("ts-any")
    if not isinstance(proof, dict) or not proof.get("slots"):
        return False, "%s: the lock has no usable proof for %s" % (product, PLATFORM)
    sha = str(proof.get("sha256") or "").lower()
    if not sha:
        return False, "%s: the locked proof carries no sha256" % product
    configured_store = os.environ.get("KYLIN_ARTIFACTS_STORE")
    if configured_store:
        store = Path(os.path.abspath(os.path.expanduser(configured_store)))
    elif os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        store = Path(base, "kylin", "kylinartifacts-store")
    else:
        base = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
        store = Path(base, "kylin", "kylinartifacts-store")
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
    core = index.get(PLATFORM) or index.get("ts-any")
    if not isinstance(core, dict) or str(core.get("sha256", "")).lower() != sha:
        return False, "%s: store sha256 does not match locked %s" % (product, PLATFORM)
    slots = list(proof.get("slots") or [])
    missing_bytes = [slot for slot in slots if not _slot_present(entry_dir, slot)]
    if missing_bytes:
        return False, "%s: store bytes missing for slot(s) %s" % (product, ", ".join(missing_bytes))
    ts_package = entry_dir / "ts" / "package.json"
    if not ts_package.is_file():
        return False, "%s: published ts/package.json missing at %s" % (product, ts_package)
    link = str(entry.get("link") or dep.get("link") or "")
    if not link:
        return False, "%s: the lock records no vendor link" % product
    link_path = Path(link) if os.path.isabs(link) else Path(repo_root) / link
    if not os.path.lexists(link_path):
        return False, "%s: vendor link missing at %s" % (product, link_path)
    if not _vendor_link_proves_entry(link_path, entry_dir, slots):
        return False, "%s: %s does not resolve to %s" % (product, link_path, entry_dir)
    return True, "ready"


def main():
    parser = argparse.ArgumentParser(
        description="Consume @lianxia/sdk via the KylinArtifacts store.")
    parser.add_argument("--version", default=None, help="pin a specific SDK version")
    parser.add_argument("--kylinartifacts-dir", default=None,
                        help="explicit path to the KylinArtifacts checkout")
    parser.add_argument("--dev", action="store_true",
                        help="same-host co-dev loop: link to the locally-staged dev "
                             "lianxia (host dev registry; no remote install)")
    parser.add_argument("--force-install", action="store_true",
                        help="restore even when the vendor link proves the lock")
    parser.add_argument("--skip-install", action="store_true",
                        help="hard no-restore override; use the current vendor link")
    args = parser.parse_args()

    if args.force_install and args.skip_install:
        sys.exit("error: --force-install and --skip-install are mutually exclusive")

    # Escape hatch for builds that must not touch the network at all. Explicit
    # `--dev` / `--version` are user intent and always win.
    if (not args.dev and not args.version
            and os.environ.get("KYLINARTIFACTS_SKIP_PULL", "").strip()):
        log("KYLINARTIFACTS_SKIP_PULL set — leaving the SDK link untouched")
        return

    if not args.dev and not args.version:
        action, reason = dependency_action(REPO_ROOT, args.force_install, args.skip_install)
        if action == "skip":
            log("==> kyart install skipped (%s)" % reason)
            return
    kyart = resolve_kyart(args.kylinartifacts_dir)

    # CI fast path: a pre-verified store slot needs no kyart run at all. Explicit
    # `--dev` / `--version` must bypass it — they are user intent, not a cached
    # release restore.
    if not args.dev and not args.version and _ci_fast_link(kyart):
        return

    # Same-host co-dev loop. Instead of
    # installing the released artifact from the remote, link vendor/lianxia to the
    # locally-staged dev bytes the producer warmed into the shared machine store.
    # `kyart link` resolves version/platform from the host dev registry when they
    # are not passed explicitly. Strictly local: no commit, no remote. The
    # committed manifest is left untouched.
    if args.dev:
        cmd = [sys.executable, str(kyart), "link", "--product", PRODUCT,
               "--into", str(LINK_DIR), "--force"]
        log("dev mode: linking to locally-staged dev lianxia (no remote install): "
            + " ".join(str(c) for c in cmd))
        result = _run_kyart(cmd)
        if result.returncode != 0:
            sys.exit("error: kyart link failed (rc=%d); ensure the producer ran "
                     "`kyart dev register %s --version 0.1.0-dev --platform %s` and "
                     "`kyart stage`, so the dev bytes are in the shared local store."
                     % (result.returncode, PRODUCT, PLATFORM))
        # Make the app resolve the dev SDK now, without running npm (which would
        # re-run the preinstall pull and rewrite package-lock.json if the dev
        # version leaked in).
        if _materialize_sdk():
            log("dev link ready at %s (node_modules/@lianxia/sdk materialized)" % LINK_DIR)
        else:
            log("WARNING: dev link ready at %s but node_modules was NOT materialized"
                % LINK_DIR)
        return

    # Store install: `kyart add` declares + installs (pinning with --version);
    # `kyart install` restores the closure already declared in kylinartifacts.json.
    # preinstall runs this on every `npm install`; warn when it would tear down an
    # active dev loop (kyart install relinks the released version — design §4.3).
    if _dev_override_active(kyart):
        log("WARNING: a dev override for %s is active — `kyart install` will relink "
            "the released version and exit the dev loop." % PRODUCT)
    if args.version:
        # --platform is mandatory: `kyart add` defaults it to "auto", which would
        # write "auto" into the COMMITTED kylinartifacts.json and then resolve to
        # the host arch (e.g. darwin-arm64) — a platform the npm binding is not
        # published at, so `kyart install` would fail on every machine after that.
        cmd = [sys.executable, str(kyart), "add", PRODUCT,
               "--version", args.version, "--platform", PLATFORM]
    else:
        cmd = [sys.executable, str(kyart), "install"]
        # Offline CI: KYLINARTIFACTS_FROZEN=1 restores strictly from the committed
        # kylinartifacts.lock + the machine store — no remote index query. `npm ci`
        # runs this script as preinstall with NO argv, so the frozen switch has to
        # be env-driven to cover both the explicit pre-pull and the preinstall path
        # (the remote index query hangs indefinitely when github.com is flaky).
        if os.environ.get("KYLINARTIFACTS_FROZEN", "").strip():
            cmd.append("--frozen")
    log("running: " + " ".join(str(c) for c in cmd))
    # kyart resolves the manifest from its cwd — npm runs `preinstall` with
    # cwd=douxia-app, while kylinartifacts.json lives at the repo root.
    result = _run_kyart(cmd)
    if result.returncode != 0:
        sys.exit("error: kyart failed (rc=%d) for %s@%s while restoring from "
                 "kylinartifacts.json — check network/credentials to the "
                 "KylinArtifacts remote, or pass --version vX.Y.Z to pin a "
                 "published version." % (result.returncode, PRODUCT, PLATFORM))
    log("store link ready at %s" % LINK_DIR)


if __name__ == "__main__":
    main()
