# Native panel acceptance

2026-11-25. Upstream xfce4-panel e801d6e2, including vibeOS's wasm
build patches. Compare against the actual wasm panel, not the old HTML
panel. native-panel=1 is opt-in, default off. No deployment or default
change before the acceptance matrix is complete.

Every case below needs paired RGBA screenshots and identical input
behavior in Chromium 1x, Chromium 2x, Firefox 1x and Firefox 2x. Keep
theme, font, locale, timezone, screen geometry, workspace, xfconf and
window state identical. Freeze dynamic data for captures (including
clock and task titles), but test live updates separately. Compare the
same physical pixel regions, including menu shadows and borders; record
the differing pixel count and bounding box. No tolerance qualifies as
identical. Record any widget/theme differences in the shared vgtk API
requests file with the corresponding captures.

All cases are pending; model tests do not count as pixel results.

| Surface | Upstream source / resource | Required states |
| --- | --- | --- |
| Panel | panel-window.c, panel-itembar.c, panel-base-window.c | Both default panels, all orientations, multirow, locked/unlocked, drag/snap/struts, each autohide state, opacity, theme/color/image backgrounds |
| Panel menu | panel-window.c, panel-plugin.c | Right-click on empty panel and each plugin, locked/unlocked sensitivity, nested menus |
| Panel Preferences | panel-preferences-dialog.c, panel-preferences-dialog.glade | Display, Appearance, Items, panel add/remove/selection, item add/remove/reorder, chooser/confirmation |
| Add New Items | panel-item-dialog.c | Search/filter, selection, add, close |
| Applications Menu | applicationsmenu-dialog.glade, applicationsmenu.c | Menu, submenu, launch, custom menu chooser, icon and properties |
| Tasklist | tasklist-dialog.glade, tasklist-widget.c | Active/inactive/urgent/minimized, grouping, overflow, window and group menus, click/middle-click/scroll, properties |
| Separator | separator-dialog.glade, separator.c | Each style, expand/nonexpand, properties |
| Pager | pager-dialog.glade, pager.c | Active/inactive workspace, miniature windows, workspace switch, drag, properties |
| Status Tray | sn-dialog.glade, sn-*.c | Icons, attention, tooltip, status icon context menu, both settings sections and item list |
| Clock | clock-dialog.glade, clock*.c | Digital/LCD/binary/fuzzy/analog, orientation, calendar popup, tooltip, time settings, format/font/zone properties |
| Actions | actions-dialog.glade, actions.c | Each available action, button/menu modes, confirmation, properties |
| Show Desktop | showdesktop-dialog.glade, showdesktop.c | Toggled/untoggled, hover, drag, tooltip, properties |
| Launcher | launcher-dialog.glade, launcher.c | Single/multiple entries, arrow positions, menu, drag/drop, add/edit/remove, properties tabs |
| Directory Menu | directorymenu-dialog.glade, directorymenu.c | Nested directories, hidden files, filtering, file/terminal actions, chooser and properties |

Each plugin also requires its standard right-click menu, About (where
upstream exposes it), removal confirmation and keyboard navigation.
Optional external plugins are not part of the ten-plugin port; keep
wasm selectable when they are configured. Do not silently drop them.
Compare unlocked dragging against the fixed wasm behavior once
native-port-plan's regression fix is available.

After component parity, run the shell (18/18), session (12/12) and GTK
WM smoke suites with native-panel=1 in both Chromium and Firefox.
All builds and browser runs require lil xan approval and the appropriate
coordinator slot. No shared boot edits from this branch.

## Real-session reference attempts, 2026-11-25

The four earlier runs on the d8f6bd5 staging reference found no panel
canvas. The Chromium 1x retry on frozen production ref-aefc3ef failed
native shell takeover: xfce4-panel PID 10 alive, but only a 1x1 desktop
toplevel and canvas were listed. See private
.parity/panel-reference/results/chromium-1x-failure.json and .png.
No successful paired pixel capture, so no differing-pixel count can
be reported. This is a failed gate, not a zero mismatch result.

The headed 1280x800 reference retry succeeded in Chromium and Firefox
at DPR 1 and 2 (four configurations, eight panel crops). Both panels
were visible at x=0 y=0 1280x27 and x=487 y=751 306x49 in CSS pixels.
Backing dimensions doubled at DPR 2. The immutable aefc3ef manifest,
browser versions, surface geometry and captures are in private
.parity/panel-reference/results/summary.json and adjacent PNG/JSON files.
Earlier failed reference runs are superseded by these captures.

Candidate 7689ab2 + vgtk merge 18cd5f9 built and passed 46 model tests.
All four headed native-panel=1 runs stopped before context-menu input:
Chromium explicitly threw "StatusNotifier host has not been implemented";
Firefox fell back to the legacy shell (no matching exception captured).
Private .parity/panel-context/results contains failure diagnostics. There
are zero successful pairs, not zero pixel differences. Panel-side watcher
is implemented; the vgtk StatusNotifier bus adapter remains required.

## WASM default and uninstall smoke (private branch)

Defaults 0051186 and patches ad2a7a0 were built with the actual cached
upstream Whisker 2.10.1 and Docklike 0.5.1 objects. Both changed objects
compiled; saved session links rebuilt gtk-shell and wrapper-2.0 with
only the corresponding changed object. The private site used appfinder
0b44fef (uninstall command) and 60a29ba (Garcon Web Apps category).

Headed Chromium and Firefox, DPR 1: the new WASM panel booted, a real
local test web app installed via App Manager and both its guest desktop
file and PNG existed. In Whisker, built-in Web Browser offered Hide
Application but no Uninstall Application; the installed web app offered
Uninstall Application. Cancel preserved both files and catalog identity.
Confirm removed both files and catalog identity, and reopening Whisker
removed the Web Apps category. Firefox showed the installed app without
restart. Chromium initially failed to show it and required a panel
restart, which also exposed overlapping legacy and native panels.
These are not parity passes. Docklike click smoke and bundled demo
eligibility are unverified; user WASM uninstall resolver was not yet
present in appfinder's 9f3d524. Evidence is private
.parity/uninstall-smoke/results and chromium.log/firefox.log.

## Native startup retest (2026-11-26)

Private candidate 9f38807 combines panel, vgtk StatusNotifier 8c1d957,
CLI transport a0208ea, bus integration 006264d, and the unmodified real
session actions adapter fb57e8c / 8d827b2. Native session port disabled.
The first staging retry lacked the CLI host; the second lacked session
actions. With both real dependencies staged, all four headed cases
entered native state, identified xfce4-panel runtime as js, and passed
CLI restart. TypeScript and 51 panel tests passed.

Compared panel screenshots against the existing frozen aefc3ef crops:

| Browser / scale | Top different RGBA pixels | Bottom actual / expected |
| --- | --- | --- |
| Chromium 1x | 34552 / 34560 | 402x49 / 306x49 |
| Chromium 2x | 138203 / 138240 | 804x98 / 612x98 |
| Firefox 1x | 34552 / 34560 | 410x49 / 306x49 |
| Firefox 2x | 138190 / 138240 | 820x98 / 612x98 |

These are screenshot differences, not a parity pass. Top uses light
instead of dark GTK styling; bottom has incorrect requisition and icons.
All four context-menu runs failed to consume outside pointer/mouse/click
on desktop, HTML and GTK targets. The iframe target was not available.
Evidence: private .parity/panel-context/results and rgba/summary.json.

WASM restart fix 3c4810e on port-panel-defaults: Chromium baseline
51/150 overlap samples and lost xfdesktop; post 0/147, same desktop PID,
new panel PID and both correct geometry. Firefox post 0/143. The warm-menu
installation smoke passed before and after e79ae63, so the monitor patch
is not yet causally verified against the intermittent cold-install bug.

## Scoped theme, guest environment and settled requisitions (2026-11-26)

Owner code through e8f4805d is byte-identical in src/xfce/panel to the
verified private candidate claude/port-panel-candidate-current at 0141a9b4
(before this evidence-only documentation). The candidate starts from
9388e75, includes vgtk scoped theme and widget fixes through 58cdc75,
kernel c41f9a9, dock focus fix 43b3b24 (cherry-pick 9b1590d5), and real
session action adapters fb57e8c and 8d827b2. Native session remains off.
The strict TypeScript and panel unit suite passed 53/53 in that tree.

The test-only self-environment oracle used an instrumented private copy
of aefc3ef (WASM panel process preRun) and 8495079d (panel worker context).
Eight compared variables match exactly: GTK_PATH, LANG, XDG_CACHE_HOME,
XDG_CONFIG_DIRS, XDG_CONFIG_HOME, XDG_CURRENT_DESKTOP, XDG_DATA_DIRS and
XDG_DATA_HOME. The guest's GTK_MODULES=xfsettingsd-gtk-settings-sync is
specific to its GTK C implementation; the native panel consumes scoped
settings. The reference itself was not modified. No guest /proc access
or permission bypass was used. Diagnostic hooks were removed from the
candidate and the instrumented reference copy was deleted. Evidence:
.parity/panel-current/env-compare.json and .parity/panel-env-reference.

The final capture paired native and frozen sessions in headed private
Xvfb, same minute, pointer at (640,400). All PNG dimensions were asserted:
1280x800 at 1x, 2560x1600 at 2x. No masking, shifts or pixel substitutions.
Both panel rectangles match in 4/4 cells (top 0,0,1280,27; bottom
487,751,306,49, logical pixels). Counts are unmasked exact RGBA, candidate
claude/port-panel-candidate-current 0141a9b4 vs immutable aefc3ef:

| Case | Top different / total | Bottom different / total | Clock region different / total |
| --- | ---: | ---: | ---: |
| Chromium 1x | 1532 / 34560 | 2789 / 14994 | 0 / 2376 |
| Chromium 2x | 4659 / 138240 | 8738 / 59976 | 0 / 9504 |
| Firefox 1x | 1605 / 34560 | 5921 / 14994 | 0 / 2376 |
| Firefox 2x | 3914 / 138240 | 15324 / 59976 | 0 / 9504 |

Clock glyph rows match y3..10 and y14..21 at 1x, doubled physical rows
at 2x. The whole clock region is exact in 4/4 cells. The fix uses guest
local timezone, GTK font descriptions, constrained homogeneous rows and
realized-content resize notifications; no guessed clock coordinates.
The separator requisition is independent of its canvas backing size.
An earlier canvas regression (5e2ea7b3, 482px dock) was corrected by
17c50437. Evidence for final counts: .parity/panel-requisition/rgba.json,
paired PNGs, capture JSONs and region diagnostic images.

Full pixel parity is not achieved. Remaining diagnosed dependencies:

- Shared GtkImage: the selected guest icon assets are scaled by the
  browser instead of GDK's fixed-point pixops; source size, target size
  and browser-specific discrepancies are recorded in the capture JSONs.
  Both dock side borders are exact, each line separator has only four
  endpoint pixels differing by one color-channel step, and nearly all
  remaining dock differences are in the six icon cells. Integrate the
  shared GDK scaling/compositing implementation rather than substituting
  panel-specific bitmaps. Relayed to port-vgtk through lil xan.
- Shared GtkLabel/GtkBox integer alignment: in Chromium 1x the Applications
  and actions title glyphs differ by one vertical pixel; diagnostic
  comparison with the candidate displaced by one pixel gives zero
  differences in those glyph regions. Real scoring remains unshifted.
  Relayed to port-vgtk through lil xan.
- Workspace naming: the frozen Broadway backend installs the dummy workspace
  manager, whose workspace 0 is named Workspace 0. The panel now projects
  that default single-workspace name, retaining real WM IDs and custom
  and multiple-workspace names. Browser verification pending.
- Cairo endpoint coverage/rounding: source-derived separator rectangles
  match except four pixels per line, a one-step RGB difference on
  antialiased caps; this needs the shared Cairo raster path.

No activation of native-panel by default and no push.

## Merged shared menu image fix (2026-11-26)

The owner tree merged the green integration tip a8e483fe at 128a0f19
and vGTK 171a7b2d at 5ad7eacb (merge parents d1264682 and 171a7b2d).
No panel-specific image workaround. The earlier 128a0f19 browser
attempt failed during GtkImageMenuItem construction due to undefined
icon-name; 171a7b2d restores actual menu opening in all four cells.
Strict TypeScript, Astro build and 54/54 panel tests passed.

Paired captures at the same minute, neutral pointer (640,400), private
headed Xvfb, asserted 1280x800 logical viewport at each DPR. Both panel
rectangles exact in all four cells. Unmasked RGBA against aefc3ef:

| Case | Top different / total | Bottom different / total | Clock different / total | Applications button different / total | Pager different / total |
| --- | ---: | ---: | ---: | ---: | ---: |
| C1 | 1631 / 34560 | 4669 / 14994 | 0 / 2376 | 595 / 2754 | 555 / 2349 |
| C2 | 4006 / 138240 | 16428 / 59976 | 0 / 9504 | 1395 / 11016 | 1421 / 9396 |
| F1 | 1519 / 34560 | 4669 / 14994 | 0 / 2376 | 433 / 2754 | 603 / 2349 |
| F2 | 4039 / 138240 | 16428 / 59976 | 0 / 9504 | 1395 / 11016 | 1454 / 9396 |

Pager renders Workspace 0 (owner d1264682); RGBA still differs.
The Applications Menu opens after real input in every cell. Its native
content rectangle is (6,26,168,185), frozen canvas (-6,21,185,274).
The unmasked viewport-aligned bounding rectangle clipped to the
viewport is (0,21,179,274) logical; this includes background pixels
because popup geometry differs. C1 23496/49046, C2 91942/196184,
F1 23507/49046, F2 90664/196184 differing pixels. No isolated menu
surface parity claim. Candidate omits terminal, file manager, web
browser and Internet entries and includes Development.

Relative to the prior cached-icon matrix 5514ada4, the three missing
launcher desktop entries account for all bottom excess over eight
separator endpoint pixels. The upstream environment change e73c08d6
removed the desktop data directory override. The frozen panel's
process-scoped self-environment oracle measured the mirrored XDG
search path; the new integration needs to restore that environment
for the panel process without overriding other apps. Relayed to
native-port-plan-2; no panel workaround. Shared GtkLabel/button
alignment and pager checked-state compositing remain vGTK/renderer
dependencies. The C2/F1/F2 Applications and actions text crops reach
zero differences in a diagnostic one-physical-pixel vertical shift;
all parity scores above remain unshifted. Menu geometry/arrow/focus
rendering belongs to vGTK after the catalog is restored. Separator
endpoint rounding remains vgtk-render.

Evidence: .parity/panel-menu-fix/rgba.json, region-comparison.json,
menu-rgba.json, capture JSONs and paired PNGs. No push or default enable.

## Release 57e1711e composition and tasklist handle

The release candidate has no native panel descriptor. Independent clone,
archive source and copied native assets (166 manifest hashes checked);
no symlinks into other trees. True private merge 2aa88465 of 57e1711e
and 8fec6ef2 retained integration side in all 14 shared vGTK conflicts.
Outside src/xfce/panel the resulting tree equals 57e1711e exactly.
The exact release archive WASM baseline has zero differing top/bottom
pixels in C1/C2/F1/F2. Open-popup viewport union differences 170/709/146/627
are separate baseline compositor differences.

The scoped XDG fix restores all six bottom dock icons (24/24 exact)
and all ten visible Applications Menu entries in order. Pager name
Workspace 0 and clock correct. The pre-handle composition top
1631/4006/1519/4039, bottom 8/8/8/8. The missing tasklist handle is
owner work: tasklist.c tasklist_plugin_init requests 8x8 and binds
show-handle, tasklist_plugin_handle_draw strokes three 4px lines at
alpha .5 and CAIRO_ANTIALIAS_NONE. Owner 00dd6638 implements the
allocation and device-pixel stroke coverage. 55/55 tests. True private
merge 50a186b5 verified all four cells, exact geometry, no mask or shift.

| Region (different pixels) | C1 | C2 | F1 | F2 |
| --- | ---: | ---: | ---: | ---: |
| Top total | 1619 | 3958 | 1507 | 3991 |
| Applications icon | 165 | 345 | 0 | 345 |
| Applications label | 430 | 1050 | 433 | 1050 |
| Tasklist/expand | 0 | 0 | 0 | 0 |
| Pager | 555 | 1421 | 603 | 1454 |
| Actions | 469 | 1142 | 471 | 1142 |
| Clock | 0 | 0 | 0 | 0 |
| Bottom total | 8 | 8 | 8 | 8 |
| Open menu viewport union | 3523 | 15946 | 2963 | 14753 |

Top denominators 34560/138240/34560/138240, bottom
14994/59976/14994/59976, menu 49046/196184/49046/196184.
Menu content rect (0,26,173,261) vs frozen outer canvas
(-6,21,185,274); union clipped to viewport. The menu has three
separators instead of four: GuestGarcon.load consumes later explicit
Filename elements at Merge type=all (xfce-applications.menu explicitly
places About and Logout after that Merge and a Separator). Shared
port-vgtk-4 owns Garcon, popup geometry/focus and button image
allocation. Existing arrows visible. vgtk-render owns label baseline,
pager checked-state compositing and eight separator AA endpoint pixels.
Diagnostic translation of C2 top icon by one physical pixel reaches
exactness, as do C2/F1/F2 Applications and actions glyph crops in the
opposite direction; these are not shifted parity scores. No panel
workaround for shared dependencies. No remaining identified panel-owned
pixels in this matrix. Non-default configurations and full behavior
gates remain unverified.

Evidence .parity/panel-57e/{baseline,composed,handle}, merge-resolutions.txt,
handle-provenance.txt; scratch removed. No push or default activation.
