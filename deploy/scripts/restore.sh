#!/usr/bin/env bash
# Restores a backup made by backup.sh into THIS installation (database, object storage, optionally config).
#
#   ./scripts/restore.sh <archive> [--yes] [--restore-config] [--use-archived-env]
#
#   --yes               do not ask for the confirmation word
#   --restore-config    also restore config/ and the TLS certificate from the archive
#   --use-archived-env  restore .env from the archive (needed on a NEW server, or when MASTER_KEY differs).
#                       The current .env is kept as .env.pre-restore.
#
# The database and the bucket are REPLACED. Take a fresh backup first if the current data matters.
set -Eeuo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ARCHIVE=""
ASSUME_YES=false
RESTORE_CONFIG=false
USE_ENV=false
while (($#)); do
  case "$1" in
    --yes) ASSUME_YES=true; shift ;;
    --restore-config) RESTORE_CONFIG=true; shift ;;
    --use-archived-env) USE_ENV=true; shift ;;
    -h | --help) sed -n '2,13p' "$0"; exit 0 ;;
    -*) die "Unknown option: $1" ;;
    *) ARCHIVE="$1"; shift ;;
  esac
done
[[ -f "$ARCHIVE" ]] || die "Usage: restore.sh <archive> [--yes] [--restore-config] [--use-archived-env]"

require_cmd docker tar sha256sum
PASSPHRASE_FILE="$(env_get BACKUP_PASSPHRASE_FILE /etc/670pass/backup.passphrase)"
STORAGE_DRIVER="$(env_get STORAGE_DRIVER fs)"
# Only for STORAGE_DRIVER=minio: an image that contains the `mc` client (MinIO no longer publishes one).
MC_IMAGE="${MC_IMAGE:-$(env_get MC_IMAGE minio/mc:set-MC_IMAGE-in-env)}"
HELPER_IMAGE="${BACKUP_HELPER_IMAGE:-alpine:3.20}"
PROJECT="670pass"
NETWORK="${PROJECT}_data"

if [[ -f "$ARCHIVE.sha256" ]]; then
  (cd "$(dirname "$ARCHIVE")" && sha256sum --check --status "$(basename "$ARCHIVE").sha256") || die "Checksum mismatch: the archive is damaged."
  ok "Checksum matches"
fi

WORK="$(mktemp -d)"
STAGE_VOLUME="670pass_restore_stage_$$"
cleanup() { rm -rf "$WORK"; docker volume rm -f "$STAGE_VOLUME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

info "Opening the archive…"
if [[ "$ARCHIVE" == *.gpg ]]; then
  require_cmd gpg
  [[ -s "$PASSPHRASE_FILE" ]] || die "Backup passphrase file '$PASSPHRASE_FILE' not found (needed to open an encrypted archive)."
  gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$PASSPHRASE_FILE" -d "$ARCHIVE" | tar -xzf - -C "$WORK" \
    || die "Cannot decrypt the archive (wrong passphrase?)."
else
  tar -xzf "$ARCHIVE" -C "$WORK"
fi
for f in manifest.json db.dump objects.tar config.tar; do [[ -s "$WORK/$f" ]] || die "Archive is missing $f"; done

# Without the same MASTER_KEY the restored data cannot be decrypted by the application.
ARCHIVED_FP="$(grep -o '"masterKeySha256": "[0-9a-f]*"' "$WORK/manifest.json" | grep -o '[0-9a-f]\{64\}')"
CURRENT_FP="$(env_get MASTER_KEY | sha256sum | cut -d' ' -f1)"
if [[ "$ARCHIVED_FP" != "$CURRENT_FP" && "$USE_ENV" != true ]]; then
  die "This installation's MASTER_KEY differs from the one the backup was made with. Restoring would give you data nobody can decrypt.
       On a new server run again with --use-archived-env (restores the original .env, keeping yours as .env.pre-restore)."
fi

BACKUP_TIME="$(grep -o '"createdAt": "[^"]*"' "$WORK/manifest.json" | cut -d'"' -f4)"
if [[ "$ASSUME_YES" != true ]]; then
  echo
  echo "  Backup taken : $BACKUP_TIME"
  echo "  This will REPLACE the current database and stored files of: $DEPLOY_DIR"
  read -r -p "  Type RESTORE to continue: " answer
  [[ "$answer" == "RESTORE" ]] || die "Aborted."
fi

if [[ "$USE_ENV" == true ]]; then
  [[ -f "$ENV_FILE" ]] && cp -p "$ENV_FILE" "$ENV_FILE.pre-restore"
  tar -xf "$WORK/config.tar" -C "$WORK" .env
  install -m 600 "$WORK/.env" "$ENV_FILE"
  ok "Restored .env (previous one saved as .env.pre-restore)"
fi
if [[ "$RESTORE_CONFIG" == true || "$USE_ENV" == true ]]; then
  mkdir -p "$WORK/conf" && tar -xf "$WORK/config.tar" -C "$WORK/conf"
  [[ -d "$WORK/conf/config" ]] && { mkdir -p "$DEPLOY_DIR/config"; cp -a "$WORK/conf/config/." "$DEPLOY_DIR/config/"; }
  if [[ -d "$WORK/conf/certs" ]]; then mkdir -p "$DEPLOY_DIR/certs"; cp -a "$WORK/conf/certs/." "$DEPLOY_DIR/certs/"; fi
  ok "Restored configuration and certificates"
fi

PG_USER="$(env_get POSTGRES_USER pass670)"
PG_DB="$(env_get POSTGRES_DB pass670)"
BUCKET="$(env_get MINIO_BUCKET 670pass)"
MINIO_KEY="$(env_get MINIO_ACCESS_KEY)"
MINIO_SECRET="$(env_get MINIO_SECRET_KEY)"

info "Stopping the application…"
compose stop nginx web api >/dev/null 2>&1 || true
if [[ "$STORAGE_DRIVER" == "minio" ]]; then compose --profile minio up -d postgres redis minio >/dev/null; else compose up -d postgres redis >/dev/null; fi
for _ in $(seq 1 60); do
  compose exec -T postgres pg_isready -U "$PG_USER" -d postgres >/dev/null 2>&1 && break
  sleep 2
done

info "Restoring the database…"
compose exec -T postgres psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS \"$PG_DB\" WITH (FORCE)" -c "CREATE DATABASE \"$PG_DB\" OWNER \"$PG_USER\"" >/dev/null
compose exec -T postgres pg_restore -U "$PG_USER" -d "$PG_DB" --no-owner --exit-on-error <"$WORK/db.dump" \
  || die "pg_restore failed. The database may be incomplete: restore again or use the previous backup."
ok "Database restored"

if [[ "$STORAGE_DRIVER" == "minio" ]]; then
  info "Restoring stored files (S3 bucket $BUCKET)…"
  docker volume create "$STAGE_VOLUME" >/dev/null
  docker run --rm -i -v "$STAGE_VOLUME:/stage" "$HELPER_IMAGE" tar -C /stage -xf - <"$WORK/objects.tar"
  mc_run() { docker run --rm --network "$NETWORK" -e "MC_HOST_local=http://${MINIO_KEY}:${MINIO_SECRET}@minio:9000" -v "$STAGE_VOLUME:/stage" "$MC_IMAGE" "$@"; }
  mc_run mb --ignore-existing "local/$BUCKET" >/dev/null
  mc_run rm --recursive --force "local/$BUCKET" >/dev/null 2>&1 || true
  mc_run mirror --quiet --overwrite /stage/objects "local/$BUCKET" >/dev/null
else
  info "Restoring stored files (volume ${PROJECT}_objects)…"
  # The API is stopped. Replace the contents, keeping the archived ownership (the API's own user).
  docker volume create "${PROJECT}_objects" >/dev/null
  docker run --rm -i -v "${PROJECT}_objects:/stage/objects" "$HELPER_IMAGE" \
    sh -c 'find /stage/objects -mindepth 1 -delete && tar -C /stage -xf -' <"$WORK/objects.tar" \
    || die "Could not restore the objects volume."
fi
ok "Stored files restored"

info "Starting the application…"
compose up -d
wait_healthy 240 || warn "The system did not report healthy yet; check: docker compose ps / logs"

cat <<EOF

${C_GREEN}Restore complete${C_OFF} (backup taken $BACKUP_TIME).
Next:
  - sign in and open Audit → "Verify chain" to confirm the audit trail is intact;
  - the print agents reconnect on their own; Redis queues were reset (that is expected).
EOF
