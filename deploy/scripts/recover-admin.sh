#!/usr/bin/env bash
# Break-glass recovery of a locked-out administrator (needs shell access to the server).
#   ./scripts/recover-admin.sh <username> [--reset-mfa]
# Sets a new random password (printed once; must be changed at next sign-in), re-activates the account,
# ends its sessions, clears its lock-out, and with --reset-mfa removes the second factor.
# The action is recorded in the audit log as "system:recovery".
set -Eeuo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_cmd docker
[[ $# -ge 1 ]] || die "Usage: recover-admin.sh <username> [--reset-mfa]"
compose up -d postgres redis >/dev/null
compose run --rm --no-deps -T migrate node dist/seed/recover-admin.js "$@"
