# XFCE behavior parity of the HTML desktop

This file tracks the exit criterion "XFCE behavior parity regression-tested with deviations
documented" for the native HTML desktop in `src/dom/`. For every Xfce component it lists the
upstream behaviors that vibeOS reproduces, the Chromium smoke that tests each one, and the known
deviations from upstream with the reason for each. The desktop is a browser reimplementation
modeled on the upstream sources; it does not run Xfce, GTK or X11 code. The native GTK and
Broadway work is tracked separately in `NATIVE_XFCE.md`, `XFCE_BROADWAY_BROWSER.md` and
`REMAINING_WORK.md`.

Upstream references are collected in the source notes next to each feature:
`WINDOW_MENU_SOURCE.md` (xfwm4), `XFCE_PANEL_SOURCE.md` (xfce4-panel and plugins),
`THUNAR_SOURCE.md`, `XFDESKTOP_SOURCE.md`, `XFCE_SETTINGS_SOURCE.md`,
`XFCE_APPEARANCE_SOURCE.md`, `XFCE_TERMINAL_SOURCE.md`, `XFCE_MOUSEPAD_SOURCE.md` and
`BROWSER_TABMENU_SOURCE.md`. File and function names below refer to those upstream trees.

## Running the regression suite

Every smoke drives a real Chromium through the DevTools protocol in a disposable tab, against a
running dev server, and restores the storage keys it touches:

```sh
npx astro dev --host 127.0.0.1 --port 4370
chrome --headless=new --remote-debugging-address=127.0.0.1 --remote-debugging-port=9422 \
	--user-data-dir=/tmp/vibeos-smoke-profile about:blank
VIBEOS_TEST_URL=http://127.0.0.1:4370/ VIBEOS_CDP_PORT=9422 node tooling/smoke-xfwm-behavior.mjs
```

Run the smokes one at a time; several share guest OPFS paths and Xfconf keys. The smokes that
save screenshots (`smoke-welcome`, `smoke-docking`, `smoke-docklike`, `smoke-features`,
`smoke-multipanel`, `smoke-xfce-terminal`) write them to `VIBEOS_SCREENSHOT_DIR`, by default
`vibeos-smoke-shots` in the OS temp dir, never into the repository. `smoke-multipanel.mjs` still
honors `VIBEOS_SHOTS` first and otherwise uses a `multipanel` subfolder; `smoke-appearance.mjs`
saves screenshots only when `VIBEOS_APPEARANCE_SHOTS` names a folder.

`smoke-file-manager-trash.mjs` empties the guest Trash, so it only runs when the Trash holds
nothing but its own fixtures; otherwise it prints `SKIP Empty Trash` and leaves the Trash alone.
Run it in a disposable browser profile.

### Last full run

November 23, 2026, headless Chromium 159, Astro dev server, after the fixes listed at the end of
this file. All 40 HTML desktop smokes passed in one serial run:

`xfwm-behavior`, `session-actions`, `keyboard-shortcuts`, `file-manager-trash`, `window-menu`,
`welcome`, `desktop-menu`, `desktop-icons`, `desktop-bulk`, `desktop-transfer`,
`directory-menu`, `docking`, `docklike`, `editor-context`, `features`, `file-manager`,
`file-manager-bulk`, `appearance`, `panel-behavior`, `panel-config`, `panel-context`,
`panel-plugins`, `multipanel`, `xfce-settings`, `xfconf`, `xfce-terminal`, `tabdrag`,
`browser-tabmenu`, `bookmarks-overflow`, `guest-drag`, `guest-fs`, `fs-promises`, `kernel`,
`linux-compat`, `node-modules`, `process-tools`, `repl-errors`, `wasm-apps`, `wasm-security`
and the Node-only `dusk-fs-patch`. The four new or extended smokes then passed three more times
in a row. Running two smokes at once in the same browser profile is not supported: they share
`localStorage`, and a smoke that restores the Xfconf document fires a `storage` event that
rewrites the other tab's settings.

Not part of this matrix: `smoke-gdk-pixbuf-browser.mjs` needs the staged native wasm32
GTK/Broadway builds, and
`smoke-network.mjs` clones from GitHub through the public wisp relay, an external service.

## xfwm4 window behavior

Upstream: xfwm4 `src/events.c`, `src/moveresize.c`, `src/focus.c`, `src/client.c`,
`src/menu.c`, `src/settings.c`, `src/frame.c`. vibeOS: `src/dom/desktop.ts`,
`src/dom/windowContextMenu.ts`, `src/dom/xfwmTheme.ts`.

| Upstream behavior | Smoke |
| --- | --- |
| Title bar double click maximizes to the workarea and restores the previous geometry | `xfwm-behavior` |
| Maximized windows respect panel struts (one or several panels, any edge) | `xfwm-behavior`, `multipanel`, `panel-behavior` |
| Border snapping within `snap_width` when `snap_to_border` is set | `xfwm-behavior` |
| A window dragged off screen keeps a grab area on screen | `xfwm-behavior` |
| Edge and corner resize; the dragged edge stops at the workarea border | `xfwm-behavior` |
| New windows take focus (`focus_new`), click raises, close and minimize hand focus to the next window | `xfwm-behavior`, `window-menu`, `features` |
| `focus_new` off: a new window opens without taking focus, even when the app focuses its own input | `xfwm-behavior` |
| `raise_on_click` off: a click inside a lower window focuses it without raising it | `xfwm-behavior` |
| `snap_to_border` off: no border snapping | `xfwm-behavior` |
| Keyboard activation (Alt+Tab, taskbar, workspace switch) moves keyboard focus to the window's last focused control; keys never reach the window that was active before | `xfwm-behavior` |
| Window menu on the title bar: Maximize/Restore, Minimize, Always on Top, Close, Escape and outside dismissal | `window-menu` |
| Always on Top keeps a separate stacking layer | `window-menu` |
| Shade (S) and stick (T) buttons from `button_layout` | `xfwm-behavior` |
| xfwm4 themes (`themerc` plus pixmaps), button states, maximized frame, title alignment and font | `appearance`, `xfce-settings` |
| Windows stay inside the desktop at 420x360, 480px and 1280x720 viewports | `xfwm-behavior`, `xfce-settings`, `editor-context`, `file-manager` |

Known deviations:

| Deviation | Reason |
| --- | --- |
| The window menu offers only Maximize/Restore, Minimize, Always on Top and Close; no Move, Resize, Shade, Always on Visible Workspace, Move to Another Workspace, Fullscreen or Destroy | Items are added only when they have a working browser action; shade and stick exist as title bar buttons, workspaces as panel plugins, but the menu was not extended yet |
| No keyboard move and resize (Alt+F7, Alt+F8), no Alt+drag to move, no wireframe or opaque toggle | Not implemented; browser pointer capture covers the title bar and border drags only |
| Default `snap_width` is 12 pixels, upstream 10; no `snap_to_windows` or `snap_resist` | vibeOS keeps its earlier default; only screen border snapping is implemented |
| Alt+Tab activates the bottom-most window of the current workspace directly; there is no cycling popup and minimized windows are skipped | No tabwin popup; upstream `cycle_hidden` and `cycle_minimum` are not modeled |
| No compositor: shadows, per-window opacity rules and frame opacity follow CSS only (`/general/opacity` is global) | The page is composited by the browser |
| Focus follows click only; no focus follows mouse, no raise delay | `focus_new` and `raise_on_click` are the only focus settings in the schema |
| A click inside an embedded page (vibeBrowser, web apps) always raises its window, even with `raise_on_click` off | The host page only sees the iframe gaining focus, not the click inside it |
| Window placement is centered or app-provided rather than xfwm4 smart placement | `positionInsideDesktop()` clamps the requested geometry instead |
| One monitor (the browser viewport) | Browsers expose no multi-monitor window placement to the page |

## Panel and plugins

Upstream: xfce4-panel `panel/panel-window.c`, `panel/panel-application.c`,
`panel/panel-preferences-dialog.c`, `panel/panel-item-dialog.c`,
`libxfce4panel/xfce-panel-plugin.c`, `plugins/*`; xfce4-docklike-plugin. vibeOS:
`src/dom/panelPlugins.ts`, `panelBuiltins.ts`, `panelDialogs.ts`, `panelContextMenu.ts`,
`docklike.ts`, `directoryMenu.ts`, `xfceLayout.ts`.

| Upstream behavior | Smoke |
| --- | --- |
| Upstream `migrate/default.xml`: panel-1 (Applications Menu, Window Buttons, Workspace Switcher, Notification Area, Clock, Action Buttons) and the panel-2 dock (Show Desktop, four launchers, Directory Menu), xfconf property tree and a one-time migration of saved Docklike layouts | `panel-plugins`, `xfconf`, `panel-parity` |
| The legacy panels match the native xfce4-panel's geometry, borders and background, and each launcher appears once | `panel-parity` |
| Panel window menu (Panel, Add New Items, Panel Preferences, Lock Panel, Log Out, Help, About) and plugin menu with Panel submenu | `panel-context` |
| Lock Panel hides the handles; unlocked panels move between edges by pointer drag and arrow keys | `panel-context`, `multipanel` |
| Several panels with "+" and "-" in Panel Preferences, Deskbar mode, snap positions and combined struts | `multipanel` |
| Display tab length, row size and the three auto-hide behaviors with the reveal strip | `panel-behavior`, `xfce-settings` |
| Add New Items dialog, Items tab ordering, remove with the upstream confirmation | `panel-plugins`, `multipanel` |
| Applications Menu plugin properties (icon, title, generic names, menu icons, tooltips) applied live | `panel-config`, `panel-context` |
| Launcher items and Properties, Workspace Switcher, Separator, Show Desktop | `multipanel`, `panel-plugins` |
| Directory Menu: nested real folders, filters, sorting, Open Folder, Open in Terminal, Create Folder and Document | `directory-menu` |
| Docklike: pinned launchers, grouping, hover previews, wheel cycling, Super+N, reorder, web app groups, narrow overflow | `docklike` |

Legacy panel against the native panel (`tooling/smoke-panel-parity.mjs`, removed on
2026-11-25 with the standalone `/native/xfce-panel/` runtime it loaded; 1280x800,
dark Adwaita, both from upstream `default.xml`). Rectangles are x,y width x height in
CSS pixels; content runs are the columns where a plugin's pixels differ from the
panel background:

| Measure | Native xfce4-panel | Legacy HTML panel |
| --- | --- | --- |
| panel-1 rectangle | 0,0 1280x27 | 0,0 1280x27 |
| panel-2 rectangle | 487,751 306x49 | 487,751 306x49 |
| Background, border | rgb(53,53,53), 1 px rgb(37,37,37) on the sides away from the edge | same |
| panel-1: menu icon, label, tasklist handle | 3-16, 20-92, 97-100 | 4-18, 22-95, 101-104 |
| panel-1: pager, clock, action buttons | 1031-1111, 1131-1193, 1206-1278 | 1033-1115, 1135-1192, 1208-1275 |
| panel-2: show desktop, separator | 493-531, 539-540 | 490-531, 540-541 |
| panel-2: four launchers | 549-586, 597-634, 645-682, 693-730 | 546-589, 602-630, 645-683, 692-731 |
| panel-2: separator, directory menu | 739-740, 754-781 | 740-741, 748-787 |

The smoke allows 1 px on the rectangles and 6 px on each run's center. The remaining
differences come from the fonts (Open Sans against DejaVu Sans in the label, pager and
clock), the workspace name (native Broadway reports "Workspace 0", vibeOS
"Workspace 1"), and icon artwork (the native panel draws its own folder and gear
fallbacks where vibeOS has Tango icons).

Known deviations:

| Deviation | Reason |
| --- | --- |
| Plugins are DOM code in one page, not GModule plugins or external processes; no plugin ABI, D-Bus or kiosk mode | A browser page cannot load native panel modules |
| Applications Menu, Docklike, Clock and Directory Menu exist once each; Clock has no properties dialog | Each is a single DOM instance bound to fixed xfconf keys |
| Applications Menu reads the freedesktop applications folder through garcon's `xfce-applications.menu` layout (`src/dom/appRegistry.ts`, `xdgMenu.ts`); `custom-menu` is rejected | Only the default menu file is supported |
| Launcher items are `.desktop` files from the applications folder (or URLs); no desktop item editor | Not implemented |
| The Notification Area is always empty; no Status Tray, PulseAudio, Power Manager or other external plugins | vibeOS's HTML applications publish no tray items, and the rest depend on host services that a browser cannot reach |
| Intelligent auto-hide reacts to visible window overlap, not the active window state and monitor geometry | Simplified overlap model; see `XFCE_PANEL_SOURCE.md` |
| Struts reserve the whole edge, `background-rgba` is stored as a hex string, one output only | Browser viewport model |

## Thunar-like file manager

Upstream: Thunar `thunar/thunar-window.c`, `thunar-standard-view.c`, `thunar-job-operation.c`,
freedesktop Trash specification. vibeOS: `src/dom/fileManager.ts`, `trash.ts`, `guestDrag.ts`,
`guestClipboard.ts`.

| Upstream behavior | Smoke |
| --- | --- |
| Launch from Applications > System, Places (Home, Desktop, Trash), location bar, external change monitoring | `file-manager` |
| Context menu: Open, Duplicate, Copy, Cut, Paste, Rename, Properties, Move to Trash, Delete Permanently | `file-manager` |
| freedesktop Trash with `.trashinfo`, Restore with no overwrite, long and Unicode names | `file-manager` |
| Ctrl/Shift selection, Ctrl+A, Ctrl+Shift+A, Ctrl+I, bulk copy, cut, Trash and Shift+Delete with one confirmation | `file-manager-bulk` |
| Drag and drop onto folders, Places and another window; Ctrl copies; collisions and cycles refused | `guest-drag`, `desktop-transfer` |
| Shared clipboard with desktop icons | `file-manager`, `desktop-bulk` |
| Narrow viewport layout | `file-manager` |
| Empty Trash from the Trash blank-space menu and File menu: confirmation, declining keeps the Trash, files, folders and every `.trashinfo` record (orphans too) removed, clipboard entries inside Trash cleared, other windows refresh, an empty Trash is not confirmed again | `file-manager-trash` |

Known deviations:

| Deviation | Reason |
| --- | --- |
| Files live in the guest OPFS filesystem, not the host; no GIO, GVfs, mounts, volumes or remote locations | Browser storage model |
| No asynchronous job dialog with progress and cancel | Operations run directly on the guest filesystem; there is no GIO job engine |
| No POSIX ownership or permission editing, custom actions, column customization, tabs or split view | Not implemented; the guest filesystem has no POSIX metadata |
| Text files preview read-only up to 1 MiB, other files show Properties; no open-with or MIME associations | There is no `.desktop` application database |
| `smoke-file-manager-trash` skips Empty Trash when the Trash holds items it did not create | Empty Trash would delete the user's persistent guest Trash; run it in a fresh profile |
| The Empty Trash confirmation is the browser `confirm()` dialog, and the status line message is replaced by the next directory refresh | Smallest working modal; Thunar shows a GTK dialog and no status message |

## Desktop icons and desktop menu (xfdesktop)

Upstream: xfdesktop `src/menu.c`, `src/windowlist.c`, `src/xfdesktop-file-icon-manager.c`.
vibeOS: `src/dom/desktopIcons.ts`, `desktopContextMenu.ts`.

| Upstream behavior | Smoke |
| --- | --- |
| Right-click root menu with nested Applications submenu, Create Folder and Document, Paste, settings entries | `desktop-menu` |
| Middle-click window list: focus, restore, minimize, close | `desktop-menu` |
| Shift+F10 and ContextMenu key, Escape and outside dismissal, menus kept inside the viewport | `desktop-menu` |
| File icons for `~/Desktop` with Open, Rename (F2), Copy, Cut, Paste, Trash, Delete, Properties | `desktop-icons` |
| Multi-selection, group drag on the grid without overlap, persisted positions | `desktop-bulk` |
| Icon drag into File Manager folders, Ctrl copies, refresh during drag | `desktop-transfer` |
| Icon style and visibility settings | `desktop-icons`, `xfce-settings` |

Known deviations:

| Deviation | Reason |
| --- | --- |
| No volume, removable media, Home or Trash special icons beyond `/home/user/Desktop` | No host volumes; the guest has one filesystem |
| No templates submenu, launcher (`.desktop`) icons or thumbnails | No `.desktop` database or thumbnailer |
| Wallpaper is one image for every workspace and the single monitor | Single viewport; per-workspace backdrops are not implemented |
| No native GTK/GIO drag and drop to or from host applications | Only in-page HTML drag transfers are possible |

## Appearance and settings dialogs

Upstream: xfce4-settings `xfce4-settings-manager/`, `dialogs/appearance-settings/`,
`dialogs/keyboard-settings/`, `xfce4-settings-editor/`; xfwm4 `settings-dialogs/`; xfconf.
vibeOS: `src/dom/xfceSettings.ts`, `appearanceSettings.ts`, `gtkTheme.ts`, `xfconf.ts`.

| Upstream behavior | Smoke |
| --- | --- |
| Searchable Settings Manager with categories and independent dialogs | `xfce-settings` |
| Appearance Style, Icons, Fonts, Settings tabs; GTK theme applied live to open windows | `appearance`, `xfce-settings` |
| xfwm4 Style tab theme list, "Set matching Xfwm4 theme", reload persistence, defaults restored | `appearance` |
| Keyboard Behavior, Application Shortcuts, Layout tabs; conflict refusal and reset | `xfce-settings`, `xfconf` |
| Panel Preferences Display, Appearance, Items tabs | `panel-config`, `multipanel`, `xfce-settings` |
| Settings Editor channel and property listing | `xfce-settings` |
| Mouse settings synchronized with xfconf | `xfce-settings`, `features` |
| Typed channels, validation, cross-tab change notification, reset, migration | `xfconf` |
| Dialogs fit a 480px wide viewport | `xfce-settings` |

Known deviations:

| Deviation | Reason |
| --- | --- |
| Xfconf is a typed schema in `localStorage`, not the D-Bus `xfconfd`; unknown channels and properties are rejected | No session bus in the page |
| Only bundled GTK and xfwm4 themes, fonts and the Tango icon theme; theme Add buttons are disabled | Themes ship with the site |
| Hinting, sub-pixel order, event sounds, editable accelerators and header bars are stored but have no effect | No browser equivalent |
| Display and host keyboard controls are read-only labels | A page cannot change host resolution or keyboard layout |
| No Help buttons | No help viewer |

The full list for these dialogs is in `XFCE_APPEARANCE_SOURCE.md` and `XFCE_SETTINGS_SOURCE.md`.

## Terminal (xfce4-terminal)

Upstream: xfce4-terminal `terminal/terminal-window.c`, `terminal-screen.c`. vibeOS:
`src/dom/terminal.ts` on xterm.js and the Dusk guest kernel.

| Upstream behavior | Smoke |
| --- | --- |
| File, Edit, View, Terminal, Tabs, Help menubar; F10 toggles it | `xfce-terminal` |
| Notebook tabs: Ctrl+Shift+T, Ctrl+PageUp/PageDown, Ctrl+Shift+PageUp reorder, rename, drag, detach, restore closed tab | `xfce-terminal` |
| Content and tab context menus, Shift+F10, per-session Read-Only with Paste disabled | `xfce-terminal` |
| Search (Ctrl+Shift+F), zoom (Ctrl+Plus, Ctrl+0), separate windows with their own sessions | `xfce-terminal` |
| PTY shell, Node REPL, git and ssh commands | `xfce-terminal`, `kernel`, `repl-errors`, `node-modules` |

Known deviations:

| Deviation | Reason |
| --- | --- |
| The context menu has no Open Folder, signal or zoom sections; no hyperlink handling through GTK | Not implemented in the browser popup |
| Processes are Dusk JavaScript workers with a POSIX-like shell, not Linux binaries under VTE | See `LINUX_COMPAT_AUDIT.md` |
| No Preferences dialog with profiles, colors or encodings | Not implemented |

## Text editor (Mousepad)

Upstream: Mousepad `mousepad/mousepad-window.c`. vibeOS: `openTextEditor()` in
`src/dom/apps.ts`.

| Upstream behavior | Smoke |
| --- | --- |
| Context menu Undo, Redo, Cut, Copy, Paste, Delete, Select All with selection-dependent sensitivity | `editor-context` |
| Shift+F10 and ContextMenu key, arrow navigation, Escape returns focus | `editor-context` |
| Save, modified marker and unsaved close confirmation | `editor-context`, `session-actions` |

Known deviations:

| Deviation | Reason |
| --- | --- |
| A single document per window; no tabs, syntax highlighting, language modes, search and replace dialog or GtkSourceView undo grouping | The editor is a textarea with Markdown preview |
| Clipboard needs the browser Clipboard API permission; Paste is disabled without it | Browser security model |
| The unsaved close confirmation is the browser `confirm()` dialog, not a GTK dialog | Smallest working modal |

## Session actions (xfce4-session and the Action Buttons plugin)

Upstream: xfce4-session `xfce4-session/xfsm-manager.c`, `xfce4-session-logout`;
xfce4-panel `plugins/actions/actions.c`. vibeOS: `src/dom/sessionActions.ts`.

| Upstream behavior | Smoke |
| --- | --- |
| Panel Log Out opens the logout dialog with Log Out, Restart, Shut Down, Lock Screen and Cancel; Escape cancels | `session-actions` |
| Lock Screen locks without ending the session | `session-actions` |
| Log Out asks every window to quit and is cancelled when one refuses (unsaved editor) | `session-actions` |
| Log Out closes every window and shows the login greeter | `session-actions` |
| Action Buttons plugin entries in Add New Items | `panel-plugins` |
| Action Buttons session menu with the default entries, hiding unavailable and hidden (-) actions | `session-actions` |
| Confirmation with the upstream question and "in %d seconds" countdown, Cancel and Escape, unattended action when the 30 seconds expire | `session-actions` |
| Buttons appearance with a custom item list, and `ask-confirmation` off running the action at once | `session-actions` |
| The lock screen and greeter grab input: the desktop behind them is inert, no shortcut or Super+N runs, Tab cannot leave the overlay | `keyboard-shortcuts`, `session-actions` |

Known deviations:

| Deviation | Reason |
| --- | --- |
| Switch User, Suspend, Hibernate and Hybrid Sleep are shown as unavailable | One browser user and no power management |
| Restart reloads the page; Shut Down shows a "safe to close this tab" screen | The page cannot restart or power off the host |
| No session saving or restoring of applications | There is no session manager protocol between apps |
| The lock screen has no password; Unlock is one click | There are no user accounts or credentials in the browser session |

## Workspaces

Upstream: xfwm4 `src/workspaces.c`, `src/focus.c`; xfce4-panel `plugins/pager`. vibeOS:
`src/dom/workspaces.ts`, Workspace Switcher in `src/dom/panelBuiltins.ts`.

| Upstream behavior | Smoke |
| --- | --- |
| Workspace count from xfwm4 `/general/workspace_count`; Workspace Switcher buttons switch | `multipanel` |
| Windows of other workspaces are hidden without being minimized; new windows open on the current one | `xfwm-behavior` |
| Ctrl+Alt+Right switches to the next workspace and wraps (`wrap_cycle`) | `xfwm-behavior` |
| Minimize and close hand focus only to windows of the current workspace | `xfwm-behavior` |
| Alt+Tab and show desktop act on the current workspace only | `xfwm-behavior` |
| Sticky windows show on every workspace | `xfwm-behavior` |

Known deviations:

| Deviation | Reason |
| --- | --- |
| No workspace names, margins or multi-row layout; names are "Workspace N" | Schema has only the count |
| No previous workspace or numbered workspace shortcuts, no moving windows between workspaces by keyboard | Not implemented; Window Buttons has a move-to-workspace menu |
| Wallpaper is shared by every workspace | Single backdrop |

## Keyboard shortcuts

Upstream: xfce4-settings `dialogs/keyboard-settings/`, `xfsettingsd/keyboard-shortcuts.c`,
xfwm4 default key bindings. vibeOS: `xfce4-keyboard-shortcuts` channel in `src/dom/xfconf.ts`,
dispatch in `src/dom/desktop.ts`.

| Binding (vibeOS default) | Action | Smoke |
| --- | --- | --- |
| Ctrl+Alt+T | Launch Terminal, also while a terminal or the editor has keyboard focus | `xfce-settings`, `keyboard-shortcuts` |
| Ctrl+Alt+B | Launch the web browser | `keyboard-shortcuts` |
| Alt+Tab | Switch window on the current workspace | `xfwm-behavior` |
| Alt+F10 | Maximize or restore the active window | `xfwm-behavior` |
| Alt+F4 | Close the active window | `xfwm-behavior` (dispatched in the page, see below) |
| Meta+D | Show desktop on the current workspace | `xfwm-behavior` |
| Ctrl+Alt+Right | Next workspace | `xfwm-behavior` |
| Super+1 to Super+9 | Docklike launch or activate | `docklike` |
| Shift+F10, ContextMenu | Context menus of desktop, editor, terminal | `desktop-menu`, `editor-context`, `xfce-terminal` |
| F2, Delete, Shift+Delete, Ctrl+A, Ctrl+I | File Manager and desktop icon actions | `file-manager-bulk`, `desktop-bulk`, `desktop-icons` |
| Custom open-terminal, open-browser, open-settings, show-applications, window-maximize, window-minimize, window-cycle, window-close | Each command with its own chord | `keyboard-shortcuts` |
| `/general/enabled` off, rebinding a default command, reset | Shortcut switch and editing | `keyboard-shortcuts` |
| Binding capture, conflict refusal, browser-reserved keys, reset | Keyboard settings | `xfce-settings`, `xfconf` |

Known deviations:

| Deviation | Reason |
| --- | --- |
| Alt+F4 and Alt+Tab are normally taken by the host window manager or by Chromium before the page sees them; a trusted Alt+F4 closes the browser tab in headless Chromium, so the smoke dispatches it inside the page | Browsers reserve these keys; the custom close and cycle bindings can be set to other chords |
| Show desktop is Meta+D, upstream Ctrl+Alt+D | vibeOS default; Meta+D is still reserved on some host systems |
| PrintScreen (screenshot) is listed but has no action | No screen capture without a permission prompt |
| Bindings work only while the page has keyboard focus; no global grabs | Browser input model |
| No Alt+F1 to F3, Alt+F6 to F9, Alt+F11, Alt+F12, Alt+Space window menu or Ctrl+Alt+Left/Up/Down | Not implemented |

## Regressions fixed

### First pass

- `src/dom/desktop.ts`, focus handover: minimizing or closing the last window of a workspace gave
  `vo-active` to the topmost window of any workspace, and `src/dom/workspaces.ts` follows an
  activated window, so the desktop jumped back to that workspace. Focus now goes only to windows
  of the current workspace, like xfwm4 `src/focus.c`.
- `src/dom/desktop.ts`, Alt+Tab and show desktop: both included windows of other workspaces, so
  Alt+Tab could switch workspaces and Meta+D minimized windows the user could not see. Both now
  act on the current workspace, and show desktop restores windows bottom to top so the stacking
  order and the active window come back.
- `src/dom/desktop.ts`, Next Workspace: the `/commands/next-workspace` binding (Ctrl+Alt+Right)
  was listed in Keyboard settings but never dispatched. It now switches to the next workspace and
  wraps.
- `src/dom/desktop.ts`, resize: with pointer capture the pointer can leave the viewport, and a
  right or left edge resize then pushed the window past the desktop, while a bottom resize to
  full height moved the window up. The dragged edge now stops at the workarea border.

`tooling/smoke-xfwm-behavior.mjs` and `tooling/smoke-session-actions.mjs` were added for these
and for the previously untested window, workspace, shortcut and session behaviors.

### Second pass

- `src/dom/desktop.ts`, global bindings: the shortcut listener ran in the bubbling phase and
  skipped prevented events, so a focused terminal (xterm consumes Ctrl+Alt chords) swallowed
  Ctrl+Alt+T and every other binding. It now runs in the capture phase, like the global key
  grabs of xfsettingsd and xfwm4.
- `src/dom/sessionActions.ts`, `src/dom/desktop.ts`, `src/dom/docklike.ts`, lock screen: the
  lock and greeter overlays only covered the desktop. Ctrl+Alt+T and Ctrl+Alt+B opened windows
  behind the lock screen and Tab could reach the panel. The lock, greeter and power off screens
  now make the rest of the desktop `inert`, and the global bindings and Docklike Super+N do not
  run while the desktop is inert.
- `src/dom/desktop.ts`, `raise_on_click`: a click into a focusable control fired `focusin`,
  which raised the window again, so turning `raise_on_click` off had no effect inside apps.
  `focusin` now only activates a window that is not active yet.
- `src/dom/desktop.ts`, `focus_new`: an app that focuses its own input while opening took focus
  from the active window, so turning `focus_new` off had no effect. Keyboard focus now returns to
  the previously focused control until the new window is activated.
- `src/dom/desktop.ts`, keyboard focus: Alt+Tab, the taskbar and workspace switches changed the
  active window but left keyboard focus in the previous one, so typing went into an inactive
  window. Keyboard activation now moves focus to the window's last focused control, or drops it.
- `src/dom/fileManager.ts`: "Permanently deleted 1 Trash items" now reads "1 Trash item".

`tooling/smoke-keyboard-shortcuts.mjs` and `tooling/smoke-file-manager-trash.mjs` were added,
and `smoke-session-actions.mjs` and `smoke-xfwm-behavior.mjs` were extended for these and for
the Action Buttons countdown, Ctrl+Alt+B, the custom bindings and Empty Trash.
