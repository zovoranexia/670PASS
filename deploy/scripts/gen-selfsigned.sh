#!/usr/bin/env bash
# Generates a self-signed TLS certificate for a LAN installation (no internet / no public CA).
#   ./scripts/gen-selfsigned.sh [--name 670pass.ministry.local] [--ip 10.0.0.20 --ip 10.0.0.21] [--days 825] [--force]
# Browsers and Windows print agents must be told to trust it: import certs/fullchain.pem into the
# "Trusted Root Certification Authorities" store (or pin its SHA-256 in the agent — see the agent guide).
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

NAME="$(env_get SERVER_NAME)"
DAYS=825
FORCE=false
IPS=()
while (($#)); do
  case "$1" in
    --name) NAME="${2:?}"; shift 2 ;;
    --ip) IPS+=("${2:?}"); shift 2 ;;
    --days) DAYS="${2:?}"; shift 2 ;;
    --force) FORCE=true; shift ;;
    -h | --help) sed -n '2,5p' "$0"; exit 0 ;;
    *) die "Unknown option: $1" ;;
  esac
done
[[ -n "$NAME" ]] || die "No server name: pass --name or run init-env.sh first."
require_cmd openssl

CERT_DIR="$(env_get TLS_DIR "$DEPLOY_DIR/certs")"
[[ "$CERT_DIR" = /* ]] || CERT_DIR="$DEPLOY_DIR/${CERT_DIR#./}"
mkdir -p "$CERT_DIR"
if [[ -f "$CERT_DIR/fullchain.pem" && "$FORCE" != true ]]; then
  die "$CERT_DIR/fullchain.pem exists. Use --force to replace it."
fi

if [[ "$NAME" =~ ^[0-9.]+$ ]]; then SAN="IP:${NAME},DNS:localhost,IP:127.0.0.1"
elif [[ "$NAME" == "localhost" ]]; then SAN="DNS:localhost,IP:127.0.0.1"
else SAN="DNS:${NAME},DNS:localhost,IP:127.0.0.1"; fi
for ip in "${IPS[@]:-}"; do [[ -n "$ip" ]] && SAN+=",IP:${ip}"; done

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cat >"$TMP/openssl.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = ${NAME}
O = 670PASS
[ext]
subjectAltName = ${SAN}
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
EOF

openssl ecparam -name prime256v1 -genkey -noout -out "$TMP/privkey.pem"
openssl req -x509 -new -key "$TMP/privkey.pem" -sha256 -days "$DAYS" -config "$TMP/openssl.cnf" -out "$TMP/fullchain.pem"

install -m 644 "$TMP/fullchain.pem" "$CERT_DIR/fullchain.pem"
# nginx-unprivileged runs as uid/gid 101: give that group read access, nobody else.
if chgrp 101 "$TMP/privkey.pem" 2>/dev/null; then
  install -m 640 -g 101 "$TMP/privkey.pem" "$CERT_DIR/privkey.pem"
else
  warn "Cannot change the key's group (not root); making it world-readable on this host. Run as root in production."
  install -m 644 "$TMP/privkey.pem" "$CERT_DIR/privkey.pem"
fi

ok "Wrote $CERT_DIR/fullchain.pem and privkey.pem (valid ${DAYS} days)"
echo "SHA-256 fingerprint (for agent pinning):"
openssl x509 -in "$CERT_DIR/fullchain.pem" -noout -fingerprint -sha256 | sed 's/^.*=//'
echo "Subject alternative names: ${SAN}"
