# Mousepad and GtkSourceView port

Base: d8f6bd5. Upstream: Mousepad 0.7.0 e9b6bebf and GtkSourceView
4.8.4, including the vibeOS static GtkSourceView patch. No dependency additions.

## Stages and estimated cost (written before implementation)

Estimates are engineering effort, not deadlines. Disk/RAM estimates are peak
incremental devbox use for individual stage validation, not cumulative.
Ask lil xan before every build, server or browser run. Use private .parity.

| Stage | Scope and acceptance | Effort | Disk / RAM / validation minutes |
| --- | --- | --- | --- |
| 1a | GtkSourceIter, buffer/undo/marks/regions, upstream unit vectors, Unicode offsets and cursor boundaries | 3-5 days | 0.1G / 1G / 3 |
| 1b | GtkSourceBuffer/View on real vgtk GtkTextBuffer/View, gutter, indentation, whitespace, bracket matching, IME, selections and undo | 5-9 days | 0.5G / 2G / 15 |
| 2 | Language manager, parser-2, regex and context engine; load original .lang definitions unchanged; incremental highlight and compare tags against native | 8-15 days | 0.5G / 2G / 15 |
| 3 | Style scheme parser/manager, inheritance, chooser and rendering; original XML unchanged | 3-5 days | 0.5G / 2G / 10 |
| 4 | Search settings/context and regex replacement, async occurrence counting, cancellation and native vectors | 4-7 days | 0.2G / 1G / 5 |
| 5 | Mousepad file/encoding/history/settings, documents, tabs, windows, actions, menus and dialogs, guest file operations | 8-15 days | 0.5G / 2G / 15 |
| 6 | Preferences, plugins, print, application startup/remote invocation, descriptor and lifecycle integration | 5-10 days | 0.5G / 2G / 15 |
| 7 | Native comparison fixtures, all windows, menus, popups and preferences at 1x/2x on Chromium and Firefox; full desktop smokes and crash regression | 5-10 days | 3G / 4G / 30 per run |

Stage 1 starts with the source iterator logic, independently of GTK's yet
unimplemented text primitives. No replacement text widget, no browser
textarea as a substitute, and no fake production adapter. Keep function order
and names, one module per upstream C file, with omissions recorded.

## Integration and blockers

- Requested GtkTextBuffer, GtkTextIter, GtkTextMark, GtkTextTag and GtkTextView
  in the shared vgtk API request file. The 2026-11-25 API accepts text
  widgets in principle but has not published concrete signatures.
- Application ID is org.xfce.mousepad (main.c and mousepad-private.h).
  Need application-level bus/remote command semantics and multiple windows,
  including --disable-server non-unique invocation; do not register a
  descriptor that suppresses the wasm application until implemented.
- Settings: inspect upstream GSettings schema/store and xfconf integration;
  do not invent an xfconf channel or silently map GSettings to one.
- Live regression item 4: first wasm Mousepad launch on a boot dies in
  g_action_get_state on a pthread (symbolized offset 4942433; prior offset
  4939362). Caller and root cause not yet proven; snap-v86 owns wasm fix.
  Native action registration/state reads must be ordered in the shell Worker,
  with no read of an unregistered/disposed action. Test first launch and
  stateful action/menu initialization explicitly.

## Verification

Nothing is parity-certified yet. The switch native-mousepad=1 remains
unregistered/default off until real integration is available. Node tests
do not establish GTK, browser or wasm parity.

### Stage 1a: iterator milestone

- Translated all functions in gtksourceiter.c, in source order, against a
  narrow structural GTK iterator adapter. Production binding is pending
  the published vgtk text API.
- Node: 170/170 passed, including 168 assertion vectors from
  testsuite/test-iter.c and two additional selection/count checks.
  Fixture adapter covers the upstream fixture alphabet only; actual
  Pango segmentation, hidden text and grapheme semantics remain untested.
- No build, dev server or browser run.

### Stage 1a follow-up (2026-11-25)

Merged claude/vgtk-hooks at 16f75fc (including ac2fa40). Reference
is read-only .parity/ref-aefc3ef in the main checkout; no shared output.
Read 231192f: mousepad_application_action_quit activates file.close-window,
which can destroy the last document, window, action group and action,
then reads that action's state. The patched C holds a reference across
activation and the state read. Native implementation must retain the
action/result across closure, including cancellation, with a SIGTERM
first-launch regression. This is a quit-time lifetime bug, not an
uninitialized action as originally hypothesized.

- All 168 upstream vectors and two extra tests pass on actual vgtk
  GtkTextBuffer/GtkTextIter (170/170). Strict TS isolated build passed
  through slot build with lil xan approval mcp-20261125T222651-dc2331.
- textIterAdapter.ts bridges still-missing GtkTextIter operations; Intl
  segmentation, line boundaries and visible search are provisional,
  not Pango equivalence. Exact API requested from port-vgtk.

### Stage 1a: GtkSourceBuffer partial translation

- gtksourcebuffer.ts subclasses actual vgtk GtkTextBuffer: bracket matching
  (context masks, scan limit, left/right precedence), delayed matching tags,
  context class toggles, selection preservation, case change, join and sort,
  implicit trailing newline and highlight properties.
- 84 upstream buffer vectors plus two additional tests pass; 256/256 total
  with iterators. Bracket class vectors use explicit test tags; they do not
  certify C language parsing. Strict isolated TS build passed under
  mcp-20261125T222837-954ec5.
- Unported functions listed in module header. Undo, source marks, language
  engine, search contexts, full style scheme, exact GLib Unicode/locale
  semantics and minimal-damage tag updates still outstanding.

### Stage 1a follow-up: search, undo, language and style loading

- Search settings and partial search context are bound to GtkSourceBuffer.
  Tests cover occurrence counts, nonoverlapping forward/backward navigation,
  wrap-around, edits, captures, lookaround, replacement, UTF-8 offset handling,
  cancellation and disposal. Regex uses JS RegExp, not PCRE; the incremental
  region scanner, complete GLib replacement syntax and exact Unicode folding
  remain outstanding.
- Default undo manager is bound to GtkSourceBuffer, including grouped edits,
  merge rules, history limits, modified state, nested non-undoable actions
  and selection restoration (upstream bug 672893).
- Language and style managers read pinned upstream files unchanged via a
  worker-compatible XML reader and injected guest FileSystem. Language
  metadata, style identifiers, filename/MIME guessing, scheme inheritance,
  priority, color resolution and cache are present. Language context parsing,
  highlighting engine, RNG validation, MIME database integration, exact
  locale ordering, Gdk named colors and GtkSourceView CSS application remain.
- Strict isolated TypeScript build and Node suite passed 290/290 under
  lil xan go mcp-20261125T224331-2ca65f. Logs in private
  .parity/mousepad-tests/combined.log. No browser or server runs.
- The full Mousepad application, first-launch/quit regression and exact
  Chromium/Firefox RGBA comparison against .parity/ref-aefc3ef remain
  unimplemented. Native switch stays off; no parity certification.

### Stage 1a: source marks

- Ported GtkSourceMark and ordered GtkSourceMarksSequence, connected to
  actual vgtk buffer mark-set/deleted signals and source-mark-updated.
  Four upstream test-mark.c cases and one gravity/move/range/lifetime
  regression pass. Strict build and combined suite: 295/295, lil xan
  mcp-20261125T224455-0b4b54. Mark ownership adapter remains pending
  GtkTextMark.getBuffer() in vgtk; requested exact API.

### Stage 1a: region algebra

- Ported GtkSourceRegion add/subtract/intersect, bounds, iterator and
  debug representation with actual vgtk left/right-gravity marks.
  Four upstream test-region.c cases and one edit/iterator regression pass.
  Strict build and combined suite: 300/300, lil xan
  mcp-20261125T224736-25728f. GList translated to array indices; split
  invalidates iterators explicitly (upstream misses timestamp update).
  WeakRef plus deleted insert-mark check bridges weak notification;
  exact API request appended. Region-based search scan not yet wired.

### Shared mark ownership (2026-11-26)

Merged 32b5d64, including e6007f8 and mandatory 2362c29. Removed
GtkSourceMark owner field/override, use inherited weak getBuffer. Region
disposal checks inherited mark ownership. Cross-buffer attach, disposal,
reattach regression passes; strict isolated build and 301/301 Node tests
under mcp-20261126T122713-d2f6f6.

### Application integration slice (2026-11-26)

- Opt-in port.ts with actual native runtime, worker-side app/window/document
  models and guest UTF-8 file IO; page-side vgtk notebook, GtkSourceBuffer,
  GtkTextView and menu/dialog adapters. Flag default off. Per-launch one
  WM window pending GApplication unique remote activation/multi-window API.
- 231192f translated: retain close action across activation and window
  destruction, inspect retained result, restore session handler on cancel.
  Tests cover last-window destruction, multi-window model cancellation,
  first native runtime launch and post-SIGTERM processExited notification,
  repeat launch, dirty close rejection and guest save. This is a Node
  lifecycle test, NOT a delivered kernel signal or browser regression.
- Strict isolated compile including view and descriptor, 305/305 Node
  tests under mcp-20261126T122937-1da43f. No browser test yet.
- Gaps: GtkMenuBar and WM title setter, graceful pre-exit SIGTERM callback,
  cancellable WM close result, multi-window host, GSettings persistence,
  encoding/BOM/newline conversion, Save As, remaining menus/dialogs/actions,
  preferences, full GtkSourceView and exact renderer. Explicit API requests
  appended; partial UI not parity certified. Dirty close currently rejects
  host close RPC to keep the window alive pending explicit discard/save.

### Region-driven literal scanning

- Single-line visible literal searches now use GtkSourceRegion dirty ranges,
  100-line idle batches, and visible-range priority. Insert/delete tracking
  preserves untouched match tags and shifts suffix occurrence offsets; marks
  carry invalidation through edits. Async navigation yields between batches.
- Multiline, hidden text and regex remain conservative ordered full-subject
  scans. Complete upstream adjust_subregion/PCRE partial-match and task-region
  behavior, invisible property changes, exact Unicode folding, and very long
  single-line scheduling remain pending. Synchronous navigation finishes scan.
- Strict isolated compile and 308/308 tests under
  mcp-20261126T123108-325fd7, including distant-range preservation, dirty
  region edits and hidden/multiline fallbacks.

### First real-session RGBA probe (2026-11-26)

- Reference: immutable `.parity/ref-aefc3ef`, session base
  `0a2a5de8c9da0b53`; original wasm Mousepad, fresh profiles,
  1280x800 logical viewport, RenderAtScreenResolution enabled.
- Candidate: private detached integration of 41005ab with the published
  native-port-plan held-17 patch on dfa92d5 (temporary snapshot b699aac).
  The one nativeSession.ts merge conflict was resolved only in the private
  stage, retaining both native routing and desktop identity. Matched held-17
  www and KFS artifacts, shared native text rasterizer, pinned D-Bus JS
  modules and restaged Dusk were used. Strict TypeScript and Astro passed.
  Candidate session base 4205691bb29dbd83. No shared asset writes.
- Earlier candidates failed boot on missing D-Bus modules, setCliHost or
  setBinaryRuntime, then failed native window creation on missing lstat
  (font enumeration reported No guest font matching Sans 10). Matched
  held-17 resolves the latter. This was an integration dependency, not a
  Mousepad font fallback.
- Private browser approvals mcp-20261126T124212-9dcf79,
  mcp-20261126T124646-cf0662 and mcp-20261126T125122-e26930. Fresh
  Chromium profiles and headed Firefox on isolated Xvfb with xfwm4
  compositor disabled. Real session launch, active WM frame, stable crops.
  The native root is asserted inside the same WM frame used for reference
  crops; its text drawing canvas is not mistaken for wasm GTK backing.
- Raw RGBA differences (pixels, no translation, scaling or tolerance):

| Browser / DPR | Client | Frame | Entire viewport |
| --- | ---: | ---: | ---: |
| Chromium 1x | 5417 / 307200 | 22051 / 326400 | 473134 / 1024000 |
| Chromium 2x | 21616 / 1228800 | 86867 / 1305600 | 1886502 / 4096000 |
| Firefox 1x | unavailable | unavailable | unavailable |
| Firefox 2x | unavailable | unavailable | unavailable |

- Both Chromium frame dimensions match (640x510 logical), client 640x480.
  Reference origin (320,145), candidate (0,27); placement belongs to
  xfwm-parity. Client first 24 logical rows are exact at both Chromium
  scales; differences in rows [24,48), [48,450), [450,480) respectively
  2617,804,1996 at 1x and 10468,3216,7932 at 2x. Client and frame max
  channel delta 242. Viewport max delta 255. Further application/editor
  rendering work is required; do not promote the flag.
- Actual native PID 20 (runtime js) in Chromium on both scales; kernel
  SIGTERM exit events code 0, signal 15. This validates first-launch
  process-exit plumbing, not graceful pre-exit handling or dirty dialog
  behavior. Frozen reference Chromium both scales and Firefox 1x timed
  out waiting for SIGTERM exit; Firefox 2x reported code 0, signal 0.
  An earlier reference Chromium 1x worker reported memory access out of
  bounds with the mapped frame still visible; these are diagnostic frozen
  reference pixels, not proof of a healthy reference launch.
- Firefox reference both scales captured, including exact backing dimensions.
  Native Firefox at both scales mounted Untitled 1 - Mousepad (vo-window-2, PID 20,
  runtime js) but BiDi timed out after 90s in browsingContext.setViewport
  after focus. No valid candidate crop, and no inferred pixel count.
- Both Firefox candidate attempts have the same 90s BiDi timeout; stop
  per coordinator. No four-cell RGBA certification. Coordinator assigned
  WM placement to xfwm-parity and runtime lstat to native-port-plan-2.
  Private build, captures, profiles and temporary worktree removed after
  recording results, per coordinator.

### Integrated placement and document allocation, four-cell probe (2026-11-26)

Private integration 1872fd1 composed 9388e75, c41f9a9 (including lstat),
3011689, 8d195f7, 170041f and 0c92e90. The private types.ts conflict
resolution retained both WindowApplicationIdentity and initial sizing.
Matched c-kernel-005765 www/KFS and pinned Dusk were staged read-only;
strict TS and Astro passed. Baseline session 108c631759994821, corrected
session 419e9f678c71015a. Both used native-mousepad=0/1 and
xfwm-frame-focus=1; default frozen placement, no upstream-placement override.
Reference was the immutable aefc3ef site, fresh profiles, 1280x800 logical
viewport and enabled RenderAtScreenResolution. No mask, normalization or
alignment. Firefox uses isolated Xvfb/Xfwm4 and one conditional setViewport
after navigation and settled browser focus, none after application focus;
PNG dimensions asserted at capture. Both Firefox scales succeeded.
Chromium 2x baseline failed the stable-frame gate; retry with 200ms polling
plus (attempt mod 5)*31ms extra sampling delay (0/31/62/93/124ms) accepted
two consecutive exactly equal unmasked frame crops. Three early C2 pairs
differed by 60 pixels. No selection based on reference similarity.

Owner change: mousepad_window_create_notebook packs with PADDING=2.
mousepad_document_init constructs a GtkScrolledWindow with automatic
policies and GTK_SHADOW_ETCHED_IN, containing GtkSourceView. Restored
these allocations via actual vgtk widgets and the mousepad style class.
Notebook page identity and destruction now refer to the document wrapper;
text focus and edit ownership stay on the child view. The temporary flex
allocation retains current GtkTextView DOM scrolling pending shared
GtkScrollable adjustment binding. Statusbar remains hidden per schema.
Strict isolated TS and 308/308 Node tests (slot mcp-20261126T133212-3d52ff);
initial test runner failure was missing scratch CommonJS package marker,
not a code regression. Full private strict TS and Astro build also passed.

| Cell | Baseline client / frame | Corrected client | Corrected frame | Corrected viewport |
| --- | ---: | ---: | ---: | ---: |
| Chromium 1x | 5393 / 5786 | 708 / 307200 | 1101 / 326400 | 1398 / 1024000 |
| Chromium 2x | stable gate timeout | 2620 / 1228800 | 4066 / 1305600 | 5061 / 4096000 |
| Firefox 1x | 5377 / 5753 | 682 / 307200 | 1058 / 326400 | 29406 / 1024000 |
| Firefox 2x | 21480 / 22986 | 2680 / 1228800 | 4186 / 1305600 | 5240 / 4096000 |

All four corrected captures: reference/candidate frame at (320,145),
640x510 logical; client at (320,175), 640x480. The notebook allocation is
(0,27) 640x451 in client coordinates, frame border 1px #cdc7c2,
text viewport (1,28) 638x449. Exact client residual bands, logical rows:

| Cell | y=24 divider | y=28..47 caret | y=450..479 bottom | Titlebar icon (frame minus client) |
| --- | ---: | ---: | ---: | ---: |
| Chromium 1x | 640 | 17 | 51 | 393 |
| Chromium 2x | 2560 | 8 | 52 | 1446 |
| Firefox 1x | 640 | 17 | 25 | 376 |
| Firefox 2x | 2560 | 68 | 52 | 1506 |

Rows 0..23, 25..27 and 48..449 exact in all four. Divider reference
RGB(222,221,220) vs candidate RGB(221,220,219); shared theme paint rounding.
Caret reference RGB(13,13,13), 1px x17px at client (3,28) in C1;
candidate browser caret blinks and is not GTK insertion-cursor rendering.
Lower corner pixels and overlay indicator rounding remain in shared WM
compositing/scrollbar path; no per-app color/clip hack. Titlebar icon is
shared native host mapping, NativeViewOptions lacks an icon field.
Full viewport differences outside frame also include live desktop/panel
pixels; not claimed as editor differences.

Build slots mcp-20261126T132840-3b75a0 and mcp-20261126T133521-d42951;
browser slots mcp-20261126T133024-78985a and mcp-20261126T133610-764fff.
Exact RGBA not achieved, keep flag off. No additional signal/behavior
verification in this visual sweep. Shared renderer and icon requests sent.

### Identity, menubar and default frame focus retest (2026-11-26)

Offline connected components of the earlier F1 viewport minus its exact
frame rectangle: 28348 pixels outside (1058 inside), of which 28062
were in the bottom dock at inclusive x458..821,y719..799, 252 in the
top panel icon x114..129,y5..20 and 34 in the top-right panel region
x1165..1170,y14..21. Reference dock was retracted and native expanded.
This was not an editor-rendering difference.

Owner e1fbc48 passes desktopId org.xfce.mousepad.desktop and iconName
org.xfce.mousepad from the upstream org.xfce.mousepad.desktop.in to
host.openView. The existing first-launch regression asserts identity
and runtime-supplied argv[0]. Private 67f9446 composed c41f9a9 on
9388e75, xfwm 79e7971 (including 3011689/8d195f7/170041f/f5ef545),
vgtk 58cdc75 (including 6558280 and 3cf97c1), and 99404aa, plus
the exact e1fbc48 owner diff. Private types.ts merge preserved both
identity and initial-size options. Matched staged kernel, Dusk and
text rasterizer; strict TS/Astro and 308/308 Node tests passed.
Candidate site 312a47482d71abdc; reference unchanged 0a2a5de8c9da0b53.
Only native-mousepad=0/1, no focus or placement override.

First retracted dock gate rejected both Chromium reference attempts:
the launcher stayed shown. Used f5ef545 real pointer move (489,798)
and a shown endpoint instead, with both sides asserting actual panel
geometry/backing and PNG dimensions. All final captures use the same
top panel (0,0,1280,27) and dock (487,751,306,49), DPR-scaled backing.
Raw exact comparisons, no mask, normalization, or aligned replay.
Two consecutive exactly equal frame crops, varied sampling as before.
Build and browser approval mcp-20261126T141040-833121; separate C1/C2
reference retry mcp-20261126T141508-d58cf9. No BiDi timeout.

| Cell | Client | Frame | Viewport | Outside frame |
| --- | ---: | ---: | ---: | ---: |
| Chromium 1x | 68 / 307200 | 68 / 326400 | 115 / 1024000 | 47 |
| Chromium 2x | 162 / 1228800 | 162 / 1305600 | 290 / 4096000 | 128 |
| Firefox 1x | 42 / 307200 | 42 / 326400 | 90 / 1024000 | 48 |
| Firefox 2x | 120 / 1228800 | 120 / 1305600 | 136 / 4096000 | 16 |

All frames (320,145) 640x510 logical, clients 640x480.
Titlebar/icon and menubar divider differences now zero in all four.
Computed divider paint rgb(222,221,220), alpha byte 25. Residual:

| Cell | Caret | Lower corners/edge | Other in frame |
| --- | ---: | ---: | ---: |
| Chromium 1x | 17 | 51 | 0 |
| Chromium 2x | 68 | 94 | 0 |
| Firefox 1x | 17 | 25 | 0 |
| Firefox 2x | 68 | 52 | 0 |

Firefox bottom differences lie entirely in outermost 12 logical
columns, max channel delta 57 (F1: left13 right12; F2: left27 right25).
79e7971 default did not remove them. All four native captures have
document.hasFocus() true and active Mousepad frame but DOM focus
on vo-gtk-surface outside the frame after pointer moves to dock;
reference has vo-gtk-holder inside vo-window-2. This is a remaining
focus gate failure, not evidence of exact client focus. The comparison
does not certify focused parity. Shared WM/vgtk focus and exact GTK
insertion cursor are still needed; no owner-side pixel workaround.
Raw evidence in .parity/identity-captures/report.json and paired PNGs.
Flag remains off.

### GtkTextView caret and passive dock hover retest (2026-11-26)

Owner merged a8e483fe at 012c8a6f, no rebase or push. The integrated
tip already includes 6c8868fb as d259414f. Private scratch merge
f075e34c additionally takes 5b5c978a. Built the existing guest text
rasterizer from scratch-tree source and staged the session privately
from copied green program payloads and scratch-tree JS; regenerated
manifest, worker and content-addressed site 19193f81e25a3dea.
Strict TS/Astro and 308/308 Mousepad tests passed.
Approved build mcp-20261126T175603-9c0ac3, browser
mcp-20261126T175716-367535. All eight captures fresh, no BiDi timeout.
Same shown dock geometry, trusted titlebar click and hover at
(489,798), fixed 12500ms wait after the 1800ms hover settle for
the default GTK blink timeout. No masks or screenshot-phase selection.

| Cell | Client | Frame | Viewport | Outside frame |
| --- | ---: | ---: | ---: | ---: |
| Chromium 1x | 51 / 307200 | 51 / 326400 | 185 / 1024000 | 134 |
| Chromium 2x | 52 / 1228800 | 52 / 1305600 | 482 / 4096000 | 430 |
| Firefox 1x | 25 / 307200 | 25 / 326400 | 66 / 1024000 | 41 |
| Firefox 2x | 52 / 1228800 | 52 / 1305600 | 186 / 4096000 | 134 |

| Cell | Caret before | Caret now | Lower corners before | Lower corners now |
| --- | ---: | ---: | ---: | ---: |
| C1 | 17 | 0 | 51 | 51 |
| C2 | 68 | 0 | 94 | 52 |
| F1 | 17 | 0 | 25 | 25 |
| F2 | 68 | 0 | 52 | 52 |

Reference and candidate both have precisely 17 opaque RGB(13,13,13)
pixels at client x3,y28..44 (1x) and 68 at x6..7,y56..89 (2x).
No titlebar, divider or other client differences. Frame geometry
(320,145) 640x510, client 640x480, all cells exact. Remaining lower
corners are renderer paint. Outside-frame differences remain with
the shown dock/tooltip and top panel; full viewport is not exact.

Passive dock hover focus PASS 4/4 on candidate and 4/4 reference.
Before hover, after hover, and at capture, active focus owner
vo-window-2 in every cell; native g-text, reference vo-gtk-holder.
A trusted pointer move and real ungrabbed tooltip were observed in
each capture. No owner escape in trace after trusted hover, with
document.hasFocus() true. Candidate GTK caret rectangle at frame
(3,58) 1x17 and CSS rgb(13,13,13), native browser caret suppressed.
Relayed results to lil xan for xfwm-parity-2. Evidence raw PNGs,
focus trace JSON and report in .parity/caret-captures/.
Flag remains off by default; no push.

### GApplication, multi-window and remote activation (2026-11-28)

- Closes the "per-launch one WM window pending GApplication unique remote
  activation/multi-window API" gap above. A mousepad exec is now a kernel
  CLI process (port.ts `cli`, real PID and exit status) running
  GtkApplication org.xfce.mousepad on the shared layer from 4f7b8676
  (src/vgtk/platform/gapplication.ts). The first instance owns the name and
  maps one WM toplevel per MousepadWindow; a later `mousepad FILE` forwards
  its command line and exits with the primary's status, as the wasm build.
- mousepad-application.c translated: option entries and opening-mode
  (mousepad-options.ts), handle_local_options (--version text, --quit through
  the primary's app.quit action, --disable-server as NON_UNIQUE,
  --list-encodings, encoding transfer in the options dict), command_line
  (--opening-mode tab/window/mixed with the invalid-mode message, --line and
  --column with the 1-based line shift, remaining files resolved against the
  remote's cwd), activate, open, get_window_for_files and action_quit
  stopping at the first window the user keeps.
- Window side: per-window close-window with a per-document discard prompt
  answered by that window's view, Close Window and Quit as separate actions
  (the menu mapped Close Window to quit), New Window (Ctrl+Shift+N), Ctrl+Y
  redo, the stray Document > Encoding item removed, the title updated on
  edit, save and tab switch (it was set once at launch), the active window
  following focus as gtk_application_get_active_window does.
- Not translated here and not faked: --preferences prints that the dialog
  is missing and exits 1; session restore; detach tab and dragging tabs
  between windows.
- Settings: gsettings-keyfile.ts (GLib gkeyfilesettingsbackend.c, GKeyFile,
  GVariant text format), mousepad-settings-store.c and mousepad-settings.c.
  The JS port reads and writes the wasm build's $XDG_CONFIG_HOME/Mousepad/
  settings.conf with the same bytes as host GLib 2.84.4 in every compared
  sequence (mousepad-settings.test.mjs 7/7, differential against a C
  GKeyfileSettingsBackend oracle). Wired so far: opening-mode, and the file
  keys mousepad-file.c reads (add-last-end-of-line, make-backup,
  monitor-changes, default-encoding). The other keys have no consumer until
  their UI is translated.
- Files: mousepad-file.c and mousepad-encoding.c translated in full order
  (mousepad-file.test.mjs 9/9, mousepad-encoding.test.mjs 10/10). Open and
  save keep each file's encoding, BOM and line ending; the final newline is
  added only when add-last-end-of-line is on (the old stub always added it).
  Exact against host glibc iconv: the Unicode encodings and 38 single-byte
  charsets. The CJK multibyte charsets (GB18030, GBK, BIG5, EUC-JP,
  SHIFT_JIS, EUC-KR and others) fail as an unsupported g_convert does,
  where the wasm build converts them: a known differential gap.
- Tests: src/xfce/mousepad/mousepad-gapplication.test.mjs 4/4 over the real
  JS bus (primary plus remotes in tab and window modes, bad option errors
  from GLib's parser, --quit with and without a primary, per-window dirty
  close and cancel, independent --disable-server instances, --version and
  --help, abort), mousepad-application.test.mjs 3/3. No browser run yet.

### 2026-11-28 gate harness and the F2 launchNative bug

- Site build (protected) and lite build pass on this branch rebased onto
  origin/master 928a3753, with public/native a real copy of native-current
  (a7fa4c5d), only native-port-worker.mjs rebuilt into it.
- Shell smoke 18/18 with flags off (no default change) on the full and lite
  builds. Session smoke (12/12) not run: it needs the session-wasm www
  staged, a separate build; these ports do not flip, so this is harness
  validation only.
- tooling/smoke-gapplication-ports.mjs (new) launches mousepad and Thunar
  as GtkApplication processes in the real native session with
  native-mousepad=1 and native-thunar=1: primary plus remote tab and window,
  --version, --quit for Mousepad; primary, a D-Bus DisplayFolder window and
  --quit for Thunar. PASS in Chromium 1x and 2x and Firefox 1x and 2x,
  launchNative at every cell included.
- Coordinator reported a master bug: with native-mousepad=1 in Firefox at
  2x only, launchNative throws (on origin/master a7fa4c5d too, so not from
  this branch's commits). Root cause: on master mousepad is a GUI-routed
  port, so src/dom/nativeSession.ts openNativeSessionApp does
  `await session.launchNative(argv)`, launchNative does
  `await nativePorts.launch(argv)`, and an openView failure at Firefox 2x
  propagates out of launchNative. This branch routes mousepad through the
  kernel CLI path (port.ts has a `cli` descriptor): launchNative takes the
  `spawn` branch, returns true synchronously, and the window opens through
  runCli asynchronously, so launchNative cannot rethrow. The smoke now
  exercises the launchNative path at every cell to cover the regression.
