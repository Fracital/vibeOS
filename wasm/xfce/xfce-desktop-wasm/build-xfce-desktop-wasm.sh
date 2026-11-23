#!/usr/bin/env bash
# Stage the vibeOS native desktop page: upstream xfce4-session as the root
# process of the vibeOS process kernel, which starts upstream xfce4-panel as
# a session client, on one GTK Broadway display with the D-Bus session bus
# and upstream xfconfd. Nothing is compiled here: every module comes from
# its own build, unchanged.
#
# Inputs:
#   .parity/xfce-panel-wasm/www    (xfce-panel-wasm/build-xfce-panel-wasm.sh):
#     xfce4-panel, xfce4-about, broadwayd, the bus, xfconfd, xfconf-query,
#     the panel's default layout (xfce4-panel-default.xml)
#   .parity/xfce-session-wasm/www  (session-wasm/build-session-wasm.sh):
#     xfce4-session, xfce4-session-logout, iceauth, xsmp-client, upstream's
#     xfce4-session.xml
# Output: .parity/xfce-native-desktop/www (entry: desktop.html)
#
# Proof: node wasm/xfce/xfce-desktop-wasm/smoke-xfce-desktop.mjs
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
panel="$repo/.parity/xfce-panel-wasm/www"
session="$repo/.parity/xfce-session-wasm/www"
out="$repo/.parity/xfce-native-desktop"
www="$out/www"

fail() { echo "FAIL $*" >&2; exit 1; }

panel_files=(broadway.js rawinflate.min.js COPYING.gtk broadway-socket.js broadway-split.js broadwayd.js broadwayd.wasm
	dbus-wasm-host.mjs gdbus-wasm-bus.mjs gdbus-wasm-bus.wasm xfconfd.mjs xfconfd.wasm xfconf-query.mjs xfconf-query.wasm
	xfce4-panel.js xfce4-panel.wasm xfce4-panel.data xfce4-about.js xfce4-about.wasm xfce4-about.data
	xfce4-panel-default.xml)
session_files=(proc-kernel.mjs proc-worker.js xfce4-session.js xfce4-session.wasm xfce4-session.data
	xfce4-session-logout.js xfce4-session-logout.wasm xfce4-session-logout.data iceauth.js iceauth.wasm
	xsmp-client.js xsmp-client.wasm xfce4-session.xml)
for f in "${panel_files[@]}"; do [[ -s "$panel/$f" ]] || fail "missing $panel/$f (run build-xfce-panel-wasm.sh)"; done
for f in "${session_files[@]}"; do [[ -s "$session/$f" ]] || fail "missing $session/$f (run build-session-wasm.sh)"; done
# the panel links the process runtime: its module must know the kernel's
# inbox and accept mainScriptUrlOrBlob (proc-worker.js)
grep -q 'vibeosProc' "$panel/xfce4-panel.js" || fail 'xfce4-panel.js does not link the vibeOS process runtime'

rm -rf -- "$www"
mkdir -p "$www"
for f in "${panel_files[@]}"; do cp "$panel/$f" "$www/"; done
for f in "${session_files[@]}"; do cp "$session/$f" "$www/"; done
cp "$here"/www/* "$www/"
(cd "$www" && sha256sum -- * > "$out/www-sha256.txt")
echo "PASS staged $www ($(ls "$www" | wc -l) files, $(du -sh "$www" | cut -f1)); entry desktop.html"
