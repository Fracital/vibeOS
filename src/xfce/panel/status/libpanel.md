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
