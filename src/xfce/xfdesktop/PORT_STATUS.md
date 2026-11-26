# xfdesktop port status

Reference: upstream xfdesktop `37729c473382ac6bd406b5e0742d7558060e7d43`.
Function order and line numbers are from the read-only source copy.
The inventory includes every C definition found in `src/` and `common/`,
including linked helpers; settings are the separate port-xfdesktop-settings
assignment. Macro-generated GType functions are not textual definitions.
Conditional X11, volume and notification source is recorded as excluded
rather than silently omitted. Other conditional definitions remain listed.

Done means the relevant function body has a translated counterpart, not
that its whole component has passed visual or real-session behavioral parity.
Any incomplete or unreviewed translation remains not done, including
functions whose broader behavior is implemented but is not yet line-by-line.
The inventory is deliberately conservative; neither an isolated fixture nor
a C arithmetic oracle is evidence of full session parity.

- Done: 109
- Not done (in scope): 879
- Not done (excluded by build/plan): 67

## Default-off production monitor initialization regression (2026-11-27)

Production report on `3e9b0827`: plain URL, Chromium 1024x768 DPR 1,
Home/File System/Trash absent, empty sessionStorage and IndexedDB, with the
reported localStorage state. The same failure reproduces on the retained
deployed-equivalent local `5c86bafb` build. A fresh profile also fails at that
size. On `3e9b0827`, all reported keys, xfconf alone, all keys except xfconf,
and no keys produce the same legacy fallback. At 1023x768, 1025x768,
1024x767 and 800x600 the complete stored profile starts the native desktop.
For unspecified values of sites, commands and shortcuts, the reproducer seeds
empty JSON objects. No settings reset is needed.

Cause: GTK 3.24.53 (`f90db0289333c52b86b08060d6c5ee49742adb28`)
`gdk/broadway/gdkscreen-broadway.c:43-44,101-106`. The initial GdkScreen
dimensions are 1024x768, but its newly allocated GdkMonitor has zero geometry.
The first resize message at exactly the default dimensions returns before
gdk_monitor_set_size(), leaving xfdesktop with a 1x1 canvas and a backdrop
width assertion. The native takeover gate in `src/dom/desktop.ts` then times
out and exposes the HTML fallback, which does not draw those special icons.
The xfconf defaults path is not at fault.

Fix: pin `gtk-3.24.53-broadway-initialize-monitor.patch` in
`wasm/xfce/build-gtk3-broadway.sh`. Only skip an equal-size notification when
the monitor geometry also matches; use the existing GDK setters and signals.
Focused browser regression: `tooling/smoke-xfdesktop-screen-init.mjs`,
seeds the reported values before navigation, checks the pre-boot storage,
asserts native takeover and desktop/panel geometry, and captures raw RGBA
and the displayed desktop. It exercises the default WASM application path,
not the experimental TS xfdesktop.

Rebuild provenance: the pinned unpatched GDK object was independently
recompiled and matched its original SHA-256. Exactly 57 of 58 archive members
are unchanged. The retained gtk-shell link recipe was reconstructed in a
private directory, using verified release runtime objects and a verified
461-file panel source copy. The original release's generated panel revision
`d7e4d38` was read from its WASM data, rather than using the enclosing Git
checkout revision. The unpatched relink reproduced both deployed factory
files byte for byte. SHA-256:

- Unpatched screen object: `1a3ed2a69dcccd37a064921618db424b980a27de48fc5815e0d181f52f0eea69`
- Patched screen object: `d66f1b39c5ace6f39cec8f14be8747ffb98c500a51b29cb6ee424563cb7e6cc8`
- Unpatched gtk-shell.wasm (16,803,590 bytes): `e8b93b36f07067c7aa5d6d9134d2996ef8d8567d57260a1db11e3a0a0522f2da`
- Patched gtk-shell.wasm (16,803,656 bytes): `43f4587a9545ab3ae23522d7f5b6e01678016c36c23cff806ab69d69c117d2c8`
- gtk-shell.js (unchanged, 325,540 bytes): `81304c99105926eccce3b06cbfc8eeb0b48bb03b67eb2af57b9f73c1c9e40545`

Exact relink reconstruction recipe for integration:

1. Keep the release input trees read-only. Use the original Emscripten 7.0.1
   and retained GTK compile command. Recompile the unpatched
   gdkscreen-broadway.c first and compare its object hash to the pinned
   archive member; then compile the patched file with the same command.
   Replace only that member in a private copy of libgdk-3.a.
2. If release runtime objects were pruned, reconstruct stage 1 of
   build-vibeos-session-wasm.sh using the original release paths and
   a private output directory. Check the retained runtime-object hashes.
3. Recreate the panel Meson tree from the pinned 461-file source with its two
   release patches. The source and build directory layout matters: place
   the source at <scratch>/src/xfce4-panel-e801d6e2 and the build at
   <scratch>/panel-build. The retained factory contains relative paths
   starting ../src/xfce4-panel-e801d6e2/; compiling from the remote source
   directory or an absolute source path changes the data section.
   Use the retained release Meson options and build just the targets
   listed by the original gtk-shell link command. The exact private
   configuration and target list are retained as panel-build.sh and
   panel-targets.txt in .parity/stored-profile.
4. The generated panel xfce-revision.h must contain
   #define REVISION "d7e4d38" for this historical release reconstruction,
   not the enclosing integration checkout's Git hash. This exact value
   was independently observed in the original WASM data. Recompile
   panel-dialogs.c.o with its existing Meson command after correcting the
   generated header; the original retained multicall inputs already
   carry the correct revision. Do not pin this historical revision for a
   new release build.
5. Reuse the retained gtk-shell link recipe, redirecting output and the
   restored objects to the private scratch tree. First link against the
   original GDK archive, validate with wasm-opt --all-features and
   optimize with wasm-opt -O2 -g. Both JS and WASM must match the original
   byte-for-byte; only then repeat with the patched archive. Exact
   commands and evidence remain in .parity/stored-profile/gdk and
   runtime-rebuild-exact.sh. The full integration rebuild should use
   the normal newly pinned GTK build and relink all GTK factories,
   rather than relying on this historical one-factory substitution.

The private protected 3e9 site was cloned and only gtk-shell.wasm replaced;
manifest and content address were regenerated, leak gate passed. This is a
targeted factory validation, not a complete rebuild of all GTK factories.
Screen-init gates: 20/20 passed. Chromium and headed Firefox at 1024x768,
fresh and complete stored profile, each map a 1024x768 desktop, 1024x27 top
panel and 306x49 dock. Both seeded screenshots visibly contain Home, File
System and Trash. All four raw desktop RGBA hashes are
`c76eb1594fcc99334bf03ae5fb39bd2a1803550395594ce1e7e599d33a7cf813`.
Eight before/after neighboring viewport pairs (the four sizes above, both
browsers) are exact, with zero differing raw RGBA bytes and identical
desktop/panel geometry.

Default-off desktop gate against frozen ref-aefc3ef: C1/C2/F1/F2 all exact
(4/4), no masks or tolerance. The raw backing-canvas SHA-256 is
`a0ed3859c3497ce893da4db3b93a0ae3d696f3e12f2818545efc1379dfc1f27c`
at 1280x800 and
`0ab2eb5c242e6122a92e4cc4c5ecff55c53cae7c79db8747514b843c20762eda`
at 2560x1600, in both browsers. This is the existing release desktop
RGBA gate, not a claim about experimental TS port parity.

Additional notification gates: 2/2 JS daemon startup, guest D-Bus
notification, visible popup and history; 2/2 default-off WASM daemon restart
and notification at 1024x768, both browsers. The WASM popup settles at
(851,16,157,62), wholly within the viewport. Protected-build leak gate passed.
All verification runs used private local sites and a private headed Firefox
Xvfb. The production site and frozen reference were not modified.

No production writes, no push. Evidence: `.parity/stored-profile/`,
including control/fixed screenshots, exact archive and link proofs.

## Real-session gates

| Gate | Status |
| --- | --- |
| Shell smoke with native-xfdesktop=1, Chromium/Firefox | Real native boot verified; original smoke assumes wasm desktop process and canvas. Native-aware gate pending. |
| Session smoke with native-xfdesktop=1, Chromium/Firefox | Not run; original standalone harness lacks the production parent native host. |
| GTK WM smoke with native-xfdesktop=1, Chromium/Firefox | Chromium 15/15, exit 0 (d30bd9b). Headed Firefox 15/15, exit 0 (05eaee6, private Xvfb and trusted click before content focus assertion). |
| Exact RGBA, 1x/2x Chromium/Firefox desktop, icons, menus, dialogs | Failed: 0/16 settled desktop/selection/menu/folder pairs exact (31cb0150, 2026-11-26). All background regions and both submenu arrow crops exact; actual document focus in all four cells. Folder frame geometry exact; remaining shared paint/identity and icon geometry. |
| Actual wasm reference capture | Captured frozen ref-aefc3ef, actual wasm xfdesktop process, both browsers at both scales. |

Headed Firefox production WM gate: private integration commit `05eaee6`
(merged `67873d6`, `1af687d`, `006264d`; Dusk restaged).
15 PASS lines, exit 0, including trusted click in a private 1600x1000
Xvfb before `document.hasFocus()`. The earlier `87f2ee4` candidate
lacked native process registration and timed out before focus. Logs and
screenshots preserved in `.parity/xfdesktop-wm-firefox-05eaee6*`.
This is a behavioral gate, not an RGBA comparison.

### First real capture matrix (2026-11-25)

Frozen read-only reference: `/home/dev/src/vibeos/.parity/ref-aefc3ef`,
master `aefc3ef`, immutable manifest SHA256
`ba31ca3fe55e1c02e5136d3452527a1d9ec179ddeb14d98c8a2576689e501db2`.
Private candidate build: `8f83bb4` (includes production vgtk hooks through
`03db6b2`, D-Bus files from `dc371d4`, frozen reference wasm assets).
Native candidate has no xfdesktop wasm process. Welcome closed by real
pointer input; both menus verified open. No normalization or masks.

| Browser | Surface | Equal / total pixels | Differing pixels |
| --- | --- | ---: | ---: |
| Chromium 1x | Desktop | 968122 / 1024000 | 55878 |
| Chromium 1x | Root menu | 923332 / 1024000 | 100668 |
| Chromium 2x | Desktop | 3948339 / 4096000 | 147661 |
| Chromium 2x | Root menu | 3759458 / 4096000 | 336542 |
| Firefox 1x | Desktop | 874565 / 1024000 | 149435 |
| Firefox 1x | Root menu | 835076 / 1024000 | 188924 |
| Firefox 2x | Desktop | 3775951 / 4096000 | 320049 |
| Firefox 2x | Root menu | 3599242 / 4096000 | 496758 |

0 of 8 captured states exact. Original PNGs, metadata and difference
images in private `.parity/xfdesktop-session-captures/`. Earlier welcome
screenshots did not open a menu; retained under `initial-welcome/` but not
counted. Subsequent icon-order and alignment fixes are not included in
this build. Clock/panel pixels were not masked; all differences count.

Chromium 1x follow-up: candidate `57520dc` had a generic GTK view
background that concealed the wallpaper (969518 desktop pixels different,
933192 root menu pixels different). Candidate `d30bd9b` applies the
upstream desktop theme fallback: desktop 970107 / 1024000 exact, 53893
different; root menu 955959 / 1024000 exact, 68041 different. Both fail.
The regression captures and first matrix are preserved separately.
Other browser/scale pairs have not been rerun on this candidate.

Real Create New Folder dialog, Chromium 1x candidate `3f4fe14`:
809344 / 1024000 exact, 214656 different. The actual wasm frame is
300x140; native frame is 300x438 because the shared mountTransient
implementation maps the GTK natural-height request (-1) to the WM
default. Requested natural-height support, not a hardcoded height.
Captured dialogs and metadata in the `*-dialogs` directories.

The official unmodified GTK WM smoke ran against candidate `d30bd9b`
with native-xfdesktop=1, using private loopback HTTP and debug ports.
Chromium: 15/15, exit 0; Firefox: exit 1 before checks at line 693
(browser content has real keyboard focus). Logs and screenshots are
preserved in the private .parity directory. Shell/session acceptance
tests still require native-aware harnesses, not simulated process records.

### Real session follow-up: candidate 14debcc

Both browsers and scales captured with Create New Folder dialog, using frozen
wasm reference aefc3ef. No normalization. 0/12 exact. Full screenshots, metadata
and diffs retained in .parity/xfdesktop-session-captures/{wasm-ref-aefc3ef-dialogs,
native-candidate-dialogs,matrix-14debcc-diffs}/.

| Browser/scale/state | Identical / total pixels | Differing pixels |
| --- | ---: | ---: |
| chromium-1x-desktop | 970145 / 1024000 | 53855 |
| chromium-1x-root-menu | 955997 / 1024000 | 68003 |
| chromium-1x-create-folder | 809299 / 1024000 | 214701 |
| chromium-2x-desktop | 3956944 / 4096000 | 139056 |
| chromium-2x-root-menu | 3890228 / 4096000 | 205772 |
| chromium-2x-create-folder | 3295168 / 4096000 | 800832 |
| firefox-1x-desktop | 876378 / 1024000 | 147622 |
| firefox-1x-root-menu | 867498 / 1024000 | 156502 |
| firefox-1x-create-folder | 728010 / 1024000 | 295990 |
| firefox-2x-desktop | 3784504 / 4096000 | 311496 |
| firefox-2x-root-menu | 3730271 / 4096000 | 365729 |
| firefox-2x-create-folder | 3141844 / 4096000 | 954156 |

### Current shared-stack capture, 2026-11-26

Private comparison commit `44ba01ec77d11ba922261a2facae4a3c585a5d32`,
tree `57f0c2b6d4285fd72855796569d3557aa9bef19f`: base `9388e75`, kernel
`c41f9a9`, XFWM `044a486` and `79e7971`, scoped vgtk `58cdc75`, and
xfdesktop owner files at `25eeabb`. The immutable wasm oracle is still
`ref-aefc3ef`. Private staging used the matched session build artifacts
and a private manifest; no deployment or default-switch change.

Each settled cell consumed the actual panel workarea, showed icon rows at
y=37/145/253, and produced two consecutive identical desktop PNGs before
the real pointer-driven selection, menu and folder-dialog captures.
Every pixel participates in the exact RGBA comparison, including the clock.
All counts below belong to the commit/tree above; full disjoint region
attribution with commit and tree on every row is retained in
`.parity/matrix-9388e75/regions-settled.json`. The first capture matrix
(`regions.json`) is also retained; its initial Firefox grid was unsettled.

| Cell | Desktop different | Background | Icons | Labels | Panel/dock | Selection total | Root menu total | Folder dialog total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 1x | 53851 | 44952 | 5310 | 2908 | 681 | 54347 | 64847 | 105990 |
| Chromium 2x | 139056 | 104567 | 21138 | 11745 | 1606 | 141170 | 188581 | 353223 |
| Firefox 1x | 147618 | 135966 | 5762 | 3783 | 2107 | 148031 | 153071 | 196969 |
| Firefox 2x | 311752 | 272461 | 21924 | 13079 | 4288 | 313728 | 348393 | 526282 |

0/16 exact. Reference folder frame (490,315,300,140), candidate
(490,330,300,140). Reference root menu (495,346,213,249), candidate
(500,350,193,239). Shared frame/menu residuals and icon allocation/tint
residuals relayed to their owners. No masking or alignment.

The background is the largest residual in every cell. Host GdkPixbuf
2.42.12 load-at-size and composite reproduces the frozen raw canvas exactly
in the diagnostic region x150..1279, y40..699 at both scales (745800 and
2983200 pixels), using the real guest wallpaper. This is a diagnostic,
not full-screen parity. Shared exact GdkPixbuf scaling/composite and
saturation/pixelation are requested from port-vgtk-2; GtkImage allocation
commits a875ca8/84caaf2 do not implement these functions.

Kernel exclusive-create/copy and capture tests pass 5/5 on c41f9a9.
The owner now consumes the existing exclusive filesystem operations;
`tests/testExclusiveFileCreation.sh` passes against the integrated real
GuestFileSystem/KernelFs and checks collisions and concurrent creates.
Child capture itself is implemented in the kernel. The scoped vgtk
Launcher/SessionBridge lack spawnCapture, as shown by the failing
`.parity/matrix-9388e75/launcher-capture-contract.ts` TS2339 test.
The request was relayed to the shared owner, not duplicated in the kernel.

### Green shared-base capture, 2026-11-26

Private commit `601d181927d799d04c75f08cd25b5521b77ebeed`, tree
`169456f03d432b561d3f5e43ec496e601503d65f`, from `45c7398d` and
the owner directory at `be5e8f1` (including `d31b15a`). Strict DOM
TypeScript and production build passed. The session stage was copied from
native-port-plan-2 read-only; its guest rootfs index/data hashes match
the frozen reference. The comparison used the same frozen screenshots
and disjoint region definitions as the previous settled matrix.

All four browser/DPR cells settled after two identical consecutive
desktop captures with the actual panel workarea consumed. Physical
PNG dimensions were checked (1280x800 or 2560x1600). No excluded pixels,
alignment or tolerance. Counts below belong to the commit/tree above.
Full per-state attribution and identifiers: `.parity/matrix-45c7398d/regions-settled.json`.

| Cell | Desktop different | Background | Icons | Labels | Panel/dock | Selection total | Root menu total | Folder dialog total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 1x | 53931 | 44952 | 5310 | 2908 | 761 | 54427 | 64927 | 167402 |
| Chromium 2x | 139211 | 104567 | 21052 | 11745 | 1847 | 141374 | 188681 | 604488 |
| Firefox 1x | 147682 | 135966 | 5762 | 3783 | 2171 | 148095 | 153135 | 253140 |
| Firefox 2x | 311982 | 272461 | 22086 | 13079 | 4356 | 313917 | 348624 | 769755 |

0/16 exact. Desktop background and labels unchanged in all cells.
Icon-region deltas 0/-86/0/+162; panel/dock +80/+241/+64/+68
(includes the unmasked clock). The icon/label layout remains displaced
about 7 logical pixels horizontally; it is an xfdesktop-icons owner item.
Wallpaper scaling/compositing and icon saturation: port-vgtk-2.
Label rasterization: TS text stack. Panel/dock: port-panel.
The Launcher/SessionBridge capture RPC is native-port-plan-2's item.

The folder dialog moved from (490,330,300,140) to (0,27,300,140)
in every cell, versus frozen (490,315,300,140). GTK's
gtk/ui/gtkdialog.ui sets center-on-parent; upstream
xfdesktop-file-icon-manager.c:694-697 and 1162-1166 pass the mapped
desktop GtkWindow as the transient parent. vGTK GtkDialog inherits
window-position:none and mountTransient passes view.window only
(absent on desktop mounts). Relayed the default and actual mapped-parent
geometry issue to shared vGTK/WM owners, not an app-specific offset.
Menu remains (500,350,193,239) versus frozen (495,346,213,249).
Folder dialog totals increased 61412/251265/56171/243473.
No native-switch change. The private generated build/staging was removed.

### Integration tip a8e483fe, 2026-11-26

Local owner merge `f62892bc2d2e0ef6149e41c3d12e2e33b232db67`,
tree `1b9a9997113dda3db740a8b07ef3b7fc49d91237`, parents 0cefea9e
and a8e483fe. Strict DOM TS, production build and the previously failing
Launcher/SessionBridge capture contract passed. Private stage copied
from np2; frozen guest rootfs index/data hashes unchanged.

The initial full capture aborted at C1 menu construction:
GtkImageMenuItem passes an undefined icon-name to GtkImage.symbolicSource,
which calls endsWith. Evidence `.parity/matrix-a8e483fe/capture.log`
and `menu-failure.log`; shared vGTK blocker relayed to port-vgtk-2.
No owner-side workaround. A separate settled desktop/selection-only
capture on the unchanged tree succeeded in all four cells.

| Cell | Desktop different | Background | Icons | Labels | Panel/dock | Selection total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 1x | 53919 | 44952 | 5310 | 2908 | 749 | 54415 |
| Chromium 2x | 139180 | 104567 | 21052 | 11745 | 1816 | 141343 |
| Firefox 1x | 147686 | 135966 | 5762 | 3783 | 2175 | 148099 |
| Firefox 2x | 312076 | 272461 | 22086 | 13079 | 4450 | 314011 |

0/8 exact, menu/dialog unmeasured. Background, icons, labels unchanged
from 45c7398d matrix. Panel/dock deltas -12/-31/+4/+94 include unmasked
clock. Full identifiers and disjoint per-state counts:
`.parity/matrix-a8e483fe/regions-settled.json`.

### Owner pixops adoption, 2026-11-26

Measured commit `3ec63248e0224d03a78e018b5f79691ccccdf4d0`, tree
`81718cecc8cd299d4f8ec9e9b8d31487f9e4bec1`. Owner branch rebuilt
with real merge of pair bc1c465d (af69f30c) on 63bfd6ca, reapplied
backdrop patch at `2fb8116f8a5c3a4719b90a8ac65df34af0be680f`;
the tree hash and file content are identical to the measured commit.
Both a8e483fe and bc1c465d are ancestors. The measured commit is
retained on a private comparison branch.

The live wallpaper now decodes the actual guest PNG, scales via
shared GdkPixbuf pixops using loader_size_prepared sizing, crops
with integer loader_closed placement, and paints at physical monitor
size. Abort/stale generation checks prevent retired wallpaper requests
from replacing a later revision; acknowledge only after render.
Opaque PNG raster matches the independent GdkPixbuf oracle with
0 differing pixels of 1024000 and 4096000 at 1x and 2x. Non-PNG and
translucent source composition retain the explicitly non-exact browser
fallback. Captures required backdropRaster=pixops, actual panel workarea,
two identical consecutive desktop PNGs, and exact physical dimensions.

| Cell | Desktop different | Background | Icons | Labels | Panel/dock | Selection total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 1x | 7766 | 0 | 5110 | 2544 | 112 | 8298 |
| Chromium 2x | 31640 | 0 | 20541 | 10747 | 352 | 33914 |
| Firefox 1x | 7793 | 0 | 5118 | 2563 | 112 | 8330 |
| Firefox 2x | 31801 | 0 | 20779 | 10670 | 352 | 33974 |

0/8 full exact; all four background regions exact. Full identifiers
and disjoint counts in `.parity/matrix-3ec63248/regions-settled.json`.
Remaining desktop icon geometry/selection: xfdesktop-icons; label
rasterization: TS text stack; panel/dock: port-panel (clock unmasked).
Menu/dialog pending shared constructor fix. No default-switch change.

63bfd6ca consumes the actual Launcher.spawnCapture RPC; stdout EOF
strips only trailing LF, empty output cancels, monitor removal/disposal
abort the pending capture, and the saved URI determines icon placement.
The kernel capture contract is no longer a blocker; actual desktop-item
editor binary invocation and visual placement remain unverified.
53a6bb9b routes window-list PNG icon scaling and default 50% minimized/
shaded saturation+pixelation through shared pixops in the worker's menu
cache. Exact C oracle unit check passes; live window menu pending shared
constructor fix. Non-PNG window icon source remains a fallback.
62/62 strict model tests including real guest opaque wallpaper oracle
and pair nullable-mtime tests pass on the owner branch.

### Shared menu constructor and dialog placement, 2026-11-26

Owner merge `0de1882077df8af03f956d22efa308d6a49f2feb`, tree
`4f6c3d450619947ce04acd1f0befdc83363ed62e`, from 4b8440d6 and
171a7b2d via merge, no app-specific workaround. The private stage
was rebuilt from the merged tree. Strict DOM TypeScript, production
build and 62/62 strict models (including wallpaper oracle) passed.
All four settled browser/DPR cells opened the actual root menu and
Create New Folder via trusted input. All background regions exact,
two consecutive identical initial desktop captures, exact PNG dimensions,
no masks or pixel alignment.

| Cell | Desktop | Selection | Root menu | Folder dialog | Menu region | Dialog client | WM frame | Dialog panel/dock |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 1x | 7775 | 8307 | 12845 | 13909 | 5070 | 5355 | 527 | 373 |
| Chromium 2x | 31709 | 33983 | 55739 | 58167 | 24030 | 23774 | 1782 | 1323 |
| Firefox 1x | 7802 | 8339 | 12836 | 28022 | 5034 | 14582 | 515 | 5244 |
| Firefox 2x | 31718 | 33891 | 55717 | 114657 | 23999 | 60858 | 2026 | 20324 |

0/16 exact. Full count and region attribution with commit/tree per
state in `.parity/matrix-171a7b2d/regions-settled.json`.
Folder frame geometry equals frozen reference (490,315,300,140)
in all four cells. The previous placement regression and constructor
exception are resolved. The native visible root menu body is
(501,351,201,237), matching the reference painted body rather than
the larger frozen canvas extent (495,346,213,249). Missing submenu
arrows and the upstream insert-link/view-sort-ascending icons belong
to port-vgtk-2. The guest contains these two names in HighContrast;
do not invent fallback icons in xfdesktop. The native transient frame
and panel use a missing-image icon instead of org.xfce.xfdesktop;
identity resolution is native-port-plan-2's item. Entry text selection,
dialog theme/focus rendering and text ink remain shared issues.
Firefox initial reference dialog is backdrop/unfocused with selected
text retained and dock hidden; native entry lacks selection and the
dock is visible. Scored counts include this mismatch, not solely paint.
Desktop icon geometry/selection: xfdesktop-icons; label text: TS
text stack; panel/dock: port-panel. No default-switch change.

Additional Firefox focus diagnostic (same merge/tree, separate from
scored matrix): fresh frozen and candidate launches, private Xvfb,
actual X11 window focus, trusted entry click and Ctrl+A in both.
Document focus true in all four launches; native entry selection
offsets 0..10 in both candidate cells, wasm focus on GTK holder.
F1/F2 full dialog differences 10342/48120, dialog client 1944/14136,
WM frame 422/1633, panel/dock 295/902, background zero in both.
This reduces the initial state differences but does not establish
exact parity; retained original scored counts above.
Evidence: `.parity/matrix-171a7b2d/focused-diagnostic/regions-settled.json`.

### Shared menu lookup, arrows and focus helper, 2026-11-26

Merged 65211da6 (cafebd4f ancestor) into owner 8e3cf786 via
bab86df9. Owner commit d9e7647764801f5b88ee06b87ff1a93c015c4106
(tree e5b2bbf9798a494d5a3ea42d51a2b799359cf1ba) preserves
IconResult.symbolic through menu cache, root/context/nested item
construction and GtkImageMenuItem. 63/63 strict tests including
metadata regression and wallpaper oracle, strict DOM TS and
production build passed. Copied np2 stage read-only; rootfs differs
from frozen by added xc_crosshair-symbolic assets at 16x16/32x32
and hicolor icon-theme.cache only among file contents. Private
kernel-fs.mjs staged from exact merged source. Full rootfs delta
and staged manifest retained in .parity/matrix-65211da6.

| Cell | Desktop | Selection | Root menu | Folder dialog | Menu region | Dialog client |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 1x | 7779 | 8311 | 12765 | 13913 | 4986 | 5355 |
| Chromium 2x | 31716 | 33990 | 55494 | 58174 | 23778 | 23774 |
| Firefox 1x | 7805 | 8342 | 12755 | 28025 | 4950 | 14582 |
| Firefox 2x | 31874 | 34047 | 55621 | 114813 | 23747 | 60858 |

Raw 0/16 exact, Firefox document.hasFocus false in F1/F2,
Chromium true, native selection offsets 0..10 all cells. Both submenu
arrows are exact in all four 16x16 logical crops (0/256, 0/1024).
Root menu region improves 84/252/84/252 pixels from 0de18820.
The two missing action icons remained absent: cafebd4f's alternate
name search requires gicon:true, and upstream constructs actual
GThemedIcons, not plain icon-name storage.

Owner commit 31cb0150fd4e161eec1ee751029b42548fb571b2,
tree f79106b86ea7f4ebdffd11933a3ebaf0f57b24c4, passes gicon:true
for the upstream desktop menu action lookups. 63/63 strict tests
including option contract, strict DOM TS/build passed. Incremental
restage and separate capture used read-only copy of 4a2e1cca
Firefox X11 focus helper, approved by lil xan. Document focus true
in all four cells, entry selection 0..10. All 16 captures completed.
Unmasked counts against the original frozen screenshots:

| Cell | Desktop | Selection | Root menu | Folder dialog | Menu region | Dialog client |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 1x | 7770 | 8302 | 12822 | 13904 | 5052 | 5355 |
| Chromium 2x | 31665 | 33939 | 55679 | 58123 | 24014 | 23774 |
| Firefox 1x | 7794 | 8331 | 12810 | 27344 | 5016 | 13912 |
| Firefox 2x | 31839 | 34012 | 55822 | 111621 | 23983 | 57701 |

0/16 exact. Background zero in every state, folder frame geometry
(490,315,300,140) exact. Original raw Firefox reference folder was
unfocused. Separate comparison against the previously captured
focused frozen Firefox folders: F1/F2 totals 10378/48361, dialog
client 1944/14136 (unchanged from previous matched-focus diagnostic),
frame 422/1633, panel/dock 331/1143, background zero.
Both menu arrow crops remain exact. The actual insert-link and
view-sort-ascending symbolic icon shapes now appear, but dominant
foreground is black (0,0,0) instead of GTK (46,52,54), with
48/70 solid ink pixels respectively in C1. C1 crop differences
114/122 of 256; C2 440/448 of 1024. Shared GTK symbolic theme
paint, not owner lookup fallback; relayed to port-vgtk-2.
Other remaining owners: GTK client and TS text, xfdesktop-icons
grid/selection, native-port-plan-2 transient app identity,
port-panel panel/dock. No default switch or push.

Evidence .parity/matrix-65211da6/regions-settled.json (raw),
.parity/matrix-gicon/regions-settled.json (new),
.parity/matrix-gicon/regions-focused-reference.json (diagnostic)
and .parity/matrix-gicon/icon-arrow-crops.json.

Window list consumes PlatformServices.windowState (8931eb7) when installed,
including authoritative stacking index, skipPager, shaded, minimized and
workspace; changes refresh both window icons and menu. The old WindowList
remains the base identity/title/icon source. The group-aware menu, action
validation, explicit workspace activation and removal confirmation are
translated. The frozen Broadway Xfw dummy manager has no create/remove capabilities.
This is a named backend difference from X11/Wayland, not a parity blocker.
Minimized/shaded PNG saturation and pixelation now use shared pixops (53a6bb9b); live window-list verification and non-PNG source decoding remain outstanding.
windowlist_populate is still not done.

The next unblocked items are the remaining icon-view and icon-label functions,
then backdrop manager/cycler, file utils and other definitions in the source
order. Clipboard depends on the shared service, not on a private clipboard.
No switch may suppress the wasm program before the real gates pass.

## src/main.c (1 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 41 | `main` | not done |  |

## src/menu.c (4 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 50 | `menu_populate` | done | menu.ts: menuPopulate |
| 107 | `menu_settings_changed` | done | menu.ts: DesktopMenu.settingsChanged |
| 128 | `menu_init` | done | menu.ts: DesktopMenu.init |
| 154 | `menu_cleanup` | done | menu.ts: DesktopMenu.cleanup |

## src/windowlist.c (4 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 64 | `windowlist_populate` | not done | windowlist.ts: group-aware population, last-workspace action validation and confirmation; frozen Broadway does not advertise create/remove (named backend difference); minimized PNG icon scaling/saturation implemented; live menu pending shared GtkImageMenuItem fix |
| 113 | `windowlist_show_setting_changed` | done | windowlist.ts: WindowListMenu.showSettingChanged |
| 118 | `windowlist_init` | done | windowlist.ts: WindowListMenu.init |
| 129 | `windowlist_cleanup` | done | windowlist.ts: WindowListMenu.cleanup |

## src/xfce-desktop.c (53 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 238 | `xfce_desktop_place_on_monitor` | not done |  |
| 267 | `set_accountsservice_user_bg` | not done |  |
| 330 | `backdrop_loaded` | not done |  |
| 397 | `fetch_backdrop` | not done |  |
| 417 | `screen_composited_changed_cb` | not done |  |
| 422 | `workspace_changed_cb` | not done |  |
| 428 | `group_workspace_added` | not done |  |
| 438 | `group_workspace_removed` | not done |  |
| 453 | `group_monitor_added` | not done |  |
| 470 | `group_monitor_removed` | not done |  |
| 485 | `workspace_group_created_cb` | not done |  |
| 505 | `workspace_group_destroyed_cb` | not done |  |
| 518 | `manager_backdrop_changed` | not done |  |
| 536 | `xfce_desktop_class_init` | not done |  |
| 625 | `xfce_desktop_init` | not done |  |
| 632 | `xfce_desktop_constructed` | not done |  |
| 695 | `xfce_desktop_dispose` | not done |  |
| 729 | `xfce_desktop_finalize` | not done |  |
| 747 | `xfce_desktop_set_property` | not done |  |
| 798 | `xfce_desktop_get_property` | not done |  |
| 851 | `xfce_desktop_realize` | not done |  |
| 890 | `xfce_desktop_unrealize` | not done |  |
| 923 | `xfce_desktop_draw` | not done |  |
| 945 | `xfce_desktop_enter_leave_event` | not done |  |
| 964 | `xfce_desktop_focus_in_out_event` | not done |  |
| 982 | `style_refresh_cb` | not done |  |
| 1015 | `xfce_desktop_style_updated` | not done |  |
| 1036 | `update_backdrop_workspace` | not done |  |
| 1081 | `draw_backdrop_media` | not done |  |
| 1117 | `clear_backdrop_media` | not done |  |
| 1130 | `replace_backdrop_media` | not done |  |
| 1180 | `backdrop_overlapped_by_window` | not done |  |
| 1186 | `handle_overlap_by_window` | not done |  |
| 1203 | `window_geometry_cb` | not done |  |
| 1209 | `window_state_cb` | not done |  |
| 1215 | `screen_handlers_connect` | not done |  |
| 1226 | `screen_handlers_disconnect` | not done |  |
| 1236 | `screen_active_window_cb` | not done |  |
| 1254 | `playbin_eos_cb` | not done |  |
| 1263 | `playbin_state_cb` | not done |  |
| 1276 | `init_gst` | not done |  |
| 1295 | `playbin_initial_launch` | not done |  |
| 1319 | `configure_playbin` | not done |  |
| 1373 | `xfce_desktop_new` | not done |  |
| 1395 | `xfce_desktop_get_monitor` | not done |  |
| 1401 | `xfce_desktop_monitor_changed` | not done |  |
| 1423 | `xfce_desktop_set_single_workspace_mode` | not done |  |
| 1436 | `xfce_desktop_set_single_workspace_number` | not done |  |
| 1464 | `xfce_desktop_set_is_active` | not done |  |
| 1477 | `xfce_desktop_is_active` | not done |  |
| 1485 | `xfce_desktop_refresh` | not done |  |
| 1494 | `xfce_desktop_cycle_backdrop` | not done |  |
| 1506 | `xfce_desktop_put_to_layer` | not done |  |

## src/xfdesktop-application.c (56 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 248 | `xfdesktop_application_class_init` | not done |  |
| 274 | `xfdesktop_application_init` | not done |  |
| 322 | `xfdesktop_application_constructed` | not done |  |
| 341 | `xfdesktop_application_set_property` | not done |  |
| 356 | `xfdesktop_application_get_property` | not done |  |
| 371 | `xfdesktop_application_finalize` | not done |  |
| 412 | `xfdesktop_application_get` | not done |  |
| 430 | `session_logout` | not done |  |
| 437 | `session_replaced` | not done |  |
| 444 | `session_die` | not done |  |
| 464 | `scroll_cb` | not done |  |
| 477 | `reload_idle_cb` | not done |  |
| 500 | `find_desktop_for_monitor` | not done |  |
| 515 | `find_active_desktop` | not done |  |
| 564 | `desktop_action_reload` | not done |  |
| 571 | `desktop_action_primary_menu` | not done |  |
| 579 | `desktop_action_secondary_menu` | not done |  |
| 587 | `desktop_action_next_background` | not done |  |
| 595 | `desktop_action_fixup` | not done |  |
| 620 | `xfdesktop_application_action_activated` | not done |  |
| 662 | `xfdesktop_handle_quit_signals` | not done |  |
| 669 | `cancel_wait_for_wm` | not done |  |
| 678 | `wait_for_wm_complete` | not done |  |
| 701 | `accel_map_changed` | not done |  |
| 717 | `xfdesktop_application_startup` | not done |  |
| 758 | `xfdesktop_application_theme_changed` | not done |  |
| 799 | `desktop_destroyed` | not done |  |
| 806 | `create_desktop` | not done |  |
| 848 | `add_monitor_desktop` | not done |  |
| 865 | `remove_monitor_desktop` | not done |  |
| 886 | `handle_new_mirror_sets` | not done |  |
| 904 | `mirror_set_monitors_compare` | not done |  |
| 926 | `build_monitor_mirror_sets` | not done |  |
| 983 | `handle_monitors_changed` | not done |  |
| 1016 | `monitor_changed_idled` | not done |  |
| 1036 | `monitor_changed` | not done |  |
| 1058 | `screen_monitor_added` | not done |  |
| 1074 | `screen_monitor_removed` | not done |  |
| 1082 | `xfdesktop_application_start` | not done |  |
| 1191 | `xfdesktop_application_shutdown` | not done |  |
| 1247 | `check_bool_option` | done | options.ts: checkBoolOption |
| 1260 | `xfdesktop_application_handle_local_options` | not done |  |
| 1318 | `handle_option` | done | options.ts: handleOption, worker launch action dispatch |
| 1352 | `xfdesktop_application_command_line` | not done |  |
| 1369 | `xfce_desktop_menu_destroy_idled` | not done |  |
| 1376 | `xfce_desktop_menu_deactivated` | not done |  |
| 1384 | `do_menu_popup` | not done |  |
| 1440 | `popup_root_menu` | not done |  |
| 1446 | `popup_secondary_root_menu` | not done |  |
| 1458 | `icon_view_active` | not done |  |
| 1467 | `update_active_desktop` | not done |  |
| 1478 | `xfce_desktop_button_press_event` | not done |  |
| 1515 | `xfce_desktop_button_release_event` | not done |  |
| 1526 | `xfce_desktop_popup_menu` | not done |  |
| 1556 | `xfce_desktop_delete_event` | not done |  |
| 1562 | `xfdesktop_application_set_icon_style` | not done |  |

## src/xfdesktop-backdrop-cycler.c (32 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 124 | `xfdesktop_backdrop_cycler_class_init` | not done |  |
| 199 | `xfdesktop_backdrop_cycler_init` | not done |  |
| 203 | `xfdesktop_backdrop_cycler_constructed` | not done |  |
| 224 | `xfdesktop_backdrop_cycler_set_property` | not done |  |
| 268 | `xfdesktop_backdrop_cycler_get_property` | not done |  |
| 311 | `xfdesktop_backdrop_cycler_finalize` | not done |  |
| 333 | `xfdesktop_backdrop_clear_directory_monitor` | not done |  |
| 349 | `xfdesktop_g_file_equal0` | not done |  |
| 360 | `glist_compare_by_file_collate_key` | not done |  |
| 385 | `xfdesktop_backdrop_cycler_update_image_file` | not done |  |
| 412 | `xfdesktop_g_file_compare` | not done |  |
| 423 | `cb_xfdesktop_backdrop_cycler_image_files_changed` | not done |  |
| 517 | `sort_image_list` | not done |  |
| 596 | `list_image_files_in_dir` | not done |  |
| 634 | `xfdesktop_backdrop_cycler_load_image_files` | not done |  |
| 671 | `xfdesktop_backdrop_cycler_choose_next` | done | backdrop/xfdesktop-backdrop-cycler.ts: chooseNext |
| 704 | `xfdesktop_backdrop_cycler_choose_random` | done | backdrop/xfdesktop-backdrop-cycler.ts: chooseRandom |
| 734 | `xfdesktop_backdrop_cycler_choose_chronological` | done | backdrop/xfdesktop-backdrop-cycler.ts: chooseChronological |
| 769 | `xfdesktop_backdrop_cycler_do_cycle` | not done |  |
| 797 | `xfdesktop_backdrop_cycler_remove_backdrop_timer` | not done |  |
| 807 | `xfdesktop_backdrop_cycler_timer` | not done |  |
| 883 | `xfdesktop_backdrop_cycler_set_image_style` | not done |  |
| 907 | `xfdesktop_backdrop_cycler_set_image_filename` | not done |  |
| 961 | `xfdesktop_backdrop_cycler_set_enabled` | not done |  |
| 996 | `xfdesktop_backdrop_cycler_set_period` | not done |  |
| 1021 | `xfdesktop_backdrop_cycler_set_timer` | not done |  |
| 1106 | `xfdesktop_backdrop_cycler_set_random_order` | not done |  |
| 1130 | `xfdesktop_backdrop_cycler_image_filename_changed` | not done |  |
| 1147 | `xfdesktop_backdrop_cycler_new` | not done |  |
| 1161 | `xfdesktop_backdrop_cycler_get_property_prefix` | not done |  |
| 1167 | `xfdesktop_backdrop_cycler_is_enabled` | done | backdrop/xfdesktop-backdrop-cycler.ts: isEnabled |
| 1175 | `xfdesktop_backdrop_cycler_cycle_backdrop` | not done |  |

## src/xfdesktop-backdrop-manager.c (39 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 128 | `monitor_ref` | not done |  |
| 135 | `monitor_unref` | not done |  |
| 146 | `monitor_new` | not done |  |
| 164 | `monitor_get_identifier` | not done |  |
| 170 | `get_or_create_monitor` | not done |  |
| 183 | `monitor_get_from_identifier` | not done |  |
| 199 | `backdrop_free` | not done |  |
| 214 | `render_instance_data_free` | not done |  |
| 225 | `render_data_free` | not done |  |
| 247 | `xfdesktop_backdrop_manager_class_init` | not done |  |
| 284 | `xfdesktop_backdrop_manager_init` | not done |  |
| 291 | `xfdesktop_backdrop_manager_constructed` | not done |  |
| 305 | `xfdesktop_backdrop_manager_set_property` | not done |  |
| 324 | `xfdesktop_backdrop_manager_get_property` | not done |  |
| 343 | `xfdesktop_backdrop_manager_finalize` | not done |  |
| 358 | `build_property_prefix_prefix` | done | backdrop/xfdesktop-backdrop-manager.ts: buildPropertyPrefixPrefix |
| 369 | `build_property_prefix` | not done |  |
| 430 | `fetch_color` | not done |  |
| 448 | `find_workspace_by_number` | not done |  |
| 466 | `parse_property_prefix` | not done |  |
| 514 | `emit_backdrop_changed` | not done |  |
| 542 | `invalidate_backdrops_for_property_prefix` | not done |  |
| 551 | `channel_property_changed` | not done |  |
| 566 | `backdrops_ht_monitor_removed` | not done |  |
| 573 | `compute_spanning_geometry` | not done |  |
| 594 | `screen_monitor_removed` | not done |  |
| 609 | `notify_complete` | not done |  |
| 630 | `backdrop_image_file_changed` | not done |  |
| 681 | `render_finished` | not done |  |
| 752 | `forward_cancellation` | not done |  |
| 758 | `create_video_backdrop` | not done |  |
| 773 | `create_backdrop` | not done |  |
| 856 | `xfdesktop_backdrop_manager_new` | not done |  |
| 864 | `xfdesktop_backdrop_manager_get_image_surface` | not done |  |
| 923 | `get_backdrop_cycler` | not done |  |
| 932 | `xfdesktop_backdrop_manager_can_cycle_backdrop` | not done |  |
| 945 | `xfdesktop_backdrop_manager_cycle_backdrop` | not done |  |
| 960 | `backdrops_ht_invalidate` | not done |  |
| 972 | `xfdesktop_backdrop_manager_monitor_changed` | not done |  |

## src/xfdesktop-backdrop-media.c (14 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 51 | `xfdesktop_backdrop_media_finalize` | not done |  |
| 73 | `xfdesktop_backdrop_media_class_init` | not done |  |
| 79 | `xfdesktop_backdrop_media_init` | not done |  |
| 83 | `xfdesktop_backdrop_media_new_from_image` | not done |  |
| 91 | `xfdesktop_backdrop_media_get_kind` | not done |  |
| 97 | `xfdesktop_backdrop_media_get_image_surface` | not done |  |
| 104 | `xfdesktop_backdrop_media_equal` | not done |  |
| 134 | `xfdesktop_backdrop_media_new_from_video_uri` | not done |  |
| 143 | `xfdesktop_backdrop_media_get_video_uri` | not done |  |
| 150 | `xfdesktop_backdrop_media_video_materialize` | not done |  |
| 216 | `xfdesktop_backdrop_media_video_dematerialize` | not done |  |
| 225 | `xfdesktop_backdrop_media_video_is_materialized` | not done |  |
| 233 | `xfdesktop_backdrop_media_get_video_widget` | not done |  |
| 242 | `xfdesktop_backdrop_media_get_video_playbin` | not done |  |

## src/xfdesktop-backdrop-renderer.c (18 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 71 | `image_data_complete` | not done |  |
| 78 | `image_data_error` | not done |  |
| 113 | `image_data_cancelled` | not done |  |
| 120 | `image_data_free` | not done |  |
| 135 | `create_solid` | not done |  |
| 162 | `fast_pow` | done | backdrop/xfdesktop-backdrop-renderer.ts: fastPow |
| 187 | `decode_gamma` | done | backdrop/xfdesktop-backdrop-renderer.ts: decodeGamma |
| 196 | `encode_gamma` | done | backdrop/xfdesktop-backdrop-renderer.ts: encodeGamma |
| 205 | `round_threshold` | done | backdrop/xfdesktop-backdrop-renderer.ts: roundThreshold |
| 216 | `gen_threshold` | done | backdrop/xfdesktop-backdrop-renderer.ts: randThreshold |
| 221 | `interpolate` | done | backdrop/xfdesktop-backdrop-renderer.ts: createGradient (encoded channel loop) |
| 226 | `create_gradient` | done | backdrop/xfdesktop-backdrop-renderer.ts: createGradient (RGB24 pixel calculation) |
| 286 | `generate_canvas` | not done |  |
| 303 | `loader_closed_cb` | not done |  |
| 505 | `loader_size_prepared_cb` | not done |  |
| 555 | `file_input_stream_ready_cb` | not done |  |
| 587 | `file_ready_cb` | not done |  |
| 612 | `xfdesktop_backdrop_render` | not done |  |

## src/xfdesktop-cell-renderer-icon-label.c (14 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 149 | `xfdesktop_cell_renderer_icon_label_class_init` | not done |  |
| 252 | `xfdesktop_cell_renderer_icon_label_init` | not done |  |
| 271 | `xfdesktop_cell_renderer_icon_label_set_property` | not done |  |
| 335 | `xfdesktop_cell_renderer_icon_label_get_property` | not done |  |
| 397 | `xfdesktop_cell_renderer_icon_label_finalize` | not done |  |
| 411 | `xfdesktop_cell_renderer_icon_label_render` | not done |  |
| 476 | `xfdesktop_cell_renderer_icon_label_get_preferred_width` | not done |  |
| 520 | `xfdesktop_cell_renderer_icon_label_get_preferred_height` | not done |  |
| 554 | `xfdesktop_cell_renderer_icon_label_get_preferred_height_for_width` | not done |  |
| 586 | `xfdesktop_cell_renderer_icon_label_get_preferred_width_for_height` | not done |  |
| 618 | `xfdesktop_cell_renderer_icon_label_get_aligned_area` | not done |  |
| 638 | `get_size` | done | icon-label-geometry.ts: getSize (Pango extents input) |
| 677 | `create_layout` | not done |  |
| 786 | `xfdesktop_cell_renderer_icon_label_new` | not done |  |

## src/xfdesktop-clipboard-manager.c (18 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 144 | `xfdesktop_clipboard_manager_get_type` | not done |  |
| 173 | `xfdesktop_clipboard_manager_class_init` | not done |  |
| 217 | `xfdesktop_clipboard_manager_init` | not done |  |
| 228 | `xfdesktop_clipboard_manager_finalize` | not done |  |
| 258 | `xfdesktop_clipboard_manager_get_property` | not done |  |
| 280 | `xfdesktop_clipboard_manager_file_destroyed` | not done |  |
| 299 | `xfdesktop_clipboard_manager_owner_changed` | not done |  |
| 319 | `xfdesktop_clipboard_manager_contents_received` | not done |  |
| 421 | `xfdesktop_clipboard_manager_targets_received` | not done |  |
| 460 | `xfdesktop_clipboard_manager_get_callback` | not done |  |
| 515 | `xfdesktop_clipboard_manager_clear_callback` | not done |  |
| 540 | `xfdesktop_clipboard_manager_transfer_files` | not done |  |
| 599 | `xfdesktop_clipboard_manager_get_for_display` | not done |  |
| 645 | `xfdesktop_clipboard_manager_has_cutted_file` | not done |  |
| 666 | `xfdesktop_clipboard_manager_copy_files` | not done |  |
| 685 | `xfdesktop_clipboard_manager_cut_files` | not done |  |
| 693 | `xfdesktop_clipboard_manager_get_can_paste` | not done |  |
| 719 | `xfdesktop_clipboard_manager_paste_files` | not done |  |

## src/xfdesktop-file-icon-manager.c (134 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 155 | `monitor_data_for_icon_view` | not done |  |
| 170 | `monitor_data_free` | not done |  |
| 196 | `monitor_configuration_response_data_free` | not done |  |
| 217 | `create_desktop_file_with_position_data_free` | not done |  |
| 234 | `xds_drop_data_free` | not done |  |
| 391 | `xfdesktop_file_icon_manager_class_init` | not done |  |
| 444 | `xfdesktop_file_icon_manager_init` | not done |  |
| 455 | `xfdesktop_file_icon_manager_constructed` | not done |  |
| 575 | `xfdesktop_file_icon_manager_set_property` | not done |  |
| 601 | `xfdesktop_file_icon_manager_get_property` | not done |  |
| 627 | `xfdesktop_file_icon_manager_dispose` | not done |  |
| 665 | `xfdesktop_file_icon_manager_finalize` | not done |  |
| 694 | `toplevel_window_for_monitor_data` | not done |  |
| 703 | `xfdesktop_file_icon_manager_open_icon` | not done |  |
| 715 | `xfdesktop_file_icon_menu_executed` | not done |  |
| 720 | `xfdesktop_file_icon_menu_open_all` | not done |  |
| 725 | `xfdesktop_file_icon_manager_rename` | not done |  |
| 761 | `xfdesktop_file_icon_menu_rename` | not done |  |
| 766 | `xfdesktop_file_icon_manager_delete_selected` | not done |  |
| 793 | `xfdesktop_file_icon_menu_app_info_executed` | not done |  |
| 829 | `xfdesktop_file_icon_menu_open_folder` | not done |  |
| 844 | `xfdesktop_file_icon_menu_open_desktop` | not done |  |
| 857 | `xfdesktop_file_icon_menu_other_app` | not done |  |
| 871 | `xfdesktop_file_icon_menu_set_default_app` | not done |  |
| 885 | `xfdesktop_file_icon_manager_cut_selected_files` | not done |  |
| 895 | `xfdesktop_file_icon_menu_cut` | not done |  |
| 900 | `xfdesktop_file_icon_manager_copy_selected_files` | not done |  |
| 910 | `xfdesktop_file_icon_menu_copy` | not done |  |
| 915 | `xfdesktop_file_icon_menu_trash` | not done |  |
| 920 | `xfdesktop_file_icon_menu_delete` | not done |  |
| 925 | `xfdesktop_file_icon_menu_paste` | not done |  |
| 930 | `xfdesktop_file_icon_manager_paste_into_folder` | not done |  |
| 946 | `xfdesktop_file_icon_menu_paste_into_folder` | not done |  |
| 951 | `xfdesktop_file_icon_menu_arrange_icons` | not done |  |
| 958 | `xfdesktop_file_icon_menu_next_background` | not done |  |
| 965 | `xfdesktop_file_icon_manager_show_selected_properties` | not done |  |
| 981 | `xfdesktop_file_icon_menu_properties` | not done |  |
| 986 | `xfdesktop_file_icon_manager_desktop_properties` | not done |  |
| 999 | `xfdesktop_menu_item_from_app_info` | not done |  |
| 1040 | `xfdesktop_file_icon_menu_free_icon_list_idled` | not done |  |
| 1047 | `xfdesktop_file_icon_menu_free_icon_list` | not done |  |
| 1052 | `desktop_file_created` | not done |  |
| 1086 | `xfdesktop_file_icon_menu_edit_launcher` | not done |  |
| 1121 | `xfdesktop_file_icon_menu_create_launcher` | not done |  |
| 1144 | `xfdesktop_file_icon_manager_create_folder` | not done |  |
| 1162 | `xfdesktop_file_icon_menu_create_folder` | not done |  |
| 1170 | `create_from_template` | not done |  |
| 1189 | `xfdesktop_file_icon_template_item_activated` | not done |  |
| 1197 | `compare_template_files` | not done |  |
| 1219 | `xfdesktop_file_icon_menu_fill_template_menu` | not done |  |
| 1311 | `xfdesktop_menu_create_menu_item_from_thunarx_menu_item` | not done |  |
| 1367 | `xfdesktop_settings_launch` | not done |  |
| 1389 | `update_icon_monitors` | not done |  |
| 1420 | `attach_monitor_model` | not done |  |
| 1432 | `attach_monitor_models` | not done |  |
| 1447 | `maybe_complete_monitor_update` | not done |  |
| 1461 | `request_monitor_update` | not done |  |
| 1467 | `xfdesktop_file_icon_manager_freeze` | not done |  |
| 1474 | `xfdesktop_file_icon_manager_thaw` | not done |  |
| 1484 | `finish_create_icon_view` | not done |  |
| 1558 | `config_chooser_dialog_response` | not done |  |
| 1587 | `monitor_configuration_response_data_free_closure` | not done |  |
| 1592 | `begin_create_icon_view` | not done |  |
| 1698 | `xfdesktop_file_icon_manager_desktop_added` | not done |  |
| 1706 | `xfdesktop_file_icon_manager_desktop_removed` | not done |  |
| 1742 | `xfdesktop_file_icon_manager_get_focused_desktop` | not done |  |
| 1760 | `add_menu_item` | not done |  |
| 1785 | `add_menu_separator` | not done |  |
| 1792 | `xfdesktop_file_icon_manager_get_context_menu` | not done |  |
| 2302 | `xfdesktop_file_icon_manager_activate_icons` | not done |  |
| 2310 | `xfdesktop_file_icon_manager_toggle_cursor_icon` | not done |  |
| 2319 | `xfdesktop_file_icon_manager_select_all_icons` | not done |  |
| 2328 | `xfdesktop_file_icon_manager_unselect_all_icons` | not done |  |
| 2337 | `xfdesktop_file_icon_manager_sort_icons` | not done |  |
| 2361 | `xfdesktop_file_icon_manager_reload` | not done |  |
| 2378 | `xfdesktop_file_icon_manager_get_cached_icon_position` | not done |  |
| 2407 | `update_icon_position` | not done |  |
| 2435 | `clear_icon_position` | not done |  |
| 2443 | `linear_pos` | not done |  |
| 2452 | `xfdesktop_file_icon_manager_start_grid_resize` | not done |  |
| 2520 | `xfdesktop_file_icon_manager_end_grid_resize` | not done |  |
| 2530 | `xfdesktop_file_icon_manager_get_selected_icons` | not done |  |
| 2552 | `find_active_monitor_data` | not done |  |
| 2568 | `file_icon_manager_action_create_folder` | not done |  |
| 2576 | `file_icon_manager_action_create_document` | not done |  |
| 2584 | `file_icon_manager_action_open` | not done |  |
| 2592 | `file_icon_manager_action_open_with_other` | not done |  |
| 2597 | `file_icon_manager_action_open_filesystem` | not done |  |
| 2612 | `file_icon_manager_action_open_home` | not done |  |
| 2627 | `file_icon_manager_action_open_trash` | not done |  |
| 2642 | `file_icon_manager_action_rename` | not done |  |
| 2650 | `file_icon_manager_action_cut` | not done |  |
| 2658 | `file_icon_manager_action_copy` | not done |  |
| 2666 | `file_icon_manager_action_paste` | not done |  |
| 2677 | `file_icon_manager_action_paste_into_folder` | not done |  |
| 2685 | `file_icon_manager_action_trash` | not done |  |
| 2693 | `file_icon_manager_action_delete` | not done |  |
| 2701 | `file_icon_manager_action_empty_trash` | not done |  |
| 2708 | `file_icon_manager_action_toggle_show_hidden` | not done |  |
| 2715 | `file_icon_manager_action_properties` | not done |  |
| 2723 | `file_icon_manager_action_fixup` | not done |  |
| 2792 | `accel_map_changed` | not done |  |
| 2802 | `xfdesktop_file_icon_manager_clipboard_changed` | not done |  |
| 2826 | `icon_is_writable_directory` | not done |  |
| 2835 | `files_are_on_same_filesystem` | not done |  |
| 2843 | `file_is_writable_cached` | not done |  |
| 2864 | `select_drag_action` | not done |  |
| 2993 | `determine_icon_on_drop_dest` | not done |  |
| 3006 | `handle_drag_highlight` | not done |  |
| 3020 | `xfdesktop_file_icon_manager_drag_motion` | not done |  |
| 3088 | `fetch_xds_property` | not done |  |
| 3124 | `update_xds_property` | not done |  |
| 3135 | `handle_files_drop_data` | not done |  |
| 3225 | `handle_xdnd_direct_save_drop_data` | not done |  |
| 3281 | `show_xds_drop_error` | not done |  |
| 3295 | `close_xds_file_ready` | not done |  |
| 3315 | `write_all_xds_data_ready` | not done |  |
| 3335 | `create_xds_file_ready` | not done |  |
| 3359 | `handle_application_octet_stream_drop_data` | not done |  |
| 3412 | `handle_netscape_url_drop_data` | not done |  |
| 3468 | `get_dragged_files_for_icons` | not done |  |
| 3495 | `xfdesktop_file_icon_manager_drag_data_received` | not done |  |
| 3554 | `handle_xdnd_direct_save_drop` | not done |  |
| 3605 | `xfdesktop_file_icon_manager_drag_drop` | not done |  |
| 3655 | `xfdesktop_file_icon_manager_drag_leave` | not done |  |
| 3673 | `xfdesktop_dnd_item` | not done |  |
| 3683 | `xfdesktop_file_icon_manager_drag_drop_ask` | not done |  |
| 3743 | `xfdesktop_file_icon_manager_drag_data_get` | not done |  |
| 3786 | `model_ready` | not done |  |
| 3805 | `model_error` | not done |  |
| 3852 | `model_icon_removed` | not done |  |
| 3860 | `xfdesktop_file_icon_manager_icon_moved` | not done |  |
| 3881 | `xfdesktop_file_icon_manager_activate_selected` | not done |  |
| 3898 | `xfdesktop_file_icon_manager_new` | not done |  |

## src/xfdesktop-file-icon-model-filter.c (12 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 110 | `xfdesktop_file_icon_model_filter_class_init` | not done |  |
| 207 | `xfdesktop_file_icon_model_filter_init` | not done |  |
| 220 | `xfdesktop_file_icon_model_filter_constructed` | not done |  |
| 234 | `xfdesktop_file_icon_model_filter_set_property` | not done |  |
| 302 | `xfdesktop_file_icon_model_filter_get_property` | not done |  |
| 361 | `xfdesktop_file_icon_model_filter_finalize` | not done |  |
| 368 | `xfdesktop_file_icon_model_filter_visible` | done | file-icons/xfdesktop-file-icon-model-filter.ts: visible (parent visibility input) |
| 389 | `is_special_file_visible` | done | file-icons/xfdesktop-file-icon-model-filter.ts: isSpecialFileVisible |
| 404 | `is_volume_visible` | not done |  |
| 474 | `is_regular_file_visible` | done | file-icons/xfdesktop-file-icon-model-filter.ts: isRegularFileVisible |
| 479 | `xfdesktop_file_icon_model_filter_new` | not done |  |
| 497 | `xfdesktop_file_icon_model_filter_get_icon` | not done |  |

## src/xfdesktop-file-icon-model.c (44 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 48 | `add_file_data_free` | not done |  |
| 61 | `changed_file_data_free` | not done |  |
| 200 | `xfdesktop_file_icon_model_class_init` | not done |  |
| 297 | `xfdesktop_file_icon_model_tree_model_init` | not done |  |
| 303 | `xfdesktop_file_icon_model_init` | not done |  |
| 321 | `xfdesktop_file_icon_model_constructed` | not done |  |
| 356 | `xfdesktop_file_icon_model_set_property` | not done |  |
| 387 | `xfdesktop_file_icon_model_get_property` | not done |  |
| 418 | `xfdesktop_file_icon_model_finalize` | not done |  |
| 464 | `xfdesktop_file_icon_model_get_value` | not done | file-icons/xfdesktop-file-icon-model.ts: getValue, getSortPriority tested; monitor position and image provider integration pending |
| 572 | `xfdesktop_file_icon_model_item_free` | not done |  |
| 582 | `check_create_desktop_folder` | not done | Owner worker creates folder; upstream stat/error-dialog semantics require owner wiring |
| 619 | `add_icon` | not done |  |
| 646 | `remove_icon` | not done |  |
| 677 | `add_special_file_icon` | not done |  |
| 685 | `add_volume_icon` | not done |  |
| 700 | `add_mount_icon` | not done |  |
| 715 | `volume_added` | not done |  |
| 723 | `volume_removed` | not done |  |
| 732 | `volume_changed` | not done |  |
| 740 | `mount_added` | not done |  |
| 762 | `mount_removed` | not done |  |
| 777 | `mount_changed` | not done |  |
| 785 | `mount_pre_unmount` | not done |  |
| 802 | `load_removable_media` | not done |  |
| 823 | `queue_thumbnail` | not done |  |
| 837 | `add_regular_icon` | not done |  |
| 854 | `file_info_loaded_for_add` | not done |  |
| 874 | `file_info_loaded_for_change` | not done |  |
| 900 | `file_monitor_changed` | not done |  |
| 1062 | `update_file_info_done` | not done |  |
| 1082 | `update_file_info` | not done |  |
| 1106 | `metadata_update_timer` | not done |  |
| 1116 | `metadata_monitor_changed` | not done |  |
| 1138 | `enumerator_close_done` | not done |  |
| 1143 | `enumerator_files_ready` | not done |  |
| 1219 | `file_enumerator_ready` | not done |  |
| 1247 | `thumbnail_ready` | not done |  |
| 1265 | `xfdesktop_file_icon_model_set_show_thumbnails` | not done |  |
| 1287 | `xfdesktop_file_icon_model_new` | not done |  |
| 1298 | `xfdesktop_file_icon_model_get_icon` | done | file-icons/xfdesktop-file-icon-model.ts: getIcon (stable ID) |
| 1314 | `xfdesktop_file_icon_model_get_icon_for_file` | done | file-icons/xfdesktop-file-icon-model.ts: getIconForFile (canonical URI index) |
| 1326 | `xfdesktop_file_icon_model_get_icon_iter` | done | file-icons/xfdesktop-file-icon-model.ts: getIconIter (stable ID, canonical URI equality) |
| 1338 | `xfdesktop_file_icon_model_reload` | not done | reload publishes complete snapshots, retains previous rows on enumeration/metadata errors and retires image leases; incremental GFileMonitor event semantics pending |

## src/xfdesktop-file-icon.c (23 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 62 | `xfdesktop_file_icon_class_init` | not done |  |
| 84 | `xfdesktop_file_icon_init` | not done |  |
| 87 | `xfdesktop_file_icon_finalize` | not done |  |
| 100 | `xfdesktop_file_icon_set_property` | not done |  |
| 121 | `xfdesktop_file_icon_get_property` | not done |  |
| 140 | `xfdesktop_file_icon_get_identifier` | not done |  |
| 155 | `xfdesktop_file_icon_activate` | not done |  |
| 188 | `xfdesktop_file_icon_peek_file_info` | not done |  |
| 203 | `xfdesktop_file_icon_peek_filesystem_info` | done | file-icons/xfdesktop-file-icon.ts: retained filesystemInfo from guest statfs; absent if unavailable |
| 218 | `xfdesktop_file_icon_peek_file` | not done |  |
| 233 | `xfdesktop_file_icon_update_file_info` | not done |  |
| 247 | `xfdesktop_file_icon_can_rename_file` | not done |  |
| 262 | `xfdesktop_file_icon_can_delete_file` | not done |  |
| 277 | `xfdesktop_file_icon_is_hidden_file` | not done |  |
| 289 | `xfdesktop_file_icon_add_emblems` | not done | Requires authoritative GFileInfo metadata::emblems/access attributes and shared exact compositing (port-vgtk-2) |
| 331 | `xfdesktop_file_icon_invalidate_icon` | not done |  |
| 340 | `xfdesktop_file_icon_has_gicon` | not done |  |
| 347 | `xfdesktop_file_icon_get_gicon` | not done |  |
| 362 | `xfdesktop_file_icon_get_opacity` | done | file-icons/xfdesktop-regular-file-icon.ts and xfdesktop-special-file-icon.ts: default 1.0, volume override out of scope |
| 374 | `xfdesktop_file_icon_sort_key_for_file` | done | file-icons/xfdesktop-file-icon-model.ts: canonical fileUri key (shared owner helper) |
| 381 | `xfdesktop_file_icon_peek_sort_key` | done | file-icons/xfdesktop-file-icon-model.ts: URI index built on publication |
| 409 | `xfdesktop_file_icon_hash` | not done |  |
| 431 | `xfdesktop_file_icon_equal` | done | file-icons/xfdesktop-file-icon-model.ts: canonical URI equality for lookup |

## src/xfdesktop-file-utils.c (78 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 108 | `xfdesktop_file_utils_is_desktop_file` | done | file-utils.ts: isDesktopFile |
| 122 | `xfdesktop_file_utils_file_is_executable` | done | guest MIME alias and subclass graph; 1876 GLib comparisons on frozen guest data, zero mismatches |
| 153 | `xfdesktop_file_utils_format_time_for_display` | done | file-utils.ts: formatTimeForDisplay (C.UTF-8 guest) |
| 204 | `xfdesktop_file_utils_query_key_file` | not done | queryKeyFile preserves comments, translations and source bytes; 129 frozen guest desktop files matched GLib on parse and Name/Icon/Comment lookup; general malformed data and in-flight cancellation remain unverified |
| 242 | `xfdesktop_file_utils_get_display_name` | not done | getDisplayName MIME + localized Name lookup; real GIO display name and UTF-8 edge cases pending |
| 302 | `xfdesktop_file_utils_next_new_file_name` | done | file-utils.ts: nextNewFileName |
| 334 | `xfdesktop_file_utils_file_icon_list_to_file_list` | done | file-utils.ts: fileIconListToFileList |
| 351 | `xfdesktop_file_utils_file_list_from_string` | not done | fileListFromString: local paths, GLib extraction and canonical URI semantics; non-UTF-8 bytes unsupported |
| 368 | `xfdesktop_file_utils_file_list_to_string` | not done | fileListToString: canonical local parse names and control-byte escaping; nonlocal GIO backends unverified |
| 393 | `xfdesktop_file_utils_file_list_to_uri_array` | done | file-utils.ts: fileListToUriArray |
| 410 | `xfdesktop_file_utils_file_list_free` | not done | JS array of path strings owns no external GFile references |
| 420 | `xfdesktop_file_utils_get_fallback_icon` | not done | requires exact GdkPixbuf decode/scale capability; no caller in frozen upstream source |
| 463 | `xfdesktop_file_utils_set_window_cursor` | not done |  |
| 479 | `xfdesktop_file_utils_unset_window_cursor` | not done |  |
| 490 | `xfdesktop_file_utils_change_working_directory` | not done |  |
| 527 | `xfdesktop_file_utils_app_info_launch` | not done |  |
| 575 | `report_open_folders_error` | done | FileOperationError with upstream launch title and text |
| 587 | `xfdesktop_file_utils_open_folders_fallback` | done | file-utils.ts: spawn real xfce-open --launch FileManager for each URI; retain first failure |
| 622 | `show_folders_finished` | done | file-utils.ts: openFolders: fallback on ShowFolders failure; report original failure only if fallback fails |
| 649 | `xfdesktop_file_utils_open_folders` | not done | openFolders: absent proxy fallback, FDO dispatch and callback; multiple fallback-error dialogs not verified |
| 689 | `xfdesktop_file_utils_async_handle_error` | done | asyncFileOperationError; local D-Bus expiration only |
| 708 | `rename_cb` | done | file-utils.ts: finishFileOperation from renameFile |
| 716 | `xfdesktop_file_utils_rename_file` | not done | renameFile: upstream absent proxy branch and signature; dispatch cursor pending |
| 760 | `bulk_rename_cb` | not done |  |
| 768 | `xfdesktop_file_utils_bulk_rename` | done | bulkRename: reference build disables ThunarX; no call, upstream error dialog |
| 824 | `unlink_files_cb` | done | file-utils.ts: finishFileOperation from unlinkFiles |
| 832 | `xfdesktop_file_utils_unlink_files` | not done | unlinkFiles: upstream absent proxy branch and signature; dispatch cursor pending |
| 885 | `trash_files_cb` | done | file-utils.ts: finishFileOperation from trashFiles |
| 893 | `xfdesktop_file_utils_trash_files` | not done | trashFiles: upstream absent proxy branch and signature; dispatch cursor pending |
| 946 | `empty_trash_cb` | done | file-utils.ts: finishFileOperation from emptyTrash |
| 954 | `xfdesktop_file_utils_empty_trash` | not done | emptyTrash: upstream absent proxy branch and signature; dispatch cursor pending |
| 994 | `show_template_creation_error` | done | file-utils.ts: templateCreationError |
| 1015 | `new_empty_file_name` | done | file-utils.ts: newEmptyFileName, used in promptCreate |
| 1023 | `template_create_done` | done | file-utils.ts: createFileFromTemplate completion (copy promise) |
| 1039 | `empty_file_close_done` | not done |  |
| 1057 | `empty_file_create_done` | not done |  |
| 1076 | `xfdesktop_file_utils_create_file_from_template` | not done | exclusive copy/create via real GuestFileSystem and kernel (d31b15a); actual adapter regression passes; live dialog action not rerun |
| 1106 | `folder_create_done` | done | file-utils.ts: folderCreationError and createFolder completion |
| 1134 | `xfdesktop_file_utils_create_folder` | not done | mkdirExclusive via real GuestFileSystem/kernel; existing directory and race regression passes; live dialog action not rerun |
| 1139 | `show_editable_file_create_dialog` | not done |  |
| 1231 | `xfdesktop_file_utils_prompt_for_template_file_name` | not done |  |
| 1293 | `xfdesktop_file_utils_prompt_for_new_folder_name` | not done |  |
| 1324 | `show_properties_fdo_cb` | done | file-utils.ts: finishFileOperation from ShowItemProperties |
| 1334 | `show_properties_cb` | done | file-utils.ts: finishFileOperation from DisplayFileProperties |
| 1342 | `xfdesktop_file_utils_show_properties_dialog` | not done | showPropertiesDialog: single XFCE proxy or FDO fallback; dispatch cursor pending |
| 1411 | `launch_cb` | done | file-utils.ts: finishFileOperation from launch |
| 1419 | `xfdesktop_file_utils_launch` | not done | launch: upstream absent proxy branch and signature; dispatch cursor pending |
| 1472 | `execute_finished_cb` | done | file-utils.ts: execute: launch error includes escaped URI basename |
| 1506 | `xfdesktop_file_utils_execute` | not done | execute: raw fallback cwd, explicit URI cwd, URI arguments, absent proxy error; real service unverified |
| 1615 | `display_chooser_cb` | done | file-utils.ts: finishFileOperation from displayAppChooserDialog |
| 1623 | `xfdesktop_file_utils_display_app_chooser_dialog` | not done | displayAppChooserDialog: both preselect modes and absent proxy error; dispatch cursor pending |
| 1675 | `xfdesktop_file_utils_build_transfer_file_lists` | not done | buildTransferFileLists: decoded local/URI basenames and ordering; general nonlocal child semantics unverified |
| 1721 | `transfer_files_cb` | done | file-utils.ts: transferFiles: error callback including timeout |
| 1744 | `xfdesktop_file_utils_transfer_files` | not done | transferFiles: move/copy/link signatures and absent proxy error; real service unverified |
| 1812 | `create_desktop_file_data_free` | not done |  |
| 1821 | `create_desktop_file_stdout_data_ready` | not done |  |
| 1866 | `xfdesktop_file_utils_create_desktop_file` | not done | real argv with --print-saved-uri, name/command/url/display branches and launch error; actual shared Launcher.spawnCapture consumer, cancellation and saved-URI placement implemented (63bfd6ca); live editor invocation unverified |
| 1972 | `xfdesktop_file_utils_dbus_init` | not done | init: three asynchronously activated bus proxies; shared connection retained; real-session wire timing not verified |
| 2029 | `xfdesktop_file_utils_peek_trash_proxy` | not done | peekProxy: Trash interface readiness, independent of name ownership |
| 2035 | `xfdesktop_file_utils_peek_filemanager_proxy` | not done | peekProxy: FileManager interface readiness |
| 2041 | `xfdesktop_file_utils_peek_filemanager_fdo_proxy` | not done | peekProxy: FileManager1 interface readiness |
| 2048 | `xfdesktop_file_utils_peek_thunar_proxy` | not done |  |
| 2054 | `xfdesktop_file_utils_peek_thunar_proxy` | not done | frozen build has no ThunarX proxy; bulkRename reports upstream error |
| 2061 | `xfdesktop_file_utils_trash_proxy_new_cb` | not done | init completion sets Trash readiness only for current generation |
| 2068 | `xfdesktop_file_utils_file_manager_proxy_new_cb` | not done | init completion sets FileManager readiness only for current generation |
| 2075 | `xfdesktop_file_utils_file_manager_fdo_proxy_new_cb` | not done | init completion sets FileManager1 readiness only for current generation |
| 2084 | `xfdesktop_file_utils_thunar_proxy_new_cb` | not done |  |
| 2093 | `xfdesktop_file_utils_dbus_cleanup` | not done | cleanup reference count and pending-generation invalidation; bus owned by host |
| 2118 | `xfdesktop_thunarx_file_info_get_name` | not done |  |
| 2127 | `xfdesktop_thunarx_file_info_get_uri` | not done |  |
| 2136 | `xfdesktop_thunarx_file_info_get_parent_uri` | not done |  |
| 2154 | `xfdesktop_thunarx_file_info_get_uri_scheme_file` | not done |  |
| 2163 | `xfdesktop_thunarx_file_info_get_mime_type` | not done |  |
| 2172 | `xfdesktop_thunarx_file_info_has_mime_type` | not done |  |
| 2187 | `xfdesktop_thunarx_file_info_is_directory` | not done |  |
| 2196 | `xfdesktop_thunarx_file_info_get_file_info` | not done |  |
| 2204 | `xfdesktop_thunarx_file_info_get_filesystem_info` | not done |  |
| 2212 | `xfdesktop_thunarx_file_info_get_location` | not done |  |

## src/xfdesktop-icon-position-configs.c (33 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 137 | `state_str` | not done |  |
| 179 | `libyaml_strerror` | not done |  |
| 205 | `compare_configs_by_level` | done | icon-positions.ts: compareConfigsByLevel |
| 213 | `compare_candidates` | done | icon-positions.ts: compareCandidates |
| 229 | `xfdesktop_icon_position_monitor_free` | not done |  |
| 237 | `xfdesktop_icon_position_config_new_internal` | done | icon-positions.ts: newInternal |
| 248 | `save_icons` | not done |  |
| 504 | `save_icons_idled` | not done |  |
| 518 | `schedule_save` | done | icon-position-store.ts: scheduleSave, one pending timer |
| 525 | `scalar_equal` | not done |  |
| 532 | `scalar_to_str` | not done |  |
| 540 | `scalar_to_int` | not done |  |
| 569 | `scalar_to_uint` | not done |  |
| 598 | `scalar_to_uint64` | not done |  |
| 627 | `validate_position_config` | not done |  |
| 636 | `validate_monitor_config` | not done |  |
| 653 | `validate_position` | not done |  |
| 664 | `xfdesktop_icon_position_configs_new` | not done |  |
| 675 | `xfdesktop_icon_position_configs_load` | not done | icon-position-store.ts and icon-position-yaml.ts: protected invalid backups and fixture round trip tested; full libyaml scalar/event parity pending |
| 1151 | `xfdesktop_icon_position_configs_lookup` | done | icon-positions.ts: lookup |
| 1194 | `xfdesktop_icon_position_configs_remove_icon` | done | icon-positions.ts: removeIcon |
| 1208 | `xfdesktop_icon_position_configs_remove_icon_from_all` | done | icon-positions.ts: removeIconFromAll |
| 1220 | `xfdesktop_icon_position_configs_set_icon_position` | done | icon-positions.ts: setIconPosition |
| 1255 | `xfdesktop_icon_position_configs_add_monitor` | done | icon-positions.ts: addMonitor |
| 1349 | `xfdesktop_icon_position_configs_assign_monitor` | done | icon-positions.ts: assignMonitor |
| 1374 | `xfdesktop_icon_position_configs_unassign_monitor` | done | icon-positions.ts: unassignMonitor |
| 1391 | `xfdesktop_icon_position_configs_delete_config` | done | icon-positions.ts: deleteConfig |
| 1404 | `xfdesktop_icon_position_configs_save` | done | icon-position-store.ts: save writes even clean; atomic replacement, unsigned unplaced sentinel round trip tested |
| 1411 | `xfdesktop_icon_position_configs_free` | not done |  |
| 1431 | `xfdesktop_icon_position_config_new` | done | icon-positions.ts: newPositionConfig |
| 1437 | `_xfdesktop_icon_position_config_set_icon_position` | done | icon-positions.ts: setIconPosition (free function) |
| 1456 | `xfdesktop_icon_position_config_get_monitor_display_names` | done | icon-positions.ts: getMonitorDisplayNames |
| 1469 | `xfdesktop_icon_position_config_free` | not done |  |

## src/xfdesktop-icon-position-migration.c (5 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 34 | `already_migrated` | done | icon-position-store.ts: alreadyMigrated |
| 43 | `mark_migrated` | done | icon-position-store.ts: markMigrated |
| 60 | `get_full_workarea_geom` | done | icon-position-store.ts: getFullWorkareaGeom |
| 80 | `get_icon_view_geometry` | not done | gridGeometryForMetrics accepts style metrics; worker wiring pending |
| 107 | `xfdesktop_icon_positions_try_migrate` | not done | icon-position-store.ts: null timestamp comparison, shared XfceRc parser, locale and integer edge cases tested; owner guest locale wiring pending |

## src/xfdesktop-icon-view-holder.c (14 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 51 | `xfdesktop_icon_view_holder_class_init` | not done |  |
| 58 | `xfdesktop_icon_view_holder_init` | not done |  |
| 61 | `xfdesktop_icon_view_holder_finalize` | not done |  |
| 73 | `update_x11_icon_view_geometry` | not done |  |
| 94 | `desktop_monitor_changed` | not done |  |
| 123 | `init_for_x11` | not done |  |
| 145 | `forward_button_to_desktop` | not done |  |
| 154 | `forward_popup_menu_to_desktop` | not done |  |
| 162 | `forward_enter_leave_to_desktop` | not done |  |
| 173 | `init_for_wayland` | not done |  |
| 210 | `xfdesktop_icon_view_holder_new` | not done |  |
| 253 | `xfdesktop_icon_view_holder_get_desktop` | not done |  |
| 259 | `xfdesktop_icon_view_holder_get_icon_view` | not done |  |
| 265 | `xfdesktop_icon_view_holder_get_menu_parent` | not done |  |

## src/xfdesktop-icon-view-manager.c (28 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 89 | `xfdesktop_icon_view_manager_class_init` | not done |  |
| 158 | `xfdesktop_icon_view_manager_init` | not done |  |
| 166 | `xfdesktop_icon_view_manager_constructed` | not done |  |
| 191 | `xfdesktop_icon_view_manager_set_property` | not done |  |
| 236 | `xfdesktop_icon_view_manager_get_property` | not done |  |
| 279 | `xfdesktop_icon_view_manager_finalize` | not done |  |
| 299 | `xfdesktop_icon_view_manager_set_show_icons_on_primary` | not done |  |
| 311 | `icon_view_action_activate` | not done |  |
| 316 | `icon_view_action_toggle_cursor` | not done |  |
| 321 | `icon_view_action_select_all` | not done |  |
| 329 | `icon_view_action_unselect_all` | not done |  |
| 334 | `icon_view_action_arrange_icons` | not done |  |
| 341 | `icon_view_action_fixup` | not done |  |
| 370 | `accel_map_changed` | not done |  |
| 381 | `xfdesktop_icon_view_manager_get_screen` | not done |  |
| 387 | `xfdesktop_icon_view_manager_get_desktops` | not done |  |
| 394 | `xfdesktop_icon_view_manager_get_channel` | not done |  |
| 401 | `xfdesktop_icon_view_manager_get_backdrop_manager` | not done |  |
| 407 | `xfdesktop_icon_view_manager_get_accel_group` | not done |  |
| 413 | `xfdesktop_icon_view_manager_get_show_icons_on_primary` | not done |  |
| 420 | `xfdesktop_icon_view_manager_desktop_added` | not done |  |
| 434 | `xfdesktop_icon_view_manager_desktop_removed` | not done |  |
| 448 | `xfdesktop_icon_view_manager_get_focused_desktop` | not done |  |
| 454 | `xfdesktop_icon_view_manager_get_context_menu` | not done |  |
| 473 | `xfdesktop_icon_view_manager_sort_icons` | not done |  |
| 539 | `xfdesktop_icon_view_manager_reload` | not done |  |
| 548 | `xfdesktop_icon_view_manager_freeze` | not done |  |
| 557 | `xfdesktop_icon_view_manager_thaw` | not done |  |

## src/xfdesktop-icon-view-model.c (22 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 74 | `xfdesktop_icon_view_model_class_init` | not done |  |
| 82 | `xfdesktop_icon_view_model_tree_model_init` | not done |  |
| 99 | `xfdesktop_icon_view_model_init` | not done |  |
| 109 | `xfdesktop_icon_view_model_finalize` | not done |  |
| 127 | `xfdesktop_icon_view_model_get_flags` | not done |  |
| 133 | `xfdesktop_icon_view_model_get_n_columns` | not done |  |
| 139 | `xfdesktop_icon_view_model_get_column_type` | not done |  |
| 167 | `xfdesktop_icon_view_model_get_iter` | not done |  |
| 188 | `xfdesktop_icon_view_model_get_path` | not done |  |
| 207 | `xfdesktop_icon_view_model_iter_previous` | not done |  |
| 224 | `xfdesktop_icon_view_model_iter_next` | not done |  |
| 241 | `xfdesktop_icon_view_model_iter_parent` | not done |  |
| 250 | `xfdesktop_icon_view_model_iter_has_child` | not done |  |
| 257 | `xfdesktop_icon_view_model_iter_n_children` | not done |  |
| 272 | `xfdesktop_icon_view_model_iter_children` | not done |  |
| 292 | `xfdesktop_icon_view_model_iter_nth_child` | not done |  |
| 317 | `xfdesktop_icon_view_model_append` | not done |  |
| 354 | `xfdesktop_icon_view_model_remove` | not done |  |
| 380 | `xfdesktop_icon_view_model_changed` | not done |  |
| 405 | `xfdesktop_icon_view_model_get_model_item` | not done |  |
| 418 | `xfdesktop_icon_view_model_get_iter_for_key` | not done |  |
| 443 | `xfdesktop_icon_view_model_clear` | not done |  |

## src/xfdesktop-icon-view.c (154 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 164 | `view_item_new` | not done |  |
| 198 | `view_item_get_iter` | not done |  |
| 222 | `view_item_get_path` | not done |  |
| 235 | `view_item_free` | not done |  |
| 255 | `sort_item_new` | not done |  |
| 268 | `sort_item_compare` | done | `icon-view.ts` compareIconLabels (guest C.UTF-8) |
| 284 | `sort_item_free` | not done |  |
| 293 | `int_compare` | not done |  |
| 620 | `xfdesktop_icon_view_class_init` | not done |  |
| 980 | `xfdesktop_icon_view_init` | not done |  |
| 1051 | `xfdesktop_icon_view_constructed` | not done |  |
| 1098 | `xfdesktop_icon_view_dispose` | not done |  |
| 1126 | `xfdesktop_icon_view_finalize` | not done |  |
| 1148 | `xfdesktop_icon_view_set_property` | not done |  |
| 1259 | `xfdesktop_icon_view_get_property` | not done |  |
| 1378 | `xfdesktop_icon_view_invalidate_all` | not done |  |
| 1387 | `xfdesktop_icon_view_invalidate_pixbuf_cache` | not done |  |
| 1400 | `xfdesktop_icon_view_add_move_binding` | not done |  |
| 1432 | `xfdesktop_icon_view_clear_drag_event` | not done |  |
| 1451 | `context_menu_drag_timeout` | not done |  |
| 1484 | `context_menu_drag_timeout_destroy` | not done |  |
| 1491 | `xfdesktop_icon_view_set_cursor` | not done |  |
| 1500 | `update_item_under_pointer` | not done |  |
| 1536 | `xfdesktop_icon_view_button_press` | not done |  |
| 1695 | `xfdesktop_icon_view_button_release` | not done |  |
| 1759 | `xfdesktop_icon_view_cancel_keyboard_navigation` | not done |  |
| 1774 | `keyboard_navigation_timeout` | not done |  |
| 1782 | `xfdesktop_icon_view_keyboard_navigate` | not done | icon-selection.ts: sparse-grid navigation, search and invalid label handling tested; exact GLib collation and event parity pending |
| 1856 | `xfdesktop_icon_view_key_press` | not done |  |
| 1894 | `xfdesktop_icon_view_focus_in` | not done |  |
| 1908 | `xfdesktop_icon_view_focus_out` | not done |  |
| 1927 | `xfdesktop_icon_view_maybe_begin_drag` | not done |  |
| 1968 | `xfdesktop_icon_view_show_tooltip` | not done |  |
| 2049 | `xfdesktop_icon_view_xfconf_tooltip_icon_size_changed` | not done |  |
| 2058 | `xfdesktop_icon_view_motion_notify` | not done | icon-selection.ts: inclusive grow/shrink rubber band model tested; owner motion event and actual image/label rectangles pending |
| 2178 | `xfdesktop_icon_view_leave_notify` | not done |  |
| 2198 | `xfdesktop_icon_view_get_surface_for_item` | not done | Exact GdkPixbuf scaling/compositing and Pango geometry pending (port-vgtk-2 and shared TS Pango) |
| 2309 | `xfdesktop_icon_view_drag_begin` | not done |  |
| 2331 | `free_dragged_icons` | not done |  |
| 2336 | `xfdesktop_icon_view_drag_data_get` | not done |  |
| 2385 | `xfdesktop_icon_view_drag_motion` | not done |  |
| 2438 | `xfdesktop_icon_view_drag_leave` | not done |  |
| 2445 | `grid_layout_bytes` | not done |  |
| 2454 | `xfdesktop_icon_view_drag_drop` | not done |  |
| 2502 | `xfdesktop_icon_view_drag_data_received` | not done | icon-view.ts: planIconDrop two-pass placement tested; owner drag event and action wiring pending (port-xfdesktop) |
| 2632 | `xfdesktop_icon_view_sort_icons` | not done | `icon-view.ts` sortIcons: priority buckets, label ordering and placement tested; worker arrange wiring pending |
| 2702 | `xfdesktop_icon_view_icon_theme_changed` | not done |  |
| 2708 | `xfdesktop_icon_view_style_updated` | not done |  |
| 2775 | `scale_factor_changed_cb` | not done |  |
| 2786 | `xfdesktop_icon_view_size_allocate` | not done |  |
| 2809 | `xfdesktop_icon_view_realize` | not done |  |
| 2839 | `xfdesktop_icon_view_unrealize` | not done |  |
| 2869 | `xfdesktop_icon_view_shift_to_slot_area` | done | icon-view.ts: shiftToSlotArea, grid bounds and fractional coordinate truncation tested |
| 2886 | `xfdesktop_icon_view_place_item` | not done |  |
| 2920 | `xfdesktop_icon_view_place_item_in_grid_at` | not done |  |
| 2935 | `xfdesktop_icon_view_place_item_at` | not done |  |
| 2962 | `xfdesktop_icon_view_unplace_item` | not done |  |
| 3006 | `xfdesktop_icon_view_set_cell_properties` | not done |  |
| 3037 | `xfdesktop_icon_view_unset_cell_properties` | not done |  |
| 3048 | `xfdesktop_icon_view_update_item_extents` | not done | Exact Pango metrics and rendered image extents pending |
| 3100 | `update_icon_surface_for_state` | not done | Exact shared scalePixbuf and state compositing pending (port-vgtk-2) |
| 3175 | `xfdesktop_icon_view_draw_item_cell` | not done | Exact Pango layout and scalePixbuf/state compositing pending |
| 3232 | `xfdesktop_icon_view_draw_item` | not done |  |
| 3299 | `xfdesktop_icon_view_draw` | not done |  |
| 3397 | `xfdesktop_icon_view_select_between` | done | icon-selection.ts: selectBetween |
| 3437 | `xfdesktop_icon_view_find_first_icon` | done | icon-selection.ts: moveCursor (row-major first) |
| 3456 | `xfdesktop_icon_view_find_last_icon` | done | icon-selection.ts: moveCursor (row-major last) |
| 3475 | `xfdesktop_icon_view_move_cursor_direction` | done | icon-selection.ts: moveCursor (directional traversal) |
| 3566 | `xfdesktop_icon_view_move_cursor_begin_end` | done | icon-selection.ts: moveCursor (first/last) |
| 3602 | `xfdesktop_icon_view_move_cursor` | not done |  |
| 3642 | `xfdesktop_icon_view_temp_unplace_items` | not done |  |
| 3653 | `xfdesktop_icon_view_place_items` | not done |  |
| 3686 | `_xfdesktop_icon_view_build_grid_params` | done | icon-view.ts: buildGridParams |
| 3718 | `xfdesktop_icon_view_size_grid` | not done | icon-view.ts: sizeGrid tested for spacing, shrink and remapping; persistent view wiring pending (port-xfdesktop) |
| 3791 | `xfdesktop_icon_view_queue_draw_item` | not done |  |
| 3815 | `xfdesktop_icon_view_invalidate_item` | not done |  |
| 3834 | `xfdesktop_icon_view_invalidate_item_text` | not done |  |
| 3849 | `xfdesktop_icon_view_select_item_internal` | done | icon-selection.ts: selectItem, placed item and single selection |
| 3874 | `xfdesktop_icon_view_unselect_item_internal` | done | icon-selection.ts: unselectItem |
| 3891 | `next_pos` | done | icon-view.ts: nextPos |
| 3976 | `xfdesktop_icon_view_get_next_free_grid_position_for_grid` | done | icon-view.ts: getNextFreeGridPosition |
| 4004 | `xfdesktop_icon_view_get_next_free_grid_position` | done | icon-view.ts: getNextFreeGridPosition |
| 4019 | `xfdesktop_icon_view_item_in_grid_slot` | done | icon-view.ts: itemInGridSlot |
| 4029 | `xfdesktop_icon_view_item_in_slot` | done | icon-view.ts: itemInGridSlot |
| 4034 | `xfdesktop_check_icon_clicked` | not done |  |
| 4044 | `xfdesktop_icon_view_populate_items` | not done |  |
| 4077 | `xfdesktop_icon_view_connect_model_signals` | not done |  |
| 4089 | `xfdesktop_icon_view_disconnect_model_signals` | not done |  |
| 4105 | `xfdesktop_icon_view_model_row_inserted` | not done |  |
| 4125 | `xfdesktop_icon_view_model_row_changed` | not done |  |
| 4155 | `xfdesktop_icon_view_model_row_deleted` | not done |  |
| 4175 | `xfdesktop_icon_view_clear_grid_layout` | not done |  |
| 4184 | `xfdesktop_icon_view_items_free` | not done |  |
| 4203 | `xfdesktop_icon_view_get_icon_drag_info` | not done |  |
| 4208 | `xfdesktop_icon_view_get_icon_drag_target` | not done |  |
| 4213 | `xfdesktop_icon_view_new` | not done |  |
| 4221 | `xfdesktop_icon_view_new_with_model` | not done |  |
| 4232 | `xfdesktop_icon_view_validate_column_type` | not done |  |
| 4253 | `xfdesktop_icon_view_set_model` | not done |  |
| 4295 | `xfdesktop_icon_view_get_model` | not done |  |
| 4302 | `xfdesktop_icon_view_set_column` | not done |  |
| 4329 | `xfdesktop_icon_view_set_pixbuf_column` | not done |  |
| 4346 | `xfdesktop_icon_view_set_icon_opacity_column` | not done |  |
| 4361 | `xfdesktop_icon_view_set_text_column` | not done |  |
| 4378 | `xfdesktop_icon_view_set_search_column` | not done |  |
| 4385 | `xfdesktop_icon_view_set_sort_priority_column` | not done |  |
| 4392 | `xfdesktop_icon_view_set_tooltip_icon_column` | not done |  |
| 4399 | `xfdesktop_icon_view_set_tooltip_text_column` | not done |  |
| 4406 | `xfdesktop_icon_view_set_row_column` | not done |  |
| 4413 | `xfdesktop_icon_view_set_col_column` | not done |  |
| 4420 | `xfdesktop_icon_view_set_selection_mode` | not done | icon-selection.ts: setSelectionMode, window-mode view wiring pending |
| 4464 | `xfdesktop_icon_view_get_selection_mode` | done | icon-selection.ts: getSelectionMode |
| 4473 | `xfdesktop_icon_view_enable_drag_source` | not done |  |
| 4498 | `xfdesktop_icon_view_enable_drag_dest` | not done |  |
| 4522 | `xfdesktop_icon_view_unset_drag_source` | not done |  |
| 4537 | `xfdesktop_icon_view_unset_drag_dest` | not done |  |
| 4552 | `xfdesktop_icon_view_draw_highlight` | not done |  |
| 4571 | `xfdesktop_icon_view_unset_highlight` | not done |  |
| 4590 | `xfdesktop_icon_view_get_drag_dest_targets` | not done |  |
| 4596 | `xfdesktop_icon_view_widget_coords_to_item_internal` | done | icon-view.ts: widgetCoordsToItem |
| 4611 | `xfdesktop_icon_view_widget_coords_to_item` | not done |  |
| 4630 | `xfdesktop_icon_view_widget_coords_to_slot_coords` | done | icon-view.ts: widgetCoordsToSlotCoords |
| 4654 | `xfdesktop_icon_view_slot_coords_to_widget_coords` | done | icon-view.ts: slotCoordsToWidgetCoords |
| 4678 | `xfdesktop_icon_view_get_cursor` | done | icon-selection.ts: getCursor |
| 4702 | `xfdesktop_icon_view_get_selected_items` | done | icon-selection.ts: getSelectedItems, upstream newest-first order; owner event wiring pending |
| 4720 | `xfdesktop_icon_view_find_item` | not done |  |
| 4738 | `xfdesktop_icon_view_select_item` | not done |  |
| 4754 | `xfdesktop_icon_view_toggle_cursor` | not done |  |
| 4767 | `xfdesktop_icon_view_select_all` | done | icon-selection.ts: selectAll |
| 4786 | `xfdesktop_icon_view_unselect_item` | not done |  |
| 4802 | `xfdesktop_icon_view_unselect_all` | done | icon-selection.ts: unselectAll |
| 4822 | `xfdesktop_icon_view_set_item_sensitive` | not done |  |
| 4841 | `xfdesktop_icon_view_set_icon_size` | not done |  |
| 4863 | `xfdesktop_icon_view_get_icon_size` | not done |  |
| 4870 | `xfdesktop_icon_view_set_font_size` | not done |  |
| 4894 | `xfdesktop_icon_view_get_font_size` | not done |  |
| 4901 | `xfdesktop_icon_view_set_use_font_size` | not done |  |
| 4925 | `xfdesktop_icon_view_set_center_text` | not done |  |
| 4953 | `insert_icon_label_fg_color_attrs` | not done |  |
| 4984 | `xfdesktop_icon_view_set_icon_label_fg_color` | not done |  |
| 5009 | `remove_fg_color_attrs` | not done |  |
| 5015 | `xfdesktop_icon_view_set_use_icon_label_fg_color` | not done |  |
| 5049 | `remove_label_bg_style_provider` | not done |  |
| 5058 | `add_label_bg_style_provider` | not done |  |
| 5084 | `xfdesktop_icon_view_set_icon_label_bg_color` | not done |  |
| 5110 | `xfdesktop_icon_view_set_use_icon_label_bg_color` | not done |  |
| 5132 | `xfdesktop_icon_view_get_single_click` | not done |  |
| 5140 | `xfdesktop_icon_view_set_single_click` | not done |  |
| 5165 | `xfdesktop_icon_view_set_single_click_underline_hover` | not done |  |
| 5191 | `xfdesktop_icon_view_set_gravity` | not done |  |
| 5206 | `xfdesktop_icon_view_set_show_tooltips` | not done |  |
| 5220 | `xfdesktop_icon_view_get_tooltip_icon_size` | not done |  |
| 5236 | `find_slot_for_coords` | done | icon-view.ts: findSlotForCoords |
| 5245 | `xfdesktop_icon_view_grid_geometry_for_metrics` | not done | icon-view.ts: gridGeometryForMetrics; live style metrics pending |

## src/xfdesktop-icon.c (16 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 57 | `xfdesktop_icon_class_init` | not done |  |
| 91 | `xfdesktop_icon_init` | not done |  |
| 99 | `xfdesktop_icon_finalize` | not done |  |
| 107 | `xfdesktop_icon_set_monitor` | not done |  |
| 121 | `xfdesktop_icon_get_monitor` | not done |  |
| 127 | `xfdesktop_icon_set_position` | not done |  |
| 146 | `xfdesktop_icon_get_position` | not done |  |
| 164 | `xfdesktop_icon_peek_label` | not done |  |
| 177 | `xfdesktop_icon_peek_identifier` | not done |  |
| 193 | `xfdesktop_icon_peek_tooltip` | not done |  |
| 225 | `xfdesktop_icon_set_thumbnail_file` | not done |  |
| 241 | `xfdesktop_icon_activate` | not done |  |
| 260 | `xfdesktop_icon_populate_context_menu` | not done |  |
| 278 | `xfdesktop_icon_pixbuf_changed` | not done |  |
| 285 | `xfdesktop_icon_label_changed` | not done |  |
| 292 | `xfdesktop_icon_position_changed` | not done |  |

## src/xfdesktop-notify.c (15 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 41 | `xfdesktop_notify_init` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 63 | `icon_name_for_gicon` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 85 | `show_notification` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 114 | `file_info_loaded_for_unmount` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 165 | `xfdesktop_notify_unmount` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 182 | `xfdesktop_notify_unmount_finish` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 225 | `do_notify_eject` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 259 | `file_info_loaded_for_eject_mount` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 285 | `xfdesktop_notify_eject_mount` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 311 | `file_info_loaded_for_eject_volume` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 337 | `xfdesktop_notify_eject_volume` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 378 | `eject_finish_handle_notification` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 406 | `xfdesktop_notify_eject_mount_finish` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 420 | `xfdesktop_notify_eject_volume_finish` | not done (out of scope) | notifications disabled in wasm xfdesktop build |
| 436 | `xfdesktop_notify_uninit` | not done (out of scope) | notifications disabled in wasm xfdesktop build |

## src/xfdesktop-regular-file-icon.c (26 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 165 | `xfdesktop_regular_file_icon_class_init` | not done |  |
| 263 | `xfdesktop_regular_file_icon_init` | not done |  |
| 276 | `xfdesktop_regular_file_icon_constructed` | not done |  |
| 340 | `xfdesktop_regular_file_icon_set_property` | not done |  |
| 427 | `xfdesktop_regular_file_icon_get_property` | not done |  |
| 478 | `xfdesktop_regular_file_icon_finalize` | not done |  |
| 508 | `xfdesktop_regular_file_icon_tfi_init` | not done |  |
| 524 | `xfdesktop_regular_file_icon_delete_thumbnail_file` | not done |  |
| 541 | `xfdesktop_regular_file_icon_set_thumbnail_file` | not done |  |
| 563 | `xfdesktop_check_file_is_valid` | not done | Requires GdkPixbuf image-header probe from shared provider (port-vgtk-2) |
| 576 | `is_folder_icon` | not done |  |
| 596 | `xfdesktop_load_icon_location_from_folder` | not done | Folder-cover precedence requires GdkPixbuf header probe and scalePixbuf (port-vgtk-2) |
| 617 | `xfdesktop_load_icon_from_desktop_file` | not done | Absolute file, exact/suffix theme and pixmaps precedence tested; full GIcon provider and rendering parity pending |
| 729 | `xfdesktop_regular_file_icon_get_gicon` | not done | Requires standard::icon, access/emblem metadata, folder-cover probe and shared scalePixbuf/compositing (port-vgtk-2) |
| 835 | `xfdesktop_regular_file_icon_peek_label` | not done |  |
| 845 | `xfdesktop_regular_file_icon_peek_tooltip` | not done | Null mtime Unknown, guest MIME aliases and descriptions, C-locale size and XfceRc locale lookup tested; translated strings and full GFileInfo provider pending |
| 921 | `xfdesktop_regular_file_can_write_parent` | not done | Requires guest access::can-write metadata (port-vgtk-2) |
| 953 | `xfdesktop_regular_file_icon_is_hidden_file` | done | file-icons/xfdesktop-regular-file-icon.ts: hidden field |
| 958 | `xfdesktop_regular_file_icon_peek_file_info` | not done |  |
| 965 | `xfdesktop_regular_file_icon_peek_filesystem_info` | done | file-icons/xfdesktop-regular-file-icon.ts: retained guest statfs metadata |
| 972 | `xfdesktop_regular_file_icon_peek_file` | not done |  |
| 979 | `xfdesktop_regular_file_icon_update_file_info` | not done |  |
| 1032 | `cb_folder_contents_changed` | not done |  |
| 1085 | `is_desktop_file_hidden` | not done | file-icons/xfce-rc.ts shared parser, locale and desktop entry visibility tested; byte edge cases pending |
| 1117 | `is_file_hidden` | not done | file-icons/xfdesktop-regular-file-icon.ts: isFileHidden (backup suffix, guest GFileInfo backup field pending) |
| 1141 | `xfdesktop_regular_file_icon_new` | not done |  |

## src/xfdesktop-special-file-icon.c (25 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 104 | `xfdesktop_special_file_icon_class_init` | not done |  |
| 123 | `xfdesktop_special_file_icon_init` | not done |  |
| 126 | `xfdesktop_special_file_icon_finalize` | not done |  |
| 163 | `xfdesktop_special_file_icon_tfi_get_uri_scheme` | not done |  |
| 174 | `xfdesktop_special_file_icon_tfi_init` | not done |  |
| 191 | `xfdesktop_special_file_icon_get_gicon` | not done |  |
| 264 | `xfdesktop_special_file_icon_peek_label` | not done |  |
| 280 | `xfdesktop_special_file_icon_peek_tooltip` | not done | Home/filesystem null mtime Unknown and metadata tested; authoritative trash item count pending |
| 336 | `xfdesktop_special_file_icon_trash_open` | not done |  |
| 353 | `xfdesktop_special_file_icon_trash_empty` | not done |  |
| 363 | `xfdesktop_special_file_icon_populate_context_menu` | not done |  |
| 403 | `xfdesktop_special_file_icon_peek_file_info` | not done |  |
| 410 | `xfdesktop_special_file_icon_peek_filesystem_info` | not done | Home and filesystem retain guest statfs; trash metadata provider pending |
| 417 | `xfdesktop_special_file_icon_peek_file` | not done |  |
| 424 | `xfdesktop_special_file_icon_changed` | not done |  |
| 444 | `child_file_enumerator_close_done` | not done |  |
| 450 | `child_files_ready` | not done |  |
| 492 | `child_enumerator_ready` | not done |  |
| 518 | `xfdesktop_special_file_icon_update_trash_count` | not done |  |
| 550 | `filesystem_info_loaded` | not done |  |
| 579 | `file_info_loaded` | not done |  |
| 607 | `start_metadata_update` | not done |  |
| 631 | `xfdesktop_special_file_icon_file_for_type` | not done |  |
| 646 | `xfdesktop_special_file_icon_new` | not done |  |
| 673 | `xfdesktop_special_file_icon_get_icon_type` | not done |  |

## src/xfdesktop-volume-icon.c (41 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 127 | `xfdesktop_volume_icon_class_init` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 154 | `xfdesktop_volume_icon_init` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 157 | `xfdesktop_volume_icon_finalize` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 196 | `xfdesktop_volume_icon_tfi_init` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 213 | `xfdesktop_volume_icon_is_mounted` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 220 | `xfdesktop_volume_icon_get_gicon` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 244 | `xfdesktop_volume_icon_get_opacity` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 249 | `xfdesktop_volume_icon_peek_label` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 269 | `xfdesktop_volume_icon_get_identifier` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 306 | `xfdesktop_volume_icon_peek_tooltip` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 350 | `xfdesktop_volume_icon_eject_finish` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 411 | `xfdesktop_volume_icon_unmount_finish` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 455 | `xfdesktop_volume_icon_mounted_file_info_ready` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 503 | `xfdesktop_volume_icon_mount_finish` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 546 | `xfdesktop_volume_icon_fetch_file_info` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 571 | `xfdesktop_volume_icon_fetch_filesystem_info` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 594 | `xfdesktop_volume_icon_menu_mount` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 614 | `xfdesktop_volume_icon_menu_unmount` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 638 | `xfdesktop_volume_icon_menu_eject` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 681 | `xfdesktop_volume_icon_menu_properties` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 697 | `xfdesktop_volume_icon_add_context_menu_option` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 719 | `xfdesktop_volume_icon_open_activated` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 738 | `xfdesktop_volume_icon_populate_context_menu` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 827 | `xfdesktop_volume_icon_peek_file_info` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 834 | `xfdesktop_volume_icon_peek_filesystem_info` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 841 | `xfdesktop_volume_icon_peek_file` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 848 | `xfdesktop_volume_icon_update_file_info` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 880 | `xfdesktop_volume_icon_activate` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 905 | `xfdesktop_volume_icon_hash` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 911 | `xfdesktop_volume_icon_get_sort_key` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 927 | `xfdesktop_volume_icon_file_info_ready` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 967 | `xfdesktop_volume_icon_filesystem_info_ready` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 1005 | `xfdesktop_volume_icon_new` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 1034 | `xfdesktop_volume_icon_new_for_volume` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 1039 | `xfdesktop_volume_icon_new_for_mount` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 1045 | `xfdesktop_volume_icon_peek_volume` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 1052 | `xfdesktop_volume_icon_peek_mount` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 1058 | `xfdesktop_volume_icon_mounted` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 1082 | `xfdesktop_volume_icon_unmounted` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 1098 | `xfdesktop_volume_icon_sort_key_for_volume` | not done (out of scope) | no volumes in vibeOS, plan excludes |
| 1123 | `xfdesktop_volume_icon_sort_key_for_mount` | not done (out of scope) | no volumes in vibeOS, plan excludes |

## src/xfdesktop-window-icon-manager.c (43 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 59 | `monitor_data_free` | not done |  |
| 115 | `xfdesktop_window_icon_manager_class_init` | not done |  |
| 132 | `xfdesktop_window_icon_manager_init` | not done |  |
| 137 | `xfdesktop_window_icon_manager_constructed` | not done |  |
| 180 | `xfdesktop_window_icon_manager_finalize` | not done |  |
| 212 | `xfdesktop_window_icon_manager_desktop_added` | not done |  |
| 218 | `xfdesktop_window_icon_manager_desktop_removed` | not done |  |
| 224 | `xfdesktop_window_icon_manager_get_focused_desktop` | not done |  |
| 242 | `xfce4_appfinder_launch` | not done |  |
| 249 | `xfdesktop_settings_launch` | not done |  |
| 254 | `menu_arrange_icons` | not done |  |
| 261 | `menu_next_background` | not done |  |
| 268 | `add_menu_item` | not done |  |
| 284 | `build_root_context_menu` | not done |  |
| 343 | `xfdesktop_window_icon_manager_get_context_menu` | not done |  |
| 378 | `find_active_monitor_data` | not done |  |
| 395 | `xfdesktop_window_icon_manager_activate_icons` | not done |  |
| 404 | `xfdesktop_window_icon_manager_toggle_cursor_icon` | not done |  |
| 414 | `xfdesktop_window_icon_manager_unselect_all_icons` | not done |  |
| 423 | `xfdesktop_window_icon_manager_sort_icons` | not done |  |
| 447 | `window_for_filter_path` | not done |  |
| 463 | `icon_view_icon_selection_changed` | not done |  |
| 481 | `icon_view_icon_activated` | not done |  |
| 498 | `window_clear_monitor_override` | not done | xfdesktop-window-icon-manager.ts: clearMonitorOverride, monitor removal wiring pending |
| 504 | `icon_view_icon_moved` | not done | xfdesktop-window-icon-manager.ts: moveIcon, source monitor wiring pending |
| 544 | `icon_view_drag_data_get` | not done |  |
| 567 | `filter_visible_func` | not done | xfdesktop-window-icon-manager.ts: filterVisibleFunc, authoritative Xfw monitor membership pending |
| 595 | `find_workspace_group_for_monitor` | not done |  |
| 610 | `create_icon_view` | not done |  |
| 667 | `refilter_model` | not done |  |
| 683 | `workspace_group_monitor_added` | not done |  |
| 692 | `workspace_group_monitor_removed` | not done |  |
| 701 | `workspace_group_active_workspace_changed` | not done |  |
| 732 | `screen_window_closed` | not done |  |
| 757 | `refresh_workspace_group_monitors` | not done |  |
| 765 | `workspace_group_created` | not done |  |
| 777 | `workspace_group_destroyed` | not done |  |
| 790 | `workspace_destroyed` | not done |  |
| 801 | `window_icon_manager_action_unminimize` | not done |  |
| 815 | `window_icon_manager_action_close` | not done |  |
| 829 | `window_icon_manager_action_fixup` | not done |  |
| 844 | `accel_map_changed` | not done |  |
| 854 | `xfdesktop_window_icon_manager_new` | not done |  |

## src/xfdesktop-window-icon-model.c (20 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 38 | `model_item_new` | done | xfdesktop-window-icon-model.ts: modelItemNew |
| 53 | `model_item_free` | not done |  |
| 111 | `xfdesktop_window_icon_model_class_init` | not done |  |
| 135 | `xfdesktop_window_icon_model_init` | not done |  |
| 139 | `xfdesktop_window_icon_model_constructed` | not done |  |
| 153 | `xfdesktop_window_icon_model_set_property` | not done |  |
| 168 | `xfdesktop_window_icon_model_get_property` | not done |  |
| 183 | `xfdesktop_window_icon_model_finalize` | not done |  |
| 198 | `xfdesktop_window_icon_model_tree_model_init` | not done |  |
| 204 | `xfdesktop_window_icon_model_get_value` | done | xfdesktop-window-icon-model.ts: getValue (WindowInfo values) |
| 279 | `xfdesktop_window_icon_model_item_free` | not done |  |
| 289 | `window_monitors_changed` | not done |  |
| 294 | `window_state_changed` | not done |  |
| 305 | `window_closed` | done | xfdesktop-window-icon-model.ts: windowClosed |
| 310 | `window_opened` | not done |  |
| 332 | `xfdesktop_window_icon_model_new` | not done |  |
| 340 | `xfdesktop_window_icon_model_changed` | not done |  |
| 350 | `xfdesktop_window_icon_model_set_position` | done | xfdesktop-window-icon-model.ts: setPosition |
| 369 | `xfdesktop_window_icon_model_get_window` | done | xfdesktop-window-icon-model.ts: getWindow |
| 386 | `xfdesktop_window_icon_model_get_window_iter` | done | xfdesktop-window-icon-model.ts: getWindowIter (stable window ID) |

## src/xfdesktop-x11.c (11 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 50 | `event_forward_to_rootwin` | not done (out of scope) | X11 backend not compiled for Broadway |
| 116 | `xfdesktop_x11_desktop_scrolled` | not done (out of scope) | X11 backend not compiled for Broadway |
| 122 | `xfdesktop_x11_set_root_image_file_property` | not done (out of scope) | X11 backend not compiled for Broadway |
| 145 | `xfdesktop_x11_set_root_image_surface` | not done (out of scope) | X11 backend not compiled for Broadway |
| 185 | `xfdesktop_x11_set_compat_properties` | not done (out of scope) | X11 backend not compiled for Broadway |
| 219 | `xfdesktop_x11_set_desktop_manager_selection` | not done (out of scope) | X11 backend not compiled for Broadway |
| 327 | `wait_for_wm_free` | not done (out of scope) | X11 backend not compiled for Broadway |
| 337 | `cb_wait_for_wm_timeout` | not done (out of scope) | X11 backend not compiled for Broadway |
| 364 | `cb_wait_for_wm_timeout_destroyed` | not done (out of scope) | X11 backend not compiled for Broadway |
| 384 | `xfdesktop_x11_wait_for_wm` | not done (out of scope) | X11 backend not compiled for Broadway |
| 425 | `xfdesktop_x11_get_full_workarea` | not done (out of scope) | X11 backend not compiled for Broadway |

## common/xfdesktop-common.c (21 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 107 | `xfdesktop_compare_paths` | not done |  |
| 129 | `xfce_translate_image_styles` | not done |  |
| 146 | `xfdesktop_remove_whitspaces` | not done |  |
| 168 | `create_menu_item` | not done |  |
| 203 | `xfdesktop_menu_create_menu_item_with_markup` | not done |  |
| 215 | `xfdesktop_menu_create_menu_item_with_mnemonic` | not done |  |
| 226 | `xfdesktop_get_monitor_num` | not done |  |
| 246 | `xfdesktop_get_current_monitor_num` | not done |  |
| 265 | `xfdesktop_workspace_get_number_and_total` | not done |  |
| 293 | `xfdesktop_find_toplevel` | not done |  |
| 318 | `xfdesktop_widget_unrealize` | not done |  |
| 327 | `xfdesktop_object_ref` | not done |  |
| 336 | `xfdesktop_object_unref` | not done |  |
| 343 | `xfdesktop_find_xfw_seat_for_gdk_seat` | not done |  |
| 371 | `xfdesktop_find_active_workspace_on_monitor` | not done |  |
| 395 | `xfdesktop_debug` | not done |  |
| 417 | `xfdesktop_debug_set` | not done |  |
| 428 | `maybe_migrate_gdkcolor` | not done |  |
| 495 | `maybe_migrate_image_show` | not done |  |
| 528 | `fixup_image_filename` | not done |  |
| 554 | `xfdesktop_migrate_backdrop_settings` | not done |  |

## common/xfdesktop-extensions.c (2 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 24 | `xfdesktop_g_list_last` | not done |  |
| 45 | `xfdesktop_g_list_append` | not done |  |

## common/xfdesktop-keyboard-shortcuts.c (16 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 143 | `dummy_callback` | not done |  |
| 159 | `accel_map_save_timeout` | not done |  |
| 166 | `accel_map_changed` | not done |  |
| 179 | `accel_map_append_entry` | not done |  |
| 206 | `accel_map_save_file` | not done |  |
| 242 | `find_accel_map_filename` | not done |  |
| 247 | `load_accel_map` | not done |  |
| 263 | `accel_map_dir_changed` | not done |  |
| 287 | `unwatch_accel_map_directory` | not done |  |
| 298 | `watch_accel_map_directory` | not done |  |
| 316 | `accel_map_file_changed` | not done |  |
| 334 | `unwatch_accel_map_file` | not done |  |
| 345 | `watch_accel_map_file` | not done |  |
| 363 | `xfdesktop_keyboard_shortcuts_init` | not done |  |
| 373 | `xfdesktop_keyboard_shortcuts_save` | not done |  |
| 393 | `xfdesktop_keyboard_shortcuts_shutdown` | not done |  |

## common/xfdesktop-mime-type.c (6 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 35 | `xfdesktop_get_file_mime_type` | not done |  |
| 49 | `build_pixbuf_mime_type_set` | not done |  |
| 65 | `is_pixbuf_mimetype` | not done |  |
| 76 | `xfdesktop_media_mime_type_to_filter` | not done |  |
| 89 | `xfdesktop_file_has_media_mime_type` | not done |  |
| 115 | `xfdesktop_file_has_video_mime_type` | not done |  |

## common/xfdesktop-thumbnailer.c (13 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 86 | `xfdesktop_thumbnailer_class_init` | not done |  |
| 105 | `xfdesktop_thumbnailer_init` | not done |  |
| 170 | `xfdesktop_thumbnailer_dispose` | not done |  |
| 194 | `xfdesktop_thumbnailer_finalize` | not done |  |
| 214 | `xfdesktop_thumbnailer_new` | not done |  |
| 232 | `xfdesktop_thumbnailer_is_supported` | not done |  |
| 273 | `xfdesktop_thumbnailer_queue_thumbnail` | not done |  |
| 316 | `xfdesktop_thumbnailer_dequeue_foreach` | not done |  |
| 329 | `xfdesktop_thumbnailer_dequeue_thumbnail` | not done |  |
| 377 | `xfdesktop_thumbnailer_queue_request_timer` | not done |  |
| 450 | `xfdesktop_thumbnailer_request_finished_dbus` | not done |  |
| 462 | `xfdesktop_thumbnailer_thumbnail_ready_dbus` | not done |  |
| 557 | `xfdesktop_thumbnailer_delete_thumbnail` | not done |  |
