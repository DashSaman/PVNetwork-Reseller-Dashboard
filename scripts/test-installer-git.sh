#!/usr/bin/env bash
# Only local, temporary Git repositories. Never call main(), Docker or a network service.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf -- "$TMP"' EXIT
INSTALL_DIR="$TMP/install"
PVNET_INSTALLER_LIB_ONLY=1 source "$ROOT/install.sh"
unset PVNET_INSTALL_SOURCE
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_ALLOW_PROTOCOL=file
export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@localhost
export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@localhost
git init -q -b main "$TMP/upstream"
REPO_URL="file://$TMP/upstream"
publish() {
  printf '%s\n' "$1" > "$TMP/upstream/version"
  git -C "$TMP/upstream" add version
  git -C "$TMP/upstream" commit -qm "$1"
}
publish first
sync_repository
test "$(cat "$REPO_DIR/version")" = first
test "$(git -C "$REPO_DIR" rev-parse --is-shallow-repository)" = true
publish second
# Simulate the interrupted update previously created by an extra depth-one fetch.
git -C "$REPO_DIR" fetch -q --depth 1 origin main
publish third
sync_repository
test "$(cat "$REPO_DIR/version")" = third
publish fourth
sync_repository
test "$(cat "$REPO_DIR/version")" = fourth
printf 'operator edit\n' > "$REPO_DIR/version"
if (sync_repository) >/dev/null 2>&1; then exit 1; fi
test "$(cat "$REPO_DIR/version")" = "operator edit"
git -C "$REPO_DIR" commit -qam 'operator commit'
publish fifth
if (sync_repository) >/dev/null 2>&1; then exit 1; fi
test "$(cat "$REPO_DIR/version")" = "operator edit"
echo 'PASS: fresh clone, shallow repair, update, dirty tree and diverged history'
