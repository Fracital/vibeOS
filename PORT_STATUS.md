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
