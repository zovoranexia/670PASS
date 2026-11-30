#!/usr/bin/env bash
# Goes back to the images that were running before the last update.
#
#   ./scripts/rollback.sh            images only (safe when the update's migrations did not run / are compatible)
#   ./scripts/rollback.sh --restore  images AND the pre-update backup (database + files return to that moment)
#
# Migrations are forward-only: if the new version already changed the schema, the old code may not work
# against it. Use --restore then — you lose everything entered since that backup.
set -Eeuo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

RESTORE=false
[[ "${1:-}" == "--restore" ]] && RESTORE=true
require_cmd docker
[[ -f "$DEPLOY_DIR/.previous-version" ]] || die "No previous version recorded (update.sh has not run on this host)."
docker image inspect 670pass/api:previous >/dev/null 2>&1 || die "The 'previous' images are gone."

PREVIOUS="$(cat "$DEPLOY_DIR/.previous-version")"
warn "Rolling back to version '$PREVIOUS'."
if grep -q '^PASS670_VERSION=' "$ENV_FILE"; then sed -i 's|^PASS670_VERSION=.*|PASS670_VERSION=previous|' "$ENV_FILE"; else echo "PASS670_VERSION=previous" >>"$ENV_FILE"; fi

if [[ "$RESTORE" == true ]]; then
  [[ -s "$DEPLOY_DIR/.last-backup" ]] || die "No pre-update backup recorded."
  "$DEPLOY_DIR/scripts/restore.sh" "$(cat "$DEPLOY_DIR/.last-backup")"
else
  compose up -d --no-build --remove-orphans
  wait_healthy 240 || die "The old version is not healthy either; consider: rollback.sh --restore"
fi
ok "Rolled back. Running images: PASS670_VERSION=previous"
