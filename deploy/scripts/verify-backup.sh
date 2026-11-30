#!/usr/bin/env bash
# Restore drill: proves a backup can really be restored, without touching the live system.
#   ./scripts/verify-backup.sh [archive]      (default: newest archive in BACKUP_DIR)
# It decrypts the archive, restores the database into a throw-away PostgreSQL container and checks the
# contents (migrations, users, audit log, object files). Run it monthly (systemd timer provided).
set -Eeuo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_cmd docker tar sha256sum
BACKUP_DIR="$(env_get BACKUP_DIR /var/backups/670pass)"
PASSPHRASE_FILE="$(env_get BACKUP_PASSPHRASE_FILE /etc/670pass/backup.passphrase)"
PG_IMAGE="$(env_get POSTGRES_IMAGE postgres:16-bookworm)"
ARCHIVE="${1:-}"
if [[ -z "$ARCHIVE" ]]; then
  ARCHIVE="$(find "$BACKUP_DIR" -maxdepth 1 -name '670pass-*.tar.gz*' ! -name '*.sha256' -printf '%T@ %p\n' | sort -rn | head -n 1 | cut -d' ' -f2-)"
fi
[[ -f "$ARCHIVE" ]] || die "No backup archive found (looked in $BACKUP_DIR)."
info "Verifying $(basename "$ARCHIVE")"

if [[ -f "$ARCHIVE.sha256" ]]; then
  (cd "$(dirname "$ARCHIVE")" && sha256sum --check --status "$(basename "$ARCHIVE").sha256") || die "Checksum mismatch: the archive is damaged."
  ok "Checksum matches"
else
  warn "No .sha256 file next to the archive; skipping the checksum."
fi

stream() {
  if [[ "$ARCHIVE" == *.gpg ]]; then
    require_cmd gpg
    gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$PASSPHRASE_FILE" -d "$ARCHIVE"
  else
    cat "$ARCHIVE"
  fi
}

WORK="$(mktemp -d)"
NAME="670pass-verify-$$"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

stream | tar -xzf - -C "$WORK" || die "Cannot decrypt/extract the archive (wrong passphrase?)."
for f in manifest.json db.dump objects.tar config.tar; do [[ -s "$WORK/$f" ]] || die "Archive is missing $f"; done
ok "Archive opens; components present"

# Component checksums recorded in the manifest
for f in db.dump objects.tar config.tar; do
  want="$(grep -o "\"$f\": \"[0-9a-f]*\"" "$WORK/manifest.json" | grep -o '[0-9a-f]\{64\}')"
  have="$(sha256sum "$WORK/$f" | cut -d' ' -f1)"
  [[ "$want" == "$have" ]] || die "$f does not match the manifest."
done
ok "Component checksums match the manifest"

info "Restoring the database into a scratch container…"
docker run -d --name "$NAME" -e POSTGRES_PASSWORD=verify -e POSTGRES_DB=verify "$PG_IMAGE" >/dev/null
for _ in $(seq 1 60); do
  docker exec "$NAME" pg_isready -U postgres -d verify >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$NAME" pg_isready -U postgres -d verify >/dev/null 2>&1 || die "Scratch database did not start."
docker exec -i "$NAME" pg_restore -U postgres -d verify --no-owner --exit-on-error <"$WORK/db.dump" || die "pg_restore failed."

q() { docker exec "$NAME" psql -U postgres -d verify -Atc "$1"; }
migrations="$(q 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL')"
users="$(q 'SELECT count(*) FROM "User"')"
persons="$(q 'SELECT count(*) FROM "Person"')"
cards="$(q 'SELECT count(*) FROM "IdCard"')"
audit="$(q 'SELECT count(*) FROM "AuditLog"')"
objects="$(tar -tf "$WORK/objects.tar" | grep -vc '/$' || true)"

[[ "$migrations" -gt 0 ]] || die "No applied migrations in the restored database."
[[ "$users" -gt 0 ]] || die "No users in the restored database."

created="$(grep -o '"createdAt": "[^"]*"' "$WORK/manifest.json" | cut -d'"' -f4)"
cat <<EOF

${C_GREEN}Backup verified${C_OFF}  (created $created)
  migrations applied ... $migrations
  users ................ $users
  persons .............. $persons
  id cards ............. $cards
  audit log entries .... $audit
  stored object files .. $objects
EOF
