#!/usr/bin/env bash
# Full backup of a running 670PASS system: PostgreSQL + object storage + configuration/secrets.
#
#   ./scripts/backup.sh [--no-verify] [--quiet]
#
# Result: $BACKUP_DIR/670pass-<timestamp>.tar.gz.gpg (+ .sha256), and $BACKUP_DIR/status/status.json which
# the dashboard "Backup Health" widget reads. The archive is encrypted with the passphrase in
# BACKUP_PASSPHRASE_FILE because it contains personal data AND the MASTER_KEY.
set -Eeuo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

VERIFY=true
while (($#)); do
  case "$1" in
    --no-verify) VERIFY=false; shift ;;
    --quiet) exec >/dev/null; shift ;;
    -h | --help) sed -n '2,9p' "$0"; exit 0 ;;
    *) die "Unknown option: $1" ;;
  esac
done

require_cmd docker tar gzip sha256sum date
BACKUP_DIR="$(env_get BACKUP_DIR /var/backups/670pass)"
PASSPHRASE_FILE="$(env_get BACKUP_PASSPHRASE_FILE /etc/670pass/backup.passphrase)"
ALLOW_PLAIN="$(env_get ALLOW_UNENCRYPTED_BACKUP false)"
RETENTION_DAYS="$(env_get BACKUP_RETENTION_DAYS 30)"
COPY_DIR="$(env_get BACKUP_COPY_DIR)"
RSYNC_TARGET="$(env_get BACKUP_RSYNC_TARGET)"
PG_USER="$(env_get POSTGRES_USER pass670)"
PG_DB="$(env_get POSTGRES_DB pass670)"
PG_IMAGE="$(env_get POSTGRES_IMAGE postgres:16-bookworm)"
BUCKET="$(env_get MINIO_BUCKET 670pass)"
MINIO_KEY="$(env_get MINIO_ACCESS_KEY)"
MINIO_SECRET="$(env_get MINIO_SECRET_KEY)"
STORAGE_DRIVER="$(env_get STORAGE_DRIVER fs)"
# Only for STORAGE_DRIVER=minio: an image that contains the `mc` client (MinIO no longer publishes one).
MC_IMAGE="${MC_IMAGE:-$(env_get MC_IMAGE minio/mc:set-MC_IMAGE-in-env)}"
PROJECT="670pass"
HELPER_IMAGE="${BACKUP_HELPER_IMAGE:-alpine:3.20}"
NETWORK="${PROJECT}_data"
STATUS_DIR="$BACKUP_DIR/status"
STATUS_FILE="$STATUS_DIR/status.json"

ENCRYPT=true
if [[ ! -s "$PASSPHRASE_FILE" ]]; then
  if [[ "$ALLOW_PLAIN" == "true" ]]; then ENCRYPT=false; else
    die "Backup passphrase file '$PASSPHRASE_FILE' is missing. Run scripts/init-backup-key.sh (or set ALLOW_UNENCRYPTED_BACKUP=true, not recommended)."
  fi
fi
$ENCRYPT && require_cmd gpg

mkdir -p "$STATUS_DIR"
chmod 700 "$BACKUP_DIR" 2>/dev/null || true
chmod 755 "$STATUS_DIR" 2>/dev/null || true

STAMP="$(date '+%Y%m%d-%H%M%S')"
TMP="$BACKUP_DIR/.tmp-$STAMP"
LOCK="$BACKUP_DIR/.lock"
STAGE_VOLUME="670pass_backup_stage_$STAMP"
ARCHIVE=""
MESSAGE=""
# shellcheck disable=SC2034  # read by on_error (trap) when a step fails
STEP="starting"

write_status() { # write_status ok|failed [size] [integrity] [file] [message]
  local st="$1" size="${2:-}" integ="${3:-}" file="${4:-}" msg="${5:-}"
  {
    printf '{"status":"%s","timestamp":"%s"' "$st" "$(iso_now)"
    [[ -n "$size" ]] && printf ',"sizeBytes":%s' "$size"
    [[ -n "$integ" ]] && printf ',"integrity":"%s"' "$integ"
    [[ -n "$file" ]] && printf ',"file":"%s"' "$(basename "$file")"
    if [[ -n "$msg" ]]; then
      msg="${msg//\\/\\\\}"; msg="${msg//\"/\\\"}"; msg="${msg//$'\n'/ }"
      printf ',"message":"%s"' "${msg:0:480}"
    fi
    printf '}\n'
  } >"$STATUS_FILE.tmp"
  chmod 644 "$STATUS_FILE.tmp"
  mv -f "$STATUS_FILE.tmp" "$STATUS_FILE"
}

cleanup() {
  rm -rf "$TMP"
  docker volume rm -f "$STAGE_VOLUME" >/dev/null 2>&1 || true
  rm -rf "$LOCK"
}
on_error() {
  local code=$?
  warn "Backup FAILED (exit $code)${MESSAGE:+: $MESSAGE}"
  [[ -n "$ARCHIVE" ]] && rm -f "$ARCHIVE" "$ARCHIVE.sha256"
  write_status failed "" "" "" "${MESSAGE:-backup failed at step '${STEP:-unknown}'}" || true
  cleanup
  exit "$code"
}
# ── lock (portable: mkdir is atomic) ─────────────────────────────────────────
if ! mkdir "$LOCK" 2>/dev/null; then
  if [[ -f "$LOCK/pid" ]] && kill -0 "$(cat "$LOCK/pid")" 2>/dev/null; then die "Another backup is running (pid $(cat "$LOCK/pid"))."; fi
  warn "Removing a stale lock."
  rm -rf "$LOCK"; mkdir "$LOCK"
fi
echo $$ >"$LOCK/pid"
# From here on the lock is ours: clean up (and report) on every exit path.
trap on_error ERR
trap cleanup EXIT
mkdir -p "$TMP"
chmod 700 "$TMP"

# ── 1. database ──────────────────────────────────────────────────────────────
STEP="database dump"
info "Dumping PostgreSQL ($PG_DB)…"
compose exec -T postgres pg_dump -U "$PG_USER" -d "$PG_DB" --format=custom --no-owner --compress=6 >"$TMP/db.dump"
[[ -s "$TMP/db.dump" ]] || { MESSAGE="pg_dump produced an empty file"; false; }

# ── 2. object storage (portraits, signatures, artwork — already encrypted by the API) ───
STEP="object storage"
if [[ "$STORAGE_DRIVER" == "minio" ]]; then
  info "Copying object storage (S3 bucket $BUCKET)…"
  docker volume create "$STAGE_VOLUME" >/dev/null
  docker run --rm --network "$NETWORK" -e "MC_HOST_local=http://${MINIO_KEY}:${MINIO_SECRET}@minio:9000" \
    -v "$STAGE_VOLUME:/stage" "$MC_IMAGE" mirror --quiet --overwrite "local/$BUCKET" /stage/objects >/dev/null \
    || { MESSAGE="could not copy the S3 bucket"; false; }
  docker run --rm -v "$STAGE_VOLUME:/stage:ro" "$HELPER_IMAGE" sh -c 'mkdir -p /stage/objects && tar -C /stage -cf - objects' >"$TMP/objects.tar"
  docker volume rm -f "$STAGE_VOLUME" >/dev/null
else
  info "Archiving object storage (volume ${PROJECT}_objects)…"
  # Files are written atomically (temp + rename) and are write-once ciphertext: a live copy is consistent.
  docker run --rm -v "${PROJECT}_objects:/stage/objects:ro" "$HELPER_IMAGE" tar -C /stage -cf - objects >"$TMP/objects.tar" \
    || { MESSAGE="could not archive the objects volume"; false; }
fi

# ── 3. configuration and secrets ─────────────────────────────────────────────
STEP="configuration"
info "Collecting configuration…"
CONF_ITEMS=(.env)
[[ -d "$DEPLOY_DIR/config" ]] && CONF_ITEMS+=(config)
TLS_PATH="$(env_get TLS_DIR ./certs)"
if [[ "$TLS_PATH" == ./* && -d "$DEPLOY_DIR/${TLS_PATH#./}" ]]; then CONF_ITEMS+=("${TLS_PATH#./}"); fi
tar --force-local -C "$DEPLOY_DIR" -cf "$TMP/config.tar" "${CONF_ITEMS[@]}"

# ── 4. manifest ──────────────────────────────────────────────────────────────
STEP="manifest"
MASTER_FP="$(env_get MASTER_KEY | sha256sum | cut -d' ' -f1)"
cat >"$TMP/manifest.json" <<EOF
{
  "format": 1,
  "createdAt": "$(iso_now)",
  "host": "$(hostname)",
  "version": "$(env_get PASS670_VERSION local)",
  "database": "$PG_DB",
  "storageDriver": "$STORAGE_DRIVER",
  "bucket": "$BUCKET",
  "masterKeySha256": "$MASTER_FP",
  "encrypted": $ENCRYPT,
  "components": {
    "db.dump": "$(sha256sum "$TMP/db.dump" | cut -d' ' -f1)",
    "objects.tar": "$(sha256sum "$TMP/objects.tar" | cut -d' ' -f1)",
    "config.tar": "$(sha256sum "$TMP/config.tar" | cut -d' ' -f1)"
  }
}
EOF

# ── 5. bundle (+ encrypt) ────────────────────────────────────────────────────
STEP="packaging"
if $ENCRYPT; then ARCHIVE="$BACKUP_DIR/670pass-$STAMP.tar.gz.gpg"; else ARCHIVE="$BACKUP_DIR/670pass-$STAMP.tar.gz"; fi
if $ENCRYPT; then info "Packaging and encrypting → $(basename "$ARCHIVE")"; else info "Packaging → $(basename "$ARCHIVE")"; fi
umask 077
if $ENCRYPT; then
  tar -C "$TMP" -czf - . | gpg --batch --yes --quiet --pinentry-mode loopback --symmetric --cipher-algo AES256 \
    --passphrase-file "$PASSPHRASE_FILE" -o "$ARCHIVE"
else
  warn "Writing an UNENCRYPTED backup (ALLOW_UNENCRYPTED_BACKUP=true)."
  tar --force-local -C "$TMP" -czf "$ARCHIVE" .
fi
(cd "$BACKUP_DIR" && sha256sum "$(basename "$ARCHIVE")" >"$(basename "$ARCHIVE").sha256")
SIZE="$(stat -c %s "$ARCHIVE")"
rm -rf "$TMP"

# ── 6. integrity check ───────────────────────────────────────────────────────
INTEGRITY="unverified"
if $VERIFY; then
  STEP="verification"
  info "Verifying the archive (decrypt, list, pg_restore --list)…"
  stream() { if $ENCRYPT; then gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$PASSPHRASE_FILE" -d "$ARCHIVE"; else cat "$ARCHIVE"; fi; }
  stream | tar -tzf - >/dev/null || { MESSAGE="archive cannot be read back"; false; }
  entries="$(stream | tar -xzOf - ./db.dump | docker run --rm -i "$PG_IMAGE" pg_restore --list | grep -c . || true)"
  [[ "${entries:-0}" -gt 20 ]] || { MESSAGE="database dump looks empty (${entries:-0} entries)"; false; }
  INTEGRITY="verified"
fi

# ── 7. extra copies ──────────────────────────────────────────────────────────
STEP="copies"
if [[ -n "$COPY_DIR" ]]; then
  if mkdir -p "$COPY_DIR" && cp -f "$ARCHIVE" "$ARCHIVE.sha256" "$COPY_DIR/"; then
    info "Copied to $COPY_DIR"
  else
    warn "Could not copy to $COPY_DIR"
  fi
fi
if [[ -n "$RSYNC_TARGET" ]]; then
  require_cmd rsync
  if rsync -a "$ARCHIVE" "$ARCHIVE.sha256" "$RSYNC_TARGET"; then
    info "Synced to $RSYNC_TARGET"
  else
    warn "rsync to $RSYNC_TARGET failed"
  fi
fi

# ── 8. retention (always keep the newest three) ──────────────────────────────
# shellcheck disable=SC2034  # read by on_error
STEP="retention"
mapfile -t all < <(find "$BACKUP_DIR" -maxdepth 1 -name '670pass-*.tar.gz*' ! -name '*.sha256' -printf '%T@ %p\n' | sort -rn | cut -d' ' -f2-)
for ((i = 3; i < ${#all[@]}; i++)); do
  if [[ -n "$(find "${all[i]}" -mtime "+$RETENTION_DAYS" 2>/dev/null)" ]]; then
    rm -f "${all[i]}" "${all[i]}.sha256" && info "Removed old backup $(basename "${all[i]}")"
  fi
done

write_status ok "$SIZE" "$INTEGRITY" "$ARCHIVE" ""
trap - ERR
ok "Backup complete: $(basename "$ARCHIVE") ($(human_size "$SIZE"), integrity: $INTEGRITY)"
