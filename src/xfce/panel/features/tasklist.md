# Window Buttons (tasklist) features

Area tasklist, 2026-11-28. Upstream paths are under xfce4-panel e801d6e2; JS paths are under src/xfce/panel. Tests are in tasklist.test.mjs. "X11 only" rows are compiled out of the wasm build (no ENABLE_X11) or forced off by WINDOWING_IS_X11 () = FALSE.

## xfconf properties (/plugins/plugin-N/...)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| show-labels (bool, TRUE) | plugins/tasklist/tasklist-widget.c:556 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.setShowLabels | works | non-X11 forces all workspaces, no workspace switching and no wireframes |
| grouping (bool, FALSE) | plugins/tasklist/tasklist-widget.c:521 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.setGrouping | works | grouping makes one group button for an application with two visible windows |
| include-all-workspaces (bool, FALSE; always TRUE off X11) | plugins/tasklist/tasklist-widget.c:847 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.setProperty | works | non-X11 forces all workspaces, no workspace switching and no wireframes |
| monitors-to-include (string, "all"; "panel-monitor", "monitor-N", connector) | plugins/tasklist/tasklist-widget.c:535, 2603 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.setMonitorsToInclude/findMyMonitor | works | none (vibeOS has one monitor, so filtering never applies) |
| include-all-monitors migration to monitors-to-include | plugins/tasklist/tasklist.c:153 | plugins/tasklist/tasklist.ts:TasklistPlugin.construct | works | none |
| flat-buttons (bool, FALSE) | plugins/tasklist/tasklist-widget.c:542 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.setButtonRelief | works | an urgent window blinks seventeen times, keeps the highlight and blocks autohide meanwhile |
| switch-workspace-on-unminimize (bool; always FALSE off X11) | plugins/tasklist/tasklist-widget.c:864 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.setProperty | excluded | non-X11 forces all workspaces, no workspace switching and no wireframes |
| show-only-minimized (bool, FALSE) | plugins/tasklist/tasklist-widget.c:563 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.setShowOnlyMinimized | works | labels decorate or dim minimized windows and only-minimized filters them |
| show-wireframes (bool; always FALSE off X11) | plugins/tasklist/tasklist-widget.c:872 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.setShowWireframes | excluded | non-X11 forces all workspaces, no workspace switching and no wireframes |
| show-handle (bool, TRUE) | plugins/tasklist/tasklist.c:111 | plugins/tasklist/tasklist.view.ts:TasklistView.update | works | tasklist handle reserves eight logical pixels and draws the three upstream no-AA strokes |
| show-tooltips (bool, TRUE) | plugins/tasklist/tasklist-widget.c:2364, 2901 | plugins/tasklist/tasklist.view.ts:TasklistView.applyChild/proxyMenuItem | works | none (view) |
| sort-order (uint 0-4, 1) | plugins/tasklist/tasklist-widget.c:591, 2663 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonCompare | works | group timestamp order sorts by application name, then insertion, with workspaces first |
| window-scrolling (bool, TRUE) | plugins/tasklist/tasklist-widget.c:1419 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.scrollEvent | works | scrolling walks the visible buttons and wraps once when asked |
| wrap-windows (bool, FALSE; no dialog control) | plugins/tasklist/tasklist-widget.c:1417 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.scrollEvent | works | scrolling walks the visible buttons and wraps once when asked |
| include-all-blinking (bool, TRUE; no dialog control) | plugins/tasklist/tasklist-widget.c:2651, 3005 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonVisible/buttonStateChanged | works | an urgent window blinks seventeen times, keeps the highlight and blocks autohide meanwhile |
| middle-click (uint 0-3, 0: nothing, close, minimize, new instance) | plugins/tasklist/tasklist-widget.c:3367, 4260 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonButtonReleaseEvent/groupButtonButtonReleaseEvent | works | middle click closes, minimizes or starts a new instance |
| label-decorations (bool, FALSE; no dialog control) | plugins/tasklist/tasklist-widget.c:2907 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonNameChanged | works | labels decorate or dim minimized windows and only-minimized filters them |
| theme style properties max-button-length, min-button-length, max-button-size, ellipsize-mode, minimized-icon-lucency, menu-max-width-chars | plugins/tasklist/tasklist-widget.c:637 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.styleUpdated | missing (defaults only; vgtk exposes no widget style properties) | layout requests lengths and sends the least recently focused windows to the overflow menu |

## Buttons and pointer

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| one button per window, skip-taskbar windows watched and left out | plugins/tasklist/tasklist-widget.c:1947, 2078 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.windowAdded/skippedWindowsStateChanged | works | skip-taskbar windows are watched and join when the hint goes away |
| left click activates, minimizes the active window, switches workspace for a window elsewhere | plugins/tasklist/tasklist-widget.c:3539 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonActivate | works | activation minimizes the active window and switches to the workspace of another |
| right click: window action menu with Launch New Instance prepended | plugins/tasklist/tasklist-widget.c:3324 | plugins/tasklist/tasklist.view.ts:TasklistView.buttonButtonPressEvent | works | window actions use the Broadway capabilities |
| control click (button 1 or 3) opens the plugin menu | plugins/tasklist/tasklist-widget.c:3315, libxfce4panel/xfce-panel-plugin.c:1054 | plugins/tasklist/tasklist.view.ts:TasklistView.forwardToPlugin, panel.view.ts contextmenu listener | works | none (view) |
| right click on the empty tasklist area opens the plugin menu | libxfce4panel/xfce-panel-plugin.c:1054 | panel.view.ts plugin contextmenu listener | works | none (view) |
| mouse wheel switches windows | plugins/tasklist/tasklist-widget.c:1410 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.scrollEvent, tasklist.view.ts wheel listener | works | scrolling walks the visible buttons and wraps once when asked |
| active window button pressed in | plugins/tasklist/tasklist-widget.c:1840 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.activeWindowChanged | works | grouping makes one group button for an application with two visible windows |
| minimized label dimmed (opacity 0.75) or decorated [name], shaded =name= | plugins/tasklist/tasklist-widget.c:2888 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonNameChanged | works | labels decorate or dim minimized windows and only-minimized filters them |
| minimized icon at 50% opacity | plugins/tasklist/tasklist-widget.c:2856 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonIconChanged, tasklist.view.ts:TasklistView.applyChild | works | labels decorate or dim minimized windows and only-minimized filters them |
| icon size from panel icon size, size, rows and max-button-size | plugins/tasklist/tasklist-widget.c:2830 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.iconSizeFor | works | none |
| window icon: published icon, desktop Icon, fallback window-maximize-symbolic | libxfce4windowing xfw-window-broadway.c:291 | plugins/tasklist/tasklist-xfw.ts:XfwWindow.getIcon, tasklist.ts:TasklistPlugin.resolveIcon | works | none |
| urgent window blinks (500 ms, 17 toggles of suggested-action, normal relief, autohide blocked) | libxfce4panel/xfce-arrow-button.c:471, 604 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.setBlinking | works | an urgent window blinks seventeen times, keeps the highlight and blocks autohide meanwhile |
| tooltip is the window title | plugins/tasklist/tasklist-widget.c:2901 | plugins/tasklist/tasklist.view.ts:TasklistView.applyChild | works | none (view) |
| deskbar, vertical (label rotated 270) and horizontal modes, nrows | plugins/tasklist/tasklist-widget.c:4893, 1073 | plugins/tasklist/tasklist-layout.ts:sizeAllocate, tasklist.view.ts:TasklistView.applyChild | works | layout requests lengths and sends the least recently focused windows to the overflow menu |
| right-to-left layout | plugins/tasklist/tasklist-widget.c:1311 | plugins/tasklist/tasklist-layout.ts:sizeAllocate (rtl) | works | none |
| handle, 8 px, three strokes at 50% alpha | plugins/tasklist/tasklist.c:289 | plugins/tasklist/tasklist-handle.ts:tasklistHandleRects | works | tasklist handle reserves eight logical pixels and draws the three upstream no-AA strokes |
| wireframe of the window on hover | plugins/tasklist/tasklist-widget.c:2444 | none | excluded (X11 only) | none |
| taskbar button geometry for minimize animations | plugins/tasklist/tasklist-widget.c:2128 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.updateIconGeometries | excluded (unsupported on Broadway) | none |

## Grouping, overflow and drag and drop

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| group button for two or more visible windows of an application | plugins/tasklist/tasklist-widget.c:4495 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonChildVisibleChanged | works | grouping makes one group button for an application with two visible windows |
| group window count circle | plugins/tasklist/tasklist-widget.c:4084 | plugins/tasklist/tasklist.view.ts:TasklistView.groupButtonButtonDraw | works | none (view) |
| group left click: menu of its windows; right click: windows with action submenus | plugins/tasklist/tasklist-widget.c:3968, 4223 | plugins/tasklist/tasklist.view.ts:TasklistView.groupButtonMenu | works | none (view) |
| group menu Minimize All, Unminimize All, Maximize All, Unmaximize All, Close All | plugins/tasklist/tasklist-widget.c:4001 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonMenu*All | works | group menu actions act on the visible group windows |
| group middle click: close all, minimize all, new instance | plugins/tasklist/tasklist-widget.c:4260 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonButtonReleaseEvent | works | group menu actions act on the visible group windows |
| menu items bold italic for the active window, bold for urgent | plugins/tasklist/tasklist-widget.c:3469 | plugins/tasklist/tasklist-menu.ts:proxyMenuItemMarkup | works | window actions use the Broadway capabilities |
| middle click on a group menu item closes it and pops the menu down | plugins/tasklist/tasklist-widget.c:3375, 3951 | plugins/tasklist/tasklist.view.ts:TasklistView.proxyMenuItem | works | none (view) |
| overflow arrow and menu for the least recently focused windows | plugins/tasklist/tasklist-widget.c:1073, 1630 | plugins/tasklist/tasklist-layout.ts:sizeLayout, tasklist.view.ts:TasklistView.arrowButtonToggled | works | layout requests lengths and sends the least recently focused windows to the overflow menu |
| drag a button to reorder (sort order "None, allow drag-and-drop") | plugins/tasklist/tasklist-widget.c:3710 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonDragDataReceived | works | drag and drop reorders only in the drag-and-drop sort order |
| drag a button to the pager (application/x-wnck-window-id) | plugins/tasklist/tasklist-widget.c:305, 3666 | plugins/tasklist/tasklist.view.ts:TasklistView.childNew (dragSourceSet) | works | none (the pager side belongs to the pager area) |
| drag icon is the window icon | plugins/tasklist/tasklist-widget.c:3686 | plugins/tasklist/tasklist.view.ts:TasklistView.buttonDragBegin | works | none (view) |
| a foreign drag held over a button for 500 ms activates the window | plugins/tasklist/tasklist-widget.c:2227, 2260 | plugins/tasklist/tasklist.view.ts:TasklistView.childDragMotion | works | none (view) |
| a drag from a button blocks autohide | plugins/tasklist/tasklist-widget.c:2320 | plugins/tasklist/tasklist.view.ts:TasklistView.childNew | works | none (view) |

## Window action menu (libxfce4windowingui xfw-window-action-menu.c on Broadway)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| Minimize / Unminimize | xfw-window-action-menu.c:205, 522 | xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu, xfw-window-action-menu.ts:xfwWindowActionMenuUpdate, tasklist-widget.ts:TasklistWidget.windowAction | works | window actions use the Broadway capabilities |
| Maximize / Unmaximize (insensitive while minimized) | xfw-window-action-menu.c:212, 527 | xfw/xfw-window-action-menu.ts:xfwWindowActionMenuUpdate | works | window actions use the Broadway capabilities |
| Move, Resize (insensitive: Broadway never sets CAN_MOVE or CAN_RESIZE) | xfw-window-action-menu.c:219, xfw-window-broadway.c:358 | xfw/xfw-window-action-menu.ts:xfwWindowActionMenuUpdate | works | window actions use the Broadway capabilities |
| Always on Top (insensitive: no stacking layers) | xfw-window-action-menu.c:232, xfw-window-broadway.c:470 | xfw/xfw-window-action-menu.ts:xfwWindowActionMenuUpdate | works | window actions use the Broadway capabilities |
| Always on Visible Workspace / Only on This Workspace (insensitive: no CAN_CHANGE_WORKSPACE) | xfw-window-action-menu.c:237 | xfw/xfw-window-action-menu.ts:xfwWindowActionMenuUpdate | works | window actions use the Broadway capabilities |
| Move to Workspace Left/Right/Up/Down (hidden: the dummy workspace has no neighbors) | xfw-window-action-menu.c:247, 554 | xfw/xfw-window-action-menu.ts:xfwWindowActionMenuUpdate, TasklistWidget.actionMenuWorkspaces | works | window actions use the Broadway capabilities |
| Move to Another Workspace submenu (hidden without CAN_CHANGE_WORKSPACE) | xfw-window-action-menu.c:283, 434 | xfw/xfw-window-action-menu.ts:xfwWindowActionMenuMoveSubmenu, workspaceItemLabel | works | window actions use the Broadway capabilities |
| Close | xfw-window-action-menu.c:292 | xfw/xfw-window-action-menu.ts:xfwWindowActionMenuActivate | works | window actions use the Broadway capabilities |
| Launch New Instance (/proc/PID/exe of the window's process) | plugins/tasklist/tasklist-widget.c:3188, 3234 | plugins/tasklist/tasklist.ts:TasklistPlugin.instancePath, tasklist.view.ts:TasklistView.addLaunchNewInstanceItem | works | middle click closes, minimizes or starts a new instance |
| error dialog "Unable to start new instance of '%s'" | plugins/tasklist/tasklist-widget.c:3224 | plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonStartNewInstanceClicked, plugin-error message | works | middle click closes, minimizes or starts a new instance |
| mnemonics in menu labels | xfw-window-action-menu.c:427 | xfw/xfw-window-action-menu.ts:stripMnemonic | missing (labels are stripped; the vgtk use-underline menu item property was still being added when this was written) | window actions use the Broadway capabilities |

## Properties dialog (common/resources/tasklist-dialog.glade)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| Appearance: Show button labels, Show flat buttons, Show handle, Show tooltips | tasklist-dialog.glade:151-200, tasklist.c:258 | plugin-properties.view.ts:PluginPropertiesView (tasklist) | works | none (view) |
| Sorting order combo (5 entries) | tasklist-dialog.glade:36, 234 | plugin-properties.view.ts:PluginPropertiesView (tasklist) | works | none (view) |
| Behaviour: Middle click action combo (4 entries) | tasklist-dialog.glade:16, 318 | plugin-properties.view.ts:PluginPropertiesView (tasklist) | works | none (view) |
| Group windows by application, Switch windows using the mouse wheel | tasklist-dialog.glade:343, 391 | plugin-properties.view.ts:PluginPropertiesView (tasklist) | works | none (view) |
| Restore minimized windows to current workspace, Draw window frame when hovering, Show windows from all workspaces | tasklist-dialog.glade:359, 375, 446; tasklist.c:271 | none | excluded (hidden off X11) | none |
| Show windows from: all monitors, panel's monitor | tasklist-dialog.glade:481, tasklist-widget.c:5027 | plugin-properties.view.ts:PluginPropertiesView (tasklist) | works | none (view) |
| Show windows from: one row per monitor when there is more than one | common/panel-utils.c:408 | none | missing (the dialog has no monitor list) | none |
| Show only minimized windows | tasklist-dialog.glade:506 | plugin-properties.view.ts:PluginPropertiesView (tasklist) | works | none (view) |
| Help and Close buttons | tasklist-dialog.glade:85, 101 | plugin-properties.view.ts:PluginPropertiesView | works | none (view) |

## Desktop file (tasklist.desktop.in.in)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| Name "Window Buttons", Comment "Switch between open windows using buttons", Icon org.xfce.panel.tasklist, internal module tasklist | plugins/tasklist/tasklist.desktop.in.in:3 | panel-module-factory.ts (tasklist.desktop), plugin-properties.view.ts:pluginTitles | works | none |
