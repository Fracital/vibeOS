#!/bin/bash
set -euo pipefail
here="$PWD/.parity/compositor"
fixtures="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$here"
tmp=$(mktemp -d /tmp/vibeos-xfwm-reference.XXXXXX)
export XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" XDG_DATA_HOME="$tmp/data"
mkdir -p "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME"
wm= client= backdrop=
cleanup(){ [[ -z "$client" ]] || { kill "$client" 2>/dev/null || true; wait "$client" 2>/dev/null || true; }; [[ -z "$backdrop" ]] || { kill "$backdrop" 2>/dev/null || true; wait "$backdrop" 2>/dev/null || true; }; [[ -z "$wm" ]] || { kill "$wm" 2>/dev/null || true; wait "$wm" 2>/dev/null || true; }; rm -rf "$tmp"; }
trap cleanup EXIT
setprop(){ xfconf-query -c xfwm4 -p "/general/$1" -n -t "$2" -s "$3"; }
for key in use_compositing show_frame_shadow show_popup_shadow show_dock_shadow; do setprop "$key" bool true; done
for key in frame_opacity inactive_opacity popup_opacity move_opacity resize_opacity; do setprop "$key" int 100; done
setprop theme string Arc-Dark
setprop shadow_opacity int 50
setprop shadow_delta_x int 0
setprop shadow_delta_y int -3
setprop shadow_delta_width int 0
setprop shadow_delta_height int 0
xsetroot -solid white
xfwm4 --compositor=on --vblank=off >"$here/xfwm4.log" 2>&1 &
wm=$!
for i in $(seq 1 50); do if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q '0x'; then break; fi; sleep .1; done
GDK_SCALE=1 /usr/bin/python3 "$fixtures/native-window.py" desktop >"$here/gtk-desktop.log" 2>&1 &
backdrop=$!
for i in $(seq 1 50); do desktop=$(xdotool search --onlyvisible --name 'vibeOS compositor backdrop' 2>/dev/null | head -1 || true); [[ -z "$desktop" ]] || break; sleep .1; done
[[ -n "$desktop" ]]
xwininfo -id "$desktop" >"$here/reference-desktop.geometry"
xfconf-query -c xfwm4 -lv >"$here/reference-settings.txt"
xdotool mousemove 5 5
for scale in 1 2; do
 for kind in frame popup dock; do
  GDK_SCALE="$scale" /usr/bin/python3 "$fixtures/native-window.py" "$kind" >"$here/gtk-$kind-$scale.log" 2>&1 &
  client=$!
  for i in $(seq 1 50); do id=$(xdotool search --onlyvisible --name 'vibeOS compositor oracle' 2>/dev/null | head -1 || true); [[ -z "$id" ]] || break; sleep .1; done
  [[ -n "$id" ]]
  xwininfo -id "$id" >"$here/reference-$kind-${scale}x.geometry"
  sleep .4
  python3 "$fixtures/capture-overlay.py" "$here/reference-$kind-${scale}x.ppm"
  convert "$here/reference-$kind-${scale}x.ppm" PNG24:"$here/reference-$kind-${scale}x.png"
  rm "$here/reference-$kind-${scale}x.ppm"
  kill "$client"; wait "$client" || true; client=
 done
done
