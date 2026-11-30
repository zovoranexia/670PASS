#!/usr/bin/env bash
# Host hardening for the 670PASS server: firewall, SSH, fail2ban, automatic security updates.
# Idempotent. Run as root AFTER you have confirmed you can log in with an SSH key.
#
#   sudo ./scripts/harden-host.sh [--ssh-from <cidr>] [--skip-ssh]
#
#   --ssh-from  only this network may reach SSH (default: anywhere), e.g. 10.0.0.0/8
#   --skip-ssh  leave sshd_config alone (the firewall still applies)
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

SSH_FROM=""
SKIP_SSH=false
while (($#)); do
  case "$1" in
    --ssh-from) SSH_FROM="${2:?--ssh-from needs a CIDR}"; shift 2 ;;
    --skip-ssh) SKIP_SSH=true; shift ;;
    -h | --help) sed -n '2,9p' "$0"; exit 0 ;;
    *) die "Unknown option: $1" ;;
  esac
done
[[ "$(id -u)" -eq 0 ]] || die "Run as root: sudo $0"
require_cmd ufw

HTTP_PORT="$(env_get HTTP_PORT 80)"
HTTPS_PORT="$(env_get HTTPS_PORT 443)"

# ── firewall ─────────────────────────────────────────────────────────────────
info "Configuring the firewall (ufw)…"
ufw --force reset >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
if [[ -n "$SSH_FROM" ]]; then ufw allow from "$SSH_FROM" to any port 22 proto tcp comment 'ssh (admin network)' >/dev/null
else ufw limit 22/tcp comment 'ssh (rate limited)' >/dev/null; fi
ufw allow "${HTTP_PORT}/tcp" comment '670PASS http (redirects to https)' >/dev/null
ufw allow "${HTTPS_PORT}/tcp" comment '670PASS https' >/dev/null
ufw --force enable >/dev/null
ok "Firewall active: SSH${SSH_FROM:+ from $SSH_FROM}, ${HTTP_PORT}, ${HTTPS_PORT}"
warn "Docker publishes container ports itself and bypasses ufw: only nginx publishes ports in this stack — keep it that way."

# ── SSH ──────────────────────────────────────────────────────────────────────
if [[ "$SKIP_SSH" != true ]]; then
  KEYS_OK=false
  for home in /root /home/*; do [[ -s "$home/.ssh/authorized_keys" ]] && KEYS_OK=true; done
  if [[ "$KEYS_OK" != true ]]; then
    warn "No authorized_keys found for any user: NOT disabling password login (you would lock yourself out). Add a key, then re-run."
  elif [[ -d /etc/ssh/sshd_config.d ]]; then
    install -m 644 "$DEPLOY_DIR/host/sshd-670pass.conf" /etc/ssh/sshd_config.d/90-670pass.conf
    if sshd -t; then
      systemctl reload ssh 2>/dev/null || systemctl reload sshd
      ok "SSH hardened: keys only, no root login"
    else
      rm -f /etc/ssh/sshd_config.d/90-670pass.conf
      warn "sshd rejected the hardening file; it was removed."
    fi
  fi
fi

# ── fail2ban ─────────────────────────────────────────────────────────────────
if command -v fail2ban-client >/dev/null 2>&1; then
  install -m 644 "$DEPLOY_DIR/host/fail2ban-jail.local" /etc/fail2ban/jail.d/670pass.local
  systemctl enable --now fail2ban >/dev/null 2>&1 && systemctl restart fail2ban
  ok "fail2ban active (sshd + recidive)"
fi

# ── automatic security updates ───────────────────────────────────────────────
if [[ -d /etc/apt/apt.conf.d ]]; then
  install -m 644 "$DEPLOY_DIR/host/20auto-upgrades" /etc/apt/apt.conf.d/20auto-upgrades
  install -m 644 "$DEPLOY_DIR/host/52unattended-upgrades-670pass" /etc/apt/apt.conf.d/52unattended-upgrades-670pass
  ok "Unattended security updates enabled (reboot window 03:30 Dili, never with users logged in)"
fi

echo
ok "Hardening finished. Also recommended: full-disk encryption (LUKS) chosen at OS install, and a UPS."
