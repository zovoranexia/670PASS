#!/usr/bin/env bash
# Shared helpers for the 670PASS operations scripts. Source it, do not run it.
# shellcheck shell=bash

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$DEPLOY_DIR/.env}"
export TZ="${TZ:-Asia/Dili}"
# Git Bash on Windows rewrites "/stage"-style arguments into Windows paths; harmless no-op on Linux.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

if [[ -t 1 ]]; then
  C_RED=$'\033[31m' C_GREEN=$'\033[32m' C_YELLOW=$'\033[33m' C_DIM=$'\033[2m' C_OFF=$'\033[0m'
else
  C_RED='' C_GREEN='' C_YELLOW='' C_DIM='' C_OFF=''
fi

log()  { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
info() { log "${C_DIM}$*${C_OFF}"; }
ok()   { log "${C_GREEN}OK${C_OFF}  $*"; }
warn() { log "${C_YELLOW}WARN${C_OFF} $*" >&2; }
die()  { log "${C_RED}ERROR${C_OFF} $*" >&2; exit 1; }

require_cmd() {
  local c
  for c in "$@"; do command -v "$c" >/dev/null 2>&1 || die "'$c' is required but not installed."; done
}

# Reads KEY from .env WITHOUT sourcing it (values such as SMTP_FROM contain characters the shell would
# interpret). Surrounding single/double quotes are removed.
env_get() {
  local key="$1" default="${2:-}" line
  [[ -f "$ENV_FILE" ]] || { printf '%s' "$default"; return; }
  line="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 || true)"
  if [[ -z "$line" ]]; then printf '%s' "$default"; return; fi
  line="${line#*=}"
  line="${line%\"}"; line="${line#\"}"
  line="${line%\'}"; line="${line#\'}"
  printf '%s' "${line:-$default}"
}

# Host paths for docker.exe when the scripts run under Git Bash on Windows (development machines only);
# a no-op on Ubuntu.
native_path() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

compose() {
  local dir
  dir="$(native_path "$DEPLOY_DIR")"
  docker compose --project-directory "$dir" -f "$dir/docker-compose.yml" "$@"
}

# Waits until every container of the stack that defines a health check reports healthy.
wait_healthy() {
  local timeout="${1:-180}" waited=0 unhealthy
  while ((waited < timeout)); do
    # fields are '|'-separated because Health is empty for services without a health check
    unhealthy="$(compose ps --format '{{.Service}}|{{.Health}}|{{.State}}' 2>/dev/null \
      | awk -F'|' '$3 != "exited" && $2 != "healthy" {print $1}' | tr '\n' ' ')"
    if [[ -z "${unhealthy// /}" ]] && compose ps --status running --format '{{.Service}}' | grep -q '^api$'; then
      return 0
    fi
    sleep 3
    waited=$((waited + 3))
  done
  warn "Still not healthy after ${timeout}s: ${unhealthy:-unknown}"
  return 1
}

# ISO-8601 timestamp with the Asia/Dili offset (+09:00), as the dashboard expects.
iso_now() { date '+%Y-%m-%dT%H:%M:%S%:z'; }

human_size() {
  local bytes="$1"
  awk -v b="$bytes" 'BEGIN { split("B KB MB GB TB", u); i = 1; while (b >= 1024 && i < 5) { b /= 1024; i++ } printf "%.1f %s", b, u[i] }'
}
