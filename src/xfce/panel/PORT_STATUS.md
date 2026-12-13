# Upstream function inventory

Source: patched xfce4-panel e801d6e2, local private extraction. Functions are listed in upstream file order.
A checked entry means its algorithm is translated, not that RGBA parity has passed. Unchecked includes incomplete translation and platform-specific functions awaiting explicit review.

The port is registered as native-panel, on by default since 2026-12-01 (native-panel=0 runs the wasm panel). Panel 26px height, itembar allocation, autohide, pager workspace naming, signal catch disposition, and XfceSessionClient hooks are wired and verified. Translated 2026-11-28 by area; each area's notes, wasm-behavior findings and vgtk needs are in status/<area>.md, its user-visible features in features/<area>.md. EXCLUDED means compiled out of the wasm build (X11, Wayland, layer shell, dbusmenu-disabled backends) or with no counterpart in it, with the evidence on the line. The wrapper/ functions stay open on purpose: external plugins run the unchanged wasm wrapper-2.0 under the JS panel (panel-plugin-external-host.ts).
Inventory: 1948 functions: 1698 translated, 199 excluded, 51 open (2026-12-13; 47 of the open rows are wrapper/ functions that run as the wasm wrapper-2.0 for external plugins).

## Integration parity gaps

- Workspace naming: libxfce4windowing 4.20.7 Broadway creates one dummy workspace (xfw-screen-broadway.c:257, xfw-workspace-manager-dummy.c:86), whose name is Workspace 0 (xfw-workspace-dummy.c:150). Projected at the panel pager seam in `plugins/pager/pager.ts:broadwayWorkspaceNames` (empty/whitespace/'Workspace 1' -> 'Workspace 0', preserving real WM IDs, custom names and multi-workspace behavior); verified in `pager.test.mjs` and `pager-plugin.test.mjs`.

## panel/main.c

- [x] `panel_callback_handler` -> panel-cli.ts:parsePanelOptions (the set closure: MAX (0, atoi (value)), 0 without a value)
- [x] `panel_signal_handler` -> port-service.ts:panelSignalHandler and installSignals (registers `'catch'` disposition on `NativeBootProcess` for SIGINT, SIGQUIT, SIGABRT, SIGUSR1, SIGTERM; SIGUSR1 restarts via `terminate(true)`, terminating signals quit cleanly with exit 0)
- [x] `panel_sm_client_replaced` -> panel-session-client.ts:PanelSessionClient.handleReplaced and port-service.ts:initSmClient (sets restartStyle `'never'` and terminates cleanly)
- [x] `panel_sm_client_quit` -> panel-session-client.ts:PanelSessionClient.handleQuit and port-service.ts:initSmClient (terminates panel cleanly on session shutdown)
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

## panel/panel-item-dialog.c

- [x] `panel_item_dialog_class_init` -> panel-item-dialog.ts:PanelItemDialog (finalize and response are methods)
- [x] `panel_item_dialog_init` -> panel-item-dialog.ts:PanelItemDialog.constructor, panel-item-dialog.view.ts:PanelItemDialogView.constructor
- [x] `panel_item_dialog_finalize` -> panel-item-dialog.ts:PanelItemDialog.finalize
- [x] `panel_item_dialog_response` -> panel-item-dialog.ts:PanelItemDialog.response
- [x] `panel_item_dialog_unique_changed` -> panel-item-dialog.ts:PanelItemDialog.uniqueChanged
- [x] `panel_item_dialog_unique_changed_foreach` -> panel-item-dialog.ts:PanelItemDialog.uniqueChangedForeach
- [x] `panel_item_dialog_separator_func` -> panel-item-dialog.ts:PanelItemDialog.separatorFunc
- [x] `panel_item_dialog_selection_changed` -> panel-item-dialog.ts:PanelItemDialog.selectionChanged
- [x] `panel_item_dialog_get_selected_module` -> panel-item-dialog.ts:PanelItemDialog.getSelectedModule
- [x] `panel_item_dialog_row_activated` -> panel-item-dialog.ts:PanelItemDialog.rowActivated
- [x] `panel_item_dialog_drag_begin` -> panel-item-dialog.ts:PanelItemDialog.dragBegin (the chosen icon is recorded; vgtk dragSourceSet has no drag icon API)
- [x] `panel_item_dialog_drag_data_get` -> panel-item-dialog.ts:PanelItemDialog.dragDataGet
- [x] `panel_item_dialog_drag_data_received` -> panel-item-dialog.ts:PanelItemDialog.dragDataReceived
- [x] `panel_item_dialog_populate_store` -> panel-item-dialog.ts:PanelItemDialog.populateStore
- [x] `panel_item_dialog_compare_func` -> panel-item-dialog.ts:panelItemDialogCompareFunc
- [x] `search_text_in_module_string` -> panel-item-dialog.ts:searchTextInModuleString
- [x] `panel_item_dialog_visible_func` -> panel-item-dialog.ts:PanelItemDialog.visibleFunc
- [x] `panel_item_dialog_text_renderer` -> panel-item-dialog.ts:panelItemDialogTextRenderer
- [x] `panel_item_dialog_show` -> panel-item-dialog.ts:panelItemDialogShow
- [x] `panel_item_dialog_show_from_id` -> panel-item-dialog.ts:panelItemDialogShowFromId
- [x] `panel_item_dialog_visible` -> panel-item-dialog.ts:panelItemDialogVisible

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

## panel/panel-preferences-dialog.c

- [x] `panel_preferences_dialog_class_init` -> panel-preferences-dialog.ts:PanelPreferencesDialog (finalize is a method)
- [x] `panel_preferences_dialog_init` -> panel-preferences-dialog.ts:PanelPreferencesDialog.constructor, panel-preferences-dialog.view.ts:PreferencesGlade.constructor (glade tree)
- [x] `panel_preferences_dialog_finalize` -> panel-preferences-dialog.ts:PanelPreferencesDialog.finalize (the socket plug branch is ENABLE_X11 only)
- [x] `panel_preferences_dialog_response` -> panel-preferences-dialog.ts:PanelPreferencesDialog.response
- [x] `panel_preferences_dialog_bindings_unbind` -> panel-preferences-dialog.ts:PanelPreferencesDialog.bindingsUnbind
- [x] `panel_preferences_dialog_bindings_add` -> panel-preferences-dialog.ts:PanelPreferencesDialog.bindingsAdd (GBinding subset in panel-preferences-dialog.ts:GBinding)
- [x] `panel_preferences_dialog_bindings_update` -> panel-preferences-dialog.ts:PanelPreferencesDialog.bindingsUpdate
- [x] `panel_preferences_dialog_output_changed` -> panel-preferences-dialog.ts:PanelPreferencesDialog.outputChanged
- [x] `panel_preferences_dialog_autohide_changed` -> panel-preferences-dialog.ts:PanelPreferencesDialog.autohideChanged
- [x] `panel_preferences_dialog_bg_style_changed` -> panel-preferences-dialog.ts:PanelPreferencesDialog.bgStyleChanged
- [x] `panel_preferences_dialog_bg_image_file_set` -> panel-preferences-dialog.ts:PanelPreferencesDialog.bgImageFileSet
- [x] `panel_preferences_dialog_bg_image_notified` -> panel-preferences-dialog.ts:PanelPreferencesDialog.bgImageNotified
- [x] `panel_preferences_dialog_length_max_notified` -> panel-preferences-dialog.ts:PanelPreferencesDialog.lengthMaxNotified
- [x] `panel_preferences_dialog_length_transform_to` -> panel-preferences-dialog.ts:PanelPreferencesDialog.lengthTransformTo
- [x] `panel_preferences_dialog_length_transform_from` -> panel-preferences-dialog.ts:PanelPreferencesDialog.lengthTransformFrom
- [x] `panel_preferences_dialog_panel_sensitive` -> panel-preferences-dialog.ts:PanelPreferencesDialog.panelSensitive
- [x] `panel_preferences_dialog_panel_combobox_changed` -> panel-preferences-dialog.ts:PanelPreferencesDialog.panelComboboxChanged
- [x] `panel_preferences_dialog_monitors_changed` -> panel-preferences-dialog.ts:PanelPreferencesDialog.monitorsChanged (called by PanelDialogsHost.update when the monitor count changes)
- [x] `panel_preferences_dialog_panel_combobox_rebuild` -> panel-preferences-dialog.ts:PanelPreferencesDialog.panelComboboxRebuild
- [x] `panel_preferences_dialog_panel_add` -> panel-preferences-dialog.ts:PanelPreferencesDialog.panelAdd, PanelPreferencesDialog.panelAddFinished (the worker creates the panel asynchronously)
- [x] `panel_preferences_dialog_panel_remove` -> panel-preferences-dialog.ts:PanelPreferencesDialog.panelRemove
- [x] `panel_preferences_dialog_icon_size_state_set` -> panel-preferences-dialog.ts:PanelPreferencesDialog.iconSizeStateSet
- [x] `panel_preferences_dialog_icon_size_changed` -> panel-preferences-dialog.ts:PanelPreferencesDialog.iconSizeChanged
- [x] `panel_preferences_dialog_compositing_clicked` -> panel-preferences-dialog.ts:PanelPreferencesDialog.compositingClicked
- [x] `panel_preferences_dialog_panel_switch` -> panel-preferences-dialog.ts:PanelPreferencesDialog.panelSwitch
- [x] `panel_preferences_dialog_item_get_selected` -> panel-preferences-dialog.ts:PanelPreferencesDialog.itemGetSelected
- [x] `get_launcher_data` -> panel-preferences-dialog.ts:readLauncherData (worker side, called from panel-item-dialog.ts:loadPanelDialogData)
- [x] `panel_preferences_dialog_item_store_rebuild` -> panel-preferences-dialog.ts:PanelPreferencesDialog.itemStoreRebuild
- [x] `panel_preferences_dialog_before_item_move` -> panel-preferences-dialog.ts:PanelPreferencesDialog.beforeItemMove
- [x] `panel_preferences_dialog_items_remove` -> panel-preferences-dialog.ts:PanelPreferencesDialog.itemsRemove (xfce_dialog_confirm is asynchronous; the confirmed branch calls XfceItemListView.removeItemsNow)
- [x] `panel_preferences_dialog_before_item_remove` -> panel-preferences-dialog.ts:PanelPreferencesDialog.beforeItemRemove
- [x] `panel_preferences_dialog_item_add` -> panel-preferences-dialog.ts:PanelPreferencesDialog.itemAdd
- [x] `panel_preferences_dialog_item_properties` -> panel-preferences-dialog.ts:PanelPreferencesDialog.itemProperties
- [x] `panel_preferences_dialog_item_about` -> panel-preferences-dialog.ts:PanelPreferencesDialog.itemAbout
- [x] `panel_preferences_dialog_item_selection_changed` -> panel-preferences-dialog.ts:PanelPreferencesDialog.itemSelectionChanged
- [-] `panel_preferences_dialog_plug_deleted` EXCLUDED: only under #ifdef ENABLE_X11 (panel-preferences-dialog.c:1599); the wasm build defines neither ENABLE_X11 nor HAVE_GTK_LAYER_SHELL (compile_commands.json)
- [x] `panel_preferences_dialog_show_internal` -> panel-preferences-dialog.ts:panelPreferencesDialogShowInternal (socket_window is always 0: the plug branches are ENABLE_X11 only, line 1673; the "prefs-dialog-item" branch is WINDOWING_IS_WAYLAND only, line 1655)
- [x] `panel_preferences_dialog_show` -> panel-preferences-dialog.ts:panelPreferencesDialogShow
- [x] `panel_preferences_dialog_show_from_id` -> panel-preferences-dialog.ts:panelPreferencesDialogShowFromId
- [x] `panel_preferences_dialog_visible` -> panel-preferences-dialog.ts:panelPreferencesDialogVisible

## panel/panel-tic-tac-toe.c

- [x] `panel_tic_tac_toe_class_init` -> panel-tic-tac-toe.ts:PanelTicTacToe (response is a method)
- [x] `panel_tic_tac_toe_init` -> panel-tic-tac-toe.view.ts:PanelTicTacToeView.constructor, panel-tic-tac-toe.ts:PanelTicTacToe.init
- [x] `panel_tic_tac_toe_response` -> panel-tic-tac-toe.ts:PanelTicTacToe.response
- [x] `panel_tic_tac_toe_has_winner` -> panel-tic-tac-toe.ts:hasWinner
- [x] `panel_tic_tac_toe_best_opening` -> panel-tic-tac-toe.ts:bestOpening
- [x] `panel_tic_tac_toe_get_random_move` -> panel-tic-tac-toe.ts:getRandomMove
- [x] `panel_tic_tac_toe_get_legal_moves` -> panel-tic-tac-toe.ts:getLegalMoves
- [x] `panel_tic_tac_toe_get_winner_move` -> panel-tic-tac-toe.ts:getWinnerMove
- [x] `panel_tic_tac_toe_get_move_rate` -> panel-tic-tac-toe.ts:getMoveRate
- [x] `panel_tic_tac_toe_get_move` -> panel-tic-tac-toe.ts:getMove
- [x] `panel_tic_tac_toe_get_state` -> panel-tic-tac-toe.ts:PanelTicTacToe.getState
- [x] `panel_tic_tac_toe_move` -> panel-tic-tac-toe.ts:PanelTicTacToe.move
- [x] `panel_tic_tac_toe_highlight_winner` -> panel-tic-tac-toe.ts:PanelTicTacToe.highlightWinner
- [x] `panel_tic_tac_toe_button_clicked` -> panel-tic-tac-toe.ts:PanelTicTacToe.buttonClicked
- [x] `panel_tic_tac_toe_new_game` -> panel-tic-tac-toe.ts:PanelTicTacToe.newGame
- [x] `panel_tic_tac_toe_show` -> panel-tic-tac-toe.view.ts:panelTicTacToeShow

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

## libxfce4panel/libxfce4panel-config.c

- [x] `libxfce4panel_check_version` -> vgtk-panel/libxfce4panel-config.ts:libxfce4panelCheckVersion (version 4.21.3 from meson.build:224; LIBXFCE4PANEL_CHECK_VERSION is libxfce4panelCheckVersionMacro)

## libxfce4panel/xfce-arrow-button.c

- [x] `xfce_arrow_button_class_init` -> vgtk-panel/xfce-arrow-button.view.ts:XfceArrowButton (class fields; arrow-type property and arrow-type-changed signal by name)
- [x] `xfce_arrow_button_init` -> vgtk-panel/xfce-arrow-button.view.ts:XfceArrowButton.constructor (tabIndex -1, no focus on click, panel-arrow-button CSS class for the padding 0 provider)
- [x] `xfce_arrow_button_set_property` -> vgtk-panel/xfce-arrow-button.view.ts:XfceArrowButton.setProperty
- [x] `xfce_arrow_button_get_property` -> vgtk-panel/xfce-arrow-button.view.ts:XfceArrowButton.getArrowType (stored GObject property)
- [x] `xfce_arrow_button_dispose` -> vgtk-panel/xfce-arrow-button.ts:ArrowButtonBlink.dispose, xfce-arrow-button.view.ts:XfceArrowButton.dispose
- [x] `xfce_arrow_button_draw` -> vgtk-panel/xfce-arrow-button.ts:arrowButtonArrow, xfce-arrow-button.view.ts:XfceArrowButton.draw (geometry and angle translated; gtk_render_arrow is a themed g-arrow node, pixels unverified)
- [x] `xfce_arrow_button_get_preferred_width` -> vgtk-panel/xfce-arrow-button.ts:arrowButtonPreferredWidth, xfce-arrow-button.view.ts:XfceArrowButton.getPreferredWidth
- [x] `xfce_arrow_button_get_preferred_height` -> vgtk-panel/xfce-arrow-button.ts:arrowButtonPreferredHeight, xfce-arrow-button.view.ts:XfceArrowButton.getPreferredHeight
- [x] `xfce_arrow_button_size_allocate` -> vgtk-panel/xfce-arrow-button.ts:arrowButtonChildAllocation (view applies the offset as a child margin in XfceArrowButton.draw)
- [x] `xfce_arrow_button_blinking_timeout` -> vgtk-panel/xfce-arrow-button.ts:ArrowButtonBlink.timeout
- [x] `xfce_arrow_button_blinking_timeout_destroyed` -> vgtk-panel/xfce-arrow-button.ts:ArrowButtonBlink.timeoutDestroyed (ancestor plugin passed in, no gtk_widget_get_ancestor)
- [x] `xfce_arrow_button_new` -> vgtk-panel/xfce-arrow-button.view.ts:XfceArrowButton.constructor
- [x] `xfce_arrow_button_get_arrow_type` -> vgtk-panel/xfce-arrow-button.view.ts:XfceArrowButton.getArrowType
- [x] `xfce_arrow_button_set_arrow_type` -> vgtk-panel/xfce-arrow-button.view.ts:XfceArrowButton.setArrowType
- [x] `xfce_arrow_button_get_blinking` -> vgtk-panel/xfce-arrow-button.ts:ArrowButtonBlink.getBlinking
- [x] `xfce_arrow_button_set_blinking` -> vgtk-panel/xfce-arrow-button.ts:ArrowButtonBlink.setBlinking

## libxfce4panel/xfce-panel-convenience.c

- [x] `xfce_panel_create_button` -> vgtk-panel/xfce-panel-convenience.view.ts:xfcePanelCreateButton (CSS provider is the panel-convenience-button rule in panel-window.view.ts)
- [x] `xfce_panel_create_toggle_button` -> vgtk-panel/xfce-panel-convenience.view.ts:xfcePanelCreateToggleButton
- [x] `xfce_panel_get_channel_name` -> vgtk-panel/xfce-panel-convenience.ts:xfcePanelGetChannelName
- [x] `xfce_panel_pixbuf_from_source_at_size_and_scale` -> vgtk-panel/xfce-panel-convenience.ts:xfcePanelPixbufFromSourceAtSizeAndScale (IconLookup and guest fs; pixel size known for themed icons and PNG files only, other files are not scaled)
- [x] `xfce_panel_pixbuf_from_source_at_size` -> vgtk-panel/xfce-panel-convenience.ts:xfcePanelPixbufFromSourceAtSize
- [x] `xfce_panel_pixbuf_from_source` -> vgtk-panel/xfce-panel-convenience.ts:xfcePanelPixbufFromSource
- [x] `xfce_panel_set_image_from_source` -> vgtk-panel/xfce-panel-convenience.ts:xfcePanelPixbufFromSourceAtSizeAndScale (worker) and xfce-panel-convenience.view.ts:xfcePanelSetImageFromSource (view)
- [x] `xfce_panel_gtk_show_about_dialog` -> vgtk-panel/xfce-panel-convenience.view.ts:xfcePanelGtkShowAboutDialog (vgtk GtkAboutDialog, destroyed on any response; no plugin of e801d6e2 calls it)

## libxfce4panel/xfce-panel-image.c

- [x] `xfce_panel_image_class_init` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage (source, pixbuf, size properties; force-gtk-icon-sizes style property is the styleUpdated argument)
- [x] `xfce_panel_image_init` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.priv
- [x] `xfce_panel_image_get_property` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.getProperty
- [x] `xfce_panel_image_set_property` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.setProperty
- [x] `xfce_panel_image_finalize` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.dispose
- [x] `xfce_panel_image_padding_correction` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.paddingCorrection (GTK 3.24 focus-line-width and focus-padding defaults 1)
- [x] `xfce_panel_image_get_preferred_width` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.getPreferredWidth
- [x] `xfce_panel_image_get_preferred_height` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.getPreferredHeight
- [x] `xfce_panel_image_size_allocate` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.sizeAllocate
- [x] `xfce_panel_image_draw` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.draw (returns the centered placement; insensitive rendering is the view's)
- [x] `xfce_panel_image_style_updated` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.styleUpdated
- [x] `xfce_panel_image_load` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.load (source loader injected)
- [x] `xfce_panel_image_load_destroy` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.loadDestroy
- [x] `xfce_panel_image_scale_pixbuf` -> vgtk-panel/xfce-panel-image.ts:xfcePanelImageScalePixbuf (dimensions; resampling is the view's)
- [x] `xfce_panel_image_new` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.constructor
- [x] `xfce_panel_image_new_from_pixbuf` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.constructor
- [x] `xfce_panel_image_new_from_source` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.constructor
- [x] `xfce_panel_image_set_from_pixbuf` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.setFromPixbuf
- [x] `xfce_panel_image_set_from_source` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.setFromSource
- [x] `xfce_panel_image_set_size` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.setSize
- [x] `xfce_panel_image_get_size` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.getSize
- [x] `xfce_panel_image_clear` -> vgtk-panel/xfce-panel-image.ts:XfcePanelImage.clear

## libxfce4panel/xfce-panel-plugin-provider.c

- [x] `xfce_panel_plugin_provider_default_init` -> vgtk-panel/provider.ts:PROVIDER_SIGNAL (provider-signal by name; XfcePanelPluginProvider interface)
- [x] `xfce_panel_plugin_provider_get_name` -> vgtk-panel/provider.ts:xfcePanelPluginProviderGetName
- [x] `xfce_panel_plugin_provider_get_unique_id` -> vgtk-panel/provider.ts:xfcePanelPluginProviderGetUniqueId
- [x] `xfce_panel_plugin_provider_emit_hidden_event` -> vgtk-panel/provider.ts:xfcePanelPluginProviderEmitHiddenEvent
- [x] `xfce_panel_plugin_provider_set_size` -> vgtk-panel/provider.ts:xfcePanelPluginProviderSetSize
- [x] `xfce_panel_plugin_provider_set_icon_size` -> vgtk-panel/provider.ts:xfcePanelPluginProviderSetIconSize
- [x] `xfce_panel_plugin_provider_set_dark_mode` -> vgtk-panel/provider.ts:xfcePanelPluginProviderSetDarkMode
- [x] `xfce_panel_plugin_provider_set_mode` -> vgtk-panel/provider.ts:xfcePanelPluginProviderSetMode
- [x] `xfce_panel_plugin_provider_set_nrows` -> vgtk-panel/provider.ts:xfcePanelPluginProviderSetNrows
- [x] `xfce_panel_plugin_provider_set_screen_position` -> vgtk-panel/provider.ts:xfcePanelPluginProviderSetScreenPosition
- [x] `xfce_panel_plugin_provider_save` -> vgtk-panel/provider.ts:xfcePanelPluginProviderSave
- [x] `xfce_panel_plugin_provider_emit_signal` -> vgtk-panel/provider.ts:xfcePanelPluginProviderEmitSignal (toplevel test is XfcePanelPluginProvider.isInToplevel)
- [x] `xfce_panel_plugin_provider_get_show_configure` -> vgtk-panel/provider.ts:xfcePanelPluginProviderGetShowConfigure
- [x] `xfce_panel_plugin_provider_show_configure` -> vgtk-panel/provider.ts:xfcePanelPluginProviderShowConfigure
- [x] `xfce_panel_plugin_provider_get_show_about` -> vgtk-panel/provider.ts:xfcePanelPluginProviderGetShowAbout
- [x] `xfce_panel_plugin_provider_show_about` -> vgtk-panel/provider.ts:xfcePanelPluginProviderShowAbout
- [x] `xfce_panel_plugin_provider_removed` -> vgtk-panel/provider.ts:xfcePanelPluginProviderRemoved
- [x] `xfce_panel_plugin_provider_remote_event` -> vgtk-panel/provider.ts:xfcePanelPluginProviderRemoteEvent (variant y 0 placeholder becomes null)
- [x] `xfce_panel_plugin_provider_set_locked` -> vgtk-panel/provider.ts:xfcePanelPluginProviderSetLocked
- [x] `xfce_panel_plugin_provider_ask_remove` -> vgtk-panel/provider.ts:xfcePanelPluginProviderAskRemove

## libxfce4panel/xfce-panel-plugin.c

- [x] `xfce_panel_plugin_class_init` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.constructor (class closures on*; signals by name; size-changed true-handled accumulator in connect/emitSizeChanged)
- [x] `xfce_panel_plugin_init` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.priv (bindtextdomain and GDK_CORE_DEVICE_EVENTS have no browser equivalent)
- [x] `xfce_panel_plugin_provider_init` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin (implements XfcePanelPluginProvider)
- [x] `xfce_panel_plugin_constructor` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.constructor
- [x] `xfce_panel_plugin_get_property` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getProperty
- [x] `xfce_panel_plugin_set_property` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.setProperty, setConstructProperty
- [x] `xfce_panel_plugin_dispose` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.dispose
- [x] `xfce_panel_plugin_finalize` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.dispose
- [x] `xfce_panel_plugin_realize` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.realize
- [x] `xfce_panel_plugin_button_press_event` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.buttonPressEvent (layer-shell branch excluded: gtk_layer_is_supported is FALSE on Broadway, xfce-panel-plugin.c:1067)
- [x] `xfce_panel_plugin_idle_move` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.idleMoveCallback
- [x] `xfce_panel_plugin_menu_move` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.menuMove
- [x] `xfce_panel_plugin_menu_remove` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.menuRemove (xfce_dialog_confirm answered by dialogConfirm)
- [x] `xfce_panel_plugin_menu_add_items` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.menuAddItems
- [x] `xfce_panel_plugin_menu_panel_preferences` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.menuPanelPreferences
- [x] `xfce_panel_plugin_menu_panel_logout` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.menuPanelLogout
- [x] `xfce_panel_plugin_menu_panel_about` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.menuPanelAbout
- [x] `xfce_panel_plugin_menu_panel_help` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.menuPanelHelp
- [x] `xfce_panel_plugin_menu_get` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.menuGet, xfce-panel-plugin.view.ts:PanelPluginGtkMenu (items other than the title use use-underline mnemonics; menu icons are names only, not resolved URLs)
- [x] `xfce_panel_plugin_relative_filename` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.relativeFilename
- [x] `xfce_panel_plugin_unregister_menu` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.unregisterMenu
- [x] `xfce_panel_plugin_set_size` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.setSize
- [x] `xfce_panel_plugin_set_icon_size` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.setIconSize
- [x] `xfce_panel_plugin_set_dark_mode` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.setDarkMode (GtkSettings injected as gtkSettings)
- [x] `xfce_panel_plugin_hidden_event` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.hiddenEvent
- [x] `xfce_panel_plugin_set_mode` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.setMode
- [x] `xfce_panel_plugin_set_nrows` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.setNrows
- [x] `xfce_panel_plugin_set_screen_position` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.setScreenPosition
- [x] `xfce_panel_plugin_save` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.save
- [x] `xfce_panel_plugin_get_show_configure` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getShowConfigure
- [x] `xfce_panel_plugin_show_configure` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.showConfigure
- [x] `xfce_panel_plugin_get_show_about` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getShowAbout
- [x] `xfce_panel_plugin_show_about` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.showAbout
- [x] `xfce_panel_plugin_removed` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.removed
- [x] `xfce_panel_plugin_remote_event` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.remoteEvent
- [x] `xfce_panel_plugin_set_locked` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.setLocked
- [x] `xfce_panel_plugin_ask_remove` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.askRemove
- [x] `xfce_panel_plugin_get_name` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getName
- [x] `xfce_panel_plugin_get_display_name` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getDisplayName
- [x] `xfce_panel_plugin_get_comment` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getComment
- [x] `xfce_panel_plugin_get_unique_id` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getUniqueId
- [x] `xfce_panel_plugin_get_property_base` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getPropertyBase
- [x] `xfce_panel_plugin_get_arguments` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getArguments
- [x] `xfce_panel_plugin_get_size` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getSize, panelPluginRealSize
- [x] `xfce_panel_plugin_get_expand` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getExpand
- [x] `xfce_panel_plugin_set_expand` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.setExpand
- [x] `xfce_panel_plugin_get_shrink` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getShrink
- [x] `xfce_panel_plugin_set_shrink` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.setShrink
- [x] `xfce_panel_plugin_get_small` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getSmall
- [x] `xfce_panel_plugin_set_small` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.setSmall
- [x] `xfce_panel_plugin_get_icon_size` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getIconSize, panelPluginIconSize
- [x] `xfce_panel_plugin_get_orientation` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getOrientation
- [x] `xfce_panel_plugin_get_mode` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getMode
- [x] `xfce_panel_plugin_get_nrows` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getNrows
- [x] `xfce_panel_plugin_get_screen_position` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getScreenPosition
- [x] `xfce_panel_plugin_take_window` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.takeWindow (single GdkScreen, gtk_window_set_screen dropped)
- [x] `xfce_panel_plugin_add_action_widget` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.addActionWidget (GDK button numbering; xfce-panel-plugin.view.ts:gdkButtonEvent converts DOM events)
- [x] `xfce_panel_plugin_menu_insert_item` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.menuInsertItem
- [x] `xfce_panel_plugin_menu_show_configure` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.menuShowConfigure
- [x] `xfce_panel_plugin_menu_show_about` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.menuShowAbout
- [x] `xfce_panel_plugin_menu_destroy` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.menuDestroy
- [x] `xfce_panel_plugin_get_locked` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.getLocked
- [x] `xfce_panel_plugin_remove` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.remove
- [x] `xfce_panel_plugin_block_menu` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.blockMenu
- [x] `xfce_panel_plugin_unblock_menu` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.unblockMenu
- [x] `xfce_panel_plugin_register_menu` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.registerMenu
- [x] `xfce_panel_plugin_arrow_type` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.arrowType (floating origin from windowGeometry; layer-shell margins excluded, unsupported on Broadway)
- [x] `xfce_panel_plugin_position_widget` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.positionWidget (inputs measured by the view; GtkPlug correction compiled out without ENABLE_X11, layer-shell unsupported on Broadway)
- [x] `xfce_panel_plugin_position_menu` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.positionMenu
- [x] `xfce_panel_plugin_popup_menu_reposition` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.popupMenuReposition (PanelPluginGtkMenu inherits GtkMenu.reposition, gtk_menu_reposition)
- [x] `xfce_panel_plugin_popup_menu` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.popupMenu
- [x] `xfce_panel_plugin_popup_window_key_press_event` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.popupWindowKeyPressEvent
- [x] `xfce_panel_plugin_popup_window_button_press_event` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.popupWindowButtonPressEvent (gdk_device_get_window_at_position and gdk_window_get_effective_toplevel: xfce-panel-plugin.view.ts:panelPluginPopupHost windowAtPosition)
- [-] `xfce_panel_plugin_popup_window_hide_idle` EXCLUDED: only queued by popup_window_has_toplevel_focus, see below
- [-] `xfce_panel_plugin_popup_window_has_toplevel_focus` EXCLUDED: connected only under HAVE_GTK_LAYER_SHELL when gtk_layer_is_supported () (xfce-panel-plugin.c:3086-3088), which is FALSE on Broadway
- [x] `xfce_panel_plugin_popup_window_hide` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.popupWindowHide (gdk_seat_ungrab is the release panelPluginPopupHost seatGrab returned; the layer-shell handler and window-hide-id are not connected on Broadway)
- [x] `xfce_panel_plugin_popup_window_reposition` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.popupWindowReposition (gtk_window_move reaches the popup root through the move-request handler of panelPluginPopupHost realize; layer-shell margins compiled out)
- [x] `xfce_panel_plugin_popup_window` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.popupWindow, xfce-panel-plugin.view.ts:panelPluginPopupHost and attachPanelPlugin popup (the hints are GtkWindow properties, gtk_window_stick is sticky; gdk_seat_grab with owner_events TRUE is a document capture of presses and keys outside the popup and the panel windows; the 10 ms g_usleep between the 25 grab tries cannot block the view thread and is dropped)
- [x] `xfce_panel_plugin_focus_widget` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.focusWidget
- [x] `xfce_panel_plugin_block_autohide` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.blockAutohide
- [x] `xfce_panel_plugin_lookup_rc_file` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.lookupRcFile, xfce-resource.ts:xfceResourceLookup
- [x] `xfce_panel_plugin_save_location` -> vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.saveLocation, xfce-resource.ts:xfceResourceSaveLocation (mkdir mode 0700 not expressible)

## plugins/applicationsmenu/applicationsmenu.c

- [x] `applications_menu_plugin_class_init` -> plugins/applicationsmenu/applicationsmenu.ts:ApplicationsMenuPlugin field defaults (GObject class and vfuncs map to the worker model and applicationsmenu.view.ts)
- [x] `applications_menu_plugin_init` -> plugins/applicationsmenu/applicationsmenu.ts:ApplicationsMenuPlugin fields, applicationsmenu.view.ts:ApplicationsMenuView constructor (toggle button, box, image, label); the icon theme "changed" reload is panel.worker.ts:PanelWorker.start icons.subscribe
- [x] `applications_menu_plugin_get_property` -> plugins/applicationsmenu/applicationsmenu.ts:ApplicationsMenuPlugin.getProperty
- [x] `applications_menu_plugin_set_property` -> plugins/applicationsmenu/applicationsmenu.ts:ApplicationsMenuPlugin.setProperty (the resize and garcon reload run when the worker rebuilds the plugin on the xfconf change)
- [x] `applications_menu_plugin_construct` -> plugins/applicationsmenu/applicationsmenu.ts:ApplicationsMenuPlugin.construct
- [x] `applications_menu_plugin_free_data` -> plugins/applicationsmenu/applicationsmenu.ts:ApplicationsMenuPlugin.dispose, applicationsmenu.view.ts:ApplicationsMenuView.destroy
- [x] `applications_menu_plugin_size_changed` -> plugins/applicationsmenu/applicationsmenu.ts:ApplicationsMenuPlugin.state (icon size), applicationsmenu.view.ts:ApplicationsMenuView.sizeChanged, applicationsMenuOrientation
- [x] `applications_menu_plugin_mode_changed` -> plugins/applicationsmenu/applicationsmenu.view.ts:ApplicationsMenuView constructor (label angle 270 in vertical mode; the view is rebuilt per mode)
- [x] `applications_menu_plugin_configure_plugin_file_set` -> plugin-properties.view.ts:PluginPropertiesView.file (custom-menu-file), panel.view.ts:openFileChooser
- [x] `applications_menu_plugin_configure_plugin_icon_chooser` -> icon-chooser.view.ts:panelIconChooserRun (XfceIconChooserDialog, Cancel and OK/ACCEPT, set_icon, get_icon on ACCEPT), plugin-properties.view.ts:PluginPropertiesView.iconButton (button-icon and the new 48 px image); model, icons and folders from icon-chooser.ts:handleIconChooserMessage
- [x] `applications_menu_plugin_configure_plugin_edit` -> plugins/applicationsmenu/applicationsmenu.ts:ApplicationsMenuPlugin.configureEdit, shellParseArgv; panel.worker.ts edit-menu event
- [x] `applications_menu_plugin_configure_plugin` -> plugin-properties.view.ts:PluginPropertiesView applicationsmenu branch (every binding, the custom-box sensitivity), PluginPropertiesView.setMenuEditor (Edit Menu: g_find_program_in_path, sensitive with the default menu), PluginPropertiesView.iconButton (icon-button with the 48 px image and the icon chooser)
- [x] `applications_menu_plugin_remote_event` -> plugins/applicationsmenu/applicationsmenu.ts:applicationsMenuRemoteEvent, panel.worker.ts:PanelWorker.remoteEvent, applicationsmenu.view.ts:ApplicationsMenuView.remotePopup (panel_utils_device_grab has no browser equivalent; the active-button check stays)
- [x] `applications_menu_plugin_menu_popdown` -> plugins/applicationsmenu/applicationsmenu.view.ts:ApplicationsMenuView.menuPopdown
- [x] `applications_menu_plugin_set_garcon_menu` -> plugins/applicationsmenu/applicationsmenu.ts:ApplicationsMenuPlugin.setGarconMenu (garcon reload is panel.worker.ts garcon.subscribe)
- [x] `applications_menu_plugin_menu` -> plugins/applicationsmenu/applicationsmenu.view.ts:ApplicationsMenuView.popup and the button-press-event handler
- [x] `applications_menu_button_theme_changed` -> panel.worker.ts:PanelWorker.start icons.subscribe (rebuild runs size_changed)

## plugins/tasklist/tasklist-widget.c

- [x] `xfce_tasklist_app_get_name` -> plugins/tasklist/tasklist-widget.ts:appGetName
- [x] `xfce_tasklist_class_init` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget (GObject class: fields, getProperty/setProperty, tasklistProperties; style property defaults DEFAULT_*; vfuncs as methods)
- [x] `xfce_tasklist_init` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget field initializers (all_workspaces = !X11, switch_workspace = X11); arrow button in tasklist.view.ts:TasklistView constructor
- [x] `xfce_tasklist_get_property` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.getProperty
- [x] `xfce_tasklist_set_property` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.setProperty (absent xfconf value takes the pspec default)
- [x] `xfce_tasklist_finalize` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.finalize (the wireframe destroy is X11 only)
- [x] `xfce_tasklist_get_preferred_width` -> plugins/tasklist/tasklist.view.ts:TasklistView.getPreferredWidth
- [x] `xfce_tasklist_get_preferred_height` -> plugins/tasklist/tasklist.view.ts:TasklistView.getPreferredHeight
- [x] `xfce_tasklist_get_preferred_length` -> plugins/tasklist/tasklist-layout.ts:preferredLength, tasklist.view.ts:TasklistView.length
- [x] `xfce_tasklist_size_sort_window` -> plugins/tasklist/tasklist-layout.ts:sizeSortWindow
- [x] `xfce_tasklist_size_layout` -> plugins/tasklist/tasklist-layout.ts:sizeLayout (overflow kept as a set; the view owns CHILD_TYPE_OVERFLOW_MENU)
- [x] `xfce_tasklist_size_allocate` -> plugins/tasklist/tasklist-layout.ts:sizeAllocate, tasklist.view.ts:TasklistView.sizeAllocate
- [x] `xfce_tasklist_style_updated` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.styleUpdated (the vgtk theme engine exposes no -XfceTasklist-* style properties, so the defaults apply)
- [x] `xfce_tasklist_realize` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.realize
- [x] `xfce_tasklist_unrealize` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.unrealize
- [x] `xfce_tasklist_scroll_event` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.scrollEvent, tasklist.view.ts:TasklistView constructor (wheel as GDK_SCROLL_SMOOTH)
- [x] `xfce_tasklist_free_child` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.freeChild
- [x] `xfce_tasklist_remove` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.remove; motion timeout in tasklist.view.ts:TasklistView.destroyChild
- [x] `xfce_tasklist_forall` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.forall
- [x] `xfce_tasklist_child_type` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.childType
- [x] `xfce_tasklist_arrow_button_menu_destroy` -> plugins/tasklist/tasklist.view.ts:TasklistView.arrowButtonMenuDestroy (wireframe hide is X11 only)
- [x] `xfce_tasklist_arrow_button_toggled` -> plugins/tasklist/tasklist.view.ts:TasklistView.arrowButtonToggled
- [x] `workspace_group_created` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.workspaceGroupCreated (the dummy manager's one group)
- [x] `workspace_group_destroyed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.workspaceGroupDestroyed
- [x] `xfce_tasklist_connect_screen` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.connectScreen (configure-event as XfwScreen monitors-changed)
- [x] `xfce_tasklist_disconnect_screen` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.disconnectScreen
- [x] `xfce_tasklist_configure_event` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.configureEvent (driven by display changes in tasklist.ts:TasklistPlugin.construct)
- [x] `xfce_tasklist_active_window_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.activeWindowChanged
- [x] `xfce_tasklist_active_workspace_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.activeWorkspaceChanged
- [x] `xfce_tasklist_window_added` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.windowAdded
- [x] `xfce_tasklist_window_removed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.windowRemoved
- [x] `xfce_tasklist_viewports_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.viewportsChanged
- [x] `xfce_tasklist_skipped_windows_state_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.skippedWindowsStateChanged
- [x] `xfce_tasklist_sort` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.sort
- [-] `xfce_tasklist_update_icon_geometries` EXCLUDED: xfw_window_set_button_geometry always fails on Broadway (libxfce4windowing xfw-window-broadway.c:396); the loop is kept as TasklistWidget.updateIconGeometries with no effect
- [-] `xfce_tasklist_update_icon_geometries_destroyed` EXCLUDED: clears the idle id of the call above (tasklist-widget.c:2190); no idle source is scheduled
- [x] `xfce_tasklist_update_monitor_geometry_idle` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.updateMonitorGeometryIdle
- [x] `xfce_tasklist_update_monitor_geometry_idle_destroy` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.updateMonitorGeometryIdleDestroy
- [x] `xfce_tasklist_child_drag_motion_timeout` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.childDragMotionTimeout, timer in tasklist.view.ts:TasklistView.childDragMotion
- [x] `xfce_tasklist_child_drag_motion_timeout_destroyed` -> plugins/tasklist/tasklist.view.ts:TasklistView.childDragMotion (timer field cleared)
- [x] `xfce_tasklist_child_drag_motion` -> plugins/tasklist/tasklist.view.ts:TasklistView.childDragMotion (own drags go to dragDestSet for MOVE)
- [x] `xfce_tasklist_child_drag_leave` -> plugins/tasklist/tasklist.view.ts:TasklistView.childDragLeave
- [x] `xfce_tasklist_child_drag_begin_event` -> plugins/tasklist/tasklist.view.ts:TasklistView.childNew (drag-begin blocks autohide)
- [x] `xfce_tasklist_child_drag_end_event` -> plugins/tasklist/tasklist.view.ts:TasklistView.childNew (drag-end unblocks autohide)
- [x] `xfce_tasklist_child_new` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.childNew, tasklist.view.ts:TasklistView.childNew/applyChild (icon padding 3px, minimized lucency, label-hidden 0.75, box spacing 6, label angle 270 vertical)
- [-] `xfce_tasklist_wireframe_hide` EXCLUDED: `#ifdef ENABLE_X11` (tasklist-widget.c:2444), not compiled in the wasm build
- [-] `xfce_tasklist_wireframe_destroy` EXCLUDED: `#ifdef ENABLE_X11` (tasklist-widget.c:2444)
- [-] `xfce_tasklist_wireframe_update` EXCLUDED: `#ifdef ENABLE_X11` (tasklist-widget.c:2444)
- [x] `xfce_tasklist_find_my_monitor` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.findMyMonitor (Broadway-N connectors, xfw-monitor-broadway.c:127)
- [x] `xfce_tasklist_button_visible` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonVisible
- [x] `xfce_tasklist_button_compare` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonCompare, strcasecmp
- [x] `force_box_layout_update` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.forceBoxLayoutUpdate (queues a resize; the view relayouts the box)
- [x] `xfce_tasklist_button_icon_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonIconChanged, icon load in tasklist.ts:TasklistPlugin.resolveIcon
- [x] `xfce_tasklist_button_name_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonNameChanged
- [x] `xfce_tasklist_button_state_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonStateChanged
- [x] `xfce_tasklist_button_workspace_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonWorkspaceChanged
- [x] `xfce_tasklist_button_monitors_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonMonitorsChanged
- [x] `xfce_tasklist_button_application_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonApplicationChanged
- [-] `xfce_tasklist_button_geometry_changed` EXCLUDED: `#ifdef ENABLE_X11` (tasklist-widget.c:3122)
- [-] `xfce_tasklist_button_leave_notify_event` EXCLUDED: `#ifdef ENABLE_X11` (tasklist-widget.c:3122)
- [-] `xfce_tasklist_button_enter_notify_event` EXCLUDED: its whole body is `#ifdef ENABLE_X11` (tasklist-widget.c:3166); without it the handler returns FALSE
- [x] `xfce_tasklist_button_get_child_path` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonGetChildPath, /proc/<pid>/exe test in tasklist.ts:TasklistPlugin.instancePath
- [x] `xfce_tasklist_button_start_new_instance_clicked` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonStartNewInstanceClicked (error dialog through the plugin-error message)
- [x] `xfce_tasklist_button_add_launch_new_instance_item` -> plugins/tasklist/tasklist.view.ts:TasklistView.addLaunchNewInstanceItem
- [x] `xfce_tasklist_button_menu_destroy` -> plugins/tasklist/tasklist.view.ts:TasklistView.buttonMenuDestroy
- [x] `xfce_tasklist_menu_deactivate` -> plugins/tasklist/tasklist.view.ts:TasklistView.newMenu (menu deactivate pops the menu down)
- [x] `xfce_tasklist_button_button_press_event` -> plugins/tasklist/tasklist.view.ts:TasklistView.buttonButtonPressEvent/forwardToPlugin
- [x] `xfce_tasklist_button_button_release_event` -> plugins/tasklist/tasklist.view.ts:TasklistView.buttonButtonReleaseEvent, tasklist-widget.ts:TasklistWidget.buttonButtonReleaseEvent
- [-] `xfce_tasklist_button_enter_notify_event_disconnected` EXCLUDED: only drops the geometry watch (`#ifdef ENABLE_X11`, tasklist-widget.c:3407) and a reference; no X11 wireframe exists
- [x] `xfce_tasklist_button_proxy_menu_item_activate` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonProxyMenuItemActivate
- [x] `xfce_tasklist_button_proxy_menu_item` -> plugins/tasklist/tasklist.view.ts:TasklistView.proxyMenuItem, tasklist-menu.ts:proxyMenuItemMarkup
- [x] `xfce_tasklist_button_activate` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonActivate (the dummy workspace is never virtual, so the viewport branches cannot run)
- [x] `xfce_tasklist_button_drag_data_get` -> plugins/tasklist/tasklist.view.ts:TasklistView.childNew (dragSourceSet, application/x-wnck-window-id with the window id)
- [x] `xfce_tasklist_button_drag_begin` -> plugins/tasklist/tasklist.view.ts:TasklistView.buttonDragBegin
- [x] `xfce_tasklist_button_drag_data_received` -> plugins/tasklist/tasklist.view.ts:TasklistView.buttonDragDataReceived, tasklist-widget.ts:TasklistWidget.buttonDragDataReceived
- [x] `xfce_tasklist_button_new` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.buttonNew, tasklist.view.ts:TasklistView.childNew
- [x] `xfce_tasklist_group_button_menu_minimize_all` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonMenuMinimizeAll
- [x] `xfce_tasklist_group_button_menu_unminimize_all` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonMenuUnminimizeAll
- [x] `xfce_tasklist_group_button_menu_maximize_all` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonMenuMaximizeAll
- [x] `xfce_tasklist_group_button_menu_unmaximize_all` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonMenuUnmaximizeAll
- [x] `xfce_tasklist_group_button_menu_close_all` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonMenuCloseAll
- [x] `xfce_tasklist_group_button_menu_close` -> plugins/tasklist/tasklist.view.ts:TasklistView.proxyMenuItem (remove and popdown), tasklist-widget.ts:TasklistWidget.groupButtonMenuClose
- [x] `xfce_tasklist_group_button_menu` -> plugins/tasklist/tasklist.view.ts:TasklistView.groupButtonMenu
- [x] `xfce_tasklist_group_button_menu_destroy` -> plugins/tasklist/tasklist.view.ts:TasklistView.groupButtonMenuDestroy
- [x] `xfce_tasklist_group_button_button_draw` -> plugins/tasklist/tasklist.view.ts:TasklistView.groupButtonButtonDraw (canvas overlay; pango "Mono Bold 8" as bold 8pt monospace)
- [x] `xfce_tasklist_group_button_button_press_event` -> plugins/tasklist/tasklist.view.ts:TasklistView.groupButtonButtonPressEvent
- [x] `xfce_tasklist_group_button_button_release_event` -> plugins/tasklist/tasklist.view.ts:TasklistView.groupButtonButtonReleaseEvent, tasklist-widget.ts:TasklistWidget.groupButtonButtonReleaseEvent
- [x] `xfce_tasklist_group_button_button_size_allocate` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonButtonSizeAllocate, sent from tasklist.view.ts:TasklistView.sizeAllocate when the size changes
- [x] `xfce_tasklist_group_button_name_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonNameChanged
- [x] `xfce_tasklist_group_button_icon_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonIconChanged
- [x] `xfce_tasklist_group_button_remove` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonRemove
- [x] `xfce_tasklist_group_button_keep_dnd_position` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonKeepDndPosition
- [x] `xfce_tasklist_group_button_child_visible_changed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonChildVisibleChanged
- [x] `xfce_tasklist_group_button_child_destroyed` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonChildDestroyed
- [x] `xfce_tasklist_group_button_sort` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonSort
- [x] `xfce_tasklist_group_button_add_window` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonAddWindow
- [x] `xfce_tasklist_group_button_new` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.groupButtonNew, tasklist.view.ts:TasklistView.childNew (group-button class)
- [x] `xfce_tasklist_set_include_all_workspaces` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.setIncludeAllWorkspaces
- [x] `xfce_tasklist_set_monitors_to_include` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.setMonitorsToInclude
- [x] `xfce_tasklist_set_button_relief` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.setButtonRelief, arrow relief in tasklist.view.ts:TasklistView.update
- [x] `xfce_tasklist_set_show_labels` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.setShowLabels, packing in tasklist.view.ts:TasklistView.applyChild
- [x] `xfce_tasklist_set_show_only_minimized` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.setShowOnlyMinimized
- [x] `xfce_tasklist_set_show_wireframes` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.setShowWireframes (the wireframe destroy is X11 only; the value is always FALSE here)
- [x] `xfce_tasklist_set_label_decorations` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.setLabelDecorations
- [x] `xfce_tasklist_set_grouping` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.setGrouping
- [x] `xfce_tasklist_update_orientation` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.updateOrientation, tasklist.view.ts:TasklistView.applyChild (box orientation, label align and angle)
- [x] `xfce_tasklist_set_nrows` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.setNrows
- [x] `xfce_tasklist_set_mode` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.setMode
- [x] `xfce_tasklist_set_size` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.setSize
- [x] `xfce_tasklist_update_monitor_geometry` -> plugins/tasklist/tasklist-widget.ts:TasklistWidget.updateMonitorGeometry
- [x] `xfce_tasklist_monitors_to_include_changed` -> plugin-properties.view.ts:PluginPropertiesView constructor (monitors combo changed)
- [x] `xfce_tasklist_populate_output_list` -> plugin-properties.view.ts:PluginPropertiesView.setTasklistMonitors (all monitors, panel's monitor, then panel_utils_populate_output_list rows when the display has more than one monitor; the stored value's row or the first), fed from panel.view.ts:openProperties with display.monitors()

## plugins/tasklist/tasklist.c

- [x] `tasklist_plugin_class_init` -> plugins/tasklist/tasklist.ts:TasklistPlugin (vfuncs as methods, wired in panel.worker.ts and panel.view.ts)
- [x] `tasklist_plugin_init` -> plugins/tasklist/tasklist.view.ts:TasklistView constructor (box, 8x8 handle bound to show-handle), tasklist.ts:TasklistPlugin constructor
- [x] `tasklist_plugin_construct` -> plugins/tasklist/tasklist.ts:TasklistPlugin.construct (panel_properties_bind, include-all-monitors migration); Properties item from the panel's plugin menu
- [x] `tasklist_plugin_mode_changed` -> plugins/tasklist/tasklist.ts:TasklistPlugin.tasklistPluginModeChanged
- [x] `tasklist_plugin_size_changed` -> plugins/tasklist/tasklist.ts:TasklistPlugin.tasklistPluginSizeChanged
- [x] `tasklist_plugin_nrows_changed` -> plugins/tasklist/tasklist.ts:TasklistPlugin.tasklistPluginNrowsChanged
- [x] `tasklist_plugin_screen_position_changed` -> plugins/tasklist/tasklist.ts:TasklistPlugin.tasklistPluginScreenPositionChanged
- [x] `tasklist_plugin_configure_plugin` -> plugin-properties.view.ts:PluginPropertiesView constructor (tasklist-dialog.glade controls; the three X11 controls hidden as tasklist.c:271 does)
- [x] `tasklist_plugin_handle_draw` -> plugins/tasklist/tasklist-handle.ts:tasklistHandleRects, tasklist.view.ts:TasklistView constructor (00dd6638, exact C1/C2/F1/F2 region on 50a186b5)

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
- [x] `pager_plugin_configure_n_workspaces_changed` -> plugin-properties.view.ts:PluginPropertiesView.pagerWorkspacesChanged (upper is panel_utils_get_workspace_count_for_monitor, value clamped and written back to rows), pager.ts:PagerPlugin.configureRows
- [x] `pager_plugin_configure_destroyed` -> panel.view.ts:render stops calling pagerWorkspacesChanged once the dialog is destroyed (propertyDialogs entry removed on destroy)
- [x] `pager_plugin_configure_plugin` -> plugin-properties.view.ts pager branch (appearance combo insensitive, rows, numbering, scrolling, wrap) and panel.view.ts:openProperties/render running pagerWorkspacesChanged at open and on each workspace change
- [x] `pager_plugin_get_preferred_width` -> plugins/pager/pager.view.ts:PagerView.getPreferredWidth (the miniature branch is X11 only)
- [x] `pager_plugin_get_preferred_height` -> plugins/pager/pager.view.ts:PagerView.getPreferredHeight (the miniature branch is X11 only)
- [x] `pager_plugin_get_preferred_width_for_height` -> plugins/pager/pager.view.ts:PagerView.getPreferredWidth
- [x] `pager_plugin_get_preferred_height_for_width` -> plugins/pager/pager.view.ts:PagerView.getPreferredHeight

## plugins/systray/sn-backend.c

- [x] `sn_backend_class_init` -> sn-backend.ts:SnBackend (signals item-added, item-removed on SnObject)
- [x] `sn_backend_init` -> sn-backend.ts:SnBackend field initializers
- [x] `sn_backend_finalize` -> sn-backend.ts:SnBackend.finalize
- [x] `sn_backend_new` -> sn-backend.ts:snBackendNew
- [x] `sn_backend_start` -> sn-backend.ts:SnBackend.start (g_bus_own_name as ownName, g_bus_watch_name as watchName; HAVE_DBUSMENU path)
- [x] `sn_backend_watcher_bus_acquired` -> sn-backend.ts:SnBackend.watcherBusAcquired
- [x] `sn_backend_watcher_name_lost` -> sn-backend.ts:SnBackend.watcherNameLost
- [x] `sn_backend_watcher_name_owner_changed` -> sn-backend.ts:SnBackend.watcherNameOwnerChanged
- [x] `sn_backend_watcher_register_item` -> sn-backend.ts:SnBackend.watcherRegisterItem (error is the unmapped G_IO_ERROR_INVALID_ARGUMENT name)
- [x] `sn_backend_watcher_register_host` -> sn-backend.ts:snBackendWatcherRegisterHost
- [x] `sn_backend_watcher_collect_item_keys` -> sn-backend.ts:snBackendWatcherCollectItemKeys (insertion order instead of GHashTable order)
- [x] `sn_backend_watcher_update_items` -> sn-backend.ts:SnBackend.watcherUpdateItems
- [x] `sn_backend_watcher_clear_item` -> sn-backend.ts:snBackendWatcherClearItem
- [x] `sn_backend_watcher_clear_items` -> sn-backend.ts:SnBackend.watcherClearItems
- [x] `sn_backend_host_parse_name_path` -> sn-backend.ts:snBackendHostParseNamePath
- [x] `sn_backend_host_callback` -> sn-backend.ts:SnBackend.hostCallback
- [x] `sn_backend_host_name_appeared` -> sn-backend.ts:SnBackend.hostNameAppeared (sn_watcher_proxy_new as sn-watcher.ts:SnWatcherProxy.create)
- [x] `sn_backend_host_name_vanished` -> sn-backend.ts:SnBackend.hostNameVanished
- [x] `sn_backend_host_item_expose` -> sn-backend.ts:SnBackend.hostItemExpose
- [x] `sn_backend_host_item_seal` -> sn-backend.ts:SnBackend.hostItemSeal
- [x] `sn_backend_host_item_finish` -> sn-backend.ts:SnBackend.hostItemFinish
- [x] `sn_backend_host_item_registered` -> sn-backend.ts:SnBackend.hostItemRegistered
- [x] `sn_backend_host_item_unregistered` -> sn-backend.ts:SnBackend.hostItemUnregistered
- [x] `sn_backend_host_items_changed_remove_item` -> sn-backend.ts:SnBackend.hostItemsChangedRemoveItem
- [x] `sn_backend_host_items_changed` -> sn-backend.ts:SnBackend.hostItemsChanged
- [x] `sn_backend_host_add_item` -> sn-backend.ts:SnBackend.hostAddItem
- [x] `sn_backend_host_remove_item` -> sn-backend.ts:SnBackend.hostRemoveItem
- [x] `sn_backend_host_clear_item` -> sn-backend.ts:SnBackend.hostClearItem
- [x] `sn_backend_host_clear_items` -> sn-backend.ts:SnBackend.hostClearItems

## plugins/systray/sn-box.c

- [x] `sn_box_class_init` -> sn-box.view.ts:SnBoxView (has-hidden as the hasHidden getter and the hasHiddenChanged callback)
- [x] `sn_box_init` -> sn-box.view.ts:SnBoxView.constructor
- [x] `sn_box_get_property` -> sn-box.view.ts:SnBoxView.hasHidden
- [x] `sn_box_finalize` -> sn-box.ts:SnBoxChildren (the child table is released with the box)
- [x] `sn_box_new` -> sn-box.view.ts:SnBoxView.constructor and sn-box.ts:SnBoxModel.constructor (collect-known-items and items-list-changed connections)
- [x] `sn_box_collect_known_items_callback` -> sn-box.ts:snBoxCollectKnownItemsCallback
- [x] `sn_box_collect_known_items` -> sn-box.ts:SnBoxModel.collectKnownItems
- [x] `sn_box_list_changed` -> sn-box.view.ts:SnBoxView.listChanged
- [x] `sn_box_add` -> sn-box.ts:SnBoxChildren.add, SnBoxModel.add, sn-box.view.ts:SnBoxView.addButton
- [x] `sn_box_remove` -> sn-box.ts:SnBoxChildren.remove, SnBoxModel.remove, sn-box.view.ts:SnBoxView.removeButton
- [x] `sn_box_forall` -> sn-box.ts:SnBoxChildren.forall, sn-box.view.ts:SnBoxView.forall
- [x] `sn_box_child_type` -> sn-box.view.ts:SnBoxView (typed as SnBoxChildren<SnButtonView>)
- [x] `sn_box_measure_and_allocate` -> sn-box.ts:snBoxMeasureAndAllocate, sn-box.view.ts:SnBoxView.measureAndAllocate (child coordinates relative to the box element)
- [x] `sn_box_get_preferred_width` -> sn-box.view.ts:SnBoxView.getPreferredWidth
- [x] `sn_box_get_preferred_height` -> sn-box.view.ts:SnBoxView.getPreferredHeight
- [x] `sn_box_size_allocate` -> sn-box.view.ts:SnBoxView.sizeAllocate
- [x] `sn_box_remove_item` -> sn-box.ts:SnBoxModel.removeItem, sn-box.view.ts:SnBoxView.removeItem
- [x] `sn_box_has_hidden_items` -> sn-box.view.ts:SnBoxView.hasHiddenItems
- [x] `sn_box_set_show_hidden` -> sn-box.view.ts:SnBoxView.setShowHidden

## plugins/systray/sn-button.c

- [x] `sn_button_class_init` -> sn-button.view.ts:SnButtonView (press, release, scroll and unrealize handlers)
- [x] `sn_button_init` -> sn-button.view.ts:SnButtonView.constructor (has-tooltip and query-tooltip; tooltip-changed is gtk_widget_trigger_tooltip_query in update; #sn-button padding and border 0; the X11 Xfwm4 smooth scroll exception is ENABLE_X11 only, sn-button.c:122)
- [x] `sn_button_get_item` -> sn-button.ts:SnButtonModel.getItem, sn-button.view.ts:SnButtonView.getItem
- [x] `sn_button_get_name` -> sn-button.ts:SnButtonModel.getName, sn-button.view.ts:SnButtonView.getName
- [x] `sn_button_new` -> sn-button.ts:SnButtonModel.constructor, sn-button.view.ts:SnButtonView.constructor
- [x] `sn_button_finalize` -> sn-button.ts:SnButtonModel.finalize, sn-button.view.ts:SnButtonView.destroy
- [x] `sn_button_menu_deactivate` -> sn-button.view.ts:SnButtonView.menuDeactivate (ACTIVE state as the "active" CSS class)
- [x] `sn_button_button_press` -> sn-button.view.ts:SnButtonView.buttonPress (popup through SnButtonHost.popupMenu)
- [x] `sn_button_button_release` -> sn-button.view.ts:SnButtonView.buttonRelease (Activate and SecondaryActivate as worker intents)
- [x] `sn_button_scroll_event` -> sn-button.view.ts:SnButtonView.scrollEvent, snScrollSteps, snScrollDelta (browser wheel units normalized to GDK smooth deltas)
- [x] `sn_button_unrealize` -> sn-button.view.ts:SnButtonView.setVisible
- [x] `sn_button_menu_size_changed_idle` -> sn-button.view.ts:SnButtonView.menuSizeChangedIdle (GtkMenu.reposition)
- [x] `sn_button_menu_size_changed` -> sn-button.view.ts:SnButtonView.menuSizeChanged (the idle as a zero timeout; vgtk has no size-allocate signal, menuChanged calls it for an open menu)
- [x] `sn_button_menu_changed` -> sn-button.ts:SnButtonModel.menuChanged, sn-button.view.ts:SnButtonView.menuChanged
- [x] `sn_button_query_tooltip` -> sn-button.view.ts:SnButtonView.buttonQueryTooltip

## plugins/systray/sn-config.c

- [x] `sn_config_class_init` -> sn-config.ts:SnConfig (properties and the five signals on SnObject)
- [x] `sn_config_init` -> sn-config.ts:SnConfig field initializers
- [x] `sn_config_finalize` -> sn-config.ts:SnConfig.finalize
- [x] `sn_config_free_array_element` -> sn-config.ts:SnConfig.getProperty (JS arrays need no element destructor)
- [x] `sn_config_collect_keys` -> sn-config.ts:SnConfig.getProperty ('hidden-items' and 'hidden-legacy-items')
- [x] `sn_config_get_property` -> sn-config.ts:SnConfig.getProperty
- [x] `sn_config_set_property` -> sn-config.ts:SnConfig.setProperty
- [x] `sn_config_get_icon_size` -> sn-config.ts:SnConfig.getIconSize
- [x] `sn_config_get_icon_size_is_automatic` -> sn-config.ts:SnConfig.getIconSizeIsAutomatic
- [x] `sn_config_get_dimensions` -> sn-config.ts:SnConfig.getDimensions
- [x] `sn_config_get_single_row` -> sn-config.ts:SnConfig.getSingleRow
- [x] `sn_config_get_square_icons` -> sn-config.ts:SnConfig.getSquareIcons
- [x] `sn_config_get_symbolic_icons` -> sn-config.ts:SnConfig.getSymbolicIcons
- [x] `sn_config_get_menu_is_primary` -> sn-config.ts:SnConfig.getMenuIsPrimary
- [x] `sn_config_set_orientation` -> sn-config.ts:SnConfig.setOrientation
- [x] `sn_config_get_orientation` -> sn-config.ts:SnConfig.getOrientation
- [x] `sn_config_get_panel_orientation` -> sn-config.ts:SnConfig.getPanelOrientation
- [x] `sn_config_set_size` -> sn-config.ts:SnConfig.setSize
- [x] `sn_config_get_nrows` -> sn-config.ts:SnConfig.getNrows
- [x] `sn_config_get_panel_size` -> sn-config.ts:SnConfig.getPanelSize
- [x] `sn_config_is_hidden` -> sn-config.ts:SnConfig.isHidden
- [x] `sn_config_set_hidden` -> sn-config.ts:SnConfig.setHidden
- [x] `sn_config_get_known_items` -> sn-config.ts:SnConfig.getKnownItems
- [x] `sn_config_get_hidden_legacy_items` -> sn-config.ts:SnConfig.getHiddenLegacyItems
- [x] `sn_config_add_known_item` -> sn-config.ts:SnConfig.addKnownItem
- [x] `sn_config_swap_known_items` -> sn-config.ts:SnConfig.swapKnownItems
- [x] `sn_config_items_clear_callback` -> sn-config.ts:snConfigItemsClearCallback
- [x] `sn_config_items_clear` -> sn-config.ts:SnConfig.itemsClear
- [x] `sn_config_legacy_items_clear` -> sn-config.ts:SnConfig.legacyItemsClear
- [x] `sn_config_new` -> sn-config.ts:snConfigNew, SnConfig.bindProperties (xfconf to object), sn-plugin.ts:SnPlugin.persist (object to xfconf; an empty array resets the property)

## plugins/systray/sn-dialog.c

- [x] `sn_dialog_class_init` -> sn-dialog.view.ts:SnDialogView
- [x] `sn_dialog_init` -> sn-dialog.view.ts:SnDialogView field initializers
- [x] `sn_dialog_finalize` -> sn-dialog.view.ts:SnDialogView (GtkDialog destroy)
- [x] `sn_dialog_add_item` -> sn-dialog.ts:snDialogAddItem
- [x] `sn_dialog_update_names` -> sn-dialog.ts:snDialogUpdateNames, gDesktopAppInfoSearch (a reduced g_desktop_app_info_search ranking), sn-dialog.view.ts:SnDialogView.updateState
- [x] `sn_dialog_selection_changed` -> sn-dialog.view.ts:SnDialogView.selectionChanged
- [x] `sn_dialog_hidden_toggled` -> sn-dialog.view.ts:SnDialogView.hiddenToggled, sn-plugin.ts:SnPlugin.event 'hidden'
- [x] `sn_dialog_swap_rows` -> sn-dialog.view.ts:SnDialogView.swapRows, sn-plugin.ts:SnPlugin.event 'swap'
- [x] `sn_dialog_iter_equal` -> sn-dialog.view.ts:SnDialogView.itemUpClicked (row positions replace iter comparison)
- [x] `sn_dialog_item_up_clicked` -> sn-dialog.view.ts:SnDialogView.itemUpClicked
- [x] `sn_dialog_item_down_clicked` -> sn-dialog.view.ts:SnDialogView.itemDownClicked
- [x] `sn_dialog_clear_clicked` -> sn-dialog.view.ts:SnDialogView.clearClicked, sn-plugin.ts:SnPlugin.event 'clear'
- [x] `sn_dialog_dialog_unref` -> panel.view.ts openProperties destroy handler (propertyDialogs entry removed)
- [x] `reveal_icon_size` -> sn-dialog.view.ts:SnDialogView.revealIconSize
- [x] `sn_dialog_build` -> sn-dialog.view.ts:SnDialogView.constructor (sn-dialog.glade; sn_box and the switcher hidden without HAVE_DBUSMENU, systray_frame and the switcher hidden without X11, sn-dialog.c:625-638)
- [x] `sn_dialog_new` -> sn-dialog.view.ts:SnDialogView.constructor
- [x] `sn_dialog_present` -> sn-dialog.view.ts:SnDialogView.present (GtkDialog)

## plugins/systray/sn-icon-box.c

- [x] `sn_icon_box_class_init` -> sn-icon-box.view.ts:SnIconBoxView
- [x] `sn_icon_box_init` -> sn-icon-box.view.ts:SnIconBoxView.constructor
- [x] `sn_icon_box_child_type` -> sn-icon-box.view.ts:SnIconBoxView (any GtkWidget child)
- [x] `sn_icon_box_forall` -> sn-icon-box.view.ts:SnIconBoxView.forall (overlay first, icon on top)
- [x] `sn_icon_box_remove` -> sn-icon-box.view.ts:SnIconBoxView.remove
- [x] `sn_icon_box_new` -> sn-icon-box.view.ts:SnIconBoxView.constructor, sn-button.ts:SnButtonModel.constructor (icons-changed, icon-size, symbolic-icons, icon-changed; theme and scale through themeChanged)
- [x] `sn_icon_box_load_icon` -> sn-icon-box.ts:snIconBoxLoadIcon (an IconThemePath directory is searched for unthemed and hicolor icons before the regular theme)
- [x] `sn_icon_box_apply_icon` -> sn-icon-box.ts:snIconBoxApplyIcon, snIconBoxPixbufImage
- [x] `sn_icon_box_icon_changed` -> sn-icon-box.ts:snIconBoxIconChanged, sn-icon-box.view.ts:SnIconBoxView.iconChanged
- [x] `sn_icon_box_get_preferred_size` -> sn-icon-box.view.ts:SnIconBoxView.getPreferredSize, updateSize
- [x] `sn_icon_box_get_preferred_width` -> sn-icon-box.view.ts:SnIconBoxView.getPreferredWidth
- [x] `sn_icon_box_get_preferred_height` -> sn-icon-box.view.ts:SnIconBoxView.getPreferredHeight
- [x] `sn_icon_box_size_allocate` -> sn-icon-box.view.ts:SnIconBoxView.sizeAllocate

## plugins/systray/sn-item.c

- [x] `sn_item_class_init` -> sn-item.ts:SnItem (properties and six signals on SnObject)
- [x] `sn_item_init` -> sn-item.ts:SnItem field initializers
- [x] `sn_item_finalize` -> sn-item.ts:SnItem.finalize
- [x] `sn_item_get_property` -> sn-item.ts:SnItem.key, SnItem.exposed
- [x] `sn_item_set_property` -> sn-item.ts:SnItem.constructor (SnItemOptions)
- [x] `sn_item_subscription_context_unsubscribe` -> sn-item.ts:snItemSubscriptionContextUnsubscribe
- [x] `sn_item_name_owner_changed` -> sn-item.ts:SnItem.nameOwnerChanged
- [x] `sn_item_properties_callback` -> sn-item.ts:SnItem.propertiesCallback
- [x] `sn_item_item_callback` -> sn-item.ts:SnItem.itemCallback (the GDBusProxy property cache, unread by sn-item.c, is not loaded)
- [x] `sn_item_start_failed` -> sn-item.ts:SnItem.startFailed
- [x] `sn_item_start` -> sn-item.ts:SnItem.start
- [x] `sn_item_invalidate` -> sn-item.ts:SnItem.invalidate
- [x] `sn_item_signal_received` -> sn-item.ts:snItemSignalReceived
- [x] `sn_item_pixbuf_equals` -> sn-item.ts:snItemPixbufEquals
- [x] `sn_item_free` -> sn-item.ts:snItemExtractPixbuf (pixel buffers are garbage collected)
- [x] `sn_item_extract_pixbuf` -> sn-item.ts:snItemExtractPixbuf
- [x] `sn_item_get_all_properties_result` -> sn-item.ts:SnItem.getAllPropertiesResult
- [x] `sn_item_get_name` -> sn-item.ts:SnItem.getName
- [x] `sn_item_get_icon` -> sn-item.ts:SnItem.getIcon
- [x] `sn_item_get_tooltip` -> sn-item.ts:SnItem.getTooltip
- [x] `sn_item_is_menu_only` -> sn-item.ts:SnItem.isMenuOnly
- [x] `sn_item_get_menu` -> sn-item.ts:SnItem.getMenu (NULL without HAVE_DBUSMENU; with it, dbusmenu_gtkmenu_new as sn-dbusmenu.ts:DbusMenuClient)
- [x] `sn_item_activate` -> sn-item.ts:SnItem.activate
- [x] `sn_item_secondary_activate` -> sn-item.ts:SnItem.secondaryActivate
- [x] `sn_item_scroll` -> sn-item.ts:SnItem.scroll

## plugins/systray/sn-plugin.c

- [x] `sn_plugin_class_init` -> sn-plugin.ts:SnPlugin (construct, free_data, size_changed, mode_changed; configure_plugin in panel.view.ts openProperties)
- [x] `sn_plugin_init` -> sn-plugin.ts:SnPlugin field initializers (manager and systray_box are ENABLE_X11)
- [x] `sn_plugin_free` -> sn-plugin.ts:SnPlugin.free, sn-plugin.view.ts:SnPluginView.destroy
- [x] `sn_plugin_size_changed` -> sn-plugin.ts:SnPlugin.sizeChanged, sn-plugin.view.ts:SnPluginView.constructor
- [x] `sn_plugin_mode_changed` -> sn-plugin.ts:SnPlugin.modeChanged, sn-plugin.view.ts:SnPluginView.constructor
- [x] `sn_plugin_unblock_autohide` -> panel.view.ts:openProperties (the SnDialog's destroy handler; sn_plugin_configure_plugin's xfce_panel_plugin_block_autohide is the block made with the dialog, both through panel-utils.view.ts:PanelDialogAutohideLocks)
- [x] `sn_plugin_configure_plugin` -> panel.view.ts openProperties 'systray' branch, sn-dialog.view.ts:SnDialogView
- [x] `sn_plugin_item_added` -> sn-plugin.ts:SnPlugin.itemAdded, sn-plugin.view.ts:SnPluginView.update (HAVE_DBUSMENU path)
- [x] `sn_plugin_legacy_item_added` -> sn-plugin.ts:SnPlugin.legacyItemAdded (no XEmbed caller on Broadway)
- [x] `sn_plugin_item_removed` -> sn-plugin.ts:SnPlugin.itemRemoved, sn-plugin.view.ts:SnPluginView.update (HAVE_DBUSMENU path)
- [x] `update_button_visibility` -> sn-plugin.view.ts:SnPluginView.updateButtonVisibility
- [-] `systray_has_hidden_cb` EXCLUDED: ENABLE_X11 only (sn-plugin.c:268), not compiled with `-Dx11=disabled`
- [x] `snbox_has_hidden_cb` -> sn-plugin.view.ts:SnPluginView.snboxHasHiddenCb
- [x] `sn_plugin_button_toggled` -> sn-plugin.view.ts:SnPluginView.buttonToggled
- [x] `sn_plugin_construct` -> sn-plugin.ts:SnPlugin.constructor (config, box, backend), sn-plugin.view.ts:SnPluginView.constructor (box, sn box, arrow button)

## plugins/systray/sn-util.c

- [x] `sn_weak_handler_destroy_data` -> sn-util.ts:snWeakHandlerDestroyData
- [x] `sn_weak_handler_destroy_instance` -> sn-util.ts:snWeakHandlerDestroyInstance
- [x] `sn_signal_connect_weak_internal` -> sn-util.ts:snSignalConnectWeakInternal
- [x] `sn_signal_connect_weak` -> sn-util.ts:snSignalConnectWeak
- [x] `sn_signal_connect_weak_swapped` -> sn-util.ts:snSignalConnectWeakSwapped
- [x] `sn_container_has_children_callback` -> sn-util.ts:snContainerHasChildren
- [x] `sn_container_has_children` -> sn-util.ts:snContainerHasChildren

## plugins/systray/systray-box.c

- [-] `systray_box_class_init` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_init` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_get_property` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_finalize` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_size_get_max_child_size` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_get_preferred_width` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_get_preferred_height` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_get_preferred_length` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_size_allocate` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_add` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_remove` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_forall` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_child_type` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_compare_function` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_new` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_set_orientation` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_set_dimensions` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_set_size_alloc` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_set_show_hidden` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_get_show_hidden` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_set_squared` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_get_squared` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_update` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_has_hidden_items` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_box_set_single_row` EXCLUDED: X11 only XEmbed socket box, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)

## plugins/systray/systray-manager.c

- [-] `systray_manager_class_init` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_init` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_error_quark` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_finalize` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_new` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_register` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_remove_socket` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_unregister` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_window_filter` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_handle_client_message_opcode` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_handle_client_message_message_data` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_handle_begin_message` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_handle_cancel_message` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_handle_dock_request` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_handle_undock_request` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_set_visual` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_set_colors` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_set_colors_property` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_set_orientation` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_message_free` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages
- [-] `systray_manager_message_remove_from_list` EXCLUDED: X11 only _NET_SYSTEM_TRAY_Sn selection manager, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`); Broadway has no X selections or client messages

## plugins/systray/systray-socket.c

- [-] `systray_socket_class_init` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_init` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_finalize` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_realize` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_size_allocate` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_draw` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_new` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_force_redraw` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_is_composited` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_get_name_prop` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_get_name` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_get_window` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_get_hidden` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)
- [-] `systray_socket_set_hidden` EXCLUDED: X11 only GtkSocket (XEmbed) child, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, build-xfce-panel-wasm.sh:184 `-Dx11=disabled`)

## plugins/systray/systray.c

- [-] `systray_plugin_configuration_changed` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_screen_changed_idle` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_screen_changed_idle_destroyed` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_screen_changed` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_composited_changed` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_orientation_changed` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_size_changed` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_box_draw_icon` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_box_draw` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_names_update_icon` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_names_update` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_names_get_hidden` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_icon_added` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_icon_removed` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)
- [-] `systray_plugin_lost_selection` EXCLUDED: X11 only, not compiled for Broadway (plugins/systray/meson.build:22 `if enable_x11`, wasm build-xfce-panel-wasm.sh:184 `-Dx11=disabled`; its only caller sn-plugin.c:345 is `#ifdef ENABLE_X11` and `WINDOWING_IS_X11 ()`)

## plugins/clock/clock-analog.c

- [x] `xfce_clock_analog_class_init` -> clock-analog.ts:analogSpecs, XfceClockAnalog (show-seconds and show-military specs; orientation pair is write-only in ClockWidget.set)
- [x] `xfce_clock_analog_init` -> clock-analog.ts:XfceClockAnalog field initializers and constructor
- [x] `xfce_clock_analog_set_property` -> clock-analog.ts:XfceClockAnalog.setPropertyValue
- [x] `xfce_clock_analog_get_property` -> clock-analog.ts:XfceClockAnalog.get
- [x] `xfce_clock_analog_finalize` -> clock-widget.ts:ClockWidget.destroy (frees the timeout)
- [x] `xfce_clock_analog_draw` -> clock-analog.ts:drawAnalog, clock-graphic.view.ts:AnalogView (GtkDrawingArea, foreground from the CSS color)
- [x] `xfce_clock_analog_draw_ticks` -> clock-analog.ts:drawTicks
- [x] `xfce_clock_analog_draw_pointer` -> clock-analog.ts:drawPointer
- [x] `xfce_clock_analog_get_preferred_width_for_height` -> clock-analog.ts:XfceClockAnalog.getPreferredWidthForHeight, clock-graphic.view.ts:graphicSize
- [x] `xfce_clock_analog_get_preferred_height_for_width` -> clock-analog.ts:XfceClockAnalog.getPreferredHeightForWidth, clock-graphic.view.ts:graphicSize
- [x] `xfce_clock_analog_get_request_mode` -> clock-analog.ts:XfceClockAnalog.getRequestMode
- [x] `xfce_clock_analog_update` -> clock-analog.ts:XfceClockAnalog.update (queue-draw reaches the view as a state message)
- [x] `xfce_clock_analog_new` -> clock-analog.ts:XfceClockAnalog.constructor

## plugins/clock/clock-binary.c

- [x] `xfce_clock_binary_class_init` -> clock-binary.ts:binarySpecs, XfceClockBinary
- [x] `xfce_clock_binary_init` -> clock-binary.ts:XfceClockBinary field initializers and constructor
- [x] `xfce_clock_binary_set_property` -> clock-binary.ts:XfceClockBinary.setPropertyValue
- [x] `xfce_clock_binary_get_property` -> clock-binary.ts:XfceClockBinary.get
- [x] `xfce_clock_binary_finalize` -> clock-widget.ts:ClockWidget.destroy
- [x] `xfce_clock_binary_algo_value` -> clock-binary.ts:algoValue
- [x] `xfce_clock_binary_draw_true_binary` -> clock-binary.ts:drawTrueBinary
- [x] `xfce_clock_binary_draw_binary` -> clock-binary.ts:drawBinary
- [x] `xfce_clock_binary_draw_binary_time` -> clock-binary.ts:drawBinaryTime
- [x] `xfce_clock_binary_draw` -> clock-binary.ts:binaryRects, clock-graphic.view.ts:SegmentedClockView.draw (SVG rectangles; CSS padding read as in gtk_style_context_get_padding)
- [x] `xfce_clock_binary_get_cols` -> clock-binary.ts:getCols
- [x] `xfce_clock_binary_get_rows` -> clock-binary.ts:getRows
- [x] `xfce_clock_binary_get_preferred_width_for_height` -> clock-binary.ts:binaryWidthForHeight, XfceClockBinary.getPreferredWidthForHeight
- [x] `xfce_clock_binary_get_preferred_height_for_width` -> clock-binary.ts:binaryHeightForWidth, XfceClockBinary.getPreferredHeightForWidth
- [x] `xfce_clock_binary_get_request_mode` -> clock-binary.ts:XfceClockBinary.getRequestMode
- [x] `xfce_clock_binary_update` -> clock-binary.ts:XfceClockBinary.update
- [x] `xfce_clock_binary_new` -> clock-binary.ts:XfceClockBinary.constructor

## plugins/clock/clock-digital.c

- [x] `xfce_clock_digital_class_init` -> clock-digital.ts:digitalSpecs, XfceClockDigital
- [x] `xfce_clock_digital_init` -> clock-digital.ts:XfceClockDigital field initializers (labels in the view: clock.view.ts:ClockView, homogeneous vertical GtkBox of centered GtkLabels)
- [x] `xfce_clock_digital_set_property` -> clock-digital.ts:XfceClockDigital.setPropertyValue (orientation sets the label angle)
- [x] `xfce_clock_digital_get_property` -> clock-digital.ts:XfceClockDigital.get
- [x] `xfce_clock_digital_finalize` -> clock-digital.ts:XfceClockDigital.destroy
- [x] `xfce_clock_digital_update` -> clock-digital.ts:XfceClockDigital.update (pango_parse_markup acceptance in pangoMarkupValid; the view's GtkLabel applies markup and the font description)
- [x] `xfce_clock_digital_update_layout` -> clock-digital.ts:XfceClockDigital.updateLayout, labels
- [x] `xfce_clock_digital_anchored` -> clock-digital.ts:XfceClockDigital.anchored, called from clock.ts:ClockPlugin.setMode (xfconf has-property from the stored values; the set writes back through ClockPlugin.bindProperties)
- [x] `xfce_clock_digital_new` -> clock-digital.ts:XfceClockDigital.constructor

## plugins/clock/clock-fuzzy.c

- [x] `xfce_clock_fuzzy_class_init` -> clock-fuzzy.ts:fuzzySpecs, XfceClockFuzzy
- [x] `xfce_clock_fuzzy_init` -> clock-fuzzy.ts:XfceClockFuzzy field initializers (justify center in clock.view.ts:ClockView labels)
- [x] `xfce_clock_fuzzy_set_property` -> clock-fuzzy.ts:XfceClockFuzzy.setPropertyValue
- [x] `xfce_clock_fuzzy_get_property` -> clock-fuzzy.ts:XfceClockFuzzy.get
- [x] `xfce_clock_fuzzy_finalize` -> clock-widget.ts:ClockWidget.destroy
- [x] `xfce_clock_fuzzy_update` -> clock-fuzzy.ts:fuzzyUpdate, XfceClockFuzzy.update (gettext contexts through the translate callback; no catalogs are loaded)
- [x] `xfce_clock_fuzzy_new` -> clock-fuzzy.ts:XfceClockFuzzy.constructor

## plugins/clock/clock-lcd.c

- [x] `xfce_clock_lcd_class_init` -> clock-lcd.ts:lcdSpecs, XfceClockLcd
- [x] `xfce_clock_lcd_init` -> clock-lcd.ts:XfceClockLcd field initializers (military TRUE, meridiem and inactive FALSE, unlike the spec defaults)
- [x] `xfce_clock_lcd_set_property` -> clock-lcd.ts:XfceClockLcd.setPropertyValue
- [x] `xfce_clock_lcd_get_property` -> clock-lcd.ts:XfceClockLcd.get
- [x] `xfce_clock_lcd_finalize` -> clock-widget.ts:ClockWidget.destroy
- [x] `xfce_clock_lcd_draw` -> clock-lcd.ts:lcdGlyphs, clock-graphic.view.ts:SegmentedClockView.draw (the push_group and CLEAR operator are an SVG mask; antialiased edges unverified)
- [x] `xfce_clock_lcd_get_ratio` -> clock-lcd.ts:lcdRatio, XfceClockLcd.getRatio
- [x] `xfce_clock_lcd_get_preferred_width_for_height` -> clock-lcd.ts:lcdWidthForHeight, XfceClockLcd.getPreferredWidthForHeight
- [x] `xfce_clock_lcd_get_preferred_height_for_width` -> clock-lcd.ts:lcdHeightForWidth, XfceClockLcd.getPreferredHeightForWidth
- [x] `xfce_clock_lcd_get_request_mode` -> clock-lcd.ts:XfceClockLcd.getRequestMode
- [x] `xfce_clock_lcd_draw_dots` -> clock-lcd.ts:lcdGlyphs (dots glyph), clock-graphic.view.ts:SegmentedClockView.draw (rint above size 10)
- [x] `xfce_clock_lcd_draw_digit` -> clock-lcd.ts:segmentPoints, clearPoints, numbers, clock-graphic.view.ts:SegmentedClockView.draw
- [x] `xfce_clock_lcd_update` -> clock-lcd.ts:XfceClockLcd.update
- [x] `xfce_clock_lcd_new` -> clock-lcd.ts:XfceClockLcd.constructor

## plugins/clock/clock-sleep-monitor.c

- [x] `clock_sleep_monitor_class_init` -> clock-sleep-monitor.ts:ClockSleepMonitor (woke-up signal by name)
- [x] `clock_sleep_monitor_init` -> clock-sleep-monitor.ts:ClockSleepMonitor.constructor (empty in C)
- [x] `clock_sleep_monitor_finalize` -> clock-sleep-monitor.ts:ClockSleepMonitor.finalize
- [x] `clock_sleep_dbus_monitor_class_init` -> clock-sleep-monitor.ts:ClockSleepDBusMonitor
- [x] `clock_sleep_dbus_monitor_init` -> clock-sleep-monitor.ts:ClockSleepDBusMonitor.constructor (empty in C)
- [x] `clock_sleep_dbus_monitor_finalize` -> clock-sleep-monitor.ts:ClockSleepDBusMonitor.finalize
- [x] `on_prepare_sleep_signal` -> clock-sleep-monitor.ts:ClockSleepDBusMonitor.onPrepareSleepSignal
- [x] `proxy_ready` -> clock-sleep-monitor.ts:ClockSleepDBusMonitor.proxyReady, newProxyForBus (GetNameOwner stands in for g_dbus_proxy_get_name_owner)
- [x] `clock_sleep_dbus_monitor_create` -> clock-sleep-monitor.ts:clockSleepDBusMonitorCreate (system bus injected; PlatformServices has none, so no proxy is kept, as in the guest which runs neither logind nor ConsoleKit)
- [x] `clock_sleep_monitor_create` -> clock-sleep-monitor.ts:clockSleepMonitorCreate, sleepMonitorFactories (vibeOS adds ClockSleepHostMonitor first: a host suspend or clock change moves the wall clock against performance.now)

## plugins/clock/clock-time.c

- [x] `clock_time_class_init` -> clock-time.ts:ClockTime (timezone property, time-changed signal by name)
- [x] `clock_time_init` -> clock-time.ts:ClockTime.constructor
- [x] `clock_time_finalize` -> clock-time.ts:ClockTime.finalize
- [x] `clock_time_get_property` -> clock-time.ts:ClockTime.timezone getter, get
- [x] `clock_time_set_property` -> clock-time.ts:ClockTime.timezone setter, set (g_time_zone_new_identifier is resolveTimeZone, run by ClockPlugin.create against the guest zoneinfo; NULL falls back to UTC)
- [x] `clock_time_get_time` -> clock-time.ts:ClockTime.getTime, dateTimeAt (local zone is guestLocalZone: TZ, then the /etc/localtime link, else UTC)
- [x] `clock_time_strdup_strftime` -> clock-time.ts:ClockTime.strdupStrftime, dateTimeFormat (g_date_time_format_utf8 translated from glib 2.86; C locale tables, Intl names for other LC_TIME values)
- [x] `clock_time_interval_from_format` -> clock-time.ts:intervalFromFormat
- [x] `clock_time_timeout_running` -> clock-time.ts:ClockTimeTimeout.timeoutRunning
- [x] `clock_time_timeout_destroyed` -> clock-time.ts:ClockTimeTimeout.timeoutDestroyed
- [x] `clock_time_timeout_sync` -> clock-time.ts:ClockTimeTimeout.timeoutSync
- [x] `clock_time_timeout_new` -> clock-time.ts:ClockTimeTimeout.constructor
- [x] `clock_time_timeout_set_interval` -> clock-time.ts:ClockTimeTimeout.setInterval (g_timeout_add_full is ClockTimeTimeout.addTimeout over ClockTimers)
- [x] `clock_time_timeout_restart` -> clock-time.ts:ClockTimeTimeout.restart
- [x] `clock_time_timeout_free` -> clock-time.ts:ClockTimeTimeout.free
- [x] `clock_time_new` -> clock-time.ts:ClockTime.constructor

## plugins/clock/clock.c

- [x] `clock_plugin_class_init` -> clock.ts:pluginSpecs, ClockPlugin (configure-plugin is clock-dialog.view.ts:ClockDialogView; size and request vfuncs below)
- [x] `clock_plugin_init` -> clock.ts:ClockPlugin.constructor, clock.view.ts:ClockView.constructor (clock-button toggle, relief none, button, enter and leave handlers on the button) and ClockView.menuItems ("Time settings" inserted by panel.view.ts pluginMenu)
- [x] `clock_plugin_get_property` -> clock.ts:ClockPlugin.get
- [x] `clock_plugin_set_property` -> clock.ts:ClockPlugin.set (the calendar hide for a new command is in clock.view.ts:ClockView.update)
- [x] `clock_plugin_leave_notify_event` -> clock.view.ts:ClockView.leaveNotifyEvent, clock.ts:ClockPlugin.leaveNotifyEvent
- [x] `clock_plugin_enter_notify_event` -> clock.view.ts:ClockView.enterNotifyEvent, clock.ts:ClockPlugin.enterNotifyEvent
- [x] `clock_plugin_button_press_event` -> clock.view.ts:ClockView.buttonPressEvent (calendar toggle, local), clock.ts:ClockPlugin.buttonPressEvent (command through shellParseArgv and launcher.spawn; errors as plugin-error dialogs)
- [x] `clock_plugin_construct` -> clock.ts:ClockPlugin.construct, bindProperties (panel_properties_bind; "Properties" is always in the JS plugin menu)
- [x] `clock_plugin_free_data` -> clock.ts:ClockPlugin.freeData, clock.view.ts:ClockView.destroy (calendar window)
- [x] `clock_plugin_size_changed` -> clock.ts:ClockPlugin.sizeChanged
- [x] `clock_plugin_mode_changed` -> clock.ts:ClockPlugin.modeChanged (a panel mode change reloads the plugin with the new mode)
- [x] `clock_plugin_get_preferred_height_for_width` -> clock.view.ts:ClockView (the button's own request; clock children request through setSizeRequest from graphicSize)
- [x] `clock_plugin_get_preferred_width_for_height` -> clock.view.ts:ClockView (as above)
- [x] `clock_plugin_get_request_mode` -> clock.ts:ClockPlugin.getRequestMode
- [x] `clock_plugin_configure_plugin_mode_changed` -> clock-dialog.view.ts:ClockDialogView.configurePluginModeChanged, clock.ts:modeActive
- [x] `clock_plugin_digital_layout_changed` -> clock-dialog.view.ts:ClockDialogView.digitalLayoutChanged
- [x] `clock_plugin_configure_plugin_chooser_changed` -> clock-dialog.view.ts:ClockDialogView.configurePluginChooserChanged
- [x] `clock_plugin_configure_plugin_chooser_separator` -> clock-dialog.view.ts:ClockDialogView.configurePluginChooserFill (GtkComboBoxText.setRowSeparatorFunc on the row with id "separator", the COLUMN_SEPARATOR row)
- [x] `clock_plugin_validate_format_specifier` -> clock-dialog.view.ts:ClockDialogView.validateFormatSpecifier
- [x] `clock_plugin_validate_entry_text` -> clock-dialog.view.ts:ClockDialogView.validateEntryText
- [x] `clock_plugin_validate_timezone` -> clock.ts:ClockPlugin.validateTimezone (guest file test), clock-dialog.view.ts:ClockDialogView.validateTimezone (error class)
- [x] `clock_plugin_validate_entry_tz` -> clock-dialog.view.ts:ClockDialogView.validateEntryTz
- [x] `clock_plugin_tz_match_func` -> clock.ts:tzMatch, clock-dialog.view.ts:ZoneCompletion.complete
- [x] `clock_plugin_configure_plugin_chooser_fill` -> clock-dialog.view.ts:ClockDialogView.configurePluginChooserFill
- [x] `clock_plugin_configure_plugin_free` -> clock-dialog.view.ts:ClockDialogView.destroy
- [x] `clock_plugin_configure_config_tool_changed` -> clock.ts:ClockPlugin.configureConfigToolChanged, findProgramInPath (looked up by ClockPlugin.create)
- [x] `clock_plugin_configure_run_config_tool` -> clock.ts:ClockPlugin.configureRunConfigTool
- [x] `clock_plugin_configure_zoneinfo_model_insert` -> clock.ts:ClockPlugin.zoneinfoModelInsert
- [x] `clock_plugin_configure_zoneinfo_model` -> clock.ts:ClockPlugin.configureZoneinfoModel, clock-dialog.view.ts:ClockDialogView.configureZoneinfoModel, zoneinfoReady
- [x] `clock_plugin_configure_plugin` -> clock-dialog.view.ts:ClockDialogView.constructor (clock-dialog.glade rebuilt with vgtk widgets; bindings sync from a ClockPlugin built on the stored values)
- [x] `clock_plugin_set_mode` -> clock.ts:ClockPlugin.setMode
- [x] `clock_plugin_calendar_hide` -> clock.view.ts:ClockView.calendarHide
- [x] `clock_plugin_calendar_show` -> clock.view.ts:ClockView.calendarShow (date from ClockState.calendar, in the clock's zone)
- [x] `clock_plugin_popup_calendar` -> clock.view.ts:ClockView.popupCalendar (gtk_window_new, then the clock XfcePanelPlugin's popupWindow, vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.popupWindow, through ClockPopupHost)
- [x] `clock_plugin_tooltip` -> clock.ts:ClockPlugin.tooltip, clock.view.ts:ClockView.update (gtk_widget_set_tooltip_markup; tooltipMarkup drops markup Pango rejects)
- [x] `clock_plugin_set_calendar_options` -> clock.view.ts:ClockView.setCalendarOptions

## plugins/actions/actions.c

- [x] `actions_plugin_class_init` -> plugins/actions/actions.ts:ActionsPlugin field defaults, actions-entries.ts:actionEntries (GObject class and vfuncs map to the worker model and actions.view.ts)
- [x] `name_appeared` -> plugins/actions/actions.ts:ActionsPlugin.nameAppeared and construct's NameOwnerChanged handler
- [x] `name_vanished` -> plugins/actions/actions.ts:ActionsPlugin.nameVanished and construct's NameOwnerChanged handler
- [x] `actions_plugin_init` -> plugins/actions/actions.ts:ActionsPlugin fields and construct (g_bus_watch_name as NameHasOwner plus NameOwnerChanged)
- [-] `actions_plugin_free_array_element` EXCLUDED: frees one GValue of the items GPtrArray (actions.c:367); the TS array holds plain strings
- [x] `actions_plugin_get_property` -> plugins/actions/actions.ts:ActionsPlugin.getProperty
- [x] `actions_plugin_set_property` -> plugins/actions/actions.ts:ActionsPlugin.setProperty (repack runs when the worker rebuilds the plugin)
- [x] `actions_plugin_construct` -> plugins/actions/actions.ts:ActionsPlugin constructor and construct
- [x] `actions_plugin_free_data` -> plugins/actions/actions.ts:ActionsPlugin.dispose, actions.view.ts:ActionsView.destroy
- [x] `actions_plugin_size_changed` -> plugins/actions/actions.view.ts:ActionsView constructor (size / nrows request, icon pixel size)
- [x] `actions_plugin_configure_store` -> plugins/actions/actions-entries.ts:actionsConfigureStore, actions.ts:ActionsPlugin.configureStore
- [x] `actions_plugin_configure_store_idle` -> plugins/actions/actions.view.ts:ActionsItemsView constructor (items-store "row-inserted" schedules the store read in a 0 ms timeout, after the drag's row-deleted)
- [x] `actions_plugin_configure_visible_toggled` -> plugins/actions/actions-entries.ts:actionsConfigureVisibleToggled, actions.view.ts:ActionsItemsView toggled handler
- [x] `actions_plugin_lookup_entry` -> plugins/actions/actions-entries.ts:actionsPluginLookupEntry
- [x] `actions_plugin_combo_title_changed_cb` -> plugin-properties.view.ts actions branch dependency (custom title row sensitive for Custom)
- [x] `actions_plugin_configure_plugin` -> plugin-properties.view.ts actions branch (combo-mode, revealer-title, combo-title, entry-cust-title, confirmation-dialog), plugins/actions/actions.view.ts:ActionsItemsView (reorderable items-treeview, store fill, row-inserted connected after the fill)
- [x] `actions_plugin_mode_changed` -> panel.view.ts actions case (ActionsView rebuilt with the panel mode)
- [x] `actions_plugin_nrows_changed` -> panel.view.ts actions case (ActionsView rebuilt with nrows)
- [x] `actions_plugin_action_confirmation_time` -> plugins/actions/actions.ts:ActionsPlugin.confirm tick
- [x] `actions_plugin_action_confirmation` -> plugins/actions/actions.ts:ActionsPlugin.confirm, ActionsPlugin.respond, actions.view.ts:ActionConfirmationView
- [x] `actions_plugin_action_dbus_xfsm` -> plugins/actions/actions.ts:ActionsPlugin.dbusXfsm
- [x] `actions_plugin_action_dbus_can` -> plugins/actions/actions.ts:ActionsPlugin.dbusCan
- [x] `actions_plugin_actions_allowed` -> plugins/actions/actions.ts:ActionsPlugin.actionsAllowed
- [x] `actions_plugin_action_activate` -> plugins/actions/actions.ts:ActionsPlugin.actionActivate
- [x] `actions_plugin_action_button` -> plugins/actions/actions.ts:ActionsPlugin.actionItem, actions.view.ts:ActionsView button branch
- [x] `actions_plugin_action_menu_item` -> plugins/actions/actions.ts:ActionsPlugin.actionItem, actions.view.ts:ActionsView menu items (panel_image_menu_item_new_with_mnemonic as a GtkImageMenuItem with use-underline)
- [x] `actions_plugin_pack_idle` -> plugins/actions/actions.ts:ActionsPlugin.pack and title, actions.view.ts:ActionsView constructor
- [x] `actions_plugin_pack_idle_destoyed` -> plugins/actions/actions.ts:ActionsPlugin.pack queue
- [x] `actions_plugin_pack` -> plugins/actions/actions.ts:ActionsPlugin.pack
- [x] `actions_plugin_default_array` -> plugins/actions/actions-entries.ts:actionsPluginDefaultArray
- [x] `actions_plugin_menu_deactivate` -> plugins/actions/actions.view.ts:ActionsView menu deactivate handler
- [x] `actions_plugin_menu` -> plugins/actions/actions.view.ts:ActionsView toggled handler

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

## plugins/launcher/launcher-dialog.c

- [x] `launcher_dialog_add_visible_function` -> plugins/launcher/launcher-dialog.ts:addVisible
- [x] `launcher_dialog_add_store_insert` -> plugins/launcher/launcher.ts:LauncherPlugin.poolRows, launcher-dialog.view.ts:poolRow
- [x] `launcher_dialog_add_populate_model_idle` -> plugins/launcher/launcher.ts:LauncherPlugin.poolRows, launcher-dialog.view.ts:LauncherAddDialog.setRows (sorted by COL_NAME)
- [-] `launcher_dialog_add_populate_model_idle_destroyed` EXCLUDED: clears the GSource id (launcher-dialog.c:216); the pool is one worker message, no idle source exists
- [x] `launcher_dialog_add_populate_model` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.showAddDialog
- [x] `launcher_dialog_add_drag_data_get` -> plugins/launcher/launcher-dialog.view.ts:LauncherAddDialog constructor (dragSourceSet, text/uri-list)
- [x] `launcher_dialog_add_selection_changed` -> plugins/launcher/launcher-dialog.view.ts:LauncherAddDialog constructor (selection-changed)
- [x] `launcher_dialog_add_button_press_event` -> plugins/launcher/launcher-dialog.view.ts:LauncherAddDialog constructor (row-activated on double click)
- [x] `launcher_dialog_add_key_press_event` -> plugins/launcher/launcher-dialog.view.ts:LauncherAddDialog constructor (row-activated on Return)
- [x] `launcher_dialog_add_response` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.addResponse, LauncherAddDialog response handler
- [x] `launcher_dialog_tree_save_foreach` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.treeSave
- [x] `launcher_dialog_tree_save` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.treeSave, launcher.ts:LauncherPlugin.setItemsFromDialog
- [x] `launcher_dialog_tree_drag_data_received` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.setupDrag/dropPosition/insertResolved, launcher.ts:LauncherPlugin.resolveUris
- [x] `launcher_dialog_press_event` -> plugins/launcher/launcher-dialog.view.ts:LauncherAddDialog constructor (sensitive check before response 1)
- [x] `launcher_dialog_item_desktop_item_edit` -> plugins/launcher/launcher.ts:LauncherPlugin.desktopItemEdit
- [x] `launcher_dialog_response` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView response handler and response0
- [x] `launcher_dialog_item_changed_foreach` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.refresh
- [x] `launcher_dialog_item_changed` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.refresh
- [x] `launcher_dialog_item_list_changed` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.itemListChanged
- [x] `launcher_dialog_items_set_item` -> plugins/launcher/launcher.ts:LauncherPlugin.snapshot, launcher-dialog.view.ts:itemRow (COL_TOOLTIP is store column 3, the tree's tooltip-column)
- [-] `launcher_dialog_items_unload` EXCLUDED: only disconnects "changed" handlers and drops references (launcher-dialog.c:793); rows hold plain data
- [x] `launcher_dialog_items_load` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.itemsLoad
- [x] `launcher_dialog_item_edit` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.activate (edit-item)
- [x] `launcher_dialog_item_add` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.activate (add-item)
- [x] `launcher_dialog_item_remove_items` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.removeItems, launcher-dialog.ts:removeQuestion
- [x] `launcher_dialog_item_new` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.activate (new-item)
- [x] `launcher_dialog_item_new_link` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView.activate (new-link)
- [x] `launcher_dialog_show` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogView constructor, LauncherDialogs.open

## plugins/launcher/launcher.c

- [x] `launcher_plugin_class_init` -> plugins/launcher/launcher.ts:LauncherPlugin (GObject properties as fields, "items-changed" as the itemsChanged counter in LauncherState)
- [x] `launcher_plugin_init` -> plugins/launcher/launcher.ts:LauncherPlugin constructor, launcher.view.ts:LauncherView.build
- [-] `launcher_free_array_element` EXCLUDED: GValue free helper for the GPtrArray (launcher.c:445); JS arrays need no destructor
- [x] `launcher_plugin_get_property` -> plugins/launcher/launcher.ts:LauncherPlugin.getItemsProperty, LauncherPlugin.state
- [x] `launcher_plugin_item_changed` -> plugins/launcher/launcher.ts:LauncherPlugin.itemChanged
- [x] `launcher_plugin_item_duplicate` -> plugins/launcher/launcher.ts:LauncherPlugin.itemDuplicate
- [x] `launcher_plugin_item_load` -> plugins/launcher/launcher.ts:LauncherPlugin.itemLoad
- [x] `launcher_plugin_items_delete_configs` -> plugins/launcher/launcher.ts:LauncherPlugin.itemsDeleteConfigs
- [x] `launcher_plugin_items_load` -> plugins/launcher/launcher.ts:LauncherPlugin.itemsLoad (deviation: unresolved desktop ids are kept in the saved list, see pending)
- [x] `launcher_plugin_set_property` -> plugins/launcher/launcher.ts:LauncherPlugin.setProperty, updateProperties (the xfconf binding); menu destroy and resize by LauncherView.update
- [x] `launcher_plugin_file_changed` -> plugins/launcher/launcher.ts:LauncherPlugin.fileChanged, monitorChanged (directory listing diff on fs.watch)
- [x] `launcher_plugin_construct` -> plugins/launcher/launcher.ts:LauncherPlugin.construct, startMonitor; arguments through panel-mutations.ts
- [x] `launcher_plugin_free_data` -> plugins/launcher/launcher.ts:LauncherPlugin.freeData, dispose
- [x] `launcher_plugin_removed` -> plugins/launcher/launcher.ts:LauncherPlugin.removed, called from panel.worker.ts remove-items
- [x] `launcher_plugin_remote_event` -> panel.worker.ts:PanelWorker.remoteEvent, launcher.view.ts:LauncherView.remotePopup
- [x] `launcher_plugin_save_delayed_timeout_destroyed` -> plugins/launcher/launcher.ts:LauncherPlugin.saveDelayedTimeout (clears saveTimeout)
- [x] `launcher_plugin_save_delayed_timeout` -> plugins/launcher/launcher.ts:LauncherPlugin.saveDelayedTimeout
- [x] `launcher_plugin_save_delayed` -> plugins/launcher/launcher.ts:LauncherPlugin.saveDelayed
- [x] `launcher_plugin_mode_changed` -> plugins/launcher/launcher.view.ts:LauncherView.build (the panel view rebuilds the plugin on a mode change)
- [x] `launcher_plugin_size_changed` -> plugins/launcher/launcher.ts:sizeChanged, launcher.view.ts:LauncherView.build
- [x] `launcher_plugin_configure_plugin` -> panel.view.ts:openProperties, launcher-dialog.view.ts:LauncherDialogs.open
- [x] `launcher_plugin_screen_position_changed` -> plugins/launcher/launcher.view.ts:arrowTypeFromAnchors
- [x] `launcher_plugin_default_arrow_type` -> plugins/launcher/launcher.ts:defaultArrowType
- [x] `launcher_plugin_pack_widgets` -> plugins/launcher/launcher.view.ts:LauncherView.build
- [x] `launcher_plugin_tooltip_icon` -> plugins/launcher/launcher.ts:LauncherPlugin.icon (snapshot dialogIcon, the 32px GTK_ICON_SIZE_DND lookup; launcher-exec.ts:itemQueryTooltip passes it to GtkTooltip.setIconFromGicon)
- [x] `launcher_plugin_menu_deactivate` -> plugins/launcher/launcher.view.ts:LauncherView.menuConstruct (deactivate), setPopupState
- [x] `launcher_plugin_menu_item_activate` -> plugins/launcher/launcher.view.ts:LauncherView.menuConstruct (activate), launcher.ts:LauncherPlugin.menuItemActivate
- [x] `launcher_plugin_menu_item_drag_data_received` -> plugins/launcher/launcher.view.ts:LauncherView.menuConstruct (drop), launcher.ts:LauncherPlugin.drop
- [x] `launcher_plugin_menu_construct` -> plugins/launcher/launcher.view.ts:LauncherView.menuConstruct
- [x] `launcher_plugin_menu_popup_destroyed` -> plugins/launcher/launcher.view.ts:LauncherView (menuTimeout cleared in the timer callback)
- [x] `launcher_plugin_menu_popup` -> plugins/launcher/launcher.view.ts:LauncherView.menuPopup (the issue 205 manual placement fallback is not needed: the vgtk menu always maps)
- [x] `launcher_plugin_menu_destroy` -> plugins/launcher/launcher.view.ts:LauncherView.menuDestroy
- [x] `launcher_plugin_button_update` -> plugins/launcher/launcher.ts:LauncherPlugin.snapshot, launcher.view.ts:LauncherView.build
- [x] `launcher_plugin_add_desktop_actions` -> panel.view.ts:pluginMenu (launcher actions after the title)
- [x] `launcher_plugin_button_update_action_menu` -> plugins/launcher/launcher.ts:LauncherPlugin.buttonUpdateActionMenu (keeps the destroy-without-rebuild toggle)
- [x] `launcher_plugin_button_state_changed` -> plugins/launcher/launcher.view.ts:LauncherView.build (notify::sensitive sync)
- [x] `launcher_plugin_button_press_event` -> plugins/launcher/launcher.view.ts:LauncherView.connectButton
- [x] `launcher_plugin_button_release_event` -> plugins/launcher/launcher.view.ts:LauncherView.connectButton, launcher.ts:LauncherPlugin.buttonRelease
- [x] `launcher_plugin_button_query_tooltip` -> plugins/launcher/launcher-exec.ts:buttonQueryTooltip (connected with has-tooltip in launcher.view.ts:LauncherView.build)
- [x] `launcher_plugin_button_drag_data_received` -> plugins/launcher/launcher.view.ts:LauncherView.connectButton (drop), launcher.ts:LauncherPlugin.drop
- [x] `launcher_plugin_supported_drop` -> plugins/launcher/launcher-exec.ts:supportedDrop
- [x] `launcher_plugin_button_drag_motion` -> plugins/launcher/launcher.view.ts:LauncherView.connectButton (dragover)
- [x] `launcher_plugin_button_drag_drop` -> plugins/launcher/launcher.view.ts:LauncherView.connectButton (drop)
- [x] `launcher_plugin_button_drag_leave` -> plugins/launcher/launcher.view.ts:LauncherView.connectButton (dragleave)
- [x] `launcher_plugin_button_draw` -> plugins/launcher/launcher.view.ts:LauncherView.buttonDraw (a glyph, not the theme's gtk_render_arrow asset)
- [x] `launcher_plugin_arrow_visibility` -> plugins/launcher/launcher.view.ts:LauncherView.build
- [x] `launcher_plugin_arrow_press_event` -> plugins/launcher/launcher.view.ts:LauncherView.connectArrow
- [x] `launcher_plugin_arrow_drag_motion` -> plugins/launcher/launcher.view.ts:LauncherView.arrowDragMotion
- [x] `launcher_plugin_arrow_drag_leave_timeout` -> plugins/launcher/launcher.view.ts:LauncherView.arrowDragLeave (timer body)
- [x] `launcher_plugin_arrow_drag_leave` -> plugins/launcher/launcher.view.ts:LauncherView.arrowDragLeave
- [-] `launcher_plugin_tooltip_icon_invalidate` EXCLUDED: drops the cached tooltip GIcon (launcher.c:2386); no tooltip icon cache exists, each snapshot looks icons up again
- [-] `launcher_plugin_icon_invalidate` EXCLUDED: drops the cached cairo surface (launcher.c:2394); icons are URLs from each snapshot
- [x] `launcher_plugin_item_query_tooltip` -> plugins/launcher/launcher-exec.ts:itemQueryTooltip (menu items connect it in launcher.view.ts:LauncherView.menuConstruct)
- [x] `launcher_plugin_item_exec_on_screen` -> plugins/launcher/launcher.ts:LauncherPlugin.itemExecOnScreen, spawn (StartupNotify unused: Broadway libxfce4ui has -Dstartup-notification=disabled)
- [x] `launcher_plugin_item_exec` -> plugins/launcher/launcher.ts:LauncherPlugin.itemExec, launcher-exec.ts:execBatches
- [x] `launcher_plugin_item_exec_from_clipboard` -> plugins/launcher/launcher.ts:LauncherPlugin.itemExecFromClipboard (upstream reads the text and runs nothing)
- [x] `launcher_plugin_uri_list_extract` -> plugins/launcher/launcher-exec.ts:uriListExtract
- [x] `launcher_plugin_get_items` -> plugins/launcher/launcher.ts:LauncherPlugin.snapshot (items)
- [x] `launcher_plugin_unique_filename` -> plugins/launcher/launcher.ts:LauncherPlugin.uniqueFilename
- [x] `launcher_plugin_garcon_menu_pool_add` -> plugins/launcher/launcher.ts:LauncherPlugin.garconMenuPool (add)
- [x] `launcher_plugin_garcon_menu_pool` -> plugins/launcher/launcher.ts:LauncherPlugin.garconMenuPool
- [x] `launcher_plugin_item_is_editable` -> plugins/launcher/launcher.ts:LauncherPlugin.itemIsEditable
- [x] `launcher_plugin_get_settings_dialog_pointer` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogs.open (one dialog per plugin id)
- [x] `launcher_plugin_set_settings_dialog` -> plugins/launcher/launcher-dialog.view.ts:LauncherDialogs.open

## plugins/directorymenu/directorymenu.c

- [x] `directory_menu_plugin_class_init` -> plugins/directorymenu/directorymenu.ts:DirectoryMenuPlugin field defaults (GObject class and vfuncs map to the worker model and directorymenu.view.ts)
- [x] `directory_menu_plugin_init` -> plugins/directorymenu/directorymenu.ts:DirectoryMenuPlugin fields, directorymenu.view.ts:DirectoryMenuView constructor
- [x] `directory_menu_plugin_get_property` -> plugins/directorymenu/directorymenu.ts:DirectoryMenuPlugin.getProperty
- [x] `directory_menu_plugin_set_property` -> plugins/directorymenu/directorymenu.ts:DirectoryMenuPlugin.setProperty, commandlineArgPath
- [x] `directory_menu_plugin_construct` -> plugins/directorymenu/directorymenu.ts:DirectoryMenuPlugin constructor and snapshot; panel.view.ts directorymenu case (ChildOption.Small)
- [x] `directory_menu_plugin_free_data` -> plugins/directorymenu/directorymenu.ts:DirectoryMenuPlugin.dispose
- [x] `directory_menu_plugin_size_changed` -> panel.view.ts:squarePlugin, directorymenu.view.ts:DirectoryMenuView image pixel size
- [x] `directory_menu_plugin_configure_plugin_file_set` -> plugin-properties.view.ts:PluginPropertiesView.file (base-directory), panel.view.ts:openFileChooser
- [x] `directory_menu_plugin_configure_plugin_icon_chooser` -> icon-chooser.view.ts:panelIconChooserRun, plugin-properties.view.ts:PluginPropertiesView.iconButton (icon-name and the new 48 px image)
- [x] `directory_menu_plugin_configure_plugin` -> plugin-properties.view.ts:PluginPropertiesView directorymenu branch (all bindings; icon-button with the xfce_panel_set_image_from_source image at DIALOG_ICON_SIZE, PluginPropertiesView.iconButton)
- [x] `directory_menu_plugin_remote_event` -> plugins/directorymenu/directorymenu.ts:directoryMenuRemoteEvent, panel.worker.ts:PanelWorker.remoteEvent, directorymenu.view.ts:DirectoryMenuView.remotePopup (panel_utils_device_grab has no browser equivalent)
- [x] `directory_menu_plugin_deactivate` -> plugins/directorymenu/directorymenu.view.ts:DirectoryMenuView root menu deactivate handler
- [x] `directory_menu_plugin_menu_sort` -> plugins/directorymenu/directorymenu.ts:sortDirectoryEntries
- [x] `directory_menu_plugin_menu_launch_desktop_file` -> plugins/directorymenu/directorymenu.ts:DirectoryMenuPlugin.menuLaunchDesktopFile
- [x] `directory_menu_plugin_menu_launch` -> plugins/directorymenu/directorymenu.ts:DirectoryMenuPlugin.menuLaunch (Launcher.openUri resolves the content type default handler)
- [x] `directory_menu_plugin_menu_open` -> plugins/directorymenu/directorymenu.ts:DirectoryMenuPlugin.menuOpen, executePreferredApplication, fallbackApplication
- [x] `directory_menu_plugin_menu_open_terminal` -> plugins/directorymenu/directorymenu.ts:DirectoryMenuPlugin.activate terminal
- [x] `directory_menu_plugin_menu_open_folder` -> plugins/directorymenu/directorymenu.ts:DirectoryMenuPlugin.activate open
- [x] `directory_menu_plugin_menu_name_entry_changed` -> plugins/directorymenu/directorymenu.view.ts:DirectoryCreateView entry changed handler
- [x] `directory_menu_plugin_create_new` -> plugins/directorymenu/directorymenu.view.ts:DirectoryCreateView, directorymenu.ts:DirectoryMenuPlugin.create and initialName, panel.worker.ts directory-create event
- [x] `directory_menu_plugin_menu_new_folder` -> panel.worker.ts directory-action new-folder
- [x] `directory_menu_plugin_menu_new_document` -> panel.worker.ts directory-action new-document
- [x] `directory_menu_plugin_menu_unload` -> plugins/directorymenu/directorymenu.view.ts:DirectoryMenuView submenu hide handler
- [x] `directory_menu_plugin_menu_load` -> plugins/directorymenu/directorymenu.ts:DirectoryMenuPlugin.menuLoad, directorymenu.view.ts:DirectoryMenuView.updateMenu
- [x] `directory_menu_plugin_menu` -> plugins/directorymenu/directorymenu.view.ts:DirectoryMenuView toggled handler and updateMenu root branch

## common/panel-debug.c

- [x] `panel_debug_init` -> panel-debug.ts:panelDebugInit (gParseDebugString for g_parse_debug_string)
- [x] `panel_debug_print` -> panel-debug.ts:panelDebugPrint
- [x] `panel_debug_has_domain` -> panel-debug.ts:panelDebugHasDomain
- [x] `panel_debug` -> panel-debug.ts:panelDebug
- [x] `panel_debug_filtered` -> panel-debug.ts:panelDebugFiltered

## common/panel-utils.c

- [x] `panel_utils_help_button_clicked` -> panel.worker.ts:plugin-help (panel-core.ts host.showHelp with the plugin name as the page, panel-utils.ts:panelUtilsShowHelp); the button is PluginPropertiesView's help
- [x] `panel_utils_block_autohide` -> panel-utils.view.ts:panelUtilsBlockAutohide (xfce_panel_plugin_block_autohide through PanelDialogAutohideLocks, whose per plugin id counter survives the view's re-renders)
- [x] `panel_utils_unblock_autohide` -> panel-utils.view.ts:panelUtilsUnblockAutohide
- [x] `panel_utils_builder_new` -> panel.view.ts:openProperties (an open dialog is presented again; take_window is mountTransient; close and help are each dialog's Close and Help responses, PluginPropertiesView and ClockDialogView), panel-utils.view.ts:panelUtilsBuilderConnectAutohide for show and hide
- [x] `panel_utils_show_help` -> panel-utils.ts:panelUtilsShowHelp and panelHelpRedirectUri (libxfce4ui xfce_dialog_show_help_with_version; the "Always go directly" check button is not shown)
- [x] `panel_utils_device_grab` -> panel-utils.view.ts:panelUtilsDeviceGrab (xfce_gdk_device_grab's 2500 tries; a page's one seat is never held by another client)
- [x] `panel_utils_set_atk_info` -> panel-utils.view.ts:panelUtilsSetAtkInfo (aria-label and aria-description), called by launcher.view.ts, showdesktop.view.ts and directorymenu.view.ts as upstream
- [x] `destroy_later` -> panel-utils.view.ts:panelUtilsDestroyLater (the G_PRIORITY_HIGH idle is a microtask after the deactivate handlers)
- [x] `panel_utils_destroy_later` -> panel-utils.view.ts:panelUtilsDestroyLater
- [-] `panel_utils_wl_surface_commit` EXCLUDED: #ifdef ENABLE_WAYLAND (panel-utils.c:226), the wasm build is -Dwayland=disabled
- [x] `panel_utils_widget_remap` -> panel-utils.ts:panelUtilsWidgetRemap
- [x] `panel_utils_gtk_dialog_find_label_by_text_cb` -> panel-dialogs.view.ts:showCoreDialog remove-plugin (the secondary label is set with markup directly)
- [x] `panel_utils_gtk_dialog_find_label_by_text` -> panel-dialogs.view.ts:showCoreDialog remove-plugin
- [x] `panel_utils_compare_xfw_gdk_monitors` -> panel-utils.ts:panelUtilsCompareXfwGdkMonitors (XfwMonitor and GdkMonitor share the monitor number)
- [x] `panel_utils_get_monitor_at_widget` -> panel-utils.ts:panelUtilsGetMonitorAtWidget (monitor 0 without a window), pager.ts:PagerPlugin.monitor
- [x] `panel_utils_list_workspace_groups_for_monitor` -> panel-utils.ts:panelUtilsListWorkspaceGroupsForMonitor over panelUtilsBroadwayScreen (the dummy group holds every monitor)
- [x] `panel_utils_list_workspaces_for_monitor` -> panel-utils.ts:panelUtilsListWorkspacesForMonitor, pager.ts:PagerPlugin.workspaces and scrollEvent
- [x] `panel_utils_get_active_workspace_for_monitor` -> panel-utils.ts:panelUtilsGetActiveWorkspaceForMonitor, pager.ts:PagerPlugin.scrollEvent
- [x] `panel_utils_get_workspace_count_for_monitor` -> panel-utils.ts:panelUtilsGetWorkspaceCountForMonitor, pager.ts:PagerPlugin.scrollEvent and configureRows
- [x] `panel_utils_get_workspace_number_for_monitor` -> panel-utils.ts:panelUtilsGetWorkspaceNumberForMonitor, pager.ts:PagerPlugin.scrollEvent
- [x] `panel_utils_populate_output_list` -> panel-preferences-dialog.ts:panelUtilsPopulateOutputList (PanelPreferencesDialog output combo)

## common/panel-xfconf.c

- [x] `panel_properties_store_value` -> panel-xfconf.ts:panelPropertiesStoreValue
- [x] `panel_properties_get_channel` -> panel-xfconf.ts:panelPropertiesGetChannel
- [x] `panel_properties_bind` -> panel-xfconf.ts:panelPropertiesBind (xfconf_g_property_bind over PanelBindable)
- [x] `panel_properties_unbind` -> panel-xfconf.ts:panelPropertiesUnbind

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
- [x] `AppInfos::selectLauncher` -> plugins/docklike/docklike.view.ts:DocklikeView.selectLauncher, app-infos.ts:AppInfos.selectLauncher (uses `GtkFileChooserDialog.addShortcutFolder` for XDG applications shortcut folders, `*.desktop` filter, and starting folder)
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
- [x] `Theme::load` -> plugins/docklike/theme.ts:loadThemeFile, docklike.view.ts (applies user `xfce4-docklike-plugin/gtk.css` via `GtkCssProvider` and `gtkStyleContextAddProviderForScreen` at `GTK_STYLE_PROVIDER_PRIORITY_USER`, or falls back to `DEFAULT_THEME`)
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

## plugins/windowmenu/windowmenu.c

- [x] `window_menu_plugin_class_init` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin (GObject class: fields, getProperty/setProperty; pspecs in plugin-properties.ts:pluginProperties.windowmenu; style property defaults as constants)
- [x] `window_menu_plugin_init` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin fields, plugins/windowmenu/windowmenu.view.ts:WindowMenuView.constructor
- [x] `window_menu_plugin_get_property` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.getProperty
- [x] `window_menu_plugin_set_property` -> plugins/windowmenu/windowmenu.ts:WindowMenuPlugin.setProperty, plugins/windowmenu/windowmenu.view.ts:WindowMenuView.buildChild
- [x] `window_menu_plugin_style_updated` -> windowmenu.ts:WindowMenuPlugin.styleUpdated (CLAMP of lucency and, as upstream, max-width-chars to 0 to 100), windowmenu.view.ts:WindowMenuView.styleUpdated (on realize and vgtk:theme-changed, reading the --vgtk-windowmenu-* properties vgtk/theme/engine.ts compiles from -WindowMenuPlugin-* style properties). No shipped theme sets them, so the defaults 50, middle and 24 apply in both builds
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

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/plugin.cpp

- [x] `whiskermenu_construct` -> panel.worker.ts:PanelWorker.load (whiskermenu branch), whiskermenu.ts:WhiskerMenuPlugin.init; xfce_textdomain is a no-op (no translations)
- [x] `Plugin::Plugin` -> whiskermenu.ts:WhiskerMenuPlugin.init (settings, defaults.rc, rc lookup, migration, icon switch) and whiskermenu.view.ts:WhiskerMenuController.constructor/createButton (button, signals, window); menu items in panel.view.ts (about, Edit Applications)
- [x] `Plugin::~Plugin` -> whiskermenu.ts:WhiskerMenuPlugin.dispose, whiskermenu.view.ts:WhiskerMenuController.destroy
- [x] `Plugin::get_button_style` -> whiskermenu.ts:WhiskerMenuPlugin.getButtonStyle
- [x] `Plugin::get_button_title_default` -> settings.ts:Settings.buttonTitleDefault (sent as WhiskerState.buttonTitleDefault)
- [x] `Plugin::get_menu_position` -> whiskermenu.view.ts:WhiskerMenuController.menuPosition (xfce_panel_plugin_position_widget from the panel anchors)
- [x] `Plugin::menu_hidden` -> whiskermenu.view.ts:WhiskerMenuController (windowHost.menuHidden)
- [x] `Plugin::reload_button` -> whiskermenu.ts:WhiskerMenuPlugin.reloadButton, whiskermenu.view.ts:WhiskerMenuController.reloadButton
- [x] `Plugin::reload_menu` -> whiskermenu.ts:WhiskerMenuPlugin.reloadMenu ('reload' message), window.view.ts:WhiskerWindow.receive
- [x] `Plugin::set_button_style` -> whiskermenu.ts:WhiskerMenuPlugin.setButtonStyle, whiskermenu.view.ts:WhiskerMenuController.reloadButton
- [x] `Plugin::set_button_title` -> whiskermenu.ts:WhiskerMenuPlugin.setButtonTitle
- [x] `Plugin::set_button_icon_name` -> whiskermenu.ts:WhiskerMenuPlugin.setButtonIconName
- [x] `Plugin::set_loaded` -> whiskermenu.view.ts:WhiskerMenuController.setLoaded
- [x] `Plugin::configure` -> whiskermenu.view.ts:WhiskerMenuController.configure (destroy saves search actions via 'search-actions-save')
- [x] `Plugin::icon_changed` -> whiskermenu.ts:WhiskerMenuPlugin.iconChanged (themed or file icon URL at the size_changed pixel size)
- [x] `Plugin::mode_changed` -> whiskermenu.view.ts:WhiskerMenuController.reloadButton (label angle 270 when vertical)
- [x] `Plugin::remote_event` -> whiskermenu.ts:WhiskerMenuPlugin.remoteEvent (name and G_VALUE_HOLDS_INT), whiskermenu.view.ts:WhiskerMenuController.remoteEvent (hide time, toggle), window-model.ts:remoteEventIgnored
- [x] `Plugin::show_about` -> whiskermenu.view.ts:WhiskerMenuController.showAbout (gtk_show_about_dialog (nullptr) as vgtk-panel/xfce-panel-convenience.view.ts:gtkShowAboutDialog with the panel process's one dialog; the logo is an icon name only, no worker lookup)
- [x] `Plugin::size_changed` -> window-model.ts:buttonLayout, whiskermenu.view.ts:WhiskerMenuController.reloadButton
- [x] `Plugin::update_size` -> whiskermenu.view.ts:WhiskerMenuController.reloadButton
- [x] `Plugin::show_menu` -> whiskermenu.view.ts:WhiskerMenuController.showMenu; the opacity window rebuild is not needed, the page composites the background alpha

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/window.cpp

- [x] `Window::Window` -> window.view.ts:WhiskerWindow.constructor (popup root on DisplayHost.mountPopup instead of a menu-hint toplevel)
- [x] `Window::~Window` -> window.view.ts:WhiskerWindow.destroy
- [x] `Window::get_active_page` -> window.view.ts:WhiskerWindow.getActivePage
- [x] `Window::hide` -> window.view.ts:WhiskerWindow.hide ('save' of the modified lists, worker whiskermenu.ts event 'save')
- [x] `Window::show` -> window.view.ts:WhiskerWindow.show; the half-second wait for an auto-hidden panel is EXCLUDED (X11 position -9999 only)
- [x] `Window::resize` -> window.view.ts:WhiskerWindow.resize
- [x] `Window::resize_start` -> window.view.ts:WhiskerWindow.resizeStart
- [x] `Window::resize_end` -> window.view.ts:WhiskerWindow.resizeEnd
- [x] `Window::set_child_has_focus` -> window.view.ts:WhiskerWindow.setChildHasFocus
- [x] `Window::set_categories` -> window.view.ts:WhiskerWindow.setCategories
- [x] `Window::set_items` -> window.view.ts:WhiskerWindow.setItems
- [x] `Window::set_loaded` -> window.view.ts:WhiskerWindow.setLoaded
- [x] `Window::unset_items` -> window.view.ts:WhiskerWindow.unsetItems
- [x] `Window::get_active_category_button` -> window.view.ts:WhiskerWindow.getActiveCategoryButton
- [x] `Window::on_key_press_event` -> window.view.ts:WhiskerWindow.onKeyPressEvent (capture phase; a key for the new focus widget is redispatched to it)
- [x] `Window::on_key_press_event_after` -> window.view.ts:WhiskerWindow.onKeyPressEventAfter
- [x] `Window::on_map_event` -> window.view.ts:WhiskerWindow.show (the popup root is above all windows)
- [-] `Window::on_state_flags_changed` EXCLUDED: gtk_window_present on a GDK state change of the X11/Broadway toplevel; the popup root has no window state
- [x] `Window::on_screen_changed` -> window.view.ts:WhiskerWindow.applyOpacity (alpha only below 100)
- [x] `Window::on_draw_event` -> window.view.ts:WhiskerWindow.applyOpacity (background color with the menu opacity alpha)
- [x] `Window::check_scrollbar_needed` -> window.view.ts:WhiskerWindow.checkScrollbarNeeded
- [x] `Window::favorites_toggled` -> window.view.ts:WhiskerWindow.favoritesToggled
- [x] `Window::recent_toggled` -> window.view.ts:WhiskerWindow.recentToggled
- [x] `Window::category_toggled` -> window.view.ts:WhiskerWindow.categoryToggled
- [x] `Window::center_window` -> window-model.ts:centerWindow
- [x] `Window::move_window` -> window-model.ts:moveWindow, window.view.ts:WhiskerWindow.moveWindow; gtk_layer_set_margin EXCLUDED (no HAVE_GTK_LAYER_SHELL)
- [x] `Window::set_size` -> window-model.ts:setSize, window.view.ts:WhiskerWindow.setSize
- [x] `Window::reset_default_button` -> page.ts:defaultButtonOrder, window.view.ts:WhiskerWindow.resetDefaultButton
- [x] `Window::show_favorites` -> window.view.ts:WhiskerWindow.showFavorites
- [x] `Window::show_default_page` -> window.view.ts:WhiskerWindow.showDefaultPage
- [x] `Window::search` -> window.view.ts:WhiskerWindow.search
- [x] `Window::update_layout` -> window-model.ts:updateLayout, window.view.ts:WhiskerWindow.updateLayout (the GtkSizeGroup is a min-width on the commands box)

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/settings.cpp

- [x] `Settings::Settings` -> settings.ts:Settings.constructor (libxfce4ui 4.21 xfce-open search actions)
- [x] `Settings::~Settings` -> whiskermenu.ts:WhiskerMenuPlugin.dispose (no xfconf_shutdown: the channel is the panel's)
- [x] `Settings::load(file, is_default)` -> settings.ts:Settings.loadRc, whisker-util.ts:XfceRc
- [x] `Settings::load(base)` -> settings.ts:Settings.loadBase, Settings.update (the property-changed handler)
- [x] `Settings::prevent_invalid` -> settings.ts:Settings.preventInvalid
- [x] `Settings::property_changed` -> settings.ts:Settings.propertyChanged
- [x] `Boolean::Boolean` -> settings-values.ts:BooleanSetting.constructor
- [x] `Boolean::load(rc)` -> settings-values.ts:BooleanSetting.loadRc
- [x] `Boolean::load(property)` -> settings-values.ts:BooleanSetting.load
- [x] `Boolean::set` -> settings-values.ts:BooleanSetting.set
- [x] `Integer::Integer` -> settings-values.ts:IntegerSetting.constructor
- [x] `Integer::load(rc)` -> settings-values.ts:IntegerSetting.loadRc
- [x] `Integer::load(property)` -> settings-values.ts:IntegerSetting.load
- [x] `Integer::set` -> settings-values.ts:IntegerSetting.set
- [x] `String::String` -> settings-values.ts:StringSetting.constructor
- [x] `String::load(rc)` -> settings-values.ts:StringSetting.loadRc
- [x] `String::load(property)` -> settings-values.ts:StringSetting.load
- [x] `String::set` -> settings-values.ts:StringSetting.set
- [x] `StringList::StringList` -> settings-values.ts:StringList.constructor
- [x] `StringList::clear` -> settings-values.ts:StringList.clear
- [x] `StringList::erase` -> settings-values.ts:StringList.erase
- [x] `StringList::insert` -> settings-values.ts:StringList.insert
- [x] `StringList::push_back` -> settings-values.ts:StringList.pushBack
- [x] `StringList::resize` -> settings-values.ts:StringList.resize
- [x] `StringList::set(pos)` -> settings-values.ts:StringList.setAt
- [x] `StringList::load(rc)` -> settings-values.ts:StringList.loadRc
- [x] `StringList::load(property)` -> settings-values.ts:StringList.load (m_saved echo kept: settings.ts:Settings.update delivers an own array write once)
- [x] `StringList::save` -> settings-values.ts:StringList.save
- [x] `StringList::set(data)` -> settings-values.ts:StringList.set (exo id renames, duplicates dropped)
- [x] `SearchActionList::SearchActionList` -> settings.ts:SearchActionList.constructor
- [x] `SearchActionList::~SearchActionList` -> settings.ts:SearchActionList (garbage collected, nothing to free)
- [x] `SearchActionList::erase` -> settings.ts:SearchActionList.erase
- [x] `SearchActionList::push_back` -> settings.ts:SearchActionList.pushBack
- [x] `SearchActionList::load(rc)` -> settings.ts:SearchActionList.loadRc
- [x] `SearchActionList::load()` -> settings.ts:SearchActionList.loadChannel
- [x] `SearchActionList::load(property)` -> settings.ts:SearchActionList.load
- [x] `SearchActionList::save` -> settings.ts:SearchActionList.save
- [x] `SearchActionList::clone` -> settings.ts:SearchActionList.clone

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/settings-dialog.cpp

- [x] `make_aligned_frame` -> settings-dialog.view.ts:makeAlignedFrame
- [x] `SettingsDialog::SettingsDialog` -> settings-dialog.view.ts:SettingsDialog.constructor (5 tabs: General, Appearance, Behavior, Commands, Search Actions)
- [x] `SettingsDialog::~SettingsDialog` -> settings-dialog.view.ts:SettingsDialog (widgets destroyed with the dialog)
- [x] `SettingsDialog::choose_icon` -> settings-dialog.view.ts:SettingsDialog.chooseIcon (xfce_icon_chooser_dialog_new "Select an Icon" through icon-chooser.view.ts:panelIconChooserRun; on ACCEPT the image icon name and Plugin::set_button_icon_name)
- [x] `SettingsDialog::get_selected_action` -> settings-dialog.view.ts:SettingsDialog.selectedAction
- [x] `SettingsDialog::add_action` -> settings-dialog.view.ts:SettingsDialog.addAction
- [x] `SettingsDialog::remove_action` -> settings-dialog.view.ts:SettingsDialog.removeAction (xfce_dialog_confirm as a GtkMessageDialog)
- [x] `SettingsDialog::response` -> settings-dialog.view.ts:SettingsDialog.onResponse, help in whiskermenu.ts event 'help'
- [x] `SettingsDialog::init_general_tab` -> settings-dialog.view.ts:SettingsDialog.initGeneralTab (opacity always sensitive: the page composites)
- [x] `SettingsDialog::init_appearance_tab` -> settings-dialog.view.ts:SettingsDialog.initAppearanceTab
- [x] `SettingsDialog::init_behavior_tab` -> settings-dialog.view.ts:SettingsDialog.initBehaviorTab
- [x] `SettingsDialog::init_commands_tab` -> settings-dialog.view.ts:SettingsDialog.initCommandsTab
- [x] `SettingsDialog::init_search_actions_tab` -> settings-dialog.view.ts:SettingsDialog.initSearchActionsTab

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/command-edit.cpp

- [x] `CommandEdit::CommandEdit` -> plugins/whiskermenu/settings-dialog.view.ts:CommandEdit (toggle, entry, and the browse button: "Select Command" through panel.view.ts:runFileChooser in BINDIR or the command's folder; the vgtk listing preselects no row)

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/command.cpp

- [x] `Command::Command` -> command.ts:Command.constructor, Command.resolveIcon (gtk_icon_theme_has_icon), WhiskerMenuPlugin.init runs check
- [x] `Command::~Command` -> command.ts:Command (nothing to free)
- [x] `Command::get_button` -> window.view.ts:CommandButton
- [x] `Command::get_menuitem` -> whiskermenu.view.ts:WhiskerMenuController.menuEditorItem, panel.view.ts plugin menu
- [x] `Command::set` -> command.ts:Command.set
- [x] `Command::set_shown` -> command.ts:Command.setShown
- [x] `Command::check` -> command.ts:Command.check, window.view.ts:CommandButton.update
- [x] `Command::activate` -> window.view.ts:activateCommand, command.ts:Command.spawn
- [x] `Command::load(rc)` -> command.ts:Command.loadRc
- [x] `Command::load(property)` -> command.ts:Command.load
- [x] `Command::confirm` -> window.view.ts:confirmCommand
- [x] `Command::confirm_countdown` -> window.view.ts:confirmCommand (countdown)

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/applications-page.cpp

- [x] `ApplicationsPage::ApplicationsPage` -> page.ts:ApplicationsPageView.constructor, applications-page.ts:ApplicationsModel.constructor (garcon_set_environment_xdg is the platform garcon's)
- [x] `ApplicationsPage::~ApplicationsPage` -> page.ts:ApplicationsPageView.destroy
- [x] `ApplicationsPage::create_launcher_model` -> page.ts:ApplicationsPageView.createLauncherModel
- [x] `ApplicationsPage::find` -> applications-page.ts:ApplicationsModel.find, page.ts:ApplicationsPageView.find
- [x] `ApplicationsPage::find_all` -> applications-page.ts:ApplicationsModel.findAll, page.ts:ApplicationsPageView.findAll
- [x] `ApplicationsPage::show_category` -> page.ts:ApplicationsPageView.showCategory
- [x] `ApplicationsPage::invalidate` -> applications-page.ts:ApplicationsModel.invalidate, page.ts:ApplicationsPageView.invalidate
- [x] `ApplicationsPage::load` -> applications-page.ts:ApplicationsModel.load, page.ts:ApplicationsPageView.load
- [x] `ApplicationsPage::reload_category_icon_size` -> page.ts:ApplicationsPageView.reloadCategoryIconSize
- [x] `ApplicationsPage::clear` -> applications-page.ts:ApplicationsModel.clear, page.ts:ApplicationsPageView.clear
- [x] `ApplicationsPage::load_garcon_menu` -> applications-page.ts:ApplicationsModel.loadGarconMenu (TryExec through PATH; reload-required is garcon.subscribe)
- [x] `ApplicationsPage::load_contents` -> applications-page.ts:ApplicationsModel.loadContents, whiskermenu.ts:WhiskerMenuPlugin.loadContents, page.ts:ApplicationsPageView.loadContents
- [x] `ApplicationsPage::load_menu` -> applications-page.ts:ApplicationsModel.loadMenu

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/favorites-page.cpp

- [x] `FavoritesPage::FavoritesPage` -> page.ts:FavoritesPage.constructor
- [x] `FavoritesPage::~FavoritesPage` -> page.ts:FavoritesPage.destroy
- [x] `FavoritesPage::contains` -> page.ts:FavoritesPage.contains
- [x] `FavoritesPage::add` -> page.ts:FavoritesPage.add
- [x] `FavoritesPage::remove` -> page.ts:FavoritesPage.remove
- [x] `FavoritesPage::set_menu_items` -> page.ts:FavoritesPage.setMenuItems
- [x] `FavoritesPage::unset_menu_items` -> page.ts:FavoritesPage.unsetMenuItems
- [x] `FavoritesPage::extend_context_menu` -> page.ts:FavoritesPage.extendContextMenu
- [x] `FavoritesPage::remember_launcher` -> page.ts:FavoritesPage.rememberLauncher
- [x] `FavoritesPage::on_row_changed` -> page.ts:FavoritesPage.onRowChanged
- [x] `FavoritesPage::on_row_inserted` -> page.ts:FavoritesPage.onRowInserted
- [x] `FavoritesPage::on_row_deleted` -> page.ts:FavoritesPage.onRowDeleted
- [x] `FavoritesPage::sort` -> page.ts:FavoritesPage.sort (find_all order is Element::less_than)
- [x] `FavoritesPage::sort_ascending` -> page.ts:FavoritesPage.sortAscending
- [x] `FavoritesPage::sort_descending` -> page.ts:FavoritesPage.sortDescending
- [x] `FavoritesPage::view_created` -> page.ts:FavoritesPage.viewCreated

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/recent-page.cpp

- [x] `RecentPage::RecentPage` -> page.ts:RecentPage.constructor
- [x] `RecentPage::~RecentPage` -> page.ts:RecentPage.destroy
- [x] `RecentPage::add` -> page.ts:RecentPage.add
- [x] `RecentPage::enforce_item_count` -> page.ts:RecentPage.enforceItemCount
- [x] `RecentPage::set_menu_items` -> page.ts:RecentPage.setMenuItems
- [x] `RecentPage::unset_menu_items` -> page.ts:RecentPage.unsetMenuItems
- [x] `RecentPage::extend_context_menu` -> page.ts:RecentPage.extendContextMenu

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/search-page.cpp

- [x] `SearchPage::SearchPage` -> page.ts:SearchPageView.constructor, window.view.ts:WhiskerWindow.constructor (activate; stop-search is the window's Escape)
- [x] `SearchPage::~SearchPage` -> page.ts:SearchPageView.destroy
- [x] `SearchPage::set_filter` -> search-page.ts:SearchModel.setFilter, whiskermenu.ts:WhiskerMenuPlugin.searchFilter, page.ts:SearchPageView.setFilter/results
- [x] `SearchPage::set_menu_items` -> search-page.ts:SearchModel.setMenuItems, page.ts:SearchPageView.setMenuItems
- [x] `SearchPage::unset_menu_items` -> search-page.ts:SearchModel.unsetMenuItems, page.ts:SearchPageView.unsetMenuItems
- [x] `SearchPage::move_launcher` -> search-page.ts:SearchModel.moveLauncher
- [x] `SearchPage::update_search_order` -> search-page.ts:SearchModel.updateSearchOrder
- [x] `SearchPage::view_created` -> page.ts:SearchPageView.viewCreated
- [x] `SearchPage::Match` (search-page.h) -> search-page.ts:Match

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/search-action.cpp

- [x] `SearchAction::SearchAction()` -> search-action.ts:SearchAction.constructor (defaults)
- [x] `SearchAction::SearchAction(name, pattern, command, is_regex)` -> search-action.ts:SearchAction.constructor
- [x] `SearchAction::~SearchAction` -> search-action.ts:SearchAction (nothing to free)
- [x] `SearchAction::search` -> search-action.ts:SearchAction.search
- [x] `SearchAction::match_prefix` -> search-action.ts:SearchAction.matchPrefix
- [x] `SearchAction::match_regex` -> search-action.ts:SearchAction.matchRegex, expandReferences (GRegex as a JS RegExp)
- [x] `SearchAction::run` -> search-action.ts:SearchAction.run
- [x] `SearchAction::set_name` -> search-action.ts:SearchAction.setName
- [x] `SearchAction::set_pattern` -> search-action.ts:SearchAction.setPattern
- [x] `SearchAction::set_command` -> search-action.ts:SearchAction.setCommand
- [x] `SearchAction::set_is_regex` -> search-action.ts:SearchAction.setIsRegex
- [x] `SearchAction::operator==` -> search-action.ts:SearchAction.equals
- [x] `SearchAction::update_text` -> search-action.ts:SearchAction.updateText

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/run-action.cpp

- [x] `RunAction::RunAction` -> run-action.ts:RunAction.constructor
- [x] `RunAction::run` -> run-action.ts:RunAction.run
- [x] `RunAction::search` -> run-action.ts:RunAction.prepare (PATH lookup) and RunAction.search

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/category.cpp

- [x] `Category::Category` -> category.ts:Category.constructor (directory comments are not in the platform MenuTree, so the tooltip is empty)
- [x] `Category::~Category` -> page.ts:CategoryView.destroy
- [x] `Category::get_button` -> page.ts:CategoryView.getButton
- [x] `Category::get_model` -> category.ts:Category.getModel, page.ts:CategoryView.getModel
- [x] `Category::append_separator` -> category.ts:Category.appendSeparator
- [x] `Category::set_button` -> page.ts:CategoryView.setButton
- [x] `Category::sort` -> category.ts:Category.sort
- [x] `Category::insert_items(GtkTreeStore)` -> category.ts:Category.insertTreeItems
- [x] `Category::insert_items(GtkListStore)` -> category.ts:Category.insertListItems
- [x] `Category::unset_model` -> category.ts:Category.unsetModel
- [x] `Category::append_category` (category.h) -> category.ts:Category.appendCategory
- [x] `Category::append_item` (category.h) -> category.ts:Category.appendItem
- [x] `Category::append_items` (category.h) -> category.ts:Category.appendItems

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/category-button.cpp

- [x] `hover_timeout` -> launcher-view.view.ts:CategoryButton.constructor (150 ms timer while hovered)
- [x] `CategoryButton::CategoryButton` -> launcher-view.view.ts:CategoryButton.constructor (radio semantics in toggle/setActive)
- [x] `CategoryButton::~CategoryButton` -> launcher-view.view.ts:CategoryButton.destroy
- [x] `CategoryButton::join_group` (category-button.h) -> launcher-view.view.ts:CategoryButton.joinGroup
- [x] `CategoryButton::reload_icon_size` -> launcher-view.view.ts:CategoryButton.reloadIconSize

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/launcher.cpp

- [x] `normalize` -> query.ts:normalize
- [x] `Launcher::Launcher` -> launcher.ts:Launcher.constructor, query.ts:launcherSearchFields
- [x] `Launcher::~Launcher` -> launcher.ts:Launcher (nothing to free)
- [x] `Launcher::has_auto_start` -> launcher.ts:Launcher.hasAutoStart, whisker-util.ts:rcConfigOpen
- [x] `Launcher::hide` -> launcher.ts:Launcher.hide (confirm through the view)
- [x] `Launcher::run` -> launcher.ts:Launcher.run (xfce_expand_desktop_entry_field_codes via launcher-exec.ts)
- [x] `Launcher::run(action)` -> launcher.ts:Launcher.runAction
- [x] `Launcher::search` -> launcher.ts:Launcher.search, query.ts:searchLauncherFields
- [x] `Launcher::set_auto_start` -> launcher.ts:Launcher.setAutoStart
- [x] `DesktopAction` (launcher.h) -> launcher.ts:DesktopAction

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/element.cpp

- [x] `Element::set_icon` -> element.ts:elementIcon, Element.setIcon
- [x] `Element::spawn` -> element.ts:Element.spawn
- [x] `Element::less_than` (element.h) -> element.ts:Element.lessThan/compare (musl strxfrm: code point order of NFKC)
- [x] `Element::set_text` (element.h) -> element.ts:Element.setText
- [x] `Element::set_tooltip` (element.h) -> element.ts:Element.setTooltip

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/query.cpp

- [x] `is_start_word` -> query.ts:boundary
- [x] `Query::Query` -> query.ts:Query.constructor
- [x] `Query::match` -> query.ts:Query.match
- [x] `Query::match_as_characters` -> query.ts:Query.matchAsCharacters
- [x] `Query::clear` -> query.ts:Query.clear
- [x] `Query::set` -> query.ts:Query.set

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/page.cpp

- [x] `Page::Page` -> page.ts:Page.constructor
- [x] `Page::~Page` -> page.ts:Page.destroy
- [x] `Page::reset_selection` -> page.ts:Page.resetSelection
- [x] `Page::select_first` -> page.ts:Page.selectFirst
- [x] `Page::update_view` -> page.ts:Page.updateView
- [x] `Page::set_reorderable` -> page.ts:Page.setReorderable, launcher-view.view.ts (HTML drag: text/uri-list and a private row type)
- [x] `Page::create_view` -> page.ts:Page.createView
- [x] `Page::remember_launcher` -> page.ts:Page.rememberLauncher
- [x] `Page::launcher_activated` -> page.ts:Page.launcherActivated
- [x] `Page::launcher_action_activated` -> page.ts:Page.launcherActionActivated
- [x] `Page::view_button_press_event` -> page.ts:Page.viewButtonPressEvent
- [x] `Page::view_button_release_event` -> page.ts:Page.viewButtonReleaseEvent
- [x] `Page::view_drag_data_get` -> page.ts:Page.viewDragDataGet
- [x] `Page::view_drag_end` -> page.ts:Page.viewDragEnd
- [x] `Page::view_popup_menu_event` -> page.ts:Page.viewPopupMenuEvent (Menu key and Shift+F10)
- [x] `Page::create_context_menu` -> page.ts:Page.createContextMenu, whiskermenu.view.ts:WhiskerMenuController.popupMenu
- [x] `Page::extend_context_menu` -> page.ts:Page.extendContextMenu
- [x] `Page::add_selected_to_desktop` -> whiskermenu.ts:WhiskerMenuPlugin.addToDesktop (copy with mode 0755). xfce_g_file_set_trusted returns FALSE without touching the file when xfce_g_file_metadata_is_supported is false (libxfce4util-4.21.0 xfce-gio-extensions.c:167), which it is in the wasm image: no gvfs GIO module is installed, so the wasm plugin's call is a no-op too, and page.cpp:580 ignores the result
- [x] `Page::add_selected_to_panel` -> whiskermenu.ts:WhiskerMenuPlugin.addToPanel (AddNewItem on org.xfce.Panel)
- [x] `Page::edit_selected` -> page.ts:Page.editSelected, whiskermenu.ts event 'edit' (xfce-desktop-item-edit)

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/launcher-view.h

- [x] `LauncherView::enable_hover_selection` -> launcher-view.view.ts:LauncherViewBase.init
- [x] `LauncherView::select_path_at_pos` -> launcher-view.view.ts:LauncherViewBase.selectPathAtPos
- [x] `LauncherView::get_model` -> launcher-view.view.ts:LauncherViewBase.getModel

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/launcher-icon-view.cpp

- [x] `LauncherIconView::LauncherIconView` -> launcher-view.view.ts:LauncherIconView.constructor
- [x] `LauncherIconView::~LauncherIconView` -> launcher-view.view.ts:LauncherViewBase.destroy
- [x] `LauncherIconView::get_cursor` -> launcher-view.view.ts:LauncherIconView.getCursor (GtkIconView.getCursor)
- [x] `LauncherIconView::get_path_at_pos` -> launcher-view.view.ts:LauncherIconView.getPathAtPos (GtkIconView.getPathAtPos)
- [x] `LauncherIconView::get_selected_path` -> launcher-view.view.ts:LauncherViewBase.getSelectedPath
- [x] `LauncherIconView::is_path_selected` -> launcher-view.view.ts:LauncherViewBase.isPathSelected
- [x] `LauncherIconView::activate_path` -> launcher-view.view.ts:LauncherIconView.activatePath
- [x] `LauncherIconView::scroll_to_path` -> launcher-view.view.ts:LauncherIconView.scrollToPath
- [x] `LauncherIconView::select_path` -> launcher-view.view.ts:LauncherViewBase.selectPath
- [x] `LauncherIconView::set_cursor` -> launcher-view.view.ts:LauncherIconView.setCursor
- [x] `LauncherIconView::set_fixed_height_mode` -> launcher-view.view.ts:LauncherIconView.setFixedHeightMode
- [x] `LauncherIconView::set_selection_mode` -> launcher-view.view.ts:LauncherViewBase.setSelectionMode
- [x] `LauncherIconView::hide_tooltips` -> launcher-view.view.ts:LauncherViewBase.hideTooltips
- [x] `LauncherIconView::show_tooltips` -> launcher-view.view.ts:LauncherViewBase.showTooltips
- [x] `LauncherIconView::clear_selection` -> launcher-view.view.ts:LauncherViewBase.clearSelection
- [x] `LauncherIconView::collapse_all` -> launcher-view.view.ts:LauncherIconView.collapseAll
- [x] `LauncherIconView::set_model` -> launcher-view.view.ts:LauncherViewBase.setModel
- [x] `LauncherIconView::unset_model` -> launcher-view.view.ts:LauncherViewBase.unsetModel
- [x] `LauncherIconView::set_drag_source` -> launcher-view.view.ts:LauncherViewBase.setDragSource
- [x] `LauncherIconView::set_drag_dest` -> launcher-view.view.ts:LauncherViewBase.setDragDest
- [x] `LauncherIconView::unset_drag_source` -> launcher-view.view.ts:LauncherViewBase.unsetDragSource
- [x] `LauncherIconView::unset_drag_dest` -> launcher-view.view.ts:LauncherViewBase.unsetDragDest
- [x] `LauncherIconView::reload_icon_size` -> launcher-view.view.ts:LauncherIconView.reloadIconSizeFor

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/launcher-tree-view.cpp

- [x] `is_separator` -> launcher-view.view.ts:LauncherTreeView.constructor (setRowSeparatorFunc)
- [x] `LauncherTreeView::LauncherTreeView` -> launcher-view.view.ts:LauncherTreeView.constructor (row-activated on a category row: rowExpanded, collapseRow or expandRow)
- [x] `LauncherTreeView::~LauncherTreeView` -> launcher-view.view.ts:LauncherViewBase.destroy
- [x] `LauncherTreeView::get_cursor` -> launcher-view.view.ts:LauncherTreeView.getCursor (GtkTreeView.getCursor)
- [x] `LauncherTreeView::get_path_at_pos` -> launcher-view.view.ts:LauncherTreeView.getPathAtPos
- [x] `LauncherTreeView::get_selected_path` -> launcher-view.view.ts:LauncherViewBase.getSelectedPath
- [x] `LauncherTreeView::is_path_selected` -> launcher-view.view.ts:LauncherViewBase.isPathSelected
- [x] `LauncherTreeView::activate_path` -> launcher-view.view.ts:LauncherTreeView.activatePath
- [x] `LauncherTreeView::scroll_to_path` -> launcher-view.view.ts:LauncherTreeView.scrollToPath
- [x] `LauncherTreeView::select_path` -> launcher-view.view.ts:LauncherViewBase.selectPath
- [x] `LauncherTreeView::set_cursor` -> launcher-view.view.ts:LauncherTreeView.setCursor (vgtk setCursor also selects; every caller selects or clears right after)
- [x] `LauncherTreeView::set_fixed_height_mode` -> launcher-view.view.ts:LauncherTreeView.setFixedHeightMode
- [x] `LauncherTreeView::set_selection_mode` -> launcher-view.view.ts:LauncherViewBase.setSelectionMode
- [x] `LauncherTreeView::hide_tooltips` -> launcher-view.view.ts:LauncherTreeView.hideTooltips (setTooltipColumn -1)
- [x] `LauncherTreeView::show_tooltips` -> launcher-view.view.ts:LauncherTreeView.showTooltips (setTooltipColumn COLUMN_TOOLTIP)
- [x] `LauncherTreeView::clear_selection` -> launcher-view.view.ts:LauncherViewBase.clearSelection
- [x] `LauncherTreeView::collapse_all` -> launcher-view.view.ts:LauncherTreeView.collapseAll
- [x] `LauncherTreeView::set_model` -> launcher-view.view.ts:LauncherViewBase.setModel
- [x] `LauncherTreeView::unset_model` -> launcher-view.view.ts:LauncherViewBase.unsetModel
- [x] `LauncherTreeView::set_drag_source` -> launcher-view.view.ts:LauncherViewBase.setDragSource
- [x] `LauncherTreeView::set_drag_dest` -> launcher-view.view.ts:LauncherViewBase.setDragDest
- [x] `LauncherTreeView::unset_drag_source` -> launcher-view.view.ts:LauncherViewBase.unsetDragSource
- [x] `LauncherTreeView::unset_drag_dest` -> launcher-view.view.ts:LauncherViewBase.unsetDragDest
- [x] `LauncherTreeView::reload_icon_size` -> launcher-view.view.ts:LauncherTreeView.reloadIconSize
- [x] `LauncherTreeView::create_column` -> launcher-view.view.ts:LauncherTreeView.createColumn/pack

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/icon-renderer.cpp

- [x] `whiskermenu_icon_renderer_get_preferred_width` -> launcher-view.view.ts:LauncherIconView.reloadIconSizeFor (item-width size + 76 - size / 4)
- [x] `whiskermenu_icon_renderer_get_preferred_height` -> launcher-view.view.ts:LauncherTreeView.pack (pixbuf renderer size)
- [x] `whiskermenu_icon_renderer_render` -> whiskermenu.ts:WhiskerMenuPlugin.iconUrl (lookup by GIcon, application-x-executable / applications-other fallback), cells draw the URL
- [x] `whiskermenu_icon_renderer_get_property` -> whiskermenu-types.ts:WhiskerRow (GObject property boilerplate as row data)
- [x] `whiskermenu_icon_renderer_set_property` -> whiskermenu-types.ts:WhiskerRow
- [x] `whiskermenu_icon_renderer_finalize` -> launcher-view.view.ts (nothing to free)
- [x] `whiskermenu_icon_renderer_class_init` -> launcher-view.view.ts:TreeCellRenderer {kind:'pixbuf'} (class boilerplate)
- [x] `whiskermenu_icon_renderer_init` -> launcher-view.view.ts (empty)
- [x] `whiskermenu_icon_renderer_new` -> launcher-view.view.ts:LauncherTreeView.pack, LauncherIconView.reloadIconSizeFor

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/icon-size.cpp

- [x] `IconSize::IconSize` -> settings-values.ts:IconSizeSetting.constructor
- [x] `IconSize::get_size` -> icon-size.ts:iconSizeGetSize, settings-values.ts:IconSizeSetting.getSize
- [x] `IconSize::get_strings` -> icon-size.ts:iconSizeGetStrings
- [x] `IconSize::load(rc)` -> settings-values.ts:IconSizeSetting.loadRc
- [x] `IconSize::load(property)` -> settings-values.ts:IconSizeSetting.load
- [x] `IconSize::set` -> settings-values.ts:IconSizeSetting.set

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/profile.cpp

- [x] `Profile::Profile` -> window.view.ts:Profile.constructor, whiskermenu.ts:WhiskerMenuPlugin.initFallback
- [x] `Profile::~Profile` -> whiskermenu.ts:WhiskerMenuPlugin.dispose (watch and URL release)
- [x] `Profile::reset_tooltip` -> window.view.ts:Profile.resetTooltip
- [x] `Profile::update_picture` -> whiskermenu.ts:WhiskerMenuPlugin.updatePicture, window.view.ts:Profile.updatePicture (round clip as border-radius)
- [x] `Profile::init_fallback` -> whiskermenu.ts:WhiskerMenuPlugin.initFallback (g_get_real_name from /etc/passwd GECOS)
- [x] `Profile::set_username` -> whiskermenu.ts:WhiskerMenuPlugin.initFallback
- [-] `Profile::on_user_changed` EXCLUDED: HAVE_ACCOUNTS_SERVICE is not defined in the wasm build (profile.h:23)
- [-] `Profile::on_user_info_loaded` EXCLUDED: HAVE_ACCOUNTS_SERVICE is not defined in the wasm build (profile.h:23)

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/resizer.cpp

- [x] `Resizer::Resizer` -> window.view.ts:Resizer.constructor, window-model.ts:resizerDeltas (CSS cursors)
- [x] `Resizer::~Resizer` -> window.view.ts:Resizer (nothing to free)
- [x] `Resizer::cancel` (resizer.h) -> window.view.ts:Resizer.cancel

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/image-menu-item.h

- [x] `whiskermenu_image_menu_item_new` -> whiskermenu.view.ts:WhiskerMenuController.popupMenu (GtkImageMenuItem)
- [x] `whiskermenu_image_menu_item_new_with_mnemonic` -> panel.view.ts plugin menu item of menuEditorItem (GtkMenuItem with use-underline)

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/slot.h

- [-] `connect` EXCLUDED: C++ lambda to GSignal glue; vgtk connect and DOM listeners take its place

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/register-plugin.c

- [x] `XFCE_PANEL_PLUGIN_REGISTER (whiskermenu_construct)` -> panel-module.ts:implementedPluginNames (whiskermenu), panel.worker.ts and panel.view.ts whiskermenu branches

## plugins/xfce4-whiskermenu-plugin-2.10.1/panel-plugin/xfce4-popup-whiskermenu.cpp

- [x] `listInstances` -> popup-whiskermenu.ts:listInstances
- [x] `main` -> popup-whiskermenu.ts:popupWhiskermenuMain (the session still runs the wasm program; this translation is not wired as a CLI replacement)
