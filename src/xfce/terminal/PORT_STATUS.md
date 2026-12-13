# xfce4-terminal / VTE native port

Baseline d8f6bd5. Upstream xfce4-terminal c99590fe, VTE 0.76.6.
The switch native-terminal=1 must remain off by default; no replacement
is registered until it is real. Costs below are estimates, not allocations.
Upstream sources and the shared wasm build are read-only.

## Stages and costs (recorded before implementation)

| Stage | Source scope and estimated TS size | Verification | Estimated private disk / peak RAM / run minutes |
| --- | --- | --- | --- |
| 1. Parser | parser.cc/hh, parser-arg/string/charset headers, parser-seq.py generated tables, utf8.cc/hh (4,285 source lines plus generated tables); 2,000-3,500 TS lines | upstream parser-test.cc (1,525 lines), wasm trace oracle comparing every input byte, command, packed args, charset, string, terminator, and UTF8 reject/rewind; chunking, malformed and seeded random inputs | 0.5 GB / 2 GB / 5 min |
| 2. Ring/screen | ring.cc/hh, ringview, cell, vterowdata, vteseq.cc (9,148), vte.cc (11,357), stream, widths and bidi; 12,000-20,000 TS lines | row mutation, scrollback/reflow, modes, alternate screen, replies and transcript state against wasm | 1 GB / 3 GB / 10 min |
| 3. Drawing | drawing-cairo/context, ringview, vte.cc drawing, font metrics and bidi; 3,000-6,000 TS lines (overlap stage 2) | exact RGBA at 1x/2x, focused block and unfocused hollow cursor, wide/combining glyphs and selection, both browsers | 2 GB / 4 GB / 15 min |
| 4. Input and PTY | keymap.cc (1,038), pty.cc (586), widget.cc (2,611), spawn, selection/clipboard portions of vte.cc; 3,000-5,000 TS lines | kernel tty integration, Ctrl+C writes byte 0x03 and interrupts foreground process, IME, mouse, paste, resize, signals and clipboard | 1 GB / 3 GB / 10 min |
| 5. Terminal app | 14 upstream terminal C files (18,304 lines), UI resources, patches; 10,000-15,000 TS lines | window/tabs/dropdown/options/preferences/menu/search, settings, bus ownership and launch behavior | 2 GB / 4 GB / 15 min |
| 6. Integration / gate | port.ts, worker/view wiring and test harness, 500-1,500 TS lines | vttest, colored ls, htop, vim recordings; Chromium and headed Firefox 1x/2x exact pixels, shell 18/18, session 12/12, GTK WM smoke; both live regressions | 5 GB / 6 GB / 30 min |

Ask lil xan before builds, servers and browser runs; use coordinator slots.
No shared kernel tty or vgtk edits without a split. VTE uses GTK3 manual
drawing; agree the view surface with vgtk before stage 3. Preserve actual
upstream licenses and the vibeOS wasm patches (widget, spawn, stream,
missing, build configuration and dropdown finalize). Stage 1 parser is
not changed by those patches. Do not treat a Node-only pass as wasm parity.

## Status

Stage 1 core parser verified on 2026-11-25. Stages 2 to 6 landed on the
claude/terminal-flip branch on 2026-12-01, see the section of that date at
the end. The 2026-11-25 to 2026-11-26 notes below are kept as written. All 106 active command mappings were generated from
the existing wasm build's parser-seq.py output (PARSER_INCLUDE_NOP off);
the charset table generator reproduced all three generated files exactly.
LGPL-3.0-or-later source notices and the license are retained.

Strict TypeScript compilation passed. The independently linked wasm oracle
uses the actual parser.cc.o and utf8.cc.o from the existing wasm build,
with the upstream inline parser and the same parser configuration. Binary
input is read via NODERAWFS, not Emscripten's text-oriented stdin. Tests
compare every input unit, including parser state, dispatch result, command,
terminator, intermediates, charset, all 32 packed arguments, counts,
introducer, ST, string length/content, and UTF8 decoder state/codepoint.
Six differential groups passed; a seventh test verifies the production
stream input API across all split boundaries and Sequence accessors.
Upstream parser-test.cc is not yet fully ported and exhaustive equivalence
is not claimed; UTF8 EOS screen insertion is delegated to the caller.
The parser.cc.o and utf8.cc.o SHA256 values for this run:
bc63c514d00e31b215507d47daaeb2c4d98e9e680a7b956097ce17259bd4e00e
786f38b4a55658853687d2361c0a9bf421de348a07858dcb426531122c39d331

Reproduce after coordinator approval, from this worktree:

    /home/dev/.cache/vibeos-coord/slot build bash src/xfce/terminal/vte/build-oracle.sh
    node --test src/xfce/terminal/vte/parser.test.mjs

## Required live regression smoke

Both must run in Chromium and Firefox once the actual view and PTY are
wired. Do not count a parser event or a fake transport as a pass.

- Focus a terminal with a block cursor; defocus by clicking the desktop,
  wait through the blink interval, check the outline-only cursor remains
  visible; refocus, verify the filled cursor returns. VTE paint_cursor
  draws the unfocused outline around the cell and does not hide it when
  blink is off. Compare exact pixels at 1x and 2x.
- Launch a shell in a real guest PTY, run sleep 100, press Ctrl+C with no
  Shift modifier. Assert a single byte 0x03 reaches the PTY input path
  and the prompt returns within 2 seconds; distinguish Ctrl+Shift+C
  (copy) from Ctrl+C. No browser shortcut may steal the interrupt.

These regressions are not yet fixed or verified by the parser-only port.
No port.ts registration or shared files were changed.

## Stage 2, 2026-11-25: row data and writable ring

Merged vgtk-hooks commit 181594e (merge 016df01, no rebase).
Translated attr.hh, color-triple.hh (64-bit BigInt), cell.hh,
vterowdata.cc/hh and the non-stream ring.cc/hh path. The row operations
retain allocation length and stale initialized slots on shrink/expand.
Ring uses absolute row positions, the upstream power-of-two writable
array, resize/shrink/insert/remove/drop/reset and hyperlink pool.
Strict TS and three tests pass, including two exact per-operation
comparisons against actual wasm ring.cc.o/vterowdata.cc.o. The normal
screen's stream-backed ring and rewrap are explicitly not implemented.
Uninitialized cells after expand are not readable until initialized,
as upstream documents. No browser parity or activation claim.

Reproduce after coordinator approval:

    /home/dev/.cache/vibeos-coord/slot build bash src/xfce/terminal/vte/build-ring-oracle.sh
    node --test src/xfce/terminal/vte/ring.test.mjs

The frozen real-session reference for all eventual pixel gates is
/home/dev/src/vibeos/.parity/ref-aefc3ef (read-only).

### Stage 2: stream-backed ring and reflow, 2026-11-25

Ported vteunistr.cc/h combining intern table, freeze/thaw, attribute change
runs, hyperlink index translation, frozen row offsets, marker conversion,
rewrap and writeContents. The underlying file/compression storage of
vtestream.cc is still pending; current JS logical byte stream retains
uncompressed bytes and advances its tail. Row/attribute records are
managed JS values rather than packed native structs. This is not full
line-by-line storage parity, but the differential tests compare the actual
stream-backed wasm Ring on the same operations: frozen and writable
rows, combining cells, hyperlinks, thaw, truncate, repeated reflow,
marker coordinates and exported byte contents. 5/5 ring tests passed.
The reference link uses the original terminal build's function-pointer
cast emulation flags; without them GLib type registration trapped.

### Stage 2: width, modes and tab stops

Generated the Unicode width tables and DEC/ECMA mode tables from the
actual upstream source/build headers. Ported mode bitfields and saved
modes (modes.hh), and the 32-bit tab-stop word operations (tabstops.hh).
The screen helper oracle compiles the upstream inline implementations
to wasm and compares the hash of every codepoint width in both ambiguous
width modes, mode operations and tab-stop operations. Six combined
ring/helper tests passed. Next: Terminal state and sequence handlers.

### Stage 2: Terminal and sequence handlers (model checkpoint)

Ported the vte.cc core insertion, fragment cleanup, cursor save/restore,
scrolling, ring helpers, normal/alternate switching, mode and BiDi flags,
and vteseq.cc active command dispatch with cursor, erase, margins,
character sets, SGR, alternate buffer, status replies and OSC title/link
handling. Strict TS and six independent model tests pass. These are not a
full upstream terminal differential: GTK-backed rendering, palette OSC
commands, pixel-dependent window reports, selection, size, input and the
remaining vte.cc paths are not yet complete. Unsupported active operations
are recorded in pendingCommands rather than silently claimed as complete.

### Stage 2: selection and resize model

Ported logical selection endpoint resolution, character/word/line/block
selection and selected text extraction, selection invalidation when text
changes, screen resize and reflow marker handling, scrollback resize and
scroll position. Nine terminal model tests pass, including three new
selection/resize tests. BiDi visual selection, GLib exact Unicode word
classification, pointer/clipboard integration and PTY pause while selecting
remain pending. These tests do not establish upstream Terminal parity.

### Stage 2: palette and OSC colors

Ported vte.cc palette sources, defaults, packed RGB expansion, bold/dim,
reverse/selection/cursor colors and vteseq.cc OSC color set/query/reset,
including BEL-terminated replies. VTE rgb::parse uses Pango; named color
data is from the original Pango 1.56.4 build's generated table. Two new
model tests pass, 11/11 terminal model tests total, strict TS. Full
Terminal wasm differential still pending. Stage 3 will consume this palette.

### Stage 3: drawing and cursor geometry

Ported RingView paragraph copying, BidiRow mappings, VTE draw_cells,
draw_rows, paint_cursor, DrawingContext metrics, Cairo rectangle/line
and undercurl geometry, and minifont graphics. Focused block draws
filled/reversed text; unfocused block draws an outline even when the
blink phase is off. Wide cells and pending wrap handled. Five Node
drawing-operation tests pass, strict TS. Exact glyph rasterization
requires requested Pango/Cairo adapter; complex BiDi requires requested
FriBidi adapter. Canvas path rasterization is not verified as Cairo
pixel-equivalent. No pointer cursor synthesized. No browser RGBA pass
claimed. Source coverage remains incomplete (preedit paint and viewport
GTK integration among other paths).

### Stage 4: keymap, paste, and shared PTY client

Generated all 93 original GDK key mappings (144 table entries) and
ported the upstream key modifier encoding. Differential oracle links
the actual keymap.cc.o from the original VTE WASM build: all 5,952
key/modifier/cursor/keypad combinations matched. Ported widget key
dispatch, XFCE copy/paste accelerator precedence, focus reports, and
pastify control handling. TerminalPty uses the requested shared service
contract, including ordered partial writes, EAGAIN, resize and exit/EOF.
The input test uses the frozen reference's kernel-tty.mjs line discipline:
Ctrl+C is one 0x03 byte and causes one foreground-group SIGINT in
canonical ISIG mode, or one raw byte with ISIG disabled. Ctrl+Shift+C
writes selection to the clipboard fixture and no bytes to PTY. All four
input tests pass. Combined stage 2-4 suite 27/27, strict TS.
The shared service itself, real clipboard, actual GUI key/focus events,
IME and end-to-end shell spawn remain unverified.

### Mouse input

`mouse.ts` ports mouse reporting, selection gestures, PRIMARY paste/copy,
context-menu requests, and wheel/alternate-screen scrolling. Strict TS and
4/4 mouse behavior tests pass. The visual pointer cursor remains untouched.
RTL block selection and actual GTK clipboard/PTY pause integration require
further work; these tests are not browser or RGBA parity.

### Application options

`options.ts` ports terminal-options.c argument scanning, grouped options,
window and tab attributes, shell command tokenization, color parsing and
error paths. Strict TypeScript passes. The differential test exercises
both window reuse states against the original WASM object, with all cases
matching. GLib shell and GDK color helpers are not yet exhaustive ports.

### Application preferences

Generated all 95 property definitions directly from upstream GParamSpec
and enum declarations. `preferences.ts` uses an Xfconf channel, preserves
legacy string transforms, enum-name storage, typed uint/double/bool/string
writes, notifications and old palette migration. The fixture tests pass
2/2 with strict TypeScript. Actual Xfconf daemon integration and resource
lookup/RC parsing remain unverified.

### Screen command and title helpers

`screen-command.ts` ports terminal-screen.c shell discovery, explicit
command/argv[0] semantics, environment filtering, title substitutions and
hold/relaunch wait-status messages. Two model tests pass; combined options
and preferences suite 5/5. Requested the exact executable/argv[0] and guest
identity/access contracts, as a real login shell cannot be started by
substituting the browser or host environment.

### Current integration gate

Native activation remains disabled. The shared guest PTY provider,
clipboard bridge, Pango/Cairo text rasterizer and FriBidi provider are not
available on the merged vgtk revision. No browser parity claim: the
unfocused cursor and input regressions have Node-level tests only. The
screen model and native application are incomplete, including remaining
VTE command paths, storage backend fidelity, GTK view and dialog wiring,
and end-to-end launch. All pixel gates must use the real frozen
ref-aefc3ef session in Chromium and Firefox, at 1x and 2x.

### Held-13 foreground grid investigation, 2026-11-26

Private integration .parity/held13-grid: base 1f2dc0e, cumulative
native-port-plan held-13 SHA256
2e5f40cf3893a21e2d9328af37b952d82933167dbeaf6d2dc2c6296e3d1f9f8c,
then dsh-readline 576fb93. Native stage copied read-only from provider;
stage.sha256 identifies staged files. No owner tree changes or relink.

Before fix all native VTE clients are 798x669 logical, 99x39 PTY.
Both 2x children inherited 21x2 while both 1x children inherited 99x39.
Canvas backing is 798x669 or 1596x1338 as expected. Outer PTY changed
from 21x2 to 99x39 during first allocation before the foreground group
received a resize notification. Thus the truncated top transcript was
not caused by the canvas transform. The terminal-completion branch now
refreshes getWinsize() after reserving foreground ownership and uses a
revision guard so concurrent resize notifications win. Private
nativeHost-live-winsize.diff supplies the outer TIOCGWINSZ query.
Strict build passes; controller 7/7. Real Node grid and matching outer/
child 99x39 pass C1/C2/F1/F2 in grid-fixed-results. Desktop canvas
hash equals frozen reference in all four, not a terminal RGBA pass.

The native reference 802x682 at 100x40 is consistent with 8x17 cell
metrics and one pixel style padding on every side. The live candidate
loses 4x13 pixels and its actual grid is 99x39; its raster has 17-pixel
row pitch. Inconsolata 10.5 resolves to DejaVu Sans Mono in the host
fontconfig; guest staged fonts contain DejaVu Sans Mono and not
Inconsolata. Do not compensate by guessing a CSS font size. grid.ts
ports VTE font measurement with Pango-unit ceil, logical GTK3
requisition/allocation and one DPR transform, plus matching zero-pixel
TIOCSWINSZ fields. vgtk-render raw Pango extents/baseline/context ascent
and height remain needed for the real view. Model tests 12/12 pass,
including input/drawing regression and 40-row draw at both scales.
pty.ts accepts provider rejected errno and partial-write readiness.

Ctrl+Z sends one 0x1a to outer and child. Kernel signal event reaches
foreground PID 19 once on all four, but JS Node remains R (disp[20]=2),
not stopped; reported to native-port-plan and dsh-readline via lil xan.
Held-13 marks host caught dispositions uniformly, unlike native
default dispositions. This is not a terminal-byte failure and not
proof of suspension. No native JS activation or RGBA parity claim.

Supplementary first-map trace: create surface at 237x135, then client
move-resize request to 798x669 before show. The frozen Firefox static
probe has the same 798x669 client at 1x and 1596x1338 at 2x.
Unmasked client comparisons differ by 6008/533862 and 23399/2135448
pixels respectively; command/output equivalence was not established,
so these are diagnostic mismatches, not a parity matrix. The initial
bare-Node top guest invocation with flags failed the Node argument
parser; subsequent Firefox input probe did not reach the guest command.
Do not infer top failure or success from this supplementary harness.
Retest the actual registered top command in its owner's integration
after applying the live-winsize adapter.
Adapter diff SHA256:
ccf59e533ac1e4fecbe584a92a1d4751da759cbefa38aaf1030a55c78ddb5530

Held-13 direct native provider check (headed C1): explicit WASM BusyBox
cat, PID=PGID=SID 13, 100x40, host=false. One Ctrl+Z byte caused one
SIGTSTP event, default disposition 0, stopRequested=true. While blocked
on a read it stayed R; newline reached a syscall boundary and /proc
became T. SIGCONT returned it to R and cat output resumed. EOF/close
produced raw status 1 (SIGHUP), not a clean-exit claim. Native default
suspension at the syscall boundary verified, host-managed Node
suspension still blocked. Evidence native-default-stop-results under
the private held13-grid archive.

### Raw Pango integration, stage 3 follow-up (2026-11-26)

Plan/cost before implementation: one FontInfo adapter module (roughly
100 lines) and real guest-module test (roughly 70 lines), using the
held-08 raw ABI without duplicating the renderer. One link from the
existing merged prefix, strict focused TS, two-scale metric/draw
checks, and four headed candidate/frozen terminal captures with equal
transcripts. Approved 1G disk, 4G RAM, 8 minutes, coordinator request
mcp-20261126T063157-2c94c5. Do not stage the port as a production
replacement until its widget, actual PTY and application are wired.

Grid surface follow-up: one widget-facing GTK3 allocation/draw adapter,
roughly 60 TS lines, actual held Pango with full backing and no DOM text.
Private fixture consumes the exact bytes from the settled WASM captures;
four cells compare the full client, not just glyph regions. Approved
0.2G disk, 2.5G RAM, 4 minutes, mcp-20261126T063503-64eb22. This is a
partial renderer, not a registered terminal application.

Held-08 applied after joint reference (SHA256 cac5524835a137eb1fe05bab83f46b26fd486f66746b8342d3fd813d232611e6);
raw patch SHA256 2d6e2535a105d3fb84a1fd47f335666c7b2985524df0745e2302229f34cf7313.
Private focused stack: 23 vgtk files from joint patch, 2 raw metrics
files; link and strict TS pass. Actual frozen rootfs font tree read
using index start/end offsets, not host fonts. Inconsolata 10.5 request
with guest fallback has raw M logical 8192x17408, baseline 13312,
context ascent/descent/height 13312/4096/17408. VTE FontInfo produces
8x17, ascent 13, descent 4, 802x682 for 100x40 plus style border.
All four styles measure 8x17. Adapter draws cropped actual BGRA backdrop
byte-identically to a full Cairo draw at 1x/2x. The first fixture read
used an incorrect end-offset interpretation and failed Fontconfig;
corrected read uses [start,end). font-pango.test.mjs reproduces the
passing test; no production rasterizer modifications.

Corrected native Bash reference (dsh-readline/.parity/prompt-parity/
native-oracle.json and native-{1,2}.rgba) verifies:
1x 794x665, SHA256 615a792d8e6ecb82f5014b630fb735553156d96fcc559e2655425b02dd94eaaa;
2x 1588x1330, SHA256 114e620edc756fd51b47892b3609a351445dc90ddb46773e299d3fe5764d077f.
The native oracle has actual Inconsolata, private XDG_CONFIG_HOME
and palette, Bash 5.2, PS1 U+2B22 and same echo TOP_BASELINE.
Top owner's baseline frame diffs vs frozen are 2938 (1x), 10136
(2x) on both engines; reference and candidate have same frame pixels
outside prompt/output regions. The upstream Bash capture differs in
client geometry (794x665 vs 798x669 logical), hence no direct exact
comparison. Keep the named gap and do not scale/crop it away.

Equivalent command gate: .parity/held13-grid/.parity/equivalent-output.mjs
runs actual native BusyBox sh printf and blocks in read, using the same
ANSI plain/color output and hidden cursor on both sessions. The exact
unmodified PTY transcript is checked before capture. Trusted titlebar
click, owner vo-gtk-holder, no animations, two identical whole-window
frames. Held13 WASM client and frame vs frozen:
C1 0/533862 and 0/557802; C2 0/2135448 and 0/2231208;
F1 0/533862 and 0/557802. F2 candidate transcript/focus pass;
frozen boot timed out when switching from candidate in same context.
Retain evidence; fresh F2 retry is separate.

WidgetGrid uses actual FontInfo/Pango and the translated Terminal model,
allocation and painter. The focused standalone browser fixture replays
the real exact PTY bytes, not a screenshot, into JS Terminal. Full client
comparisons with frozen window crop, without masks:
C1 83/533862, C2 271/2135448, F1 80/533862. All differing pixels in
the bottom 11 logical px at the two corners, no text differences.
No per-app geometry adjustment; frozen WM pixmap side/corner overlays
can overlap the holder. GTK3 resize-grip APIs are removed. The
standalone widget does not include WM chrome. Full port remains off,
still needs actual application and GTK widget/PTY/clipboard wiring,
Cairo clip and cached glyph-run paths, complex bidi/IME and full corpus.

Fresh headed Firefox 2x retry (mcp-20261126T063723-7ff287):
equivalent-output-f2-retry/firefox-2.json proves exact full PTY bytes,
same 99x39 grid, trusted titlebar focus, settled identical frame,
0/2231208 frame and 0/2135448 client pixels different. All four held13
WASM terminal cells now exact for this deterministic plain/color
corpus. This does not establish prompt or JavaScript full-app parity.
F2 JS standalone follow-up resource request mcp-20261126T063905-fb7035
pending; do not run without GO.

F2 JS widget fixture completed under coordinator GO (063905-fb7035):
272/2135448 differing pixels, bounds x0..1595 y1316..1337, all bottom
corners. 99x39 and 1596x1338 backing verified, no pending parser commands.
The JS backing hashes agree cross-engine at each scale:
1x 6bec6388a7187eedb8011e101a8ad01ce92b50431dddffecae8e1b8b2dcdf520;
2x b651455f110314698ce9f40e1c950025426cb08a0e4b4e39785d180bf487c8ca.
Full client comparisons remain nonexact; no normalization or masking.
All four existing WASM terminal comparisons exact with equal transcript.

### 2026-11-26, held-24 drawing-area integration plan

Before code: source-sized terminal window geometry helper (roughly 50 TS
lines) translates terminal-screen.c:2337-2440 and GDK constraint floor;
focused host GDK oracle and model checks. Bind WidgetGrid to actual
GtkDrawingArea draw signal (roughly 40 TS lines), let the container own
CSS allocation and never set CSS width/height on each draw. Four headed
cells resize a real held-24 GtkDrawingArea and replay the entire 40-row
grid at 1x/2x. Approval 100152-d893d9, 0.2G disk/2.5G RAM/4 min.
Do not adjust the WM or frozen baseline for the observed discrepancy.

### 2026-11-26, held-24 / measured geometry / real top results

Private raw-Pango stack applied the remaining held vgtk deltas through
23/23a/24 (per-delta apply check and index; no owner source edits).
VteDrawingArea binds the real GtkDrawingArea draw signal and takes its
logical allocation and initialized transform. WidgetGrid does not own CSS
size in this mode. All four held24-area-results cells pass 40/39/40
rendered rows and one resize callback per logical allocation; 2x backing
1604x1364 -> 1596x1338 -> 1604x1364, CSS dimensions remain 100%.
The first hidden-by-default widget fixture was invalid and is retained
separately. These are functional paint/resize tests, not full-app RGBA.

Geometry instrument approval 100550-1c619d. Copied original
terminal-screen.c and added only GEOM_HINT/GEOM_REQUEST stderr traces;
private .parity/geometry-instrumentation/trace.diff records the changes.
The plain Meson link failed on runtime symbols; standalone browser link
was not suitable for the session kernel. The saved original session link
(.parity/vibeos-session-wasm/work/xfce4-terminal-link.sh) with only the
screen object and output paths replaced, followed by its wasm-opt -O2 -g,
launched successfully with the private HTTP overlay. Frozen artifacts
were never modified. C1 trace in held13-grid/.parity/geometry-trace-results:

    GEOM_HINT grid=21x2 cell=8x17 vbox_req=170x36 vbox_alloc=185x46
    toplevel_alloc=237x135 chrome=2x2 csd=52x89 base=54x91
    inc=8x17 min=86x108 mapped=0
    GEOM_REQUEST cols=100 rows=40 cell=8x17 terminal_req=170x36
    vbox_req=170x36 pad=2x2 requested=802x682 mapped=0

GDK constraint floor gives 54+93*8=798, 91+34*17=669. Measured client
798x669, actual 99x39 grid. Updated geometry differential test to use
these measured inputs rather than hypothetical base 6x6; five geometry
and grid tests pass, including installed libgdk differential. Do not
hardcode the provisional CSD or change frozen WM allocation.

Registered top owner integration: .parity/top-owner-sync/.parity/
registered-top-ownerpath-results/grid-{chromium,firefox}-2.json.
Actual /usr/bin/top bundle sha df67aece8436744e7426aeb4c073ed9b28780d5e6c7c10def38d5c000ab072ce.
Both 2x cells: outer and child 99x39, backing 1596x1338, full rows,
help/color/quit real keys, child exit and prompt restored. Exact outer
prompt transcript has one TOP_BASELINE output and no CSI 1A redraw.
The post-exit echo assertion only matched typed input, not output, so
no claim about that command's completion. Earlier rootfs-only attempt
lacked Dusk registry visibility; held16 executable path correction
required owner-hostpath.delta in private staged session (reported).
Idle refresh transport final robustness: 11/11 unit tests; browser
cells used the 9-test version before async resize/error handling.

Corrected Bash oracle (owner script, isolated Xvfb/DBus, exact configured
palette, frozen guest DejaVu Sans Mono sha54bf827e..., xdotool requested
same client dimensions) now yields 99x39 and exact dimensions 798x669,
1596x1338. Native frames settle and retain full RGBA; separate from the
frozen browser reference. Evidence .parity/geometry-instrumentation/
native-guest-fonts/native-oracle.json and prompt-comparison-2x.json.
Comparing single captured live top prompt frames diagnostically, not
settled candidate parity: C2 4623/2135448 differing, F2 4624/2135448.
4352 differences in first 55 logical rows (both), remaining 271/272
bottom corners. Cursor region exact; typed echo and output glyphs also
differ from native Bash capture, not just prompt text. Palette bright
green and background agree. Native/guest raster differences remain to
isolate; no font or pixel tolerance workaround. Previous frozen WASM
plain/ANSI equivalent output all four cells exact; JS standalone full
client and full application remain nonexact/unverified. No commits or
production registration.

### 2026-11-26 13:00Z rebase verification (commit hold lifted)

Previously verified terminal source committed, then all 14 terminal-only
commits rebased cleanly onto origin/master 9388e75b8ddefa189daaf88f2863f2e65b136885.
Rebased source tip d1168f049bdf9a9beebb81d1151ae55936463b52.
Strict TypeScript compiles for parser, ring, application modules, rebased
GtkDrawingArea and the explicitly approved renderer dependency pass.
All 49 terminal tests pass, including the measured GDK geometry regression
using base54x91, rather than the earlier hypothetical base.

Master does not yet include raw Pango measureUnits/contextMetrics.
Coordinator approval 130129-365eb7: privately use f05729c textRasterizer.ts
and existing verified matching native-text-rasterizer pair (no relink);
compile actual vgtk widgets from 9388e75. No changes to production font
selection or the missing Sans 10 path. Evidence .parity/rebase-9388e75/
renderer.sha256, heads.txt, build-tests.log, area-results. All four cells
100x40 -> 99x39 -> 100x40, all 40/39/40 rows have nonzero ink, CSS stays
100%, one resize callback per logical allocation:

    C1/F1: 802x682 -> 798x669 -> 802x682
    ink totals: 17676 / 17224 / 17676
    C2/F2: 1604x1364 -> 1596x1338 -> 1604x1364
    ink totals: 55344 / 53939 / 55344

Settled unmasked RGBA follow-up approval 130248-4a02cb. Replayed exact
frozen equivalent-output reference PTY transcript in the rebased
GtkDrawingArea using the same raw Pango dependency. Source captures in
held13-grid/.parity/equivalent-output-results (F2 from
equivalent-output-f2-retry); the frozen oracle has not been modified.
Evidence .parity/rebase-9388e75/rgba-results:

| Cell | Different pixels / total | Difference bounds (inclusive) |
| --- | ---: | --- |
| Chromium 1x | 83 / 533862 | x0..797 y658..668 |
| Chromium 2x | 271 / 2135448 | x0..1595 y1316..1337 |
| Firefox 1x | 80 / 533862 | x0..797 y658..668 |
| Firefox 2x | 272 / 2135448 | x0..1595 y1316..1337 |

Candidate raw hashes identical between engines per scale:
1x 6bec6388a7187eedb8011e101a8ad01ce92b50431dddffecae8e1b8b2dcdf520;
2x b651455f110314698ce9f40e1c950025426cb08a0e4b4e39785d180bf487c8ca.
All residuals are at bottom corners; no text-area difference in this
deterministic corpus. Do not mask, paint compensating corners, or declare
full-app parity. This is a standalone GTK drawing-area client comparison;
WM composition and full application are not yet verified. Existing WASM
reference behavior remains unchanged.

The native-port-plan-integrated c41f9a9 provider still lacks live outer
winsize refresh. Prepared exact owner delta
.parity/rebase-9388e75/provider-live-winsize.patch against that commit,
SHA256 6b0695c2dd21b9d8bf3e84c250e56129e7be898deff329b228313fce005786e5.
Apply check passes; 11/11 terminal-completion transport tests rerun.
Adapter uses actual TIOCGWINSZ with invalid/unallocated results rejected
instead of silently overwriting last known dimensions. The delta is
not applied to another owner's worktree. Coordinator notified. Live
verification of that final delta requires composing actual userland and
provider branches, which are not on 9388e75. Do not mix their changes into
the terminal-only commit stack. Flagged full-port testing remains blocked
by shared font/provider integration, no local fallback. Production
terminal activation remains off; no push.

### 2026-11-26 13:56Z matched raw and composited capture verification

Private stack: ce38a49 on 9388e75, cumulative provider delta through
c41f9a9 + 044a486 (including prerequisite 37eb4bd), xfwm-parity
through 79e7971, and approved raw Pango 7af4b65. Three-way combination
kept provider window identity and xfwm initial-placement setSize
arguments together in the private DesktopWindow type. No shared
source or frozen reference modifications. Strict desktop build,
Astro build, and six provider winsize/flag tests passed. Candidate
uses ?kernel=c&native-kernel=1; reference is unflagged. The approved
raw Pango pair was reused without relink; TS wrapper matches 7af4b65
byte-for-byte. Session staging used the read-only provider
c-kernel-005765/.parity/vibeos-session-wasm/www. First C1 startup
failed because that build directory lacks a staged runtime manifest.
Generated a private runtime manifest and file hashes from those bytes
and staged the approved renderer pair. Clean C1 retry passed; failure
log retained. Stage and renderer provenance is in the evidence folder.

The preceding ce38a49 client comparison used an undecorated standalone
JS canvas screenshot on one side and the frozen composited holder
crop on the other. That was not a like-for-like comparison. The
frozen raw canvas and its own composited client differ by precisely
the former residual counts. In the fresh private stack, the real
native terminal emits the same deterministic PTY transcript as the
frozen reference. Both sides have identical frame and holder geometry
(798x699 frame, 798x669 holder logical), trusted titlebar focus,
asserted screenshot size and DPR, no animations and two consecutive
identical frame and raw captures. For an additional diagnostic, the
actual translated Terminal + WidgetGrid renders that transcript into
a fresh canvas replacing only the candidate client canvas inside the
same WM holder. No reference pixels are copied, no corner masking or
tolerance is used; the window frame and its composition stay under
the actual WM. This verifies the JS renderer on this deterministic
corpus, not the complete native JS terminal application or real
interactive lifecycle.

| Cell | Client pixels | Frame pixels | WASM raw/client/frame differences | JS raw/client/frame differences | Raw vs composed self difference, all three |
| --- | ---: | ---: | --- | --- | ---: |
| C1 | 533862 | 557802 | 0/0/0 | 0/0/0 | 83 |
| C2 | 2135448 | 2231208 | 0/0/0 | 0/0/0 | 271 |
| F1 | 533862 | 557802 | 0/0/0 | 0/0/0 | 80 |
| F2 | 2135448 | 2231208 | 0/0/0 | 0/0/0 | 272 |

The residual is entirely a capture-layer mismatch, confirmed by
matching raw-to-raw and composited-to-composited unmasked RGBA for
all four cells. No remaining corner rendering differences to send
for native XFWM comparison. The exact old standalone JS C1 buffer
also equals the newly captured frozen raw canvas. The previous
prompt-specific native Bash comparison and full JavaScript application
activation are distinct, not claimed exact by this experiment.

Evidence .parity/terminal-matched-1356-evidence/ contains all raw
and composed buffers, screenshots, metadata, SHA256 inventory, exact
harness and fixture source, logs, and stack hashes. Recheck with
node tooling/compare-terminal-matched.mjs .parity/terminal-matched-1356-evidence/captures
which independently validates focus/geometry/transcript/hash metadata
and recomputes every RGBA difference with no mask. Private integration
tree removed after preserving evidence. No production terminal
registration or font workaround, no push.

### 2026-11-26 14:56Z registered application gate (blocked)

Owner source now has a default-off `port.ts` descriptor for terminal,
replacing `xfce4-terminal` only when selected. `application.ts` reads
actual Xfconf and legacy terminalrc preferences, guest passwd and
executable identity, and the translated CLI options. The worker uses
`PlatformServices.pty` and never substitutes a process or transcript:
opens the child after real grid allocation, passes actual input and
resize requests, forwards output, and closes the view after both child
exit and PTY EOF. The single-tab GTK view uses the existing VTE
Terminal, WidgetGrid, VteDrawingArea, keyboard/mouse, palette and scoped
raw guest Pango service. No diagnostic canvas swap in this path.

Focused strict TS compilation of the descriptor dependency graph and
52 tests pass (49 prior regressions and 3 new lifecycle/configuration
unit tests). Test double is confined to application.test.mjs. The
unit build uses .parity/full-port-unit/tsconfig.json extending
../../tsconfig.dom.json, compilerOptions {noEmit:false,outDir:'./js',
rootDir:'../../src',rewriteRelativeImportExtensions:true}, include
../../src/xfce/terminal/port.ts; execute the emitted application tests
with node --test. Results: .parity/full-port-unit/test-focused.log.

Shared dependencies are not all present in the requested stack.
`GuestPtyService` is declared but worker/sessionPage/sessionContract
have no actual PTY RPC service at provider 597cbfdd (also absent at
044a486). The worker refuses to launch if missing. Lil xan assigned
native-port-plan-2 the seam, so no private substitute, no candidate
build/browser run without it. Clipboard ownership, live WM title
RPC, GTK scrollbar adjustment and full menu actions remain incomplete;
requests are in .handoff/vgtk-api-requests.md. Single-tab only;
unsupported toolbar, dropdown, multitab and preferences paths are not
claimed complete. Menubar uses the approved existing GTK Box/menuitem
pattern. Initial VTE natural requisition, font/prompt rendering and
real window resize still require browser comparison.

Private source composition (approval mcp-20261126T151324-920301):
archive 7526fa5 on 9388e75, cumulative provider diff 9388e75..044a486
(includes c41f9a9 and prerequisites), cumulative xfwm diff
9388e75..43b3b24 (includes 79e7971), retaining both setAppId identity
and setSize initial placement in the one conflicted DesktopWindow type.
Applied raw Pango 7af4b65 and approved vgtk 6558280, 8cbf031, d642a24
individual deltas, plus owner source and harness. Full input hashes:
    9388e75b8ddefa189daaf88f2863f2e65b136885 Merge commit '32b5d64' into claude/integration-native
    c41f9a91e5d453818c2005ca30814071de621b42 Integrate native process and filesystem ABI with opt-in window identity and foreground routing
    044a4865ea8a05af313f15e43648ee0c63ad8b6e Refresh native terminal winsize from the real outer PTY
    79e7971dd210729f3a1f3d72c44b5ebcbf621cd6 Default to frozen-reference frame activation focus
    43b3b24b2123f1716a481aed299f1c6b01f2bc63 Keep client focus during passive GTK dock hover
    ce38a490444d8f36a3d03752dfede0d8a3e1a112 Record rebased terminal grid and exact client comparisons
    7af4b658b2a4ca117da701b66075fcd995b43343 Restore raw Pango layout and context metrics on master
    7526fa581f337857e3230f898a12eb7563eaaf5b Verify terminal parity with matched raw and composited captures
    65582801d34eeba08716ff2bb6a12e5f719c7d53 Forward native GTK window identity to the desktop resolver
    8cbf031acc91ef0c3ceeace1d2b631127e868402 Isolate GTK settings file preferences from Xfconf per native view
    d642a24a88094658f6b7641d96938408fadcc1c0 Resolve Pango font options from the owning GTK theme scope

Private indexed source tree before this status entry:
1d92978fec0fa4c07a35727151db0311d8400b4e. Retained in
.parity/full-port-stack, 106 MB after removing locally duplicated git
objects that are present in shared read-only alternates. No candidate
build yet, conditional build/browser allocation awaits shared RPC.

Frozen normal-launcher reference: actual trusted clicks Applications >
Terminal Emulator, real dsh$ prompt, typing, builtin rejection,
BusyBox rejection, plain ls /, pointer resize, exit. All four cells
complete the supported lifecycle, release the PTY and child/terminal
processes; exact color gate is unavailable. The real frozen dsh says
`ls: unrecognized option '--color=always'` and
`bash: /bin/busybox: No such file or directory`. Its native command
registry excludes busybox. No artificial ANSI output, no frozen changes.

| Cell | Initial client | Initial PTY | Resized client | Resized PTY | Exit |
| --- | --- | --- | --- | --- | --- | --- |
| C1 | 813x483 | 79x24 | 903x540 | 88x27 | 0 PTYs |
| C2 | 813x483 | 79x24 | 903x540 | 88x27 | 0 PTYs |
| F1 | 813x483 | 79x24 | 883x521 | 86x26 | 0 PTYs |
| F2 | 813x483 | 79x24 | 903x540 | 88x27 | 0 PTYs |

Initial frame 813x513 at (234,169) in all four. Resized F1 was
captured at its actual smaller settled allocation; no normalization.
Reference-only evidence: .parity/full-port-reference/final-captures,
final-captures.sha256 and original/failed runs in captures and
retry-captures. Capture script stores lossless gzip RGBA with SHA256
of decoded bytes. Browser slots released. No synthetic candidate.

`tooling/smoke-terminal-registered.mjs` launches using trusted panel
clicks, asserts selected registered view (candidate) vs WASM (ref),
records all six interactive states, and checks real PTY/process exit.
`node tooling/compare-terminal-matched.mjs --registered CANDIDATE_DIR
REFERENCE_DIR` checks per-state focus, DPR, geometry, actual PTY
transcripts/winsize and whole composited frame/client RGBA. Raw layers
are only comparable with equal scope (whole Broadway client vs VTE
only is not a match). No mask or resampling. Existing diagnostic mode
still passes all four cells; new registered comparison verifies frozen
capture hashes but returns exact=false for all four because candidate
is missing and color is unavailable. Native terminal is not a default-on
candidate. No push.

### 2026-11-26 16:26Z registered application, real PTY RPC

Private source composition from shared integration
4a9f702a1812a851969f598af93208d95ad08f1e, includes real PTY RPC
1073e8ad and shared clipboard 8c25dba9. Applied terminal owner files
through 6bc7b64 and raw Pango 7af4b65 (existing diagnostic wasm pair,
not shipping TS text path). Restored the previously approved frozen
WM placement/focus deltas 3011689/8d195f7/170041f/79e7971 and dock
focus 43b3b24 because the integration base did not include them;
preserved the newer app identity and clientPosition contracts in
the private three-way merge. Exact private tree:
d890b268e9eae3b5ab8e88e516dde2e99850072d.

Private corrections authorized by lil xan: missing NativeCliViewHost
type import (shared fix 3f6dfb96 subsequently published), and
nativeHost.ts openCommand.run now calls launchNative for a selected
replacement before spawn (shared fix relayed to native-port-plan-2).
The first boot omitted the bundled native-port-worker and C KFS
artifacts, then the first normal launcher click bypassed the registry
and started WASM; both failures retained. Rebuilt real Vite worker
from composed source, staged actual provider session/KFS/GTK resource
and previously hashed Pango pair. Strict desktop and Astro builds
passed. Candidate uses real normal Applications > Terminal Emulator
trusted clicks, native-terminal=1, kernel=c, no canvas swap, actual
worker process and child PTY. Clipboard and live title RPC already
exist in the integration base. Initial owner view's resize request was
overwritten by sessionPage.initialRequisition to 300x175. The private
matrix temporarily supplied natural VTE + measured menubar requisition
using GtkWindow.setSizeRequest and released the minimum after map.
This workaround is diagnostic-only at lil xan's direction; shared
default-size rule remains with port-vgtk-2. No fake scrollbar or
per-reference magic offsets.

All four registered candidates completed real typing, the builtin
ls rejection, BusyBox rejection, plain ls /, pointer resize and exit.
All child PTYs and terminal processes released. Actual new dsh prompt
is the colored U+2B22 user@vibeos prompt rather than frozen dsh$.
No synthetic bytes or prompt override. Both old/new dsh reject
ls --color=always / and /bin/busybox ls --color=always /.
The full colored ls gate is unavailable on both sides, no pass claim.
The harness now captures the actual drawingarea instead of the
first menubar label canvas, records real command completion rather
than requiring a particular rejection in the candidate, and checks
focus, viewport, screenshot size, exit process and PTY cleanup.

All candidate initial clients 802x483 @ (239,169), frame 802x513,
grid80x24; frozen 813x483 @ (234,169), frame813x513, grid79x24.
Candidate resize all898x551, frame898x581, grid89x27; frozen
903x540, frame903x570, grid88x27 in C1/C2/F2, 883x521,
frame883x551, grid86x26 in F1. Logical sizes, actual backing
pixels at respective DPR. Dimensions do not match so exact
same-size count is unavailable, not 0. Full unmasked local
top-left rectangle union diagnostics below count all overlap
differences plus every pixel present in only one rectangle.
No resizing, mask, tolerance, or raw-grid-to-whole-client compare.

| State | C1 client/frame | C2 client/frame | F1 client/frame | F2 client/frame |
| --- | ---: | ---: | ---: | ---: |
| prompt | 8563/10078 | 33577/39643 | 8562/10061 | 33576/39634 |
| typed | 9654/11169 | 37016/43082 | 9653/11152 | 37015/43073 |
| builtin-ls | 10687/12202 | 40476/46542 | 10686/12185 | 40475/46533 |
| color-ls | 13654/15169 | 50014/56080 | 13653/15152 | 50013/56071 |
| ls | 14838/16353 | 54022/60088 | 14837/16336 | 54021/60079 |
| resize | 25399/26503 | 96275/100828 | 49865/51447 | 96275/100820 |

Supported real lifecycle 4/4; registered exact parity 0/4.
Older matched deterministic diagnostic remains 4/4 exact. Comparator
now emits union diagnostics only for different dimensions and still
rejects parity. Owner initial title correction after matrix: VTE
m_window_title is an empty std::string; vte_terminal_get_window_title
returns data(), not NULL (vtegtk.cc:6739); pass empty string to title
format instead of null. Focused strict compilation and 52/52 owner
tests pass including new initial title assertion. This title correction
has not been recaptured in the browser matrix.

Actual native default first-map trace: separate private copy with
instrumented original terminal-screen.c, no ref edits, normal
Applications menu, same unflagged WASM original. C1 exact reference
geometry and grid, real lifecycle. Original trace:

    GEOM_HINT grid=27x2 cell=10x19 vbox_req=291x71 vbox_alloc=291x71
    toplevel_alloc=343x160 chrome=21x33 csd=52x89 base=73x122
    inc=10x19 min=113x141 mapped=0
    GEOM_REQUEST cols=80 rows=24 cell=10x19 terminal_req=272x40
    vbox_req=291x71 pad=2x2 requested=821x489 mapped=0

Existing owner constrainTerminalWindow produces 813x483 from
821x489 with actual base/min/inc. Original pointer resize yields
903x540/88x27. Missing shared explicit scrollbar adjustment, natural
GTK default-size handling, WM geometry hints (base/min/inc) for
first-map and interactive resize, and shell prompt oracle decision
remain. Relayed actual trace and measured gaps to lil xan and
.handoff/vgtk-api-requests.md. No artificial CSD offset. New TS text
layout replaces diagnostic wasm when shared stage 4 is ready.

Evidence .parity/registered-1626-evidence/ includes full source delta,
stack hashes, stage hashes, manifest, capture RGBA (lossless gzip),
screenshots, all failed attempts, comparator, matrix and trace,
52-unit test log, and SHA256SUMS. Recheck:

    node tooling/compare-terminal-matched.mjs --registered \
      .parity/registered-1626-evidence/matrix/captures \
      .parity/full-port-reference/final-captures

Recheck JSON exactly matches matrix report (red gate). Both private
scratch trees deleted at lil xan's direction after preserving evidence.
No shared source modifications, no push. Native terminal default-off.

## 2026-11-26 17:36Z: native WM geometry, VTE adjustment, GtkScrollable

Owner 03006758 + merged green shared 45c7398d (6bb73ab8),
then owner 88279232 (VTE logical scrollbar adjustment and view binding).
Private composition applied fa82d4a9, bdcfe79e, 705c6428, retaining
window identity/position contracts, and raw Pango API 7af4b65 for the
diagnostic renderer only. No reference changes. Strict TS/Astro pass,
53/53 owner tests (including ring-trim/resize/disposal adjustment test).

First-map with frozen measured native hints as diagnostic input only:
all four cells client 813x483, frame 813x513 at (234,169), initial
PTY 79x24 and title "Terminal -". Real title recaptured. Supported
lifecycle 4/4. No temporary minimum-size workaround. Resize candidate
903x540, frame903x570, PTY88x27 all four. Old F1 reference resize
883x521 / PTY86x26 remains a different-size union diagnostic.

a0d11f1b privately applied: actual themed provisional GTK requisitions,
without captured dimensions, derive vbox291x71, toplevel343x160,
CSD52x89, initial grid27x2, terminal req272x40, base73x122, inc10x19,
min113x141 and default request821x489. All four map exactly as above.
Theme gadget requisition must be queried before the parent measurement;
live percentage sizes must not become intrinsic pre-map requests.
Both incorrect provisional attempts retained. Dynamic and diagnostic
geometry matrices have identical RGBA counts. No captured constants in
the owner branch.

e5ff1a9a private placement diagnostic: actual scrollbar consumes 15px,
VTE798x458; all four supported lifecycles pass, initial geometry exact.
C2 first attempt did not launch from the normal menu click; the single
approved fresh retry passed. No simulated spawn, focus or terminal
output. Latest full unmasked equal-size client/frame differences:

| State | C1 client/frame | C2 client/frame | F1 client/frame | F2 client/frame |
| --- | ---: | ---: | ---: | ---: |
| prompt | 1399/1399 | 4892/4892 | 1398/1398 | 4891/4891 |
| typed | 2490/2490 | 8331/8331 | 2489/2489 | 8330/8330 |
| builtin-ls | 3523/3523 | 11791/11791 | 3522/3522 | 11790/11790 |
| color-ls | 6490/6490 | 21329/21329 | 6489/6489 | 21328/21328 |
| ls | 7674/7674 | 25337/25337 | 7673/7673 | 25336/25336 |
| resize | 7674/7674 | 25337/25337 | 42687/44167 union | 25336/25336 |

Full client/frame parity 0/4; all equal-size frame residuals equal
client residuals. Prompt diagnostic region counts (menu, VTE, scrollbar
strip): C1 (4,1379,16), C2 (6,4856,30), F1 (4,1379,15),
F2 (6,4855,30). Scrollbar strip differences confined to composited
bottom-right corner, physical bounds C1/F1 x804..812 y474..482;
C2/F2 x1608..1625 y948..965. No interior scrollbar difference.
Named prompt difference: actual current dsh colored user@vibeos prompt
versus frozen dsh$. Both shells reject the actual color-ls commands.
Not a successful color oracle. No normalization, crop mask or injected
output. Menubar/WM owner coordinates reported to lil xan.

Live logical scrollbar C1 trusted 20 echo commands and real thumb drag:
17 -> 0 -> 17, same PTY, exact restored backing-buffer hash and normal
exit. First attempt had insufficient drag travel for slider overhang;
retry preserved in scroll-smoke-retry.

850e40f4 privately applied, replacing standalone placement with
GtkScrollable drawing area and GtkScrolledWindow (propagate natural
width/height, placement from preference, actual adjustment ownership).
Strict TS/Astro pass. First actual C1 exposed DOM minimum sizing leak;
owner drawing now reports VTE minimum grid 2x1 and natural cell
requisitions independently of current canvas CSS size. C1 actual
normal lifecycle, 813x483 and PTY79x24, resize903x540 and PTY88x27.
Shared theme spacing is incorrectly 3px, although native resource
Adwaita gtk-contained.css wildcard specifies
-GtkScrolledWindow-scrollbar-spacing: 0. VTE width795 instead of798,
885 instead of888 after resize. Relayed to port-vgtk; no private
shared theme override. First scroll smoke picked hidden indicator
instead of the real range; read-only selector corrected to visible
role scrollbar / aria-orientation vertical. Actual retry PASS:
17 -> 0 -> 17, raw SHA256
bbc54652d9daf5e2b71ab9820842ec0d380f3085f34b258257d36173e1f4d919
restored exactly, same PTY and clean exit. The new wiring remains
private pending green shared integration and full matrix.

Evidence: .parity/registered-1711/.parity/ (captures, provisional-c1,
placement-captures, placement-c2-first-failure, placement-comparison.json,
scrollable-first-failure, scrollable-captures, scrollable-scroll-smoke-retry,
diagnostic-source.patch, provisional-source.patch, scrollable-owner.patch,
scrollable-composition.patch, owner-tests.log, build logs). All compared
against unmodified .parity/full-port-reference/final-captures from
ref-aefc3ef. Reproduce current full placement comparison from private
composition with:

    node tooling/compare-terminal-matched.mjs --registered \
      .parity/placement-captures ../full-port-reference/final-captures

Native terminal remains default-off; no push.

Read-only C1 live spacing trace: .parity/registered-1711/.parity/spacing-trace/
chromium-1-candidate.json, state.spacingTrace at prompt and resize:
both custom and original GTK spacing property empty, no matching
CSSOM rules, computed gap "0px 3px". Includes full outerHTML and computed
descendants (role-less zero-area overlay indicators, hidden horizontal
range, actual vertical range 15px). Normal menu, resize and exit pass.
Relayed exact path to vgtk owner. Coordinator authorized local owner
GtkScrollable + dynamic geometry commit before merging green shared
base. This owner commit requires the shared provisional geometry and
GtkScrollable APIs from the next integrated base; standalone 45c7398d
does not expose them. Actual composition strict build passed. Raw Pango
structural guard retained on owner branch. The pending 3px shared gap
is not fixed or bypassed by this commit.

## 2026-11-26: port-terminal-2 shared-base merge and live recapture

C1 trusted slider trace against untouched ref-aefc3ef and the prior
registered-1711 stage: .parity/slider-overhang-trace.json. Twenty real
shell echo commands; candidate adjustment 17 -> 0 -> 17, identical
restored backing hash and normal exit. Reference painted trough strip
x1032 y224 15x458, thumb x1036 y227/417 8x262; candidate DOM trough
x1033 y224 14x458, thumb x1032 y223/413 16x270. The latter overhangs
by 1px at each end; logical travel 190px. At 4px pointer increments,
188px not saturated, first sampled bound 192px in both directions.
Reference pointer y546->354 and 358->550, candidate y548->356 and
358->550. Reference bounds are inferred from rendered saturation,
not direct GTK adjustment values. Earlier renderer observation
816 at x232 vs 813 at x234 is recorded separately; this prior stage
had client 813 at x234 on both sides. Initial harness CDP and pressed
thumb color-detection failures retained; corrected trusted retry passed.
Trace relayed to lil xan; no application workaround.

True local merges 2fdfa3bd (a8e483fe) and 38214142 (5b5c978a).
Coordinator explicitly approved retaining only the newer owner
terminal.view.ts and PORT_STATUS.md on the first merge; second clean.
Inherited session iceauth.LICENSE whitespace left untouched. Strict
TS and owner tests 53/53 pass. Initial 38214142 browser matrix fails
all four before PTY because shared PangoTextLayout lacked measureUnits
and contextMetrics. Evidence .parity/merged-38214142/ (captures, logs,
matrix-comparison.json). Coordinator approved true clean merge 6921d4d5
of 7af4b658, restoring the raw Pango adapter (two shared renderer files,
no edits). Strict TS and Astro pass. Private diagnostic stage rebuilt
page and native worker and tracked session glue from 6921d4d5, reused
pinned provider WASM/data and raw Pango pair from registered-1711;
not a new native relink or production release. Exact stage hashes and
recipe in .parity/merged-6921d4d5/. Firefox uses read-only private
4a2e1cca focus helper and isolated Xvfb.

Actual normal terminal lifecycle 4/4 passes; all first-map geometry
exact, client 813x483, VTE 798x458, PTY 79x24. Resize 903x540 client,
VTE 888x515, PTY 88x27. Shared 3px gap absent without terminal spacing
changes. Fresh frozen F1 recapture with same trusted drag gives 903x540
(88x27) vs old reference 883x521 (86x26); old capture kept unchanged.
With fresh F1 reference, geometry exact 24/24 states. Unmasked full
client/frame RGBA differing pixel counts (client equals frame in each):

| State | C1 | C2 | F1 fresh | F2 |
|---|---:|---:|---:|---:|
| prompt | 1395 | 4886 | 1394 | 4885 |
| typed | 2486 | 8325 | 2485 | 8324 |
| builtin-ls | 3519 | 11785 | 3518 | 11784 |
| color-ls | 6486 | 21323 | 6485 | 21322 |
| ls | 7670 | 25331 | 7669 | 25330 |
| resize | 7670 | 25331 | 7670 | 25330 |

Prompt diagnostic region counts (menu/VTE/scrollbar): 0/1379/16,
0/4856/30, 0/1379/15, 0/4855/30. Full parity 0/4, no normalization
or masks. The actual colored user@vibeos dsh prompt differs from frozen
dsh$; all actual transcripts differ, and both shells fail color-ls.
Remaining shell output parity belongs to dsh owner; shared scrollbar
corner/overhang evidence relayed to vgtk. No owner spacing change;
HOLD remains in effect. Native terminal default-off; no push.

Evidence .parity/merged-6921d4d5/{captures,matrix-comparison.json,
f1-fresh-reference,f1-fresh-comparison.json,matrix-with-fresh-f1.json}.
The matched-reference directory links unchanged original C1/C2/F2
captures and separate fresh F1; combined comparison remains nonzero.
Stage scripts, hashes, logs, raw RGBA captures and frozen reference
files retained; temporary rebuilt dist, dusk and duplicate worker
outputs removed after testing. Next: wait for dsh and shared renderer
owners to resolve named residuals, then exact unmasked four-cell gate.

## 2026-12-01: stages 2 to 6 on master's foundations, default on

Branch claude/terminal-flip (worktree terminal-dsh-27e7b7), base 20306465.
The terminal app, VTE model and dialogs from claude/terminal-dsh-27e7b7
(2322c197) are rebased onto the landed foundations #1 to #3 and rewired to
the canonical modules: the libxfce4ui XfceShortcutsEditor
(src/xfce/libxfce4ui/xfce-shortcuts-editor.ts), GtkMenuBar.windowKeyEvent
for Alt and F10, GtkWindow.setMnemonicModifier for shortcuts-no-mnemonics,
and use-underline labels and buttons in the Preferences dialog.
src/vgtk/platform/nativeDefaults.ts lists 'terminal' in defaultNativePorts;
native-terminal=0 keeps the wasm xfce4-terminal and native-all=0 every
wasm program. kernelFeatureDefaultPorts is not on master yet (xfce4-session
flip, f1326097); terminal joins it when that lands.

### Behavior differential

tooling/terminal-differential.mjs runs one scripted session with real
keyboard and pointer input on ?native-terminal=0 and on =1, each in a fresh
profile, and compares per step the bytes typed into the PTY, the bytes the
shell answered, the PTY size, the WM windows (title and geometry), the
saved screen and scrollback text (Terminal > Save Contents into a guest
file) and the xfce4-terminal xfconf channel before and after. Steps: launch
from Applications, echo, history, line editing, Ctrl+C on sleep, tab
completion, OSC 0 title, stty size, tty, environment, colored ls, 120 lines
of scrollback, Save Contents, Shift+PageUp/PageDown, double click + copy +
paste and the unsafe paste dialog, open/switch/close a tab, Zoom Out and
Normal Size, Set Title, Preferences with mnemonics, a second Save Contents,
exit.

Fixes the differential forced, all on this branch:
- the window opened at the top left at 802 px with a 78x24 PTY; it now
  stays unmapped until window-show and opens at 234,169 813x513, 79x24;
- a second tab resized the window to 817x546 with 80x24 PTYs; the new
  tab no longer force-resizes from update_scrolling_bar and the VTE
  queues a resize on a grid change (vte Terminal::set_size);
- a title escape grew the client past the frame (GtkWindow reapplied its
  default size on a title change, src/vgtk/widgets/window.ts);
- Ctrl+C killed dsh (exit 130) and the JS terminal's shell sent different
  bytes (no ESC[?2004l, ^C echoed): the shell now takes nativeHost's PTY
  path like the wasm terminal's (src/dom/nativeHost.ts startBridge);
- Save Contents opened a 247x156 chooser; it is 800x600 with the Name
  entry focused and Save insensitive until a name is typed;
- Edit > Preferences opened unfocused (menu items activated before the
  menu shell went down, src/vgtk/widgets/menu.ts);
- focus stayed on the body after a dialog or a closed tab (Firefox);
- hidden notebook pages drew their combo labels over the visible page;
- icon-name images (toolbar, tab close, dialog buttons) were empty; the
  worker looks them up in the guest icon theme (icon-lookup).

### Named wasm defect (not compared)

Zoom In (<control>plus): under Broadway the wasm GTK accel match does not
consume Shift for '+', so Ctrl+Shift+= never zooms the wasm terminal
(probe 2026-12-01: 79x24, 813x513 unchanged in Chromium). The JS port
zooms, as GTK on a real keymap does. Zoom Out and Normal Size match.

### Preferences dialog layout parity (2026-12-13)

Fixed Preferences dialog layout geometry and chrome in
`src/xfce/terminal/preferences-dialog.view.ts` and `src/vgtk/theme/liveTheme.ts`:
default dialog size set to 657x715, notebook `show-border: true` with `.frame`
border around the notebook tabs and stack, `window-close` Close button icon
resolved via `{gicon: true}` (`window-close-symbolic` fallback in `main.ts`),
unchecked checkbox indicator mask fixed in `liveTheme.ts`, and `org.xfce.terminal`
dialog frame icon resolved via `mountTransient`. Function (mnemonics, writes) matches.
