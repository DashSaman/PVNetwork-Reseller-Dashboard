#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
README="$ROOT/README.md"
fail(){ echo "FAIL: $*" >&2; exit 1; }
grep -F 'bash <(curl -fsSL https://raw.githubusercontent.com/DashSaman/PVNetwork-Reseller-Dashboard/main/install.sh)' "$README" >/dev/null || fail "one-line command missing"
grep -F '/opt/pv-reseller' "$README" >/dev/null || fail "new install path missing"
grep -Fi 'does not install 3x-ui, Xray, or Caddy' "$README" >/dev/null || fail "dashboard-only guarantee missing"
grep -F 'Full (strict)' "$README" >/dev/null || fail "Cloudflare strict TLS guidance missing"
grep -Fi 'external 3x-ui' "$README" >/dev/null || fail "external 3x-ui connection docs missing"
for page in "$README" "$ROOT/README.fa.md" "$ROOT/docs/openvpn-reseller.md" "$ROOT/docs/openvpn-reseller.fa.md"; do
  grep -F 'bash <(curl -fsSL https://raw.githubusercontent.com/DashSaman/PVNetwork-Reseller-Dashboard/main/install.sh)' "$page" >/dev/null || fail "missing install command in $page"
  grep -F 'sudo -i' "$page" >/dev/null || fail "missing root shell instructions in $page"
  grep -F 'OpenVPN' "$page" >/dev/null || fail "missing OpenVPN instructions in $page"
done
for language in '' '.fa'; do
  grep -F "docs/openvpn-reseller$language.md" "$ROOT/README$language.md" >/dev/null || fail "missing guide link"
  for img in ov-admin.png ov-inline.png ov-seller.png; do
    test -s "$ROOT/docs/screenshots/$img" || fail "missing $img"
    grep -F "screenshots/$img" "$ROOT/docs/openvpn-reseller$language.md" >/dev/null || fail "missing screenshot reference"
  done
done
echo 'PASS: README documents dashboard-only deployment and OpenVPN in both languages'
