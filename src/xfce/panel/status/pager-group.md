# Pager group status (pager, separator, showdesktop, windowmenu)

Area pager-group, 2026-11-28. Paths are relative to src/xfce/panel. WINDOWING_IS_X11 () is FALSE on the Broadway display (common/panel-private.h:27), and the screen uses the libxfce4windowing dummy workspace manager (one group on every monitor, no create, layout or viewport capability, the workspace state ACTIVE only).

## plugins/separator/separator.c

- [x] `separator_plugin_class_init` -> plugins/separator/separator.ts:SeparatorPlugin (GObject class: fields and getProperty/setProperty; pspec ranges in plugin-properties.ts:pluginProperties.separator)
- [x] `separator_plugin_init` -> plugins/separator/separator.ts:SeparatorPlugin field initializers
- [x] `separator_plugin_get_property` -> plugins/separator/separator.ts:SeparatorPlugin.getProperty
- [x] `separator_plugin_set_property` -> plugins/separator/separator.ts:SeparatorPlugin.setProperty
- [x] `separator_plugin_draw` -> plugins/separator/separator.ts:SeparatorPlugin.draw, plugins/separator/separator.view.ts:SeparatorView (draw handler)
- [x] `separator_plugin_construct` -> plugins/separator/separator.ts:SeparatorPlugin.construct, panel.worker.ts:PanelWorker.load (writes back a style 4 as 1)
- [x] `separator_plugin_size_changed` -> plugins/separator/separator.ts:SeparatorPlugin.sizeChanged
- [x] `separator_plugin_configure_plugin` -> plugin-properties.view.ts:PluginPropertiesView (separator branch: style, expand, size with sensitivity bound to !expand)
- [x] `separator_plugin_orientation_changed` -> plugins/separator/separator.view.ts:SeparatorView (size request recomputed from SeparatorPlugin.sizeChanged on every render)

## plugins/pager/pager-buttons.c

- [x] `pager_buttons_class_init` -> plugins/pager/pager.view.ts:PagerView (GtkGrid subclass; rows and numbering travel in PagerState, orientation is the panel mode)
- [x] `pager_buttons_init` -> plugins/pager/pager.view.ts:PagerView.constructor (homogeneous rows and columns)
- [x] `pager_buttons_get_property` -> plugins/pager/pager.ts:PagerState (rows, numbering), PagerView.mode (orientation)
- [x] `workspace_group_created` -> panel.worker.ts:PanelWorker.start (windows.subscribe workspace-changed and workspaces-changed resend the pager state)
- [x] `workspace_group_destroyed` -> panel.worker.ts:PanelWorker.dispose (subscription removed)
- [x] `pager_buttons_set_property` -> plugins/pager/pager.view.ts:PagerView.update (state carries screen, rows, numbering)
- [x] `pager_buttons_finalize` -> plugins/pager/pager.view.ts:PagerView (destroyed with the panel render; no idle source to remove)
- [x] `pager_buttons_button_press_event` -> plugins/pager/pager-buttons.ts:blockButtonPress, plugins/pager/pager.view.ts:WorkspaceButton
- [x] `pager_buttons_rebuild_idle` -> plugins/pager/pager-buttons.ts:rebuildIdle, plugins/pager/pager.view.ts:PagerView.update (the viewport branch needs XFW_WORKSPACE_STATE_VIRTUAL, pager-buttons.c:363, which only X11 sets; set_layout fails on the dummy group)
- [x] `pager_buttons_rebuild_idle_destroyed` -> plugins/pager/pager.view.ts:PagerView.update (rebuild runs synchronously, no source id)
- [x] `pager_buttons_queue_rebuild` -> plugins/pager/pager.view.ts:PagerView.update (rebuilds when the layout differs)
- [x] `pager_buttons_screen_workspace_changed` -> plugins/pager/pager-buttons.ts:activeButtons, plugins/pager/pager.view.ts:WorkspaceButton.updateActiveState
- [x] `pager_buttons_screen_workspace_created` -> panel.worker.ts:PanelWorker.start (workspaces-changed), plugins/pager/pager.view.ts:PagerView.update
- [x] `pager_buttons_screen_workspace_destroyed` -> panel.worker.ts:PanelWorker.start (workspaces-changed), plugins/pager/pager.view.ts:PagerView.update
- [x] `pager_buttons_screen_monitors_changed` -> plugins/pager/pager.ts:PagerPlugin.workspaces (the dummy group spans every monitor, so a rebuild gives the same grid)
- [-] `pager_buttons_screen_viewports_changed` EXCLUDED: viewports-changed is emitted only on X11 (pager.c:733)
- [x] `pager_buttons_workspace_button_label` -> plugins/pager/pager-buttons.ts:workspaceButtonLabel, plugins/pager/pager.ts:broadwayWorkspaceNames
- [x] `pager_buttons_workspace_button_toggled` -> plugins/pager/pager.ts:PagerPlugin.workspaceButtonToggled, plugins/pager/pager.view.ts:WorkspaceButton
- [-] `pager_buttons_viewport_button_toggled` EXCLUDED: viewport buttons exist only for a XFW_WORKSPACE_STATE_VIRTUAL workspace (pager-buttons.c:363), never on Broadway
- [x] `pager_buttons_new` -> plugins/pager/pager.view.ts:PagerView.constructor
- [x] `pager_buttons_set_orientation` -> plugins/pager/pager.view.ts:PagerView (mode 1 is vertical; the panel re-renders on a mode change)
- [x] `pager_buttons_set_n_rows` -> plugins/pager/pager.view.ts:PagerView.update (PagerState.rows)
- [x] `pager_buttons_set_numbering` -> plugins/pager/pager.view.ts:PagerView.update (PagerState.numbering)

## plugins/pager/pager.c

- [x] `pager_plugin_class_init` -> plugins/pager/pager.ts:PagerPlugin (GObject class: fields and getProperty; pspec ranges in plugin-properties.ts:pluginProperties.pager)
- [x] `pager_plugin_init` -> plugins/pager/pager.ts:PagerPlugin field initializers and constructor (miniature-view FALSE off X11; the master lookup finds none, so rows starts at 1)
- [x] `pager_plugin_get_property` -> plugins/pager/pager.ts:PagerPlugin.getProperty
- [x] `pager_plugin_set_property` -> plugins/pager/pager.ts:PagerPlugin.construct and pagerRowsSync, panel.worker.ts:PanelWorker.load (rows forwarded to every pager)
- [-] `pager_plugin_style_updated` EXCLUDED: its CSS only matches wnck-pager nodes (pager.c:387), created by the X11 miniature view
- [x] `pager_plugin_scroll_event` -> plugins/pager/pager.ts:PagerPlugin.scrollEvent, plugins/pager/pager.view.ts:PagerView (wheel); the viewport branch needs a VIRTUAL workspace (pager.c:450)
- [-] `pager_plugin_drag_begin_event` EXCLUDED: ENABLE_X11 miniature view only (pager.c:538)
- [-] `pager_plugin_drag_end_event` EXCLUDED: ENABLE_X11 miniature view only (pager.c:538)
- [-] `pager_plugin_set_ratio` EXCLUDED: ENABLE_X11 miniature view only (pager.c:538)
- [x] `pager_plugin_get_master_plugin` -> plugins/pager/pager.ts:pagerRowsSync (the first pager in panel order)
- [x] `pager_plugin_screen_layout_changed_idle` -> panel.worker.ts:PanelWorker.load (the xfconf reload re-creates every pager after the master's change)
- [x] `pager_plugin_screen_layout_changed` -> panel.view.ts:createView render (pager branch), plugins/pager/pager.view.ts:PagerView
- [x] `pager_plugin_screen_changed` -> panel.worker.ts:PanelWorker.start (one default screen, windows.subscribe)
- [x] `pager_plugin_construct` -> plugins/pager/pager.ts:PagerPlugin.construct (the Workspace Settings menu item is X11 only, pager.c:762)
- [x] `pager_plugin_free_data` -> panel.worker.ts:PanelWorker.load and dispose (instances dropped)
- [x] `pager_plugin_size_changed` -> plugins/pager/pager.view.ts:PagerView.getPreferredWidth/getPreferredHeight (queue_resize through the panel relayout)
- [x] `pager_plugin_mode_changed` -> plugins/pager/pager.view.ts:PagerView (orientation from the panel mode)
- [-] `pager_plugin_configure_workspace_settings` EXCLUDED: the menu item and the dialog button exist only on X11 (pager.c:762, 927)
- [ ] `pager_plugin_configure_n_workspaces_changed` partial: plugins/pager/pager.ts:PagerPlugin.configureRows computes upper and value, but the dialog keeps upper 10 because PluginPropertiesView gets no workspace count
- [ ] `pager_plugin_configure_destroyed` open: depends on the dialog tracking workspace-added/removed, see above
- [ ] `pager_plugin_configure_plugin` partial: plugin-properties.view.ts pager branch has the insensitive appearance combo, rows, numbering, scrolling and wrap; the rows upper bound and its live update are missing
- [x] `pager_plugin_get_preferred_width` -> plugins/pager/pager.view.ts:PagerView.getPreferredWidth (the miniature branch is X11 only)
- [x] `pager_plugin_get_preferred_height` -> plugins/pager/pager.view.ts:PagerView.getPreferredHeight (the miniature branch is X11 only)
- [x] `pager_plugin_get_preferred_width_for_height` -> plugins/pager/pager.view.ts:PagerView.getPreferredWidth
- [x] `pager_plugin_get_preferred_height_for_width` -> plugins/pager/pager.view.ts:PagerView.getPreferredHeight

## plugins/showdesktop/showdesktop.c

- [x] `show_desktop_plugin_class_init` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin (GObject class: fields, getProperty/setProperty; pspecs in plugin-properties.ts:pluginProperties.showdesktop)
- [x] `show_desktop_plugin_init` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin fields, plugins/showdesktop/showdesktop.view.ts:ShowDesktopView.constructor
- [x] `show_desktop_plugin_construct` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.construct, panel.view.ts ChildOption.Small
- [x] `show_desktop_plugin_screen_changed` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.constructor (button starts at the WM state), panel.worker.ts:PanelWorker.start (showing-desktop-changed)
- [x] `show_desktop_plugin_free_data` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.dispose
- [x] `show_desktop_plugin_size_changed` -> panel.view.ts:squarePlugin, plugins/showdesktop/showdesktop.view.ts:ShowDesktopView (pixel-size)
- [x] `show_desktop_plugin_update_tooltip` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.updateTooltip
- [x] `show_desktop_plugin_toggled` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.toggled
- [-] `show_desktop_plugin_button_release_event` EXCLUDED: the middle-click shade calls xfw_window_set_shaded, which fails with XFW_ERROR_UNSUPPORTED on Broadway (wasm/xfce/xfw-broadway/libxfce4windowing/xfw-window-broadway.c:465), so the wasm panel does nothing
- [x] `show_desktop_plugin_show_desktop_changed` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.showDesktopChanged
- [x] `show_desktop_plugin_drag_timeout` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.dragTimeoutFired
- [x] `show_desktop_plugin_drag_leave` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.dragLeave, plugins/showdesktop/showdesktop.view.ts (unhighlight)
- [x] `show_desktop_plugin_drag_motion` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.dragMotion, plugins/showdesktop/showdesktop.view.ts (highlight, drop refused)
- [x] `show_desktop_plugin_enter_timeout` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.enterTimeoutFired
- [x] `show_desktop_plugin_enter` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.enter
- [x] `show_desktop_plugin_leave` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.leave
- [x] `show_desktop_plugin_set_property` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.setProperty
- [x] `show_desktop_plugin_get_property` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.getProperty
- [x] `show_desktop_plugin_remote_event` -> plugins/showdesktop/showdesktop.ts:ShowDesktopPlugin.remoteEvent, panel.worker.ts:PanelWorker.remoteEvent
- [x] `showdesktop_configure` -> plugin-properties.view.ts:PluginPropertiesView (showdesktop branch)

## plugins/windowmenu/windowmenu.c

- [x] `window_menu_plugin_class_init` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin (GObject class: fields, getProperty/setProperty; pspecs in plugin-properties.ts:pluginProperties.windowmenu; style property defaults as constants)
- [x] `window_menu_plugin_init` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin fields, plugins/windowmenu/windowmenu.view.ts:WindowMenuView.constructor
- [x] `window_menu_plugin_get_property` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.getProperty
- [x] `window_menu_plugin_set_property` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.setProperty, plugins/windowmenu/windowmenu.view.ts:WindowMenuView.buildChild
- [ ] `window_menu_plugin_style_updated` open: vgtk has no widget style property lookup, so the theme cannot override minimized-icon-lucency, ellipsize-mode and max-width-chars; the defaults 50, middle and 24 are used
- [x] `workspace_group_created` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.groupWorkspaces (first group)
- [x] `workspace_group_destroyed` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.groupWorkspaces (first remaining group)
- [x] `window_menu_plugin_screen_changed` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.construct, panel.worker.ts:PanelWorker.start (windows.subscribe)
- [x] `window_menu_plugin_construct` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.construct, panel.view.ts (ChildOption.Small for the icon style)
- [x] `window_menu_plugin_free_data` -> panel.worker.ts:PanelWorker.load and dispose, plugins/windowmenu/windowmenu.view.ts:WindowMenuView.destroy
- [x] `window_menu_plugin_screen_position_changed` -> plugins/windowmenu/windowmenu.view.ts:WindowMenuView.buildChild (arrow glyph from the menu anchor)
- [x] `window_menu_plugin_size_changed` -> plugins/windowmenu/windowmenu.view.ts:WindowMenuView.buildChild (icon style squared)
- [x] `window_menu_plugin_mode_changed` -> plugins/windowmenu/windowmenu.view.ts:WindowMenuView.buildChild (label angle and ellipsize)
- [x] `window_menu_plugin_configure_plugin` -> plugin-properties.view.ts:PluginPropertiesView (windowmenu branch; workspace-names and the Filtering frame hidden off X11)
- [x] `window_menu_plugin_remote_event` -> panel.worker.ts:PanelWorker.remoteEvent, plugins/windowmenu/windowmenu.view.ts:WindowMenuView.remotePopup (no device grab in the browser)
- [x] `window_menu_plugin_set_icon` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.activeWindow
- [x] `window_menu_plugin_active_window_changed` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.activeWindow (DESKTOP/DOCK detected by both skip hints, see the report)
- [x] `window_menu_plugin_window_state_changed` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.windowsChanged, plugins/windowmenu/windowmenu.view.ts:WindowMenuView.setBlinking
- [x] `window_menu_plugin_window_opened` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.windowsChanged
- [x] `window_menu_plugin_window_closed` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.windowsChanged
- [x] `window_menu_plugin_windows_disconnect` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.windowsDisconnect
- [x] `window_menu_plugin_windows_connect` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.windowsConnect
- [x] `window_menu_plugin_workspace_add` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.workspaceAdd
- [x] `window_menu_plugin_workspace_remove` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.workspaceRemove
- [x] `window_menu_plugin_menu_workspace_item_active` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.workspaceItemActive
- [x] `window_menu_plugin_menu_workspace_item_new` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.workspaceItem, plugins/windowmenu/windowmenu.view.ts:WindowMenuView.menuNew
- [x] `window_menu_plugin_menu_actions_deactivate` -> plugins/windowmenu/windowmenu.view.ts:WindowMenuView.actionMenu (deactivate handler: destroy later, gtk_menu_shell_cancel of the window list)
- [x] `window_menu_plugin_menu_window_item_activate` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.windowItemActivate (buttons 1 and 2), windowmenu.view.ts:WindowMenuView.actionMenu (button 3: xfw/xfw-window-action-menu.view.ts:XfwWindowActionMenu from the item's cached data, popped up at the pointer with the autohide lock of xfce_panel_plugin_popup_menu; its items reach WindowMenuPlugin.windowAction)
- [x] `window_menu_plugin_menu_window_item_new` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.windowItem, plugins/windowmenu/windowmenu.view.ts:WindowMenuView.menuNew
- [x] `window_menu_plugin_menu_deactivate` -> plugins/windowmenu/windowmenu.view.ts:WindowMenuView.popup (deactivate handler)
- [x] `window_menu_plugin_menu_key_press_event` -> plugins/windowmenu/windowmenu.view.ts:WindowMenuView.menuNew (Return and space with Shift or Control through the item's activate, Control as button 3; the Menu key deactivates the list and pops up the action menu of the focused item)
- [x] `window_menu_plugin_menu_new` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.menuNew
- [x] `window_menu_plugin_menu` -> plugins/windowmenu/windowmenu.view.ts:WindowMenuView.menuToggled and popup
