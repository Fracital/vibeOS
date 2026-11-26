#!/bin/bash
set -eu
[[ -n "${DISPLAY:-}" && ! "$DISPLAY" =~ ^:10(\.0)?$ ]] || { echo 'Use a private Xvfb display' >&2; exit 1; }
fixture="$(realpath "$(dirname "$0")/tty-oracle.sh")"
out="$(realpath -m "${1:?output directory}")"
mkdir -p "$out"
cfg=$(mktemp -d /tmp/dsh-tty-native-XXXXXX)
trap 'rm -rf "$cfg"' EXIT
export HOME="$cfg" XDG_CONFIG_HOME="$cfg/config" XDG_CACHE_HOME="$cfg/cache"
mkdir -p "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"
dbus-run-session -- xfce4-terminal --disable-server --geometry=99x39 --title=tty-oracle --execute /bin/bash -c 'cd "$HOME"; script -qefc "/bin/bash --noprofile --norc \"$1\"" "$2"; printf "\n"' bash "$fixture" "$out/native.typescript" > "$out/native.log" 2>&1
python3 - "$out" <<'PY'
from pathlib import Path
import sys
d = Path(sys.argv[1])
raw = (d / "native.typescript").read_bytes()
start = raw.index(b"tty-oracle-start\r\n")
end = raw.index(b"tty-oracle-end\r\n", start) + len(b"tty-oracle-end\r\n")
(d / "native.bytes").write_bytes(raw[start:end])
PY
