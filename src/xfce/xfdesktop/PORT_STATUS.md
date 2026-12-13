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

- Done: 933
- Not done (in scope): 4
- Not done (excluded by build/plan): 118

## Resume checkpoint (2026-11-30)

Branch `claude/xfdesktop-port-e808bf`, rebased onto `2f70b119`; native
input `native-fe55d565`. Local implementation checkpoints:
`f85ec145` (worker paths, drag, persistence, teardown, integration tests),
`0d908268` (window manager disposal and inventory reconciliation),
`4937dd3e` (GApplication options, menu metadata, key-file oracle), and
`042fe273` (Broadway persisted monitor geometry and context menu timeout).

- Full unit run at `042fe273`: 454 passed, 0 failed, 1 skipped
  (optional real-guest wallpaper oracle), log
  `.parity/xfdesktop-resume-1130-final2.log`.
- Private protected production build at `4937dd3e`: source, dist,
  manifest and protected-build checks passed; 8 immutable addresses.
  Log `.parity/xfdesktop-resume-1130-build-final.log`.
  The later geometry fix has unit coverage, not a fresh production capture.
- Chromium DPR 1 differential at `0d908268`: six of six steps matched
  xfconf, desktop files and process snapshots; four of six matched raw
  D-Bus traffic; zero of six matched icon-position YAML. Folder creation
  succeeded in both. Raw full-screen changed pixels (1280x800):
  boot 3515, create-folder 8311, version 8311, reload 8311,
  icon-size 11400, arrange 43805.
  Evidence `.parity/xfdesktop-resume-1130-differential-C1/`.
- Retry at `4937dd3e`: same snapshot pass counts. Real CommandLine
  reply for reload now returns 0 in both ports. Raw D-Bus still differs
  in dictionary ordering and thumbnail Queue traffic; the native arrange
  capture contains only DescribeAll request and does not establish arrange
  success. Folder position remains row 3 vs upstream row 2. Both runs
  precede the persisted geometry fix.
  Evidence `.parity/xfdesktop-resume-1130-differential-C1-retry/`.

Eight in-scope function entries remain open below. Exact icon rasterization,
state compositing, and browser behavioral/visual gates remain open; inventory
completion is not a parity claim. No default flip, push, master merge or deploy.

## Evening resume checkpoint (2026-11-30 / 2026-12-01 UTC)

- `346fa1be`: icon surfaces use shared pixbuf scaling and Cairo/Pixman state
  operators. Host Cairo oracle: 64/64 pixels exact (eight state combinations).
  Protected production build at this commit passed source, dist, manifest and
  protected checks, eight immutable addresses.
- `3647b39d`: differential records actual CLI status and waits for visible
  dialogs rather than assuming fixed timing.
- `ddedc0e1`: worker tooltip query/reply and stale reply rejection.
- `f4dc1f45`: GKeyFile raw byte storage and validation, including comment and
  duplicate-group order; 39 host GLib cases plus byte and comment lookups.
- Arrange command now awaits confirmation/cancel before returning its exit
  status, with dialog cancellation bookkeeping and GTK mnemonic properties.
  This is an independently identified issue, not a proven fix for the
  browser registration timeout.
- Latest full unit suite: 458 pass, 0 fail, 1 optional wallpaper oracle skip.
  Evidence `.parity/xfdesktop-resume-1130-evening-unit6.log`.
- Chromium DPR 1 differential on `346fa1be`: boot YAML matches byte-for-byte,
  xfconf/files/processes 6/6, raw bus 4/6, YAML 1/6. CLI version/reload return
  0 in both. Native Arrange returns 1, `Failed to register: Timeout was reached`;
  only DescribeAll request captured, no response and no CommandLine. Folder
  remains row 3 vs upstream row 2. Changed full-screen pixels (1280x800):
  3518 / 8314 / 8316 / 9693 / 14521 / 42849 for boot / folder / version /
  reload / size / arrange; not parity, and reload/size counts increased.
  Evidence `.parity/xfdesktop-resume-1130-evening-C1/`.
- Later source changes are unit-tested, not yet rebuilt in protected production
  or rerun in the browser. Five in-scope function entries remain open; no
  default-on authorization or master land. Shared bus transport not edited.

## Claude stream checkpoint (2026-12-01)

Branch rebased onto `20306465`. Unit suite: 460 pass, 0 fail, 1 optional
skip. Fixes from the 2026-11-30 and 2026-12-01 Chromium differentials:

- org.gtk.Actions `List` and `DescribeAll` walk the action group in
  g_str_hash bucket order (quit, arrange, menu, debug, next, reload), as
  the wasm build answers (`application.ts`).
- Thumbnails go through the translated tumbler client on the session bus
  (`file-icons/xfdesktop-file-icon-model.ts` XfdesktopModelThumbnailer);
  no tumbler in the guest, so no file is thumbnailed, as in the wasm build.
  `Queue` is sent as `asasssu` and once per burst of dequeues.
- A press the icon view propagates keeps icon-view coordinates; the
  menu-created folder lands in row 2 like the wasm build (was row 3).
- Folder activation spawns `xfce4-mime-helper --launch FileManager <uri>`
  (libxfce4ui xfce_execute_preferred_application), not `xfce-open`. The
  host's `xfce-open --launch FileManager` also resolves file: URIs now
  (`src/dom/nativeHost.ts`, a shared change).
- Harness: compares visible windows, records the JS port's icons and the
  page console, opens and closes the new folder, keeps xfconf-query on its
  wasm build in both runs (JS ports share one bus connection), and can
  CPU-profile one step (`XFDESKTOP_PROFILE=<step>`).

Chromium differential on the `ef7abd4a` base build (evidence
`.parity/xfdesktop-1201/diff-C1/`): boot and create-folder matched YAML,
xfconf, files, windows and processes. Open folder showed Thunar's
"Failed to open" (fixed above). After `xfdesktop --reload` the JS worker
did not answer for about 90 s: two xfconf-query `cli.start` RPCs timed
out at 60 s, the icons were gone until the reload's backdrop finished,
and `--arrange` then opened its dialog but its CLI status did not return
within 60 s. That build predates `e221544a` (text stack outside
estrogen's VM), which may be the cause; rerun pending.

## Claude stream checkpoint, afternoon (2026-12-01)

- Cause of the reload and arrange stalls: `native/session/native-port-worker.mjs`
  (every JS port) ran inside estrogen's bytecode VM. Moved to no_vm_globs
  (standalone commit `7fdf8a9ba`, train 2). Chromium, same differential:
  `xfdesktop --reload` backdrop refresh 93 s before, 2.1 s after; no
  xfconf-query `cli.start` timeouts; icons kept; reload D-Bus equal to wasm;
  `--arrange` registers and opens its dialog.
- XfwMonitor now notifies logical-geometry, physical-geometry, scale,
  is-primary and workarea on change (`xfw-screen.ts`). Once the worker was
  fast it started before the panel reserved its strut, and the icon grid
  stayed under the panel (folder in row 3, double click missed it).
- The parentless Arrange Icons dialog is placed by the window manager
  (`window-position` none), not centered by the transient host.
- Harness: Chromium Enter carries its text (a focused JS button needs the
  char event); hex `_TIME` startup ids are normalized.
- Prepare on `8aafc23b` at `7fdf8a9ba`: protect, protected, leaks, Lane A
  shell 18/18 and session 12/12 in Chromium and Firefox, production full 29
  and lite 28. GTK WM matrix 15/15 in Chromium and Firefox on the
  `20306465` candidate.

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
WindowListMenu.populate is now reached by the worker menu cache (f85ec145). Non-PNG fading remains an explicit rendering gap.

The next unblocked items are the remaining icon-view and icon-label functions,
then backdrop manager/cycler, file utils and other definitions in the source
order. Clipboard depends on the shared service, not on a private clipboard.
No switch may suppress the wasm program before the real gates pass.

## src/main.c (1 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 41 | `main` | done | main.ts: main (textdomain, gtk_init and session option group are the view's and CLI transport's) |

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
| 64 | `windowlist_populate` | not done | WindowListMenu.populate: submenu, settings and minimized/shaded fade through shared pixops; browser decoder now supports non-PNG inputs where available, but non-PNG fade not verified in real window list; unsupported formats retain fallback |
| 113 | `windowlist_show_setting_changed` | done | windowlist.ts: WindowListMenu.showSettingChanged |
| 118 | `windowlist_init` | done | windowlist.ts: WindowListMenu.init |
| 129 | `windowlist_cleanup` | done | windowlist.ts: WindowListMenu.cleanup |

## src/xfce-desktop.c (53 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 238 | `xfce_desktop_place_on_monitor` | done | xfce-desktop.ts: XfceDesktop.placeOnMonitor (Broadway gtk_window_move), xfce-desktop.view.ts place |
| 267 | `set_accountsservice_user_bg` | done | xfce-desktop.ts: setAccountsserviceUserBg; PlatformServices has no system bus, so the "Failed to get system bus" path |
| 330 | `backdrop_loaded` | done | xfce-desktop.ts: XfceDesktop.backdropLoaded |
| 397 | `fetch_backdrop` | done | xfce-desktop.ts: XfceDesktop.fetchBackdrop (AbortController for GCancellable) |
| 417 | `screen_composited_changed_cb` | done | xfce-desktop.ts: screenCompositedChangedCb, connected on GdkScreen; Broadway never emits composited-changed |
| 422 | `workspace_changed_cb` | done | xfce-desktop.ts: workspaceChangedCb |
| 428 | `group_workspace_added` | done | xfce-desktop.ts: groupWorkspaceAdded |
| 438 | `group_workspace_removed` | done | xfce-desktop.ts: groupWorkspaceRemoved |
| 453 | `group_monitor_added` | done | xfce-desktop.ts: groupMonitorAdded |
| 470 | `group_monitor_removed` | done | xfce-desktop.ts: groupMonitorRemoved |
| 485 | `workspace_group_created_cb` | done | xfce-desktop.ts: workspaceGroupCreatedCb |
| 505 | `workspace_group_destroyed_cb` | done | xfce-desktop.ts: workspaceGroupDestroyedCb |
| 518 | `manager_backdrop_changed` | done | xfce-desktop.ts: managerBackdropChanged |
| 536 | `xfce_desktop_class_init` | done | xfce-desktop.ts: XfceDesktop constructor, properties and signals |
| 625 | `xfce_desktop_init` | done | xfce-desktop.ts: constructor defaults (single-workspace-mode TRUE, number -1) |
| 632 | `xfce_desktop_constructed` | done | xfce-desktop.ts: constructed (desktop-window message, xfconf bindings, workspace manager, backdrop-changed) |
| 695 | `xfce_desktop_dispose` | done | xfce-desktop.ts: disposeDesktop |
| 729 | `xfce_desktop_finalize` | done | xfce-desktop.ts: finalize (releases bindings and references) |
| 747 | `xfce_desktop_set_property` | done | xfce-desktop.ts: constructor (construct-only) and setProperty |
| 798 | `xfce_desktop_get_property` | done | xfce-desktop.ts: getProperty |
| 851 | `xfce_desktop_realize` | done | xfce-desktop.ts: realize, from showAll in create_desktop |
| 890 | `xfce_desktop_unrealize` | done | xfce-desktop.ts: unrealize, from destroy |
| 923 | `xfce_desktop_draw` | done | xfce-desktop.ts queueDraw sends media; xfce-desktop.view.ts drawWithoutMedia paints black; backdrop/view.ts draws media |
| 945 | `xfce_desktop_enter_leave_event` | done | xfce-desktop.ts: enterLeaveEvent, from the view's desktop-crossing |
| 964 | `xfce_desktop_focus_in_out_event` | done | xfce-desktop.ts: focusInOutEvent, from the view's desktop-focus |
| 982 | `style_refresh_cb` | done | xfce-desktop.ts: styleRefreshCb (reset_style is a no-op message: CSS applies directly) |
| 1015 | `xfce_desktop_style_updated` | done | xfce-desktop.ts: styleUpdated, from the view's theme change |
| 1036 | `update_backdrop_workspace` | done | xfce-desktop.ts: updateBackdropWorkspace |
| 1081 | `draw_backdrop_media` | done | backdrop/view.ts renderBackdrop paints the image media the worker sends (backdrop area owns the pixels) |
| 1117 | `clear_backdrop_media` | done | xfce-desktop.ts: clearBackdropMedia |
| 1130 | `replace_backdrop_media` | done | xfce-desktop.ts: replaceBackdropMedia, backdrop-manager-adapter.ts xfdesktopBackdropMediaEqual |
| 1180 | `backdrop_overlapped_by_window` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 1186 | `handle_overlap_by_window` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 1203 | `window_geometry_cb` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 1209 | `window_state_cb` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 1215 | `screen_handlers_connect` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 1226 | `screen_handlers_disconnect` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 1236 | `screen_active_window_cb` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 1254 | `playbin_eos_cb` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 1263 | `playbin_state_cb` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 1276 | `init_gst` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 1295 | `playbin_initial_launch` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 1319 | `configure_playbin` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 1373 | `xfce_desktop_new` | done | xfce-desktop.ts: new XfceDesktop |
| 1395 | `xfce_desktop_get_monitor` | done | xfce-desktop.ts: getMonitor (MonitorInfo, handle contract) and getXfwMonitor (identity) |
| 1401 | `xfce_desktop_monitor_changed` | done | xfce-desktop.ts: monitorChanged |
| 1423 | `xfce_desktop_set_single_workspace_mode` | done | xfce-desktop.ts: setSingleWorkspaceMode |
| 1436 | `xfce_desktop_set_single_workspace_number` | done | xfce-desktop.ts: setSingleWorkspaceNumber |
| 1464 | `xfce_desktop_set_is_active` | done | xfce-desktop.ts: setIsActive |
| 1477 | `xfce_desktop_is_active` | done | xfce-desktop.ts: isActive |
| 1485 | `xfce_desktop_refresh` | done | xfce-desktop.ts: refresh (forced reload; adapter re-renders) |
| 1494 | `xfce_desktop_cycle_backdrop` | done | xfce-desktop.ts: cycleBackdrop |
| 1506 | `xfce_desktop_put_to_layer` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |

## src/xfdesktop-application.c (56 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 248 | `xfdesktop_application_class_init` | done | xfdesktop-application.ts: XfdesktopApplication class, icon-style property |
| 274 | `xfdesktop_application_init` | done | xfdesktop-application.ts: constructor (args, icon_style -1, action map); options.ts main entries |
| 322 | `xfdesktop_application_constructed` | done | xfdesktop-application.ts: constructed ("unable to connect to settings daemon" without a channel) |
| 341 | `xfdesktop_application_set_property` | done | xfdesktop-application.ts: setProperty |
| 356 | `xfdesktop_application_get_property` | done | xfdesktop-application.ts: getProperty |
| 371 | `xfdesktop_application_finalize` | done | xfdesktop-application.ts: finalize (accel entries, accel map handler, idle, keyboard shortcuts shutdown hook) |
| 412 | `xfdesktop_application_get` | done | xfdesktop-application.ts constructor, one per worker program (xfdesktop.worker.ts XfdesktopProgram) |
| 430 | `session_logout` | done | xfdesktop-application.ts: sessionLogout, XfceSessionClient.requestShutdown over SessionActions logout |
| 437 | `session_replaced` | done | xfdesktop-application.ts: sessionReplaced; never emitted (no org.xfce.SessionManager client, see shared change) |
| 444 | `session_die` | done | xfdesktop-application.ts: sessionDie (release, quit; port closes its view) |
| 464 | `scroll_cb` | not done (out of scope) | ENABLE_X11 (only body; connected only on X11) |
| 477 | `reload_idle_cb` | done | xfdesktop-application.ts: reloadIdleCb |
| 500 | `find_desktop_for_monitor` | done | xfdesktop-application.ts: findDesktopForMonitor |
| 515 | `find_active_desktop` | done | xfdesktop-application.ts: findActiveDesktop (X11 pointer branch absent) |
| 564 | `desktop_action_reload` | done | xfdesktop-application.ts: desktopActionReload (hold, idle) |
| 571 | `desktop_action_primary_menu` | done | xfdesktop-application.ts: desktopActionPrimaryMenu |
| 579 | `desktop_action_secondary_menu` | done | xfdesktop-application.ts: desktopActionSecondaryMenu |
| 587 | `desktop_action_next_background` | done | xfdesktop-application.ts: desktopActionNextBackground |
| 595 | `desktop_action_fixup` | done | xfdesktop-application.ts: desktopActionFixup |
| 620 | `xfdesktop_application_action_activated` | done | xfdesktop-application.ts: actionActivated; arrange reaches XfdesktopIconViewManager.sortIcons with the dialog |
| 662 | `xfdesktop_handle_quit_signals` | done | xfdesktop-application.ts: handleQuitSignals; port dispose delivers SIGTERM |
| 669 | `cancel_wait_for_wm` | not done (out of scope) | ENABLE_X11 |
| 678 | `wait_for_wm_complete` | not done (out of scope) | ENABLE_X11 |
| 701 | `accel_map_changed` | done | xfdesktop-application.ts: accelMapChanged |
| 717 | `xfdesktop_application_startup` | done | xfdesktop-application.ts: startup ("is not running" exit 1) |
| 758 | `xfdesktop_application_theme_changed` | done | xfdesktop.view.ts: updateTheme (named provider check, fallback CSS), also each window's style_updated |
| 799 | `desktop_destroyed` | done | xfdesktop-application.ts: desktopDestroyed |
| 806 | `create_desktop` | done | xfdesktop-application.ts: createDesktop |
| 848 | `add_monitor_desktop` | done | xfdesktop-application.ts: addMonitorDesktop |
| 865 | `remove_monitor_desktop` | done | xfdesktop-application.ts: removeMonitorDesktop |
| 886 | `handle_new_mirror_sets` | done | xfdesktop-application.ts: handleNewMirrorSets |
| 904 | `mirror_set_monitors_compare` | done | xfdesktop-application.ts: mirrorSetMonitorsCompare (keeps upstream's b_area from a_geom); C oracle test |
| 926 | `build_monitor_mirror_sets` | done | xfdesktop-application.ts: buildMonitorMirrorSets, gListSort (g_list_sort merge order); C oracle, 20 layouts |
| 983 | `handle_monitors_changed` | done | xfdesktop-application.ts: handleMonitorsChanged (patched reconciliation order) |
| 1016 | `monitor_changed_idled` | done | xfdesktop-application.ts: monitorChangedIdled |
| 1036 | `monitor_changed` | done | xfdesktop-application.ts: monitorChanged |
| 1058 | `screen_monitor_added` | done | xfdesktop-application.ts: screenMonitorAdded |
| 1074 | `screen_monitor_removed` | done | xfdesktop-application.ts: screenMonitorRemoved (patched comment kept) |
| 1082 | `xfdesktop_application_start` | done | xfdesktop-application.ts: start |
| 1191 | `xfdesktop_application_shutdown` | done | xfdesktop-application.ts: shutdown |
| 1247 | `check_bool_option` | done | options.ts: checkBoolOption |
| 1260 | `xfdesktop_application_handle_local_options` | done | xfdesktop-application.ts: handleLocalOptions (version text from the reference meson.build) |
| 1318 | `handle_option` | done | xfdesktop-application.ts: handleOption (activates the action); options.ts handleOption for application.ts |
| 1352 | `xfdesktop_application_command_line` | done | xfdesktop-application.ts: commandLine; application.ts CommandLine returns its status |
| 1369 | `xfce_desktop_menu_destroy_idled` | done | xfdesktop-application.ts menuDeactivated idle message; the view destroys the menu on hide |
| 1376 | `xfce_desktop_menu_deactivated` | done | xfdesktop-application.ts: menuDeactivated |
| 1384 | `do_menu_popup` | done | xfdesktop-application.ts: doMenuPopup, xfdesktop.view.ts popupDesktopMenu |
| 1440 | `popup_root_menu` | done | xfdesktop-application.ts: popupRootMenu |
| 1446 | `popup_secondary_root_menu` | done | xfdesktop-application.ts: popupSecondaryRootMenu |
| 1458 | `icon_view_active` | done | xfdesktop-application.ts: iconViewActive |
| 1467 | `update_active_desktop` | done | xfdesktop-application.ts: updateActiveDesktop |
| 1478 | `xfce_desktop_button_press_event` | done | xfdesktop-application.ts: xfceDesktopButtonPressEvent; the view forwards buttons once the icon view stops popping its own menus (XfceDesktopWindowView forwardButtons) |
| 1515 | `xfce_desktop_button_release_event` | done | xfdesktop-application.ts: xfceDesktopButtonReleaseEvent |
| 1526 | `xfce_desktop_popup_menu` | done | xfdesktop-application.ts: xfceDesktopPopupMenu (desktop-popup-menu message) |
| 1556 | `xfce_desktop_delete_event` | done | xfdesktop-application.ts: xfceDesktopDeleteEvent |
| 1562 | `xfdesktop_application_set_icon_style` | done | xfdesktop-application.ts: setIconStyle via icon-view-manager-factory.ts |

## src/xfdesktop-backdrop-cycler.c (32 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 124 | `xfdesktop_backdrop_cycler_class_init` | done | backdrop/xfdesktop-backdrop-cycler.ts: constructor (construct-only channel, property-prefix; G_PARAM_CONSTRUCT properties in install order with defaults) |
| 199 | `xfdesktop_backdrop_cycler_init` | done | backdrop/xfdesktop-backdrop-cycler.ts: constructor (empty in C) |
| 203 | `xfdesktop_backdrop_cycler_constructed` | done | backdrop/xfdesktop-backdrop-cycler.ts: constructed (xfconfGPropertyBind of the 5 settings, property-changed::prefix/last-image) |
| 224 | `xfdesktop_backdrop_cycler_set_property` | done | backdrop/xfdesktop-backdrop-cycler.ts: setProperty override (pspec validation: enum default, uint clamp to G_MAXUSHORT; notify) |
| 268 | `xfdesktop_backdrop_cycler_get_property` | done | backdrop/xfdesktop-backdrop-cycler.ts: getProperty override |
| 311 | `xfdesktop_backdrop_cycler_finalize` | done | backdrop/xfdesktop-backdrop-cycler.ts: dispose (timer, directory monitor, bindings, last-image handler) |
| 333 | `xfdesktop_backdrop_clear_directory_monitor` | done | backdrop/xfdesktop-backdrop-cycler.ts: clearDirectoryMonitor |
| 349 | `xfdesktop_g_file_equal0` | done | backdrop/xfdesktop-backdrop-cycler.ts: xfdesktopGFileEqual0 (canonical paths, g_canonicalize_filename) |
| 360 | `glist_compare_by_file_collate_key` | done | backdrop/xfdesktop-backdrop-cycler.ts: glistCompareByFileCollateKey, gUtf8CollateKeyForFilename (GLib oracle keys) |
| 385 | `xfdesktop_backdrop_cycler_update_image_file` | done | backdrop/xfdesktop-backdrop-cycler.ts: updateImageFile (the handler block is the written value until the async xfconf write settles) |
| 412 | `xfdesktop_g_file_compare` | done | backdrop/xfdesktop-backdrop-cycler.ts: xfdesktopGFileCompare |
| 423 | `cb_xfdesktop_backdrop_cycler_image_files_changed` | done | backdrop/xfdesktop-backdrop-cycler.ts: cbXfdesktopBackdropCyclerImageFilesChanged (async content type; CREATED/DELETED from backdrop/file-monitor.ts listing diffs) |
| 517 | `sort_image_list` | done | backdrop/xfdesktop-backdrop-cycler.ts: sortImageList (stable sort; musl qsort differs only for equal keys) |
| 596 | `list_image_files_in_dir` | done | backdrop/xfdesktop-backdrop-cycler.ts: listImageFilesInDir (async readDir and stat; random_order read at start as the sync C does) |
| 634 | `xfdesktop_backdrop_cycler_load_image_files` | done | backdrop/xfdesktop-backdrop-cycler.ts: loadImageFiles, loadImageFilesFinish (stale listings dropped by generation) |
| 671 | `xfdesktop_backdrop_cycler_choose_next` | done | backdrop/xfdesktop-backdrop-cycler.ts: chooseNext |
| 704 | `xfdesktop_backdrop_cycler_choose_random` | done | backdrop/xfdesktop-backdrop-cycler.ts: chooseRandom (g_random_int_range from io.random or Math.random) |
| 734 | `xfdesktop_backdrop_cycler_choose_chronological` | done | backdrop/xfdesktop-backdrop-cycler.ts: chooseChronological (now the C float division; the old double version picked the next image in 17 of 696 oracle cases) |
| 769 | `xfdesktop_backdrop_cycler_do_cycle` | done | backdrop/xfdesktop-backdrop-cycler.ts: doCycle |
| 797 | `xfdesktop_backdrop_cycler_remove_backdrop_timer` | done | backdrop/xfdesktop-backdrop-cycler.ts: removeBackdropTimer |
| 807 | `xfdesktop_backdrop_cycler_timer` | done | backdrop/xfdesktop-backdrop-cycler.ts: cyclerTimer (g_timeout_add_seconds over chained setTimeout for intervals past 24.8 days) |
| 883 | `xfdesktop_backdrop_cycler_set_image_style` | done | backdrop/xfdesktop-backdrop-cycler.ts: setImageStyle |
| 907 | `xfdesktop_backdrop_cycler_set_image_filename` | done | backdrop/xfdesktop-backdrop-cycler.ts: setImageFilename |
| 961 | `xfdesktop_backdrop_cycler_set_enabled` | done | backdrop/xfdesktop-backdrop-cycler.ts: setEnabled |
| 996 | `xfdesktop_backdrop_cycler_set_period` | done | backdrop/xfdesktop-backdrop-cycler.ts: setPeriod |
| 1021 | `xfdesktop_backdrop_cycler_set_timer` | done | backdrop/xfdesktop-backdrop-cycler.ts: setTimer (also returns the interval for detached callers) |
| 1106 | `xfdesktop_backdrop_cycler_set_random_order` | done | backdrop/xfdesktop-backdrop-cycler.ts: setRandomOrder |
| 1130 | `xfdesktop_backdrop_cycler_image_filename_changed` | done | backdrop/xfdesktop-backdrop-cycler.ts: imageFilenameChanged |
| 1147 | `xfdesktop_backdrop_cycler_new` | done | backdrop/xfdesktop-backdrop-cycler.ts: xfdesktopBackdropCyclerNew (extra io argument: GIO) |
| 1161 | `xfdesktop_backdrop_cycler_get_property_prefix` | done | backdrop/xfdesktop-backdrop-cycler.ts: getPropertyPrefix |
| 1167 | `xfdesktop_backdrop_cycler_is_enabled` | done | backdrop/xfdesktop-backdrop-cycler.ts: isEnabled |
| 1175 | `xfdesktop_backdrop_cycler_cycle_backdrop` | done | backdrop/xfdesktop-backdrop-cycler.ts: cycleBackdrop |

## src/xfdesktop-backdrop-manager.c (39 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 128 | `monitor_ref` | done | backdrop/xfdesktop-backdrop-manager.ts: monitorRef |
| 135 | `monitor_unref` | done | backdrop/xfdesktop-backdrop-manager.ts: monitorUnref (clears the MONITOR_QUARK entry) |
| 146 | `monitor_new` | done | backdrop/xfdesktop-backdrop-manager.ts: monitorNew (identifier: xfwMonitorGetConnector, Broadway-0 for the viewport) |
| 164 | `monitor_get_identifier` | done | backdrop/xfdesktop-backdrop-manager.ts: monitorGetIdentifier |
| 170 | `get_or_create_monitor` | done | backdrop/xfdesktop-backdrop-manager.ts: getOrCreateMonitor (qdata keyed by monitor id) |
| 183 | `monitor_get_from_identifier` | done | backdrop/xfdesktop-backdrop-manager.ts: monitorGetFromIdentifier |
| 199 | `backdrop_free` | done | backdrop/xfdesktop-backdrop-manager.ts: backdropFree (media, file monitor, cycler) |
| 214 | `render_instance_data_free` | done | backdrop/xfdesktop-backdrop-manager.ts: renderInstanceDataFree (abort listener, monitor ref) |
| 225 | `render_data_free` | done | backdrop/xfdesktop-backdrop-manager.ts: renderDataFree (weak pointer, instances, main cancellable) |
| 247 | `xfdesktop_backdrop_manager_class_init` | done | backdrop/xfdesktop-backdrop-manager.ts: constructor (screen, channel; signal backdrop-changed (monitor, workspace)) |
| 284 | `xfdesktop_backdrop_manager_init` | done | backdrop/xfdesktop-backdrop-manager.ts: field initializers (monitors, backdrops, in_progress_rendering) |
| 291 | `xfdesktop_backdrop_manager_constructed` | done | backdrop/xfdesktop-backdrop-manager.ts: constructed (monitor-removed from display.subscribe diffs, property-changed) |
| 305 | `xfdesktop_backdrop_manager_set_property` | done | backdrop/xfdesktop-backdrop-manager.ts: constructor (construct-only) |
| 324 | `xfdesktop_backdrop_manager_get_property` | done | backdrop/xfdesktop-backdrop-manager.ts: getProperty override |
| 343 | `xfdesktop_backdrop_manager_finalize` | done | backdrop/xfdesktop-backdrop-manager.ts: dispose |
| 358 | `build_property_prefix_prefix` | done | backdrop/xfdesktop-backdrop-manager.ts: buildPropertyPrefixPrefix method (module function kept for worker.ts) |
| 369 | `build_property_prefix` | done | backdrop/xfdesktop-backdrop-manager.ts: buildPropertyPrefix method (module function kept for worker.ts and models.test.mjs) |
| 430 | `fetch_color` | done | backdrop/xfdesktop-backdrop-manager.ts: fetchColor (unwrapped cache cannot tell d from i elements) |
| 448 | `find_workspace_by_number` | done | backdrop/xfdesktop-backdrop-manager.ts: findWorkspaceByNumber (xfw number is the WorkspaceInfo id, as worker.ts uses) |
| 466 | `parse_property_prefix` | done | backdrop/xfdesktop-backdrop-manager.ts: parsePropertyPrefix (strtol emulation) |
| 514 | `emit_backdrop_changed` | done | backdrop/xfdesktop-backdrop-manager.ts: emitBackdropChanged |
| 542 | `invalidate_backdrops_for_property_prefix` | done | backdrop/xfdesktop-backdrop-manager.ts: invalidateBackdropsForPropertyPrefix |
| 551 | `channel_property_changed` | done | backdrop/xfdesktop-backdrop-manager.ts: channelPropertyChanged |
| 566 | `backdrops_ht_monitor_removed` | done | backdrop/xfdesktop-backdrop-manager.ts: backdropsHtMonitorRemoved |
| 573 | `compute_spanning_geometry` | done | backdrop/xfdesktop-backdrop-manager.ts: computeSpanningGeometry (physical = logical times scale) |
| 594 | `screen_monitor_removed` | done | backdrop/xfdesktop-backdrop-manager.ts: screenMonitorRemoved |
| 609 | `notify_complete` | done | backdrop/xfdesktop-backdrop-manager.ts: notifyComplete |
| 630 | `backdrop_image_file_changed` | done | backdrop/xfdesktop-backdrop-manager.ts: backdropImageFileChanged (file monitor from backdrop/file-monitor.ts) |
| 681 | `render_finished` | done | backdrop/xfdesktop-backdrop-manager.ts: renderFinished |
| 752 | `forward_cancellation` | done | backdrop/xfdesktop-backdrop-manager.ts: connectForwardCancellation (g_cancellable_connect semantics) |
| 758 | `create_video_backdrop` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 773 | `create_backdrop` | done | backdrop/xfdesktop-backdrop-manager.ts: createBackdrop |
| 856 | `xfdesktop_backdrop_manager_new` | done | backdrop/xfdesktop-backdrop-manager.ts: new XfdesktopBackdropManager(screen, channel) |
| 864 | `xfdesktop_backdrop_manager_get_image_surface` | done | backdrop/xfdesktop-backdrop-manager.ts: getImageSurface(monitor, workspace, cancellable, callback, getImageMode, userData); monitor is any XfwMonitorLike (MonitorInfo, xfw-screen.ts XfwMonitor, file icon manager record), workspace any XfwWorkspaceLike (WorkspaceInfo, XfwWorkspace, number) |
| 923 | `get_backdrop_cycler` | done | backdrop/xfdesktop-backdrop-manager.ts: getBackdropCycler |
| 932 | `xfdesktop_backdrop_manager_can_cycle_backdrop` | done | backdrop/xfdesktop-backdrop-manager.ts: canCycleBackdrop |
| 945 | `xfdesktop_backdrop_manager_cycle_backdrop` | done | backdrop/xfdesktop-backdrop-manager.ts: cycleBackdrop |
| 960 | `backdrops_ht_invalidate` | done | backdrop/xfdesktop-backdrop-manager.ts: backdropsHtInvalidate |
| 972 | `xfdesktop_backdrop_manager_monitor_changed` | done | backdrop/xfdesktop-backdrop-manager.ts: monitorChanged |

## src/xfdesktop-backdrop-media.c (14 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 51 | `xfdesktop_backdrop_media_finalize` | done | backdrop/xfdesktop-backdrop-media.ts: dispose (image branch; video branch ENABLE_VIDEO_BACKDROP) |
| 73 | `xfdesktop_backdrop_media_class_init` | done | backdrop/xfdesktop-backdrop-media.ts: class (finalize mapped to dispose) |
| 79 | `xfdesktop_backdrop_media_init` | done | backdrop/xfdesktop-backdrop-media.ts: constructor (empty in C) |
| 83 | `xfdesktop_backdrop_media_new_from_image` | done | backdrop/xfdesktop-backdrop-media.ts: newFromImage |
| 91 | `xfdesktop_backdrop_media_get_kind` | done | backdrop/xfdesktop-backdrop-media.ts: getKind |
| 97 | `xfdesktop_backdrop_media_get_image_surface` | done | backdrop/xfdesktop-backdrop-media.ts: getImageSurface |
| 104 | `xfdesktop_backdrop_media_equal` | done | backdrop/xfdesktop-backdrop-media.ts: equal |
| 134 | `xfdesktop_backdrop_media_new_from_video_uri` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 143 | `xfdesktop_backdrop_media_get_video_uri` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 150 | `xfdesktop_backdrop_media_video_materialize` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 216 | `xfdesktop_backdrop_media_video_dematerialize` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 225 | `xfdesktop_backdrop_media_video_is_materialized` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 233 | `xfdesktop_backdrop_media_get_video_widget` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |
| 242 | `xfdesktop_backdrop_media_get_video_playbin` | not done (out of scope) | ENABLE_VIDEO_BACKDROP |

## src/xfdesktop-backdrop-renderer.c (18 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 71 | `image_data_complete` | done | backdrop/xfdesktop-backdrop-renderer.ts: imageDataComplete |
| 78 | `image_data_error` | done | backdrop/xfdesktop-backdrop-renderer.ts: imageDataError (G_IO_ERROR_UNKNOWN is not a GIO code; unreachable NULL branch uses FAILED) |
| 113 | `image_data_cancelled` | done | backdrop/xfdesktop-backdrop-renderer.ts: imageDataCancelled |
| 120 | `image_data_free` | done | backdrop/xfdesktop-backdrop-renderer.ts: imageDataFree |
| 135 | `create_solid` | done | backdrop/xfdesktop-backdrop-renderer.ts: createSolid (cairo shorts, color_to_uint32, convert_alpha; oracle exact) |
| 162 | `fast_pow` | done | backdrop/xfdesktop-backdrop-renderer.ts: fastPow |
| 187 | `decode_gamma` | done | backdrop/xfdesktop-backdrop-renderer.ts: decodeGamma |
| 196 | `encode_gamma` | done | backdrop/xfdesktop-backdrop-renderer.ts: encodeGamma |
| 205 | `round_threshold` | done | backdrop/xfdesktop-backdrop-renderer.ts: roundThreshold |
| 216 | `gen_threshold` | done | backdrop/xfdesktop-backdrop-renderer.ts: randThreshold |
| 221 | `interpolate` | done | backdrop/xfdesktop-backdrop-renderer.ts: createGradient (encoded channel loop) |
| 226 | `create_gradient` | done | backdrop/xfdesktop-backdrop-renderer.ts: createGradient (RGB24 pixel calculation) |
| 286 | `generate_canvas` | done | backdrop/xfdesktop-backdrop-renderer.ts: generateCanvas (gradients have no alpha channel, as from RGB24) |
| 303 | `loader_closed_cb` | done | backdrop/xfdesktop-backdrop-renderer.ts: loaderClosedCb (every image style; gdkPixbufComposite, gdkPixbufCopyArea, gdkCairoSurfaceCreateFromPixbuf; oracle exact) |
| 505 | `loader_size_prepared_cb` | done | backdrop/xfdesktop-backdrop-renderer.ts: loaderSizePreparedCb (GdkPixbufLoader set_size and BILINEAR rescale) |
| 555 | `file_input_stream_ready_cb` | done | backdrop/xfdesktop-backdrop-renderer.ts: fileInputStreamReadyCb (32768-byte reads, cancellation between reads) |
| 587 | `file_ready_cb` | done | backdrop/xfdesktop-backdrop-renderer.ts: fileReadyCb, fileReadAsync |
| 612 | `xfdesktop_backdrop_render` | done | backdrop/xfdesktop-backdrop-renderer.ts: xfdesktopBackdropRender |

## src/xfdesktop-cell-renderer-icon-label.c (14 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 149 | `xfdesktop_cell_renderer_icon_label_class_init` | done | xfdesktop-cell-renderer-icon-label.ts constructor (pspec defaults); metrics from DomPangoMeasurer in the view, not Pango |
| 252 | `xfdesktop_cell_renderer_icon_label_init` | done | xfdesktop-cell-renderer-icon-label.ts constructor; metrics from DomPangoMeasurer in the view, not Pango |
| 271 | `xfdesktop_cell_renderer_icon_label_set_property` | done | xfdesktop-cell-renderer-icon-label.ts propertyChanged; metrics from DomPangoMeasurer in the view, not Pango |
| 335 | `xfdesktop_cell_renderer_icon_label_get_property` | done | xfdesktop-cell-renderer-icon-label.ts GObject store, getAttributes copy; metrics from DomPangoMeasurer in the view, not Pango |
| 397 | `xfdesktop_cell_renderer_icon_label_finalize` | done | xfdesktop-cell-renderer-icon-label.ts dispose; metrics from DomPangoMeasurer in the view, not Pango |
| 411 | `xfdesktop_cell_renderer_icon_label_render` | done | xfdesktop-cell-renderer-icon-label.ts render() returns box, focus and layout origin; metrics from DomPangoMeasurer in the view, not Pango |
| 476 | `xfdesktop_cell_renderer_icon_label_get_preferred_width` | done | xfdesktop-cell-renderer-icon-label.ts getPreferredWidthImpl; metrics from DomPangoMeasurer in the view, not Pango |
| 520 | `xfdesktop_cell_renderer_icon_label_get_preferred_height` | done | xfdesktop-cell-renderer-icon-label.ts getPreferredHeightImpl; metrics from DomPangoMeasurer in the view, not Pango |
| 554 | `xfdesktop_cell_renderer_icon_label_get_preferred_height_for_width` | done | xfdesktop-cell-renderer-icon-label.ts getPreferredHeightForWidthImpl; metrics from DomPangoMeasurer in the view, not Pango |
| 586 | `xfdesktop_cell_renderer_icon_label_get_preferred_width_for_height` | done | xfdesktop-cell-renderer-icon-label.ts getPreferredWidthForHeightImpl; metrics from DomPangoMeasurer in the view, not Pango |
| 618 | `xfdesktop_cell_renderer_icon_label_get_aligned_area` | done | xfdesktop-cell-renderer-icon-label.ts getAlignedArea; metrics from DomPangoMeasurer in the view, not Pango |
| 638 | `get_size` | done | xfdesktop-cell-renderer-icon-label.ts getSize over icon-label-geometry.ts getSize; metrics from DomPangoMeasurer in the view, not Pango |
| 677 | `create_layout` | done | xfdesktop-cell-renderer-icon-label.ts createLayout (PangoLayout spec, extents from a PangoMeasurer); metrics from DomPangoMeasurer in the view, not Pango |
| 786 | `xfdesktop_cell_renderer_icon_label_new` | done | xfdesktop-cell-renderer-icon-label.ts xfdesktopCellRendererIconLabelNew; metrics from DomPangoMeasurer in the view, not Pango |

## src/xfdesktop-clipboard-manager.c (18 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 144 | `xfdesktop_clipboard_manager_get_type` | done | xfdesktop-clipboard-manager.ts: class XfdesktopClipboardManager, static typeName |
| 173 | `xfdesktop_clipboard_manager_class_init` | done | xfdesktop-clipboard-manager.ts: "changed" signal (RUN_FIRST, no class handler), readable can-paste default FALSE |
| 217 | `xfdesktop_clipboard_manager_init` | done | xfdesktop-clipboard-manager.ts: constructor, x-special/gnome-copied-files atom |
| 228 | `xfdesktop_clipboard_manager_finalize` | done | xfdesktop-clipboard-manager.ts: finalize at last unref releases files, unsubscribes owner-change, drops the singleton |
| 258 | `xfdesktop_clipboard_manager_get_property` | done | xfdesktop-clipboard-manager.ts: getProperty('can-paste') |
| 280 | `xfdesktop_clipboard_manager_file_destroyed` | done | xfdesktop-clipboard-manager.ts: fileDestroyed(icon); the model calls it when it drops an icon (JS has no weak ref notify) |
| 299 | `xfdesktop_clipboard_manager_owner_changed` | done | xfdesktop-clipboard-manager.ts: ownerChanged, the fileClipboard.subscribe callback; ref until targets arrive |
| 319 | `xfdesktop_clipboard_manager_contents_received` | done | xfdesktop-clipboard-manager.ts: contentsReceived, copy/move destination lists, transferFiles, clear of an owned cut, faked owner-change |
| 421 | `xfdesktop_clipboard_manager_targets_received` | done | xfdesktop-clipboard-manager.ts: targetsReceived, can-paste from fileClipboard.get(), changed + notify, unref |
| 460 | `xfdesktop_clipboard_manager_get_callback` | done | xfdesktop-clipboard-manager.ts: getCallback(target): text/uri-list, gnome-copied-files, UTF8_STRING |
| 515 | `xfdesktop_clipboard_manager_clear_callback` | done | xfdesktop-clipboard-manager.ts: clearCallback, run when the shared revision changes (ownership lost) |
| 540 | `xfdesktop_clipboard_manager_transfer_files` | done | xfdesktop-clipboard-manager.ts: transferFiles, prepend order, fileClipboard.set, faked owner-change (Broadway has no selection notification) |
| 599 | `xfdesktop_clipboard_manager_get_for_display` | done | xfdesktop-clipboard-manager.ts: static getForDisplay(fileClipboard, fileUtils), one manager per clipboard plus a ref |
| 645 | `xfdesktop_clipboard_manager_has_cutted_file` | done | xfdesktop-clipboard-manager.ts: hasCuttedFile (icon identity, as C) |
| 666 | `xfdesktop_clipboard_manager_copy_files` | done | xfdesktop-clipboard-manager.ts: copyFiles |
| 685 | `xfdesktop_clipboard_manager_cut_files` | done | xfdesktop-clipboard-manager.ts: cutFiles |
| 693 | `xfdesktop_clipboard_manager_get_can_paste` | done | xfdesktop-clipboard-manager.ts: getCanPaste |
| 719 | `xfdesktop_clipboard_manager_paste_files` | done | xfdesktop-clipboard-manager.ts: pasteFiles(targetFile); widget and new_files_closure dropped (C never invokes the closure) |

## src/xfdesktop-file-icon-manager.c (134 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 155 | `monitor_data_for_icon_view` | done | xfdesktop-file-icon-manager.ts monitorDataForIconView |
| 170 | `monitor_data_free` | done | xfdesktop-file-icon-manager.ts monitorDataFree; holder destroy, filter dispose, icon view handlers released |
| 196 | `monitor_configuration_response_data_free` | done | xfdesktop-file-icon-manager.ts monitorConfigurationResponseDataFree |
| 217 | `create_desktop_file_with_position_data_free` | done | xfdesktop-file-icon-manager.ts createDesktopFileWithPositionDataFree |
| 234 | `xds_drop_data_free` | done | JS lifetime; XdsDropData holds nothing to release |
| 391 | `xfdesktop_file_icon_manager_class_init` | done | xfdesktop-file-icon-manager.ts constructor; vfuncs are the *Impl overrides, show-delete-menu property |
| 444 | `xfdesktop_file_icon_manager_init` | done | xfdesktop-file-icon-manager.ts constructor; field defaults (ready false, show_delete_menu true) |
| 455 | `xfdesktop_file_icon_manager_constructed` | done | xfdesktop-file-icon-manager.ts constructor; GIO reads (folder info, positions load) awaited in xfdesktopFileIconManagerNew |
| 575 | `xfdesktop_file_icon_manager_set_property` | done | xfdesktop-file-icon-manager.ts constructor |
| 601 | `xfdesktop_file_icon_manager_get_property` | done | xfdesktop-file-icon-manager.ts propertyChanged; GObject property show-delete-menu; getFolder() |
| 627 | `xfdesktop_file_icon_manager_dispose` | done | xfdesktop-file-icon-manager.ts dispose; disposeAsync; dispose() starts it |
| 665 | `xfdesktop_file_icon_manager_finalize` | done | xfdesktop-file-icon-manager.ts dispose; second half of disposeAsync: position store flush, clipboard ref, D-Bus cleanup |
| 694 | `toplevel_window_for_monitor_data` | done | xfdesktop-file-icon-manager.ts toplevelWindowForMonitorData |
| 703 | `xfdesktop_file_icon_manager_open_icon` | done | xfdesktop-file-icon-manager.ts openIcon |
| 715 | `xfdesktop_file_icon_menu_executed` | done | xfdesktop-file-icon-manager.ts menuExecuted |
| 720 | `xfdesktop_file_icon_menu_open_all` | done | xfdesktop-file-icon-manager.ts menuOpenAll |
| 725 | `xfdesktop_file_icon_manager_rename` | done | xfdesktop-file-icon-manager.ts rename |
| 761 | `xfdesktop_file_icon_menu_rename` | done | xfdesktop-file-icon-manager.ts menuRename |
| 766 | `xfdesktop_file_icon_manager_delete_selected` | done | xfdesktop-file-icon-manager.ts deleteSelected |
| 793 | `xfdesktop_file_icon_menu_app_info_executed` | done | xfdesktop-file-icon-manager.ts menuAppInfoExecuted |
| 829 | `xfdesktop_file_icon_menu_open_folder` | done | xfdesktop-file-icon-manager.ts menuOpenFolder |
| 844 | `xfdesktop_file_icon_menu_open_desktop` | done | xfdesktop-file-icon-manager.ts menuOpenDesktop |
| 857 | `xfdesktop_file_icon_menu_other_app` | done | xfdesktop-file-icon-manager.ts menuOtherApp |
| 871 | `xfdesktop_file_icon_menu_set_default_app` | done | xfdesktop-file-icon-manager.ts menuSetDefaultApp |
| 885 | `xfdesktop_file_icon_manager_cut_selected_files` | done | xfdesktop-file-icon-manager.ts cutSelectedFiles |
| 895 | `xfdesktop_file_icon_menu_cut` | done | xfdesktop-file-icon-manager.ts menuCut |
| 900 | `xfdesktop_file_icon_manager_copy_selected_files` | done | xfdesktop-file-icon-manager.ts copySelectedFiles |
| 910 | `xfdesktop_file_icon_menu_copy` | done | xfdesktop-file-icon-manager.ts menuCopy |
| 915 | `xfdesktop_file_icon_menu_trash` | done | xfdesktop-file-icon-manager.ts menuTrash |
| 920 | `xfdesktop_file_icon_menu_delete` | done | xfdesktop-file-icon-manager.ts menuDelete |
| 925 | `xfdesktop_file_icon_menu_paste` | done | xfdesktop-file-icon-manager.ts menuPaste |
| 930 | `xfdesktop_file_icon_manager_paste_into_folder` | done | xfdesktop-file-icon-manager.ts pasteIntoFolder |
| 946 | `xfdesktop_file_icon_menu_paste_into_folder` | done | xfdesktop-file-icon-manager.ts menuPasteIntoFolder |
| 951 | `xfdesktop_file_icon_menu_arrange_icons` | done | xfdesktop-file-icon-manager.ts menuArrangeIcons |
| 958 | `xfdesktop_file_icon_menu_next_background` | done | xfdesktop-file-icon-manager.ts menuNextBackground |
| 965 | `xfdesktop_file_icon_manager_show_selected_properties` | done | xfdesktop-file-icon-manager.ts showSelectedProperties |
| 981 | `xfdesktop_file_icon_menu_properties` | done | xfdesktop-file-icon-manager.ts menuProperties |
| 986 | `xfdesktop_file_icon_manager_desktop_properties` | done | xfdesktop-file-icon-manager.ts desktopProperties |
| 999 | `xfdesktop_menu_item_from_app_info` | done | xfdesktop-file-icon-manager.ts menuItemFromAppInfo |
| 1040 | `xfdesktop_file_icon_menu_free_icon_list_idled` | done | xfdesktop-file-icon-manager.ts menuFreeIconList; menuFreeIconList idle |
| 1047 | `xfdesktop_file_icon_menu_free_icon_list` | done | xfdesktop-file-icon-manager.ts menuFreeIconList; menu deactivate -> menuFreeIconList |
| 1052 | `desktop_file_created` | done | xfdesktop-file-icon-manager.ts desktopFileCreated |
| 1086 | `xfdesktop_file_icon_menu_edit_launcher` | done | xfdesktop-file-icon-manager.ts menuEditLauncher |
| 1121 | `xfdesktop_file_icon_menu_create_launcher` | done | xfdesktop-file-icon-manager.ts menuCreateLauncher |
| 1144 | `xfdesktop_file_icon_manager_create_folder` | done | xfdesktop-file-icon-manager.ts createFolder |
| 1162 | `xfdesktop_file_icon_menu_create_folder` | done | xfdesktop-file-icon-manager.ts menuCreateFolder |
| 1170 | `create_from_template` | done | xfdesktop-file-icon-manager.ts createFromTemplate |
| 1189 | `xfdesktop_file_icon_template_item_activated` | done | xfdesktop-file-icon-manager.ts templateItemActivated |
| 1197 | `compare_template_files` | done | xfdesktop-file-icon-manager.ts compareTemplateFiles |
| 1219 | `xfdesktop_file_icon_menu_fill_template_menu` | done | xfdesktop-file-icon-manager.ts fillTemplateMenu |
| 1311 | `xfdesktop_menu_create_menu_item_from_thunarx_menu_item` | not done (out of scope) | HAVE_THUNARX absent |
| 1367 | `xfdesktop_settings_launch` | done | xfdesktop-file-icon-manager.ts settingsLaunch |
| 1389 | `update_icon_monitors` | done | xfdesktop-file-icon-manager.ts updateIconMonitors |
| 1420 | `attach_monitor_model` | done | xfdesktop-file-icon-manager.ts attachMonitorModel |
| 1432 | `attach_monitor_models` | done | xfdesktop-file-icon-manager.ts attachMonitorModels |
| 1447 | `maybe_complete_monitor_update` | done | xfdesktop-file-icon-manager.ts maybeCompleteMonitorUpdate |
| 1461 | `request_monitor_update` | done | xfdesktop-file-icon-manager.ts requestMonitorUpdate |
| 1467 | `xfdesktop_file_icon_manager_freeze` | done | xfdesktop-file-icon-manager.ts freezeImpl |
| 1474 | `xfdesktop_file_icon_manager_thaw` | done | xfdesktop-file-icon-manager.ts thawImpl |
| 1484 | `finish_create_icon_view` | done | xfdesktop-file-icon-manager.ts finishCreateIconView |
| 1558 | `config_chooser_dialog_response` | done | xfdesktop-file-icon-manager.ts configChooserDialogResponse |
| 1587 | `monitor_configuration_response_data_free_closure` | done | xfdesktop-file-icon-manager.ts monitorConfigurationResponseDataFreeClosure |
| 1592 | `begin_create_icon_view` | done | xfdesktop-file-icon-manager.ts beginCreateIconView; try_migrate awaited; monitor chooser through dialog runner |
| 1698 | `xfdesktop_file_icon_manager_desktop_added` | done | xfdesktop-file-icon-manager.ts desktopAddedImpl |
| 1706 | `xfdesktop_file_icon_manager_desktop_removed` | done | xfdesktop-file-icon-manager.ts desktopRemovedImpl |
| 1742 | `xfdesktop_file_icon_manager_get_focused_desktop` | done | xfdesktop-file-icon-manager.ts getFocusedDesktopImpl |
| 1760 | `add_menu_item` | done | xfdesktop-file-icon-manager-menu.ts addMenuItem |
| 1785 | `add_menu_separator` | done | xfdesktop-file-icon-manager-menu.ts addMenuSeparator |
| 1792 | `xfdesktop_file_icon_manager_get_context_menu` | done | xfdesktop-file-icon-manager.ts getContextMenuImpl |
| 2302 | `xfdesktop_file_icon_manager_activate_icons` | done | xfdesktop-file-icon-manager.ts activateIcons |
| 2310 | `xfdesktop_file_icon_manager_toggle_cursor_icon` | done | xfdesktop-file-icon-manager.ts toggleCursorIcon |
| 2319 | `xfdesktop_file_icon_manager_select_all_icons` | done | xfdesktop-file-icon-manager.ts selectAllIcons |
| 2328 | `xfdesktop_file_icon_manager_unselect_all_icons` | done | xfdesktop-file-icon-manager.ts unselectAllIcons |
| 2337 | `xfdesktop_file_icon_manager_sort_icons` | done | xfdesktop-file-icon-manager.ts sortIconsImpl |
| 2361 | `xfdesktop_file_icon_manager_reload` | done | xfdesktop-file-icon-manager.ts reloadImpl |
| 2378 | `xfdesktop_file_icon_manager_get_cached_icon_position` | done | xfdesktop-file-icon-manager.ts getCachedIconPosition |
| 2407 | `update_icon_position` | done | xfdesktop-file-icon-manager.ts updateIconPosition |
| 2435 | `clear_icon_position` | done | xfdesktop-file-icon-manager.ts clearIconPosition |
| 2443 | `linear_pos` | done | xfdesktop-file-icon-manager.ts linearPos |
| 2452 | `xfdesktop_file_icon_manager_start_grid_resize` | done | xfdesktop-file-icon-manager.ts startGridResize |
| 2520 | `xfdesktop_file_icon_manager_end_grid_resize` | done | xfdesktop-file-icon-manager.ts endGridResize |
| 2530 | `xfdesktop_file_icon_manager_get_selected_icons` | done | xfdesktop-file-icon-manager.ts getSelectedIcons |
| 2552 | `find_active_monitor_data` | done | xfdesktop-file-icon-manager.ts findActiveMonitorData |
| 2568 | `file_icon_manager_action_create_folder` | done | xfdesktop-file-icon-manager.ts actionCreateFolder |
| 2576 | `file_icon_manager_action_create_document` | done | xfdesktop-file-icon-manager.ts actionCreateDocument |
| 2584 | `file_icon_manager_action_open` | done | xfdesktop-file-icon-manager.ts actionOpen |
| 2592 | `file_icon_manager_action_open_with_other` | done | xfdesktop-file-icon-manager.ts actionOpenWithOther; empty upstream (TODO) |
| 2597 | `file_icon_manager_action_open_filesystem` | done | xfdesktop-file-icon-manager.ts actionOpenFilesystem |
| 2612 | `file_icon_manager_action_open_home` | done | xfdesktop-file-icon-manager.ts actionOpenHome |
| 2627 | `file_icon_manager_action_open_trash` | done | xfdesktop-file-icon-manager.ts actionOpenTrash |
| 2642 | `file_icon_manager_action_rename` | done | xfdesktop-file-icon-manager.ts actionRename |
| 2650 | `file_icon_manager_action_cut` | done | xfdesktop-file-icon-manager.ts actionCut |
| 2658 | `file_icon_manager_action_copy` | done | xfdesktop-file-icon-manager.ts actionCopy |
| 2666 | `file_icon_manager_action_paste` | done | xfdesktop-file-icon-manager.ts actionPaste |
| 2677 | `file_icon_manager_action_paste_into_folder` | done | xfdesktop-file-icon-manager.ts actionPasteIntoFolder |
| 2685 | `file_icon_manager_action_trash` | done | xfdesktop-file-icon-manager.ts actionTrash |
| 2693 | `file_icon_manager_action_delete` | done | xfdesktop-file-icon-manager.ts actionDelete |
| 2701 | `file_icon_manager_action_empty_trash` | done | xfdesktop-file-icon-manager.ts actionEmptyTrash |
| 2708 | `file_icon_manager_action_toggle_show_hidden` | done | xfdesktop-file-icon-manager.ts actionToggleShowHidden |
| 2715 | `file_icon_manager_action_properties` | done | xfdesktop-file-icon-manager.ts actionProperties |
| 2723 | `file_icon_manager_action_fixup` | done | xfdesktop-file-icon-manager.ts fileIconManagerActionFixup |
| 2792 | `accel_map_changed` | done | xfdesktop-file-icon-manager.ts fileIconAccelMapChanged |
| 2802 | `xfdesktop_file_icon_manager_clipboard_changed` | done | xfdesktop-file-icon-manager.ts clipboardChanged |
| 2826 | `icon_is_writable_directory` | done | file-icons/drop-action.ts iconIsWritableDirectory |
| 2835 | `files_are_on_same_filesystem` | done | file-icons/drop-action.ts filesAreOnSameFilesystem |
| 2843 | `file_is_writable_cached` | done | file-icons/drop-action.ts fileIsWritableCached |
| 2864 | `select_drag_action` | done | xfdesktop-file-icon-manager.ts selectDragAction; drop-action.ts selectDragAction (async GIO queries) plus manager do_ask branch |
| 2993 | `determine_icon_on_drop_dest` | done | xfdesktop-file-icon-manager.ts determineIconOnDropDest |
| 3006 | `handle_drag_highlight` | done | xfdesktop-file-icon-manager.ts handleDragHighlight |
| 3020 | `xfdesktop_file_icon_manager_drag_motion` | done | xfdesktop-file-icon-manager.ts dragMotion; status sent after awaited select_drag_action, serial guard |
| 3088 | `fetch_xds_property` | done | xfdesktop-file-icon-manager.ts fetchXdsProperty |
| 3124 | `update_xds_property` | done | xfdesktop-file-icon-manager.ts updateXdsProperty |
| 3135 | `handle_files_drop_data` | done | xfdesktop-file-icon-manager.ts handleFilesDropData |
| 3225 | `handle_xdnd_direct_save_drop_data` | done | xfdesktop-file-icon-manager.ts handleXdndDirectSaveDropData |
| 3281 | `show_xds_drop_error` | done | xfdesktop-file-icon-manager.ts showXdsDropError |
| 3295 | `close_xds_file_ready` | done | xfdesktop-file-icon-manager.ts closeXdsFileReady |
| 3315 | `write_all_xds_data_ready` | done | xfdesktop-file-icon-manager.ts writeAllXdsDataReady |
| 3335 | `create_xds_file_ready` | done | xfdesktop-file-icon-manager.ts createXdsFileReady |
| 3359 | `handle_application_octet_stream_drop_data` | done | xfdesktop-file-icon-manager.ts handleApplicationOctetStreamDropData |
| 3412 | `handle_netscape_url_drop_data` | done | xfdesktop-file-icon-manager.ts handleNetscapeUrlDropData |
| 3468 | `get_dragged_files_for_icons` | done | xfdesktop-file-icon-manager.ts getDraggedFilesForIcons |
| 3495 | `xfdesktop_file_icon_manager_drag_data_received` | done | xfdesktop-file-icon-manager.ts dragDataReceivedHandler |
| 3554 | `handle_xdnd_direct_save_drop` | done | xfdesktop-file-icon-manager.ts handleXdndDirectSaveDrop |
| 3605 | `xfdesktop_file_icon_manager_drag_drop` | done | xfdesktop-file-icon-manager.ts dragDrop; XDS target: name resolved (async next_new_file_name) before the data request |
| 3655 | `xfdesktop_file_icon_manager_drag_leave` | done | xfdesktop-file-icon-manager.ts dragLeave |
| 3673 | `xfdesktop_dnd_item` | done | xfdesktop-file-icon-manager.ts xfdesktopDndItem |
| 3683 | `xfdesktop_file_icon_manager_drag_drop_ask` | done | xfdesktop-file-icon-manager.ts dragDropAsk; popup through dialog runner; nested main loop is the deactivate wait |
| 3743 | `xfdesktop_file_icon_manager_drag_data_get` | done | xfdesktop-file-icon-manager.ts dragDataGet |
| 3786 | `model_ready` | done | xfdesktop-file-icon-manager.ts modelReady |
| 3805 | `model_error` | done | xfdesktop-file-icon-manager.ts modelError |
| 3852 | `model_icon_removed` | done | xfdesktop-file-icon-manager.ts modelIconRemoved |
| 3860 | `xfdesktop_file_icon_manager_icon_moved` | done | xfdesktop-file-icon-manager.ts iconMoved |
| 3881 | `xfdesktop_file_icon_manager_activate_selected` | done | xfdesktop-file-icon-manager.ts activateSelected |
| 3898 | `xfdesktop_file_icon_manager_new` | done | xfdesktop-file-icon-manager.ts xfdesktopFileIconManagerNew; xfdesktopFileIconManagerNew (async) |

## src/xfdesktop-file-icon-model-filter.c (12 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 110 | `xfdesktop_file_icon_model_filter_class_init` | done | file-icons/xfdesktop-file-icon-model-filter.ts: constructor, nine boolean properties with upstream defaults |
| 207 | `xfdesktop_file_icon_model_filter_init` | done | file-icons/xfdesktop-file-icon-model-filter.ts: field defaults |
| 220 | `xfdesktop_file_icon_model_filter_constructed` | done | file-icons/xfdesktop-file-icon-model-filter.ts: constructed, xfconfGPropertyBind of the nine settings; tested |
| 234 | `xfdesktop_file_icon_model_filter_set_property` | done | file-icons/xfdesktop-file-icon-model-filter.ts: propertyChanged then refilter, keeps the show-unknown-volume into show_device_volumes bug; tested |
| 302 | `xfdesktop_file_icon_model_filter_get_property` | done | GObject property store; getShowUnknownVolumes for the field only init sets |
| 361 | `xfdesktop_file_icon_model_filter_finalize` | done | file-icons/xfdesktop-file-icon-model-filter.ts: dispose disconnects child signals and xfconf bindings; tested |
| 368 | `xfdesktop_file_icon_model_filter_visible` | done | file-icons/xfdesktop-file-icon-model-filter.ts: filterVisible/iconVisible over XfdesktopIconPositionConfigs.lookup and the monitor's primary flag; tested |
| 389 | `is_special_file_visible` | done | file-icons/xfdesktop-file-icon-model-filter.ts: isSpecialFileVisible; tested |
| 404 | `is_volume_visible` | done | file-icons/xfdesktop-file-icon-model-filter.ts: isVolumeVisible over the declared GVolume/GMount/GDrive API; unreachable in the wasm build (empty GVolumeMonitor) |
| 474 | `is_regular_file_visible` | done | file-icons/xfdesktop-file-icon-model-filter.ts: isRegularFileVisible; tested |
| 479 | `xfdesktop_file_icon_model_filter_new` | done | file-icons/xfdesktop-file-icon-model-filter.ts: constructor(properties); the GtkTreeModelFilter part is the class's own keyed filter, emitting row-inserted/changed/deleted; tested |
| 497 | `xfdesktop_file_icon_model_filter_get_icon` | done | file-icons/xfdesktop-file-icon-model-filter.ts: getIcon(key); tested |

## src/xfdesktop-file-icon-model.c (44 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 48 | `add_file_data_free` | done | file-icons/xfdesktop-file-icon-model.ts: addFileDataFree cancels the GCancellable |
| 61 | `changed_file_data_free` | done | file-icons/xfdesktop-file-icon-model.ts: changedFileDataFree |
| 200 | `xfdesktop_file_icon_model_class_init` | done | file-icons/xfdesktop-file-icon-model.ts: constructor; signals ready, error, icon-position-request (icon, position out, returns monitor), icon-removed |
| 297 | `xfdesktop_file_icon_model_tree_model_init` | done | getValue override |
| 303 | `xfdesktop_file_icon_model_init` | done | field defaults (show-thumbnails, sort-folders-before-files TRUE) |
| 321 | `xfdesktop_file_icon_model_constructed` | done | constructed: thumbnailer signal, seven GVolumeMonitor signals, two xfconf bindings |
| 356 | `xfdesktop_file_icon_model_set_property` | done | propertyChanged; tested (sort-folders-before-files) |
| 387 | `xfdesktop_file_icon_model_get_property` | done | GObject property store, getChannel, getGdkScreen |
| 418 | `xfdesktop_file_icon_model_finalize` | done | dispose: timer, cancellables, monitors, volume signals, thumbnailer, leases; tested (watches and leases released) |
| 464 | `xfdesktop_file_icon_model_get_value` | done | getValue: GIcon for image columns, icon position (or the caller's), priorities 0-4; tested |
| 572 | `xfdesktop_file_icon_model_item_free` | done | modelItemFree disconnects and disposes the icon |
| 582 | `check_create_desktop_folder` | done | checkCreateDesktopFolder with the desktop-folder-error patch order; CANT_CREATE text "Error creating directory <path>: <strerror>", DESKTOP_NOT_FOLDER text; tested |
| 619 | `add_icon` | done | addIcon: icon-position-request, label/pixbuf-changed to row-changed, then the image load; tested |
| 646 | `remove_icon` | done | removeIcon; tested (icon-removed) |
| 677 | `add_special_file_icon` | done | addSpecialFileIcon; tested |
| 685 | `add_volume_icon` | done | addVolumeIcon through an XfdesktopVolumeIconFactory; no factory in this build (xfdesktop-volume-icon.c out of scope), never reached with the empty GVolumeMonitor |
| 700 | `add_mount_icon` | done | addMountIcon; same as add_volume_icon |
| 715 | `volume_added` | done | volumeAdded |
| 723 | `volume_removed` | done | volumeRemoved |
| 732 | `volume_changed` | done | volumeChanged |
| 740 | `mount_added` | done | mountAdded |
| 762 | `mount_removed` | done | mountRemoved |
| 777 | `mount_changed` | done | mountChanged |
| 785 | `mount_pre_unmount` | done | mountPreUnmount |
| 802 | `load_removable_media` | done | loadRemovableMedia over GVolumeMonitor (empty, as GIO in the wasm build) |
| 823 | `queue_thumbnail` | done | queueThumbnail through XfdesktopModelThumbnailer (PlatformServices.thumbnails); tested |
| 837 | `add_regular_icon` | done | addRegularIcon (the icon is built first, its constructor reads the file) |
| 854 | `file_info_loaded_for_add` | done | fileInfoLoadedForAdd; tested |
| 874 | `file_info_loaded_for_change` | done | fileInfoLoadedForChange; tested (desktop entry relabel) |
| 900 | `file_monitor_changed` | done | fileMonitorChanged over gio.ts GFileMonitor events (diff of FileSystem.watch); RENAMED by inode keeps the position; tested |
| 1062 | `update_file_info_done` | done | updateFileInfoDone |
| 1082 | `update_file_info` | done | updateFileInfo |
| 1106 | `metadata_update_timer` | done | metadataUpdateTimer |
| 1116 | `metadata_monitor_changed` | done | metadataMonitorChanged, 5 s cool-down; the monitor exists only when a data dir has gvfs-metadata/ |
| 1138 | `enumerator_close_done` | done | enumeratorCloseDone (nothing to close: one readdir) |
| 1143 | `enumerator_files_ready` | done | fileEnumeratorReady batch loop of 10; NOT_FOUND skipped as GLocalFileEnumerator does; tested |
| 1219 | `file_enumerator_ready` | done | fileEnumeratorReady listing step; FOLDER_LIST_FAILED; tested |
| 1247 | `thumbnail_ready` | done | thumbnailReady; tested |
| 1265 | `xfdesktop_file_icon_model_set_show_thumbnails` | done | xfdesktopFileIconModelSetShowThumbnails |
| 1287 | `xfdesktop_file_icon_model_new` | done | constructor(properties) |
| 1298 | `xfdesktop_file_icon_model_get_icon` | done | getIcon(iter); tested |
| 1314 | `xfdesktop_file_icon_model_get_icon_for_file` | done | getIconForFile by g_file_get_uri sort key; tested |
| 1326 | `xfdesktop_file_icon_model_get_icon_iter` | done | getIconIter returns the iter or undefined; tested |
| 1338 | `xfdesktop_file_icon_model_reload` | done | reload: removes every row, clear, check_create, specials, removable media, enumeration; icon-removed deferred to ready; tested |

## src/xfdesktop-file-icon.c (23 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 62 | `xfdesktop_file_icon_class_init` | done | file-icons/xfdesktop-file-icon.ts: XfdesktopFileIcon, gicon property, vfunc slots |
| 84 | `xfdesktop_file_icon_init` | done | empty |
| 87 | `xfdesktop_file_icon_finalize` | done | dispose retires the image lease drawn from the GIcon |
| 100 | `xfdesktop_file_icon_set_property` | done | propertyChanged('gicon') invalidates then stores |
| 121 | `xfdesktop_file_icon_get_property` | done | GObject property store |
| 140 | `xfdesktop_file_icon_get_identifier` | done | getIdentifierImpl: path, else URI; tested |
| 155 | `xfdesktop_file_icon_activate` | done | activateImpl through XfdesktopFileIconUtils (openFolders, execute, launch); reachable once the manager calls activate |
| 188 | `xfdesktop_file_icon_peek_file_info` | done | peekFileInfo (GFileInfo from gio.ts) |
| 203 | `xfdesktop_file_icon_peek_filesystem_info` | done | peekFilesystemInfo |
| 218 | `xfdesktop_file_icon_peek_file` | done | peekFile |
| 233 | `xfdesktop_file_icon_update_file_info` | done | updateFileInfo (awaitable) |
| 247 | `xfdesktop_file_icon_can_rename_file` | done | canRenameFile; tested |
| 262 | `xfdesktop_file_icon_can_delete_file` | done | canDeleteFile |
| 277 | `xfdesktop_file_icon_is_hidden_file` | done | isHiddenFile; tested |
| 289 | `xfdesktop_file_icon_add_emblems` | done | addEmblems builds the GEmblemedIcon from metadata::emblems (null without gvfsd-metadata); the renderer draws the base icon only until shared emblem compositing exists |
| 331 | `xfdesktop_file_icon_invalidate_icon` | done | invalidateIcon |
| 340 | `xfdesktop_file_icon_has_gicon` | done | hasGicon |
| 347 | `xfdesktop_file_icon_get_gicon` | done | getGicon (cached); tested |
| 362 | `xfdesktop_file_icon_get_opacity` | done | getOpacity, default 1.0 |
| 374 | `xfdesktop_file_icon_sort_key_for_file` | done | XfdesktopFileIcon.sortKeyForFile = g_file_get_uri |
| 381 | `xfdesktop_file_icon_peek_sort_key` | done | peekSortKey |
| 409 | `xfdesktop_file_icon_hash` | done | hash: g_str_hash of the path or URI |
| 431 | `xfdesktop_file_icon_equal` | done | XfdesktopFileIcon.equal |

## src/xfdesktop-file-utils.c (78 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 108 | `xfdesktop_file_utils_is_desktop_file` | done | file-utils.ts: isDesktopFile |
| 122 | `xfdesktop_file_utils_file_is_executable` | done | guest MIME alias and subclass graph; 1876 GLib comparisons on frozen guest data, zero mismatches |
| 153 | `xfdesktop_file_utils_format_time_for_display` | done | file-utils.ts: formatTimeForDisplay (C.UTF-8 guest) |
| 204 | `xfdesktop_file_utils_query_key_file` | done | queryKeyFile: byte-key group and value storage, GLib encoding/locale validation and comment ordering; host GLib oracle covers 39 load/Name cases, raw lookups and duplicate-group comments; UTF-8 Map projection for callers; pinned WASM GLib not independently rerun |
| 242 | `xfdesktop_file_utils_get_display_name` | not done (out of scope) | getDisplayName done for representable names; non-UTF-8 GFileInfo display names cannot exist in the guest string file system (coordinator-accepted exclusion) |
| 302 | `xfdesktop_file_utils_next_new_file_name` | done | file-utils.ts: nextNewFileName |
| 334 | `xfdesktop_file_utils_file_icon_list_to_file_list` | done | file-utils.ts: fileIconListToFileList |
| 351 | `xfdesktop_file_utils_file_list_from_string` | not done (out of scope) | fileListFromString done for local paths; nonlocal URI backends do not exist in the guest (coordinator-accepted exclusion) |
| 368 | `xfdesktop_file_utils_file_list_to_string` | not done (out of scope) | fileListToString done for local parse names; nonlocal URI backends do not exist in the guest (coordinator-accepted exclusion) |
| 393 | `xfdesktop_file_utils_file_list_to_uri_array` | done | file-utils.ts: fileListToUriArray |
| 410 | `xfdesktop_file_utils_file_list_free` | done | JS lifetime: file lists are path or URI strings and hold no GFile |
| 420 | `xfdesktop_file_utils_get_fallback_icon` | not done (out of scope) | no caller in the 37729c47 tree (coordinator-accepted exclusion) |
| 463 | `xfdesktop_file_utils_set_window_cursor` | done | file-utils.ts XfdesktopFileUtils.setWindowCursor: GDK_WATCH as 'desktop-file-cursor' busy=true for the parent monitor; no parent, no cursor |
| 479 | `xfdesktop_file_utils_unset_window_cursor` | done | file-utils.ts unsetWindowCursor: busy=false; dispatch() unsets even when the transport throws synchronously |
| 490 | `xfdesktop_file_utils_change_working_directory` | done | file-utils.ts changeWorkingDirectory: process cwd from options.workingDirectory, chdir success = guest stat is a directory |
| 527 | `xfdesktop_file_utils_app_info_launch` | done | file-utils.ts appInfoLaunch: cwd switched for the launch and restored; launcher.launch with pathDirectory = process cwd (entry Path= wins, as GDesktopAppInfo); public API for the file icon manager's open-with |
| 575 | `report_open_folders_error` | done | FileOperationError with upstream launch title and text |
| 587 | `xfdesktop_file_utils_open_folders_fallback` | done | file-utils.ts: spawn real xfce-open --launch FileManager for each URI; retain first failure |
| 622 | `show_folders_finished` | done | file-utils.ts: openFolders: fallback on ShowFolders failure; report original failure only if fallback fails |
| 649 | `xfdesktop_file_utils_open_folders` | done | file-utils.ts openFolders: FileManager1 ShowFolders (ass) then fallback; no proxy: fallback with report_errors, every failure to options.reportError or the first one thrown |
| 689 | `xfdesktop_file_utils_async_handle_error` | done | asyncFileOperationError; local D-Bus expiration only |
| 708 | `rename_cb` | done | file-utils.ts: finishFileOperation from renameFile |
| 716 | `xfdesktop_file_utils_rename_file` | done | renameFile: RenameFile (sss) on the FileManager proxy inside the dispatch cursor; absent proxy Rename Error |
| 760 | `bulk_rename_cb` | done | finishFileOperation (async_handle_error); unreachable without HAVE_THUNARX |
| 768 | `xfdesktop_file_utils_bulk_rename` | done | bulkRename: reference build disables ThunarX; no call, upstream error dialog |
| 824 | `unlink_files_cb` | done | file-utils.ts: finishFileOperation from unlinkFiles |
| 832 | `xfdesktop_file_utils_unlink_files` | done | unlinkFiles: UnlinkFiles (sasss) '' working dir, cursor around dispatch; absent proxy Delete Error |
| 885 | `trash_files_cb` | done | file-utils.ts: finishFileOperation from trashFiles |
| 893 | `xfdesktop_file_utils_trash_files` | done | trashFiles: Trash proxy MoveToTrash (asss), cursor; absent proxy Trash Error with trash service text |
| 946 | `empty_trash_cb` | done | file-utils.ts: finishFileOperation from emptyTrash |
| 954 | `xfdesktop_file_utils_empty_trash` | done | emptyTrash: EmptyTrash (ss), cursor; absent proxy Trash Error |
| 994 | `show_template_creation_error` | done | file-utils.ts: templateCreationError |
| 1015 | `new_empty_file_name` | done | file-utils.ts: newEmptyFileName, used in promptCreate |
| 1023 | `template_create_done` | done | file-utils.ts: createFileFromTemplate completion (copy promise) |
| 1039 | `empty_file_close_done` | done | createFileFromTemplate: the kernel createExclusive creates and closes in one call; a close error gives the same templateCreationError text (the C basename of G_FILE(stream) is an invalid cast, dest basename used) |
| 1057 | `empty_file_create_done` | done | createFileFromTemplate without template: createExclusive error becomes templateCreationError(dest, basename(dest)) |
| 1076 | `xfdesktop_file_utils_create_file_from_template` | not done | exclusive copy/create via real GuestFileSystem and kernel (d31b15a); worker-level translated template prompt and exclusive copy tests pass (f85ec145); browser gate pending |
| 1106 | `folder_create_done` | done | file-utils.ts: folderCreationError and createFolder completion |
| 1134 | `xfdesktop_file_utils_create_folder` | done | mkdirExclusive via real GuestFileSystem/kernel; existing directory and race regression passes; translated worker Create Folder prompt tested (f85ec145); Chromium 1x differential creates DiffFolder in both sessions |
| 1139 | `show_editable_file_create_dialog` | done | file-utils.view.ts showEditableFileCreateDialog: GtkDialog Cancel/Create, default ACCEPT insensitive, 300 wide, hbox border 6, 48px image with 6 margins, prompt label xalign 0, XfceFilenameInput, select up to the last dot, g_filename_from_utf8 error dialog; live after the xfdesktop.view.ts swap |
| 1231 | `xfdesktop_file_utils_prompt_for_template_file_name` | done | file-utils.ts promptForTemplateFileName: STANDARD_ICON from the content type (text/plain fallback), next_new_file_name prefill, title text, g_file_get_child canonical result; needs the worker host wiring |
| 1293 | `xfdesktop_file_utils_prompt_for_new_folder_name` | done | file-utils.ts promptForNewFolderName: inode/directory icon, "New Folder" prefill, Create New Folder title; needs the worker host wiring |
| 1324 | `show_properties_fdo_cb` | done | file-utils.ts: finishFileOperation from ShowItemProperties |
| 1334 | `show_properties_cb` | done | file-utils.ts: finishFileOperation from DisplayFileProperties |
| 1342 | `xfdesktop_file_utils_show_properties_dialog` | done | showPropertiesDialog: FileManager1 ShowItemProperties (ass) for several files or no Xfce proxy, else DisplayFileProperties (sss); cursor around both |
| 1411 | `launch_cb` | done | file-utils.ts: finishFileOperation from launch |
| 1419 | `xfdesktop_file_utils_launch` | done | launch: LaunchFiles (sasss) with the parent's native path, cursor; absent proxy Launch Error |
| 1472 | `execute_finished_cb` | done | file-utils.ts: execute: launch error includes escaped URI basename |
| 1506 | `xfdesktop_file_utils_execute` | done | execute: Execute (ssasss), primary g_markup_printf_escaped of the URI basename; NULL working dir uses the caller's fallbackDirectory, which xfdesktop.worker.ts executionFallback reads as the C does (xfce_rc Path, else XDG desktop dir) |
| 1615 | `display_chooser_cb` | done | file-utils.ts: finishFileOperation from displayAppChooserDialog |
| 1623 | `xfdesktop_file_utils_display_app_chooser_dialog` | done | displayAppChooserDialog: DisplayApplicationChooserDialog (sbbss), cursor; absent proxy Launch Error |
| 1675 | `xfdesktop_file_utils_build_transfer_file_lists` | not done (out of scope) | buildTransferFileLists done for local basenames; nonlocal child semantics need backends the guest lacks (coordinator-accepted exclusion) |
| 1721 | `transfer_files_cb` | done | file-utils.ts: transferFiles: error callback including timeout |
| 1744 | `xfdesktop_file_utils_transfer_files` | done | transferFiles: MoveInto/LinkInto (sassss) with target_uris[0], CopyTo (sasasss); errors (timeouts included) as Transfer Error, absent proxy Transfer Error |
| 1812 | `create_desktop_file_data_free` | done | createDesktopFileDataFree: releases the buffer and AbortSignal |
| 1821 | `create_desktop_file_stdout_data_ready` | done | createDesktopFileStdoutDataReady: EOF branch over the captured stdout, LF trimming over the C string (stops at NUL), empty = G_IO_ERROR_CANCELLED "User cancelled dialog", read/cancel error to the callback |
| 1866 | `xfdesktop_file_utils_create_desktop_file` | not done | createDesktopFile(launcher, argv, signal, callback) with argv from desktopItemEditorArguments; translated manager calls createDesktopFile through its adapter; live editor invocation unverified |
| 1972 | `xfdesktop_file_utils_dbus_init` | done | XfdesktopFileUtils.init: ref count, host session bus as dbus_gconn, three XfdesktopDBusProxy (gdbusproxy.c async init: StartServiceByName su, GetNameOwner s, GetAll s at the owner, NameOwnerChanged watch); no ThunarX proxy |
| 2029 | `xfdesktop_file_utils_peek_trash_proxy` | done | peekTrashProxy |
| 2035 | `xfdesktop_file_utils_peek_filemanager_proxy` | done | peekFilemanagerProxy |
| 2041 | `xfdesktop_file_utils_peek_filemanager_fdo_proxy` | done | peekFilemanagerFdoProxy |
| 2048 | `xfdesktop_file_utils_peek_thunar_proxy` | not done (out of scope) | HAVE_THUNARX |
| 2054 | `xfdesktop_file_utils_peek_thunar_proxy` | done | peekThunarProxy returns null (no HAVE_THUNARX) |
| 2061 | `xfdesktop_file_utils_trash_proxy_new_cb` | done | trashProxyNewCb: NULL on any proxy init error |
| 2068 | `xfdesktop_file_utils_file_manager_proxy_new_cb` | done | fileManagerProxyNewCb |
| 2075 | `xfdesktop_file_utils_file_manager_fdo_proxy_new_cb` | done | fileManagerFdoProxyNewCb |
| 2084 | `xfdesktop_file_utils_thunar_proxy_new_cb` | not done (out of scope) | HAVE_THUNARX |
| 2093 | `xfdesktop_file_utils_dbus_cleanup` | done | cleanup: last reference disposes the proxies (signal watches) and clears them; host owns the bus |
| 2118 | `xfdesktop_thunarx_file_info_get_name` | not done (out of scope) | HAVE_THUNARX is disabled in build-xfdesktop-wasm.sh |
| 2127 | `xfdesktop_thunarx_file_info_get_uri` | not done (out of scope) | HAVE_THUNARX is disabled in build-xfdesktop-wasm.sh |
| 2136 | `xfdesktop_thunarx_file_info_get_parent_uri` | not done (out of scope) | HAVE_THUNARX is disabled in build-xfdesktop-wasm.sh |
| 2154 | `xfdesktop_thunarx_file_info_get_uri_scheme_file` | not done (out of scope) | HAVE_THUNARX is disabled in build-xfdesktop-wasm.sh |
| 2163 | `xfdesktop_thunarx_file_info_get_mime_type` | not done (out of scope) | HAVE_THUNARX is disabled in build-xfdesktop-wasm.sh |
| 2172 | `xfdesktop_thunarx_file_info_has_mime_type` | not done (out of scope) | HAVE_THUNARX is disabled in build-xfdesktop-wasm.sh |
| 2187 | `xfdesktop_thunarx_file_info_is_directory` | not done (out of scope) | HAVE_THUNARX is disabled in build-xfdesktop-wasm.sh |
| 2196 | `xfdesktop_thunarx_file_info_get_file_info` | not done (out of scope) | HAVE_THUNARX is disabled in build-xfdesktop-wasm.sh |
| 2204 | `xfdesktop_thunarx_file_info_get_filesystem_info` | not done (out of scope) | HAVE_THUNARX is disabled in build-xfdesktop-wasm.sh |
| 2212 | `xfdesktop_thunarx_file_info_get_location` | not done (out of scope) | HAVE_THUNARX is disabled in build-xfdesktop-wasm.sh |

## src/xfdesktop-icon-position-configs.c (33 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 137 | `state_str` | not done (out of scope) | compiled only under DEBUG, which the wasm build does not define |
| 179 | `libyaml_strerror` | done | icon-position-yaml.ts: libyamlStrerror |
| 205 | `compare_configs_by_level` | done | icon-positions.ts: compareConfigsByLevel (gint wrap) |
| 213 | `compare_candidates` | done | icon-positions.ts: compareCandidates (gint ABS and wrap) |
| 229 | `xfdesktop_icon_position_monitor_free` | done | JS lifetime; the monitor holds nothing else |
| 237 | `xfdesktop_icon_position_config_new_internal` | done | icon-positions.ts: newInternal, GStrHashTable monitors and icon_positions |
| 248 | `save_icons` | done | icon-position-yaml.ts: saveIcons (event sequence on the libyaml 0.2.5 emitter port, bytes equal to the C oracle); icon-position-store.ts: saveIconsFile (writeFileAtomic for .new + rename) |
| 504 | `save_icons_idled` | done | icon-position-store.ts: saveIconsIdled, g_message on failure |
| 518 | `schedule_save` | done | icon-position-store.ts: scheduleSave, one SAVE_DELAY_S timer |
| 525 | `scalar_equal` | done | icon-position-yaml.ts: scalarEqual (strncmp over the scalar length) |
| 532 | `scalar_to_str` | done | icon-position-yaml.ts: scalarToStr (g_strndup stops at NUL) |
| 540 | `scalar_to_int` | done | icon-position-yaml.ts: scalarToInt, wasm32 strtol (emscripten musl strtox) |
| 569 | `scalar_to_uint` | done | icon-position-yaml.ts: scalarToUint, wasm32 strtoul |
| 598 | `scalar_to_uint64` | done | icon-position-yaml.ts: scalarToUint64, strtoull |
| 627 | `validate_position_config` | done | icon-position-yaml.ts: validatePositionConfig |
| 636 | `validate_monitor_config` | done | icon-position-yaml.ts: validateMonitorConfig |
| 653 | `validate_position` | done | icon-position-yaml.ts: validatePosition |
| 664 | `xfdesktop_icon_position_configs_new` | done | icon-positions.ts: XfdesktopIconPositionConfigs constructor; the file is IconPositionStore.path |
| 675 | `xfdesktop_icon_position_configs_load` | done | icon-position-store.ts: loadConfigs (fopen, reset) and icon-position-yaml.ts: loadConfigsFromBytes (event loop, libyaml 0.2.5 parser port); C oracle corpus, zero mismatches |
| 1151 | `xfdesktop_icon_position_configs_lookup` | done | icon-positions.ts: lookup (guint read back as gint) |
| 1194 | `xfdesktop_icon_position_configs_remove_icon` | done | icon-positions.ts: removeIcon |
| 1208 | `xfdesktop_icon_position_configs_remove_icon_from_all` | done | icon-positions.ts: removeIconFromAll |
| 1220 | `xfdesktop_icon_position_configs_set_icon_position` | done | icon-positions.ts: setIconPosition (position updated in place, keeps its bucket) |
| 1255 | `xfdesktop_icon_position_configs_add_monitor` | done | icon-positions.ts: addMonitor (bucket order, g_list_sort_with_data) |
| 1349 | `xfdesktop_icon_position_configs_assign_monitor` | done | icon-positions.ts: assignMonitor |
| 1374 | `xfdesktop_icon_position_configs_unassign_monitor` | done | icon-positions.ts: unassignMonitor (config_to_monitor is pointer keyed; Map order stands in) |
| 1391 | `xfdesktop_icon_position_configs_delete_config` | done | icon-positions.ts: deleteConfig |
| 1404 | `xfdesktop_icon_position_configs_save` | done | icon-position-store.ts: save |
| 1411 | `xfdesktop_icon_position_configs_free` | done | icon-position-store.ts: dispose (cancels the timer, saves now, awaits the guest write) |
| 1431 | `xfdesktop_icon_position_config_new` | done | icon-positions.ts: newPositionConfig |
| 1437 | `_xfdesktop_icon_position_config_set_icon_position` | done | icon-positions.ts: setIconPosition (free function) |
| 1456 | `xfdesktop_icon_position_config_get_monitor_display_names` | done | icon-positions.ts: getMonitorDisplayNames (bucket order) |
| 1469 | `xfdesktop_icon_position_config_free` | done | JS lifetime; the tables hold nothing else |

## src/xfdesktop-icon-position-migration.c (5 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 34 | `already_migrated` | done | icon-position-store.ts: alreadyMigrated |
| 43 | `mark_migrated` | done | icon-position-store.ts: markMigrated |
| 60 | `get_full_workarea_geom` | done | icon-position-store.ts: getFullWorkareaGeom |
| 80 | `get_icon_view_geometry` | done | icon-position-store.ts: getIconViewGeometry over XfdesktopIconViewHandle.gridGeometryForMetrics (the view built from the mirrored style) |
| 107 | `xfdesktop_icon_positions_try_migrate` | done | icon-position-store.ts: xfdesktopIconPositionsTryMigrate; XfceRc locale from xfceRcLocaleFromEnv (wasm32 musl setlocale), wasm32 strtol in xfce_rc_read_int_entry |

## src/xfdesktop-icon-view-holder.c (14 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 51 | `xfdesktop_icon_view_holder_class_init` | done | xfdesktop-icon-view-holder.ts: class and dispose |
| 58 | `xfdesktop_icon_view_holder_init` | done | xfdesktop-icon-view-holder.ts: private constructor (empty, as upstream) |
| 61 | `xfdesktop_icon_view_holder_finalize` | done | xfdesktop-icon-view-holder.ts: dispose (monitor handlers, container destroy message) |
| 73 | `update_x11_icon_view_geometry` | done | xfdesktop-icon-view-holder.ts: updateX11IconViewGeometry translated (Broadway path); both managers now create holders, worker/view geometry protocol wired and holder cleanup verified |
| 94 | `desktop_monitor_changed` | done | xfdesktop-icon-view-holder.ts: desktopMonitorChanged translated; both managers now create holders, worker/view geometry protocol wired and holder cleanup verified |
| 123 | `init_for_x11` | done | xfdesktop-icon-view-holder.ts: initForX11 (Broadway takes it), xfdesktop-icon-view-holder.view.ts; both managers now create holders, worker/view geometry protocol wired and holder cleanup verified |
| 145 | `forward_button_to_desktop` | not done (out of scope) | ENABLE_WAYLAND |
| 154 | `forward_popup_menu_to_desktop` | not done (out of scope) | ENABLE_WAYLAND |
| 162 | `forward_enter_leave_to_desktop` | not done (out of scope) | ENABLE_WAYLAND |
| 173 | `init_for_wayland` | not done (out of scope) | ENABLE_WAYLAND |
| 210 | `xfdesktop_icon_view_holder_new` | done | xfdesktop-icon-view-holder.ts: XfdesktopIconViewHolder.create / xfdesktopIconViewHolderNew; both managers now create holders, worker/view geometry protocol wired and holder cleanup verified |
| 253 | `xfdesktop_icon_view_holder_get_desktop` | done | xfdesktop-icon-view-holder.ts: getDesktop |
| 259 | `xfdesktop_icon_view_holder_get_icon_view` | done | xfdesktop-icon-view-holder.ts: getIconView |
| 265 | `xfdesktop_icon_view_holder_get_menu_parent` | done | xfdesktop-icon-view-holder.ts: getMenuParentWidget (NULL on Broadway); getMenuParent keeps the handle contract |

## src/xfdesktop-icon-view-manager.c (28 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 89 | `xfdesktop_icon_view_manager_class_init` | done | xfdesktop-icon-view-manager.ts: constructor property defaults, abstract and optional vfuncs |
| 158 | `xfdesktop_icon_view_manager_init` | done | xfdesktop-icon-view-manager.ts: field defaults |
| 166 | `xfdesktop_icon_view_manager_constructed` | done | xfdesktop-icon-view-manager.ts: constructedBase (accel map, G_CONNECT_AFTER, setting_bindings) |
| 191 | `xfdesktop_icon_view_manager_set_property` | done | xfdesktop-icon-view-manager.ts: constructor (construct-only), setProperty/propertyChanged (runs set_property when only the private field differs) |
| 236 | `xfdesktop_icon_view_manager_get_property` | done | xfdesktop-icon-view-manager.ts: getProperty override |
| 279 | `xfdesktop_icon_view_manager_finalize` | done | xfdesktop-icon-view-manager.ts: dispose (accel map handler, action entries, xfconf bindings released) |
| 299 | `xfdesktop_icon_view_manager_set_show_icons_on_primary` | done | xfdesktop-icon-view-manager.ts: setShowIconsOnPrimary |
| 311 | `icon_view_action_activate` | done | xfdesktop-icon-view-manager.ts: iconViewActionActivate |
| 316 | `icon_view_action_toggle_cursor` | done | xfdesktop-icon-view-manager.ts: iconViewActionToggleCursor |
| 321 | `icon_view_action_select_all` | done | xfdesktop-icon-view-manager.ts: iconViewActionSelectAll |
| 329 | `icon_view_action_unselect_all` | done | xfdesktop-icon-view-manager.ts: iconViewActionUnselectAll |
| 334 | `icon_view_action_arrange_icons` | done | xfdesktop-icon-view-manager.ts: iconViewActionArrangeIcons (class vfunc, no dialog) |
| 341 | `icon_view_action_fixup` | done | xfdesktop-icon-view-manager.ts: iconViewActionFixup |
| 370 | `accel_map_changed` | done | xfdesktop-icon-view-manager.ts: accelMapChanged |
| 381 | `xfdesktop_icon_view_manager_get_screen` | done | xfdesktop-icon-view-manager.ts: getScreen |
| 387 | `xfdesktop_icon_view_manager_get_desktops` | done | xfdesktop-icon-view-manager.ts: getDesktops |
| 394 | `xfdesktop_icon_view_manager_get_channel` | done | xfdesktop-icon-view-manager.ts: getChannel |
| 401 | `xfdesktop_icon_view_manager_get_backdrop_manager` | done | xfdesktop-icon-view-manager.ts: getBackdropManager |
| 407 | `xfdesktop_icon_view_manager_get_accel_group` | done | xfdesktop-icon-view-manager.ts: getAccelGroup |
| 413 | `xfdesktop_icon_view_manager_get_show_icons_on_primary` | done | xfdesktop-icon-view-manager.ts: getShowIconsOnPrimary |
| 420 | `xfdesktop_icon_view_manager_desktop_added` | done | xfdesktop-icon-view-manager.ts: desktopAdded |
| 434 | `xfdesktop_icon_view_manager_desktop_removed` | done | xfdesktop-icon-view-manager.ts: desktopRemoved (first link only, as g_list_remove) |
| 448 | `xfdesktop_icon_view_manager_get_focused_desktop` | done | xfdesktop-icon-view-manager.ts: getFocusedDesktop |
| 454 | `xfdesktop_icon_view_manager_get_context_menu` | done | xfdesktop-icon-view-manager.ts: getContextMenu (menu_parent in the result) |
| 473 | `xfdesktop_icon_view_manager_sort_icons` | done | xfdesktop-icon-view-manager.ts: sortIcons; dialog description ARRANGE_ICONS_DIALOG for the view's confirmArrangeIcons; set_bool not awaited, failure ignored |
| 539 | `xfdesktop_icon_view_manager_reload` | done | xfdesktop-icon-view-manager.ts: reload |
| 548 | `xfdesktop_icon_view_manager_freeze` | done | xfdesktop-icon-view-manager.ts: freeze |
| 557 | `xfdesktop_icon_view_manager_thaw` | done | xfdesktop-icon-view-manager.ts: thaw |

## src/xfdesktop-icon-view-model.c (22 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 74 | `xfdesktop_icon_view_model_class_init` | done | xfdesktop-icon-view-model.ts: XfdesktopIconViewModel<Key, Item> |
| 82 | `xfdesktop_icon_view_model_tree_model_init` | done | the class methods |
| 99 | `xfdesktop_icon_view_model_init` | done | key map |
| 109 | `xfdesktop_icon_view_model_finalize` | done | dispose frees every item in list order |
| 127 | `xfdesktop_icon_view_model_get_flags` | done | getFlags; tested |
| 133 | `xfdesktop_icon_view_model_get_n_columns` | done | getNColumns; tested |
| 139 | `xfdesktop_icon_view_model_get_column_type` | done | getColumnType; tested |
| 167 | `xfdesktop_icon_view_model_get_iter` | done | getIter(path) returns iter or null; tested |
| 188 | `xfdesktop_icon_view_model_get_path` | done | getPath; tested |
| 207 | `xfdesktop_icon_view_model_iter_previous` | done | iterPrevious; tested |
| 224 | `xfdesktop_icon_view_model_iter_next` | done | iterNext; tested |
| 241 | `xfdesktop_icon_view_model_iter_parent` | done | iterParent |
| 250 | `xfdesktop_icon_view_model_iter_has_child` | done | iterHasChild |
| 257 | `xfdesktop_icon_view_model_iter_n_children` | done | iterNChildren; tested |
| 272 | `xfdesktop_icon_view_model_iter_children` | done | iterChildren; tested |
| 292 | `xfdesktop_icon_view_model_iter_nth_child` | done | iterNthChild; tested |
| 317 | `xfdesktop_icon_view_model_append` | done | append returns the iter, row-inserted (iter, index); tested |
| 354 | `xfdesktop_icon_view_model_remove` | done | remove; tested |
| 380 | `xfdesktop_icon_view_model_changed` | done | changed; tested |
| 405 | `xfdesktop_icon_view_model_get_model_item` | done | getModelItem(iter) |
| 418 | `xfdesktop_icon_view_model_get_iter_for_key` | done | getIterForKey returns iter or null; tested |
| 443 | `xfdesktop_icon_view_model_clear` | done | clear, keeping upstream's past-the-end path index n; tested |

## src/xfdesktop-icon-view.c (154 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 164 | `view_item_new` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 198 | `view_item_get_iter` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 222 | `view_item_get_path` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 235 | `view_item_free` | done | viewItemFree (drops surface and ref) |
| 255 | `sort_item_new` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 268 | `sort_item_compare` | done | xfdesktop-icon-view.ts sortItemCompare (compareIconLabels) |
| 284 | `sort_item_free` | done | sortItemFree |
| 293 | `int_compare` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 620 | `xfdesktop_icon_view_class_init` | done | xfdesktop-icon-view.ts: bindingSet, settingBindings, propertyRanges, defaultIconViewStyle |
| 980 | `xfdesktop_icon_view_init` | done | XfdesktopIconView constructor |
| 1051 | `xfdesktop_icon_view_constructed` | done | constructor (widget half) + XfdesktopIconViewProxy constructor (xfconf bindings, tooltip-size watch) |
| 1098 | `xfdesktop_icon_view_dispose` | done | dispose() |
| 1126 | `xfdesktop_icon_view_finalize` | done | dispose() |
| 1148 | `xfdesktop_icon_view_set_property` | done | setProperty switch with pspec range check |
| 1259 | `xfdesktop_icon_view_get_property` | done | getProperty switch |
| 1378 | `xfdesktop_icon_view_invalidate_all` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1387 | `xfdesktop_icon_view_invalidate_pixbuf_cache` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1400 | `xfdesktop_icon_view_add_move_binding` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1432 | `xfdesktop_icon_view_clear_drag_event` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1451 | `context_menu_drag_timeout` | done | xfdesktop-icon-view.ts: parent walk is backend.propagateButtonPress; DOM holder offset translated by xfdesktop.view.ts iconViewOwner; right-click release forwards the original press exactly once and cancels timeout (unit) |
| 1484 | `context_menu_drag_timeout_destroy` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1491 | `xfdesktop_icon_view_set_cursor` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1500 | `update_item_under_pointer` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1536 | `xfdesktop_icon_view_button_press` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1695 | `xfdesktop_icon_view_button_release` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1759 | `xfdesktop_icon_view_cancel_keyboard_navigation` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1774 | `keyboard_navigation_timeout` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1782 | `xfdesktop_icon_view_keyboard_navigate` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1856 | `xfdesktop_icon_view_key_press` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1894 | `xfdesktop_icon_view_focus_in` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1908 | `xfdesktop_icon_view_focus_out` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1927 | `xfdesktop_icon_view_maybe_begin_drag` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 1968 | `xfdesktop_icon_view_show_tooltip` | done | icon-view-remote.ts and proxy: asynchronous query-icon-tooltip reply, timeout fallback to model columns, stale pointer replies rejected; unit regression; GTK popup placement parity unverified |
| 2049 | `xfdesktop_icon_view_xfconf_tooltip_icon_size_changed` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2058 | `xfdesktop_icon_view_motion_notify` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2178 | `xfdesktop_icon_view_leave_notify` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2198 | `xfdesktop_icon_view_get_surface_for_item` | done | icon-raster.ts (`scalePixbufTwoStage`, `applySymbolicRecolor`, `pixbufSurface`, `rasterIconUrl`), `IconSurface.stage1`/`symbolic`, and `xfdesktop-icon-view.ts` / `xfdesktop-icon-view.view.ts`: decode, two-stage thumbnail scaling, symbolic icon foreground compositing, lucent alpha, and PNG surface cache wired |
| 2309 | `xfdesktop_icon_view_drag_begin` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2331 | `free_dragged_icons` | done | JS lifetime (list held on context.objects) |
| 2336 | `xfdesktop_icon_view_drag_data_get` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2385 | `xfdesktop_icon_view_drag_motion` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2438 | `xfdesktop_icon_view_drag_leave` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2445 | `grid_layout_bytes` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2454 | `xfdesktop_icon_view_drag_drop` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2502 | `xfdesktop_icon_view_drag_data_received` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2632 | `xfdesktop_icon_view_sort_icons` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2702 | `xfdesktop_icon_view_icon_theme_changed` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2708 | `xfdesktop_icon_view_style_updated` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2775 | `scale_factor_changed_cb` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2786 | `xfdesktop_icon_view_size_allocate` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2809 | `xfdesktop_icon_view_realize` | done | realize(); icon theme and scale signals arrive as iconThemeChanged/scaleFactorChanged |
| 2839 | `xfdesktop_icon_view_unrealize` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2869 | `xfdesktop_icon_view_shift_to_slot_area` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2886 | `xfdesktop_icon_view_place_item` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2920 | `xfdesktop_icon_view_place_item_in_grid_at` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2935 | `xfdesktop_icon_view_place_item_at` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 2962 | `xfdesktop_icon_view_unplace_item` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3006 | `xfdesktop_icon_view_set_cell_properties` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3037 | `xfdesktop_icon_view_unset_cell_properties` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3048 | `xfdesktop_icon_view_update_item_extents` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3100 | `update_icon_surface_for_state` | done | icon-raster.ts: shared Pixman multiply/atop/color-dodge operators on premultiplied icon surface; 64/64 host Cairo pixels match all eight flag combinations; DOM PNG path wired; theme color projection, browser alpha round trip and fallback CSS remain visual differences |
| 3175 | `xfdesktop_icon_view_draw_item_cell` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3232 | `xfdesktop_icon_view_draw_item` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3299 | `xfdesktop_icon_view_draw` | done | draw() returns IconViewDrawList; XfdesktopIconViewDom.paint renders it |
| 3397 | `xfdesktop_icon_view_select_between` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3437 | `xfdesktop_icon_view_find_first_icon` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3456 | `xfdesktop_icon_view_find_last_icon` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3475 | `xfdesktop_icon_view_move_cursor_direction` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3566 | `xfdesktop_icon_view_move_cursor_begin_end` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3602 | `xfdesktop_icon_view_move_cursor` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3642 | `xfdesktop_icon_view_temp_unplace_items` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3653 | `xfdesktop_icon_view_place_items` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3686 | `_xfdesktop_icon_view_build_grid_params` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3718 | `xfdesktop_icon_view_size_grid` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3791 | `xfdesktop_icon_view_queue_draw_item` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3815 | `xfdesktop_icon_view_invalidate_item` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3834 | `xfdesktop_icon_view_invalidate_item_text` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3849 | `xfdesktop_icon_view_select_item_internal` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3874 | `xfdesktop_icon_view_unselect_item_internal` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3891 | `next_pos` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 3976 | `xfdesktop_icon_view_get_next_free_grid_position_for_grid` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4004 | `xfdesktop_icon_view_get_next_free_grid_position` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4019 | `xfdesktop_icon_view_item_in_grid_slot` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4029 | `xfdesktop_icon_view_item_in_slot` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4034 | `xfdesktop_check_icon_clicked` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4044 | `xfdesktop_icon_view_populate_items` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4077 | `xfdesktop_icon_view_connect_model_signals` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4089 | `xfdesktop_icon_view_disconnect_model_signals` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4105 | `xfdesktop_icon_view_model_row_inserted` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4125 | `xfdesktop_icon_view_model_row_changed` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4155 | `xfdesktop_icon_view_model_row_deleted` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4175 | `xfdesktop_icon_view_clear_grid_layout` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4184 | `xfdesktop_icon_view_items_free` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4203 | `xfdesktop_icon_view_get_icon_drag_info` | done | xfdesktop-icon-view-handle.ts xfdesktopIconViewGetIconDragInfo |
| 4208 | `xfdesktop_icon_view_get_icon_drag_target` | done | xfdesktop-icon-view-handle.ts xfdesktopIconViewGetIconDragTarget |
| 4213 | `xfdesktop_icon_view_new` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4221 | `xfdesktop_icon_view_new_with_model` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4232 | `xfdesktop_icon_view_validate_column_type` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4253 | `xfdesktop_icon_view_set_model` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4295 | `xfdesktop_icon_view_get_model` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4302 | `xfdesktop_icon_view_set_column` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4329 | `xfdesktop_icon_view_set_pixbuf_column` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4346 | `xfdesktop_icon_view_set_icon_opacity_column` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4361 | `xfdesktop_icon_view_set_text_column` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4378 | `xfdesktop_icon_view_set_search_column` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4385 | `xfdesktop_icon_view_set_sort_priority_column` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4392 | `xfdesktop_icon_view_set_tooltip_icon_column` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4399 | `xfdesktop_icon_view_set_tooltip_text_column` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4406 | `xfdesktop_icon_view_set_row_column` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4413 | `xfdesktop_icon_view_set_col_column` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4420 | `xfdesktop_icon_view_set_selection_mode` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4464 | `xfdesktop_icon_view_get_selection_mode` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4473 | `xfdesktop_icon_view_enable_drag_source` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4498 | `xfdesktop_icon_view_enable_drag_dest` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4522 | `xfdesktop_icon_view_unset_drag_source` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4537 | `xfdesktop_icon_view_unset_drag_dest` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4552 | `xfdesktop_icon_view_draw_highlight` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4571 | `xfdesktop_icon_view_unset_highlight` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4590 | `xfdesktop_icon_view_get_drag_dest_targets` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4596 | `xfdesktop_icon_view_widget_coords_to_item_internal` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4611 | `xfdesktop_icon_view_widget_coords_to_item` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4630 | `xfdesktop_icon_view_widget_coords_to_slot_coords` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4654 | `xfdesktop_icon_view_slot_coords_to_widget_coords` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4678 | `xfdesktop_icon_view_get_cursor` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4702 | `xfdesktop_icon_view_get_selected_items` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4720 | `xfdesktop_icon_view_find_item` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4738 | `xfdesktop_icon_view_select_item` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4754 | `xfdesktop_icon_view_toggle_cursor` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4767 | `xfdesktop_icon_view_select_all` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4786 | `xfdesktop_icon_view_unselect_item` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4802 | `xfdesktop_icon_view_unselect_all` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4822 | `xfdesktop_icon_view_set_item_sensitive` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4841 | `xfdesktop_icon_view_set_icon_size` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4863 | `xfdesktop_icon_view_get_icon_size` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4870 | `xfdesktop_icon_view_set_font_size` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4894 | `xfdesktop_icon_view_get_font_size` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4901 | `xfdesktop_icon_view_set_use_font_size` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4925 | `xfdesktop_icon_view_set_center_text` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4953 | `insert_icon_label_fg_color_attrs` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 4984 | `xfdesktop_icon_view_set_icon_label_fg_color` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5009 | `remove_fg_color_attrs` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5015 | `xfdesktop_icon_view_set_use_icon_label_fg_color` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5049 | `remove_label_bg_style_provider` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5058 | `add_label_bg_style_provider` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5084 | `xfdesktop_icon_view_set_icon_label_bg_color` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5110 | `xfdesktop_icon_view_set_use_icon_label_bg_color` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5132 | `xfdesktop_icon_view_get_single_click` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5140 | `xfdesktop_icon_view_set_single_click` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5165 | `xfdesktop_icon_view_set_single_click_underline_hover` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5191 | `xfdesktop_icon_view_set_gravity` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5206 | `xfdesktop_icon_view_set_show_tooltips` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5220 | `xfdesktop_icon_view_get_tooltip_icon_size` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5236 | `find_slot_for_coords` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |
| 5245 | `xfdesktop_icon_view_grid_geometry_for_metrics` | done | xfdesktop-icon-view.ts (widget); proxy forwards or mirrors it |

## src/xfdesktop-icon.c (16 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 57 | `xfdesktop_icon_class_init` | done | xfdesktop-icon.ts: XfdesktopIcon, three RUN_LAST signals with class closures |
| 91 | `xfdesktop_icon_init` | done | row and col -1 |
| 99 | `xfdesktop_icon_finalize` | done | dispose |
| 107 | `xfdesktop_icon_set_monitor` | done | setMonitor; tested |
| 121 | `xfdesktop_icon_get_monitor` | done | getMonitor; tested |
| 127 | `xfdesktop_icon_set_position` | done | setPosition with the g_return_val_if_fail range check; tested |
| 146 | `xfdesktop_icon_get_position` | done | getPosition returns {row, col} or null; tested |
| 164 | `xfdesktop_icon_peek_label` | done | peekLabel |
| 177 | `xfdesktop_icon_peek_identifier` | done | peekIdentifier, cached |
| 193 | `xfdesktop_icon_peek_tooltip` | done | peekTooltip |
| 225 | `xfdesktop_icon_set_thumbnail_file` | done | setThumbnailFile (releases the lease when no vfunc) |
| 241 | `xfdesktop_icon_activate` | done | activate(window) |
| 260 | `xfdesktop_icon_populate_context_menu` | done | populateContextMenu(menu) over XfdesktopIconMenu; tested |
| 278 | `xfdesktop_icon_pixbuf_changed` | done | pixbufChanged; tested |
| 285 | `xfdesktop_icon_label_changed` | done | labelChanged |
| 292 | `xfdesktop_icon_position_changed` | done | positionChanged |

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
| 165 | `xfdesktop_regular_file_icon_class_init` | done | file-icons/xfdesktop-regular-file-icon.ts: XfdesktopRegularFileIcon, six boolean properties default TRUE |
| 263 | `xfdesktop_regular_file_icon_init` | done | field defaults |
| 276 | `xfdesktop_regular_file_icon_constructed` | done | constructed (awaited by xfdesktopRegularFileIconNew): display name, statfs, is_hidden, folder monitor, six xfconf bindings |
| 340 | `xfdesktop_regular_file_icon_set_property` | done | propertyChanged: invalidate + pixbuf-changed on change; tested |
| 427 | `xfdesktop_regular_file_icon_get_property` | done | GObject property store |
| 478 | `xfdesktop_regular_file_icon_finalize` | done | dispose: bindings, monitor, thumbnail lease |
| 508 | `xfdesktop_regular_file_icon_tfi_init` | not done (out of scope) | HAVE_THUNARX absent |
| 524 | `xfdesktop_regular_file_icon_delete_thumbnail_file` | done | deleteThumbnailFileImpl |
| 541 | `xfdesktop_regular_file_icon_set_thumbnail_file` | done | setThumbnailFileImpl; tested |
| 563 | `xfdesktop_check_file_is_valid` | done | xfdesktopCheckFileIsValid: regular file whose header a GdkPixbuf loader recognises (JPEG, PNG, GIF, BMP, WebP, TIFF magic); no full loader probe |
| 576 | `is_folder_icon` | done | isFolderIcon |
| 596 | `xfdesktop_load_icon_location_from_folder` | done | xfdesktopLoadIconLocationFromFolder |
| 617 | `xfdesktop_load_icon_from_desktop_file` | done | xfdesktopLoadIconFromDesktopFile + loadIconFromDesktopIconName (file, exact theme, stripped suffix, pixmaps); tested |
| 729 | `xfdesktop_regular_file_icon_get_gicon` | done | getGiconImpl with emblems; inputs read by prepareGicon; tested |
| 835 | `xfdesktop_regular_file_icon_peek_label` | done | peekLabelImpl |
| 845 | `xfdesktop_regular_file_icon_peek_tooltip` | done | peekTooltipImpl, upstream format; tested against the frozen guest shared-mime-info |
| 921 | `xfdesktop_regular_file_can_write_parent` | done | canWriteParent at info load; access::can-write from guest mode bits (no access(2)) |
| 953 | `xfdesktop_regular_file_icon_is_hidden_file` | done | isHiddenFileImpl; tested |
| 958 | `xfdesktop_regular_file_icon_peek_file_info` | done | peekFileInfoImpl |
| 965 | `xfdesktop_regular_file_icon_peek_filesystem_info` | done | peekFilesystemInfoImpl; tested |
| 972 | `xfdesktop_regular_file_icon_peek_file` | done | peekFileImpl |
| 979 | `xfdesktop_regular_file_icon_update_file_info` | done | updateFileInfoImpl; tested |
| 1032 | `cb_folder_contents_changed` | done | cbFolderContentsChanged |
| 1085 | `is_desktop_file_hidden` | done | isDesktopFileHidden + isDesktopFileHiddenForFile (XfceRc); tested |
| 1117 | `is_file_hidden` | done | isFileHiddenForFile (is-hidden, is-backup '~', desktop entry); tested |
| 1141 | `xfdesktop_regular_file_icon_new` | done | xfdesktopRegularFileIconNew (async) |

## src/xfdesktop-special-file-icon.c (25 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 104 | `xfdesktop_special_file_icon_class_init` | done | file-icons/xfdesktop-special-file-icon.ts: XfdesktopSpecialFileIcon |
| 123 | `xfdesktop_special_file_icon_init` | done | empty |
| 126 | `xfdesktop_special_file_icon_finalize` | done | dispose: monitor, cancellables |
| 163 | `xfdesktop_special_file_icon_tfi_get_uri_scheme` | not done (out of scope) | HAVE_THUNARX absent |
| 174 | `xfdesktop_special_file_icon_tfi_init` | not done (out of scope) | HAVE_THUNARX absent |
| 191 | `xfdesktop_special_file_icon_get_gicon` | done | getGiconImpl; tested (drive-harddisk, user-trash(-full)) |
| 264 | `xfdesktop_special_file_icon_peek_label` | done | peekLabelImpl |
| 280 | `xfdesktop_special_file_icon_peek_tooltip` | done | peekTooltipImpl incl. ngettext trash count; tested |
| 336 | `xfdesktop_special_file_icon_trash_open` | done | trashOpen through XfdesktopFileIconUtils.openFolders |
| 353 | `xfdesktop_special_file_icon_trash_empty` | done | trashEmpty through XfdesktopFileIconUtils.emptyTrash; tested |
| 363 | `xfdesktop_special_file_icon_populate_context_menu` | done | populateContextMenuImpl; tested |
| 403 | `xfdesktop_special_file_icon_peek_file_info` | done | peekFileInfoImpl |
| 410 | `xfdesktop_special_file_icon_peek_filesystem_info` | done | peekFilesystemInfoImpl |
| 417 | `xfdesktop_special_file_icon_peek_file` | done | peekFileImpl |
| 424 | `xfdesktop_special_file_icon_changed` | done | xfdesktopSpecialFileIconChanged |
| 444 | `child_file_enumerator_close_done` | done | merged into childEnumeratorReady (one readdir) |
| 450 | `child_files_ready` | done | childEnumeratorReady count step |
| 492 | `child_enumerator_ready` | done | childEnumeratorReady |
| 518 | `xfdesktop_special_file_icon_update_trash_count` | done | xfdesktopSpecialFileIconUpdateTrashCount; tested |
| 550 | `filesystem_info_loaded` | done | filesystemInfoLoaded |
| 579 | `file_info_loaded` | done | fileInfoLoaded |
| 607 | `start_metadata_update` | done | startMetadataUpdate |
| 631 | `xfdesktop_special_file_icon_file_for_type` | done | xfdesktopSpecialFileIconFileForType |
| 646 | `xfdesktop_special_file_icon_new` | done | xfdesktopSpecialFileIconNew |
| 673 | `xfdesktop_special_file_icon_get_icon_type` | done | getIconType; tested |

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
| 59 | `monitor_data_free` | done | xfdesktop-window-icon-manager.ts: monitorDataFree (icon view handlers, holder destroy); translated manager wired |
| 115 | `xfdesktop_window_icon_manager_class_init` | done | xfdesktop-window-icon-manager.ts: constructor and vfunc overrides; translated manager wired |
| 132 | `xfdesktop_window_icon_manager_init` | done | xfdesktop-window-icon-manager.ts: monitorData map; translated manager wired |
| 137 | `xfdesktop_window_icon_manager_constructed` | done | xfdesktop-window-icon-manager.ts: constructed; translated manager wired |
| 180 | `xfdesktop_window_icon_manager_finalize` | done | xfdesktop-window-icon-manager.ts: finalize; translated manager wired |
| 212 | `xfdesktop_window_icon_manager_desktop_added` | done | xfdesktop-window-icon-manager.ts: desktopAddedImpl; translated manager wired |
| 218 | `xfdesktop_window_icon_manager_desktop_removed` | done | xfdesktop-window-icon-manager.ts: desktopRemovedImpl; translated manager wired |
| 224 | `xfdesktop_window_icon_manager_get_focused_desktop` | done | xfdesktop-window-icon-manager.ts: getFocusedDesktopImpl (desktop hasToplevelFocus); translated manager wired |
| 242 | `xfce4_appfinder_launch` | done | xfdesktop-window-icon-manager.ts: xfce4AppfinderLaunch (xfce_spawn_command_line as g_shell_parse_argv + launcher.spawn); translated manager wired |
| 249 | `xfdesktop_settings_launch` | done | xfdesktop-window-icon-manager.ts: xfdesktopSettingsLaunch; translated manager wired |
| 254 | `menu_arrange_icons` | done | xfdesktop-window-icon-manager.ts: menuArrangeIcons; translated manager wired |
| 261 | `menu_next_background` | done | xfdesktop-window-icon-manager.ts: menuNextBackground; translated manager wired |
| 268 | `add_menu_item` | not done | xfdesktop-window-icon-manager.ts: addMenuItem (mnemonic label, GTK_ICON_SIZE_MENU icon from menuIcon); wired; GTK menu view now consumes useUnderline/mnemonic and toggle properties; browser mnemonic keyboard behavior remains unverified |
| 284 | `build_root_context_menu` | done | xfdesktop-window-icon-manager.ts: buildRootContextMenu (g_find_program_in_path cached, can_cycle_backdrop through the backdrop manager); translated manager wired |
| 343 | `xfdesktop_window_icon_manager_get_context_menu` | done | xfdesktop-window-icon-manager.ts: getContextMenuImpl, menuItemActivated; translated manager wired |
| 378 | `find_active_monitor_data` | done | xfdesktop-window-icon-manager.ts: findActiveMonitorData; translated manager wired |
| 395 | `xfdesktop_window_icon_manager_activate_icons` | done | xfdesktop-window-icon-manager.ts: activateIcons; translated manager wired |
| 404 | `xfdesktop_window_icon_manager_toggle_cursor_icon` | done | xfdesktop-window-icon-manager.ts: toggleCursorIcon; translated manager wired |
| 414 | `xfdesktop_window_icon_manager_unselect_all_icons` | done | xfdesktop-window-icon-manager.ts: unselectAllIcons; translated manager wired |
| 423 | `xfdesktop_window_icon_manager_sort_icons` | done | xfdesktop-window-icon-manager.ts: sortIconsImpl; translated manager wired |
| 447 | `window_for_filter_path` | done | xfdesktop-window-icon-manager.ts: windowForFilterPath; translated manager wired |
| 463 | `icon_view_icon_selection_changed` | done | xfdesktop-window-icon-manager.ts: iconViewIconSelectionChanged; translated manager wired |
| 481 | `icon_view_icon_activated` | done | xfdesktop-window-icon-manager.ts: iconViewIconActivated (seat NULL, GDK_CURRENT_TIME); compatibility activate() is live; translated manager wired |
| 498 | `window_clear_monitor_override` | done | xfdesktop-window-icon-manager.ts: windowClearMonitorOverride as an XfwMonitor weak ref; compatibility clearMonitorOverride is live; translated manager wired |
| 504 | `icon_view_icon_moved` | done | xfdesktop-window-icon-manager.ts: iconViewIconMoved (weak_unref on the destination monitor kept as upstream); compatibility moveIcon is live; translated manager wired |
| 544 | `icon_view_drag_data_get` | done | xfdesktop-window-icon-manager.ts: iconViewDragDataGet; worker proxy drag-data-get wired |
| 567 | `filter_visible_func` | done | xfdesktop-window-icon-manager.ts: filterVisibleFunc over GtkTreeModelFilter (gtk-tree-model-filter.ts); compatibility getVisibleItems is live; translated manager wired |
| 595 | `find_workspace_group_for_monitor` | done | xfdesktop-window-icon-manager.ts: findWorkspaceGroupForMonitor; translated manager wired |
| 610 | `create_icon_view` | done | xfdesktop-window-icon-manager.ts: createIconView through createIconView/createIconViewHolder; translated manager wired |
| 667 | `refilter_model` | done | xfdesktop-window-icon-manager.ts: refilterModel; translated manager wired |
| 683 | `workspace_group_monitor_added` | done | xfdesktop-window-icon-manager.ts: workspaceGroupMonitorAdded; translated manager wired |
| 692 | `workspace_group_monitor_removed` | done | xfdesktop-window-icon-manager.ts: workspaceGroupMonitorRemoved; translated manager wired |
| 701 | `workspace_group_active_workspace_changed` | done | xfdesktop-window-icon-manager.ts: workspaceGroupActiveWorkspaceChanged; translated manager wired |
| 732 | `screen_window_closed` | done | xfdesktop-window-icon-manager.ts: screenWindowClosed; translated manager wired |
| 757 | `refresh_workspace_group_monitors` | done | xfdesktop-window-icon-manager.ts: refreshWorkspaceGroupMonitors; translated manager wired |
| 765 | `workspace_group_created` | done | xfdesktop-window-icon-manager.ts: workspaceGroupCreated; translated manager wired |
| 777 | `workspace_group_destroyed` | done | xfdesktop-window-icon-manager.ts: workspaceGroupDestroyed; translated manager wired |
| 790 | `workspace_destroyed` | done | xfdesktop-window-icon-manager.ts: workspaceDestroyed; translated manager wired |
| 801 | `window_icon_manager_action_unminimize` | done | xfdesktop-window-icon-manager.ts: actionUnminimize; translated manager wired |
| 815 | `window_icon_manager_action_close` | done | xfdesktop-window-icon-manager.ts: actionClose; translated manager wired |
| 829 | `window_icon_manager_action_fixup` | done | xfdesktop-window-icon-manager.ts: windowIconManagerActionFixup; translated manager wired |
| 844 | `accel_map_changed` | done | xfdesktop-window-icon-manager.ts: accelMapChanged (module function); translated manager wired |
| 854 | `xfdesktop_window_icon_manager_new` | done | xfdesktop-window-icon-manager.ts: xfdesktopWindowIconManagerNew; translated manager wired |

## src/xfdesktop-window-icon-model.c (20 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 38 | `model_item_new` | done | xfdesktop-window-icon-model.ts: modelItemNew |
| 53 | `model_item_free` | done | xfdesktop-window-icon-model.ts: modelItemFree (JS lifetime) |
| 111 | `xfdesktop_window_icon_model_class_init` | done | xfdesktop-window-icon-model.ts: constructor, modelItemFree vfunc, window id iter |
| 135 | `xfdesktop_window_icon_model_init` | done | xfdesktop-window-icon-model.ts: constructor (empty) |
| 139 | `xfdesktop_window_icon_model_constructed` | done | xfdesktop-window-icon-model.ts: constructed |
| 153 | `xfdesktop_window_icon_model_set_property` | done | xfdesktop-window-icon-model.ts: constructor screen |
| 168 | `xfdesktop_window_icon_model_get_property` | done | xfdesktop-window-icon-model.ts: getScreen |
| 183 | `xfdesktop_window_icon_model_finalize` | done | xfdesktop-window-icon-model.ts: finalize (screen handler, then items freed) |
| 198 | `xfdesktop_window_icon_model_tree_model_init` | done | xfdesktop-window-icon-model.ts: getValue override, row() for XfdesktopIconViewModelSource |
| 204 | `xfdesktop_window_icon_model_get_value` | done | xfdesktop-window-icon-model.ts: getValue (invalid column warning text) |
| 279 | `xfdesktop_window_icon_model_item_free` | done | xfdesktop-window-icon-model.ts: modelItemFree override (window handlers) |
| 289 | `window_monitors_changed` | done | xfdesktop-window-icon-model.ts: windowMonitorsChanged |
| 294 | `window_state_changed` | done | xfdesktop-window-icon-model.ts: windowStateChanged (SKIP_TASKLIST and MINIMIZED mask) |
| 305 | `window_closed` | done | xfdesktop-window-icon-model.ts: windowClosed |
| 310 | `window_opened` | done | xfdesktop-window-icon-model.ts: windowOpened |
| 332 | `xfdesktop_window_icon_model_new` | done | xfdesktop-window-icon-model.ts: xfdesktopWindowIconModelNew |
| 340 | `xfdesktop_window_icon_model_changed` | done | xfdesktop-window-icon-model.ts: changed |
| 350 | `xfdesktop_window_icon_model_set_position` | done | xfdesktop-window-icon-model.ts: setPosition |
| 369 | `xfdesktop_window_icon_model_get_window` | done | xfdesktop-window-icon-model.ts: getWindow |
| 386 | `xfdesktop_window_icon_model_get_window_iter` | done | xfdesktop-window-icon-model.ts: getWindowIter |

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
| 107 | `xfdesktop_compare_paths` | done | `xfdesktopComparePaths` in xfdesktop-common.ts: g_strcmp0 over local paths (musl strcmp byte difference), XF_DEBUG line 115; tested |
| 129 | `xfce_translate_image_styles` | done | `xfceTranslateImageStyles`; tested |
| 146 | `xfdesktop_remove_whitspaces` | done | `xfdesktopRemoveWhitspaces` (returns the new string, NULL check kept); tested |
| 168 | `create_menu_item` | done | `createMenuItem`: MenuItem with image only when GtkSettings gtk-menu-images is TRUE (GTK default FALSE, unset in the guest settings.ini, so hidden as in wasm); tested |
| 203 | `xfdesktop_menu_create_menu_item_with_markup` | done | `xfdesktopMenuCreateMenuItemWithMarkup`: XfdesktopMenuItem.useMarkup (extends messages.ts MenuItem); tested |
| 215 | `xfdesktop_menu_create_menu_item_with_mnemonic` | done | `xfdesktopMenuCreateMenuItemWithMnemonic`: XfdesktopMenuItem.useUnderline; tested |
| 226 | `xfdesktop_get_monitor_num` | done | `xfdesktopGetMonitorNum` over DisplayInfo.monitors(), same warning; tested |
| 246 | `xfdesktop_get_current_monitor_num` | done | `xfdesktopGetCurrentMonitorNum` with gdk_display_get_monitor_at_point translated (`gdkDisplayGetMonitorAtPoint`); pointer position is a parameter (the view's last pointer); tested |
| 265 | `xfdesktop_workspace_get_number_and_total` | done | `xfdesktopWorkspaceGetNumberAndTotal` over workspaceGroups (or the window list as libxfce4windowing's dummy group); tested |
| 293 | `xfdesktop_find_toplevel` | done | `xfdesktopFindToplevel` over a structural widget tree (parent, isMenu, isWindow, getAttachWidget); tested |
| 318 | `xfdesktop_widget_unrealize` | done | `xfdesktopWidgetUnrealize` calls widget.unrealize() |
| 327 | `xfdesktop_object_ref` | done | `xfdesktopObjectRef`: JS lifetime, no effect |
| 336 | `xfdesktop_object_unref` | done | `xfdesktopObjectUnref`: JS lifetime, no effect |
| 343 | `xfdesktop_find_xfw_seat_for_gdk_seat` | done | `xfdesktopFindXfwSeatForGdkSeat` over the two seat lists (pairs by position when lengths match); tested |
| 371 | `xfdesktop_find_active_workspace_on_monitor` | done | `xfdesktopFindActiveWorkspaceOnMonitor`; groups without a monitor list span every monitor (xfw-workspace-group-dummy.c); tested |
| 395 | `xfdesktop_debug` | done | `xfdesktopDebug`: `DBG[file:line] func(): ` + printf text (`gStrdupPrintf`), file is the wasm __FILE__ (`../src/xfdesktop-37729c47/...`), sink settable (`setXfdesktopDebugSink`, default console.log); tested |
| 417 | `xfdesktop_debug_set` | done | `xfdesktopDebugSet`, enable_debug FALSE at start (no G_ENABLE_DEBUG); tested |
| 428 | `maybe_migrate_gdkcolor` | done | `maybeMigrateGdkcolor` on the variant ('av' of four 'q'), set_array of doubles, reset, same messages; tested |
| 495 | `maybe_migrate_image_show` | done | `maybeMigrateImageShow`; tested |
| 528 | `fixup_image_filename` | done | `fixupImageFilename` with BACKGROUNDS_DIR /usr/share/backgrounds/xfce; tested |
| 554 | `xfdesktop_migrate_backdrop_settings` | done | `xfdesktopMigrateBackdropSettings(screen, channel)`: get_uint type check, properties walked in GHashTable bucket order (ghash.ts), sscanf "/backdrop/screen%d/monitor%d/%ms", gdk_monitor_get_model ("0" on Broadway unless MonitorInfo has `model`); tested |

## common/xfdesktop-extensions.c (2 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 24 | `xfdesktop_g_list_last` | done | `xfdesktopGListLast` over GList links, returns {last, length}; tested |
| 45 | `xfdesktop_g_list_append` | done | `xfdesktopGListAppend`, returns {list, newLink, newLength}; tested |

## common/xfdesktop-keyboard-shortcuts.c (16 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 143 | `dummy_callback` | done | `dummyCallback` throws (g_assert_not_reached) |
| 159 | `accel_map_save_timeout` | done | `accelMapSaveTimeout` (vibeOS patch); tested through shutdown |
| 166 | `accel_map_changed` | done | `accelMapChanged`: 1000 ms timer restarted per change, dummy path ignored; tested |
| 179 | `accel_map_append_entry` | done | `accelMapAppendEntry` with g_strescape and gtk_accelerator_name; bytes equal real GTK's gtk_accel_map_save (fixture gtk-accel-boot); tested |
| 206 | `accel_map_save_file` | done | `accelMapSaveFile` / `accelMapSaveText`: header with g_get_prgname (services.prgname, default xfdesktop), one fs.writeFile; a writeFile failure is the silent g_open failure (the write () warning has no separate step); tested |
| 242 | `find_accel_map_filename` | done | `findAccelMapFilename`: xfce_resource_lookup (xfce-resource.ts) for xfce4/desktop/accels.scm; tested |
| 247 | `load_accel_map` | done | `loadAccelMap`: gtk_accel_map_load, then `changed` without detail on the dummy path; tested |
| 263 | `accel_map_dir_changed` | done | `accelMapDirChanged` on GFileMonitor CREATED (g-file-monitor.ts over fs.watch) |
| 287 | `unwatch_accel_map_directory` | done | `unwatchAccelMapDirectory` |
| 298 | `watch_accel_map_directory` | done | `watchAccelMapDirectory`: save location with create, g_file_monitor_directory |
| 316 | `accel_map_file_changed` | done | `accelMapFileChanged`: CHANGED/CHANGES_DONE_HINT reload, DELETED watches the dir; tested (reload) |
| 334 | `unwatch_accel_map_file` | done | `unwatchAccelMapFile` |
| 345 | `watch_accel_map_file` | done | `watchAccelMapFile`. Note: wasm GLib has no file monitor (g_file_monitor returns NULL), so only the port reloads on change |
| 363 | `xfdesktop_keyboard_shortcuts_init` | done | `xfdesktopKeyboardShortcutsInit(services)` (async); not yet called by worker.ts; tested |
| 373 | `xfdesktop_keyboard_shortcuts_save` | done | `xfdesktopKeyboardShortcutsSave(services?)`, unwatch, write, rewatch; tested |
| 393 | `xfdesktop_keyboard_shortcuts_shutdown` | done | `xfdesktopKeyboardShortcutsShutdown(services?)`: pending save runs now; tested |

## common/xfdesktop-mime-type.c (6 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 35 | `xfdesktop_get_file_mime_type` | done | `xfdesktopGetFileMimeType(fs, path)`: fs.stat mimeType (guest globs2 match); no magic sniffing, unmatched names are application/octet-stream; tested |
| 49 | `build_pixbuf_mime_type_set` | done | `buildPixbufMimeTypeSet`: image/png and image/gif (wasm gdk-pixbuf builtin_loaders png,gif from xfce-demo/build/gdk-pixbuf-wasm-devbox meson-info, no loaders.cache in the guest rootfs; io-png.c, io-gif.c mime_types); tested |
| 65 | `is_pixbuf_mimetype` | done | `isPixbufMimetype`; tested |
| 76 | `xfdesktop_media_mime_type_to_filter` | done | `xfdesktopMediaMimeTypeToFilter(filter)` on a GtkFileFilterLike; tested |
| 89 | `xfdesktop_file_has_media_mime_type` | done | `xfdesktopFileHasMediaMimeType(fs, path)`; tested |
| 115 | `xfdesktop_file_has_video_mime_type` | not done (out of scope) | ENABLE_VIDEO_BACKDROP not defined |

## common/xfdesktop-thumbnailer.c (13 functions)

| Line | Upstream function | Status | Translation |
| ---: | --- | --- | --- |
| 86 | `xfdesktop_thumbnailer_class_init` | done | XfdesktopThumbnailer class, `thumbnail-ready` (file, thumbnail file) signal, dispose/finalize mapping |
| 105 | `xfdesktop_thumbnailer_init` | done | constructor + `ready` promise: Thumbnailer1 proxy on PlatformServices.bus, Finished/Ready subscriptions, GetSupported, GetFlavors (the `g_strcmp0(flavor, "large")` quirk kept), "Thumbnailer failed calling GetFlavors" when tumbler is absent; tested both paths |
| 170 | `xfdesktop_thumbnailer_dispose` | done | `dispose()`: timer, proxy subscriptions, singleton |
| 194 | `xfdesktop_thumbnailer_finalize` | done | in `dispose()`: queue and supported types released |
| 214 | `xfdesktop_thumbnailer_new` | done | `XfdesktopThumbnailer.new(services)` singleton with refcount (`unref()`); tested |
| 232 | `xfdesktop_thumbnailer_is_supported` | done | `isSupported(file)` with g_content_type_is_a from gcontenttype.ts (xdgmime rules over guest aliases/subclasses); tested |
| 273 | `xfdesktop_thumbnailer_queue_thumbnail` | done | `queueThumbnail(file)`: Dequeue of the running handle, prepend (pointer-compare find never matches), 300 ms timer; tested |
| 316 | `xfdesktop_thumbnailer_dequeue_foreach` | done | `dequeueForeach` |
| 329 | `xfdesktop_thumbnailer_dequeue_thumbnail` | done | `dequeueThumbnail(file)`: as upstream, a caller's string never matches a queued copy, only the timer restarts; tested |
| 377 | `xfdesktop_thumbnailer_queue_request_timer` | done | `queueRequestTimer`: Queue(as uris, as mime types cut at the first NULL, flavor, "default", 0), "DBUS-call failed: %s"; tested |
| 450 | `xfdesktop_thumbnailer_request_finished_dbus` | done | `requestFinishedDbus` |
| 462 | `xfdesktop_thumbnailer_thumbnail_ready_dbus` | done | `thumbnailReadyDbus`: MD5 of the URI (gchecksum.ts), $XDG_CACHE_HOME then ~/.thumbnails, emit when the file exists; tested |
| 557 | `xfdesktop_thumbnailer_delete_thumbnail` | done | `deleteThumbnail(file)`: static Cache1 proxy, Delete(as), "DBUS-call failed:%s"; tested |
