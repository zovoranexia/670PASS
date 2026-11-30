#!/usr/bin/env bash
# Loads the Docker images shipped in a release bundle (offline installs and offline updates).
#   ./scripts/load-images.sh [images.tar.gz]
set -Eeuo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_cmd docker gzip

FILE="${1:-$DEPLOY_DIR/images.tar.gz}"
[[ -f "$FILE" ]] || die "Image archive not found: $FILE"
info "Loading images from $FILE …"
gzip -dc "$FILE" | docker load
VERSION="$(cat "$DEPLOY_DIR/VERSION" 2>/dev/null || true)"
if [[ -n "$VERSION" && -f "$ENV_FILE" ]]; then
  sed -i "s|^PASS670_VERSION=.*|PASS670_VERSION=$VERSION|" "$ENV_FILE"
  ok "PASS670_VERSION=$VERSION"
fi
ok "Images loaded. Start or update with:  docker compose up -d --no-build"
