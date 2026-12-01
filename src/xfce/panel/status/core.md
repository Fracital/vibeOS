## panel/main.c

- [x] `panel_callback_handler` -> panel-cli.ts:parsePanelOptions (the set closure: MAX (0, atoi (value)), 0 without a value)
- [ ] `panel_signal_handler` open: SIGUSR1 restart and SIGINT/SIGQUIT/SIGTERM/SIGABRT quit need a signal disposition seam for the boot port; NativeBootProcess (vgtk/platform/nativePorts.ts) is given to the session port only
- [ ] `panel_sm_client_replaced` open: the JS panel has no XfceSessionClient (XSMP over ICE); whether the wasm panel's client connects on Broadway is not established
- [ ] `panel_sm_client_quit` open: same as panel_sm_client_replaced
- [-] `panel_debug_notify_proxy` EXCLUDED: it runs external plugins under gdb or valgrind found in PATH (main.c:168), and the JS panel starts no wrapper process
- [x] `panel_dbus_name_lost` -> port-service.ts:start.own (a failed RequestName stops the launch, as gtk_main_quit before load)
- [x] `panel_dbus_name_acquired` -> port-service.ts:start.ensureWorker and panel-core.ts:PanelCore.loadApplication (panel_application_load after the view is up)
- [ ] `main` open: option parsing, --version, the client calls and their error texts -> panel-cli.ts:runPanelClient; launch_panel -> port-service.ts:start. Missing: xfce_dialog_show_error and the "Do you want to start the panel?" confirmation go to stderr (no display in a command process), the session client, signal handlers, xfw_set_client_type, "Restarting..." output

## panel/panel-application.c

- [x] `panel_application_class_init` -> panel-application.ts:PanelApplication (GObject class becomes the TS class)
- [x] `panel_application_init` -> panel-application.ts:PanelApplication.constructor and PanelApplication.init (configver migration, force-all-internal/external; the Wayland warnings are #ifdef ENABLE_WAYLAND)
- [x] `panel_application_finalize` -> panel-application.ts:PanelApplication.finalize (SAVE_PLUGIN_PROVIDERS; the X11 timeout source is #ifdef ENABLE_X11)
- [x] `panel_application_xfconf_window_bindings` -> panel-application.ts:PanelApplication.xfconfWindowBindings (old property migration and locking; the bound properties are the worker's reload of the channel)
- [x] `panel_application_remove_plugin_dialog` -> panel-application.ts:PanelApplication.removePluginDialog, panel-dialogs.ts:removePluginDialogText, panel-dialogs.view.ts:showCoreDialog remove-plugin
- [x] `panel_application_plugin_delete_config` -> panel-application.ts:PanelApplication.pluginDeleteConfig
- [x] `panel_application_load_real` -> panel-application.ts:PanelApplication.loadReal
- [-] `panel_application_wait_for_window_manager` EXCLUDED: #ifdef ENABLE_X11 (panel-application.c:538), the wasm build is -Dx11=disabled
- [-] `panel_application_wait_for_window_manager_destroyed` EXCLUDED: #ifdef ENABLE_X11 (panel-application.c:565)
- [x] `panel_application_plugin_move_drag_data_get` -> panel-application.ts:PanelApplication.pluginMoveDragDataGet
- [x] `panel_application_plugin_move_drag_end` -> panel-application.ts:PanelApplication.pluginMoveDragEnd (view sends panel-plugin-move-end)
- [x] `panel_application_plugin_move` -> panel-application.ts:PanelApplication.pluginMove (the drag itself is the view's, message panel-plugin-move)
- [x] `panel_application_plugin_remove` -> panel-application.ts:PanelApplication.pluginRemove
- [x] `panel_application_plugin_provider_signal` -> panel-application.ts:PanelApplication.pluginProviderSignal (the Wayland MOVE branch is not taken on Broadway)
- [x] `panel_application_plugin_insert` -> panel-application.ts:PanelApplication.pluginInsert
- [x] `panel_application_dialog_destroyed` -> panel-application.ts:PanelApplication.dialogDestroyed
- [x] `panel_application_drag_data_received` -> panel-application.ts:PanelApplication.dragDataReceived
- [x] `panel_application_drag_motion` -> panel-application.ts:PanelApplication.dragMotion
- [x] `panel_application_drag_drop` -> panel-application.ts:PanelApplication.dragDrop
- [x] `panel_application_drag_leave` -> panel-application.ts:PanelApplication.dragLeave
- [x] `panel_application_window_id_exists` -> panel-application.ts:PanelApplication.windowIdExists
- [x] `panel_application_get` -> panel-core.ts:PanelCore.create (one application per panel worker)
- [x] `panel_application_load` -> panel-application.ts:PanelApplication.load (the X11 WM_Sn wait is #ifdef ENABLE_X11)
- [x] `panel_application_save` -> panel-application.ts:PanelApplication.save
- [x] `panel_application_save_window` -> panel-application.ts:PanelApplication.saveWindow
- [x] `panel_application_take_dialog` -> panel-application.ts:PanelApplication.takeDialog
- [x] `panel_application_destroy_dialogs` -> panel-application.ts:PanelApplication.destroyDialogs
- [x] `panel_application_add_new_item` -> panel-application.ts:PanelApplication.addNewItem
- [x] `panel_application_new_window` -> panel-application.ts:PanelApplication.newWindow (the itembar property bindings are the view's metrics per render)
- [x] `panel_application_remove_window` -> panel-application.ts:PanelApplication.removeWindow
- [x] `panel_application_get_windows` -> panel-application.ts:PanelApplication.getWindows
- [x] `panel_application_get_window` -> panel-application.ts:PanelApplication.getWindow
- [x] `panel_application_window_select` -> panel-application.ts:PanelApplication.windowSelect (view message panel-active)
- [x] `panel_application_windows_blocked` -> panel-application.ts:PanelApplication.windowsBlocked (view message panel-autohide)
- [x] `panel_application_get_locked` -> panel-application.ts:PanelApplication.getLocked
- [x] `panel_application_logout` -> panel-application.ts:PanelApplication.logout (no XfceSessionClient, so the SESSION_MANAGER fallback)

## panel/panel-dbus-client.c

- [x] `panel_dbus_client_get_proxy` -> panel-dbus-client.ts:panelDBusClientGetProxy
- [x] `panel_dbus_client_display_preferences_dialog` -> panel-dbus-client.ts:panelDBusClientDisplayPreferencesDialog
- [x] `panel_dbus_client_display_items_dialog` -> panel-dbus-client.ts:panelDBusClientDisplayItemsDialog
- [x] `panel_dbus_client_save` -> panel-dbus-client.ts:panelDBusClientSave
- [x] `panel_dbus_client_add_new_item` -> panel-dbus-client.ts:panelDBusClientAddNewItem
- [x] `panel_dbus_client_gtype_from_string` -> panel-dbus-client.ts:panelDBusClientGtypeFromString
- [x] `panel_dbus_client_plugin_event` -> panel-dbus-client.ts:panelDBusClientPluginEvent and parsePanelEvent (g_ascii_strtoll base 0, g_ascii_strtod)
- [x] `panel_dbus_client_terminate` -> panel-dbus-client.ts:panelDBusClientTerminate

## panel/panel-dbus-service.c

- [x] `panel_dbus_service_class_init` -> panel-dbus-service.ts:PanelDBusService (GObject class becomes the TS class)
- [x] `panel_dbus_service_init` -> panel-dbus-service.ts:PanelDBusService.constructor (export with the XML's signatures); the long-lived export is port-service.ts:start.own
- [x] `panel_dbus_service_finalize` -> panel-dbus-service.ts:PanelDBusService.finalize
- [x] `panel_dbus_service_display_preferences_dialog` -> panel-dbus-service.ts:PanelDBusService.displayPreferencesDialog (socket-id is passed through; plug embedding is the prefs area's)
- [x] `panel_dbus_service_display_items_dialog` -> panel-dbus-service.ts:PanelDBusService.displayItemsDialog
- [x] `panel_dbus_service_save` -> panel-dbus-service.ts:PanelDBusService.save (SAVE_EVERYTHING via panel-core.ts:PanelCore.saveEverything)
- [x] `panel_dbus_service_add_new_item` -> panel-dbus-service.ts:PanelDBusService.addNewItem
- [x] `panel_dbus_service_plugin_event` -> panel-dbus-service.ts:PanelDBusService.pluginEvent
- [x] `panel_dbus_service_terminate` -> panel-dbus-service.ts:PanelDBusService.terminate
- [x] `panel_dbus_service_plugin_event_free` -> panel-dbus-service.ts:PanelDBusService.pluginEventFree
- [x] `panel_dbus_service_plugin_event_result` -> panel-dbus-service.ts:PanelDBusService.pluginEventResult
- [x] `panel_dbus_service_get` -> panel-core.ts:PanelCore.dbusService (one dispatching service per worker)
- [x] `panel_dbus_service_exit_panel` -> panel-dbus-service.ts:PanelDBusService.exitPanel (no session client to discard)
- [x] `panel_dbus_service_get_restart` -> panel-dbus-service.ts:PanelDBusService.getRestart

## panel/panel-dialogs.c

- [x] `panel_dialogs_show_about_email_hook` -> panel-dialogs.ts:panelDialogsShowAboutEmailHook
- [x] `panel_dialogs_show_about` -> panel-dialogs.ts:panelDialogsAboutModel, panel-core.ts:PanelCore.showAbout (logo lookup at 128 px), panel-dialogs.view.ts:aboutDialog (vgtk GtkAboutDialog, modal as gtk_dialog_run makes it; activate-link goes to the worker's email hook, which opens Tic-Tac-Toe for mailto:tictactoe%40xfce.org and hides the dialog)
- [x] `panel_dialogs_choose_panel_combo_get_id` -> panel-dialogs.ts:panelDialogsChoosePanelComboGetId
- [x] `panel_dialogs_choose_panel_combo_changed` -> panel-dialogs.ts:panelDialogsChoosePanelComboChanged
- [x] `panel_dialogs_choose_panel` -> panel-dialogs.ts:panelDialogsChoosePanel, panel-dialogs.view.ts:showCoreDialog choose-panel
- [x] `panel_dialogs_kiosk_warning` -> panel-dialogs.ts:panelDialogsKioskWarning

## panel/panel-itembar.c

- [x] `panel_itembar_class_init` -> panel-itembar.ts:PanelItembar (class, properties and the changed signal)
- [x] `panel_itembar_init` -> panel-itembar.ts:PanelItembar fields
- [x] `panel_itembar_set_property` -> panel-itembar.ts:PanelItembar.setProperty
- [x] `panel_itembar_get_property` -> panel-itembar.ts:PanelItembar (every property is write-only; nothing to read)
- [x] `panel_itembar_finalize` -> panel-itembar.ts:PanelItembar (garbage collected; no children assertion)
- [x] `panel_itembar_get_preferred_length` -> panel-itembar.ts:PanelItembar.getPreferredLength
- [x] `panel_itembar_get_preferred_width` -> panel-itembar.ts:PanelItembar.getPreferredWidth
- [x] `panel_itembar_get_preferred_height` -> panel-itembar.ts:PanelItembar.getPreferredHeight
- [x] `panel_itembar_size_allocate` -> panel-itembar.ts:PanelItembar.sizeAllocate
- [x] `panel_itembar_draw` -> panel-itembar.ts:PanelItembar.draw (the rectangle; painting it is panel-window.view.ts's)
- [x] `panel_itembar_add` -> panel-itembar.ts:PanelItembar.add
- [-] `panel_itembar_unref` EXCLUDED: it drops leaked GObject references after a remove (panel-itembar.c:842); TS objects have no reference counts
- [x] `panel_itembar_remove` -> panel-itembar.ts:PanelItembar.remove
- [x] `panel_itembar_forall` -> panel-itembar.ts:PanelItembar.forall
- [x] `panel_itembar_child_type` -> panel-itembar.ts:ItembarChild (any widget)
- [x] `panel_itembar_set_child_property` -> panel-itembar.ts:PanelItembar.setChildProperty
- [x] `panel_itembar_get_child_property` -> panel-itembar.ts:PanelItembar.getChildProperty
- [x] `panel_itembar_get_child` -> panel-itembar.ts:PanelItembar.getChild
- [x] `panel_itembar_new` -> panel-itembar.ts:PanelItembar.constructor
- [x] `panel_itembar_insert` -> panel-itembar.ts:PanelItembar.insert
- [x] `panel_itembar_reorder_child` -> panel-itembar.ts:PanelItembar.reorderChild
- [x] `panel_itembar_get_child_index` -> panel-itembar.ts:PanelItembar.getChildIndex
- [x] `panel_itembar_get_n_children` -> panel-itembar.ts:PanelItembar.getNChildren
- [x] `panel_itembar_get_drop_index` -> panel-itembar.ts:PanelItembar.getDropIndex
- [x] `panel_itembar_set_drop_highlight_item` -> panel-itembar.ts:PanelItembar.setDropHighlightItem

## panel/panel-module-factory.c

- [x] `panel_module_factory_class_init` -> panel-module-factory.ts:PanelModuleFactory (unique-changed is connectUniqueChanged)
- [x] `panel_module_factory_init` -> panel-module-factory.ts:PanelModuleFactory.init
- [x] `panel_module_factory_finalize` -> panel-module-factory.ts:PanelModuleFactory.finalize
- [x] `panel_module_factory_load_modules_dir` -> panel-module-factory.ts:PanelModuleFactory.loadModulesDir
- [x] `panel_module_factory_load_modules` -> panel-module-factory.ts:PanelModuleFactory.pluginDirs and loadModules (the shipped .desktop files are embedded as shippedPanelData)
- [x] `panel_module_factory_modules_cleanup` -> panel-module-factory.ts:PanelModuleFactory.modulesCleanup
- [x] `panel_module_factory_remove_plugin` -> panel-module-factory.ts:PanelModuleFactory.removePlugin (the weak ref is destroyPlugin)
- [x] `panel_module_factory_unique_id_exists` -> panel-module-factory.ts:PanelModuleFactory.uniqueIdExists
- [x] `panel_module_factory_get` -> panel-core.ts:PanelCore.create (one factory per worker)
- [x] `panel_module_factory_force_run_mode` -> panel-module-factory.ts:PanelModuleFactory.forceRunMode
- [x] `panel_module_factory_has_launcher` -> panel-module-factory.ts:PanelModuleFactory.hasLauncher
- [x] `panel_module_factory_emit_unique_changed` -> panel-module-factory.ts:PanelModuleFactory.emitUniqueChanged
- [x] `panel_module_factory_get_modules` -> panel-module-factory.ts:PanelModuleFactory.getModules
- [x] `panel_module_factory_has_module` -> panel-module-factory.ts:PanelModuleFactory.hasModule
- [x] `panel_module_factory_get_plugins` -> panel-module-factory.ts:PanelModuleFactory.getPlugins
- [x] `panel_module_factory_new_plugin` -> panel-module-factory.ts:PanelModuleFactory.newPlugin

## panel/panel-module-static.c

- [x] `panel_module_static_lookup` -> panel-module-static.ts:panelModuleStaticLookup (the modules linked into the JS panel; wasmStaticPlugins keeps the wasm table)

## panel/panel-module.c

- [x] `panel_module_class_init` -> panel-module.ts:PanelModule (GTypeModule class becomes the TS class)
- [x] `panel_module_init` -> panel-module.ts:PanelModule.constructor
- [x] `panel_module_dispose` -> panel-module.ts:PanelModule.dispose
- [x] `panel_module_load` -> panel-module.ts:PanelModule.load (PANEL_STATIC_PLUGINS branch; g_module_open is unreachable in the static build)
- [x] `panel_module_unload` -> panel-module.ts:PanelModule.unload
- [x] `panel_module_plugin_destroyed` -> panel-module.ts:PanelModule.pluginDestroyed
- [x] `panel_module_new_from_desktop_file` -> panel-module.ts:PanelModule.newFromDesktopFile and XfceRcSimple (PANEL_STATIC_PLUGINS branch)
- [x] `panel_module_new_plugin` -> panel-module.ts:PanelModule.newPlugin (internal plugins come from the worker, external ones from the external area)
- [x] `panel_module_get_name` -> panel-module.ts:PanelModule.getName
- [x] `panel_module_get_filename` -> panel-module.ts:PanelModule.getFilename
- [x] `panel_module_get_display_name` -> panel-module.ts:PanelModule.getDisplayName
- [x] `panel_module_get_comment` -> panel-module.ts:PanelModule.getComment
- [x] `panel_module_get_icon_name` -> panel-module.ts:PanelModule.getIconName
- [x] `panel_module_get_api` -> panel-module.ts:PanelModule.getApi
- [x] `panel_module_get_from_plugin_provider` -> panel-module.ts:panelModuleGetFromPluginProvider
- [x] `panel_module_is_valid` -> panel-module.ts:PanelModule.isValid
- [x] `panel_module_is_unique` -> panel-module.ts:PanelModule.isUnique
- [x] `panel_module_is_usable` -> panel-module.ts:PanelModule.isUsable (one GdkScreen on Broadway)

## common/panel-debug.c

- [x] `panel_debug_init` -> panel-debug.ts:panelDebugInit (gParseDebugString for g_parse_debug_string)
- [x] `panel_debug_print` -> panel-debug.ts:panelDebugPrint
- [x] `panel_debug_has_domain` -> panel-debug.ts:panelDebugHasDomain
- [x] `panel_debug` -> panel-debug.ts:panelDebug
- [x] `panel_debug_filtered` -> panel-debug.ts:panelDebugFiltered

## common/panel-utils.c

- [ ] `panel_utils_help_button_clicked` open: belongs to the plugin dialogs built with panel_utils_builder_new (plugin areas)
- [x] `panel_utils_block_autohide` -> panel-utils.view.ts:panelUtilsBlockAutohide (xfce_panel_plugin_block_autohide through PanelDialogAutohideLocks, whose per plugin id counter survives the view's re-renders)
- [x] `panel_utils_unblock_autohide` -> panel-utils.view.ts:panelUtilsUnblockAutohide
- [ ] `panel_utils_builder_new` partial: its "show" and "hide" autohide handlers are panel-utils.view.ts:panelUtilsBuilderConnectAutohide, connected in panel.view.ts:openProperties for the clock and generic properties dialogs and in LauncherDialogs.open; the GtkBuilder resources, take_window and the close and help buttons belong to each plugin's dialog view
- [x] `panel_utils_show_help` -> panel-utils.ts:panelUtilsShowHelp and panelHelpRedirectUri (libxfce4ui xfce_dialog_show_help_with_version; the "Always go directly" check button is not shown)
- [ ] `panel_utils_device_grab` open: seat grab of popup menus (menus area)
- [ ] `panel_utils_set_atk_info` open: accessible names of plugin widgets (plugin views)
- [ ] `destroy_later` open: plugin areas (idle widget destroy)
- [ ] `panel_utils_destroy_later` open: plugin areas
- [-] `panel_utils_wl_surface_commit` EXCLUDED: #ifdef ENABLE_WAYLAND (panel-utils.c:226), the wasm build is -Dwayland=disabled
- [ ] `panel_utils_widget_remap` open: panel window area (hide and show of a mapped window)
- [x] `panel_utils_gtk_dialog_find_label_by_text_cb` -> panel-dialogs.view.ts:showCoreDialog remove-plugin (the secondary label is set with markup directly)
- [x] `panel_utils_gtk_dialog_find_label_by_text` -> panel-dialogs.view.ts:showCoreDialog remove-plugin
- [ ] `panel_utils_compare_xfw_gdk_monitors` open: pager and tasklist workspace helpers (plugin areas)
- [ ] `panel_utils_get_monitor_at_widget` open: plugin areas
- [ ] `panel_utils_list_workspace_groups_for_monitor` open: pager area
- [ ] `panel_utils_list_workspaces_for_monitor` open: pager area
- [ ] `panel_utils_get_active_workspace_for_monitor` open: pager area
- [ ] `panel_utils_get_workspace_count_for_monitor` open: pager area
- [ ] `panel_utils_get_workspace_number_for_monitor` open: pager area
- [ ] `panel_utils_populate_output_list` open: the preferences dialog's output combo (prefs area)

## common/panel-xfconf.c

- [x] `panel_properties_store_value` -> panel-xfconf.ts:panelPropertiesStoreValue
- [x] `panel_properties_get_channel` -> panel-xfconf.ts:panelPropertiesGetChannel
- [x] `panel_properties_bind` -> panel-xfconf.ts:panelPropertiesBind (xfconf_g_property_bind over PanelBindable)
- [x] `panel_properties_unbind` -> panel-xfconf.ts:panelPropertiesUnbind
