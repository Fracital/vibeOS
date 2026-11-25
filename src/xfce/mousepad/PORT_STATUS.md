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
