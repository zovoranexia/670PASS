#!/usr/bin/env bash
# One-screen health report: containers, public endpoint, certificate, disk, last backup, print agents.
#   ./scripts/status.sh
set -uo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_cmd docker curl

SERVER="$(env_get SERVER_NAME localhost)"
HTTPS_PORT="$(env_get HTTPS_PORT 443)"
BACKUP_DIR="$(env_get BACKUP_DIR /var/backups/670pass)"
problems=0

echo "── containers ───────────────────────────────────────────"
compose ps --format 'table {{.Service}}\t{{.State}}\t{{.Status}}'

echo
echo "── endpoint ─────────────────────────────────────────────"
health="$(curl -ksS --max-time 8 --resolve "${SERVER}:${HTTPS_PORT}:127.0.0.1" "https://${SERVER}:${HTTPS_PORT}/api/v1/health" 2>&1)"
if [[ "$health" == *'"status":"ok"'* ]]; then ok "API health: $health"; else warn "API health: ${health:-no answer}"; problems=$((problems + 1)); fi

if command -v openssl >/dev/null 2>&1; then
  end="$(echo | openssl s_client -connect "127.0.0.1:${HTTPS_PORT}" -servername "$SERVER" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
  if [[ -n "$end" ]]; then
    days=$((($(date -d "$end" +%s) - $(date +%s)) / 86400))
    if ((days < 30)); then warn "TLS certificate expires in $days days ($end)"; problems=$((problems + 1)); else ok "TLS certificate valid for $days more days"; fi
  fi
fi

echo
echo "── disk ─────────────────────────────────────────────────"
df -h / "$BACKUP_DIR" 2>/dev/null | awk 'NR==1 || !seen[$1]++'
used="$(df --output=pcent / | tail -n 1 | tr -dc '0-9')"
if [[ -n "$used" && "$used" -ge 85 ]]; then warn "Root file system is ${used}% full"; problems=$((problems + 1)); fi

echo
echo "── last backup ──────────────────────────────────────────"
if [[ -f "$BACKUP_DIR/status/status.json" ]]; then
  cat "$BACKUP_DIR/status/status.json"
  ts="$(grep -o '"timestamp":"[^"]*"' "$BACKUP_DIR/status/status.json" | cut -d'"' -f4)"
  if [[ -n "$ts" ]] && (($(date +%s) - $(date -d "$ts" +%s) > 36 * 3600)); then warn "The last backup is older than 36 hours"; problems=$((problems + 1)); fi
  grep -q '"status":"failed"' "$BACKUP_DIR/status/status.json" && { warn "The last backup FAILED"; problems=$((problems + 1)); }
else
  warn "No backup has been made yet"; problems=$((problems + 1))
fi

echo
if ((problems == 0)); then ok "Everything looks fine."; else warn "$problems problem(s) found."; fi
exit $((problems > 0))
