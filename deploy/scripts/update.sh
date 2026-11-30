#!/usr/bin/env bash
# Updates this installation to the code in the current checkout / release bundle.
#
#   ./scripts/update.sh [--skip-backup] [--version <tag>] [--no-build]
#
# 1. backup (encrypted, verified)   2. keep the running images as :previous   3. build / load new images
# 4. restart (migrations run automatically before the API starts)   5. wait until healthy
# Database migrations only move forward: to go back, use scripts/rollback.sh --restore.
set -Eeuo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

SKIP_BACKUP=false
NO_BUILD=false
VERSION=""
while (($#)); do
  case "$1" in
    --skip-backup) SKIP_BACKUP=true; shift ;;
    --no-build) NO_BUILD=true; shift ;;
    --version) VERSION="${2:?--version needs a tag}"; shift 2 ;;
    -h | --help) sed -n '2,9p' "$0"; exit 0 ;;
    *) die "Unknown option: $1" ;;
  esac
done
require_cmd docker
[[ -f "$ENV_FILE" ]] || die "No $ENV_FILE — this host is not installed yet."

if [[ "$SKIP_BACKUP" != true ]]; then
  info "Taking a backup before updating…"
  "$DEPLOY_DIR/scripts/backup.sh"
  BACKUP_DIR="$(env_get BACKUP_DIR /var/backups/670pass)"
  find "$BACKUP_DIR" -maxdepth 1 -name '670pass-*.tar.gz*' ! -name '*.sha256' -printf '%T@ %p\n' | sort -rn | head -n 1 | cut -d' ' -f2- >"$DEPLOY_DIR/.last-backup"
else
  warn "Skipping the backup (--skip-backup)."
fi

CURRENT="$(env_get PASS670_VERSION local)"
if [[ "$CURRENT" == "previous" ]]; then
  # a rollback left the stack on the 'previous' tag: move forward under a normal tag again
  info "The stack is running the rolled-back images; updating moves it back to the 'local' tag."
  [[ -n "$VERSION" ]] || VERSION="local"
else
  for image in api web; do
    if docker image inspect "670pass/$image:$CURRENT" >/dev/null 2>&1; then
      docker tag "670pass/$image:$CURRENT" "670pass/$image:previous"
    fi
  done
  echo "$CURRENT" >"$DEPLOY_DIR/.previous-version"
fi

if [[ -n "$VERSION" ]]; then
  if grep -q '^PASS670_VERSION=' "$ENV_FILE"; then sed -i "s|^PASS670_VERSION=.*|PASS670_VERSION=$VERSION|" "$ENV_FILE"; else echo "PASS670_VERSION=$VERSION" >>"$ENV_FILE"; fi
fi

if [[ "$NO_BUILD" != true ]]; then
  info "Building images…"
  compose build --pull
fi

info "Restarting the stack (migrations run first)…"
compose up -d --remove-orphans
if wait_healthy 300; then
  docker image prune -f >/dev/null
  ok "Update finished: version $(env_get PASS670_VERSION local)"
else
  warn "The updated system is not healthy."
  warn "Look at the logs:      docker compose logs --tail 100 migrate api web"
  warn "Go back to the old code: ./scripts/rollback.sh        (add --restore if migrations had already run)"
  exit 1
fi
