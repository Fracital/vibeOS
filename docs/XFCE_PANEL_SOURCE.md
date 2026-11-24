# Applications Menu plugin source mapping

The vibeOS Panel Settings Applications Menu page follows the upstream
Xfce applicationsmenu plugin property names and dialog layout.
It is a browser reimplementation, not a native GTK plugin.

## Official upstream sources

- [applicationsmenu.c](https://github.com/xfce-mirror/xfce4-panel/blob/master/plugins/applicationsmenu/applicationsmenu.c): application menu plugin implementation, icon and properties.
- [applicationsmenu-dialog.glade](https://github.com/xfce-mirror/xfce4-panel/blob/master/plugins/applicationsmenu/applicationsmenu-dialog.glade): upstream Preferences dialog, including icon, title, and menu options.
- [Xfce default panel migration XML](https://github.com/xfce-mirror/xfce4-panel/blob/master/migrate/default.xml.in): panel plugin declarations.
- [Xfce 4.16 panel config](https://github.com/xfce-mirror/xfce4-panel-profiles/blob/master/data/layouts/xfce-4.16/config.txt): exact xfconf plugin-1 button-icon, button-title, show-button-title, show-generic-names, show-menu-icons and show-tooltips keys.
- [Directory Menu upstream source](https://github.com/xfce-mirror/xfce4-panel/blob/master/plugins/directorymenu/directorymenu.c): native `directory_menu_plugin_menu_load()` enumeration, filtering, sorting and nested folder menus, plus `directory_menu_plugin_create_new()`.
- [Panel window upstream source](https://github.com/xfce-mirror/xfce4-panel/blob/master/panel/panel-window.c): `AutohideBehavior` and `AutohideState`, `panel_window_set_autohide_behavior()`, `panel_window_size_allocate()`, `panel_window_screen_struts_edge()`, and panel length allocation.
- Local checkout `../xfce-demo/upstream/xfce4-panel`: `panel/panel-window.c` (`SnapPosition`, `panel_window_snap_edge_gravity()`, `panel_window_snap_position()`, struts, handles, window menu), `panel/panel-application.c` (panel creation and removal, plugin ids), `panel/panel-preferences-dialog.c` (panel selector, add and remove panel, Items tab), `panel/panel-item-dialog.c` (Add New Items), `libxfce4panel/xfce-panel-plugin.c` (plugin menu, remove confirmation, custom menu items), `plugins/launcher`, `plugins/tasklist`, `plugins/pager`, `plugins/actions`, `plugins/separator` and `plugins/showdesktop`.

## Live panel geometry and auto-hide

Every panel window is placed by `src/dom/panelPlugins.ts` from its
own `/panels/panel-N` properties with the geometry helpers in
`src/dom/xfceLayout.ts` (`panelRect()`, `panelSnapEdge()`,
`panelWorkarea()`). The default remains a 100% wide, 26-pixel top
panel. Length, row size, number of rows, mode and position are live.
A shorter panel snapped to a centre position (`p=9` or `p=10`) is
centred, as `panel_window_size_allocate_set_xy()` does.

The `/panels/panel-N/autohide-behavior` property (0 never, 1
intelligently, 2 always) gives three distinct visible behaviors per panel. Never keeps the
panel exposed and reserves its width/height from maximized
windows. Always retracts the panel to a three-pixel pointer reveal
strip (upstream `DEFAULT_AUTOHIDE_SIZE`) and does not reserve workarea space. Intelligently retracts
when a visible window actually overlaps the panel's screen area,
including maximized windows and ordinary windows moved onto the
same edge, but does not hide merely because a window has focus.
The overlap detector is updated from window geometry changes,
minimize/close operations, and panel/window size changes, and
it measures the panel's intended unhidden position rather than
its translated reveal strip to avoid feedback loops.
In both hiding modes,
hovering the reveal strip, keyboard focus inside the panel, or an
open Applications or panel context menu keeps its controls visible.
The strip works on all four edges; a floating panel retracts towards its
nearest screen edge. The
window-manager workarea now grows to the full viewport for
maximized windows when auto-hide is enabled. The fullscreen case
is not the same as changing window size under a native X11
window manager, but it removes the previously wasted invisible
panel strut.

These behaviors follow the relevant upstream code in
`panel/panel-window.c`: `AUTOHIDE_BEHAVIOR_NEVER`,
`AUTOHIDE_BEHAVIOR_INTELLIGENTLY`, and
`AUTOHIDE_BEHAVIOR_ALWAYS`; the upstream
`panel_window_screen_struts_edge()` explicitly disables window
struts for auto-hidden panels. The browser's CSS reveal strip is
an adaptation of upstream's separate autohide window, not the
original GTK event/window-manager implementation. Upstream
intelligent hide can also consider overlapping non-maximized
windows and monitor geometry, which remain incomplete.

`tooling/smoke-panel-behavior.mjs` exercises the actual desktop
in Chromium: normal versus maximized File Manager windows,
ordinary window edge overlaps and movement away, workarea
heights, focused controls, the real Applications
menu, 70% panel length, increased row size, both panel edges
and recovery after minimizing. Its test tab restores the
persisted Xfconf values. It does not claim complete panel
source or plugin ABI parity.

## Xfconf property mapping

The xfce4-panel channel defines these properties:

| Path beneath /plugins/plugin-1/ | Type | Browser default |
| --- | --- | --- |
| button-icon | string | applications-button.png |
| button-title | string | Applications |
| show-button-title | boolean | true |
| show-generic-names | boolean | false |
| show-menu-icons | boolean | true |
| show-tooltips | boolean | true |
| custom-menu | boolean | false |
| custom-menu-file | string | empty |

The fixed plugin-1 key mirrors the example upstream panel layout.
Real Xfce assigns plugin IDs dynamically. The default vibeOS button
artwork is intentionally preserved instead of using the Xfce logo.

The icon chooser exposes installed Tango images and a validated
custom image source. Custom icon values must be an allowed Tango PNG
path or HTTPS URL without credentials, fragment or control characters.
The browser still must load the image from its server; validation
does not guarantee that a remote HTTPS address returns an image.

Preferences store values through src/dom/xfconf.ts, and the page in
src/dom/xfceSettings.ts updates its preview immediately. The live
panel and menu DOM are in src/dom/desktop.ts and subscribe to these
Xfconf properties to update the Applications button and popup immediately.
Right-clicking the Applications button opens the upstream plugin menu,
whose Properties item opens this page. Menu generic
names require actual application metadata. A missing generic name
falls back to the regular label rather than inventing one. Several first-party apps now supply explicit `AppEntry.genericName` values, which the live panel and desktop Applications menus display when enabled.

## Multiple panels and plugin ids

The xfce4-panel channel now follows the upstream property tree:

| Path | Type | Meaning |
| --- | --- | --- |
| /panels | int array | panel ids, in order |
| /panels/panel-N/position | string | `p=SNAP;x=X;y=Y`, the `SnapPosition` enum and the panel centre |
| /panels/panel-N/mode | int | 0 horizontal, 1 vertical, 2 deskbar |
| /panels/panel-N/size, nrows, icon-size | int | row size (16 to 128), rows (1 to 6), 0 for automatic icons |
| /panels/panel-N/length, length-adjust | int, bool | length in percent, grow to fit plugins |
| /panels/panel-N/position-locked, enable-struts, keep-below | bool | lock, reserve space, stack below windows |
| /panels/panel-N/autohide-behavior | int | 0 never, 1 intelligently, 2 always |
| /panels/panel-N/enter-opacity, leave-opacity | int | 0 to 100 |
| /panels/panel-N/background-style, background-rgba, background-image | int, string, string | none, solid colour or image |
| /panels/panel-N/output-name, span-monitors | string, bool | output selection (one browser viewport) |
| /panels/panel-N/plugin-ids | int array | plugin ids on that panel, in order |
| /plugins/plugin-N | string | plugin type |
| /plugins/plugin-N/* | typed | per-type plugin properties validated against the plugin's type |

Defaults are upstream's `migrate/default.xml`: `/panels` is `[1, 2]`;
panel-1 is `p=6;x=0;y=0`, size 26, length 100, locked, with the
Applications Menu, Window Buttons, Workspace Switcher, Notification Area,
Clock and Action Buttons between separators; panel-2 is a bottom dock
(`p=10`, size 48, intelligent autohide) with Show Desktop, launchers for
the terminal, file manager, web browser and application finder, and the
Directory Menu. A layout saved with the Docklike Taskbar is reset to the
default once (`vibeos.xfconf.panel-layout.v2`); one made later is kept. Older
stored values migrate once on load: `position` top/bottom/left/right
becomes a `p=` string (left and right also switch to vertical mode),
autohide names become the enum, `locked` becomes `position-locked`,
`rows` becomes `nrows`, and a transparent or string background style
becomes the numeric style. The earlier `vibeos.panel.plugins.v1` item
list, a layout around the Docklike Taskbar, is deleted and gives way to
the default layout.

Matched upstream behavior:

- Several panels, each with its own window, handles, struts and autohide.
  Panel Preferences has the "Panel N" selector with "+" (Add a new panel)
  and "-" (Remove the currently selected panel). A new panel gets the
  smallest unused id, a floating position and size 48 like
  `panel_application_new_window()`. Removing asks "Are you sure you want
  to remove panel N?" with "The panel and plugin configurations will be
  permanently removed" and deletes the panel and its plugin trees. The
  last panel cannot be removed.
- Display tab: Mode (Horizontal, Vertical, Deskbar), Output, Lock panel,
  Reserve space on screen edges, Keep panel below windows, Automatically
  hide, Row size, Number of rows, Length and Automatically increase the
  length. Appearance tab: background style None (use system style),
  Solid color or Background image, colour, file, automatic or fixed icon
  size, and Enter and Leave opacity. Items tab: the panel's plugins with
  Add, Remove, Move up, Move down, Edit and About, using the upstream
  tooltips, "Internal name: type-id" row tooltips and the upstream remove
  confirmation.
- Snap positions: dragging an unlocked panel by either handle computes
  `panel_window_snap_edge_gravity()` with `SNAP_DISTANCE` 10 and stores
  the resulting `SnapPosition` with the panel centre. Edges follow
  `panel_window_screen_struts_edge()`: a horizontal panel at W or E or a
  vertical panel at N or S has no strut. All panel struts combine into
  one workarea that maximized windows, window placement, snapping and
  desktop icons respect. Arrow keys on a focused handle attach the panel
  to an edge.
- Automatic icon size follows `xfce_panel_plugin_get_icon_size()`.
- Panel window menu (right-click on a handle or empty panel space):
  "Panel", Add New Items..., Panel Preferences..., Lock Panel (check),
  Log Out, Help, About. Plugin menu: plugin name, custom plugin items,
  Properties (configurable plugins only), About, Move, Remove, and a
  Panel submenu with Add New Items..., Panel Preferences..., Log Out,
  Help and About. Remove asks "Are you sure that you want to remove
  "NAME"?" with "Removing the item from the panel also means its
  configuration will be lost." Move picks the plugin up and drops it
  before or after another plugin on any panel; Escape cancels.
- Add New Items: every plugin with its .desktop name and comment, a
  Search field, Help, Add and Close; unique plugins already present are
  insensitive; double-click or Enter adds to the target panel.
- Plugin ids come from the smallest free id, as
  `panel_module_factory_get_unique_id()` does; the Applications Menu keeps
  id 1 because its properties are the fixed plugin-1 keys.

Internal plugins with real behavior (`src/dom/panelBuiltins.ts`):

- Launcher: items are application menu entries or http(s) hyperlinks.
  The first item is the panel button, the arrow opens the rest, and
  Properties has General (Add one or more existing items, Add a new
  hyperlink, Remove with "If you delete an item, it will be permanently
  removed", Move up and down) and Advanced (Disable tooltips, Show label
  instead of icon, Show last used item in panel, Arrow button position).
- Window Buttons: one button per window with labels, flat buttons, handle,
  tooltips, the five sorting orders, grouping, middle click (Nothing,
  Close Window, Minimize Window), restore to current workspace,
  wireframes, mouse wheel switching, all workspaces and only minimized
  filters, and a window menu that can move a window to another workspace.
- Workspace Switcher: buttons or miniature view of the xfwm4
  `/general/workspace_count` workspaces, rows, numbering, mouse wheel
  switching and wrapping. Its menu adds "Workspace Settings...", which
  edits the workspace count. `src/dom/workspaces.ts` hides windows of
  other workspaces, keeps sticky windows on every workspace, and follows
  a window that is activated on another workspace.
- Action Buttons: Action Buttons or Session Menu appearance, Full Name,
  Username, User ID or Custom title, confirmation with the upstream
  30 second countdown texts, and the Actions list with Visible flags and
  ordering. Log Out, Lock Screen, Restart and Shut Down run through
  `src/dom/sessionActions.ts`; the panel's Log Out item opens the same
  logout dialog. Logging out closes every window first and stops if a
  window refuses to close.
- Separator (Transparent, Separator, Handle, Dots, Expand) and Show
  Desktop (Show on mouse hover, Show tooltip) with properties dialogs.

`tooling/smoke-multipanel.mjs` drives this with trusted CDP mouse and
keyboard input: it adds panel 1 from Panel Preferences, sets Deskbar
mode and the left edge, adds a Launcher and a Workspace Switcher through
Add New Items, fills the launcher from its Properties dialog and starts
it, uses two workspaces, drags the panel to the right edge and back,
checks a maximized window against both struts, reloads, then removes the
panel and verifies panel-0 values, plugins and geometry are unchanged.

Remaining deviations from upstream:

- Plugins are DOM reimplementations in one page, not GModule or external
  plugin processes; there is no plugin ABI, D-Bus or kiosk mode.
- Applications Menu, Docklike Taskbar, Clock and Directory Menu exist
  once each (one DOM instance), so a second copy is refused. Clock has no
  properties dialog. Applications Menu, Directory Menu and Docklike open
  their tabs in Panel Preferences, which keeps its extra Applications Menu
  and Directory Menu tabs and a "Panel position" edge selector.
- Launcher items are .desktop files of the applications folder
  (`src/dom/appRegistry.ts`) or hyperlinks; "Add a new empty item" and
  the desktop item editor are absent.
- Window Buttons has no "New Instance" middle-click action and no
  drag-and-drop ordering; Notification Area, Status Tray and other
  external plugins are not provided.
- Switch User, Suspend, Hibernate and Hybrid Sleep are shown as
  unavailable in the browser session.
- There is one output (the browser viewport); Output offers Automatic and
  Primary, and span-monitors has no effect. Struts reserve the whole edge
  rather than a partial strut, and `background-rgba` is stored as a hex
  string rather than a double array.
- Upstream intelligent hiding also reacts to the active window state and
  monitor geometry; vibeOS reacts to visible window overlap.

## Directory Menu source parity and remaining gaps

`src/dom/directoryMenu.ts` adapts the upstream
`plugins/directorymenu/directorymenu.c` source behavior to the real
vibeOS Dusk guest filesystem. The Directory Menu can be added through
Add New Items, removed from its plugin menu and moved like other plugins.
Its button and recursively nested popups are actual DOM controls, not
static previews. The original three-item panel is unchanged by default.
Right-clicking the Directory Menu button opens its own Properties tab.

The menu uses real `readdir` and `stat` operations. The default menu
shows folders and hides dotfiles, just like the upstream
`hidden-files = FALSE` and empty `file-pattern` behavior. The
configuration exposes the upstream concepts `base-directory`,
`icon-name`, `hidden-files`, `file-pattern`, `sort-mode`, `sort-reversed`,
`open-folder`, `open-in-terminal`, `new-folder`, and `new-document`.
It persists under `vibeos.panel.directorymenu.v1` with type and path
validation. The icon chooser offers installed Tango choices and safe
HTTPS image URLs, with live preview on the panel button. Pattern
matching supports `*` and `?` and multiple
patterns separated by commas or semicolons. The browser supports name,
modification-date and size sort modes.

Open Folder launches the real File Manager at the selected guest path.
Open in Terminal starts a genuine Dusk PTY with that working directory.
Create Folder and Create Text Document mutate the actual persistent
guest filesystem with validated names and refuse collisions. Files
matching a configured filter open in File Manager's text preview, or
Properties for unsupported binaries. Keyboard arrows, Escape and
click-outside dismissal work for nested menus. File enumeration is
bounded to avoid blocking the desktop on very large folders. The
dedicated `tooling/smoke-directory-menu.mjs` Chromium test exercises
real nested file contents, terminal `pwd`, real folder and text file
creation, hidden files, multiple filters, icon selection, invalid
setting rejection, persistence and restoration of temporary guest
storage and browser preferences.

This is an adaptation of the upstream UX, **not the compiled upstream
GTK Directory Menu plugin**. It does not support launching arbitrary
`.desktop` applications, remote GIO/GVfs mounts, per-plugin independent
Directory Menu instances, or XFCE Panel's native GModule ABI.

Panel locking follows the
[official Xfce panel changelog](https://www.xfce.org/download/changelogs/4.8pre1):
a locked panel keeps its position and hides its drag handles. Lock Panel
in the panel window menu and Lock panel in Panel Preferences toggle
`/panels/panel-N/position-locked`.

Native Xfce uses Garcon and a freedesktop menu parser. The browser
desktop has no such parser, so custom-menu is disabled and any
attempt to enable it is rejected by the Xfconf validator. The
custom-menu-file property remains empty.

The existing Settings Manager page name **About vibeOS** is retained.
