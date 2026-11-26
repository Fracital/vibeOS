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
