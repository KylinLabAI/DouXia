#!/usr/bin/env python3
"""Local build script for DouXia — mirrors release.yml.

This is a dev tool only (committed to the repo); its build outputs go to
out/ which is gitignored. Its build commands mirror .github/workflows/release.yml;
the target matrix is a SUPERSET of the CI matrix (adds the mobile targets iOS/android/
ohos as a capability superset — they are skipped on local builds without the mobile
toolchain), so a locally built host installer equals what CI ships.

Requirements:
    - Python 3.8+ (stdlib only, no pip installs)
    - Node.js 24 on PATH (TOOLCHAIN_BIN below); when missing, build.py
      auto-installs it via the OS package manager if AUTO_INSTALL_TOOLCHAIN
      is True (best-effort — falls back to a hint).

This script is generated together with tools/README.md (the user-facing usage
doc: platform matrix, CLI flags, CI-parity contract) — never ship the script
without its README. Keep their documented flags/matrix in sync.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

# ── CONFIG ──────────────────────────────────────────────────────────────────
APP_NAME = "douxia"                  # artifact prefix: douxia-<os>-<arch>
APP_NAME_TITLE = "DouXia"            # display name
TOOLCHAIN = "node-electron"          # "go" | "node-electron" | "rust-tauri" | "flutter" | "java" | "python" | "other"
TOOLCHAIN_BIN = "node"               # executable on PATH that proves the toolchain is installed,
                                      # e.g. "go" / "npm" / "cargo" / "flutter" / "java" / "python3"
AUTO_INSTALL_TOOLCHAIN = True        # True: best-effort install of TOOLCHAIN_BIN via the OS package
                                      # manager when missing; False: only print the install hint.
CROSS_COMPILABLE = False             # Electron/Tauri/Flutter: False (host-OS targets only).
NODE_VERSION = "24"                  # from release.yml setup-node
APP_DIR = "douxia-app"               # where package.json lives (monorepo layout)
VERSION_SOURCE = "--version > DOUXIA_VERSION > git describe > package.json"
GO_VERSION = ""                      # only meaningful when TOOLCHAIN == "go"
VERSION_LDFLAG = ""                  # Electron: no ldflag version inject (uses package.json)
MAIN_PACKAGE = "."                   # unused for Electron

# ── Toolchain install tables (shared infra) ─────────────────────────────────
TOOLCHAIN_SOURCES = {
    "go":            "https://go.dev/dl/",
    "node-electron": "https://nodejs.org/",
    "rust-tauri":    "https://rustup.rs/",
    "flutter":       "https://docs.flutter.dev/get-started/install",
    "java":          "https://adoptium.net/",
    "python":        "https://www.python.org/downloads/",
}

TOOLCHAIN_PACKAGES = {
    "go":            {"brew": "go", "apt-get": "golang-go", "dnf": "golang", "apk": "go", "winget": "GoLang.Go", "choco": "golang"},
    "node-electron": {"brew": "node", "apt-get": "nodejs", "dnf": "nodejs", "apk": "nodejs", "winget": "OpenJS.NodeJS.LTS", "choco": "nodejs-lts"},
    "rust-tauri":    {"brew": "rustup", "apt-get": "rustup", "dnf": "rustup", "apk": "rust", "winget": "Rustlang.Rustup", "choco": "rustup"},
    "flutter":       {},
    "java":          {"brew": "openjdk", "apt-get": "openjdk-17-jdk", "dnf": "java-17-openjdk", "apk": "openjdk17", "winget": "EclipseAdoptium.Temurin.17.JDK", "choco": "temurin17"},
    "python":        {"brew": "python", "apt-get": "python3", "dnf": "python3", "apk": "python3", "winget": "Python.Python.3.12", "choco": "python"},
}

_MANAGER_INSTALL = {
    "brew":    ["brew", "install", "{pkg}"],
    "apt-get": ["sudo", "apt-get", "install", "-y", "{pkg}"],
    "dnf":     ["sudo", "dnf", "install", "-y", "{pkg}"],
    "apk":     ["sudo", "apk", "add", "{pkg}"],
    "winget":  ["winget", "install", "{pkg}", "--accept-source-agreements", "--accept-package-agreements", "--silent"],
    "choco":   ["choco", "install", "{pkg}", "-y"],
}
_PACKAGE_MANAGER_PRIORITY = ["brew", "apt-get", "dnf", "apk", "winget", "choco"]


def toolchain_install_cmd() -> list[str] | None:
    """Best-effort install command for TOOLCHAIN on this host, or None."""
    if TOOLCHAIN == "other":
        return None
    pkgs = TOOLCHAIN_PACKAGES.get(TOOLCHAIN)
    if not pkgs:
        return None
    for mgr in _PACKAGE_MANAGER_PRIORITY:
        if shutil.which(mgr) and mgr in pkgs:
            return [part.format(pkg=pkgs[mgr]) for part in _MANAGER_INSTALL[mgr]]
    return None


# ── Target matrix (SUPERSET of release.yml) ─────────────────────────────────
# Host desktop rows build locally (DouXia ships Windows x64 + macOS x64/arm64).
# Mobile rows (iOS/android/ohos) are a capability superset: target_prereqs skips
# them on a local host without the mobile toolchain (produced by CI when configured).
TARGETS = [
    {"name": "windows-x64",   "os": "windows", "arch": "x64",   "electron": "--win"},
    {"name": "darwin-x64",    "os": "darwin",  "arch": "x64",   "electron": "--mac --x64"},
    {"name": "darwin-arm64",  "os": "darwin",  "arch": "arm64", "electron": "--mac --arm64"},
    {"name": "ios-arm64",     "os": "darwin",  "arch": "arm64", "electron": "--mac --arm64", "mobile": True},  # iOS (shares darwin host)
    {"name": "android-arm64", "os": "android", "arch": "arm64", "electron": "--linux --arm64", "mobile": True},
    {"name": "linux-x64",     "os": "linux",   "arch": "x64",   "electron": "--linux --x64"},
    {"name": "ohos-arm64",    "os": "ohos",    "arch": "arm64", "electron": None, "mobile": True},
]


# ── Helpers ──────────────────────────────────────────────────────────────────
def repo_root() -> Path:
    return Path(__file__).resolve().parent.parent


def out_dir() -> Path:
    d = repo_root() / "out"
    d.mkdir(parents=True, exist_ok=True)
    return d


def run(cmd: list[str], cwd: Path | None = None, check: bool = True) -> int:
    print("+ " + " ".join(cmd))
    r = subprocess.run(cmd, cwd=str(cwd) if cwd else None)
    if check and r.returncode != 0:
        sys.exit(f"error: command failed ({r.returncode}): {' '.join(cmd)}")
    return r.returncode


def resolve_version(args: argparse.Namespace) -> str:
    """--version > <APP_NAME>_VERSION env > git describe --tags > package.json."""
    if args.version:
        return args.version
    env_key = f"{APP_NAME.upper()}_VERSION"   # DOUXIA_VERSION for this repo
    if os.environ.get(env_key):
        return os.environ[env_key]
    r = subprocess.run(["git", "describe", "--tags", "--always"],
                       capture_output=True, text=True, cwd=str(repo_root()))
    if r.returncode == 0 and r.stdout.strip():
        return r.stdout.strip().lstrip("v")
    return read_package_version()   # final fallback: package.json (Rule 4)


def read_package_version() -> str:
    """Read version from <APP_DIR>/package.json (source of truth per Rule 4)."""
    pj = repo_root() / APP_DIR / "package.json"
    txt = pj.read_text(encoding="utf-8")
    m = re.search(r'"version"\s*:\s*"([^"]+)"', txt)
    return m.group(1) if m else "dev"


def toolchain_install_hint() -> str:
    """Guidance when TOOLCHAIN_BIN is missing and cannot be auto-installed."""
    url = TOOLCHAIN_SOURCES.get(TOOLCHAIN)
    if url:
        return f"Install {TOOLCHAIN_BIN} from {url} (or via your package manager: brew/winget/apt/choco)"
    return f"Install {TOOLCHAIN_BIN} via your package manager (brew/winget/apt/choco) and add it to PATH."


def _toolchain_found() -> bool:
    if TOOLCHAIN == "other" or not TOOLCHAIN_BIN:
        return True
    try:
        subprocess.run([TOOLCHAIN_BIN, "--version"], capture_output=True, text=True, check=True)
        return True
    except (subprocess.CalledProcessError, FileNotFoundError):
        return False


def install_toolchain() -> None:
    """Best-effort auto-install of TOOLCHAIN_BIN via the OS package manager."""
    cmd = toolchain_install_cmd()
    if not cmd:
        return
    print(f"info: {TOOLCHAIN_BIN} toolchain not found on PATH — installing it now:")
    print("     " + " ".join(cmd))
    subprocess.run(cmd, check=False)


def check_toolchain() -> None:
    if _toolchain_found():
        if TOOLCHAIN == "go":
            out = subprocess.run([TOOLCHAIN_BIN, "version"], capture_output=True, text=True).stdout
            m = re.search(r"go(\d+(\.\d+)?)", out)
            if m and GO_VERSION:
                want = GO_VERSION.split(".")[:2]
                have = m.group(1).split(".")
                if want != have[:len(want)]:
                    print(f"warning: local go {m.group(1)} != NODE_VERSION/GO_VERSION={GO_VERSION} in release.yml")
        return
    if AUTO_INSTALL_TOOLCHAIN:
        install_toolchain()
        if _toolchain_found():
            return
    sys.exit(
        f"error: {TOOLCHAIN_BIN} toolchain not found on PATH — needed by build.py.\n"
        f"       {toolchain_install_hint()}"
    )


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def build_one(target: dict, version: str) -> None:
    """Build one matrix target (host-OS only for Electron)."""
    host_os = {"win32": "windows", "darwin": "darwin", "linux": "linux"}.get(sys.platform)
    req_os = target["os"]
    if host_os != req_os:
        # Defensive only — build_matrix() already filters to host-OS targets.
        print(f"skip: {req_os}-{target['arch']} — Electron can only build the host OS "
              f"({host_os}); request a different --os on that machine.")
        return

    app_dir = repo_root() / APP_DIR
    print(f"\n=== Building {APP_NAME}-{target['name']} (v{version}) ===")
    run(["npm", "ci"], cwd=app_dir)
    run(["npm", "run", "build"], cwd=app_dir)
    # macOS needs per-arch native module rebuild (better-sqlite3) — Rule 6.
    if req_os == "darwin":
        run(["npx", "electron-rebuild", "--arch", target["arch"]], cwd=app_dir)
    if target["electron"] is None:
        # Mobile/ohos has no electron-builder invocation locally — packaging is
        # done by CI/release.yml. Avoid a crash on the None value below.
        print(f"  (no electron-builder invocation for {target['name']}; "
              f"mobile/ohos packaging is produced by CI/release.yml when configured)")
        return
    # target["electron"] is a flag string like "--mac --x64" — split it into
    # separate argv entries, otherwise electron-builder receives one bogus
    # "--mac --x64" token and silently builds nothing (FaXia F1).
    run(["npx", "electron-builder", *target["electron"].split(), "--config", "--publish=never"], cwd=app_dir)

    # Copy + checksum the produced installer into out/
    dist = app_dir / "dist"
    patterns = ("*.exe", "*.dmg", "*.zip", "*.blockmap")
    moved = 0
    for pat in patterns:
        for artifact in dist.glob(pat):
            dest = out_dir() / f"{APP_NAME}-{target['name']}{artifact.suffix}"
            shutil.copy2(artifact, dest)
            (out_dir() / f"{dest.name}.sha256").write_text(sha256(dest) + f"  {dest.name}\n")
            print(f"  -> {dest.name}  ({sha256(dest)[:12]}…)")
            moved += 1
    if moved == 0:
        print(f"warning: no artifacts found in {dist} (expected for {target['name']})")


def target_prereqs(target: dict) -> str | None:
    """Runtime per-target check: return a reason string if this host cannot build
    `target`, else None.

    Generation time (app-ci-workflow-creator) only records the toolchain FAMILY
    (TOOLCHAIN / CROSS_COMPILABLE) from repo config — it does NOT detect installed
    tools. Whether a target is actually buildable is decided HERE, per target, when
    build.py runs. Missing toolchain/SDK => a warning and the target is skipped;
    if NO target is buildable, build_matrix() errors out.
    """
    host_os = {"win32": "windows", "darwin": "darwin", "linux": "linux"}.get(sys.platform)
    if target.get("mobile"):
        return (f"Electron mobile target ({target['os']}) needs the mobile "
                f"toolchain/project setup not present in this local build — skipped "
                f"(mobile bundles are produced by CI/release.yml when configured).")
    if target["os"] != host_os:
        return (f"Electron builds host-OS only on this machine (host={host_os}); "
                f"{target['os']}-{target['arch']} is a non-host OS — skipped.")
    return None


def build_matrix(args: argparse.Namespace, version: str) -> int:
    """Select targets; run target_prereqs; skip non-buildable; error if none
    buildable. Returns how many targets were built."""
    chosen = list(TARGETS)
    if args.os:
        chosen = [t for t in chosen if t["os"] in args.os]
    if args.arch:
        chosen = [t for t in chosen if t["arch"] in args.arch]
    if not chosen:
        sys.exit(f"error: no target matches --os={args.os} --arch={args.arch}")

    built, skipped = [], []
    for t in chosen:
        reason = target_prereqs(t)
        if reason:
            print(f"  ⚠ skip {t['name']}: {reason}")
            skipped.append((t['name'], reason))
            continue
        built.append(t)
    if not built:
        sys.exit(
            "error: cannot build any selected target on this host:\n"
            + "\n".join(f"  - {n}: {r}" for n, r in skipped)
        )

    # Each target runs its own npm ci/build (DouXia monorepo layout) inside
    # build_one(); only host-OS targets reach here.
    for t in built:
        build_one(t, version)
    return len(built)


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        prog="build.py",
        description=f"Local build script for {APP_NAME_TITLE} (mirrors release.yml).",
    )
    p.add_argument("--os", action="append", choices=["windows", "darwin", "linux", "android", "ohos"], help="build only this OS (repeatable; host OS only for Electron; ios is selected via --os darwin; no flags builds every host-OS target)")
    p.add_argument("--arch", action="append", choices=["x64", "arm64"], help="build only this arch (repeatable)")
    p.add_argument("--version", help=f"version label for build logging (default: {APP_NAME.upper()}_VERSION env > git describe > package.json)")
    p.add_argument("--test", action="store_true", help="run unit tests (npm test) before building")
    p.add_argument("--list", action="store_true", help="list the build matrix and exit")
    return p.parse_args()


def main() -> None:
    args = parse_args()
    if args.list:
        print(f"{APP_NAME_TITLE} build matrix (superset of release.yml):")
        for t in TARGETS:
            print(f"  - {t['name']}  ({t['electron']})")
        return
    check_toolchain()
    version = resolve_version(args)
    print(f"build version: {version}  (source: {VERSION_SOURCE})")

    if args.test:
        run(["npm", "ci"], cwd=repo_root() / APP_DIR)
        run(["npm", "test"], cwd=repo_root() / APP_DIR)

    built = build_matrix(args, version)
    if built:
        print(f"\ndone. artifacts in out/ (SHA256 written alongside each).")
    else:
        print("\nnothing built: no matrix target matches this host OS.")


if __name__ == "__main__":
    main()
