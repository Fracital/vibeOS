# vgtk port status

Branch claude/port-vgtk, 2026-11-26. The acceptance gate is exact RGBA
at 1x and 2x in Chromium and Firefox against the actual wasm program in
a real session, and each upstream function translated in order. No
function below is certified complete yet. A behavioral subset, unit
test, or isolated widget fixture is not upstream function completion.

## Renderer comp7 residual audit (2026-11-27)

### Item 6: xfdesktop folder panel attribution

Recounted the live 2644524c protected dist (manifest SHA256
2d362c366ae4f35ae98d2d351ab9e14f28bae232430c85d0310ddfb86ada5891)
against the immutable ref-aefc3ef settled folder captures, at 1280x800.
C1/C2/F1/F2 raw RGBA pixel differences:

- Top panel: 418/1432/5285/20557; dock: 0/0/0/0.
- Taskbar x150..750: 0/0/4074/15915. Desktop taskbar: 0/0/0/0.
- Left panel: 252/902/1049/4140; right panel: 166/530/162/502.
- Candidate taskbar changes on folder open: 4154/16605/4154/16605;
  frozen: 4154/16605/3873/15827. Thus Firefox captures do not have the
  same taskbar state as the frozen capture, even though the desktop
  taskbar is exact in every cell. Both panels are WASM xfce4-panel
  compositor dock surfaces, not vGTK renderer nodes.
- Comp4 C2 top panel was 21292, of which 16605 were taskbar pixels;
  comp4 candidate folder and desktop top panel were identical (0 changed
  pixels) while frozen changed 20731. Comp6 release C2 was 1621 and the
  fresh live-dist C2 is 1432 with 20731 changed pixels and exact taskbar.
  This isolates the historical regression to missing taskbar transition,
  not the folder dialog raster. Right-side panel counts vary with clock.

Route panel/taskbar state, left-panel and clock differences to panel owner;
no renderer source change warranted. Evidence (private):
`.parity/comp6-regate/xfdesktop-recount.json`, `recount.py`, and
`xfdesktop/native-settled-candidate-dialogs/`. Counts include all RGBA
channels, no tolerance or alignment. Not a whole-desktop parity claim.

### Item 7: GTK entry text on live comp6

Protected scratch build on live 2644524c, no master merge. Actual frozen
RGBA client 892/3692/835/3636 -> 335/1962/303/1964; frame
1257/5096/1200/5068 -> 700/3366/668/3396 (C1/C2/F1/F2). Entry
content 557/1730/532/1672 -> 0/0/0/0. All four focus probes remove
paint synchronously, select the 11-character native input value, and
restore the raster after blur. GtkEntry get_layout_position translated
for the fully visible unfocused LTR solid-backed input, with native
input preserved for editing, selection, scroll and IME. Focused units
pass; guarded protected build passes. Evidence: .parity/comp6-regate/item7-final/.

Remaining search icon 251/853/251/853: Thunar Search action is absent
and button disabled, not compositing. Location icon 0/938/0/938:
source PNG is 16x16/32x32, and independent integer GDK OVER matches
candidate 0/0/0/0, frozen 0/938/0/938. Route to Thunar icon selection/
scale owner. Filename 2/3/2/3: attempted cell-padding clip change did
not improve counts, reverted; remains renderer work. One sidebar icon
pixel at 2x. No whole-client exactness claim.

### Item 8: paired Thunar owner fixture attribution

Current comp6 vs the location-bin owner capture, exact same frozen
reference bytes in all four cells, both client and frame. C1/C2/F1/F2:

- Client owner 839/3577/810/3513, live 892/3692/835/3636;
  delta +53/+115/+25/+123. Candidate changes 74/156/42/153,
  all in bottom corners, rest 0/0/0/0. New bad pixels 54/118/26/124,
  resolved 1/3/1/1. Owner and live toolbar, rows and status text
  allocations and interior paints are identical.
- Titlebar owner 307/1234/315/1263, live 365/1404/365/1432;
  delta +58/+170/+50/+169. Raw titlebar changes 58/298/50/169.
  Route to xfwm frame owner; no titlebar source edits here.
- Frame total owner 1146/4811/1125/4776, live 1257/5096/1200/5068;
  delta +111/+285/+75/+292. Client bottom grouping shared with
  Mousepad item 8b, not another Thunar allocation defect.

Evidence `.parity/comp6-regate/thunar-recount.json` and `recount-thunar.py`.
The count split is complete; bottom grouping fix remains item 8b.

### Item 8b: native client surface grouping

On live comp6 scratch with item 7, group the client before the WM's
outer clip using an identity filter; only the renderer-registered exact
identity filter is admitted by backdrop painters. One approved platform
seam at native root creation; no WM/grip or widget layout change.
Protected build, immutable-address and leak gates pass; pixbuf units 4/4.
Mousepad client AND frame RGBA 51/52/25/52 -> 0/0/0/0; lower left
15/27/13/27 and lower right 36/25/12/25 both -> 0/0/0/0; no introduced
pixels. Thunar client 335/1962/303/1964 -> 327/1953/297/1957;
frame 700/3366/668/3396 -> 692/3357/662/3389. All changed Thunar
pixels are in bottom corners; new bad pixels 0/1/0/2. Remaining corners
include the different blue vs teal wallpaper through the clip and grip;
not a claim of backdrop-independent Thunar equality.
Notifyd client 32719/125879/9304/40797 -> 30225/115944/9034/40762;
introduced pixels 5997/6100/2/1, net improvements in all cells but not
an exact or regression-free widget gate. All eight named grid labels
remain exact. Combos, switches, header, action controls and gridOther
remain separately attributable paint regions, not text-label layout.
Evidence: .parity/comp6-regate/item8b-recount.json, item8b-recount.py,
item8b-text/, item8b-thunar/, item8b-group-build3.log. Tested candidate
immutable manifest SHA256 61d40de8cb9da4fd00519647f43d8aa7e7311d7675f7be4c4e4ae0ce90cd795b.

### Comp7 correction: single-document client grouping only

The broad grouping commit f932a73e was rejected from comp7 because the
all-tab Notifyd C1 gate found newly differing pixels. Do not integrate
that commit by itself. Its replacement scopes the same outer grouping
seam to a single-document window: window -> vertical box -> menubar
and one notebook page -> scrolled text view, with only its known
non-widget overlay-scrollbar gadgets. It rejects other widgets, mixed
controls, forms, dialogs and multiple pages. No app ID/title check.
A root-local observer admits/revokes grouping as topology changes; the
identity-filter allowlist is revoked with it. The existing authorized
one-line platform seam is unchanged. No WM/grip source change.

Protected scratch composed on exact live comp7 df84c355 without merging
master. C1/C2/F1/F2 Mousepad client AND frame vs ref-aefc3ef:
51/52/25/52 -> 0/0/0/0 for both JS and WASM text backends; JS vs WASM
0/0/0/0. The live comp7 and comp6 reference captures match exactly.
All eight dynamic probes: identity filter -> none on added control ->
identity filter after removal. Focused pixbuf/registration units 4/4;
protected build, immutable-address and leak checks passed.

Notifyd client frozen RGBA (comp6 = comp7 = scoped):

| Tab | C1 | C2 | F1 | F2 |
| --- | ---: | ---: | ---: | ---: |
| General | 34275 | 131319 | 13064 | 56111 |
| Appearance | 52555 | 204858 | 27707 | 118606 |
| Applications | 19906 | 73446 | 11285 | 42108 |
| Log | 23546 | 87081 | 14934 | 54510 |

All 16 tab captures have filter none, identical allocations, and zero
client AND frame pixel changes against both comp6 and live comp7. No
Notifyd regression; existing nonzero frozen differences remain.
The scoped gate does not certify multi-document Mousepad or unrelated
client shapes; these remain on the original ungrouped path.
Evidence: .parity/comp7-scoped/recount.json (SHA256
1c29ca4161628022d0d5de8d911174cab6f759afd868f586f6f7c5a8ac1be8ad),
recount.py, mousepad/, notifyd/, build.log; scoped manifest SHA256
 d12f70f5e133fd7c41480702ec3cbdae71297c08e43137bf4e7fdd2c557d6706.
The first overly strict predicate excluded overlay-scrollbar wrappers;
its C1 diagnostic is retained in strict-first/ and was superseded.

## Implemented behavioral slices

- Shared GObject signals/properties, containers and widget controls
  (not full GType, CSS layout, rendering, focus or GDK).
- Native shell worker, boot/launch dispatch, WM bridge, guest FS/xfconf,
  font and icon/theme services. Integration commits 69e3fe5, 169b8f7,
  5dde051, 4f75e1b, 03db6b2. No default activation.
- Guest GResource decoding: 170 Arc and 535 built-in GTK entries
  byte-identical against GLib. Named theme and live settings:
  a1989fe, ce3ae9a. Unsupported CSS is logged, not masked.
- Typed xfconf variants (9e38501). CLI descriptor ABI (757d2f2);
  real kernel invocation needs the shared kernel owner.
- Text buffer/iter/mark/tag/view behavioral subset (ac2fa40).
  No GtkTextBTree/TextLayout, full Pango or IME parity.
- Calendar and settings control behavioral subsets. Calendar locale
  uses Intl; not an exact guest LC_TIME implementation.

## Shared API changes after the 22:23Z relay

- 16f75fc: native openView returns actual WM window id.
- 181594e, 7243f47: styled natural transient height, client geometry,
  secondary Help and alternative button order, constrained notebook and
  scrolled-window requisition. DOM allocation is not GTK size negotiation.
- 0f1a893: native DBus connection flag.
- 4bbabb4, cf9b2e7: real session launch and boot-modal receiver, restricted
  PID-bound authority FS with exclusive MKNOD, RPC errno.
- 4213d98, 091bc4e, 651e395: CLI argv routing, screenshooter id, session
  actions adapter, release-key shortcut capture and validation/rearm.
- a7b5ca9, 78711eb, c982881, 48bf5ab, f291b1a: color/toggle controls,
  image and entry icon slots, actual guest metadata/MIME globs, named
  theme colors, tree/icon selection and column layout. MIME magic,
  complete GIO metadata, DPR-specific resampling and full renderer open.
- bfd5a03, 3ec0000, 479b7b4: button box requisitions, menu shared
  toggle/accelerator allocations, GtkMessageDialog, overlay scrollbar
  indicator nodes, fade, adjustment and dragging subset. Exact GTK
  menu positioning, range allocation, paragraph and font metrics open.
- 8931eb7, cde0cf2: per-controller real kernel PID registration/lifetime,
  PID-bound procfs, window-state interface/provider slot, PTY interface.
  The actual WM window-state and kernel PTY providers are separate.
- bc8a7ee, 42a1f56: CLI wire v1 worker endpoint and optional fd operations,
  argv/cwd/env, cancellation, signal disposition and reaping; actual
  kernel CLI dispatch must be integrated by its owner. Tree cell suffix
  packed at end independently of primary ellipsizing.
- 433ab89: process-local uncached xfconf query channel from a374c99.
- d750fb4: PTY read enable/disable, VERASE and distinct executable
  interface; actual kernel provider remains unimplemented here.
- 1af687d: CR/LF/CRLF/U+2029 paragraph delimiters, first-segment
  paragraph-wide tags in readonly TextView. Editable/IME DOM shape
  retained. GTK Pango layout, wrap spacing and exact glyph painting
  remain open.

- 75d6cf2: scrolled window shadow types; 392c6e6, 74ae4d3: paned
  allocation and observer scheduling; 8a03c36: tool item margins.
- de93a31: visible tree column activation; e6007f8, 2362c29: text
  mark ownership; 79bef7e: icon view focus; 316203c: GtkAlignment.
- a7a54ec: GDK PNG premultiplication and integer OVER; isolated RGBA
  fixture exact in Chromium and Firefox at both scales.
- 7f58038: entry width and tool item border; 32b5d64: icon-only tool
  button image allocation; 3cf97c1: hard black menubar inset shadow.
  Menubar isolated Cairo-derived fixture differs by 0/16000, 0/64000,
  0/16000, 0/64000 pixels (C1, C2, F1, F2); raw evidence in
  .parity/menubar-takeover-browser.log.

Verified behavioral scope at 3cf97c1: 92/92 unit tests, strict TypeScript,
219/219 browser smoke checks each in Chromium and Firefox. These are not
real-session exact-pixel passes.

## 2026-11-26 port-vgtk-2 continuation

- 6558280: forward GTK iconName and desktopId with the actual program to the
  canonical native window identity resolver. Taskmanager is the only JS port
  with a verified identity gate in the available owner logs: frozen and pinned
  C1/C2/F1/F2 titlebar and icon differing pixels each 0/0/0/0 (8/8 identity
  cells), desktopId xfce4-taskmanager, 64x64 source at 20x20 logical allocation.
  Evidence: ../port-taskmanager/.parity/stack-held17-cairo/{frozen,pinned}-identity-comparison.log.
  Other JS ports require their own identity measurements; no app-level claim.
- 4095d7f: route simple and packed tree markup through existing label Pango
  path (multiline, alpha, ellipsizing); 221/221 browser checks each.
- a875ca8 + 84caaf2: center logical pixbuf independent of GtkImage allocation,
  including density-qualified sources. Chromium 2x scale-down residual
  3681/9216 eliminated by intrinsic-size object-fit:none. Isolated image
  C1/C2/F1/F2 0/2304, 0/9216, 0/2304, 0/9216. Simple and packed markup
  each 0/3720, 0/14880, 0/3720, 0/14880, against direct Pango with actual
  frozen guest fonts. Evidence .parity/takeover-image-none.log and
  .parity/takeover-widget-fixture.log. Appfinder must recapture its header/list
  against frozen reference and set upstream end ellipsizing.
- ce94bc16: GtkSearchEntry CSS node entry.search; toolbar fixture 45px,
  search entry 34px, 224/224 browser checks each. Taskmanager real toolbar gate
  remains with its owner (prior residual 9605/38468/9605/38468).
- 8cbf031: process-local ignoreXsettings reads guest GTK settings.ini in GTK
  precedence order. Frozen guest defaults Tango / DejaVu Sans 9. d642a24:
  scope-specific Pango font options with global fallback, explicitly authorized
  by lil xan; no rasterizer, metric or glyph algorithm change.
- 4be6fd7: GtkWindowPosition none/center hint forwarded to WM; no app-specific
  coordinates, initialRequisition or WM placement change.
- Final unit suite 97/97; strict platform TypeScript and ESM compile pass.
  Final browser smoke 224/224 each. Logs .parity/takeover-final-unit.log
  and .parity/takeover-final-browser.log.
  Native CLI integration must preserve cliPid and pass actual io.argv[0]/io.env
  into the shared view options; see .handoff/vgtk-api-requests.md.
- App-level markup/header/toolbar/GTK-client gates remain outstanding; the
  appfinder initialRequisition issue is held by coordinator. No new default
  activation, no upstream function marked complete.

## 2026-11-26 second coordinator queue (14:53Z onward)

- fb43325d: GdkPixbuf 2.42.12 fixed-point pixops scaling (nearest, tiles,
  bilinear, hyper), PNG decode-at-size, saturation/pixelate. 88 synthetic
  oracle cases exact, including RGB/RGBA and alpha handling. Native
  xfce-verticals.png scale and decode-at-size exact at 1422x800
  (0/1137600) and 2844x1600 (0/4550400). No general JPEG or other
  GdkPixbuf loaders. C oracle and SHA256 fixtures in tests/pixops*.
- 5ea25e4c: first-map final client requisition and GTK initial positioning
  sent through WM setSize(...,{initial:true,clientPosition}); center uses
  monitor geometry, center-on-parent uses mapped parent's client rectangle,
  absent GTK move omits the position. 25/25 runtime/position tests; actual
  WM integration remains its owner's gate.
- 47aa31e6: dialog content border, switch, combo, spin, list placeholder
  and viewport allocation. Widget fixture 234/234 checks each browser:
  switch 50x26, combo/spin 34px high, dialog theme 2px inset. Generic
  structural/CSS allocation, not full GTK input or rendering (including
  switch icons and combo popup).
- f1c9008a: rounded empty opaque label CSS background with GTK unit-arc
  path, Cairo fixed coverage, opaque span rounding. Dependencies from
  vgtk-render (original commits 6909e0c3 ffda96f8 ff7b4a2e 5d545d7c
  e7c5b733 a00cb023; local unchanged cherry-picks 00b2014c dd1a820c
  6471f37f 9187ea04 5457a591 b56722fc). Three native GTK colors, 1x/2x,
  exact screenshots C1/C2/F1/F2: each 0/272, 0/1088, 0/272, 0/1088.
  Native oracle hash regression tracked; .parity/rounded-label-fixture.*
  private browser comparison. No exact claim for translucent or nonempty
  rounded label CSS.
- 35fe7a2f: GTK BOTH_HORIZ toolbar style applies both image-button and
  text-button classes, icon-only contents still horizontal GtkBox. GTK
  3.24.49 release versus cached 3.24.53 source: gtkentry.c, gtktoolitem.c,
  gtkalignment.c, gtktoolbar.c, gtkcssgadget.c, gtkcssnode.c byte-identical.
  Actual frozen C1 diagnostic calls GtkWidget APIs after allocation:
  toolbar style=3, icon-size=1; one visible toolbutton at x4 width43,
  icon x17 16x27, alignment x49 width346, search x156 width239,
  search min/nat168, chars/maxchars=-1, Sans 10. Host probe forced ICONS
  and showed Identify. Broadway reference hides Identify via upstream
  process-window.c:318-324, !GDK_IS_X11_DISPLAY. Taskmanager owner must
  apply BOTH_HORIZ and upstream Identify visibility, not hardcode 239.
  400px widget toolbar reproduces 43/346/239 and 16x27 icon; 237/237
  smoke each. Private trace scripts/logs in .parity/entry-trace, source
  diff .parity/gtk-version-diff. Original whole reference manifest
  checked unchanged after diagnostic, temporary copy removed.
- 39061d90: scale actual straight RGBA input, PNG sBIT and adaptive rows.
  Frozen transparent 256x160, 255 bytes, SHA256
  59046badb8fbef6808ca1dc9160d776f30e8dc9917571f69e4656752f1c4b861
  exactly in Node, Chromium, Firefox. Nonzero RGBA roundtrip also tested;
  arbitrary nonzero encoding byte equivalence to libpng not certified.
- 766178bf: live session-only root capture/grab/encoder via worker/page.
  Optional SessionBridge.captureRootWindow() must supply actual GDK root
  backing intersected with screen, not browser composition or fake zeros.
  Optional WmHost.tryGrabLogoutKeyboard(mappedElement) returns release
  or undefined; hidden mapped 1px opacity0 probe; view target real mapped
  popup. Exclusive token, ownership, idempotent release and dispose,
  no GTK event suppression. Forward decorated/keepAbove hints to WM.
  Provider work and actual logout/accessibility gate external.
- a940deda (terminal addendum): NativePortHost.setTitle routes to existing
  authoritative DesktopWindow.setTitle. ViewContext.clipboard uses the
  real shared clipboardPage/clipboardStore modules (origin/master
  8c25dba9 prerequisite), separate PRIMARY, per-view owner cleanup, no
  separate store; absent broker means unavailable. Actual origin/master
  broker cross-view CLIPBOARD/PRIMARY replacement/dispose fixture passed.
- b1082023: GtkScrollbar explicit GtkAdjustment, vertical/horizontal
  themed gadgets, integer range allocation, keyboard and pointer actions,
  adjustment replacement/disposal. No fake DOM scrollback. Full GtkRange
  (e.g. steppers, repeat/animation, horizontal RTL) not ported.
- Final cumulative checks 117/117 unit (incl wallpaper), strict platform
  TypeScript, 258/258 Chromium and 258/258 Firefox smoke. Raw logs
  .parity/terminal-consumer-{units,browser}.log. No real-session rebuild
  or new default activation. Consumer application parity gates remain
  with owners. Local commits only.

## Coordinator queue 15:53Z, 2026-11-26

- f0986494: generic GtkContainer border, GtkBox cross-axis FILL independent
  of pack.fill, integer centered allocation, GtkImage async source keeps
  parent allocation. Native 360px box border 12: children x12 width336;
  label in 26px area y4; BOTH_HORIZ icon allocation 16x27 offset 0,5.
- 85a15dd3: GTK FORCE_SIZE on actual decoded PNG pixels, device-scale
  resampling with fb43325d and integer compositing on known opaque solid
  backgrounds. Actual guest hicolor org.xfce.webbrowser 48/96 sources
  scale to 44/88; independent native GtkIconInfo and Cairo composite oracle,
  screenshot RGBA C1/F1 0/1936, C2/F2 0/7744. Unsupported formats and
  complex backdrops retain browser rendering. GuestIconLookup already
  selects 48/96 for this name and 44px request. Fourth launcher actual
  requested name/scale still needed from panel owner; no name-specific
  or source-path override.
- 2caa961b: Cairo coverage for uniform solid GtkEntry background/border,
  zero-blur centered inset, actual opaque backdrop. Focused native
  GtkSearchEntry CSS-only oracle (239x34 Adwaita), C1/F1 0/8126,
  C2/F2 0/32504, no icons or caret included. Firefox test uses actual
  Xdotool content click and private Xvfb/xfwm4, document.hasFocus=true.
  No claim for arbitrary CSS shadow/gradient or full Task Manager.
- 7cbadb9c: canonical RootScreenshot/RootWindowProvider in platform/rootWindow,
  SessionBridge extends provider with GuestPtyService retained. Actual
  581a63f8 BroadwayRootBacking type-compatible, 1x/2x 1280x800 and
  2560x1600 capture both exact frozen 255-byte PNG SHA256 via consumer;
  copy isolation and dispose checked. Integration owner should import and
  re-export canonical RootScreenshot in dom/broadwayRootBacking.ts instead
  of duplicating the type. No foreign owner files edited.
- Final: 120/120 units (actual wallpaper and icons), strict platform TS,
  265/265 isolated widget smoke each Chromium/Firefox. Private logs
  .parity/{force-icon/browser,entry-border/browser,entry-border/firefox,
  vgtk-final-unit,vgtk-final-browser}.log. No session rebuild/push; app
  owner real-session recaptures remain the parity gate.

## Logout dialog and subsequent shared regressions (2026-11-26, 16:43Z)

- `259f6300`: restore GTK button-box CSS minimum measurement, paint the undecorated dialog border without adding to its child allocation, use natural guest Pango label sizes, and floor centered modal popup placement. Private frozen session comparison: all four bounds x467 y306, 346x187 logical; primary buttons x14/122/230 y46 102x93, Cancel x258 y151 86x34. RGBA differences: C1 14026/64702, C2 53177/258808, F1 8830/64702, F2 34318/258808. Exact geometry only, not pixel parity. Remaining paint/text/gradient/border/shadow/separator differences reported to renderer owners. C1 thumbnail exact. Evidence `.parity/logout-allocation/`. Private integration worktree removed; frozen reference unmodified.
- `f4a787e2`: upstream GtkIconTheme sequential directory comparator and tie order, all 16 frozen panel launcher source paths exact (ID 16 selects 128px at 2x). `0ae58a3c`: cache actual directory listings, candidate existence and root/theme mtime rescan; actual frozen GuestGarcon 28 menu icons, 56 requests at both DPRs, stat calls 140882 -> 91, 171 directory reads, index reads 17 -> 3, unchanged resolved paths and 16/16 trace. This is a filesystem call-count experiment, not live panel takeover timing. Port-panel owns the live recapture.
- `091267a3`: empty entry caret with actual Pango height and GTK timing, theme color and CSS icon margins; isolated frozen focused-entry text region C1/F1 0/4956, C2/F2 0/19824, stem x31 y8 1x17 logical #2e3436. Nonempty editing/IME remains native input. Not full taskmanager parity. Prior image-center, simple/packed markup 12/12 exact. Rounded labels, FORCE_SIZE and CSS entry border oracles rerun exact after logout allocation.
- `1cf6954b`: explicit first-map GtkWindow resize/default sizes override descriptor per axis, then minimum clamp; smoke covers 813x483 and percentage host allocation. Terminal owner must recapture registered app.
- `d001b285`: shared client-coordinate geometry hints (base/min/increments) validated and forwarded by NativeWindowHints and GtkWindow.setGeometryHints. Initial and mapped requests; explicit clear. WM setter/field names pending xfwm owner confirmation; no vgtk-side constraint emulation.
- Strict CJS/ESM/platform TypeScript passed; 122/122 unit including real frozen wallpaper and icons; 278/278 isolated browser smoke in both Chromium and Firefox. Logs `.parity/caret-fixture/`. Taskmanager settings-icon run B and WM integration remain external gates. No app source edits or push.
- Panel label and terminal scrollbar: generic GtkButton child allocation floors half-pixel placement, both panel titles y4.5 to y4 in C1/C2/F1/F2 isolated guest-Pango fixture; text RGBA still non-exact (Applications C1 430/1760, C2 1050/7040, F1 433/1760, F2 1050/7040; action C1 683/1920, C2 2006/7680, F1 638/1920, F2 2006/7680). No title-specific offsets. GtkScrollbar synchronous GTK requisition 15px with Adwaita right class, Cairo solid padding-box rounded thumb: unoccluded frozen terminal scrollbar x798 y25 w15 h447 exact C1/F1 0/6705, C2/F2 0/26820. The terminal resize grip overlaps y472 onward and is not part of the standalone scrollbar comparison. Explicit live adjustment and grip are terminal-owner integration. 122/122 units, 281/281 browser smoke on final implementation; evidence `.parity/panel-label-fixture/`.
- GtkBox integer surplus regression: taskmanager pinned process-count status fixture natural widths 56/81, parent width 192, spacing16. GTK 39px surplus allocation 20/19, candidate fractional 19.5/19.5 before; after correction child slots 76/100, process text origin x101, C1 dark glyph bounds x102–181 match reference (previous x101–180). Generic equal-minimum/natural expanding non-filling case, no app CSS. Text region still non-exact C1 501/1649 C2 1222/6596 F1 503/1649 F2 1222/6596; full taskmanager owner recapture pending. Browser smoke 283/283 each. Evidence `.parity/status-box-fixture/`.



## Symbolic FORCE_SIZE and TextView caret (2026-11-26, 17:08Z)

- `06f28b05` applies GtkIconTheme's symbolic palette weights and alpha after FORCE_SIZE scaling, with current theme color in the composition cache key. `ae196d5f` waits for the actual scaled responsive image candidate after Firefox's decode-request race. Frozen Settings icon (16x27 logical allocation), C1/F1 0/432, C2/F2 0/1728; dynamic tint verified. The 2x fixture uses the actual 32px guest icon; the worker's DPR-appropriate source lookup remains an app-owner integration gate. Existing non-symbolic FORCE_SIZE raw and composited oracles remain exact: C1/F1 0/1936, C2/F2 0/7744. Evidence `.parity/symbolic-force/`.
- `6c8868fb` uses the guest text node's actual font, Pango cursor rectangles, GTK insertion stem and TextView-specific blink phases, CSS caret color/aspect ratio, settings and focus/selection/composition gates. Frozen Mousepad empty editor region x1 y28 w32 h24: C1/F1 0/768, C2/F2 0/3072 with both the private raw cursor oracle and unchanged shipping Pango artifact. Cursor at x3 y28 1x17 logical, RGB13,13,13; read-only key navigation, selection, focus loss, nonempty UTF-8 insertion with raw oracle pass. The existing shipped bridge has measured empty-layout support only; nonempty editing retains native caret pending the TypeScript Pango cursor provider. Conditional VGTK_TEXT_CURSOR_ORACLE export is test-only, not a shipped WASM surface expansion. Styled-paragraph and split-cursor layout remain incomplete; full Mousepad capture and WM focus holder remain owner integrations. Evidence `.parity/textview-caret/`.
- 127/127 unit tests, strict CJS/ESM/platform TypeScript, 283/283 Chromium and Firefox smoke. No app-side edits or push.

## Verified results and blockers

- Frozen real wasm reference: /home/dev/src/vibeos/.parity/ref-aefc3ef,
  native base /native/v/0a2a5de8c9da0b53/.
- Default-off private integration build, Chromium native session:
  18/18 pass; shell smoke: 6 pass then unmaximize restores y=104
  instead of 103.5. Coordinator's isolation traced the Chromium and
  Firefox shell failures to xfwm-parity b08538c and 6078c8b; source review
  of vgtk 03db6b2 found only native-flag routing changes. No tolerance.
- Isolated d8f6bd5 GTK widget harness: all five allocations exactly
  match; 4224, 15045, 3587, 12301 differing pixels for Chromium 1x/2x
  and Firefox 1x/2x respectively. 0/4 exact, 39 unsupported declarations.
  Follow-up 5c1af0c fixture: 2034, 6283, 2019, 5956 differing
  pixels respectively, still 0/4 exact. See tests/pixel/PIXEL_HARNESS.md
  and private .parity/vgtk-pixel/results.
- Actual Task Manager paired capture, private
  claude/port-vgtk-taskmanager-pair d94af6d (vgtk through cde0cf2,
  runtime provider 67873d6, taskmanager 3bb8158). Native base
  /native/v/f3b89bd3337ca2c1/. Initial candidate boot failed because
  private build copied frozen Dusk missing setBinaryRuntime; corrected
  by staging the candidate Dusk from pinned node_modules. Frozen
  ref-aefc3ef never modified. Real candidate lists its own registered
  JS PID and WASM peers. Chromium 1x main: 191811/240000 pixels differ;
  2x main: 758733/960000. Both client sizes 400x600 logical; absolute
  window placement differs. Runtime suffix and live resource data
  also differ from frozen reference; no masking or normalization.
  Frozen reference settings dialog timed out both Chromium scales,
  so secondary gate incomplete. Evidence in private integration
  .parity/taskmanager-frozen-pair/ and vgtk-runtime-exact.json.
  First headed Firefox attempt opened on shared display; coordinator
  stopped it. Harness guard 6d8e14d on private branch now refuses
  that display; repeat Firefox under private Xvfb only.
- Built-in Adwaita compile still has 44 unsupported declarations.
  CSS translation and browser font painting are not Cairo/Pango rasterization.
- Previous real Task Manager main-window frozen matrix: private candidate
  d94af6d with Dusk restaged, frame content 400x600 logical at both
  scales. Real self label (JS) and WASM peers verified. Exact RGBA
  differences: Chromium 1x 191811/240000, 2x 758733/960000; Firefox
  1x 59211/240000, 2x 204794/960000. 0/4 exact. Firefox captures used
  private Xvfb after a prior erroneous shared-display run was stopped;
  harness guard 6d8e14d, no evidence from the shared display counted.
  Reference secondary settings dialog timed out at both Chromium
  scales; secondary matrix not complete. Evidence under private pair
  worktree .parity/taskmanager-frozen-pair and
  .parity/taskmanager-frozen-pair-xvfb/vgtk-runtime-exact.json.
- Real opt-in six-port session tests need the merged descriptor trees,
  the actual JS bus integration, kernel ICE/CLI, and WM grab/lifecycle.
  Do not suppress wasm for incomplete descriptors.
- Remaining shared services: full SNI watcher, DBusMenu, thumbnail,
  clipboard/MIME/GSettings, process priority/signals, actual session
  actions, GAppInfo and guest locale.
- Full source translation, CSS state/layout, text shaping/rasterization,
  accessibility and input behavior are open. No claim of exact parity.

## Upstream function inventory

The following list records source-order function definitions for the
current widget/theme/service scope. All entries are **not done** by the
strict bar, even where a partial implementation exists. The scan is
conservative (column-zero C definitions); macro-generated functions,
missing source files, headers and transitive dependencies require
manual inventory before a file can be certified complete. Do not turn
these into checked entries without source-by-source review and exact
real-session evidence.


### GTK 3.24.53 (f90db0289333c52b86b08060d6c5ee49742adb28)

#### gtk/gtkadjustment.c (37 definitions)

- [ ] L107 `gtk_adjustment_finalize`
- [ ] L121 `gtk_adjustment_class_init`
- [ ] L264 `gtk_adjustment_init`
- [ ] L270 `gtk_adjustment_get_property`
- [ ] L305 `gtk_adjustment_set_property`
- [ ] L341 `emit_changed`
- [ ] L347 `emit_value_changed`
- [ ] L354 `gtk_adjustment_dispatch_properties_changed`
- [ ] L398 `gtk_adjustment_new`
- [ ] L425 `gtk_adjustment_get_value`
- [ ] L433 `gtk_adjustment_get_target_value`
- [ ] L444 `adjustment_set_value`
- [ ] L458 `gtk_adjustment_begin_updating`
- [ ] L471 `gtk_adjustment_end_updating`
- [ ] L487 `ease_out_cubic`
- [ ] L495 `gtk_adjustment_on_frame_clock_update`
- [ ] L519 `gtk_adjustment_set_value_internal`
- [ ] L562 `gtk_adjustment_set_value`
- [ ] L571 `gtk_adjustment_animate_to_value`
- [ ] L590 `gtk_adjustment_get_lower`
- [ ] L619 `gtk_adjustment_set_lower`
- [ ] L639 `gtk_adjustment_get_upper`
- [ ] L663 `gtk_adjustment_set_upper`
- [ ] L683 `gtk_adjustment_get_step_increment`
- [ ] L704 `gtk_adjustment_set_step_increment`
- [ ] L724 `gtk_adjustment_get_page_increment`
- [ ] L745 `gtk_adjustment_set_page_increment`
- [ ] L765 `gtk_adjustment_get_page_size`
- [ ] L786 `gtk_adjustment_set_page_size`
- [ ] L815 `gtk_adjustment_configure`
- [ ] L877 `gtk_adjustment_changed`
- [ ] L895 `gtk_adjustment_value_changed`
- [ ] L916 `gtk_adjustment_clamp_page`
- [ ] L958 `gtk_adjustment_get_minimum_increment`
- [ ] L991 `gtk_adjustment_enable_animation`
- [ ] L1021 `gtk_adjustment_get_animation_duration`
- [ ] L1027 `gtk_adjustment_is_animating`


#### gtk/gtkbox.c (54 definitions)

- [ ] L233 `gtk_box_dispose`
- [ ] L244 `gtk_box_class_init`
- [ ] L378 `gtk_box_set_property`
- [ ] L416 `gtk_box_get_property`
- [ ] L445 `gtk_box_draw_contents`
- [ ] L459 `gtk_box_draw`
- [ ] L469 `count_expand_children`
- [ ] L493 `gtk_box_size_allocate_no_center`
- [ ] L827 `gtk_box_size_allocate_with_center`
- [ ] L1198 `gtk_box_allocate_contents`
- [ ] L1217 `gtk_box_size_allocate`
- [ ] L1234 `gtk_box_child_type`
- [ ] L1240 `gtk_box_set_child_property`
- [ ] L1304 `gtk_box_get_child_property`
- [ ] L1366 `count_widget_position`
- [ ] L1383 `gtk_box_get_visible_position`
- [ ] L1408 `gtk_box_get_path_for_child`
- [ ] L1459 `gtk_box_buildable_add_child`
- [ ] L1473 `gtk_box_buildable_init`
- [ ] L1479 `gtk_box_update_child_css_position`
- [ ] L1512 `gtk_box_direction_changed`
- [ ] L1522 `gtk_box_pack`
- [ ] L1570 `gtk_box_get_size`
- [ ] L1721 `gtk_box_get_preferred_width`
- [ ] L1733 `gtk_box_get_preferred_height`
- [ ] L1745 `gtk_box_compute_size_for_opposing_orientation`
- [ ] L1966 `gtk_box_compute_size_for_orientation`
- [ ] L2029 `gtk_box_get_preferred_width_for_height`
- [ ] L2042 `gtk_box_get_preferred_height_and_baseline_for_width`
- [ ] L2057 `gtk_box_get_content_size`
- [ ] L2088 `gtk_box_get_preferred_height_for_width`
- [ ] L2097 `gtk_box_init`
- [ ] L2127 `gtk_box_get_gadget`
- [ ] L2144 `gtk_box_new`
- [ ] L2176 `gtk_box_pack_start`
- [ ] L2208 `gtk_box_pack_end`
- [ ] L2228 `gtk_box_set_homogeneous`
- [ ] L2257 `gtk_box_get_homogeneous`
- [ ] L2273 `gtk_box_set_spacing`
- [ ] L2302 `gtk_box_get_spacing`
- [ ] L2324 `gtk_box_set_baseline_position`
- [ ] L2354 `gtk_box_get_baseline_position`
- [ ] L2363 `_gtk_box_set_spacing_set`
- [ ] L2376 `_gtk_box_get_spacing_set`
- [ ] L2406 `gtk_box_reorder_child`
- [ ] L2472 `gtk_box_query_child_packing`
- [ ] L2523 `gtk_box_set_child_packing`
- [ ] L2591 `_gtk_box_set_old_defaults`
- [ ] L2603 `gtk_box_add`
- [ ] L2615 `gtk_box_remove`
- [ ] L2658 `gtk_box_forall`
- [ ] L2699 `_gtk_box_get_children`
- [ ] L2735 `gtk_box_set_center_widget`
- [ ] L2769 `gtk_box_get_center_widget`


#### gtk/gtkbutton.c (95 definitions)

- [ ] L232 `gtk_button_class_init`
- [ ] L638 `multipress_pressed_cb`
- [ ] L656 `multipress_released_cb`
- [ ] L678 `multipress_gesture_update_cb`
- [ ] L703 `multipress_gesture_cancel_cb`
- [ ] L711 `gtk_button_init`
- [ ] L758 `gtk_button_finalize`
- [ ] L771 `gtk_button_constructed`
- [ ] L786 `gtk_button_child_type`
- [ ] L795 `maybe_set_alignment`
- [ ] L814 `gtk_button_add`
- [ ] L823 `gtk_button_dispose`
- [ ] L841 `gtk_button_set_action_name`
- [ ] L859 `gtk_button_set_action_target_value`
- [ ] L871 `gtk_button_set_property`
- [ ] L933 `gtk_button_get_property`
- [ ] L989 `gtk_button_get_action_name`
- [ ] L997 `gtk_button_get_action_target_value`
- [ ] L1005 `gtk_button_actionable_iface_init`
- [ ] L1014 `gtk_button_activatable_interface_init`
- [ ] L1021 `activatable_update_stock_id`
- [ ] L1039 `activatable_update_short_label`
- [ ] L1069 `activatable_update_icon_name`
- [ ] L1096 `activatable_update_gicon`
- [ ] L1113 `gtk_button_update`
- [ ] L1150 `gtk_button_sync_action_properties`
- [ ] L1183 `gtk_button_set_related_action`
- [ ] L1210 `gtk_button_set_use_action_appearance`
- [ ] L1235 `gtk_button_new`
- [ ] L1241 `show_image`
- [ ] L1261 `gtk_button_construct_child`
- [ ] L1413 `gtk_button_new_with_label`
- [ ] L1437 `gtk_button_new_from_icon_name`
- [ ] L1469 `gtk_button_new_from_stock`
- [ ] L1493 `gtk_button_new_with_mnemonic`
- [ ] L1507 `gtk_button_pressed`
- [ ] L1523 `gtk_button_released`
- [ ] L1537 `gtk_button_clicked`
- [ ] L1553 `gtk_button_enter`
- [ ] L1569 `gtk_button_leave`
- [ ] L1588 `gtk_button_set_relief`
- [ ] L1618 `gtk_button_get_relief`
- [ ] L1632 `gtk_button_realize`
- [ ] L1670 `gtk_button_unrealize`
- [ ] L1689 `gtk_button_map`
- [ ] L1701 `gtk_button_unmap`
- [ ] L1716 `gtk_button_update_image_spacing`
- [ ] L1746 `gtk_button_style_updated`
- [ ] L1758 `gtk_button_size_allocate`
- [ ] L1775 `gtk_button_allocate`
- [ ] L1805 `gtk_button_draw`
- [ ] L1814 `gtk_button_render`
- [ ] L1832 `gtk_button_do_release`
- [ ] L1852 `gtk_button_grab_broken`
- [ ] L1863 `gtk_button_key_release`
- [ ] L1881 `gtk_button_enter_notify`
- [ ] L1898 `gtk_button_leave_notify`
- [ ] L1915 `gtk_real_button_pressed`
- [ ] L1927 `touch_release_in_button`
- [ ] L1961 `gtk_real_button_released`
- [ ] L1970 `gtk_real_button_clicked`
- [ ] L1982 `button_activate_timeout`
- [ ] L1990 `gtk_real_button_activate`
- [ ] L2022 `gtk_button_finish_activate`
- [ ] L2047 `gtk_button_measure`
- [ ] L2082 `gtk_button_get_preferred_width`
- [ ] L2094 `gtk_button_get_preferred_height`
- [ ] L2106 `gtk_button_get_preferred_width_for_height`
- [ ] L2119 `gtk_button_get_preferred_height_for_width`
- [ ] L2132 `gtk_button_get_preferred_height_and_baseline_for_width`
- [ ] L2158 `gtk_button_set_label`
- [ ] L2191 `gtk_button_get_label`
- [ ] L2207 `gtk_button_set_use_underline`
- [ ] L2239 `gtk_button_get_use_underline`
- [ ] L2257 `gtk_button_set_use_stock`
- [ ] L2291 `gtk_button_get_use_stock`
- [ ] L2313 `gtk_button_set_focus_on_click`
- [ ] L2336 `gtk_button_get_focus_on_click`
- [ ] L2360 `gtk_button_set_alignment`
- [ ] L2396 `gtk_button_get_alignment`
- [ ] L2414 `gtk_button_enter_leave`
- [ ] L2420 `gtk_button_update_state`
- [ ] L2444 `show_image_change_notify`
- [ ] L2458 `traverse_container`
- [ ] L2468 `gtk_button_setting_changed`
- [ ] L2482 `gtk_button_screen_changed`
- [ ] L2520 `gtk_button_state_changed`
- [ ] L2530 `gtk_button_grab_notify`
- [ ] L2558 `gtk_button_set_image`
- [ ] L2598 `gtk_button_get_image`
- [ ] L2616 `gtk_button_set_image_position`
- [ ] L2648 `gtk_button_get_image_position`
- [ ] L2669 `gtk_button_set_always_show_image`
- [ ] L2706 `gtk_button_get_always_show_image`
- [ ] L2725 `gtk_button_get_event_window`


#### gtk/gtkcalendar.c (92 definitions)

- [ ] L94 `leap`
- [ ] L100 `day_of_week`
- [ ] L116 `week_of_year`
- [ ] L350 `gtk_calendar_class_init`
- [ ] L688 `gtk_calendar_init`
- [ ] L877 `calendar_queue_refresh`
- [ ] L890 `calendar_set_month_next`
- [ ] L928 `calendar_set_year_prev`
- [ ] L956 `calendar_set_year_next`
- [ ] L984 `calendar_compute_days`
- [ ] L1051 `calendar_select_and_focus_day`
- [ ] L1083 `calendar_row_height`
- [ ] L1093 `get_component_paddings`
- [ ] L1138 `calendar_left_x_for_column`
- [ ] L1171 `calendar_column_from_x`
- [ ] L1197 `calendar_top_y_for_row`
- [ ] L1213 `calendar_row_from_y`
- [ ] L1239 `calendar_arrow_rectangle`
- [ ] L1301 `calendar_day_rectangle`
- [ ] L1315 `calendar_set_month_prev`
- [ ] L1363 `gtk_calendar_finalize`
- [ ] L1369 `gtk_calendar_destroy`
- [ ] L1387 `calendar_set_display_option`
- [ ] L1410 `calendar_get_display_option`
- [ ] L1419 `gtk_calendar_set_property`
- [ ] L1488 `gtk_calendar_get_property`
- [ ] L1545 `calendar_realize_arrows`
- [ ] L1590 `calendar_unrealize_arrows`
- [ ] L1608 `calendar_get_inner_border`
- [ ] L1620 `calendar_get_xsep`
- [ ] L1632 `calendar_get_ysep`
- [ ] L1644 `gtk_calendar_realize`
- [ ] L1692 `gtk_calendar_unrealize`
- [ ] L1709 `calendar_map_arrows`
- [ ] L1722 `calendar_unmap_arrows`
- [ ] L1735 `gtk_calendar_map`
- [ ] L1747 `gtk_calendar_unmap`
- [ ] L1759 `gtk_calendar_get_detail`
- [ ] L1790 `gtk_calendar_query_tooltip`
- [ ] L1834 `gtk_calendar_size_request`
- [ ] L2076 `gtk_calendar_get_preferred_width`
- [ ] L2088 `gtk_calendar_get_preferred_height`
- [ ] L2100 `gtk_calendar_size_allocate`
- [ ] L2178 `calendar_paint_header`
- [ ] L2294 `calendar_paint_day_names`
- [ ] L2387 `calendar_paint_week_numbers`
- [ ] L2494 `calendar_invalidate_day_num`
- [ ] L2518 `calendar_invalidate_day`
- [ ] L2534 `is_color_attribute`
- [ ] L2542 `calendar_paint_day`
- [ ] L2698 `calendar_paint_main`
- [ ] L2713 `calendar_invalidate_arrow`
- [ ] L2734 `calendar_paint_arrow`
- [ ] L2783 `gtk_calendar_draw`
- [ ] L2833 `calendar_arrow_action`
- [ ] L2856 `calendar_timer`
- [ ] L2883 `calendar_start_spinning`
- [ ] L2902 `calendar_stop_spinning`
- [ ] L2915 `calendar_main_button_press`
- [ ] L2974 `gtk_calendar_button_press`
- [ ] L3009 `gtk_calendar_button_release`
- [ ] L3027 `gtk_calendar_motion_notify`
- [ ] L3055 `gtk_calendar_enter_notify`
- [ ] L3089 `gtk_calendar_leave_notify`
- [ ] L3123 `gtk_calendar_scroll`
- [ ] L3152 `move_focus`
- [ ] L3192 `gtk_calendar_key_press`
- [ ] L3297 `gtk_calendar_state_flags_changed`
- [ ] L3311 `gtk_calendar_grab_notify`
- [ ] L3319 `gtk_calendar_focus_out`
- [ ] L3338 `gtk_calendar_drag_data_get`
- [ ] L3362 `set_status_pending`
- [ ] L3371 `get_status_pending`
- [ ] L3378 `gtk_calendar_drag_leave`
- [ ] L3390 `gtk_calendar_drag_motion`
- [ ] L3418 `gtk_calendar_drag_drop`
- [ ] L3439 `gtk_calendar_drag_data_received`
- [ ] L3529 `gtk_calendar_new`
- [ ] L3545 `gtk_calendar_get_display_options`
- [ ] L3563 `gtk_calendar_set_display_options`
- [ ] L3658 `gtk_calendar_select_month`
- [ ] L3699 `gtk_calendar_select_day`
- [ ] L3741 `gtk_calendar_clear_marks`
- [ ] L3767 `gtk_calendar_mark_day`
- [ ] L3796 `gtk_calendar_get_day_is_marked`
- [ ] L3819 `gtk_calendar_unmark_day`
- [ ] L3849 `gtk_calendar_get_date`
- [ ] L3891 `gtk_calendar_set_detail_func`
- [ ] L3925 `gtk_calendar_set_detail_width_chars`
- [ ] L3953 `gtk_calendar_set_detail_height_rows`
- [ ] L3982 `gtk_calendar_get_detail_width_chars`
- [ ] L4001 `gtk_calendar_get_detail_height_rows`


#### gtk/gtkcheckbutton.c (20 definitions)

- [ ] L118 `gtk_check_button_update_node_state`
- [ ] L142 `gtk_check_button_state_flags_changed`
- [ ] L151 `gtk_check_button_direction_changed`
- [ ] L166 `gtk_check_button_finalize`
- [ ] L177 `gtk_check_button_add`
- [ ] L191 `gtk_check_button_remove`
- [ ] L202 `gtk_check_button_class_init`
- [ ] L261 `draw_indicator_changed`
- [ ] L308 `gtk_check_button_init`
- [ ] L341 `gtk_check_button_new`
- [ ] L356 `gtk_check_button_new_with_label`
- [ ] L373 `gtk_check_button_new_with_mnemonic`
- [ ] L382 `gtk_check_button_get_preferred_width_for_height`
- [ ] L403 `gtk_check_button_get_preferred_width`
- [ ] L423 `gtk_check_button_get_preferred_height_and_baseline_for_width`
- [ ] L446 `gtk_check_button_get_preferred_height_for_width`
- [ ] L467 `gtk_check_button_get_preferred_height`
- [ ] L487 `gtk_check_button_size_allocate`
- [ ] L532 `gtk_check_button_draw`
- [ ] L549 `gtk_check_button_get_indicator_node`


#### gtk/gtkcomboboxtext.c (20 definitions)

- [ ] L111 `gtk_combo_box_text_constructed`
- [ ] L133 `gtk_combo_box_text_init`
- [ ] L143 `gtk_combo_box_text_class_init`
- [ ] L152 `gtk_combo_box_text_buildable_interface_init`
- [ ] L175 `item_start_element`
- [ ] L228 `item_text`
- [ ] L241 `item_end_element`
- [ ] L279 `gtk_combo_box_text_buildable_custom_tag_start`
- [ ] L310 `gtk_combo_box_text_buildable_custom_finished`
- [ ] L343 `gtk_combo_box_text_new`
- [ ] L360 `gtk_combo_box_text_new_with_entry`
- [ ] L380 `gtk_combo_box_text_append_text`
- [ ] L399 `gtk_combo_box_text_prepend_text`
- [ ] L421 `gtk_combo_box_text_insert_text`
- [ ] L443 `gtk_combo_box_text_append`
- [ ] L465 `gtk_combo_box_text_prepend`
- [ ] L489 `gtk_combo_box_text_insert`
- [ ] L545 `gtk_combo_box_text_remove`
- [ ] L572 `gtk_combo_box_text_remove_all`
- [ ] L597 `gtk_combo_box_text_get_active_text`


#### gtk/gtkcontainer.c (115 definitions)

- [ ] L419 `gtk_container_get_instance_private`
- [ ] L425 `gtk_container_get_type`
- [ ] L469 `gtk_container_base_class_init`
- [ ] L477 `gtk_container_base_class_finalize`
- [ ] L494 `gtk_container_class_init`
- [ ] L599 `gtk_container_buildable_init`
- [ ] L609 `gtk_container_buildable_add_child`
- [ ] L629 `container_set_child_property`
- [ ] L665 `gtk_container_buildable_set_child_property`
- [ ] L733 `packing_start_element`
- [ ] L785 `packing_text_element`
- [ ] L798 `packing_end_element`
- [ ] L847 `focus_chain_widget_free`
- [ ] L865 `focus_chain_start_element`
- [ ] L919 `gtk_container_buildable_custom_tag_start`
- [ ] L965 `gtk_container_buildable_custom_tag_end`
- [ ] L987 `gtk_container_buildable_custom_finished`
- [ ] L1038 `gtk_container_child_type`
- [ ] L1074 `gtk_container_child_notify`
- [ ] L1133 `gtk_container_child_notify_by_pspec`
- [ ] L1158 `container_get_child_property`
- [ ] L1179 `gtk_container_child_get_valist`
- [ ] L1247 `gtk_container_child_get_property`
- [ ] L1321 `gtk_container_child_set_valist`
- [ ] L1394 `gtk_container_child_set_property`
- [ ] L1444 `gtk_container_add_with_properties`
- [ ] L1483 `gtk_container_child_set`
- [ ] L1506 `gtk_container_child_get`
- [ ] L1519 `install_child_property_internal`
- [ ] L1545 `gtk_container_class_install_child_property`
- [ ] L1575 `gtk_container_class_install_child_properties`
- [ ] L1615 `gtk_container_class_find_child_property`
- [ ] L1639 `gtk_container_class_list_child_properties`
- [ ] L1657 `gtk_container_add_unimplemented`
- [ ] L1664 `gtk_container_remove_unimplemented`
- [ ] L1671 `gtk_container_init`
- [ ] L1686 `gtk_container_destroy`
- [ ] L1708 `gtk_container_set_property`
- [ ] L1735 `gtk_container_get_property`
- [ ] L1758 `_gtk_container_get_border_width_set`
- [ ] L1770 `_gtk_container_set_border_width_set`
- [ ] L1799 `gtk_container_set_border_width`
- [ ] L1830 `gtk_container_get_border_width`
- [ ] L1856 `gtk_container_add`
- [ ] L1898 `gtk_container_remove`
- [ ] L1916 `gtk_container_real_set_resize_mode`
- [ ] L1953 `gtk_container_set_resize_mode`
- [ ] L1968 `gtk_container_set_default_resize_mode`
- [ ] L1993 `gtk_container_get_resize_mode`
- [ ] L2013 `gtk_container_set_reallocate_redraws`
- [ ] L2022 `gtk_container_needs_idle_sizer`
- [ ] L2039 `gtk_container_idle_sizer`
- [ ] L2081 `gtk_container_start_idle_sizer`
- [ ] L2103 `_gtk_container_stop_idle_sizer`
- [ ] L2115 `gtk_container_queue_resize_handler`
- [ ] L2149 `_gtk_container_queue_restyle`
- [ ] L2165 `_gtk_container_maybe_start_idle_sizer`
- [ ] L2172 `gtk_container_check_resize`
- [ ] L2180 `gtk_container_real_check_resize`
- [ ] L2229 `gtk_container_resize_children`
- [ ] L2249 `gtk_container_adjust_size_request`
- [ ] L2276 `gtk_container_adjust_baseline_request`
- [ ] L2298 `gtk_container_adjust_size_allocation`
- [ ] L2333 `gtk_container_adjust_baseline_allocation`
- [ ] L2359 `count_request_modes`
- [ ] L2379 `gtk_container_get_request_mode`
- [ ] L2410 `gtk_container_class_handle_border_width`
- [ ] L2433 `gtk_container_forall`
- [ ] L2467 `gtk_container_foreach`
- [ ] L2497 `gtk_container_set_focus_child`
- [ ] L2522 `gtk_container_get_focus_child`
- [ ] L2539 `gtk_container_get_children`
- [ ] L2551 `gtk_container_child_position_callback`
- [ ] L2566 `gtk_container_child_default_composite_name`
- [ ] L2592 `_gtk_container_child_composite_name`
- [ ] L2634 `gtk_container_compute_expand_callback`
- [ ] L2658 `gtk_container_compute_expand`
- [ ] L2676 `gtk_container_real_set_focus_child`
- [ ] L2736 `get_focus_chain`
- [ ] L2744 `gtk_container_get_all_children`
- [ ] L2756 `gtk_container_real_get_path_for_child`
- [ ] L2770 `gtk_container_focus`
- [ ] L2826 `tab_compare`
- [ ] L2857 `gtk_container_focus_sort_tab`
- [ ] L2878 `get_allocation_coords`
- [ ] L2893 `find_old_focus`
- [ ] L2924 `old_focus_coords`
- [ ] L2952 `up_down_compare`
- [ ] L2982 `gtk_container_focus_sort_up_down`
- [ ] L3082 `left_right_compare`
- [ ] L3112 `gtk_container_focus_sort_left_right`
- [ ] L3231 `_gtk_container_focus_sort`
- [ ] L3264 `gtk_container_focus_move`
- [ ] L3305 `gtk_container_children_callback`
- [ ] L3315 `chain_widget_destroyed`
- [ ] L3352 `gtk_container_set_focus_chain`
- [ ] L3419 `gtk_container_get_focus_chain`
- [ ] L3449 `gtk_container_unset_focus_chain`
- [ ] L3499 `gtk_container_set_focus_vadjustment`
- [ ] L3526 `gtk_container_get_focus_vadjustment`
- [ ] L3554 `gtk_container_set_focus_hadjustment`
- [ ] L3581 `gtk_container_get_focus_hadjustment`
- [ ] L3594 `gtk_container_show_all`
- [ ] L3610 `gtk_container_draw_forall`
- [ ] L3637 `compare_children_for_draw`
- [ ] L3647 `gtk_container_draw`
- [ ] L3683 `gtk_container_map_child`
- [ ] L3693 `gtk_container_map`
- [ ] L3706 `gtk_container_unmap`
- [ ] L3724 `gtk_container_should_propagate_draw`
- [ ] L3747 `union_with_clip`
- [ ] L3766 `gtk_container_get_children_clip`
- [ ] L3799 `gtk_container_propagate_draw`
- [ ] L3860 `_gtk_container_get_reallocate_redraws`
- [ ] L3876 `gtk_container_get_path_for_child`


#### gtk/gtkcssanimatedstyle.c (18 definitions)

- [ ] L44 `gtk_css_animated_style_get_value`
- [ ] L58 `gtk_css_animated_style_get_section`
- [ ] L67 `gtk_css_animated_style_is_static`
- [ ] L82 `gtk_css_animated_style_dispose`
- [ ] L99 `gtk_css_animated_style_finalize`
- [ ] L109 `gtk_css_animated_style_class_init`
- [ ] L123 `gtk_css_animated_style_init`
- [ ] L128 `gtk_css_animated_style_set_animated_value`
- [ ] L147 `gtk_css_animated_style_get_intrinsic_value`
- [ ] L164 `transition_info_add`
- [ ] L210 `transition_infos_set`
- [ ] L235 `gtk_css_animated_style_find_transition`
- [ ] L253 `gtk_css_animated_style_create_css_transitions`
- [ ] L317 `gtk_css_animated_style_find_animation`
- [ ] L335 `gtk_css_animated_style_create_css_animations`
- [ ] L407 `gtk_css_animated_style_apply_animations`
- [ ] L421 `gtk_css_animated_style_new`
- [ ] L459 `gtk_css_animated_style_new_advance`


#### gtk/gtkcssgadget.c (45 definitions)

- [ ] L86 `gtk_css_gadget_real_get_preferred_size`
- [ ] L104 `gtk_css_gadget_real_allocate`
- [ ] L113 `gtk_css_gadget_real_draw`
- [ ] L124 `gtk_css_gadget_real_style_changed`
- [ ] L136 `gtk_css_gadget_get_property`
- [ ] L160 `gtk_css_gadget_node_style_changed_cb`
- [ ] L170 `gtk_css_gadget_should_connect_style_changed`
- [ ] L180 `gtk_css_gadget_unset_node`
- [ ] L199 `gtk_css_gadget_set_node`
- [ ] L221 `gtk_css_gadget_set_property`
- [ ] L247 `gtk_css_gadget_finalize`
- [ ] L257 `gtk_css_gadget_class_init`
- [ ] L286 `gtk_css_gadget_init`
- [ ] L304 `gtk_css_gadget_get_node`
- [ ] L320 `gtk_css_gadget_get_style`
- [ ] L336 `gtk_css_gadget_get_owner`
- [ ] L344 `gtk_css_gadget_set_visible`
- [ ] L353 `gtk_css_gadget_get_visible`
- [ ] L368 `gtk_css_gadget_add_class`
- [ ] L387 `gtk_css_gadget_remove_class`
- [ ] L408 `gtk_css_gadget_set_state`
- [ ] L425 `gtk_css_gadget_add_state`
- [ ] L442 `gtk_css_gadget_remove_state`
- [ ] L451 `get_number`
- [ ] L464 `get_number_ceil`
- [ ] L471 `get_box_margin`
- [ ] L481 `get_box_border`
- [ ] L491 `get_box_padding`
- [ ] L501 `allocation_contains_point`
- [ ] L512 `shift_allocation`
- [ ] L540 `gtk_css_gadget_margin_box_contains_point`
- [ ] L563 `gtk_css_gadget_border_box_contains_point`
- [ ] L586 `gtk_css_gadget_content_box_contains_point`
- [ ] L614 `gtk_css_gadget_get_preferred_size`
- [ ] L725 `gtk_css_gadget_allocate`
- [ ] L825 `gtk_css_gadget_draw`
- [ ] L951 `gtk_css_gadget_queue_resize`
- [ ] L959 `gtk_css_gadget_queue_allocate`
- [ ] L967 `gtk_css_gadget_queue_draw`
- [ ] L985 `gtk_css_gadget_get_margin_box`
- [ ] L1002 `gtk_css_gadget_get_border_box`
- [ ] L1019 `gtk_css_gadget_get_content_box`
- [ ] L1027 `gtk_css_gadget_get_margin_allocation`
- [ ] L1051 `gtk_css_gadget_get_border_allocation`
- [ ] L1088 `gtk_css_gadget_get_content_allocation`


#### gtk/gtkcssnode.c (85 definitions)

- [ ] L119 `gtk_css_node_get_style_provider_or_null`
- [ ] L125 `gtk_css_node_set_invalid`
- [ ] L151 `gtk_css_node_get_property`
- [ ] L190 `gtk_css_node_set_property`
- [ ] L229 `gtk_css_node_dispose`
- [ ] L246 `gtk_css_node_finalize`
- [ ] L258 `gtk_css_node_is_first_child`
- [ ] L273 `gtk_css_node_is_last_child`
- [ ] L288 `may_use_global_parent_cache`
- [ ] L305 `lookup_in_global_parent_cache`
- [ ] L331 `store_in_global_parent_cache`
- [ ] L356 `gtk_css_node_create_style`
- [ ] L385 `should_create_transitions`
- [ ] L391 `gtk_css_style_needs_recreation`
- [ ] L408 `gtk_css_node_real_update_style`
- [ ] L462 `gtk_css_node_real_invalidate`
- [ ] L467 `gtk_css_node_real_queue_validate`
- [ ] L472 `gtk_css_node_real_dequeue_validate`
- [ ] L477 `gtk_css_node_real_validate`
- [ ] L482 `gtk_css_node_real_init_matcher`
- [ ] L491 `gtk_css_node_real_create_widget_path`
- [ ] L497 `gtk_css_node_real_get_widget_path`
- [ ] L503 `gtk_css_node_real_get_style_provider`
- [ ] L509 `gtk_css_node_real_get_frame_clock`
- [ ] L515 `gtk_css_node_real_node_removed`
- [ ] L535 `gtk_css_node_real_node_added`
- [ ] L560 `gtk_css_node_real_style_changed`
- [ ] L567 `gtk_css_node_class_init`
- [ ] L663 `gtk_css_node_init`
- [ ] L680 `gtk_css_node_new`
- [ ] L686 `gtk_css_node_get_frame_clock_or_null`
- [ ] L695 `gtk_css_node_get_timestamp`
- [ ] L707 `gtk_css_node_parent_was_unset`
- [ ] L714 `gtk_css_node_parent_will_be_set`
- [ ] L721 `gtk_css_node_invalidate_style`
- [ ] L737 `gtk_css_node_reposition`
- [ ] L834 `gtk_css_node_set_parent`
- [ ] L845 `gtk_css_node_insert_after`
- [ ] L863 `gtk_css_node_insert_before`
- [ ] L880 `gtk_css_node_reverse_children`
- [ ] L895 `gtk_css_node_get_parent`
- [ ] L901 `gtk_css_node_get_first_child`
- [ ] L907 `gtk_css_node_get_last_child`
- [ ] L913 `gtk_css_node_get_previous_sibling`
- [ ] L919 `gtk_css_node_get_next_sibling`
- [ ] L925 `gtk_css_node_set_style`
- [ ] L954 `gtk_css_node_propagate_pending_changes`
- [ ] L981 `gtk_css_node_needs_new_style`
- [ ] L987 `gtk_css_node_ensure_style`
- [ ] L1027 `gtk_css_node_get_style`
- [ ] L1040 `gtk_css_node_set_visible`
- [ ] L1101 `gtk_css_node_get_visible`
- [ ] L1107 `gtk_css_node_set_name`
- [ ] L1118 `gtk_css_node_get_name`
- [ ] L1124 `gtk_css_node_set_widget_type`
- [ ] L1135 `gtk_css_node_get_widget_type`
- [ ] L1141 `gtk_css_node_set_id`
- [ ] L1152 `gtk_css_node_get_id`
- [ ] L1158 `gtk_css_node_set_state`
- [ ] L1169 `gtk_css_node_get_state`
- [ ] L1175 `gtk_css_node_set_junction_sides`
- [ ] L1182 `gtk_css_node_get_junction_sides`
- [ ] L1188 `gtk_css_node_clear_classes`
- [ ] L1198 `gtk_css_node_set_classes`
- [ ] L1219 `gtk_css_node_get_classes`
- [ ] L1238 `gtk_css_node_add_class`
- [ ] L1249 `gtk_css_node_remove_class`
- [ ] L1260 `gtk_css_node_has_class`
- [ ] L1267 `gtk_css_node_list_classes`
- [ ] L1274 `gtk_css_node_add_region`
- [ ] L1282 `gtk_css_node_remove_region`
- [ ] L1289 `gtk_css_node_has_region`
- [ ] L1297 `gtk_css_node_list_regions`
- [ ] L1304 `gtk_css_node_get_declaration`
- [ ] L1310 `gtk_css_node_invalidate_style_provider`
- [ ] L1326 `gtk_css_node_invalidate_timestamp`
- [ ] L1343 `gtk_css_node_invalidate_frame_clock`
- [ ] L1357 `gtk_css_node_invalidate`
- [ ] L1376 `gtk_css_node_validate_internal`
- [ ] L1403 `gtk_css_node_validate`
- [ ] L1413 `gtk_css_node_init_matcher`
- [ ] L1420 `gtk_css_node_create_widget_path`
- [ ] L1426 `gtk_css_node_get_widget_path`
- [ ] L1432 `gtk_css_node_get_style_provider`
- [ ] L1452 `gtk_css_node_print`


#### gtk/gtkcssprovider.c (71 definitions)

- [ ] L162 `gtk_css_provider_error_quark`
- [ ] L175 `gtk_css_provider_parsing_error`
- [ ] L204 `gtk_css_provider_set_keep_css_sections`
- [ ] L210 `gtk_css_provider_class_init`
- [ ] L250 `gtk_css_ruleset_init_copy`
- [ ] L267 `gtk_css_ruleset_clear`
- [ ] L293 `widget_property_value_new`
- [ ] L307 `widget_property_value_free`
- [ ] L318 `widget_property_value_list_free`
- [ ] L329 `widget_property_value_list_remove_name`
- [ ] L351 `gtk_css_ruleset_add_style`
- [ ] L361 `gtk_css_ruleset_add`
- [ ] L406 `gtk_css_scanner_destroy`
- [ ] L417 `gtk_css_style_provider_emit_error`
- [ ] L425 `gtk_css_provider_emit_error`
- [ ] L435 `gtk_css_scanner_parser_error`
- [ ] L445 `gtk_css_scanner_new`
- [ ] L470 `gtk_css_scanner_would_recurse`
- [ ] L486 `gtk_css_scanner_push_section`
- [ ] L501 `gtk_css_scanner_pop_section`
- [ ] L519 `gtk_css_provider_init`
- [ ] L536 `verify_tree_match_results`
- [ ] L573 `verify_tree_get_change_results`
- [ ] L628 `gtk_css_provider_get_style_property`
- [ ] L710 `gtk_css_style_provider_iface_init`
- [ ] L716 `gtk_css_style_provider_get_color`
- [ ] L725 `gtk_css_style_provider_get_keyframes`
- [ ] L734 `gtk_css_style_provider_lookup`
- [ ] L798 `gtk_css_style_provider_private_iface_init`
- [ ] L807 `gtk_css_provider_finalize`
- [ ] L845 `gtk_css_provider_new`
- [ ] L851 `gtk_css_provider_take_error`
- [ ] L860 `gtk_css_provider_error_literal`
- [ ] L879 `gtk_css_provider_error`
- [ ] L900 `gtk_css_provider_invalid_token`
- [ ] L912 `css_provider_commit`
- [ ] L940 `gtk_css_provider_reset`
- [ ] L972 `gtk_css_provider_propagate_error`
- [ ] L1003 `parse_import`
- [ ] L1069 `parse_color_definition`
- [ ] L1126 `parse_binding_set`
- [ ] L1234 `parse_keyframes`
- [ ] L1299 `parse_at_keyword`
- [ ] L1322 `parse_selector_list`
- [ ] L1349 `name_is_style_property`
- [ ] L1361 `warn_if_deprecated`
- [ ] L1410 `parse_declaration`
- [ ] L1577 `parse_declarations`
- [ ] L1588 `parse_ruleset`
- [ ] L1639 `parse_statement`
- [ ] L1648 `parse_stylesheet`
- [ ] L1667 `gtk_css_provider_compare_rule`
- [ ] L1682 `gtk_css_provider_postprocess`
- [ ] L1720 `gtk_css_provider_load_internal`
- [ ] L1831 `gtk_css_provider_load_from_data`
- [ ] L1879 `gtk_css_provider_load_from_file`
- [ ] L1912 `gtk_css_provider_load_from_path`
- [ ] L1945 `gtk_css_provider_load_from_resource`
- [ ] L1979 `gtk_css_provider_get_default`
- [ ] L1992 `_gtk_get_theme_dir`
- [ ] L2006 `_gtk_css_provider_get_theme_dir`
- [ ] L2029 `_gtk_css_find_theme_dir`
- [ ] L2075 `_gtk_css_find_theme`
- [ ] L2123 `_gtk_css_provider_load_named`
- [ ] L2204 `gtk_css_provider_get_named`
- [ ] L2233 `compare_properties`
- [ ] L2244 `compare_names`
- [ ] L2252 `gtk_css_ruleset_print`
- [ ] L2313 `gtk_css_provider_print_colors`
- [ ] L2338 `gtk_css_provider_print_keyframes`
- [ ] L2381 `gtk_css_provider_to_string`


#### gtk/gtkcssselector.c (91 definitions)

- [ ] L119 `gtk_css_selector_equal`
- [ ] L128 `gtk_css_selector_hash_one`
- [ ] L134 `gtk_css_selector_tree_get_matches`
- [ ] L143 `g_ptr_array_insert_sorted`
- [ ] L161 `gtk_css_selector_tree_found_match`
- [ ] L179 `gtk_css_selector_match`
- [ ] L186 `gtk_css_selector_foreach`
- [ ] L195 `gtk_css_selector_compare_one`
- [ ] L204 `gtk_css_selector_previous`
- [ ] L212 `gtk_css_selector_tree_at_offset`
- [ ] L222 `gtk_css_selector_tree_get_parent`
- [ ] L228 `gtk_css_selector_tree_get_previous`
- [ ] L234 `gtk_css_selector_tree_get_sibling`
- [ ] L242 `gtk_css_selector_default_add_specificity`
- [ ] L251 `gtk_css_selector_default_foreach_matcher`
- [ ] L260 `gtk_css_selector_default_match_one`
- [ ] L267 `gtk_css_selector_default_hash_one`
- [ ] L273 `gtk_css_selector_default_compare_one`
- [ ] L282 `gtk_css_selector_descendant_print`
- [ ] L289 `gtk_css_selector_descendant_foreach_matcher`
- [ ] L313 `gtk_css_selector_descendant_get_change`
- [ ] L333 `gtk_css_selector_child_print`
- [ ] L340 `gtk_css_selector_child_foreach_matcher`
- [ ] L354 `gtk_css_selector_child_get_change`
- [ ] L374 `gtk_css_selector_sibling_print`
- [ ] L381 `gtk_css_selector_sibling_foreach_matcher`
- [ ] L405 `gtk_css_selector_sibling_get_change`
- [ ] L425 `gtk_css_selector_adjacent_print`
- [ ] L432 `gtk_css_selector_adjacent_foreach_matcher`
- [ ] L446 `gtk_css_selector_adjacent_get_change`
- [ ] L550 `print_any`
- [ ] L557 `match_any`
- [ ] L573 `print_name`
- [ ] L580 `match_name`
- [ ] L587 `hash_name`
- [ ] L593 `comp_name`
- [ ] L605 `print_class`
- [ ] L613 `match_class`
- [ ] L620 `hash_class`
- [ ] L626 `comp_class`
- [ ] L642 `print_id`
- [ ] L650 `match_id`
- [ ] L657 `hash_id`
- [ ] L663 `comp_id`
- [ ] L677 `gtk_css_pseudoclass_name`
- [ ] L707 `print_pseudoclass_state`
- [ ] L715 `match_pseudoclass_state`
- [ ] L722 `hash_pseudoclass_state`
- [ ] L729 `comp_pseudoclass_state`
- [ ] L744 `print_pseudoclass_position`
- [ ] L820 `match_pseudoclass_position`
- [ ] L849 `hash_pseudoclass_position`
- [ ] L855 `comp_pseudoclass_position`
- [ ] L872 `change_pseudoclass_position`
- [ ] L903 `gtk_css_selector_size`
- [ ] L917 `gtk_css_selector_new`
- [ ] L936 `parse_selector_class`
- [ ] L963 `parse_selector_id`
- [ ] L990 `parse_selector_pseudo_class_nth_child`
- [ ] L1112 `parse_selector_pseudo_class`
- [ ] L1200 `parse_selector_negation`
- [ ] L1243 `parse_simple_selector`
- [ ] L1293 `_gtk_css_selector_parse`
- [ ] L1316 `_gtk_css_selector_free`
- [ ] L1324 `_gtk_css_selector_print`
- [ ] L1339 `_gtk_css_selector_to_string`
- [ ] L1353 `gtk_css_selector_foreach_match`
- [ ] L1383 `_gtk_css_selector_matches`
- [ ] L1399 `_gtk_css_selector_get_specificity`
- [ ] L1411 `_gtk_css_selector_compare`
- [ ] L1433 `_gtk_css_selector_get_change`
- [ ] L1444 `gtk_css_selectors_count_initial_init`
- [ ] L1450 `gtk_css_selectors_count_initial`
- [ ] L1469 `gtk_css_selectors_has_initial_selector`
- [ ] L1486 `gtk_css_selectors_skip_initial_selector`
- [ ] L1512 `gtk_css_selector_tree_match_foreach`
- [ ] L1533 `_gtk_css_selector_tree_match_all`
- [ ] L1557 `gtk_css_selector_tree_collect_change`
- [ ] L1573 `gtk_css_selector_tree_get_change`
- [ ] L1597 `_gtk_css_selector_tree_get_change_all`
- [ ] L1615 `_gtk_css_selector_tree_print`
- [ ] L1665 `_gtk_css_selector_tree_match_print`
- [ ] L1706 `_gtk_css_selector_tree_free`
- [ ] L1722 `get_tree`
- [ ] L1728 `alloc_tree`
- [ ] L1738 `subdivide_infos`
- [ ] L1846 `_gtk_css_selector_tree_builder_new`
- [ ] L1852 `_gtk_css_selector_tree_builder_free`
- [ ] L1859 `_gtk_css_selector_tree_builder_add`
- [ ] L1874 `fixup_offsets`
- [ ] L1897 `_gtk_css_selector_tree_builder_build`


#### gtk/gtkcssstyle.c (15 definitions)

- [ ] L44 `gtk_css_style_real_get_section`
- [ ] L51 `gtk_css_style_real_is_static`
- [ ] L57 `gtk_css_style_class_init`
- [ ] L64 `gtk_css_style_init`
- [ ] L69 `gtk_css_style_get_value`
- [ ] L78 `gtk_css_style_get_section`
- [ ] L87 `gtk_css_style_add_difference`
- [ ] L111 `gtk_css_style_is_static`
- [ ] L133 `gtk_css_style_print`
- [ ] L179 `gtk_css_style_to_string`
- [ ] L193 `get_pango_underline_from_style`
- [ ] L210 `add_pango_attr`
- [ ] L222 `gtk_css_style_get_pango_attributes`
- [ ] L277 `query_func`
- [ ] L284 `gtk_css_style_get_pango_font`


#### gtk/gtkcssvalue.c (9 definitions)

- [ ] L33 `_gtk_css_value_alloc`
- [ ] L47 `_gtk_css_value_ref`
- [ ] L57 `_gtk_css_value_unref`
- [ ] L85 `_gtk_css_value_compute`
- [ ] L101 `_gtk_css_value_equal`
- [ ] L117 `_gtk_css_value_equal0`
- [ ] L131 `_gtk_css_value_transition`
- [ ] L148 `_gtk_css_value_to_string`
- [ ] L169 `_gtk_css_value_print`


#### gtk/gtkcssstyleproperty.c (17 definitions)

- [ ] L54 `gtk_css_style_property_constructed`
- [ ] L66 `gtk_css_style_property_set_property`
- [ ] L95 `gtk_css_style_property_get_property`
- [ ] L126 `_gtk_css_style_property_assign`
- [ ] L145 `_gtk_css_style_property_query`
- [ ] L161 `gtk_css_style_property_parse_value`
- [ ] L196 `_gtk_css_style_property_class_init`
- [ ] L252 `gtk_css_style_property_real_parse_value`
- [ ] L260 `_gtk_css_style_property_init`
- [ ] L274 `_gtk_css_style_property_get_n_properties`
- [ ] L296 `_gtk_css_style_property_lookup_by_id`
- [ ] L321 `_gtk_css_style_property_is_inherit`
- [ ] L339 `_gtk_css_style_property_is_animated`
- [ ] L356 `_gtk_css_style_property_get_affects`
- [ ] L373 `_gtk_css_style_property_get_id`
- [ ] L391 `_gtk_css_style_property_get_initial_value`
- [ ] L409 `_gtk_css_style_property_get_mask_affecting`


#### gtk/gtkcssstaticstyle.c (12 definitions)

- [ ] L44 `gtk_css_static_style_get_value`
- [ ] L60 `gtk_css_static_style_get_section`
- [ ] L73 `gtk_css_static_style_dispose`
- [ ] L93 `gtk_css_static_style_class_init`
- [ ] L105 `gtk_css_static_style_init`
- [ ] L110 `maybe_unref_section`
- [ ] L117 `gtk_css_static_style_set_value`
- [ ] L146 `clear_default_style`
- [ ] L152 `gtk_css_static_style_get_default`
- [ ] L175 `gtk_css_static_style_new_compute`
- [ ] L206 `gtk_css_static_style_compute_value`
- [ ] L246 `gtk_css_static_style_get_change`


#### gtk/gtkcssimage.c (21 definitions)

- [ ] L41 `gtk_css_image_real_get_width`
- [ ] L47 `gtk_css_image_real_get_height`
- [ ] L53 `gtk_css_image_real_get_aspect_ratio`
- [ ] L67 `gtk_css_image_real_compute`
- [ ] L77 `gtk_css_image_real_equal`
- [ ] L84 `gtk_css_image_real_transition`
- [ ] L100 `_gtk_css_image_class_init`
- [ ] L111 `_gtk_css_image_init`
- [ ] L116 `_gtk_css_image_get_width`
- [ ] L128 `_gtk_css_image_get_height`
- [ ] L140 `_gtk_css_image_get_aspect_ratio`
- [ ] L152 `_gtk_css_image_compute`
- [ ] L170 `_gtk_css_image_transition`
- [ ] L200 `_gtk_css_image_equal`
- [ ] L223 `_gtk_css_image_draw`
- [ ] L245 `_gtk_css_image_print`
- [ ] L262 `_gtk_css_image_get_concrete_size`
- [ ] L384 `_gtk_css_image_get_surface`
- [ ] L414 `gtk_css_image_get_parser_type`
- [ ] L456 `_gtk_css_image_can_parse`
- [ ] L462 `_gtk_css_image_new_parse`


#### gtk/gtkcssimagelinear.c (12 definitions)

- [ ] L34 `gtk_css_image_linear_get_start_end`
- [ ] L76 `gtk_css_image_linear_compute_start_point`
- [ ] L131 `gtk_css_image_linear_draw`
- [ ] L241 `gtk_css_image_linear_parse`
- [ ] L373 `gtk_css_image_linear_print`
- [ ] L431 `gtk_css_image_linear_compute`
- [ ] L472 `gtk_css_image_linear_transition`
- [ ] L552 `gtk_css_image_linear_equal`
- [ ] L581 `gtk_css_image_linear_dispose`
- [ ] L602 `_gtk_css_image_linear_class_init`
- [ ] L618 `gtk_css_image_clear_color_stop`
- [ ] L628 `_gtk_css_image_linear_init`


#### gtk/gtkcssimageurl.c (11 definitions)

- [ ] L31 `gtk_css_image_url_load_image`
- [ ] L97 `gtk_css_image_url_get_width`
- [ ] L105 `gtk_css_image_url_get_height`
- [ ] L113 `gtk_css_image_url_get_aspect_ratio`
- [ ] L121 `gtk_css_image_url_draw`
- [ ] L132 `gtk_css_image_url_compute`
- [ ] L154 `gtk_css_image_url_parse`
- [ ] L167 `gtk_css_image_url_print`
- [ ] L176 `gtk_css_image_url_dispose`
- [ ] L187 `_gtk_css_image_url_class_init`
- [ ] L204 `_gtk_css_image_url_init`


#### gtk/gtkcssimagescaled.c (10 definitions)

- [ ] L29 `gtk_css_image_scaled_get_width`
- [ ] L37 `gtk_css_image_scaled_get_height`
- [ ] L45 `gtk_css_image_scaled_get_aspect_ratio`
- [ ] L53 `gtk_css_image_scaled_draw`
- [ ] L64 `gtk_css_image_scaled_print`
- [ ] L81 `gtk_css_image_scaled_dispose`
- [ ] L96 `gtk_css_image_scaled_compute`
- [ ] L134 `gtk_css_image_scaled_parse`
- [ ] L184 `_gtk_css_image_scaled_class_init`
- [ ] L201 `_gtk_css_image_scaled_init`


#### gtk/gtkcsscolorvalue.c (19 definitions)

- [ ] L73 `gtk_css_value_color_free`
- [ ] L104 `gtk_css_value_color_get_fallback`
- [ ] L144 `_gtk_css_color_value_resolve`
- [ ] L290 `gtk_css_value_color_compute`
- [ ] L326 `gtk_css_value_color_equal`
- [ ] L364 `gtk_css_value_color_transition`
- [ ] L373 `gtk_css_value_color_print`
- [ ] L454 `_gtk_css_color_value_new_literal`
- [ ] L468 `_gtk_css_color_value_new_rgba`
- [ ] L479 `_gtk_css_color_value_new_name`
- [ ] L493 `_gtk_css_color_value_new_shade`
- [ ] L509 `_gtk_css_color_value_new_alpha`
- [ ] L525 `_gtk_css_color_value_new_mix`
- [ ] L544 `gtk_css_color_value_new_win32_for_theme`
- [ ] L560 `_gtk_css_color_value_new_win32`
- [ ] L576 `_gtk_css_color_value_new_current_color`
- [ ] L595 `gtk_css_color_parse_win32`
- [ ] L639 `_gtk_css_color_value_parse_function`
- [ ] L794 `_gtk_css_color_value_parse`


#### gtk/gtkcssnumbervalue.c (11 definitions)

- [ ] L31 `gtk_css_number_value_get_dimension`
- [ ] L39 `gtk_css_number_value_has_percent`
- [ ] L47 `gtk_css_number_value_multiply`
- [ ] L56 `gtk_css_number_value_add`
- [ ] L69 `gtk_css_number_value_try_add`
- [ ] L96 `gtk_css_number_value_get_calc_term_order`
- [ ] L104 `_gtk_css_number_value_new`
- [ ] L111 `gtk_css_number_value_transition`
- [ ] L130 `gtk_css_number_value_can_parse`
- [ ] L144 `_gtk_css_number_value_parse`
- [ ] L162 `_gtk_css_number_value_get`


#### gtk/gtkcssshadowsvalue.c (13 definitions)

- [ ] L41 `gtk_css_value_shadows_free`
- [ ] L54 `gtk_css_value_shadows_compute`
- [ ] L97 `gtk_css_value_shadows_equal`
- [ ] L117 `gtk_css_value_shadows_transition`
- [ ] L183 `gtk_css_value_shadows_print`
- [ ] L213 `_gtk_css_shadows_value_new_none`
- [ ] L219 `gtk_css_shadows_value_new`
- [ ] L235 `_gtk_css_shadows_value_parse`
- [ ] L265 `_gtk_css_shadows_value_is_none`
- [ ] L273 `_gtk_css_shadows_value_paint_layout`
- [ ] L288 `_gtk_css_shadows_value_paint_icon`
- [ ] L302 `_gtk_css_shadows_value_paint_box`
- [ ] L319 `_gtk_css_shadows_value_get_extents`


#### gtk/gtkcssborderimage.c

Source unavailable at pinned path: not done.

#### gtk/gtkcssbordervalue.c (11 definitions)

- [ ] L31 `gtk_css_value_border_free`
- [ ] L45 `gtk_css_value_border_compute`
- [ ] L86 `gtk_css_value_border_equal`
- [ ] L104 `gtk_css_value_border_transition`
- [ ] L113 `gtk_css_value_border_print`
- [ ] L151 `_gtk_css_border_value_new`
- [ ] L168 `_gtk_css_border_value_parse`
- [ ] L217 `_gtk_css_border_value_get_top`
- [ ] L225 `_gtk_css_border_value_get_right`
- [ ] L233 `_gtk_css_border_value_get_bottom`
- [ ] L241 `_gtk_css_border_value_get_left`


#### gtk/gtkcsspositionvalue.c (11 definitions)

- [ ] L31 `gtk_css_value_position_free`
- [ ] L40 `gtk_css_value_position_compute`
- [ ] L61 `gtk_css_value_position_equal`
- [ ] L69 `gtk_css_value_position_transition`
- [ ] L90 `gtk_css_value_position_print`
- [ ] L161 `_gtk_css_position_value_new`
- [ ] L174 `position_value_parse`
- [ ] L283 `_gtk_css_position_value_parse`
- [ ] L289 `_gtk_css_position_value_try_parse`
- [ ] L295 `_gtk_css_position_value_get_x`
- [ ] L305 `_gtk_css_position_value_get_y`


#### gtk/gtkcssfontfeaturesvalue.c

Source unavailable at pinned path: not done.

#### gtk/gtkdrawingarea.c (8 definitions)

- [ ] L131 `gtk_drawing_area_class_init`
- [ ] L143 `gtk_drawing_area_init`
- [ ] L155 `gtk_drawing_area_new`
- [ ] L161 `set_background`
- [ ] L180 `gtk_drawing_area_style_updated`
- [ ] L188 `gtk_drawing_area_realize`
- [ ] L228 `gtk_drawing_area_size_allocate`
- [ ] L248 `gtk_drawing_area_send_configure`


#### gtk/gtkentry.c (274 definitions)

- [ ] L739 `add_move_binding`
- [ ] L762 `gtk_entry_class_init`
- [ ] L2145 `gtk_entry_editable_init`
- [ ] L2159 `gtk_entry_cell_editable_init`
- [ ] L2166 `gtk_entry_do_set_inner_border`
- [ ] L2180 `gtk_entry_do_get_inner_border`
- [ ] L2186 `gtk_entry_set_property`
- [ ] L2484 `gtk_entry_get_property`
- [ ] L2742 `find_invisible_char`
- [ ] L2790 `gtk_entry_init`
- [ ] L2871 `gtk_entry_ensure_magnifier`
- [ ] L2892 `gtk_entry_ensure_text_handles`
- [ ] L2909 `get_icon_width`
- [ ] L2928 `begin_change`
- [ ] L2938 `end_change`
- [ ] L2960 `emit_changed`
- [ ] L2972 `gtk_entry_destroy`
- [ ] L2994 `gtk_entry_dispose`
- [ ] L3021 `gtk_entry_finalize`
- [ ] L3080 `gtk_entry_get_display_mode`
- [ ] L3094 `_gtk_entry_get_display_text`
- [ ] L3163 `update_cursors`
- [ ] L3203 `realize_icon_info`
- [ ] L3239 `update_icon_style`
- [ ] L3258 `update_icon_state`
- [ ] L3281 `update_node_state`
- [ ] L3299 `update_node_ordering`
- [ ] L3332 `construct_icon_info`
- [ ] L3361 `gtk_entry_map`
- [ ] L3386 `gtk_entry_unmap`
- [ ] L3413 `gtk_entry_realize`
- [ ] L3479 `gtk_entry_unrealize`
- [ ] L3525 `gtk_entry_get_preferred_width`
- [ ] L3537 `gtk_entry_get_preferred_height`
- [ ] L3549 `gtk_entry_get_preferred_height_and_baseline_for_width`
- [ ] L3564 `gtk_entry_measure`
- [ ] L3691 `place_windows`
- [ ] L3724 `gtk_entry_get_text_area_size`
- [ ] L3753 `gtk_entry_get_frame_size`
- [ ] L3777 `get_frame_size`
- [ ] L3803 `gtk_entry_size_allocate`
- [ ] L3819 `gtk_entry_allocate`
- [ ] L3947 `should_prelight`
- [ ] L3966 `gtk_entry_draw`
- [ ] L3977 `gtk_entry_draw_undershoot`
- [ ] L4036 `gtk_entry_render`
- [ ] L4088 `gtk_entry_enter_notify`
- [ ] L4116 `gtk_entry_leave_notify`
- [ ] L4148 `gtk_entry_get_pixel_ranges`
- [ ] L4189 `in_selection`
- [ ] L4212 `gtk_entry_move_handle`
- [ ] L4246 `gtk_entry_get_selection_bound_location`
- [ ] L4269 `gtk_entry_update_handles`
- [ ] L4312 `gtk_entry_event`
- [ ] L4440 `gesture_get_current_point_in_layout`
- [ ] L4460 `gtk_entry_multipress_gesture_pressed`
- [ ] L4648 `_gtk_entry_get_selected_text`
- [ ] L4661 `gtk_entry_show_magnifier`
- [ ] L4688 `gtk_entry_drag_gesture_update`
- [ ] L4822 `gtk_entry_drag_gesture_end`
- [ ] L4864 `set_invisible_cursor`
- [ ] L4874 `gtk_entry_obscure_mouse_cursor`
- [ ] L4889 `gtk_entry_key_press`
- [ ] L4940 `gtk_entry_key_release`
- [ ] L4967 `gtk_entry_focus_in`
- [ ] L5002 `gtk_entry_focus_out`
- [ ] L5047 `_gtk_entry_grab_focus`
- [ ] L5063 `gtk_entry_grab_focus`
- [ ] L5099 `gtk_entry_grab_focus_without_selecting`
- [ ] L5107 `gtk_entry_direction_changed`
- [ ] L5123 `gtk_entry_state_flags_changed`
- [ ] L5161 `gtk_entry_screen_changed`
- [ ] L5170 `gtk_entry_insert_text`
- [ ] L5188 `gtk_entry_delete_text`
- [ ] L5200 `gtk_entry_get_chars`
- [ ] L5225 `gtk_entry_real_set_position`
- [ ] L5246 `gtk_entry_get_position`
- [ ] L5255 `gtk_entry_set_selection_bounds`
- [ ] L5278 `gtk_entry_get_selection_bounds`
- [ ] L5292 `gtk_entry_update_cached_style_values`
- [ ] L5309 `gtk_entry_style_updated`
- [ ] L5321 `gtk_cell_editable_entry_activated`
- [ ] L5328 `gtk_cell_editable_key_press_event`
- [ ] L5356 `gtk_entry_start_editing`
- [ ] L5366 `gtk_entry_password_hint_free`
- [ ] L5376 `gtk_entry_remove_password_hint`
- [ ] L5389 `gtk_entry_real_insert_text`
- [ ] L5417 `gtk_entry_real_delete_text`
- [ ] L5437 `buffer_inserted_text`
- [ ] L5488 `buffer_deleted_text`
- [ ] L5528 `buffer_notify_text`
- [ ] L5540 `buffer_notify_length`
- [ ] L5548 `buffer_notify_max_length`
- [ ] L5556 `buffer_connect_signals`
- [ ] L5566 `buffer_disconnect_signals`
- [ ] L5581 `get_better_cursor_x`
- [ ] L5608 `gtk_entry_move_cursor`
- [ ] L5746 `gtk_entry_insert_at_cursor`
- [ ] L5762 `gtk_entry_delete_from_cursor`
- [ ] L5855 `gtk_entry_backspace`
- [ ] L5932 `gtk_entry_copy_clipboard`
- [ ] L5956 `gtk_entry_cut_clipboard`
- [ ] L5994 `gtk_entry_paste_clipboard`
- [ ] L6015 `gtk_entry_delete_cb`
- [ ] L6029 `gtk_entry_toggle_overwrite`
- [ ] L6039 `update_resolved_dir`
- [ ] L6050 `gtk_entry_toggle_direction`
- [ ] L6067 `gtk_entry_select_all`
- [ ] L6073 `gtk_entry_real_activate`
- [ ] L6106 `gtk_entry_commit_cb`
- [ ] L6117 `gtk_entry_preedit_changed_cb`
- [ ] L6141 `gtk_entry_retrieve_surrounding_cb`
- [ ] L6157 `gtk_entry_delete_surrounding_cb`
- [ ] L6177 `gtk_entry_enter_text`
- [ ] L6208 `gtk_entry_set_positions`
- [ ] L6268 `gtk_entry_reset_layout`
- [ ] L6280 `update_im_cursor_location`
- [ ] L6309 `gtk_entry_recompute`
- [ ] L6333 `gtk_entry_get_placeholder_text_color`
- [ ] L6349 `show_placeholder_text`
- [ ] L6362 `gtk_entry_create_layout`
- [ ] L6451 `gtk_entry_ensure_layout`
- [ ] L6470 `get_layout_position`
- [ ] L6512 `gtk_entry_draw_text`
- [ ] L6578 `gtk_entry_draw_cursor`
- [ ] L6655 `gtk_entry_handle_dragged`
- [ ] L6730 `gtk_entry_handle_drag_started`
- [ ] L6739 `gtk_entry_handle_drag_finished`
- [ ] L6778 `gtk_entry_reset_im_context`
- [ ] L6812 `gtk_entry_im_context_filter_keypress`
- [ ] L6825 `_gtk_entry_get_im_context`
- [ ] L6831 `gtk_entry_get_gadget`
- [ ] L6837 `gtk_entry_find_position`
- [ ] L6874 `gtk_entry_get_cursor_locations`
- [ ] L6929 `gtk_entry_get_is_selection_handle_dragged`
- [ ] L6949 `gtk_entry_get_scroll_limits`
- [ ] L6987 `gtk_entry_adjust_scroll`
- [ ] L7066 `gtk_entry_move_adjustments`
- [ ] L7102 `gtk_entry_move_visually`
- [ ] L7159 `gtk_entry_move_logically`
- [ ] L7205 `gtk_entry_move_forward_word`
- [ ] L7241 `gtk_entry_move_backward_word`
- [ ] L7274 `gtk_entry_delete_whitespace`
- [ ] L7300 `gtk_entry_select_word`
- [ ] L7310 `gtk_entry_select_line`
- [ ] L7316 `truncate_multiline`
- [ ] L7328 `paste_received`
- [ ] L7391 `gtk_entry_paste`
- [ ] L7400 `primary_get_cb`
- [ ] L7417 `primary_clear_cb`
- [ ] L7427 `gtk_entry_update_primary_selection`
- [ ] L7461 `gtk_entry_clear_icon`
- [ ] L7542 `gtk_entry_new`
- [ ] L7558 `gtk_entry_new_with_buffer`
- [ ] L7565 `get_buffer`
- [ ] L7592 `gtk_entry_get_buffer`
- [ ] L7610 `gtk_entry_set_buffer`
- [ ] L7672 `gtk_entry_get_text_area`
- [ ] L7712 `gtk_entry_set_text`
- [ ] L7762 `gtk_entry_set_visibility`
- [ ] L7792 `gtk_entry_get_visibility`
- [ ] L7813 `gtk_entry_set_invisible_char`
- [ ] L7847 `gtk_entry_get_invisible_char`
- [ ] L7865 `gtk_entry_unset_invisible_char`
- [ ] L7900 `gtk_entry_set_overwrite_mode`
- [ ] L7926 `gtk_entry_get_overwrite_mode`
- [ ] L7949 `gtk_entry_get_text`
- [ ] L7972 `gtk_entry_set_max_length`
- [ ] L7993 `gtk_entry_get_max_length`
- [ ] L8017 `gtk_entry_get_text_length`
- [ ] L8039 `gtk_entry_set_activates_default`
- [ ] L8066 `gtk_entry_get_activates_default`
- [ ] L8085 `gtk_entry_set_width_chars`
- [ ] L8111 `gtk_entry_get_width_chars`
- [ ] L8128 `gtk_entry_set_max_width_chars`
- [ ] L8157 `gtk_entry_get_max_width_chars`
- [ ] L8172 `gtk_entry_set_has_frame`
- [ ] L8202 `gtk_entry_get_has_frame`
- [ ] L8234 `gtk_entry_set_inner_border`
- [ ] L8259 `gtk_entry_get_inner_border`
- [ ] L8284 `gtk_entry_get_layout`
- [ ] L8308 `gtk_entry_layout_index_to_text_index`
- [ ] L8348 `gtk_entry_text_index_to_layout_index`
- [ ] L8398 `gtk_entry_get_layout_offsets`
- [ ] L8435 `gtk_entry_set_alignment`
- [ ] L8467 `gtk_entry_get_alignment`
- [ ] L8487 `gtk_entry_set_icon_from_pixbuf`
- [ ] L8554 `gtk_entry_set_icon_from_stock`
- [ ] L8615 `gtk_entry_set_icon_from_icon_name`
- [ ] L8676 `gtk_entry_set_icon_from_gicon`
- [ ] L8731 `gtk_entry_set_icon_activatable`
- [ ] L8774 `gtk_entry_get_icon_activatable`
- [ ] L8806 `gtk_entry_get_icon_pixbuf`
- [ ] L8861 `gtk_entry_get_icon_gicon`
- [ ] L8896 `gtk_entry_get_icon_stock`
- [ ] L8929 `gtk_entry_get_icon_name`
- [ ] L8959 `gtk_entry_set_icon_sensitive`
- [ ] L9005 `gtk_entry_get_icon_sensitive`
- [ ] L9036 `gtk_entry_get_icon_storage_type`
- [ ] L9072 `gtk_entry_get_icon_at_pos`
- [ ] L9121 `gtk_entry_set_icon_drag_source`
- [ ] L9162 `gtk_entry_get_current_icon_drag_source`
- [ ] L9203 `gtk_entry_get_icon_area`
- [ ] L9235 `ensure_has_tooltip`
- [ ] L9278 `gtk_entry_get_icon_tooltip_text`
- [ ] L9325 `gtk_entry_set_icon_tooltip_text`
- [ ] L9372 `gtk_entry_get_icon_tooltip_markup`
- [ ] L9409 `gtk_entry_set_icon_tooltip_markup`
- [ ] L9443 `gtk_entry_query_tooltip`
- [ ] L9485 `activate_cb`
- [ ] L9496 `gtk_entry_mnemonic_activate`
- [ ] L9504 `check_undo_icon_grab`
- [ ] L9517 `gtk_entry_grab_notify`
- [ ] L9533 `append_action_signal`
- [ ] L9552 `popup_menu_detach`
- [ ] L9568 `popup_targets_received`
- [ ] L9664 `gtk_entry_do_popup`
- [ ] L9683 `gtk_entry_popup_menu`
- [ ] L9690 `show_or_hide_handles`
- [ ] L9715 `activate_bubble_cb`
- [ ] L9729 `append_bubble_action`
- [ ] L9753 `bubble_targets_received`
- [ ] L9852 `gtk_entry_selection_bubble_popup_show`
- [ ] L9864 `gtk_entry_selection_bubble_popup_unset`
- [ ] L9881 `gtk_entry_selection_bubble_popup_set`
- [ ] L9896 `gtk_entry_drag_begin`
- [ ] L9944 `gtk_entry_drag_end`
- [ ] L9961 `gtk_entry_drag_leave`
- [ ] L9974 `gtk_entry_drag_drop`
- [ ] L9996 `gtk_entry_drag_motion`
- [ ] L10063 `gtk_entry_drag_data_received`
- [ ] L10115 `gtk_entry_drag_data_get`
- [ ] L10151 `gtk_entry_drag_data_delete`
- [ ] L10189 `cursor_blinks`
- [ ] L10210 `get_middle_click_paste`
- [ ] L10222 `get_cursor_time`
- [ ] L10233 `get_cursor_blink_timeout`
- [ ] L10244 `show_cursor`
- [ ] L10260 `hide_cursor`
- [ ] L10279 `blink_cb`
- [ ] L10331 `gtk_entry_check_cursor_blink`
- [ ] L10359 `gtk_entry_pend_cursor_blink`
- [ ] L10377 `gtk_entry_reset_blink_time`
- [ ] L10397 `gtk_entry_set_completion`
- [ ] L10444 `gtk_entry_get_completion`
- [ ] L10472 `gtk_entry_set_cursor_hadjustment`
- [ ] L10501 `gtk_entry_get_cursor_hadjustment`
- [ ] L10509 `tick_cb`
- [ ] L10568 `gtk_entry_ensure_progress_gadget`
- [ ] L10591 `gtk_entry_start_pulse_mode`
- [ ] L10618 `gtk_entry_stop_pulse_mode`
- [ ] L10634 `gtk_entry_update_pulse`
- [ ] L10658 `gtk_entry_set_progress_fraction`
- [ ] L10704 `gtk_entry_get_progress_fraction`
- [ ] L10722 `gtk_entry_set_progress_pulse_step`
- [ ] L10751 `gtk_entry_get_progress_pulse_step`
- [ ] L10772 `gtk_entry_progress_pulse`
- [ ] L10798 `gtk_entry_set_placeholder_text`
- [ ] L10830 `gtk_entry_get_placeholder_text`
- [ ] L10844 `show_capslock_feedback`
- [ ] L10863 `remove_capslock_feedback`
- [ ] L10875 `keymap_state_changed`
- [ ] L10905 `gtk_entry_set_input_purpose`
- [ ] L10930 `gtk_entry_get_input_purpose`
- [ ] L10954 `gtk_entry_set_input_hints`
- [ ] L10979 `gtk_entry_get_input_hints`
- [ ] L11003 `gtk_entry_set_attributes`
- [ ] L11035 `gtk_entry_get_attributes`
- [ ] L11054 `gtk_entry_set_tabs`
- [ ] L11088 `gtk_entry_get_tabs`
- [ ] L11096 `gtk_entry_insert_emoji`
- [ ] L11126 `pick_emoji`
- [ ] L11136 `set_show_emoji_icon`
- [ ] L11184 `set_enable_emoji_completion`


#### gtk/gtkentrycompletion.c (72 definitions)

- [ ] L204 `gtk_entry_completion_class_init`
- [ ] L477 `gtk_entry_completion_buildable_custom_tag_end`
- [ ] L488 `gtk_entry_completion_buildable_init`
- [ ] L496 `gtk_entry_completion_cell_layout_init`
- [ ] L502 `gtk_entry_completion_init`
- [ ] L523 `gtk_entry_completion_constructed`
- [ ] L644 `gtk_entry_completion_set_property`
- [ ] L717 `gtk_entry_completion_get_property`
- [ ] L770 `gtk_entry_completion_finalize`
- [ ] L785 `gtk_entry_completion_dispose`
- [ ] L828 `gtk_entry_completion_get_area`
- [ ] L845 `gtk_entry_completion_default_completion_func`
- [ ] L888 `gtk_entry_completion_visible_func`
- [ ] L914 `gtk_entry_completion_popup_key_event`
- [ ] L930 `gtk_entry_completion_popup_button_press`
- [ ] L946 `gtk_entry_completion_list_button_press`
- [ ] L989 `gtk_entry_completion_action_button_press`
- [ ] L1017 `gtk_entry_completion_action_data_func`
- [ ] L1049 `gtk_entry_completion_selection_changed`
- [ ] L1063 `prepare_popup_func`
- [ ] L1079 `gtk_entry_completion_popup`
- [ ] L1130 `_gtk_entry_completion_popdown`
- [ ] L1159 `gtk_entry_completion_new`
- [ ] L1181 `gtk_entry_completion_new_with_area`
- [ ] L1201 `gtk_entry_completion_get_entry`
- [ ] L1220 `gtk_entry_completion_set_model`
- [ ] L1266 `gtk_entry_completion_get_model`
- [ ] L1290 `gtk_entry_completion_set_match_func`
- [ ] L1318 `gtk_entry_completion_set_minimum_key_length`
- [ ] L1344 `gtk_entry_completion_get_minimum_key_length`
- [ ] L1362 `gtk_entry_completion_complete`
- [ ] L1411 `gtk_entry_completion_insert_action`
- [ ] L1454 `gtk_entry_completion_insert_action_text`
- [ ] L1476 `gtk_entry_completion_insert_action_markup`
- [ ] L1499 `gtk_entry_completion_delete_action`
- [ ] L1530 `gtk_entry_completion_set_text_column`
- [ ] L1564 `gtk_entry_completion_get_text_column`
- [ ] L1574 `gtk_entry_completion_list_enter_notify`
- [ ] L1584 `gtk_entry_completion_list_motion_notify`
- [ ] L1598 `_gtk_entry_completion_resize_popup`
- [ ] L1718 `gtk_entry_completion_match_selected`
- [ ] L1736 `gtk_entry_completion_cursor_on_match`
- [ ] L1761 `gtk_entry_completion_compute_prefix`
- [ ] L1824 `gtk_entry_completion_real_insert_prefix`
- [ ] L1866 `gtk_entry_completion_get_completion_prefix`
- [ ] L1874 `gtk_entry_completion_insert_completion_text`
- [ ] L1901 `gtk_entry_completion_insert_completion`
- [ ] L1930 `gtk_entry_completion_insert_prefix`
- [ ] L1965 `gtk_entry_completion_set_inline_completion`
- [ ] L1992 `gtk_entry_completion_get_inline_completion`
- [ ] L2009 `gtk_entry_completion_set_popup_completion`
- [ ] L2036 `gtk_entry_completion_get_popup_completion`
- [ ] L2054 `gtk_entry_completion_set_popup_set_width`
- [ ] L2082 `gtk_entry_completion_get_popup_set_width`
- [ ] L2103 `gtk_entry_completion_set_popup_single_match`
- [ ] L2131 `gtk_entry_completion_get_popup_single_match`
- [ ] L2149 `gtk_entry_completion_set_inline_selection`
- [ ] L2175 `gtk_entry_completion_get_inline_selection`
- [ ] L2184 `gtk_entry_completion_timeout`
- [ ] L2204 `keyval_is_cursor_move`
- [ ] L2222 `gtk_entry_completion_key_press`
- [ ] L2507 `gtk_entry_completion_changed`
- [ ] L2552 `check_completion_callback`
- [ ] L2563 `clear_completion_callback`
- [ ] L2577 `accept_completion_callback`
- [ ] L2592 `completion_insert_text_callback`
- [ ] L2614 `connect_completion_signals`
- [ ] L2634 `set_accessible_relation`
- [ ] L2649 `unset_accessible_relation`
- [ ] L2664 `disconnect_completion_signals`
- [ ] L2693 `_gtk_entry_completion_disconnect`
- [ ] L2722 `_gtk_entry_completion_connect`


#### gtk/gtkexpander.c (55 definitions)

- [ ] L260 `gtk_expander_class_init`
- [ ] L435 `gtk_expander_init`
- [ ] L492 `gtk_expander_buildable_add_child`
- [ ] L506 `gtk_expander_buildable_init`
- [ ] L512 `gtk_expander_set_property`
- [ ] L552 `gtk_expander_get_property`
- [ ] L595 `gtk_expander_destroy`
- [ ] L615 `gtk_expander_realize`
- [ ] L654 `gtk_expander_unrealize`
- [ ] L670 `gtk_expander_size_allocate`
- [ ] L697 `gtk_expander_map`
- [ ] L711 `gtk_expander_unmap`
- [ ] L725 `gtk_expander_draw`
- [ ] L734 `gesture_multipress_released_cb`
- [ ] L745 `gtk_expander_redraw_expander`
- [ ] L758 `update_node_state`
- [ ] L781 `gtk_expander_state_flags_changed`
- [ ] L790 `gtk_expander_direction_changed`
- [ ] L811 `gtk_expander_enter_notify`
- [ ] L835 `gtk_expander_leave_notify`
- [ ] L858 `expand_timeout`
- [ ] L870 `gtk_expander_drag_motion`
- [ ] L889 `gtk_expander_drag_leave`
- [ ] L912 `focus_current_site`
- [ ] L926 `focus_in_site`
- [ ] L958 `get_next_site`
- [ ] L1031 `gtk_expander_resize_toplevel`
- [ ] L1063 `gtk_expander_focus`
- [ ] L1097 `gtk_expander_update_child_mapped`
- [ ] L1117 `gtk_expander_add`
- [ ] L1133 `gtk_expander_remove`
- [ ] L1148 `gtk_expander_forall`
- [ ] L1166 `gtk_expander_activate`
- [ ] L1172 `gtk_expander_get_preferred_width`
- [ ] L1184 `gtk_expander_get_preferred_height`
- [ ] L1196 `gtk_expander_get_preferred_width_for_height`
- [ ] L1209 `gtk_expander_get_preferred_height_for_width`
- [ ] L1232 `gtk_expander_new`
- [ ] L1254 `gtk_expander_new_with_mnemonic`
- [ ] L1274 `gtk_expander_set_expanded`
- [ ] L1325 `gtk_expander_get_expanded`
- [ ] L1345 `gtk_expander_set_spacing`
- [ ] L1374 `gtk_expander_get_spacing`
- [ ] L1393 `gtk_expander_set_label`
- [ ] L1439 `gtk_expander_get_label`
- [ ] L1464 `gtk_expander_set_use_underline`
- [ ] L1499 `gtk_expander_get_use_underline`
- [ ] L1518 `gtk_expander_set_use_markup`
- [ ] L1553 `gtk_expander_get_use_markup`
- [ ] L1571 `gtk_expander_set_label_widget`
- [ ] L1631 `gtk_expander_get_label_widget`
- [ ] L1652 `gtk_expander_set_label_fill`
- [ ] L1687 `gtk_expander_get_label_fill`
- [ ] L1705 `gtk_expander_set_resize_toplevel`
- [ ] L1729 `gtk_expander_get_resize_toplevel`


#### gtk/gtkfilechooser.c (72 definitions)

- [ ] L165 `confirm_overwrite_accumulator`
- [ ] L181 `gtk_file_chooser_default_init`
- [ ] L475 `gtk_file_chooser_error_quark`
- [ ] L494 `gtk_file_chooser_set_action`
- [ ] L514 `gtk_file_chooser_get_action`
- [ ] L547 `gtk_file_chooser_set_local_only`
- [ ] L567 `gtk_file_chooser_get_local_only`
- [ ] L590 `gtk_file_chooser_set_select_multiple`
- [ ] L610 `gtk_file_chooser_get_select_multiple`
- [ ] L633 `gtk_file_chooser_set_create_folders`
- [ ] L653 `gtk_file_chooser_get_create_folders`
- [ ] L683 `gtk_file_chooser_get_filename`
- [ ] L744 `gtk_file_chooser_set_filename`
- [ ] L769 `gtk_file_chooser_select_filename`
- [ ] L797 `gtk_file_chooser_unselect_filename`
- [ ] L812 `files_to_strings`
- [ ] L835 `file_to_uri_with_native_path`
- [ ] L867 `gtk_file_chooser_get_filenames`
- [ ] L899 `gtk_file_chooser_set_current_folder`
- [ ] L940 `gtk_file_chooser_get_current_folder`
- [ ] L976 `gtk_file_chooser_set_current_name`
- [ ] L1006 `gtk_file_chooser_get_current_name`
- [ ] L1032 `gtk_file_chooser_get_uri`
- [ ] L1096 `gtk_file_chooser_set_uri`
- [ ] L1119 `gtk_file_chooser_select_uri`
- [ ] L1147 `gtk_file_chooser_unselect_uri`
- [ ] L1169 `gtk_file_chooser_select_all`
- [ ] L1185 `gtk_file_chooser_unselect_all`
- [ ] L1207 `gtk_file_chooser_get_uris`
- [ ] L1244 `gtk_file_chooser_set_current_folder_uri`
- [ ] L1284 `gtk_file_chooser_get_current_folder_uri`
- [ ] L1316 `gtk_file_chooser_set_current_folder_file`
- [ ] L1339 `gtk_file_chooser_get_current_folder_file`
- [ ] L1360 `gtk_file_chooser_select_file`
- [ ] L1382 `gtk_file_chooser_unselect_file`
- [ ] L1406 `gtk_file_chooser_get_files`
- [ ] L1458 `gtk_file_chooser_set_file`
- [ ] L1487 `gtk_file_chooser_get_file`
- [ ] L1519 `_gtk_file_chooser_get_file_system`
- [ ] L1549 `gtk_file_chooser_set_preview_widget`
- [ ] L1569 `gtk_file_chooser_get_preview_widget`
- [ ] L1602 `gtk_file_chooser_set_preview_widget_active`
- [ ] L1623 `gtk_file_chooser_get_preview_widget_active`
- [ ] L1649 `gtk_file_chooser_set_use_preview_label`
- [ ] L1668 `gtk_file_chooser_get_use_preview_label`
- [ ] L1692 `gtk_file_chooser_get_preview_file`
- [ ] L1714 `_gtk_file_chooser_add_shortcut_folder`
- [ ] L1739 `_gtk_file_chooser_remove_shortcut_folder`
- [ ] L1763 `gtk_file_chooser_get_preview_filename`
- [ ] L1793 `gtk_file_chooser_get_preview_uri`
- [ ] L1820 `gtk_file_chooser_set_extra_widget`
- [ ] L1840 `gtk_file_chooser_get_extra_widget`
- [ ] L1873 `gtk_file_chooser_add_filter`
- [ ] L1891 `gtk_file_chooser_remove_filter`
- [ ] L1914 `gtk_file_chooser_list_filters`
- [ ] L1936 `gtk_file_chooser_set_filter`
- [ ] L1956 `gtk_file_chooser_get_filter`
- [ ] L1990 `gtk_file_chooser_add_shortcut_folder`
- [ ] L2023 `gtk_file_chooser_remove_shortcut_folder`
- [ ] L2055 `gtk_file_chooser_list_shortcut_folders`
- [ ] L2087 `gtk_file_chooser_add_shortcut_folder_uri`
- [ ] L2120 `gtk_file_chooser_remove_shortcut_folder_uri`
- [ ] L2151 `gtk_file_chooser_list_shortcut_folder_uris`
- [ ] L2167 `_gtk_file_chooser_list_shortcut_folder_files`
- [ ] L2184 `gtk_file_chooser_set_show_hidden`
- [ ] L2204 `gtk_file_chooser_get_show_hidden`
- [ ] L2235 `gtk_file_chooser_set_do_overwrite_confirmation`
- [ ] L2256 `gtk_file_chooser_get_do_overwrite_confirmation`
- [ ] L2286 `gtk_file_chooser_add_choice`
- [ ] L2308 `gtk_file_chooser_remove_choice`
- [ ] L2330 `gtk_file_chooser_set_choice`
- [ ] L2351 `gtk_file_chooser_get_choice`


#### gtk/gtkfilechooserbutton.c (74 definitions)

- [ ] L375 `gtk_file_chooser_button_class_init`
- [ ] L485 `gtk_file_chooser_button_init`
- [ ] L519 `gtk_file_chooser_button_file_chooser_iface_init`
- [ ] L534 `emit_selection_changed_if_changing_selection`
- [ ] L546 `gtk_file_chooser_button_set_current_folder`
- [ ] L569 `gtk_file_chooser_button_get_current_folder`
- [ ] L581 `gtk_file_chooser_button_select_file`
- [ ] L605 `unselect_current_file`
- [ ] L621 `gtk_file_chooser_button_unselect_file`
- [ ] L635 `gtk_file_chooser_button_unselect_all`
- [ ] L647 `get_selected_file`
- [ ] L672 `gtk_file_chooser_button_get_files`
- [ ] L685 `gtk_file_chooser_button_add_shortcut_folder`
- [ ] L724 `gtk_file_chooser_button_remove_shortcut_folder`
- [ ] L780 `gtk_file_chooser_button_constructed`
- [ ] L867 `gtk_file_chooser_button_set_property`
- [ ] L953 `gtk_file_chooser_button_get_property`
- [ ] L990 `gtk_file_chooser_button_finalize`
- [ ] L1015 `gtk_file_chooser_button_state_flags_changed`
- [ ] L1036 `gtk_file_chooser_button_destroy`
- [ ] L1121 `dnd_select_folder_get_info_cb`
- [ ] L1183 `gtk_file_chooser_button_drag_data_received`
- [ ] L1255 `gtk_file_chooser_button_show_all`
- [ ] L1261 `gtk_file_chooser_button_show`
- [ ] L1274 `gtk_file_chooser_button_hide`
- [ ] L1289 `gtk_file_chooser_button_map`
- [ ] L1295 `gtk_file_chooser_button_mnemonic_activate`
- [ ] L1325 `change_icon_theme_get_info_cb`
- [ ] L1379 `change_icon_theme`
- [ ] L1495 `gtk_file_chooser_button_style_updated`
- [ ] L1511 `gtk_file_chooser_button_screen_changed`
- [ ] L1528 `get_icon_theme`
- [ ] L1543 `set_info_get_info_cb`
- [ ] L1609 `set_info_for_file_at_iter`
- [ ] L1636 `model_get_type_position`
- [ ] L1694 `model_free_row_data`
- [ ] L1727 `model_add_special_get_info_cb`
- [ ] L1792 `model_add_special`
- [ ] L1879 `model_add_volumes`
- [ ] L1950 `model_add_bookmarks`
- [ ] L2045 `model_update_current_folder`
- [ ] L2139 `model_add_other`
- [ ] L2170 `model_add_empty_selection`
- [ ] L2190 `model_remove_rows`
- [ ] L2217 `test_if_file_is_visible`
- [ ] L2235 `filter_model_visible_func`
- [ ] L2326 `name_cell_data_func`
- [ ] L2348 `combo_box_row_separator_func`
- [ ] L2362 `select_combo_box_row_no_notify`
- [ ] L2377 `update_combo_box`
- [ ] L2466 `update_label_get_info_cb`
- [ ] L2499 `update_label_and_image`
- [ ] L2613 `fs_volumes_changed_cb`
- [ ] L2637 `bookmarks_changed_cb`
- [ ] L2659 `save_inactive_state`
- [ ] L2674 `restore_inactive_state`
- [ ] L2689 `open_dialog`
- [ ] L2757 `combo_box_changed_cb`
- [ ] L2829 `combo_box_notify_popup_shown_cb`
- [ ] L2864 `button_clicked_cb`
- [ ] L2873 `chooser_update_preview_cb`
- [ ] L2880 `chooser_notify_cb`
- [ ] L2925 `dialog_delete_event_cb`
- [ ] L2935 `common_response_cb`
- [ ] L2968 `dialog_response_cb`
- [ ] L2985 `native_response_cb`
- [ ] L3017 `gtk_file_chooser_button_new`
- [ ] L3049 `gtk_file_chooser_button_new_with_dialog`
- [ ] L3068 `gtk_file_chooser_button_set_title`
- [ ] L3092 `gtk_file_chooser_button_get_title`
- [ ] L3113 `gtk_file_chooser_button_get_width_chars`
- [ ] L3130 `gtk_file_chooser_button_set_width_chars`
- [ ] L3154 `gtk_file_chooser_button_set_focus_on_click`
- [ ] L3177 `gtk_file_chooser_button_get_focus_on_click`


#### gtk/gtkfilechooserdialog.c (22 definitions)

- [ ] L255 `gtk_file_chooser_dialog_class_init`
- [ ] L287 `gtk_file_chooser_dialog_init`
- [ ] L300 `get_accept_action_widget`
- [ ] L329 `is_stock_accept_response_id`
- [ ] L339 `file_chooser_widget_file_activated`
- [ ] L356 `file_chooser_widget_default_size_changed`
- [ ] L384 `file_chooser_widget_selection_changed`
- [ ] L403 `file_chooser_widget_response_requested`
- [ ] L427 `gtk_file_chooser_dialog_set_property`
- [ ] L441 `gtk_file_chooser_dialog_get_property`
- [ ] L454 `gtk_file_chooser_dialog_notify`
- [ ] L465 `add_button`
- [ ] L474 `setup_search`
- [ ] L516 `setup_save_entry`
- [ ] L565 `ensure_default_response`
- [ ] L575 `gtk_file_chooser_dialog_map`
- [ ] L590 `save_dialog_geometry`
- [ ] L616 `gtk_file_chooser_dialog_unmap`
- [ ] L626 `gtk_file_chooser_dialog_size_allocate`
- [ ] L641 `response_cb`
- [ ] L660 `gtk_file_chooser_dialog_new_valist`
- [ ] L704 `gtk_file_chooser_dialog_new`


#### gtk/gtkfixed.c (20 definitions)

- [ ] L130 `gtk_fixed_class_init`
- [ ] L171 `gtk_fixed_child_type`
- [ ] L177 `gtk_fixed_init`
- [ ] L194 `gtk_fixed_new`
- [ ] L200 `get_child`
- [ ] L229 `gtk_fixed_put`
- [ ] L254 `gtk_fixed_move_internal`
- [ ] L293 `gtk_fixed_move`
- [ ] L302 `gtk_fixed_set_child_property`
- [ ] L334 `gtk_fixed_get_child_property`
- [ ] L359 `set_background`
- [ ] L376 `gtk_fixed_style_updated`
- [ ] L384 `gtk_fixed_realize`
- [ ] L421 `gtk_fixed_get_preferred_width`
- [ ] L449 `gtk_fixed_get_preferred_height`
- [ ] L477 `gtk_fixed_size_allocate`
- [ ] L523 `gtk_fixed_add`
- [ ] L530 `gtk_fixed_remove`
- [ ] L562 `gtk_fixed_forall`
- [ ] L583 `gtk_fixed_draw`


#### gtk/gtkflowbox.c (130 definitions)

- [ ] L119 `get_current_selection_modifiers`
- [ ] L141 `path_from_horizontal_line_rects`
- [ ] L199 `path_from_vertical_line_rects`
- [ ] L282 `gtk_flow_box_child_get_box`
- [ ] L294 `gtk_flow_box_child_set_focus`
- [ ] L314 `gtk_flow_box_child_focus`
- [ ] L383 `gtk_flow_box_child_activate`
- [ ] L393 `gtk_flow_box_child_draw`
- [ ] L402 `gtk_flow_box_child_render`
- [ ] L422 `gtk_flow_box_child_get_request_mode`
- [ ] L434 `gtk_flow_box_child_get_preferred_height`
- [ ] L446 `gtk_flow_box_child_get_preferred_height_for_width`
- [ ] L459 `gtk_flow_box_child_get_preferred_width`
- [ ] L471 `gtk_flow_box_child_get_preferred_width_for_height`
- [ ] L484 `gtk_flow_box_child_measure`
- [ ] L553 `gtk_flow_box_child_size_allocate`
- [ ] L569 `gtk_flow_box_child_allocate`
- [ ] L590 `gtk_flow_box_child_finalize`
- [ ] L598 `gtk_flow_box_child_class_init`
- [ ] L643 `gtk_flow_box_child_init`
- [ ] L669 `gtk_flow_box_child_new`
- [ ] L686 `gtk_flow_box_child_get_index`
- [ ] L712 `gtk_flow_box_child_is_selected`
- [ ] L743 `gtk_flow_box_child_changed`
- [ ] L876 `child_is_visible`
- [ ] L883 `get_visible_children`
- [ ] L903 `gtk_flow_box_update_active`
- [ ] L919 `gtk_flow_box_apply_filter`
- [ ] L933 `gtk_flow_box_apply_filter_all`
- [ ] L950 `gtk_flow_box_apply_sort`
- [ ] L964 `gtk_flow_box_child_set_selected`
- [ ] L984 `gtk_flow_box_unselect_all_internal`
- [ ] L1005 `gtk_flow_box_unselect_child_internal`
- [ ] L1022 `gtk_flow_box_update_cursor`
- [ ] L1032 `gtk_flow_box_select_child_internal`
- [ ] L1050 `gtk_flow_box_select_all_between`
- [ ] L1095 `gtk_flow_box_update_selection`
- [ ] L1154 `gtk_flow_box_select_and_activate`
- [ ] L1168 `gtk_flow_box_get_previous_focusable`
- [ ] L1186 `gtk_flow_box_get_next_focusable`
- [ ] L1206 `gtk_flow_box_get_first_focusable`
- [ ] L1224 `gtk_flow_box_get_last_focusable`
- [ ] L1234 `gtk_flow_box_get_above_focusable`
- [ ] L1260 `gtk_flow_box_get_below_focusable`
- [ ] L1293 `get_max_item_size`
- [ ] L1335 `get_largest_size_for_opposing_orientation`
- [ ] L1382 `get_largest_size_for_line_in_opposing_orientation`
- [ ] L1445 `gather_aligned_item_requests`
- [ ] L1503 `fit_aligned_item_requests`
- [ ] L1563 `get_offset_pixels`
- [ ] L1588 `gtk_flow_box_size_allocate`
- [ ] L1617 `gtk_flow_box_allocate`
- [ ] L1976 `gtk_flow_box_get_request_mode`
- [ ] L1987 `get_largest_aligned_line_length`
- [ ] L2056 `gtk_flow_box_get_preferred_width`
- [ ] L2068 `gtk_flow_box_get_preferred_height`
- [ ] L2080 `gtk_flow_box_get_preferred_height_for_width`
- [ ] L2093 `gtk_flow_box_get_preferred_width_for_height`
- [ ] L2106 `gtk_flow_box_measure`
- [ ] L2612 `gtk_flow_box_draw`
- [ ] L2621 `gtk_flow_box_render`
- [ ] L2741 `remove_autoscroll`
- [ ] L2755 `autoscroll_cb`
- [ ] L2816 `add_autoscroll`
- [ ] L2831 `get_view_rect`
- [ ] L2855 `update_autoscroll_mode`
- [ ] L2898 `gtk_flow_box_enter_notify_event`
- [ ] L2914 `gtk_flow_box_leave_notify_event`
- [ ] L2934 `gtk_flow_box_drag_gesture_update`
- [ ] L2985 `gtk_flow_box_motion_notify_event`
- [ ] L3019 `gtk_flow_box_multipress_gesture_pressed`
- [ ] L3050 `gtk_flow_box_multipress_gesture_released`
- [ ] L3093 `gtk_flow_box_multipress_gesture_stopped`
- [ ] L3104 `gtk_flow_box_drag_gesture_begin`
- [ ] L3124 `gtk_flow_box_stop_rubberband`
- [ ] L3141 `gtk_flow_box_drag_gesture_end`
- [ ] L3173 `gtk_flow_box_key_press_event`
- [ ] L3194 `gtk_flow_box_realize`
- [ ] L3225 `gtk_flow_box_unmap`
- [ ] L3237 `gtk_flow_box_add`
- [ ] L3244 `gtk_flow_box_remove`
- [ ] L3284 `gtk_flow_box_forall`
- [ ] L3302 `gtk_flow_box_child_type`
- [ ] L3310 `gtk_flow_box_focus`
- [ ] L3381 `gtk_flow_box_add_move_binding`
- [ ] L3423 `gtk_flow_box_activate_cursor_child`
- [ ] L3429 `gtk_flow_box_toggle_cursor_child`
- [ ] L3445 `gtk_flow_box_move_cursor`
- [ ] L3646 `gtk_flow_box_selected_children_changed`
- [ ] L3654 `gtk_flow_box_get_property`
- [ ] L3695 `gtk_flow_box_set_property`
- [ ] L3743 `gtk_flow_box_finalize`
- [ ] L3774 `gtk_flow_box_class_init`
- [ ] L4108 `gtk_flow_box_init`
- [ ] L4165 `gtk_flow_box_bound_model_changed`
- [ ] L4222 `gtk_flow_box_new`
- [ ] L4228 `gtk_flow_box_insert_css_node`
- [ ] L4264 `gtk_flow_box_insert`
- [ ] L4321 `gtk_flow_box_get_child_at_index`
- [ ] L4350 `gtk_flow_box_get_child_at_pos`
- [ ] L4394 `gtk_flow_box_set_hadjustment`
- [ ] L4431 `gtk_flow_box_set_vadjustment`
- [ ] L4449 `gtk_flow_box_check_model_compat`
- [ ] L4486 `gtk_flow_box_bind_model`
- [ ] L4537 `gtk_flow_box_get_homogeneous`
- [ ] L4557 `gtk_flow_box_set_homogeneous`
- [ ] L4584 `gtk_flow_box_set_row_spacing`
- [ ] L4609 `gtk_flow_box_get_row_spacing`
- [ ] L4627 `gtk_flow_box_set_column_spacing`
- [ ] L4652 `gtk_flow_box_get_column_spacing`
- [ ] L4670 `gtk_flow_box_set_min_children_per_line`
- [ ] L4695 `gtk_flow_box_get_min_children_per_line`
- [ ] L4717 `gtk_flow_box_set_max_children_per_line`
- [ ] L4743 `gtk_flow_box_get_max_children_per_line`
- [ ] L4761 `gtk_flow_box_set_activate_on_single_click`
- [ ] L4787 `gtk_flow_box_get_activate_on_single_click`
- [ ] L4809 `gtk_flow_box_get_selected_children`
- [ ] L4840 `gtk_flow_box_select_child`
- [ ] L4860 `gtk_flow_box_unselect_child`
- [ ] L4879 `gtk_flow_box_select_all`
- [ ] L4903 `gtk_flow_box_unselect_all`
- [ ] L4944 `gtk_flow_box_selected_foreach`
- [ ] L4974 `gtk_flow_box_set_selection_mode`
- [ ] L5010 `gtk_flow_box_get_selection_mode`
- [ ] L5056 `gtk_flow_box_set_filter_func`
- [ ] L5094 `gtk_flow_box_invalidate_filter`
- [ ] L5141 `gtk_flow_box_set_sort_func`
- [ ] L5165 `gtk_flow_box_sort`
- [ ] L5175 `gtk_flow_box_css_node_foreach`
- [ ] L5207 `gtk_flow_box_invalidate_sort`


#### gtk/gtkfontbutton.c (46 definitions)

- [ ] L150 `clear_font_data`
- [ ] L174 `clear_font_filter_data`
- [ ] L186 `font_description_style_equal`
- [ ] L196 `gtk_font_button_update_font_data`
- [ ] L251 `gtk_font_button_get_preview_text`
- [ ] L262 `gtk_font_button_set_preview_text`
- [ ] L280 `gtk_font_button_get_show_preview_entry`
- [ ] L291 `gtk_font_button_set_show_preview_entry`
- [ ] L308 `gtk_font_button_font_chooser_get_font_family`
- [ ] L317 `gtk_font_button_font_chooser_get_font_face`
- [ ] L326 `gtk_font_button_font_chooser_get_font_size`
- [ ] L335 `gtk_font_button_font_chooser_set_filter_func`
- [ ] L359 `gtk_font_button_take_font_desc`
- [ ] L401 `gtk_font_button_get_font_desc`
- [ ] L407 `gtk_font_button_font_chooser_set_font_map`
- [ ] L425 `gtk_font_button_font_chooser_get_font_map`
- [ ] L433 `gtk_font_button_font_chooser_notify`
- [ ] L444 `gtk_font_button_font_chooser_iface_init`
- [ ] L460 `gtk_font_button_class_init`
- [ ] L610 `gtk_font_button_init`
- [ ] L641 `gtk_font_button_finalize`
- [ ] L662 `gtk_font_button_set_property`
- [ ] L712 `gtk_font_button_get_property`
- [ ] L776 `gtk_font_button_new`
- [ ] L792 `gtk_font_button_new_with_font`
- [ ] L807 `gtk_font_button_set_title`
- [ ] L835 `gtk_font_button_get_title`
- [ ] L853 `gtk_font_button_get_use_font`
- [ ] L870 `gtk_font_button_set_use_font`
- [ ] L899 `gtk_font_button_get_use_size`
- [ ] L916 `gtk_font_button_set_use_size`
- [ ] L943 `gtk_font_button_get_show_style`
- [ ] L960 `gtk_font_button_set_show_style`
- [ ] L988 `gtk_font_button_get_show_size`
- [ ] L1005 `gtk_font_button_set_show_size`
- [ ] L1045 `gtk_font_button_get_font_name`
- [ ] L1053 `font_button_set_font_name`
- [ ] L1075 `gtk_font_button_set_font_name`
- [ ] L1087 `gtk_font_button_clicked`
- [ ] L1162 `response_cb`
- [ ] L1212 `dialog_destroy`
- [ ] L1222 `pango_font_description_to_css`
- [ ] L1343 `gtk_font_button_label_use_font`
- [ ] L1385 `gtk_font_button_update_font_info`
- [ ] L1425 `gtk_font_button_set_level`
- [ ] L1447 `gtk_font_button_set_language`


#### gtk/gtkfontchooser.c (21 definitions)

- [ ] L54 `gtk_font_chooser_default_init`
- [ ] L196 `gtk_font_chooser_get_font_family`
- [ ] L219 `gtk_font_chooser_get_font_face`
- [ ] L238 `gtk_font_chooser_get_font_size`
- [ ] L267 `gtk_font_chooser_get_font`
- [ ] L289 `gtk_font_chooser_set_font`
- [ ] L319 `gtk_font_chooser_get_font_desc`
- [ ] L340 `gtk_font_chooser_set_font_desc`
- [ ] L361 `gtk_font_chooser_get_preview_text`
- [ ] L383 `gtk_font_chooser_set_preview_text`
- [ ] L404 `gtk_font_chooser_get_show_preview_entry`
- [ ] L425 `gtk_font_chooser_set_show_preview_entry`
- [ ] L447 `gtk_font_chooser_set_filter_func`
- [ ] L461 `_gtk_font_chooser_font_activated`
- [ ] L502 `gtk_font_chooser_set_font_map`
- [ ] L524 `gtk_font_chooser_get_font_map`
- [ ] L546 `gtk_font_chooser_set_level`
- [ ] L565 `gtk_font_chooser_get_level`
- [ ] L587 `gtk_font_chooser_get_font_features`
- [ ] L609 `gtk_font_chooser_get_language`
- [ ] L630 `gtk_font_chooser_set_language`


#### gtk/gtkfontchooserdialog.c (13 definitions)

- [ ] L87 `gtk_font_chooser_dialog_set_property`
- [ ] L104 `gtk_font_chooser_dialog_get_property`
- [ ] L121 `font_activated_cb`
- [ ] L131 `gtk_font_chooser_dialog_key_press_event`
- [ ] L146 `update_tweak_button`
- [ ] L161 `setup_tweak_button`
- [ ] L199 `gtk_font_chooser_dialog_map`
- [ ] L209 `gtk_font_chooser_dialog_class_init`
- [ ] L234 `update_button`
- [ ] L248 `gtk_font_chooser_dialog_init`
- [ ] L287 `gtk_font_chooser_dialog_new`
- [ ] L301 `gtk_font_chooser_dialog_buildable_interface_init`
- [ ] L308 `gtk_font_chooser_dialog_buildable_get_internal_child`


#### gtk/gtkframe.c (32 definitions)

- [ ] L216 `gtk_frame_class_init`
- [ ] L290 `gtk_frame_buildable_init`
- [ ] L296 `gtk_frame_buildable_add_child`
- [ ] L310 `gtk_frame_init`
- [ ] L345 `gtk_frame_finalize`
- [ ] L357 `gtk_frame_set_property`
- [ ] L391 `gtk_frame_get_property`
- [ ] L434 `gtk_frame_new`
- [ ] L440 `gtk_frame_remove`
- [ ] L453 `gtk_frame_forall`
- [ ] L480 `gtk_frame_set_label`
- [ ] L513 `gtk_frame_get_label`
- [ ] L536 `gtk_frame_set_label_widget`
- [ ] L586 `gtk_frame_get_label_widget`
- [ ] L608 `gtk_frame_set_label_align`
- [ ] L650 `gtk_frame_get_label_align`
- [ ] L677 `gtk_frame_set_shadow_type`
- [ ] L709 `gtk_frame_get_shadow_type`
- [ ] L717 `gtk_frame_draw`
- [ ] L726 `gtk_frame_render`
- [ ] L782 `gtk_frame_size_allocate`
- [ ] L798 `gtk_frame_allocate`
- [ ] L861 `gtk_frame_allocate_border`
- [ ] L894 `gtk_frame_compute_child_allocation`
- [ ] L904 `gtk_frame_real_compute_child_allocation`
- [ ] L931 `gtk_frame_measure`
- [ ] L982 `gtk_frame_measure_border`
- [ ] L1022 `gtk_frame_get_preferred_width`
- [ ] L1034 `gtk_frame_get_preferred_width_for_height`
- [ ] L1047 `gtk_frame_get_preferred_height`
- [ ] L1060 `gtk_frame_get_preferred_height_for_width`
- [ ] L1073 `gtk_frame_state_flags_changed`


#### gtk/gtkgrid.c (67 definitions)

- [ ] L188 `gtk_grid_get_property`
- [ ] L229 `gtk_grid_set_orientation`
- [ ] L244 `gtk_grid_set_property`
- [ ] L284 `find_grid_child`
- [ ] L303 `gtk_grid_get_child_property`
- [ ] L345 `gtk_grid_set_child_property`
- [ ] L391 `gtk_grid_finalize`
- [ ] L404 `grid_attach`
- [ ] L434 `find_attach_position`
- [ ] L481 `gtk_grid_add`
- [ ] L493 `gtk_grid_remove`
- [ ] L524 `gtk_grid_forall`
- [ ] L545 `gtk_grid_child_type`
- [ ] L553 `gtk_grid_request_count_lines`
- [ ] L586 `gtk_grid_request_init`
- [ ] L623 `compute_allocation_for_child`
- [ ] L650 `compute_request_for_child`
- [ ] L695 `gtk_grid_request_non_spanning`
- [ ] L780 `gtk_grid_request_homogeneous`
- [ ] L819 `gtk_grid_request_spanning`
- [ ] L954 `gtk_grid_request_compute_expand`
- [ ] L1068 `gtk_grid_request_sum`
- [ ] L1127 `gtk_grid_request_run`
- [ ] L1139 `gtk_grid_distribute_non_homogeneous`
- [ ] L1214 `gtk_grid_request_allocate`
- [ ] L1358 `gtk_grid_request_position`
- [ ] L1410 `gtk_grid_get_size`
- [ ] L1444 `gtk_grid_get_size_for_size`
- [ ] L1486 `gtk_grid_get_preferred_width`
- [ ] L1498 `gtk_grid_get_preferred_height`
- [ ] L1510 `gtk_grid_get_preferred_width_for_height`
- [ ] L1523 `gtk_grid_get_preferred_height_for_width`
- [ ] L1536 `gtk_grid_get_preferred_height_and_baseline_for_width`
- [ ] L1551 `gtk_grid_measure`
- [ ] L1573 `allocate_child`
- [ ] L1606 `gtk_grid_request_allocate_children`
- [ ] L1641 `gtk_grid_size_allocate`
- [ ] L1657 `gtk_grid_allocate`
- [ ] L1703 `gtk_grid_render`
- [ ] L1717 `gtk_grid_draw`
- [ ] L1726 `gtk_grid_class_init`
- [ ] L1826 `gtk_grid_init`
- [ ] L1865 `gtk_grid_new`
- [ ] L1886 `gtk_grid_attach`
- [ ] L1923 `gtk_grid_attach_next_to`
- [ ] L2010 `gtk_grid_get_child_at`
- [ ] L2050 `gtk_grid_insert_row`
- [ ] L2109 `gtk_grid_remove_row`
- [ ] L2159 `gtk_grid_insert_column`
- [ ] L2210 `gtk_grid_remove_column`
- [ ] L2263 `gtk_grid_insert_next_to`
- [ ] L2302 `gtk_grid_set_row_homogeneous`
- [ ] L2331 `gtk_grid_get_row_homogeneous`
- [ ] L2349 `gtk_grid_set_column_homogeneous`
- [ ] L2378 `gtk_grid_get_column_homogeneous`
- [ ] L2396 `gtk_grid_set_row_spacing`
- [ ] L2425 `gtk_grid_get_row_spacing`
- [ ] L2443 `gtk_grid_set_column_spacing`
- [ ] L2472 `gtk_grid_get_column_spacing`
- [ ] L2484 `find_row_properties`
- [ ] L2500 `gtk_grid_row_properties_free`
- [ ] L2506 `get_row_properties_or_create`
- [ ] L2527 `get_row_properties_or_default`
- [ ] L2550 `gtk_grid_set_row_baseline_position`
- [ ] L2583 `gtk_grid_get_row_baseline_position`
- [ ] L2608 `gtk_grid_set_baseline_row`
- [ ] L2638 `gtk_grid_get_baseline_row`


#### gtk/gtkiconview.c (180 definitions)

- [ ] L342 `gtk_icon_view_class_init`
- [ ] L973 `gtk_icon_view_buildable_init`
- [ ] L982 `gtk_icon_view_cell_layout_init`
- [ ] L988 `gtk_icon_view_init`
- [ ] L1030 `gtk_icon_view_constructed`
- [ ] L1040 `gtk_icon_view_dispose`
- [ ] L1077 `gtk_icon_view_set_property`
- [ ] L1187 `gtk_icon_view_get_property`
- [ ] L1274 `gtk_icon_view_destroy`
- [ ] L1304 `gtk_icon_view_realize`
- [ ] L1357 `gtk_icon_view_unrealize`
- [ ] L1371 `gtk_icon_view_get_n_items`
- [ ] L1382 `adjust_wrap_width`
- [ ] L1457 `cell_area_get_preferred_size`
- [ ] L1495 `gtk_icon_view_is_empty`
- [ ] L1501 `gtk_icon_view_get_preferred_item_size`
- [ ] L1577 `gtk_icon_view_compute_n_items_for_size`
- [ ] L1660 `gtk_icon_view_get_request_mode`
- [ ] L1666 `gtk_icon_view_get_preferred_width`
- [ ] L1700 `gtk_icon_view_get_preferred_width_for_height`
- [ ] L1727 `gtk_icon_view_get_preferred_height`
- [ ] L1762 `gtk_icon_view_get_preferred_height_for_width`
- [ ] L1789 `gtk_icon_view_allocate_children`
- [ ] L1803 `gtk_icon_view_size_allocate`
- [ ] L1852 `gtk_icon_view_draw`
- [ ] L1969 `rubberband_scroll_timeout`
- [ ] L1983 `gtk_icon_view_motion`
- [ ] L2056 `gtk_icon_view_leave`
- [ ] L2075 `gtk_icon_view_remove`
- [ ] L2103 `gtk_icon_view_forall`
- [ ] L2125 `gtk_icon_view_item_selected_changed`
- [ ] L2144 `gtk_icon_view_add_editable`
- [ ] L2171 `gtk_icon_view_remove_editable`
- [ ] L2209 `gtk_icon_view_set_cursor`
- [ ] L2265 `gtk_icon_view_get_cursor`
- [ ] L2290 `gtk_icon_view_button_press`
- [ ] L2447 `button_event_modifies_selection`
- [ ] L2453 `gtk_icon_view_button_release`
- [ ] L2493 `gtk_icon_view_key_press`
- [ ] L2510 `gtk_icon_view_key_release`
- [ ] L2522 `gtk_icon_view_update_rubberband`
- [ ] L2567 `gtk_icon_view_start_rubberbanding`
- [ ] L2603 `gtk_icon_view_stop_rubberbanding`
- [ ] L2619 `gtk_icon_view_update_rubberband_selection`
- [ ] L2664 `hit_test`
- [ ] L2679 `gtk_icon_view_item_hit_test`
- [ ] L2706 `gtk_icon_view_unselect_all_internal`
- [ ] L2733 `gtk_icon_view_real_select_all`
- [ ] L2739 `gtk_icon_view_real_unselect_all`
- [ ] L2745 `gtk_icon_view_real_select_cursor_item`
- [ ] L2754 `gtk_icon_view_real_activate_cursor_item`
- [ ] L2779 `gtk_icon_view_real_toggle_cursor_item`
- [ ] L2808 `gtk_icon_view_set_hadjustment_values`
- [ ] L2854 `gtk_icon_view_set_vadjustment_values`
- [ ] L2871 `gtk_icon_view_set_hadjustment`
- [ ] L2900 `gtk_icon_view_set_vadjustment`
- [ ] L2929 `gtk_icon_view_adjustment_changed`
- [ ] L2948 `compare_sizes`
- [ ] L2957 `gtk_icon_view_layout`
- [ ] L3078 `gtk_icon_view_invalidate_sizes`
- [ ] L3089 `gtk_icon_view_item_invalidate_size`
- [ ] L3096 `gtk_icon_view_paint_item`
- [ ] L3167 `gtk_icon_view_paint_rubberband`
- [ ] L3200 `gtk_icon_view_queue_draw_path`
- [ ] L3221 `gtk_icon_view_queue_draw_item`
- [ ] L3237 `_gtk_icon_view_set_cursor_item`
- [ ] L3293 `gtk_icon_view_item_new`
- [ ] L3306 `gtk_icon_view_item_free`
- [ ] L3314 `_gtk_icon_view_get_item_at_coords`
- [ ] L3365 `_gtk_icon_view_select_item`
- [ ] L3389 `_gtk_icon_view_unselect_item`
- [ ] L3411 `verify_items`
- [ ] L3429 `gtk_icon_view_row_changed`
- [ ] L3461 `gtk_icon_view_row_inserted`
- [ ] L3504 `gtk_icon_view_row_deleted`
- [ ] L3562 `gtk_icon_view_rows_reordered`
- [ ] L3609 `gtk_icon_view_build_items`
- [ ] L3637 `gtk_icon_view_add_move_binding`
- [ ] L3669 `gtk_icon_view_real_move_cursor`
- [ ] L3735 `find_item`
- [ ] L3760 `find_item_page_up_down`
- [ ] L3809 `gtk_icon_view_select_all_between`
- [ ] L3861 `gtk_icon_view_move_cursor_up_down`
- [ ] L3958 `gtk_icon_view_move_cursor_page_up_down`
- [ ] L4013 `gtk_icon_view_move_cursor_left_right`
- [ ] L4110 `gtk_icon_view_move_cursor_start_end`
- [ ] L4182 `gtk_icon_view_scroll_to_path`
- [ ] L4253 `gtk_icon_view_scroll_to_item`
- [ ] L4296 `gtk_icon_view_ensure_cell_area`
- [ ] L4328 `gtk_icon_view_cell_layout_get_area`
- [ ] L4340 `_gtk_icon_view_set_cell_data`
- [ ] L4371 `gtk_icon_view_new`
- [ ] L4388 `gtk_icon_view_new_with_area`
- [ ] L4404 `gtk_icon_view_new_with_model`
- [ ] L4423 `gtk_icon_view_convert_widget_to_bin_window_coords`
- [ ] L4462 `gtk_icon_view_get_path_at_pos`
- [ ] L4502 `gtk_icon_view_get_item_at_pos`
- [ ] L4546 `gtk_icon_view_get_cell_rect`
- [ ] L4605 `gtk_icon_view_set_tooltip_item`
- [ ] L4630 `gtk_icon_view_set_tooltip_cell`
- [ ] L4676 `gtk_icon_view_get_tooltip_context`
- [ ] L4722 `gtk_icon_view_set_tooltip_query_cb`
- [ ] L4778 `gtk_icon_view_set_tooltip_column`
- [ ] L4820 `gtk_icon_view_get_tooltip_column`
- [ ] L4844 `gtk_icon_view_get_visible_range`
- [ ] L4901 `gtk_icon_view_selected_foreach`
- [ ] L4929 `gtk_icon_view_set_selection_mode`
- [ ] L4957 `gtk_icon_view_get_selection_mode`
- [ ] L4977 `gtk_icon_view_set_model`
- [ ] L5103 `gtk_icon_view_get_model`
- [ ] L5111 `update_text_cell`
- [ ] L5164 `update_pixbuf_cell`
- [ ] L5217 `gtk_icon_view_set_text_column`
- [ ] L5260 `gtk_icon_view_get_text_column`
- [ ] L5280 `gtk_icon_view_set_markup_column`
- [ ] L5323 `gtk_icon_view_get_markup_column`
- [ ] L5341 `gtk_icon_view_set_pixbuf_column`
- [ ] L5385 `gtk_icon_view_get_pixbuf_column`
- [ ] L5402 `gtk_icon_view_select_path`
- [ ] L5429 `gtk_icon_view_unselect_path`
- [ ] L5466 `gtk_icon_view_get_selected_items`
- [ ] L5498 `gtk_icon_view_select_all`
- [ ] L5533 `gtk_icon_view_unselect_all`
- [ ] L5561 `gtk_icon_view_path_is_selected`
- [ ] L5592 `gtk_icon_view_get_item_row`
- [ ] L5623 `gtk_icon_view_get_item_column`
- [ ] L5651 `gtk_icon_view_item_activated`
- [ ] L5671 `gtk_icon_view_set_item_orientation`
- [ ] L5710 `gtk_icon_view_get_item_orientation`
- [ ] L5731 `gtk_icon_view_set_columns`
- [ ] L5760 `gtk_icon_view_get_columns`
- [ ] L5779 `gtk_icon_view_set_item_width`
- [ ] L5810 `gtk_icon_view_get_item_width`
- [ ] L5830 `gtk_icon_view_set_spacing`
- [ ] L5859 `gtk_icon_view_get_spacing`
- [ ] L5877 `gtk_icon_view_set_row_spacing`
- [ ] L5906 `gtk_icon_view_get_row_spacing`
- [ ] L5924 `gtk_icon_view_set_column_spacing`
- [ ] L5953 `gtk_icon_view_get_column_spacing`
- [ ] L5972 `gtk_icon_view_set_margin`
- [ ] L6001 `gtk_icon_view_get_margin`
- [ ] L6019 `gtk_icon_view_set_item_padding`
- [ ] L6048 `gtk_icon_view_get_item_padding`
- [ ] L6060 `set_status_pending`
- [ ] L6069 `get_status_pending`
- [ ] L6076 `unset_reorderable`
- [ ] L6086 `set_source_row`
- [ ] L6102 `get_source_row`
- [ ] L6122 `dest_row_free`
- [ ] L6131 `set_dest_row`
- [ ] L6158 `get_dest_row`
- [ ] L6185 `check_model_dnd`
- [ ] L6209 `remove_scroll_timeout`
- [ ] L6220 `gtk_icon_view_autoscroll`
- [ ] L6251 `drag_scroll_timeout`
- [ ] L6259 `set_destination`
- [ ] L6377 `get_logical_destination`
- [ ] L6411 `gtk_icon_view_maybe_begin_drag`
- [ ] L6480 `gtk_icon_view_drag_begin`
- [ ] L6520 `gtk_icon_view_drag_end`
- [ ] L6527 `gtk_icon_view_drag_data_get`
- [ ] L6573 `gtk_icon_view_drag_data_delete`
- [ ] L6604 `gtk_icon_view_drag_leave`
- [ ] L6621 `gtk_icon_view_drag_motion`
- [ ] L6683 `gtk_icon_view_drag_drop`
- [ ] L6738 `gtk_icon_view_drag_data_received`
- [ ] L6840 `gtk_icon_view_enable_model_drag_source`
- [ ] L6873 `gtk_icon_view_enable_model_drag_dest`
- [ ] L6899 `gtk_icon_view_unset_model_drag_source`
- [ ] L6922 `gtk_icon_view_unset_model_drag_dest`
- [ ] L6947 `gtk_icon_view_set_drag_dest_item`
- [ ] L7007 `gtk_icon_view_get_drag_dest_item`
- [ ] L7041 `gtk_icon_view_get_dest_item_at_pos`
- [ ] L7103 `gtk_icon_view_create_drag_icon`
- [ ] L7168 `gtk_icon_view_get_reorderable`
- [ ] L7201 `gtk_icon_view_set_reorderable`
- [ ] L7245 `gtk_icon_view_set_activate_on_single_click`
- [ ] L7270 `gtk_icon_view_get_activate_on_single_click`
- [ ] L7278 `gtk_icon_view_buildable_custom_tag_start`
- [ ] L7294 `gtk_icon_view_buildable_custom_tag_end`


#### gtk/gtkicontheme.c (131 definitions)

- [ ] L373 `icon_info_key_hash`
- [ ] L389 `icon_info_key_equal`
- [ ] L432 `gtk_icon_theme_new`
- [ ] L451 `gtk_icon_theme_get_default`
- [ ] L477 `gtk_icon_theme_get_for_screen`
- [ ] L501 `gtk_icon_theme_class_init`
- [ ] L530 `display_closed`
- [ ] L553 `update_current_theme`
- [ ] L589 `theme_changed`
- [ ] L597 `unset_screen`
- [ ] L632 `gtk_icon_theme_set_screen`
- [ ] L666 `pixbuf_supports_svg`
- [ ] L699 `icon_info_uncached`
- [ ] L717 `gtk_icon_theme_init`
- [ ] L758 `free_dir_mtime`
- [ ] L768 `theme_changed_idle`
- [ ] L787 `queue_theme_changed`
- [ ] L801 `do_theme_change`
- [ ] L819 `blow_themes`
- [ ] L836 `gtk_icon_theme_finalize`
- [ ] L891 `gtk_icon_theme_set_search_path`
- [ ] L928 `gtk_icon_theme_get_search_path`
- [ ] L962 `gtk_icon_theme_append_search_path`
- [ ] L991 `gtk_icon_theme_prepend_search_path`
- [ ] L1033 `gtk_icon_theme_add_resource_path`
- [ ] L1061 `gtk_icon_theme_set_custom_theme`
- [ ] L1127 `insert_theme`
- [ ] L1268 `free_unthemed_icon`
- [ ] L1276 `strip_suffix`
- [ ] L1292 `add_unthemed_icon`
- [ ] L1358 `load_themes`
- [ ] L1458 `ensure_valid_themes`
- [ ] L1501 `ensure_lru_cache_space`
- [ ] L1524 `add_to_lru_cache`
- [ ] L1544 `ensure_in_lru_cache`
- [ ] L1562 `remove_from_lru_cache`
- [ ] L1580 `symbolic_pixbuf_cache_new`
- [ ] L1604 `rgba_matches`
- [ ] L1623 `symbolic_pixbuf_cache_matches`
- [ ] L1644 `symbolic_pixbuf_cache_free`
- [ ] L1659 `icon_name_is_symbolic`
- [ ] L1667 `icon_uri_is_symbolic`
- [ ] L1676 `real_choose_icon`
- [ ] L1909 `icon_name_list_add_icon`
- [ ] L1919 `choose_icon`
- [ ] L2051 `gtk_icon_theme_lookup_icon`
- [ ] L2088 `gtk_icon_theme_lookup_icon_for_scale`
- [ ] L2192 `gtk_icon_theme_choose_icon`
- [ ] L2232 `gtk_icon_theme_choose_icon_for_scale`
- [ ] L2251 `gtk_icon_theme_error_quark`
- [ ] L2287 `gtk_icon_theme_load_icon`
- [ ] L2336 `gtk_icon_theme_load_icon_for_scale`
- [ ] L2400 `gtk_icon_theme_load_surface`
- [ ] L2447 `gtk_icon_theme_has_icon`
- [ ] L2484 `add_size`
- [ ] L2513 `gtk_icon_theme_get_icon_sizes`
- [ ] L2573 `add_key_to_hash`
- [ ] L2583 `add_key_to_list`
- [ ] L2616 `gtk_icon_theme_list_icons`
- [ ] L2679 `gtk_icon_theme_list_contexts`
- [ ] L2723 `gtk_icon_theme_get_example_icon_name`
- [ ] L2750 `rescan_themes`
- [ ] L2800 `gtk_icon_theme_rescan_if_needed`
- [ ] L2814 `theme_destroy`
- [ ] L2827 `theme_dir_destroy`
- [ ] L2840 `theme_dir_size_difference`
- [ ] L2880 `string_from_suffix`
- [ ] L2899 `suffix_from_name`
- [ ] L2919 `best_suffix`
- [ ] L2935 `theme_dir_get_icon_suffix`
- [ ] L2975 `compare_dir_matches`
- [ ] L3039 `theme_lookup_icon`
- [ ] L3148 `theme_list_icons`
- [ ] L3172 `theme_has_icon`
- [ ] L3197 `theme_list_contexts`
- [ ] L3220 `scan_directory`
- [ ] L3258 `scan_resources`
- [ ] L3294 `theme_subdir_load`
- [ ] L3456 `gtk_icon_info_init`
- [ ] L3462 `icon_info_new`
- [ ] L3485 `icon_info_dup`
- [ ] L3528 `icon_info_new_builtin`
- [ ] L3550 `gtk_icon_info_copy`
- [ ] L3567 `gtk_icon_info_free`
- [ ] L3574 `gtk_icon_info_finalize`
- [ ] L3599 `gtk_icon_info_class_init`
- [ ] L3628 `gtk_icon_info_get_base_size`
- [ ] L3650 `gtk_icon_info_get_base_scale`
- [ ] L3674 `gtk_icon_info_get_filename`
- [ ] L3700 `gtk_icon_info_get_builtin_pixbuf`
- [ ] L3723 `gtk_icon_info_is_symbolic`
- [ ] L3741 `apply_emblems_to_pixbuf`
- [ ] L3816 `apply_emblems`
- [ ] L3837 `icon_info_get_pixbuf_ready`
- [ ] L3854 `icon_info_ensure_scale_and_pixbuf`
- [ ] L4042 `proxy_pixbuf_destroy`
- [ ] L4083 `gtk_icon_info_load_icon`
- [ ] L4156 `gtk_icon_info_load_surface`
- [ ] L4178 `load_icon_thread`
- [ ] L4206 `gtk_icon_info_load_icon_async`
- [ ] L4253 `gtk_icon_info_load_icon_finish`
- [ ] L4289 `proxy_symbolic_pixbuf_destroy`
- [ ] L4318 `symbolic_cache_get_proxy`
- [ ] L4339 `rgba_to_string_noalpha`
- [ ] L4350 `rgba_to_pixel`
- [ ] L4360 `gtk_icon_theme_color_symbolic_pixbuf`
- [ ] L4444 `gtk_icon_info_load_symbolic_png`
- [ ] L4482 `gtk_icon_info_load_symbolic_svg`
- [ ] L4649 `gtk_icon_info_load_symbolic_internal`
- [ ] L4746 `gtk_icon_info_load_symbolic`
- [ ] L4775 `gtk_icon_theme_lookup_symbolic_colors`
- [ ] L4833 `gtk_icon_info_load_symbolic_for_context`
- [ ] L4880 `async_symbolic_data_free`
- [ ] L4888 `async_load_no_symbolic_cb`
- [ ] L4906 `load_symbolic_icon_thread`
- [ ] L4954 `gtk_icon_info_load_symbolic_async`
- [ ] L5044 `gtk_icon_info_load_symbolic_finish`
- [ ] L5107 `gtk_icon_info_load_symbolic_for_context_async`
- [ ] L5151 `gtk_icon_info_load_symbolic_for_context_finish`
- [ ] L5160 `color_to_rgba`
- [ ] L5196 `gtk_icon_info_load_symbolic_for_style`
- [ ] L5270 `gtk_icon_info_set_raw_coordinates`
- [ ] L5291 `gtk_icon_info_get_embedded_rect`
- [ ] L5314 `gtk_icon_info_get_attach_points`
- [ ] L5334 `gtk_icon_info_get_display_name`
- [ ] L5371 `gtk_icon_theme_add_builtin_icon`
- [ ] L5408 `find_builtin_icon`
- [ ] L5499 `gtk_icon_theme_lookup_by_gicon`
- [ ] L5528 `gtk_icon_theme_lookup_by_gicon_for_scale`
- [ ] L5651 `gtk_icon_info_new_for_pixbuf`
- [ ] L5667 `gtk_icon_info_new_for_file`


#### gtk/gtkimage.c (54 definitions)

- [ ] L233 `gtk_image_class_init`
- [ ] L410 `gtk_image_init`
- [ ] L434 `gtk_image_finalize`
- [ ] L448 `gtk_image_set_property`
- [ ] L516 `gtk_image_get_property`
- [ ] L598 `gtk_image_new_from_file`
- [ ] L635 `gtk_image_new_from_resource`
- [ ] L662 `gtk_image_new_from_pixbuf`
- [ ] L687 `gtk_image_new_from_surface`
- [ ] L715 `gtk_image_new_from_stock`
- [ ] L751 `gtk_image_new_from_icon_set`
- [ ] L784 `gtk_image_new_from_animation`
- [ ] L812 `gtk_image_new_from_icon_name`
- [ ] L839 `gtk_image_new_from_gicon`
- [ ] L857 `on_loader_size_prepared`
- [ ] L880 `load_scalable_with_loader`
- [ ] L949 `gtk_image_set_from_file`
- [ ] L1007 `resource_is_pixdata`
- [ ] L1040 `gtk_image_set_from_resource`
- [ ] L1100 `gtk_image_set_from_pixbuf`
- [ ] L1134 `gtk_image_set_from_stock`
- [ ] L1173 `gtk_image_set_from_icon_set`
- [ ] L1215 `gtk_image_set_from_animation`
- [ ] L1255 `gtk_image_set_from_icon_name`
- [ ] L1289 `gtk_image_set_from_gicon`
- [ ] L1328 `gtk_image_set_from_surface`
- [ ] L1366 `gtk_image_get_storage_type`
- [ ] L1387 `gtk_image_get_pixbuf`
- [ ] L1411 `gtk_image_get_stock`
- [ ] L1443 `gtk_image_get_icon_set`
- [ ] L1474 `gtk_image_get_animation`
- [ ] L1502 `gtk_image_get_icon_name`
- [ ] L1536 `gtk_image_get_gicon`
- [ ] L1561 `gtk_image_new`
- [ ] L1567 `gtk_image_reset_anim_iter`
- [ ] L1585 `gtk_image_size_allocate`
- [ ] L1610 `gtk_image_unmap`
- [ ] L1618 `gtk_image_unrealize`
- [ ] L1626 `animation_timeout`
- [ ] L1652 `get_animation_frame`
- [ ] L1678 `gtk_image_get_baseline_align`
- [ ] L1700 `gtk_image_get_content_size`
- [ ] L1742 `gtk_image_draw`
- [ ] L1752 `gtk_image_render_contents`
- [ ] L1806 `gtk_image_notify_for_storage_type`
- [ ] L1836 `gtk_image_set_from_definition`
- [ ] L1863 `gtk_image_reset`
- [ ] L1908 `gtk_image_clear`
- [ ] L1917 `gtk_image_get_preferred_width`
- [ ] L1929 `gtk_image_get_preferred_height`
- [ ] L1941 `gtk_image_get_preferred_height_and_baseline_for_width`
- [ ] L1956 `gtk_image_style_updated`
- [ ] L1982 `gtk_image_set_pixel_size`
- [ ] L2006 `gtk_image_get_pixel_size`


#### gtk/gtkinfobar.c (43 definitions)

- [ ] L207 `gtk_info_bar_set_property`
- [ ] L232 `gtk_info_bar_get_property`
- [ ] L257 `response_data_free`
- [ ] L263 `get_response_data`
- [ ] L283 `find_button`
- [ ] L308 `update_state`
- [ ] L323 `gtk_info_bar_enter_notify`
- [ ] L333 `gtk_info_bar_leave_notify`
- [ ] L343 `gtk_info_bar_realize`
- [ ] L375 `gtk_info_bar_size_allocate`
- [ ] L398 `gtk_info_bar_close`
- [ ] L409 `gtk_info_bar_finalize`
- [ ] L419 `gtk_info_bar_class_init`
- [ ] L605 `close_button_clicked_cb`
- [ ] L613 `click_pressed_cb`
- [ ] L626 `gtk_info_bar_init`
- [ ] L653 `gtk_info_bar_buildable_interface_init`
- [ ] L661 `get_response_for_widget`
- [ ] L674 `action_widget_activated`
- [ ] L697 `gtk_info_bar_add_action_widget`
- [ ] L745 `gtk_info_bar_get_action_area`
- [ ] L763 `gtk_info_bar_get_content_area`
- [ ] L788 `gtk_info_bar_add_button`
- [ ] L821 `add_buttons_valist`
- [ ] L863 `gtk_info_bar_add_buttons`
- [ ] L884 `gtk_info_bar_new`
- [ ] L906 `gtk_info_bar_new_with_buttons`
- [ ] L922 `update_default_response`
- [ ] L950 `gtk_info_bar_set_response_sensitive`
- [ ] L993 `gtk_info_bar_set_default_response`
- [ ] L1030 `gtk_info_bar_response`
- [ ] L1059 `action_widget_info_free`
- [ ] L1068 `parser_start_element`
- [ ] L1123 `parser_text_element`
- [ ] L1136 `parser_end_element`
- [ ] L1166 `gtk_info_bar_buildable_custom_tag_start`
- [ ] L1196 `gtk_info_bar_buildable_custom_finished`
- [ ] L1267 `gtk_info_bar_set_message_type`
- [ ] L1352 `gtk_info_bar_get_message_type`
- [ ] L1371 `gtk_info_bar_set_show_close_button`
- [ ] L1395 `gtk_info_bar_get_show_close_button`
- [ ] L1416 `gtk_info_bar_set_revealed`
- [ ] L1440 `gtk_info_bar_get_revealed`


#### gtk/gtklabel.c (178 definitions)

- [ ] L603 `add_move_binding`
- [ ] L626 `gtk_label_class_init`
- [ ] L1209 `gtk_label_set_property`
- [ ] L1282 `gtk_label_get_property`
- [ ] L1362 `gtk_label_init`
- [ ] L1410 `gtk_label_buildable_interface_init`
- [ ] L1425 `attribute_from_text`
- [ ] L1598 `pango_start_element`
- [ ] L1693 `gtk_label_buildable_custom_tag_start`
- [ ] L1719 `gtk_label_buildable_custom_finished`
- [ ] L1757 `gtk_label_new`
- [ ] L1792 `gtk_label_new_with_mnemonic`
- [ ] L1805 `gtk_label_mnemonic_activate`
- [ ] L1841 `gtk_label_setup_mnemonic`
- [ ] L1904 `gtk_label_hierarchy_changed`
- [ ] L1914 `label_shortcut_setting_apply`
- [ ] L1922 `label_shortcut_setting_traverse_container`
- [ ] L1933 `label_shortcut_setting_changed`
- [ ] L1952 `mnemonics_visible_apply`
- [ ] L1969 `label_mnemonics_visible_traverse_container`
- [ ] L1978 `_gtk_label_mnemonics_visible_apply_recursively`
- [ ] L1990 `label_mnemonics_visible_changed`
- [ ] L2004 `gtk_label_screen_changed`
- [ ] L2039 `label_mnemonic_widget_weak_notify`
- [ ] L2070 `gtk_label_set_mnemonic_widget`
- [ ] L2112 `gtk_label_get_mnemonic_widget`
- [ ] L2130 `gtk_label_get_mnemonic_keyval`
- [ ] L2138 `gtk_label_set_text_internal`
- [ ] L2159 `gtk_label_set_label_internal`
- [ ] L2172 `gtk_label_set_use_markup_internal`
- [ ] L2191 `gtk_label_set_use_underline_internal`
- [ ] L2213 `gtk_label_recalculate`
- [ ] L2266 `gtk_label_set_text`
- [ ] L2298 `gtk_label_set_attributes`
- [ ] L2333 `gtk_label_get_attributes`
- [ ] L2351 `gtk_label_set_label`
- [ ] L2376 `gtk_label_get_label`
- [ ] L2392 `start_element_handler`
- [ ] L2511 `end_element_handler`
- [ ] L2532 `text_handler`
- [ ] L2557 `xml_isspace`
- [ ] L2563 `link_free`
- [ ] L2573 `parse_uri_markup`
- [ ] L2636 `gtk_label_ensure_has_tooltip`
- [ ] L2656 `gtk_label_set_markup_internal`
- [ ] L2801 `gtk_label_set_markup`
- [ ] L2833 `gtk_label_set_markup_with_mnemonic`
- [ ] L2861 `gtk_label_get_text`
- [ ] L2869 `gtk_label_pattern_to_attrs`
- [ ] L2910 `gtk_label_set_pattern_internal`
- [ ] L2956 `gtk_label_set_pattern`
- [ ] L2993 `gtk_label_set_justify`
- [ ] L3024 `gtk_label_get_justify`
- [ ] L3042 `gtk_label_set_ellipsize`
- [ ] L3075 `gtk_label_get_ellipsize`
- [ ] L3092 `gtk_label_set_width_chars`
- [ ] L3121 `gtk_label_get_width_chars`
- [ ] L3138 `gtk_label_set_max_width_chars`
- [ ] L3168 `gtk_label_get_max_width_chars`
- [ ] L3191 `gtk_label_set_line_wrap`
- [ ] L3222 `gtk_label_get_line_wrap`
- [ ] L3241 `gtk_label_set_line_wrap_mode`
- [ ] L3270 `gtk_label_get_line_wrap_mode`
- [ ] L3278 `gtk_label_destroy`
- [ ] L3288 `gtk_label_finalize`
- [ ] L3315 `gtk_label_clear_layout`
- [ ] L3334 `gtk_label_get_measuring_layout`
- [ ] L3392 `gtk_label_update_layout_width`
- [ ] L3484 `gtk_label_update_layout_attributes`
- [ ] L3546 `gtk_label_ensure_layout`
- [ ] L3618 `gtk_label_get_request_mode`
- [ ] L3635 `get_size_for_allocation`
- [ ] L3663 `get_char_pixels`
- [ ] L3682 `gtk_label_get_preferred_layout_size`
- [ ] L3752 `gtk_label_get_preferred_size`
- [ ] L3879 `gtk_label_measure`
- [ ] L3932 `gtk_label_get_preferred_width`
- [ ] L3944 `gtk_label_get_preferred_height`
- [ ] L3956 `gtk_label_get_preferred_width_for_height`
- [ ] L3969 `gtk_label_get_preferred_height_for_width`
- [ ] L3982 `gtk_label_get_preferred_height_and_baseline_for_width`
- [ ] L3997 `get_layout_location`
- [ ] L4081 `gtk_label_get_ink_rect`
- [ ] L4103 `gtk_label_size_allocate`
- [ ] L4133 `gtk_label_update_cursor`
- [ ] L4170 `update_link_state`
- [ ] L4200 `gtk_label_state_flags_changed`
- [ ] L4220 `gtk_label_style_updated`
- [ ] L4244 `get_cursor_direction`
- [ ] L4272 `gtk_label_get_focus_link`
- [ ] L4296 `gtk_label_draw`
- [ ] L4309 `gtk_label_render`
- [ ] L4442 `separate_uline_pattern`
- [ ] L4518 `gtk_label_set_uline_text_internal`
- [ ] L4554 `gtk_label_set_text_with_mnemonic`
- [ ] L4572 `gtk_label_realize`
- [ ] L4584 `gtk_label_unrealize`
- [ ] L4596 `gtk_label_map`
- [ ] L4608 `gtk_label_unmap`
- [ ] L4628 `window_to_layout_coords`
- [ ] L4647 `layout_to_window_coords`
- [ ] L4666 `get_layout_index`
- [ ] L4704 `range_is_in_ellipsis_full`
- [ ] L4759 `range_is_in_ellipsis`
- [ ] L4767 `gtk_label_select_word`
- [ ] L4787 `gtk_label_grab_focus`
- [ ] L4830 `gtk_label_focus`
- [ ] L4967 `gtk_label_multipress_gesture_pressed`
- [ ] L5051 `gtk_label_multipress_gesture_released`
- [ ] L5089 `connect_mnemonics_visible_notify`
- [ ] L5120 `drag_begin_cb`
- [ ] L5167 `gtk_label_drag_gesture_begin`
- [ ] L5237 `gtk_label_drag_gesture_update`
- [ ] L5332 `gtk_label_update_active_link`
- [ ] L5393 `gtk_label_motion`
- [ ] L5405 `gtk_label_leave_notify`
- [ ] L5425 `gtk_label_create_window`
- [ ] L5473 `gtk_label_destroy_window`
- [ ] L5488 `gtk_label_ensure_select_info`
- [ ] L5522 `gtk_label_clear_select_info`
- [ ] L5552 `gtk_label_set_selectable`
- [ ] L5603 `gtk_label_get_selectable`
- [ ] L5628 `gtk_label_set_angle`
- [ ] L5667 `gtk_label_get_angle`
- [ ] L5675 `gtk_label_set_selection_text`
- [ ] L5708 `gtk_label_drag_data_get`
- [ ] L5718 `get_text_callback`
- [ ] L5727 `clear_text_callback`
- [ ] L5745 `gtk_label_select_region_index`
- [ ] L5896 `gtk_label_select_region`
- [ ] L5932 `gtk_label_get_selection_bounds`
- [ ] L6006 `gtk_label_get_layout`
- [ ] L6036 `gtk_label_get_layout_offsets`
- [ ] L6057 `gtk_label_set_use_markup`
- [ ] L6081 `gtk_label_get_use_markup`
- [ ] L6097 `gtk_label_set_use_underline`
- [ ] L6121 `gtk_label_get_use_underline`
- [ ] L6138 `gtk_label_set_single_line_mode`
- [ ] L6171 `gtk_label_get_single_line_mode`
- [ ] L6184 `get_better_cursor`
- [ ] L6227 `gtk_label_move_logically`
- [ ] L6271 `gtk_label_move_visually`
- [ ] L6326 `gtk_label_move_forward_word`
- [ ] L6357 `gtk_label_move_backward_word`
- [ ] L6386 `gtk_label_move_cursor`
- [ ] L6515 `gtk_label_copy_clipboard`
- [ ] L6554 `gtk_label_select_all`
- [ ] L6564 `activate_cb`
- [ ] L6572 `append_action_signal`
- [ ] L6591 `popup_menu_detach`
- [ ] L6602 `open_link_activate_cb`
- [ ] L6612 `copy_link_activate_cb`
- [ ] L6624 `gtk_label_popup_menu`
- [ ] L6632 `gtk_label_do_popup`
- [ ] L6725 `gtk_label_clear_links`
- [ ] L6740 `gtk_label_activate_link`
- [ ] L6758 `emit_activate_link`
- [ ] L6783 `gtk_label_activate_current_link`
- [ ] L6819 `gtk_label_get_current_link`
- [ ] L6853 `gtk_label_get_current_uri`
- [ ] L6878 `gtk_label_set_track_visited_links`
- [ ] L6912 `gtk_label_get_track_visited_links`
- [ ] L6920 `gtk_label_query_tooltip`
- [ ] L6970 `_gtk_label_get_cursor_position`
- [ ] L6982 `_gtk_label_get_selection_bound`
- [ ] L7006 `gtk_label_set_lines`
- [ ] L7036 `gtk_label_get_lines`
- [ ] L7044 `_gtk_label_get_n_links`
- [ ] L7055 `_gtk_label_get_link_uri`
- [ ] L7071 `_gtk_label_get_link_extent`
- [ ] L7098 `_gtk_label_get_link_at`
- [ ] L7118 `_gtk_label_activate_link`
- [ ] L7133 `_gtk_label_get_link_visited`
- [ ] L7148 `_gtk_label_get_link_focused`
- [ ] L7187 `gtk_label_set_xalign`
- [ ] L7214 `gtk_label_get_xalign`
- [ ] L7231 `gtk_label_set_yalign`
- [ ] L7258 `gtk_label_get_yalign`


#### gtk/gtklistbox.c (139 definitions)

- [ ] L346 `gtk_list_box_new`
- [ ] L352 `gtk_list_box_get_property`
- [ ] L374 `gtk_list_box_set_property`
- [ ] L396 `gtk_list_box_finalize`
- [ ] L429 `gtk_list_box_dispose`
- [ ] L443 `gtk_list_box_class_init`
- [ ] L670 `gtk_list_box_init`
- [ ] L721 `gtk_list_box_get_selected_row`
- [ ] L742 `gtk_list_box_get_row_at_index`
- [ ] L757 `row_y_cmp_func`
- [ ] L786 `gtk_list_box_get_row_at_y`
- [ ] L814 `gtk_list_box_select_row`
- [ ] L844 `gtk_list_box_unselect_row`
- [ ] L862 `gtk_list_box_select_all`
- [ ] L885 `gtk_list_box_unselect_all`
- [ ] L904 `gtk_list_box_selected_rows_changed`
- [ ] L934 `gtk_list_box_selected_foreach`
- [ ] L966 `gtk_list_box_get_selected_rows`
- [ ] L997 `gtk_list_box_set_placeholder`
- [ ] L1038 `gtk_list_box_set_adjustment`
- [ ] L1065 `gtk_list_box_get_adjustment`
- [ ] L1073 `adjustment_changed`
- [ ] L1084 `gtk_list_box_parent_set`
- [ ] L1116 `gtk_list_box_set_selection_mode`
- [ ] L1155 `gtk_list_box_get_selection_mode`
- [ ] L1183 `gtk_list_box_set_filter_func`
- [ ] L1233 `gtk_list_box_set_header_func`
- [ ] L1264 `gtk_list_box_invalidate_filter`
- [ ] L1274 `do_sort`
- [ ] L1284 `gtk_list_box_css_node_foreach`
- [ ] L1315 `gtk_list_box_invalidate_sort`
- [ ] L1333 `gtk_list_box_do_reseparate`
- [ ] L1357 `gtk_list_box_invalidate_headers`
- [ ] L1387 `gtk_list_box_set_sort_func`
- [ ] L1409 `gtk_list_box_got_row_changed`
- [ ] L1448 `gtk_list_box_set_activate_on_single_click`
- [ ] L1474 `gtk_list_box_get_activate_on_single_click`
- [ ] L1483 `gtk_list_box_add_move_binding`
- [ ] L1525 `ensure_row_visible`
- [ ] L1553 `gtk_list_box_update_cursor`
- [ ] L1566 `gtk_list_box_row_get_box`
- [ ] L1578 `row_is_visible`
- [ ] L1584 `gtk_list_box_row_set_selected`
- [ ] L1607 `gtk_list_box_unselect_all_internal`
- [ ] L1630 `gtk_list_box_unselect_row_internal`
- [ ] L1648 `gtk_list_box_select_row_internal`
- [ ] L1671 `gtk_list_box_select_all_between`
- [ ] L1718 `gtk_list_box_update_selection_full`
- [ ] L1795 `gtk_list_box_activate`
- [ ] L1812 `gtk_list_box_select_and_activate_full`
- [ ] L1825 `gtk_list_box_update_prelight`
- [ ] L1851 `gtk_list_box_update_active`
- [ ] L1873 `gtk_list_box_enter_notify_event`
- [ ] L1892 `gtk_list_box_leave_notify_event`
- [ ] L1916 `gtk_list_box_motion_notify_event`
- [ ] L1947 `gtk_list_box_multipress_gesture_pressed`
- [ ] L1973 `get_current_selection_modifiers`
- [ ] L1995 `gtk_list_box_multipress_gesture_released`
- [ ] L2048 `gtk_list_box_show`
- [ ] L2056 `gtk_list_box_focus`
- [ ] L2175 `gtk_list_box_draw`
- [ ] L2184 `gtk_list_box_render`
- [ ] L2200 `gtk_list_box_realize`
- [ ] L2226 `list_box_add_visible_rows`
- [ ] L2245 `update_row_is_visible`
- [ ] L2264 `gtk_list_box_apply_filter`
- [ ] L2280 `gtk_list_box_apply_filter_all`
- [ ] L2295 `gtk_list_box_get_first_focusable`
- [ ] L2313 `gtk_list_box_get_last_focusable`
- [ ] L2331 `gtk_list_box_get_previous_visible`
- [ ] L2352 `gtk_list_box_get_next_visible`
- [ ] L2376 `gtk_list_box_get_last_visible`
- [ ] L2397 `gtk_list_box_update_header`
- [ ] L2467 `gtk_list_box_row_visibility_changed`
- [ ] L2481 `gtk_list_box_add`
- [ ] L2488 `gtk_list_box_remove`
- [ ] L2573 `gtk_list_box_forall`
- [ ] L2597 `gtk_list_box_compute_expand`
- [ ] L2610 `gtk_list_box_child_type`
- [ ] L2620 `gtk_list_box_get_request_mode`
- [ ] L2626 `gtk_list_box_get_preferred_height`
- [ ] L2638 `gtk_list_box_get_preferred_height_for_width`
- [ ] L2651 `gtk_list_box_get_preferred_width`
- [ ] L2663 `gtk_list_box_get_preferred_width_for_height`
- [ ] L2676 `gtk_list_box_measure`
- [ ] L2769 `gtk_list_box_size_allocate`
- [ ] L2799 `gtk_list_box_allocate`
- [ ] L2881 `gtk_list_box_prepend`
- [ ] L2888 `gtk_list_box_insert_css_node`
- [ ] L2923 `gtk_list_box_insert`
- [ ] L2986 `gtk_list_box_drag_unhighlight_row`
- [ ] L3014 `gtk_list_box_drag_highlight_row`
- [ ] L3031 `gtk_list_box_drag_leave`
- [ ] L3039 `gtk_list_box_activate_cursor_row`
- [ ] L3045 `gtk_list_box_toggle_cursor_row`
- [ ] L3061 `gtk_list_box_move_cursor`
- [ ] L3203 `gtk_list_box_row_new`
- [ ] L3209 `gtk_list_box_row_set_focus`
- [ ] L3227 `gtk_list_box_row_focus`
- [ ] L3280 `gtk_list_box_row_activate`
- [ ] L3290 `gtk_list_box_row_show`
- [ ] L3303 `gtk_list_box_row_hide`
- [ ] L3316 `gtk_list_box_row_draw`
- [ ] L3325 `gtk_list_box_row_render`
- [ ] L3343 `gtk_list_box_row_measure`
- [ ] L3380 `gtk_list_box_row_get_preferred_height`
- [ ] L3392 `gtk_list_box_row_get_preferred_height_for_width`
- [ ] L3405 `gtk_list_box_row_get_preferred_width`
- [ ] L3417 `gtk_list_box_row_get_preferred_width_for_height`
- [ ] L3430 `gtk_list_box_row_size_allocate`
- [ ] L3446 `gtk_list_box_row_allocate`
- [ ] L3488 `gtk_list_box_row_changed`
- [ ] L3512 `gtk_list_box_row_get_header`
- [ ] L3531 `gtk_list_box_row_set_header`
- [ ] L3561 `gtk_list_box_row_get_index`
- [ ] L3587 `gtk_list_box_row_is_selected`
- [ ] L3595 `gtk_list_box_update_row_style`
- [ ] L3615 `gtk_list_box_update_row_styles`
- [ ] L3639 `gtk_list_box_row_set_activatable`
- [ ] L3667 `gtk_list_box_row_get_activatable`
- [ ] L3684 `gtk_list_box_row_set_selectable`
- [ ] L3715 `gtk_list_box_row_get_selectable`
- [ ] L3723 `gtk_list_box_row_set_action_name`
- [ ] L3736 `gtk_list_box_row_set_action_target_value`
- [ ] L3749 `gtk_list_box_row_get_property`
- [ ] L3777 `gtk_list_box_row_set_property`
- [ ] L3805 `gtk_list_box_row_get_action_name`
- [ ] L3813 `gtk_list_box_row_get_action_target_value`
- [ ] L3821 `gtk_list_box_row_actionable_iface_init`
- [ ] L3830 `gtk_list_box_row_finalize`
- [ ] L3839 `gtk_list_box_row_dispose`
- [ ] L3850 `gtk_list_box_row_grab_focus`
- [ ] L3864 `gtk_list_box_row_class_init`
- [ ] L3948 `gtk_list_box_row_init`
- [ ] L3966 `gtk_list_box_buildable_add_child`
- [ ] L3980 `gtk_list_box_buildable_interface_init`
- [ ] L3986 `gtk_list_box_bound_model_changed`
- [ ] L4031 `gtk_list_box_check_model_compat`
- [ ] L4069 `gtk_list_box_bind_model`


#### gtk/gtkliststore.c (72 definitions)

- [ ] L315 `gtk_list_store_class_init`
- [ ] L325 `gtk_list_store_tree_model_init`
- [ ] L343 `gtk_list_store_drag_source_init`
- [ ] L351 `gtk_list_store_drag_dest_init`
- [ ] L358 `gtk_list_store_sortable_init`
- [ ] L368 `gtk_list_store_buildable_init`
- [ ] L375 `gtk_list_store_init`
- [ ] L391 `iter_is_valid`
- [ ] L417 `gtk_list_store_new`
- [ ] L462 `gtk_list_store_newv`
- [ ] L500 `gtk_list_store_set_column_types`
- [ ] L526 `gtk_list_store_set_n_columns`
- [ ] L546 `gtk_list_store_set_column_type`
- [ ] L562 `gtk_list_store_finalize`
- [ ] L589 `gtk_list_store_get_flags`
- [ ] L595 `gtk_list_store_get_n_columns`
- [ ] L606 `gtk_list_store_get_column_type`
- [ ] L620 `gtk_list_store_get_iter`
- [ ] L648 `gtk_list_store_get_path`
- [ ] L667 `gtk_list_store_get_value`
- [ ] L694 `gtk_list_store_iter_next`
- [ ] L712 `gtk_list_store_iter_previous`
- [ ] L732 `gtk_list_store_iter_children`
- [ ] L760 `gtk_list_store_iter_has_child`
- [ ] L767 `gtk_list_store_iter_n_children`
- [ ] L782 `gtk_list_store_iter_nth_child`
- [ ] L808 `gtk_list_store_iter_parent`
- [ ] L817 `gtk_list_store_real_set_value`
- [ ] L927 `gtk_list_store_set_value`
- [ ] L951 `gtk_list_store_get_compare_func`
- [ ] L977 `gtk_list_store_set_vector_internal`
- [ ] L1008 `gtk_list_store_set_valist_internal`
- [ ] L1082 `gtk_list_store_set_valuesv`
- [ ] L1126 `gtk_list_store_set_valist`
- [ ] L1174 `gtk_list_store_set`
- [ ] L1197 `gtk_list_store_remove`
- [ ] L1249 `gtk_list_store_insert`
- [ ] L1301 `gtk_list_store_insert_before`
- [ ] L1337 `gtk_list_store_insert_after`
- [ ] L1371 `gtk_list_store_prepend`
- [ ] L1391 `gtk_list_store_append`
- [ ] L1401 `gtk_list_store_increment_stamp`
- [ ] L1420 `gtk_list_store_clear`
- [ ] L1454 `gtk_list_store_iter_is_valid`
- [ ] L1494 `gtk_list_store_drag_data_delete`
- [ ] L1510 `gtk_list_store_drag_data_get`
- [ ] L1535 `gtk_list_store_drag_data_received`
- [ ] L1642 `gtk_list_store_row_drop_possible`
- [ ] L1684 `gtk_list_store_reorder_func`
- [ ] L1713 `gtk_list_store_reorder`
- [ ] L1757 `save_positions`
- [ ] L1774 `generate_order`
- [ ] L1807 `gtk_list_store_swap`
- [ ] L1841 `gtk_list_store_move_to`
- [ ] L1876 `gtk_list_store_move_before`
- [ ] L1909 `gtk_list_store_move_after`
- [ ] L1931 `gtk_list_store_compare_func`
- [ ] L1984 `gtk_list_store_sort`
- [ ] L2010 `iter_is_sorted`
- [ ] L2033 `gtk_list_store_sort_iter_changed`
- [ ] L2064 `gtk_list_store_get_sort_column_id`
- [ ] L2084 `gtk_list_store_set_sort_column_id`
- [ ] L2124 `gtk_list_store_set_sort_func`
- [ ] L2142 `gtk_list_store_set_default_sort_func`
- [ ] L2167 `gtk_list_store_has_default_sort_func`
- [ ] L2215 `gtk_list_store_insert_with_values`
- [ ] L2292 `gtk_list_store_insert_with_valuesv`
- [ ] L2381 `list_store_start_element`
- [ ] L2495 `list_store_end_element`
- [ ] L2564 `list_store_text`
- [ ] L2616 `gtk_list_store_buildable_custom_tag_start`
- [ ] L2667 `gtk_list_store_buildable_custom_tag_end`


#### gtk/gtkmenu.c (125 definitions)

- [ ] L353 `menu_queue_resize`
- [ ] L362 `attach_info_free`
- [ ] L368 `get_attach_info`
- [ ] L384 `is_grid_attached`
- [ ] L393 `menu_ensure_layout`
- [ ] L479 `gtk_menu_get_n_columns`
- [ ] L489 `gtk_menu_get_n_rows`
- [ ] L499 `get_effective_child_attach`
- [ ] L524 `gtk_menu_class_init`
- [ ] L1103 `gtk_menu_set_property`
- [ ] L1185 `gtk_menu_get_property`
- [ ] L1241 `gtk_menu_set_child_property`
- [ ] L1274 `gtk_menu_get_child_property`
- [ ] L1304 `gtk_menu_window_event`
- [ ] L1339 `gtk_menu_init`
- [ ] L1396 `moved_to_rect_cb`
- [ ] L1418 `gtk_menu_destroy`
- [ ] L1467 `gtk_menu_finalize`
- [ ] L1479 `menu_change_screen`
- [ ] L1501 `attach_widget_screen_changed`
- [ ] L1511 `menu_toplevel_attached_to`
- [ ] L1539 `gtk_menu_attach_to_widget`
- [ ] L1598 `gtk_menu_get_attach_widget`
- [ ] L1619 `gtk_menu_detach`
- [ ] L1676 `gtk_menu_remove`
- [ ] L1701 `gtk_menu_new`
- [ ] L1707 `gtk_menu_real_insert`
- [ ] L1735 `gtk_menu_tearoff_bg_copy`
- [ ] L1777 `popup_grab_on_window`
- [ ] L1797 `associate_menu_grab_transfer_window`
- [ ] L1813 `gtk_menu_popup_internal`
- [ ] L2075 `gtk_menu_popup_for_device`
- [ ] L2146 `gtk_menu_popup`
- [ ] L2168 `get_device_for_event`
- [ ] L2234 `gtk_menu_popup_at_rect`
- [ ] L2319 `gtk_menu_popup_at_widget`
- [ ] L2400 `gtk_menu_popup_at_pointer`
- [ ] L2445 `get_arrows_border`
- [ ] L2486 `gtk_menu_update_scroll_offset`
- [ ] L2513 `gtk_menu_popdown`
- [ ] L2604 `gtk_menu_get_active`
- [ ] L2647 `gtk_menu_set_active`
- [ ] L2686 `gtk_menu_set_accel_group`
- [ ] L2717 `gtk_menu_get_accel_group`
- [ ] L2725 `gtk_menu_real_can_activate_accel`
- [ ] L2770 `gtk_menu_set_accel_path`
- [ ] L2798 `gtk_menu_get_accel_path`
- [ ] L2811 `refresh_accel_paths_foreach`
- [ ] L2828 `_gtk_menu_refresh_accel_paths`
- [ ] L2852 `gtk_menu_reposition`
- [ ] L2861 `gtk_menu_scrollbar_changed`
- [ ] L2872 `gtk_menu_set_tearoff_hints`
- [ ] L2903 `gtk_menu_update_title`
- [ ] L2932 `gtk_menu_get_toplevel`
- [ ] L2954 `tearoff_window_destroyed`
- [ ] L2975 `gtk_menu_set_tearoff_state`
- [ ] L3094 `gtk_menu_get_tearoff_state`
- [ ] L3117 `gtk_menu_set_title`
- [ ] L3148 `gtk_menu_get_title`
- [ ] L3166 `gtk_menu_reorder_child`
- [ ] L3187 `get_menu_padding`
- [ ] L3200 `get_menu_margin`
- [ ] L3213 `gtk_menu_realize`
- [ ] L3308 `gtk_menu_focus`
- [ ] L3319 `menu_grab_transfer_window_get`
- [ ] L3353 `menu_grab_transfer_window_destroy`
- [ ] L3373 `gtk_menu_unrealize`
- [ ] L3392 `calculate_line_heights`
- [ ] L3466 `gtk_menu_size_allocate`
- [ ] L3642 `gtk_menu_draw`
- [ ] L3689 `gtk_menu_show`
- [ ] L3700 `gtk_menu_get_preferred_width`
- [ ] L3814 `gtk_menu_get_preferred_height`
- [ ] L3828 `gtk_menu_get_preferred_height_for_width`
- [ ] L3897 `pointer_in_menu_window`
- [ ] L3929 `gtk_menu_button_press`
- [ ] L3964 `gtk_menu_button_release`
- [ ] L3999 `gtk_menu_key_press`
- [ ] L4015 `check_threshold`
- [ ] L4029 `definitely_within_item`
- [ ] L4047 `gtk_menu_has_navigation_triangle`
- [ ] L4055 `gtk_menu_motion_notify`
- [ ] L4165 `gtk_menu_scroll_by`
- [ ] L4206 `gtk_menu_scroll_timeout`
- [ ] L4217 `gtk_menu_scroll`
- [ ] L4245 `get_arrows_sensitive_area`
- [ ] L4296 `gtk_menu_handle_scrolling`
- [ ] L4466 `gtk_menu_enter_notify`
- [ ] L4544 `gtk_menu_leave_notify`
- [ ] L4603 `pointer_on_menu_widget`
- [ ] L4623 `gtk_menu_captured_event`
- [ ] L4741 `gtk_menu_stop_navigating_submenu`
- [ ] L4761 `gtk_menu_stop_navigating_submenu_cb`
- [ ] L4795 `gtk_menu_navigating_submenu`
- [ ] L4842 `gtk_menu_set_submenu_navigation_region`
- [ ] L4927 `gtk_menu_deactivate`
- [ ] L4943 `gtk_menu_position_legacy`
- [ ] L5183 `get_horizontally_flipped_anchor`
- [ ] L5213 `gtk_menu_position`
- [ ] L5347 `gtk_menu_remove_scroll_timeout`
- [ ] L5359 `gtk_menu_stop_scrolling`
- [ ] L5379 `sync_arrows_state`
- [ ] L5394 `gtk_menu_scroll_to`
- [ ] L5532 `compute_child_offset`
- [ ] L5570 `gtk_menu_scroll_item_visible`
- [ ] L5633 `gtk_menu_select_item`
- [ ] L5676 `gtk_menu_reparent`
- [ ] L5707 `gtk_menu_show_all`
- [ ] L5724 `gtk_menu_set_screen`
- [ ] L5764 `gtk_menu_attach`
- [ ] L5816 `gtk_menu_get_popup_delay`
- [ ] L5822 `find_child_containing`
- [ ] L5850 `gtk_menu_move_current`
- [ ] L5964 `get_visible_size`
- [ ] L5996 `child_at`
- [ ] L6044 `get_menu_height`
- [ ] L6070 `gtk_menu_real_move_scroll`
- [ ] L6165 `gtk_menu_set_monitor`
- [ ] L6193 `gtk_menu_get_monitor`
- [ ] L6210 `gtk_menu_place_on_monitor`
- [ ] L6248 `gtk_menu_get_for_attach_widget`
- [ ] L6260 `gtk_menu_grab_notify`
- [ ] L6302 `gtk_menu_set_reserve_toggle_size`
- [ ] L6333 `gtk_menu_get_reserve_toggle_size`
- [ ] L6360 `gtk_menu_new_from_model`


#### gtk/gtkmenubar.c (29 definitions)

- [ ] L136 `gtk_menu_bar_class_init`
- [ ] L283 `gtk_menu_bar_init`
- [ ] L309 `gtk_menu_bar_new`
- [ ] L315 `gtk_menu_bar_finalize`
- [ ] L325 `gtk_menu_bar_set_property`
- [ ] L347 `gtk_menu_bar_get_property`
- [ ] L369 `gtk_menu_bar_measure`
- [ ] L443 `gtk_menu_bar_get_preferred_width`
- [ ] L455 `gtk_menu_bar_get_preferred_height`
- [ ] L467 `gtk_menu_bar_get_preferred_width_for_height`
- [ ] L480 `gtk_menu_bar_get_preferred_height_for_width`
- [ ] L493 `gtk_menu_bar_allocate`
- [ ] L634 `gtk_menu_bar_size_allocate`
- [ ] L661 `gtk_menu_bar_render`
- [ ] L677 `gtk_menu_bar_draw`
- [ ] L686 `get_menu_bars`
- [ ] L692 `_gtk_menu_bar_get_viewable_menu_bars`
- [ ] L720 `set_menu_bars`
- [ ] L727 `add_to_window`
- [ ] L736 `remove_from_window`
- [ ] L746 `gtk_menu_bar_hierarchy_changed`
- [ ] L771 `_gtk_menu_bar_cycle_focus`
- [ ] L809 `gtk_menu_bar_get_popup_delay`
- [ ] L815 `gtk_menu_bar_move_current`
- [ ] L888 `gtk_menu_bar_get_pack_direction`
- [ ] L906 `gtk_menu_bar_set_pack_direction`
- [ ] L941 `gtk_menu_bar_get_child_pack_direction`
- [ ] L959 `gtk_menu_bar_set_child_pack_direction`
- [ ] L999 `gtk_menu_bar_new_from_model`


#### gtk/gtkmenuitem.c (90 definitions)

- [ ] L232 `gtk_menu_item_set_action_name`
- [ ] L244 `gtk_menu_item_set_action_target_value`
- [ ] L256 `gtk_menu_item_get_action_name`
- [ ] L264 `gtk_menu_item_get_action_target_value`
- [ ] L272 `gtk_menu_item_actionable_interface_init`
- [ ] L281 `gtk_menu_item_render`
- [ ] L305 `gtk_menu_item_draw`
- [ ] L314 `gtk_menu_item_allocate`
- [ ] L413 `gtk_menu_item_size_allocate`
- [ ] L436 `gtk_menu_item_accel_width_foreach`
- [ ] L455 `gtk_menu_item_real_get_width`
- [ ] L506 `gtk_menu_item_real_get_height`
- [ ] L570 `gtk_menu_item_measure`
- [ ] L588 `gtk_menu_item_get_preferred_width`
- [ ] L600 `gtk_menu_item_get_preferred_height`
- [ ] L612 `gtk_menu_item_get_preferred_height_for_width`
- [ ] L625 `gtk_menu_item_class_init`
- [ ] L929 `gtk_menu_item_init`
- [ ] L965 `_gtk_menu_item_get_gadget`
- [ ] L978 `gtk_menu_item_new`
- [ ] L992 `gtk_menu_item_new_with_label`
- [ ] L1013 `gtk_menu_item_new_with_mnemonic`
- [ ] L1022 `gtk_menu_item_dispose`
- [ ] L1045 `gtk_menu_item_do_set_right_justified`
- [ ] L1061 `gtk_menu_item_set_property`
- [ ] L1104 `gtk_menu_item_get_property`
- [ ] L1148 `gtk_menu_item_destroy`
- [ ] L1160 `gtk_menu_item_detacher`
- [ ] L1173 `gtk_menu_item_buildable_interface_init`
- [ ] L1181 `gtk_menu_item_buildable_add_child`
- [ ] L1195 `gtk_menu_item_buildable_custom_finished`
- [ ] L1235 `gtk_menu_item_activatable_interface_init`
- [ ] L1242 `activatable_update_label`
- [ ] L1272 `gtk_menu_is_empty`
- [ ] L1311 `gtk_menu_item_update`
- [ ] L1339 `gtk_menu_item_sync_action_properties`
- [ ] L1395 `gtk_menu_item_set_related_action`
- [ ] L1430 `gtk_menu_item_set_use_action_appearance`
- [ ] L1446 `update_node_classes`
- [ ] L1480 `update_arrow_gadget`
- [ ] L1515 `gtk_menu_item_set_submenu`
- [ ] L1562 `gtk_menu_item_get_submenu`
- [ ] L1573 `_gtk_menu_item_set_placement`
- [ ] L1588 `gtk_menu_item_select`
- [ ] L1602 `gtk_menu_item_deselect`
- [ ] L1616 `gtk_menu_item_activate`
- [ ] L1631 `gtk_menu_item_toggle_size_request`
- [ ] L1647 `gtk_menu_item_toggle_size_allocate`
- [ ] L1656 `gtk_menu_item_realize`
- [ ] L1694 `gtk_menu_item_unrealize`
- [ ] L1707 `gtk_menu_item_map`
- [ ] L1718 `gtk_menu_item_unmap`
- [ ] L1729 `gtk_menu_item_enter`
- [ ] L1738 `gtk_menu_item_leave`
- [ ] L1747 `gtk_real_menu_item_select`
- [ ] L1776 `gtk_real_menu_item_deselect`
- [ ] L1789 `gtk_menu_item_mnemonic_activate`
- [ ] L1813 `gtk_real_menu_item_activate`
- [ ] L1830 `gtk_real_menu_item_activate_item`
- [ ] L1856 `gtk_real_menu_item_toggle_size_request`
- [ ] L1865 `gtk_real_menu_item_toggle_size_allocate`
- [ ] L1874 `gtk_real_menu_item_set_label`
- [ ] L1891 `gtk_real_menu_item_get_label`
- [ ] L1905 `free_timeval`
- [ ] L1911 `popped_up_cb`
- [ ] L1945 `gtk_menu_item_real_popup_submenu`
- [ ] L2086 `_gtk_menu_item_popup_info_destroy`
- [ ] L2093 `gtk_menu_item_popup_timeout`
- [ ] L2119 `get_popup_delay`
- [ ] L2131 `_gtk_menu_item_popup_submenu`
- [ ] L2170 `_gtk_menu_item_popdown_submenu`
- [ ] L2208 `gtk_menu_item_set_right_justified`
- [ ] L2229 `gtk_menu_item_get_right_justified`
- [ ] L2238 `gtk_menu_item_show_all`
- [ ] L2252 `gtk_menu_item_can_activate_accel`
- [ ] L2265 `gtk_menu_item_accel_name_foreach`
- [ ] L2286 `gtk_menu_item_parent_set`
- [ ] L2309 `gtk_menu_item_direction_changed`
- [ ] L2320 `_gtk_menu_item_refresh_accel_path`
- [ ] L2394 `gtk_menu_item_set_accel_path`
- [ ] L2441 `gtk_menu_item_get_accel_path`
- [ ] L2449 `gtk_menu_item_forall`
- [ ] L2465 `_gtk_menu_item_is_selectable`
- [ ] L2478 `gtk_menu_item_ensure_label`
- [ ] L2505 `gtk_menu_item_set_label`
- [ ] L2525 `gtk_menu_item_get_label`
- [ ] L2543 `gtk_menu_item_set_use_underline`
- [ ] L2574 `gtk_menu_item_get_use_underline`
- [ ] L2604 `gtk_menu_item_set_reserve_indicator`
- [ ] L2635 `gtk_menu_item_get_reserve_indicator`


#### gtk/gtkmenushell.c (65 definitions)

- [ ] L177 `gtk_menu_shell_class_init`
- [ ] L428 `gtk_menu_shell_child_type`
- [ ] L434 `gtk_menu_shell_init`
- [ ] L441 `gtk_menu_shell_set_property`
- [ ] L460 `gtk_menu_shell_get_property`
- [ ] L479 `gtk_menu_shell_finalize`
- [ ] L494 `gtk_menu_shell_dispose`
- [ ] L513 `gtk_menu_shell_append`
- [ ] L528 `gtk_menu_shell_prepend`
- [ ] L545 `gtk_menu_shell_insert`
- [ ] L556 `gtk_menu_shell_real_insert`
- [ ] L577 `gtk_menu_shell_deactivate`
- [ ] L586 `gtk_menu_shell_realize`
- [ ] L621 `gtk_menu_shell_activate`
- [ ] L640 `gtk_menu_shell_button_press`
- [ ] L731 `gtk_menu_shell_grab_broken`
- [ ] L749 `gtk_menu_shell_button_release`
- [ ] L884 `_gtk_menu_shell_set_keyboard_mode`
- [ ] L891 `_gtk_menu_shell_get_keyboard_mode`
- [ ] L897 `_gtk_menu_shell_update_mnemonics`
- [ ] L952 `gtk_menu_shell_key_press`
- [ ] L979 `gtk_menu_shell_enter_notify`
- [ ] L1054 `gtk_menu_shell_leave_notify`
- [ ] L1099 `gtk_menu_shell_screen_changed`
- [ ] L1106 `gtk_menu_shell_add`
- [ ] L1113 `gtk_menu_shell_remove`
- [ ] L1139 `gtk_menu_shell_forall`
- [ ] L1160 `gtk_real_menu_shell_deactivate`
- [ ] L1195 `gtk_menu_shell_is_item`
- [ ] L1215 `gtk_menu_shell_get_item`
- [ ] L1241 `gtk_menu_shell_select_item`
- [ ] L1263 `gtk_menu_shell_real_select_item`
- [ ] L1310 `gtk_menu_shell_deselect`
- [ ] L1336 `gtk_menu_shell_activate_item`
- [ ] L1393 `gtk_menu_shell_real_move_selected`
- [ ] L1437 `gtk_menu_shell_move_selected`
- [ ] L1462 `gtk_menu_shell_select_first`
- [ ] L1500 `_gtk_menu_shell_select_last`
- [ ] L1533 `gtk_menu_shell_select_submenu_first`
- [ ] L1575 `gtk_real_menu_shell_move_current`
- [ ] L1669 `gtk_real_menu_shell_activate_current`
- [ ] L1687 `gtk_real_menu_shell_cancel`
- [ ] L1696 `gtk_real_menu_shell_cycle_focus`
- [ ] L1712 `_gtk_menu_shell_get_popup_delay`
- [ ] L1735 `gtk_menu_shell_cancel`
- [ ] L1743 `gtk_menu_shell_get_mnemonic_hash`
- [ ] L1755 `menu_shell_add_mnemonic_foreach`
- [ ] L1765 `gtk_menu_shell_get_key_hash`
- [ ] L1791 `gtk_menu_shell_reset_key_hash`
- [ ] L1803 `gtk_menu_shell_activate_mnemonic`
- [ ] L1836 `_gtk_menu_shell_add_mnemonic`
- [ ] L1849 `_gtk_menu_shell_remove_mnemonic`
- [ ] L1862 `_gtk_menu_shell_set_grab_device`
- [ ] L1881 `_gtk_menu_shell_get_grab_device`
- [ ] L1899 `gtk_menu_shell_get_take_focus`
- [ ] L1942 `gtk_menu_shell_set_take_focus`
- [ ] L1970 `gtk_menu_shell_get_selected_item`
- [ ] L1991 `gtk_menu_shell_get_parent_shell`
- [ ] L1999 `gtk_menu_shell_item_activate`
- [ ] L2008 `gtk_menu_shell_submenu_shown`
- [ ] L2017 `gtk_menu_shell_submenu_hidden`
- [ ] L2027 `gtk_menu_shell_submenu_selection_done`
- [ ] L2037 `gtk_menu_shell_tracker_remove_func`
- [ ] L2052 `gtk_menu_shell_tracker_insert_func`
- [ ] L2191 `gtk_menu_shell_bind_model`


#### gtk/gtknotebook.c (183 definitions)

- [ ] L606 `add_tab_bindings`
- [ ] L619 `add_arrow_bindings`
- [ ] L634 `add_reorder_bindings`
- [ ] L652 `gtk_object_handled_accumulator`
- [ ] L668 `gtk_notebook_compute_expand`
- [ ] L701 `gtk_notebook_class_init`
- [ ] L1290 `gtk_notebook_init`
- [ ] L1381 `gtk_notebook_buildable_init`
- [ ] L1387 `gtk_notebook_buildable_add_child`
- [ ] L1422 `gtk_notebook_has_current_page`
- [ ] L1431 `gtk_notebook_select_page`
- [ ] L1446 `gtk_notebook_focus_tab`
- [ ] L1475 `gtk_notebook_change_current_page`
- [ ] L1512 `get_effective_direction`
- [ ] L1542 `get_effective_tab_pos`
- [ ] L1562 `gtk_notebook_move_focus_out`
- [ ] L1593 `reorder_tab`
- [ ] L1635 `gtk_notebook_reorder_tab`
- [ ] L1707 `gtk_notebook_new`
- [ ] L1718 `gtk_notebook_set_property`
- [ ] L1760 `gtk_notebook_get_property`
- [ ] L1824 `remove_switch_tab_timer`
- [ ] L1836 `gtk_notebook_destroy`
- [ ] L1868 `gtk_notebook_finalize`
- [ ] L1886 `update_node_ordering`
- [ ] L1904 `gtk_notebook_direction_changed`
- [ ] L1913 `gtk_notebook_get_event_window_position`
- [ ] L1938 `gtk_notebook_map`
- [ ] L1950 `gtk_notebook_unmap`
- [ ] L1963 `gtk_notebook_realize`
- [ ] L1998 `gtk_notebook_unrealize`
- [ ] L2018 `gtk_notebook_distribute_arrow_width`
- [ ] L2062 `gtk_notebook_measure_arrows`
- [ ] L2151 `gtk_notebook_get_preferred_tabs_size`
- [ ] L2345 `gtk_notebook_measure_tabs`
- [ ] L2372 `gtk_notebook_measure_stack`
- [ ] L2413 `gtk_notebook_get_preferred_width_for_height`
- [ ] L2425 `gtk_notebook_get_preferred_height_for_width`
- [ ] L2437 `gtk_notebook_get_preferred_width`
- [ ] L2448 `gtk_notebook_get_preferred_height`
- [ ] L2459 `gtk_notebook_allocate_tabs`
- [ ] L2472 `gtk_notebook_allocate_stack`
- [ ] L2498 `gtk_notebook_size_allocate`
- [ ] L2532 `gtk_notebook_draw_stack`
- [ ] L2553 `gtk_notebook_draw`
- [ ] L2570 `gtk_notebook_show_arrows`
- [ ] L2594 `gtk_notebook_get_arrow_rect`
- [ ] L2604 `gtk_notebook_get_arrow`
- [ ] L2635 `gtk_notebook_do_arrow`
- [ ] L2657 `gtk_notebook_arrow_button_press`
- [ ] L2695 `get_widget_coordinates`
- [ ] L2729 `gtk_notebook_page_tab_label_is_visible`
- [ ] L2737 `get_tab_at_pos`
- [ ] L2765 `gtk_notebook_button_press`
- [ ] L2831 `gtk_notebook_popup_menu`
- [ ] L2882 `stop_scrolling`
- [ ] L2898 `get_drop_position`
- [ ] L2960 `prepare_drag_window`
- [ ] L2968 `show_drag_window`
- [ ] L3019 `hide_drag_window`
- [ ] L3050 `gtk_notebook_stop_reorder`
- [ ] L3107 `gtk_notebook_button_release`
- [ ] L3132 `update_prelight_tab`
- [ ] L3150 `tab_prelight`
- [ ] L3164 `gtk_notebook_enter_notify`
- [ ] L3175 `gtk_notebook_leave_notify`
- [ ] L3200 `get_pointer_position`
- [ ] L3244 `scroll_notebook_timer`
- [ ] L3269 `check_threshold`
- [ ] L3300 `gtk_notebook_motion_notify`
- [ ] L3401 `gtk_notebook_grab_notify`
- [ ] L3414 `update_tab_state`
- [ ] L3444 `update_arrow_state`
- [ ] L3483 `gtk_notebook_state_flags_changed`
- [ ] L3496 `gtk_notebook_focus_in`
- [ ] L3508 `gtk_notebook_focus_out`
- [ ] L3520 `update_arrow_nodes`
- [ ] L3629 `gtk_notebook_style_updated`
- [ ] L3640 `on_drag_icon_draw`
- [ ] L3673 `gtk_notebook_drag_begin`
- [ ] L3715 `gtk_notebook_drag_end`
- [ ] L3751 `gtk_notebook_create_window`
- [ ] L3760 `gtk_notebook_drag_failed`
- [ ] L3791 `gtk_notebook_switch_tab_timeout`
- [ ] L3815 `gtk_notebook_drag_motion`
- [ ] L3915 `gtk_notebook_drag_leave`
- [ ] L3926 `gtk_notebook_drag_drop`
- [ ] L3961 `gtk_notebook_detach_tab`
- [ ] L3970 `do_detach_tab`
- [ ] L4032 `gtk_notebook_drag_data_get`
- [ ] L4060 `gtk_notebook_drag_data_received`
- [ ] L4099 `gtk_notebook_set_child_property`
- [ ] L4158 `gtk_notebook_get_child_property`
- [ ] L4226 `gtk_notebook_add`
- [ ] L4234 `gtk_notebook_remove`
- [ ] L4279 `focus_tabs_in`
- [ ] L4298 `focus_tabs_move`
- [ ] L4322 `focus_child_in`
- [ ] L4334 `focus_action_in`
- [ ] L4351 `gtk_notebook_focus`
- [ ] L4525 `gtk_notebook_set_focus_child`
- [ ] L4592 `gtk_notebook_forall`
- [ ] L4629 `gtk_notebook_child_type`
- [ ] L4639 `page_visible_cb`
- [ ] L4683 `measure_tab`
- [ ] L4702 `allocate_tab`
- [ ] L4757 `draw_tab`
- [ ] L4779 `gtk_notebook_real_insert_page`
- [ ] L4921 `gtk_notebook_redraw_arrows`
- [ ] L4946 `gtk_notebook_timer`
- [ ] L4971 `gtk_notebook_set_scroll_timer`
- [ ] L4986 `gtk_notebook_page_compare`
- [ ] L4993 `gtk_notebook_find_child`
- [ ] L5002 `gtk_notebook_remove_tab_label`
- [ ] L5034 `gtk_notebook_real_remove`
- [ ] L5136 `gtk_notebook_update_labels`
- [ ] L5188 `gtk_notebook_search_page`
- [ ] L5241 `gtk_notebook_draw_tabs`
- [ ] L5372 `gtk_notebook_allocate_arrows`
- [ ] L5468 `gtk_notebook_tab_space`
- [ ] L5547 `gtk_notebook_calculate_shown_tabs`
- [ ] L5750 `get_allocate_at_bottom`
- [ ] L5776 `gtk_notebook_calculate_tabs_allocation`
- [ ] L6062 `gtk_notebook_pages_allocate`
- [ ] L6105 `gtk_notebook_calc_tabs`
- [ ] L6194 `gtk_notebook_real_switch_page`
- [ ] L6255 `gtk_notebook_switch_page`
- [ ] L6274 `gtk_notebook_page_select`
- [ ] L6313 `gtk_notebook_switch_focus_tab`
- [ ] L6335 `gtk_notebook_menu_switch_page`
- [ ] L6374 `gtk_notebook_menu_item_create`
- [ ] L6404 `gtk_notebook_menu_item_recreate`
- [ ] L6417 `gtk_notebook_menu_label_unparent`
- [ ] L6425 `gtk_notebook_menu_detacher`
- [ ] L6459 `gtk_notebook_append_page`
- [ ] L6490 `gtk_notebook_append_page_menu`
- [ ] L6516 `gtk_notebook_prepend_page`
- [ ] L6547 `gtk_notebook_prepend_page_menu`
- [ ] L6575 `gtk_notebook_insert_page`
- [ ] L6589 `gtk_notebook_page_compare_tab`
- [ ] L6596 `gtk_notebook_mnemonic_activate_switch_page`
- [ ] L6640 `gtk_notebook_insert_page_menu`
- [ ] L6668 `gtk_notebook_remove_page`
- [ ] L6706 `gtk_notebook_get_current_page`
- [ ] L6732 `gtk_notebook_get_nth_page`
- [ ] L6768 `gtk_notebook_get_n_pages`
- [ ] L6791 `gtk_notebook_page_num`
- [ ] L6834 `gtk_notebook_set_current_page`
- [ ] L6862 `gtk_notebook_next_page`
- [ ] L6890 `gtk_notebook_prev_page`
- [ ] L6933 `gtk_notebook_set_show_border`
- [ ] L6970 `gtk_notebook_get_show_border`
- [ ] L6985 `gtk_notebook_set_show_tabs`
- [ ] L7054 `gtk_notebook_get_show_tabs`
- [ ] L7062 `gtk_notebook_update_tab_pos`
- [ ] L7132 `gtk_notebook_set_tab_pos`
- [ ] L7163 `gtk_notebook_get_tab_pos`
- [ ] L7179 `gtk_notebook_set_scrollable`
- [ ] L7214 `gtk_notebook_get_scrollable`
- [ ] L7234 `gtk_notebook_get_tab_hborder`
- [ ] L7254 `gtk_notebook_get_tab_vborder`
- [ ] L7278 `gtk_notebook_popup_enable`
- [ ] L7314 `gtk_notebook_popup_disable`
- [ ] L7358 `gtk_notebook_get_tab_label`
- [ ] L7387 `gtk_notebook_set_tab_label`
- [ ] L7468 `gtk_notebook_set_tab_label_text`
- [ ] L7494 `gtk_notebook_get_tab_label_text`
- [ ] L7522 `gtk_notebook_get_menu_label`
- [ ] L7548 `gtk_notebook_set_menu_label`
- [ ] L7598 `gtk_notebook_set_menu_label_text`
- [ ] L7630 `gtk_notebook_get_menu_label_text`
- [ ] L7649 `gtk_notebook_child_reordered`
- [ ] L7678 `gtk_notebook_set_tab_label_packing`
- [ ] L7713 `gtk_notebook_query_tab_label_packing`
- [ ] L7744 `gtk_notebook_reorder_child`
- [ ] L7819 `gtk_notebook_set_group_name`
- [ ] L7850 `gtk_notebook_get_group_name`
- [ ] L7869 `gtk_notebook_get_tab_reorderable`
- [ ] L7895 `gtk_notebook_set_tab_reorderable`
- [ ] L7934 `gtk_notebook_get_tab_detachable`
- [ ] L8003 `gtk_notebook_set_tab_detachable`
- [ ] L8037 `gtk_notebook_get_action_widget`
- [ ] L8061 `gtk_notebook_set_action_widget`


#### gtk/gtkpaned.c (79 definitions)

- [ ] L291 `add_tab_bindings`
- [ ] L301 `add_move_binding`
- [ ] L312 `gtk_paned_class_init`
- [ ] L700 `gtk_paned_child_type`
- [ ] L712 `initiates_touch_drag`
- [ ] L749 `gesture_drag_begin_cb`
- [ ] L797 `gesture_drag_update_cb`
- [ ] L812 `gesture_drag_end_cb`
- [ ] L822 `gtk_paned_set_property`
- [ ] L872 `gtk_paned_get_property`
- [ ] L907 `gtk_paned_set_child_property`
- [ ] L956 `gtk_paned_get_child_property`
- [ ] L988 `gtk_paned_finalize`
- [ ] L1005 `gtk_paned_compute_position`
- [ ] L1063 `gtk_paned_get_preferred_size_for_orientation`
- [ ] L1110 `gtk_paned_get_preferred_size_for_opposite_orientation`
- [ ] L1176 `get_number`
- [ ] L1188 `gtk_paned_measure_handle`
- [ ] L1223 `gtk_paned_measure`
- [ ] L1243 `gtk_paned_get_preferred_width`
- [ ] L1255 `gtk_paned_get_preferred_height`
- [ ] L1267 `gtk_paned_get_preferred_width_for_height`
- [ ] L1280 `gtk_paned_get_preferred_height_for_width`
- [ ] L1293 `flip_child`
- [ ] L1305 `gtk_paned_set_child_visible`
- [ ] L1334 `gtk_paned_child_allocate`
- [ ] L1348 `gtk_paned_size_allocate`
- [ ] L1366 `gtk_paned_allocate`
- [ ] L1605 `gtk_paned_create_child_window`
- [ ] L1666 `gtk_paned_realize`
- [ ] L1712 `gtk_paned_unrealize`
- [ ] L1745 `gtk_paned_map`
- [ ] L1763 `gtk_paned_unmap`
- [ ] L1779 `gtk_paned_draw`
- [ ] L1788 `gtk_paned_render`
- [ ] L1840 `gtk_paned_render_handle`
- [ ] L1861 `update_node_state`
- [ ] L1878 `connect_drag_gesture_signals`
- [ ] L1890 `gtk_paned_init`
- [ ] L1960 `is_rtl`
- [ ] L1974 `update_drag`
- [ ] L2016 `gtk_paned_enter`
- [ ] L2037 `gtk_paned_leave`
- [ ] L2058 `gtk_paned_focus`
- [ ] L2076 `gtk_paned_state_flags_changed`
- [ ] L2105 `gtk_paned_direction_changed`
- [ ] L2125 `gtk_paned_new`
- [ ] L2142 `gtk_paned_add1`
- [ ] L2158 `gtk_paned_add2`
- [ ] L2174 `gtk_paned_pack1`
- [ ] L2216 `gtk_paned_pack2`
- [ ] L2250 `gtk_paned_add`
- [ ] L2270 `gtk_paned_remove`
- [ ] L2306 `gtk_paned_forall`
- [ ] L2334 `gtk_paned_get_position`
- [ ] L2350 `gtk_paned_set_position`
- [ ] L2412 `gtk_paned_get_child1`
- [ ] L2430 `gtk_paned_get_child2`
- [ ] L2438 `gtk_paned_calc_position`
- [ ] L2473 `gtk_paned_set_saved_focus`
- [ ] L2489 `gtk_paned_set_first_paned`
- [ ] L2505 `gtk_paned_set_last_child1_focus`
- [ ] L2521 `gtk_paned_set_last_child2_focus`
- [ ] L2537 `paned_get_focus_widget`
- [ ] L2549 `gtk_paned_set_focus_child`
- [ ] L2590 `gtk_paned_get_cycle_chain`
- [ ] L2704 `gtk_paned_cycle_child_focus`
- [ ] L2732 `get_child_panes`
- [ ] L2755 `get_all_panes`
- [ ] L2775 `gtk_paned_find_neighbours`
- [ ] L2803 `gtk_paned_move_handle`
- [ ] L2880 `gtk_paned_restore_focus`
- [ ] L2915 `gtk_paned_accept_position`
- [ ] L2932 `gtk_paned_cancel_position`
- [ ] L2952 `gtk_paned_cycle_handle_focus`
- [ ] L3071 `gtk_paned_toggle_handle_focus`
- [ ] L3097 `gtk_paned_get_handle_window`
- [ ] L3114 `gtk_paned_set_wide_handle`
- [ ] L3145 `gtk_paned_get_wide_handle`


#### gtk/gtkpopover.c (89 definitions)

- [ ] L213 `gtk_popover_init`
- [ ] L243 `gtk_popover_set_property`
- [ ] L282 `gtk_popover_get_property`
- [ ] L315 `transitions_enabled`
- [ ] L324 `gtk_popover_hide_internal`
- [ ] L348 `gtk_popover_finalize`
- [ ] L362 `popover_unset_prev_focus`
- [ ] L380 `gtk_popover_dispose`
- [ ] L407 `gtk_popover_realize`
- [ ] L441 `window_focus_in`
- [ ] L469 `window_focus_out`
- [ ] L487 `window_set_focus`
- [ ] L513 `prev_focus_unmap_cb`
- [ ] L520 `gtk_popover_apply_modality`
- [ ] L574 `show_animate_cb`
- [ ] L625 `gtk_popover_stop_transition`
- [ ] L637 `gtk_popover_start_transition`
- [ ] L652 `gtk_popover_set_state`
- [ ] L679 `gtk_popover_get_prev_default`
- [ ] L688 `gtk_popover_map`
- [ ] L705 `gtk_popover_unmap`
- [ ] L720 `get_effective_position`
- [ ] L735 `get_margin`
- [ ] L747 `gtk_popover_get_gap_coords`
- [ ] L891 `gtk_popover_get_rect_for_size`
- [ ] L919 `gtk_popover_get_rect_coords`
- [ ] L939 `gtk_popover_apply_tail_path`
- [ ] L962 `gtk_popover_fill_border_path`
- [ ] L991 `gtk_popover_update_shape`
- [ ] L1025 `_gtk_popover_update_child_visible`
- [ ] L1055 `opposite_position`
- [ ] L1068 `gtk_popover_update_position`
- [ ] L1166 `gtk_popover_draw`
- [ ] L1268 `get_padding_and_border`
- [ ] L1290 `get_border_radius`
- [ ] L1305 `get_minimal_size`
- [ ] L1323 `gtk_popover_get_preferred_width`
- [ ] L1354 `gtk_popover_get_preferred_width_for_height`
- [ ] L1393 `gtk_popover_get_preferred_height`
- [ ] L1424 `gtk_popover_get_preferred_height_for_width`
- [ ] L1465 `gtk_popover_invalidate_borders`
- [ ] L1482 `gtk_popover_check_invalidate_borders`
- [ ] L1504 `gtk_popover_size_allocate`
- [ ] L1540 `gtk_popover_button_press`
- [ ] L1554 `gtk_popover_button_release`
- [ ] L1588 `gtk_popover_key_press`
- [ ] L1616 `gtk_popover_grab_focus`
- [ ] L1632 `gtk_popover_focus`
- [ ] L1665 `gtk_popover_show`
- [ ] L1687 `gtk_popover_hide`
- [ ] L1704 `gtk_popover_class_init`
- [ ] L1844 `gtk_popover_update_scrollable`
- [ ] L1855 `_gtk_popover_parent_hierarchy_changed`
- [ ] L1894 `_popover_propagate_state`
- [ ] L1909 `_gtk_popover_parent_state_changed`
- [ ] L1923 `_gtk_popover_parent_grab_notify`
- [ ] L1943 `_gtk_popover_parent_unmap`
- [ ] L1955 `_gtk_popover_parent_size_allocate`
- [ ] L1963 `_unmanage_popover`
- [ ] L1970 `widget_manage_popover`
- [ ] L1990 `widget_unmanage_popover`
- [ ] L2004 `adjustment_changed_cb`
- [ ] L2011 `_gtk_popover_set_scrollable`
- [ ] L2064 `scrollable_notify_cb`
- [ ] L2073 `gtk_popover_set_scrollable_full`
- [ ] L2096 `gtk_popover_update_relative_to`
- [ ] L2184 `gtk_popover_update_pointing_to`
- [ ] L2201 `gtk_popover_update_preferred_position`
- [ ] L2212 `gtk_popover_multipress_gesture_pressed`
- [ ] L2235 `gtk_popover_new`
- [ ] L2260 `gtk_popover_set_relative_to`
- [ ] L2283 `gtk_popover_get_relative_to`
- [ ] L2302 `gtk_popover_set_pointing_to`
- [ ] L2325 `gtk_popover_get_pointing_to`
- [ ] L2361 `gtk_popover_set_position`
- [ ] L2380 `gtk_popover_get_position`
- [ ] L2400 `gtk_popover_set_modal`
- [ ] L2432 `gtk_popover_get_modal`
- [ ] L2453 `gtk_popover_set_transitions_enabled`
- [ ] L2485 `gtk_popover_get_transitions_enabled`
- [ ] L2494 `back_to_main`
- [ ] L2537 `gtk_popover_bind_model`
- [ ] L2601 `gtk_popover_new_from_model`
- [ ] L2628 `gtk_popover_set_default_widget`
- [ ] L2664 `gtk_popover_get_default_widget`
- [ ] L2686 `gtk_popover_set_constrain_to`
- [ ] L2714 `gtk_popover_get_constrain_to`
- [ ] L2734 `gtk_popover_popup`
- [ ] L2761 `gtk_popover_popdown`


#### gtk/gtkprogressbar.c (47 definitions)

- [ ] L241 `gtk_progress_bar_class_init`
- [ ] L435 `update_fraction_classes`
- [ ] L464 `update_node_classes`
- [ ] L536 `update_node_state`
- [ ] L551 `gtk_progress_bar_init`
- [ ] L609 `gtk_progress_bar_set_property`
- [ ] L648 `gtk_progress_bar_get_property`
- [ ] L693 `gtk_progress_bar_new`
- [ ] L703 `gtk_progress_bar_finalize`
- [ ] L722 `get_current_text`
- [ ] L733 `gtk_progress_bar_measure`
- [ ] L796 `gtk_progress_bar_get_layout`
- [ ] L825 `gtk_progress_bar_measure_text`
- [ ] L879 `get_number`
- [ ] L891 `gtk_progress_bar_measure_trough`
- [ ] L944 `gtk_progress_bar_measure_progress`
- [ ] L999 `gtk_progress_bar_size_allocate`
- [ ] L1015 `gtk_progress_bar_allocate`
- [ ] L1095 `gtk_progress_bar_allocate_trough`
- [ ] L1176 `gtk_progress_bar_get_preferred_width`
- [ ] L1188 `gtk_progress_bar_get_preferred_height`
- [ ] L1200 `tick_cb`
- [ ] L1262 `gtk_progress_bar_act_mode_enter`
- [ ] L1300 `gtk_progress_bar_act_mode_leave`
- [ ] L1313 `gtk_progress_bar_render_text`
- [ ] L1349 `gtk_progress_bar_render_trough`
- [ ] L1369 `gtk_progress_bar_render`
- [ ] L1391 `gtk_progress_bar_draw`
- [ ] L1403 `gtk_progress_bar_set_activity_mode`
- [ ] L1433 `gtk_progress_bar_set_fraction`
- [ ] L1451 `gtk_progress_bar_update_pulse`
- [ ] L1474 `gtk_progress_bar_pulse`
- [ ] L1499 `gtk_progress_bar_set_text`
- [ ] L1521 `gtk_progress_bar_text_style_changed`
- [ ] L1550 `gtk_progress_bar_set_show_text`
- [ ] L1606 `gtk_progress_bar_get_show_text`
- [ ] L1622 `gtk_progress_bar_set_pulse_step`
- [ ] L1637 `gtk_progress_bar_direction_changed`
- [ ] L1649 `gtk_progress_bar_state_flags_changed`
- [ ] L1660 `gtk_progress_bar_set_orientation`
- [ ] L1686 `gtk_progress_bar_set_inverted`
- [ ] L1719 `gtk_progress_bar_get_text`
- [ ] L1735 `gtk_progress_bar_get_fraction`
- [ ] L1751 `gtk_progress_bar_get_pulse_step`
- [ ] L1767 `gtk_progress_bar_get_inverted`
- [ ] L1785 `gtk_progress_bar_set_ellipsize`
- [ ] L1817 `gtk_progress_bar_get_ellipsize`


#### gtk/gtkradiobutton.c (16 definitions)

- [ ] L164 `gtk_radio_button_class_init`
- [ ] L224 `gtk_radio_button_init`
- [ ] L243 `gtk_radio_button_set_property`
- [ ] L273 `gtk_radio_button_get_property`
- [ ] L298 `gtk_radio_button_set_group`
- [ ] L398 `gtk_radio_button_join_group`
- [ ] L436 `gtk_radio_button_new`
- [ ] L459 `gtk_radio_button_new_with_label`
- [ ] L488 `gtk_radio_button_new_with_mnemonic`
- [ ] L515 `gtk_radio_button_new_from_widget`
- [ ] L534 `gtk_radio_button_new_with_label_from_widget`
- [ ] L556 `gtk_radio_button_new_with_mnemonic_from_widget`
- [ ] L578 `gtk_radio_button_get_group`
- [ ] L587 `gtk_radio_button_destroy`
- [ ] L624 `gtk_radio_button_focus`
- [ ] L730 `gtk_radio_button_clicked`


#### gtk/gtkrange.c (114 definitions)

- [ ] L315 `gtk_range_class_init`
- [ ] L665 `gtk_range_sync_orientation`
- [ ] L676 `gtk_range_set_property`
- [ ] L726 `gtk_range_get_property`
- [ ] L770 `gtk_range_init`
- [ ] L868 `gtk_range_get_adjustment`
- [ ] L896 `gtk_range_set_adjustment`
- [ ] L939 `should_invert`
- [ ] L953 `should_invert_move`
- [ ] L971 `update_highlight_position`
- [ ] L991 `update_fill_position`
- [ ] L1011 `update_stepper_state`
- [ ] L1046 `update_steppers_state`
- [ ] L1071 `gtk_range_set_inverted`
- [ ] L1105 `gtk_range_get_inverted`
- [ ] L1125 `gtk_range_set_flippable`
- [ ] L1157 `gtk_range_get_flippable`
- [ ] L1165 `gtk_range_set_slider_use_min_size`
- [ ] L1190 `gtk_range_set_slider_size_fixed`
- [ ] L1221 `gtk_range_get_slider_size_fixed`
- [ ] L1243 `gtk_range_set_min_slider_size`
- [ ] L1277 `gtk_range_get_min_slider_size`
- [ ] L1285 `measure_one_gadget`
- [ ] L1312 `gtk_range_get_range_rect`
- [ ] L1341 `gtk_range_get_slider_range`
- [ ] L1381 `gtk_range_set_lower_stepper_sensitivity`
- [ ] L1412 `gtk_range_get_lower_stepper_sensitivity`
- [ ] L1430 `gtk_range_set_upper_stepper_sensitivity`
- [ ] L1461 `gtk_range_get_upper_stepper_sensitivity`
- [ ] L1480 `gtk_range_set_increments`
- [ ] L1510 `gtk_range_set_range`
- [ ] L1549 `gtk_range_set_value`
- [ ] L1574 `gtk_range_get_value`
- [ ] L1593 `gtk_range_set_show_fill_level`
- [ ] L1642 `gtk_range_get_show_fill_level`
- [ ] L1661 `gtk_range_set_restrict_to_fill_level`
- [ ] L1692 `gtk_range_get_restrict_to_fill_level`
- [ ] L1725 `gtk_range_set_fill_level`
- [ ] L1758 `gtk_range_get_fill_level`
- [ ] L1766 `gtk_range_destroy`
- [ ] L1798 `gtk_range_finalize`
- [ ] L1822 `gtk_range_measure_trough`
- [ ] L1863 `gtk_range_measure`
- [ ] L1901 `gtk_range_size_request`
- [ ] L1926 `gtk_range_get_preferred_width`
- [ ] L1935 `gtk_range_get_preferred_height`
- [ ] L1944 `gtk_range_allocate_trough`
- [ ] L2068 `clamp_dimensions`
- [ ] L2151 `gtk_range_allocate`
- [ ] L2191 `gtk_range_size_allocate`
- [ ] L2213 `gtk_range_realize`
- [ ] L2253 `gtk_range_unrealize`
- [ ] L2268 `gtk_range_map`
- [ ] L2279 `gtk_range_unmap`
- [ ] L2292 `update_slider_state`
- [ ] L2312 `update_trough_state`
- [ ] L2338 `gtk_range_direction_changed`
- [ ] L2350 `gtk_range_state_flags_changed`
- [ ] L2363 `gtk_range_render_trough`
- [ ] L2393 `gtk_range_render`
- [ ] L2414 `gtk_range_draw`
- [ ] L2426 `range_grab_add`
- [ ] L2452 `update_zoom_state`
- [ ] L2468 `range_grab_remove`
- [ ] L2492 `range_get_scroll_for_grab`
- [ ] L2557 `coord_to_value`
- [ ] L2600 `gtk_range_key_press`
- [ ] L2640 `update_initial_slider_position`
- [ ] L2660 `gtk_range_long_press_gesture_pressed`
- [ ] L2680 `gtk_range_multipress_gesture_pressed`
- [ ] L2839 `gtk_range_multipress_gesture_released`
- [ ] L2855 `update_slider_position`
- [ ] L2930 `remove_autoscroll`
- [ ] L2946 `autoscroll_cb`
- [ ] L3018 `add_autoscroll`
- [ ] L3031 `stop_scrolling`
- [ ] L3050 `_gtk_range_get_wheel_delta`
- [ ] L3118 `gtk_range_scroll_event`
- [ ] L3134 `update_autoscroll_mode`
- [ ] L3171 `gtk_range_drag_gesture_update`
- [ ] L3193 `gtk_range_drag_gesture_begin`
- [ ] L3205 `gtk_range_event`
- [ ] L3229 `gtk_range_adjustment_changed`
- [ ] L3247 `gtk_range_adjustment_value_changed`
- [ ] L3273 `apply_marks`
- [ ] L3294 `step_back`
- [ ] L3307 `step_forward`
- [ ] L3321 `page_back`
- [ ] L3334 `page_forward`
- [ ] L3347 `scroll_begin`
- [ ] L3358 `scroll_end`
- [ ] L3370 `gtk_range_scroll`
- [ ] L3470 `gtk_range_move_slider`
- [ ] L3478 `rectangle_contains_point`
- [ ] L3488 `gtk_range_update_mouse_location`
- [ ] L3550 `gtk_range_compute_slider_position`
- [ ] L3674 `gtk_range_calc_slider`
- [ ] L3696 `gtk_range_calc_stepper_sensitivity`
- [ ] L3756 `gtk_range_calc_marks`
- [ ] L3774 `gtk_range_real_change_value`
- [ ] L3818 `second_timeout`
- [ ] L3829 `initial_timeout`
- [ ] L3842 `gtk_range_add_step_timer`
- [ ] L3862 `gtk_range_remove_step_timer`
- [ ] L3878 `_gtk_range_set_has_origin`
- [ ] L3905 `_gtk_range_get_has_origin`
- [ ] L3911 `_gtk_range_set_stop_values`
- [ ] L3933 `_gtk_range_get_stop_positions`
- [ ] L3957 `gtk_range_set_round_digits`
- [ ] L3982 `gtk_range_get_round_digits`
- [ ] L3990 `sync_stepper_gadget`
- [ ] L4037 `_gtk_range_set_steppers`
- [ ] L4077 `gtk_range_get_slider_gadget`
- [ ] L4083 `gtk_range_get_gadget`


#### gtk/gtkrevealer.c (33 definitions)

- [ ] L123 `gtk_revealer_get_padding`
- [ ] L137 `gtk_revealer_init`
- [ ] L150 `gtk_revealer_finalize`
- [ ] L163 `gtk_revealer_get_property`
- [ ] L191 `gtk_revealer_set_property`
- [ ] L216 `gtk_revealer_class_init`
- [ ] L283 `gtk_revealer_new`
- [ ] L289 `effective_transition`
- [ ] L305 `gtk_revealer_get_child_allocation`
- [ ] L345 `gtk_revealer_real_realize`
- [ ] L416 `gtk_revealer_real_unrealize`
- [ ] L429 `gtk_revealer_real_add`
- [ ] L444 `gtk_revealer_real_size_allocate`
- [ ] L534 `gtk_revealer_set_position`
- [ ] L572 `gtk_revealer_animate_cb`
- [ ] L596 `gtk_revealer_start_animation`
- [ ] L631 `gtk_revealer_stop_animation`
- [ ] L644 `gtk_revealer_real_map`
- [ ] L662 `gtk_revealer_real_unmap`
- [ ] L672 `gtk_revealer_real_draw`
- [ ] L697 `gtk_revealer_set_reveal_child`
- [ ] L725 `gtk_revealer_get_reveal_child`
- [ ] L746 `gtk_revealer_get_child_revealed`
- [ ] L765 `set_height_with_paddings`
- [ ] L798 `gtk_revealer_real_get_preferred_height`
- [ ] L813 `gtk_revealer_real_get_preferred_height_for_width`
- [ ] L829 `set_width_with_paddings`
- [ ] L862 `gtk_revealer_real_get_preferred_width`
- [ ] L876 `gtk_revealer_real_get_preferred_width_for_height`
- [ ] L903 `gtk_revealer_get_transition_duration`
- [ ] L922 `gtk_revealer_set_transition_duration`
- [ ] L948 `gtk_revealer_get_transition_type`
- [ ] L969 `gtk_revealer_set_transition_type`


#### gtk/gtkscale.c (57 definitions)

- [ ] L240 `compare_marks`
- [ ] L254 `gtk_scale_notify`
- [ ] L287 `gtk_scale_allocate_value`
- [ ] L379 `gtk_scale_allocate_mark`
- [ ] L454 `find_next_pos`
- [ ] L479 `gtk_scale_allocate_marks`
- [ ] L595 `gtk_scale_size_allocate`
- [ ] L702 `gtk_scale_class_init`
- [ ] L952 `gtk_scale_init`
- [ ] L977 `gtk_scale_set_property`
- [ ] L1007 `gtk_scale_get_property`
- [ ] L1048 `gtk_scale_new`
- [ ] L1082 `gtk_scale_new_with_range`
- [ ] L1131 `gtk_scale_set_digits`
- [ ] L1166 `gtk_scale_get_digits`
- [ ] L1174 `gtk_scale_render_value`
- [ ] L1199 `gtk_css_node_update_layout_attributes`
- [ ] L1220 `gtk_scale_measure_value`
- [ ] L1276 `update_value_position`
- [ ] L1304 `gtk_scale_set_draw_value`
- [ ] L1369 `gtk_scale_get_draw_value`
- [ ] L1388 `gtk_scale_set_has_origin`
- [ ] L1416 `gtk_scale_get_has_origin`
- [ ] L1431 `gtk_scale_set_value_pos`
- [ ] L1465 `gtk_scale_get_value_pos`
- [ ] L1473 `gtk_scale_get_range_border`
- [ ] L1570 `gtk_scale_get_range_size_request`
- [ ] L1591 `gtk_scale_value_style_changed`
- [ ] L1605 `gtk_scale_mark_style_changed`
- [ ] L1625 `gtk_scale_screen_changed`
- [ ] L1633 `gtk_scale_measure_mark_label`
- [ ] L1664 `gtk_scale_measure_mark`
- [ ] L1694 `gtk_scale_measure_marks`
- [ ] L1739 `gtk_scale_get_preferred_width`
- [ ] L1771 `gtk_scale_get_preferred_height`
- [ ] L1803 `gtk_scale_render_mark_indicator`
- [ ] L1834 `gtk_scale_render_mark_label`
- [ ] L1858 `gtk_scale_render_mark`
- [ ] L1876 `gtk_scale_render_marks`
- [ ] L1904 `gtk_scale_draw`
- [ ] L1924 `gtk_scale_real_get_layout_offsets`
- [ ] L1946 `weed_out_neg_zero`
- [ ] L1966 `gtk_scale_format_value`
- [ ] L1983 `gtk_scale_finalize`
- [ ] L2012 `gtk_scale_get_layout`
- [ ] L2073 `gtk_scale_get_layout_offsets`
- [ ] L2093 `gtk_scale_clear_value_layout`
- [ ] L2099 `gtk_scale_mark_free`
- [ ] L2116 `gtk_scale_clear_mark_layouts`
- [ ] L2136 `gtk_scale_clear_marks`
- [ ] L2189 `gtk_scale_add_mark`
- [ ] L2342 `gtk_scale_buildable_interface_init`
- [ ] L2366 `mark_data_free`
- [ ] L2374 `marks_start_element`
- [ ] L2465 `marks_text`
- [ ] L2490 `gtk_scale_buildable_custom_tag_start`
- [ ] L2520 `gtk_scale_buildable_custom_finished`


#### gtk/gtkscrolledwindow.c (125 definitions)

- [ ] L421 `add_scroll_binding`
- [ ] L440 `add_tab_bindings`
- [ ] L453 `gtk_scrolled_window_leave_notify`
- [ ] L468 `update_scrollbar_positions`
- [ ] L513 `gtk_scrolled_window_direction_changed`
- [ ] L524 `gtk_scrolled_window_class_init`
- [ ] L904 `may_hscroll`
- [ ] L912 `may_vscroll`
- [ ] L920 `policy_may_be_visible`
- [ ] L926 `scrolled_window_drag_begin_cb`
- [ ] L957 `gtk_scrolled_window_invalidate_overshoot`
- [ ] L1000 `scrolled_window_drag_update_cb`
- [ ] L1041 `scrolled_window_drag_end_cb`
- [ ] L1052 `gtk_scrolled_window_decelerate`
- [ ] L1077 `scrolled_window_swipe_cb`
- [ ] L1085 `scrolled_window_long_press_cb`
- [ ] L1098 `scrolled_window_long_press_cancelled_cb`
- [ ] L1118 `gtk_scrolled_window_check_attach_pan_gesture`
- [ ] L1143 `indicator_set_over`
- [ ] L1169 `translate_to_widget`
- [ ] L1206 `event_close_to_indicator`
- [ ] L1244 `enable_over_timeout_cb`
- [ ] L1253 `check_update_scrollbar_proximity`
- [ ] L1288 `get_scroll_unit`
- [ ] L1322 `scroll_history_push`
- [ ] L1361 `scroll_history_reset`
- [ ] L1373 `scroll_history_finish`
- [ ] L1417 `captured_event_cb`
- [ ] L1510 `_gtk_scrolled_window_get_scrollbar_spacing`
- [ ] L1533 `gtk_scrolled_window_allocate`
- [ ] L1804 `gtk_scrolled_window_measure`
- [ ] L1956 `gtk_scrolled_window_draw_scrollbars_junction`
- [ ] L2003 `gtk_scrolled_window_draw_overshoot`
- [ ] L2053 `gtk_scrolled_window_draw_undershoot`
- [ ] L2100 `gtk_scrolled_window_render`
- [ ] L2131 `gtk_scrolled_window_init`
- [ ] L2250 `gtk_scrolled_window_new`
- [ ] L2277 `gtk_scrolled_window_set_hadjustment`
- [ ] L2353 `gtk_scrolled_window_set_vadjustment`
- [ ] L2432 `gtk_scrolled_window_get_hadjustment`
- [ ] L2453 `gtk_scrolled_window_get_vadjustment`
- [ ] L2475 `gtk_scrolled_window_get_hscrollbar`
- [ ] L2493 `gtk_scrolled_window_get_vscrollbar`
- [ ] L2516 `gtk_scrolled_window_set_policy`
- [ ] L2552 `gtk_scrolled_window_get_policy`
- [ ] L2569 `gtk_scrolled_window_set_placement_internal`
- [ ] L2602 `gtk_scrolled_window_set_placement`
- [ ] L2623 `gtk_scrolled_window_get_placement`
- [ ] L2644 `gtk_scrolled_window_unset_placement`
- [ ] L2660 `gtk_scrolled_window_set_shadow_type`
- [ ] L2700 `gtk_scrolled_window_get_shadow_type`
- [ ] L2719 `gtk_scrolled_window_set_kinetic_scrolling`
- [ ] L2758 `gtk_scrolled_window_get_kinetic_scrolling`
- [ ] L2785 `gtk_scrolled_window_set_capture_button_press`
- [ ] L2805 `gtk_scrolled_window_get_capture_button_press`
- [ ] L2813 `gtk_scrolled_window_destroy`
- [ ] L2868 `gtk_scrolled_window_finalize`
- [ ] L2884 `gtk_scrolled_window_set_property`
- [ ] L2962 `gtk_scrolled_window_get_property`
- [ ] L3026 `gtk_scrolled_window_inner_allocation`
- [ ] L3044 `gtk_scrolled_window_draw`
- [ ] L3056 `gtk_scrolled_window_forall`
- [ ] L3081 `gtk_scrolled_window_scroll_child`
- [ ] L3187 `gtk_scrolled_window_move_focus_out`
- [ ] L3210 `gtk_scrolled_window_relative_allocation`
- [ ] L3268 `_gtk_scrolled_window_get_overshoot`
- [ ] L3312 `gtk_scrolled_window_allocate_child`
- [ ] L3331 `gtk_scrolled_window_allocate_scrollbar`
- [ ] L3401 `gtk_scrolled_window_size_allocate`
- [ ] L3431 `clear_scroll_window`
- [ ] L3439 `finalize_scroll_window`
- [ ] L3446 `install_scroll_cursor`
- [ ] L3470 `uninstall_scroll_cursor`
- [ ] L3483 `start_scroll_deceleration_cb`
- [ ] L3501 `gtk_scrolled_window_scroll_event`
- [ ] L3655 `_gtk_scrolled_window_set_adjustment_value`
- [ ] L3704 `scrolled_window_deceleration_cb`
- [ ] L3753 `gtk_scrolled_window_cancel_deceleration`
- [ ] L3766 `kinetic_scroll_stop_notify`
- [ ] L3773 `gtk_scrolled_window_accumulate_velocity`
- [ ] L3793 `gtk_scrolled_window_start_deceleration`
- [ ] L3861 `gtk_scrolled_window_focus`
- [ ] L3900 `gtk_scrolled_window_adjustment_changed`
- [ ] L3979 `maybe_emit_edge_reached`
- [ ] L4014 `gtk_scrolled_window_adjustment_value_changed`
- [ ] L4034 `gtk_scrolled_window_add`
- [ ] L4085 `gtk_scrolled_window_remove`
- [ ] L4151 `gtk_scrolled_window_add_with_viewport`
- [ ] L4189 `gtk_scrolled_window_get_preferred_width`
- [ ] L4201 `gtk_scrolled_window_get_preferred_height`
- [ ] L4213 `gtk_scrolled_window_get_preferred_height_for_width`
- [ ] L4222 `gtk_scrolled_window_get_preferred_width_for_height`
- [ ] L4231 `gtk_widget_should_animate`
- [ ] L4240 `gtk_scrolled_window_update_animating`
- [ ] L4260 `gtk_scrolled_window_map`
- [ ] L4271 `gtk_scrolled_window_unmap`
- [ ] L4284 `create_indicator_window`
- [ ] L4322 `indicator_set_fade`
- [ ] L4353 `indicator_fade_cb`
- [ ] L4377 `indicator_start_fade`
- [ ] L4400 `indicator_stop_fade`
- [ ] L4422 `maybe_hide_indicator`
- [ ] L4434 `indicator_value_changed`
- [ ] L4442 `setup_indicator`
- [ ] L4473 `remove_indicator`
- [ ] L4523 `gtk_scrolled_window_sync_use_indicators`
- [ ] L4540 `gtk_scrolled_window_update_use_indicators`
- [ ] L4566 `gtk_scrolled_window_realize`
- [ ] L4606 `indicator_reset`
- [ ] L4641 `gtk_scrolled_window_unrealize`
- [ ] L4658 `gtk_scrolled_window_grab_notify`
- [ ] L4686 `gtk_scrolled_window_get_min_content_width`
- [ ] L4708 `gtk_scrolled_window_set_min_content_width`
- [ ] L4740 `gtk_scrolled_window_get_min_content_height`
- [ ] L4762 `gtk_scrolled_window_set_min_content_height`
- [ ] L4793 `gtk_scrolled_window_set_overlay_scrolling`
- [ ] L4823 `gtk_scrolled_window_get_overlay_scrolling`
- [ ] L4845 `gtk_scrolled_window_set_max_content_width`
- [ ] L4875 `gtk_scrolled_window_get_max_content_width`
- [ ] L4897 `gtk_scrolled_window_set_max_content_height`
- [ ] L4927 `gtk_scrolled_window_get_max_content_height`
- [ ] L4945 `gtk_scrolled_window_set_propagate_natural_width`
- [ ] L4976 `gtk_scrolled_window_get_propagate_natural_width`
- [ ] L4994 `gtk_scrolled_window_set_propagate_natural_height`
- [ ] L5025 `gtk_scrolled_window_get_propagate_natural_height`


#### gtk/gtksearchentry.c (14 definitions)

- [ ] L107 `gtk_search_entry_preedit_changed`
- [ ] L116 `gtk_search_entry_notify`
- [ ] L129 `gtk_search_entry_finalize`
- [ ] L140 `gtk_search_entry_stop_search`
- [ ] L148 `gtk_search_entry_class_init`
- [ ] L266 `gtk_search_entry_editable_init`
- [ ] L282 `gtk_search_entry_icon_release`
- [ ] L290 `gtk_search_entry_changed_timeout_cb`
- [ ] L302 `reset_timeout`
- [ ] L315 `gtk_search_entry_changed`
- [ ] L359 `gtk_search_entry_init`
- [ ] L387 `gtk_search_entry_new`
- [ ] L393 `gtk_search_entry_is_keynav_event`
- [ ] L445 `gtk_search_entry_handle_event`


#### gtk/gtkseparator.c (10 definitions)

- [ ] L72 `gtk_separator_set_property`
- [ ] L98 `gtk_separator_get_property`
- [ ] L118 `gtk_separator_get_preferred_width`
- [ ] L130 `gtk_separator_get_preferred_height`
- [ ] L142 `gtk_separator_size_allocate`
- [ ] L158 `gtk_separator_draw`
- [ ] L167 `gtk_separator_init`
- [ ] L186 `gtk_separator_finalize`
- [ ] L197 `gtk_separator_class_init`
- [ ] L229 `gtk_separator_new`


#### gtk/gtksettings.c (64 definitions)

- [ ] L300 `gtk_settings_init`
- [ ] L377 `gtk_settings_class_init`
- [ ] L1802 `gtk_settings_provider_iface_init`
- [ ] L1807 `gtk_settings_style_provider_get_settings`
- [ ] L1813 `gtk_settings_provider_private_init`
- [ ] L1819 `gtk_settings_finalize`
- [ ] L1843 `_gtk_settings_get_style_cascade`
- [ ] L1874 `settings_init_style`
- [ ] L1915 `settings_display_closed`
- [ ] L1938 `gtk_settings_create_for_display`
- [ ] L2009 `gtk_settings_get_for_display`
- [ ] L2042 `gtk_settings_get_for_screen`
- [ ] L2059 `gtk_settings_get_default`
- [ ] L2070 `gtk_settings_set_property`
- [ ] L2083 `settings_invalidate_style`
- [ ] L2089 `settings_update_font_values`
- [ ] L2127 `gtk_settings_notify`
- [ ] L2188 `_gtk_settings_parse_convert`
- [ ] L2256 `apply_queued_setting`
- [ ] L2292 `settings_install_property_parser`
- [ ] L2367 `_gtk_rc_property_parser_from_type`
- [ ] L2390 `gtk_settings_install_property`
- [ ] L2414 `gtk_settings_install_property_parser`
- [ ] L2429 `free_value`
- [ ] L2439 `gtk_settings_set_property_value_internal`
- [ ] L2494 `gtk_settings_set_property_value`
- [ ] L2507 `_gtk_settings_set_property_value_from_rc`
- [ ] L2529 `gtk_settings_set_string_property`
- [ ] L2558 `gtk_settings_set_long_property`
- [ ] L2586 `gtk_settings_set_double_property`
- [ ] L2623 `gtk_rc_property_parse_color`
- [ ] L2667 `gtk_rc_property_parse_enum`
- [ ] L2719 `parse_flags_value`
- [ ] L2762 `gtk_rc_property_parse_flags`
- [ ] L2817 `get_braced_int`
- [ ] L2866 `gtk_rc_property_parse_requisition`
- [ ] L2908 `gtk_rc_property_parse_border`
- [ ] L2944 `_gtk_settings_handle_event`
- [ ] L2962 `reset_rc_values_foreach`
- [ ] L2974 `_gtk_settings_reset_rc_values`
- [ ] L3017 `settings_update_double_click`
- [ ] L3034 `settings_update_modules`
- [ ] L3048 `settings_update_cursor_theme`
- [ ] L3088 `settings_update_font_options`
- [ ] L3173 `settings_update_fontconfig`
- [ ] L3213 `settings_update_resolution`
- [ ] L3249 `settings_update_provider`
- [ ] L3274 `get_theme_name`
- [ ] L3317 `settings_update_theme`
- [ ] L3345 `settings_update_key_theme`
- [ ] L3364 `_gtk_settings_get_screen`
- [ ] L3370 `gvalue_free`
- [ ] L3377 `gtk_settings_load_from_key_file`
- [ ] L3514 `settings_update_xsetting`
- [ ] L3587 `settings_update_xsettings`
- [ ] L3599 `gtk_settings_get_property`
- [ ] L3622 `_gtk_settings_get_setting_source`
- [ ] L3648 `gtk_settings_reset_property`
- [ ] L3675 `gtk_settings_get_enable_animations`
- [ ] L3693 `gtk_settings_get_dnd_drag_threshold`
- [ ] L3711 `settings_update_font_name`
- [ ] L3727 `gtk_settings_get_font_family`
- [ ] L3735 `gtk_settings_get_font_size`
- [ ] L3743 `gtk_settings_get_font_size_is_absolute`


#### gtk/gtksizegroup.c (20 definitions)

- [ ] L155 `add_widget_to_closure`
- [ ] L191 `_gtk_size_group_get_widget_peers`
- [ ] L207 `queue_resize_on_group`
- [ ] L219 `gtk_size_group_class_init`
- [ ] L262 `gtk_size_group_init`
- [ ] L275 `gtk_size_group_buildable_init`
- [ ] L282 `gtk_size_group_set_property`
- [ ] L306 `gtk_size_group_get_property`
- [ ] L337 `gtk_size_group_new`
- [ ] L360 `gtk_size_group_set_mode`
- [ ] L390 `gtk_size_group_get_mode`
- [ ] L416 `gtk_size_group_set_ignore_hidden`
- [ ] L453 `gtk_size_group_get_ignore_hidden`
- [ ] L475 `gtk_size_group_add_widget`
- [ ] L508 `gtk_size_group_remove_widget`
- [ ] L541 `gtk_size_group_get_widgets`
- [ ] L553 `item_data_free`
- [ ] L568 `size_group_start_element`
- [ ] L622 `gtk_size_group_buildable_custom_tag_start`
- [ ] L651 `gtk_size_group_buildable_custom_finished`


#### gtk/gtksizerequest.c (18 definitions)

- [ ] L39 `push_recursion_check`
- [ ] L75 `pop_recursion_check`
- [ ] L86 `get_vfunc_name`
- [ ] L96 `widget_class_has_baseline_support`
- [ ] L126 `_gtk_widget_has_baseline_support`
- [ ] L136 `gtk_widget_query_size_for_orientation`
- [ ] L371 `gtk_widget_compute_size_for_orientation`
- [ ] L451 `gtk_widget_get_request_mode`
- [ ] L485 `gtk_widget_get_preferred_width`
- [ ] L520 `gtk_widget_get_preferred_height`
- [ ] L556 `gtk_widget_get_preferred_width_for_height`
- [ ] L592 `gtk_widget_get_preferred_height_for_width`
- [ ] L631 `gtk_widget_get_preferred_height_and_baseline_for_width`
- [ ] L672 `_gtk_widget_get_preferred_size_and_baseline`
- [ ] L746 `gtk_widget_get_preferred_size`
- [ ] L755 `compare_gap`
- [ ] L797 `gtk_distribute_natural_allocation`
- [ ] L857 `_gtk_widget_get_preferred_size_for_size`


#### gtk/gtkspinbutton.c (76 definitions)

- [ ] L337 `gtk_spin_button_class_init`
- [ ] L600 `gtk_spin_button_editable_init`
- [ ] L606 `gtk_spin_button_set_property`
- [ ] L659 `gtk_spin_button_get_property`
- [ ] L703 `swipe_gesture_begin`
- [ ] L722 `swipe_gesture_update`
- [ ] L733 `update_node_ordering`
- [ ] L769 `gtk_spin_button_init`
- [ ] L867 `gtk_spin_button_finalize`
- [ ] L883 `gtk_spin_button_destroy`
- [ ] L891 `gtk_spin_button_map`
- [ ] L905 `gtk_spin_button_unmap`
- [ ] L921 `gtk_spin_button_panel_at_limit`
- [ ] L941 `gtk_spin_button_panel_get_state`
- [ ] L976 `update_node_state`
- [ ] L985 `gtk_spin_button_realize`
- [ ] L1045 `gtk_spin_button_unrealize`
- [ ] L1072 `adjustment_changed_cb`
- [ ] L1083 `gtk_spin_button_unset_adjustment`
- [ ] L1100 `gtk_spin_button_set_orientation`
- [ ] L1127 `measure_string_width`
- [ ] L1139 `weed_out_neg_zero`
- [ ] L1153 `gtk_spin_button_format_for_value`
- [ ] L1163 `gtk_spin_button_get_text_width`
- [ ] L1194 `gtk_spin_button_get_preferred_width`
- [ ] L1206 `gtk_spin_button_get_preferred_height_and_baseline_for_width`
- [ ] L1221 `gtk_spin_button_get_preferred_height`
- [ ] L1229 `gtk_spin_button_size_allocate`
- [ ] L1262 `gtk_spin_button_draw`
- [ ] L1271 `gtk_spin_button_enter_notify`
- [ ] L1289 `gtk_spin_button_leave_notify`
- [ ] L1306 `gtk_spin_button_focus_out`
- [ ] L1316 `gtk_spin_button_grab_notify`
- [ ] L1329 `gtk_spin_button_state_flags_changed`
- [ ] L1347 `gtk_spin_button_scroll`
- [ ] L1372 `gtk_spin_button_stop_spinning`
- [ ] L1396 `start_spinning`
- [ ] L1421 `gtk_spin_button_button_press`
- [ ] L1459 `gtk_spin_button_button_release`
- [ ] L1503 `gtk_spin_button_motion_notify`
- [ ] L1530 `gtk_spin_button_timer`
- [ ] L1571 `gtk_spin_button_value_changed`
- [ ] L1593 `gtk_spin_button_real_change_value`
- [ ] L1691 `gtk_spin_button_key_release`
- [ ] L1705 `gtk_spin_button_snap`
- [ ] L1726 `gtk_spin_button_activate`
- [ ] L1736 `gtk_spin_button_insert_text`
- [ ] L1844 `gtk_spin_button_real_spin`
- [ ] L1897 `gtk_spin_button_default_input`
- [ ] L1939 `gtk_spin_button_default_output`
- [ ] L1971 `gtk_spin_button_configure`
- [ ] L2035 `gtk_spin_button_new`
- [ ] L2070 `gtk_spin_button_new_with_range`
- [ ] L2108 `gtk_spin_button_set_adjustment`
- [ ] L2135 `gtk_spin_button_get_adjustment`
- [ ] L2151 `gtk_spin_button_set_digits`
- [ ] L2180 `gtk_spin_button_get_digits`
- [ ] L2197 `gtk_spin_button_set_increments`
- [ ] L2226 `gtk_spin_button_get_increments`
- [ ] L2254 `gtk_spin_button_set_range`
- [ ] L2283 `gtk_spin_button_get_range`
- [ ] L2308 `gtk_spin_button_get_value`
- [ ] L2324 `gtk_spin_button_get_value_as_int`
- [ ] L2348 `gtk_spin_button_set_value`
- [ ] L2378 `gtk_spin_button_set_update_policy`
- [ ] L2404 `gtk_spin_button_get_update_policy`
- [ ] L2420 `gtk_spin_button_set_numeric`
- [ ] L2452 `gtk_spin_button_get_numeric`
- [ ] L2469 `gtk_spin_button_set_wrap`
- [ ] L2500 `gtk_spin_button_get_wrap`
- [ ] L2517 `gtk_spin_button_set_snap_to_ticks`
- [ ] L2549 `gtk_spin_button_get_snap_to_ticks`
- [ ] L2566 `gtk_spin_button_spin`
- [ ] L2644 `gtk_spin_button_update`
- [ ] L2690 `_gtk_spin_button_get_panels`
- [ ] L2702 `gtk_spin_button_direction_changed`


#### gtk/gtkstack.c (69 definitions)

- [ ] L223 `gtk_stack_dispose`
- [ ] L234 `gtk_stack_finalize`
- [ ] L250 `gtk_stack_get_property`
- [ ] L293 `gtk_stack_set_property`
- [ ] L333 `gtk_stack_realize`
- [ ] L390 `gtk_stack_unrealize`
- [ ] L406 `gtk_stack_map`
- [ ] L417 `gtk_stack_unmap`
- [ ] L428 `gtk_stack_class_init`
- [ ] L576 `gtk_stack_new`
- [ ] L582 `find_child_info_for_widget`
- [ ] L600 `reorder_child`
- [ ] L652 `gtk_stack_get_child_property`
- [ ] L698 `gtk_stack_set_child_property`
- [ ] L773 `is_left_transition`
- [ ] L780 `is_right_transition`
- [ ] L787 `is_up_transition`
- [ ] L794 `is_down_transition`
- [ ] L802 `is_window_moving_transition`
- [ ] L817 `is_direction_dependent_transition`
- [ ] L831 `get_simple_transition_type`
- [ ] L854 `get_bin_window_x`
- [ ] L872 `get_bin_window_y`
- [ ] L890 `gtk_stack_progress_updated`
- [ ] L925 `gtk_stack_transition_cb`
- [ ] L956 `gtk_stack_schedule_ticks`
- [ ] L969 `gtk_stack_unschedule_ticks`
- [ ] L982 `effective_transition_type`
- [ ] L1009 `gtk_stack_start_transition`
- [ ] L1041 `set_visible_child`
- [ ] L1176 `stack_child_visibility_notify_cb`
- [ ] L1216 `gtk_stack_add_titled`
- [ ] L1243 `gtk_stack_add_named`
- [ ] L1257 `gtk_stack_add`
- [ ] L1299 `gtk_stack_remove`
- [ ] L1357 `gtk_stack_get_child_by_name`
- [ ] L1394 `gtk_stack_set_homogeneous`
- [ ] L1439 `gtk_stack_get_homogeneous`
- [ ] L1461 `gtk_stack_set_hhomogeneous`
- [ ] L1493 `gtk_stack_get_hhomogeneous`
- [ ] L1515 `gtk_stack_set_vhomogeneous`
- [ ] L1547 `gtk_stack_get_vhomogeneous`
- [ ] L1568 `gtk_stack_get_transition_duration`
- [ ] L1588 `gtk_stack_set_transition_duration`
- [ ] L1615 `gtk_stack_get_transition_type`
- [ ] L1640 `gtk_stack_set_transition_type`
- [ ] L1667 `gtk_stack_get_transition_running`
- [ ] L1690 `gtk_stack_set_interpolate_size`
- [ ] L1718 `gtk_stack_get_interpolate_size`
- [ ] L1740 `gtk_stack_get_visible_child`
- [ ] L1761 `gtk_stack_get_visible_child_name`
- [ ] L1792 `gtk_stack_set_visible_child`
- [ ] L1834 `gtk_stack_set_visible_child_name`
- [ ] L1859 `gtk_stack_set_visible_child_full`
- [ ] L1895 `gtk_stack_forall`
- [ ] L1916 `gtk_stack_compute_expand`
- [ ] L1951 `gtk_stack_draw_crossfade`
- [ ] L1986 `gtk_stack_draw_under`
- [ ] L2044 `gtk_stack_draw_slide`
- [ ] L2113 `gtk_stack_draw`
- [ ] L2125 `gtk_stack_render`
- [ ] L2216 `gtk_stack_size_allocate`
- [ ] L2234 `gtk_stack_allocate`
- [ ] L2304 `gtk_stack_get_preferred_width`
- [ ] L2319 `gtk_stack_get_preferred_width_for_height`
- [ ] L2335 `gtk_stack_get_preferred_height`
- [ ] L2350 `gtk_stack_get_preferred_height_for_width`
- [ ] L2368 `gtk_stack_measure`
- [ ] L2438 `gtk_stack_init`


#### gtk/gtkstackswitcher.c (30 definitions)

- [ ] L82 `gtk_stack_switcher_init`
- [ ] L106 `on_button_clicked`
- [ ] L122 `rebuild_child`
- [ ] L165 `update_needs_attention`
- [ ] L184 `update_button`
- [ ] L210 `on_title_icon_visible_updated`
- [ ] L224 `on_position_updated`
- [ ] L244 `on_needs_attention_updated`
- [ ] L258 `remove_switch_timer`
- [ ] L272 `gtk_stack_switcher_switch_timeout`
- [ ] L292 `gtk_stack_switcher_drag_motion`
- [ ] L344 `gtk_stack_switcher_drag_leave`
- [ ] L354 `add_child`
- [ ] L391 `remove_child`
- [ ] L409 `populate_switcher`
- [ ] L428 `clear_switcher`
- [ ] L437 `on_child_changed`
- [ ] L458 `on_stack_child_added`
- [ ] L466 `on_stack_child_removed`
- [ ] L474 `disconnect_stack_signals`
- [ ] L486 `connect_stack_signals`
- [ ] L511 `gtk_stack_switcher_set_stack`
- [ ] L555 `gtk_stack_switcher_get_stack`
- [ ] L565 `gtk_stack_switcher_set_icon_size`
- [ ] L589 `gtk_stack_switcher_get_property`
- [ ] L615 `gtk_stack_switcher_set_property`
- [ ] L639 `gtk_stack_switcher_dispose`
- [ ] L650 `gtk_stack_switcher_finalize`
- [ ] L663 `gtk_stack_switcher_class_init`
- [ ] L714 `gtk_stack_switcher_new`


#### gtk/gtkstylecontext.c (98 definitions)

- [ ] L182 `gtk_style_context_real_changed`
- [ ] L195 `gtk_style_context_class_init`
- [ ] L268 `gtk_style_context_clear_property_cache`
- [ ] L285 `gtk_style_context_pop_style_node`
- [ ] L299 `gtk_style_context_cascade_changed`
- [ ] L306 `gtk_style_context_set_cascade`
- [ ] L339 `gtk_style_context_init`
- [ ] L361 `gtk_style_context_clear_parent`
- [ ] L370 `gtk_style_context_finalize`
- [ ] L393 `gtk_style_context_impl_set_property`
- [ ] L423 `gtk_style_context_impl_get_property`
- [ ] L459 `gtk_style_context_is_saved`
- [ ] L465 `gtk_style_context_get_root`
- [ ] L476 `gtk_style_context_get_style_provider`
- [ ] L482 `gtk_style_context_has_custom_cascade`
- [ ] L491 `gtk_style_context_lookup_style`
- [ ] L498 `gtk_style_context_get_node`
- [ ] L504 `gtk_style_context_push_state`
- [ ] L541 `gtk_style_context_pop_state`
- [ ] L562 `gtk_style_context_new`
- [ ] L568 `gtk_style_context_new_for_node`
- [ ] L603 `gtk_style_context_add_provider`
- [ ] L642 `gtk_style_context_remove_provider`
- [ ] L668 `gtk_style_context_reset_widgets`
- [ ] L709 `gtk_style_context_add_provider_for_screen`
- [ ] L733 `gtk_style_context_remove_provider_for_screen`
- [ ] L768 `gtk_style_context_get_section`
- [ ] L786 `gtk_style_context_query_func`
- [ ] L816 `gtk_style_context_get_property`
- [ ] L861 `gtk_style_context_get_valist`
- [ ] L932 `gtk_style_context_get`
- [ ] L953 `gtk_style_context_set_id`
- [ ] L970 `gtk_style_context_get_id`
- [ ] L987 `gtk_style_context_set_state`
- [ ] L1019 `gtk_style_context_get_state`
- [ ] L1036 `gtk_style_context_set_scale`
- [ ] L1073 `gtk_style_context_get_scale`
- [ ] L1102 `gtk_style_context_state_is_running`
- [ ] L1127 `gtk_style_context_set_path`
- [ ] L1166 `gtk_style_context_get_path`
- [ ] L1187 `gtk_style_context_set_parent`
- [ ] L1233 `gtk_style_context_get_parent`
- [ ] L1257 `gtk_style_context_save_to_node`
- [ ] L1272 `gtk_style_context_save_named`
- [ ] L1311 `gtk_style_context_save`
- [ ] L1328 `gtk_style_context_restore`
- [ ] L1366 `gtk_style_context_add_class`
- [ ] L1389 `gtk_style_context_remove_class`
- [ ] L1417 `gtk_style_context_has_class`
- [ ] L1446 `gtk_style_context_list_classes`
- [ ] L1477 `gtk_style_context_list_regions`
- [ ] L1491 `_gtk_style_context_check_region_name`
- [ ] L1544 `gtk_style_context_add_region`
- [ ] L1571 `gtk_style_context_remove_region`
- [ ] L1603 `gtk_style_context_has_region`
- [ ] L1623 `style_property_values_cmp`
- [ ] L1639 `_gtk_style_context_peek_property`
- [ ] L1648 `_gtk_style_context_peek_style_property`
- [ ] L1758 `gtk_style_context_get_style_property`
- [ ] L1844 `gtk_style_context_get_style_valist`
- [ ] L1938 `gtk_style_context_get_style`
- [ ] L1963 `gtk_style_context_lookup_icon_set`
- [ ] L1997 `gtk_style_context_set_screen`
- [ ] L2036 `gtk_style_context_get_screen`
- [ ] L2059 `gtk_style_context_set_frame_clock`
- [ ] L2081 `gtk_style_context_get_frame_clock`
- [ ] L2106 `gtk_style_context_set_direction`
- [ ] L2149 `gtk_style_context_get_direction`
- [ ] L2184 `gtk_style_context_set_junction_sides`
- [ ] L2203 `gtk_style_context_get_junction_sides`
- [ ] L2211 `_gtk_style_context_resolve_color`
- [ ] L2244 `gtk_style_context_lookup_color`
- [ ] L2317 `gtk_style_context_notify_state_change`
- [ ] L2349 `gtk_style_context_cancel_animations`
- [ ] L2373 `gtk_style_context_scroll_animations`
- [ ] L2402 `gtk_style_context_push_animatable_region`
- [ ] L2421 `gtk_style_context_pop_animatable_region`
- [ ] L2429 `gtk_style_context_validate`
- [ ] L2467 `gtk_style_context_invalidate`
- [ ] L2491 `gtk_style_context_set_background`
- [ ] L2536 `gtk_style_context_get_color`
- [ ] L2576 `gtk_style_context_get_background_color`
- [ ] L2607 `gtk_style_context_get_border_color`
- [ ] L2639 `gtk_style_context_get_border`
- [ ] L2679 `gtk_style_context_get_padding`
- [ ] L2719 `gtk_style_context_get_margin`
- [ ] L2765 `gtk_style_context_get_font`
- [ ] L2806 `_gtk_style_context_get_cursor_color`
- [ ] L2828 `draw_insertion_cursor`
- [ ] L2914 `gtk_render_insertion_cursor`
- [ ] L3016 `gtk_draw_insertion_cursor`
- [ ] L3067 `gtk_style_context_get_change`
- [ ] L3078 `_gtk_style_context_get_icon_extents`
- [ ] L3100 `_gtk_style_context_get_pango_attributes`
- [ ] L3106 `add_attribute`
- [ ] L3134 `_gtk_style_context_get_attributes`
- [ ] L3163 `gtk_gradient_resolve_for_context`
- [ ] L3209 `gtk_style_context_to_string`


#### gtk/gtkswitch.c (46 definitions)

- [ ] L139 `gtk_switch_end_toggle_animation`
- [ ] L151 `gtk_switch_on_frame_clock_update`
- [ ] L181 `gtk_switch_begin_toggle_animation`
- [ ] L200 `gtk_switch_multipress_gesture_pressed`
- [ ] L222 `gtk_switch_multipress_gesture_released`
- [ ] L241 `gtk_switch_pan_gesture_pan`
- [ ] L269 `gtk_switch_pan_gesture_drag_end`
- [ ] L301 `gtk_switch_enter`
- [ ] L316 `gtk_switch_leave`
- [ ] L331 `gtk_switch_activate`
- [ ] L337 `gtk_switch_get_slider_size`
- [ ] L372 `gtk_switch_get_content_size`
- [ ] L422 `gtk_switch_get_preferred_width`
- [ ] L434 `gtk_switch_get_preferred_height`
- [ ] L446 `gtk_switch_allocate_contents`
- [ ] L497 `gtk_switch_size_allocate`
- [ ] L513 `gtk_switch_realize`
- [ ] L550 `gtk_switch_unrealize`
- [ ] L565 `gtk_switch_map`
- [ ] L576 `gtk_switch_unmap`
- [ ] L587 `gtk_switch_render_slider`
- [ ] L599 `gtk_switch_render_trough`
- [ ] L618 `gtk_switch_draw`
- [ ] L627 `gtk_switch_state_flags_changed`
- [ ] L642 `gtk_switch_set_related_action`
- [ ] L658 `gtk_switch_set_use_action_appearance`
- [ ] L674 `gtk_switch_set_action_name`
- [ ] L686 `gtk_switch_set_action_target_value`
- [ ] L698 `gtk_switch_get_action_name`
- [ ] L706 `gtk_switch_get_action_target_value`
- [ ] L714 `gtk_switch_actionable_iface_init`
- [ ] L723 `gtk_switch_set_property`
- [ ] L762 `gtk_switch_get_property`
- [ ] L801 `gtk_switch_dispose`
- [ ] L822 `gtk_switch_finalize`
- [ ] L836 `state_set`
- [ ] L852 `gtk_switch_class_init`
- [ ] L1018 `gtk_switch_init`
- [ ] L1093 `gtk_switch_new`
- [ ] L1108 `gtk_switch_set_active`
- [ ] L1155 `gtk_switch_get_active`
- [ ] L1178 `gtk_switch_set_state`
- [ ] L1215 `gtk_switch_get_state`
- [ ] L1223 `gtk_switch_update`
- [ ] L1251 `gtk_switch_sync_action_properties`
- [ ] L1274 `gtk_switch_activatable_interface_init`


#### gtk/gtktextbtree.c (156 definitions)

- [ ] L354 `segments_changed`
- [ ] L360 `chars_changed`
- [ ] L370 `_gtk_text_btree_new`
- [ ] L491 `_gtk_text_btree_ref`
- [ ] L500 `_gtk_text_btree_unref`
- [ ] L537 `_gtk_text_btree_get_buffer`
- [ ] L543 `_gtk_text_btree_get_chars_changed_stamp`
- [ ] L549 `_gtk_text_btree_get_segments_changed_stamp`
- [ ] L555 `_gtk_text_btree_segments_changed`
- [ ] L573 `gtk_text_btree_resolve_bidi`
- [ ] L733 `_gtk_text_btree_delete`
- [ ] L1096 `_gtk_text_btree_insert`
- [ ] L1264 `insert_pixbuf_or_widget_segment`
- [ ] L1307 `_gtk_text_btree_insert_pixbuf`
- [ ] L1318 `_gtk_text_btree_insert_child_anchor`
- [ ] L1346 `_gtk_text_btree_unregister_child_anchor`
- [ ] L1361 `find_line_by_y`
- [ ] L1427 `_gtk_text_btree_find_line_by_y`
- [ ] L1452 `find_line_top_in_line_list`
- [ ] L1479 `_gtk_text_btree_find_line_top`
- [ ] L1550 `_gtk_text_btree_add_view`
- [ ] L1592 `_gtk_text_btree_remove_view`
- [ ] L1638 `_gtk_text_btree_invalidate_region`
- [ ] L1659 `_gtk_text_btree_get_view_size`
- [ ] L1682 `iter_stack_new`
- [ ] L1693 `iter_stack_push`
- [ ] L1707 `iter_stack_pop`
- [ ] L1721 `iter_stack_free`
- [ ] L1728 `iter_stack_invert`
- [ ] L1749 `queue_tag_redisplay`
- [ ] L1769 `_gtk_text_btree_tag`
- [ ] L2033 `get_line_internal`
- [ ] L2102 `_gtk_text_btree_get_end_iter_line`
- [ ] L2111 `_gtk_text_btree_get_line`
- [ ] L2119 `_gtk_text_btree_get_line_no_last`
- [ ] L2127 `_gtk_text_btree_get_line_at_char`
- [ ] L2214 `_gtk_text_btree_get_tags`
- [ ] L2329 `copy_segment`
- [ ] L2411 `_gtk_text_btree_get_text`
- [ ] L2457 `_gtk_text_btree_line_count`
- [ ] L2465 `_gtk_text_btree_char_count`
- [ ] L2475 `_gtk_text_btree_char_is_invisible`
- [ ] L2629 `redisplay_region`
- [ ] L2682 `redisplay_mark`
- [ ] L2701 `redisplay_mark_if_visible`
- [ ] L2710 `ensure_not_off_end`
- [ ] L2719 `real_set_mark`
- [ ] L2848 `_gtk_text_btree_set_mark`
- [ ] L2865 `_gtk_text_btree_get_selection_bounds`
- [ ] L2901 `_gtk_text_btree_place_cursor`
- [ ] L2908 `_gtk_text_btree_select_range`
- [ ] L2938 `_gtk_text_btree_remove_mark_by_name`
- [ ] L2953 `_gtk_text_btree_release_mark_segment`
- [ ] L2970 `_gtk_text_btree_remove_mark`
- [ ] L2993 `_gtk_text_btree_mark_is_insert`
- [ ] L3000 `_gtk_text_btree_mark_is_selection_bound`
- [ ] L3007 `_gtk_text_btree_get_insert`
- [ ] L3013 `_gtk_text_btree_get_selection_bound`
- [ ] L3019 `_gtk_text_btree_get_mark_by_name`
- [ ] L3045 `gtk_text_mark_set_visible`
- [ ] L3066 `_gtk_text_btree_first_could_contain_tag`
- [ ] L3123 `_gtk_text_btree_last_could_contain_tag`
- [ ] L3187 `_gtk_text_line_get_number`
- [ ] L3233 `find_toggle_segment_before_char`
- [ ] L3259 `find_toggle_segment_before_byte`
- [ ] L3285 `find_toggle_outside_current_line`
- [ ] L3372 `_gtk_text_line_char_has_tag`
- [ ] L3396 `_gtk_text_line_byte_has_tag`
- [ ] L3420 `_gtk_text_line_is_last`
- [ ] L3427 `ensure_end_iter_line`
- [ ] L3443 `ensure_end_iter_segment`
- [ ] L3476 `_gtk_text_line_contains_end_iter`
- [ ] L3485 `_gtk_text_btree_is_end`
- [ ] L3509 `_gtk_text_line_next`
- [ ] L3544 `_gtk_text_line_next_excluding_last`
- [ ] L3561 `_gtk_text_line_previous`
- [ ] L3619 `_gtk_text_line_data_new`
- [ ] L3638 `_gtk_text_line_add_data`
- [ ] L3657 `_gtk_text_line_remove_data`
- [ ] L3690 `_gtk_text_line_get_data`
- [ ] L3710 `_gtk_text_line_invalidate_wrap`
- [ ] L3727 `_gtk_text_line_char_count`
- [ ] L3743 `_gtk_text_line_byte_count`
- [ ] L3760 `_gtk_text_line_char_index`
- [ ] L3845 `_gtk_text_line_byte_to_segment`
- [ ] L3871 `_gtk_text_line_char_to_segment`
- [ ] L3897 `_gtk_text_line_byte_to_any_segment`
- [ ] L3923 `_gtk_text_line_char_to_any_segment`
- [ ] L3949 `_gtk_text_line_byte_to_char`
- [ ] L3991 `_gtk_text_line_char_to_byte`
- [ ] L4002 `_gtk_text_line_byte_locate`
- [ ] L4079 `_gtk_text_line_char_locate`
- [ ] L4154 `_gtk_text_line_byte_to_char_offsets`
- [ ] L4200 `_gtk_text_line_char_to_byte_offsets`
- [ ] L4254 `node_compare`
- [ ] L4350 `_gtk_text_line_next_could_contain_tag`
- [ ] L4486 `prev_line_under_node`
- [ ] L4507 `_gtk_text_line_previous_could_contain_tag`
- [ ] L4720 `summary_list_destroy`
- [ ] L4726 `get_last_line`
- [ ] L4752 `gtk_text_line_new`
- [ ] L4765 `gtk_text_line_destroy`
- [ ] L4791 `gtk_text_line_set_parent`
- [ ] L4801 `cleanup_line`
- [ ] L4843 `node_data_new`
- [ ] L4859 `node_data_destroy`
- [ ] L4865 `node_data_list_destroy`
- [ ] L4871 `node_data_find`
- [ ] L4884 `summary_destroy`
- [ ] L4894 `gtk_text_btree_node_new`
- [ ] L4906 `gtk_text_btree_node_adjust_toggle_count`
- [ ] L4940 `gtk_text_btree_node_has_tag`
- [ ] L4960 `gtk_text_btree_node_invalidate_downward`
- [ ] L5007 `gtk_text_btree_node_invalidate_upward`
- [ ] L5062 `_gtk_text_btree_is_valid`
- [ ] L5084 `gtk_text_btree_node_validate`
- [ ] L5264 `_gtk_text_btree_validate`
- [ ] L5311 `gtk_text_btree_node_compute_view_aggregates`
- [ ] L5372 `gtk_text_btree_node_check_valid`
- [ ] L5390 `gtk_text_btree_node_check_valid_upward`
- [ ] L5401 `gtk_text_btree_node_check_valid_downward`
- [ ] L5445 `_gtk_text_btree_validate_line`
- [ ] L5468 `gtk_text_btree_node_remove_view`
- [ ] L5506 `gtk_text_btree_node_destroy`
- [ ] L5543 `gtk_text_btree_node_free_empty`
- [ ] L5555 `gtk_text_btree_node_ensure_data`
- [ ] L5582 `gtk_text_btree_node_remove_data`
- [ ] L5613 `gtk_text_btree_node_get_size`
- [ ] L5635 `gtk_text_btree_node_common_parent`
- [ ] L5656 `gtk_text_btree_get_view`
- [ ] L5672 `get_tree_bounds`
- [ ] L5681 `tag_changed_cb`
- [ ] L5724 `_gtk_text_btree_notify_will_remove_tag`
- [ ] L5741 `gtk_text_btree_rebalance`
- [ ] L5983 `post_insert_fixup`
- [ ] L6017 `gtk_text_btree_get_existing_tag_info`
- [ ] L6038 `gtk_text_btree_get_tag_info`
- [ ] L6063 `gtk_text_btree_remove_tag_info`
- [ ] L6100 `recompute_level_zero_counts`
- [ ] L6145 `recompute_level_nonzero_counts`
- [ ] L6202 `recompute_node_counts`
- [ ] L6290 `_gtk_change_node_toggle_count`
- [ ] L6495 `inc_count`
- [ ] L6542 `gtk_text_btree_link_segment`
- [ ] L6573 `gtk_text_btree_unlink_segment`
- [ ] L6620 `_gtk_toggle_segment_check_func`
- [ ] L6665 `gtk_text_btree_node_view_check_consistency`
- [ ] L6714 `gtk_text_btree_node_check_consistency`
- [ ] L6926 `listify_foreach`
- [ ] L6934 `list_of_tags`
- [ ] L6944 `_gtk_text_btree_check`
- [ ] L7118 `_gtk_text_btree_spew`
- [ ] L7167 `_gtk_text_btree_spew_line_short`
- [ ] L7225 `_gtk_text_btree_spew_node`
- [ ] L7270 `_gtk_text_btree_spew_line`
- [ ] L7287 `_gtk_text_btree_spew_segment`


#### gtk/gtktextbuffer.c (126 definitions)

- [ ] L181 `gtk_text_buffer_class_init`
- [ ] L649 `gtk_text_buffer_init`
- [ ] L660 `set_table`
- [ ] L675 `get_table`
- [ ] L689 `gtk_text_buffer_set_property`
- [ ] L716 `gtk_text_buffer_get_property`
- [ ] L770 `gtk_text_buffer_notify`
- [ ] L789 `gtk_text_buffer_new`
- [ ] L799 `gtk_text_buffer_finalize`
- [ ] L833 `get_btree`
- [ ] L845 `_gtk_text_buffer_get_btree`
- [ ] L859 `gtk_text_buffer_get_tag_table`
- [ ] L876 `gtk_text_buffer_set_text`
- [ ] L906 `gtk_text_buffer_real_insert_text`
- [ ] L921 `gtk_text_buffer_emit_insert`
- [ ] L958 `gtk_text_buffer_insert`
- [ ] L981 `gtk_text_buffer_insert_at_cursor`
- [ ] L1016 `gtk_text_buffer_insert_interactive`
- [ ] L1054 `gtk_text_buffer_insert_interactive_at_cursor`
- [ ] L1072 `possibly_not_text`
- [ ] L1079 `insert_text_range`
- [ ] L1107 `save_range`
- [ ] L1143 `restore_range`
- [ ] L1177 `insert_range_untagged`
- [ ] L1286 `insert_range_not_inside_self`
- [ ] L1361 `gtk_text_buffer_real_insert_range`
- [ ] L1437 `gtk_text_buffer_insert_range`
- [ ] L1472 `gtk_text_buffer_insert_range_interactive`
- [ ] L1512 `gtk_text_buffer_insert_with_tags`
- [ ] L1563 `gtk_text_buffer_insert_with_tags_by_name`
- [ ] L1619 `gtk_text_buffer_real_delete_range`
- [ ] L1646 `gtk_text_buffer_emit_delete`
- [ ] L1680 `gtk_text_buffer_delete`
- [ ] L1709 `gtk_text_buffer_delete_interactive`
- [ ] L1855 `gtk_text_buffer_get_text`
- [ ] L1893 `gtk_text_buffer_get_slice`
- [ ] L1915 `gtk_text_buffer_real_insert_pixbuf`
- [ ] L1940 `gtk_text_buffer_insert_pixbuf`
- [ ] L1959 `gtk_text_buffer_real_insert_anchor`
- [ ] L1987 `gtk_text_buffer_insert_child_anchor`
- [ ] L2014 `gtk_text_buffer_create_child_anchor`
- [ ] L2037 `gtk_text_buffer_mark_set`
- [ ] L2079 `gtk_text_buffer_set_mark`
- [ ] L2135 `gtk_text_buffer_create_mark`
- [ ] L2162 `gtk_text_buffer_add_mark`
- [ ] L2194 `gtk_text_buffer_move_mark`
- [ ] L2214 `gtk_text_buffer_get_iter_at_mark`
- [ ] L2243 `gtk_text_buffer_delete_mark`
- [ ] L2276 `gtk_text_buffer_get_mark`
- [ ] L2299 `gtk_text_buffer_move_mark_by_name`
- [ ] L2328 `gtk_text_buffer_delete_mark_by_name`
- [ ] L2359 `gtk_text_buffer_get_insert`
- [ ] L2385 `gtk_text_buffer_get_selection_bound`
- [ ] L2401 `gtk_text_buffer_get_iter_at_child_anchor`
- [ ] L2429 `gtk_text_buffer_place_cursor`
- [ ] L2452 `gtk_text_buffer_select_range`
- [ ] L2498 `gtk_text_buffer_create_tag`
- [ ] L2529 `gtk_text_buffer_real_apply_tag`
- [ ] L2544 `gtk_text_buffer_real_remove_tag`
- [ ] L2559 `gtk_text_buffer_real_changed`
- [ ] L2567 `gtk_text_buffer_real_mark_set`
- [ ] L2597 `gtk_text_buffer_emit_tag`
- [ ] L2632 `gtk_text_buffer_apply_tag`
- [ ] L2660 `gtk_text_buffer_remove_tag`
- [ ] L2688 `gtk_text_buffer_apply_tag_by_name`
- [ ] L2725 `gtk_text_buffer_remove_tag_by_name`
- [ ] L2752 `pointer_cmp`
- [ ] L2776 `gtk_text_buffer_remove_all_tags`
- [ ] L2895 `gtk_text_buffer_get_iter_at_line_offset`
- [ ] L2941 `gtk_text_buffer_get_iter_at_line_index`
- [ ] L2979 `gtk_text_buffer_get_iter_at_line`
- [ ] L3001 `gtk_text_buffer_get_iter_at_offset`
- [ ] L3021 `gtk_text_buffer_get_start_iter`
- [ ] L3043 `gtk_text_buffer_get_end_iter`
- [ ] L3062 `gtk_text_buffer_get_bounds`
- [ ] L3090 `gtk_text_buffer_get_modified`
- [ ] L3109 `gtk_text_buffer_set_modified`
- [ ] L3138 `gtk_text_buffer_get_has_selection`
- [ ] L3160 `gtk_text_buffer_get_line_count`
- [ ] L3179 `gtk_text_buffer_get_char_count`
- [ ] L3189 `clipboard_clear_selection_cb`
- [ ] L3212 `clipboard_get_selection_cb`
- [ ] L3260 `create_clipboard_contents_buffer`
- [ ] L3283 `clipboard_get_contents_cb`
- [ ] L3339 `clipboard_clear_contents_cb`
- [ ] L3348 `get_paste_point`
- [ ] L3375 `pre_paste_prep`
- [ ] L3402 `emit_paste_done`
- [ ] L3409 `free_clipboard_request`
- [ ] L3418 `clipboard_text_received`
- [ ] L3463 `selection_data_get_buffer`
- [ ] L3505 `save_iter`
- [ ] L3515 `restore_iter`
- [ ] L3527 `clipboard_rich_text_received`
- [ ] L3579 `paste_from_buffer`
- [ ] L3629 `clipboard_clipboard_buffer_received`
- [ ] L3684 `update_selection_clipboards`
- [ ] L3723 `find_selection_clipboard`
- [ ] L3749 `gtk_text_buffer_add_selection_clipboard`
- [ ] L3784 `gtk_text_buffer_remove_selection_clipboard`
- [ ] L3809 `remove_all_selection_clipboards`
- [ ] L3840 `gtk_text_buffer_paste_clipboard`
- [ ] L3891 `gtk_text_buffer_delete_selection`
- [ ] L3936 `gtk_text_buffer_backspace`
- [ ] L4005 `cut_or_copy`
- [ ] L4085 `gtk_text_buffer_cut_clipboard`
- [ ] L4102 `gtk_text_buffer_copy_clipboard`
- [ ] L4124 `gtk_text_buffer_get_selection_bounds`
- [ ] L4156 `gtk_text_buffer_begin_user_action`
- [ ] L4177 `gtk_text_buffer_end_user_action`
- [ ] L4192 `gtk_text_buffer_free_target_lists`
- [ ] L4220 `gtk_text_buffer_get_target_list`
- [ ] L4262 `gtk_text_buffer_get_copy_target_list`
- [ ] L4294 `gtk_text_buffer_get_paste_target_list`
- [ ] L4332 `free_log_attr_cache`
- [ ] L4343 `clear_log_attr_cache`
- [ ] L4355 `compute_log_attrs`
- [ ] L4396 `_gtk_text_buffer_get_line_log_attrs`
- [ ] L4457 `_gtk_text_buffer_notify_will_remove_tag`
- [ ] L4474 `_gtk_text_buffer_spew`
- [ ] L4480 `_gtk_text_buffer_get_text_before`
- [ ] L4585 `_gtk_text_buffer_get_text_at`
- [ ] L4686 `_gtk_text_buffer_get_text_after`
- [ ] L4779 `get_tag_for_attributes`
- [ ] L4906 `gtk_text_buffer_insert_with_attributes`
- [ ] L4967 `gtk_text_buffer_insert_markup`


#### gtk/gtktextiter.c (166 definitions)

- [ ] L92 `iter_set_common`
- [ ] L110 `iter_set_from_byte_offset`
- [ ] L127 `iter_set_from_char_offset`
- [ ] L144 `iter_set_from_segment`
- [ ] L169 `gtk_text_iter_make_surreal`
- [ ] L208 `gtk_text_iter_make_real`
- [ ] L241 `iter_init_common`
- [ ] L260 `iter_init_from_segment`
- [ ] L277 `iter_init_from_byte_offset`
- [ ] L301 `iter_init_from_char_offset`
- [ ] L318 `invalidate_char_index`
- [ ] L324 `adjust_char_index`
- [ ] L331 `adjust_line_number`
- [ ] L338 `ensure_char_offsets`
- [ ] L352 `ensure_byte_offsets`
- [ ] L366 `is_segment_start`
- [ ] L373 `check_invariants`
- [ ] L391 `gtk_text_iter_get_buffer`
- [ ] L419 `gtk_text_iter_copy`
- [ ] L442 `gtk_text_iter_free`
- [ ] L462 `gtk_text_iter_assign`
- [ ] L476 `_gtk_text_iter_get_indexable_segment`
- [ ] L495 `_gtk_text_iter_get_any_segment`
- [ ] L514 `_gtk_text_iter_get_segment_byte`
- [ ] L533 `_gtk_text_iter_get_segment_char`
- [ ] L554 `_gtk_text_iter_get_text_line`
- [ ] L568 `_gtk_text_iter_get_btree`
- [ ] L596 `gtk_text_iter_get_offset`
- [ ] L634 `gtk_text_iter_get_line`
- [ ] L665 `gtk_text_iter_get_line_offset`
- [ ] L696 `gtk_text_iter_get_line_index`
- [ ] L726 `gtk_text_iter_get_visible_line_offset`
- [ ] L791 `gtk_text_iter_get_visible_line_index`
- [ ] L862 `gtk_text_iter_get_char`
- [ ] L908 `gtk_text_iter_get_slice`
- [ ] L934 `gtk_text_iter_get_text`
- [ ] L958 `gtk_text_iter_get_visible_slice`
- [ ] L983 `gtk_text_iter_get_visible_text`
- [ ] L1006 `gtk_text_iter_get_pixbuf`
- [ ] L1036 `gtk_text_iter_get_child_anchor`
- [ ] L1068 `gtk_text_iter_get_marks`
- [ ] L1114 `gtk_text_iter_get_toggled_tags`
- [ ] L1176 `gtk_text_iter_starts_tag`
- [ ] L1226 `gtk_text_iter_begins_tag`
- [ ] L1249 `gtk_text_iter_ends_tag`
- [ ] L1292 `gtk_text_iter_toggles_tag`
- [ ] L1333 `gtk_text_iter_has_tag`
- [ ] L1373 `gtk_text_iter_get_tags`
- [ ] L1428 `gtk_text_iter_editable`
- [ ] L1464 `gtk_text_iter_can_insert`
- [ ] L1501 `gtk_text_iter_get_language`
- [ ] L1530 `gtk_text_iter_starts_line`
- [ ] L1570 `gtk_text_iter_ends_line`
- [ ] L1627 `gtk_text_iter_is_end`
- [ ] L1665 `gtk_text_iter_is_start`
- [ ] L1680 `gtk_text_iter_get_chars_in_line`
- [ ] L1732 `gtk_text_iter_get_bytes_in_line`
- [ ] L1790 `gtk_text_iter_get_attributes`
- [ ] L1829 `forward_line_leaving_caches_unmodified`
- [ ] L1877 `backward_line_leaving_caches_unmodified`
- [ ] L1921 `forward_char`
- [ ] L1977 `_gtk_text_iter_forward_indexable_segment`
- [ ] L2083 `at_last_indexable_segment`
- [ ] L2106 `_gtk_text_iter_backward_indexable_segment`
- [ ] L2250 `gtk_text_iter_forward_char`
- [ ] L2279 `gtk_text_iter_backward_char`
- [ ] L2318 `gtk_text_iter_forward_chars`
- [ ] L2390 `gtk_text_iter_backward_chars`
- [ ] L2502 `gtk_text_iter_forward_text_chars`
- [ ] L2523 `gtk_text_iter_backward_text_chars`
- [ ] L2543 `gtk_text_iter_forward_line`
- [ ] L2595 `gtk_text_iter_backward_line`
- [ ] L2674 `gtk_text_iter_forward_lines`
- [ ] L2725 `gtk_text_iter_backward_lines`
- [ ] L2763 `gtk_text_iter_forward_visible_line`
- [ ] L2803 `gtk_text_iter_backward_visible_line`
- [ ] L2844 `gtk_text_iter_forward_visible_lines`
- [ ] L2884 `gtk_text_iter_backward_visible_lines`
- [ ] L2919 `find_word_end_func`
- [ ] L2944 `is_word_end_func`
- [ ] L2953 `find_word_start_func`
- [ ] L2978 `is_word_start_func`
- [ ] L2987 `inside_word_func`
- [ ] L3006 `find_sentence_end_func`
- [ ] L3031 `is_sentence_end_func`
- [ ] L3040 `find_sentence_start_func`
- [ ] L3065 `is_sentence_start_func`
- [ ] L3074 `inside_sentence_func`
- [ ] L3091 `test_log_attrs`
- [ ] L3111 `find_line_log_attrs`
- [ ] L3135 `find_by_log_attrs`
- [ ] L3196 `find_visible_by_log_attrs`
- [ ] L3229 `move_multiple_steps`
- [ ] L3272 `gtk_text_iter_forward_word_end`
- [ ] L3290 `gtk_text_iter_backward_word_start`
- [ ] L3309 `gtk_text_iter_forward_word_ends`
- [ ] L3327 `gtk_text_iter_backward_word_starts`
- [ ] L3350 `gtk_text_iter_forward_visible_word_end`
- [ ] L3370 `gtk_text_iter_backward_visible_word_start`
- [ ] L3387 `gtk_text_iter_forward_visible_word_ends`
- [ ] L3407 `gtk_text_iter_backward_visible_word_starts`
- [ ] L3427 `gtk_text_iter_starts_word`
- [ ] L3444 `gtk_text_iter_ends_word`
- [ ] L3464 `gtk_text_iter_inside_word`
- [ ] L3481 `gtk_text_iter_starts_sentence`
- [ ] L3498 `gtk_text_iter_ends_sentence`
- [ ] L3516 `gtk_text_iter_inside_sentence`
- [ ] L3534 `gtk_text_iter_forward_sentence_end`
- [ ] L3552 `gtk_text_iter_backward_sentence_start`
- [ ] L3572 `gtk_text_iter_forward_sentence_ends`
- [ ] L3592 `gtk_text_iter_backward_sentence_starts`
- [ ] L3601 `find_forward_cursor_pos_func`
- [ ] L3625 `find_backward_cursor_pos_func`
- [ ] L3649 `is_cursor_pos_func`
- [ ] L3675 `gtk_text_iter_forward_cursor_position`
- [ ] L3689 `gtk_text_iter_backward_cursor_position`
- [ ] L3705 `gtk_text_iter_forward_cursor_positions`
- [ ] L3724 `gtk_text_iter_backward_cursor_positions`
- [ ] L3744 `gtk_text_iter_forward_visible_cursor_position`
- [ ] L3761 `gtk_text_iter_backward_visible_cursor_position`
- [ ] L3779 `gtk_text_iter_forward_visible_cursor_positions`
- [ ] L3800 `gtk_text_iter_backward_visible_cursor_positions`
- [ ] L3818 `gtk_text_iter_is_cursor_position`
- [ ] L3837 `gtk_text_iter_set_line_offset`
- [ ] L3876 `gtk_text_iter_set_line_index`
- [ ] L3921 `gtk_text_iter_set_visible_line_offset`
- [ ] L3962 `gtk_text_iter_set_visible_line_index`
- [ ] L4023 `gtk_text_iter_set_line`
- [ ] L4058 `gtk_text_iter_set_offset`
- [ ] L4101 `gtk_text_iter_forward_to_end`
- [ ] L4124 `find_paragraph_delimiter_for_line`
- [ ] L4164 `gtk_text_iter_forward_to_line_end`
- [ ] L4214 `gtk_text_iter_forward_to_tag_toggle`
- [ ] L4299 `gtk_text_iter_backward_to_tag_toggle`
- [ ] L4385 `matches_pred`
- [ ] L4411 `gtk_text_iter_forward_find_char`
- [ ] L4446 `gtk_text_iter_backward_find_char`
- [ ] L4470 `forward_chars_with_skipping`
- [ ] L4526 `pointer_from_offset_skipping_decomp`
- [ ] L4549 `exact_prefix_cmp`
- [ ] L4571 `utf8_strcasestr`
- [ ] L4627 `utf8_strrcasestr`
- [ ] L4688 `utf8_caselessnmatch`
- [ ] L4726 `lines_match`
- [ ] L4835 `strbreakup`
- [ ] L4935 `gtk_text_iter_forward_search`
- [ ] L5027 `vectors_equal_ignoring_trailing`
- [ ] L5120 `lines_window_init`
- [ ] L5188 `lines_window_back`
- [ ] L5237 `lines_window_free`
- [ ] L5259 `gtk_text_iter_backward_search`
- [ ] L5405 `gtk_text_iter_equal`
- [ ] L5445 `gtk_text_iter_compare`
- [ ] L5515 `gtk_text_iter_in_range`
- [ ] L5542 `gtk_text_iter_order`
- [ ] L5563 `_gtk_text_btree_get_iter_at_char`
- [ ] L5586 `_gtk_text_btree_get_iter_at_line_char`
- [ ] L5609 `_gtk_text_btree_get_iter_at_line_byte`
- [ ] L5632 `_gtk_text_btree_get_iter_at_line`
- [ ] L5647 `_gtk_text_btree_get_iter_at_first_toggle`
- [ ] L5678 `_gtk_text_btree_get_iter_at_last_toggle`
- [ ] L5700 `_gtk_text_btree_get_iter_at_mark_name`
- [ ] L5722 `_gtk_text_btree_get_iter_at_mark`
- [ ] L5741 `_gtk_text_btree_get_iter_at_child_anchor`
- [ ] L5762 `_gtk_text_btree_get_end_iter`
- [ ] L5775 `_gtk_text_iter_check`


#### gtk/gtktextlayout.c (94 definitions)

- [ ] L181 `gtk_text_layout_dispose`
- [ ] L215 `gtk_text_layout_finalize`
- [ ] L227 `gtk_text_layout_class_init`
- [ ] L279 `gtk_text_layout_init`
- [ ] L285 `gtk_text_layout_new`
- [ ] L291 `free_style_cache`
- [ ] L305 `gtk_text_layout_set_buffer`
- [ ] L356 `gtk_text_layout_default_style_changed`
- [ ] L365 `gtk_text_layout_set_default_style`
- [ ] L385 `gtk_text_layout_set_contexts`
- [ ] L421 `gtk_text_layout_set_overwrite_mode`
- [ ] L446 `gtk_text_layout_set_cursor_direction`
- [ ] L465 `gtk_text_layout_set_keyboard_direction`
- [ ] L485 `gtk_text_layout_get_buffer`
- [ ] L493 `gtk_text_layout_set_screen_width`
- [ ] L519 `gtk_text_layout_set_cursor_visible`
- [ ] L553 `gtk_text_layout_get_cursor_visible`
- [ ] L570 `gtk_text_layout_set_preedit_string`
- [ ] L605 `gtk_text_layout_get_size`
- [ ] L619 `gtk_text_layout_invalidated`
- [ ] L625 `gtk_text_layout_emit_changed`
- [ ] L634 `text_layout_changed`
- [ ] L658 `gtk_text_layout_changed`
- [ ] L667 `gtk_text_layout_cursors_changed`
- [ ] L676 `gtk_text_layout_free_line_data`
- [ ] L684 `gtk_text_layout_invalidate`
- [ ] L692 `gtk_text_layout_invalidate_cursors`
- [ ] L700 `gtk_text_layout_wrap`
- [ ] L715 `gtk_text_layout_get_lines`
- [ ] L768 `invalidate_cached_style`
- [ ] L778 `gtk_text_layout_wrap_loop_start`
- [ ] L787 `gtk_text_layout_wrap_loop_end`
- [ ] L805 `gtk_text_layout_invalidate_all`
- [ ] L819 `gtk_text_layout_invalidate_cache`
- [ ] L846 `gtk_text_layout_invalidate_cursor_line`
- [ ] L871 `gtk_text_layout_update_cursor_line`
- [ ] L883 `gtk_text_layout_real_invalidate`
- [ ] L927 `gtk_text_layout_real_invalidate_cursors`
- [ ] L963 `gtk_text_layout_real_free_line_data`
- [ ] L981 `gtk_text_layout_is_valid`
- [ ] L990 `update_layout_size`
- [ ] L1013 `gtk_text_layout_validate_yrange`
- [ ] L1145 `gtk_text_layout_validate`
- [ ] L1165 `gtk_text_layout_real_wrap`
- [ ] L1201 `get_style`
- [ ] L1251 `release_style`
- [ ] L1267 `totally_invisible_line`
- [ ] L1327 `set_para_values`
- [ ] L1443 `gtk_text_attr_appearance_copy`
- [ ] L1451 `gtk_text_attr_appearance_destroy`
- [ ] L1465 `rgba_equal`
- [ ] L1477 `underline_equal`
- [ ] L1493 `strikethrough_equal`
- [ ] L1509 `gtk_text_attr_appearance_compare`
- [ ] L1533 `gtk_text_attr_appearance_new`
- [ ] L1563 `add_generic_attrs`
- [ ] L1649 `add_text_attrs`
- [ ] L1702 `add_pixbuf_attrs`
- [ ] L1730 `add_child_attrs`
- [ ] L1813 `get_block_cursor`
- [ ] L1844 `add_cursor`
- [ ] L1885 `is_shape`
- [ ] L1903 `allocate_child_widgets`
- [ ] L1965 `convert_color`
- [ ] L1979 `add_preedit_attrs`
- [ ] L2095 `update_text_display_cursors`
- [ ] L2197 `get_tags_array_at_iter`
- [ ] L2219 `tags_array_toggle_tag`
- [ ] L2247 `gtk_text_layout_get_line_display`
- [ ] L2625 `gtk_text_layout_free_line_display`
- [ ] L2652 `line_display_iter_to_index`
- [ ] L2672 `line_display_index_to_iter`
- [ ] L2710 `get_line_at_y`
- [ ] L2745 `gtk_text_layout_get_line_at_y`
- [ ] L2760 `gtk_text_layout_get_iter_at_pixel`
- [ ] L2776 `gtk_text_layout_get_iter_at_position`
- [ ] L2844 `gtk_text_layout_get_cursor_locations`
- [ ] L2909 `_gtk_text_layout_get_block_cursor`
- [ ] L2970 `gtk_text_layout_get_line_yrange`
- [ ] L2996 `gtk_text_layout_get_iter_location`
- [ ] L3039 `find_display_line_below`
- [ ] L3107 `find_display_line_above`
- [ ] L3188 `gtk_text_layout_clamp_iter_to_vrange`
- [ ] L3229 `gtk_text_layout_move_iter_to_previous_line`
- [ ] L3349 `gtk_text_layout_move_iter_to_next_line`
- [ ] L3425 `gtk_text_layout_move_iter_to_line_end`
- [ ] L3485 `gtk_text_layout_iter_starts_line`
- [ ] L3527 `gtk_text_layout_get_iter_at_line`
- [ ] L3547 `gtk_text_layout_move_iter_to_x`
- [ ] L3615 `gtk_text_layout_move_iter_visually`
- [ ] L3723 `gtk_text_layout_spew`
- [ ] L3761 `gtk_text_layout_mark_set_handler`
- [ ] L3773 `gtk_text_layout_buffer_insert_text`
- [ ] L3785 `gtk_text_layout_buffer_delete_range`


#### gtk/gtktextmark.c (16 definitions)

- [ ] L120 `gtk_text_mark_class_init`
- [ ] L158 `gtk_text_mark_init`
- [ ] L164 `gtk_text_mark_finalize`
- [ ] L191 `gtk_text_mark_set_property`
- [ ] L221 `gtk_text_mark_get_property`
- [ ] L263 `gtk_text_mark_new`
- [ ] L282 `gtk_text_mark_get_visible`
- [ ] L300 `gtk_text_mark_get_name`
- [ ] L320 `gtk_text_mark_get_deleted`
- [ ] L344 `gtk_text_mark_get_buffer`
- [ ] L367 `gtk_text_mark_get_left_gravity`
- [ ] L379 `gtk_mark_segment_new`
- [ ] L404 `_gtk_mark_segment_set_tree`
- [ ] L475 `mark_segment_delete_func`
- [ ] L506 `mark_segment_cleanup_func`
- [ ] L533 `mark_segment_check_func`


#### gtk/gtktexttag.c (29 definitions)

- [ ] L193 `gtk_text_tag_class_init`
- [ ] L890 `gtk_text_tag_init`
- [ ] L906 `gtk_text_tag_new`
- [ ] L916 `gtk_text_tag_finalize`
- [ ] L936 `copy_rgba_to_gdk_color`
- [ ] L945 `copy_gdk_color_to_rgba`
- [ ] L955 `set_underline_rgba`
- [ ] L985 `set_strikethrough_rgba`
- [ ] L1015 `set_bg_rgba`
- [ ] L1047 `set_fg_rgba`
- [ ] L1079 `set_pg_bg_rgba`
- [ ] L1123 `set_bg_color`
- [ ] L1137 `set_fg_color`
- [ ] L1151 `set_pg_bg_color`
- [ ] L1165 `get_property_font_set_mask`
- [ ] L1187 `set_font_desc_fields`
- [ ] L1227 `notify_set_changed`
- [ ] L1245 `notify_fields_changed`
- [ ] L1263 `set_font_description`
- [ ] L1317 `gtk_text_tag_ensure_font`
- [ ] L1326 `gtk_text_tag_set_property`
- [ ] L1838 `gtk_text_tag_get_property`
- [ ] L2179 `delta_priority_foreach`
- [ ] L2197 `gtk_text_tag_get_priority`
- [ ] L2222 `gtk_text_tag_set_priority`
- [ ] L2271 `gtk_text_tag_event`
- [ ] L2307 `gtk_text_tag_changed`
- [ ] L2325 `tag_sort_func`
- [ ] L2335 `_gtk_text_tag_array_sort`


#### gtk/gtktexttagtable.c (20 definitions)

- [ ] L99 `gtk_text_tag_table_class_init`
- [ ] L160 `gtk_text_tag_table_init`
- [ ] L167 `check_visible`
- [ ] L191 `gtk_text_tag_table_new`
- [ ] L201 `foreach_unref`
- [ ] L220 `gtk_text_tag_table_finalize`
- [ ] L235 `gtk_text_tag_table_buildable_interface_init`
- [ ] L241 `gtk_text_tag_table_buildable_add_child`
- [ ] L265 `gtk_text_tag_table_add`
- [ ] L320 `gtk_text_tag_table_lookup`
- [ ] L344 `gtk_text_tag_table_remove`
- [ ] L390 `hash_foreach`
- [ ] L400 `list_foreach`
- [ ] L420 `gtk_text_tag_table_foreach`
- [ ] L448 `gtk_text_tag_table_get_size`
- [ ] L460 `_gtk_text_tag_table_add_buffer`
- [ ] L469 `foreach_remove_tag`
- [ ] L479 `_gtk_text_tag_table_remove_buffer`
- [ ] L490 `_gtk_text_tag_table_tag_changed`
- [ ] L499 `_gtk_text_tag_table_affects_visibility`


#### gtk/gtktextview.c (275 definitions)

- [ ] L709 `add_move_binding`
- [ ] L732 `gtk_text_view_class_init`
- [ ] L1718 `gtk_text_view_init`
- [ ] L1802 `gtk_text_view_get_text_node`
- [ ] L1808 `gtk_text_view_get_selection_node`
- [ ] L1814 `_gtk_text_view_ensure_text_handles`
- [ ] L1831 `_gtk_text_view_ensure_magnifier`
- [ ] L1861 `gtk_text_view_new`
- [ ] L1880 `gtk_text_view_new_with_buffer`
- [ ] L1903 `gtk_text_view_set_buffer`
- [ ] L2033 `gtk_text_view_create_buffer`
- [ ] L2039 `get_buffer`
- [ ] L2063 `gtk_text_view_get_buffer`
- [ ] L2102 `gtk_text_view_get_cursor_locations`
- [ ] L2141 `gtk_text_view_get_iter_at_location`
- [ ] L2181 `gtk_text_view_get_iter_at_position`
- [ ] L2207 `gtk_text_view_get_iter_location`
- [ ] L2231 `gtk_text_view_get_line_yrange`
- [ ] L2261 `gtk_text_view_get_line_at_y`
- [ ] L2284 `_gtk_text_view_scroll_to_iter`
- [ ] L2520 `gtk_text_view_scroll_to_iter`
- [ ] L2537 `free_pending_scroll`
- [ ] L2547 `cancel_pending_scroll`
- [ ] L2557 `gtk_text_view_queue_scroll`
- [ ] L2591 `gtk_text_view_flush_scroll`
- [ ] L2652 `gtk_text_view_update_adjustments`
- [ ] L2682 `gtk_text_view_update_layout_width`
- [ ] L2693 `gtk_text_view_update_im_spot_location`
- [ ] L2714 `do_update_im_spot_location`
- [ ] L2726 `queue_update_im_spot_location`
- [ ] L2745 `flush_update_im_spot_location`
- [ ] L2778 `gtk_text_view_scroll_to_mark`
- [ ] L2819 `gtk_text_view_scroll_mark_onscreen`
- [ ] L2834 `clamp_iter_onscreen`
- [ ] L2855 `gtk_text_view_move_mark_onscreen`
- [ ] L2884 `gtk_text_view_get_visible_rect`
- [ ] L2916 `gtk_text_view_set_wrap_mode`
- [ ] L2947 `gtk_text_view_get_wrap_mode`
- [ ] L2964 `gtk_text_view_set_editable`
- [ ] L3010 `gtk_text_view_get_editable`
- [ ] L3026 `gtk_text_view_set_pixels_above_lines`
- [ ] L3060 `gtk_text_view_get_pixels_above_lines`
- [ ] L3077 `gtk_text_view_set_pixels_below_lines`
- [ ] L3112 `gtk_text_view_get_pixels_below_lines`
- [ ] L3129 `gtk_text_view_set_pixels_inside_wrap`
- [ ] L3161 `gtk_text_view_get_pixels_inside_wrap`
- [ ] L3178 `gtk_text_view_set_justification`
- [ ] L3211 `gtk_text_view_get_justification`
- [ ] L3230 `gtk_text_view_set_left_margin`
- [ ] L3262 `gtk_text_view_get_left_margin`
- [ ] L3281 `gtk_text_view_set_right_margin`
- [ ] L3313 `gtk_text_view_get_right_margin`
- [ ] L3333 `gtk_text_view_set_top_margin`
- [ ] L3367 `gtk_text_view_get_top_margin`
- [ ] L3387 `gtk_text_view_set_bottom_margin`
- [ ] L3417 `gtk_text_view_get_bottom_margin`
- [ ] L3433 `gtk_text_view_set_indent`
- [ ] L3467 `gtk_text_view_get_indent`
- [ ] L3483 `gtk_text_view_set_tabs`
- [ ] L3525 `gtk_text_view_get_tabs`
- [ ] L3533 `gtk_text_view_toggle_cursor_visible`
- [ ] L3551 `gtk_text_view_set_cursor_visible`
- [ ] L3587 `gtk_text_view_get_cursor_visible`
- [ ] L3609 `gtk_text_view_reset_cursor_blink`
- [ ] L3627 `gtk_text_view_place_cursor_onscreen`
- [ ] L3646 `gtk_text_view_remove_validate_idles`
- [ ] L3665 `gtk_text_view_destroy`
- [ ] L3702 `gtk_text_view_finalize`
- [ ] L3758 `gtk_text_view_set_property`
- [ ] L3894 `gtk_text_view_get_property`
- [ ] L4014 `gtk_text_view_size_request`
- [ ] L4095 `gtk_text_view_get_preferred_width`
- [ ] L4107 `gtk_text_view_get_preferred_height`
- [ ] L4120 `gtk_text_view_compute_child_allocation`
- [ ] L4146 `gtk_text_view_update_child_allocation`
- [ ] L4165 `gtk_text_view_child_allocated`
- [ ] L4192 `gtk_text_view_allocate_children`
- [ ] L4262 `gtk_text_view_size_allocate`
- [ ] L4407 `gtk_text_view_get_first_para_iter`
- [ ] L4415 `gtk_text_view_validate_onscreen`
- [ ] L4456 `gtk_text_view_flush_first_validate`
- [ ] L4502 `first_validate_callback`
- [ ] L4518 `incremental_validate_callback`
- [ ] L4539 `gtk_text_view_invalidate`
- [ ] L4570 `invalidated_handler`
- [ ] L4582 `changed_handler`
- [ ] L4725 `gtk_text_view_realize`
- [ ] L4797 `gtk_text_view_unrealize`
- [ ] L4838 `gtk_text_view_map`
- [ ] L4852 `gtk_text_view_unmap`
- [ ] L4866 `text_window_set_padding`
- [ ] L4910 `gtk_text_view_style_updated`
- [ ] L4945 `gtk_text_view_direction_changed`
- [ ] L4959 `gtk_text_view_state_flags_changed`
- [ ] L5007 `set_invisible_cursor`
- [ ] L5021 `gtk_text_view_obscure_mouse_cursor`
- [ ] L5032 `gtk_text_view_unobscure_mouse_cursor`
- [ ] L5052 `get_event_coordinates`
- [ ] L5097 `emit_event_on_tags`
- [ ] L5127 `_text_window_to_widget_coords`
- [ ] L5144 `_widget_to_text_window_coords`
- [ ] L5161 `gtk_text_view_set_handle_position`
- [ ] L5205 `gtk_text_view_show_magnifier`
- [ ] L5249 `gtk_text_view_handle_dragged`
- [ ] L5348 `gtk_text_view_handle_drag_started`
- [ ] L5357 `gtk_text_view_handle_drag_finished`
- [ ] L5393 `gtk_text_view_update_handles`
- [ ] L5442 `gtk_text_view_event`
- [ ] L5490 `gtk_text_view_key_press_event`
- [ ] L5569 `gtk_text_view_key_release_event`
- [ ] L5602 `get_iter_from_gesture`
- [ ] L5634 `gtk_text_view_multipress_gesture_pressed`
- [ ] L5796 `keymap_direction_changed`
- [ ] L5803 `gtk_text_view_focus_in_event`
- [ ] L5838 `gtk_text_view_focus_out_event`
- [ ] L5877 `gtk_text_view_motion_event`
- [ ] L5887 `gtk_text_view_paint`
- [ ] L5931 `draw_text`
- [ ] L5979 `paint_border_window`
- [ ] L6009 `gtk_text_view_draw`
- [ ] L6086 `gtk_text_view_focus`
- [ ] L6126 `gtk_text_view_add`
- [ ] L6137 `gtk_text_view_remove`
- [ ] L6171 `gtk_text_view_forall`
- [ ] L6206 `cursor_blinks`
- [ ] L6240 `cursor_visible`
- [ ] L6251 `get_middle_click_paste`
- [ ] L6263 `get_cursor_time`
- [ ] L6274 `get_cursor_blink_timeout`
- [ ] L6290 `blink_cb`
- [ ] L6360 `gtk_text_view_stop_cursor_blink`
- [ ] L6370 `gtk_text_view_check_cursor_blink`
- [ ] L6404 `gtk_text_view_pend_cursor_blink`
- [ ] L6424 `gtk_text_view_reset_blink_time`
- [ ] L6437 `gtk_text_view_move_iter_by_lines`
- [ ] L6459 `move_cursor`
- [ ] L6474 `iter_line_is_rtl`
- [ ] L6492 `gtk_text_view_move_cursor`
- [ ] L6748 `gtk_text_view_move_viewport`
- [ ] L6795 `gtk_text_view_set_anchor`
- [ ] L6806 `gtk_text_view_scroll_pages`
- [ ] L6899 `gtk_text_view_scroll_hpages`
- [ ] L6985 `whitespace`
- [ ] L6991 `not_whitespace`
- [ ] L6997 `find_whitepace_region`
- [ ] L7012 `gtk_text_view_insert_at_cursor`
- [ ] L7023 `gtk_text_view_delete_from_cursor`
- [ ] L7177 `gtk_text_view_backspace`
- [ ] L7215 `gtk_text_view_cut_clipboard`
- [ ] L7230 `gtk_text_view_copy_clipboard`
- [ ] L7242 `gtk_text_view_paste_clipboard`
- [ ] L7256 `gtk_text_view_paste_done_handler`
- [ ] L7275 `gtk_text_view_buffer_changed_handler`
- [ ] L7290 `gtk_text_view_toggle_overwrite`
- [ ] L7322 `gtk_text_view_get_overwrite`
- [ ] L7339 `gtk_text_view_set_overwrite`
- [ ] L7364 `gtk_text_view_set_accepts_tab`
- [ ] L7392 `gtk_text_view_get_accepts_tab`
- [ ] L7404 `gtk_text_view_unselect`
- [ ] L7417 `move_mark_to_pointer_and_scroll`
- [ ] L7443 `selection_scan_timeout`
- [ ] L7459 `check_scroll`
- [ ] L7471 `drag_scan_timeout`
- [ ] L7512 `extend_selection`
- [ ] L7556 `gtk_text_view_extend_selection`
- [ ] L7648 `selection_data_free`
- [ ] L7662 `drag_gesture_get_text_window_coords`
- [ ] L7687 `gtk_text_view_drag_gesture_update`
- [ ] L7806 `gtk_text_view_drag_gesture_end`
- [ ] L7873 `gtk_text_view_start_selection_drag`
- [ ] L7950 `gtk_text_view_end_selection_drag`
- [ ] L7976 `gtk_text_view_set_attributes_from_style`
- [ ] L8010 `gtk_text_view_check_keymap_direction`
- [ ] L8042 `gtk_text_view_ensure_layout`
- [ ] L8157 `gtk_text_view_get_default_attributes`
- [ ] L8167 `gtk_text_view_destroy_layout`
- [ ] L8219 `gtk_text_view_reset_im_context`
- [ ] L8271 `gtk_text_view_im_context_filter_keypress`
- [ ] L8284 `drag_begin_cb`
- [ ] L8311 `gtk_text_view_start_selection_dnd`
- [ ] L8329 `gtk_text_view_drag_begin`
- [ ] L8336 `gtk_text_view_drag_end`
- [ ] L8346 `gtk_text_view_drag_data_get`
- [ ] L8409 `gtk_text_view_drag_data_delete`
- [ ] L8417 `gtk_text_view_drag_leave`
- [ ] L8440 `gtk_text_view_drag_motion`
- [ ] L8548 `gtk_text_view_drag_drop`
- [ ] L8585 `insert_text_data`
- [ ] L8607 `gtk_text_view_drag_data_received`
- [ ] L8764 `gtk_text_view_get_hadjustment`
- [ ] L8772 `gtk_text_view_set_hadjustment`
- [ ] L8812 `gtk_text_view_get_vadjustment`
- [ ] L8820 `gtk_text_view_set_vadjustment`
- [ ] L8848 `gtk_text_view_set_hadjustment_values`
- [ ] L8876 `gtk_text_view_set_vadjustment_values`
- [ ] L8914 `adjust_allocation`
- [ ] L8930 `gtk_text_view_value_changed`
- [ ] L9099 `gtk_text_view_commit_handler`
- [ ] L9107 `gtk_text_view_commit_text`
- [ ] L9160 `gtk_text_view_preedit_changed_handler`
- [ ] L9200 `gtk_text_view_retrieve_surrounding_handler`
- [ ] L9224 `gtk_text_view_delete_surrounding_handler`
- [ ] L9249 `gtk_text_view_mark_set_handler`
- [ ] L9283 `gtk_text_view_target_list_notify`
- [ ] L9326 `gtk_text_view_get_virtual_cursor_pos`
- [ ] L9365 `gtk_text_view_set_virtual_cursor_pos`
- [ ] L9384 `activate_cb`
- [ ] L9394 `append_action_signal`
- [ ] L9413 `gtk_text_view_select_all`
- [ ] L9435 `select_all_cb`
- [ ] L9442 `delete_cb`
- [ ] L9449 `popup_menu_detach`
- [ ] L9462 `range_contains_editable_text`
- [ ] L9480 `popup_targets_received`
- [ ] L9617 `gtk_text_view_do_popup`
- [ ] L9637 `gtk_text_view_popup_menu`
- [ ] L9644 `gtk_text_view_get_selection_rect`
- [ ] L9673 `show_or_hide_handles`
- [ ] L9696 `activate_bubble_cb`
- [ ] L9711 `append_bubble_action`
- [ ] L9731 `bubble_targets_received`
- [ ] L9815 `gtk_text_view_selection_bubble_popup_show`
- [ ] L9829 `gtk_text_view_selection_bubble_popup_unset`
- [ ] L9846 `gtk_text_view_selection_bubble_popup_set`
- [ ] L9864 `node_style_changed_cb`
- [ ] L9883 `update_node_ordering`
- [ ] L9917 `text_window_new`
- [ ] L9973 `text_window_free`
- [ ] L9984 `gtk_text_view_get_rendered_rect`
- [ ] L10004 `gtk_text_view_queue_draw_region`
- [ ] L10020 `text_window_invalidate_handler`
- [ ] L10046 `text_window_realize`
- [ ] L10127 `text_window_unrealize`
- [ ] L10144 `text_window_size_allocate`
- [ ] L10161 `text_window_scroll`
- [ ] L10179 `text_window_invalidate_rect`
- [ ] L10236 `text_window_invalidate_cursors`
- [ ] L10323 `text_window_get_width`
- [ ] L10329 `text_window_get_height`
- [ ] L10352 `gtk_text_view_get_window`
- [ ] L10408 `gtk_text_view_get_css_node`
- [ ] L10461 `gtk_text_view_get_window_type`
- [ ] L10482 `buffer_to_widget`
- [ ] L10504 `widget_to_text_window`
- [ ] L10518 `buffer_to_text_window`
- [ ] L10559 `gtk_text_view_buffer_to_window_coords`
- [ ] L10625 `widget_to_buffer`
- [ ] L10647 `text_window_to_widget`
- [ ] L10661 `text_window_to_buffer`
- [ ] L10704 `gtk_text_view_window_to_buffer_coords`
- [ ] L10770 `set_window_width`
- [ ] L10808 `set_window_height`
- [ ] L10860 `gtk_text_view_set_border_window_size`
- [ ] L10909 `gtk_text_view_get_border_window_size`
- [ ] L10951 `text_view_child_new_anchored`
- [ ] L10977 `text_view_child_new_window`
- [ ] L11004 `text_view_child_free`
- [ ] L11021 `text_view_child_set_parent_window`
- [ ] L11037 `add_child`
- [ ] L11065 `gtk_text_view_add_child_at_anchor`
- [ ] L11107 `gtk_text_view_add_child_in_window`
- [ ] L11138 `gtk_text_view_move_child`
- [ ] L11185 `gtk_text_view_forward_display_line`
- [ ] L11213 `gtk_text_view_backward_display_line`
- [ ] L11241 `gtk_text_view_forward_display_line_end`
- [ ] L11269 `gtk_text_view_backward_display_line_start`
- [ ] L11292 `gtk_text_view_starts_display_line`
- [ ] L11325 `gtk_text_view_move_visually`
- [ ] L11350 `gtk_text_view_set_input_purpose`
- [ ] L11376 `gtk_text_view_get_input_purpose`
- [ ] L11401 `gtk_text_view_set_input_hints`
- [ ] L11427 `gtk_text_view_get_input_hints`
- [ ] L11452 `gtk_text_view_set_monospace`
- [ ] L11484 `gtk_text_view_get_monospace`
- [ ] L11496 `gtk_text_view_insert_emoji`


#### gtk/gtktogglebutton.c (20 definitions)

- [ ] L167 `gtk_toggle_button_class_init`
- [ ] L230 `gtk_toggle_button_init`
- [ ] L243 `gtk_toggle_button_activatable_interface_init`
- [ ] L251 `gtk_toggle_button_update`
- [ ] L273 `gtk_toggle_button_sync_action_properties`
- [ ] L305 `gtk_toggle_button_new`
- [ ] L319 `gtk_toggle_button_new_with_label`
- [ ] L336 `gtk_toggle_button_new_with_mnemonic`
- [ ] L345 `gtk_toggle_button_set_property`
- [ ] L372 `gtk_toggle_button_get_property`
- [ ] L415 `gtk_toggle_button_set_mode`
- [ ] L448 `gtk_toggle_button_get_mode`
- [ ] L466 `gtk_toggle_button_set_active`
- [ ] L485 `_gtk_toggle_button_set_active`
- [ ] L507 `gtk_toggle_button_get_active`
- [ ] L523 `gtk_toggle_button_toggled`
- [ ] L546 `gtk_toggle_button_set_inconsistent`
- [ ] L579 `gtk_toggle_button_get_inconsistent`
- [ ] L587 `gtk_toggle_button_mnemonic_activate`
- [ ] L605 `gtk_toggle_button_clicked`


#### gtk/gtktoolbar.c (118 definitions)

- [ ] L362 `add_arrow_bindings`
- [ ] L377 `add_ctrl_tab_bindings`
- [ ] L392 `gtk_toolbar_class_init`
- [ ] L713 `toolbar_tool_shell_iface_init`
- [ ] L723 `gtk_toolbar_init`
- [ ] L779 `gtk_toolbar_set_property`
- [ ] L815 `gtk_toolbar_get_property`
- [ ] L847 `gtk_toolbar_map`
- [ ] L859 `gtk_toolbar_unmap`
- [ ] L871 `gtk_toolbar_realize`
- [ ] L909 `gtk_toolbar_unrealize`
- [ ] L925 `gtk_toolbar_render`
- [ ] L953 `gtk_toolbar_draw`
- [ ] L965 `gtk_toolbar_measure`
- [ ] L1083 `gtk_toolbar_get_preferred_width`
- [ ] L1098 `gtk_toolbar_get_preferred_height`
- [ ] L1113 `position`
- [ ] L1146 `compute_intermediate_allocation`
- [ ] L1165 `fixup_allocation_for_rtl`
- [ ] L1172 `fixup_allocation_for_vertical`
- [ ] L1186 `get_item_size`
- [ ] L1211 `slide_idle_handler`
- [ ] L1295 `rect_within`
- [ ] L1305 `gtk_toolbar_begin_sliding`
- [ ] L1405 `gtk_toolbar_stop_sliding`
- [ ] L1439 `remove_item`
- [ ] L1447 `menu_deactivated`
- [ ] L1456 `menu_detached`
- [ ] L1466 `rebuild_menu`
- [ ] L1531 `gtk_toolbar_allocate`
- [ ] L1865 `gtk_toolbar_size_allocate`
- [ ] L1890 `gtk_toolbar_update_button_relief`
- [ ] L1906 `gtk_toolbar_style_updated`
- [ ] L1918 `gtk_toolbar_list_children_in_focus_order`
- [ ] L1962 `gtk_toolbar_focus_home_or_end`
- [ ] L1997 `gtk_toolbar_move_focus`
- [ ] L2032 `gtk_toolbar_focus`
- [ ] L2066 `toolbar_get_settings`
- [ ] L2072 `animation_change_notify`
- [ ] L2089 `settings_change_notify`
- [ ] L2098 `gtk_toolbar_screen_changed`
- [ ] L2137 `find_drop_index`
- [ ] L2229 `reset_all_placeholders`
- [ ] L2243 `physical_to_logical`
- [ ] L2268 `logical_to_physical`
- [ ] L2316 `gtk_toolbar_set_drop_highlight_item`
- [ ] L2426 `gtk_toolbar_get_child_property`
- [ ] L2451 `gtk_toolbar_set_child_property`
- [ ] L2474 `gtk_toolbar_show_all`
- [ ] L2491 `gtk_toolbar_add`
- [ ] L2500 `gtk_toolbar_remove`
- [ ] L2529 `gtk_toolbar_forall`
- [ ] L2562 `gtk_toolbar_child_type`
- [ ] L2568 `gtk_toolbar_reconfigured`
- [ ] L2586 `gtk_toolbar_orientation_changed`
- [ ] L2609 `gtk_toolbar_real_style_changed`
- [ ] L2626 `show_menu`
- [ ] L2675 `gtk_toolbar_arrow_button_clicked`
- [ ] L2693 `gtk_toolbar_arrow_button_press`
- [ ] L2704 `gtk_toolbar_button_press`
- [ ] L2722 `gtk_toolbar_popup_menu`
- [ ] L2742 `gtk_toolbar_new`
- [ ] L2764 `gtk_toolbar_insert`
- [ ] L2792 `gtk_toolbar_get_item_index`
- [ ] L2830 `gtk_toolbar_set_style`
- [ ] L2853 `gtk_toolbar_get_style`
- [ ] L2868 `gtk_toolbar_unset_style`
- [ ] L2899 `gtk_toolbar_get_n_items`
- [ ] L2924 `gtk_toolbar_get_nth_item`
- [ ] L2957 `gtk_toolbar_get_icon_size`
- [ ] L2976 `gtk_toolbar_get_relief_style`
- [ ] L2998 `gtk_toolbar_set_show_arrow`
- [ ] L3033 `gtk_toolbar_get_show_arrow`
- [ ] L3058 `gtk_toolbar_get_drop_index`
- [ ] L3068 `gtk_toolbar_dispose`
- [ ] L3099 `gtk_toolbar_finalize`
- [ ] L3131 `gtk_toolbar_set_icon_size`
- [ ] L3166 `gtk_toolbar_unset_icon_size`
- [ ] L3213 `toolbar_content_new_tool_item`
- [ ] L3255 `toolbar_content_remove`
- [ ] L3272 `toolbar_content_free`
- [ ] L3278 `calculate_max_homogeneous_pixels`
- [ ] L3296 `toolbar_content_draw`
- [ ] L3312 `toolbar_content_visible`
- [ ] L3335 `toolbar_content_size_request`
- [ ] L3350 `toolbar_content_is_homogeneous`
- [ ] L3382 `toolbar_content_is_placeholder`
- [ ] L3391 `toolbar_content_disappearing`
- [ ] L3400 `toolbar_content_get_state`
- [ ] L3406 `toolbar_content_child_visible`
- [ ] L3412 `toolbar_content_get_goal_allocation`
- [ ] L3419 `toolbar_content_get_allocation`
- [ ] L3426 `toolbar_content_set_start_allocation`
- [ ] L3433 `toolbar_content_get_expand`
- [ ] L3443 `toolbar_content_set_goal_allocation`
- [ ] L3450 `toolbar_content_set_child_visible`
- [ ] L3459 `toolbar_content_get_start_allocation`
- [ ] L3466 `toolbar_content_size_allocate`
- [ ] L3475 `toolbar_content_set_state`
- [ ] L3482 `toolbar_content_get_widget`
- [ ] L3489 `toolbar_content_set_disappearing`
- [ ] L3496 `toolbar_content_set_size_request`
- [ ] L3505 `toolbar_content_toolbar_reconfigured`
- [ ] L3512 `toolbar_content_retrieve_menu_item`
- [ ] L3518 `toolbar_content_has_proxy_menu_item`
- [ ] L3535 `toolbar_content_set_unknown_menu_status`
- [ ] L3541 `toolbar_content_is_separator`
- [ ] L3547 `toolbar_content_set_expand`
- [ ] L3554 `toolbar_content_show_all`
- [ ] L3567 `get_button_relief`
- [ ] L3579 `get_max_child_expand`
- [ ] L3591 `_gtk_toolbar_elide_underscores`
- [ ] L3634 `toolbar_get_icon_size`
- [ ] L3643 `toolbar_get_orientation`
- [ ] L3652 `toolbar_get_style`
- [ ] L3661 `toolbar_get_relief_style`
- [ ] L3667 `toolbar_rebuild_menu`
- [ ] L3686 `gtk_toolbar_direction_changed`


#### gtk/gtktooltip.c (36 definitions)

- [ ] L166 `gtk_tooltip_class_init`
- [ ] L176 `gtk_tooltip_init`
- [ ] L198 `gtk_tooltip_dispose`
- [ ] L246 `gtk_tooltip_set_markup`
- [ ] L265 `gtk_tooltip_set_text`
- [ ] L284 `gtk_tooltip_set_icon`
- [ ] L308 `gtk_tooltip_set_icon_from_stock`
- [ ] L332 `gtk_tooltip_set_icon_from_icon_name`
- [ ] L356 `gtk_tooltip_set_icon_from_gicon`
- [ ] L383 `gtk_tooltip_set_custom`
- [ ] L414 `gtk_tooltip_set_tip_area`
- [ ] L440 `gtk_tooltip_trigger_tooltip_query`
- [ ] L469 `gtk_tooltip_reset`
- [ ] L482 `gtk_tooltip_window_hide`
- [ ] L502 `prepend_and_ref_widget`
- [ ] L511 `child_location_foreach`
- [ ] L578 `window_to_alloc`
- [ ] L618 `_gtk_widget_find_at_coords`
- [ ] L708 `find_topmost_widget_coords_from_event`
- [ ] L752 `tooltip_browse_mode_expired`
- [ ] L776 `gtk_tooltip_display_closed`
- [ ] L790 `gtk_tooltip_set_last_window`
- [ ] L825 `gtk_tooltip_run_requery`
- [ ] L866 `gtk_tooltip_position`
- [ ] L987 `gtk_tooltip_show_tooltip`
- [ ] L1067 `gtk_tooltip_hide_tooltip`
- [ ] L1117 `tooltip_popup_timeout`
- [ ] L1139 `gtk_tooltip_start_delay`
- [ ] L1165 `_gtk_tooltip_focus_in`
- [ ] L1219 `_gtk_tooltip_focus_out`
- [ ] L1241 `_gtk_tooltip_toggle_keyboard_mode`
- [ ] L1281 `_gtk_tooltip_hide`
- [ ] L1297 `_gtk_tooltip_hide_in_display`
- [ ] L1313 `tooltips_enabled`
- [ ] L1332 `_gtk_tooltip_handle_event`
- [ ] L1341 `gtk_tooltip_handle_event_internal`


#### gtk/gtktreemodel.c (72 definitions)

- [ ] L300 `gtk_tree_model_get_type`
- [ ] L330 `gtk_tree_model_base_init`
- [ ] L499 `row_inserted_marshal`
- [ ] L532 `row_deleted_marshal`
- [ ] L561 `rows_reordered_marshal`
- [ ] L603 `gtk_tree_path_new`
- [ ] L629 `gtk_tree_path_new_from_string`
- [ ] L679 `gtk_tree_path_new_from_indices`
- [ ] L714 `gtk_tree_path_new_from_indicesv`
- [ ] L744 `gtk_tree_path_to_string`
- [ ] L781 `gtk_tree_path_new_first`
- [ ] L801 `gtk_tree_path_append_index`
- [ ] L831 `gtk_tree_path_prepend_index`
- [ ] L859 `gtk_tree_path_get_depth`
- [ ] L880 `gtk_tree_path_get_indices`
- [ ] L905 `gtk_tree_path_get_indices_with_depth`
- [ ] L923 `gtk_tree_path_free`
- [ ] L941 `gtk_tree_path_copy`
- [ ] L973 `gtk_tree_path_compare`
- [ ] L1005 `gtk_tree_path_is_ancestor`
- [ ] L1038 `gtk_tree_path_is_descendant`
- [ ] L1069 `gtk_tree_path_next`
- [ ] L1088 `gtk_tree_path_prev`
- [ ] L1112 `gtk_tree_path_up`
- [ ] L1131 `gtk_tree_path_down`
- [ ] L1152 `gtk_tree_iter_copy`
- [ ] L1173 `gtk_tree_iter_free`
- [ ] L1197 `gtk_tree_model_get_flags`
- [ ] L1219 `gtk_tree_model_get_n_columns`
- [ ] L1240 `gtk_tree_model_get_column_type`
- [ ] L1266 `gtk_tree_model_get_iter`
- [ ] L1297 `gtk_tree_model_get_iter_from_string`
- [ ] L1335 `gtk_tree_model_get_string_from_iter`
- [ ] L1366 `gtk_tree_model_get_iter_first`
- [ ] L1394 `gtk_tree_model_get_path`
- [ ] L1421 `gtk_tree_model_get_value`
- [ ] L1451 `gtk_tree_model_iter_next`
- [ ] L1466 `gtk_tree_model_iter_previous_default`
- [ ] L1501 `gtk_tree_model_iter_previous`
- [ ] L1538 `gtk_tree_model_iter_children`
- [ ] L1565 `gtk_tree_model_iter_has_child`
- [ ] L1592 `gtk_tree_model_iter_n_children`
- [ ] L1623 `gtk_tree_model_iter_nth_child`
- [ ] L1661 `gtk_tree_model_iter_parent`
- [ ] L1703 `gtk_tree_model_ref_node`
- [ ] L1730 `gtk_tree_model_unref_node`
- [ ] L1764 `gtk_tree_model_get`
- [ ] L1788 `gtk_tree_model_get_valist`
- [ ] L1839 `gtk_tree_model_row_changed`
- [ ] L1859 `gtk_tree_model_row_inserted`
- [ ] L1881 `gtk_tree_model_row_has_child_toggled`
- [ ] L1908 `gtk_tree_model_row_deleted`
- [ ] L1934 `gtk_tree_model_rows_reordered`
- [ ] L1967 `gtk_tree_model_rows_reordered_with_length`
- [ ] L1981 `gtk_tree_model_foreach_helper`
- [ ] L2031 `gtk_tree_model_foreach`
- [ ] L2075 `release_row_references`
- [ ] L2099 `gtk_tree_row_ref_inserted`
- [ ] L2151 `gtk_tree_row_ref_deleted`
- [ ] L2210 `gtk_tree_row_ref_reordered`
- [ ] L2262 `gtk_tree_row_reference_unref_path_helper`
- [ ] L2279 `gtk_tree_row_reference_unref_path`
- [ ] L2308 `gtk_tree_row_reference_new`
- [ ] L2355 `gtk_tree_row_reference_new_proxy`
- [ ] L2421 `gtk_tree_row_reference_get_path`
- [ ] L2445 `gtk_tree_row_reference_get_model`
- [ ] L2462 `gtk_tree_row_reference_valid`
- [ ] L2482 `gtk_tree_row_reference_copy`
- [ ] L2496 `gtk_tree_row_reference_free`
- [ ] L2541 `gtk_tree_row_reference_inserted`
- [ ] L2559 `gtk_tree_row_reference_deleted`
- [ ] L2579 `gtk_tree_row_reference_reordered`


#### gtk/gtktreeselection.c (39 definitions)

- [ ] L108 `gtk_tree_selection_class_init`
- [ ] L161 `gtk_tree_selection_init`
- [ ] L168 `gtk_tree_selection_finalize`
- [ ] L181 `gtk_tree_selection_set_property`
- [ ] L200 `gtk_tree_selection_get_property`
- [ ] L227 `_gtk_tree_selection_new`
- [ ] L246 `_gtk_tree_selection_new_with_tree_view`
- [ ] L267 `_gtk_tree_selection_set_tree_view`
- [ ] L291 `gtk_tree_selection_set_mode`
- [ ] L369 `gtk_tree_selection_get_mode`
- [ ] L391 `gtk_tree_selection_set_select_function`
- [ ] L421 `gtk_tree_selection_get_select_function`
- [ ] L437 `gtk_tree_selection_get_user_data`
- [ ] L453 `gtk_tree_selection_get_tree_view`
- [ ] L480 `gtk_tree_selection_get_selected`
- [ ] L563 `gtk_tree_selection_get_selected_rows`
- [ ] L656 `gtk_tree_selection_count_selected_rows_helper`
- [ ] L684 `gtk_tree_selection_count_selected_rows`
- [ ] L720 `model_changed`
- [ ] L738 `gtk_tree_selection_selected_foreach`
- [ ] L876 `gtk_tree_selection_select_path`
- [ ] L920 `gtk_tree_selection_unselect_path`
- [ ] L960 `gtk_tree_selection_select_iter`
- [ ] L995 `gtk_tree_selection_unselect_iter`
- [ ] L1032 `gtk_tree_selection_path_is_selected`
- [ ] L1072 `gtk_tree_selection_iter_is_selected`
- [ ] L1108 `select_all_helper`
- [ ] L1131 `gtk_tree_selection_real_select_all`
- [ ] L1168 `gtk_tree_selection_select_all`
- [ ] L1189 `unselect_all_helper`
- [ ] L1208 `gtk_tree_selection_real_unselect_all`
- [ ] L1276 `gtk_tree_selection_unselect_all`
- [ ] L1301 `gtk_tree_selection_real_modify_range`
- [ ] L1392 `gtk_tree_selection_select_range`
- [ ] L1422 `gtk_tree_selection_unselect_range`
- [ ] L1440 `_gtk_tree_selection_row_is_selectable`
- [ ] L1484 `_gtk_tree_selection_internal_select_node`
- [ ] L1607 `_gtk_tree_selection_emit_changed`
- [ ] L1616 `gtk_tree_selection_real_select_node`


#### gtk/gtktreestore.c (77 definitions)

- [ ] L198 `validate_tree`
- [ ] L224 `gtk_tree_store_class_init`
- [ ] L234 `gtk_tree_store_tree_model_init`
- [ ] L252 `gtk_tree_store_drag_source_init`
- [ ] L260 `gtk_tree_store_drag_dest_init`
- [ ] L267 `gtk_tree_store_sortable_init`
- [ ] L277 `gtk_tree_store_buildable_init`
- [ ] L284 `gtk_tree_store_init`
- [ ] L319 `gtk_tree_store_new`
- [ ] L359 `gtk_tree_store_newv`
- [ ] L397 `gtk_tree_store_set_column_types`
- [ ] L419 `gtk_tree_store_set_n_columns`
- [ ] L452 `gtk_tree_store_set_column_type`
- [ ] L467 `node_free`
- [ ] L477 `gtk_tree_store_finalize`
- [ ] L509 `gtk_tree_store_get_flags`
- [ ] L515 `gtk_tree_store_get_n_columns`
- [ ] L526 `gtk_tree_store_get_column_type`
- [ ] L540 `gtk_tree_store_get_iter`
- [ ] L580 `gtk_tree_store_get_path`
- [ ] L645 `gtk_tree_store_get_value`
- [ ] L677 `gtk_tree_store_iter_next`
- [ ] L695 `gtk_tree_store_iter_previous`
- [ ] L713 `gtk_tree_store_iter_children`
- [ ] L743 `gtk_tree_store_iter_has_child`
- [ ] L753 `gtk_tree_store_iter_n_children`
- [ ] L776 `gtk_tree_store_iter_nth_child`
- [ ] L809 `gtk_tree_store_iter_parent`
- [ ] L840 `gtk_tree_store_real_set_value`
- [ ] L948 `gtk_tree_store_set_value`
- [ ] L969 `gtk_tree_store_get_compare_func`
- [ ] L995 `gtk_tree_store_set_vector_internal`
- [ ] L1024 `gtk_tree_store_set_valist_internal`
- [ ] L1096 `gtk_tree_store_set_valuesv`
- [ ] L1138 `gtk_tree_store_set_valist`
- [ ] L1184 `gtk_tree_store_set`
- [ ] L1207 `gtk_tree_store_remove`
- [ ] L1280 `gtk_tree_store_insert`
- [ ] L1344 `gtk_tree_store_insert_before`
- [ ] L1425 `gtk_tree_store_insert_after`
- [ ] L1518 `gtk_tree_store_insert_with_values`
- [ ] L1597 `gtk_tree_store_insert_with_valuesv`
- [ ] L1671 `gtk_tree_store_prepend`
- [ ] L1730 `gtk_tree_store_append`
- [ ] L1788 `gtk_tree_store_is_ancestor`
- [ ] L1812 `gtk_tree_store_iter_depth`
- [ ] L1823 `gtk_tree_store_clear_traverse`
- [ ] L1863 `gtk_tree_store_increment_stamp`
- [ ] L1880 `gtk_tree_store_clear`
- [ ] L1889 `gtk_tree_store_iter_is_valid_helper`
- [ ] L1927 `gtk_tree_store_iter_is_valid`
- [ ] L1949 `gtk_tree_store_drag_data_delete`
- [ ] L1969 `gtk_tree_store_drag_data_get`
- [ ] L1994 `copy_node_data`
- [ ] L2030 `recursive_node_copy`
- [ ] L2064 `gtk_tree_store_drag_data_received`
- [ ] L2172 `gtk_tree_store_row_drop_possible`
- [ ] L2236 `gtk_tree_store_reorder_func`
- [ ] L2269 `gtk_tree_store_reorder`
- [ ] L2357 `gtk_tree_store_swap`
- [ ] L2493 `gtk_tree_store_move`
- [ ] L2823 `gtk_tree_store_move_before`
- [ ] L2844 `gtk_tree_store_move_after`
- [ ] L2853 `gtk_tree_store_compare_func`
- [ ] L2908 `gtk_tree_store_sort_helper`
- [ ] L2986 `gtk_tree_store_sort`
- [ ] L3013 `gtk_tree_store_sort_iter_changed`
- [ ] L3208 `gtk_tree_store_get_sort_column_id`
- [ ] L3228 `gtk_tree_store_set_sort_column_id`
- [ ] L3267 `gtk_tree_store_set_sort_func`
- [ ] L3285 `gtk_tree_store_set_default_sort_func`
- [ ] L3310 `gtk_tree_store_has_default_sort_func`
- [ ] L3319 `validate_gnode`
- [ ] L3349 `tree_model_start_element`
- [ ] L3395 `tree_model_end_element`
- [ ] L3444 `gtk_tree_store_buildable_custom_tag_start`
- [ ] L3473 `gtk_tree_store_buildable_custom_finished`


#### gtk/gtktreeview.c (326 definitions)

- [ ] L962 `gtk_tree_view_class_init`
- [ ] L1819 `gtk_tree_view_init`
- [ ] L1929 `gtk_tree_view_set_property`
- [ ] L2041 `gtk_tree_view_get_property`
- [ ] L2125 `gtk_tree_view_finalize`
- [ ] L2134 `gtk_tree_view_buildable_init`
- [ ] L2142 `gtk_tree_view_buildable_add_child`
- [ ] L2151 `gtk_tree_view_buildable_get_internal_child`
- [ ] L2167 `gtk_tree_view_free_rbtree`
- [ ] L2179 `gtk_tree_view_destroy_search_window`
- [ ] L2189 `gtk_tree_view_destroy`
- [ ] L2330 `gtk_tree_view_map_buttons`
- [ ] L2374 `gtk_tree_view_map`
- [ ] L2403 `gtk_tree_view_unmap`
- [ ] L2413 `gtk_tree_view_bin_window_invalidate_handler`
- [ ] L2432 `gtk_tree_view_queue_draw_region`
- [ ] L2449 `gtk_tree_view_realize`
- [ ] L2546 `gtk_tree_view_unrealize`
- [ ] L2627 `gtk_tree_view_update_height`
- [ ] L2648 `gtk_tree_view_get_height`
- [ ] L2657 `gtk_tree_view_get_preferred_width`
- [ ] L2685 `gtk_tree_view_get_preferred_height`
- [ ] L2700 `gtk_tree_view_calculate_width_before_expander`
- [ ] L2721 `gtk_tree_view_size_allocate_columns`
- [ ] L2866 `gtk_tree_view_size_allocate_drag_column`
- [ ] L2885 `gtk_tree_view_size_allocate`
- [ ] L3082 `grab_focus_and_unset_draw_keyfocus`
- [ ] L3095 `row_is_separator`
- [ ] L3122 `gtk_tree_view_get_expander_size`
- [ ] L3136 `get_current_selection_modifiers`
- [ ] L3158 `gtk_tree_view_multipress_gesture_pressed`
- [ ] L3424 `gtk_tree_view_drag_gesture_begin`
- [ ] L3463 `gtk_tree_view_column_multipress_gesture_pressed`
- [ ] L3502 `gtk_tree_view_column_drag_gesture_begin`
- [ ] L3559 `gtk_tree_view_update_button_position`
- [ ] L3576 `gtk_tree_view_button_release_drag_column`
- [ ] L3645 `gtk_tree_view_button_release_column_resize`
- [ ] L3664 `gtk_tree_view_column_drag_gesture_end`
- [ ] L3690 `gtk_tree_view_drag_gesture_end`
- [ ] L3699 `gtk_tree_view_multipress_gesture_released`
- [ ] L3753 `coords_are_over_arrow`
- [ ] L3783 `auto_expand_timeout`
- [ ] L3807 `remove_auto_expand_timeout`
- [ ] L3817 `do_prelight`
- [ ] L3907 `prelight_or_select`
- [ ] L3947 `ensure_unprelighted`
- [ ] L3957 `update_prelight`
- [ ] L4012 `gtk_tree_view_motion_draw_column_motion_arrow`
- [ ] L4259 `gtk_tree_view_motion_resize_column`
- [ ] L4280 `gtk_tree_view_update_current_reorder`
- [ ] L4306 `gtk_tree_view_vertical_autoscroll`
- [ ] L4345 `gtk_tree_view_horizontal_autoscroll`
- [ ] L4378 `gtk_tree_view_motion_drag_column`
- [ ] L4408 `gtk_tree_view_stop_rubber_band`
- [ ] L4462 `gtk_tree_view_update_rubber_band_selection_range`
- [ ] L4557 `gtk_tree_view_update_rubber_band_selection`
- [ ] L4696 `gtk_tree_view_update_rubber_band`
- [ ] L4742 `gtk_tree_view_paint_rubber_band`
- [ ] L4788 `gtk_tree_view_column_drag_gesture_update`
- [ ] L4812 `gtk_tree_view_drag_gesture_update`
- [ ] L4853 `gtk_tree_view_motion`
- [ ] L4886 `invalidate_empty_focus`
- [ ] L4904 `draw_empty`
- [ ] L4929 `gtk_tree_view_draw_line`
- [ ] L4994 `gtk_tree_view_draw_grid_lines`
- [ ] L5039 `gtk_tree_view_bin_draw`
- [ ] L5628 `draw_bin`
- [ ] L5657 `gtk_tree_view_draw`
- [ ] L5765 `gtk_tree_view_get_drop_column`
- [ ] L5970 `gtk_tree_view_search_key_cancels_search`
- [ ] L5979 `gtk_tree_view_key_press`
- [ ] L6186 `gtk_tree_view_key_release`
- [ ] L6201 `gtk_tree_view_enter_notify`
- [ ] L6233 `gtk_tree_view_leave_notify`
- [ ] L6258 `gtk_tree_view_focus_out`
- [ ] L6279 `gtk_tree_view_node_queue_redraw`
- [ ] L6297 `node_is_visible`
- [ ] L6316 `get_separator_height`
- [ ] L6344 `validate_row`
- [ ] L6482 `validate_visible_area`
- [ ] L6851 `initialize_fixed_height_mode`
- [ ] L6888 `do_validate_rows`
- [ ] L7074 `disable_adjustment_animation`
- [ ] L7082 `maybe_reenable_adjustment_animation`
- [ ] L7094 `do_presize_handler`
- [ ] L7129 `presize_handler_callback`
- [ ] L7139 `validate_rows`
- [ ] L7162 `install_presize_handler`
- [ ] L7183 `scroll_sync_handler`
- [ ] L7198 `install_scroll_sync_handler`
- [ ] L7212 `gtk_tree_view_set_top_row`
- [ ] L7234 `gtk_tree_view_dy_to_top_row`
- [ ] L7265 `gtk_tree_view_top_row_to_dy`
- [ ] L7323 `_gtk_tree_view_install_mark_rows_col_dirty`
- [ ] L7340 `_gtk_tree_view_column_autosize`
- [ ] L7357 `set_source_row`
- [ ] L7368 `get_source_row`
- [ ] L7389 `dest_row_free`
- [ ] L7398 `set_dest_row`
- [ ] L7426 `get_dest_row`
- [ ] L7460 `set_status_pending`
- [ ] L7469 `get_status_pending`
- [ ] L7476 `get_info`
- [ ] L7482 `destroy_info`
- [ ] L7488 `ensure_info`
- [ ] L7508 `remove_info`
- [ ] L7515 `drag_scan_timeout`
- [ ] L7569 `add_scroll_timeout`
- [ ] L7580 `remove_scroll_timeout`
- [ ] L7590 `check_model_dnd`
- [ ] L7614 `remove_open_timeout`
- [ ] L7625 `open_row_timeout`
- [ ] L7657 `scroll_row_timeout`
- [ ] L7671 `set_destination_row`
- [ ] L7812 `get_logical_dest_row`
- [ ] L7857 `gtk_tree_view_maybe_begin_dragging_row`
- [ ] L7940 `gtk_tree_view_drag_begin`
- [ ] L7990 `gtk_tree_view_drag_end`
- [ ] L8001 `gtk_tree_view_drag_data_get`
- [ ] L8054 `gtk_tree_view_drag_data_delete`
- [ ] L8087 `gtk_tree_view_drag_leave`
- [ ] L8107 `gtk_tree_view_drag_motion`
- [ ] L8177 `gtk_tree_view_drag_drop`
- [ ] L8242 `gtk_tree_view_drag_data_received`
- [ ] L8376 `gtk_tree_view_remove`
- [ ] L8420 `gtk_tree_view_forall`
- [ ] L8457 `gtk_tree_view_has_can_focus_cell`
- [ ] L8475 `column_sizing_notify`
- [ ] L8500 `gtk_tree_view_set_fixed_height_mode`
- [ ] L8551 `gtk_tree_view_get_fixed_height_mode`
- [ ] L8560 `gtk_tree_view_header_focus`
- [ ] L8724 `search_first_focusable_path`
- [ ] L8767 `gtk_tree_view_focus`
- [ ] L8821 `gtk_tree_view_grab_focus`
- [ ] L8829 `gtk_tree_view_style_updated`
- [ ] L8863 `gtk_tree_view_set_focus_child`
- [ ] L8882 `gtk_tree_view_real_move_cursor`
- [ ] L8951 `gtk_tree_view_put`
- [ ] L8987 `gtk_tree_view_row_changed`
- [ ] L9068 `gtk_tree_view_row_inserted`
- [ ] L9182 `gtk_tree_view_row_has_child_toggled`
- [ ] L9261 `count_children_helper`
- [ ] L9271 `check_selection_helper`
- [ ] L9284 `gtk_tree_view_row_deleted`
- [ ] L9419 `gtk_tree_view_rows_reordered`
- [ ] L9476 `gtk_tree_view_get_background_xrange`
- [ ] L9528 `gtk_tree_view_get_arrow_xrange`
- [ ] L9591 `gtk_tree_view_build_tree`
- [ ] L9657 `gtk_tree_view_clamp_node_visible`
- [ ] L9685 `gtk_tree_view_clamp_column_visible`
- [ ] L9748 `_gtk_tree_path_new_from_rbtree`
- [ ] L9791 `_gtk_tree_view_find_node`
- [ ] L9833 `gtk_tree_view_is_expander_column`
- [ ] L9861 `gtk_tree_view_draw_expanders`
- [ ] L9870 `gtk_tree_view_add_move_binding`
- [ ] L9904 `gtk_tree_view_unref_tree_helper`
- [ ] L9940 `gtk_tree_view_unref_and_check_selection_tree`
- [ ] L9964 `gtk_tree_view_set_column_drag_info`
- [ ] L10071 `_gtk_tree_view_column_start_drag`
- [ ] L10146 `gtk_tree_view_queue_draw_arrow`
- [ ] L10168 `_gtk_tree_view_queue_draw_node`
- [ ] L10201 `gtk_tree_view_get_effective_header_height`
- [ ] L10210 `_gtk_tree_view_get_header_height`
- [ ] L10216 `_gtk_tree_view_get_row_separator_func`
- [ ] L10225 `_gtk_tree_view_get_anchor_path`
- [ ] L10234 `_gtk_tree_view_set_anchor_path`
- [ ] L10250 `_gtk_tree_view_get_rbtree`
- [ ] L10256 `_gtk_tree_view_get_cursor_node`
- [ ] L10274 `_gtk_tree_view_get_header_window`
- [ ] L10280 `_gtk_tree_view_get_focus_column`
- [ ] L10286 `_gtk_tree_view_set_focus_column`
- [ ] L10303 `gtk_tree_view_queue_draw_path`
- [ ] L10319 `gtk_tree_view_draw_arrow`
- [ ] L10390 `gtk_tree_view_focus_to_cursor`
- [ ] L10475 `gtk_tree_view_move_cursor_up_down`
- [ ] L10635 `gtk_tree_view_move_cursor_page_up_down`
- [ ] L10734 `gtk_tree_view_move_cursor_left_right`
- [ ] L10833 `gtk_tree_view_move_cursor_start_end`
- [ ] L10900 `gtk_tree_view_real_select_all`
- [ ] L10914 `gtk_tree_view_real_unselect_all`
- [ ] L10928 `gtk_tree_view_real_select_cursor_row`
- [ ] L11002 `gtk_tree_view_real_toggle_cursor_row`
- [ ] L11045 `gtk_tree_view_real_expand_collapse_cursor_row`
- [ ] L11089 `gtk_tree_view_real_select_cursor_parent`
- [ ] L11138 `gtk_tree_view_search_entry_flush_timeout`
- [ ] L11148 `send_focus_change`
- [ ] L11196 `gtk_tree_view_ensure_interactive_directory`
- [ ] L11286 `gtk_tree_view_real_start_interactive_search`
- [ ] L11369 `gtk_tree_view_start_interactive_search`
- [ ] L11378 `gtk_tree_view_adjustment_changed`
- [ ] L11423 `gtk_tree_view_new`
- [ ] L11437 `gtk_tree_view_new_with_model`
- [ ] L11456 `gtk_tree_view_get_model`
- [ ] L11473 `gtk_tree_view_set_model`
- [ ] L11627 `gtk_tree_view_get_selection`
- [ ] L11646 `gtk_tree_view_get_hadjustment`
- [ ] L11654 `gtk_tree_view_do_get_hadjustment`
- [ ] L11669 `gtk_tree_view_set_hadjustment`
- [ ] L11679 `gtk_tree_view_do_set_hadjustment`
- [ ] L11722 `gtk_tree_view_get_vadjustment`
- [ ] L11730 `gtk_tree_view_do_get_vadjustment`
- [ ] L11745 `gtk_tree_view_set_vadjustment`
- [ ] L11755 `gtk_tree_view_do_set_vadjustment`
- [ ] L11796 `gtk_tree_view_get_headers_visible`
- [ ] L11811 `gtk_tree_view_set_headers_visible`
- [ ] L11880 `gtk_tree_view_columns_autosize`
- [ ] L11909 `gtk_tree_view_set_headers_clickable`
- [ ] L11942 `gtk_tree_view_get_headers_clickable`
- [ ] L11979 `gtk_tree_view_set_rules_hint`
- [ ] L12005 `gtk_tree_view_get_rules_hint`
- [ ] L12024 `gtk_tree_view_set_activate_on_single_click`
- [ ] L12049 `gtk_tree_view_get_activate_on_single_click`
- [ ] L12071 `gtk_tree_view_append_column`
- [ ] L12091 `gtk_tree_view_remove_column`
- [ ] L12170 `gtk_tree_view_insert_column`
- [ ] L12244 `gtk_tree_view_insert_column_with_attributes`
- [ ] L12300 `gtk_tree_view_insert_column_with_data_func`
- [ ] L12334 `gtk_tree_view_get_n_columns`
- [ ] L12352 `gtk_tree_view_get_column`
- [ ] L12376 `gtk_tree_view_get_columns`
- [ ] L12393 `gtk_tree_view_move_column_after`
- [ ] L12457 `gtk_tree_view_set_expander_column`
- [ ] L12481 `gtk_tree_view_get_expander_column`
- [ ] L12512 `gtk_tree_view_set_column_drag_function`
- [ ] L12542 `gtk_tree_view_scroll_to_point`
- [ ] L12588 `gtk_tree_view_scroll_to_cell`
- [ ] L12689 `gtk_tree_view_row_activated`
- [ ] L12700 `gtk_tree_view_expand_all_emission_helper`
- [ ] L12735 `gtk_tree_view_expand_all`
- [ ] L12766 `gtk_tree_view_collapse_all`
- [ ] L12807 `gtk_tree_view_expand_to_path`
- [ ] L12839 `gtk_tree_view_real_expand_row`
- [ ] L12944 `gtk_tree_view_expand_row`
- [ ] L12968 `gtk_tree_view_real_collapse_row`
- [ ] L13101 `gtk_tree_view_collapse_row`
- [ ] L13124 `gtk_tree_view_map_expanded_rows_helper`
- [ ] L13160 `gtk_tree_view_map_expanded_rows`
- [ ] L13188 `gtk_tree_view_row_expanded`
- [ ] L13215 `gtk_tree_view_get_reorderable`
- [ ] L13243 `gtk_tree_view_set_reorderable`
- [ ] L13281 `gtk_tree_view_real_set_cursor`
- [ ] L13381 `gtk_tree_view_get_cursor`
- [ ] L13422 `gtk_tree_view_set_cursor`
- [ ] L13457 `gtk_tree_view_set_cursor_on_cell`
- [ ] L13517 `gtk_tree_view_get_bin_window`
- [ ] L13559 `gtk_tree_view_get_path_at_pos`
- [ ] L13665 `gtk_tree_view_get_cell_area_height`
- [ ] L13688 `gtk_tree_view_get_cell_area_y_offset`
- [ ] L13719 `gtk_tree_view_get_cell_area`
- [ ] L13801 `gtk_tree_view_get_row_height`
- [ ] L13823 `gtk_tree_view_get_row_y_offset`
- [ ] L13853 `gtk_tree_view_get_background_area`
- [ ] L13903 `gtk_tree_view_get_visible_rect`
- [ ] L13937 `gtk_tree_view_convert_widget_to_tree_coords`
- [ ] L13969 `gtk_tree_view_convert_tree_to_widget_coords`
- [ ] L14001 `gtk_tree_view_convert_widget_to_bin_window_coords`
- [ ] L14029 `gtk_tree_view_convert_bin_window_to_widget_coords`
- [ ] L14057 `gtk_tree_view_convert_tree_to_bin_window_coords`
- [ ] L14085 `gtk_tree_view_convert_bin_window_to_tree_coords`
- [ ] L14118 `gtk_tree_view_get_visible_range`
- [ ] L14201 `gtk_tree_view_is_blank_at_pos`
- [ ] L14271 `unset_reorderable`
- [ ] L14293 `gtk_tree_view_enable_model_drag_source`
- [ ] L14331 `gtk_tree_view_enable_model_drag_dest`
- [ ] L14361 `gtk_tree_view_unset_rows_drag_source`
- [ ] L14393 `gtk_tree_view_unset_rows_drag_dest`
- [ ] L14426 `gtk_tree_view_set_drag_dest_row`
- [ ] L14504 `gtk_tree_view_get_drag_dest_row`
- [ ] L14546 `gtk_tree_view_get_dest_row_at_pos`
- [ ] L14644 `gtk_tree_view_create_row_drag_icon`
- [ ] L14810 `gtk_tree_view_set_destroy_count_func`
- [ ] L14842 `gtk_tree_view_set_enable_search`
- [ ] L14866 `gtk_tree_view_get_enable_search`
- [ ] L14883 `gtk_tree_view_get_search_column`
- [ ] L14906 `gtk_tree_view_set_search_column`
- [ ] L14929 `gtk_tree_view_get_search_equal_func`
- [ ] L14948 `gtk_tree_view_set_search_equal_func`
- [ ] L14979 `gtk_tree_view_get_search_entry`
- [ ] L15003 `gtk_tree_view_set_search_entry`
- [ ] L15067 `gtk_tree_view_set_search_position_func`
- [ ] L15095 `gtk_tree_view_get_search_position_func`
- [ ] L15104 `gtk_tree_view_search_window_hide`
- [ ] L15134 `gtk_tree_view_search_position_func`
- [ ] L15176 `gtk_tree_view_search_disable_popdown`
- [ ] L15191 `gtk_tree_view_search_preedit_changed`
- [ ] L15208 `gtk_tree_view_search_commit`
- [ ] L15216 `gtk_tree_view_search_activate`
- [ ] L15240 `gtk_tree_view_real_search_enable_popdown`
- [ ] L15250 `gtk_tree_view_search_enable_popdown`
- [ ] L15259 `gtk_tree_view_search_delete_event`
- [ ] L15271 `gtk_tree_view_search_button_press_event`
- [ ] L15286 `gtk_tree_view_search_scroll_event`
- [ ] L15319 `gtk_tree_view_search_key_press_event`
- [ ] L15396 `gtk_tree_view_search_move`
- [ ] L15450 `gtk_tree_view_search_equal_func`
- [ ] L15506 `gtk_tree_view_search_iter`
- [ ] L15611 `gtk_tree_view_search_init`
- [ ] L15657 `_gtk_tree_view_remove_editable`
- [ ] L15679 `gtk_tree_view_start_editing`
- [ ] L15726 `_gtk_tree_view_add_editable`
- [ ] L15755 `gtk_tree_view_stop_editing`
- [ ] L15792 `gtk_tree_view_set_hover_selection`
- [ ] L15816 `gtk_tree_view_get_hover_selection`
- [ ] L15833 `gtk_tree_view_set_hover_expand`
- [ ] L15857 `gtk_tree_view_get_hover_expand`
- [ ] L15874 `gtk_tree_view_set_rubber_banding`
- [ ] L15900 `gtk_tree_view_get_rubber_banding`
- [ ] L15918 `gtk_tree_view_is_rubber_banding_active`
- [ ] L15940 `gtk_tree_view_get_row_separator_func`
- [ ] L15961 `gtk_tree_view_set_row_separator_func`
- [ ] L15992 `gtk_tree_view_get_grid_lines`
- [ ] L16010 `gtk_tree_view_set_grid_lines`
- [ ] L16079 `gtk_tree_view_get_enable_tree_lines`
- [ ] L16097 `gtk_tree_view_set_enable_tree_lines`
- [ ] L16171 `gtk_tree_view_set_show_expanders`
- [ ] L16197 `gtk_tree_view_get_show_expanders`
- [ ] L16218 `gtk_tree_view_set_level_indentation`
- [ ] L16239 `gtk_tree_view_get_level_indentation`
- [ ] L16259 `gtk_tree_view_set_tooltip_row`
- [ ] L16292 `gtk_tree_view_set_tooltip_cell`
- [ ] L16392 `gtk_tree_view_get_tooltip_context`
- [ ] L16439 `gtk_tree_view_set_tooltip_query_cb`
- [ ] L16512 `gtk_tree_view_set_tooltip_column`
- [ ] L16554 `gtk_tree_view_get_tooltip_column`
- [ ] L16562 `gtk_tree_view_get_border`
- [ ] L16571 `gtk_tree_view_scrollable_init`


#### gtk/gtktreeviewcolumn.c (97 definitions)

- [ ] L221 `gtk_tree_view_column_class_init`
- [ ] L408 `gtk_tree_view_column_custom_tag_end`
- [ ] L419 `gtk_tree_view_column_buildable_init`
- [ ] L427 `gtk_tree_view_column_cell_layout_init`
- [ ] L433 `gtk_tree_view_column_init`
- [ ] L467 `gtk_tree_view_column_constructed`
- [ ] L477 `gtk_tree_view_column_dispose`
- [ ] L524 `gtk_tree_view_column_finalize`
- [ ] L535 `gtk_tree_view_column_set_property`
- [ ] L651 `gtk_tree_view_column_get_property`
- [ ] L766 `gtk_tree_view_column_ensure_cell_area`
- [ ] L799 `gtk_tree_view_column_cell_layout_get_area`
- [ ] L813 `gtk_tree_view_column_create_button`
- [ ] L873 `gtk_tree_view_column_update_button`
- [ ] L1041 `gtk_tree_view_column_button_event`
- [ ] L1099 `gtk_tree_view_column_button_clicked`
- [ ] L1105 `gtk_tree_view_column_mnemonic_activate`
- [ ] L1127 `gtk_tree_view_model_sort_column_changed`
- [ ] L1155 `gtk_tree_view_column_sort`
- [ ] L1203 `gtk_tree_view_column_setup_sort_column_id_callback`
- [ ] L1244 `gtk_tree_view_column_context_changed`
- [ ] L1266 `gtk_tree_view_column_add_editable_callback`
- [ ] L1292 `gtk_tree_view_column_remove_editable_callback`
- [ ] L1310 `_gtk_tree_view_column_realize_button`
- [ ] L1357 `_gtk_tree_view_column_unrealize_button`
- [ ] L1372 `_gtk_tree_view_column_unset_model`
- [ ] L1387 `_gtk_tree_view_column_set_tree_view`
- [ ] L1412 `_gtk_tree_view_column_unset_tree_view`
- [ ] L1438 `_gtk_tree_view_column_has_editable_cell`
- [ ] L1467 `_gtk_tree_view_column_get_edited_cell`
- [ ] L1475 `_gtk_tree_view_column_get_cell_at_pos`
- [ ] L1520 `_gtk_tree_view_column_is_blank_at_pos`
- [ ] L1569 `gtk_tree_view_column_new`
- [ ] L1589 `gtk_tree_view_column_new_with_area`
- [ ] L1629 `gtk_tree_view_column_new_with_attributes`
- [ ] L1659 `gtk_tree_view_column_pack_start`
- [ ] L1677 `gtk_tree_view_column_pack_end`
- [ ] L1691 `gtk_tree_view_column_clear`
- [ ] L1711 `gtk_tree_view_column_add_attribute`
- [ ] L1721 `gtk_tree_view_column_set_attributesv`
- [ ] L1755 `gtk_tree_view_column_set_attributes`
- [ ] L1785 `gtk_tree_view_column_set_cell_data_func`
- [ ] L1807 `gtk_tree_view_column_clear_attributes`
- [ ] L1823 `gtk_tree_view_column_set_spacing`
- [ ] L1851 `gtk_tree_view_column_get_spacing`
- [ ] L1872 `gtk_tree_view_column_set_visible`
- [ ] L1912 `gtk_tree_view_column_get_visible`
- [ ] L1930 `gtk_tree_view_column_set_resizable`
- [ ] L1962 `gtk_tree_view_column_get_resizable`
- [ ] L1978 `gtk_tree_view_column_set_sizing`
- [ ] L2009 `gtk_tree_view_column_get_sizing`
- [ ] L2025 `gtk_tree_view_column_get_width`
- [ ] L2043 `gtk_tree_view_column_get_x_offset`
- [ ] L2051 `_gtk_tree_view_column_request_width`
- [ ] L2095 `_gtk_tree_view_column_allocate`
- [ ] L2156 `gtk_tree_view_column_set_fixed_width`
- [ ] L2188 `gtk_tree_view_column_get_fixed_width`
- [ ] L2204 `gtk_tree_view_column_set_min_width`
- [ ] L2250 `gtk_tree_view_column_get_min_width`
- [ ] L2268 `gtk_tree_view_column_set_max_width`
- [ ] L2314 `gtk_tree_view_column_get_max_width`
- [ ] L2329 `gtk_tree_view_column_clicked`
- [ ] L2351 `gtk_tree_view_column_set_title`
- [ ] L2379 `gtk_tree_view_column_get_title`
- [ ] L2402 `gtk_tree_view_column_set_expand`
- [ ] L2437 `gtk_tree_view_column_get_expand`
- [ ] L2453 `gtk_tree_view_column_set_clickable`
- [ ] L2480 `gtk_tree_view_column_get_clickable`
- [ ] L2496 `gtk_tree_view_column_set_widget`
- [ ] L2528 `gtk_tree_view_column_get_widget`
- [ ] L2545 `gtk_tree_view_column_set_alignment`
- [ ] L2574 `gtk_tree_view_column_get_alignment`
- [ ] L2590 `gtk_tree_view_column_set_reorderable`
- [ ] L2619 `gtk_tree_view_column_get_reorderable`
- [ ] L2636 `gtk_tree_view_column_set_sort_column_id`
- [ ] L2699 `gtk_tree_view_column_get_sort_column_id`
- [ ] L2718 `gtk_tree_view_column_set_sort_indicator`
- [ ] L2742 `gtk_tree_view_column_get_sort_indicator`
- [ ] L2767 `gtk_tree_view_column_set_sort_order`
- [ ] L2789 `gtk_tree_view_column_get_sort_order`
- [ ] L2810 `gtk_tree_view_column_cell_set_cell_data`
- [ ] L2838 `gtk_tree_view_column_cell_get_size`
- [ ] L2892 `_gtk_tree_view_column_cell_render`
- [ ] L2919 `_gtk_tree_view_column_cell_event`
- [ ] L2949 `gtk_tree_view_column_cell_is_visible`
- [ ] L2985 `gtk_tree_view_column_focus_cell`
- [ ] L2995 `_gtk_tree_view_column_cell_set_dirty`
- [ ] L3022 `_gtk_tree_view_column_cell_get_dirty`
- [ ] L3043 `gtk_tree_view_column_cell_get_position`
- [ ] L3089 `gtk_tree_view_column_queue_resize`
- [ ] L3111 `gtk_tree_view_column_get_tree_view`
- [ ] L3129 `gtk_tree_view_column_get_button`
- [ ] L3137 `_gtk_tree_view_column_get_window`
- [ ] L3143 `_gtk_tree_view_column_push_padding`
- [ ] L3150 `_gtk_tree_view_column_get_requested_width`
- [ ] L3160 `_gtk_tree_view_column_get_drag_x`
- [ ] L3166 `_gtk_tree_view_column_get_context`


#### gtk/gtkviewport.c (39 definitions)

- [ ] L149 `gtk_viewport_measure`
- [ ] L173 `viewport_set_hadjustment_values`
- [ ] L228 `viewport_set_vadjustment_values`
- [ ] L273 `gtk_viewport_allocate`
- [ ] L324 `draw_bin`
- [ ] L332 `gtk_viewport_render`
- [ ] L366 `gtk_viewport_class_init`
- [ ] L418 `gtk_viewport_set_property`
- [ ] L461 `gtk_viewport_get_property`
- [ ] L493 `gtk_viewport_init`
- [ ] L537 `gtk_viewport_new`
- [ ] L555 `viewport_disconnect_adjustment`
- [ ] L571 `gtk_viewport_destroy`
- [ ] L585 `gtk_viewport_finalize`
- [ ] L606 `gtk_viewport_get_hadjustment`
- [ ] L624 `gtk_viewport_get_vadjustment`
- [ ] L632 `viewport_set_adjustment`
- [ ] L669 `gtk_viewport_set_hadjustment`
- [ ] L691 `gtk_viewport_set_vadjustment`
- [ ] L711 `gtk_viewport_set_shadow_type`
- [ ] L749 `gtk_viewport_get_shadow_type`
- [ ] L767 `gtk_viewport_get_bin_window`
- [ ] L785 `gtk_viewport_get_view_window`
- [ ] L793 `gtk_viewport_bin_window_invalidate_handler`
- [ ] L808 `gtk_viewport_queue_draw_region`
- [ ] L827 `gtk_viewport_realize`
- [ ] L899 `gtk_viewport_unrealize`
- [ ] L916 `gtk_viewport_map`
- [ ] L927 `gtk_viewport_unmap`
- [ ] L938 `gtk_viewport_draw`
- [ ] L952 `gtk_viewport_update_pixelcache_opacity`
- [ ] L964 `gtk_viewport_remove`
- [ ] L981 `gtk_viewport_add`
- [ ] L999 `gtk_viewport_size_allocate`
- [ ] L1038 `gtk_viewport_adjustment_value_changed`
- [ ] L1065 `gtk_viewport_get_preferred_width`
- [ ] L1077 `gtk_viewport_get_preferred_height`
- [ ] L1089 `gtk_viewport_get_preferred_width_for_height`
- [ ] L1102 `gtk_viewport_get_preferred_height_for_width`


#### gtk/gtkwidget.c (453 definitions)

- [ ] L863 `gtk_widget_get_type`
- [ ] L915 `gtk_widget_get_instance_private`
- [ ] L921 `gtk_widget_base_class_init`
- [ ] L930 `child_property_notify_dispatcher`
- [ ] L942 `gtk_widget_draw_marshaller`
- [ ] L965 `gtk_widget_draw_marshallerv`
- [ ] L996 `gtk_widget_class_init`
- [ ] L3737 `gtk_widget_base_class_finalize`
- [ ] L3755 `gtk_widget_set_property`
- [ ] L3941 `gtk_widget_get_property`
- [ ] L4110 `_gtk_widget_emulate_press`
- [ ] L4185 `_gtk_widget_get_last_event`
- [ ] L4210 `_gtk_widget_get_emulating_sequence`
- [ ] L4252 `gtk_widget_needs_press_emulation`
- [ ] L4286 `_gtk_widget_set_sequence_state_internal`
- [ ] L4378 `_gtk_widget_cancel_sequence`
- [ ] L4416 `gtk_widget_init`
- [ ] L4493 `gtk_widget_dispatch_child_properties_changed`
- [ ] L4516 `gtk_widget_freeze_child_notify`
- [ ] L4543 `gtk_widget_child_notify`
- [ ] L4561 `gtk_widget_thaw_child_notify`
- [ ] L4598 `gtk_widget_new`
- [ ] L4615 `gtk_widget_queue_draw_child`
- [ ] L4638 `gtk_widget_unparent`
- [ ] L4782 `gtk_widget_destroy`
- [ ] L4804 `gtk_widget_destroyed`
- [ ] L4832 `gtk_widget_show`
- [ ] L4868 `gtk_widget_real_show`
- [ ] L4885 `gtk_widget_show_map_callback`
- [ ] L4904 `gtk_widget_show_now`
- [ ] L4935 `gtk_widget_hide`
- [ ] L4975 `gtk_widget_real_hide`
- [ ] L5001 `gtk_widget_hide_on_delete`
- [ ] L5018 `gtk_widget_show_all`
- [ ] L5041 `gtk_widget_map`
- [ ] L5075 `gtk_widget_unmap`
- [ ] L5100 `_gtk_widget_enable_device_events`
- [ ] L5131 `device_enable_foreach`
- [ ] L5139 `device_enable_foreach_window`
- [ ] L5164 `gtk_widget_set_device_enabled_internal`
- [ ] L5195 `gtk_widget_update_devices_mask`
- [ ] L5221 `ref_tick_callback_info`
- [ ] L5227 `unref_tick_callback_info`
- [ ] L5252 `destroy_tick_callback_info`
- [ ] L5264 `destroy_tick_callbacks`
- [ ] L5278 `gtk_widget_on_frame_clock_update`
- [ ] L5346 `gtk_widget_add_tick_callback`
- [ ] L5397 `gtk_widget_remove_tick_callback`
- [ ] L5419 `gtk_widget_has_tick_callback`
- [ ] L5425 `gtk_widget_connect_frame_clock`
- [ ] L5450 `gtk_widget_disconnect_frame_clock`
- [ ] L5497 `gtk_widget_realize`
- [ ] L5568 `gtk_widget_unrealize`
- [ ] L5603 `gtk_widget_real_queue_draw_region`
- [ ] L5630 `gtk_widget_queue_draw_region`
- [ ] L5669 `gtk_widget_queue_draw_area`
- [ ] L5703 `gtk_widget_queue_draw`
- [ ] L5737 `gtk_widget_queue_allocate`
- [ ] L5754 `gtk_widget_queue_resize_internal`
- [ ] L5809 `gtk_widget_queue_resize`
- [ ] L5829 `gtk_widget_queue_resize_no_redraw`
- [ ] L5868 `gtk_widget_get_frame_clock`
- [ ] L5913 `gtk_widget_size_request`
- [ ] L5949 `gtk_widget_get_child_requisition`
- [ ] L5956 `invalidate_predicate`
- [ ] L5972 `gtk_widget_invalidate_widget_windows`
- [ ] L6015 `gtk_widget_size_allocate_with_baseline`
- [ ] L6264 `gtk_widget_size_allocate`
- [ ] L6283 `gtk_widget_common_ancestor`
- [ ] L6348 `gtk_widget_translate_coordinates`
- [ ] L6454 `gtk_widget_real_size_allocate`
- [ ] L6472 `effective_align`
- [ ] L6487 `adjust_for_align`
- [ ] L6520 `adjust_for_margin`
- [ ] L6534 `gtk_widget_real_adjust_size_allocation`
- [ ] L6564 `gtk_widget_real_adjust_baseline_allocation`
- [ ] L6572 `gtk_widget_real_can_activate_accel`
- [ ] L6601 `gtk_widget_can_activate_accel`
- [ ] L6616 `closure_accel_activate`
- [ ] L6634 `closures_destroy`
- [ ] L6647 `widget_new_accel_closure`
- [ ] L6698 `gtk_widget_add_accelerator`
- [ ] L6755 `gtk_widget_remove_accelerator`
- [ ] L6809 `gtk_widget_list_accel_closures`
- [ ] L6829 `destroy_accel_path`
- [ ] L6871 `gtk_widget_set_accel_path`
- [ ] L6904 `_gtk_widget_get_accel_path`
- [ ] L6927 `gtk_widget_mnemonic_activate`
- [ ] L6947 `gtk_widget_real_mnemonic_activate`
- [ ] L6966 `gtk_cairo_is_marked_for_draw`
- [ ] L6972 `gtk_cairo_set_marked_for_draw`
- [ ] L7002 `gtk_cairo_should_draw_window`
- [ ] L7029 `gtk_widget_draw_internal`
- [ ] L7177 `gtk_widget_draw`
- [ ] L7204 `gtk_widget_real_scroll_event`
- [ ] L7212 `gtk_widget_real_button_event`
- [ ] L7220 `gtk_widget_real_motion_event`
- [ ] L7228 `gtk_widget_real_crossing_event`
- [ ] L7236 `gtk_widget_real_key_press_event`
- [ ] L7247 `gtk_widget_real_key_release_event`
- [ ] L7258 `gtk_widget_real_focus_in_event`
- [ ] L7267 `gtk_widget_real_focus_out_event`
- [ ] L7276 `gtk_widget_real_touch_event`
- [ ] L7355 `gtk_widget_real_grab_broken_event`
- [ ] L7383 `gtk_widget_event`
- [ ] L7401 `_gtk_widget_set_captured_event_handler`
- [ ] L7408 `_gtk_widget_get_controllers_evmask`
- [ ] L7428 `_gtk_widget_run_controllers`
- [ ] L7474 `cancel_event_sequence_on_hierarchy`
- [ ] L7496 `_gtk_widget_captured_event`
- [ ] L7545 `_gtk_widget_get_translation_to_window`
- [ ] L7603 `gtk_cairo_transform_to_window`
- [ ] L7642 `gtk_widget_send_expose`
- [ ] L7656 `event_window_is_still_viewable`
- [ ] L7696 `gtk_widget_event_internal`
- [ ] L7853 `gtk_widget_activate`
- [ ] L7869 `gtk_widget_reparent_subwindows`
- [ ] L7924 `gtk_widget_reparent_fixup_child`
- [ ] L7957 `gtk_widget_reparent`
- [ ] L8009 `gtk_widget_intersect`
- [ ] L8058 `gtk_widget_region_intersect`
- [ ] L8086 `_gtk_widget_grab_notify`
- [ ] L8108 `gtk_widget_grab_focus`
- [ ] L8122 `reset_focus_recurse`
- [ ] L8139 `gtk_widget_real_grab_focus`
- [ ] L8209 `gtk_widget_real_query_tooltip`
- [ ] L8231 `gtk_widget_query_tooltip`
- [ ] L8251 `gtk_widget_real_state_flags_changed`
- [ ] L8257 `gtk_widget_real_style_updated`
- [ ] L8309 `gtk_widget_real_show_help`
- [ ] L8323 `gtk_widget_real_focus`
- [ ] L8339 `gtk_widget_real_move_focus`
- [ ] L8352 `gtk_widget_real_keynav_failed`
- [ ] L8385 `gtk_widget_set_can_focus`
- [ ] L8411 `gtk_widget_get_can_focus`
- [ ] L8431 `gtk_widget_has_focus`
- [ ] L8457 `gtk_widget_has_visible_focus`
- [ ] L8492 `gtk_widget_is_focus`
- [ ] L8519 `gtk_widget_set_focus_on_click`
- [ ] L8551 `gtk_widget_get_focus_on_click`
- [ ] L8571 `gtk_widget_set_can_default`
- [ ] L8597 `gtk_widget_get_can_default`
- [ ] L8617 `gtk_widget_has_default`
- [ ] L8625 `_gtk_widget_set_has_default`
- [ ] L8655 `gtk_widget_grab_default`
- [ ] L8685 `gtk_widget_set_receives_default`
- [ ] L8714 `gtk_widget_get_receives_default`
- [ ] L8735 `gtk_widget_has_grab`
- [ ] L8743 `_gtk_widget_set_has_grab`
- [ ] L8766 `gtk_widget_device_is_shadowed`
- [ ] L8817 `gtk_widget_set_name`
- [ ] L8850 `gtk_widget_get_name`
- [ ] L8864 `gtk_widget_update_state_flags`
- [ ] L8918 `gtk_widget_set_state_flags`
- [ ] L8951 `gtk_widget_unset_state_flags`
- [ ] L8981 `gtk_widget_get_state_flags`
- [ ] L9000 `gtk_widget_set_state`
- [ ] L9055 `gtk_widget_get_state`
- [ ] L9091 `gtk_widget_set_visible`
- [ ] L9103 `_gtk_widget_set_visible_flag`
- [ ] L9139 `gtk_widget_get_visible`
- [ ] L9162 `gtk_widget_is_visible`
- [ ] L9198 `gtk_widget_set_has_window`
- [ ] L9218 `gtk_widget_get_has_window`
- [ ] L9240 `gtk_widget_is_toplevel`
- [ ] L9248 `_gtk_widget_set_is_toplevel`
- [ ] L9266 `gtk_widget_is_drawable`
- [ ] L9285 `gtk_widget_get_realized`
- [ ] L9307 `gtk_widget_set_realized`
- [ ] L9326 `gtk_widget_get_mapped`
- [ ] L9346 `gtk_widget_set_mapped`
- [ ] L9372 `gtk_widget_set_app_paintable`
- [ ] L9404 `gtk_widget_get_app_paintable`
- [ ] L9447 `gtk_widget_set_double_buffered`
- [ ] L9475 `gtk_widget_get_double_buffered`
- [ ] L9506 `gtk_widget_set_redraw_on_allocate`
- [ ] L9525 `gtk_widget_set_sensitive`
- [ ] L9580 `gtk_widget_get_sensitive`
- [ ] L9599 `gtk_widget_is_sensitive`
- [ ] L9619 `gtk_widget_set_parent`
- [ ] L9720 `gtk_widget_get_parent`
- [ ] L9728 `_gtk_widget_get_modifier_properties`
- [ ] L9792 `gtk_widget_override_color`
- [ ] L9826 `gtk_widget_override_background_color`
- [ ] L9855 `gtk_widget_override_font`
- [ ] L9888 `gtk_widget_override_symbolic_color`
- [ ] L9926 `gtk_widget_override_cursor`
- [ ] L9945 `gtk_widget_real_direction_changed`
- [ ] L9952 `gtk_widget_real_style_set`
- [ ] L9964 `do_screen_change`
- [ ] L9989 `gtk_widget_propagate_hierarchy_changed_recurse`
- [ ] L10036 `_gtk_widget_propagate_hierarchy_changed`
- [ ] L10065 `gtk_widget_propagate_screen_changed_recurse`
- [ ] L10102 `gtk_widget_is_composited`
- [ ] L10114 `propagate_composited_changed`
- [ ] L10128 `_gtk_widget_propagate_composited_changed`
- [ ] L10142 `_gtk_widget_propagate_screen_changed`
- [ ] L10160 `reset_style_recurse`
- [ ] L10182 `gtk_widget_reset_style`
- [ ] L10201 `gtk_widget_verify_invariants`
- [ ] L10332 `gtk_widget_push_verify_invariants`
- [ ] L10338 `gtk_widget_verify_child_invariants`
- [ ] L10346 `gtk_widget_pop_verify_invariants`
- [ ] L10375 `gtk_widget_peek_pango_context`
- [ ] L10395 `gtk_widget_get_pango_context`
- [ ] L10415 `gtk_widget_get_effective_font_map`
- [ ] L10429 `update_pango_context`
- [ ] L10478 `gtk_widget_update_pango_context`
- [ ] L10498 `gtk_widget_set_font_options`
- [ ] L10529 `gtk_widget_get_font_options`
- [ ] L10537 `gtk_widget_set_font_map_recurse`
- [ ] L10562 `gtk_widget_set_font_map`
- [ ] L10596 `gtk_widget_get_font_map`
- [ ] L10614 `gtk_widget_create_pango_context`
- [ ] L10646 `gtk_widget_create_pango_layout`
- [ ] L10689 `gtk_widget_render_icon_pixbuf`
- [ ] L10726 `gtk_widget_set_parent_window`
- [ ] L10771 `gtk_widget_get_parent_window`
- [ ] L10811 `gtk_widget_set_child_visible`
- [ ] L10865 `gtk_widget_get_child_visible`
- [ ] L10873 `gtk_widget_get_screen_unchecked`
- [ ] L10908 `gtk_widget_get_screen`
- [ ] L10937 `gtk_widget_has_screen`
- [ ] L10945 `_gtk_widget_scale_changed`
- [ ] L10981 `gtk_widget_get_scale_factor`
- [ ] L11025 `gtk_widget_get_display`
- [ ] L11052 `gtk_widget_get_root_window`
- [ ] L11087 `gtk_widget_child_focus`
- [ ] L11153 `gtk_widget_keynav_failed`
- [ ] L11181 `gtk_widget_error_bell`
- [ ] L11204 `gtk_widget_set_usize_internal`
- [ ] L11272 `gtk_widget_set_size_request`
- [ ] L11304 `gtk_widget_get_size_request`
- [ ] L11325 `gtk_widget_has_size_request`
- [ ] L11348 `gtk_widget_set_events`
- [ ] L11386 `gtk_widget_set_device_events`
- [ ] L11424 `gtk_widget_set_device_enabled`
- [ ] L11456 `gtk_widget_get_device_enabled`
- [ ] L11470 `gtk_widget_add_events_internal_list`
- [ ] L11508 `gtk_widget_add_events_internal`
- [ ] L11538 `gtk_widget_add_events`
- [ ] L11570 `gtk_widget_add_device_events`
- [ ] L11640 `gtk_widget_get_toplevel`
- [ ] L11668 `gtk_widget_get_ancestor`
- [ ] L11696 `gtk_widget_set_visual`
- [ ] L11720 `gtk_widget_get_visual`
- [ ] L11763 `gtk_widget_get_settings`
- [ ] L11785 `gtk_widget_get_events`
- [ ] L11806 `gtk_widget_get_device_events`
- [ ] L11837 `gtk_widget_get_pointer`
- [ ] L11883 `gtk_widget_is_ancestor`
- [ ] L11912 `gtk_widget_set_composite_name`
- [ ] L11941 `gtk_widget_get_composite_name`
- [ ] L11972 `gtk_widget_push_composite_child`
- [ ] L11985 `gtk_widget_pop_composite_child`
- [ ] L11992 `gtk_widget_emit_direction_changed`
- [ ] L12044 `gtk_widget_set_direction`
- [ ] L12070 `gtk_widget_get_direction`
- [ ] L12081 `gtk_widget_set_default_direction_recurse`
- [ ] L12107 `gtk_widget_set_default_direction`
- [ ] L12142 `gtk_widget_get_default_direction`
- [ ] L12148 `gtk_widget_constructed`
- [ ] L12166 `gtk_widget_dispose`
- [ ] L12215 `finalize_assertion_weak_ref`
- [ ] L12223 `finalize_assertion_new`
- [ ] L12252 `build_finalize_assertion_list`
- [ ] L12282 `gtk_widget_real_destroy`
- [ ] L12380 `gtk_widget_finalize`
- [ ] L12430 `gtk_widget_real_map`
- [ ] L12454 `gtk_widget_real_unmap`
- [ ] L12476 `gtk_widget_real_realize`
- [ ] L12499 `gtk_widget_real_unrealize`
- [ ] L12534 `gtk_widget_real_adjust_size_request`
- [ ] L12565 `gtk_widget_real_adjust_baseline_request`
- [ ] L12585 `is_my_window`
- [ ] L12602 `_gtk_widget_get_device_window`
- [ ] L12621 `list_devices`
- [ ] L12656 `_gtk_widget_list_devices`
- [ ] L12680 `synth_crossing`
- [ ] L12751 `_gtk_widget_synthesize_crossing`
- [ ] L12910 `gtk_widget_propagate_state`
- [ ] L13026 `gtk_widget_shape_combine_region`
- [ ] L13063 `gtk_widget_update_input_shape`
- [ ] L13103 `gtk_widget_set_csd_input_shape`
- [ ] L13127 `gtk_widget_input_shape_combine_region`
- [ ] L13156 `gtk_widget_class_install_style_property_parser`
- [ ] L13187 `gtk_widget_class_install_style_property`
- [ ] L13213 `gtk_widget_class_find_style_property`
- [ ] L13238 `gtk_widget_class_list_style_properties`
- [ ] L13262 `gtk_widget_style_get_property`
- [ ] L13320 `gtk_widget_style_get_valist`
- [ ] L13382 `gtk_widget_style_get`
- [ ] L13406 `gtk_requisition_new`
- [ ] L13420 `gtk_requisition_copy`
- [ ] L13432 `gtk_requisition_free`
- [ ] L13455 `gtk_widget_class_set_accessible_type`
- [ ] L13493 `gtk_widget_class_set_accessible_role`
- [ ] L13518 `_gtk_widget_peek_accessible`
- [ ] L13543 `gtk_widget_get_accessible`
- [ ] L13551 `gtk_widget_real_get_accessible`
- [ ] L13609 `gtk_widget_accessible_interface_init`
- [ ] L13615 `gtk_widget_ref_accessible`
- [ ] L13630 `gtk_widget_update_computed_expand`
- [ ] L13682 `gtk_widget_queue_compute_expand`
- [ ] L13740 `gtk_widget_compute_expand`
- [ ] L13758 `gtk_widget_set_expand`
- [ ] L13811 `gtk_widget_set_expand_set`
- [ ] L13866 `gtk_widget_get_hexpand`
- [ ] L13905 `gtk_widget_set_hexpand`
- [ ] L13931 `gtk_widget_get_hexpand_set`
- [ ] L13960 `gtk_widget_set_hexpand_set`
- [ ] L13981 `gtk_widget_get_vexpand`
- [ ] L13999 `gtk_widget_set_vexpand`
- [ ] L14019 `gtk_widget_get_vexpand_set`
- [ ] L14037 `gtk_widget_set_vexpand_set`
- [ ] L14054 `gtk_widget_buildable_interface_init`
- [ ] L14071 `gtk_widget_buildable_set_name`
- [ ] L14079 `gtk_widget_buildable_get_name`
- [ ] L14085 `gtk_widget_buildable_get_internal_child`
- [ ] L14128 `gtk_widget_buildable_set_buildable_property`
- [ ] L14160 `free_action`
- [ ] L14169 `free_relation`
- [ ] L14176 `gtk_widget_buildable_parser_finished`
- [ ] L14233 `accessibility_start_element`
- [ ] L14328 `accessibility_text`
- [ ] L14361 `accel_group_start_element`
- [ ] L14442 `style_start_element`
- [ ] L14492 `gtk_widget_buildable_custom_tag_start`
- [ ] L14543 `_gtk_widget_buildable_finish_accelerator`
- [ ] L14581 `gtk_widget_buildable_custom_finished`
- [ ] L14674 `gtk_widget_real_get_request_mode`
- [ ] L14681 `gtk_widget_real_get_width`
- [ ] L14690 `gtk_widget_real_get_height`
- [ ] L14699 `gtk_widget_real_get_height_for_width`
- [ ] L14708 `gtk_widget_real_get_width_for_height`
- [ ] L14730 `gtk_widget_get_halign`
- [ ] L14751 `gtk_widget_set_halign`
- [ ] L14776 `gtk_widget_get_valign_with_baseline`
- [ ] L14798 `gtk_widget_get_valign`
- [ ] L14817 `gtk_widget_set_valign`
- [ ] L14843 `gtk_widget_get_margin_left`
- [ ] L14863 `gtk_widget_set_margin_left`
- [ ] L14895 `gtk_widget_get_margin_right`
- [ ] L14915 `gtk_widget_set_margin_right`
- [ ] L14945 `gtk_widget_get_margin_start`
- [ ] L14966 `gtk_widget_set_margin_start`
- [ ] L15002 `gtk_widget_get_margin_end`
- [ ] L15023 `gtk_widget_set_margin_end`
- [ ] L15059 `gtk_widget_get_margin_top`
- [ ] L15077 `gtk_widget_set_margin_top`
- [ ] L15102 `gtk_widget_get_margin_bottom`
- [ ] L15120 `gtk_widget_set_margin_bottom`
- [ ] L15156 `gtk_widget_get_clipboard`
- [ ] L15187 `gtk_widget_list_mnemonic_labels`
- [ ] L15215 `gtk_widget_add_mnemonic_label`
- [ ] L15244 `gtk_widget_remove_mnemonic_label`
- [ ] L15273 `gtk_widget_get_no_show_all`
- [ ] L15294 `gtk_widget_set_no_show_all`
- [ ] L15311 `gtk_widget_real_set_has_tooltip`
- [ ] L15353 `gtk_widget_set_tooltip_window`
- [ ] L15390 `gtk_widget_get_tooltip_window`
- [ ] L15408 `gtk_widget_trigger_tooltip_query`
- [ ] L15417 `tooltip_query_idle`
- [ ] L15429 `gtk_widget_queue_tooltip_query`
- [ ] L15459 `gtk_widget_set_tooltip_text`
- [ ] L15479 `gtk_widget_get_tooltip_text`
- [ ] L15507 `gtk_widget_set_tooltip_markup`
- [ ] L15527 `gtk_widget_get_tooltip_markup`
- [ ] L15549 `gtk_widget_set_has_tooltip`
- [ ] L15569 `gtk_widget_get_has_tooltip`
- [ ] L15592 `gtk_widget_get_clip`
- [ ] L15624 `gtk_widget_set_clip`
- [ ] L15698 `_gtk_widget_set_simple_clip`
- [ ] L15759 `gtk_widget_get_allocated_size`
- [ ] L15801 `gtk_widget_get_allocation`
- [ ] L15832 `gtk_widget_set_allocation`
- [ ] L15858 `gtk_widget_get_allocated_width`
- [ ] L15876 `gtk_widget_get_allocated_height`
- [ ] L15897 `gtk_widget_get_allocated_baseline`
- [ ] L15925 `gtk_widget_get_requisition`
- [ ] L15954 `gtk_widget_set_window`
- [ ] L15989 `gtk_widget_register_window`
- [ ] L16019 `gtk_widget_unregister_window`
- [ ] L16047 `gtk_widget_get_window`
- [ ] L16064 `gtk_widget_get_support_multidevice`
- [ ] L16084 `gtk_widget_set_support_multidevice`
- [ ] L16105 `gtk_widget_update_alpha`
- [ ] L16160 `gtk_widget_set_opacity`
- [ ] L16196 `gtk_widget_get_opacity`
- [ ] L16204 `_gtk_widget_set_has_focus`
- [ ] L16250 `gtk_widget_send_focus_change`
- [ ] L16282 `gtk_widget_in_destruction`
- [ ] L16288 `_gtk_widget_get_in_reparent`
- [ ] L16294 `_gtk_widget_set_in_reparent`
- [ ] L16301 `_gtk_widget_get_anchored`
- [ ] L16307 `_gtk_widget_set_anchored`
- [ ] L16314 `_gtk_widget_get_shadowed`
- [ ] L16320 `_gtk_widget_set_shadowed`
- [ ] L16327 `_gtk_widget_get_alloc_needed`
- [ ] L16333 `gtk_widget_set_alloc_needed`
- [ ] L16367 `gtk_widget_needs_allocate`
- [ ] L16381 `gtk_widget_ensure_allocate`
- [ ] L16415 `gtk_widget_queue_resize_on_widget`
- [ ] L16424 `gtk_widget_ensure_resize`
- [ ] L16436 `_gtk_widget_add_sizegroup`
- [ ] L16449 `_gtk_widget_remove_sizegroup`
- [ ] L16462 `_gtk_widget_get_sizegroups`
- [ ] L16471 `_gtk_widget_add_attached_window`
- [ ] L16478 `_gtk_widget_remove_attached_window`
- [ ] L16499 `gtk_widget_path_append_for_widget`
- [ ] L16526 `_gtk_widget_create_path`
- [ ] L16569 `gtk_widget_get_path`
- [ ] L16589 `gtk_widget_clear_path`
- [ ] L16607 `gtk_widget_class_set_css_name`
- [ ] L16632 `gtk_widget_class_get_css_name`
- [ ] L16640 `_gtk_widget_style_context_invalidated`
- [ ] L16646 `gtk_widget_get_css_node`
- [ ] L16652 `_gtk_widget_peek_style_context`
- [ ] L16669 `gtk_widget_get_style_context`
- [ ] L16705 `_gtk_widget_invalidate_style_context`
- [ ] L16726 `gtk_widget_get_modifier_mask`
- [ ] L16740 `_gtk_widget_get_style`
- [ ] L16746 `_gtk_widget_set_style`
- [ ] L16754 `_gtk_widget_get_parent_muxer`
- [ ] L16776 `_gtk_widget_update_parent_muxer`
- [ ] L16789 `_gtk_widget_get_action_muxer`
- [ ] L16830 `gtk_widget_insert_action_group`
- [ ] L16851 `template_child_class_new`
- [ ] L16865 `template_child_class_free`
- [ ] L16875 `callback_symbol_new`
- [ ] L16887 `callback_symbol_free`
- [ ] L16897 `template_data_free`
- [ ] L16914 `get_auto_child_hash`
- [ ] L16955 `setup_template_child`
- [ ] L17015 `gtk_widget_init_template`
- [ ] L17113 `gtk_widget_class_set_template`
- [ ] L17137 `gtk_widget_class_set_template_from_resource`
- [ ] L17182 `gtk_widget_class_bind_template_callback_full`
- [ ] L17214 `gtk_widget_class_set_connect_func`
- [ ] L17267 `gtk_widget_class_bind_template_child_full`
- [ ] L17304 `gtk_widget_get_template_child`
- [ ] L17335 `gtk_widget_list_action_prefixes`
- [ ] L17364 `gtk_widget_get_action_group`
- [ ] L17380 `event_controller_grab_notify`
- [ ] L17396 `_gtk_widget_update_evmask`
- [ ] L17407 `event_controller_sequence_state_changed`
- [ ] L17432 `_gtk_widget_has_controller`
- [ ] L17453 `_gtk_widget_add_controller`
- [ ] L17490 `_gtk_widget_remove_controller`
- [ ] L17515 `_gtk_widget_list_controllers`
- [ ] L17539 `_gtk_widget_consumes_motion`
- [ ] L17568 `gtk_widget_reset_controllers`
- [ ] L17587 `gtk_widget_render`


#### gtk/gtkwindow.c (329 definitions)

- [ ] L622 `add_tab_bindings`
- [ ] L635 `add_arrow_bindings`
- [ ] L656 `extract_time_from_startup_id`
- [ ] L680 `startup_id_is_fake`
- [ ] L686 `gtk_window_class_init`
- [ ] L1296 `gtk_window_is_maximized`
- [ ] L1306 `_gtk_window_toggle_maximized`
- [ ] L1317 `send_delete_event`
- [ ] L1355 `gtk_window_close`
- [ ] L1368 `popover_destroy`
- [ ] L1386 `gtk_window_titlebar_action`
- [ ] L1469 `multipress_gesture_pressed_cb`
- [ ] L1575 `drag_gesture_begin_cb`
- [ ] L1614 `drag_gesture_update_cb`
- [ ] L1676 `node_style_changed_cb`
- [ ] L1687 `gtk_window_init`
- [ ] L1772 `gtk_window_constructed`
- [ ] L1806 `gtk_window_set_property`
- [ ] L1921 `gtk_window_get_property`
- [ ] L2048 `gtk_window_buildable_interface_init`
- [ ] L2059 `gtk_window_buildable_add_child`
- [ ] L2073 `gtk_window_buildable_set_buildable_property`
- [ ] L2094 `item_data_free`
- [ ] L2103 `item_list_free`
- [ ] L2111 `gtk_window_buildable_parser_finished`
- [ ] L2145 `window_start_element`
- [ ] L2207 `focus_start_element`
- [ ] L2248 `gtk_window_buildable_custom_tag_start`
- [ ] L2293 `gtk_window_buildable_custom_finished`
- [ ] L2358 `gtk_window_new`
- [ ] L2370 `gtk_window_set_title_internal`
- [ ] L2419 `gtk_window_set_title`
- [ ] L2438 `gtk_window_get_title`
- [ ] L2463 `gtk_window_set_wmclass`
- [ ] L2503 `gtk_window_set_role`
- [ ] L2544 `gtk_window_set_startup_id`
- [ ] L2598 `gtk_window_get_role`
- [ ] L2618 `gtk_window_set_focus`
- [ ] L2661 `_gtk_window_internal_set_focus`
- [ ] L2691 `gtk_window_set_default`
- [ ] L2756 `gtk_window_get_default_widget`
- [ ] L2764 `handle_keys_changed`
- [ ] L2781 `_gtk_window_notify_keys_changed`
- [ ] L2802 `gtk_window_add_accel_group`
- [ ] L2823 `gtk_window_remove_accel_group`
- [ ] L2837 `gtk_window_get_mnemonic_hash`
- [ ] L2857 `gtk_window_add_mnemonic`
- [ ] L2878 `gtk_window_remove_mnemonic`
- [ ] L2901 `gtk_window_mnemonic_activate`
- [ ] L2930 `gtk_window_set_mnemonic_modifier`
- [ ] L2955 `gtk_window_get_mnemonic_modifier`
- [ ] L2972 `gtk_window_set_position`
- [ ] L3014 `gtk_window_activate_focus`
- [ ] L3042 `gtk_window_get_focus`
- [ ] L3068 `gtk_window_activate_default`
- [ ] L3100 `gtk_window_set_modal`
- [ ] L3144 `gtk_window_get_modal`
- [ ] L3164 `gtk_window_list_toplevels`
- [ ] L3176 `remove_attach_widget`
- [ ] L3189 `gtk_window_dispose`
- [ ] L3211 `parent_destroyed_callback`
- [ ] L3217 `connect_parent_destroyed`
- [ ] L3231 `disconnect_parent_destroyed`
- [ ] L3244 `gtk_window_transient_parent_realized`
- [ ] L3253 `gtk_window_transient_parent_unrealized`
- [ ] L3262 `gtk_window_transient_parent_screen_changed`
- [ ] L3270 `gtk_window_unset_transient_for`
- [ ] L3328 `gtk_window_set_transient_for`
- [ ] L3400 `gtk_window_get_transient_for`
- [ ] L3430 `gtk_window_set_attached_to`
- [ ] L3476 `gtk_window_get_attached_to`
- [ ] L3502 `gtk_window_set_opacity`
- [ ] L3521 `gtk_window_get_opacity`
- [ ] L3539 `gtk_window_get_application`
- [ ] L3547 `gtk_window_release_application`
- [ ] L3583 `gtk_window_set_application`
- [ ] L3628 `gtk_window_set_type_hint`
- [ ] L3661 `gtk_window_get_type_hint`
- [ ] L3679 `gtk_window_set_skip_taskbar_hint`
- [ ] L3711 `gtk_window_get_skip_taskbar_hint`
- [ ] L3732 `gtk_window_set_skip_pager_hint`
- [ ] L3764 `gtk_window_get_skip_pager_hint`
- [ ] L3782 `gtk_window_set_urgency_hint`
- [ ] L3814 `gtk_window_get_urgency_hint`
- [ ] L3832 `gtk_window_set_accept_focus`
- [ ] L3864 `gtk_window_get_accept_focus`
- [ ] L3883 `gtk_window_set_focus_on_map`
- [ ] L3916 `gtk_window_get_focus_on_map`
- [ ] L3934 `gtk_window_set_destroy_with_parent`
- [ ] L3970 `gtk_window_get_destroy_with_parent`
- [ ] L3978 `gtk_window_apply_hide_titlebar_when_maximized`
- [ ] L4011 `gtk_window_set_hide_titlebar_when_maximized`
- [ ] L4038 `gtk_window_get_hide_titlebar_when_maximized`
- [ ] L4046 `gtk_window_get_geometry_info`
- [ ] L4092 `gtk_window_set_geometry_hints`
- [ ] L4120 `unset_titlebar`
- [ ] L4136 `gtk_window_supports_client_shadow`
- [ ] L4178 `gtk_window_enable_csd`
- [ ] L4202 `on_titlebar_title_notify`
- [ ] L4231 `gtk_window_set_titlebar`
- [ ] L4294 `gtk_window_get_titlebar`
- [ ] L4308 `_gtk_window_titlebar_shows_app_menu`
- [ ] L4319 `update_shadow_width`
- [ ] L4353 `gtk_window_set_decorated`
- [ ] L4403 `gtk_window_get_decorated`
- [ ] L4429 `gtk_window_set_deletable`
- [ ] L4474 `gtk_window_get_deletable`
- [ ] L4482 `get_icon_info`
- [ ] L4488 `free_icon_info`
- [ ] L4496 `ensure_icon_info`
- [ ] L4515 `icon_list_from_theme`
- [ ] L4555 `gtk_window_realize_icon`
- [ ] L4630 `icon_from_list`
- [ ] L4656 `icon_from_name`
- [ ] L4665 `gtk_window_get_icon_for_size`
- [ ] L4698 `gtk_window_unrealize_icon`
- [ ] L4747 `gtk_window_set_icon_list`
- [ ] L4790 `gtk_window_get_icon_list`
- [ ] L4830 `gtk_window_set_icon`
- [ ] L4849 `update_themed_icon`
- [ ] L4874 `gtk_window_set_icon_name`
- [ ] L4912 `gtk_window_get_icon_name`
- [ ] L4934 `gtk_window_get_icon`
- [ ] L4950 `load_pixbuf_verbosely`
- [ ] L4990 `gtk_window_set_icon_from_file`
- [ ] L5020 `gtk_window_set_default_icon_list`
- [ ] L5069 `gtk_window_set_default_icon`
- [ ] L5091 `gtk_window_set_default_icon_name`
- [ ] L5141 `gtk_window_get_default_icon_name`
- [ ] L5160 `gtk_window_set_default_icon_from_file`
- [ ] L5187 `gtk_window_get_default_icon_list`
- [ ] L5196 `gtk_window_update_csd_size`
- [ ] L5241 `gtk_window_set_default_size_internal`
- [ ] L5335 `gtk_window_set_default_size`
- [ ] L5362 `gtk_window_set_default_geometry`
- [ ] L5386 `gtk_window_get_default_size`
- [ ] L5440 `gtk_window_resize`
- [ ] L5474 `gtk_window_resize_to_geometry`
- [ ] L5563 `gtk_window_get_size`
- [ ] L5600 `gtk_window_translate_csd_pos`
- [ ] L5723 `gtk_window_move`
- [ ] L5828 `gtk_window_get_position`
- [ ] L5967 `gtk_window_reshow_with_initial_size`
- [ ] L5981 `gtk_window_destroy`
- [ ] L6014 `gtk_window_finalize`
- [ ] L6079 `get_default_title`
- [ ] L6093 `update_csd_visibility`
- [ ] L6112 `update_window_buttons`
- [ ] L6124 `create_titlebar`
- [ ] L6144 `_gtk_window_request_csd`
- [ ] L6152 `gtk_window_should_use_csd`
- [ ] L6191 `create_decoration`
- [ ] L6217 `gtk_window_show`
- [ ] L6261 `gtk_window_hide`
- [ ] L6280 `popover_unmap`
- [ ] L6297 `popover_map`
- [ ] L6310 `gtk_window_notify_startup`
- [ ] L6340 `gtk_window_map`
- [ ] L6445 `gtk_window_map_event`
- [ ] L6463 `gtk_window_unmap`
- [ ] L6531 `gtk_window_set_unlimited_guessed_size`
- [ ] L6542 `gtk_window_force_resize`
- [ ] L6550 `gtk_window_fixate_size`
- [ ] L6573 `gtk_window_guess_default_size`
- [ ] L6632 `gtk_window_get_remembered_size`
- [ ] L6660 `popover_get_rect`
- [ ] L6770 `popover_realize`
- [ ] L6820 `check_scale_changed`
- [ ] L6833 `sum_borders`
- [ ] L6843 `max_borders`
- [ ] L6853 `subtract_borders`
- [ ] L6863 `get_shadow_width`
- [ ] L6919 `update_corner_windows`
- [ ] L7082 `update_border_windows`
- [ ] L7288 `corner_rect`
- [ ] L7296 `subtract_decoration_corners_from_region`
- [ ] L7336 `update_opaque_region`
- [ ] L7384 `update_realized_window_properties`
- [ ] L7402 `gtk_window_realize`
- [ ] L7680 `popover_unrealize`
- [ ] L7696 `gtk_window_unrealize`
- [ ] L7758 `update_window_style_classes`
- [ ] L7807 `popover_size_allocate`
- [ ] L7855 `_gtk_window_set_allocation`
- [ ] L7943 `gtk_window_restack_popovers`
- [ ] L7959 `gtk_window_size_allocate`
- [ ] L7976 `gtk_window_configure_event`
- [ ] L8044 `update_edge_constraints`
- [ ] L8063 `gtk_window_state_event`
- [ ] L8120 `gtk_window_set_has_resize_grip`
- [ ] L8139 `gtk_window_resize_grip_is_visible`
- [ ] L8159 `gtk_window_get_has_resize_grip`
- [ ] L8183 `gtk_window_get_resize_grip_area`
- [ ] L8197 `_gtk_window_query_nonaccels`
- [ ] L8249 `gtk_window_propagate_key_event`
- [ ] L8293 `gtk_window_key_press_event`
- [ ] L8315 `gtk_window_key_release_event`
- [ ] L8333 `get_active_region_type`
- [ ] L8359 `controller_handle_wm_event`
- [ ] L8381 `gtk_window_handle_wm_event`
- [ ] L8407 `_gtk_window_check_handle_wm_event`
- [ ] L8437 `gtk_window_event`
- [ ] L8447 `gtk_window_real_activate_default`
- [ ] L8453 `gtk_window_real_activate_focus`
- [ ] L8459 `do_focus_change`
- [ ] L8510 `gtk_window_has_mnemonic_modifier_pressed`
- [ ] L8540 `gtk_window_focus_in_event`
- [ ] L8563 `gtk_window_focus_out_event`
- [ ] L8578 `_gtk_window_has_popover`
- [ ] L8596 `gtk_window_remove`
- [ ] L8610 `gtk_window_check_resize`
- [ ] L8623 `gtk_window_forall`
- [ ] L8653 `gtk_window_focus`
- [ ] L8733 `gtk_window_move_focus`
- [ ] L8749 `gtk_window_real_set_focus`
- [ ] L8850 `gtk_window_get_preferred_width`
- [ ] L8907 `gtk_window_get_preferred_width_for_height`
- [ ] L8977 `gtk_window_get_preferred_height`
- [ ] L9037 `gtk_window_get_preferred_height_for_width`
- [ ] L9103 `gtk_window_state_flags_changed`
- [ ] L9117 `gtk_window_style_updated`
- [ ] L9154 `_gtk_window_unset_focus_and_default`
- [ ] L9193 `popup_menu_detach`
- [ ] L9200 `gtk_window_get_state`
- [ ] L9216 `restore_window_clicked`
- [ ] L9237 `move_window_clicked`
- [ ] L9249 `resize_window_clicked`
- [ ] L9262 `minimize_window_clicked`
- [ ] L9276 `maximize_window_clicked`
- [ ] L9291 `ontop_window_clicked`
- [ ] L9300 `close_window_clicked`
- [ ] L9310 `gtk_window_do_popup_fallback`
- [ ] L9415 `gtk_window_do_popup`
- [ ] L9428 `geometry_size_to_pixels`
- [ ] L9464 `gtk_window_compute_configure_request_size`
- [ ] L9541 `get_effective_position`
- [ ] L9555 `get_center_monitor_of_window`
- [ ] L9568 `get_monitor_containing_pointer`
- [ ] L9582 `center_window_on_monitor`
- [ ] L9611 `clamp`
- [ ] L9626 `clamp_window_to_rectangle`
- [ ] L9642 `gtk_window_compute_configure_request`
- [ ] L9789 `gtk_window_constrain_position`
- [ ] L9812 `gtk_window_move_resize`
- [ ] L10216 `gtk_window_compare_hints`
- [ ] L10257 `gtk_window_constrain_size`
- [ ] L10288 `gtk_window_update_fixed_size`
- [ ] L10334 `gtk_window_compute_hints`
- [ ] L10447 `gtk_window_draw`
- [ ] L10549 `gtk_window_present`
- [ ] L10582 `gtk_window_present_with_time`
- [ ] L10651 `gtk_window_iconify`
- [ ] L10679 `gtk_window_deiconify`
- [ ] L10711 `gtk_window_stick`
- [ ] L10740 `gtk_window_unstick`
- [ ] L10775 `gtk_window_maximize`
- [ ] L10804 `gtk_window_unmaximize`
- [ ] L10836 `gtk_window_fullscreen`
- [ ] L10865 `gtk_window_fullscreen_on_monitor`
- [ ] L10909 `gtk_window_unfullscreen`
- [ ] L10953 `gtk_window_set_keep_above`
- [ ] L11000 `gtk_window_set_keep_below`
- [ ] L11027 `gtk_window_set_resizable`
- [ ] L11059 `gtk_window_get_resizable`
- [ ] L11080 `gtk_window_set_gravity`
- [ ] L11110 `gtk_window_get_gravity`
- [ ] L11134 `gtk_window_begin_resize_drag`
- [ ] L11172 `gtk_window_begin_move_drag`
- [ ] L11205 `gtk_window_set_screen`
- [ ] L11283 `gtk_window_set_theme_variant`
- [ ] L11303 `gtk_window_on_theme_variant_changed`
- [ ] L11313 `gtk_window_on_composited_changed`
- [ ] L11323 `gtk_window_check_screen`
- [ ] L11348 `gtk_window_get_screen`
- [ ] L11356 `_gtk_window_get_screen`
- [ ] L11378 `gtk_window_is_active`
- [ ] L11398 `gtk_window_has_toplevel_focus`
- [ ] L11418 `gtk_window_get_group`
- [ ] L11444 `gtk_window_has_group`
- [ ] L11452 `_gtk_window_get_window_group`
- [ ] L11458 `_gtk_window_set_window_group`
- [ ] L11508 `read_int`
- [ ] L11550 `gtk_XParseGeometry`
- [ ] L11728 `gtk_window_parse_geometry`
- [ ] L11822 `gtk_window_activate_menubar`
- [ ] L11895 `gtk_window_mnemonic_hash_foreach`
- [ ] L11909 `_gtk_window_keys_foreach`
- [ ] L11958 `gtk_window_keys_changed`
- [ ] L11974 `window_key_entry_destroy`
- [ ] L11980 `add_to_key_hash`
- [ ] L12009 `gtk_window_get_key_hash`
- [ ] L12026 `gtk_window_free_key_hash`
- [ ] L12051 `gtk_window_activate_key`
- [ ] L12145 `window_update_has_focus`
- [ ] L12182 `_gtk_window_set_is_active`
- [ ] L12214 `_gtk_window_set_is_toplevel`
- [ ] L12283 `_gtk_window_set_has_toplevel_focus`
- [ ] L12320 `gtk_window_set_auto_startup_notification`
- [ ] L12336 `gtk_window_get_window_type`
- [ ] L12355 `gtk_window_get_mnemonics_visible`
- [ ] L12372 `gtk_window_set_mnemonics_visible`
- [ ] L12399 `schedule_mnemonics_visible_cb`
- [ ] L12411 `_gtk_window_schedule_mnemonics_visible`
- [ ] L12435 `gtk_window_get_focus_visible`
- [ ] L12452 `gtk_window_set_focus_visible`
- [ ] L12471 `_gtk_window_get_wmclass`
- [ ] L12497 `gtk_window_set_has_user_ref_count`
- [ ] L12506 `ensure_state_flag_backdrop`
- [ ] L12522 `_gtk_window_get_shadow_width`
- [ ] L12529 `_gtk_window_add_popover`
- [ ] L12566 `_gtk_window_remove_popover`
- [ ] L12601 `_gtk_window_set_popover_position`
- [ ] L12656 `_gtk_window_get_popover_position`
- [ ] L12694 `_gtk_window_get_popover_parent`
- [ ] L12720 `_gtk_window_is_popover_widget`
- [ ] L12730 `_gtk_window_raise_popover`
- [ ] L12758 `warn_response`
- [ ] L12793 `update_debugging`
- [ ] L12801 `gtk_window_update_debugging`
- [ ] L12812 `gtk_window_set_debugging`
- [ ] L12884 `gtk_window_set_interactive_debugging`
- [ ] L12890 `inspector_keybinding_enabled`
- [ ] L12916 `set_warn_again`
- [ ] L12935 `gtk_window_enable_debugging`
- [ ] L12958 `gtk_window_set_use_subsurface`
- [ ] L12970 `gtk_window_set_hardcoded_window`
- [ ] L12989 `wayland_window_handle_exported`
- [ ] L13003 `gtk_window_export_handle`
- [ ] L13051 `gtk_window_unexport_handle`


#### gtk/gtkdialog.c (59 definitions)

- [ ] L248 `set_use_header_bar`
- [ ] L261 `gtk_dialog_set_use_header_bar_from_setting`
- [ ] L273 `gtk_dialog_set_property`
- [ ] L293 `gtk_dialog_get_property`
- [ ] L314 `action_widget_activated`
- [ ] L329 `add_response_data`
- [ ] L357 `apply_response_for_header_bar`
- [ ] L380 `add_to_header_bar`
- [ ] L394 `apply_response_for_action_area`
- [ ] L407 `add_to_action_area`
- [ ] L419 `update_suggested_action`
- [ ] L443 `add_cb`
- [ ] L457 `gtk_dialog_constructed`
- [ ] L509 `gtk_dialog_finalize`
- [ ] L519 `gtk_dialog_class_init`
- [ ] L674 `update_spacings`
- [ ] L715 `gtk_dialog_init`
- [ ] L730 `gtk_dialog_buildable_interface_init`
- [ ] L739 `gtk_dialog_delete_event_handler`
- [ ] L751 `get_action_children`
- [ ] L774 `gtk_dialog_map`
- [ ] L830 `gtk_dialog_style_updated`
- [ ] L838 `dialog_find_button`
- [ ] L863 `gtk_dialog_close`
- [ ] L879 `gtk_dialog_new`
- [ ] L885 `gtk_dialog_new_empty`
- [ ] L954 `gtk_dialog_new_with_buttons`
- [ ] L977 `response_data_free`
- [ ] L983 `get_response_data`
- [ ] L1016 `gtk_dialog_add_action_widget`
- [ ] L1056 `gtk_dialog_add_button`
- [ ] L1090 `gtk_dialog_add_buttons_valist`
- [ ] L1128 `gtk_dialog_add_buttons`
- [ ] L1154 `gtk_dialog_set_response_sensitive`
- [ ] L1190 `gtk_dialog_set_default_response`
- [ ] L1229 `gtk_dialog_response`
- [ ] L1249 `shutdown_loop`
- [ ] L1256 `run_unmap_handler`
- [ ] L1264 `run_response_handler`
- [ ] L1278 `run_delete_handler`
- [ ] L1290 `run_destroy_handler`
- [ ] L1352 `gtk_dialog_run`
- [ ] L1436 `gtk_dialog_get_widget_for_response`
- [ ] L1480 `gtk_dialog_get_response_for_widget`
- [ ] L1493 `gtk_alt_dialog_button_order`
- [ ] L1521 `gtk_alternative_dialog_button_order`
- [ ] L1527 `gtk_dialog_set_alternative_button_order_valist`
- [ ] L1600 `gtk_dialog_set_alternative_button_order`
- [ ] L1642 `gtk_dialog_set_alternative_button_order_from_array`
- [ ] L1693 `free_action_widget_info`
- [ ] L1702 `parser_start_element`
- [ ] L1762 `parser_text_element`
- [ ] L1775 `parser_end_element`
- [ ] L1807 `gtk_dialog_buildable_custom_tag_start`
- [ ] L1838 `gtk_dialog_buildable_custom_finished`
- [ ] L1918 `gtk_dialog_buildable_add_child`
- [ ] L1953 `gtk_dialog_get_action_area`
- [ ] L1973 `gtk_dialog_get_header_bar`
- [ ] L1991 `gtk_dialog_get_content_area`


### GLib and GVDB

#### gobject/gobject.c (167 definitions)

- [ ] L227 `g_object_get_instance_private`
- [ ] L234 `object_get_optional_flags_p`
- [ ] L283 `weak_ref_data_ref`
- [ ] L313 `weak_ref_data_unref`
- [ ] L343 `weak_ref_data_lock`
- [ ] L352 `weak_ref_data_unlock`
- [ ] L359 `weak_ref_data_get_or_create_cb`
- [ ] L391 `weak_ref_data_get_or_create`
- [ ] L403 `weak_ref_data_get`
- [ ] L409 `weak_ref_data_get_surely`
- [ ] L431 `weak_ref_data_list_find`
- [ ] L453 `weak_ref_data_list_add`
- [ ] L490 `weak_ref_data_list_remove`
- [ ] L535 `weak_ref_data_has`
- [ ] L608 `_is_notify_queue_empty`
- [ ] L624 `g_object_notify_queue_alloc_size`
- [ ] L630 `g_object_notify_queue_new_frozen`
- [ ] L644 `g_object_notify_queue_freeze_cb`
- [ ] L690 `g_object_notify_queue_freeze`
- [ ] L699 `g_object_notify_queue_thaw_cb`
- [ ] L731 `g_object_notify_queue_thaw`
- [ ] L771 `g_object_notify_queue_add_cb`
- [ ] L841 `g_object_notify_queue_add`
- [ ] L861 `debug_objects_foreach`
- [ ] L881 `debug_objects_atexit`
- [ ] L894 `_g_object_type_init`
- [ ] L967 `g_object_maybe_init_pspec_pool`
- [ ] L985 `g_object_base_class_init`
- [ ] L1005 `g_object_base_class_finalize`
- [ ] L1028 `g_object_do_class_init`
- [ ] L1102 `install_property_internal`
- [ ] L1126 `validate_pspec_to_install`
- [ ] L1144 `validate_and_install_class_property`
- [ ] L1206 `g_object_class_install_property`
- [ ] L1234 `compare_pspec_entry`
- [ ] L1246 `find_pspec`
- [ ] L1371 `g_object_class_install_properties`
- [ ] L1458 `g_object_interface_install_property`
- [ ] L1478 `param_spec_follow_override`
- [ ] L1495 `g_object_class_find_property`
- [ ] L1530 `g_object_interface_find_property`
- [ ] L1574 `g_object_class_override_property`
- [ ] L1638 `g_object_class_list_properties`
- [ ] L1675 `g_object_interface_list_properties`
- [ ] L1697 `object_get_optional_flags`
- [ ] L1703 `object_set_optional_flags`
- [ ] L1710 `object_unset_optional_flags`
- [ ] L1717 `_g_object_has_signal_handler`
- [ ] L1723 `_g_object_has_notify_handler`
- [ ] L1730 `_g_object_set_has_signal_handler`
- [ ] L1740 `object_in_construction`
- [ ] L1746 `set_object_in_construction`
- [ ] L1752 `unset_object_in_construction`
- [ ] L1758 `g_object_init`
- [ ] L1783 `g_object_do_set_property`
- [ ] L1797 `g_object_do_get_property`
- [ ] L1811 `g_object_real_dispose`
- [ ] L1821 `g_diagnostic_is_enabled`
- [ ] L1840 `floating_check`
- [ ] L1850 `g_object_finalize`
- [ ] L1882 `g_object_dispatch_properties_changed`
- [ ] L1902 `g_object_run_dispose`
- [ ] L1941 `g_object_freeze_notify`
- [ ] L1960 `g_object_notify_by_spec_internal`
- [ ] L2021 `g_object_notify`
- [ ] L2093 `g_object_notify_by_pspec`
- [ ] L2118 `g_object_thaw_notify`
- [ ] L2137 `maybe_issue_property_deprecation_warning`
- [ ] L2173 `consider_issuing_property_deprecation_warning`
- [ ] L2180 `object_get_property`
- [ ] L2203 `object_set_property`
- [ ] L2270 `object_interface_check_properties`
- [ ] L2424 `g_object_get_type`
- [ ] L2467 `g_object_new`
- [ ] L2496 `g_object_is_aligned`
- [ ] L2506 `g_object_new_with_custom_constructor`
- [ ] L2654 `g_object_new_internal`
- [ ] L2732 `g_object_new_is_valid_property`
- [ ] L2790 `g_object_new_with_properties`
- [ ] L2854 `g_object_newv`
- [ ] L2920 `g_object_new_valist`
- [ ] L3032 `g_object_constructor`
- [ ] L3067 `g_object_constructed`
- [ ] L3073 `g_object_set_is_valid_property`
- [ ] L3113 `g_object_setv`
- [ ] L3164 `g_object_set_valist`
- [ ] L3224 `g_object_get_is_valid_property`
- [ ] L3258 `g_object_getv`
- [ ] L3306 `g_object_get_valist`
- [ ] L3372 `g_object_set`
- [ ] L3421 `g_object_get`
- [ ] L3444 `g_object_set_property`
- [ ] L3475 `g_object_get_property`
- [ ] L3567 `g_object_connect`
- [ ] L3650 `g_object_disconnect`
- [ ] L3722 `_weak_ref_release_all_state_contains`
- [ ] L3733 `_weak_ref_stack_free`
- [ ] L3742 `_weak_ref_stack_update_release_all_state`
- [ ] L3783 `g_object_weak_ref_cb`
- [ ] L3847 `g_object_weak_ref`
- [ ] L3865 `g_object_weak_unref_cb`
- [ ] L3927 `g_object_weak_unref`
- [ ] L3951 `g_object_weak_release_all_cb`
- [ ] L4047 `g_object_weak_release_all`
- [ ] L4089 `g_object_add_weak_pointer`
- [ ] L4111 `g_object_remove_weak_pointer`
- [ ] L4123 `object_floating_flag_handler`
- [ ] L4161 `g_object_is_floating`
- [ ] L4247 `g_object_take_ref`
- [ ] L4270 `g_object_force_floating`
- [ ] L4297 `toggle_refs_check_and_ref_cb`
- [ ] L4321 `toggle_refs_check_and_ref_or_deref`
- [ ] L4393 `toggle_refs_ref_cb`
- [ ] L4471 `g_object_add_toggle_ref`
- [ ] L4494 `toggle_refs_unref_cb`
- [ ] L4554 `g_object_remove_toggle_ref`
- [ ] L4592 `object_ref`
- [ ] L4667 `_object_unref_clear_weak_locations`
- [ ] L4734 `g_object_unref`
- [ ] L4942 `g_clear_object`
- [ ] L4958 `g_object_get_qdata`
- [ ] L4982 `g_object_set_qdata`
- [ ] L5022 `g_object_dup_qdata`
- [ ] L5062 `g_object_replace_qdata`
- [ ] L5092 `g_object_set_qdata_full`
- [ ] L5148 `g_object_steal_qdata`
- [ ] L5168 `g_object_get_data`
- [ ] L5195 `g_object_set_data`
- [ ] L5235 `g_object_dup_data`
- [ ] L5280 `g_object_replace_data`
- [ ] L5310 `g_object_set_data_full`
- [ ] L5334 `g_object_steal_data`
- [ ] L5348 `g_value_object_init`
- [ ] L5354 `g_value_object_free_value`
- [ ] L5360 `g_value_object_copy_value`
- [ ] L5368 `g_value_object_transform_value`
- [ ] L5378 `g_value_object_peek_pointer`
- [ ] L5384 `g_value_object_collect_value`
- [ ] L5415 `g_value_object_lcopy_value`
- [ ] L5452 `g_value_set_object`
- [ ] L5485 `g_value_set_object_take_ownership`
- [ ] L5507 `g_value_take_object`
- [ ] L5532 `g_value_get_object`
- [ ] L5551 `g_value_dup_object`
- [ ] L5587 `g_signal_connect_object`
- [ ] L5618 `object_remove_closure_cb`
- [ ] L5646 `object_remove_closure`
- [ ] L5658 `closure_array_destroy_all_cb`
- [ ] L5680 `closure_array_destroy_all`
- [ ] L5701 `g_object_watch_closure_cb`
- [ ] L5752 `g_object_watch_closure`
- [ ] L5787 `g_closure_new_object`
- [ ] L5815 `g_cclosure_new_object`
- [ ] L5844 `g_cclosure_new_object_swap`
- [ ] L5860 `g_object_compat_control`
- [ ] L5883 `g_initially_unowned_init`
- [ ] L5889 `g_initially_unowned_class_init`
- [ ] L5925 `_weak_ref_clean_pointer`
- [ ] L5932 `_weak_ref_lock`
- [ ] L5949 `_weak_ref_unlock`
- [ ] L5955 `_weak_ref_unlock_and_set`
- [ ] L5961 `weak_ref_data_clear_list`
- [ ] L5996 `_weak_ref_set`
- [ ] L6138 `g_weak_ref_init`
- [ ] L6168 `g_weak_ref_clear`
- [ ] L6196 `g_weak_ref_get`
- [ ] L6299 `g_weak_ref_set`


#### gobject/gsignal.c (84 definitions)

- [ ] L260 `canonicalize_key`
- [ ] L275 `is_canonical`
- [ ] L294 `g_signal_is_valid_name`
- [ ] L305 `signal_id_lookup`
- [ ] L367 `class_closures_cmp`
- [ ] L376 `handler_lists_cmp`
- [ ] L385 `handler_list_ensure`
- [ ] L405 `handler_list_lookup`
- [ ] L417 `handler_hash`
- [ ] L423 `handler_equal`
- [ ] L432 `handler_lookup`
- [ ] L474 `handler_match_prepend`
- [ ] L489 `handler_match_free1_R`
- [ ] L501 `handlers_find`
- [ ] L585 `handler_new`
- [ ] L611 `handler_ref`
- [ ] L619 `handler_unref_R`
- [ ] L677 `handler_insert`
- [ ] L722 `node_update_single_va_closure`
- [ ] L763 `emission_push`
- [ ] L770 `emission_pop`
- [ ] L787 `emission_find`
- [ ] L802 `emission_find_innermost`
- [ ] L814 `signal_key_cmp`
- [ ] L826 `_g_signal_init`
- [ ] L845 `_g_signals_destroy`
- [ ] L882 `g_signal_stop_emission`
- [ ] L921 `signal_finalize_hook`
- [ ] L950 `g_signal_add_emission_hook`
- [ ] L1018 `g_signal_remove_emission_hook`
- [ ] L1043 `signal_parse_name`
- [ ] L1103 `g_signal_parse_name`
- [ ] L1149 `g_signal_stop_emission_by_name`
- [ ] L1214 `g_signal_lookup`
- [ ] L1250 `g_signal_list_ids`
- [ ] L1301 `g_signal_name`
- [ ] L1328 `g_signal_query`
- [ ] L1400 `g_signal_new`
- [ ] L1470 `g_signal_new_class_handler`
- [ ] L1499 `signal_find_class_closure`
- [ ] L1532 `signal_lookup_closure`
- [ ] L1542 `signal_add_class_closure`
- [ ] L1597 `g_signal_newv`
- [ ] L1800 `g_signal_set_va_marshaller`
- [ ] L1856 `g_signal_new_valist`
- [ ] L1898 `signal_destroy_R`
- [ ] L1968 `g_signal_override_class_closure`
- [ ] L2013 `g_signal_override_class_handler`
- [ ] L2047 `g_signal_chain_from_overridden`
- [ ] L2122 `g_signal_chain_from_overridden_handler`
- [ ] L2277 `g_signal_get_invocation_hint`
- [ ] L2315 `g_signal_connect_closure_by_id`
- [ ] L2388 `g_signal_connect_closure`
- [ ] L2444 `node_check_deprecated`
- [ ] L2492 `g_signal_connect_data`
- [ ] L2573 `g_signal_handler_block`
- [ ] L2585 `signal_handler_block_unlocked`
- [ ] L2627 `g_signal_handler_unblock`
- [ ] L2639 `signal_handler_unblock_unlocked`
- [ ] L2673 `g_signal_handler_disconnect`
- [ ] L2685 `signal_handler_disconnect_unlocked`
- [ ] L2713 `g_signal_handler_is_connected`
- [ ] L2738 `g_signal_handlers_destroy`
- [ ] L2801 `g_signal_handler_find`
- [ ] L2834 `signal_handlers_foreach_matched_unlocked_R`
- [ ] L2887 `g_signal_handlers_block_matched`
- [ ] L2943 `g_signal_handlers_unblock_matched`
- [ ] L2998 `g_signal_handlers_disconnect_matched`
- [ ] L3052 `g_signal_has_handler_pending`
- [ ] L3121 `g_signal_emitv`
- [ ] L3132 `signal_emitv_unlocked`
- [ ] L3231 `accumulate`
- [ ] L3272 `g_signal_emit_valist`
- [ ] L3292 `signal_emit_valist_unlocked`
- [ ] L3590 `g_signal_emit`
- [ ] L3618 `g_signal_emit_by_name`
- [ ] L3653 `maybe_init_accumulator_unlocked`
- [ ] L3671 `signal_emit_unlocked_R`
- [ ] L4055 `add_invalid_closure_notify`
- [ ] L4063 `remove_invalid_closure_notify`
- [ ] L4074 `invalid_closure_notify`
- [ ] L4096 `type_debug_name`
- [ ] L4127 `g_signal_accumulator_true_handled`
- [ ] L4165 `g_signal_accumulator_first_wins`


#### gio/gresource.c (34 definitions)

- [ ] L227 `open_overlay_stream`
- [ ] L254 `get_overlay_bytes`
- [ ] L280 `enumerate_overlay_dir`
- [ ] L332 `get_overlay_info`
- [ ] L348 `g_resource_find_overlay`
- [ ] L533 `g_resource_ref`
- [ ] L552 `g_resource_unref`
- [ ] L568 `g_resource_new_from_table`
- [ ] L580 `g_resource_error_from_gvdb_table_error`
- [ ] L616 `g_resource_new_from_data`
- [ ] L665 `g_resource_load`
- [ ] L682 `set_error_not_found`
- [ ] L694 `do_lookup`
- [ ] L779 `g_resource_open_stream`
- [ ] L850 `g_resource_lookup_data`
- [ ] L867 `resource_to_bytes`
- [ ] L957 `g_resource_get_info`
- [ ] L968 `ensure_slash_suffix`
- [ ] L1027 `g_resource_enumerate_children`
- [ ] L1075 `g_resource_has_children`
- [ ] L1107 `g_resources_register_unlocked`
- [ ] L1113 `g_resources_unregister_unlocked`
- [ ] L1141 `g_resources_register`
- [ ] L1157 `g_resources_unregister`
- [ ] L1181 `g_resources_open_stream`
- [ ] L1247 `g_resources_lookup_data`
- [ ] L1305 `g_resources_enumerate_children`
- [ ] L1376 `g_resources_has_children`
- [ ] L1417 `g_resources_get_info`
- [ ] L1481 `register_lazy_static_resources_unlocked`
- [ ] L1504 `register_lazy_static_resources`
- [ ] L1528 `g_static_resource_init`
- [ ] L1558 `g_static_resource_fini`
- [ ] L1596 `g_static_resource_get_resource`


#### subprojects/gvdb/gvdb/gvdb-reader.c (19 definitions)

- [ ] L48 `gvdb_table_item_get_key`
- [ ] L65 `gvdb_table_dereference`
- [ ] L84 `gvdb_table_setup_root`
- [ ] L142 `gvdb_table_new_from_bytes`
- [ ] L204 `gvdb_table_new`
- [ ] L227 `gvdb_table_bloom_filter`
- [ ] L243 `gvdb_table_check_name`
- [ ] L275 `gvdb_table_lookup`
- [ ] L317 `gvdb_table_list_from_item`
- [ ] L352 `gvdb_table_get_names`
- [ ] L507 `gvdb_table_list`
- [ ] L561 `gvdb_table_n_children`
- [ ] L590 `gvdb_table_has_value`
- [ ] L605 `gvdb_table_value_from_item`
- [ ] L644 `gvdb_table_get_value`
- [ ] L680 `gvdb_table_get_raw_value`
- [ ] L712 `gvdb_table_get_table`
- [ ] L742 `gvdb_table_free`
- [ ] L761 `gvdb_table_is_valid`


### Pango

#### pango/fonts.c (124 definitions)

- [ ] L93 `pango_font_description_new`
- [ ] L116 `pango_font_description_set_family`
- [ ] L140 `pango_font_description_set_family_static`
- [ ] L178 `pango_font_description_get_family`
- [ ] L202 `pango_font_description_set_style`
- [ ] L224 `pango_font_description_get_style`
- [ ] L242 `pango_font_description_set_variant`
- [ ] L264 `pango_font_description_get_variant`
- [ ] L284 `pango_font_description_set_weight`
- [ ] L306 `pango_font_description_get_weight`
- [ ] L314 `stretch_to_width`
- [ ] L332 `width_to_stretch`
- [ ] L367 `pango_font_description_set_stretch`
- [ ] L389 `pango_font_description_get_stretch`
- [ ] L411 `pango_font_description_set_width`
- [ ] L435 `pango_font_description_get_width`
- [ ] L460 `pango_font_description_set_size`
- [ ] L488 `pango_font_description_get_size`
- [ ] L510 `pango_font_description_set_absolute_size`
- [ ] L539 `pango_font_description_get_size_is_absolute`
- [ ] L564 `pango_font_description_set_gravity`
- [ ] L594 `pango_font_description_get_gravity`
- [ ] L618 `pango_font_description_set_variations_static`
- [ ] L668 `pango_font_description_set_variations`
- [ ] L693 `pango_font_description_get_variations`
- [ ] L717 `pango_font_description_set_features_static`
- [ ] L775 `pango_font_description_set_features`
- [ ] L800 `pango_font_description_get_features`
- [ ] L820 `pango_font_description_set_color`
- [ ] L845 `pango_font_description_get_color`
- [ ] L862 `pango_font_description_get_set_fields`
- [ ] L879 `pango_font_description_unset_fields`
- [ ] L913 `pango_font_description_merge`
- [ ] L968 `pango_font_description_merge_static`
- [ ] L1010 `compute_distance`
- [ ] L1051 `pango_font_description_better_match`
- [ ] L1084 `pango_font_description_copy`
- [ ] L1127 `pango_font_description_copy_static`
- [ ] L1166 `pango_font_description_equal`
- [ ] L1190 `case_insensitive_hash`
- [ ] L1216 `pango_font_description_hash`
- [ ] L1247 `pango_font_description_free`
- [ ] L1275 `pango_font_descriptions_free`
- [ ] L1364 `field_matches`
- [ ] L1392 `parse_int`
- [ ] L1412 `find_field`
- [ ] L1450 `find_field_any`
- [ ] L1479 `getword`
- [ ] L1496 `parse_size`
- [ ] L1522 `parse_variations`
- [ ] L1538 `parse_features`
- [ ] L1613 `pango_font_description_from_string`
- [ ] L1732 `append_field`
- [ ] L1755 `g_ascii_format_nearest_multiple`
- [ ] L1803 `append_variations`
- [ ] L1836 `append_features`
- [ ] L1882 `pango_font_description_to_string`
- [ ] L1977 `pango_font_description_to_filename`
- [ ] L2002 `parse_field`
- [ ] L2073 `pango_parse_style`
- [ ] L2095 `pango_parse_variant`
- [ ] L2117 `pango_parse_weight`
- [ ] L2125 `pango_parse_width`
- [ ] L2149 `pango_parse_stretch`
- [ ] L2179 `pango_font_finalize`
- [ ] L2190 `pango_font_default_get_languages`
- [ ] L2196 `pango_font_default_is_hinted`
- [ ] L2202 `pango_font_default_get_scale_factors`
- [ ] L2210 `pango_font_default_has_char`
- [ ] L2220 `pango_font_default_get_face`
- [ ] L2231 `pango_font_default_get_matrix`
- [ ] L2238 `pango_font_default_get_absolute_size`
- [ ] L2251 `pango_font_class_init`
- [ ] L2270 `pango_font_init`
- [ ] L2286 `pango_font_describe`
- [ ] L2307 `pango_font_describe_with_absolute_size`
- [ ] L2331 `pango_font_get_coverage`
- [ ] L2352 `pango_font_find_shaper`
- [ ] L2379 `pango_font_get_glyph_extents`
- [ ] L2426 `pango_font_get_metrics`
- [ ] L2471 `pango_font_get_font_map`
- [ ] L2496 `pango_font_get_face`
- [ ] L2519 `pango_font_get_hb_font`
- [ ] L2551 `pango_font_metrics_new`
- [ ] L2568 `pango_font_metrics_ref`
- [ ] L2587 `pango_font_metrics_unref`
- [ ] L2612 `pango_font_metrics_get_ascent`
- [ ] L2633 `pango_font_metrics_get_descent`
- [ ] L2656 `pango_font_metrics_get_height`
- [ ] L2676 `pango_font_metrics_get_approximate_char_width`
- [ ] L2698 `pango_font_metrics_get_approximate_digit_width`
- [ ] L2720 `pango_font_metrics_get_underline_position`
- [ ] L2738 `pango_font_metrics_get_underline_thickness`
- [ ] L2759 `pango_font_metrics_get_strikethrough_position`
- [ ] L2777 `pango_font_metrics_get_strikethrough_thickness`
- [ ] L2789 `pango_font_family_get_item_type`
- [ ] L2795 `pango_font_family_get_n_items`
- [ ] L2806 `pango_font_family_get_item`
- [ ] L2827 `pango_font_family_list_model_init`
- [ ] L2841 `pango_font_family_default_is_monospace`
- [ ] L2847 `pango_font_family_default_is_variable`
- [ ] L2853 `pango_font_family_default_list_faces`
- [ ] L2876 `pango_font_family_get_property`
- [ ] L2909 `pango_font_family_class_init`
- [ ] L2981 `pango_font_family_init`
- [ ] L2999 `pango_font_family_get_name`
- [ ] L3027 `pango_font_family_list_faces`
- [ ] L3037 `pango_font_family_real_get_face`
- [ ] L3084 `pango_font_family_get_face`
- [ ] L3116 `pango_font_family_is_monospace`
- [ ] L3138 `pango_font_family_is_variable`
- [ ] L3152 `pango_font_face_class_init`
- [ ] L3157 `pango_font_face_init`
- [ ] L3176 `pango_font_face_describe`
- [ ] L3198 `pango_font_face_is_synthesized`
- [ ] L3222 `pango_font_face_get_face_name`
- [ ] L3247 `pango_font_face_list_sizes`
- [ ] L3278 `pango_font_face_get_family`
- [ ] L3297 `pango_font_has_char`
- [ ] L3323 `pango_font_get_features`
- [ ] L3350 `pango_font_get_languages`
- [ ] L3364 `pango_font_get_matrix`
- [ ] L3381 `pango_font_is_hinted`
- [ ] L3398 `pango_font_get_scale_factors`


#### pango/pango-layout.c (195 definitions)

- [ ] L160 `check_invalid`
- [ ] L208 `pango_layout_init`
- [ ] L242 `pango_layout_class_init`
- [ ] L250 `pango_layout_finalize`
- [ ] L286 `pango_layout_new`
- [ ] L313 `pango_layout_copy`
- [ ] L348 `pango_layout_get_context`
- [ ] L367 `pango_layout_set_width`
- [ ] L391 `pango_layout_get_width`
- [ ] L432 `pango_layout_set_height`
- [ ] L466 `pango_layout_get_height`
- [ ] L486 `pango_layout_set_wrap`
- [ ] L512 `pango_layout_get_wrap`
- [ ] L535 `pango_layout_is_wrapped`
- [ ] L561 `pango_layout_set_indent`
- [ ] L584 `pango_layout_get_indent`
- [ ] L613 `pango_layout_set_spacing`
- [ ] L634 `pango_layout_get_spacing`
- [ ] L665 `pango_layout_set_line_spacing`
- [ ] L688 `pango_layout_get_line_spacing`
- [ ] L704 `pango_layout_set_attributes`
- [ ] L745 `pango_layout_get_attributes`
- [ ] L764 `pango_layout_set_font_description`
- [ ] L795 `pango_layout_get_font_description`
- [ ] L826 `pango_layout_set_justify`
- [ ] L852 `pango_layout_get_justify`
- [ ] L874 `pango_layout_set_justify_last_line`
- [ ] L900 `pango_layout_get_justify_last_line`
- [ ] L932 `pango_layout_set_auto_dir`
- [ ] L961 `pango_layout_get_auto_dir`
- [ ] L979 `pango_layout_set_alignment`
- [ ] L1001 `pango_layout_get_alignment`
- [ ] L1028 `pango_layout_set_tabs`
- [ ] L1062 `pango_layout_get_tabs`
- [ ] L1087 `pango_layout_set_single_paragraph_mode`
- [ ] L1113 `pango_layout_get_single_paragraph_mode`
- [ ] L1144 `pango_layout_set_ellipsize`
- [ ] L1174 `pango_layout_get_ellipsize`
- [ ] L1198 `pango_layout_is_ellipsized`
- [ ] L1228 `pango_layout_set_text`
- [ ] L1302 `pango_layout_get_text`
- [ ] L1327 `pango_layout_get_character_count`
- [ ] L1351 `pango_layout_set_markup`
- [ ] L1383 `pango_layout_set_markup_with_accel`
- [ ] L1430 `pango_layout_get_unknown_glyphs_count`
- [ ] L1471 `check_context_changed`
- [ ] L1482 `layout_changed`
- [ ] L1502 `pango_layout_context_changed`
- [ ] L1532 `pango_layout_get_serial`
- [ ] L1554 `pango_layout_get_log_attrs`
- [ ] L1595 `pango_layout_get_log_attrs_readonly`
- [ ] L1620 `pango_layout_get_line_count`
- [ ] L1643 `pango_layout_get_lines`
- [ ] L1681 `pango_layout_get_lines_readonly`
- [ ] L1705 `pango_layout_get_line`
- [ ] L1749 `pango_layout_get_line_readonly`
- [ ] L1783 `pango_layout_line_index_to_x`
- [ ] L1849 `pango_layout_index_to_line`
- [ ] L1893 `pango_layout_index_to_line_and_extents`
- [ ] L1966 `pango_layout_index_to_line_x`
- [ ] L2010 `compare_cursor`
- [ ] L2020 `pango_layout_line_get_cursors`
- [ ] L2104 `pango_layout_move_cursor_visually`
- [ ] L2296 `pango_layout_xy_to_index`
- [ ] L2393 `pango_layout_index_to_pos`
- [ ] L2478 `pango_layout_line_get_run`
- [ ] L2498 `pango_layout_line_get_char_level`
- [ ] L2512 `pango_layout_line_get_char_direction`
- [ ] L2532 `pango_layout_get_direction`
- [ ] L2581 `pango_layout_get_cursor_pos`
- [ ] L2690 `pango_layout_get_caret_pos`
- [ ] L2752 `direction_simple`
- [ ] L2774 `get_alignment`
- [ ] L2793 `get_x_offset`
- [ ] L2855 `get_line_extents_layout_coords`
- [ ] L2910 `pango_layout_get_extents_internal`
- [ ] L3111 `pango_layout_get_extents`
- [ ] L3136 `pango_layout_get_pixel_extents`
- [ ] L3159 `pango_layout_get_size`
- [ ] L3187 `pango_layout_get_pixel_size`
- [ ] L3213 `pango_layout_get_baseline`
- [ ] L3228 `pango_layout_clear_lines`
- [ ] L3255 `pango_layout_line_leaked`
- [ ] L3281 `free_run`
- [ ] L3292 `uninsert_run`
- [ ] L3312 `ensure_tab_width`
- [ ] L3384 `get_tab_pos`
- [ ] L3466 `ensure_decimal`
- [ ] L3488 `shape_tab`
- [ ] L3550 `can_break_at`
- [ ] L3565 `can_break_in`
- [ ] L3580 `distribute_letter_spacing`
- [ ] L3659 `get_decimal_prefix_width`
- [ ] L3694 `line_width`
- [ ] L3719 `shape_run`
- [ ] L3798 `clear_glyph_cache`
- [ ] L3806 `steal_glyph_cache`
- [ ] L3817 `can_reuse_glyphs`
- [ ] L3858 `ensure_glyph_boundaries`
- [ ] L3902 `find_glyph_boundary`
- [ ] L3922 `boundary_is_safe`
- [ ] L3933 `copy_glyph_range`
- [ ] L3950 `find_concat_boundary`
- [ ] L3974 `shape_repair`
- [ ] L4010 `append_glyph_range`
- [ ] L4026 `repair_run_fragment`
- [ ] L4129 `shape_run_fragment`
- [ ] L4196 `insert_run`
- [ ] L4255 `break_needs_hyphen`
- [ ] L4264 `find_hyphen_width`
- [ ] L4286 `ensure_hyphen_width`
- [ ] L4296 `find_break_extra_width`
- [ ] L4327 `debug`
- [ ] L4344 `compute_log_widths`
- [ ] L4365 `tab_width_change`
- [ ] L4426 `process_item`
- [ ] L4787 `line_set_resolved_dir`
- [ ] L4842 `should_ellipsize_current_line`
- [ ] L4868 `add_line`
- [ ] L4888 `process_line`
- [ ] L5043 `get_items_log_attrs`
- [ ] L5080 `pango_layout_get_effective_attributes`
- [ ] L5113 `affects_itemization`
- [ ] L5149 `affects_break_or_shape`
- [ ] L5169 `apply_attributes_to_items`
- [ ] L5190 `compare_run_offset`
- [ ] L5203 `apply_attributes_to_runs`
- [ ] L5261 `pango_layout_check_lines`
- [ ] L5493 `pango_layout_line_ref`
- [ ] L5515 `pango_layout_line_unref`
- [ ] L5548 `pango_layout_line_get_start_index`
- [ ] L5564 `pango_layout_line_get_length`
- [ ] L5580 `pango_layout_line_is_paragraph_start`
- [ ] L5596 `pango_layout_line_get_resolved_direction`
- [ ] L5626 `pango_layout_line_x_to_index`
- [ ] L5803 `pango_layout_line_get_width`
- [ ] L5847 `pango_layout_line_get_x_ranges`
- [ ] L5980 `pango_layout_get_empty_extents_and_height_at_index`
- [ ] L6096 `pango_layout_run_get_extents_and_height`
- [ ] L6260 `pango_layout_line_get_extents_and_height`
- [ ] L6410 `pango_layout_line_get_extents`
- [ ] L6433 `pango_layout_line_get_height`
- [ ] L6440 `pango_layout_line_new`
- [ ] L6472 `pango_layout_line_get_pixel_extents`
- [ ] L6488 `reorder_runs_recurse`
- [ ] L6553 `pango_layout_line_reorder`
- [ ] L6591 `get_item_letter_spacing`
- [ ] L6601 `pad_glyphstring_right`
- [ ] L6623 `pad_glyphstring_left`
- [ ] L6641 `is_tab_run`
- [ ] L6648 `add_missing_hyphen`
- [ ] L6694 `find_show_flags`
- [ ] L6711 `zero_line_final_space`
- [ ] L6772 `adjust_line_letter_spacing`
- [ ] L6861 `justify_clusters`
- [ ] L7007 `justify_words`
- [ ] L7105 `collect_baseline_shift`
- [ ] L7220 `apply_baseline_shift`
- [ ] L7325 `pango_layout_line_postprocess`
- [ ] L7386 `pango_layout_get_item_properties`
- [ ] L7485 `next_cluster_start`
- [ ] L7503 `cluster_width`
- [ ] L7524 `offset_y`
- [ ] L7534 `update_cluster`
- [ ] L7582 `update_run`
- [ ] L7644 `pango_layout_iter_copy`
- [ ] L7702 `pango_layout_get_iter`
- [ ] L7716 `_pango_layout_get_iter`
- [ ] L7768 `_pango_layout_iter_destroy`
- [ ] L7785 `pango_layout_iter_free`
- [ ] L7808 `pango_layout_iter_get_index`
- [ ] L7833 `pango_layout_iter_get_run`
- [ ] L7864 `pango_layout_iter_get_run_readonly`
- [ ] L7876 `_pango_layout_iter_get_line`
- [ ] L7882 `_pango_layout_iter_get_run`
- [ ] L7900 `pango_layout_iter_get_line`
- [ ] L7926 `pango_layout_iter_get_line_readonly`
- [ ] L7943 `pango_layout_iter_at_last_line`
- [ ] L7962 `pango_layout_iter_get_layout`
- [ ] L7972 `line_is_terminated`
- [ ] L7992 `next_nonempty_line`
- [ ] L8018 `next_nonempty_run`
- [ ] L8044 `next_cluster_internal`
- [ ] L8084 `pango_layout_iter_next_char`
- [ ] L8129 `pango_layout_iter_next_cluster`
- [ ] L8145 `pango_layout_iter_next_run`
- [ ] L8190 `pango_layout_iter_next_line`
- [ ] L8238 `pango_layout_iter_get_char_extents`
- [ ] L8288 `pango_layout_iter_get_cluster_extents`
- [ ] L8338 `pango_layout_iter_get_run_extents`
- [ ] L8415 `pango_layout_iter_get_line_extents`
- [ ] L8459 `pango_layout_iter_get_line_yrange`
- [ ] L8509 `pango_layout_iter_get_baseline`
- [ ] L8532 `pango_layout_iter_get_run_baseline`
- [ ] L8552 `pango_layout_iter_get_layout_extents`


#### pango/pango-context.c (33 definitions)

- [ ] L62 `pango_context_init`
- [ ] L84 `pango_context_class_init`
- [ ] L92 `pango_context_finalize`
- [ ] L130 `pango_context_new`
- [ ] L140 `update_resolved_gravity`
- [ ] L166 `pango_context_set_matrix`
- [ ] L201 `pango_context_get_matrix`
- [ ] L221 `pango_context_set_font_map`
- [ ] L255 `pango_context_get_font_map`
- [ ] L273 `pango_context_list_families`
- [ ] L307 `pango_context_load_font`
- [ ] L329 `pango_context_load_fontset`
- [ ] L346 `pango_context_set_font_description`
- [ ] L372 `pango_context_get_font_description`
- [ ] L390 `pango_context_set_language`
- [ ] L414 `pango_context_get_language`
- [ ] L436 `pango_context_set_base_dir`
- [ ] L458 `pango_context_get_base_dir`
- [ ] L477 `pango_context_set_base_gravity`
- [ ] L503 `pango_context_get_base_gravity`
- [ ] L526 `pango_context_get_gravity`
- [ ] L548 `pango_context_set_gravity_hint`
- [ ] L572 `pango_context_get_gravity_hint`
- [ ] L581 `get_first_metrics_foreach`
- [ ] L604 `get_base_metrics`
- [ ] L615 `update_metrics_from_items`
- [ ] L690 `pango_context_get_metrics`
- [ ] L738 `context_changed`
- [ ] L762 `pango_context_changed`
- [ ] L768 `check_fontmap_changed`
- [ ] L803 `pango_context_get_serial`
- [ ] L827 `pango_context_set_round_glyph_positions`
- [ ] L847 `pango_context_get_round_glyph_positions`


#### pango/pango-break.c

Source unavailable at pinned path: not done.

#### pango/pangofc-font.c (44 definitions)

- [ ] L93 `pango_fc_font_class_init`
- [ ] L151 `pango_fc_font_init`
- [ ] L157 `free_metrics_info`
- [ ] L164 `pango_fc_font_finalize`
- [ ] L192 `pattern_is_hinted`
- [ ] L204 `pattern_is_transformed`
- [ ] L218 `pango_fc_font_set_property`
- [ ] L268 `pango_fc_font_get_property`
- [ ] L295 `pango_fc_font_describe`
- [ ] L303 `pango_fc_font_describe_absolute`
- [ ] L316 `pango_fc_font_get_absolute_size`
- [ ] L328 `pango_fc_font_get_variant`
- [ ] L335 `pango_fc_font_get_coverage`
- [ ] L362 `get_face_metrics`
- [ ] L420 `pango_fc_font_create_base_metrics_for_context`
- [ ] L432 `max_glyph_width`
- [ ] L456 `pango_fc_font_get_metrics`
- [ ] L537 `pango_fc_font_get_font_map`
- [ ] L546 `pango_fc_font_real_has_char`
- [ ] L559 `pango_fc_font_real_get_glyph`
- [ ] L585 `pango_fc_font_lock_face`
- [ ] L603 `pango_fc_font_unlock_face`
- [ ] L623 `pango_fc_font_has_char`
- [ ] L657 `pango_fc_font_get_glyph`
- [ ] L690 `pango_fc_font_get_unknown_glyph`
- [ ] L700 `_pango_fc_font_shutdown`
- [ ] L722 `pango_fc_font_kern_glyphs`
- [ ] L738 `_pango_fc_font_get_decoder`
- [ ] L757 `_pango_fc_font_set_decoder`
- [ ] L772 `_pango_fc_font_get_font_key`
- [ ] L780 `_pango_fc_font_set_font_key`
- [ ] L811 `pango_fc_font_get_raw_extents`
- [ ] L871 `pango_fc_font_get_features`
- [ ] L899 `pango_fc_font_key_get_gravity`
- [ ] L916 `get_font_size`
- [ ] L937 `pango_fc_font_create_hb_font`
- [ ] L1075 `pango_fc_font_get_languages`
- [ ] L1081 `_pango_fc_font_get_languages`
- [ ] L1102 `pango_fc_font_get_pattern`
- [ ] L1108 `_pango_fc_font_is_hinted`
- [ ] L1116 `_pango_fc_font_get_scale_factors`
- [ ] L1127 `pango_fc_font_get_matrix`
- [ ] L1146 `pango_fc_font_get_face`
- [ ] L1155 `pango_fc_font_set_face`


#### pango/pangocairo-font.c (35 definitions)

- [ ] L48 `pango_cairo_font_default_init`
- [ ] L54 `_pango_cairo_font_private_scaled_font_data_create`
- [ ] L60 `_pango_cairo_font_private_scaled_font_data_destroy`
- [ ] L77 `pango_cairo_hex_box_font_user_data_destroy`
- [ ] L86 `pango_cairo_hex_box_get_font_private`
- [ ] L100 `pango_cairo_hex_box_encode_glyph`
- [ ] L132 `pango_cairo_hex_box_decode_glyph`
- [ ] L146 `pango_cairo_hex_box_draw_frame`
- [ ] L197 `pango_cairo_hex_box_draw_box_glyph`
- [ ] L211 `pango_cairo_hex_box_render_missing_glyph`
- [ ] L352 `pango_cairo_hex_box_font_space_advance`
- [ ] L364 `pango_cairo_hex_box_render_glyph`
- [ ] L432 `pango_cairo_hex_box_unicode_to_glyph`
- [ ] L464 `_pango_cairo_font_private_get_scaled_font`
- [ ] L539 `_pango_cairo_font_get_hex_box_scaled_font`
- [ ] L606 `_pango_cairo_font_encode_hex_box_glyph`
- [ ] L631 `pango_cairo_font_get_scaled_font`
- [ ] L644 `pango_cairo_font_get_font_options`
- [ ] L668 `_pango_cairo_font_install`
- [ ] L683 `max_glyph_width`
- [ ] L713 `_pango_cairo_font_get_metrics`
- [ ] L835 `_pango_cairo_font_private_get_hex_box_info`
- [ ] L1036 `_pango_cairo_font_hex_box_info_destroy`
- [ ] L1046 `_pango_cairo_font_get_hex_box_info`
- [ ] L1054 `_pango_cairo_font_private_initialize`
- [ ] L1102 `free_metrics_info`
- [ ] L1109 `_pango_cairo_font_private_finalize`
- [ ] L1143 `_pango_cairo_font_private_is_metrics_hinted`
- [ ] L1149 `pango_cairo_font_private_get_font_options`
- [ ] L1159 `get_space_extents`
- [ ] L1180 `_pango_cairo_font_private_get_glyph_extents_missing`
- [ ] L1251 `_pango_cairo_font_private_glyph_extents_cache_init`
- [ ] L1315 `compute_glyph_extents`
- [ ] L1341 `_pango_cairo_font_private_get_glyph_extents_cache_entry`
- [ ] L1359 `_pango_cairo_font_private_get_glyph_extents`


### xfconf 4.21.2

#### xfconf/xfconf-channel.c (50 definitions)

- [ ] L131 `xfconf_channel_class_init`
- [ ] L220 `xfconf_channel_init`
- [ ] L225 `xfconf_channel_constructor`
- [ ] L280 `xfconf_channel_set_g_property`
- [ ] L309 `xfconf_channel_get_g_property`
- [ ] L336 `xfconf_channel_dispose`
- [ ] L353 `xfconf_channel_finalize`
- [ ] L368 `_xfconf_channel_shutdown`
- [ ] L380 `xfconf_channel_property_changed`
- [ ] L408 `xfconf_channel_set_internal`
- [ ] L431 `xfconf_channel_get_internal`
- [ ] L477 `xfconf_transform_array`
- [ ] L529 `xfconf_channel_get`
- [ ] L559 `xfconf_channel_new`
- [ ] L584 `xfconf_channel_new_with_property_base`
- [ ] L604 `xfconf_channel_has_property`
- [ ] L638 `xfconf_channel_is_property_locked`
- [ ] L684 `xfconf_channel_reset_property`
- [ ] L721 `xfconf_channel_get_properties`
- [ ] L778 `xfconf_channel_get_string`
- [ ] L819 `xfconf_channel_get_string_list`
- [ ] L864 `xfconf_channel_get_int`
- [ ] L898 `xfconf_channel_get_uint`
- [ ] L932 `xfconf_channel_get_uint64`
- [ ] L966 `xfconf_channel_get_double`
- [ ] L1000 `xfconf_channel_get_bool`
- [ ] L1035 `xfconf_channel_set_string`
- [ ] L1066 `xfconf_channel_set_string_list`
- [ ] L1108 `xfconf_channel_set_int`
- [ ] L1138 `xfconf_channel_set_uint`
- [ ] L1168 `xfconf_channel_set_uint64`
- [ ] L1198 `xfconf_channel_set_double`
- [ ] L1228 `xfconf_channel_set_bool`
- [ ] L1269 `xfconf_channel_get_property`
- [ ] L1340 `xfconf_channel_set_property`
- [ ] L1382 `xfconf_channel_get_array`
- [ ] L1412 `xfconf_channel_get_array_valist`
- [ ] L1531 `xfconf_channel_get_arrayv`
- [ ] L1574 `xfconf_channel_set_array`
- [ ] L1603 `xfconf_channel_set_array_valist`
- [ ] L1702 `xfconf_channel_set_arrayv`
- [ ] L1738 `xfconf_channel_get_named_struct`
- [ ] L1769 `xfconf_channel_set_named_struct`
- [ ] L1813 `xfconf_channel_get_struct`
- [ ] L1848 `xfconf_channel_get_struct_valist`
- [ ] L1904 `xfconf_channel_get_structv`
- [ ] L2077 `xfconf_channel_set_struct`
- [ ] L2109 `xfconf_channel_set_struct_valist`
- [ ] L2162 `xfconf_channel_set_structv`
- [ ] L2290 `xfconf_list_channels`


#### xfconf/xfconf-cache.c (29 definitions)

- [ ] L68 `xfconf_cache_item_new`
- [ ] L97 `xfconf_cache_item_update`
- [ ] L131 `xfconf_cache_item_free`
- [ ] L172 `xfconf_cache_old_item_new`
- [ ] L187 `xfconf_cache_old_item_free`
- [ ] L211 `xfconf_cache_old_item_end_call`
- [ ] L335 `xfconf_cache_class_init`
- [ ] L394 `xfconf_cache_init`
- [ ] L416 `xfconf_cache_set_g_property`
- [ ] L444 `xfconf_cache_get_g_property`
- [ ] L471 `xfconf_cache_finalize`
- [ ] L506 `xfconf_cache_real_emit_property_changed`
- [ ] L524 `xfconf_cache_emit_property_changed`
- [ ] L537 `xfconf_cache_handle_property_changed`
- [ ] L587 `xfconf_cache_handle_property_removed`
- [ ] L618 `xfconf_cache_proxy_signal_received_cb`
- [ ] L639 `xfconf_cache_set_property_reply_handler`
- [ ] L719 `xfconf_cache_reset_property_reply_handler`
- [ ] L751 `xfconf_cache_new`
- [ ] L759 `xfconf_cache_prefetch`
- [ ] L802 `xfconf_cache_lookup_locked`
- [ ] L891 `xfconf_cache_lookup`
- [ ] L908 `xfconf_cache_set`
- [ ] L1029 `xfconf_cache_collect_properties_recursive`
- [ ] L1044 `xfconf_cache_reset`
- [ ] L1127 `xfconf_cache_set_max_entries`
- [ ] L1137 `xfconf_cache_get_max_entries`
- [ ] L1143 `xfconf_cache_set_max_age`
- [ ] L1153 `xfconf_cache_get_max_age`


### Garcon 4.21.0

#### garcon/garcon-menu.c (66 definitions)

- [ ] L274 `garcon_menu_class_init`
- [ ] L342 `garcon_menu_element_init`
- [ ] L356 `garcon_menu_init`
- [ ] L381 `garcon_menu_clear`
- [ ] L429 `garcon_menu_finalize`
- [ ] L457 `garcon_menu_get_property`
- [ ] L483 `garcon_menu_set_property`
- [ ] L536 `garcon_menu_new`
- [ ] L560 `garcon_menu_new_for_path`
- [ ] L589 `garcon_menu_new_applications`
- [ ] L614 `garcon_menu_get_file`
- [ ] L623 `garcon_menu_get_name`
- [ ] L646 `garcon_menu_get_directory`
- [ ] L655 `garcon_menu_set_directory`
- [ ] L704 `garcon_menu_load`
- [ ] L840 `garcon_menu_get_menus`
- [ ] L865 `garcon_menu_add_menu`
- [ ] L893 `garcon_menu_get_menu_with_name`
- [ ] L925 `garcon_menu_get_parent`
- [ ] L934 `garcon_menu_resolve_menus`
- [ ] L963 `garcon_menu_get_directories`
- [ ] L981 `garcon_menu_resolve_directory`
- [ ] L1029 `garcon_menu_get_directory_dirs`
- [ ] L1047 `garcon_menu_lookup_directory`
- [ ] L1092 `garcon_menu_get_app_dirs`
- [ ] L1123 `garcon_menu_collect_files`
- [ ] L1153 `garcon_menu_collect_files_from_path`
- [ ] L1242 `collect_rules`
- [ ] L1261 `garcon_menu_resolve_items`
- [ ] L1316 `garcon_menu_resolve_items_by_rule`
- [ ] L1335 `garcon_menu_resolve_item_by_rule`
- [ ] L1373 `garcon_menu_remove_deleted_menus`
- [ ] L1421 `garcon_menu_get_item_pool`
- [ ] L1431 `items_collect`
- [ ] L1454 `garcon_menu_get_items`
- [ ] L1472 `garcon_menu_get_layout`
- [ ] L1502 `layout_has_menuname`
- [ ] L1524 `layout_has_filename`
- [ ] L1546 `layout_elements_collect`
- [ ] L1582 `garcon_menu_get_elements`
- [ ] L1685 `garcon_menu_compare_items`
- [ ] L1707 `garcon_menu_get_element_name`
- [ ] L1730 `garcon_menu_get_element_comment`
- [ ] L1747 `garcon_menu_get_element_icon_name`
- [ ] L1764 `garcon_menu_get_element_visible`
- [ ] L1796 `garcon_menu_get_element_show_in_environment`
- [ ] L1813 `garcon_menu_get_element_no_display`
- [ ] L1830 `garcon_menu_get_element_equal`
- [ ] L1842 `garcon_menu_start_monitoring`
- [ ] L1872 `garcon_menu_stop_monitoring`
- [ ] L1909 `garcon_menu_monitor_menu_files`
- [ ] L1966 `find_file_monitor`
- [ ] L1982 `garcon_menu_monitor_files`
- [ ] L2019 `garcon_menu_monitor_app_dirs`
- [ ] L2055 `garcon_menu_monitor_directory_dirs`
- [ ] L2116 `garcon_menu_debug`
- [ ] L2144 `garcon_menu_file_emit_reload_required_idle`
- [ ] L2162 `garcon_menu_file_emit_reload_required`
- [ ] L2175 `garcon_menu_file_changed`
- [ ] L2261 `garcon_menu_merge_file_changed`
- [ ] L2277 `garcon_menu_merge_dir_changed`
- [ ] L2293 `garcon_menu_process_file_changes`
- [ ] L2405 `compare_files`
- [ ] L2414 `garcon_menu_app_dir_changed`
- [ ] L2494 `garcon_menu_directory_file_changed`
- [ ] L2541 `garcon_menu_find_file_item`


#### garcon/garcon-menu-item.c (66 definitions)

- [ ] L196 `garcon_menu_item_class_init`
- [ ] L429 `garcon_menu_item_element_init`
- [ ] L443 `garcon_menu_item_init`
- [ ] L451 `garcon_menu_item_finalize`
- [ ] L480 `garcon_menu_item_get_property`
- [ ] L554 `garcon_menu_item_set_property`
- [ ] L628 `garcon_menu_item_get_element_visible`
- [ ] L690 `garcon_menu_item_get_element_show_in_environment`
- [ ] L699 `garcon_menu_item_get_element_no_display`
- [ ] L708 `garcon_menu_item_get_element_equal`
- [ ] L721 `garcon_menu_item_get_element_name`
- [ ] L730 `garcon_menu_item_get_element_comment`
- [ ] L739 `garcon_menu_item_get_element_icon_name`
- [ ] L748 `garcon_menu_item_lists_equal`
- [ ] L769 `garcon_menu_item_url_exec`
- [ ] L808 `garcon_menu_item_new`
- [ ] L1037 `garcon_menu_item_new_for_path`
- [ ] L1059 `garcon_menu_item_new_for_uri`
- [ ] L1076 `garcon_menu_item_reload`
- [ ] L1089 `garcon_menu_item_reload_from_file`
- [ ] L1388 `garcon_menu_item_get_file`
- [ ] L1396 `garcon_menu_item_get_uri`
- [ ] L1405 `garcon_menu_item_get_desktop_id`
- [ ] L1414 `set_utf8_string`
- [ ] L1442 `garcon_menu_item_set_desktop_id`
- [ ] L1461 `garcon_menu_item_get_categories`
- [ ] L1474 `garcon_menu_item_set_categories`
- [ ] L1498 `garcon_menu_item_get_keywords`
- [ ] L1511 `garcon_menu_item_set_keywords`
- [ ] L1529 `garcon_menu_item_get_command`
- [ ] L1537 `garcon_menu_item_set_command`
- [ ] L1549 `garcon_menu_item_get_try_exec`
- [ ] L1558 `garcon_menu_item_set_try_exec`
- [ ] L1569 `garcon_menu_item_get_name`
- [ ] L1578 `garcon_menu_item_set_name`
- [ ] L1590 `garcon_menu_item_get_generic_name`
- [ ] L1599 `garcon_menu_item_set_generic_name`
- [ ] L1610 `garcon_menu_item_get_comment`
- [ ] L1619 `garcon_menu_item_set_comment`
- [ ] L1630 `garcon_menu_item_get_icon_name`
- [ ] L1639 `garcon_menu_item_set_icon_name`
- [ ] L1650 `garcon_menu_item_get_path`
- [ ] L1659 `garcon_menu_item_set_path`
- [ ] L1670 `garcon_menu_item_get_hidden`
- [ ] L1679 `garcon_menu_item_set_hidden`
- [ ] L1698 `garcon_menu_item_get_prefers_non_default_gpu`
- [ ] L1707 `garcon_menu_item_set_prefers_non_default_gpu`
- [ ] L1726 `garcon_menu_item_requires_terminal`
- [ ] L1735 `garcon_menu_item_set_requires_terminal`
- [ ] L1754 `garcon_menu_item_get_no_display`
- [ ] L1763 `garcon_menu_item_set_no_display`
- [ ] L1782 `garcon_menu_item_supports_startup_notification`
- [ ] L1791 `garcon_menu_item_set_supports_startup_notification`
- [ ] L1810 `garcon_menu_item_has_category`
- [ ] L1829 `garcon_menu_item_has_keyword`
- [ ] L1853 `garcon_menu_item_get_actions`
- [ ] L1880 `garcon_menu_item_get_action`
- [ ] L1902 `garcon_menu_item_set_action`
- [ ] L1944 `garcon_menu_item_has_action`
- [ ] L1967 `garcon_menu_item_get_show_in_environment`
- [ ] L2015 `garcon_menu_item_only_show_in_environment`
- [ ] L2049 `garcon_menu_item_ref`
- [ ] L2063 `garcon_menu_item_unref`
- [ ] L2076 `garcon_menu_item_get_allocated`
- [ ] L2085 `garcon_menu_item_increment_allocated`
- [ ] L2094 `garcon_menu_item_decrement_allocated`


#### garcon/garcon-menu-merger.c (34 definitions)

- [ ] L127 `garcon_menu_merger_class_init`
- [ ] L151 `garcon_menu_merger_provider_init`
- [ ] L160 `garcon_menu_merger_init`
- [ ] L171 `garcon_menu_merger_constructed`
- [ ] L181 `garcon_menu_merger_finalize`
- [ ] L195 `garcon_menu_merger_get_property`
- [ ] L217 `garcon_menu_merger_set_property`
- [ ] L239 `garcon_menu_merger_new`
- [ ] L248 `garcon_menu_merger_prepare_merging`
- [ ] L292 `garcon_menu_merger_run`
- [ ] L368 `garcon_menu_merger_get_tree`
- [ ] L377 `garcon_menu_merger_get_file`
- [ ] L390 `garcon_menu_merger_insert_default_dirs`
- [ ] L462 `compare_files`
- [ ] L471 `garcon_menu_merger_insert_default_merge_dirs`
- [ ] L509 `garcon_menu_merger_resolve_default_dirs`
- [ ] L579 `garcon_menu_merger_resolve_relative_paths`
- [ ] L680 `garcon_menu_merger_remove_duplicate_paths`
- [ ] L722 `collect_name`
- [ ] L737 `garcon_menu_merger_move_nodes`
- [ ] L751 `garcon_menu_merger_consolidate_child_menus`
- [ ] L810 `garcon_menu_merger_resolve_merge_dirs`
- [ ] L882 `garcon_menu_parser_insert_elements`
- [ ] L902 `garcon_menu_merger_object_ref`
- [ ] L911 `garcon_menu_merger_process_merge_files`
- [ ] L979 `garcon_menu_merger_clean_up_elements`
- [ ] L1055 `collect_moves`
- [ ] L1067 `remove_moves`
- [ ] L1079 `collect_old_new`
- [ ] L1093 `garcon_menu_merger_find_menu_with_name`
- [ ] L1120 `garcon_menu_merger_find_menu`
- [ ] L1160 `garcon_menu_merger_create_menu`
- [ ] L1195 `garcon_menu_merger_resolve_moves`
- [ ] L1266 `garcon_menu_merger_prepend_default_layout`


#### garcon/garcon-menu-directory.c (19 definitions)

- [ ] L130 `garcon_menu_directory_class_init`
- [ ] L214 `garcon_menu_directory_init`
- [ ] L229 `garcon_menu_directory_finalize`
- [ ] L256 `garcon_menu_directory_get_property`
- [ ] L294 `garcon_menu_directory_set_property`
- [ ] L341 `garcon_menu_directory_new`
- [ ] L406 `garcon_menu_directory_get_file`
- [ ] L423 `garcon_menu_directory_get_name`
- [ ] L439 `garcon_menu_directory_set_name`
- [ ] L469 `garcon_menu_directory_get_comment`
- [ ] L485 `garcon_menu_directory_set_comment`
- [ ] L515 `garcon_menu_directory_get_icon_name`
- [ ] L531 `garcon_menu_directory_set_icon_name`
- [ ] L561 `garcon_menu_directory_get_no_display`
- [ ] L577 `garcon_menu_directory_set_no_display`
- [ ] L605 `garcon_menu_directory_get_hidden`
- [ ] L624 `garcon_menu_directory_get_show_in_environment`
- [ ] L673 `garcon_menu_directory_get_visible`
- [ ] L698 `garcon_menu_directory_equal`


#### garcon/garcon-menu-node.c (39 definitions)

- [ ] L87 `garcon_menu_node_type_get_type`
- [ ] L138 `garcon_menu_node_class_init`
- [ ] L161 `garcon_menu_node_init`
- [ ] L168 `garcon_menu_node_finalize`
- [ ] L180 `garcon_menu_node_get_property`
- [ ] L202 `garcon_menu_node_set_property`
- [ ] L225 `garcon_menu_node_new`
- [ ] L233 `garcon_menu_node_get_node_type`
- [ ] L249 `garcon_menu_node_create`
- [ ] L297 `garcon_menu_node_copy`
- [ ] L341 `garcon_menu_node_free_data`
- [ ] L372 `garcon_menu_node_get_string`
- [ ] L381 `garcon_menu_node_set_string`
- [ ] L394 `garcon_menu_node_get_merge_file_type`
- [ ] L404 `garcon_menu_node_set_merge_file_type`
- [ ] L415 `garcon_menu_node_get_merge_file_filename`
- [ ] L425 `garcon_menu_node_set_merge_file_filename`
- [ ] L448 `collect_children`
- [ ] L470 `garcon_menu_node_tree_get_child_node`
- [ ] L510 `garcon_menu_node_tree_get_child_nodes`
- [ ] L533 `collect_strings`
- [ ] L560 `garcon_menu_node_tree_get_string_children`
- [ ] L583 `collect_boolean`
- [ ] L601 `garcon_menu_node_tree_get_boolean_child`
- [ ] L619 `collect_string`
- [ ] L639 `garcon_menu_node_tree_get_string_child`
- [ ] L658 `garcon_menu_node_tree_rule_matches`
- [ ] L709 `garcon_menu_node_tree_get_node_type`
- [ ] L723 `garcon_menu_node_tree_get_string`
- [ ] L734 `garcon_menu_node_tree_set_string`
- [ ] L757 `garcon_menu_node_tree_get_layout_merge_type`
- [ ] L766 `garcon_menu_node_tree_get_merge_file_type`
- [ ] L775 `garcon_menu_node_tree_get_merge_file_filename`
- [ ] L784 `garcon_menu_node_tree_set_merge_file_filename`
- [ ] L794 `garcon_menu_node_tree_compare`
- [ ] L845 `garcon_menu_node_tree_copy`
- [ ] L853 `free_children`
- [ ] L863 `garcon_menu_node_tree_free`
- [ ] L877 `garcon_menu_node_tree_free_data`


Total mechanically identified definitions: 7700. All not done.

### Provisional GtkWindow geometry (2026-11-26)

- GTK pre-map geometry is queried from the actual child requisition and a temporary themed decoration/default-headerbar measurement tree. GtkWindow.getProvisionalGeometry() provides contentRequisition/contentAllocation/windowAllocation/csd/windowRequisition; GtkWindow.setDefaultSize() preserves the content-coordinate request and getComputedGeometryHints() exposes the GTK requisition clamp separately from the native WM ABI. No extra visible CSD frame is mounted. The existing WM owns actual mapped geometry.
- Staged Adwaita resource and frozen guest Pango fixture: all four logical cells C1/C2/F1/F2 agree with the original terminal-screen trace: child 291x71, provisional GTK allocation 343x160, CSD 52x89; terminal client derivation base 73x122, inc 10x19, min 113x141, default request 821x489. GTK internal CSD-inclusive request 873x578 is not the host client request; the WM constrains 821x489 to 813x483. No terminal dimensions in the shared implementation. Unit 130/130, browser smoke 289/289 each, strict TS passed. Full terminal integration and RGBA gate remain owner work. Evidence .parity/window-csd/.

### Adjustment-backed scrollbar placement (2026-11-26)

- The interim standalone placement seam in e5ff1a9a is superseded. GtkScrolledWindow owns placement and internal GtkScrollbar gadgets for GtkScrollable children (get/set Hadjustment and Vadjustment); the child owns logical units. setPlacement()/unsetPlacement() follow GTK corner/RTL side mapping. Non-overlay bars consume their themed requisition including scrollbar spacing, automatic policy follows the child adjustment range, and DOM scroll extents never overwrite logical adjustments. Adjustment replacement and detachment preserve external ownership. The existing DOM child path is retained; the independent logical overlay path currently lacks full GTK fade and junction painting.
- Terminal-shaped packed fixture with actual Adwaita CSS: preferred width 15, root x798 width15, trough x799 width14, slider x798 width16 height460, Cairo padding-box thumb 8x452 logical. Settled RGBA match against the unobscured frozen prompt scrollbar region x798 y25 w15 h447: C1/F1 0/6705, C2/F2 0/26820. The resize-grip overlap is not part of this widget-only comparison. First capture was mid-transition; settled captures pass. Evidence .parity/scrollbar-placement/. Revalidated through the GtkScrolledWindow + GtkScrollable fixture, not a standalone range with manually assigned classes: same four exact counts, unit 131/131, browser smoke 301/301 each, strict TS passed. Terminal must pack a GtkScrollable VTE child into the scrolled window and supply the corner derived from its scrollbar setting; full application capture remains owner work.

### GtkLabel ink clip (2026-11-26)

- GtkLabel paints the union of logical allocation and translated Pango ink extents, following gtk_label_size_allocate, without enlarging its requisition. Opaque compositing extends only within a known solid background; overflow-clipped labels retain their existing clip.
- Terminal menubar fixture uses real guest Pango and staged Adwaita, matches frozen raw RGBA in C1/C2/F1/F2: 0/20325, 0/81300, 0/20325, 0/81300 (before 4/6/4/6, negative-bearing T). All 132 units and strict TS passed; evidence .parity/menubar-ink/. Full application capture remains terminal owner work.

### GtkDialog position default and notifyd controls (2026-11-26)

- GtkDialog inherits its GTK template's CENTER_ON_PARENT default. The transient mapper reads the property; the implicit default does not supersede an explicit top-level NativeViewOptions position hint. Explicit setPosition is published. Desktop mapped-parent rect still requires native session mount integration, routed to that owner.
- Current-tip scoped staged Adwaita fixture confirms the previously repaired switch 50x26 and combo 339x34 in a 690px homogeneous grid in all four cells. The synthetic min-clamp test also verifies center is computed from measured final 734x604 rather than 550x600 fallback. This is a geometry check, not the notifyd full-window RGBA gate. 133/133 units, 304 smoke each browser, strict TS passed. Evidence .parity/dialog-notifyd/.

### GtkPaned and popup surface (2026-11-26)

- 96f5aa25 honors resize/shrink and the visible second child rule, allocating 387 of 388 logical pixels to the resizing first child with a one-pixel handle and an empty fixed second child. 134 units, 307 smoke each.
- e93088d0 disposes DOM overlay gadgets when overlay scrolling is disabled or the child owns logical adjustments. Scoped GTK wildcard spacing regression passed; 309 smoke each.
- GtkMenu uses a distinct CSD popup surface and decoration, theme-derived shadow extents and GtkImageMenuItem toggle-spacing. Pointer anchoring uses GTK's one-pixel rectangle. Four staged theme fixture cells agree on surface x495 y346 width213 height248 (frozen x495 y346 width213 height249). One-pixel height discrepancy and native Cairo shadow pixel parity remain open; this fixture measures allocation, not RGBA. 312 smoke checks each.

### Integration merge and terminal process-scope spacing

- 08c46ebe merges a8e483fe with local GTK work (seven conflict resolutions, preserving capture RPC imports and all GTK fixes). Strict TS, 148/148 units including guest wallpaper/icon files and RPC tests, 312/312 browser smoke each.
- Read-only terminal trace at registered-1711/.parity/spacing-trace/chromium-1-candidate.json identifies absence of the wildcard scrollbar-spacing CSS rule. Its source 88279232 predates the translator already in 850e40f4/a8e483fe. Merged staged Adwaita process-scope fixture (.parity/terminal-scope-spacing/run.log): computed spacing 0px, column gap 0px, no overlay indicator DOM, VTE-sized child width 798 and bar width 15; exact settled scrollbar crop C1/F1 0/6705, C2/F2 0/26820. Added isolated compiler regression for wildcard zero and explicit nonzero rule. The actual terminal build must compose the updated GTK tree; no app-side hardcoding.
- Desktop wallpaper/saturation: existing fb43325d shared pixops oracle remains green. Desktop owner backdrop CSS background-size still requires adoption of those routines, routed via coordinator.

### Renderer F2 logout baseline investigation (2026-11-26)

- The earlier 34272 differing pixels in the F2 logout reference comparison were not reproduced. Five independent recaptures (Stage 5 lazy loader with peer, original direct WASM loader with peer, exact pre-seam 2129bf01, Stage 5 without peer, and pre-seam with original uninstrumented harness) all have 34310 differences and identical candidate crop SHA-256 0c06afe1f8821f2812b2d75959f59769ab1d789ce5e29ed7da8eecd109198b38. Geometry matches exactly. The earlier crop's 1065-pixel difference is a one-logical-pixel horizontal Cancel label translation; current JS/WASM crops are identical. The loader hypothesis is negative, and the earlier baseline is not reproducible; no layout or loader correction justified. Evidence .parity/vgtk-render/f2-loader/.
### 2026-11-26 follow-up: menu image and opt-in client paint

- 171a7b2d: GtkImageMenuItem installs an optional image gadget with distinct resolved file/GIcon and themed ICON_NAME source kinds. Explicit worker symbolic metadata is retained. URL-only PNG force-size unit and menu smoke pass, 314 checks in each browser.
- ClientPaintGroup producer: createClientPaintProducer(root) exposes snapshot/subscribe/dispose. Opaque rectangular solid backgrounds and explicitly registered premultiplied BGRA Pango rasters are supported; native controls, unregistered drawing canvases, nonrectangular paint, unsupported CSS, nonintegral device rects and incomplete backings return undefined. No raster readback of browser text. Raw Pango bytes are retained only under opt-in roots. Session attaches only with native-client-paint=1 and both renderer and WM providers present. Missing/incomplete snapshots preserve semantic DOM. Scratch merge-tree composition of renderer 854a5fcd and WM 709a32c2 (neither imported here) type-checks against CompleteClientPaintSnapshot and ClientPaintHost. Opaque Pango + solid client fixture compares semantic DOM vs composed host: C1/F1 0/16000, C2/F2 0/64000. Transparent label browser blend comparison was not exact (136/16000 C1); this is not the frozen oracle. Full registered terminal/Mousepad snapshots remain incomplete until their drawing/CSS producers are ported. 321 checks per browser; strict TS. Evidence .parity/client-producer/.

### Explicit GTK window moves

- GtkWindow.move retains the last raw unmapped move until the first configure, translating from gravity-dependent GTK coordinates through actual themed CSD shadow/title requisition. The native session's explicit initial clientPosition takes precedence over ordinary center placement; mapped moves use the same translation and actual frame offset. Unit 4/4 window position tests; staged guest Adwaita C1/C2/F1/F2 all (40,40)->(14,17), (200,200)->(174,177), (0,0)->(-26,-23); mapped outer conversion (174,147), undecorated unchanged. 322/322 smoke each, strict TS. Full GTK-client WM capture remains owner verification. Evidence .parity/window-move/.

### GtkEntry icon alpha composition

- Entry icons use the shared GDK opaque pixbuf compositor for exact native-size PNGs with a known opaque entry background. Named LiveTheme and explicit URL sources retain CSS metadata independently of the browser mask/background fallback; clear or replace removes the old paint. Uses actual computed symbolic color, no app-specific color. Staged Adwaita + frozen Adwaita edit-find-symbolic/Tango edit-clear assets compare to taskmanager frozen icon crops: primary and secondary each C1/F1 0/256, C2/F2 0/1024. Strict TS, 3/3 Pixbuf tests, 324/324 smoke each. Full taskmanager recapture remains owner gate. Evidence .parity/entry-icon-paint/.

### GtkBox, dialog and menu follow-up

- 211dcf78: non-filling expanded GtkBox children take their natural allocation, centered within integer packing slots. Allocation-only margins do not participate in requisition clones. Actual taskmanager status-label crop C1/C2/F1/F2: 0/1649, 0/6596, 0/1649, 0/6596 (formerly 501/1222/503/1222 different pixels). Isolated fixture only; owner recapture pending.
- 209ad61d: switch slider CSS content-box survives desktop border-box styles (50x26 in four cells). GtkDialog content-area spacing reaches the outer vbox. Original notifyd Glade spacing=2 must be set by the owner; stable isolated Apps allocation decreases 469 to 467px, verifying the two-pixel delta, not the exact live 443px allocation.
- cafebd4f: opt-in GThemedIcon alternate-name lookup follows GTK theme order and GIO symbolic alternates. Actual frozen F1 desktop menu insert-link and view-sort-ascending symbolic Adwaita assets each match 0/256. GtkImage accepts explicit symbolic source metadata.
- 65211da6: GtkImageMenuItem forwards symbolic metadata; directional themed submenu arrows use integer gadget alignment and guest icon sources; visible popup content is clamped, not exterior CSD. First desktop submenu arrow x680 y434 16x16 matches frozen Firefox captures in C1/C2/F1/F2 at 0/256, 0/1024, 0/256, 0/1024; second arrow is not certified. Owner 0de18820 actual menu body 201x237 plus CSD 12x12 predicts exact 213x249, while synthetic dummy-image fixture body is 201x236. Full popup shadow and whole-menu parity remain open.
- GTK-client initial border residual is phase-sensitive: archived C2/F1 have transition colors RGB(73,141,224) and RGB(80,148,231), candidate C2 is unfocused and F1 settled focused. Owner's tick0 ref recaptures themselves vary by 5856 entry focus pixels. No snapshot-specific color or timer adjustment. Need a phase-matched comparison to distinguish remaining paint error. Terminal spacing remains explicitly held; slider drag evidence pending.

### Notifyd minimum and natural width follow-up

- Read-only owner c7d99647 private-stage C1 (648204277c31ef68) reproduced with a scratch copy of the original view, actual guest Adwaita/Pango assets, and desktop border-box styles. The underlying minimum widths were wrong before allocation: combo 516.046875 from browser text vs GTK 501 (guest Pango 461 + cell xpad 4 + button/arrow 36); checkbutton 109 vs 115 (indicator border contribution and CSS label margin); switch min/nat 42/50 vs 50/50. GTK 3 gtk_switch_get_content_size, gtk_cell_renderer_text_get_preferred_width, gtkcombobox.ui, gtk_check_button_init and gtk_grid_request_non_spanning/_allocate determine the corrected geometry. No changes to the notifyd view or generic grid allocation were needed for this case.
- Combo registers every model row with shared Pango natural size; cell renderer padding is on the cell instead of a synthetic inter-gadget gap. Switch min-content uses equal-half max-content requisition. Check/radio indicator has content-box sizing; direct child widget margin adds themed gadget margin through existing scoped CSS machinery.
- All four scratch-view geometry cells: initial client 730x600, Log columns 115/501/50 with 12px spacing, switch 50x26, General grid 690 and combo 339x34. Native host GTK source-rule oracle agrees on Log column requisitions/allocations; frozen C1 client dimensions are the actual acceptance reference. Evidence .parity/notifyd-grid/{before.log,oracle.log,matrix.log,units2.log}. Full live session and RGBA parity remain owner verification. No terminal spacing or slider changes.

### Scrollbar drag margin-box follow-up

- Live port-terminal slider-overhang trace (C1): GTK range allocation is margin-box 14x268, painted padding box 8x262, transparent border box 16x270 because Adwaita has margin -1 and border 4. The one-pixel transparent overhang is upstream GTK gadget geometry, not an excess painted thumb. Frozen raw prompt/bottom client and candidate unobscured strip (x798 y25 w15 h447 client-relative) both 0/6705; last 11 rows overlap the separate frame/grip paint (16 different pixels). No spacing adjustment or terminal compensation.
- Shared GtkScrollbar now explicitly preserves the measured slider cross-axis margin-box requisition and signed integer center offset as gtk_range_compute_slider_position specifies, including constrained troughs. New regression tests cover signed centering, 268px margin-box / 262px paint / 190px travel. Staged actual Adwaita four-cell fixture top x802 y28 8x262, bottom x802 y218 8x262, trough 14 and scrollbar including side border 15. C1 and F1 candidate bottom strip compare with supplied frozen C1 raw at 0/6705 each; there is no supplied frozen scrolled 2x capture, so C2/F2 geometry only. 332/332 smoke each, 3/3 scrollbar units, strict CJS/ESM TS. Evidence .parity/slider-gadget/.

### Symbolic menu icon foreground

- xfdesktop 31cb0150 URL-only symbolic menu icons had correct computed foreground (#2e3436) and explicit symbolic metadata but fractional row center y384.5/511.5; the exact pixbuf compositor refused the C1/F1 half-pixel origin. GtkImageMenuItem now implements gtk_image_menu_item_size_allocate's integer center in the full row, retains widget margins, and observes real row/image size changes. Explicit symbolic source metadata also bypasses regular icon opacity regardless of icon-name. Symbolic palette recoloring remains active on fractional origins with transparent canvas fallback; this path is not certified exact RGBA.
- Staged actual Adwaita/Pango popup with actual guest 16/32px insert-link and view-sort-ascending symbolic PNGs: x507 y384 and x507 y511, C1/F1 0/256, C2/F2 0/1024 each against frozen menu crops. All 336 Chromium and Firefox smoke checks pass, 4/4 focused pixbuf/source units and strict CJS/ESM/platform TS. Evidence .parity/symbolic-menu/{before.log,after.log,smoke.log,scale-source.log}. Full owner menu recapture remains required.
- Owner 31cb0150 explicitly requests lookup(name,16,1,{gicon:true}); forcing a 16px asset to 32px differs 450/1024 pixels for each icon, whereas the native 32px asset is exact. Resolve device-scale lookup in owner; no substitute scaling or app-specific recoloring.

### Firefox Appearance column requisition

- Read-only owner 1404a698 / .parity/notifyd-71798c04-settings/summary.json: actual Firefox Appearance columns 336.333/341.667. In private copy, combo intrinsic widths 139/133; date row minimum 341.667 = combo135 + gap6 + browser-derived entry200.667. gtk_entry_measure defaults to 150 content pixels (GTK CSS edge contributions separate); existing getPreferredWidth honored it but live HTML input retained UA intrinsic sizing.
- Shared GtkEntry live input requests now derive from the same GTK/Pango content requisition, subtracting icon width from the total as appropriate. Refresh on icon/property/theme/allocation changes. CSS flex still allocates the actual remaining width. No app overrides or speculative grid rewrite. The date row min becomes309; actual copied owner view C1/C2/F1/F2 Appearance tracks339/339, combo339x34, dialog730x600 and Log115/501/50 all pass.
- 153/153 units, 338/338 Chromium and Firefox smoke, strict TS CJS/ESM/platform. Evidence .parity/notifyd-appearance/{before.log,after.log,units.log,smoke.log}. Full owner live RGBA remains separate.

### Combo cell baseline and arrow

- GtkComboBoxText cell renderer has GTK's xpad/ypad=2, centered with integer offset from full cell height rather than browser fractional flex center. Relative paint offsets do not feed back into size request. Arrow is integer-centered and registered with shared scale-aware pixbuf painter. Active model row, other row requisitions and popup behavior retained.
- Owner copied view C1/C2/F1/F2: combo339x34, active row height21 and y+6 (text content y+8), arrow16x16 at x+313/y+9. Frozen General text/arrow foreground threshold bounding boxes match the isolated flat-background/no-shadow Pango/pixbuf fixture at both scales in both browsers. Actual Adwaita gradient/text-shadow still causes existing browser fallback; full RGBA needs vgtk-render ClientPaintGroup primitives. No duplicate gradient/Cairo implementation.
- 340/340 C/F smoke, strict TS, .parity/combo-cell/{matrix.log,smoke.log,*-flat.png}. Renderer integration remains required.

### GtkStackSwitcher allocation

- gtk_stack_switcher_init sets both CSS classes stack-switcher and linked. vGTK had only linked and the node class; Adwaita's .stack-switcher > button.text-button override (10px sides, not generic 16px) was missing.
- Actual copied notifyd view all four cells now group x122 y32 485x34, buttons [121,121,121,122], matching frozen client geometry. No button gradient/shadow claims. 341/341 C/F smoke, strict TS. Evidence .parity/stack-switcher/.

### Finished TypeScript text stack opt-in application gate (2026-11-27)

- 4544707f protected build, default-off desktop C1/C2/F1/F2 exact. Actual registered Logout with vgtk-text=js versus default WASM Pango has byte-identical native window PNGs in all four cells, selector forwarded, equal geometry. Both against frozen aefc3ef: 14645/56794/8830/34310 differing pixels. Log Out and Cancel still fall back on their zero-blur CSS text shadows; Restart and Shut Down use transparent Cairo. No full application parity or default activation claim. Evidence .parity/vgtk-render/57e-site/finished-{js,wasm}/.

### Zero-blur GTK text shadows (2026-11-27)

- gtkcssshadowvalue.c no-blur path uses the same Pango glyph layout at the shadow offset before foreground. Noninteractive plain text now draws these layers in reverse CSS order in one premultiplied destination; blurred/markup shadows retain fallback. Ink clip includes shadow overhang; allocation is unchanged. CSS shadow is suppressed only while rasterized, restored on fallback. Strict TS and three focused units passed.
- Registered Logout on 4544707f composition: previously fallback Cancel and Log Out now use Cairo in all four cells. Frozen whole-dialog differences 14645/56794/8830/34310 -> 14460/56121/8679/33546; Cancel crop 587/2290/372/1151 -> 553/2115/343/919; Log Out crop 583/2251/358/1051 -> 436/1767/246/555. Geometry exact. Gradient-backed transparent glyph compositing and the Cancel origin remain residuals, not a full parity claim. Evidence .parity/vgtk-render/57e-site/cancel-shadow/.

### Scale value and range interaction follow-up

- Shared GtkScale value label now uses the guest Pango bridge for computed CSS sRGB colors, including Adwaita alpha(currentColor,0.55). Scratch notifyd with the GTK background class and actual guest theme/font: frozen 90% crop x673 y206 37x17 has 0/629 differences C1/F1 and 0/2516 C2/F2; Cairo solid backdrop, no browser text fallback. Evidence .parity/scale-input/ (matrix-bg.log).
- GTK range pointer mapping uses the trough content box and slider margin box, preserves grab offset and observes gtk-primary-button-warps-slider from scoped XSettings/settings.ini. Primary/middle and Shift warp/page selection, 500ms initial/250ms page repeat, shifted thumb fine movement and keyboard step/page increments covered. Native input is retained as the focus/accessibility bridge, including extended endpoint hit area. Secondary-button autoscroll, long-press and dynamic Shift edge autoscroll are not implemented; no claim of complete GtkRange gesture parity. Browser smoke dispatches synthetic events; full live application input verification remains with owner. 157/157 units, 359/359 C/F smoke, strict CJS/ESM/platform TS.

### Frozen scrolled 2x scrollbar verification

- Read-only ref-aefc3ef C2/F2 through normal Applications > Terminal Emulator, real PTY commands, trusted thumb drags bottom/top/return, private Chromium and headed Firefox/Xvfb. Both cells settled focused/active at DPR2, client 1626x966, returned raw SHA identical to bottom, different top SHA, same PTY. Original 21067c60 fixture captures .parity/slider-gadget/{Chromium,Firefox}-2.png vs same-browser frozen bottom client crop x798 y25 w15 h447 logical: 0/26820 pixels, zero differing RGBA channels in both. C1/F1 previously 0/6705. Evidence .parity/scroll-2x/{comparison.json,*-reference.json,*-scroll-*.rgba.gz,*.log}; no terminal spacing or frame/grip changes.

### GtkTreeView preferred width (port-vgtk-3)

- GTK gtktreeview.c:2657 sums visible column requests for minimum and natural width; gtkscrolledwindow.c:1804 propagates that request under NEVER. Allocated table widths must not feed the intrinsic clone. Publish the independent column request, preserve it in requisition clones, and update scrolled requisition on child resize/theme change. Regression checks exercise 40+60 requests after 320 allocation, nested never-policy scroller/box, hidden column and automatic policy.
- 364/364 shared smoke in each browser, 8/8 focused units, strict CJS and ESM. Actual Thunar scratch from owner e8bf351f with shared fix only, protected stage 8383d2c56f3094a5, frozen ref-aefc3ef capture hashes verified. C1/C2/F1/F2 each sidebar x0 y67 170x413, detail x171 y67 469x387 (was sidebar 320). All focused and settled. Client exact RGBA differences 11631/307200, 37435/1228800, 11123/307200, 29814/1228800. Geometry passes; full pixel parity does not. Initial scratch finalization order was incorrect; rebuilt fresh with protect before version-native, leak gate passed. Evidence .parity/tree-width/{matrix.json,live-matrix.log,live-results,smoke.log,units.log,frozen-sha.log}. No changes to Thunar owner or terminal spacing.

### GtkRange long-press and dynamic Shift edge autoscroll (port-vgtk-3)

- Port GtkRange's grouped long-press gesture (2 x GtkSettings long-press time, drag threshold cancellation), fine-tune class, margin-box zoom factor and dynamic Shift key toggle retaining the initial coordinate delta. Edge autoscroll uses the widget allocation's 15px strict edges and the existing step/20 frame increment; entering/leaving the edges starts/stops the timer. Release/cancellation removes fine-tune and pending timers. Scoped settings include XSettings Net/DndDragThreshold and process settings.ini long-press time. A trusted Chromium run exposed lostpointercapture while the primary button remained held after fine-tune reallocation; keep the document grab until real release/cancellation, as for the secondary gesture.
- C1/C2/F1/F2 all passed actual CDP/BiDi secondary, long-press, motion cancellation, dynamic Shift toggle, both edge directions, center/stop, Shift click and release. Fine drag 25 -> 29.070 C1/C2 and 29.084 F1/F2; edge increments checked for direction and stopping rather than exact frame count. 14/14 focused range/theme units, strict CJS/ESM, 364/364 shared smoke C/F. Evidence .parity/range-longpress/{gestures.log,gestures-first-failure.log,units.log,smoke.log}. This is the horizontal GtkScale trusted behavior gate, not a frozen RGBA or complete GtkRange/RTL/vertical/scrollbar parity claim. No terminal spacing change.

### GtkTreeView integer cell renderer offsets (port-vgtk-4)

- GTK 3 gtkcellrenderertext.c:1808-1809 stores the padded renderer yalign offset in a gint, clamped at zero. Allocate against the integer cell content area; apply relative offsets without changing row requisition. Observe tbody size changes. Name canvas C1 moves from (201,98.5) to (201,98), 28px row pitch retained in all cells.
- Recovered completed private protected build 9d6582f401b2dc18 and four-cell live gate from the prior conversation. Verified the staged treeView.ts is byte-identical to the pending source and independently decoded the saved PNGs as RGBA. C1/C2/F1/F2 client differences 3539/307200, 13377/1228800, 3066/307200, 11040/1228800 (previous 11631, 37435, 11123, 29814); frame 4429, 16328, 3957, 14049. Name text region x201..329 y94..345 logical: 0/32508, 0/130032, 0/32508, 0/130032. All four geometry and 28px row pitch exact; full client RGBA remains nonzero. Focus and settle verified by harness. Focused unit 1/1, shared smoke 365/365 in Chromium and Firefox. Evidence .parity/tree-row-integer/{units.log,smoke.log,live-matrix.log,live-results/results}. No owner code or terminal spacing changes.

### GtkImage themed surface versus explicit pixel size (2026-11-26)

Thunar upstream thunar-window.c:6873-6875 calls gtk_image_new_from_icon_name with GTK_ICON_SIZE_LARGE_TOOLBAR, not gtk_image_set_pixel_size. gtktoolbutton.c:541-550 updates the icon-size property; gtkiconhelper.c:225-265 requests FORCE_SIZE for an explicit pixel-size (or forced pixbuf scaling, including GtkEntry). gtkicontheme.c:1850-1859 and :3854-4050 preserve fixed/threshold 1x logical directory size at scale 2, clamp scalable raster directories, and do not enlarge unthemed PNGs. GuestIconLookup.lookup(name,size,scale,{natural:true}) returns optional IconResult.surface; GtkImage with icon-size and icon-surface consumes that metadata and preserves explicit pixel-size precedence. Existing URL-only callers retain prior behavior. PNG surface path implemented; SVG/XPM natural surface metadata remains open.

Private Thunar integration only: replace toolbar image pixel-size with icon-size, carry lookup surface and symbolic metadata in worker state. Actual frozen-reference C1/C2/F1/F2 toolbar crop (client x0..639,y29..66) 2433/9652/2408/9790 -> 1773/7337/1748/7475; full client 3539/13377/3066/11040 -> 2879/11062/2346/8570. Name crop remains exact 0/0/0/0; geometry 640x480, toolbar 640x42, all five icons 24x24, row pitch 28. All four focus/settle checks passed. Not full pixel parity. Owner evidence matrix SHA256 46adfcef6317ccd2af3f51c6ee34a69587e8dcbdceaafe9de6f07583b609f27a. Strict TS, focused Node 9 pass/1 skip (environment-dependent hicolor oracle), shared smoke 368/368 each. Private protected native version 26c7ea2b0d10ed08. Evidence .parity/icon-surface/{crops.json,live-results/results,immutable-manifest.json,units.log,smoke.log,live-build-with-dusk.log}. Two scratch staging failures (missing XFCE_DEMO, then missing Dusk assets) were discarded; successful build staged both, no comparison relaxation. No owner source edited outside scratch.

## 2026-11-26 shared API request audit

Snapshot: `.handoff/vgtk-api-requests.md` (SHA256 `8cb036c22daef7335d1fe4e5a2f5f62c138ea6cb55c9c5aeb55d477651dcb958`), branch baseline `9f5e91bb` (refreshed 2026-11-27). All 139 non-heading, nonblank ledger entries are covered, including historical replies. Done (41) means the requested shared API/adapter exists, not full GTK parity; Partial (88) includes incomplete API behavior, external provider work, or outstanding owner-window gates; Open (10) means the requested shared surface is absent or its implementation remains open. All listed commit IDs were revalidated as ancestors of the audited baseline. The ledger itself is byte-identical to the original audit snapshot; later owner and widget evidence is reflected below. Full owner/application completion and exact RGBA are separate gates.

| Ledger line | Owner | State | Shared commits | Evidence / remaining work |
|---:|---|---|---|---|
| 1 | panel | Done | 69e3fe50 | DisplayHost monitor, dock and strut adapter; live panel geometry is owner's gate. |
| 2 | panel | Done | 69e3fe50 | WindowList global showDesktop and event via WM. |
| 3 | panel | Partial | 091bc4ea, ad53b7e9 | Session actions use real provider; unsupported actions remain capability-gated. |
| 4 | panel | Partial | 8c35dd78, f0986494, 91a62093, c1a57cf7 | Full custom GtkBox button allocation, integer ordinary flow offsets; Applications button exact 4/4. Vertical angle/full other layouts still separate. |
| 5 | xfdesktop | Partial | c9828810, 9b4fc385 | Guest metadata and mutations; complete GIO attributes and magic MIME open. |
| 6 | xfdesktop | Done | 69e3fe50 | Monitor/workarea and desktop mount seam. |
| 7 | xfdesktop | Partial | 69e3fe50 | Guest URL leasing; thumbnail lookup/release currently throw unsupported. |
| 8 | notifyd | Done | 69e3fe50, a1989feb | Popup host/active monitor and component theme service. |
| 9 | notifyd | Done | 69e3fe50 | Typed Bus export/introspection and releaseName. |
| 10 | notifyd | Partial | 69e3fe50, 9b4fc385 | Atomic writes/mkdir; SQLite history migration is notifyd owner, not toolkit. |
| 11 | taskmanager | Partial | cde0cf20, 8931eb7d | Scoped procfs; GuestProcesses still rejects STOP/CONT and setPriority. Kernel provider and adapter follow-up. |
| 12 | appfinder | Done | 69e3fe50, a92dfe71 | Guest mkdir/unlink and per-instance env; argv expansion component-owned. |
| 13 | appfinder | Partial | 50f07512, 21582d93, e3013537, 78711eb1, cdb75436, 943c7b70 | Entry icon state/focus and explicit single-paragraph markup now implemented; completion match function, inline keyboard and exact owner layouts open. |
| 14 | xfconfd | Done | 69e3fe50, 9b4fc385 | Guest mkdir/rename/unlink. Optional sync is not a durability promise. |
| 15 | taskmanager | Partial | bd6c8723, f291b1a2, 5ad24659, 50f07512, 943c7b70, e3bb4e58, 4c86927e | Header 25px, END and single-line renderer implemented; same-data rows exact 4/4, header raster 1/1/1/1; remaining full frozen/paint separate. |
| 16 | taskmanager | Done | c9fbefde, 4f75e1b9, 8931eb7d | Close geometry, lifecycle and WM transient seam; owner persists settings. |
| 17 | session | Partial | 8c35dd78, 181594e9, e32c0f20, 91a62093, c1a57cf7 | Custom box/button image allocation and integer centering; default response/transient supported, exact logout keyboard/paint still owner gate. |
| 18 | session | Done | 6dd9d5f2, 4bbabb4b, ce9c85dc | ICE/env lifecycle and session boot adapter; descriptor owned by session. |
| 19 | notifyd | Done | 50f07512 | Safe GtkLabel hyperlink/activate-link subset. |
| 20 | xfconf-query | Done | 9e385011, 433ab897, d5544d5f | Typed and invocation-local xfconf, CLI descriptor/kernel bridge; app registry descriptors external. |
| 21 | settings-manager | Done | e6efcae1, 587b638f | Settings ID and opt-in descriptor discovery; implementation/default-off owner's gate. |
| 22 | settings-manager | Partial | 21582d93, f291b1a2, 8fb10e47 | IconView cursor/selection/tooltip/sizing; cross-category keynav-failed not verified. |
| 23 | xfconf-query | Partial | ac2fa40e, 1af687d9, 181594e9 | Tagged readonly text and transient mounting; full Pango layout and exact License dialog open. |
| 24 | xfwm4-settings | Done | e6efcae1, c9fbefde | ID, per-launch argv routing; descriptor dispatch owner. |
| 25 | xfwm4-settings | Partial | e6efcae1, 99096528, 651e395e | Font/spin/editable tree, local DnD and shortcut capture; guest URI and exact grab/chooser open. |
| 26 | settings-manager | Done | c9fbefde, 8931eb7d | Authoritative close geometry and state. |
| 27 | settings-manager | Done | c9fbefde | Independent per-launch instances for descriptors without bus owners. |
| 28 | settings-manager | Partial | 21582d93, 5ad24659, 4095d7f8, 943c7b70, 2f2bf270 | Packed markup and native-size opaque pixbuf composition, explicit single-paragraph support; preview composite owner, exact owner cells open. |
| 29 | settings-manager | Partial | 99096528, d5544d5f, 6d29cc9d | Guest chooser and raw wait/capture; cross-guest URI DnD and GSettings open. |
| 30 | xfdesktop-settings | Done | e6efcae1 | Reserved ID and opt-in discovery. |
| 31 | xfdesktop-settings | Partial | 99096528, a7b5ca9f, e6efcae1 | Chooser/color/spin/toggle/shortcut subset; exact chooser/layout pending. |
| 32 | appfinder | Partial | 587b638f, c9fbefde | Registry and persistent keep-running; multiple windows per same bus instance still open. |
| 33 | appfinder | Partial | 50f07512, 78711eb1, cdb75436 | Entry icon URL, sensitivity and activation semantics implemented; custom completion, inline and popup grab not implemented. |
| 34 | appfinder | Partial | 21582d93, 8fb10e47, c0e72ed2, 4095d7f8, 943c7b70, 2f2bf270, 4c86927e | Packed text/pixbuf, multiline default with explicit single paragraph, cursor row focus; URI cross-surface drag and exact owner text open. |
| 35 | appfinder | Partial | 7493bfe8, e3013537, 181594e9, c299e771, b925f379, e3b8dd86, 91a62093 | Menu selection/focus/full child allocation and button custom box improved; exact preferences/menu owner gate open. |
| 36 | panel | Done | 587b638f | Reserved panel ID; actual descriptor/activation owner. |
| 37 | panel | Partial | 69e3fe50, 4f75e1b9 | Dock and WM children mounted; multiple independent dock/dialog ownership not verified. |
| 38 | panel | Partial | 852f8ff9, bfd5a032, 47aa31e6 | Widgets subset; no full GtkSizeGroup, XfceTitledDialog or model-backed general GtkComboBox. |
| 39 | panel | Partial | a7b5ca9f, 99096528, f291b1a2, 9e385011 | RGBA, chooser, renderer reorder, xfconf locks; cross-guest DnD and monitor connector open. |
| 40 | settings-manager | Partial | 99096528, 651e395e | Capture and accelerator naming; XKB registry and host capabilities not implemented here. |
| 41 | xfdesktop | Done | 587b638f | Reserved ID and registry; owner descriptor. |
| 42 | xfdesktop | Partial | a940deda | Shared text/PRIMARY clipboard; file URI clipboard and cross-Broadway DnD not exposed here. |
| 43 | xfdesktop | Open | -- | Monitor connector distinct from viewport ID not exposed in DisplayInfo. |
| 44 | taskmanager | Partial | c9fbefde, 8931eb7d | Per-launch and persistent handle lifecycle; mixed per-argv singleton/hidden launch semantics not certified. |
| 45 | taskmanager | Partial | 181594e9, 78711eb1, f291b1a2, 8fb10e47, cdb75436, 4c86927e | Entry icons verified exact 4/4, sensitivity/activatable + focus preserved; tree cursor focus corrected. Exact context menus/dialogs open. |
| 46 | taskmanager | Open | -- | GuestProcesses explicitly rejects STOP/CONT and setPriority; needs authoritative kernel integration (np2). |
| 47 | xfdesktop-settings | Done | 9e385011 | Typed av element signature incl doubles. |
| 48 | xfdesktop-settings | Partial | 16f75fc7 | Actual WM id; monitor connector still missing. |
| 49 | thunar | Partial | c9fbefde, 2f2b2f2e, 9b4fc385, 587b638f | Registry, tabs, file operations; persistent multiwindow service, clipboard/DnD, full GIO and streaming transfer open. |
| 50 | notifyd | Done | 69e3fe50, a1989feb | Theme service and scoped component CSS. |
| 51 | mousepad | Partial | ac2fa40e, 1af687d9, e6007f8f, d259414f | Text models and caret; full text btree, IME, gutter, cursor mapping open. |
| 52 | mousepad | Partial | 587b638f, c9fbefde | Reserved ID, per-launch seam; multiwindow GApplication and GSettings open. |
| 53 | vgtk | Partial | b37d2890, 71798c04, 78a293fb, c1a57cf7 | Integer flow centering prevents fractional compositor resampling; historical exact fixture failures and unsupported CSS remain. |
| 54 | notifyd | Done | a1989feb, ce3ae9a3 | Valid theme directory names incl ! and XDG search; CSS fidelity separately open. |
| 55 | settings-manager | Partial | 50f07512, 21582d93, 5ad24659, 943c7b70, 2f2bf270 | Packed text/pixbuf and safe links; internal app-action allowlist not verified. |
| 56 | notifyd | Partial | e6efcae1, 852f8ff9, b16b95e6 | Registry and settings widgets; exact list/header/expander APIs still partial. |
| 57 | settings-manager | Open | -- | Real pointer/monitor configuration capability requires WM/host provider; do not fake. |
| 58 | fastfetch | Partial | 757d2f2a, d5544d5f, 6d29cc9d | Real CLI argv/FD/wait and spawnCapture; guestSystem identity/uname/statvfs parity not supplied. |
| 59 | panel | Partial | 852f8ff9, b37d2890, d642a24a | Calendar/font and scoped settings; exact GLib locale formatting and popup lifecycle open. |
| 60 | settings-manager | Partial | 9e385011, 433ab897, c9828810 | Typed xfconf locks; GAppInfo association mutation/default service open. |
| 61 | panel | Partial | 8c1d957d | Real StatusNotifier watcher adapter; stable Id, pixmaps/overlay and DBusMenu complete behavior open. |
| 62 | panel | Partial | 4f75e1b9, 181594e9, 766178bf | WM transient/keepAbove; full independent child host, sticky/skipTaskbar and hybrid sleep open. |
| 63 | xfwm-parity | Partial | 99096528, 651e395e | Consumer uses actual grab; WM dispatcher/provider belongs to xfwm. |
| 64 | session | Partial | 4bbabb4b, 6dd9d5f2, cf9b2e7c, d5544d5f, 766178bf | Boot modal/ICE/env/PID authority and CLI bridge; actual session descriptor and exact logout owned by session. |
| 65 | xfdesktop | Partial | c9828810, 9b4fc385 | MIME filename globs and file metadata; thumbnail/generation and detailed monitor open. |
| 66 | xfdesktop | Partial | c0e72ed2, 79bef7eb, f1c9008a, da0c63a1 | Integer icon allocation, label focus/radius and text seam; complete xfdesktop style and text stack open. |
| 67 | appfinder | Partial | e3013537, fc143b05, 5ea25e4c, f2c8c33c | Client-coordinate geometry/requisition and WM position; owner recapture; no app-specific compensation. |
| 69 | session | Partial | d5544d5f, a92dfe71, 9b4fc385 | waitForExit/env/readlink; D-Bus PID metadata and Hidden desktop lookup not verified. |
| 70 | appfinder | Partial | c299e771, 21582d93, 4095d7f8, 943c7b70, 4c86927e | Constrained box, markup/single paragraph and cursor focus; exact expanded list gate owner. |
| 71 | xfwm4-settings | Partial | ce3ae9a3, e3013537, bfd5a032, 651e395e | Theme, notebook, dialog and capture; XfceTitledDialog, fonts, action icon and exact selected paint open. |
| 72 | appfinder | Partial | c299e771, e3013537, 64ef92ac, 65211da6, bfd5a032, b925f379, e3b8dd86 | Scoped composited menu, unselected mouse map and full child allocation; preferences/dialog/menu exact owner gate open. |
| 73 | appfinder | Partial | c299e771, 5c1af0cf, 78711eb1, cafebd4f, 3a92d574, cdb75436 | Natural PNG surface metadata and entry icon state; SVG/XPM natural metadata and live exact pixels open. |
| 74 | xfdesktop | Partial | a7b5ca9f, c0e72ed2, 64ef92ac, 65211da6, b925f379, e3b8dd86 | Scoped popup geometry/selection and full child; rounded corner/shadow raster renderer; desktop icon style/WM exact gate open. |
| 75 | xfdesktop | Partial | 181594e9, 5ea25e4c, affef357 | Natural transient client and placement; filename input validation owner/shared Xfce widget open. |
| 76 | vgtk reply | Partial | c299e771, e3013537, 21582d93 | Historical relay, no new request; remaining paint and natural sizing open. |
| 77 | screenshooter | Partial | 4213d98f, f0986494, e6efcae1, 99096528, 766178bf | Registry/border/editable tree/chooser/capture seam; SAVE/PNG clipboard/preview/DnD/host hide and exact capture open. |
| 78 | appfinder | Partial | f291b1a2, 8fb10e47, c0e72ed2, 4095d7f8, 943c7b70, 4c86927e | Explicit single paragraph, cursor row focus; markup alpha and stable reorder; exact icon/text gate owner. |
| 80 | xfdesktop | Partial | 8931eb7d, 2740bdc1, fb43325d | WindowState/workspace capability contract and icon pixel transforms; actual WM provider external. |
| 81 | taskmanager | Partial | cde0cf20, 8931eb7d | Actual per-PID procfs/kill adapter; STOP/CONT/priority unsupported by current GuestProcesses. |
| 82 | taskmanager | Partial | 3c853da5, 4095d7f8, 35fe7a2f, f524f209, 3ec00003, 943c7b70, 9f1b5083, cdb75436, e3b8dd86, e3bb4e58 | All five named shared widget blockers implemented and owner-gated: header 25px, END/single-line, rows 0/0/0/0, header paint 1/1/1/1 same-data; manual Ctrl+C and entry icon state verified. AboutDialog/full frozen still open. |
| 83 | taskmanager | Partial | 3ec00003, 181594e9, e32c0f20, 64ef92ac, 65211da6, 9f1b5083, b925f379, e3b8dd86, e3bb4e58 | Manual GtkAccelLabel, menu focus/full child; real Ctrl+C visible. Automatic GtkAccelGroup/closure binding and exact kill/menu matrix still open. |
| 84 | xfconf-query | Done | 433ab897 | Process-local uncached query channel with close. |
| 85 | xfconf-query | Partial | da0c63a1, 1af687d9, bfd5a032, 479b7b41, 5ea25e4c | Pango seam/paragraph tags/buttonbox/scrollbar/placement; exact full About still open. |
| 86 | mousepad | Partial | ac2fa40e, 1af687d9 | Unicode offsets and CR/LF/CRLF/U+2029 paragraphs; requested visible cursor/word/search/setLineOffset methods missing. |
| 87 | thunar | Partial | 9b4fc385, c9828810, 8fb10e47, c0e72ed2, 4c86927e, 2f2bf270 | Tree cursor focus/packed pixbuf; watchFile events, full GIO attrs/URI backend and rubber-band still incomplete. |
| 88 | mousepad | Open | -- | TextIter tag toggles, tag table setPriority, removeAllTags and damage/iteration need shared port. |
| 89 | taskmanager | Done | 42a1f56f, 5ad24659, 943c7b70, e3bb4e58 | Trailing renderer/suffix visible, primary END and single-line rows exact 4/4 with same-data fixture. |
| 91 | terminal | Partial | 1073e8ad, a940deda, da0c63a1 | Real PTY, shared clipboard, guest Pango seam; complete text and VTE parity owner. |
| 92 | thunar | Partial | 9b4fc385, 5ad24659, 3c853da5, 943c7b70, fef41cf3 | Tree renderer requisition/single paragraph and integer offsets; atomic rename done, readRange/magic and metadata open. |
| 93 | native-port-plan | Done | 8931eb7d, cde0cf20 | Real controller PID registration, proc identity and cleanup. |
| 94 | thunar | Partial | 9b4fc385, c9828810 | FilesystemId and MIME filename lookup; GAppInfo and complete GIO attributes open. |
| 95 | taskmanager | Done | 8931eb7d, cde0cf20 | Controller-scoped PID; signal priority gaps tracked rows 46/81. |
| 96 | terminal | Open | -- | FriBidi provider belongs to text-stack; no terminal spacing edits. |
| 97 | mousepad | Done | e6007f8f, 2362c29f | Non-owning GtkTextMark buffer identity and disposal. |
| 98 | thunar | Open | -- | Real GVfs metadata/thumbnail request and identity/emblem operations incomplete, no fake store. |
| 100 | mousepad | Open | -- | GObject weakRef/isDisposed public contract not present. |
| 103 | thunar | Done | 9b4fc385 | Actual statfs with nullable number byte values; not proposed bigint shape. |
| 104 | thunar | Partial | 50f07512, 3cf97c1c, b925f379, e3b8dd86 | Popup menu shell selection/keyboard and full child allocation; GtkMenuBar class/complete mnemonic navigation remain absent. |
| 105 | thunar | Partial | e776bca5, 35fe7a2f, 32b5d64c, 3a92d574, 91a62093, c1a57cf7 | Natural PNG surfaces, toolbar/box allocation and integer alignment; SVG/XPM and toolbar residual paint open. |
| 106 | thunar | Done | e776bca5 | Statusbar contexts/messages; exact allocation still checked with owner. |
| 107 | thunar | Done | 78711eb1, f524f209, cdb75436 | Entry URL, image node and icon state; live primary/secondary icon crops exact and clear/focus behavior verified. |
| 108 | thunar | Done | f291b1a2, 7493bfe8, 96f5aa25 | SelectionFunc and themed paned handle; owner exact 1px geometry checked. |
| 109 | thunar | Open | -- | FileSystem.getImageInfo absent. |
| 110 | terminal | Done | d750fb48, 1073e8ad | Real PTY read enable/erase char contract and bridge. |
| 112 | native-port-plan | Done | 1073e8ad | Historical PTY provider acceptance superseded by actual RPC. |
| 115 | thunar | Partial | c0e72ed2 | Column-major layout and natural item sizing; owner compact view parity open. |
| 116 | thunar | Partial | c0e72ed2, 88f1eacb, 79bef7eb | Renderer property and integer allocation subset; exact row/column and selection paint open. |
| 117 | thunar | Partial | 8fb10e47, c0e72ed2 | Cursor/scroll/selection/getPathAtPos; full gestures and rubber-band parity open. |
| 118 | terminal | Partial | d750fb48, 1073e8ad | Distinct PTY executable; terminalIdentity and actual fs access absent. |
| 119 | fastfetch | Partial | d5544d5f, 6d29cc9d, 9b4fc385 | Real spawnCapture/readlink; pid-bound GuestSystem uname/credentials/statvfs service absent. |
| 120 | settings-manager | Partial | de93a31c, 99096528, 651e395e | Clicked column and chooser/capture subset; exact label/keyboard/XKB provider open. |
| 121 | notifyd | Partial | 852f8ff9, 47aa31e6, e776bca5 | Placeholder/toolbutton/expander subset; label widget/header callbacks/sizegroup/mnemonic parity open. |
| 122 | notifyd | Partial | 9b4fc385, 329760e2 | Statfs and symbolic paint subset; allocated file size, locale formatting and lookup options.color exact recolor open. |
| 124 | thunar | Done | 24cf88e0, fa0a01fb, 2f2b2f2e | Active stack/page allocation and notebook API. |
| 126 | thunar | Partial | 7493bfe8, 5ad24659, 3c853da5, fef41cf3, 3a92d574, 4c86927e, 2f2bf270, 91a62093, c1a57cf7 | Empty-area focus and packed sidebar integer composition landed; accepted Thunar main empty region 0/0/0/0. Sidebar residual corner/one GDK 2x pixel, toolbar and full owner parity open. |
| 127 | notifyd | Partial | 24cf88e0, fc143b05, fa0a01fb, 296a8537 | Homogeneous stack, grid, first-map min and switcher; live exact gate owner. |
| 128 | notifyd | Partial | 47aa31e6, 209ad61d, 1a338f4c, 65582801, 5ea25e4c | Switch/combo/stack sizing and position/icon; full combo model/popup/paint owner gate open. |
| 129 | notifyd | Partial | 24cf88e0, fa0a01fb, e776bca5, 47aa31e6 | Viewport/placeholder, toolbar; all-tab exact RGBA still open. |
| 130 | taskmanager | Done | 8fb10e47, 28d1ae34 | Cursor, scroll and authoritative picker adapter. |
| 131 | screenshooter | Partial | e32c0f20, 48bf5ab2, 99096528 | GTK dialog and indicator subset; XfceTitledDialog header/subtitle, SAVE chooser, chmod/remote and exact screenshots open. |
| 132 | xfdesktop | Partial | 2740bdc1 | WorkspaceGroups optional capability; provider external, not fabricated. |
| 133 | native-port-plan | Done | 28d1ae34 | Process-owned picker RPC, cancellation. |
| 135 | native-port-plan | Done | 6d29cc9d, 9b4fc385 | Scoped raw spawnCapture and filesystem ABI adapter. |
| 138 | thunar | Done | 9b4fc385 | Exclusive create/copy adapter integrated. |
| 139 | thunar | Partial | 9b4fc385, a940deda | Exclusive mutations; shared file clipboard not present (text only). |
| 140 | thunar | Partial | 9b4fc385 | Exclusive copy contract; cross-mount provider/actual operation not verified on this branch. |
| 142 | thunar | Open | -- | EntryCompletion setMatchFunc, popup-single-match, markup/icon and keyboard grab missing; URI drag open. |
| 143 | mousepad | Partial | a940deda, c9fbefde, 4f75e1b9 | Title, per-launch and transient; close veto, pre-exit signals, per-controller multiwindow and GtkMenuBar missing. |
| 144 | gtk-client | Done | f0986494 | Container border and cross-axis packing. |
| 145 | gtk-client | Partial | 15222312, d5544d5f, 8cbf031a, d642a24a | CLI view/PID/FD and process-scoped settings; second window explicitly unsupported. |
| 146 | mousepad | Partial | 3cf97c1c, d259414f, 2bac3d2f, 65582801 | Menubar paint, caret, scrolling/identity; complete TextView and real owner capture open. |
| 148 | vgtk reply | Done | 65582801, c4f729b9 | Window identity seam; taskmanager 8/8 frozen/pinned icon/title regions. |
| 150 | native-port-plan | Open | 15222312 | One-view CLI only; multiwindow same PID required before second toplevel. |
| 151 | vgtk reply | Done | 8cbf031a, d642a24a, 4be6fd71 | Process settings/font/position seams, owner forwards real CLI env/program. |
| 152 | notifyd | Partial | 47aa31e6, 209ad61d, 1a338f4c, 24cf88e0 | Placeholder/viewport/switch/combo sizing; exact app tab matrix open. |
| 154 | session | Partial | 766178bf, 39061d90, ce9c85dc | Real provider-dependent root/grab/PNG and boot process; owner lifecycle and exact dialog gate open. |
| 156 | terminal | Partial | a940deda, 65582801, b1082023, 2bac3d2f, d642a24a | Title/clipboard/identity/scrollbar/scoped fonts; complete menubar and owner terminal matrix pending; spacing HOLD. |
| 158 | vgtk reply | Done | fb43325d, 5ea25e4c, 47aa31e6, f1c9008a, 35fe7a2f, 39061d90, 766178bf, a940deda, b1082023 | Historical shared APIs and isolated verification; actual owners retain full-app gates. |
| 160 | terminal | Partial | f2c8c33c, 1d9c3cee, b1082023 | Explicit first map sizing and WM geometry hints; live terminal grid and WM constraints owner, spacing HOLD. |

### Task Manager TreeView single-paragraph markup (2026-11-26)

Primary markup renderer now honors an explicit `single-line-mode` and packed text renderer supports `singleParagraphMode`; measurement, cache key and actual paint use the same Pango single-paragraph option, and primary paint forwards widthChars. Default multiline markup is unchanged. Header height 25px (original 22:05Z report 43px) and single-line/END ellipsis for plain rows were already implemented by earlier shared commits; do not regress them. Focused tree units 4/4, shared smoke 370/370 each, strict TS passed. Real owner b9507623 in private scratch (owner source unchanged; scratch-only restore of FileClipboardService type export) protected session bcbb979bbbe89116. Rebuilt native-port worker after stale-worker launch failure. All four trusted-titlebar-settled captures accepted, including F2; unmasked client/frame 400x600 logical RGBA differences against owner's retained same-protocol frozen ref-aefc3ef (`.parity/stack-0558/frozen-ref`): C1/C2/F1/F2 53018/194479/53076/194682; header crop y146..170 2437/8207/2437/8207. Header height 25 in all, but table width 427 vs viewport 400; remaining shared requisition/column allocations and live data, other provider composition differences not attributed by this gate. No full-window parity claim. Evidence `.parity/taskmanager-tree/results/comparison.json`, raw PNGs, allocation and focus traces. Original stale-worker failure retained separately.

### 2026-11-26: GtkAccelLabel manual accelerator labels (taskmanager)
- Ported the manual keyval/modifier display path from gtkaccellabel.c, with a separately measured accelerator column, GTK's 3px accelerator padding, Pango text, and menu-aligned baselines. GtkMenuItem's default label is GtkAccelLabel; explicit children and legacy accelerator strings remain supported. This is display, not automatic GtkAccelGroup/closure activation or complete localized GDK key naming.
- Strict DOM TypeScript passed; focused accelerator tests 2/2, shared smoke Chromium/Firefox 374/374 each (stale compiled smoke retried after ESM rebuild).
- Private taskmanager b9507623 integration (scratch-only manual Ctrl+C on Copy command line), protected native b544946a9f3f6b84, frozen ref-aefc3ef: trusted right-click, actual popup focused, two consecutive identical popup crops within each capture, visible Ctrl+C 46x17 in all four. C1/C2/F1/F2 exact raw RGBA differences 11744/44194/11743/44196, reference 250x145 logical vs candidate 220x133 logical. Full popup parity remains open; no application-specific geometry offsets applied. Evidence .parity/taskmanager-menu/results/comparison.json and raw PNG/JSON, including real focus traces. No process action activated.

### GtkEntry icon state and focus (port-vgtk-4)
GTK gtkentry.c icon sensitivity/activatable setters and icon gadget event handling: synchronize direct property writes and initial values, suppress icon activation when hidden or insensitive, set cursor only for active icons, prevent DOM button default focus transfer on icon press. Focused entry border unit 1/1, strict TS, shared smoke 381/381 each. Owner b9507623 in private protected scratch native c1822cc17c363306; trusted-titlebar-settled frozen main C1/C2/F1/F2 53018/194445/53076/194682 differing pixels; primary and secondary 16x16 icon crops exact in all four cells. Trusted type and clear click restores empty text, hidden/disabled clear icon and focused input in all four. Initial failing focus traces retained; corrected run `.parity/taskmanager-entry/results/comparison.json` and `*-entry-interaction.json`. Full main parity remains open (live process data and allocation/paint residuals).

### 2026-11-27: Task Manager widget audit, true merge e6b661be + e3b8dd86
- Actual merge tree 7d9680e607990717c93924911e6903cb6e0741e7 (only root documentation conflict resolved privately), protected base 222f8c6e5d3ef0f7, retained owner's Cairo/kernel artifacts (hashes in .parity/taskmanager-0149/runtime-hashes.txt), TS/protected build/leak gate passed. No app source modifications. The five requested widget areas were already implemented by shared commits: header requisition, END ellipsis and single paragraph (943c7b70 and earlier); manual GtkAccelLabel (9f1b5083, full allocation e3b8dd86); entry sensitivity/activatable state and focus (cdb75436). No redundant widget changes justified.
- Frozen C1/C2/F1 accepted, F2 original 15s settle failed (active/focused, animations zero; diagnostic screenshot only). Client/frame 20303/63656/20368/64342; header 2437/8207/2437/8207; rows 17684/54871/17684/54871; toolbar and empty 0 each. Actual header 25px (not historical 43px); columns 84/39/73/93/44/94 =427px match native runtime-suffix requisition. Frozen has different data and unlabelled width, not an allocation correction target.
- Separate symmetric same-data first-refresh diagnostic, fixture SHA 4f997c9313bf3c53d7dd01c2af15166f5e64997874f5ae1d38d1a4c03c0c603e, shipping labelled WASM 8fc540a: all four reference and candidate main captures settled identical consecutive full frames in two attempts; no rows masked. Client/frame 36/42/21/34, rows 0/0/0/0, header 1/1/1/1, toolbar and empty all 0. Header exact coordinates/RGBA match prior owner observation: x39 y161 fefefeff->ffffffff at 1x, x78 y323 fcfcfcff->ffffffff at 2x (client relative). Route one-pixel header paint to vgtk-render; remaining bottom legend/corners previously routed. Same-data diagnostic does not accept default-rate F2 or frozen parity.
- Trusted entry type/clear and context menu open/Escape: C1/C2/F1 frozen + F2 separate pinned interaction all pass, visible Ctrl+C 46x17 inside GtkAccelLabel, document/menu focus, no process action; typed clear sensitive/activatable, pointer, cleared hidden/disabled/default cursor and input focus preserved. Initial pinned post-capture interaction probe incorrectly expected CSS mask/background despite verified Cairo canvas; retained main captures and failure logs, corrected test-only predicate to require canvas dimensions and source, F2 retry passed. No gate tolerance or production settings change. Evidence .parity/taskmanager-0149/{frozen,fixture}/comparison-vgtk.json and fixture-interaction-F2/*.json, raw PNGs, logs and immutable manifest.

### 2026-11-27: verify five Task Manager widget blockers against later owner merge
- The 22:05Z request's five named widget areas are already implemented in separate commits: header requisition 3c853da5 (building on 5ad24659, 5e7178d8, 7ea55abc), END ellipsis/single-line Pango 943c7b70, manual Ctrl+C GtkAccelLabel 9f1b5083 (menu focus and complete child allocation b925f379/e3b8dd86), and GtkEntry sensitivity/activatable/focus cdb75436. All are ancestors of the actual owner branch 2aedb667 and this branch. Do not rewrite working widgets solely to manufacture new commits.
- Owner true merge ca253d74 and independent same-data capture ac2e52bb, retained proof src/xfce/taskmanager/parity-widgets/fixture-18c290c1-proof.json at owner 2aedb667: all four real owner window captures and corrected interaction captures pass trusted focus/settle. Header 25px; C1/C2/F1/F2 rows 0/0/0/0, header 1/1/1/1, toolbar/search/empty/status/CPU/memory all 0, client/frame 36/42/21/34, legend 35/41/20/33. Clear icons type/activate/hide and preserve input focus in all four. Earlier independent shared audit e3bb4e58 includes Ctrl+C visible 46x17 with trusted menu open/Escape. No new owner source changes or fresh Task Manager window capture needed for already-proven fixes; current shared strict TS, 28/28 focused units and smoke 417/417 each pass. The owner subsequently fixed application-side initial clear icon invalidation (2aedb667); pinned F2 retains client/frame34, rows0, header1, legend33. Default-rate F2 remains distinct; owner proof records caret5, memory graph18, CPU graph18 in the consecutive-frame trace, not full frozen parity.
- Retained owner proof copies .parity/broadway-review-0256/{taskmanager-owner-proof.json,taskmanager-clear-proof.json}; wider ledger entry 82 remains Partial for the outstanding dialog, paint and other requests. Header single-pixel paint and legend/WM corner residuals remain outside these five widget implementation tasks.

### 2026-11-27: Thunar focused empty area, current-head four-cell gate
- Existing focus correction 4c86927e restricts TreeView focus painting to the GTK cursor row or empty bin, rather than a generic browser outline. Current shared production delta vs owner true merge a962e79c (18c290c1) is only c1a57cf7 integerAlignment.ts; menu.ts restored byte-identical to 18c290c1. Fresh private stage 173da491fc19f0a7, no owner production changes. All four trusted focus/settle checks passed against retained ref-aefc3ef, client 640x480 logical, nine 28px rows and 27 Pango-painted cells, no fallback.
- Empty area [171,346,640,455) logical (includes original x173/x637 dashed edges and y450 focus ring) differs 0/0/0/0 physical RGBA pixels C1/C2/F1/F2. Full client 1849/7447/2221/8064; frame 2156/8681/2536/9327; whole-window parity not claimed. No further focus change warranted. Exact previous owner matrix independently recounted and reproduced. Evidence .parity/broadway-review-0256/{thunar-main-current.json,thunar-main-attribution.json,thunar-main-manifest.json}, raw PNG and focus/settle metadata in thunar/.parity/main-current-*/results. Strict TS, focused units 28/28, shared smoke417 each.

### 2026-11-27: Thunar packed sidebar residual ownership
- Existing packed renderer fix 2f2bf270 uses integer GDK alpha at native PNG size. Same fresh settled four-cell gate above: entire sidebar [0,67,171,480) differs 17/32/15/31; bottom-left corner alone 17/31/15/30 (route rounded window-corner raster to xfwm-parity/vgtk-render). Packed cell region [0,68,170,346) differs 0/1/0/1. No other sidebar pixels differ. Both 2x cells have the identical single pixel at physical (68,204), logical (34,102), frozen 6e4272ff and candidate 6e4373ff.
- Independent native GTK3 3.24.49/GdkPixbuf 2.42.12/Cairo 1.18.4 C oracle: extract exact guest Tango /usr/share/icons/Tango/48x48/actions/go-home.png from retained rootfs, SHA256 a470b2ad6e6927a617d3aca1bacdcb820e7b056b0d3bf51ee12b7d514b40ceb9; gdk_cairo_set_source_pixbuf/cairo_paint over actual selected background (53,132,228). Compare the 48x48 output to captured icon at physical (32,192), no scaling. Both current DPR2 candidates match native GDK 2304/2304; both frozen images differ by exactly that one pixel. The same was true in prior owner captures. Route remaining frozen single-pixel discrepancy to vgtk-render/reference investigation (native/browser/wasm library or source discrepancy; exact cause not established), not shared cell allocation; no pixel-specific offset, tolerance or alternate rounding introduced. Full frozen packed-sidebar parity remains 0/1/0/1, not asserted exact. Evidence .parity/broadway-review-0256/{sidebar-current-gdk-proof.json,sidebar-gdk.c,sidebar-gdk-composite.png,guest-go-home.png,thunar-main-current.json}.
### Finished TypeScript text stack opt-in application gate (2026-11-27)

- 4544707f protected build, default-off desktop C1/C2/F1/F2 exact. Actual registered Logout with vgtk-text=js versus default WASM Pango has byte-identical native window PNGs in all four cells, selector forwarded, equal geometry. Both against frozen aefc3ef: 14645/56794/8830/34310 differing pixels. Log Out and Cancel still fall back on their zero-blur CSS text shadows; Restart and Shut Down use transparent Cairo. No full application parity or default activation claim. Evidence .parity/vgtk-render/57e-site/finished-{js,wasm}/.

### Zero-blur GTK text shadows (2026-11-27)

- gtkcssshadowvalue.c no-blur path uses the same Pango glyph layout at the shadow offset before foreground. Noninteractive plain text now draws these layers in reverse CSS order in one premultiplied destination; blurred/markup shadows retain fallback. Ink clip includes shadow overhang; allocation is unchanged. CSS shadow is suppressed only while rasterized, restored on fallback. Strict TS and three focused units passed.
- Registered Logout on 4544707f composition: previously fallback Cancel and Log Out now use Cairo in all four cells. Frozen whole-dialog differences 14645/56794/8830/34310 -> 14460/56121/8679/33546; Cancel crop 587/2290/372/1151 -> 553/2115/343/919; Log Out crop 583/2251/358/1051 -> 436/1767/246/555. Geometry exact. Gradient-backed transparent glyph compositing and the Cancel origin remain residuals, not a full parity claim. Evidence .parity/vgtk-render/57e-site/cancel-shadow/.

### 2026-11-27: panel pager and separator Cairo paint

- Constant opaque linear-image text backdrops use a solid Cairo destination
  only in a proven interior rectangle or a uniform crop of the actual
  button raster. Nonuniform images and unsupported clips keep transparent
  paint. GTK render_line uses the Cairo square cap, 1px width and half-pixel
  offsets on the same surface as the known backdrop.
- Focused units 4/4; strict TS and protected build, eight immutable addresses.
  Private panel composition uses c1a57cf7 alignment, native-button-paint=1,
  and a separator caller adapter (panel owner to wire). Against frozen
  panel-57e reference C1/C2/F1/F2: pager 202/510/338/728 -> 0/0/0/0,
  dock 8/8/8/8 -> 0/0/0/0, Applications/actions/icon all 0/0/0/0.
  Button-only control removed all outer pager pixels, leaving text
  165/416/290/631. Evidence .parity/vgtk-render/panel-regate/{button-probe,renderer-1}/regions.json.
- No panel or alignment source committed on this branch. Panel owner must
  adopt gtkRenderLine/paintGtkCairoDrawing and enable the existing supported
  Cairo button paint path for the panel parity composition.

### 2026-11-27: Thunar toolbar and ordinary TreeView residual follow-up
- Native GTK 3.24.49 / Thunar 4.21.7 under Broadway (composited, scale 1) trace: toolbar (0,25,640,42), five 37x35 toolitems with 36x34 CSS gadget button clips, icon allocations 24x24. Location item (152,29,448,35), actual ThunarLocationBar GtkBin (157,29,438,35), path entry fills it, input layout origin (188,38), baseline 13312 Pango units. Port had GtkBox (157,29,437,34), spuriously adding right/bottom gadget margins. gtkbin.c allocates a non-gadget child inside its border; retain existing GtkBox margins. Plain GtkBin now fills its child and ignores gadget margins; owner must use GtkBin for the location bar (private owner overlay, not a change to the production Thunar branch). GtkEntry icon vertical allocation uses GTK's integer division, not half-pixel browser flex center.
- Native details cell areas (Name 173,94,199,26; Size 376,94,59,26; Type 439,94,63,26; Date 506,94,132,26) match the candidate row pitch 28 and padded positions. gtkcellrenderertext.c clips to allocated cell, not Pango logical width. Enable renderer ink-overhang on ordinary non-ellipsized text and clip to actual renderer share; ordinary pixbuf cells use the existing native-size GDK compositor, like packed cells. No changes to shared renderer implementation.
- C1/C2/F1/F2, raw frozen RGBA: toolbar 1773/7337/1748/7475 -> 808/3521/783/3463; rows 47/57/448/542 -> 2/3/2/3. Location entry frame and gadget gutter 965/3816/965/3816 -> 0/0/0/0; leading four buttons/icons and Search button background remain exact. Type 27/27/27/27 and Date 18/27/18/27 -> zero; ordinary row pixbufs 0/0/401/485 -> zero. Residual: native-input text 557/1730/532/1672, location icon 0/938/0/938, Search icon 251/853/251/853, ellipsized Name ink 2/3/2/3 (vgtk-render-2, with owner icon source selection to verify). No change to input editing, icon source or ellipsized text layout. GTK allocation of icon and text is proved; native input paint and ellipsized ink surface remain renderer work.
- Private 18c290c1 owner merge a962e79c + c1a57cf7 + current widget files and owner GtkBin substitution, immutable private stage 3242559589c7e1e9, all four focused and settled, actual client 839/3577/810/3513, frame 1146/4811/1125/4776. Strict TS passed; 23 focused tests; Chromium/Firefox shared smoke 423 each. Intermediate run before icon integer alignment had 241/939/240/934 location icon pixels; final 1x exact, 2x unchanged baseline. All evidence .parity/residuals-0355/{thunar-native,thunar-partition.json,thunar-after-partition.json,thunar-final-manifest.json,thunar-smoke-final.log}; private raw captures .parity/broadway-review-0256/thunar/.parity/residuals-final-*/results. Native stock Broadway scale 1, DPR2 oracle is frozen browser reference.

### 2026-11-27: Mousepad client edge ownership
- Retained text-stack b709b899 exact RGBA C1/C2/F1/F2 client/frame 51/52/25/52, left-bottom 15/27/13/27, right-bottom 36/25/12/25, outside the two bottom 12x12 logical corner regions 0/0/0/0; JS/WASM 0/0/0/0. Fresh focused and settled original captures on the exact retained cd51b2a8 protected stage 6c273dc74655011a reproduce all four counts, no pixel masks.
- Actual GTK 3.24.49, installed Mousepad 0.6.3 (not the pinned 0.7.0 port) on GdkBroadwayDisplay scale 1: content 640x480; menu 0,0,640,25; notebook and document 0,27,640,451; view and visible text rect 1,28,638,449 and 0,0,638,449; rectangular clips equal widget allocations, allocated baseline -1. Candidate has these exact allocations, and menu RGBA exact. Native trace is geometry evidence only, not a substitute for pinned frozen RGBA.
- Producer: outer .vo-window 9px radius and .vo-window-content bottom 9px CSS rounded clip, compositing distinct DOM surfaces over parent vs single native canvas; .vo-resize-bottom-right::after 11x11 CSS gradient/opacity grip overlaps right corner. Diagnostic temporarily zeroed both radii on both sides; C1/C2/F1/F2 remaining corner pixels 26/0/0/0, C1 all 26 in x629..639 y469..479 grip area. Whole diagnostic raw diffs 26/0/17/68 (Firefox caret changed at x3,y28..44 and x6..7,y56..89 respectively). Restore exact C2/F2, F1 reference has 17 caret pixels, C1 restore assertion failed on both (no restore count retained). Diagnostic is not a parity pass or a production change; original before-alteration settled captures reproduce 51/52/25/52. Route corner grouping and grip compositing to vgtk-render-2 / xfwm-parity, not widget geometry. No widget source changes justified.
- Focused 21/21 units (theme/alignment/sizeRequest/windowRequisition/windowState/textViewCaret), shared smoke 423/423 C/F. Evidence .parity/residuals-0355/{mousepad-corners.json,native-mousepad/trace.tsv,mousepad-regate/corner-diagnostic.json,mousepad-regate/{C1,C2,F1,F2}.json,mousepad-smoke.log}. Initial native capture timed out before mapping, retry completed; all original browser captures stable. Native stock Broadway scale 1 only.

### 2026-11-27: Notifyd GtkGrid empty tracks and icon-readiness attribution
- Native GTK 3.24.49 Broadway, scale 1, pinned xfce4-notifyd 9031cd94 Glade instantiated with native libxfce4ui (builder fixture, not full daemon): client 730x600, grid (20,78,690,466), clip (20,78,696,466), homogeneous 339px columns, gaps 12x6. GTK excludes invisible row 5 (Mute Sounds). Animations heading y257, fade row y280, slide row y312, text origins y257/284/316, baseline 13312 Pango units. Earlier native fixture incorrectly hid two revealers rather than collapsing them; rejected trace retained. Original candidate left a zero-size CSS row with a 6px extra gap (y263/286/318). Shared GtkGrid now compacts visible occupied axis intervals before CSS placement; keeps public attachment coordinates and spanning lines, recalculates on visibility/attach/remove/resize. No owner-specific offsets or application changes. All four new browser traces have native logical grid/row allocations and label paint origins, including the corrected rows. Overflow remains visible for gadget ink; no added clip or masks. General negative attachments/baseline rows remain outside this implementation.
- Help and Close native GtkImage allocations (20,572,16,17)/(658,572,16,17), clips (20,571,16,20)/(658,571,16,20), allocated baseline 13; native GTK_ICON_SIZE_BUTTON, pixel-size -1, image size 16x16. Native labels x38/676, y572, height17, baseline13312. Candidate image elements are 16x16 at the same native paint origins, not full baseline-aligned 17px allocations; the measured icon paint needs no size correction. Existing symbolic Close surface uses same origin/size. Original F1 b709b899 JS image crops contain broken-image placeholders; independently counted 368 total JS/WASM diffs, expanded Help/Close crops 252/116, no other pixels. Unchanged-stage fresh F1 decoded both icons, eliminating the placeholder; remained 56 pixels vs old WASM in Close. Capture readiness now requires mapped complete images and natural size; F1/F2 also require no pending force-size. Same corrected-stage F1 JS and WASM both ready and focused/settled, client/frame exact 0/0, both icons exact between JS and WASM. No GtkImage source change justified by this incident. Frozen icon raster remains nonexact; this is not a frozen parity pass or general GtkImage baseline implementation.
- Frozen RGBA C1/C2/F1/F2 client 41359/150828/18658/69545 -> 38671/140720/15332/57161, new frame 40131/146560/15332/57161. Grid 25091/89212/13067/47204 -> 22406/79114/9854/34904; Animations heading 761/2521/761/2521 -> 0/0/0/0. Remaining grid label regions 4465/10437/4478/10437, combo regions 11262/42875/1858/4501, switch regions 2147/7590/1300/4012, other grid 4532/18212/2218/15954. These are raw disjoint region counts (not a mask); matched native child geometry distinguishes the residual paint from empty-track allocation. Route label/combobox/switch paint to vgtk-render-2, investigate remaining grid ink/background separately. Help expanded crop 267/1010/249/835, Close 218/791/67/162 -> renderer/icon-source verification; header/stack 10327/38943/3882/15848, action other 3917/14770/1030/3696, remaining gutters 1536/6092/250/1716 -> owner/renderer investigation, not claimed geometry-proven. Entire client/frame remain nonexact.
- Protected private source cd51b2a8 plus only grid.ts (no application edits), retained exact native asset 6c273dc74655011a with native manifest SHA256 b933d9ccfee67ce53372649f31df052a1fb920bc96982f47ea275ae7f9c0dcd1, candidate immutable manifest SHA256 1feff8f13fabab0220695ab3f40cabd89399451f3a2800b35905d3dd1736b3c4. First prebuild removed copied native runtime because raw build was absent, rejected; restored exact assets and skipped prebuild only, protected/leak/immutable checks pass. Strict TS; focused 8 pass, 1 skip (host hicolor fixture not configured), new grid tests 3/3; shared 428/428 Chromium and Firefox. All four captures active/focused/stable, decoded icons, no errors. Evidence .parity/residuals-0355/{native-notifyd/trace.tsv,notifyd-builder.c,notifyd-before,notifyd-after,notifyd-final-partition.json,notifyd-units.log,notifyd-smoke.log,notifyd-build.log}; native fixture only at stock Broadway 1x, DPR2 frozen reference.
### 2026-11-27: Thunar complete-client raster inputs and corner attribution

- On private 905fdf98 + renderer composition, corrected raw capture excludes
  only the WM resize-grip pseudo-element (desktop.css:534-544), restoring it
  before presentation. Raw backing BL and BR both 0/0/0/0; previous apparent
  BR 32/117/32/117 was grip overlay contamination, not client raster.
  Baseline BL 17/31/15/30 and BR 12/21/10/16; diagnostic single backing
  under unchanged WM clip both 0/0/0/0, full frame 2127/8629/2511/9281
  (29/52/25/46 differing pixels removed). Renderer grouping, not allocation.
- Registry accepts renderer-owned premultiplied BGRA from pixbuf, entry
  border, button and scrollbar painters; callback keeps pixops standalone.
  Focused units 6/6, strict TS, protected build eight immutable addresses.
  Evidence .parity/vgtk-render/thunar-group/{integrated-chromium,integrated-firefox}/results/summary.json.
- Production complete-client presentation remains blocked: opt-in actual
  window reports canvas=false, ready=false all four cells. Real semantic
  tree has native input text, table and sticky header, CSS shadows, borders
  and gradient sources not covered by the fail-closed producer. Need
  widget-tree draw/snapshot contracts and renderer paint/clip ordering;
  no screenshot-derived backing is used in production.

### 2026-11-27: TreeView header label ink clip

- The taskmanager fixture's single header pixel at 39,161 (78,323
  at 2x) is the trailing Task glyph's ink, not a separator. Enable
  the existing GtkLabel ink-union paint path for the header label;
  no requisition or alignment changes.
- Private ca253d74 + renderer composition, protected build (eight
  immutable checks), label ink unit 1/1. Same-data retained reference
  C1/C2/F1/F2 header 1/1/1/1 -> 0/0/0/0, rows 0/0/0/0,
  full client 35/41/20/33. Evidence
  .parity/vgtk-render/taskmanager-header/regions.json and run.log.

### 2026-11-27: Rounded empty label background ownership

- Suppress the CSS background color only while the equivalent opaque
  Cairo raster is installed. Read unsuppressed theme style for eligibility,
  restore CSS on fallback or nonempty label, publish renderer-owned pixels.
- Native three-color/two-scale oracle and registry units 3/3; strict TS,
  protected build eight immutable checks. Same-data taskmanager fixture
  legend C1/C2/F1/F2 35/41/20/33 -> 29/41/20/33: six exterior dot
  pixels removed, dots exact all four cells. Header and rows remain
  0/0/0/0. Remaining bottom client corners require complete-client
  grouping (see preceding Thunar attribution), not dot paint changes.
  Evidence .parity/vgtk-render/taskmanager-legend/regions.json.
