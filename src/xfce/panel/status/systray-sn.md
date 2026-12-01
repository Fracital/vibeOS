# systray-sn status lines

Area: Status Tray plugin, StatusNotifier side. HAVE_DBUSMENU is
`sn-util.ts:HAVE_DBUSMENU`, false as in the wasm build
(`-Ddbusmenu=disabled`, `.parity/xfce-panel-wasm/build/meson-logs/meson-log.txt`).
Lines marked "HAVE_DBUSMENU path" run only when `SnPluginOptions.haveDbusmenu`
is true; sn-watcher.test.mjs covers both values. WINDOWING_IS_X11 is
`sn-util.ts:WINDOWING_IS_X11`, false on Broadway.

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
