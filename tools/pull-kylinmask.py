#!/usr/bin/env python3
"""Pull the KylinMask core pieces from KylinArtifacts into the vendored
Node wrapper (douxia-app/vendor/kylinmask/).

Replaces the hand-copied vendored core (kylinartifacts-adoption-plan.md
§P4): the pulled tarball provides the header and the static library the
NAPI addon builds against —

  include/kylinmask.h  -> douxia-app/vendor/kylinmask/include/
  lib/kylinmask.lib    -> douxia-app/vendor/kylinmask/prebuilt/

The addon statically links the kylinmask staticlib, so the cdylib
(kylinmask.dll) shipped in the same artifact is not staged. The wrapper
source (native/, binding.gyp, index.ts) and the logger-v1 profile JSON
remain in-repo: they are DouXia's own adaptations, not core artifacts.

After pulling, rebuild the addon and re-run its smoke test:

  cd douxia-app/vendor/kylinmask && npm run build && npm test

The version is pinned here (PINNED_VERSION) so builds are reproducible;
upgrade by bumping the constant, re-running this script, and committing
the refreshed header/lib. The tarball is sha256-verified against the
Gitee manifest by the kyart.py tooling.

Usage (from repo root):
  python tools/pull-kylinmask.py [--version 1.2.0]

Env:
  KYLIN_OPC_DIR   workspace anchor pointing at the KylinLab.OPC checkout
"""

from __future__ import annotations

import argparse
import os
import platform as _platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
VENDOR = REPO_ROOT / "douxia-app" / "vendor" / "kylinmask"

# Pinned kylinmask artifact version (see kylinartifacts-adoption-plan.md
# §P4; bump together with the wrapper's package.json version note).
PINNED_VERSION = "1.2.0"


def resolve_kyart(cli_dir):
    if cli_dir:
        return Path(cli_dir) / "scripts" / "kyart.py"
    opc = os.environ.get("KYLIN_OPC_DIR")
    if opc:
        candidate = Path(opc).expanduser() / "KylinArtifacts" / "scripts" / "kyart.py"
        if candidate.is_file():
            return candidate
    sys.exit("error: cannot locate KylinArtifacts tooling — set KYLIN_OPC_DIR "
             "or pass --kylinartifacts-dir")


def host_platform() -> str:
    machine = _platform.machine().lower()
    arch = "arm64" if machine in ("arm64", "aarch64") else "amd64"
    if sys.platform.startswith("win"):
        return f"windows-{arch}"
    if sys.platform == "darwin":
        return f"darwin-{arch}"
    return f"linux-{arch}"


def stage(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dest)
    print(f"==> staged {dest.relative_to(REPO_ROOT)}")


def main():
    parser = argparse.ArgumentParser(
        description="Pull KylinMask core pieces into the vendored Node wrapper.")
    parser.add_argument("--version", default=PINNED_VERSION,
                        help=f"artifact version (default: {PINNED_VERSION})")
    parser.add_argument("--platform", default=None, metavar="OS-ARCH",
                        help="KylinArtifacts platform (e.g. windows-amd64); "
                             "default: current host")
    parser.add_argument("--kylinartifacts-dir", default=None,
                        help="explicit path to the KylinArtifacts checkout")
    args = parser.parse_args()

    kyart = resolve_kyart(args.kylinartifacts_dir)
    plat = args.platform or host_platform()

    out = Path(tempfile.mkdtemp(prefix="douxia-kylinmask-"))
    cmd = [sys.executable, str(kyart), "pull", "--product", "kylinmask",
           "--platform", plat, "--version", args.version, "--out", str(out)]
    print(f"==> {' '.join(cmd)}")
    if subprocess.run(cmd).returncode != 0:
        sys.exit(f"error: pull failed for kylinmask {args.version} ({plat})")
    tarballs = sorted(out.glob("*.tar.gz"))
    if len(tarballs) != 1:
        sys.exit(f"error: expected exactly one tarball, got {tarballs}")

    extract = out / "x"
    extract.mkdir()
    with tarfile.open(tarballs[0]) as tf:
        tf.extractall(extract, filter="data")

    # Sanity: the pieces the NAPI addon build needs.
    header = extract / "include" / "kylinmask.h"
    staticlib = extract / "lib" / "kylinmask.lib"
    for p in (header, staticlib):
        if not p.exists():
            sys.exit(f"error: pulled artifact missing {p.relative_to(extract)}")

    stage(header, VENDOR / "include" / "kylinmask.h")
    stage(staticlib, VENDOR / "prebuilt" / "kylinmask.lib")

    print(f"==> vendored kylinmask core {args.version} ({plat}) into "
          f"{VENDOR.relative_to(REPO_ROOT)}")
    print("==> next: cd douxia-app/vendor/kylinmask && npm run build && npm test")


if __name__ == "__main__":
    main()
