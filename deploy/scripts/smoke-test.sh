#!/usr/bin/env bash
# Post-install self-test of the running stack, from the server itself. Exit code 0 = everything passed.
#   ./scripts/smoke-test.sh
# Checks: HTTPS answers with the web app, the API is healthy through nginx, plain HTTP redirects,
# unknown host names are refused, security headers are present, Socket.IO handshakes work (polling),
# credentials endpoints are reachable, and the databases are NOT published on the host.
set -uo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_cmd curl docker

SERVER="$(env_get SERVER_NAME localhost)"
HTTP_PORT="$(env_get HTTP_PORT 80)"
HTTPS_PORT="$(env_get HTTPS_PORT 443)"
RESOLVE=(--resolve "${SERVER}:${HTTPS_PORT}:127.0.0.1" --resolve "${SERVER}:${HTTP_PORT}:127.0.0.1")
BASE="https://${SERVER}:${HTTPS_PORT}"
failures=0

check() { # check "<description>" <command that succeeds when OK…>
  local description="$1"
  shift
  if "$@" >/dev/null 2>&1; then ok "$description"; else warn "FAILED: $description"; failures=$((failures + 1)); fi
}
curl_s() { curl -ksS --max-time 15 "${RESOLVE[@]}" "$@"; }
# Capture first, then match: `curl | grep -q` can die of SIGPIPE under pipefail when grep exits early.
body_contains() { local needle="$1" out; shift; out="$(curl_s "$@")" && [[ "$out" == *"$needle"* ]]; }
status_is() { local want="$1"; shift; [[ "$(curl_s -o /dev/null -w '%{http_code}' "$@")" == "$want" ]]; }
header_present() { local header="$1" out; shift; out="$(curl_s -I "$@")" && grep -qi "^${header}:" <<<"$out"; }
server_header_hides_version() { local out; out="$(curl_s -I "$1")" && ! grep -Eqi '^server:.*[0-9][.][0-9]' <<<"$out"; }

check "Sign-in page is served over HTTPS" status_is 200 "$BASE/login"
check "API health is ok through nginx (database, cache, storage)" body_contains '"status":"ok"' "$BASE/api/v1/health"
check "HTTP redirects to HTTPS" bash -c "[[ \"\$(curl -sS --max-time 15 --resolve '${SERVER}:${HTTP_PORT}:127.0.0.1' -o /dev/null -w '%{http_code}' http://${SERVER}:${HTTP_PORT}/)\" == 308 ]]"
check "Unknown host names are refused" bash -c "! curl -ksS --max-time 10 -o /dev/null --resolve 'evil.example:${HTTPS_PORT}:127.0.0.1' https://evil.example:${HTTPS_PORT}/ 2>/dev/null"
check "HSTS header is set" header_present strict-transport-security "$BASE/login"
check "X-Content-Type-Options header is set" header_present x-content-type-options "$BASE/api/v1/health"
check "Server version is not disclosed" server_header_hides_version "$BASE/login"
check "Socket.IO handshake works (/live)" body_contains '"sid"' "$BASE/socket.io/?EIO=4&transport=polling"
check "Protected API refuses anonymous callers" status_is 401 "$BASE/api/v1/auth/me"
check "Credentials endpoint answers (bad login -> 401, not 5xx)" bash -c "[[ \"\$(curl -ksS --max-time 15 --resolve '${SERVER}:${HTTPS_PORT}:127.0.0.1' -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{\"username\":\"smoke-test\",\"password\":\"x\"}' '$BASE/api/v1/auth/login')\" =~ ^(400|401|429)$ ]]"

# Judge by what THIS stack publishes (other software on the host may legitimately use these ports).
not_published() { local out; out="$(compose ps "$1" --format '{{.Ports}}' 2>/dev/null)" && [[ "$out" != *"->"* ]]; }
for service in postgres redis; do
  check "$service publishes no port on the host" not_published "$service"
done

no_bad_state() { ! compose ps --format '{{.State}}' | grep -Eiq 'restarting|dead|paused'; }
check "Every container is running or finished cleanly" no_bad_state

echo
if ((failures == 0)); then ok "Smoke test passed."; else warn "$failures check(s) failed."; fi
exit $((failures > 0))
