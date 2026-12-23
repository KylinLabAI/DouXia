#!/usr/bin/env bash
# pre-release-check.sh — LianXia handbook §8 CI/发布 row pin (plan T9).
#
# Runs the release pre-flight locally before tagging/publishing, mirroring what
# CI enforces (handbook §8 "CI/发布" row):
#   1. procurement committed — kylinartifacts.json + .lock + pre-commit hook;
#   2. frozen install reproducible on this machine (kyart install --frozen --strict);
#   3. SDK guard against the remote store (kyart guard --dev --remote-check);
#   4. full quality gate through the single build entrypoint with --strict
#      (no toolchain skip, identity-bake gate enforced).
#
# CI keeps its own pipeline definitions; this script is the local pin so a
# release can never go out on a machine state CI would reject.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

fail() {
  echo "pre-release-check: FAIL — $*" >&2
  exit 1
}
step() { echo "==> $*"; }

# 1. Procurement artifacts are committed (handbook §8 SDK 采购 row).
step "procurement artifacts committed"
git ls-files --error-unmatch kylinartifacts.json >/dev/null 2>&1 || fail "kylinartifacts.json is not committed"
git ls-files --error-unmatch kylinartifacts.lock >/dev/null 2>&1 || fail "kylinartifacts.lock is not committed"
git ls-files --error-unmatch .githooks/pre-commit >/dev/null 2>&1 || fail ".githooks/pre-commit is not committed"
grep -q "kyart" .githooks/pre-commit || fail "pre-commit hook does not run the kyart guard"
git config core.hooksPath | grep -q ".githooks" || fail "core.hooksPath is not wired to .githooks"

# 2. Frozen install is reproducible (lock-pinned, strict: no silent fallback).
step "kyart install --frozen --strict"
command -v kyart >/dev/null 2>&1 || fail "kyart CLI not found on PATH"
python3 scripts/with_git_env.py kyart install --frozen --strict || fail "frozen install failed — lock/store drift"

# 3. SDK guard against the remote store (what the CI guard job runs).
step "kyart guard --dev --remote-check"
python3 scripts/with_git_env.py kyart guard --dev --remote-check || fail "SDK guard rejected the working tree"

# 4. Full quality gate via the single entrypoint, strict (no toolchain skip).
#    The identity-bake gate itself (LIANXIA_BAKE_REQUIRE_IDENTITY=1) is
#    enforced by CI on the build/publish path; the committed identity contract
#    is pinned here by lianxia-defaults-baseline.test.ts inside the unit suite.
step "build.py test --strict (lint + typecheck + unit tests)"
python3 scripts/build.py test --strict || fail "quality gate failed"

echo "pre-release-check: OK"
