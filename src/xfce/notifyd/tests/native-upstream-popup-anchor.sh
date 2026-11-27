#!/bin/bash
set -euo pipefail
out=${1:?output directory}
mkdir -p "$out"; out=$(realpath "$out")
export HOME=$(mktemp -d "$out/home-XXXXXX")
export XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache" XDG_DATA_HOME="$HOME/.local/share" XDG_RUNTIME_DIR="$HOME/run"
mkdir -p "$XDG_RUNTIME_DIR"; chmod 700 "$XDG_RUNTIME_DIR"
export GDK_BACKEND=x11 GDK_SCALE=1 GDK_DPI_SCALE=1
trap 'rm -rf -- "$HOME"' EXIT
xvfb-run -a -s '-screen 0 1024x768x24' dbus-run-session -- bash -euc '
 out=$1
 xfwm4 --compositor=off >"$out/xfwm.log" 2>&1 & wm=$!
 /usr/lib/x86_64-linux-gnu/xfce4/notifyd/xfce4-notifyd >"$out/notifyd.log" 2>&1 & daemon=$!
 trap "kill $daemon $wm 2>/dev/null || true" EXIT
 for i in {1..50}; do
  if gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.NameHasOwner org.freedesktop.Notifications | grep -q true; then break; fi
  sleep .1
 done
 xrandr --current >"$out/monitor.txt"
 xprop -root _NET_WORKAREA >>"$out/monitor.txt" || true
 xwininfo -root -tree >"$out/before.txt"
 gdbus call --session --dest org.freedesktop.Notifications --object-path /org/freedesktop/Notifications --method org.freedesktop.Notifications.Notify "notify-send" 0 "" "Placement probe" "Same body" "[]" "{}" 0 >"$out/notify-reply.txt"
 sleep 1.2
 xwininfo -root -tree >"$out/after.txt"
 diff -u "$out/before.txt" "$out/after.txt" >"$out/windows.diff" || test $? = 1
 cat "$out/windows.diff"
' bash "$out"
