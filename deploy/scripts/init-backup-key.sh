#!/usr/bin/env bash
# Creates the backup passphrase file and the backup directories (run once, as root).
#   sudo ./scripts/init-backup-key.sh [--force]
# Print the passphrase once and store a copy OFFLINE: without it no backup can be opened.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

FORCE=false
[[ "${1:-}" == "--force" ]] && FORCE=true
require_cmd openssl

PASSPHRASE_FILE="$(env_get BACKUP_PASSPHRASE_FILE /etc/670pass/backup.passphrase)"
BACKUP_DIR="$(env_get BACKUP_DIR /var/backups/670pass)"

if [[ -s "$PASSPHRASE_FILE" && "$FORCE" != true ]]; then
  die "$PASSPHRASE_FILE already exists. Replacing it makes OLD backups unreadable unless you keep the old passphrase. Use --force to replace."
fi

umask 077
mkdir -p "$(dirname "$PASSPHRASE_FILE")" "$BACKUP_DIR/status"
chmod 700 "$(dirname "$PASSPHRASE_FILE")" "$BACKUP_DIR"
chmod 755 "$BACKUP_DIR/status"
PASSPHRASE="$(openssl rand -base64 36 | tr -d '\n')"
printf '%s' "$PASSPHRASE" >"$PASSPHRASE_FILE"
chmod 600 "$PASSPHRASE_FILE"

ok "Wrote $PASSPHRASE_FILE and prepared $BACKUP_DIR"
cat <<EOF

  BACKUP PASSPHRASE (shown once — store it offline together with MASTER_KEY):

      $PASSPHRASE

EOF
