# Dusk Readline port status

Branch: `claude/dsh-readline`. No push. Original Tab completion baseline `44d9abc`; initial Readline port `f8a0bd4`, native-port-plan held-12 baseline `9536175`, foreground dispatch `576fb93`, exact single-row redisplay `7d8a428`.

## Upstream sources

- GNU Readline 8.2: https://ftp.gnu.org/gnu/readline/readline-8.2.tar.gz, SHA256 `3feb7171f16a84ee82ca18a36d7b9be109a52c04f492a053331d7d1095007c35`.
- GNU Bash 5.2: https://ftp.gnu.org/gnu/bash/bash-5.2.tar.gz, SHA256 `a139c166df7ff4471c5e0733051642ee5556c1cc8a4a78f145583c5c81ab32fb`.
- Read-only extracted trees in `.claude/upstream-src/readline-8.2` and `bash-5.2`. Archive hashes reverified from official URLs on 2026-11-26 UTC.
- Oracle executable: devbox GNU Bash 5.2.37(1), x86_64-pc-linux-gnu; TERM=xterm-256color, 80x24. The fixture and its generator are in `tooling/readline/`.

## Foreground seam

Held-12 cumulative patch SHA256 `955ab1c3f7d7795b00906a8e297be728c340ccc6ba2a6c994a0091db15523cfb` was verified before applying. Shell resolution uses guest PATH and real registry entries, not a hard-coded list of language REPLs. Generated Dusk wrappers stay in the shell dispatcher. Uncaptured interactive foreground execution goes through `launchForeground`; capture/pipelines retain the original route. Both terminal transports register the port. The 13 focused foreground, guest execution and kernel foreground tests pass, and DOM TypeScript checking passes. Real foreground Python REPL verification is owned by repl-python, not duplicated here.

## Editor checks

- `node tooling/smoke-readline-oracle.mjs`: 54/54 final buffer and cursor, 54/54 exact PTY byte chunks (previously 9/54). Both counts are asserted.
- `node tooling/smoke-readline-history.mjs`: 30/30 history expansion cases.
- Actual patched Dusk shell smoke passes, including existing Tab completion, custom bind and vi-mode cases.
- Lite real-key matrix: Chromium and headed Firefox at 1x and 2x, all four passed on both the foreground-seam build and the final redisplay build.
- Same-renderer RGBA replay: 54/54 at each browser and scale, 216/216 exact with zero differing pixels. The final redisplay port produces identical oracle bytes, not just identical rendered cells.
- Isolated devbox XFCE terminal capture: 802x458, SHA256 `7ebaa330d854a0c5fc829ac8a276ada77d4aed40870d049f0f9b25eb3a7eb80e`.

The oracle is a finite set of short, single-row scripts; wide and wrapped rows use a full repaint fallback. This is not proof of every GNU Readline binding, mode, locale, or terminal width. Browser-reserved chords are a separate OS-level delivery probe (`tooling/smoke-readline-reserved.mjs`), not an assertion that the web page can intercept all browser shortcuts.

## Frozen native site comparison

Private copy of integration-native's staged session (base origin/master `8fc540a`, original manifest SHA256 `7e62923dd9ba195cabc0fdbe1ae7b4e1b585a774246ad8f122eaef036aa57d56`). Recompiled only the held-12 `vibeos-kfd.c` object, relinked `xfce4-terminal`, and restaged changed held-12 JS modules and the session launch seam. Relinked terminal wasm SHA256 `8e804a953c287f27a0ff67547a952802c7752f2715f949ba92623511e758d4cb`. Reused the already-built held-12 kfs module after comparing its C sources, headers and build script byte-for-byte with this checkout. No other wasm rebuild. Full Astro build succeeded.

`tooling/smoke-readline-native-parity.mjs` runs a candidate/reference pair in one browser slot, using fresh origins, real browser keyboard events, the actual native terminal, and raw RGBA comparison of the window. No pixels are excluded. The frozen reference has the old `dsh$` prompt and treats Ctrl+R as a literal character, so a correct reverse-search implementation cannot be identical to it in the affected terminal window. The candidate must show the search prompt and execute the oldest matching entry on repeated search. The desktop canvas is checked separately.

| Browser / scale | Candidate boot ms | Reference boot ms | Desktop exact | Common differing pixels | Search differing pixels | Accepted differing pixels |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| chrome 1x | 30162 | 6890 | yes | 6654 | 8281 | 9657 |
| chrome 2x | 23079 | 6967 | yes | 23479 | 20174 | 22630 |
| firefox 1x | 5372 | 9537 | yes | 7163 | 6257 | 6970 |
| firefox 2x | 6718 | 8747 | yes | 23479 | 20174 | 22630 |

All four native candidates passed the reverse-search and repeat/accept assertions; all four frozen references failed Ctrl+R in the same way. Desktop RGBA is exact in all four pairs, terminal window RGBA is not. The frozen baseline cannot serve as the correct Readline rendering oracle for the intentional behavior change. No screenshots or pixels were normalized. The direct Bash transcript oracle remains exact on all 54 recorded cases.

## 2026-11-26 prompt / echo follow-up (port-procps-top top-1415)

The 02:40Z coordinator handoff in .handoff/lilxan-relays-2026-11-25.md
requires keeping the colored U+2B22 user@vibeos prompt and completion:
compare unaffected content to ref-aefc3ef and changed prompt cells to
native Bash in XFCE Terminal. A literal frozen-window pass is incompatible
with the new prompt. The full raw counts are retained, not normalized.

Read-only input: port-procps-top-integration/.parity/top-1415/results.
The 17-cell current prompt shifts the typed echo and cursor by 12 cells
relative to the 5-cell frozen prompt. The actual command output stays
at the same coordinates. The independently compared cell regions below
are not a substitute for the full-window pixel count.

| Browser | Raw window diff | Outside prompt-bearing rows | Translated typed echo | Output line | Translated cursor | Title frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 1x | 2938 | 0 | 0 | 0 | 0 | 0 |
| Chromium 2x | 10136 | 0 | 0 | 0 | 0 | 0 |
| Firefox 1x | 2938 | 0 | 0 | 0 | 0 | 0 |
| Firefox 2x | 10136 | 0 | 0 | 0 | 0 | 0 |

Native Bash oracle: actual X11 typing, focused XFCE Terminal, stable two
consecutive identical frames, Inconsolata 10.5 from the frozen reference
font directory, matching 39x99 grid, configured palette verified through
xfconf (and bright green #00ff00 in the captured pixels).
Private HOME/XDG configuration is created before the private D-Bus session
starts. The first capture used the default #55ff55 bright green and is
diagnostic only; the corrected captures supersede it.

| Scale | Native RGBA dimensions | Raw SHA256 |
| --- | --- | --- |
| 1x | 794x665 | 04addd02a47c81b7021f44b601ca0d26cab4a1589884d6298d85cf9e3216e2ba |
| 2x | 1588x1330 | baeba2089a0ea351d172a9e94410bdf846844b5e51b95022ae04d97245adefcc |

The browser clients are 798x669 and 1596x1338. Native cell regions can
be compared without scaling, but the full clients cannot be equal.
With both browser engines producing the same per-region counts:

| Scale | First prompt | Typed echo | Output | Second prompt | Cursor |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1x | 391 | 322 | 239 | 400 | 0 |
| 2x | 1173 | 1195 | 811 | 1207 | 0 |

The remaining native differences include ordinary uncolored text, not
just the new prompt. Host XFCE Terminal 1.1.4 / VTE 0.80.1 / Pango 1.56.3
differs from the frozen WASM XFCE Terminal 1.2.0 / VTE 0.76.6 / Pango 1.56.4.
This is a renderer-oracle discrepancy, not evidence of a Dusk byte or
cursor regression. Version differences are a lead, not a proven root cause.
Matching the native rendering stack and the grid extent is required for the
remaining exact native RGBA gate; coordinate with port-terminal and
vgtk-render. Do not change the shell prompt or paint compensating pixels.

Reproduce the native oracle in a coordinator-approved browser slot:
```sh
d=$(mktemp -d /tmp/dsh-prompt-oracle-XXXXXX)
trap 'rm -rf -- "$d"' EXIT
XDG_CONFIG_HOME="$d" XDG_CACHE_HOME="$d/cache" HOME="$d" \
  xvfb-run -a -s '-screen 0 1800x1600x24' dbus-run-session -- \
  node tooling/smoke-readline-prompt-oracle.mjs
```
Compare existing raw captures with:
```sh
python3 tooling/compare-readline-prompt-rgba.py \
  /home/dev/src/vibeos/.claude/worktrees/port-procps-top-integration/.parity/top-1415/results \
  .parity/prompt-parity
```

## 2026-11-26 09:55Z foreground REPL dispatch follow-up

Production fix `3c1a4744ed406d7f0ed183162fd4b6d6858c589e` removes the
upstream Dusk interactive-loop special case that called runNodeRepl directly
for exactly the string "node". The preexisting generic `launchForeground`
hook in `jobControl.runChild` was already correct; the shortcut never
reached that hook or command resolution. No language-specific dispatch is
added. Staging revision v5 and the actual patched executable assertion
protect against reintroducing the shortcut. Keep the shell patch when
composing the Node and Python staging overlays.

Private held-12 build composed the owner Node/Python runtime overlays with
the shell patch and used the previously staged native assets read-only.
Both REPLs were tested by trusted input in real XFCE Terminal at all four
browser/scale cells. The Node banner is "Welcome to Node.js v20.0.0.",
Python identifies itself as 3.14.2 on emscripten. Both foreground child
processes are parented to dsh, evaluate 1+2 as 3, exit on Ctrl+D, and the
same dsh process executes a following echo. Neither child remains in the
process list. All 28 candidate phases (seven per cell) complete. The
13 focused tests, 54/54 exact Readline byte chunks, 30/30 history expansions
and the patched shell editor smoke also pass.

Frozen reference retains the old DuskJS Node REPL and no functioning
Python REPL. These are genuine whole-window pixel differences, not an
equal-transcript rendering comparison. No masks or normalization.

| Browser / scale | Baseline | Node banner | Node value | Node returned | Python banner | Python value | Python returned |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 1x | 2733 | 6293 | 6662 | 10359 | 21288 | 21573 | 25221 |
| Chromium 2x | 9379 | 20628 | 21854 | 33914 | 68403 | 69278 | 81310 |
| Firefox 1x | 2733 | 6293 | 6662 | 10359 | 21288 | 21573 | 25221 |
| Firefox 2x | 9379 | 20628 | 21854 | 30063 | 61119 | 61994 | 72167 |

Desktop RGBA exact 4/4; terminal whole-window exact 0/28.
Evidence: `.parity/repl-foreground-evidence/`, including raw RGBA
(gzip, original hashes independently verified), process lists, transcripts,
screenshots, failed diagnostic harness runs, and `summary.json`.
The harness initially treated PTY identifiers as unique and applied the
shell offset to a child transcript; those IDs are reused. Final harness
checkpoints transcript history positions, preserves every raw byte, and
recognizes PyREPL's ESC > sequence only for semantic result assertions.
The headed Firefox keyboard path uses actual X11 input inside isolated Xvfb.
The held-12 2x transcript sometimes wraps short shell lines after first-map
winsize or foreground exit. This is consistent with port-terminal's known
stale idle/foreground grid defect, not a proven new glyph issue. The
port-terminal held-13 live-winsize and idle-refresh patches are the owner
fix; integrate those instead of duplicating them. The private build was
removed after copying evidence; net 878811118 bytes freed.

## 2026-11-26 native guest-font oracle isolation

The frozen native rootfs contains five DejaVu TTF files and no Inconsolata.
The earlier native oracle exposed an actual Inconsolata WOFF2 to the host
fontconfig; fc-match alone did not prove what VTE rendered. The revised
oracle can extract the exact guest font/config files from rootfs.data using
the start/end index, relocate config paths and reset host font discovery.
It asserts every discovered font comes from that private root. With
`VIBEOS_PROMPT_GUEST_FONTS=1`, the selected family is DejaVu Sans Mono,
TTF SHA256
`54bf827eb99404e8f430c330ad30f063334f637eba0109b6a18d4f566a8e9dd8`.
Both native RGBA hashes are identical to the earlier captures (not merely
similar), and all five native prompt/echo/output/cursor difference counts
at each scale are unchanged. Thus the font availability hypothesis is
rejected. Native client size remains 794x665 or 1588x1330. The guest
client is 798x669 or 1596x1338. The diagnostic +/-3 logical pixel
translation search for the first prompt, typed echo and output finds
the minimum at zero shift for both scales. For plain output, the
candidate-only ink / native-only ink / common ink with different intensity
counts are 72/10/157 at 1x and 238/55/518 at 2x.

The native VTE/Pango version and rendering configuration remain possible
causes. Do not alter shell bytes, font resources, or geometry to hide this
gap. Port-terminal's held-13 equivalent-output gate separately proves
exact full-client and frame RGBA on all four cells with the same real
PTY transcript; see its PORT_STATUS.md, equivalent-output-results and
equivalent-output-f2-retry. That is not a full native Bash visual pass.
Revised oracle data:
`.parity/prompt-parity-guest-fonts/`. To reproduce use the private Xvfb
command above with VIBEOS_PROMPT_GUEST_FONTS=1 and pass a separate
destination directory to the script. No renderer or production font change
is made here.

## 2026-11-26 13:03Z Lane B rebase and verification

Rebased the full prerequisite chain onto exact origin/master
`9388e75b8ddefa189daaf88f2863f2e65b136885`, including vgtk 7f58038
and 32b5d64. No changes to src/vgtk relative to that master. The two
proc-kernel conflicts in pick/capture were additive method insertions:
retained both the master's D-Bus helper and the native pick/capture
methods. Range-diff confirms the foreground seam, bare-node fix and
previous evidence patches are unchanged.

| Original | Rebased |
| --- | --- |
| 576fb93 | a7cf5255da011c5e1e139d8278557c27b32607c0 |
| 3c1a474 | 4595f2c7b9e7ab95ef5d22bc2407ae392e5462d2 |
| 695fcce | c5f25d0a8af50230dbc68a5654330d7fdfbf6861 |

Coordinator GO mcp-20261126T130421-27d5a3 (2G disk, 4G RAM, 15 min).
One private full Astro build passed. Test overlays pinned to repl-node
949859c and repl-python a49d41d, preserving shellPatch.patched; same
held-12 native stage as previous matrix, read-only source copies, with
rebased session JS and the paired native-text-rasterizer assets from
integration-native's existing stage. This is a private regression build,
not a new native link or release manifest. No winsize or renderer fixes
were introduced. DOM TypeScript check passed. All 16 foreground,
guest-exec, kernel-foreground, pick and capture tests passed; patched
shell smoke, exact byte oracle 54/54 and history 30/30 passed.

Four serial browser pairs completed under the approved slot (headed
Firefox in private Xvfb). All 28 candidate phases passed, including both
real REPL banners, dsh child ownership, 1+2 result and Ctrl+D cleanup.
All four desktop comparisons exact. Each of the 56 candidate/reference
window RGBA hashes and all 28 raw differing-pixel counts are identical
to the pre-rebase matrix above; independently recalculated every hash
and pixel count. Full frozen-window exact remains 0/28, not a parity
pass; the old reference behavior and prompt are unchanged. No masks or
normalization. The 2x stale-wrap issue remains port-terminal's
idle-refresh responsibility; renderer versions remain vgtk-render
f05729c / Lane B. Evidence with compressed raw RGBA, hashes, process
lists, transcripts, stage hashes and build log:
`.parity/rebase-9388e75-evidence/`. Private build removed, 848729675
bytes net freed. Local commits only, no push.

---

## Master 02d36131 status (retained verbatim)

# XFWM parity on 9388e75

## First-map placement

Default policy follows aefc3ef (decision relayed by lil xan 13:09Z after
vida delegated placement). Diagnostic upstream alternative:
?xfwm-upstream-placement=1. The global policy uses 8px smart scan for small frames, center/mouse for
large frames; display-root preferred position followed by workarea fit.
Upstream xfwm4 4.20 placement.c:638-935 uses the inverse ratio test and
workarea coordinates. At ratio 20, a 400x630 frame on a 1280x800 screen
with 27px top strut smart-places at (0,27) upstream, centers in workarea
at (440,98), and frozen placement gives (440,85). This discrepancy is
intentional for the frozen-reference gate, not a per-app adjustment.

DesktopWindow.setSize optional {initial:true} re-evaluates first-map
placement under the default frozen policy. The vgtk initial requisition
caller already exists at this baseline. Normal resize preserves position.

Held patch 52de0af0 adapted onto 9388e75. Strict TS and diff-check pass.
Real staged GTK full desktop, Chromium and headed Firefox 1x/2x:
- upstream alternative: Appfinder and Mousepad both (0,27), eight checks
  passed before the selector was inverted.
- frozen policy: Appfinder (350,174,580,452), Mousepad (320,145,640,510),
  all eight checks pass. 2x backing 1160x844 and 1280x960.
- generic first requisition (400x630 and 640x510 frames) 8/8 correct
  geometry; subsequent ordinary resize leaves x/y unchanged.
Evidence .parity/rebased-placement/{off,fixed}-{chromium,firefox}.json,
logs and screenshots. This certifies placement, not full-screen RGBA.
No push. The original 3011689 smoke used an opt-in selector; its
implementation is now the default, without changing the algorithms.

## Frame activation focus

Frozen-reference client focus is the default (oracle decision, 13:35Z).
Diagnostic old path: ?xfwm-upstream-frame-focus=1. Originally adapted
a56efe3e onto 9388e75 after 3011689 in 8d195f7, then inverted the
selector after direct reference proof. The frame activates the remembered client control,
GTK holder, or programmatically focusable HTML client; suppresses only
the compatibility mousedown default on decorations. Client presses
remain natural. The existing immutable spec.resizable contract supplies
the startResize guard; there is no mutable resizable variable on this base.

All four browser/DPR cells pass: 16/16 trusted native Task Manager and
Mousepad titlebar activation/reactivation cases, 8/8 HTML fallback and
remembered input cases, and 4/4 each for trusted resize, maximize/restore
and no grips on a fixed fixture. All four unflagged HTML regression cells
pass (no manufactured tabindex, client controls, resize and fixed
fixture). Evidence .parity/rebased-focus/{on,off}-{chromium,firefox}-*.json
and logs. Strict TypeScript and diff-check pass. No full RGBA claim.

## Thunar statusbar corners: oracle composition

Read-only comparison of port-thunar-integration's
thunar-ref-settled-aefc3ef/results/{engine}-{dpr}x-wasm-thunar.png
(raw canvas copied with drawImage/toDataURL) against its OWN same-cell
screen.png at the recorded (192,159,640,480) client rect yields
84/273/80/273 mismatching RGBA pixels C1/C2/F1/F2. All differences
are rounded bottom corners. Raw bottom-left white (255,255,255,255)
versus actual frozen viewport blue (e.g. C1 42,101,209,255).
The Thunar candidate was a composited screen crop, not raw backing.
Both desktop.css and xfwmTheme.css are byte-identical in source
aefc3ef and 9388e75; squaring corners would diverge from the frozen screen.

Freshly recomputed tip32 candidate vs actual frozen viewport client crop
14232/47301/13817/41167 (raw-oracle totals 14260/47516/13844/41268).
In the specified bottom-corner region, actual visible-to-visible residual
50/52/49/168, all where frozen raw differs from frozen screen. No opaque
client-interior corner mismatch. Chromium outside-shadow/wallpaper
samples match; remaining antialiasing involves native canvas vs
multiple opaque DOM paint layers. Firefox wallpaper differs even well
outside the window. No CSS change or comparison mask. Match backgrounds
and compare like-for-like composited captures, keeping raw client
backing evidence separately. Relayed to coordinator and vgtk/Thunar
owners. Exact report .parity/rebased-placement/thunar-oracle-composition.json.

## Matched viewport and panel endpoint captures

Firefox Thunar tip32 screen dimensions were 1162x931 and 2324x1862,
where the frozen captures were 1024x768 and 2048x1536. Chromium
dimensions matched. The Firefox wallpaper mismatch is therefore not a
like-for-like comparison; no desktop wallpaper change is justified.
The smoke records viewport before and after focus, reapplies the
requested viewport if needed, checks physical PNG dimensions and backing
sizes, and waits for two identical full viewport RGBA buffers one second
apart at a stable dock endpoint. No masks or pixel tolerance.

Frozen native dock autohide varies between runs: hidden geometry was
(487,869,306,49) with a separate (487,797,306,3) reveal strip; fresh
Firefox runs also remained shown at (487,751,306,49) after pointer leave.
A trusted pointer hover at the dock edge matched the shown endpoint
on both sides for the eight default-placement comparisons. Frozen
and candidate window bounds and panel backing geometry matched 8/8.
Full viewport RGBA mismatching pixel counts, C1/C2/F1/F2:
- Appfinder: 0/137/44/0.
- Mousepad: 37/63430/44/0.
All window frame/client pixels match 8/8, including Firefox 2x.
All differences except C2 Mousepad are clock pixels; that cell also
has 63293 differing pixels below the window, not explained by panel
rectangle differences. This is not full viewport parity in all cells.
Earlier F1 Appfinder 20031 dock/shadow pixels no longer differ at the
matched endpoint. Evidence: .parity/rebased-settled-fresh/unmasked-rgba-report.json.
The original hidden-only run was incomplete. Neither panel configuration
nor production compositor code was modified. Actual native WASM apps
were exercised, not the separate JS application-port candidates.

## Default frame focus: frozen oracle and regression

Read-only ref-aefc3ef, 1280x800 CSS viewport, real backing at DPR 1/2.
Trusted active titlebar click and trusted reactivation from another
real GTK window for Appfinder, Task Manager and Mousepad. All 24/24
cases across Chromium and private headed Firefox passed. Focus owner
was DIV.vo-gtk-holder inside the target window, active=true and
documentFocus=true. The initial reactivation harness double-clicked
the away titlebar and obscured the target; a delayed trusted drag
corrected that test setup. No ref changes. Reproducible harness:
tooling/smoke-reference-frame-focus.mjs.

Default candidate: 24/24 native titlebar checks and 8/8 HTML client
fallback/remembered input cases. Trusted natural client clicks,
resize, maximize/restore and fixed-size grips pass in all four cells.
The explicit upstream selector runs all three GTK apps and old HTML
controls in all four cells. Native holders still retain focus on that
path via the separate GTK handler; the HTML fallback tabindex is
not manufactured. Strict TS, syntax checks and diff-check pass.

Unflagged candidate vs previously settled frozen captures with the
same 1280x800 viewport and shown dock endpoint: geometry and panel
backings match 8/8, all eight window frame/client RGBA counts are zero.
Unmasked full viewport counts (C1/C2/F1/F2):
- Appfinder: 88/261/83/254.
- Mousepad: 88/63554/83/254.
Clock residuals only except the previously recorded 63293 C2 Mousepad
pixels below the window, unchanged from f5ef545. No masks. Not a
full-viewport parity claim or a JS port-specific parity certification.
Actual staged native GTK apps and generic HTML toplevels exercised.
Evidence .parity/default-frame-focus/reference-*.json,
candidate/{on,off}-*.json and candidate/unmasked-rgba-report.json.

## Dock-hover keyboard focus

Trusted Mousepad titlebar click, then pointer move to (489,798) and
1800ms dwell. Frozen and unmodified 79e7971 actual GTK Mousepad retain
vo-gtk-holder inside the active frame in C1/C2/F1/F2. The same sequence
on a generic HTML toplevel (the JS native-port host path) reproduces
the defect in C1/F1: vo-window-content -> vo-gtk-surface, window=null,
frame active and document focused. The visible temporary tooltip has
no explicit grab (grab.window=null). The registry's active=0 while
the HTML client is active used to trigger the panel keyboard handoff.

Require a live explicit Broadway grab for the panel popup focus path.
Fixed HTML tests pass C1/C2/F1/F2: focus stays vo-window-content,
real tooltip exists, document focused, frame active. A real panel
Applications menu still obtains keyboard focus with an explicit grab,
and trusted Escape releases it in all four cells. Restoring HTML
focus after an intentional panel menu closes is not changed here.
Evidence .parity/dock-focus/{reference,baseline,baseline-html,fixed}-*.json.
The actual JS Mousepad port must rerun its owner-side caret matrix.

## WM window picker

window.vibeosGtkWm.pickWindow(signal?: AbortSignal) returns the agreed
GtkWmPick union (GTK surfaceId plus actual unique windowId, HTML
windowId, or null). Kernel owner resolves the PID against its live
registry. One crosshair shield covers GTK, HTML and sandboxed iframe
clients, consumes selection input without raising the target, and
restores the prior focus when done. Desktop/panel/no owner return null.
Escape, abort, pre-abort and document loss cancel; concurrent requests
reject. No guest PID inference or new dependencies.
Trusted smoke-pick-window.mjs: all four C1/C2/F1/F2 cells, 40/40
selection/cancellation checks, zero leaked client events (including
sandbox iframe), restored focus and ordinary input after cleanup.
Evidence .parity/pick-window/{chromium,firefox}-{1,2}x.json.
Full kernel/CLI PID integration is owned by native-port-plan-2.

## Initial GTK client position / centering

Frozen C1/C2 Broadway trace at 1280x800: expanded Appfinder creates
(100,100,580,422) and shows without a position request; WM places frame
at (350,174). Collapsed creates 580x100/116, explicitly moves its
client to (350,350/342), then maps; frame lands at (350,320/312).
Moved Mousepad parent client at (160,115,640,480) sends Go To client
position (336,293), size 288x124; frame lands at (336,263).
Evidence .parity/center-hints/reference-chromium-{1,2}x-1280.json.

DesktopWindow.setSize accepts {initial:true,clientPosition:{x,y}}
in viewport client coordinates. The WM subtracts measured frame
insets and windows-layer origin, bypasses smart placement, and
constrains the frame. Without the position, initial placement uses
the final frame size. Legacy frame-center hint remains supported.
No new position enum or application-specific WM offsets.
The vgtk owner computes CENTER / CENTER_ON_PARENT from requisition
and mapped parent and forwards the explicit position when GTK moves.
No move for unpositioned expanded Appfinder / Notifyd.

Candidate geometry tests C1/C2/F1/F2 at 1280x800 match expanded,
collapsed and moved-parent reference coordinates; clamp, undecorated
window and subsequent resize checks pass. At 1024x768, all four cells
match Notifyd owner reference client (147,99,730,600), after
provisional client width 550. Boot candidate at 1280 then resize.
Reference 1024 direct boot fails C1/F1 (native shell timeout even
fresh browser); Firefox Go To dialog times out at both DPRs. Logs:
.parity/center-hints/trace-{c,f}-1-1024.log and
trace-f-{1,2}-1280.log. Fresh Notifyd trace unavailable; use
port-notifyd-integration/.parity/notifyd-session-pixel/summary.json
owner-recorded coordinates, as approved. These are geometry fixtures,
not pixel parity of the JS ports; owner-side exact RGBA reruns needed.
Candidate logs and records: .parity/center-hints/candidate-*.json.
Explicit upstream-placement selector also passes all eight geometry
cells. The unpositioned default oracle is not asserted for that
selector; compatibility frame center uses its workarea. Evidence:
.parity/center-hints/upstream/candidate-*.json.

## Logout keyboard ownership

Page WM provider tryGrabLogoutKeyboard(target) implements the mapped hidden
probe and mapped dialog contract from 45c7398d logoutHost.ts. The owner
lock is exclusive with window picking, keyboard Move/Resize, cycling
and shortcut capture. Normal key delivery to the dialog remains intact;
outside focus attempts are redirected, WM accelerators are suspended,
and the idempotent release restores the prior connected focus target.
This is page-local ownership, not an OS or browser-reserved key grab.
The worker/session lifecycle is owned by port-session.

Strict TS and diff-check pass. tooling/smoke-native-wm-contracts.mjs
uses the real lite desktop and trusted Alt+F4; 15/15 checks each in
C1/C2/F1/F2 (60/60), including contention, unmapped rejection, child
focus, focus guard, picker rejection, hidden mounted probe and release.
Chromium required Page.bringToFront; the initial background-page fixture
failed focus event delivery. Firefox's BiDi expression needed an IIFE.
Evidence .parity/native-wm-contracts/{chromium,firefox}-{1,2}x.json.
These are WM contract tests, not logout-dialog RGBA captures.

## GTK client geometry hints

DesktopWindow.setGeometryHints and WindowSpec.geometryHints implement the
d001b285 structural provider. Snap requested logical client dimensions to
base + integral increments, then enforce minimum; subtract actual frame
extents before constraining and add them back before placement. Workarea
fit takes precedence if a minimum cannot fit. Initial size is constrained
before the frozen placement decision; explicit clientPosition remains
authoritative (fa82d4a9). Native host must compute centered explicit
positions from the constrained client size if that size changes. Pointer
resize preserves the opposite edge and uses the grid; keyboard resize
uses an integral number of increments per xfwm4 moveresize.c. Maximize
and tile keep their existing workarea sizing.

Unit tests 3/3; strict TS and diff-check pass. Real WM geometry fixture
(tooling/smoke-wm-geometry-hints.mjs, lite server, starting-native-shell
state event to exercise display-root placement, viewport 1280x850) passes
C1/C2/F1/F2. All four: base 73x122, min 113x141, inc 10x19, final initial
request 821x489 -> client 813x483, frame 813x513 at (234,169), matching
the frozen terminal recorded geometry. Trusted corner drag -> 903x540,
left-edge drag -> 113x540 with right edge unchanged, min 113x141,
explicit client position (100,150), trusted keyboard resize -> 823x502,
dynamic hints and clearing pass. Provisional legacy openWindow dimensions
are not the final client request; the host completes initial configure
via setSize before paint. Evidence .parity/geometry-hints/{chromium,firefox}-{1,2}x.json.
These are geometry fixtures, not a registered-terminal RGBA rerun.

## 2026-11-26 follow-up: Notifyd first map

Merged a8e483fe locally at e506a903 (retained the shared identity and
geometry contracts and the stricter local settled-dock smoke).
Read-only C1 trace at 1024x768, after boot at 1280x850, against
ref-aefc3ef: surface 5 created (100,100,730,600,false), then shown
without a position or transient-parent request. Frame (147,69,730,630),
client (147,99,730,600). Evidence .parity/wm-followup/notifyd-frozen-trace.json,
tooling/smoke-wm-frozen-trace.mjs.

Upstream xfce4-notifyd-config.glade specifies CENTER_ON_PARENT.
GTK3 gtk/gtkwindow.c get_effective_position (9541-9551 in the frozen
source) converts CENTER_ON_PARENT without a mapped transient parent
to NONE. The Notifyd owner's port.ts instead requests CENTER, which
centers the client itself at (147,84). Existing WM correctly centers
the decorated frame when no explicit client position is supplied.
Mapped parent centering continues to use the parent's client bounds.
No application-name or 15px WM offset is correct. Notifyd source is
not yet in this integration base. Owner correction: preserve the
Glade position 'center-on-parent' in the port descriptor and test
expectation. Relayed to lil xan for port-notifyd.

## Follow-up: Firefox 1x terminal resize oracle

Fresh headed Firefox 1x, unmodified frozen site, normal Applications
menu launch, viewport 1280x850, same ten trusted moves used by
port-terminal (96px right, 68px down). Initial client 813x483, final
903x540, frame 903x570 at (234,169). This matches C1/C2/F2 and the
current native WM. The older F1 capture 883x521 is not a stable
size rule. Trace shows asynchronous intermediate GTK configure
echoes: raw pointer requested frame 909x581, echo 893x570 before
pointerup, later final 903x570. No Firefox-specific grid adjustment.
Evidence .parity/wm-followup/terminal-frozen-trace.json. Added
reproducible geometry assertions to the reference trace smoke.
Port-terminal should recapture the full lifecycle F1 oracle with
the same trusted input and settled configure. No RGBA equivalence
claim from this geometry-only trace.

Merged-base lite WM fixture rerun: C1/C2/F1/F2 pass all geometry
checks. Added the 1024x768 no-parent CENTER_ON_PARENT and explicit
CENTER contrast: y99 versus y84 respectively in all four cells,
same 730x600 dimensions. Owner correction landed e6ffcae0 on
claude/port-notifyd; application-level recapture remains owner-side.
Evidence .parity/wm-followup/geometry-fixture.log.

## Follow-up: terminal and Mousepad rounded client corners

Read-only registered Terminal stage (port-terminal/.parity/registered-1711/dist)
vs frozen prompt frame captures; 1280x850, frame 813x513 at (234,169).
The two 12-logical-pixel corner boxes have the following raw RGBA mismatch
counts, not normalized or shifted:

| variant | C1 L/R | C2 L/R | F1 L/R | F2 L/R |
| --- | --- | --- | --- | --- |
| baseline | 15/16 | 30/30 | 15/15 | 29/30 |
| root identity opacity filter | 0/0 | 0/0 | 0/0 | 0/0 |
| root identity mask | 0/0 | 0/0 | 15/15 | 29/30 |
| root translateZ / will-change:opacity | 15/0 | 30/0 | 15/15 | 29/30 |
| rounded clip-path, holder, isolation, outer hidden | 15/16 | 30/30 | 15/15 | 29/30 |

The root filter changes menu-bar mismatches from 4/6/4/6 to
1297/4185/1687/4833 against the same frozen capture. It cannot ship.
The original reference is one GTK canvas clipped by the rounded content
boundary; native DOM paints multiple opaque backgrounds/descendants
through that boundary. The identity filter proves grouping all client
paint before applying the parent antialiased clip makes the corner exact
in both engines, but introduces a different text antialiasing path.
The mask/layer variants are engine-dependent and not solutions. Removing
root/window backgrounds, clipping the root, and grouping only the stack,
notebook, scrolledwindow or outer content do not solve the corner.
No per-app color or geometry compensation and no production CSS change.

Full frame mismatch counts baseline 2773/10388/2772/10387 and filter
4035/14507/4425/15155; this stage has additional independent content
differences and is not the merged-base production parity matrix.
The lite WM fixture also reproduces a difference with a nested opaque
HTML tree vs a single canvas. Reproducers:
tooling/smoke-wm-corner-paint.mjs and tooling/smoke-wm-corner-fixture.mjs.
Raw artifacts .parity/wm-followup/corner and corner-targeted; fixture
artifacts .parity/wm-followup/corner-fixture. The rendering owner must
provide one grouped client paint/clip without changing glyph AA, for
Terminal and Mousepad alike.

## Follow-up: GTK-client explicit pre-map move (coordinator request)

Fresh read-only Chromium 1x reference and a8e483fe GTK-client staged
candidate, same Arc theme/font and explicit --x/--y probes:

| request | frozen Broadway move | frozen frame | native frame |
| --- | --- | --- | --- |
| (40,40) | (14,17) | (14,27) | (0,27) |
| (200,200) | (174,177) | (174,147) | (0,27) |
| (0,0) | (-26,-23) | (0,27) | (0,27) |

All client sizes 360x200, frame sizes 360x230. Frozen sends create,
explicit move/resize, show in that order. GTK gtkwindow.c
gtk_window_move calls gtk_window_translate_csd_pos with EXCLUDE_CSD_SIZE,
which subtracts the themed CSD shadow left/top for default NORTH_WEST
gravity, then stores initial_x/y until configure. WM subtracts actual
frame insets and clamps to workarea, already correct.

Candidate event trace: vgtk:move-request arrives with raw x/y and
hidden=true, the page host temporarily sets frame left/top to raw x/y,
then initialRequisition smart placement overwrites it to (0,27).
The (200,200) probe rules out a hardcoded 14px shift. GTK-client owner
already calls window.move before show; the fix is shared vgtk semantics:
retain last unmapped move request, translate via measured CSD shadow
and gravity, prioritize it over ordinary CENTER/CENTER_ON_PARENT on
initial configure (CENTER_ALWAYS constraint if supported), forward
clientPosition to existing WM seam. Do not substitute a fixed Arc
shadow or a GTK-client-specific placement. For mapped move use the
same translated client-coordinate conversion without re-running
initial placement. Existing provisionalDecoration measures the shadow;
coordinate shared changes with vgtk owner.

Evidence .parity/wm-followup/gtk-client-{frozen,candidate}-trace.json,
tooling/smoke-wm-frozen-trace.mjs WM_TRACE_GTK_CLIENT=1 and
WM_TRACE_CANDIDATE=1. This is geometry diagnosis only, not RGBA parity.

## Follow-up: opt-in ClientPaintGroup WM host

Contract reviewed against vgtk-render's clientPaintGroup.ts (fd75d1b3).
The WM structurally accepts readonly width/height in device pixels and
synchronous present(canvas,scale). Explicit completion is indispensable:
compose([]) or a valid allocation alone does not certify a complete
client. Relayed contract via lilxan-ask 20261126T181722-2776422; GO
received and renderer/vgtk owners notified.

DesktopWindow.attachClientPaint(semanticRoot) is explicit opt-in. The
root must be the sole direct client element; the WM inserts one hidden
canvas under the existing rounded content clip. No default callers or
renderer/widget edits. beginFrame returns a one-shot allocation token
(width,height,scale), invalidates older content and restores DOM paint.
presentComplete validates token identity, current allocation/DPR, group
dimensions and resulting backing dimensions; only after successful
synchronous present does the canvas become visible and semantic root
opacity become zero. DOM hit tests, focus and accessibility remain
intact. Canvas is pointer-events:none and aria-hidden. Resize, root
replacement, outer client scroll, DPR change and explicit invalidation
restore fallback; close/dispose or reattach releases observers and
backing. Renderer must invalidate on paint-state changes and only submit
complete snapshots; no automatic DOM capture or inference. DPR-only CDP
emulation did not dispatch the resolution-media event in the first run;
fixed with a shared per-page rAF scale check while snapshots exist,
without per-client layout reads at stable scale.

Strict desktop TS and diff-check PASS. Real lite WM stub smoke, 1280x850,
813x513 frame at (234,169), 813x483 client at 1x / 1626x966 at 2x.
Compare grouped presentation to the same WM's single Broadway-style
canvas with identical synthetic pixel backing (opaque corners and
translucent band); exact RGBA:

| cell | full frame different pixels | lower left | lower right |
| --- | ---: | ---: | ---: |
| C1 | 0 / 417069 | 0 / 144 | 0 / 144 |
| C2 | 0 / 1668276 | 0 / 576 | 0 / 576 |
| F1 | 0 / 417069 | 0 / 144 | 0 / 144 |
| F2 | 0 / 1668276 | 0 / 576 | 0 / 576 |

All four cells also passed trusted button click, Tab and text entry,
DOM fallback until completion, stale/duplicate token rejection,
invalid dimensions, throwing presenter, size and DPR-only invalidation,
reattach single canvas, close cleanup and late publish rejection.
Chromium AX tree confirms nonignored semantic button/textbox. Firefox
semantic DOM focus/input tested; no Firefox platform AX-tree query.
Evidence .parity/client-paint-host/{chromium,firefox}-{1,2}x.{json,png}
(reference/grouped PNG suffixes), run.log. Harness-only initial naming
failure and DPR event failure retained in separate logs. This is a
presentation-seam test, not a registered app RGBA pass against
ref-aefc3ef; complete renderer paint collection remains the external
gate for actual Terminal/Mousepad parity.

## Release shell gate: preserve HTML geometry during shell exchange

Bisected on an uncommitted detached scratch worktree with identical
staged runtime assets from the cead4fc1 integration. At 1280x800 C1,
8bbb6503 places spicy! at (390,265), 500x270, before and after takeover.
Its immediate successor 672e1111 puts the frame at (0,0) and the same
pre-existing workarea clamp moves it to (0,27) on native takeover.
The fresh frozen ref-aefc3ef opens spicy! at (50,50), 500x270, and
keeps that frame when the real top strut changes from 0 to 27.
Thus 672e1111 exposes the old clamp to the new initial position,
rather than changing the clamp itself.

Coordinator approved the shell-exchange rule (20261126T191454-3108531):
keep current first-map placement, preserve ordinary existing HTML
bounds when the native shell takes over, falls back or returns to the
legacy shell; maximize still tracks workarea, GTK clients still clamp,
and subsequent panel/margin changes and new window placement keep the
ordinary workarea rules. Native JS dock struts arriving during startup
use the same preservation path. No gate test changes.

On cead4fc1 plus the WM patch, the focused actual shell lifecycle probe
passes C1/C2/F1/F2: spicy! remains (0,0), 500x270 on takeover and death;
new window at (504,27); maximize (0,27), 1280x773. Strict desktop TS
passes. The unchanged tooling/smoke-xfce-shell.mjs passes 18/18 in
Chromium and 18/18 in headed Firefox (4a2e1cca focus helper in scratch
only), both exit 0. Gate SHA256 unchanged:
a3c6415897869209d1459408ab6d5a45e7881e934f8fc756a1adbdfbd9ac9719.
Evidence .parity/takeover-strut/ (oracle.json, adjacent-revision
traces, fixed-chromium.json, fixed-firefox.json, gate-*.log). The
focused probes and gate verify geometry and lifecycle, not a new full
application RGBA matrix. Integration owner runs the final release gate.
## TreeView focus paint — restart recovery 2026-11-27

Whole-view focus outlines are suppressed in favor of GTK cursor-row focus
or the actual empty-bin focus rectangle; no fabricated empty-area outline
for a populated model. Focused units 15/15, shared Chromium/Firefox smoke
387/387 each. Fresh protected Thunar gate (focus-only base d43738b66035dc8d):
client 1946/7834/2406/8725; frame 2836/10785/3297/11734; empty crop
(172,345,467,109) 0/0/0/0, C1/C2/F1/F2, exact RGBA, all owner/focus/settle
checks passed. Evidence .parity/resume-0127/thunar-focus/comparison.json.
Task Manager owner e6b661be private composition overlaid with only the
four shared focus/pixbuf implementation files (baseline hashes checked),
retained owner Cairo and kernel artifacts, protected base 8ab13c0e7c55f2b8.
Initial archive build lacked compiled C kernel; copied exact retained owner
pair and protected build/leak checks passed. Fresh frozen client/frame
20303/63685/20385/64346 (last diagnostic only). Header 2437/8207/2437/8207,
rows 17684/54871/17684/54871, empty 0/0/0/0; no row/header regression.
C1/C2/F1 accepted; F2 repeated the unchanged default-rate settling failure
(active/document/entry owner correct, zero animations), no retry or masking.
Live graph/status/caret differences not claimed fixed. Owner labelled fixture
427px column allocation remains upstream-correct; no shrink workaround.
Evidence .parity/resume-0127/taskmanager/comparison-vgtk.json.

## Packed TreeView pixbuf native surface paint

Use the existing integer GDK source-over path only for packed cell pixbufs
whose content rectangle exactly matches the device-pixel PNG size and
solid backing. Padding and renderer placement remain unchanged; overlays
excluded from requisition and allocation. Native PNG profile chunks (e.g.
Tango cHRM) accepted for this decode path; cache separates profile mode.
Non-solid/scaled/fractional cases retain existing fallback. Focused units
20/20, shared smoke 392/392 each browser, strict TS and protected leak gate
passed. Final Thunar C1/C2/F1/F2 client 1877/7566/2307/8344, frame
2767/10517/3198/11353, sidebar crop (0,68,170,278) 0/1/0/1, empty
0/0/0/0. All four trusted focus/settle gates passed. Remaining one 2x
home-icon pixel also reproduced by independent raw GDK composition using
the native Tango source, not adjusted. Full frozen parity remains open.
Task Manager regression gate is the combined overlay documented above.
Evidence .parity/tree-pixbuf/live-results-final/results/comparison.json;
immutable-manifest-final.json, units-final.log, smoke-final.log in parent
.parity/tree-pixbuf. No owner code changes or deployment.

## 2026-11-26 22:33Z - shell test -t and master integration

True merge 03bbdd336ce7c447230d93eaad9415e27fa4ae10 has parents
98ae3749b953077aa3d81bdee1fb326295b3c427 and
02d36131a12616be3842126c521077d7ca93bb4f. Both PORT_STATUS texts retained.
Preserved master shared kernel, terminal refresh and renderer changes and
the owner Readline/foreground seam. Existing master native-feature gates
remain in place. No push.

Production commit c0d659e6777bcb108886fe3a3bb6dc3c483ba742 replaces the
unconditional false test -t with caller tty.isatty IPC and a scoped overlay
for virtual interpreter descriptors: pipeline ends, ordered redirections,
dup/close, compound commands, subshells and command substitution. The
explicit requested missing operand defaults to fd 1 (Bash 5.2's one-word
test -t instead tests string truthiness; these differ on non-TTY stdout).
The oracle exercises direct shell builtins, not a general proof of inherited
or persistent exec redirections across independent command invocations.
No claim that fastfetch's own native isatty or btop's PTY route is fixed by
this shell builtin change alone.

Native Bash 5.2.37 in an XFCE Terminal PTY: 32 descriptor tests, marker-
delimited output 575 bytes, SHA256
1c35b2f50496980ea553a5b0cdf381c5da6dcb26540f428034e04e710c55abe6.
All four default WASM XFCE terminal cells exactly match those bytes,
including bare fd 1 true and piped/redirected fd 1 false. Frozen reference
returns false for the bare explicit-fd test. Harness-only 9714b205 waits
for shell prompt restoration and removes unnecessary cleanup from the
disposable guest; second full matrix also passes all bytes. Initial
fixture's trailing rm returned EACCES rm '/' on 1x candidate, outside
oracle markers, and 2x transcript capture preceded cleanup. Original
evidence retained and observation routed to coordinator; no FS fix claimed.

Final unmasked whole-window RGBA against .parity/ref-aefc3ef (number of
differing pixels; candidate/reference dimensions identical):

| Cell | Native bytes | Desktop RGBA | Baseline | Result |
| --- | --- | --- | ---: | ---: |
| C1 | 575/575 | exact | 5042 | 7210 |
| C2 | 575/575 | exact | 18336 | 25000 |
| F1 | 575/575 | exact | 5038 | 7206 |
| F2 | 575/575 | exact | 18335 | 24999 |

Whole-window RGBA remains non-exact, including pre-existing prompt/frame
differences and changed descriptor results. No masked pixels or
normalization. Recomputed all raw hashes and pixel counts independently.
Evidence .parity/tty-test-02d36131/ (initial), retry/ (final),
native.typescript/native.bytes, comparison.json, compressed raw RGBA
and PNGs. Reproduce native oracle via private Xvfb and
tooling/readline/capture-tty-oracle.sh; browser pairs via
tooling/smoke-dsh-tty.mjs with TTY_ORACLE_BYTES, SCALE and
VIBEOS_TERMINAL_SMOKE_OUT. Private build reused read-only 02d36131
staged runtime assets; production src/dom/kernel.ts identical to commit.
Private build removed; 825601548 bytes freed including compression,
11816788 bytes retained.

Strict DOM TypeScript 0 errors; 17/17 foreground/kernel regression
tests (16 requested plus master metadata test); exact Readline PTY
chunks 54/54; history expansion 30/30; patched Dusk shell smoke PASS,
before and after production fix. Frozen /bin/stty is an executable
#!vibeos-wasm busybox descriptor, CONFIG_STTY=y in reference BusyBox
configuration. Route stty availability to BusyBox/native kernel owner,
not GNU coreutils.

## 2026-11-26 22:44Z relative rm regression (coordinator GO)

Reproduced in the actual default WASM xfce4-terminal on deployed
02d36131 (immutable-manifest SHA256
13dfda8c8d35eb29fb5f177af79d3671328be9128d47123b5131753895f3d480),
07112a10 private build, and frozen ref-aefc3ef. Every cell C1/C2/F1/F2
has complete PTY transcripts, commands, filesystem existence checks,
and stable raw terminal RGBA. All removal operands are a unique filename
in the isolated scratch cwd /home/user/dsh-rm-probe-07112a10 or its
nested subdirectory; a root namesake was verified absent before testing.

All four master and frozen cells remove the two scratch files, exit 0.
All four 07112a10 cells retain both files, exit 1, ENOTDIR /name on ls,
EACCES rm '/' on removal. All three old versions independently reproduce
the inherited stale PWD bug: cd nested succeeds, one pwd prints nested,
then the next pwd reverts. The first C1 run stopped before the second
rm when the exact scratch file was absent. Reruns guard the nested
compound command with the intended PWD and file existence.

Root cause is shell resolver ownership, not BusyBox, coreutils, or native
kernel: a7cf5255 recognized untouched handwritten Dusk stock executable
stubs as real registered commands. The /bin/rm stub passes the raw name
to __fs.rm; guestVfs resolves it root-relative as /name and checks the
parent '/', generating the EACCES diagnostic. It did not resolve the
actual deletion target to '/' or remove any other file. /bin/ls exhibits
the same path bypass. The normal in-shell adapter resolves against cwd.
86fd8024 classifies unmodified stock sources as fallback adapters while
preserving actual JS/host registrations, including at stock paths, and
prevents wrapper elision for replacements. It also carries the interpreter
cwd and previousDir separately from the inherited process environment,
rather than interpreting mutable PWD as the actual cwd. The existing raw
standalone __fs stubs are a separate Dusk bridge concern (reported to
coordinator); no shared VFS/native kernel change is made here.

Restored relative rm cleanup inside tty-oracle.sh with failure marker,
browser fixture moved into a dedicated scratch cwd and verifies absence.
Resolver regression 3/3, combined focused tests 18/18, actual staged and
runtime-patched runOnce cwd test PASS (repeat pwd, relative ls/rm, cd -,
subshell, PWD assignment), strict DOM TS PASS, Readline bytes 54/54 and
history 30/30. Harness committed 9436951b; pre-fix harness copies and
first interrupted C1 transcript retained under
.parity/rm-relative-07112a10/. Fixed browser matrix below.

Fixed browser results (all actual WASM XFCE terminal, separate interactive
commands after cd and compound reproduction; 12/12 removal cases):

| Cell | Master vs ref | 07112a10 vs ref | 86fd8024 vs ref | Fixed rm | TTY | Desktop RGBA |
| --- | ---: | ---: | ---: | --- | --- | --- |
| C1 | 42931 | 56208 | 49808 | 3/3 | 575/575 | exact |
| C2 | 144299 | 186466 | 166050 | 3/3 | 575/575 | exact |
| F1 | 42839 | 56190 | 49719 | 3/3 | 575/575 | exact |
| F2 | 144624 | 148138 | 140512 | 3/3 | 575/575 | exact |

Every fixed cell persists cwd across successive prompts, ls reports
the expected scratch file, rm returns 0 and the file is absent.
All four TTY oracle bytes exactly match native Bash, including restored
cleanup inside markers; the tty-oracle-file is independently absent.
Counts are unmasked whole-terminal RGBA differences with frozen
ref-aefc3ef from the matching pre-fix cell (655x462 or 1310x924);
frozen retains stale cwd and old prompt, ls includes live timestamps.
Exact whole-terminal RGBA not achieved, not claimed. All raw hashes
and counts independently recomputed. Desktop RGBA exact 4/4.
Evidence .parity/rm-relative-07112a10/ (old/fixed JSON transcripts,
PNG, losslessly compressed RGBA, native oracle bytes and logs).
No main checkout or shared runtime mutations, no push. Private build
removed; 297542668 bytes freed including compression, 11998604
bytes retained. Final verification 22:56:14Z, within authorized GO.

## Native xfdesktop protected pixops release gate

d29be2f3's protected Astro parent spent 219.338 s in the native
xfdesktop initialization profile, 90% in VM dispatch. Isolate only
src/vgtk/theme/pixbufPaint.ts and pixops.ts (no imported dependencies)
in the exact protection input _astro/vgtk-pixops.js. The build rejects
any other module or dependency in that chunk. estrogen.toml has exactly
that one new no_vm_globs path; no broad pattern. After protection, the
file and its importers still use final-byte SHA-256 immutable URLs.
The inventory permits exactly one verified final path for this fixed
input; self-tests reject changed bytes, duplicate outputs and a fixed
plus content-addressed pair.

A fresh d29be2f3-config raw build compared with the split raw build:
4721 vs 4722 files; every file except the Astro entry/chunk/CSS names
and index.html is byte-identical. HTML differs only by the asset URLs.
The CSS's 1215 rules are the same multiset (bundling reorders rules).
Paired raw C1 desktop, selection, root menu and create-folder captures
with the same protected native runtime each differ by exactly 0 RGBA
pixels, including the clock. The initial time-separated comparison
differed by 220 clock pixels only; no tolerance or mask applied.

Protection and final leak gates pass with zero leaks, zero unprotected
scripts and zero unexpected literal-pool fallbacks; both raw and
protected pixops chunks contain none of the watched names/canaries.
Eight immutable addresses, five unchanged including the native runtime
b573f68c3542f68c and both workers and kernel JS/wasm. Default-off
desktop backing vs frozen ref-aefc3ef is exact C1/C2/F1/F2.
Protected native xfdesktop desktop/selection/menu/folder all complete
in all four cells. Paired C1 profiles with identical protected native
runtime: old raw parent 10296 ms; split raw 9482 ms; protected 17448 ms
(1.84x split raw, 1.69x old raw). Initial fully raw/protected runs
8544/17807 ms differed in runtime treatment; retained, not used as
the matched comparison. Evidence .parity/pixops-release/.

## Frozen compositor default / upstream compositor opt-in

The frozen ref-aefc3ef appearance wins where it is defined, just as with
placement. fc245cd6 switched to transparent frames plus independent native
shadow siblings, which changes the antialiased rounded frame corners.
The default is again the frozen compositor policy: #ccc regular frame
background, the CSS box shadow on the rounded frame (default 0px -3px
24px 0px rgb(0 0 0 / 50%)), the original shadow delta/spread and opacity
properties, and the frozen popup/dock and move/resize opacity rules.
The selectors use :where() so policy selection does not change specificity.

The named difference, upstream compositor, is selected only by
?xfwm-upstream-compositor=1. It keeps the fc245cd6 shadow observer and
xfwmCompositor.ts implementation unchanged: xfwm4 4.20 compositor.c:282-619
finite 36-device-pixel Gaussian, 26 opacity levels, independent deltas
(settings.c:424, default y becomes +3), and paint_all:2558 shape subtraction.
Only the opt-in installs shadow siblings or reads the theme's native
shadow overrides. No rounding or pixel tolerance is used to hide residuals.

Validation: strict desktop TypeScript passes. The registered-app matrix
uses a private archive of integration 9529ebbd, whose two WM files match
6441235f before the patch, with copies of staged runtime assets. The
branch itself does not contain the integrated Notifyd port. No other
worktree was changed. Headed Firefox used the read-only 4a2e1cca focus
helper on private Xvfb. Each comparison counts exact differing RGBA pixels.

| Gate | C1 | C2 | F1 | F2 |
| --- | ---: | ---: | ---: | ---: |
| Desktop backing vs frozen | 0 | 0 | 0 | 0 |
| Terminal client/frame/raw vs pre-fc245cd6 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 |
| Terminal frame vs frozen (all pixels) | 1395 | 4886 | 1394 | 4885 |
| Terminal frozen corner residual | 31 | 60 | 30 | 59 |
| Terminal menu glyph strip vs frozen | 0 | 0 | 0 | 0 |
| Notifyd four frame corners, all four pages vs pre-fc245cd6 | 0 | 0 | 0 | 0 |
| Notifyd Applications corners vs owner old-frame control | 252 | 412 | 0 | 0 |
| Notifyd maximum corner channel delta vs owner control | 1 | 1 | 0 | 0 |
| Opt-in Terminal client/frame/raw vs native baseline | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 |
| Opt-in frame/popup/dock fixture vs pre-patch native path | 0 | 0 | 0 | 0 |

The terminal remaining corner pixels are the DOM flattening residual;
the Notifyd Chromium one-channel differences and other app/renderer
interior differences remain owned elsewhere. For example, Notifyd
Applications frame vs frozen is 17602/63064/9103/33210; this is not a
claim of full registered-app parity. The native fixture uses the actual
installXfwmEffects entry point, both old and new source, three 400x240
targets, non-default opacity and independent deltas. The entire viewport
matches the pre-patch native path; all three shadow siblings are present
in both native cases and absent by default. This is a pre/post native
policy gate, not a new pixel comparison to X11 compositor output.

Evidence: .parity/shadow-regression/gate-comparison.json (actual app
captures and unmasked frame/client regions), gate-desktop-*.log,
gate-policy/comparison.json and gate-policy/*.png, gate-harness/.
All 16 app/desktop runs exited zero. Initial fixture attempt rejected
private :105 due to an overbroad :10* guard, before browser launch; the
corrected guard and fresh private Xvfb were coordinator-approved and the
final fixture run exited zero. The private archive/site is freed.
## 2026-11-26 23:19Z interactive shell option persistence

Owner fix 5246bc35 on 5114972a (no np2 changes copied). Pinned Dusk
Bash.exec constructs execState.options as a copy of this.state.options
for each invocation. handleSet modifies only the invocation copy, so
the sourced/same-line pipefail behavior is correct while the next
Readline command sees the default. The exact two-prompt oracle fails
on the unmodified parent: expected notty, actual tty.
Pre-fix unit output saved under .parity/shell-options/pre-fix-unit.log.

runOnce now opts in to committing the owning interpreter's options
in Bash.exec's finally block, including failure paths. Nested execs
do not commit options. Derived SHELLOPTS is rebuilt from the flags,
rather than read back as state. Pipeline stages and command
substitutions save and restore options with the existing environment
scope; ordinary non-POSIX command substitution clears errexit.
A real ErrexitError marks the result as a shell exit, using the
existing runInteractive exit mechanism, rather than treating every
nonzero status as fatal. Interactive noexec remains ignored (both
set and shopt) so persistence cannot permanently disable the shell.
The quoted-default expansion special case now checks unset values
without triggering nounset before applying the default, matching the
existing general expansion path.

Native oracle: tooling/readline/capture-options-oracle.py creates a
private PTY with Bash 5.2.37 --noprofile --norc --noediting -i and a
sentinel prompt; each fixture line is a separate input, followed by
a separate echo $? probe, or actual wait status for the final
unhandled errexit. Raw PTY output retained in native-oracle.json.
tooling/test-dsh-options.mjs executes the exact staged and runtime
patched Dusk runOnce (in-memory guest filesystem and mocked terminal
descriptor base). 49/49 Bash output/status/exit cases exact, including
next prompt status, enabling/disabling the four requested options,
scope isolation, nounset default expansion, noclobber override,
and noexec safety. Unit oracle intentionally excludes line-editing
echo; existing Readline oracle covers PTY chunks. Strict DOM TS PASS,
18/18 focused foreground/registry/kernel tests, 54/54 Readline chunks,
30/30 history, actual patched PTY and cwd smoke PASS.
This is not a claim of exhaustive Bash option/expansion parity;
the upstream interpreter has no inherit_errexit option.

Live gate uses a private archive of 5114972a plus the owner patch,
read-only 02d36131 staged native assets and approved kfs artifact.
No merge of 08c657fc or d29be2f3: those arrive in the next true
master merge, as directed. Actual WASM XFCE terminal and physical
browser keys, scratch cwd /home/user/option-probe. Candidate runs
all four option probes and checks actual dsh exit event; frozen
runs exactly the first two prompt commands for unmasked baseline,
set, result RGBA comparison. Reference retains stale pipefail
and wrong tty result. See matrix below.

| Cell | Options | Pipefail result | Pipeline status | Desktop RGBA | Baseline | Set | Result |
| --- | --- | --- | ---: | --- | ---: | ---: | ---: |
| C1 | 4/4 | notty | 1 | exact | 5657 | 7727 | 11066 |
| C2 | 4/4 | notty | 1 | exact | 20464 | 27567 | 38464 |
| F1 | 4/4 | notty | 1 | exact | 5653 | 7723 | 11062 |
| F2 | 4/4 | notty | 1 | exact | 20463 | 27566 | 34710 |

All 16/16 live option gates pass; unhandled errexit terminates dsh
with actual exit event code 1 in every cell. All 24 raw capture
hashes and 12 unmasked differing pixel counts independently
recomputed. Exact whole-terminal RGBA is NOT achieved: the frozen
reference has its old prompt and wrong tty output. No normalization.
Evidence .parity/shell-options/ (raw PTY JSON, native-oracle.json,
comparison.json, PNGs, losslessly compressed RGBA, unit/build logs).
Private build removed; 322795404 bytes freed, 7834045 evidence bytes retained.

## 2026-11-27 native composition 2: BusyBox launcher publication

Deployed 5c86bafb C1 native session root image has executable /bin/busybox
and /bin/stty (22 bytes, mode 0100755, '#!vibeos-wasm busybox' plus LF);
programKind reports native, native spawnCapture busybox --list succeeds
and lists stty. Dusk command -v, ls -l and cat report missing; stty size
and /bin/busybox ls --color=always fail in the shell. The first failing
boundary is Dusk's synthetic /bin registry, not packed rootfs or WASM.
Live transcript and independent native probe: .parity/next-composition-2/live-c1.json.
The frozen packed image has the same descriptors; frozen Dusk likewise
fails these commands. Do not modify BusyBox objects or rootfs packing.

Publish only the two exact verified root-image descriptor paths to the
existing host registry and synthetic /bin view; nativeDescriptor data
is separate from the JS executable source map. Existing stock shell
adapters and opt-in coreutils stty retain precedence. Both routes use
the busybox program while preserving invocation argv[0] (stty vs
busybox); native command names are excluded from host publication to
avoid replacing their own packed descriptors. Share the existing root
image reader instead of duplicating downloads. No broad PATH aliases.

Strict desktop TS, exact Bash 5.2.37 oracle 49/49, focused foreground,
cwd and resolver tests pass. Synthetic /bin tests check exact bytes,
size, read-only behavior, resolver selection and no JS source. Protected
build and leak gate pass (8 immutable addresses). Initial C1/F1
candidate transcript confirms 23 79, actual BusyBox ANSI dir/file output,
nested stty, exact descriptor read and status 0. Harness compares direct
native callback LF with shell outer-PTY ONLCR (CRLF); raw pixel evidence
is always unmasked. Full four-cell results follow after capture.

### Composition 2 — btop provider group 1: CPU frequency
Frozen CPU identity text and browser logical core count are retained. The
identity keys model name, processor and cpu cores are available; cpu MHz
and cpufreq are unavailable, not zero. Browser Worker timing does not
measure hardware frequency. Unit: kernel-btop-providers.test.mjs.

### btop provider group 2: load averages
Native frozen /proc/loadavg is absent. The host guestVfs compatibility
zero averages and active PID count do not supply Linux runnable and
uninterruptible state. Keep load1/load5/load15/loadavg unavailable until
a scheduler with those measured states exists; no invented zero average.
Negative contract unit added; btop's owner availability guard omits it.

### btop provider group 3: aggregate and per-core CPU
Frozen /proc/stat layout is retained, including compatibility idle and
equal-share CPU rows. The first aggregate user slot has a separately
named availability key vibeos_wasm_busy_ticks once a real WASM counter
has been read: 100 Hz elapsed intervals outside futex, accumulated
across live/retired processes and exec offsets, not physical CPU usage.
All standard aggregate and per-core measurement keys remain false:
browser CPU affinity, physical idle, interrupt and scheduler counters
are unavailable. btop does not calculate a physical percentage from
these compatibility slots. Unit covers no observation, exec and exit.

### btop provider group 4: memory and swap
The frozen compatibility MemTotal/free/available estimates and zero
cache/buffer slots remain; they are not physical RAM measurements.
Append measured VibeosWasmHeapAllocated and, when all live WASM
memory maxima are known, VibeosWasmHeapLimit, in KiB. Shared memory
is counted once. Guest swap has no implementation/device, so the
existing zero SwapTotal/SwapFree fields are available as guest-only
policy, not host swap. Unit exercises growth, exit, shared memory,
unknown maxima and false physical-memory fields. btop retains its
N/A physical memory pane, and absent-swap handling.

### btop provider group 5: mount discovery
The frozen /proc/mounts text remains unchanged. Add caller-scoped
/proc/PID/mountinfo and /proc/filesystems from the same native mount
registry, with stable namespace-local IDs, registered loop major/minor
and Linux octal path escaping. No invented block device. Capacity
availability uses statvfs:<escaped-path>:blocks/frsize/bfree/bavail
only where the existing kernel statfs provider returns a value.
Root Emscripten defaults and attached block images lacking a statfs
provider are not measured; disk I/O remains unavailable. Units check
escape, parent, dynamic unmount, missing quota and caller scope.

### btop provider group 6: network
Frozen native /sys/class/net and /proc/net/dev are absent, as are
getifaddrs-backed guest interfaces. Browser networking and relay
traffic are not Linux host NIC counters; no invented interface,
address, rx_bytes or tx_bytes. Keep path and field availability false
until a real guest interface/counter provider exists. Negative unit
covers both interface and per-counter queries, including loopback.

### btop provider group 7: PID measurements
Keep frozen /proc/PID/stat layout and native WASM 65536-byte page ABI;
add statm for backed WASM heap only (limit and allocated pages), with
explicit wasm_heap_limit_pages / wasm_heap_pages availability, not
physical resident. Stat aliases wasm_heap_pages and wasm_heap_limit_bytes
identify the existing rss-page/vsize-byte fields. physical_rss is false.
No fake smaps VMAs or per-PID physical read_bytes/write_bytes; guest
storage backend calls are not physical disk traffic. Existing stopped
state, nice, thread count and elapsed measurements remain. Unit covers
growth, missing host/page data, caller scope and exit; btop keeps
physical RSS and unbacked process I/O unavailable.

### btop provider group 8: uptime
Preserve frozen two-decimal elapsed boot seconds and compatibility
idle 0.00; advance elapsed time from the monotonic performance clock
anchored at the session boot timestamp, independent of wall-clock
adjustments and process starts. uptime / 1 is backed; idle / 2 is not.
Unit checks shape, monotonicity and availability.

### btop production composition
True-merged the availability-aware owner tip ed6dc43e (merge e9bb64f9).
The upstream mountinfo reader assumed exactly one optional field. Parse
each line through its "-" separator, including no optional fields;
require all four provider capacity keys before allowing an Emscripten
statvfs reading. Keep the disk pane N/A when no backed disk remains (or
I/O view has no measured devices). Native upstream parser remains
compatible with real Linux optional propagation fields. No replay or
test-only binary is staged.

Relinked upstream btop 1.4.5 with the pinned tarball and current C
runtime, 2,423,427-byte WASM and 258,925-byte loader, SHA256
26d2f2ea034ed22682c644500c6a2c53ca7356c3c256b9265b5e57a84f4ca411
and c72e417149fe4d3ee116f925b610160cf4b17357acd7e995138e59b1d1ba0244.
The build and rootfs inputs are reproducible via the merged owner
build-btop-wasm.sh and build-vibeos-session-wasm.sh stages 2/3.
For this bounded release, preserve all 13,617 previous packed files'
bytes and offsets, append 38 btop paths (launcher, themes, licenses);
rootfs grew 88,609 bytes. Normal stage-native regenerated the full
production manifest and license notices. The prior C application
binaries are retained unchanged. Build and rootfs proof:
.parity/next-composition-2/btop-build. Live gates follow.

### Composition 2 — completed release matrix
Tested source 56ff4b6b128a1bfca34aa7fb8d028fa88e1147cb, native
asset version 3b96ce8e57c902a7. Full evidence and verdict in
.parity/next-composition-2/release/VERDICT.md and sibling functional-summary.json.
Functional release gates GREEN; strict frozen RGBA AMBER / not exact.
Readline option persistence and BusyBox/stty functional 4/4 each;
`stty size` 23 79, direct native ANSI color output identical, status 0.
Frozen shell failure/old options produce unmasked terminal differences:
stty C1/C2/F1/F2 4835/16338/4835/16338; colored ls
9457/31517/9457/25991; option result 7078/23868/7078/20115.
Full unit suite 1923 pass, 0 fail, 7 skip; 8 provider units pass.
Default-off desktop exact 0/0/0/0, shell and standalone both engines,
coreutils 4/4, terminal lifecycle 4/4, geometry 24/24, Identify 4/4
(C1 retry after restored scratch icon), rm/TTY/fastfetch/top both engines.
TTY oracle 575 bytes identical in both engines. Production btop 4/4,
48/48 actual provider assertions; additional direct PTY 4/4, menu/mouse,
resize, q/wait/EOF/terminal restore/PID removal, no browser errors.
Frozen ref has no btop program, so no live pixel equality claim.
Protected manifests verified after matrix; 8 immutable addresses,
176 scripts, zero unexpected fallback/unprotected. Production 28/0/5 warnings.
Notifyd daemon both engines and settings 4/4, all 16 page regional
reports identical to 5c86bafb. Terminal strict comparator nonzero:
prompt/typed/builtin-ls frame exact vs 5c86 all four, changes begin at
restored colored ls. Frozen prompt frames 1395/4886/1394/4885,
pre-compositor prompt frames/corners exact. Xfdesktop 4/4 functional,
backgrounds all 0, frozen folder counts 13983/78210/27386/114070.
C2 folder panel variability: first two candidate captures lack the
Create New Folder taskbar button (78210/78130 differing pixels);
live 5c86 control has it, third unchanged candidate has it at the
original 350ms point and later (58434 vs prior 58396). C2 dialog
client 23774 and frame 1782 unchanged. Retain all captures; not a
resolved deterministic parity result. Existing F1/F2 panel absence
also remains. W95/emulator all 4 cells pass, all W95 saved-state
fetches 200/5054779 bytes, no DST modal 75s. All assigned ports free.
Initial matrix exits A=1 (fixture fixed, retry 0), B=1 (strict terminal
comparison), C=0. No push/deploy; coordinator to decide acceptance.

### 2026-11-27 default native foreground handoff (live 3e9b0827)

Coordinator GO: 2G disk, 6G RAM, 30 min, serial browser slots.
Merged 3e9b0827 by git merge --no-edit (fast-forward because the
prior owner head 080f9468 is already an ancestor). Production
nativeKernelFeaturesWanted() is false on the default URL, so the
old installNativeCommands guard never installs the foreground
launcher. jobControl's uncaptured foreground invocation falls
through to nativeCommand's Dusk host stream and separate PTY; the
stream closes with 0x04 while actual terminal keys and later
geometry changes stay on the outer PTY. The btop owner reproduced
q echo, stale inner geometry, and SIGTERM instead of SIGINT.

Fix is limited to nativeHost.ts: install the existing launcher
regardless of native feature switches, but on default/explicit
disable accept only already published nativeCommands (including
BusyBox descriptors). Keep the extended host/program resolver
behind its original opt-in switch. The existing TerminalPtyPort
reserves visible terminal input before spawning, relays raw bytes
to the foreground job, drains output, and restores the shell after
exit and EOF. Query actual outer TIOCGWINSZ on handoff even on
default; refresh on SIGWINCH while foreground is owned. Default
idle key/resize behavior remains as before. The existing provider's
TIOCSWINSZ and ISIG deliver SIGWINCH and SIGINT to the controlling
foreground group. Do not create a second job-control path, change
the default terminal grid, or promote other native ports. No
jobControl, terminalPty, proc-worker, C/WASM or btop source change.

23/23 focused tests: actual nativeHost registration from source
(including disabled native-kernel, published btop/stty/busybox,
non-published and opt-in host resolution), real jobControl and
TerminalPtyPort with provider double (queued q, 0x03, fresh outer
winsize, later resize, SIGINT, output and exit/EOF restoration),
pipe/redirection/background bypass, wait-status decoding, feature
selection, signal dispositions, winsize races, and real ProcKernel
foreground PTY and pipe tests. Scope: these verify routing and
provider contracts, not live btop behavior. Pipe/background dispatch
and opt-in route code remain unchanged. A separate paired browser
transcript test was not executed because coordinator instructed
hold after shell/default-off and before the owner dock gate.

Private archive 3e9b0827 plus nativeHost edit; copied production
raw staged native assets and approved kfs artifact, ran stage-dusk,
strict DOM TS, Astro full build, check-build, protect-build,
version-native and protected/leak checks. Native version remains
3b96ce8e57c902a7, manifest SHA256 identical to production
6b3cf3e2f25531a7afb99347472ff8e9c4eccf81a0175dad6240c62a28d075d0.
Candidate immutable-manifest SHA256
0f10cbe049ea0f46cad9f9a5860878cf4906ab9d23346894977618334e148154.
Shell release gate: Chromium 18/18, headed Firefox 18/18, total
36/36, including unchanged lite baseline. Default-off desktop
canvas exact RGBA against frozen ref-aefc3ef: C1/C2/F1/F2
0/0/0/0 (raw full-canvas SHA256 at scale 1
a0ed3859c3497ce893da4db3b93a0ae3d696f3e12f2818545efc1379dfc1f27c,
scale 2
0ab2eb5c242e6122a92e4cc4c5ecff55c53cae7c79db8747514b843c20762eda).
No live btop RGBA equality claim: frozen ref lacks btop.

Owner dock gate pending. Coordinator 02:50Z response
mcp-20261127T025006-262971: port-btop-wasm is mid-turn, uncommitted
dock harness; queue candidate path for owner C1/F1 (1024x768 draw,
q, maximize, Ctrl+C, shell restore; 800x600 too-small screen,
q, prompt). Frozen ref also opens dock terminal at 24x77 at 800x600;
preserve its grid. Coordinator instructed finish shell/default-off,
commit, hold, and do not run owner's uncommitted harness.
Retain read-only candidate for owner at
.parity/default-native-foreground-3e9b0827/build/dist.
Evidence in sibling summary.json, focused.log, build.log, RGBA and
shell logs, build/.parity shell screenshots. Private build ~746 MB
retained specifically for owner gate; all own HTTP/CDP ports and
browser slots released. No push, no deploy, no other worktree writes.
## Lazy packed rootfs population (2026-11-27)

Stage 0 follow-up assigned in native-ports.md (2026-11-25 20:47Z).
Base 3e9b0827, tested source changes only proc-worker.js, private protected
native asset version c86f14825bed082c. Packed directories are still real
MEMFS nodes. Packed files and symbolic links reserve directory keys and inode
IDs in the original insertion order, but allocate their nodes and shared byte
views on first lookup. Materialization does not change parent timestamps or
the next unreserved inode ID. The existing write/msync copy-on-write contract
is retained. No changes to the release dist or other worktrees.

Focused differential tests use the actual staged Emscripten BusyBox MEMFS
library (fixed clock for exact timestamp comparison). Four new tests pass,
including all 13,655 packed file stat records in reverse lookup order, listing
order of all 337 packed directories, inode allocation, rename/unlink/overwrite,
nonempty directory errors, symlinks/dangling links, open/truncate and write/msync
isolation. The focused transport/DBus suite plus the new tests is 12/12.
The differential tests require the staged loader; the full image test also
requires rootfs.json. They report a skip when those artifacts are absent.

Six alternating per-process population samples using the full packed image:
13,989 allocated nodes eager, 334 lazy (13,655 file allocations deferred);
median 165.00 ms eager, 15.53 ms lazy. The 334 excludes the three directories
already present in the fixture. Browser startup measurements use actual
kernel=worker and native shell at 1280x800, eight fresh BusyBox true launches
per build/engine, with the first and warm median (remaining seven) separated:

| Engine | First eager / lazy (ms) | Warm median eager / lazy (ms) |
| --- | ---: | ---: |
| Chromium | 174.66 / 125.87 | 139.67 / 61.71 |
| headed Firefox | 239.36 / 143.20 | 232.32 / 76.62 |

These are spawn-to-exit observations, not isolated launch-only timings or
a statistically controlled benchmark of every GTK program. All 32 command
runs exit zero; all four startup sessions actually use the Worker.

Gates: strict TS, raw staging/build, protection/leak and immutable checks
pass. Only proc-worker.js differs in the raw runtime manifest. Default-off
desktop exact RGBA C1/C2/F1/F2 = 0/0/0/0 against ref-aefc3ef. Shell 36/36,
coreutils 4/4, terminal lifecycle 4/4. All 24 terminal states have matching
geometry and zero raw/client/frame pixel differences against composition 2.
Frozen terminal prompt frame residuals remain 1395/4886/1394/4885; all six
states have unchanged frozen counts, and the frozen shell lacks colored ls.
The strict frozen terminal comparator remains nonzero, not a new regression.
All 18 serial browser invocations passed. Evidence .parity/lazy-rootfs:
units.log, focused-all.log, stage-delta.log, build.log, gates.log,
terminal-delta.json, terminal-frozen.json, summary.json, startup-*.json,
fixed-manifests.sha256 and raw capture directories. Release and candidate
manifest checks pass after the gates; assigned ports free. No push/deploy.

## TreeView focus paint — restart recovery 2026-11-27

Whole-view focus outlines are suppressed in favor of GTK cursor-row focus
or the actual empty-bin focus rectangle; no fabricated empty-area outline
for a populated model. Focused units 15/15, shared Chromium/Firefox smoke
387/387 each. Fresh protected Thunar gate (focus-only base d43738b66035dc8d):
client 1946/7834/2406/8725; frame 2836/10785/3297/11734; empty crop
(172,345,467,109) 0/0/0/0, C1/C2/F1/F2, exact RGBA, all owner/focus/settle
checks passed. Evidence .parity/resume-0127/thunar-focus/comparison.json.
Task Manager owner e6b661be private composition overlaid with only the
four shared focus/pixbuf implementation files (baseline hashes checked),
retained owner Cairo and kernel artifacts, protected base 8ab13c0e7c55f2b8.
Initial archive build lacked compiled C kernel; copied exact retained owner
pair and protected build/leak checks passed. Fresh frozen client/frame
20303/63685/20385/64346 (last diagnostic only). Header 2437/8207/2437/8207,
rows 17684/54871/17684/54871, empty 0/0/0/0; no row/header regression.
C1/C2/F1 accepted; F2 repeated the unchanged default-rate settling failure
(active/document/entry owner correct, zero animations), no retry or masking.
Live graph/status/caret differences not claimed fixed. Owner labelled fixture
427px column allocation remains upstream-correct; no shrink workaround.
Evidence .parity/resume-0127/taskmanager/comparison-vgtk.json.

## Packed TreeView pixbuf native surface paint

Use the existing integer GDK source-over path only for packed cell pixbufs
whose content rectangle exactly matches the device-pixel PNG size and
solid backing. Padding and renderer placement remain unchanged; overlays
excluded from requisition and allocation. Native PNG profile chunks (e.g.
Tango cHRM) accepted for this decode path; cache separates profile mode.
Non-solid/scaled/fractional cases retain existing fallback. Focused units
20/20, shared smoke 392/392 each browser, strict TS and protected leak gate
passed. Final Thunar C1/C2/F1/F2 client 1877/7566/2307/8344, frame
2767/10517/3198/11353, sidebar crop (0,68,170,278) 0/1/0/1, empty
0/0/0/0. All four trusted focus/settle gates passed. Remaining one 2x
home-icon pixel also reproduced by independent raw GDK composition using
the native Tango source, not adjusted. Full frozen parity remains open.
Task Manager regression gate is the combined overlay documented above.
Evidence .parity/tree-pixbuf/live-results-final/results/comparison.json;
immutable-manifest-final.json, units-final.log, smoke-final.log in parent
.parity/tree-pixbuf. No owner code changes or deployment.

## Garcon explicit layout reservation

Reserve all explicit Filename/Menuname slots before any Merge; mixed Merge
all sorts remaining entries together, typed merges exclude reserved entries.
Upstream garcon-menu.c 1574–1660. Two focused fixture tests and strict DOM
TS pass. First private panel composition e6b661be lacked the scoped panel
XDG_DATA_DIRS provider and was rejected (wrong catalog). Recreated release
57e1711e plus 99a47684 panel subtree, only Garcon change overlaid, retained
release-input rootfs/Cairo/kernel binaries, protected build and leak gate
passed (native base b7c0d9bfc4a93e8c). Four sequential panel captures against
retained frozen aefc3ef screenshots: all ten expected entries, separators
at y55/131/157/233; About y234, Log Out y259. New separator crop 0/0/0/0
exact RGBA, full popup viewport union 2209/10991/1610/10075 (previous
3523/15946/2963/14753); panel icon residual 165/345/0/345 unchanged.
C1/C2/F1/F2. This is actual boot/click capture, not a consecutive-frame
focus gate. Popup visual/geometry/focus residual remains separate.
Evidence .parity/resume-0127/panel-release-garcon/comparison-vgtk.json.

## GtkMenuShell popup focus and selection

GTK mouse-popup map leaves the shell focused without selecting the first
item (gtk_menu_popup_internal); selection drives PRELIGHT, not a DOM focus
outline (gtk_menu_item_render). Pointer enter/leave, keyboard Down/Up,
insensitive-item skip, wrap, Right/Left submenu navigation and Escape
focus restoration covered by shared tests. Theme units 12/12; combined
allocation + menu smoke 405/405 each Chromium and Firefox; strict TS.
Private protected panel release 57e1711e + subtree 99a47684 + Garcon and
both widget overlays: verified actual source before rebuild, leak gate pass.
Earlier nested git apply skipped paths; rejected captures retained in
panel-allocation-focus-invalid-skipped-patch, not used for results.
Real four-cell click-open popup focus/settle/Down/Escape passed: no initial
selected item or focus outline, consecutive popup RGBA 0/0/0/0,
Down selects Run Program..., Escape hides popup. Geometry exactly matches
reference outer (-6,21,185,274), inner (0,26,173,262). Raw viewport-clipped
popup differences C1/C2/F1/F2 1913/9943/1610/10075 (Garcon-only
2209/10991/1610/10075), interior 45/126/36/116. All middle rows and
four separators exact; first and last row 2/4/2/4 each. Remaining border,
corner and shadow raster differences not claimed fixed. Evidence
.parity/resume-0127/panel-allocation-focus/{comparison-vgtk.json,
allocation-focus-evidence.json}, raw captures and immutable manifest.

## GtkButton custom child and GtkBox image cross allocation

Native GTK 3.24.49 oracle (both GDK_SCALE 1 and 2): button 102x26,
custom box (2,2,98,22), image allocation (2,2,16,22), label (20,2,80,22).
Pass custom GtkBox full gadget allocation; let loaded images fill their
box cross axis while retaining native-size surface and integer GtkImage
placement; restore intrinsic dimensions on removal. No panel offsets.
Browser regression tests cover allocation, paint origin and removal.
Combined 405/405 Chromium and Firefox, strict TS, protected/leak pass.
Same real panel four-cell gate as preceding menu commit: image allocation
(2,2,16,22), overlay (2,5,16,16), 16/32px backing as appropriate, exact
Applications icon crop 0/0/0/0 vs 165/345/0/345. Full Applications button
430/1050/433/1050 vs 595/1395/433/1395; non-clock top remainder unchanged
0/0/0/0 against Garcon-only capture, bottom panel unchanged frozen
residual 8/8/8/8. Full panel and popup parity not claimed. Oracle and
build logs in .parity/resume-0127/button-allocation; evidence in
.parity/resume-0127/panel-allocation-focus/allocation-focus-evidence.json.

### Thunar history menu item allocation (2026-11-27)
- On private true merge tree 6ef26bc6 (3dfb7996 + b925f379), the accepted menu-focus fix reduces Back row background from 376/1392/150/600 to 150/600/150/600 and Forward from 326/1192/100/400 to 100/400/100/400 (C1/C2/F1/F2). The native 4.21.7/GTK 3.24.49 oracle is used because frozen aefc3ef does not show history popups.
- GTK menu requisition includes two toggle widths, but GtkMenuItem allocates the child after subtracting only the leading toggle. Measure then freeze menu width and give the child the full remaining rectangle; GtkAccelLabel draws the accelerator inside its allocation at the trailing edge with the GTK baseline. No app-specific offsets. Back label width 74 -> 95, Forward 72 -> 93; all eight row, label and icon rectangles exactly equal the native oracle, icons exact RGBA, no focused item; popup interior geometries unchanged. Strict TS, 19/19 focused units, 409/409 shared Chromium and Firefox smoke each. Verified private stage 4eb993e52b7c9d3c.
- Residual unmasked union Back 2585/7833/2952/8594, Forward 2207/7005/2532/7683. Label paint Back 1030/1954/1030/1954 and Forward 740/1402/740/1402 -> vgtk-render; side row/background 150/600/150/600 and 100/400/100/400, menu background/border 272/1084/272/1084 and 269/1072/268/1070; native noncomposited menu border vs CSD theme context. Outer extents/shadow Back 1133/4195/1500/4956 and Forward 1098/4131/1424/4811 -> xfwm-parity-3; do not hardcode away CSD. Remaining label pixels unchanged by allocation fix, not claimed solved. Evidence .parity/history-0149/popup-{merged,allocation}-matrix.json, comparator and retained raw captures. First scratch boot lacked generated Dusk assets; rejected then rebuilt with exact owner artifacts. Owner PIL comparator unavailable; Node RGBA comparator uses same rectangles and compares all channels.

### 2026-11-27: Applications panel button residual ownership
- Repartitioned the retained four-cell frozen comparison from 91a62093, full button (0,0,102,26) logical. Exact raw RGBA differing pixels C1/C2/F1/F2: total 430/1050/433/1050; icon 0/0/0/0; outer 1px border 0/0/0/0; non-label remaining button background 0/0/0/0; label rectangle (20,2,80,22) 430/1050/433/1050. No residual in vGTK button/box/image allocation, no non-text background/border raster difference.
- Native GTK 3.24.49 diagnostic at GDK_SCALE 1 and 2: button (0,0,102,26), box (2,2,98,22), image (2,2,16,22), label (20,2,80,22), label layout origin (20,4), logical 80x17, baseline 13312 Pango units. All candidate captured label and canvas rectangles match, backing 80x17 or 160x34. No geometric correction warranted by this data.
- Diagnostic only: compare label pixels with candidate sampled one physical pixel lower (not a parity alignment or masking). Residual 430/0/0/0; C2/F1/F2 are exact under that shift, C1 retains a different raster phase. Therefore route the entire remaining label paint/physical canvas placement phase to vgtk-render, not button requisition or background/border. Do not insert DPR-specific offsets. Raw comparison remains 430/1050/433/1050. Evidence .parity/panel-owner-0149/{compare.mjs,region-evidence.json,oracle.c,oracle.log}, original frozen screenshots and candidate metadata retained in .parity/resume-0127/panel-allocation-focus. Native oracle is geometry diagnostic only; frozen reference is the RGBA oracle.

### 2026-11-27: GtkMenu noncomposited client-shadow capability
- Ownership proven by xfwm-parity 50bf9a5d: GtkMenu owns its detached DOM popup surface; upstream gtk_window_supports_client_shadow() selects CSD on Broadway and no client shadow on noncomposited X11. Generic `client-shadow` menu property (default true for Broadway/frozen; false for noncomposited display). Remove CSD context, no shadow extent, draw theme CSS frame separately from layout, as gtk_menu_get_preferred_width/size_allocate use padding but gtk_menu_draw renders the frame. No app-specific color/geometry offsets. Owner Thunar must select false for history menus using native noncomposited oracle; scratch-only caller overlay for this gate, communicated to coordinator. Preserve existing composited frozen panel path.
- Private retained history composition 3dfb7996+b925f379+e3b8dd86 allocation patch, plus this shared change and explicit capability in history caller. Native stage 1876a8a13a54c059, exact retained Cairo/C kernel hashes verified; strict TS, 14/14 focused units, shared 413/413 each. All 8 native history captures trusted focus/settle, no focused item, native surface/menu/row/label/icon rects exactly equal. C1/C2/F1/F2 Back and Forward exterior extents, border, row background and icons all 0/0/0/0. Remaining label paint Back 1030/1954/1030/1954, Forward 740/1402/740/1402; route vgtk-render. Frozen cannot render this popup, native GTK 3.24.49 oracle applies. No masking; fixed old-ring coordinates also compared separately in .parity/history-0149/popup-frame-ring.json (underlying app/window pixels remain different, not claimed exact). Raw menu union and region evidence .parity/history-0149/popup-frame-matrix.json. No changes to other owner tree.

### 2026-11-27: IntegerAlignment flow offsets (Applications button)
- vgtk-render's retained relative-position experiment established raw label canvas exactness and fractional compositor translation as the cause. Adopt the ordinary-flow relative positioning approach, with reversible alignment-owned CSS state, direct-child and unconstrained position/transform checks, legacy visual fallback for positioned/transformed children, recomputation and disposal preserving caller styles. No panel or DPR-specific offsets. Shared smoke 421/421 each, strict TS passed; focused smoke covers repeated updates, resize, fallback and restoration.
- Recreated private release 57e1711e + panel subtree 99a47684 + the same Garcon/menu/button allocation overlays 4a9ea1e4/b925f379/91a62093, only additional source change IntegerAlignment. Rootfs, Cairo and C kernel input hashes match retained release inputs, private protected stage 8f99468ba914b79a, protected build/leak checks pass. All C1/C2/F1/F2 full Applications button and label raw RGBA 430/1050/433/1050 -> 0/0/0/0; icons, border and background also zero. No shifted comparisons used as gate. Composited panel popup union remains 1913/9943/1610/10075, separator/icon zero, geometry and focus/settle/Down/Escape gates pass all four. This does not claim whole-panel or popup parity. Evidence .parity/panel-owner-0149/flow-region-evidence.json, flow/comparison-vgtk.json, raw capture metadata/PNGs, runtime hashes, immutable manifest and smoke log. Renderer experiment read-only; no other owner file changes. No push/deploy.

### 2026-11-27: corrected Broadway GtkMenu oracle (supersedes noncomposited X11 experiment)
- The production display is Broadway: GTK uses CSD and retains L6/T5/R6/B7 decoration. No production caller uses `client-shadow: false`. Remove the unused property, noncomposited frame layer, and capability-only tests. Menu source is byte-identical to 18c290c1; e3b8dd86 full child allocation stays. Upstream gtk_menu_get_preferred_width/size_allocate read CSS padding; actual native Broadway trace confirms full menu-width rows starting at (0,4), 25px each, Back menu 128x83 inside 140x95 surface and Forward 126x58 inside 138x70. CSD menu theme has no CSS border and radius 5px. The old X11 numbers and proposed Thunar caller change are void.
- Paired actual panel release captures, only menu.ts differing between 18c290c1 and acc85339: C1/C2/F1/F2 popup RGBA 0/0/0/0 before vs after, frozen counts on both 1913/9943/1610/10075, icon and separator 0. Thunar owner true merge a962e79c plus only acc85339 menu source, private stage 6570a80aba51722b (identical retained rasterizer and kernel inputs): all eight Back/Forward before-vs-after crops exact, including both DPR2 browser captures, structure and trusted focus/settle identical. Native Broadway scale 1 only; native 2x raster unavailable, not claimed.
- Native Broadway 1x natural Back C1/F1 totals 1377/1321, ring 1343/1290, border 32/30, row 2/1; Forward totals 1349/1295, ring 1314/1266, border 34/28, row 1/1. Matched exact native backdrop Back totals 1256/1174, ring 1219/1142, border 35/31, row 2/1; Forward totals 1115/1058, ring 1083/1031, border 31/26, row 1/1. Icons and labels exact in both controls. All matched border+row differences fall in 5x5 rounded corner neighborhoods; no allocation/straight edge/interior row residual. Route corner and shadow raster to vgtk-render, not WM/owner geometry. Reference hashes 325c28e34ef1e2623a080f8a4c85181d517ff1972b55be5f6ca19cb763307739 and 4d566602468d1740b794573428822f0b171576068e10c9b54821a14a13759d45.
- Strict TS, 28/28 focused units, smoke 417/417 each. Evidence .parity/broadway-review-0256/{panel-default-comparison.json,thunar-popup-review.json,broadway-pixel-attribution.json,broadway-allocation-trace.tsv,focused-units.log,smoke.log}, paired raw PNGs and manifests. No mask, resampling or owner production edit.

## Thunar follow-up: remaining client corner pixels and history popup

### Bottom corners after 29fa78e5

Read-only evidence at port-thunar/.parity/wm29fa-evidence (6927f0c3)
and port-thunar-integration/.parity/thunar-ref-settled-aefc3ef/results.
All comparisons use 12 logical px corner squares at the exact frame
(192,129,640,510), DPR 1/2. On the retained images TL/TR are exact.
Every remaining bottom-corner pixel differs between the frozen raw
Broadway canvas and its own rounded viewport crop; no residual falls
in the opaque client interior. The left sidebar difference is a
multi-layer client paint edge; the right status corner has small
channel-rounding differences. No frame radius, shadow, background,
allocation or clip adjustment is supported by these measurements.

| Retained evidence | C1 | C2 | F1 | F2 |
| --- | ---: | ---: | ---: | ---: |
| Top-left / top-right | 0/0 | 0/0 | 0/0 | 0/0 |
| Bottom-left / bottom-right | 17/12 | 31/21 | 15/10 | 30/16 |
| Different pixels outside frozen raw-vs-screen corner footprint | 0 | 0 | 0 | 0 |
| Max channel delta left/right | 52/1 | 47/3 | 45/1 | 45/1 |

Actual live controls use a private copy of port-thunar 3e0a83fd's
immutable stage feebb78d3ea831bf, not a rebuilt or modified owner
worktree. Although newer than 6927f0c3, all four live corner counts
exactly reproduce that retained baseline. The frame and content
computed backgrounds are #ccc, frame radius 9px, content bottom radius
9px. Focus and 1024x768 logical viewport were checked; all captures use
the exact RGBA comparator. CSS changes were diagnostic only, applied
and removed in the private page, not committed production rules.
Isolation, rectangular containment and the alternative rounded clips
do not solve both corners safely. Root compositing via filter:opacity(1)
is an intentionally rejected diagnostic: it flattens the client and
can eliminate the corners while damaging already correct interior paint.
The candidate's own unrounded client was also captured and presented
as a single Broadway-like canvas with the existing rounded WM clip.
This is a diagnostic only, not an application paint implementation,
not a frozen-pixel substitution and not a candidate parity pass.
The existing opt-in complete-client WM presentation boundary is the
correct endpoint for renderer-owned Cairo client groups; the vGTK
producer/renderer must provide a complete client paint group. No CSS
compensation, tolerance, crop masking or fake screenshot renderer.

| Live diagnostic (C1/C2/F1/F2) | C1 | C2 | F1 | F2 |
| --- | ---: | ---: | ---: | ---: |
| Baseline frame differences | 2156 | 8836 | 2596 | 9482 |
| Root filter corner differences (all four corners) | 0 | 0 | 0 | 0 |
| Root filter frame differences | 3990 | 13578 | 5437 | 16113 |
| Root filter changed pixels vs candidate | 1944 | 5000 | 3027 | 7093 |
| Single canvas bottom-left/right vs frozen | 0/32 | 0/110 | 0/32 | 0/110 |
| Unrounded candidate bottom-left/right vs raw frozen backing | 0/32 | 0/117 | 0/32 | 0/117 |

The single-canvas control has exact top corners too. The raw right
corner mismatch is exposed by removing the clip, not a new WM defect;
its raw count and on-screen count are different because some raw pixels
are fully outside the rounded clip. The grouped CSS diagnostic is exact
at all corners but worse in the full frame in every cell. Route these
remaining client paint edges to vgtk-render and port-vgtk-4. Full
matrix: .parity/thunar-corner-followup/control-matrix.json.

### History popup owner boundary

Native upstream Thunar history menu reports a noncomposited GTK popup.
The retained popup matrix in port-thunar/.parity/popup-native-retained-evidence
uses the native oracle because frozen ref-aefc3ef cannot render this popup.
All eight native surface rectangles equal their menu rectangles, and all
eight candidate menu rectangles equal the native menu rectangles. Only the
candidate's exterior surface adds 6/5/6/7 logical px (left/top/right/bottom).
The implementation is GtkMenu.place in src/vgtk/widgets/menu.ts, which
creates .vgtk-menu-surface and g-decoration, appends to document.body
(outside #vibeos-root), computes padding via measureDecorationShadow,
and positions its own surface. Neither wmHost.mountPopup nor the WM
compositor owns this decoration. Route the noncomposited decoration
choice, border/background and extent sizing to port-vgtk-4 (renderer
painting as appropriate); no global popup shadow change is justified.

| Unmasked retained popup differing pixels | C1 | C2 | F1 | F2 |
| --- | ---: | ---: | ---: | ---: |
| Back exterior surface-placement ring | 1133 | 4195 | 1500 | 4956 |
| Forward exterior surface-placement ring | 1098 | 4115 | 1424 | 4803 |
| Back menu-background region | 272 | 1084 | 272 | 1084 |
| Forward menu-background region | 269 | 1072 | 268 | 1070 |
| Outside both surfaces (each popup) | 0 | 0 | 0 | 0 |

Evidence .parity/thunar-corner-followup/retained-corners.json,
popup-ownership.json and per-cell results/summary.json. No changes to
production source in this checkpoint: the previous Terminal and Notifyd
four-cell corner gates at 29fa78e5 therefore apply to the identical
production code (retained .parity/shadow-regression/gate-comparison.json).
Those app gates are not a fresh browser rerun for this documentation
checkpoint. The terminal residual remains 31/60/30/59; Notifyd's
owner-control corner residual remains 252/412/0/0. No production
regressions are introduced by the documentation.
## Remaining GTK monitor factories (2026-11-27)

Composition 4 input, on parent 19dcd87b: eleven exact historical relinks
with the accepted Broadway monitor patch 0b6e2a23 / af5e0d4f. See
[GTK_MONITOR_FACTORY_RELINK.md](docs/GTK_MONITOR_FACTORY_RELINK.md) for
the complete reproducible recipe and full raw WASM/JS size and SHA256
tables. All 22 unpatched factory files exact vs 3e9b0827; all eleven
patched JS files unchanged, every patched WASM +66 bytes, only the GDK
screen object changes. Private protected 3e9b0827 + composition 3 gtk-shell
+ these eleven factories: native version c16b2a62314cf78b, exactly twelve
WASM changes, protected JS unchanged, immutable/leak checks pass. C1/F1
1024x768 four app maps 8/8, positions translate (-128,-16) from 1280x800,
unchanged geometry/backings vs both patched and unpatched 1280x800 controls.
Default-off RGBA 0/0/0/0, shell 36/36, terminal lifecycle 4/4; 24 states
geometry exact and 72 layer comparisons zero vs composition 2, strict frozen
terminal residuals unchanged. All 16 browser invocations passed. Evidence
and private factories .parity/gtk-monitor-relinks. No push/deploy.

## Native clock difference from upstream (2026-11-27)

Named frozen-reference difference: the default visible native XFCE panel
uses UTC, while guest WASM libc uses the browser's local zone. Upstream
XFCE and btop use the same system zone. Preserve both frozen behaviors;
do not normalize either on the default URL. Frozen C1 on browser
America/New_York at 2026-11-27T03:59:59Z showed panel 03:59 and BusyBox
date 2026-11-26 22:59:59 -0500 UTC-0500, /etc/localtime ENOENT.
Original sessionEnv (vibeos-session.mjs:62-84) has no TZ; the packed
root contains no zoneinfo or localtime. Native XFCE clock-time.c:197-206
uses GLib local time; gtimezone.c:643-669,2031-2043 falls back to UTC.
Emscripten musl __tz.c:138-145 delegates to libtime.js:103-124,159-203,
which reads JavaScript Date in the process realm. btop uses localtime_r
(btop_tools.cpp:520-524). The hidden legacy HTML clock is browser-local,
not the visible native panel. UTC normalization 3c684384 is reverted
per owner ruling: it incorrectly changed an existing frozen guest
behavior. Retain the before/after evidence in .parity/clock-zone.
An upstream-consistent system zone must be explicit opt-in only.

## Maximized windows and the intelligently autohidden dock (frozen oracle)

Production report 1bbf281d (also 5c86bafb): Terminal maximizes under the
bottom dock at 1024x768. Preserve the frozen default: this is not a
missing bottom strut. The named policy distinction is **autohide/no
reserved strut vs non-autohide/reserved strut**. The frozen default and
upstream agree for the same panel settings; always reserving dock height
would be a different policy, not an upstream parity fix. No additional
`xfwm-upstream-placement=1` flag is needed for this behavior.

Upstream xfwm4 4.20.0 `src/client.c:3355-3370` computes maximized size
from `clientMaxSpaceForGeometry` (`3433-3437` calls it);
`src/placement.c:208-216,294-320` restricts geometry by eligible
same-monitor struts, with bottom intersection at `249-253`.
`src/netwm.c:1060-1085,1086-1119` reads partial/full struts;
`src/workspaces.c:523,558-612` publishes the workarea. Upstream Xfce
Panel `panel/panel-window.c:2209-2216` returns no strut when autohide
is not NEVER (or struts disabled). Local bridge
`wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c:151-169` implements
that condition; `src/dom/xfceLayout.ts:217-218,263-270` agrees and
`src/dom/desktop.ts:60-65,766-768,1439-1457` consumes the workarea.
`src/dom/xfconf.ts:331-341` defaults panel 2 to intelligent autohide
(1), with struts enabled. Actual guest config confirms autohide 1,
size 48; its shown surface is 49px including border.

Actual native WASM Terminal and Thunar, maximized using the titlebar
button, on the frozen ref-aefc3ef and immutable production successor
20db09bec46bed6fee663830e26082b38e1930be (stage 228f09e3af79584d).
The ten relevant WM/layout/config/bridge source blobs are identical
in 50bf9a5d, 5c86bafb, 1bbf281d and 20db09be (see evidence).
Candidate dist index, immutable manifest and native session hashes
verified unchanged. No build, source changes or deployment.

All 32 paired default captures (both apps, both viewport sizes,
C1/C2/F1/F2, pointer away/hover) have matching frame, client and dock
rectangles, workarea top 27 / bottom 0 / left 0 / right 0 and dock
hit-testing true; all titlebars are exact RGBA. Logical x,y,w,h:

| Viewport | Frame (all four cells) | Client (all four cells) | Dock (all four cells) |
| --- | --- | --- | --- |
| 1024x768 | 0,27,1024,741 | 0,57,1024,711 | 359,719,306,49 |
| 1280x800 | 0,27,1280,773 | 0,57,1280,743 | 487,751,306,49 |

Positive C1 1024 control in both reference and candidate: set guest
panel 2 autohide to NEVER (0), leaving reserve enabled. The already
maximized Terminal immediately shrinks to frame 0,27,1024,692 and
client 0,57,1024,662; workarea bottom is 49. Restoring autohide 1
restores bottom 0 and the original rectangles. This is an existing
configuration option (Panel Preferences, Never autohide and reserve
space), not a new WM mode.

Exact unmasked RGBA differing pixels below, away/hover counts per
cell. Frame differences equal client differences in every row.

| Viewport/app/region | C1 | C2 | F1 | F2 |
| --- | ---: | ---: | ---: | ---: |
| 1024 Terminal frame | 1364/1364 | 4826/4826 | 1364/1364 | 4826/4826 |
| 1024 Terminal viewport | 1400/1400 | 4974/4974 | 1397/1401 | 4959/4959 |
| 1024 Thunar frame | 0/0 | 0/51617 | 2572/0 | 155/155 |
| 1024 Thunar viewport | 36/36 | 148/51765 | 2609/37 | 288/288 |
| 1280 Terminal frame | 1364/1364 | 4826/4826 | 1364/1364 | 4826/4826 |
| 1280 Terminal viewport | 1485/1485 | 4974/4974 | 1492/1492 | 4959/4959 |
| 1280 Thunar frame | 60/60 | 0/51617 | 0/0 | 155/155 |
| 1280 Thunar viewport | 181/181 | 148/51765 | 128/128 | 288/288 |
| Both viewports Terminal dock and bottom 49px band | 0/0 | 0/0 | 0/0 | 0/0 |
| Both viewports Thunar dock | 0/0 | 0/9838 | 0/0 | 0/0 |
| 1024 Thunar bottom 49px band | 0/0 | 0/9838 | 0/0 | 155/155 |
| 1280 Thunar bottom 49px band | 60/60 | 0/9838 | 0/0 | 155/155 |

No global pixel-parity claim. Terminal differences are confined to the
prompt (1x x1,y83,w180,h19; 2x x3,y166,w359,h38). Small Thunar
status-text and icon-area residuals and the top panel clock remain.
C2 Thunar hover is a separate launcher tooltip/hover-state residual:
visual inspection shows the frozen Web Browser tooltip above the dock;
reference away-to-hover changes exactly 51617 pixels at each size,
candidate away-to-hover changes zero. Both C2 pointer-away frames and
docks are exact. Record the hover difference, not mask or subtract it;
not evidence of incorrect maximized geometry or strut. The tooltip
appearance/timing is a panel/tooltip diagnostic, not fixed here.

Evidence `.parity/maximized-dock/{oracle-matrix.json,matrix.json,wm-source-blobs.txt}`,
per-cell result.json and PNGs, run logs and candidate hash manifest.
The two initial 1024x768 1x frozen cold boots fell back to legacy shell
and are retained as failed attempts, not accepted samples. Repeated with
native 1280x800 startup then viewport resize before app launch; all
accepted cases use native shell at measured viewport/DPR. Reference
served read-only using the prior static require-corp harness, candidate
using production serving; RenderAtScreenResolution=true in the isolated
guest for both. The preference control is restored before further
captures. This is a documentation-only checkpoint; production source is
unchanged and the frozen default remains.
### Explicit upstream-consistent clock mode

Separate opt-in `?guest-local-time=1` selects the browser's resolved IANA
time zone, exports TZ to native and Dusk processes, and appends exactly
the selected TZif bytes to the packed root at both /etc/localtime and
/usr/share/zoneinfo/<zone>. The Dusk filesystem also gets the root-owned
0444 localtime. Pinned public-domain IANA 2026f source and generated archive
are in wasm/xfce/vibeos-session-wasm/tzdata; 598 names, 436 unique TZif
files, 623924 archive bytes. Only the opt-in loads the helper and archive.
No guest Date override, no WASM relink, no change to the default policy.
An unknown browser zone fails explicitly, rather than inventing an offset.
The zone is selected at session startup; live browser zone changes and
arbitrary per-process TZ overrides of Emscripten libc are not extended.

Focused 6/6; independent TZif parser 2392 conversions, archive regeneration
byte exact. Private protected version d32e74c296151ba5. C1/F1 New York:
BusyBox date 23:14:01/23:14:15 -0500, btop 23:14:03/23:14:18,
panel 23:14 on Nov 26. C1/F1 Kathmandu: date 09:59:52/10:00:07 +0545,
btop 09:59:55/10:00:10, panel 09:59/10:00 on Nov 27.
Dusk date matches in both zones; January and July date conversions pass,
including New York -0500/-0400. Chromium resolves Asia/Katmandu and
Firefox Asia/Kathmandu; both exact aliases. Default-off RGBA 0/0/0/0;
all four cells fetch neither zone helper nor archive, localtime absent.
Eight browser runs pass. Screenshots and PTY verified. Evidence
.parity/clock-zone/opt-in; reverted default readings in
.parity/clock-zone/reverted. No push or deployment.

## Browser counters track: focused in-flight busy-loop ABI probe (2026-11-27)

Independent branch claude/kernel-browser-counters, based on shipped
composition 5 e07946c9 (native 6049f8178584eeb7). This commit adds only
test sources and the reproducible focused probe recipe. It does not
enable kernel-counters, change /proc, or relink a production factory.

The existing vibeos-cpu.c adds a pthread's elapsed runnable interval
only at its next emscripten_futex_wait call; a tight loop can run for
seconds without updating the counter or /proc/PID/stat field 14.
A Worker busy in WASM cannot answer messages, and the actual blocking
WASM memory.atomic.wait32 instruction is not a JavaScript Atomics.wait
call that a page can instrument. The focused probe uses a shared
seqlock-protected slot with completed microseconds and in-flight start
timestamp, a pthread entry/cleanup trampoline, and futex wait boundaries.
The original C counter remains in the test for a simultaneous control.
The cross-realm monotonic epoch is performance.timeOrigin+performance.now.
This measures elapsed runnable intervals, not actual physical CPU time.

Build: tests/build-kernel-busy-probe.sh, using pinned Emscripten 7.0.1
and retained composition-3 runtime objects; only the probe links. Probe
wasm SHA256 1f5658ae3635b3bb59ab12fe9b5b5349f950f296c56f7e51579ba5090ec8a57e;
JS e21b71061c3f22370aaaf26f5971fec770917f96d01afd15e9058c4d631b1c28.
Serve the probe at /abi-probe/ in a private clone of the exact composition
5 protected dist; run tests/kernel-busy-probe.mjs in each browser/scale.
The test spawns the real guest WASM through its page-owned process kernel.
During a seven-second uninterrupted pthread loop, sample the shared slots
and real /proc/PID/stat every 200ms; then observe a seven-second blocking
wait and another two-second loop. The browser sees the in-flight interval
without any cooperation from the busy loop.

| Cell | Busy / idle samples | In-flight busy us delta | Legacy us delta | Settled idle us delta | utime ticks delta |
|---|---:|---:|---:|---:|---:|
| C1 | 35 / 35 | 6812585 | 0 | 0 | 0 |
| C2 | 35 / 35 | 6810295 | 0 | 0 | 0 |
| F1 | 35 / 35 | 6881360 | 0 | 0 | 0 |
| F2 | 35 / 35 | 6857540 | 0 | 0 | 0 |

Every busy sample had a runnable slot; every settled idle sample had
none. All four probes exited zero. RSS field 24 was 256 WASM pages (64 KiB
each); Chromium reported 27 logical CPUs, Firefox 32. No core affinity
or physical CPU measurement is inferred. Private stage protected/immutable
checks pass; default-off frozen desktop RGBA C1/C2/F1/F2 0/0/0/0.
All eight serial browser invocations pass. This is a no-product-change
control, not a gate of a completed provider.

The focused test's eight lifetime slots are deliberately not a production
allocator. Before general use, qualify non-proxy main runtime execution
(BusyBox), cancellation/exit and slot reuse, and preserve the legacy
counter when the flag is off. Full in-flight instrumentation must link
into the guest runtime factories. The exact 22 unique factories in the
shipped programs.json are: btop, busybox, fastfetch, gtk-apps, gtk-client,
gtk-shell, iceauth, mousepad, notify-send, thunar, vibeos-window-icon,
wrapper-2.0, xfce4-about, xfce4-popup-applicationsmenu,
xfce4-popup-whiskermenu, xfce4-session, xfce4-taskmanager, xfce4-terminal,
xfconf-query, xfconfd, xfdesktop-settings, xfwm4. btop is coordinated with
its owner; no infrastructure factory relink is implied. Broad relink
requires separate resource authorization.

Evidence .parity/browser-counters/{build.log,protected.log,gates.log,
probe-summary.json,chromium-1.json,chromium-2.json,firefox-1.json,
firefox-2.json,probe-*.log,default-*.log,base-manifests.sha256}.
Summary SHA256 00958f73438f7b81e7a4003b32ea261f36d913d371d45cc67368ea56f272b63e.
Original protected manifests unchanged. No push or deployment.

### Guest runnable CPU ABI v1 and procfs provider (2026-11-27)

Source-only provider following the focused 78c60f7f experiment. The future
21-factory session link recipe adds vibeos-cpu-live.o and
--wrap=pthread_create; btop requires its owner's matching link recipe.
Neither production relink has been run. Only the two test probes linked.
The first direct-main test failed because --wrap=main does not intercept
the Emscripten exported __main_argc_argv. Fixed by bracketing that export
in the opt-in receiveInstance path; proxy-main uses the pthread trampoline.
The failed evidence is retained under lifecycle/failed-wrap-main.

128 reusable seqlocked shared slots report completed and ongoing runnable
elapsed intervals; futex waits pause them, cleanup releases claims, and
slot exhaustion fails closed. This is guest runnable elapsed time, not
physical CPU time. It includes possible host descheduling and omits
unobserved browser event callbacks. Legacy counter/exports remain on the
default path. /proc/stat opt-in user and idle require complete native
coverage, system is measured kernel request service elapsed time, and
idle is virtual logical-CPU capacity minus observed busy time. No cpuN
rows or invented affinity/nice/IRQ/iowait/steal split; availability false
for unmeasured fields. PID utime/stime USER_HZ=100; field 24 is 64 KiB
WASM pages, opt-in guest_wasm_rss availability, physical_rss false.
Old factories without the ABI fail closed, including retired processes.

Four isolated real process-kernel lifecycle cells passed both direct-main
and proxy-main, cancellation, 140 thread creations/reuse, zero settled
idle delta and no live slot ghosts. Busy microseconds direct/proxy and
utime ticks direct/proxy:

| Cell | Busy us | Utime ticks |
|---|---:|---:|
| C1 | 6883400 / 6874060 | 688 / 688 |
| C2 | 6883415 / 6879859 | 688 / 688 |
| F1 | 6776659 / 6787160 | 678 / 679 |
| F2 | 6774300 / 6845320 | 678 / 684 |

Private protected stage 660f62f0ea053171, production WASM byte hashes
unchanged, default-off RGBA 0/0/0/0 against ref-aefc3ef; all eight
browser invocations passed. Focused unit suites and exact selector tests
passed. Evidence .parity/browser-counters/lifecycle/{gates-rerun.log,
probe-*.log,default-*.log,chromium-*.json,firefox-*.json,units.log,
immutable-manifest.json,native-manifest.json,stage-build-rerun.log}.
Full production factory relink and final integrated btop collector gate
remain separately held. No push or deployment.

### Measured guest load averages (2026-11-27)

Source-only opt-in provider: Linux fixed-point calc_load and decimal
formatting, measured runnable samples every five seconds, running/total
and last PID from the guest scheduler. No observed sample or incomplete
CPU coverage means no available load fields. Missed intervals and absent
coverage reset the estimator rather than inventing history. C oracle
matched 2009 input windows at all three time constants; unit tests passed.

Isolated real instrumented process-kernel probe C1/C2/F1/F2: busy load1
0.08/0.08/0.08/0.08, idle decay 0.07/0.07/0.07/0.07, settled idle
CPU delta zero in each cell. Initial assertion missed the later idle
sample; early timer jitter could also skip a five-second sample. Retained
failed-idle-window and failed-timer evidence; corrected test window and
100ms timer tolerance. Rerun private protected stage 3ebb31334fc619d3:
all eight browser invocations passed, frozen default-off RGBA 0/0/0/0,
production WASM bytes unchanged. Evidence .parity/browser-counters/loadavg.
Full production btop load availability remains held on factory relinks.

### Scoped guest memory provider (2026-11-27)

Opt-in MemTotal is the sum of configured maxima of observed live WASM
memories, deduplicated by memory, not host RAM or guaranteed growth.
MemFree/MemAvailable are that capacity less observed allocation, absent
if a maximum is missing. Cached/Buffers remain compatibility zero but
unavailable; no physical RAM availability. Browser origin-wide and JS
heap measurements have separate Vibeos fields, never added to WASM totals.
Chromium's measureUserAgentSpecificMemory API was present but produced no
sample within the 40-second observation window in three invocations;
that field remained unavailable. Firefox lacked both browser heap APIs.

Three focused tests passed. Real page kernel C1/C2/F1/F2 and worker
kernel C1/F1 passed with exact capacity arithmetic and availability.
Allocated/limit KiB page: 1048576/14680064, 1048576/14680064,
1048576/14680064, 1114112/16777216; worker C1/F1 both
1048576/14680064. Chromium JS heap used KiB: 91893,118738,99180.
Private protected stage f6422b0bab11ee22; default-off RGBA 0/0/0/0,
all ten browser invocations passed, production WASM bytes unchanged.
Initial invocation aborted before headed Firefox because it inherited
shared DISPLAY; full rerun used private Xvfb. Evidence retained under
.parity/browser-counters/memory. No factory relink, push or deployment.

### Scoped guest Wisp network provider (2026-11-27)

Opt-in virtual wisp0 counts DATA payload bytes and frames from guest
Nova and LunaSSH transport constructors, not physical NIC/IP counters.
TX is accepted by an open WebSocket, not proof of peer receipt. RX is
received DATA. Other browser sockets, tab resources, emulator traffic,
control frames and custom transports are excluded. operstate reflects
whether a measured socket is open. No address, no invented errors or
other availability. Directory absent without the opt-in installed
provider. Four measured proc/net/dev availability keys are wisp0:rx_bytes,
wisp0:rx_packets, wisp0:tx_bytes, wisp0:tx_packets. Corresponding sysfs
statistics and operstate are provided.

Two focused tests passed. C1/C2/F1/F2 page and C1/F1 worker each ran
guest dsh curl against a private local Wisp v1 relay: pong, 61 RX bytes,
92 TX bytes, one frame each, exact relay/procfs agreement; unrelated
socket increments zero. Git Nova and LunaSSH use the same collector
boundary; separate real Git and SSH transfers were not exercised.
Protected stage b82dbb7132e1e064 passed all ten browser invocations,
default-off RGBA 0/0/0/0, production WASM bytes unchanged. First
separate vendor-path attempt failed existing leak gate; switched to
optional constructor injection at original guest-only paths without
altering protection rules. Two initial browser harnesses returned
before async transfer completion; corrected to dsh builtin and
observed-counter wait. Retained failures and final evidence at
.parity/browser-counters/network. No factory relink, push or deployment.

## 2026-11-27: shared titlebar input and exterior upper resize handles

Owner follow-up to 911b3dfb (shared DesktopWindow.bindTitlebar) and
3f02c416 (browser adapter). Those two source commits are in comp6
ea4f465e, with all five titlebar source files byte-identical. The
private composition was built from tracked 3f02c416 with the retained
native asset version 6049f8178584eeb7; this is not a new protected
comp6 production build. Strict desktop TypeScript and full Astro
compilation passed for both the tracked composition and the edge
patch. No shared staged assets were changed.

The chrome audit finds one producer of vo-window-chrome: vibeBrowser
(browser.ts, chrome: true). Its replacement tab strip shares the WM
press classifier and drag implementation with the standard titlebar.
All six double_click_action values, Button2 lower, Button3 menu or
drag, vertical shade and horizontal opacity, Alt+mouse move/resize,
Alt+F7/F8/F9/F10/F11 and Alt+space were checked with trusted input.
Tab, new-tab and window-button double actions remain excluded from the
strip classifier. The existing five resize handles are unchanged.

1280x800 native-shell matrix, fresh profiles, CDP Chromium and headed
BiDi Firefox under private Xvfb, DPR 1 and 2, against ref-aefc3ef:

| Gate | C1 | C2 | F1 | F2 |
| --- | ---: | ---: | ---: | ---: |
| Tracked titlebar composition checks | 45/45 | 45/45 | 45/45 | 45/45 |
| Desktop backing RGBA differences | 0 | 0 | 0 | 0 |
| Terminal titlebar RGBA differences | 0 | 0 | 0 | 0 |
| Terminal full-frame differences | 1364 | 4826 | 1364 | 4826 |
| Terminal viewport differences | 1407 | 5216 | 1497 | 5273 |

Full-frame residuals are the existing prompt difference, not new WM
paint. Whole viewport includes dynamic panel differences; no claim
of full application/viewport pixel identity. The native Terminal
fullscreen geometry is frozen behavior, not a titlebar regression:
all four cells in both builds have initial/restored logical
(234,144,813,513), fullscreen (0,27,1273,768). Browser fullscreen
toggle and restoration also pass. No fullscreen code changed.

The frozen upper exterior hit regions have no resize handles and do
not resize. The new top, top-left and top-right handles only occupy
y=-5..0 relative to the frame: top x=12..width-12, corner widths 17
from x=-5 and x=width-12. They paint nothing and do not intersect
the existing five handle rectangles or titlebar interior. They are
pointer-inactive when maximized, hidden by existing shaded/fullscreen
rules, and reuse startResize and its size hints without change.
No additional non-resizable-window handles are created.

| Edge audit | C1 | C2 | F1 | F2 |
| --- | ---: | ---: | ---: | ---: |
| Frozen five-handle oracle checks | 19/19 | 19/19 | 19/19 | 19/19 |
| Eight-handle candidate checks | 23/23 | 23/23 | 23/23 | 23/23 |
| Desktop backing RGBA differences | 0 | 0 | 0 | 0 |
| Terminal frame + 5px exterior, handles shown vs hidden | 0 | 0 | 0 | 0 |
| Browser frame + 5px exterior, handles shown vs hidden | 0 | 0 | 0 | 0 |
| Terminal titlebar vs frozen | 0 | 0 | 0 | 0 |
| Original five handle rectangles (both apps) | 5/5 each | 5/5 each | 5/5 each | 5/5 each |
| Interior hit targets (55 per app) | 110/110 | 110/110 | 110/110 | 110/110 |
| Settled original Terminal resize and reverse deltas | 5/5 | 5/5 | 5/5 | 5/5 |

For a 24px outward pointer movement, Browser upper deltas (x,y,w,h)
are (0,-24,0,24), (-24,-24,24,24), (0,-24,24,24) at every scale.
Terminal top is (0,-24,0,24) in C1, (0,-24,0,19) otherwise;
top-left (-24,-24,20,19) and top-right (0,-24,20,19) in all cells.
Native cell negotiation can change the apparent opposite edge by a
few pixels. The original five Browser resize deltas and reverse
drags match frozen in all cells. The rapid multi-motion Terminal
oracle and candidate match C1/C2/F1, but F2 left and bottom-right
differ by one 10px width increment in opposite directions; preserve
this diagnostic rather than masking it. A separate fresh Terminal
per handle, one pointer motion with 400ms held settle and 500ms
post-release settle, proves all 20 old resize/restoration deltas
identical to frozen (6/6 checks per cell including desktop). The
original first C1/C2 oracle attempts incorrectly required exact
opposite edge anchoring in a hinted native client; retained and
repeated with measured frozen increments. No drag path changed.

Evidence under .parity/titlebar-xfwm:
- v2/comparison.json (titlebar/fullscreen matrix), SHA256
  761aa9a250829d92f6c8608c60ffb70599b4eb987484a7b140d133bdc1c66e26
- v3/comparison.json (edge matrix), SHA256
  ec51ab0dc2d29206f9523da7d23cc0cd457b4b70edf183bad726eb39cbc82a47
- control/comparison.json (settled input control), SHA256
  250532ee6bbf366602f38ba32e6634af200ec95b233854ca30ecd178eaa81de2
Per-cell result.json, logs, unmasked PNGs, harness and source/build
hashes retained. Local commit only, no push/deploy.

### Composition 6 memory ceiling fast-follow (2026-11-27)

Base deployed 2fbb1ecb, native 1daffa4f5eee570d. The live counter
report already contains MemTotal 18874368 KiB, MemAvailable/MemFree
17498112 KiB, and allocated 1376256 KiB. The wrong btop display
(1.31 GiB total, 1.31 GiB used, zero free/available) came from upstream
btop_collect.cpp get_totalMem (1935-1946) reading the first colon line
as the total, and collect (1983-2003) breaking at SwapFree before
reading the later available/free fields. The provider now emits
MemTotal, MemFree, MemAvailable, Buffers, Cached, SwapTotal, SwapFree
in that order before separate Vibeos diagnostics when a ceiling exists.

Preferred total remains the sum of deduplicated observed live WASM
configured maxima, with the corresponding allocated bytes subtracted.
This is virtual capacity, not physical RAM or memory pressure. If that
ceiling is unavailable, use reported JS heap limit and JS heap usage
within the same scope, then the browser's coarse deviceMemory estimate
against measured origin usage when available (otherwise observed WASM
allocation only). No overlapping origin/JS/WASM addition, no synthetic
ceiling. Clamp available nonnegative. Without a ceiling omit MemTotal,
MemFree and MemAvailable, and report them unavailable; cache remains
unavailable. Fallback and absent-ceiling paths covered by focused units,
not by forcing unavailable maxima in the actual browsers.

Private protected stage 5fcd40e574f790b3; raw runtime input changes
exactly kernel-proc.mjs, kernel-browser-memory.mjs, vibeos-session.mjs.
All production WASM factories match comp6. Seven focused provider and
network tests, eight btop frame tests, all pass. New maintained memory
box checker rejects the retained comp6 bad display and accepts all eight
fresh bracketed frames, rather than accepting merely numeric text.
Four actual dock-to-btop tests at 1280x800 C1/C2/F1/F2 show Total 18.0
GiB, Used 1.31 GiB, Available/Free 16.6 GiB (btop truncation), Cached
N/A. Exact underlying allocation 1.3125 GiB, available 16.6875 GiB;
7.29% of the configured ceiling. All four lifecycle tests exit zero.

Network requires no fix: each cell made 24 real guest dsh curl requests
via the private Wisp relay, exactly 1464 RX / 2208 TX DATA bytes and
24/24 frames matching the independent relay counters. btop observed
RX/TX rates 180/272, 181/273, 90/136, 59/89 B/s respectively and
returned to zero after transfer. No network source change.

Default-off frozen desktop RGBA C1/C2/F1/F2 = 0/0/0/0, all eight
browser invocations passed. Evidence at .parity/browser-counters/ceiling-fix
including reports, screenshot captures, private gate and logs. No
factory relink, default-on, push or deployment.

### Named difference: measured guest counters by default (2026-11-27)

Vida approved enabling measured guest counters on plain URLs. The exact
`kernel-counters=0` opt-out restores the frozen compatibility provider;
`kernel-counters=1` remains accepted. No clock policy change.

Named difference from ref-aefc3ef: the system-accounting values consumed by
top, free and uptime (where available) are now measured guest values rather
than frozen compatibility values. This deliberately changes /proc/stat,
 /proc/meminfo, /proc/loadavg and guest Wisp /proc/net/dev and /sys/class/net
availability. CPU ticks describe measured guest execution, not physical
host core activity; memory totals describe the guest WASM capacity ceiling,
not host physical memory pressure. No synthetic per-core rows are added.

Protected stage 0238ebb5aa8916de, based on live 5312c3d1: all production WASM
factories byte-identical. Focused units 27/27. Four-cell order C1/C2/F1/F2:
desktop raw RGBA vs frozen, default-on 0/0/0/0 and opt-out 0/0/0/0.
The actual difference is accounting, not desktop painting.

With a real native busy loop, observed aggregate user ticks on/off/frozen
were 808/87/119, 824/103/138, 841/104/110, 868/127/133; these are elapsed
snapshots, not identical-duration benchmarks. Measured system ticks were
11/12/28/36. Default-on has zero invented cpuN rows; frozen has 27/27/32/32.
MemTotal on was 18874368 KiB in every cell, versus 33554432/33554432/
18874368/18874368 KiB off/frozen. MemAvailable on was 17793024 KiB.
Load averages on were 0.15/0.03/0.01, 0.08/0.02/0.01, 0.08/0.02/0.01,
0.15/0.03/0.01; off/frozen loadavg was absent.

Correction to the requested BusyBox command comparison: shipped BusyBox
has CONFIG_TOP, CONFIG_FREE and CONFIG_UPTIME disabled. Direct applet probes
returned applet-not-found; actual plain Dusk shell top/free/uptime exit 127
in all four cells in all three states. No nonexistent command output is
claimed. Separate native-coreutils=1 controls (Chromium and Firefox 1x)
show procps-ng top load averages 0.23/0.05/0.02 and 0.08/0.02/0.01 on,
versus ?, ?, ? off. The grouped CPU/memory summary remains unavailable.
Free still fails closed on unavailable cache/reclaimable accounting; uptime
still fails closed on unavailable login accounting, on and off. Their
existing opt-in policy is unchanged.

Network honesty: plain URL btop lifecycle, memory and actual Wisp traffic
4/4. Each cell started with zero measured bytes/frames and available
instrumentation; 24 actual guest curl requests produced exactly 1464 RX
bytes, 2208 TX bytes and 24/24 DATA frames, matching independent relay and
procfs counters. Display RX/TX rates during traffic were 181/273, 182/274,
88/133, 60/91 B/s; all settled at 0/0 B/s without losing cumulative counts.
The provider remains unavailable before the transport is instrumented.
No additional network implementation change was needed.

Evidence: .parity/browser-counters/default-on/summary.json, gates.log,
matrix-rerun.log, commands-*/report.json and desktop/screen PNGs,
procps-gates.log and procps-*/report.json. Initial direct BusyBox fixture
failures retained; corrected command captures passed. Independent PNG
decoder counted the exact raw desktop RGBA differences. Full screen
captures retained separately; desktop counts do not claim full-screen
clock or other dynamic UI identity. No push/deploy.

Composition 9 release verification (2026-11-27): accepted named default-on
rendering footprint, Notifyd Appearance / unselected General tab corner.
Chromium DPR1 only: exactly two desktop RGBA pixels (270,162 and 270,163)
change by one channel level (AA); no introduced frozen differences, frozen
client/frame counts unchanged (52555/52607), allocations and geometry exact.
The other 15 tab captures are paired-exact. Two independent default-on runs
reproduced the footprint; a fresh protected comp8 control and explicit
`kernel-counters=0` comp9 control were both paired-exact on all four C1 tabs.
Lil xan explicitly accepted this named difference in
mcp-20261127T215048-ce796c. No broader visual tolerance or code change.
