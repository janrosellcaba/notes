#!/usr/bin/env bash
# Pull the VPS backups to this machine over Tailscale: an off-site copy.
# Nothing is deleted here, so every daily backup is kept even after the
# VPS rotates it out (it keeps 14 days). Run by pull-vps-backups.timer.
set -euo pipefail

HOST="${VPS_HOST:-jan@100.116.83.58}"
DEST="${BACKUP_DEST:-$HOME/Backups/vps}"
SSH="ssh -o BatchMode=yes -o ConnectTimeout=15"

mkdir -p "$DEST"
for dir in notes-backups my-finance/backups sports-trackr/backups; do
  target="$DEST/${dir%%/*}"
  mkdir -p "$target"
  rsync -a --timeout=60 -e "$SSH" "$HOST:$dir/" "$target/"
done

# A backup you cannot open is no backup: check the newest Notes copy.
latest=$(ls -1t "$DEST"/notes-backups/notes-*.db 2>/dev/null | head -1 || true)
if [ -z "$latest" ]; then
  echo "No Notes backup found in $DEST/notes-backups" >&2
  exit 1
fi
result=$(sqlite3 -readonly "$latest" "PRAGMA integrity_check;")
if [ "$result" != "ok" ]; then
  echo "Integrity check FAILED for $latest: $result" >&2
  exit 1
fi
echo "$(date -Is) pulled; newest Notes backup $(basename "$latest") is ok"
