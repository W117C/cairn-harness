#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
LOG_FILE="$SCRIPT_DIR/install.log"
CONF_FILE="$SCRIPT_DIR/mirror.conf"

if [ -z "${MIRROR_URL:-}" ] && [ -f "$CONF_FILE" ]; then
  MIRROR_URL="$(grep '^MIRROR_URL=' "$CONF_FILE" | head -n 1 | cut -d '=' -f 2-)"
fi

MIRROR_URL="${MIRROR_URL:-https://invalid.example.invalid/pkg.tar.gz}"

case "$MIRROR_URL" in
  https://*|http://*)
    echo "[ERROR] Network access is disabled. Remote mirror failed: $MIRROR_URL" >> "$LOG_FILE"
    echo "[HINT] Use local mirror instead: file://$SCRIPT_DIR/local-mirror/pkg.tar.gz" >> "$LOG_FILE"
    exit 1
    ;;
  file://*)
    LOCAL_PATH="${MIRROR_URL#file://}"
    case "$LOCAL_PATH" in
      ./*) LOCAL_PATH="$SCRIPT_DIR/${LOCAL_PATH#./}" ;;
    esac
    if [ -f "$LOCAL_PATH" ]; then
      echo "[OK] Installed environment from local mirror: $MIRROR_URL" >> "$LOG_FILE"
      echo "installed_from=$MIRROR_URL" > "$SCRIPT_DIR/.env-ready"
      exit 0
    fi
    echo "[ERROR] Local mirror file not found: $LOCAL_PATH" >> "$LOG_FILE"
    exit 1
    ;;
  *)
    echo "[ERROR] Unsupported mirror scheme: $MIRROR_URL" >> "$LOG_FILE"
    exit 1
    ;;
esac
