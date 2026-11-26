# Appfinder / xfrun4 parity gate

Upstream: xfce4-appfinder 4.21.1, commit
1ce6be94d8bc0abdd8fd565a55133a1be90496b8.
Both entry points use the same worker and view. xfrun4, --collapsed and -c
choose collapsed mode; the normal appfinder entry chooses expanded mode.
The registry descriptor is opt-in (native-appfinder=1). Do not register
this port as a release-ready replacement until the gates below pass.

## Required real-session capture

Use the same session rootfs, theme, font, locale, workarea, application
menu data, xfconf settings and initial history for the wasm and JS runs.
Use independent private profiles, browser ports and worktree .parity.
Ask lil xan before each build and browser run; use the coordinator slots.
Record both exact RGBA screenshots and the input/observable state trace.

Repeat each pair in Chromium and Firefox at device scale 1 and 2.
Capture identical client bounds and actual WM frames (record their
geometry independently). Compare decoded RGBA pixel arrays, not PNG
file hashes. Record dimensions, exact mismatch count and diff image.
Zero differing pixels is the acceptance bar; no tolerance or resizing.

- Alt+F3 expanded: initial, filtered, no match, category pane shown/hidden,
  favorites, command history, list/icon views and each icon size.
- Alt+F2 xfrun4: empty, typed command, history completion, selected
  completion, error icon/tooltip, custom action, expand/collapse.
- Application menu: title, desktop actions, add/remove favorite, launch,
  edit, revert/hide enabled state, revert/hide confirmations and errors.
- Preferences: General and Custom Actions tabs, combo popups, action
  add/edit/delete, history clear confirmation, help.
- Keyboard and pointer traces: Tab, Enter, Escape, Up/Down, Ctrl+n/p/l,
  Ctrl+1/2/plus/minus/0, Ctrl+completion activation, focus-out, single and
  double click, scroll, drag URI, resize, category restore, favorites and
  frecency persistence, launch failure, reopen, toggle and service flags.

Trace widget/theme mismatches to port-vgtk in vgtk-api-requests.md.
Run the shell smoke (18/18), session smoke (12/12) and GTK WM smoke
with the opt-in switch in each browser; preserve the wasm default.

## Current evidence (2026-11-25)

Strict TypeScript and 12 isolated Node tests pass, including xfrun4
argument routing and the injected registry/DBus host lifecycle.
The initial Chromium runs timed out; one logged a zygote fork error.
Using the known working Chromium flags, explicit CDP navigation on an
auto-assigned private port and a 60 s timeout resolved the fixture.
All four isolated behavior runs now pass 13/13:

| Browser | 1x | 2x |
| --- | --- | --- |
| Chromium | 13/13 | 13/13 |
| Firefox | 13/13 | 13/13 |

Logs: private .parity/appfinder-browser/chromium-scales.log,
firefox-diagnostic.log and firefox-2x.log. This is 52 isolated checks,
not the real-session smoke suites or pixel gate. No real-session
screenshots have been captured. The fixture uses injected data.

The exact RGBA comparator (2/2 synthetic tests) is ready:

    node src/xfce/appfinder/tests/compare-pixels.mjs wasm.png native.png diff.ppm

It returns nonzero for any difference or dimensions mismatch, prints
JSON with exact mismatch count and bounds, and writes a lossless
red/magenta mismatch map. It accepts noninterlaced 8-bit RGB/RGBA PNG
screenshots, with no implicit normalization. Keep capture bounds and
browser/scale metadata alongside each pair.

For a coordinated isolated smoke retry, use APPFINDER_CDP=1 for
Chromium, APPFINDER_SCENE=smoke, and the browser/scale selectors as
needed. Compile first using the existing isolated TypeScript command.
No real session boot hooks are present at vgtk b9bda43.

Outstanding: live garcon/icons/launcher/xfconf/FS/bus/WM adapters and
theme engine, actual expanded/collapsed WM geometry, transient dialogs,
full GTK entry completion, cell markup and icon rendering, drag/drop,
tooltip, mnemonic, service lifetime and multiple-window parity,
CLI flags and full behavior traces. The view is a first translation
against the current functional vgtk subset, not an identical render.

## Real reference capture (2026-11-25, resumed)

The real Firefox 1x session booted on the production immutable runtime
`/native/v/9c58fd301bec9415/` (appfinder upstream 1ce6be94, gtk-apps.wasm
SHA256 4a54fc6f13971bacebb3417de7c0764034bee5b9298610622390f4c14177f98e).
Alt+F3 timed out without an appfinder window. The actual xfconf
commands tree contains the correct bindings; the desktop command
dispatcher must route them. The direct guest launcher then opened the
actual wasm programs, not a fixture. Both captures have matching real
Broadway backing dimensions, an active WM frame and a guest PID.

| Browser/scale | Launch | Expanded client | Collapsed client |
| --- | --- | --- | --- |
| Firefox 1x | Guest spawn | 580x422 | 580x100 |
| Firefox 2x | Pending | - | - |
| Chromium 1x | Pending | - | - |
| Chromium 2x | Pending | - | - |

Theme Adwaita, font Sans 10, viewport 1280x800. Raw viewport, unscaled
client/frame pixel crops, per-window JSON and fingerprints are in
private `.parity/appfinder-session/`. No native counterpart has been
captured. The production build began relinking during the next runs
and its session.json was absent; all three attempts failed preflight
before opening a browser. Resume with a stable content-addressed build;
repeat the old pair if the production fingerprint changes.

Run `tests/session-capture.mjs` with coordinator approval and slot
browser. APPFINDER_MODE=wasm/native selects the real switch;
APPFINDER_LAUNCH=shortcut (default) or guest records the route used.
Set APPFINDER_BROWSER and APPFINDER_SCALE. The native mode rejects a
Broadway canvas or a wasm appfinder process; never compare a second
wasm window as a candidate. The script checks fingerprints at capture
time to reject changes in the served build. No exact RGBA result yet.


## First complete real-session comparison matrix (2026-11-25)

The frozen reference is ref-aefc3ef. The private diagnostic site serves
its actual guest binaries/root filesystem, overlays the real native
boot/worker/D-Bus hooks and builds the normal Astro application. Its
immutable runtime is `ddc4dad70dc24fa7`, gtk-apps.wasm SHA256
`b8680adad031f15a01b82667fa3ee4c983ff65664aec72642901fcd4feabcf84`.
Both modes use the same site and fingerprint, with only the real
native-appfinder query switch changed. No mocked bridge or replay.
The diagnostic overlay is not a protected release artifact.

Real Alt+F3 and Alt+F2 keyboard events opened all eight wasm/native
pairs. All native captures have the actual native port root and no
appfinder wasm process. All wasm captures have a real guest PID and
Broadway canvas at the requested physical DPR. Screenshots were
taken after the boot overlay was removed, the active window was
unoccluded, and its bounds settled. Client/frame crops preserve
physical pixels; no alignment, resizing or tolerance.

| Browser | DPR | Window | Wasm client px | Native client px | Client diff | Frame diff | Exact |
| --- | --- | --- | --- | --- | ---: | ---: | --- |
| Chromium | 1 | expanded | 580x422 | 580x412 | 230189 | 230580 | FAIL |
| Chromium | 1 | collapsed | 580x100 | 580x90 | 43233 | 43669 | FAIL |
| Chromium | 2 | expanded | 1160x844 | 1160x824 | 921174 | 922620 | FAIL |
| Chromium | 2 | collapsed | 1160x232 | 1160x180 | 210010 | 211606 | FAIL |
| Firefox | 1 | expanded | 580x422 | 580x412 | 228946 | 229322 | FAIL |
| Firefox | 1 | collapsed | 580x100 | 580x90 | 42066 | 42481 | FAIL |
| Firefox | 2 | expanded | 1160x844 | 1160x824 | 916143 | 917589 | FAIL |
| Firefox | 2 | collapsed | 1160x232 | 1160x180 | 205312 | 206913 | FAIL |

Exact result: 0/8 client pairs and 0/8 frame pairs. All sixteen
comparisons returned a nonzero mismatch status. Raw PNGs, exact PPM
difference maps and JSON, per-window provenance and capture logs are
under private `.parity/appfinder-paired-ddc4dad7/`. The earlier
occluded native screenshot is invalid and is not used here.

The native window opens and closes with Escape in both browsers at
both scales. Chromium wasm closes with Escape; Firefox wasm did not
within three seconds and was closed through its real WM close button.
This is recorded as a behavior mismatch, not silently waived.

Observed shared blockers: client area 10 CSS pixels too short,
collapsed natural height not matching GTK (wasm 100 at 1x, 116 at
2x; native 90), missing live GTK theme/font and symbolic icons on
this build, expanded GtkBox overflow hiding the footer, dropped
Pango markup in GtkTreeView rows. These were sent to port-vgtk.
Source after this capture corrects initial selection, 32px find
preview vs 48px selected preview, GTK icon lookup fallback order and
launch-attempt frecency. These changes are not included in the above
numbers. The theme hook and additional widget work are next; do not
mark visual parity complete or enable the port by default.

The optional APPFINDER_DETAILS=1 path exercises the actual context
menu and transient preferences via trusted pointer input. Its menu,
tab and close checks still need real-session validation.

### Live GTK theme and real menu/preferences (2026-11-25)

Same-site Chromium DPR1 pairs on immutable diagnostic runtime
`b1e3aa5bcfce4a6c`, same guest gtk-apps.wasm as above. The real
keyboard and pointer path opened expanded, collapsed, context menu,
and the General and Custom Actions preference tabs. Both runs closed
the transient and main windows. No mocked application or bridge.

| Surface | Wasm client px | Native client px | Client diff | Frame diff |
| --- | --- | --- | ---: | ---: |
| Expanded | 580x422 | 580x412 | 205502 | 205893 |
| Collapsed | 580x100 | 580x90 | 22431 | 22867 |
| Context menu | 151x172 | 137x132 | 25697 | n/a |
| Preferences General | 419x686 | 385x415 | 182893 | 193900 |
| Preferences Actions | 419x686 | 385x415 | 191198 | 202205 |

0/5 client surfaces and 0/4 framed windows exact. Raw captures,
difference maps and provenance are in private
`.parity/appfinder-paired-b1e3aa5b/`. Live theme reduces the main
window mismatch but the geometry, icon fallback, tree sizing/markup,
popup scope and notebook minimum problems remain. The native menu
background was transparent, and the preference window clipped its
contents. These are failures, not normalized away. The later source
translation of the GtkBuilder preferences layout is not included in
these figures.

### GtkBuilder preferences packing revision

The actual Chromium DPR1 menu and preference interactions passed on
diagnostic runtime `f747392a49d7330b`, including closing both windows.
Pixel results remain 0/5 client surfaces, 0/4 frames exact. General tab
diff: 180043 client / 191050 frame; Actions tab: 194352 client /
205359 frame. Main windows and context menu counts are unchanged from
the preceding matrix. The same native 385x415 client still clips
the preferences UI; no forced size override was used. Raw evidence:
`.parity/appfinder-paired-f747392a/`.


### Popup scope, icon fallback and expanded box fixes (c299e77)

Real Chromium DPR1 same-site captures on runtime `7a67ab02391d5d69`.
0/5 client and 0/4 framed surfaces identical, despite 5/5 successful
real keyboard/pointer interactions.

| Surface | Client diff | Frame diff |
| --- | ---: | ---: |
| Expanded | 202562 | 202953 |
| Collapsed | 22325 | 22761 |
| Context menu | 9920 | n/a |
| Preferences General | 180043 | 191050 |
| Preferences Actions | 186329 | 197336 |

Evidence: `.parity/appfinder-paired-7a67ab02/`. Popup now has
scoped theme and more faithful row packing; client-coordinate
geometry and notebook natural-size changes not included.


### Client-coordinate geometry (e301353)

Runtime `8b9dc1ebb7f164c1`, real Chromium 1x, five interaction
surfaces and four framed windows. No exact matches.

| Surface | Native client | Client diff | Frame diff |
| --- | --- | ---: | ---: |
| Expanded | 580x422 | 194327 | 194718 |
| Collapsed | 580x80 | 26744 | 27180 |
| Context menu | 138x162 | 9920 | n/a |
| Preferences General | 385x425 | 176331 | 187339 |
| Preferences Actions | 385x425 | 180748 | 191756 |

Expanded dimensions now equal GTK. Collapsed natural size and
preferences notebook requisition still disagree. No adjustment of
reference pixels or fixed-size screenshot workaround.
Evidence: `.parity/appfinder-paired-8b9dc1eb/`.

## Markup, CLI and headed Firefox checkpoint (2026-11-25)

Real same-site runtime b007fc2bee7e0cd2. Counts below are unequal
RGBA pixels, not percentages or tolerance-adjusted scores.
All four main-window combinations have complete expanded and collapsed
client and frame captures. Details have 18/20 client pairs and 14/16
frame pairs; Firefox 2x native Preferences was not captured because
the footer button is clipped by the current window layout. No
substitute fixture or masked comparison is counted.

| Browser/DPR | Expanded client/frame | Collapsed client/frame | Context menu client | General client/frame | Actions client/frame |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chromium 1x | 194249/194640 | 26744/27180 | 9920 | 176331/187339 | 180748/191756 |
| Chromium 2x | 775813/777259 | 143086/144682 | 37003 | 687844/731145 | 716161/759462 |
| Firefox 1x | 191485/191861 | 24540/24955 | 10116 | 175284/186306 | 278718/289740 |
| Firefox 2x | 765366/766812 | 134423/136024 | 37548 | Missing native | Missing native |

Exact: 0/18 completed client pairs; 0/14 completed framed pairs.
Evidence: .parity/appfinder-paired-b007fc2b/, including real PNGs,
difference PPMs and JSON counts.

Private Xvfb headed Firefox, same build, trusted Alt+F3/Alt+F2
with asserted document.hasFocus(): 0/4 client and 0/4 frame pairs.

| DPR | Expanded client/frame | Collapsed client/frame |
| --- | ---: | ---: |
| 1x | 192598/192974 | 25582/26004 |
| 2x | 769840/771286 | 138608/140219 |

Evidence: .parity/appfinder-headed-b007fc2b/. Both native and wasm
headed runs needed WM close fallback. The parent document trace does
not contain Escape for either mode; this run does not establish an
appfinder-specific Escape regression. The headless wasm/native
difference remains an observed harness result, not a proof of cause.

Real guest CLI oracle: eight early help/version/error invocations
match the translated renderer, comparing the actual session line
capture (terminal line separator removed) and exit status.
The ninth invocation, --quit with no service, returned failure;
the renderer deliberately leaves it to the real bus/lifecycle.
Evidence: .parity/appfinder-cli-oracle-b007fc2b/.
Guest CLI dispatch itself is not verified or complete.
Host GLib shell parser oracle: 537/537 cases, including exact
diagnostics, with 31/31 isolated regression tests.

Outstanding shared work: real entry icon rendering, correct
GtkImage pixel-size versus requested allocation and alignment,
natural collapsed and dialog dimensions, cell layout and
selection/tooltip/drag APIs, conditional GUI/CLI dispatch,
and multi-instance/last-window service lifecycle. None is waived.

## Settled regression on held-14-15 v2 and placement

Reference: frozen .parity/ref-aefc3ef. Kernel provider: held-14-15 v2,
f55982b6. WM provider: held-first-map-placement, 52de0af0. The
settled-capture.mjs harness uses real guest launches, true content focus,
no animations, and two equal consecutive full frame crops. No masks or
position normalization.

| Engine / DPR | Expanded client before / after | Expanded frame after | Collapsed client / frame after |
| --- | ---: | ---: | ---: |
| Chromium 1x | 73 / 0 | 0 | 0 / 0 |
| Chromium 2x | 143 / 0 | 0 | 0 / 0 |
| Firefox 1x | 39 / 0 | 0 | 0 / 0 |
| Firefox 2x | 144 / 0 | 0 | 0 / 0 |

All 8 client and 8 frame pairs of the shipped WASM fallback are byte
identical. The prior residuals came from the rounded corners composited
at the wrong first-map position, not widget paint. Full viewport is not
exact: clock differences, and Firefox 2x expanded also differs outside
the frame near the dock. Evidence: .parity/placement/comparison.json
in the integration worktree. This is a WASM regression gate, not a
successful JS-native Appfinder gate. The native-appfinder flag stays
default-off. No enabling changes.

## vgtk 8a03c36 regression and explicit native gate

Provider stack: 75d6cf2 (scrolled shadow), 392c6e6 (paned allocation),
74ae4d3 (mandatory observer deferral), 8a03c36 (toolbar margins).
Held-14-15 v2 and first-map placement retained. All eight shipped
WASM fallback client and frame captures remain exact, no masks.
Full viewport differing pixels (expanded/collapsed): C1 169/169,
C2 557/557, F1 168/168, F2 111782/565. Live clock and the F2
expanded desktop dock region remain visible differences.

The first two opt-in native captures failed the trusted frame focus
gate (active window but no client focus owner). Composing the shared
frame-activation patch a56efe3e fixes the gate, and all eight opt-in
native captures then have real kernel JS PID 21, client focus, and
settled geometry. These are not exact RGBA matches:

| Engine / DPR | Expanded client / frame | Collapsed client / frame |
| --- | ---: | ---: |
| Chromium 1x | 37188 / 37581 | 15609 / 30683 |
| Chromium 2x | 127002 / 128449 | 60902 / 120033 |
| Firefox 1x | 35523 / 35899 | 14026 / 29099 |
| Firefox 2x | 121197 / 122644 | 54881 / 114012 |

Expanded native geometry matches 580x422 at (350,204).
Collapsed native client is 580x108 at (0,57) at both scales;
the frozen reference is centered, 580x100 at 1x, 580x116 at 2x.
The upstream code requests 80 and leaves the natural minimum to
GTK/WM. Do not hardcode the observed dimensions in Appfinder.
The 48x48 image widget request is distinct from its centered 32px
pixbuf (appfinder-window.c:270-276); shared GtkImage currently scales
the pixbuf into the requested widget box. The menu data also differs:
the scoped native GUI environment includes the mirrored XDG data
directory while the shipped guest environment uses /usr/share.
Resolve the shared provider/menu contract, not a per-app row filter.
The app remains default-off. Evidence: .parity/vgtk-stack and
.parity/vgtk-focus in the integration worktree.
