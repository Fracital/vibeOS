## plugins/xfce4-docklike-plugin-0.5.1/src/AppInfos.hpp

- [x] `AppInfo::AppInfo` -> plugins/docklike/app-infos.ts:AppInfo.constructor (the GDesktopAppInfo is GDesktopAppInfo, the keys GIO keeps)
- [x] `AppInfo::getActions` -> plugins/docklike/app-infos.ts:AppInfo.getActions

## plugins/xfce4-docklike-plugin-0.5.1/src/AppInfos.cpp

- [x] `AppInfo::launch` -> plugins/docklike/app-infos.ts:AppInfo.launch (g_app_info_launch is Launcher.launch)
- [x] `AppInfo::launchAction` -> plugins/docklike/app-infos.ts:AppInfo.launchAction
- [x] `AppInfo::edit` -> plugins/docklike/app-infos.ts:AppInfo.edit (xfce-desktop-item-edit: libxfce4ui 4.21.9 in the wasm build)
- [x] `findXDGDirectories` -> plugins/docklike/app-infos.ts:AppInfos.findXDGDirectories (the top directories; the ftw () subdirectory walk is the garcon list put in ftw preorder by loadXDGDirectories)
- [x] `loadDesktopEntry` -> plugins/docklike/app-infos.ts:AppInfos.loadDesktopEntry (g_desktop_app_info_new_from_filename checks are AppInfos.newFromFilename: first group, Type, TryExec and Exec program on PATH)
- [x] `loadXDGDirectories` -> plugins/docklike/app-infos.ts:AppInfos.loadXDGDirectories (garcon list; garcon drops Hidden=true files GIO would load)
- [x] `addUserSetApp` -> plugins/docklike/app-infos.ts:AppInfos.addUserSetApp (keeps the missing path separator of loadDesktopEntry (dirname, basename))
- [x] `AppInfos::init` -> plugins/docklike/app-infos.ts:AppInfos.init (GAppInfoMonitor "changed" is garcon.subscribe)
- [x] `AppInfos::finalize` -> plugins/docklike/app-infos.ts:AppInfos.finalize
- [x] `translateId` -> plugins/docklike/app-infos.ts:AppInfos.translateId
- [x] `AppInfos::search` -> plugins/docklike/app-infos.ts:AppInfos.search
- [ ] `AppInfos::selectLauncher` -> plugins/docklike/docklike.view.ts:DocklikeView.selectLauncher, app-infos.ts:AppInfos.selectLauncher; open: the dialog has the *.desktop filter and the starting folder but no shortcut folders (vgtk GtkFileChooserDialog has no add_shortcut_folder)
- [x] `AppInfos::createLauncher` -> plugins/docklike/app-infos.ts:AppInfos.createLauncher

## plugins/xfce4-docklike-plugin-0.5.1/src/Dock.cpp

- [x] `Dock::init` -> plugins/docklike/dock.ts:Dock.init (mBox is Dock.mBox, drawn by docklike.view.ts:DocklikeView)
- [x] `Dock::prepareGroup` -> plugins/docklike/dock.ts:Dock.prepareGroup
- [x] `Dock::moveButton` -> plugins/docklike/dock.ts:Dock.moveButton (gtk_box_reorder_child is Dock.reorderButton)
- [x] `Dock::savePinned` -> plugins/docklike/dock.ts:Dock.savePinned
- [x] `Dock::drawGroups` -> plugins/docklike/dock.ts:Dock.drawGroups
- [x] `Dock::hoverSupered` -> plugins/docklike/dock.ts:Dock.hoverSupered (its whole body is under ENABLE_X11, which the wasm build does not define: empty)
- [x] `Dock::activateGroup` -> plugins/docklike/dock.ts:Dock.activateGroup (only Hotkeys calls it; unreachable without X11)
- [x] `Dock::onPanelResize` -> plugins/docklike/dock.ts:Dock.onPanelResize
- [x] `Dock::onPanelOrientationChange` -> plugins/docklike/dock.ts:Dock.onPanelOrientationChange

## plugins/xfce4-docklike-plugin-0.5.1/src/Group.cpp

- [x] `Group::Group` -> plugins/docklike/group.ts:Group.constructor, docklike.view.ts:DockGroupView.constructor (button, overlay, classes, the mWindowsCount, mLeaveTimeout and mMenuShowTimeout setups and the signal handlers below)
- [x] `Group::Group button-press-event` -> plugins/docklike/docklike.view.ts:DockGroupView.constructor (a Ctrl+primary press first reaches attachPanelPlugin's capture handler, which opens the panel menu as the wrapper's XfcePanelPlugin does after Docklike returns FALSE)
- [x] `Group::Group button-release-event` -> plugins/docklike/docklike.view.ts:DockGroupView.constructor, docklike.ts:DocklikePlugin.event('release')
- [x] `Group::Group scroll-event` -> plugins/docklike/docklike.view.ts:DockGroupView.scroll
- [x] `Group::Group drag-begin/drag-motion/drag-leave/drag-data-get/drag-data-received` -> plugins/docklike/docklike.view.ts:DocklikeView.beginDrag
- [x] `Group::Group enter-notify-event` -> plugins/docklike/docklike.view.ts:DockGroupView.constructor
- [x] `Group::Group leave-notify-event` -> plugins/docklike/docklike.view.ts:DockGroupView.constructor
- [x] `Group::Group draw (after)` -> plugins/docklike/docklike.view.ts:DockGroupView.draw
- [x] `Group::~Group` -> plugins/docklike/group.ts:Group.destroy, docklike.view.ts:DockGroupView.destroy
- [x] `Group::add` -> plugins/docklike/group.ts:Group.add
- [x] `Group::remove` -> plugins/docklike/group.ts:Group.remove
- [x] `Group::activate` -> plugins/docklike/group.ts:Group.activate
- [x] `Group::scrollWindows` -> plugins/docklike/group.ts:Group.scrollWindows
- [x] `Group::closeAll` -> plugins/docklike/group.ts:Group.closeAll
- [x] `Group::resize` -> plugins/docklike/group.ts:Group.resize, docklike.view.ts:DockGroupView.update (pixel size; an absolute Icon path goes through the icon service, not gdk_pixbuf_scale_simple)
- [x] `Group::onDraw` -> plugins/docklike/group.ts:groupIndicator, docklike.view.ts:paintIndicator
- [x] `Group::onMouseEnter` -> plugins/docklike/docklike.view.ts:DockGroupView.onMouseEnter
- [x] `Group::onMouseLeave` -> plugins/docklike/docklike.view.ts:DockGroupView.onMouseLeave
- [x] `Group::setMouseLeaveTimeout` -> plugins/docklike/docklike.view.ts:DockGroupView.setMouseLeaveTimeout
- [x] `Group::updateStyle` -> plugins/docklike/group.ts:Group.updateStyle
- [x] `Group::electNewTopWindow` -> plugins/docklike/group.ts:Group.electNewTopWindow (no caller upstream)
- [x] `Group::onWindowActivate` -> plugins/docklike/group.ts:Group.onWindowActivate
- [x] `Group::onWindowUnactivate` -> plugins/docklike/group.ts:Group.onWindowUnactivate
- [x] `Group::setTopWindow` -> plugins/docklike/group.ts:Group.setTopWindow
- [x] `Group::buildContextMenu` -> plugins/docklike/group.ts:Group.buildContextMenu, Group.pinToggled, Group.removePinned, docklike.view.ts:DockGroupView.onButtonPress
- [x] `Group::onButtonPress` -> plugins/docklike/docklike.view.ts:DockGroupView.onButtonPress
- [x] `Group::onButtonRelease` -> plugins/docklike/group.ts:Group.onButtonRelease
- [x] `Group::onDragMotion` -> plugins/docklike/group.ts:Group.onForeignDragMotion, docklike.view.ts:DocklikeView.beginDrag (Ctrl over a button cancels)
- [x] `Group::onDragLeave` -> plugins/docklike/docklike.view.ts:DocklikeView.beginDrag (drop-active class)
- [x] `Group::onDragDataGet` -> plugins/docklike/docklike.view.ts:DocklikeView.beginDrag (the group key instead of the Group pointer)
- [x] `Group::onDragDataReceived` -> plugins/docklike/group.ts:Group.onDragDataReceived
- [x] `Group::onDragBegin` -> plugins/docklike/docklike.view.ts:DocklikeView.beginDrag (32 px icon image)

## plugins/xfce4-docklike-plugin-0.5.1/src/GroupMenu.cpp

- [x] `create_window` -> plugins/docklike/docklike.view.ts:DockGroupMenuView.constructor (the gtk-layer-shell block is ENABLE_WAYLAND, not defined in the wasm build)
- [x] `GroupMenu::GroupMenu` -> plugins/docklike/group-menu.ts:GroupMenu, docklike.view.ts:DockGroupMenuView.constructor
- [-] `GroupMenu::GroupMenu notify::scale-factor` EXCLUDED: recreates the GdkWindow for a new visual; a DOM popup follows devicePixelRatio itself
- [x] `GroupMenu::~GroupMenu` -> plugins/docklike/docklike.view.ts:DockGroupMenuView.destroy
- [x] `GroupMenu::add` -> plugins/docklike/group-menu.ts:GroupMenu.add, docklike.view.ts:DockGroupMenuView.update
- [x] `GroupMenu::remove` -> plugins/docklike/group-menu.ts:GroupMenu.remove, docklike.view.ts:DockGroupMenuView.update
- [x] `GroupMenu::popup` -> plugins/docklike/docklike.view.ts:DockGroupMenuView.popup, group-menu.ts:positionWidget (xfce_panel_plugin_position_widget)
- [x] `GroupMenu::updateOrientation` -> plugins/docklike/group-menu.ts:menuOrientation
- [x] `GroupMenu::updatePosition` -> plugins/docklike/group-menu.ts:updatePosition
- [x] `GroupMenu::hide` -> plugins/docklike/docklike.view.ts:DockGroupMenuView.hide
- [x] `GroupMenu::showPreviewsChanged` -> plugins/docklike/docklike.view.ts:DockMenuItemView.update (preview visibility)
- [x] `GroupMenu::getPointerDistance` -> plugins/docklike/group-menu.ts:pointerDistance

## plugins/xfce4-docklike-plugin-0.5.1/src/GroupMenuItem.cpp

- [x] `GroupMenuItem::GroupMenuItem` -> plugins/docklike/group-menu-item.ts:GroupMenuItem.constructor, docklike.view.ts:DockMenuItemView.constructor (button press, xfw_window_action_menu_new menu, enter, leave, close clicked)
- [x] `GroupMenuItem::~GroupMenuItem` -> plugins/docklike/group-menu-item.ts:GroupMenuItem.destroy
- [x] `GroupMenuItem::updateLabel` -> plugins/docklike/group-menu-item.ts:GroupMenuItem.updateLabel
- [x] `GroupMenuItem::updateIcon` -> plugins/docklike/group-menu-item.ts:GroupMenuItem.updateIcon (application icon: the id and lowercase steps of _xfw_g_desktop_app_info_get, not its search step)
- [-] `GroupMenuItem::updatePreview` EXCLUDED: the thumbnail code is under #ifdef ENABLE_X11 (GroupMenuItem.cpp:179), undefined in the wasm build; the minimized early return is kept in group-menu-item.ts:GroupMenuItem.updatePreview

## plugins/xfce4-docklike-plugin-0.5.1/src/GroupWindow.cpp

- [x] `GroupWindow::GroupWindow` -> plugins/docklike/group-window.ts:GroupWindow.constructor (all six window signal handlers)
- [x] `GroupWindow::getState` -> plugins/docklike/group-window.ts:GroupWindow.getState
- [x] `GroupWindow::activate` -> plugins/docklike/group-window.ts:GroupWindow.activate
- [x] `GroupWindow::minimize` -> plugins/docklike/group-window.ts:GroupWindow.minimize
- [x] `GroupWindow::~GroupWindow` -> plugins/docklike/group-window.ts:GroupWindow.destroy
- [x] `GroupWindow::getInGroup` -> plugins/docklike/group-window.ts:GroupWindow.getInGroup
- [x] `GroupWindow::leaveGroup` -> plugins/docklike/group-window.ts:GroupWindow.leaveGroup
- [x] `GroupWindow::onActivate` -> plugins/docklike/group-window.ts:GroupWindow.onActivate
- [x] `GroupWindow::onUnactivate` -> plugins/docklike/group-window.ts:GroupWindow.onUnactivate
- [x] `GroupWindow::updateState` -> plugins/docklike/group-window.ts:GroupWindow.updateState (the skip-tasklist state read before the refresh is kept)

## plugins/xfce4-docklike-plugin-0.5.1/src/Helpers.cpp

- [x] `Help::String::split` -> plugins/docklike/helpers.ts:split
- [x] `Help::String::toLowercase` -> plugins/docklike/helpers.ts:toLowercase
- [x] `Help::String::numericOnly` -> plugins/docklike/helpers.ts:numericOnly
- [x] `Help::String::getWord` -> plugins/docklike/helpers.ts:getWord
- [x] `Help::String::pathBasename` -> plugins/docklike/helpers.ts:pathBasename
- [x] `Help::String::pathDirname` -> plugins/docklike/helpers.ts:pathDirname
- [x] `Help::String::trim` -> plugins/docklike/helpers.ts:trim
- [x] `Help::Gtk::bufferToStdStringList` -> plugins/docklike/keyfile.ts:KeyFile.getStringList (gchar** has no counterpart)
- [x] `Help::Gtk::stdToBufferStringList` -> plugins/docklike/keyfile.ts:KeyFile.setStringList
- [x] `Help::Gtk::getChildPosition` -> plugins/docklike/dock.ts:Dock.moveButton (index in Dock.mBox)
- [x] `Help::Gtk::cssClassAdd` -> GtkWidget.addCssClass in plugins/docklike/docklike.view.ts
- [x] `Help::Gtk::cssClassRemove` -> GtkWidget.removeCssClass in plugins/docklike/docklike.view.ts
- [x] `Help::Gtk::Timeout::Timeout` -> plugins/docklike/helpers.ts:Timeout
- [x] `Help::Gtk::Timeout::setup` -> plugins/docklike/helpers.ts:Timeout.setup
- [x] `Help::Gtk::Timeout::start` -> plugins/docklike/helpers.ts:Timeout.start
- [x] `Help::Gtk::Timeout::stop` -> plugins/docklike/helpers.ts:Timeout.stop
- [x] `Help::Gtk::Idle::Idle` -> plugins/docklike/helpers.ts:Idle
- [x] `Help::Gtk::Idle::setup` -> plugins/docklike/helpers.ts:Idle.setup
- [x] `Help::Gtk::Idle::start` -> plugins/docklike/helpers.ts:Idle.start
- [x] `Help::Gtk::Idle::stop` -> plugins/docklike/helpers.ts:Idle.stop

## plugins/xfce4-docklike-plugin-0.5.1/src/Hotkeys.cpp

- [-] `hotkeysHandler` EXCLUDED: Hotkeys.cpp is in meson.build only `if enable_x11` (meson.build:32), and build-xfce-panel-wasm.sh compiles plugin_sources without it (step 2b, "without the X11-only files")
- [-] `startStopHotkeysHandler` EXCLUDED: not compiled in the wasm build (X11 only)
- [-] `grabUngrabHotkeys` EXCLUDED: not compiled in the wasm build (XGrabKey)
- [-] `threadSafeSwitch` EXCLUDED: not compiled in the wasm build (X11 only)
- [-] `threadedXIKeyListenner` EXCLUDED: not compiled in the wasm build (XInput2 raw events)
- [-] `startStopXIKeyListenner` EXCLUDED: not compiled in the wasm build (X11 only)
- [-] `checkXIExtension` EXCLUDED: not compiled in the wasm build (X11 only)
- [-] `Hotkeys::updateSettings` EXCLUDED: not compiled in the wasm build; Settings hooks.hotkeysUpdateSettings stays unset
- [-] `Hotkeys::init` EXCLUDED: not compiled in the wasm build; Plugin::init calls it only under ENABLE_X11

## plugins/xfce4-docklike-plugin-0.5.1/src/Plugin.cpp

- [x] `Plugin::init` -> plugins/docklike/docklike.ts:DocklikePlugin.init, DocklikePlugin.setPanel (size-changed, orientation-changed), panel.view.ts (configure-plugin, about), panel.worker.ts pluginRemoteEvent (remote-event), DocklikePlugin.dispose (free-data)
- [x] `Plugin::aboutDialog` -> plugins/docklike/docklike.view.ts:DocklikeView.about (gtk_show_about_dialog (nullptr) as vgtk-panel/xfce-panel-convenience.view.ts:gtkShowAboutDialog, one dialog per wrapper process; license-type GTK_LICENSE_GPL_3_0 is not shown, vgtk GtkAboutDialog ports no GTK_LICENSE_* types)
- [x] `Plugin::remoteEvent` -> panel.worker.ts:PanelWorker.pluginRemoteEvent, panel.view.ts docklike-dialog
- [x] `construct` -> panel.worker.ts:PanelWorker.load (docklike branch)

## plugins/xfce4-docklike-plugin-0.5.1/src/register.c

- [ ] `XFCE_PANEL_PLUGIN_REGISTER (construct)` -> panel.worker.ts docklike branch; open: 'docklike' is not yet in panel-module-static.ts jsStaticPlugins or panel-module.ts implementedPluginNames, so the external host still runs it in wrapper-2.0 (the switch changes core.test.mjs and external.test.mjs expectations)

## plugins/xfce4-docklike-plugin-0.5.1/src/Settings.cpp

- [x] `Settings::init` -> plugins/docklike/settings.ts:Settings.init (every key, default, clamp and feedback; previewScale keeps the int-truncating feedback)
- [x] `Settings::finalize` -> plugins/docklike/settings.ts:Settings.finalize
- [x] `Settings::saveFile` -> plugins/docklike/settings.ts:Settings.saveFile (g_key_file_to_data is keyfile.ts:KeyFile.toData)

## plugins/xfce4-docklike-plugin-0.5.1/src/SettingsDialog.cpp

- [x] `SettingsDialog::popup` -> plugins/docklike/settings-dialog.view.ts:DocklikeSettingsDialog, docklike.view.ts:DocklikeView.configure, docklike.ts:DocklikePlugin.setSetting; e_iconSize is a has-entry GtkComboBoxText with the 16-128 items, the use_alpha color buttons open the GtkColorChooserDialog (GtkColorButton.openDialog). The X11-hidden controls (c_onlyDisplayVisible, c_showPreviews, hotkeysFrame) are hidden as in the wasm build
- [-] `SettingsDialog::updateKeyComboActiveWarning` EXCLUDED: compiled only with ENABLE_X11 (SettingsDialog.cpp:270)

## plugins/xfce4-docklike-plugin-0.5.1/src/State.ipp

- [x] `State::setup` -> plugins/docklike/state.ts:State.setup
- [x] `State::set` -> plugins/docklike/state.ts:State.set
- [x] `State::get` -> plugins/docklike/state.ts:State.get (operator V () too)
- [x] `LogicalState::setup` -> plugins/docklike/state.ts:LogicalState.setup
- [x] `LogicalState::updateState` -> plugins/docklike/state.ts:LogicalState.updateState
- [x] `LogicalState::operator V` -> plugins/docklike/state.ts:LogicalState.get

## plugins/xfce4-docklike-plugin-0.5.1/src/Store.ipp

- [x] `KeyStore::push` -> plugins/docklike/store.ts:KeyStore.push
- [x] `KeyStore::pushSecond` -> plugins/docklike/store.ts:KeyStore.pushSecond
- [x] `KeyStore::pop` -> plugins/docklike/store.ts:KeyStore.pop
- [x] `KeyStore::get` -> plugins/docklike/store.ts:KeyStore.get
- [x] `KeyStore::moveToStart` -> plugins/docklike/store.ts:KeyStore.moveToStart
- [x] `KeyStore::findIf` -> plugins/docklike/store.ts:KeyStore.findIf
- [x] `KeyStore::forEach` -> plugins/docklike/store.ts:KeyStore.forEach
- [x] `KeyStore::clear` -> plugins/docklike/store.ts:KeyStore.clear
- [x] `KeyStore::size` -> plugins/docklike/store.ts:KeyStore.size
- [x] `KeyStore::first` -> plugins/docklike/store.ts:KeyStore.first
- [x] `Map::set` -> plugins/docklike/store.ts:StoreMap.set
- [x] `Map::get` -> plugins/docklike/store.ts:StoreMap.get
- [x] `Map::remove` -> plugins/docklike/store.ts:StoreMap.remove
- [x] `Map::clear` -> plugins/docklike/store.ts:StoreMap.clear
- [x] `List::push` -> plugins/docklike/store.ts:StoreList.push
- [x] `List::pop` -> plugins/docklike/store.ts:StoreList.pop
- [x] `List::get` -> plugins/docklike/store.ts:StoreList.get
- [x] `List::getIndex` -> plugins/docklike/store.ts:StoreList.getIndex
- [x] `List::findIf` -> plugins/docklike/store.ts:StoreList.findIf
- [x] `List::forEach` -> plugins/docklike/store.ts:StoreList.forEach
- [x] `List::size` -> plugins/docklike/store.ts:StoreList.size
- [-] `AutoPtr` EXCLUDED: a unique_ptr deleter; garbage collected objects need none

## plugins/xfce4-docklike-plugin-0.5.1/src/Theme.cpp

- [x] `Theme::init` -> plugins/docklike/docklike.ts:DocklikePlugin.themeLoad (style "changed": the view reads the live theme colors when it paints)
- [ ] `Theme::load` -> plugins/docklike/theme.ts:loadThemeFile, docklike.view.ts (DEFAULT_THEME rules applied inline); open: a user xfce4-docklike-plugin/gtk.css is read but not applied, vgtk has no GtkCssProvider
- [x] `Theme::get_theme_colors` -> plugins/docklike/theme.ts:themeColors, docklike.view.ts:DocklikeView.themeColor (the panel text color stands for the GtkMenu color)

## plugins/xfce4-docklike-plugin-0.5.1/src/Xfw.cpp

- [x] `getGroupNameSys` -> plugins/docklike/xfw.ts:Xfw.getGroupNameSys (the /proc/<pid>/cmdline and name fallbacks are unreachable: Broadway's class_ids[0] is never empty, xfw-window-broadway.c:639)
- [x] `Xfw::init` -> plugins/docklike/xfw.ts:Xfw.init, Xfw.windowEvent (window-opened, window-closed, active-window-changed, the dummy workspace group's active-workspace-changed)
- [x] `Xfw::finalize` -> plugins/docklike/xfw.ts:Xfw.finalize
- [x] `Xfw::getActiveWindow` -> plugins/docklike/xfw.ts:Xfw.getActiveWindow
- [x] `Xfw::getGroupName` -> plugins/docklike/xfw.ts:Xfw.getGroupName
- [x] `Xfw::activate` -> plugins/docklike/xfw.ts:Xfw.activate
- [x] `Xfw::close` -> plugins/docklike/xfw.ts:Xfw.close
- [x] `Xfw::setActiveWindow` -> plugins/docklike/xfw.ts:Xfw.setActiveWindow
- [x] `Xfw::setVisibleGroups` -> plugins/docklike/xfw.ts:Xfw.setVisibleGroups
- [x] `Xfw::switchToLastWindow` -> plugins/docklike/xfw.ts:Xfw.switchToLastWindow (only Hotkeys calls it)

## plugins/xfce4-docklike-plugin-0.5.1/src/_dialogs.ui

- [x] `dialog (XfceTitledDialog), b_help, b_close` -> plugins/docklike/settings-dialog.view.ts:DocklikeSettingsDialog
- [x] `Behavior frame: c_noListForSingleWindow, c_onlyDisplayVisible, c_onlyDisplayScreen, c_showPreviews, c_showWindowCount, co_middleButtonBehavior` -> plugins/docklike/settings-dialog.view.ts:DocklikeSettingsDialog
- [x] `Appearance frame: co_indicatorStyle, co_inactiveIndicatorStyle, co_indicatorOrientation, c_indicatorColorFromTheme, g_customIndicatorColors, cp_indicatorColor, cp_inactiveColor, c_forceIconSize, e_iconSize` -> plugins/docklike/settings-dialog.view.ts:DocklikeSettingsDialog (e_iconSize has-entry presets, color chooser dialog; see SettingsDialog::popup)
- [-] `hotkeysFrame: c_keyComboActive, c_keyComboActiveWarning, c_keyAloneActive, c_keyAloneActiveWarning` EXCLUDED: hidden without ENABLE_X11 (SettingsDialog.cpp:266)

## libxfce4windowing-4.20.7/libxfce4windowingui/xfw-window-action-menu.c (as Docklike uses it)

- [x] `xfw_window_action_menu_new` -> plugins/docklike/docklike.view.ts:DockGroupView.windowMenu, the shared xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu (every function of the file is in status/wave2-popups.md); the items act through docklike.ts:DocklikePlugin.event window-action on the Broadway window
