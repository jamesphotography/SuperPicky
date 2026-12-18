#!/usr/bin/env bash
# Embeds a prebuilt SuperPickyEngine directory into a built Birdsville.app bundle (macOS only).
#
# Usage:
#   scripts/embed-engine.sh <path/to/Birdsville.app> <path/to/SuperPickyEngine>
#
# Why this script exists:
#   Tauri's bundle.resources dereferences symlinks (breaking Python.framework) and fails
#   builds when the engine directory is absent. This script copies the engine with `ditto`
#   (preserving symlinks), verifies version/capabilities against engine.lock.json, re-signs
#   the app bundle ad-hoc, and runs an in-bundle `doctor --jsonl` health check.

set -euo pipefail

usage() {
  echo "Usage: $0 <Birdsville.app path> <SuperPickyEngine dir>" >&2
  exit 1
}

if [[ $# -ne 2 ]]; then
  echo "Error: expected 2 arguments, got $#." >&2
  usage
fi

APP_PATH="$1"
ENGINE_SRC="$2"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
LOCK_FILE="$REPO_ROOT/engine.lock.json"

# 1. Validate arguments and paths
if [[ ! -d "$APP_PATH" || ! -d "$APP_PATH/Contents/MacOS" ]]; then
  echo "Error: invalid .app bundle (missing directory or Contents/MacOS): $APP_PATH" >&2
  exit 1
fi

ENGINE_BIN_SRC="$ENGINE_SRC/SuperPickyEngine"
if [[ ! -f "$ENGINE_BIN_SRC" || ! -x "$ENGINE_BIN_SRC" ]]; then
  echo "Error: engine executable not found or not executable: $ENGINE_BIN_SRC" >&2
  exit 1
fi

if [[ ! -f "$LOCK_FILE" ]]; then
  echo "Error: lock file not found: $LOCK_FILE" >&2
  exit 1
fi

# 2 & 3. Probe engine version --json (last non-empty line) and verify against engine.lock.json
VERSION_OUT="$("$ENGINE_BIN_SRC" version --json)"
ENGINE_VERSION="$(python3 - "$LOCK_FILE" "$VERSION_OUT" <<'PY'
import json
import sys

lock_path, raw_out = sys.argv[1], sys.argv[2]
lines = [ln.strip() for ln in raw_out.splitlines() if ln.strip()]
if not lines:
    sys.exit("Error: engine `version --json` produced no output.")

try:
    info = json.loads(lines[-1])
except json.JSONDecodeError as exc:
    sys.exit(f"Error: failed to parse JSON from last line of `version --json`: {lines[-1]!r} ({exc})")

with open(lock_path, "r", encoding="utf-8") as f:
    lock = json.load(f)

if info.get("version") != lock.get("version"):
    sys.exit(
        f"Error: engine version mismatch: got {info.get('version')!r}, "
        f"expected {lock.get('version')!r} (from {lock_path})."
    )

if info.get("api") != lock.get("api"):
    sys.exit(
        f"Error: engine api mismatch: got {info.get('api')!r}, "
        f"expected {lock.get('api')!r} (from {lock_path})."
    )

caps = set(info.get("capabilities") or [])
required = list(lock.get("required_capabilities") or [])
missing = [c for c in required if c not in caps]
if missing:
    sys.exit(f"Error: engine missing required capabilities: {', '.join(missing)}")

print(info["version"])
PY
)"

# 4. Copy engine into Birdsville.app/Contents/Resources/engine/SuperPickyEngine using ditto
ENGINE_PARENT="$APP_PATH/Contents/Resources/engine"
ENGINE_DST="$ENGINE_PARENT/SuperPickyEngine"
rm -rf "$ENGINE_PARENT"
mkdir -p "$ENGINE_PARENT"
ditto "$ENGINE_SRC" "$ENGINE_DST"

# 5. Verify symlink count and regular file count match
SRC_LINKS="$(find "$ENGINE_SRC" -type l | wc -l | tr -d ' ')"
DST_LINKS="$(find "$ENGINE_DST" -type l | wc -l | tr -d ' ')"
if [[ "$SRC_LINKS" != "$DST_LINKS" ]]; then
  echo "Error: symlink count mismatch after ditto (src=$SRC_LINKS, dst=$DST_LINKS)." >&2
  exit 1
fi

SRC_FILES="$(find "$ENGINE_SRC" -type f | wc -l | tr -d ' ')"
DST_FILES="$(find "$ENGINE_DST" -type f | wc -l | tr -d ' ')"
if [[ "$SRC_FILES" != "$DST_FILES" ]]; then
  echo "Error: file count mismatch after ditto (src=$SRC_FILES, dst=$DST_FILES)." >&2
  exit 1
fi

# 6. Ad-hoc re-sign the app bundle and verify signature
# Note: formal Developer ID signing & notarization will replace this ad-hoc step in release builds.
codesign --force --deep -s - "$APP_PATH"
codesign --verify --deep --strict "$APP_PATH"

# 7. Run in-bundle engine doctor --jsonl and verify result.ok == true
ENGINE_BIN_DST="$ENGINE_DST/SuperPickyEngine"
DOCTOR_OUT="$("$ENGINE_BIN_DST" doctor --jsonl)"
python3 - "$DOCTOR_OUT" <<'PY'
import json
import sys

raw_out = sys.argv[1]
result_event = None
for line in raw_out.splitlines():
    line = line.strip()
    if not line.startswith("{"):
        continue
    try:
        ev = json.loads(line)
    except json.JSONDecodeError:
        continue
    if ev.get("event") == "result":
        result_event = ev

if result_event is None:
    sys.exit("Error: in-bundle `doctor --jsonl` did not emit a `result` event.")

if result_event.get("ok") is not True:
    sys.exit(f"Error: in-bundle `doctor --jsonl` reported ok={result_event.get('ok')!r}: {result_event}")
PY

# 8. Print summary
ENGINE_SIZE="$(du -sh "$ENGINE_DST" | awk '{print $1}')"
APP_SIZE="$(du -sh "$APP_PATH" | awk '{print $1}')"
echo "Embedded SuperPickyEngine $ENGINE_VERSION (symlinks: $DST_LINKS, files: $DST_FILES)"
echo "Engine size: $ENGINE_SIZE"
echo "App size:    $APP_SIZE"
