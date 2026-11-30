#!/usr/bin/env bash
# Prepares an Ubuntu Server (26.04 LTS) for 670PASS: packages, Docker Engine, time zone/NTP, kernel
# settings, systemd units. Run as root, once, from the deploy/ directory of the release.
#
#   sudo ./scripts/install-host.sh [--offline] [--force]
#
#   --offline  skip apt/Docker downloads (Docker and the packages must already be installed;
#              load images with scripts/load-images.sh)
#   --force    continue on an Ubuntu release other than 26.04
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

OFFLINE=false
FORCE=false
while (($#)); do
  case "$1" in
    --offline) OFFLINE=true; shift ;;
    --force) FORCE=true; shift ;;
    -h | --help) sed -n '2,10p' "$0"; exit 0 ;;
    *) die "Unknown option: $1" ;;
  esac
done

[[ "$(id -u)" -eq 0 ]] || die "Run as root: sudo $0"
[[ -r /etc/os-release ]] || die "Cannot read /etc/os-release — is this Ubuntu?"
# shellcheck disable=SC1091
source /etc/os-release
if [[ "${ID:-}" != "ubuntu" ]]; then die "This installer targets Ubuntu Server (found '${ID:-unknown}')."; fi
if [[ "${VERSION_ID:-}" != "26.04" && "$FORCE" != true ]]; then
  die "Ubuntu ${VERSION_ID:-?} found; 670PASS is validated on 26.04 LTS. Re-run with --force to continue anyway."
fi

export DEBIAN_FRONTEND=noninteractive

# ── packages ─────────────────────────────────────────────────────────────────
if [[ "$OFFLINE" != true ]]; then
  info "Installing base packages…"
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg openssl rsync jq chrony ufw fail2ban unattended-upgrades apt-listchanges
fi
for c in curl openssl gpg; do require_cmd "$c"; done

# ── Docker Engine + Compose v2 ───────────────────────────────────────────────
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  [[ "$OFFLINE" != true ]] || die "Docker with the compose plugin is not installed and --offline was given."
  CODENAME="${VERSION_CODENAME:-}"
  if [[ -n "$CODENAME" ]] && curl -fsI "https://download.docker.com/linux/ubuntu/dists/${CODENAME}/Release" >/dev/null 2>&1; then
    info "Installing Docker Engine from Docker's apt repository ($CODENAME)…"
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${CODENAME} stable" \
      >/etc/apt/sources.list.d/docker.list
    apt-get update -qq
    apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  else
    warn "Docker's repository has no '${CODENAME:-?}' suite yet; using Ubuntu's own packages."
    apt-get install -y -qq docker.io docker-compose-v2
  fi
fi
systemctl enable --now docker >/dev/null

# Docker daemon: log rotation, live-restore. An existing daemon.json is never overwritten.
if [[ ! -f /etc/docker/daemon.json ]]; then
  install -m 644 "$DEPLOY_DIR/host/docker-daemon.json" /etc/docker/daemon.json
  systemctl restart docker
  ok "Installed /etc/docker/daemon.json"
else
  warn "/etc/docker/daemon.json exists; merge $DEPLOY_DIR/host/docker-daemon.json by hand if you want log rotation + live-restore."
fi

# ── time: Asia/Dili + NTP (TOTP codes and token expiry depend on an accurate clock) ──
timedatectl set-timezone Asia/Dili
systemctl enable --now chrony >/dev/null 2>&1 || true
ok "Time zone Asia/Dili, NTP via chrony"

# ── kernel settings ──────────────────────────────────────────────────────────
install -m 644 "$DEPLOY_DIR/host/sysctl-670pass.conf" /etc/sysctl.d/90-670pass.conf
sysctl --system >/dev/null
ok "Kernel settings applied"

# ── systemd units ────────────────────────────────────────────────────────────
for unit in 670pass.service 670pass-backup.service 670pass-backup.timer 670pass-verify-backup.service 670pass-verify-backup.timer; do
  sed "s|@DEPLOY_DIR@|$DEPLOY_DIR|g" "$DEPLOY_DIR/systemd/$unit" >"/etc/systemd/system/$unit"
done
systemctl daemon-reload
if [[ -f "$ENV_FILE" ]]; then
  systemctl enable 670pass.service 670pass-backup.timer 670pass-verify-backup.timer >/dev/null
  systemctl start 670pass-backup.timer 670pass-verify-backup.timer
  ok "systemd: stack starts at boot; backup 02:00 daily, restore drill monthly"
else
  warn "No .env yet: run scripts/init-env.sh, then: systemctl enable --now 670pass.service 670pass-backup.timer 670pass-verify-backup.timer"
fi

cat <<EOF

${C_GREEN}Host prepared.${C_OFF} Next:
  1. sudo ./scripts/init-env.sh --server-name <dns-name>
  2. sudo ./scripts/init-backup-key.sh
  3. ./scripts/gen-selfsigned.sh            (or place your certificate in certs/)
  4. docker compose up -d --build           (or: scripts/load-images.sh, then docker compose up -d)
  5. sudo ./scripts/harden-host.sh          (firewall, SSH, fail2ban, automatic updates)
EOF
