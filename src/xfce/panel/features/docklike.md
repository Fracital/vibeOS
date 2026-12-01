# Docklike Taskbar (xfce4-docklike-plugin 0.5.1)

Upstream paths are under `plugins/xfce4-docklike-plugin-0.5.1/src/`. JS paths are under
`src/xfce/panel/plugins/docklike/`. Tests are `src/xfce/panel/docklike-model.test.mjs` (M) and
`src/xfce/panel/docklike-plugin.test.mjs` (P).

The wasm panel runs Docklike as an external plugin: wrapper-2.0.wasm links its objects
(build-xfce-panel-wasm.sh step 3b) and talks to the panel over the external plugin protocol, because
Docklike is GPL-3.0-or-later and the xfce4-panel module is shared with GPL-2.0-only xfce4-notifyd. The
JS port runs it in-process: the panel worker owns `DocklikePlugin` and the panel view owns
`DocklikeView`, with no wrapper, plug or socket. That path turns on when `docklike` is added to
`panel-module-static.ts` jsStaticPlugins and `panel-module.ts` implementedPluginNames; until then the
external host (panel-plugin-external-host.ts) runs the wasm Docklike in wrapper-2.0, and the worker's
docklike branch is skipped for a plugin the external host resolved. The core and external tests use
docklike as their external module (core.test.mjs:124, external.test.mjs:77), so the switch is left to
the panel-port session.

The wasm build has no ENABLE_X11 and no ENABLE_WAYLAND (`-Dx11=disabled -Dwayland=disabled`), so
Hotkeys.cpp is not compiled, previews never draw, and the dialog hides the X11-only controls.

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| Runs in-process, not through wrapper-2.0 | register.c:22, build-xfce-panel-wasm.sh:56 | panel.worker.ts docklike branch, panel.view.ts docklike branch | missing (wired, not switched on: needs the two module lists) | P: groups |
| Add New Items entry "Docklike Taskbar" | docklike.desktop.in:1 | panel-module-factory.ts desktop table | works (as the external module) | none (factory data) |
| Plugin rc file `$XDG_CONFIG_HOME/xfce4/panel/docklike-<id>.rc`, group `user` | Settings.cpp:58 | settings.ts:Settings.init | works | M: Settings::init |
| Default rc from `XDG_CONFIG_HOME`/`XDG_CONFIG_DIRS` `xfce4/panel/docklike.rc` | Settings.cpp:68 | settings.ts:resourceLookupConfig | works | M: Settings::init |
| Saved file drops comments (G_KEY_FILE_NONE), groups split by an empty line | Settings.cpp:304 | keyfile.ts:KeyFile.toData | works | M: key file |
| rc key `pinned` (string list, default empty; `/path/x.desktop` read as `x`) | Settings.cpp:233 | settings.ts:Settings.init, readPinned, writePinned | works | M: pinned list, Settings::init |
| rc key `userSetIds` / `userSetPaths` (string lists, resized to the paths) | Settings.cpp:254 | settings.ts:Settings.init | works | none |
| rc key `showPreviews` (bool, false) | Settings.cpp:76 | settings.ts:Settings.init | works (no thumbnails, X11 only) | none |
| rc key `showWindowCount` (bool, false) | Settings.cpp:86 | settings.ts:Settings.init, group.ts:Group.updateStyle | works | P: window events |
| rc key `middleButtonBehavior` (int, 0 close all, 1 launch, 2 nothing) | Settings.cpp:94, Group.cpp:966 | group.ts:Group.onButtonRelease | works | P: click behaviors |
| rc key `indicatorOrientation` (int, 0 automatic .. 4 left) | Settings.cpp:100, Group.cpp:376 | group.ts:groupIndicator | works | M: onDraw |
| rc key `forceIconSize` (bool, false) | Settings.cpp:108 | dock.ts:Dock.onPanelResize | works | P: icon size |
| rc key `iconSize` (int, clamped 16-128, so 16 when unset) | Settings.cpp:116 | settings.ts:Settings.init | works | M: Settings::init, P: icon size |
| rc key `indicatorStyle` / `inactiveIndicatorStyle` (int, 0 bars .. 5 none) | Settings.cpp:130, Settings.cpp:138 | group.ts:groupIndicator | works | M: onDraw |
| rc key `indicatorColorFromTheme` (bool, false) | Settings.cpp:146 | group.ts:groupIndicator, docklike.view.ts:DocklikeView.themeColor | works (panel text color for the menu color) | M: onDraw |
| rc key `indicatorColor` (rgba, `rgb(53,132,228)`) | Settings.cpp:155 | settings.ts, rgba.ts:rgbaParse | works (named colors read as invalid) | M: Settings::init, rgba |
| rc key `inactiveColor` (rgba, `rgb(51,209,122)`) | Settings.cpp:173 | settings.ts, rgba.ts:rgbaToString | works | M: Settings::init |
| rc key `noWindowsListIfSingle` (bool, false) | Settings.cpp:191 | group.ts:Group.updateStyle, group-menu.ts:menuThreshold | works | M: group menu |
| rc key `onlyDisplayVisible` (bool, false) | Settings.cpp:197, GroupWindow.cpp:150 | group-window.ts:GroupWindow.updateState | works (Broadway has one dummy workspace, the platform has real ones) | P: filters |
| rc key `onlyDisplayScreen` (bool, false) | Settings.cpp:203, GroupWindow.cpp:163 | group-window.ts:GroupWindow.updateState | works | P: filters |
| rc keys `keyComboActive` / `keyAloneActive` (bool, false) | Settings.cpp:209, Settings.cpp:220 | settings.ts:Settings.init | works (stored only; Hotkeys not compiled) | none |
| hidden rc keys `dockSize`, `previewScale`, `previewSleep` | Settings.cpp:274-290 | settings.ts, dock.ts:Dock.init | works | none |
| Pinned launchers shown even without windows | Dock.cpp:95, Group.cpp:199 | dock.ts:Dock.drawGroups | works | P: groups |
| Running windows grouped by app id (WMClass, id, Name, Exec, first word, user-set, aliases) | AppInfos.cpp:272, Xfw.cpp:45 | app-infos.ts:AppInfos.search, xfw.ts:Xfw.getGroupNameSys | works | P: AppInfos matching |
| Unmatched windows each get their own group | AppInfos.cpp:331, Dock.cpp:44 | app-infos.ts:AppInfos.search, dock.ts:Dock.prepareGroup | works | P: groups |
| Desktop file list from garcon in ftw preorder, GIO load checks | AppInfos.cpp:81, AppInfos.cpp:186 | app-infos.ts:AppInfos.loadXDGDirectories, newFromFilename | works (garcon omits Hidden=true files) | P: AppInfos matching |
| Desktop files reloaded on change, then redraw | AppInfos.cpp:224 | app-infos.ts:AppInfos.init (garcon.subscribe) | works | none |
| Button tooltip: app name without windows or with one window under noWindowsListIfSingle | Group.cpp:795 | group.ts:Group.updateStyle | works | P: groups |
| Window count label `<b>N</b>` for more than 2 windows | Group.cpp:802 | group.ts:Group.updateStyle, docklike.view.ts:DockGroupView.update | works | P: window events |
| Indicator styles Bars, Dots, Rectangles, Ciliora, Circles, None | Group.cpp:401 | group.ts:groupIndicator, docklike.view.ts:paintIndicator | works | M: onDraw |
| Indicator orientation automatic from panel mode and screen position | Group.cpp:376 | group.ts:groupIndicator | works | M: onDraw |
| Active and inactive indicator colors | Group.cpp:356 | group.ts:groupIndicator | works | M: onDraw |
| Primary click: activate (inactive) or minimize all (active) | Group.cpp:988 | group.ts:Group.onButtonRelease | works | P: click behaviors |
| Primary click on a pinned group without windows, or Shift+click: launch | Group.cpp:986 | group.ts:Group.onButtonRelease | works | P: click behaviors |
| Middle click: close all / launch new / nothing | Group.cpp:966 | group.ts:Group.onButtonRelease | works | P: click behaviors |
| Scroll on a button or the window list cycles windows | Group.cpp:119, Group.cpp:276, GroupMenu.cpp:103 | group.ts:Group.scrollWindows, docklike.view.ts:DockGroupView.scroll | works | P: click behaviors |
| Hover window list after 90 ms, hidden by pointer distance (200 px, 10 px less per 40 ms) | Group.cpp:49, Group.cpp:62 | docklike.view.ts:DockGroupView, DockGroupMenuView | works | M: group menu (geometry) |
| Window list position (xfce_panel_plugin_position_widget, centered on the button) | GroupMenu.cpp:166, GroupMenu.cpp:182 | group-menu.ts:positionWidget, updatePosition | works | M: group menu |
| Window list rows: icon, title (bold active, italic minimized), close button | GroupMenuItem.cpp:41, GroupMenuItem.cpp:137 | group-menu-item.ts, docklike.view.ts:DockMenuItemView | works | P: window events |
| Window list order: newest first (gtk_box_pack_end) | GroupMenu.cpp:130 | group-menu.ts:GroupMenu.drawOrder | works | P: window events |
| Window list row click activates, drag over with button 1 activates | GroupMenuItem.cpp:85, GroupMenuItem.cpp:107 | docklike.view.ts:DockMenuItemView | works | none (view) |
| Window list row right click: window action menu (Minimize, Maximize, Move, Resize, Always on Top, workspaces, Close) | GroupMenuItem.cpp:89 | docklike.view.ts:DockGroupView.windowMenu (xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu), docklike.ts:event('window-action') | works (Broadway capabilities: a minimized window no longer maximizes, as xfw_window_broadway_set_maximized refuses it) | P: window events |
| Window previews | GroupMenuItem.cpp:174 | group-menu-item.ts:GroupMenuItem.updatePreview | excluded (ENABLE_X11 only) | none |
| Horizontal window list when showPreviews on a horizontal panel | GroupMenu.cpp:172 | group-menu.ts:menuOrientation | works | M: group menu |
| Context menu: Pin to Dock / Pinned to Dock (check) | Group.cpp:860 | group.ts:Group.buildContextMenu, Group.pinToggled | works | P: pin and reorder |
| Context menu: Edit Launcher... (xfce-desktop-item-edit) | Group.cpp:872 | app-infos.ts:AppInfo.edit | works | P: click behaviors |
| Context menu: desktop actions | Group.cpp:881 | app-infos.ts:AppInfo.launchAction | works | P: click behaviors, groups |
| Context menu: Close All | Group.cpp:899 | group.ts:Group.closeAll | works | P: groups |
| Context menu: Remove (pinned, no launcher) | Group.cpp:913 | group.ts:Group.removePinned | works | P: pin and reorder |
| Context menu: Select Launcher... (*.desktop chooser, userSetIds/Paths) | Group.cpp:926, AppInfos.cpp:334 | docklike.view.ts:DocklikeView.selectLauncher, app-infos.ts:AppInfos.selectLauncher | works (no shortcut folders) | none |
| Context menu: Create Launcher... (xfce-desktop-item-edit --create-new) | Group.cpp:935, AppInfos.cpp:379 | app-infos.ts:AppInfos.createLauncher | works | none |
| Drag to reorder (Ctrl+press starts, Ctrl during motion cancels), pinned order saved | Group.cpp:97, Dock.cpp:58 | docklike.view.ts:DocklikeView.beginDrag, dock.ts:Dock.moveButton | works (Ctrl+primary opens the panel menu first, as in the wrapper) | P: pin and reorder |
| Foreign drag over a button activates its top window and opens the list | Group.cpp:1016 | group.ts:Group.onForeignDragMotion | works | none (view) |
| Icon size from the panel size (<=20, 28, 38, 41, else 0.8) | Dock.cpp:184 | dock.ts:Dock.onPanelResize | works | P: icon size |
| Button spacing panel size / 10, box orientation follows the panel | Dock.cpp:189, Dock.cpp:210 | dock.ts | works | P: groups, icon size |
| Panel menu Properties opens the settings dialog | Plugin.cpp:53 | panel.view.ts openProperties, docklike.view.ts:DocklikeView.configure | works | none (view) |
| Panel menu About | Plugin.cpp:54, Plugin.cpp:97 | panel.view.ts menuShowAbout, docklike.view.ts:DocklikeView.about, vgtk-panel/xfce-panel-convenience.view.ts:gtkShowAboutDialog | works (vgtk GtkAboutDialog; the GPL-3.0 license-type line is missing, vgtk ports no GTK_LICENSE_* types) | none (view) |
| Remote events `settings` and `about` (xfce4-panel --plugin-event=docklike:settings) | Plugin.cpp:117 | panel.worker.ts pluginRemoteEvent, panel.view.ts docklike-dialog | works | none |
| Dialog: Don't show the window list for a single window | _dialogs.ui:95 | settings-dialog.view.ts | works | none (view) |
| Dialog: Only show applications on the current workspace | _dialogs.ui:110, SettingsDialog.cpp:101 | settings-dialog.view.ts | excluded (hidden without X11, as in wasm) | none |
| Dialog: Only show applications on the current display | _dialogs.ui:125 | settings-dialog.view.ts, docklike.ts:setSetting | works | P: filters |
| Dialog: Show preview thumbnails | _dialogs.ui:140, SettingsDialog.cpp:127 | settings-dialog.view.ts | excluded (hidden without X11) | none |
| Dialog: Show the number of open windows | _dialogs.ui:156 | settings-dialog.view.ts | works | P: window events |
| Dialog: Middle mouse button combo | _dialogs.ui:191 | settings-dialog.view.ts | works | P: click behaviors |
| Dialog: Active / inactive indicator style, orientation combos | _dialogs.ui:260, _dialogs.ui:291, _dialogs.ui:322 | settings-dialog.view.ts | works | none (view) |
| Dialog: Get indicator color from theme (desensitizes the color grid) | _dialogs.ui:339 | settings-dialog.view.ts | works | none (view) |
| Dialog: Active / inactive indicator color buttons | _dialogs.ui:374, _dialogs.ui:398 | settings-dialog.view.ts:DocklikeSettingsDialog.color, GtkColorButton.openDialog | works (GtkColorChooserDialog with alpha) | vgtk colorChooser.test.cjs |
| Dialog: Force icon size and the size entry (digits only, error class out of 16-128) | _dialogs.ui:416, SettingsDialog.cpp:206 | settings-dialog.view.ts (has-entry GtkComboBoxText with the 16-128 items) | works | P: icon size; vgtk comboBoxEntry.test.cjs |
| Dialog: Help opens docs.xfce.org/panel-plugins/xfce4-docklike-plugin/start | SettingsDialog.cpp:57 | docklike.ts:event('help') | works | none |
| Dialog: Keyboard hotkeys frame | _dialogs.ui:476 | none | excluded (hidden without X11) | none |
| Super+1..0 and Super alone hotkeys | Hotkeys.cpp:44 | none | excluded (not compiled, X11 only) | none |
| User `xfce4-docklike-plugin/gtk.css` theme | Theme.cpp:32 | theme.ts:loadThemeFile | missing (read, not applied: vgtk has no GtkCssProvider) | none |
| DEFAULT_THEME window list styles | Theme.hpp:22 | docklike.view.ts DockMenuItemView, DockGroupMenuView | works | none (view) |
