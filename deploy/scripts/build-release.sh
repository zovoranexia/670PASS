#!/usr/bin/env bash
# Builds a self-contained RELEASE BUNDLE for sites without internet access:
#   release/670pass-<version>/        deploy files (no secrets)
#   release/670pass-<version>.tar.gz  the same, as one file, with docker images included
#   release/670pass-<version>.tar.gz.sha256
# Run on a build machine that has Docker and the full repository.
#
#   ./scripts/build-release.sh <version>        e.g. 1.0.0
set -Eeuo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

VERSION="${1:-}"
[[ "$VERSION" =~ ^[0-9A-Za-z][0-9A-Za-z._-]*$ ]] || die "Usage: build-release.sh <version>  (letters, digits, . _ -)"
require_cmd docker tar sha256sum gzip

REPO_ROOT="$(cd "$DEPLOY_DIR/.." && pwd)"
OUT="$REPO_ROOT/release"
NAME="670pass-$VERSION"
STAGE="$OUT/$NAME"
rm -rf "$STAGE"
mkdir -p "$STAGE"

info "Building images (version $VERSION)…"
docker build --pull -f "$DEPLOY_DIR/docker/api.Dockerfile" -t "670pass/api:$VERSION" "$REPO_ROOT"
docker build --pull -f "$DEPLOY_DIR/docker/web.Dockerfile" --build-arg API_INTERNAL_URL=http://api:4000 \
  -t "670pass/web:$VERSION" "$REPO_ROOT"

IMAGES=("670pass/api:$VERSION" "670pass/web:$VERSION")
# Third-party images the stack needs (defaults from docker-compose.yml)
IMAGES+=("postgres:16-bookworm" "redis:7-alpine" "nginxinc/nginx-unprivileged:1.27-alpine" "alpine:3.20")
for image in "${IMAGES[@]:2}"; do docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"; done

info "Exporting images (this takes a while)…"
docker save "${IMAGES[@]}" | gzip -6 >"$STAGE/images.tar.gz"

info "Copying deployment files…"
tar -C "$DEPLOY_DIR" --exclude='.env' --exclude='certs' --exclude='.last-backup' --exclude='.previous-version' \
  --exclude='config/license-public-keys.json' -cf - . | tar -C "$STAGE" -xf -
sed -i "s|^PASS670_VERSION=.*|PASS670_VERSION=$VERSION|" "$STAGE/.env.example"
echo "$VERSION" >"$STAGE/VERSION"

info "Creating the bundle…"
tar -C "$OUT" -czf "$OUT/$NAME.tar.gz" "$NAME"
(cd "$OUT" && sha256sum "$NAME.tar.gz" >"$NAME.tar.gz.sha256")
ok "Release bundle: $OUT/$NAME.tar.gz ($(human_size "$(stat -c %s "$OUT/$NAME.tar.gz")"))"
echo "On the target server:  tar xzf $NAME.tar.gz && cd $NAME && sudo ./scripts/install-host.sh --offline && ./scripts/load-images.sh"
