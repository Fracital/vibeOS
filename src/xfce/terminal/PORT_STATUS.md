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

Stage 1 core parser verified on 2026-11-25. Stages 2-6 pending. No browser
or deployment claim. All 106 active command mappings were generated from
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
