#!/usr/bin/env bash
# Creates deploy/.env from .env.example with freshly generated secrets.
#   ./scripts/init-env.sh --server-name 670pass.ministry.local [--force]
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

SERVER_NAME_ARG=""
FORCE=false
while (($#)); do
  case "$1" in
    --server-name) SERVER_NAME_ARG="${2:?--server-name needs a value}"; shift 2 ;;
    --force) FORCE=true; shift ;;
    -h | --help) sed -n '2,3p' "$0"; exit 0 ;;
    *) die "Unknown option: $1" ;;
  esac
done

require_cmd openssl sed
[[ -f "$DEPLOY_DIR/.env.example" ]] || die ".env.example not found in $DEPLOY_DIR"
if [[ -f "$ENV_FILE" && "$FORCE" != true ]]; then
  die "$ENV_FILE already exists. Re-generating secrets would make existing data unreadable. Use --force only on a new installation."
fi

SERVER_NAME="${SERVER_NAME_ARG:-$(hostname -f 2>/dev/null || hostname)}"

hex() { openssl rand -hex "$1"; }
alnum() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c "$1"; }

POSTGRES_PASSWORD="$(hex 24)"
REDIS_PASSWORD="$(hex 24)"
MINIO_ACCESS_KEY="$(alnum 20)"
MINIO_SECRET_KEY="$(hex 20)"
MASTER_KEY="$(openssl rand -base64 32)"
JWT_ACCESS_SECRET="$(hex 32)"
# Meets the password policy (upper, lower, digit, symbol, >= 12); forced to change at first sign-in.
SEED_ADMIN_PASSWORD="$(alnum 16)aZ9#"

umask 077
cp "$DEPLOY_DIR/.env.example" "$ENV_FILE"

set_var() { # set_var KEY VALUE — values are generated from [A-Za-z0-9+/=.-] so sed is safe with '|'
  sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"
}
set_var SERVER_NAME "$SERVER_NAME"
set_var POSTGRES_PASSWORD "$POSTGRES_PASSWORD"
set_var REDIS_PASSWORD "$REDIS_PASSWORD"
set_var MINIO_ACCESS_KEY "$MINIO_ACCESS_KEY"
set_var MINIO_SECRET_KEY "$MINIO_SECRET_KEY"
set_var MASTER_KEY "$MASTER_KEY"
set_var JWT_ACCESS_SECRET "$JWT_ACCESS_SECRET"
set_var SEED_ADMIN_PASSWORD "$SEED_ADMIN_PASSWORD"
chmod 600 "$ENV_FILE"

mkdir -p "$DEPLOY_DIR/config" "$DEPLOY_DIR/certs"
[[ -f "$DEPLOY_DIR/config/license-public-keys.json" ]] || echo '{}' >"$DEPLOY_DIR/config/license-public-keys.json"

cat <<EOF

${C_GREEN}Created $ENV_FILE${C_OFF} (mode 600)

  Server name .......... $SERVER_NAME
  Admin user ........... $(env_get SEED_ADMIN_USERNAME admin)
  Admin password ....... $SEED_ADMIN_PASSWORD   (shown once; you must change it at first sign-in)

${C_YELLOW}Before you go on${C_OFF}
  1. Store a copy of MASTER_KEY OFFLINE (safe / password manager). Without it, data and backups
     cannot be decrypted:   grep '^MASTER_KEY=' $ENV_FILE
  2. Create the backup passphrase:   sudo ./scripts/init-backup-key.sh
  3. Provide a TLS certificate:      ./scripts/gen-selfsigned.sh   (or copy your own into ${DEPLOY_DIR}/certs)
  4. Start the system:               docker compose up -d --build

EOF
