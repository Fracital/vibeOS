# vibeOS outstanding work

Status reviewed November 22, 2026. This is a work queue, not a claim that
the existing HTML/CSS implementation is native Xfce. Only checked tasks
with passing code and tests may be moved to the completed list.

## P0: actual XFCE runtime, requested 1:1 source parity

- [ ] Build actual upstream `xfce4-panel` and `xfce4-session` sources to
  WebAssembly with Emscripten and their correct GTK3, GLib, GIO, Cairo,
  Pango, GDK, Xfconf, Garcon and windowing dependencies. The current
  `wasm/xfce/xfce-proof.wasm` adapts two small algorithms and is **not**
  either upstream executable. The independent `xfce-demo` target
  prefix now contains wasm32 libpng/gdk-pixbuf as well as GLib/GIO,
  Cairo/Pixman and libffi. The earlier GObject WebAssembly callback
  signature crash has a source-fingerprint-checked, reproducible
  patch in `wasm/xfce/` that now passes actual PNG/GIF decoding.
  It has not been applied to the sibling's main dependency prefix.
  The `xfce4-session` Meson probe next requires GTK3, while
  `xfce4-panel` still requires Garcon. GTK3 dependencies now have
  source-verified Emscripten builds of FriBidi 1.0.16, HarfBuzz 10.4.0,
  Expat 2.7.3, FreeType 2.13.3, Fontconfig 2.17.1, Pango 1.56.4,
  Cairo with font support, ATK 2.38.0 and libepoxy 1.5.10.
  A real Pango/Cairo text-layout WASM smoke now also passes without
  function-pointer-cast emulation using narrowly source-checked
  GObject/GIO/Pango ABI adaptations in an isolated copy.
  GTK3 3.24.53 now cross-configures with its real Broadway backend
  and rebuilds upstream GDK and GTK static wasm32 archives through
  the persistent `build-gtk3-broadway.sh` pipeline. A fully linked
  GTK WebAssembly smoke instantiates a real `GtkAdjustment`, sets
  its value, and confirms its GObject change signal fires exactly
  once. That GTK smoke currently uses explicit compatibility-mode
  callback emulation and does not initialize a display.
  GTK's actual Broadway daemon also compiles and executes as WASM,
  but its HTTP listener is not reachable because browser-compatible
  POSIX socket/event-loop integration is missing. The optional full
  GTK helper executables are not yet verified. Work is under
  `wasm/xfce/`, `XFCE_WASM_BUILD.md`, and `XFCE_GTK3_BROADWAY.md`.
- [x] Native GTK3 Broadway display and browser communication backend.
  Upstream GTK client and upstream broadwayd now run in one wasm32
  module with an in-process transport; upstream broadway.js renders a
  real GTK window and delivers keyboard, pointer, maximize, resize and
  close in Chromium (11-check smoke). Remaining: `gtk_main ()` loop
  suspension, strict callback ABI, optimized link. See
  `XFCE_BROADWAY_BROWSER.md`.
- [ ] Port XFCE's hard backend requirements. Upstream
  `xfce4-panel` and `xfce4-session` both contain a Meson check that
  rejects configurations without either X11 or Wayland. GTK Broadway
  alone does not satisfy either project without a deliberate browser
  backend adaptation and real session/window lifecycle implementation.
  The dependency chain has the same guard in actual upstream
  `libxfce4ui` 4.21.0 and `libxfce4windowing` 4.20.7 source.
  The latter was inspected at pinned Git revision
  `e288652b65a103c64161307281116b838c5df643`.
  Building empty substitutes for those libraries would not give the
  panel its expected workspace, window or input semantics, so no
  such shortcuts have been introduced.
- [ ] Connect upstream Xfconf to a functioning session D-Bus bridge.
  Actual Xfconf 4.21.2 `libxfconf-0.a`, `xfconf-query` and `xfconfd`
  compile to wasm32; the command-line help/version runtime passes.
  `xfconfd` now reaches actual D-Bus initialization but fails because
  no session bus/machine-id is provided. See `XFCE_XFCONF_WASM.md`.
- [ ] Finish the independent `xfce-demo` project, load its own JS and Wasm
  assets on startup and demonstrate a real interactive panel and session.
  A working proof binary in this repository does not fulfill that request.
- [ ] Choose and implement the native window-system bridge. GTK/GDK
  drawing and events, Xfconf IPC, session supervision, plugin loading,
  native menus and separate process lifetimes remain unsupplied.
- [ ] Prove a real XFCE desktop inside a Linux guest, not just a session
  state transition. See `NATIVE_XFCE.md` for the v86_64 Debian XFCE
  profile, large streamed image and missing boot verification.

## P1: desktop, panel, context-menu fidelity

- [ ] Real multi-panel Xfce layout with independent positions, plugin
  instances, multi-row arrangements and monitor placement. The browser
  implementation currently supports one top/bottom panel. Its length,
  row size and Never/Always/Intelligently auto-hide now affect the
  actual panel and maximized workarea, with Chromium regression tests;
  upstream's complete overlap and animation semantics are unfinished.
- [ ] Port or faithfully bridge the complete Xfce panel plugin ABI and
  builtin plugins: systray, workspace pager, power,
  launcher customization, generic plugin properties, and plugin restart.
  Current functional browser plugins cover Applications Menu, Docklike,
  Clock, Show Desktop, Separator and Directory Menu. See
  `XFCE_PANEL_SOURCE.md`.
- [ ] Complete xfdesktop icon management and context menus: native
  GTK/GIO cross-application drag/drop transfers, volumes, templates,
  wallpaper interaction and behavior under overlapping app windows.
  Browser File Manager to desktop and cross-File Manager drop handlers
  are functional. Real Chromium pointer gestures verify both File
  Manager to folder and desktop-icon to File Manager transfers,
  including multi-selection and collision checks. External host drag
  manager and native GTK/GIO DnD remain unverified.
- [ ] Finish Thunar-style File Manager parity: native asynchronous GIO job
  progress/cancel behavior, remote mount/GVfs support, file association/open-with rules,
  mount/device handling, and real GIO integration. Guest OPFS Trash,
  multi-selection, bulk actions, restore and permanent deletion are
  now functional but are not native GIO.
  See `THUNAR_SOURCE.md`.
- [ ] Audit every app's content and titlebar/tab context menus against
  upstream. Browser, Terminal, File Manager, Text Editor, desktop icons,
  Docklike, panel and titlebars now have functional source-referenced
  menus. Mousepad-inspired text editing and XFCE Terminal context
  behaviors have dedicated real Chromium regression coverage, but full
  parity of every upstream menu action is still unverified.
- [ ] Complete Xfconf and Settings Manager schema and behavior, including
  custom Garcon menu files and plugin-specific options. Current settings
  are typed, persisted browser substitutes, not Xfconf/GTK processes.

## P1: guest Linux and development toolchain

- [ ] Implement or provide a real Linux guest kernel ABI. Dusk currently
  runs isolated JavaScript workers with OPFS and a POSIX-like shell, not
  native Linux syscalls or executable ELF binaries.
- [ ] Permissions/mode and ownership enforcement, symlinks, `/dev/zero`,
  a useful `/sys` and `/proc/self/status`, process signals, foreground
  jobs and job control. Latest audited Linux shell coverage: 48 of 57
  probes, nine incomplete. See `LINUX_COMPAT_AUDIT.md`.
- [ ] Complete Node 20 API compatibility beyond the passing basic
  CommonJS/ESM, filesystem and child-process probes. The patched Dusk
  `path.join` vectors and REPL errors pass, but Node ABI and OS semantics
  are not fully conformant.
- [ ] Fix the intermittent underlying Dusk/TFS metadata consistency
  problem upstream and stress-test multi-tab guest OPFS operations under
  contention. The staged, checksum-pinned ENOENT reader retry and
  TFS store Web Locks writer guard mitigate observed failures but do not
  implement native GIO or guarantee complete TFS durability.
- [ ] Test SSH authentication and credential handling with user-supplied
  test accounts, Git remotes requiring credentials and external network
  failure cases, not only anonymous Git and an SSH host-key handshake.

## P1: browser, WASM apps and emulator

- [ ] Audit STomp proxy navigation across external sites and origins.
  Cross-origin iframes cannot always be inspected or have modified
  click gestures intercepted by the host DOM.
- [ ] Transfer a torn-off or merged browser tab without losing its
  live page/form state, scroll and history. Current window grouping moves
  title, URL and icon, then reloads the page.
- [ ] Complete Chrome-era visual and interaction parity across all
  browser window sizes, high-DPI layouts, menus and keyboard sequences;
  run repeated drag and network fixtures, not a single passing smoke.
- [ ] Validate independent WASM app JS+WASM asset loading under failures,
  sandbox isolation and resource limits. Existing manifest-based
  modules work, but are not a general native XFCE process runtime.
- [ ] Verify streamed v86 guest OS images, long-running VM save/resume,
  guest networking and a graphical Linux XFCE boot in the deployed
  browser environment.

## P2: release and regression coverage

- [ ] Run full side-by-side visual parity at desktop and small viewport
  sizes after the recent panel, window and app changes. Earlier screenshots
  still differ substantially for Settings, wallpaper and emulator states.
- [ ] Verify Cloudflare Pages deep-link fallback, COOP/COEP response headers,
  service worker and worker dependencies on the actual deployed site.
- [ ] Run cross-browser, mobile/trackpad, keyboard-only and slow-network
  smoke tests, with stress testing for OPFS persistence and concurrent
  tabs/workers.
- [ ] Review and stage all uncommitted changes, document third-party
  attribution and licenses, and obtain explicit authorization before
  any Git commit or push. Do not rewrite `README.md`.

## Confirmed completed pieces (not a substitute for the above)

- [x] Native DOM desktop with window management, apps, settings, terminal
  and retro Chrome-style vibeBrowser.
- [x] Docklike grouped taskbar with live hover previews and application
  icon customization backed by browser Xfconf settings.
- [x] Working browser right-click menus for desktop icons, File Manager,
  Terminal, browser tabs, taskbar, panel and standard window titlebars.
- [x] Persistent OPFS guest storage and process-based Dusk JavaScript runtime,
  basic Git/SSH and the browser WASM app loader.
- [x] Guest Trash move, restore, collision protection, and confirmed
  permanent deletion, shared by File Manager and desktop icons.
- [x] Thunar-style File Manager Ctrl/Shift multi-selection, keyboard
  selection, bulk copy/cut/paste/duplicate/Trash/restore/delete,
  shared multi-path clipboard and safe collision checks with
  dedicated real Chromium guest filesystem regression tests.
- [x] XFCE-style desktop file icon multi-selection, group file actions,
  shared guest clipboard, and group dragging with collision-checked
  persisted positions, verified in dedicated Chromium tests.
- [x] Guest file drag/drop handlers for File Manager folders, Places,
  other File Manager windows, desktop folder icons and bare desktop,
  with real OPFS transfers, forged token rejection and collision
  preflight verified via Chromium DOM DragEvents.
- [x] Source-referenced browser Directory Menu plugin with recursive real
  guest filesystem browsing, filtering, file actions and terminal cwd.
- [x] Staged, checksum-pinned Dusk metadata read workaround with bounded,
  fail-closed retry tests; no modifications to installed npm packages.
- [x] Checksum-pinned Dusk TFS permission-store writer serialization
  with browser Web Locks, transient handle recovery and fail-closed
  unit/integration tests, without changing vendored npm files.
- [x] Registered the already-compiled Emscripten Console C/WASM demo
  in Applications > System > WebAssembly Apps and verified its output
  and cleanup with the Chromium security smoke.
- [x] Verified the actual sandbox's opaque security origin, blocked
  parent document access and rejected outbound fetch with an in-frame
  test application loaded through the normal manifest/Blob module
  pathway. The test restores prior app registrations on completion.
- [x] Focused Chromium smoke tests for the implemented features and
  SHA-256 checks against original historical static assets.

Prioritize real runtime blockers over adding cosmetic browser UI that
cannot eventually coexist with the native desktop. Do not mark a
feature complete because an adjacent component or static proof works.
