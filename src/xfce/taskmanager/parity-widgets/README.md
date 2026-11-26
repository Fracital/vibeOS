# Taskmanager isolated widget evidence, 2026-11-26

Measured private commit 4e13269d409772ad763bccc4bc01cdaae2afb9b6,
tree 3a4ef996aeccd8b81b4004404fb206ecf88e9071; owned input 8710e02,
shared vgtk 58cdc75, XFWM 79e7971, kernel c41f9a9 and guest Cairo
7af4b65/98b5ebb. Site 3788f819837f88ea.

The widget crops are **diagnostic**; the exact unmasked release comparison
remains the complete frozen viewport. No replacement pixels, rescaling,
coordinate alignment or tolerance. Native toolbar and label probes are
independent host GTK tests, not the frozen wasm application.

From the original owner worktree root (private Xvfb, coordinator slots required):

```sh
mkdir -p .parity/stack-58cdc75/widget
cc -O2 src/xfce/taskmanager/parity-widgets/toolbar-only.c \
  -o .parity/stack-58cdc75/widget/toolbar-only $(pkg-config --cflags --libs gtk+-3.0)
xvfb-run -a .parity/stack-58cdc75/widget/toolbar-only \
  .parity/upstream/xfce4-taskmanager-1.6.0/src/process-window.ui
cc -O2 src/xfce/taskmanager/parity-widgets/label-only.c \
  -o .parity/stack-58cdc75/widget/label-only $(pkg-config --cflags --libs gtk+-3.0)
xvfb-run -a .parity/stack-58cdc75/widget/label-only .parity/stack-58cdc75/widget
node src/xfce/taskmanager/parity-widgets/compare.mjs \
  .parity/taskmanager-pixels-58cdc75-fixture-accepted \
  .parity/taskmanager-pixels-stack-0514-gated-fixture \
  .parity/stack-58cdc75/widget
```

Set REQUIRE_EXACT=1 to assert all four cells and zero differences in every
widget region. This is expected to fail at the measured commit. The
accepted fixture directory links to the three initially gated captures
and the separately successful C2 retry; the original C2 failure is retained.
All raw PNGs, label PNGs, logs, complete frozen CSS, source-derived native
draw output and resource byte provenance remain in
.parity/stack-58cdc75/widget. The JSON snapshots in this directory record
the measurements at the specified source tree, not new test results.

GTK 3.24.49 isolated 400px toolbar yields 226x34 search entry at (169,6),
matching the candidate but not the frozen GTK 3.24.53 visible (156,6,239,34)
entry. Do not change the alignment formula to fit the frozen screenshot.
The native GTK label-only 16x17 draw matches all 12 reference dot crops
exactly. Upstream process-window.c:389-418 sets GtkLabel(NULL), size
request 16x16, border-radius 50%, three background colors. GTK
gtklabel.c:4296 -> gtk_css_gadget_draw -> gtk_css_style_render_background ->
_gtk_rounded_box_path -> cairo_fill. The actual dot bounding boxes are
(13,577,16,17), (134,577,16,17), (265,577,16,17) in client coordinates.

## Broadway toolbar and focused entry, 2026-11-26

The earlier 226px host toolbar probe had incorrectly left Identify visible
and used ICONS rather than BOTH_HORIZ. Upstream process-window.c:318-324
hides Identify on Broadway; the production toolbar has one settings button.
With shared 35fe7a2f and owned 6c4585e0, the actual 400x45 toolbar has
settings (4,4,43,38), alignment (49,6,346,34), entry (156,6,239,34).
All 12 rounded-dot crops match exactly after f1c9008a and its six
unmodified shared TS Cairo dependencies.

The native focused search entry test uses the upstream GtkSearchEntry
properties, Adwaita/Tango/Sans 10, and real X focus, with the same 239x34
allocation. Run only under a coordinator-approved private Xvfb:

```sh
out="$PWD/.parity/stack-35fe7a2f/widget"
mkdir -p "$out/gdk2"
cc -O2 src/xfce/taskmanager/parity-widgets/search-only.c \
  -o "$out/search-only" $(pkg-config --cflags --libs gtk+-3.0)
for scale in 1 2; do
  dir="$out"; test "$scale" = 1 || dir="$out/gdk2"
  GDK_SCALE="$scale" xvfb-run -a -s '-screen 0 1400x900x24' sh -c \
    '"$1" "$2" & pid=$!; wid=$(xdotool search --sync --onlyvisible --name "Xtm focused search oracle" | head -1); xdotool windowfocus --sync "$wid"; wait "$pid"' \
    sh "$out/search-only" "$dir"
done
```

Use native-search-1x.png from GDK_SCALE=1 and gdk2/native-search-2x.png
from GDK_SCALE=2 for exact comparison. Both match the respective reference
entry crops byte-for-byte (0/8126 and 0/32504 in each browser). Drawing a
GDK-scale-1 widget onto a 2x Cairo destination alone leaves 1405 icon-area
pixels different; that diagnostic is not the correct 2x oracle.
The full widget compare snapshots are from private f5580f7e/tree f3b02e0c.
The raw crops, PNG diffs and native oracle output are in
.parity/stack-35fe7a2f/widget. The native entry source asserts real focused
state (not backdrop) before drawing. Its first unfocused trial is not an
accepted oracle. No masking or reference-pixel input.

### a8e483fe integration diagnostics

Green-tip widget comparison: `green-tip-widget-comparison.json` includes exact
client-local device bounds and changed RGBA counts. F2 is a diagnostic image
because its strict settle gate failed. The two `green-tip-f2-*-settle.json`
files record consecutive frame indexes, exact changed-pixel counts and bounds,
and read-only caret/icon observations. The original frame PNGs and metadata
remain in `.parity/taskmanager-pixels-a8e483fe-trace-{fixture,frozen}/candidate-firefox-2x-settle-frames`.
The latter is the candidate with live data, not a capture of the frozen ref.
Run `TASKMANAGER_SETTLE_TRACE=1` with the usual strict harness to retain
the actual gate frames, and `node src/xfce/taskmanager/parity-widgets/settle-trace.mjs <frame-directory>`
to reproduce the per-pair report. This instrumentation does not change the
gate, mask pixels, or change the app timer. Observations precede screenshots;
the PNG differences are the authoritative timing evidence.

`rootfs-icon-lookup.mjs` accepts the staged directory containing rootfs.json
and rootfs.data, and the compiled GuestIconLookup CJS module. It reads the
real guest data and checks that the 16 logical scale 1/2 requests resolve
16x16 and 32x32 PNGs. `green-tip-icon-lookup.json` is its verified output.
