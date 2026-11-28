# Status: panel window (area panel-window)

Lines for PORT_STATUS.md, in upstream file order. Paths are relative to
src/xfce/panel/. The model (PanelBaseWindow, PanelWindow) holds every field
of the C structs and talks to GTK, GDK and libxfce4windowing through
PanelWindowHost; panel-window.view.ts:PanelWindowView is that host on vgtk.
The wasm panel is the Broadway build, where WINDOWING_IS_X11 () and
gtk_layer_is_supported () are FALSE and ENABLE_X11 and HAVE_GTK_LAYER_SHELL
are not defined, so those branches are left out where the C tests them.

## panel/panel-base-window.c

- [x] `panel_base_window_class_init` -> panel-base-window.ts:PanelBaseWindow (property specs in panel-window.ts:uintSpecs and validatePropertyValue; screen_changed vfunc is baseScreenChanged)
- [x] `panel_base_window_scale_factor_changed` -> panel-base-window.ts:PanelBaseWindow.scaleFactorChanged (connected in panel-window.ts:PanelWindow.scaleChanged)
- [x] `panel_base_window_init` -> panel-base-window.ts:PanelBaseWindow constructor (gtk_window_stick needs no counterpart: the vibeOS WM keeps docks on every workspace)
- [x] `panel_base_window_get_property` -> panel-base-window.ts:PanelBaseWindow.getBaseProperty
- [x] `panel_base_window_set_property` -> panel-base-window.ts:PanelBaseWindow.setBaseProperty
- [x] `panel_base_window_finalize` -> panel-base-window.ts:PanelBaseWindow.disposeBase
- [x] `panel_base_window_screen_changed` -> panel-base-window.ts:PanelBaseWindow.baseScreenChanged (gdkscreen-broadway.c has an rgba visual and is always composited)
- [x] `panel_base_window_composited_changed` -> panel-base-window.ts:PanelBaseWindow.compositedChanged (Broadway never emits composited-changed; kept for a host that does)
- [x] `panel_base_window_active_timeout` -> panel-base-window.ts:PanelBaseWindow.activeTimeout
- [x] `panel_base_window_active_timeout_destroyed` -> panel-base-window.ts:PanelBaseWindow.activeTimeoutDestroyed
- [x] `panel_base_window_set_background_color_css` -> panel-base-window.ts:PanelBaseWindow.setBackgroundColorCss (CSS applied by panel-window.view.ts:applyBackgroundCss)
- [x] `panel_base_window_set_background_image_css` -> panel-base-window.ts:PanelBaseWindow.setBackgroundImageCss (the worker reads the file for 'panel-background-image' and the view uses a blob URL)
- [x] `panel_base_window_set_background_css` -> panel-base-window.ts:PanelBaseWindow.setBackgroundCss
- [x] `panel_base_window_reset_background_css` -> panel-base-window.ts:PanelBaseWindow.resetBackgroundCss (shade () in panel-window.view.ts:shade)
- [x] `panel_base_window_orientation_changed` -> panel-base-window.ts:PanelBaseWindow.orientationChanged
- [x] `panel_base_window_set_plugin_data` -> panel-base-window.ts:PanelBaseWindow.setPluginData
- [x] `panel_base_window_set_plugin_enter_opacity` -> panel-base-window.ts:PanelBaseWindow.setPluginEnterOpacity
- [x] `panel_base_window_set_plugin_leave_opacity` -> panel-base-window.ts:PanelBaseWindow.setPluginLeaveOpacity
- [x] `panel_base_window_set_plugin_opacity` -> panel-base-window.ts:PanelBaseWindow.setPluginOpacity (external plugins only; the JS port has none yet, the host lists them)
- [x] `panel_base_window_set_plugin_background_color` -> panel-base-window.ts:PanelBaseWindow.setPluginBackgroundColor
- [x] `panel_base_window_set_plugin_background_image` -> panel-base-window.ts:PanelBaseWindow.setPluginBackgroundImage
- [x] `panel_base_window_set_borders` -> panel-base-window.ts:PanelBaseWindow.setBorders
- [x] `panel_base_window_get_borders` -> panel-base-window.ts:PanelBaseWindow.getBorders
- [x] `panel_base_window_opacity_enter` -> panel-base-window.ts:PanelBaseWindow.opacityEnter (the layer-shell recheck hook layerPointerIsOutside is absent on Broadway)
- [x] `panel_base_window_opacity_is_enter` -> panel-base-window.ts:PanelBaseWindow.getOpacityIsEnter
- [x] `panel_base_window_is_composited` -> panel-base-window.ts:PanelBaseWindow.getIsComposited
- [x] `panel_base_window_get_background_style` -> panel-base-window.ts:PanelBaseWindow.getBackgroundStyle
- [x] `panel_base_window_get_background_rgba` -> panel-base-window.ts:PanelBaseWindow.getBackgroundRgba
- [x] `panel_base_window_get_background_image` -> panel-base-window.ts:PanelBaseWindow.getBackgroundImage

## panel/panel-window.c

- [x] `panel_window_class_init` -> panel-window.ts:PanelWindow, uintSpecs, validatePropertyValue (style properties read in styleUpdated; the strut atoms become PanelWindowHost.setStruts)
- [x] `panel_window_decrease_size` -> panel-window.ts:PanelWindow.decreaseSize
- [x] `panel_window_force_redraw` -> panel-window.ts:PanelWindow.forceRedraw (connected to notify::scale-factor through PanelWindow.scaleChanged; the view calls it when the monitor scale changes)
- [x] `panel_window_is_active_changed` -> panel-window.ts:PanelWindow.isActiveChanged (connected on X11 only, panel-window.c:759; the Broadway build never calls it, so the view does not either)
- [x] `panel_window_keep_below` -> panel-window.ts:PanelWindow.keepBelowApply (returns at panel-window.c:670 without layer shell)
- [x] `panel_window_init` -> panel-window.ts:PanelWindow field initializers and init (gtk_drag_dest_set is the view's dragover listener)
- [x] `panel_window_get_property` -> panel-window.ts:PanelWindow.getProperty
- [x] `panel_window_set_property` -> panel-window.ts:PanelWindow.setProperty, setWindowProperty (span-monitors is ignored off X11, panel-window.c:981)
- [x] `panel_window_constructed` -> panel-window.ts:PanelWindow.constructed
- [x] `panel_window_finalize` -> panel-window.ts:PanelWindow.dispose
- [x] `panel_window_draw` -> panel-window.ts:PanelWindow.draw, painted by panel-window.view.ts:PanelWindowView.drawHandles
- [x] `panel_window_delete_event` -> panel-window.ts:PanelWindow.deleteEvent
- [x] `panel_window_enter_notify_event` -> panel-window.ts:PanelWindow.enterNotifyEvent (pointerenter has no inferior crossings)
- [x] `panel_window_leave_notify_event` -> panel-window.ts:PanelWindow.leaveNotifyEvent
- [x] `panel_window_drag_motion` -> panel-window.ts:PanelWindow.dragMotion
- [x] `panel_window_drag_leave` -> panel-window.ts:PanelWindow.dragLeave
- [x] `panel_window_motion_notify_event` -> panel-window.ts:PanelWindow.motionNotifyEvent (one GdkScreen, so the screen switch at panel-window.c:1297 never fires)
- [x] `panel_window_button_press_event` -> panel-window.ts:PanelWindow.buttonPressEvent (seat grab path, as patched for Broadway in xfce4-panel-e801d6e2-broadway.patch; the grab is pointer capture)
- [x] `panel_window_button_release_event` -> panel-window.ts:PanelWindow.buttonReleaseEvent
- [-] `set_anchor` EXCLUDED: HAVE_GTK_LAYER_SHELL only (panel-window.c:1477)
- [-] `set_anchor_default` EXCLUDED: HAVE_GTK_LAYER_SHELL only (panel-window.c:1477)
- [x] `panel_window_get_preferred_width` -> panel-window.ts:PanelWindow.getPreferredWidth (layer-shell anchor idle left out)
- [x] `panel_window_get_preferred_height` -> panel-window.ts:PanelWindow.getPreferredHeight
- [x] `panel_window_get_preferred_width_for_height` -> panel-window.ts:PanelWindow.getPreferredWidthForHeight
- [x] `panel_window_get_preferred_height_for_width` -> panel-window.ts:PanelWindow.getPreferredHeightForWidth
- [x] `panel_window_size_allocate` -> panel-window.ts:PanelWindow.sizeAllocate (negotiation entry PanelWindow.layout)
- [x] `panel_window_size_allocate_set_xy` -> panel-window.ts:PanelWindow.sizeAllocateSetXy
- [-] `panel_window_move_plugin` EXCLUDED: HAVE_GTK_LAYER_SHELL only (panel-window.c:1927)
- [x] `panel_window_move` -> panel-window.ts:PanelWindow.move (gtk_window_move branch)
- [x] `panel_window_get_position` -> panel-window.ts:PanelWindow.getPosition (gtk_window_get_position branch)
- [x] `panel_window_screen_changed` -> panel-window.ts:PanelWindow.screenChanged (one GdkScreen and the default XfwScreen)
- [x] `panel_window_style_updated` -> panel-window.ts:PanelWindow.styleUpdated (vgtk has no GTK style properties, so the defaults apply; called on vgtk:theme-changed)
- [-] `panel_window_filter` EXCLUDED: body is ENABLE_X11 only and returns GDK_FILTER_CONTINUE otherwise (panel-window.c:2068, 2119)
- [x] `set_all_provider_info` -> panel-window.ts:PanelWindow.setAllProviderInfo
- [x] `panel_window_realize` -> panel-window.ts:PanelWindow.realize (opaque region and the X11 filter have no Broadway effect)
- [-] `panel_window_hide` EXCLUDED: HAVE_GTK_LAYER_SHELL only (panel-window.c:2164)
- [-] `panel_window_unmap` EXCLUDED: HAVE_GTK_LAYER_SHELL only (panel-window.c:2164)
- [x] `panel_window_screen_struts_edge` -> panel-window.ts:PanelWindow.screenStrutsEdge
- [x] `panel_window_screen_struts_set` -> panel-window.ts:PanelWindow.screenStrutsSet (the C returns off X11 at panel-window.c:2302 and the gtk-shell shim derives the strut; the port hands the _NET_WM_STRUT_PARTIAL values to DisplayHost.setStrut through PanelWindowView.setStruts)
- [x] `panel_window_screen_update_borders` -> panel-window.ts:PanelWindow.screenUpdateBorders, computeBorders
- [x] `panel_window_snap_edge_gravity` -> panel-window.ts:PanelWindow.snapEdgeGravity
- [x] `panel_window_snap_position` -> panel-window.ts:PanelWindow.snapPositionCompute
- [-] `panel_window_layer_set_anchor` EXCLUDED: body is HAVE_GTK_LAYER_SHELL only (panel-window.c:2549)
- [x] `panel_window_display_layout_debug` -> panel-window.ts:PanelWindow.displayLayoutDebug (PANEL_DEBUG output through PanelWindowHost.debug)
- [-] `panel_window_screen_layout_changed_idle` EXCLUDED: HAVE_GTK_LAYER_SHELL only (panel-window.c:2734)
- [-] `panel_window_show` EXCLUDED: the idle panel_window_show is HAVE_GTK_LAYER_SHELL only (panel-window.c:2734); the X11 show path is in screenLayoutChanged
- [x] `panel_window_screen_layout_changed` -> panel-window.ts:PanelWindow.screenLayoutChanged (XfwMonitor connectors are the vgtk MonitorInfo ids)
- [-] `panel_window_active_window_monitors_idle` EXCLUDED: connected only with layer shell (panel-window.c:3052)
- [x] `panel_window_update_active_window` -> panel-window.ts:PanelWindow.updateActiveWindow
- [x] `panel_window_active_window_changed` -> panel-window.ts:PanelWindow.activeWindowChanged
- [x] `panel_window_pointer_is_outside` -> panel-window.ts:PanelWindow.pointerIsOutside (layer-shell recheck left out; the view tracks pointerenter and pointerleave)
- [x] `panel_window_active_window_geometry_changed` -> panel-window.ts:PanelWindow.activeWindowGeometryChanged (frame extent corrections are ENABLE_X11 only)
- [x] `panel_window_xfw_window_on_panel_monitor` -> panel-window.ts:PanelWindow.xfwWindowOnPanelMonitor (FALSE on Broadway: span-monitors stays FALSE, the layer-shell test is not built)
- [x] `panel_window_active_window_state_changed` -> panel-window.ts:PanelWindow.activeWindowStateChanged (non-X11 branch; dispatched by PanelWindow.xfwWindowChanged)
- [-] `panel_window_active_window_monitors` EXCLUDED: connected only with layer shell (panel-window.c:3052)
- [-] `panel_window_xfw_window_closed` EXCLUDED: connected only with layer shell (panel-window.c:3067)
- [-] `panel_window_plugins_get_embedded` EXCLUDED: called only with layer shell (panel-window.c:3442)
- [x] `panel_window_autohide_timeout` -> panel-window.ts:PanelWindow.autohideTimeout
- [x] `panel_window_autohide_timeout_destroy` -> panel-window.ts:PanelWindow.autohideTimeoutDestroy
- [x] `panel_window_cubic_ease_out` -> panel-autohide.ts:cubicEaseOut
- [x] `panel_window_autohide_ease_out` -> panel-window.ts:PanelWindow.autohideEaseOut (popdown-speed 0 on an edge panel divides by zero at panel-window.c:3524; the port stops there, see report)
- [x] `panel_window_autohide_ease_out_timeout_destroy` -> panel-window.ts:PanelWindow.autohideEaseOutTimeoutDestroy
- [x] `panel_window_autohide_queue` -> panel-window.ts:PanelWindow.autohideQueue
- [x] `panel_window_opacity_enter_timeout` -> panel-window.ts:PanelWindow.opacityEnterTimeout
- [x] `panel_window_opacity_enter_queue` -> panel-window.ts:PanelWindow.opacityEnterQueue
- [x] `panel_window_autohide_drag_motion` -> panel-window.ts:PanelWindow.autohideDragMotion
- [x] `panel_window_autohide_drag_leave` -> panel-window.ts:PanelWindow.autohideDragLeave
- [x] `panel_window_autohide_event` -> panel-window.ts:PanelWindow.autohideEvent
- [x] `panel_window_set_autohide_behavior` -> panel-window.ts:PanelWindow.setAutohideBehavior (hidden window from PanelWindowView.createAutohideWindow; G_BINDING_DEFAULT bindings in notifyProperty)
- [x] `panel_window_update_xfw_screen` -> panel-window.ts:PanelWindow.updateXfwScreen
- [x] `panel_window_menu_toggle_locked` -> panel-window.ts:PanelWindow.menuToggleLocked
- [x] `panel_window_menu_help` -> panel-window.ts:PanelWindow.menuHelp (panel-action 'window-help' reaches PanelApplicationHost.showHelp (null, null) in panel.worker.ts)
- [x] `panel_window_menu_deactivate` -> panel-window.ts:PanelWindow.menuDeactivate
- [x] `panel_window_menu_popup` -> panel-window.ts:PanelWindow.menuPopup, rendered by PanelWindowView.popupMenu (vgtk has no mnemonics)
- [x] `panel_window_plugins_update` -> panel-window.ts:PanelWindow.pluginsUpdate
- [x] `panel_window_plugin_emit_hidden_event` -> panel-window.ts:PanelWindow.pluginEmitHiddenEvent
- [x] `panel_window_plugin_set_mode` -> panel-window.ts:PanelWindow.pluginSetMode
- [x] `panel_window_plugin_set_size` -> panel-window.ts:PanelWindow.pluginSetSize
- [x] `panel_window_plugin_set_icon_size` -> panel-window.ts:PanelWindow.pluginSetIconSize
- [x] `panel_window_plugin_set_dark_mode` -> panel-window.ts:PanelWindow.pluginSetDarkMode
- [x] `panel_window_plugin_set_nrows` -> panel-window.ts:PanelWindow.pluginSetNrows
- [x] `panel_window_plugin_set_screen_position` -> panel-window.ts:PanelWindow.screenPosition, pluginSetScreenPosition
- [x] `panel_window_new` -> panel-window.ts:PanelWindow constructor
- [x] `panel_window_get_id` -> panel-window.ts:PanelWindow.getId
- [x] `panel_window_has_position` -> panel-window.ts:PanelWindow.hasPosition
- [x] `panel_window_set_provider_info` -> panel-window.ts:PanelWindow.setProviderInfo
- [x] `panel_window_freeze_autohide` -> panel-window.ts:PanelWindow.freezeAutohide
- [x] `panel_window_thaw_autohide` -> panel-window.ts:PanelWindow.thawAutohide
- [x] `panel_window_set_locked` -> panel-window.ts:PanelWindow.setLocked
- [x] `panel_window_get_locked` -> panel-window.ts:PanelWindow.getLocked
- [-] `panel_window_focus_x11` EXCLUDED: body is ENABLE_X11 only (panel-window.c:4438)
- [x] `panel_window_focus` -> panel-window.ts:PanelWindow.focus (gtk_window_present branch)
- [x] `panel_window_migrate_old_properties` -> panel-window.ts:migrateOldProperties (the running copy is panel-application.ts:PanelApplication.migrateOldProperties, called from xfconfWindowBindings; one of the two should go)
