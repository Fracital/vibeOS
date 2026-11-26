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
