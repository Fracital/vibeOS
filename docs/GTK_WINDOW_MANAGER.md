# vibeOS as the window manager of GTK Broadway windows

With the window manager mode, every GTK toplevel of a native runtime is a
real vibeOS window. That includes dialogs. Each one has the vibeOS titlebar,
move, resize, focus, stacking, minimize, maximize and close, plus an entry in
the vibeOS taskbar. Menus, combo lists and tooltips are overlays on the
desktop at the right place. Closing the vibeOS window asks GTK to close the
window, as xfwm4's close button does. A window that GTK hides or destroys
closes its vibeOS window.

The window manager serves the shared native session
(`docs/VIBEOS_NATIVE_SESSION.md`): Applications > Demos > Thunar (native),
Mousepad (native), Terminal (native), Application Finder (native), Xfce
Settings (native) and Notifications (native) spawn their programs into one
hidden session frame (`/native/session/index.html?wm=1`), and every GTK
toplevel of every program is a vibeOS window with that program's identity.
The "(native WM)" demo entries and the per-app runtimes they used are gone.
The frame mode apps (GTK (native), Xfce Panel, Xfce Session, Xfce Desktop
and xfdesktop (native), one vibeOS window holding a runtime page) were
removed on 2026-11-25 with their runtimes.

Code:

- `src/dom/gtkWm.ts`: the window manager. It is installed by `bootDesktop ()`
  in `src/dom/desktop.ts` as `window.vibeosGtkWm`.
- `src/dom/nativeSession.ts`: `openNativeSessionApp ()`, which starts the
  session in a hidden frame once and spawns programs into it, and the
  identity of each program's windows.
- `src/dom/desktop.ts` and `src/dom/types.ts`: the window model gained
  `setBounds`, `setTransientFor`, `setModal` and `setAppId`.
- `wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c`: `VIBEOS_GTK_WM=1` drops
  GTK's own decorations.
- `wasm/xfce/vibeos-session-wasm/www/vibeos-session.mjs`: the `?wm=1`
  query of the session page. (`thunar-page.js` and `mousepad-page.js` of the
  retired per-app runtimes have it too; they are no longer staged.)
- `wasm/xfce/broadway-wasm/www/broadway-split.js`: `window.vibeosSplitFlush`.
- `tooling/smoke-gtk-wm.mjs`: the Chromium check.

## Design

```
vibeOS document                                  hidden session frame (?wm=1)
+-------------------------------------------+    +--------------------------------+
| .vo-window  (vibeOS titlebar, frame)       |    | broadwayd.wasm                 |
|   .vo-gtk-holder  <canvas> GTK toplevel <--+----+ upstream broadway.js           |
| .vo-gtk-overlay   <canvas> menu, tooltip   |    |   surface commands replaced    |
|                                            |    |   by window.parent.vibeosGtkWm |
| window.vibeosGtkWm  --- registry stream ---+--->| toplevel registry (broadwayd)  |
+-------------------------------------------+    | process kernel: thunar, ...    |
                                                  +--------------------------------+
```

1. **Surfaces live in the vibeOS document.** The runtime page runs in a 1x1
   `visibility: hidden` same-origin frame, which needs no vibeOS window of its
   own. After broadway.js has loaded and before the page spawns its program,
   the page calls `window.parent.vibeosGtkWm.attach (window)`. From then on
   broadway.js creates every surface canvas in the parent document.

2. **A wrapper module, not a broadway.js patch.** broadway.js stays the
   unmodified upstream file. Its sha256 is
   `736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064`, as
   pinned by the build scripts and staged by `tooling/stage-native.mjs` as
   "unmodified". It is a classic script, so its functions and `var`s are
   properties of the frame's window. `attach ()` replaces these on that
   window:
   - `cmdCreateSurface`, `cmdShowSurface`, `cmdHideSurface`,
     `cmdDeleteSurface`, `cmdMoveResizeSurface` and `cmdSetTransientFor`
   - `getPositionsFromEvent`
   - `start`

   It calls the upstream functions for everything else. Those include the
   buffer decoder, `sendInput`, `sendConfigureNotify`, grabs, the mouse and
   key handlers and the keysym tables. `detach ()` puts the originals back.

3. **The Broadway root is the vibeOS desktop area.**
   - Root (0, 0) is the top left corner of the workarea, below the 26px
     panel.
   - The screen size sent to broadwayd (broadway.js's `d` message) is the
     workarea size. It is sent again when the viewport or the panel struts
     change.
   - Pointer positions are `clientX` and `clientY` minus that origin.
   - Overlays are positioned at the root coordinates GTK gives them.

4. **vibeOS draws the frame.** See "Decorations and header bars" below.

## The WM API

`window.vibeosGtkWm` (type `GtkWindowManager` in `src/dom/gtkWm.ts`):

```ts
interface GtkWindowManager {
	version: 1;
	// takes over broadway.js in PAGE (a same-origin frame of the vibeOS page)
	attach(page: Window, options?: {appId?: string; title?: string; icon?: string; identify?: GtkWmIdentify}): void;
	// closes the page's windows and restores broadway.js
	detach(page: Window): void;
	// activates the topmost window with that application id, in any runtime
	activate(appId: string): boolean;
	// what is managed: each runtime's windows, overlays and root size
	sessions(): GtkWmSession[];
}
```

The options default to the frame element's `data-gtk-wm-app`,
`data-gtk-wm-title` and `data-gtk-wm-icon` attributes and to the identify
callback registered for the frame with `setGtkWmIdentity (frame, identify)`
(both set by `nativeSession.ts`):

- `appId` is the vibeOS application id of the runtime. Without an identify
  callback it groups the taskbar entries and is set on every window as
  `data-gtk-app`.
- `identify ({ clientId, pid, appName, className })` gives a window its own
  identity `{ appId, title, icon, program, pid }` from the registry fields of
  its owner (the pid GDK published, its application id and WM class). It is
  asked again until it answers. The session answers with the program of the
  kernel process with that pid (`docs/VIBEOS_NATIVE_SESSION.md`, "Window
  identity"), so a window's `data-gtk-app` is its program's id
  (`native-thunar`, `native-mousepad`, ...), `win.setAppId ()` moves it to
  that taskbar group, and it carries `data-gtk-program` and `data-gtk-pid`.
- `title` and `icon` (the identity's, else the options') are used until GTK
  publishes its own. The icon falls back to the generic GTK icon.

Each managed window carries `data-gtk-surface` (the Broadway surface id).

A runtime page that wants vibeOS as its window manager must:

1. load `broadway-socket.js` and `broadway-split.js`. The page needs
   `window.vibeosDaemon`, `window.vibeosBroadway` and
   `window.vibeosSplitFlush`. The last one is new: broadwayd's answers to a
   request vibeOS writes itself leave the page only in the split's drain.
2. after `await window.vibeosSplitStarted`, call
   `window.parent.vibeosGtkWm.attach (window)` before spawning a program.
   Fail with a clear error when there is no parent window manager.
3. give the program `VIBEOS_GTK_WM=1` in its environment.
4. link the program against `libvibeos-broadway-wasm-client.a`, the patched
   GDK Broadway client. It publishes the toplevel registry (title, icon,
   state, type hint) and performs the registry's window manager requests.
   Thunar and Mousepad already link it.

`?wm=1` does steps 2 and 3 in the session page (`vibeos-session.mjs`).
Every session program links the patched client.

**`VIBEOS_GTK_WM=1`** (read by `vibeos-gtk-frame.c` after `gtk_init`)
installs the decorations policy below. It stays in the environment, so the
programs this one starts are managed too. It wins over `VIBEOS_FILL_FRAME`.

## WM to GTK

| vibeOS                                  | GTK                                                                                                                                                               |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| window moved (drag, snap, clamp)        | configure notify (`w`) with the content's root position: GDK updates the window position and emits `GDK_CONFIGURE`                                                |
| window resized (frame edge, maximize)   | registry `TOPLEVEL_ACTION MOVE_RESIZE` with the content geometry: the owning client calls `gdk_window_move_resize`, and GtkWindow allocates the new size           |
| close button, Alt+F4                    | registry `CLOSE`: broadwayd sends `DELETE_NOTIFY`, as for xfwm4's WM_DELETE_WINDOW. The vibeOS window stays until GTK hides or destroys the window                 |
| activation (click, taskbar, Alt+Tab)    | registry `ACTIVATE`: broadwayd raises and focuses the surface, and the window's holder gets the DOM focus                                                         |
| maximize                                | the vibeOS window fills the workarea, so GTK gets MOVE_RESIZE to the desktop minus the titlebar. Unmaximizing a window the application maximized also sends `UNMAXIMIZE` |
| minimize                                | the vibeOS window and its transients are hidden and GTK gets `MINIMIZE` (the client iconifies, as on xfwm4); a transient shown again with its parent gets `UNMINIMIZE`, an activated window `ACTIVATE`|
| desktop size                            | `d` with the workarea size                                                                                                                                         |

A configure notify carries only a position for GDK, so a size goes through
the registry. A size GTK answers with is matched against the pending
requests, so echoes of a drag resize do not move the frame back.

## GTK to WM

| GTK                                                                      | vibeOS                                                                                                                                                         |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a toplevel is shown (`S`)                                                | a new vibeOS window around the surface, placed where GTK put it, then clamped into the workarea; GTK learns the final position. A toplevel without a transient parent or a requested position, at broadwayd's default (100, 100), is cascaded by 32 px to the first place no shown window's content starts at |
| `gtk_window_move`, `gtk_window_resize`, a size below the window's minimum | the frame follows the surface (`m` that is not an echo)                                                                                                         |
| `gtk_window_maximize`, `gtk_window_unmaximize`                           | registry state MAXIMIZED toggles the vibeOS maximize                                                                                                           |
| `gtk_window_iconify`                                                     | registry state MINIMIZED plus a hide: vibeOS minimizes. ACTIVATE deiconifies                                                                                   |
| title, icon                                                              | registry TOPLEVEL and ICON: the vibeOS title, taskbar title and icon (RGBA up to 64px as a PNG data URL)                                                       |
| transient parent (`p`, registry `transient_for`)                         | `setTransientFor`: the window stays above its parent and is raised and minimized with it                                                                       |
| modal hint (registry MODAL)                                              | `setModal`: activating the parent activates the dialog instead, and pointer presses on the parent's surface are not sent to GTK                                |
| keyboard focus moved by broadwayd (STACKING)                             | the vibeOS window is activated when the active vibeOS window is one of the same runtime's, or none                                                             |
| hide (`H`) or destroy (`d`)                                              | the vibeOS window closes                                                                                                                                       |
| the program exits                                                        | broadwayd destroys its windows and their vibeOS windows close; the session frame stays for the next program                                                     |

## Decorations and header bars

GTK always uses client-side decorations on Broadway. With
`VIBEOS_GTK_WM=1`, `vibeos-gtk-frame.c` overrides GtkWindow's `show` class
handler, which runs before realize:

- A toplevel without a custom titlebar is undecorated. That covers normal
  windows and dialogs, and is the common case (Thunar, Mousepad and their
  dialogs). GTK then draws no titlebar, shadow or rounded corner. The surface
  is exactly the window content, which fills the vibeOS window's content
  area. Nothing is maximized: vibeOS places and sizes the windows.
- A toplevel with a custom titlebar (`gtk_window_set_titlebar ()`, usually a
  GtkHeaderBar) stays decorated. GTK hides the titlebar widget of an
  undecorated window (`update_csd_visibility ()`), and a header bar often
  holds the window's own controls (a file chooser's path bar, a search
  button), so dropping it would lose them. The window draws its own title bar
  and window buttons, so vibeOS draws none:
  - The window gets the style class `vibeos-gtk-wm`, and a screen CSS
    provider removes its shadow, margin, border and rounded corners. The
    surface is exactly the window.
  - The shim publishes `BROADWAY_TOPLEVEL_STATE_CLIENT_DECORATED` (bit 8) the
    same way as the undecorated bit below, and `gtkWm.ts` opens the window as
    a vibeOS window without a titlebar (`chrome`, class `vo-gtk-csd`). It
    keeps the vibeOS resize edges, stacking, focus and taskbar entry.
  - GTK's own buttons do the rest. Minimize iconifies (the registry's
    MINIMIZED state minimizes the vibeOS window), maximize maximizes the
    vibeOS window through the MAXIMIZED state, close closes the window. A
    drag on the header bar is GDK's move emulation
    (`gdk_broadway_window_begin_move_drag`), which moves the surface, and the
    vibeOS window follows a move it did not ask for.

  Thunar with `misc-use-csd` and Mousepad's dialogs with its
  client-side-decorations setting are such windows.
- Every GTK program of the session links this file
  (`build-vibeos-session-wasm.sh`: relink_saved and link_about). A program
  without it draws GTK's own titlebar, shadow and buttons inside the vibeOS
  frame: xfce4-about showed two title bars until 2026-11-25.
- Popups (`GTK_WINDOW_POPUP`: menus, combo lists, tooltips) are not touched.
- A toplevel the program made undecorated before its first show
  (`gtk_window_set_decorated (FALSE)`) gets no vibeOS frame, as an X11 window
  manager draws none for it. Panel plugin popups are such windows:
  `xfce_panel_plugin_popup_window ()` in libxfce4panel shows the clock's
  calendar as an undecorated UTILITY window that skips the taskbar. GDK
  publishes no decorations, so the shim ORs
  `BROADWAY_TOPLEVEL_STATE_UNDECORATED` (bit 7) into the GdkWindow data
  `vibeos-broadway-flags` after realize and calls `gdk_window_set_type_hint
  ()` with the current hint, and the patched GDK publishes the state again
  with that bit. `gtkWm.ts` then shows the surface as an overlay at its root
  coordinates, like a menu. The decision is taken at the first show, because
  from then on the window is undecorated by the shim.

Unframed, by type hint: MENU, SPLASHSCREEN, DOCK, DESKTOP, DROPDOWN_MENU,
POPUP_MENU, TOOLTIP, NOTIFICATION, COMBO and DND. Framed: NORMAL, DIALOG,
TOOLBAR and UTILITY, unless the window is undecorated. The session's
programs set these hints: xfce4-panel DOCK (its item and preferences dialogs
NORMAL and DIALOG), the plugin popups UTILITY and undecorated, xfdesktop
DESKTOP, xfce4-notifyd NOTIFICATION and undecorated, Thunar's progress
dialog DIALOG, the drop-down xfce4-terminal NORMAL and undecorated,
xfce4-appfinder NORMAL (undecorated with `/hide-window-decorations`), every
other window NORMAL or DIALOG.

## Panel struts

On X11 xfce4-panel sets `_NET_WM_STRUT_PARTIAL` on its window, and xfwm4
shrinks `_NET_WORKAREA` by it. Broadway has neither, so the shim publishes
`BROADWAY_TOPLEVEL_STATE_STRUTS` (bit 9) on a DOCK window that would reserve
its edge: its `enable-struts` property ("Reserve space on borders" in the
panel preferences, on by default) is true and its `autohide-behavior` is 0,
the rule of `panel_window_screen_struts_edge ()`. The shim watches both
properties (`notify::enable-struts`, `notify::autohide-behavior`) and
publishes the state again when either changes. The three readers of the
workarea all use that bit and the same edge rule (a horizontal panel touching
the top or bottom edge, a vertical one touching the left or right edge):

- `gtkWm.ts` reports `struts` on the panel's shell surface, and
  `nativePanelWorkarea ()` in `desktop.ts` sets the `--vo-workarea-*`
  properties from the panels that have it. Maximized HTML and GTK windows
  fill that area, and the Broadway root (`d` message) is its size.
- The Broadway backend of libxfce4windowing (`xfw-screen-broadway.c`) keeps
  the mapped DOCK toplevels with the bit and sets each `XfwMonitor`'s
  workarea from them (`_xfw_screen_broadway_get_workarea ()`). xfdesktop
  lays its icons out in that workarea, so the Home icon is below the top
  panel.
- `tooling/smoke-xfce-shell.mjs` turns `/panels/panel-1/enable-struts` off
  and on with xfconf-query and checks that the workarea follows.

libxfce4windowing is built by `build-xfce-deps.sh` into
`.parity/xfce-deps/prefix`, so a change to its Broadway backend needs that
stage and then a relink of the session's gtk-shell module.

## Screen scale

Upstream GTK 3 Broadway has no scale factor (`GDK_SCALE` only applies on
X11 and Windows): every surface is drawn at its logical size, and at a
devicePixelRatio of 2 the browser stretched each canvas by 2. The vibeOS
patch adds one display-wide screen scale, 1 or 2:

- `gtkWm.ts` computes it as `Math.round (devicePixelRatio)` clamped to 1..2,
  or 1 when the xsettings property `/Vibeos/RenderAtScreenResolution`
  (vibeOS Settings, General, "Render at screen resolution", on by default;
  full build only) is off. It appends the scale to the `d` input (width, height,
  scale) on start, on a resize, on a `matchMedia ('(resolution: ...)')`
  change and when the property changes. A fractional ratio rounds, so 1.25
  draws at 1 and 1.5 at 2. The limit is 2 because a 3x surface costs 9 times
  the memory and encoding time of a 1x one.
- broadway-server.c reads the third value only when the message has one, so
  an upstream broadway.js still gets scale 1. broadwayd sends the new
  `SCREEN_SCALE` event (`'c'`, `broadway-toplevel-protocol.h`) to every
  client when the scale changes, and to a new client after its initial
  screen size when the scale is not 1. `broadway_server_window_update ()`
  makes the buffer the size of the client's surface instead of asserting
  that it is the window's size.
- GDK (`gdkwindow-broadway.c`) creates each surface at width * scale by
  height * scale with `cairo_surface_set_device_scale ()`, and its window
  class reports the scale through `get_scale_factor`. On a change,
  `_gdk_broadway_display_set_scale ()` sets the monitor's scale factor,
  recreates every toplevel's surface and queues a `GDK_CONFIGURE`, on which
  GtkWindow's `check_scale_changed ()` reloads icons at the new scale and
  redraws, as `_gdk_x11_window_set_window_scale ()` does on X11.
- Window geometry, the Broadway root and input coordinates stay in logical
  pixels. A canvas's CSS size is the logical size; `cmdPutBuffer` sets its
  backing store to the buffer's size first, because a buffer drawn before a
  scale change arrives at the old scale.

## Input

- **Pointer.** Each surface canvas forwards its mouse events to the upstream
  handlers (`onMouseDown`, `onMouseMove`, ...). Pointer capture on a press
  keeps a drag (a text selection, a scrollbar) going to GTK outside the
  canvas, like broadway.js's implicit grab. Wheel events become broadway.js's
  `s` scroll (up or down).
- **Grabs.** While GTK holds an explicit pointer grab (an open menu), presses
  and motion outside the runtime's surfaces go to the grab window, as an X
  server sends them. vibeOS does not act on that press, so a click on the
  desktop closes the menu and does nothing else.
- **Keyboard.** The active GTK window's holder element has the DOM focus.
  Its keydown, keypress and keyup go to broadway.js's key handlers, and
  broadwayd sends them to its focused window, which ACTIVATE keeps in step
  with vibeOS. The vibeOS shortcuts (xfce4-keyboard-shortcuts: Alt+F4,
  Alt+F10, Alt+Tab, ...) run earlier in the capture phase. A chord they
  handle is cancelled and never reaches GTK. A press on the frame
  (titlebar, border) keeps the DOM focus on the holder, as xfwm4's frame
  never takes the focus from the client.
- **Popup keys.** A transient temp window (a menu, a combo list, an entry
  completion list) becomes broadwayd's key window when it takes a pointer
  grab, or when it maps while the window it is transient for holds the
  grab (a menu bar's menu: GTK grabs on the menu bar's window first), so
  Escape, Return and the arrow keys reach the menu. GDK's Broadway keyboard
  grab never reaches broadwayd, so without this the keys went to the
  focused window. The focus itself stays put, as an X11 keyboard grab
  redirects keys with only grab-mode focus events: until 2026-11-25 the
  popup took broadwayd's focus, the window under it got a focus-out, and
  GtkEntry popped its completion list down and lost the inline completion's
  selection (xfrun4: "xf" typed gave "xff"). When the popup hides, the keys
  go back to the popup it is transient for, or to the focused window
  (patch-broadway-wasm.py, broadway_server_grab_pointer,
  broadway_server_window_show and broadway_server_window_hide). While a
  popup holds the keys the registry reports no active window, and the page
  then types into the panel canvas, since the DOM focus may be on an HTML
  window. A tooltip is a transient temp window too, but it maps with no
  grab held and never grabs, so it never takes the keys. Until 2026-11-25
  the focus moved on map: the Applications button's tooltip took it while
  the pointer rested on that button, and when the tooltip hid the focus
  fell to the panel, so typing in xfce4-terminal stopped mid-line
  (smoke-vibeos-native step 2) and a window started from the menu was
  active without the keyboard (smoke-gtk-wm step 1).
  When the active window comes back from a popup to a window that is still
  active, the window's holder takes the DOM focus back from the panel
  canvas (gtkWm.ts followFocus): right after xfce4-appfinder's window maps,
  broadwayd reports no focused toplevel for a moment, and xfrun4 was then
  active with the keyboard on the panel.
- **Local drag and drop.** Upstream Broadway leaves the GDK drag protocol
  unimplemented. The wasm32 client patch registers drop windows and sends
  enter, motion, leave, status and drop events between source and destination
  contexts in the same GTK process. GTK transfers selection data itself.
  This is the same-process path used by reorderable tree views, not a new
  HTML drag implementation. A drag icon is excluded from target selection;
  drags between different processes still need a Broadway protocol.
  GtkTreeView also passes a borrowed gesture event to GTK drag begin.
  Taking a grab and resetting controllers can free it before the initial
  motion callback; the wasm32 patch keeps a copy throughout drag begin.
  A Chromium repeated drag otherwise traps after an invalid GdkWindow.
  The panel Items smoke checks the saved plugin order after dragging and
  after restoring it in Chromium and Firefox, and rejects worker errors.
  See `wasm/xfce/broadway-wasm/gdkdnd-local.inc.c` and
  `tooling/smoke-gtk-input.mjs`.
- **Pointer outside GTK.** While the pointer is on no GTK surface (on an
  HTML window, or before the page has seen it at all), broadwayd answers
  GDK's pointer query with root (-100000,-100000)
  (patch-broadway-wasm.py, broadway_server_query_mouse). GDK's Broadway
  backend takes the root window as the child when broadwayd names no
  toplevel and then looks up the GTK window at the reported point, and
  GTK's tooltip query (gtk_tooltip_trigger_tooltip_query, run whenever a
  widget sets its tooltip) goes through that lookup. With the real
  values, (0,0) at boot and the last canvas position after a leave, it
  found xfce4-panel's Applications button at the page corner: its tooltip
  showed about a second after boot with no input and stayed up for the
  whole session, since the pointer never entered and left that canvas to
  hide it. Outside every window the lookup finds nothing, as on X11, where
  XQueryPointer reports no child there.
- **Stacking.** broadway.js gives each surface canvas a `z-index` (its GTK
  stacking index); the holder is its own stacking context
  (`isolation: isolate`), so a canvas never covers its frame's resize
  handles.

## What works and what does not

Checked by `tooling/smoke-gtk-wm.mjs` (real CDP input, its own headless
Chromium; `VIBEOS_WM_CDP_PORT`), now with Thunar and Mousepad in the shared
session: 14 PASS, exit 0 on 2026-11-23. `tooling/smoke-vibeos-native.mjs`
checks the session as a whole (identities, several programs, single
instance, programs started by programs; `docs/VIBEOS_NATIVE_SESSION.md`).

- Thunar opens as one vibeOS window with Thunar's title and icon, a taskbar
  entry and no GTK titlebar.
- A titlebar drag is followed by a correct double click on an icon.
- A frame resize reaches GTK.
- The File menu opens as an overlay below File.
- F2's Rename dialog opens as its own vibeOS window above Thunar:
  - It is transient and modal, so a click on Thunar leaves the dialog active.
  - It has its own taskbar instance.
  - It can be moved, and its close button closes it.
- The vibeOS minimize button iconifies Thunar in GTK, and its button in
  the native tasklist restores it, with broadwayd's focus following.
- File > Close Window closes the vibeOS window, and Thunar exits; the
  session frame stays.
- Typing reaches Mousepad (an Untitled document), and Alt+F10 still
  maximizes the window (GTK follows, to the work area below the native top
  panel minus the titlebar).
- The close button on a modified document shows Mousepad's "Save Changes"
  dialog as a modal transient vibeOS window. Don't Save closes both, and
  Mousepad exits.
- At 640x480 Thunar's default 640x480 window (its saved size reset with
  `xfconf-query -c thunar -p /last-window-width -r` and `-height` in the
  session) is fitted into the work area below the native top panel, and
  GTK takes that size. The Broadway root follows a viewport resize.
- There are no uncaught errors and no FAIL line in the session log.

Implemented but not exercised by Thunar or Mousepad in the smoke:

- application-initiated maximize, iconify and `gtk_window_move`
- DOCK, DESKTOP, NOTIFICATION and other unframed type hints (overlays; a
  DESKTOP window lies under the windows)

Limits:

- A vibeOS maximize is not reported as GTK's MAXIMIZED state. GTK only
  sees the geometry. Until 2026-11-25 a vibeOS minimize was not reported
  either: GTK and the native tasklist saw the window mapped and active, the
  tasklist's first click on it minimized it in GTK, and its canvas stayed
  painted with no frame (broadway.js sets `visibility: visible` on the
  canvas, over the hidden frame's `visibility: hidden`).
- vibeOS does not know GTK's size hints. When GTK refuses a smaller size
  (its minimum), the frame follows GTK's size again. A GTK window larger than
  the desktop is clipped by the frame.
- Each runtime has its own broadwayd. The session's programs share one, but
  a window of the session cannot be transient for a window of a frame mode
  runtime, and grabs and keyboard focus are per runtime.
- Placement is a cascade from broadwayd's default position, not xfwm4's
  smart placement.
- Touch events are not forwarded (mouse and pen are). Broadway has no
  horizontal scroll. There is no drag and drop between GTK and vibeOS. Text
  input is broadway.js's keysym mapping, without IME composition.
- GTK menus keep their transparent shadow margin (6px in Adwaita), which can
  hang over the edge of the desktop.
