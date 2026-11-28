# Status: external plugins (area external)

Lines for PORT_STATUS.md, in upstream file order. The panel side of the
external plugin protocol is translated; the wrapper program stays the wasm
wrapper-2.0, which the JS panel starts with launcher.spawn. The wrapper/
sections are new (the inventory lacks them) and follow
panel/panel-plugin-external.c in upstream order (wrapper/ after panel/).

## panel/panel-plugin-external-wrapper-broadway.c

- [x] `panel_plugin_external_wrapper_broadway_class_init` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway (class and method overrides)
- [x] `panel_plugin_external_wrapper_broadway_init` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway (field initializers, empty in C)
- [x] `panel_plugin_external_wrapper_broadway_constructed` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.constructor (bus.subscribe at org.xfce.PanelPlugin<id>)
- [x] `panel_plugin_external_wrapper_broadway_finalize` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.dispose
- [x] `panel_plugin_external_wrapper_broadway_window_configured` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.windowConfigured (the view reports the panel window's size-allocate, panel-plugin-external.view.ts:ExternalPluginsView.insert)
- [x] `panel_plugin_external_wrapper_broadway_size_allocate` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.sizeAllocate (allocation measured by panel-plugin-external.view.ts:ExternalPluginsView.geometry)
- [x] `panel_plugin_external_wrapper_broadway_spawn` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.spawnImpl (launcher.spawn; launcher.waitForExit reaps)
- [x] `panel_plugin_external_wrapper_broadway_get_argv` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.getArgv
- [x] `panel_plugin_external_wrapper_broadway_set_background_color` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.setBackgroundColorImpl (X11 only, empty in C)
- [x] `panel_plugin_external_wrapper_broadway_set_background_image` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.setBackgroundImageImpl (X11 only, empty in C)
- [x] `panel_plugin_external_wrapper_broadway_set_geometry` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.setGeometryImpl
- [x] `panel_plugin_external_wrapper_broadway_proxy_set_requisition` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.proxySetRequisition
- [x] `panel_plugin_external_wrapper_broadway_proxy_embedded` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.proxyEmbedded (also resends the last slot geometry, see the file's comment)
- [x] `panel_plugin_external_wrapper_broadway_proxy_pointer_enter` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.proxyPointerEnter (synthetic pointerenter on the panel window, panel-plugin-external.view.ts:ExternalPluginsView.receive)
- [x] `panel_plugin_external_wrapper_broadway_proxy_pointer_leave` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.proxyPointerLeave
- [x] `panel_plugin_external_wrapper_broadway_pointer_is_outside` -> panel-plugin-external-wrapper-broadway.ts:PanelPluginExternalWrapperBroadway.pointerIsOutsideImpl

## panel/panel-plugin-external-wrapper-wayland.c

- [-] `panel_plugin_external_wrapper_wayland_class_init` EXCLUDED: HAVE_GTK_LAYER_SHELL off, -Dgtk-layer-shell=disabled (build-xfce-panel-wasm.sh:185, panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_init` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_constructed` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_finalize` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_size_allocate` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_spawn` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_get_argv` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_set_background_color` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_set_background_image` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_set_geometry` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_proxy_set_requisition` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_proxy_embedded` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_proxy_pointer_enter` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_proxy_pointer_leave` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)
- [-] `panel_plugin_external_wrapper_wayland_pointer_is_outside` EXCLUDED: HAVE_GTK_LAYER_SHELL off (panel-plugin-external-wrapper.c:35)

## panel/panel-plugin-external-wrapper-x11.c

- [-] `panel_plugin_external_wrapper_x11_class_init` EXCLUDED: ENABLE_X11 off, -Dx11=disabled (build-xfce-panel-wasm.sh:184, panel-plugin-external-wrapper.c:26)
- [-] `panel_plugin_external_wrapper_x11_init` EXCLUDED: ENABLE_X11 off (panel-plugin-external-wrapper.c:26)
- [-] `panel_plugin_external_wrapper_x11_size_allocate` EXCLUDED: ENABLE_X11 off (panel-plugin-external-wrapper.c:26)
- [-] `panel_plugin_external_wrapper_x11_get_argv` EXCLUDED: ENABLE_X11 off (panel-plugin-external-wrapper.c:26)
- [-] `panel_plugin_external_wrapper_x11_spawn_child_setup` EXCLUDED: ENABLE_X11 off (panel-plugin-external-wrapper.c:26)
- [-] `panel_plugin_external_wrapper_x11_spawn` EXCLUDED: ENABLE_X11 off (panel-plugin-external-wrapper.c:26)
- [-] `panel_plugin_external_wrapper_x11_set_background_color` EXCLUDED: ENABLE_X11 off (panel-plugin-external-wrapper.c:26)
- [-] `panel_plugin_external_wrapper_x11_set_background_image` EXCLUDED: ENABLE_X11 off (panel-plugin-external-wrapper.c:26)
- [-] `panel_plugin_external_wrapper_x11_set_geometry` EXCLUDED: ENABLE_X11 off (panel-plugin-external-wrapper.c:26)
- [-] `panel_plugin_external_wrapper_x11_pointer_is_outside` EXCLUDED: ENABLE_X11 off (panel-plugin-external-wrapper.c:26)
- [-] `panel_plugin_external_wrapper_x11_socket_plug_added` EXCLUDED: ENABLE_X11 off (panel-plugin-external-wrapper.c:26)
- [-] `panel_plugin_external_wrapper_x11_socket_plug_removed` EXCLUDED: ENABLE_X11 off (panel-plugin-external-wrapper.c:26)

## panel/panel-plugin-external-wrapper.c

- [x] `panel_plugin_external_wrapper_class_init` -> panel-plugin-external-wrapper.ts:PanelPluginExternalWrapper (class, overrides and the remote-event-result signal as connectRemoteEventResult)
- [x] `panel_plugin_external_wrapper_init` -> panel-plugin-external-wrapper.ts:PanelPluginExternalWrapper (field initializers, empty in C)
- [x] `panel_plugin_external_wrapper_get_property` -> panel-plugin-external-wrapper.ts:PanelPluginExternalWrapper.exported (PROP_SKELETON)
- [x] `panel_plugin_external_wrapper_constructed` -> panel-plugin-external-wrapper.ts:PanelPluginExternalWrapper.constructor (bus.exportObject at /org/xfce/Panel/Wrapper/<id>)
- [x] `panel_plugin_external_wrapper_finalize` -> panel-plugin-external-wrapper.ts:PanelPluginExternalWrapper.dispose
- [x] `panel_plugin_external_wrapper_get_argv` -> panel-plugin-external-wrapper.ts:PanelPluginExternalWrapper.getArgv
- [x] `panel_plugin_external_wrapper_gvalue_prop_to_gvariant` -> panel-plugin-external-wrapper.ts:gvaluePropToGvariant
- [x] `panel_plugin_external_wrapper_set_properties` -> panel-plugin-external-wrapper.ts:PanelPluginExternalWrapper.setPropertiesImpl
- [x] `panel_plugin_external_wrapper_remote_event` -> panel-plugin-external-wrapper.ts:PanelPluginExternalWrapper.remoteEventImpl
- [x] `panel_plugin_external_wrapper_get_show_configure` -> panel-plugin-external-wrapper.ts:PanelPluginExternalWrapper.getShowConfigureImpl
- [x] `panel_plugin_external_wrapper_get_show_about` -> panel-plugin-external-wrapper.ts:PanelPluginExternalWrapper.getShowAboutImpl
- [x] `panel_plugin_external_wrapper_dbus_provider_signal` -> panel-plugin-external-wrapper.ts:PanelPluginExternalWrapper.dbusProviderSignal
- [x] `panel_plugin_external_wrapper_dbus_remote_event_result` -> panel-plugin-external-wrapper.ts:PanelPluginExternalWrapper.dbusRemoteEventResult
- [x] `panel_plugin_external_wrapper_new` -> panel-plugin-external-host.ts:panelPluginExternalWrapperNew

## panel/panel-plugin-external.c

- [x] `panel_plugin_external_class_init` -> panel-plugin-external.ts:PanelPluginExternal (class, abstract virtual functions, construct-only fields)
- [x] `panel_plugin_external_init` -> panel-plugin-external.ts:PanelPluginExternal.constructor (field initializers; notify::sensitive is setSensitive)
- [x] `panel_plugin_external_provider_init` -> panel-plugin-external.ts:PanelPluginExternal (implements PanelCoreProvider and the panel window's PanelPluginProvider)
- [x] `plugin_property_free` -> panel-plugin-external.ts:PanelPluginExternal.queueSendToChild (dropped queue arrays are garbage collected)
- [x] `panel_plugin_external_finalize` -> panel-plugin-external.ts:PanelPluginExternal.dispose
- [x] `panel_plugin_external_get_property` -> panel-plugin-external.ts:PanelPluginExternal.module, uniqueId, arguments (readonly fields)
- [x] `panel_plugin_external_set_property` -> panel-plugin-external.ts:PanelPluginExternal.constructor (construct-only)
- [x] `panel_plugin_external_realize` -> panel-plugin-external.ts:PanelPluginExternal.realize (called by panel-plugin-external-host.ts:ExternalPlugins.sync)
- [x] `panel_plugin_external_unrealize` -> panel-plugin-external.ts:PanelPluginExternal.unrealize
- [x] `panel_plugin_external_child_ask_restart_dialog` -> panel-plugin-external.ts:PanelPluginExternal.askRestartTexts and panel-plugin-external.view.ts:ExternalPluginsView.askRestart
- [x] `panel_plugin_external_remove` -> panel-plugin-external.ts:PanelPluginExternal.remove
- [x] `panel_plugin_external_child_ask_restart` -> panel-plugin-external.ts:PanelPluginExternal.childAskRestart
- [x] `panel_plugin_external_child_spawn` -> panel-plugin-external.ts:PanelPluginExternal.childSpawn (gdb and valgrind branches included)
- [x] `panel_plugin_external_child_respawn` -> panel-plugin-external.ts:PanelPluginExternal.childRespawn
- [x] `panel_plugin_external_child_respawn_destroyed` -> panel-plugin-external.ts:PanelPluginExternal.childRespawnSchedule (the reset of spawnTimeout)
- [x] `panel_plugin_external_child_respawn_schedule` -> panel-plugin-external.ts:PanelPluginExternal.childRespawnSchedule
- [x] `panel_plugin_external_child_watch` -> panel-plugin-external.ts:PanelPluginExternal.childWatch (launcher.waitForExit raw wait status)
- [x] `panel_plugin_external_child_watch_destroyed` -> panel-plugin-external.ts:PanelPluginExternal.childSpawn (the reset of watchId)
- [x] `panel_plugin_external_queue_send_to_child` -> panel-plugin-external.ts:PanelPluginExternal.queueSendToChild
- [x] `panel_plugin_external_get_name` -> panel-plugin-external.ts:PanelPluginExternal.getName
- [x] `panel_plugin_external_get_unique_id` -> panel-plugin-external.ts:PanelPluginExternal.getUniqueId
- [x] `panel_plugin_external_hidden_event` -> panel-plugin-external.ts:PanelPluginExternal.hiddenEvent
- [x] `panel_plugin_external_set_size` -> panel-plugin-external.ts:PanelPluginExternal.setSize
- [x] `panel_plugin_external_set_icon_size` -> panel-plugin-external.ts:PanelPluginExternal.setIconSize
- [x] `panel_plugin_external_set_dark_mode` -> panel-plugin-external.ts:PanelPluginExternal.setDarkMode
- [x] `panel_plugin_external_set_mode` -> panel-plugin-external.ts:PanelPluginExternal.setMode
- [x] `panel_plugin_external_set_nrows` -> panel-plugin-external.ts:PanelPluginExternal.setNrows
- [x] `panel_plugin_external_set_screen_position` -> panel-plugin-external.ts:PanelPluginExternal.setScreenPosition
- [x] `panel_plugin_external_save` -> panel-plugin-external.ts:PanelPluginExternal.save
- [x] `panel_plugin_external_get_show_configure` -> panel-plugin-external.ts:PanelPluginExternal.getShowConfigure
- [x] `panel_plugin_external_show_configure` -> panel-plugin-external.ts:PanelPluginExternal.showConfigure
- [x] `panel_plugin_external_get_show_about` -> panel-plugin-external.ts:PanelPluginExternal.getShowAbout
- [x] `panel_plugin_external_show_about` -> panel-plugin-external.ts:PanelPluginExternal.showAbout
- [x] `panel_plugin_external_removed` -> panel-plugin-external.ts:PanelPluginExternal.removed
- [x] `panel_plugin_external_remote_event` -> panel-plugin-external.ts:PanelPluginExternal.remoteEvent
- [x] `panel_plugin_external_set_locked` -> panel-plugin-external.ts:PanelPluginExternal.setLocked
- [x] `panel_plugin_external_ask_remove` -> panel-plugin-external.ts:PanelPluginExternal.askRemove
- [x] `panel_plugin_external_set_sensitive` -> panel-plugin-external.ts:PanelPluginExternal.setSensitive
- [x] `panel_plugin_external_queue_add` -> panel-plugin-external.ts:PanelPluginExternal.queueAdd
- [x] `panel_plugin_external_queue_add_action` -> panel-plugin-external.ts:PanelPluginExternal.queueAddAction
- [x] `panel_plugin_external_restart` -> panel-plugin-external.ts:PanelPluginExternal.restart
- [x] `panel_plugin_external_set_opacity` -> panel-plugin-external.ts:PanelPluginExternal.setOpacity
- [x] `panel_plugin_external_set_background_color` -> panel-plugin-external.ts:PanelPluginExternal.setBackgroundColor
- [x] `panel_plugin_external_set_background_image` -> panel-plugin-external.ts:PanelPluginExternal.setBackgroundImage
- [x] `panel_plugin_external_set_geometry` -> panel-plugin-external.ts:PanelPluginExternal.setGeometry
- [x] `panel_plugin_external_pointer_is_outside` -> panel-plugin-external.ts:PanelPluginExternal.pointerIsOutside
- [x] `panel_plugin_external_get_embedded` -> panel-plugin-external.ts:PanelPluginExternal.getEmbedded
- [x] `panel_plugin_external_set_embedded` -> panel-plugin-external.ts:PanelPluginExternal.setEmbedded
- [x] `panel_plugin_external_get_pid` -> panel-plugin-external.ts:PanelPluginExternal.getPid

## wrapper/main.c

- [ ] `wrapper_gproxy_name_owner_changed` open: runs as the wasm program wrapper-2.0, which the JS panel spawns; no JS wrapper exists
- [ ] `wrapper_gproxy_set` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_gproxy_remote_event` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `main` open: runs as the wasm program wrapper-2.0; no JS wrapper exists

## wrapper/wrapper-module.c

- [ ] `wrapper_module_static_lookup` open: runs as the wasm program wrapper-2.0 (Docklike linked in); no JS wrapper exists
- [ ] `wrapper_module_class_init` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_module_init` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_module_dispose` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_module_load` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_module_unload` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_module_new` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_module_new_provider` open: runs as the wasm program wrapper-2.0; no JS wrapper exists

## wrapper/wrapper-plug.c

- [ ] `wrapper_plug_default_init` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_new` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_proxy_provider_signal` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_proxy_remote_event_result` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_set_background_color` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_set_background_image` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_set_monitor` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_set_geometry` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_proxy_method_call_sync` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_proxy_method_call_finish` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_proxy_method_call` open: runs as the wasm program wrapper-2.0; no JS wrapper exists

## wrapper/wrapper-plug-broadway.c

- [ ] `wrapper_plug_broadway_class_init` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_window_state_changed` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_active_window_changed` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_init` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_finalize` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_enter_notify_event` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_leave_notify_event` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_motion_notify_event` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_realize` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_get_preferred_width` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_get_preferred_height` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_size_allocate` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_child_size_allocate` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_iface_init` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_proxy_provider_signal` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_proxy_remote_event_result` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_set_monitor` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_set_geometry` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_handle_pointer_is_outside` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_name_vanished` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_name_lost` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_name_acquired` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_own_name` open: runs as the wasm program wrapper-2.0; no JS wrapper exists
- [ ] `wrapper_plug_broadway_new` open: runs as the wasm program wrapper-2.0; no JS wrapper exists

## wrapper/wrapper-plug-wayland.c

- [-] `wrapper_plug_wayland_class_init` EXCLUDED: HAVE_GTK_LAYER_SHELL off, -Dgtk-layer-shell=disabled (build-xfce-panel-wasm.sh:185, wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_window_state_changed` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_active_window_changed` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_init` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_finalize` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_enter_notify_event` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_leave_notify_event` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_motion_notify_event` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_realize` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_size_allocate` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_child_size_allocate` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_iface_init` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_proxy_provider_signal` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_proxy_remote_event_result` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_set_monitor` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_set_geometry` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_handle_pointer_is_outside` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_name_vanished` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_name_lost` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_name_acquired` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_own_name` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)
- [-] `wrapper_plug_wayland_new` EXCLUDED: HAVE_GTK_LAYER_SHELL off (wrapper-plug.c:31)

## wrapper/wrapper-plug-x11.c

- [-] `wrapper_plug_x11_class_init` EXCLUDED: ENABLE_X11 off, -Dx11=disabled (build-xfce-panel-wasm.sh:184, wrapper-plug.c:21)
- [-] `wrapper_plug_x11_init` EXCLUDED: ENABLE_X11 off (wrapper-plug.c:21)
- [-] `wrapper_plug_x11_finalize` EXCLUDED: ENABLE_X11 off (wrapper-plug.c:21)
- [-] `wrapper_plug_x11_child_size_allocate` EXCLUDED: ENABLE_X11 off (wrapper-plug.c:21)
- [-] `wrapper_plug_x11_iface_init` EXCLUDED: ENABLE_X11 off (wrapper-plug.c:21)
- [-] `wrapper_plug_x11_proxy_provider_signal` EXCLUDED: ENABLE_X11 off (wrapper-plug.c:21)
- [-] `wrapper_plug_x11_proxy_remote_event_result` EXCLUDED: ENABLE_X11 off (wrapper-plug.c:21)
- [-] `wrapper_plug_x11_set_background_color` EXCLUDED: ENABLE_X11 off (wrapper-plug.c:21)
- [-] `wrapper_plug_x11_set_background_image` EXCLUDED: ENABLE_X11 off (wrapper-plug.c:21)
- [-] `wrapper_plug_x11_set_geometry` EXCLUDED: ENABLE_X11 off (wrapper-plug.c:21)
- [-] `wrapper_plug_x11_new` EXCLUDED: ENABLE_X11 off (wrapper-plug.c:21)
