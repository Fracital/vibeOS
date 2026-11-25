# xfce4-settings native port status

Upstream xfce4-settings aacc6077e924fc0947b906b5a45e1d86526bb6a1.
Local base d8f6bd5, vgtk dependency b9bda43.

The Settings Manager worker and vgtk view are the first translation slice.
The descriptor is accepted by vgtk's registry but is deliberately not wired
into the production adapter yet. Do not suppress the guest manager or enable
native-settings=1 until the live adapter and gates are ready.

Implemented and isolated Node-tested:
- main.c argument parsing, manager lifecycle, -d desktop ID lookup.
- xfce-settings-manager-dialog.c category collection, sorting and filtering,
  themed and file icon service calls, launch through the guest launcher,
  Return on filtered results, menu reload and resource cleanup.
- Exact xfconf manager channel and normal geometry write paths/signatures,
  with fullscreen/maximized exclusion.

Remaining manager work:
- GtkIconView single-click activation, cursor navigation across categories,
  scroll-to-item, focus/selection semantics, tooltip and icon size API.
  The current toolkit only supports double-click and Enter activation.
- Real WM adapter must deliver close geometry/state (including the frame's
  close button); exact upstream libxfce4ui help confirmation/version behavior.
- Exact Unicode casefold/collation and the upstream equal-filter edge
  case. The current code preserves the applied search for equal input.
- Actual guest garcon, icon, launcher, xfconf and WM adapter integration;
  Chromium and headed Firefox screenshot/behavior parity, shell/session/WM
  gates. Isolated unit tests are not live acceptance.
- CLI version/help stdout routing through the native host, or keep
  non-GUI invocations routed to the guest executable.

The X11 plug/socket branch is excluded per the native port plan. The
non-X11 upstream code launches independent toplevels. The settings
registry needs independent toplevel lifecycle for manager plus dialogs
under one opt-in switch, and guest desktop-entry staging for keyboard,
mouse and display (not installed by the d8f6bd5 wasm settings build).
No changes outside this component's tree; requests are in the shared
handoff API-request log.

Next in order: appearance, keyboard, mouse and display; no claim of a
complete dialog port until each has its own source translation and
verified settings round trip.

## Appearance worker slice

The non-UI portions of appearance-settings/main.c are now in
appearance/main.ts, in upstream function order. The guest build disables
X11, Wayland and sound-settings. No hidden rendering/DPI/scaling or sound
widgets are exposed by this slice.

Strict TypeScript and 10 isolated tests (6 manager, 4 appearance) pass.
Appearance tests cover actual guest-path theme discovery through injected
filesystem, localized metadata, duplicate precedence, icon-theme validity
and four preview coordinates, conditional Xfwm4 theme sync, exact xfconf
property paths/signatures, and remote property changes.

Remaining: GTKBuilder-equivalent vgtk view and launcher lifecycle, font
chooser, composite icon preview cells, theme install helper with actual
guest file/drop and process exit status, GSettings synchronization when
schemas exist, exact resource search/collation/locale parity and live
Chromium/Firefox comparisons. No descriptor registration for Appearance.

## Keyboard worker slice

Read xfwm-parity's XFWM4_PARITY_AUDIT.md and xfwmBridge.ts. The real
application shortcut dispatch consumes /commands/custom while /override
is true, otherwise /commands/default. The port does not edit the bridge
or create a second shortcut store. The worker uses the original channels.

The translated portion of xfce-keyboard-settings.c covers key repeat,
Num Lock restore and cursor blink bindings, listing/editing/adding/
removing/resetting shortcuts, and conflict detection with explicit
confirmation. The local shortcut provider translation uses libxfce4ui
4.21.9, commit 9e5b8a1efbd887821d451bb68d582bdeee2c5e7b, including
construction/register/default clone, custom override, startup-notify
ordering and recursive deletion.

Remaining: keyboard main and command-dialog modules, vgtk UI,
accelerator labels and capture/grab with browser shortcut interception,
XKB registry/layout/model/group/compose controls, and real keyboard
effects (browser hardware limits must be explicit). No registration.
Current isolated tests are 14/14; no browser or actual guest validation.

## Third widening (vida, 2026-11-25)

Additional owners within this component: xfce4-mime-settings,
xfce4-mime-helper (Default Applications), and xfce4-settings-editor.
These are still guest programs. Translate their source in distinct
subfolders after the existing dialogs; no second MIME/settings registry.

Appearance matching-Xfwm4 acceptance: implemented the actual Style-tab
GtkSwitch with /Xfce/SyncThemes boolean binding (false default), guest
PATH executable check, local link action to xfwm4-settings, conditional
theme selection and Adwaita/Adwaita-dark Default fallback. Turning the
switch off explicitly restores Default; initializing an off switch must
not reset a manually selected WM theme. Worker awaits confirmed property
writes before applying local toggle side effects. 18/18 isolated tests.
New vgtk view includes four tabs, but the theme cells, internal URI link
rendering (currently a local underlined GtkButton action), guest file/font
chooser, theme installer, and actual WM/guest adapter remain incomplete.
No Appearance replacement registered. Need live wasm and native pixel
and behavior comparison in Chromium and headed Firefox.

## Mouse and Display worker slices

Mouse: main.c non-device GTK bindings and formatting, plus xfce-device.c
property encoding (name sanitization, enabled, acceleration, handedness,
scrolling, typed libinput arrays, Wacom rotation and monitor assignment).
The real device manager is X11/Wayland-only upstream; browser input does
not expose an equivalent physical-device inventory. Need a capability
adapter and view; no fake device enumeration, no registration.

Display: display-settings.c common monitor geometry/selection/mirroring/
extension logic consumes actual DisplayInfo snapshots. The current API
only reports active monitors; it cannot change hardware mode, EDID,
rotation, monitor enablement or primary selection. No fabricated hardware
modes or successful profile apply. Need host configuration capability
contract, common display-profiles.c, main.c and scrollarea.c translation,
then view and verification.

Combined strict TypeScript and isolated tests: 21/21.

## Appearance behavior comparison

Actual prebuilt d8f6bd5 guest session assets, copied into this worktree's
private .parity/appearance-reference/www, with a fresh browser profile:
Chromium and headed Firefox both passed the wasm reference and isolated
vgtk candidate tests, in separate runs. Both use real xfconfd and
xfconf-query, trusted browser clicks and an actual xfwm4-settings spawn.
Off preserves Light on Arc selection; on applies Arc and Arc-Darker;
turning off resets Default; subsequent off selection preserves Light.
The wasm reference also checks that SyncThemes is initially absent or
false. The candidate initializes its GtkSwitch with the false fallback.

The candidate is a test-only view/worker bridge in the guest session page,
not production NativePortRuntime. Its read-only system resources come
from the real staged rootfs.json and rootfs.data; the session page FS API
only exposes the home and /tmp mounts. No icon previews are supplied by
the harness. Earlier failures (restyled wasm row coordinates, directory
ESM import, synchronous filesystem exceptions, then missing rootfs
resources) were harness issues corrected before the passing runs.
The reference coordinates were measured at 1024x768 from the real
Broadway dialog and remain fixture-specific. No exact pixel comparison
or native-settings=1 integration claim.

Reproduction (coordinator approval for browser, private copied assets):
compile appearance/main.ts and main.view.ts plus dependencies with
tsc --target es2022 --module es2022 --moduleResolution bundler
--lib ES2022,DOM,DOM.Iterable --skipLibCheck --rootDir src
--outDir .parity/appearance-reference/www/compiled; copy the candidate
script from tests/appearance-candidate.mjs to www/candidate.mjs.
Run tests/appearance-browser.mjs from the repository root using slot
browser and xvfb-run -a (SETTINGS_PART=reference or candidate for separate
runs). The harness emits screenshots and behavior-results.json under
the private directory. Reference coordinates are checked in alongside
the test. Production adapter and exact visual/interaction parity remain
open, so Appearance is not registered.

## Keyboard dialog slice after vgtk integration (2026-11-25)

Merged claude/vgtk-hooks 433ab89 in 50f1b14 (took toolkit owner's
versions for add/add conflicts; no component-local vgtk modifications).
Keyboard main and command-dialog plus Behavior and Application Shortcuts
view now mount with the new transient dialog API, replay binding/shortcut
snapshots after mount, handle --shortcuts[=COMMAND], and perform
add/edit/remove/reset with capture and explicit conflict validation.
Command chooser lists real guest directories, not host files. 22/22
strict tsc and unit checks. No browser parity claim. Still pending:
XKB registry/catalog and real effect capability, GTK shortcut label
format, capture/conflict dialog exact text and keyboard accessibility,
chooser filters/icons, double-click column identity from GtkTreeView,
CLI/version behavior and browser interaction. Frozen reference rootfs
contains neither keyboard/mouse/display commands nor an XKB rules
catalog; do not infer their exact rendered output from other dialogs.

## Settings Editor worker

Source translations of xfce-settings-editor-box.c and
xfce-settings-prop-dialog.c use vgtk typed variant reads and signals,
real channel enumeration and lock checks; hierarchical property removal,
descendant search, explicit confirmation for reset, and raw array and
64-bit values retain signatures. The property dialog conversion validates
integer ranges using bigint (avoids Number truncation); GLib inline
numeric editor clamp/parser behavior is still unported. 25/25 tests pass.
Editor main, GTK cell renderer, view and channel monitor remain open.

## Continuation checkpoint (2026-11-25 23:06 UTC)

- 77e1009: editor view, main lifecycle, typed property dialog, independent
  channel monitor, geometry writes. Cell renderer formatting, exact
  inline numeric GLib parsing, browser checks remain.
- d3cb687 and c463148: MIME helper discovery, localized names, binary
  substitution, command set selection, legacy Thunar fallback, MIME
  model and helper preference/association transforms. Shared GAppInfo
  lookup, atomic serialized persistence, helper process wait/exit status,
  custom helper dialog, MIME selection UI and CLI remain. No actual
  user preference file has been modified by these unit tests.
- 4a406e9: mouse dialog Behavior and Theme pages with real guest cursor
  catalog. Device provider and Xcursor preview decoder pending.
- e8374fd: display profile discovery/name matching/EDID comparison.
  Display view, scrollarea, actual monitor configuration capability,
  profile apply/rollback and timed confirmation remain.
- a6a2058: frozen ref-aefc3ef private copy browser comparison. Both
  engines pass reference/candidate behavior at 1x. Both candidates pass
  at 2x. Exact RGBA FAIL at 1x: Chromium off 174430/284308 and on
  167717/284308; Firefox off 174485/284308 and on 167770/284308.
  Reference dimensions 452x629, isolated candidate 400x540. At 2x
  reference backing width 452 instead of 904, invalid capture.
  Use full desktop GTK WM scale path for next comparison; don't upscale.
  Raw results in tests/appearance-frozen-results.json; private screenshots
  in .parity/appearance-frozen. Reference tree untouched.
- 31/31 unit tests pass with strict TypeScript. No new registry wiring
  or claim of complete port. All commits locally reported to lil xan.
