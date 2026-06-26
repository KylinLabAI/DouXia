#!/usr/bin/env bash
set -euo pipefail

# ─── DouXia Local Release Script ──────────────────────
# Builds the app and publishes a Release to KylinLabAI/DouXia-App via gh CLI.
#
# Prerequisites:
#   - gh CLI installed and authenticated (gh auth status)
#   - Node.js and npm available
#
# Usage:
#   ./scripts/release.sh              # use version from package.json
#   ./scripts/release.sh 1.0.1        # specify version explicitly
#   ./scripts/release.sh --dry-run    # build only, skip publish

DRY_RUN=false
EXPLICIT_VERSION=""

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
    *) EXPLICIT_VERSION="$arg" ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
cd "$PROJECT_DIR"

# ─── Version ──────────────────────────────────────────
if [ -n "$EXPLICIT_VERSION" ]; then
  VERSION="$EXPLICIT_VERSION"
else
  VERSION=$(node -e "console.log(require('./package.json').version)" 2>/dev/null)
fi

if [ -z "$VERSION" ]; then
  echo "ERROR: Could not determine version. Pass it as argument: $0 1.0.0"
  exit 1
fi

TAG="v${VERSION}"
RELEASE_REPO="KylinLabAI/DouXia-App"

echo "========================================="
echo " DouXia Release v${VERSION}"
echo " Repo: ${RELEASE_REPO}"
echo "========================================="

# ─── Pre-flight checks ────────────────────────────────
if [ "$DRY_RUN" = false ]; then
  if ! gh auth status &>/dev/null; then
    echo "ERROR: gh CLI not authenticated. Run: gh auth login"
    exit 1
  fi

  # Check we have access to the release repo
  if ! gh repo view "$RELEASE_REPO" &>/dev/null; then
    echo "ERROR: Cannot access ${RELEASE_REPO}. Check permissions."
    exit 1
  fi
fi

# ─── Build ────────────────────────────────────────────
echo ""
echo "[1/3] Building app..."
npm run build

# ─── Package ──────────────────────────────────────────
echo ""
echo "[2/3] Packaging..."

PLATFORM=$(node -e "console.log(process.platform)")
FILES_TO_UPLOAD=()

if [ "$PLATFORM" = "darwin" ]; then
  # Build Windows FIRST (cross-compile), then macOS LAST.
  # This order matters: each platform rebuilds better-sqlite3 for its arch,
  # and macOS must be last so the DMG contains the correct Mach-O binary.
  echo "  → Building Windows (x64, cross-compile)..."
  npx electron-builder --win --config --publish=never ${VERSION:+-c.extraMetadata.version=$VERSION}

  for exe in dist/*-setup.exe; do
    if [ -f "$exe" ]; then
      FILES_TO_UPLOAD+=("$exe")
      echo "  ✓ $(basename "$exe")"
    fi
  done

  echo "  → Building macOS (x64 + arm64)..."
  npx electron-builder --mac --config --publish=never ${VERSION:+-c.extraMetadata.version=$VERSION}

  for dmg in dist/douxia-*-x64.dmg dist/douxia-*-arm64.dmg; do
    if [ -f "$dmg" ]; then
      FILES_TO_UPLOAD+=("$dmg")
      echo "  ✓ $(basename "$dmg")"
    fi
  done
elif [ "$PLATFORM" = "win32" ]; then
  echo "  → Building Windows (x64)..."
  npx electron-builder --win --config --publish=never ${VERSION:+-c.extraMetadata.version=$VERSION}

  for exe in dist/*-setup.exe; do
    if [ -f "$exe" ]; then
      FILES_TO_UPLOAD+=("$exe")
      echo "  ✓ $(basename "$exe")"
    fi
  done
else
  echo "  → Building for ${PLATFORM}..."
  npx electron-builder --linux --config --publish=never ${VERSION:+-c.extraMetadata.version=$VERSION}
  echo "  WARNING: Linux builds not yet added to release upload list."
fi

# Clean up temp build files (keep only .exe + .dmg)
echo ""
echo "  → Cleaning up temp build files..."
rm -f dist/*.blockmap dist/*.zip dist/*.yml dist/builder-debug.yml dist/builder-effective-config.yaml

# Restore native module for dev mode (cross-build replaces it)
echo "  → Restoring native module for dev environment..."
npx electron-rebuild --arch x64 2>&1 | tail -1

if [ ${#FILES_TO_UPLOAD[@]} -eq 0 ]; then
  echo "ERROR: No build artifacts found in dist/"
  ls -la dist/ 2>/dev/null || true
  exit 1
fi

# ─── Publish ──────────────────────────────────────────
echo ""
echo "[3/3] Publishing Release..."

if [ "$DRY_RUN" = true ]; then
  echo "  DRY RUN — skipping publish."
  echo "  Would create Release ${TAG} on ${RELEASE_REPO} with:"
  for f in "${FILES_TO_UPLOAD[@]}"; do
    echo "    - $f"
  done
  exit 0
fi

# Delete existing tag/release if present (clean retry)
if gh release view "$TAG" --repo "$RELEASE_REPO" &>/dev/null; then
  echo "  Deleting existing Release ${TAG}..."
  gh release delete "$TAG" --repo "$RELEASE_REPO" --yes
fi

echo "  Creating Release ${TAG}..."
gh release create "$TAG" \
  --repo "$RELEASE_REPO" \
  --title "DouXia v${VERSION}" \
  --notes "DouXia v${VERSION}" \
  --draft=false \
  --prerelease=false \
  "${FILES_TO_UPLOAD[@]}"

echo ""
echo "========================================="
echo " Release v${VERSION} published!"
echo " https://github.com/${RELEASE_REPO}/releases/tag/${TAG}"
echo "========================================="
