#!/usr/bin/env bash
# scripts/provision-weaver.sh — install the pinned Weaver binary and
# semantic-convention registry into the user cache for the Weaver check.
#
# Idempotent: when the cache already holds the pinned versions the script exits
# without touching the network. Everything it downloads is checked against the
# SHA-256 pins in versions/otel.env before it is extracted, nothing is written
# outside the cache, and a failed run leaves the cache as it found it. The
# server never runs this; serve.sh does, once, before the first start.
#
#   <cache>/weaver/<OTEL_WEAVER_VERSION>/weaver
#   <cache>/semconv/<OTEL_SEMCONV_VERSION>/snapshot/model
#
# <cache> is $XDG_CACHE_HOME/o11y-workbench, by default ~/.cache/o11y-workbench.
# An exported OTEL_* pin wins over versions/otel.env, and O11Y_WEAVER_RELEASE_URL
# / O11Y_SEMCONV_ARCHIVE_URL replace the download locations, so tests can point
# the script at local archives (file:// works).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PINS_FILE="$PROJECT_DIR/versions/otel.env"
LOCK_WAIT=300

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

# pin NAME -> the exported value, else the assignment in versions/otel.env.
pin() {
  local name=$1 line
  if [ -n "${!name:-}" ]; then
    printf '%s' "${!name}"
    return 0
  fi
  line=$(grep -E "^${name}=" "$PINS_FILE" | head -n 1) || true
  printf '%s' "${line#*=}"
}

# host_target -> the Weaver release target for this machine.
host_target() {
  case "$(uname -s)/$(uname -m)" in
    Linux/x86_64) printf 'x86_64-unknown-linux-gnu' ;;
    Darwin/arm64) printf 'aarch64-apple-darwin' ;;
    Darwin/x86_64) printf 'x86_64-apple-darwin' ;;
    *)
      echo "ERROR: no Weaver release for $(uname -s)/$(uname -m); supported targets are x86_64-unknown-linux-gnu, aarch64-apple-darwin and x86_64-apple-darwin." >&2
      return 1
      ;;
  esac
}

# sha256 FILE -> lowercase hex digest.
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

# fetch URL DEST SHA256 WHAT -> download DEST and refuse it unless it hashes to SHA256.
fetch_verified() {
  local url=$1 dest=$2 want=$3 what=$4 got
  curl -fsSL --retry 3 --connect-timeout 20 --max-time 600 -o "$dest" "$url" ||
    fail "cannot download the $what from $url"
  got=$(sha256 "$dest")
  [ "$got" = "$want" ] || fail "the $what from $url has SHA-256 $got, but the pin is $want (versions/otel.env)"
}

# cached -> 0 when the cache holds a runnable Weaver at the pin and the registry.
cached() {
  [ -x "$WEAVER_BIN" ] && [ -d "$MODEL_DIR" ] &&
    [ "$("$WEAVER_BIN" --version 2>&1)" = "weaver $WEAVER_VERSION" ]
}

# Nothing below writes anything until the pins and the target are known, so an
# unknown target or a missing pin cannot touch the cache.
WEAVER_VERSION=$(pin OTEL_WEAVER_VERSION)
SEMCONV_VERSION=$(pin OTEL_SEMCONV_VERSION)
SEMCONV_COMMIT=$(pin OTEL_SEMCONV_COMMIT)
SEMCONV_SHA256=$(pin OTEL_SEMCONV_SHA256)
TARGET=$(host_target) || exit 1
pin_var="OTEL_WEAVER_SHA256_${TARGET^^}"
pin_var=${pin_var//-/_}
WEAVER_SHA256=$(pin "$pin_var")
if [ -z "$WEAVER_VERSION" ] || [ -z "$SEMCONV_VERSION" ] || [ -z "$SEMCONV_COMMIT" ] ||
  [ -z "$SEMCONV_SHA256" ] || [ -z "$WEAVER_SHA256" ]; then
  fail "$PINS_FILE is missing a Weaver pin (OTEL_WEAVER_VERSION, OTEL_SEMCONV_VERSION, OTEL_SEMCONV_COMMIT, OTEL_SEMCONV_SHA256, $pin_var)"
fi

CACHE_ROOT="${XDG_CACHE_HOME:-$HOME/.cache}/o11y-workbench"
case "$CACHE_ROOT" in
  /*) ;;
  *) fail "XDG_CACHE_HOME must be an absolute path (got '${XDG_CACHE_HOME:-}')" ;;
esac
WEAVER_DIR="$CACHE_ROOT/weaver/$WEAVER_VERSION"
WEAVER_BIN="$WEAVER_DIR/weaver"
SNAPSHOT_DIR="$CACHE_ROOT/semconv/$SEMCONV_VERSION/snapshot"
MODEL_DIR="$SNAPSHOT_DIR/model"
WEAVER_URL="${O11Y_WEAVER_RELEASE_URL:-https://github.com/open-telemetry/weaver/releases/download/v$WEAVER_VERSION}/weaver-$TARGET.tar.xz"
SEMCONV_URL="${O11Y_SEMCONV_ARCHIVE_URL:-https://github.com/open-telemetry/semantic-conventions/archive/$SEMCONV_COMMIT.tar.gz}"
LOCK_DIR="$CACHE_ROOT/.provision.lock"

umask 077
CACHE_CREATED=false
if [ ! -d "$CACHE_ROOT" ]; then
  mkdir -p "$CACHE_ROOT" || fail "cannot create the cache directory $CACHE_ROOT"
  CACHE_CREATED=true
fi

# One installer at a time: a second launcher waits here and then finds the
# cache complete instead of racing the install. Staging lives in the cache so
# the final move is a rename on the same filesystem.
STAGE_DIR=""
LOCK_HELD=false
on_exit() {
  local rc=$?
  [ -z "$STAGE_DIR" ] || rm -rf -- "$STAGE_DIR"
  if $LOCK_HELD; then
    rmdir "$LOCK_DIR" 2>/dev/null || true
  fi
  if $CACHE_CREATED; then
    rmdir "$CACHE_ROOT" 2>/dev/null || true
  fi
  return "$rc"
}
trap on_exit EXIT

waited=0
until mkdir "$LOCK_DIR" 2>/dev/null; do
  if [ "$waited" -eq 0 ]; then
    echo "==> Waiting for another Weaver installer to finish ($LOCK_DIR)..."
  fi
  if [ "$waited" -ge "$LOCK_WAIT" ]; then
    echo "ERROR: another installer holds $LOCK_DIR." >&2
    echo "       Wait for it to finish; if none is running, remove that directory." >&2
    exit 1
  fi
  sleep 1
  waited=$((waited + 1))
done
LOCK_HELD=true

if cached; then
  echo "==> Weaver $WEAVER_VERSION and semantic-conventions $SEMCONV_VERSION already installed in $CACHE_ROOT"
  exit 0
fi

STAGE_DIR=$(mktemp -d "$CACHE_ROOT/.staging.XXXXXX")
fetch_verified "$WEAVER_URL" "$STAGE_DIR/weaver.tar.xz" "$WEAVER_SHA256" "Weaver $WEAVER_VERSION archive for $TARGET"
fetch_verified "$SEMCONV_URL" "$STAGE_DIR/semconv.tar.gz" "$SEMCONV_SHA256" "semantic-conventions $SEMCONV_VERSION archive"

mkdir "$STAGE_DIR/weaver" "$STAGE_DIR/semconv"
tar -xf "$STAGE_DIR/weaver.tar.xz" -C "$STAGE_DIR/weaver" || fail "cannot extract the Weaver archive"
tar -xzf "$STAGE_DIR/semconv.tar.gz" -C "$STAGE_DIR/semconv" || fail "cannot extract the semantic-conventions archive"
staged_weaver="$STAGE_DIR/weaver/weaver-$TARGET/weaver"
staged_snapshot="$STAGE_DIR/semconv/semantic-conventions-$SEMCONV_COMMIT"
[ -f "$staged_weaver" ] || fail "the Weaver archive does not contain weaver-$TARGET/weaver"
[ -d "$staged_snapshot/model" ] || fail "the semantic-conventions archive does not contain semantic-conventions-$SEMCONV_COMMIT/model"
chmod 700 "$staged_weaver"

# Install by rename. Only the two provisioned paths are replaced; anything else
# a person keeps next to them (an older proof, notes) stays.
mkdir -p "$WEAVER_DIR" "$CACHE_ROOT/semconv/$SEMCONV_VERSION"
mv -f "$staged_weaver" "$WEAVER_BIN"
if [ -e "$SNAPSHOT_DIR" ] || [ -L "$SNAPSHOT_DIR" ]; then
  mv "$SNAPSHOT_DIR" "$STAGE_DIR/replaced-snapshot"
fi
mv "$staged_snapshot" "$SNAPSHOT_DIR"

cached || fail "the installed Weaver $WEAVER_VERSION does not run or does not report 'weaver $WEAVER_VERSION'"
echo "==> Installed Weaver $WEAVER_VERSION at $WEAVER_BIN and semantic-conventions $SEMCONV_VERSION at $MODEL_DIR"
