"""Create a one-file installer from the reviewed git tree, with no local state."""
import base64
import gzip
import hashlib
import io
from pathlib import Path
import subprocess
import sys
import tarfile

root = Path(__file__).resolve().parents[1]
if len(sys.argv) != 2:
    raise SystemExit("Usage: python3 scripts/package-one-line.py OUTPUT.sh")
dest = Path(sys.argv[1]).resolve()
rev = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root).decode().strip()
source = subprocess.check_output(["git", "archive", "--format=tar", rev], cwd=root)
payload = io.BytesIO()
with tarfile.open(fileobj=io.BytesIO(source), mode="r:") as source_tar, tarfile.open(fileobj=payload, mode="w") as out:
    for entry in source_tar:
        path = Path(entry.name)
        if not entry.isfile() or path.parts[0] in {".github", ".git", ".local-dev"}:
            continue
        if path.name == "AGENTS.md" or path.name.startswith(".env") or path.suffix in {".db", ".log", ".pem", ".key", ".ovpn", ".sqlite"}:
            continue
        if path.is_absolute() or ".." in path.parts:
            raise ValueError(entry.name)
        out.addfile(entry, source_tar.extractfile(entry))
data = gzip.compress(payload.getvalue(), compresslevel=6, mtime=0)
digest = hashlib.sha256(data).hexdigest()
script = r"""#!/usr/bin/env bash
set -euo pipefail
umask 077
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
mkdir "$stage/app"
sed '1,/^__PV_SOURCE__$/d' "$0" | base64 -d >"$stage/src.tgz"
printf '%s  %s\n' '__DIGEST__' "$stage/src.tgz" | sha256sum --check --status || { echo "Installer integrity error" >&2; exit 1; }
tar --no-same-owner -xzf "$stage/src.tgz" -C "$stage/app"
bash -n "$stage/app/install.sh"
test -s "$stage/app/src/lib/openvpn-meter-wasm.ts"
test -s "$stage/app/native/openvpn/main.go"
test -s "$stage/app/src/app/api/reseller/openvpn/route.ts"
if [[ "${1:-}" == --check ]]; then
  printf 'PVNetwork __REV__ payload verified\n'
  exit 0
fi
export PVNET_INSTALL_SOURCE="$stage/app"
bash "$PVNET_INSTALL_SOURCE/install.sh" "$@"
exit 0
__PV_SOURCE__
"""
dest.write_bytes(script.replace("__DIGEST__", digest).replace("__REV__", rev).encode() + base64.encodebytes(data))
print(dest.name, rev, hashlib.sha256(dest.read_bytes()).hexdigest())
