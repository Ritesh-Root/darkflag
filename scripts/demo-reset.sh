#!/usr/bin/env bash
# Put the demo back to its starting state before a recording take:
#   bulk_export OFF in Production and Sandbox, original description, no sec_guard_* flags,
#   back on main with no darkflag/* branches, no .darkflag/ state.
# Touches only the project in flagsmith.json and this repository.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
# The legacy 40-hex user token in some shells is rejected by CLI v2; use the keychain login.
[[ "${FLAGSMITH_API_KEY:-}" =~ ^[0-9a-fA-F]{40}$ ]] && unset FLAGSMITH_API_KEY
fs() { flagsmith "$@" --no-input --yes >/dev/null; }

for env in "$DARKFLAG_PROD_ENV" "$DARKFLAG_SANDBOX_ENV"; do fs flag disable bulk_export -e "$env"; done
fs feature update bulk_export --description "Ops bulk customer export (in development)"
for f in $(flagsmith feature list --no-input --json --jq '.[].name' 2>/dev/null | grep '^sec_guard_' || true); do
  fs feature delete "$f"; echo "deleted flag $f"
done

git switch -q main
git checkout -q -- demo/app.js
for b in $(git branch --format='%(refname:short)' | grep '^darkflag/' || true); do git branch -q -D "$b"; echo "deleted branch $b"; done
rm -rf .darkflag
echo "demo reset: bulk_export OFF everywhere, no kill-switch flags, clean main"
