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
`link` recorded in kylinartifacts.json) and prints the KYLINMASK_DIR env contract
the wrapper build (binding.gyp) and loader read.

Verification (sha256, fail-closed) is built into kyart — we never re-implement it.
"""
import argparse
import json
import os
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
        capture_output=True, text=True, check=False)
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


def env_var_for(product):
    """KYLINMASK_DIR-style contract name from a product slug."""
    return (product.replace("-", "").upper() + "_DIR")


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


def main():
    ap = argparse.ArgumentParser(description="Consume the KylinMask SDK binary via kyart.")
    ap.add_argument("--product", default=PRODUCT)
    ap.add_argument("--version", default=None,
                    help="declaration hint only; the committed manifest owns it")
    ap.add_argument("--kylinartifacts-dir")
    ap.add_argument("--frozen", action="store_true",
                    help="CI: run `kyart install --frozen` (strict, lock-pinned)")
    args = ap.parse_args()

    repo_root = Path.cwd()
    kyart = resolve_kyart(args.kylinartifacts_dir)
    if kyart is None:
        log("ERROR: KylinArtifacts CLI (kyart) not found. Set --kylinartifacts-dir, "
            "KYLINARTIFACTS_DIR, or KYLIN_OPC_DIR; git is required to auto-provision.")
        return 2

    ensure_manifest(repo_root, args.product, args.version)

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
    r = subprocess.run(cmd, check=False)
    if r.returncode != 0:
        log("ERROR: kyart failed (exit %d)" % r.returncode)
        return r.returncode

    _dereference_link(Path(LINK_DIR))

    # The KYLINMASK_DIR env contract is RETIRED: binding.gyp resolves the core
    # from the assembled version root (../lib/<slug>) and KYLINMASK_LIB_DIR is the
    # explicit override, so propagating a path into the environment is obsolete.
    link = Path(LINK_DIR)
    log("binary ready at %s (TS binding at %s/ts)" % (link, link))
    return 0


if __name__ == "__main__":
    sys.exit(main())
