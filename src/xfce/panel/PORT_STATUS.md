# Upstream function inventory

Source: patched xfce4-panel e801d6e2, local private extraction. Functions are listed in upstream file order.
A checked entry means its algorithm is translated, not that RGBA parity has passed. Unchecked includes incomplete translation and platform-specific functions awaiting explicit review.

No real-session pixel pair has passed. All ten default plugin types have worker and view implementations. The optional native switch is not registered or enabled.
Inventory: 1317 functions, 13 algorithm translations marked done. This is a conservative audit; remaining entries require source-by-source verification.

## Integration parity gaps

- Workspace naming: libxfce4windowing 4.20.7 Broadway creates one dummy workspace (xfw-screen-broadway.c:257, xfw-workspace-manager-dummy.c:86), whose name is Workspace 0 (xfw-workspace-dummy.c:150). The pager uses that name rather than its one-based empty-name fallback (pager-buttons.c:635). Project the default single workspace name at the panel seam, preserving real WM IDs, custom names and multiple-workspace behavior. Browser verification pending.

## panel/main.c

- [ ] `panel_callback_handler`
- [ ] `panel_signal_handler`
- [ ] `panel_sm_client_replaced`
- [ ] `panel_sm_client_quit`
- [ ] `panel_debug_notify_proxy`
- [ ] `panel_dbus_name_lost`
- [ ] `panel_dbus_name_acquired`
- [ ] `main`

## panel/panel-application.c

- [ ] `panel_application_class_init`
- [ ] `panel_application_init`
- [ ] `panel_application_finalize`
- [ ] `panel_application_xfconf_window_bindings`
- [ ] `panel_application_remove_plugin_dialog`
- [ ] `panel_application_plugin_delete_config`
- [ ] `panel_application_load_real`
- [ ] `panel_application_wait_for_window_manager`
- [ ] `panel_application_wait_for_window_manager_destroyed`
- [ ] `panel_application_plugin_move_drag_data_get`
- [ ] `panel_application_plugin_move_drag_end`
- [ ] `panel_application_plugin_move`
- [ ] `panel_application_plugin_remove`
- [ ] `panel_application_plugin_provider_signal`
- [ ] `panel_application_plugin_insert`
- [ ] `panel_application_dialog_destroyed`
- [ ] `panel_application_drag_data_received`
- [ ] `panel_application_drag_motion`
- [ ] `panel_application_drag_drop`
- [ ] `panel_application_drag_leave`
- [ ] `panel_application_window_id_exists`
- [ ] `panel_application_get`
- [ ] `panel_application_load`
- [ ] `panel_application_save`
- [ ] `panel_application_save_window`
- [ ] `panel_application_take_dialog`
- [ ] `panel_application_destroy_dialogs`
- [ ] `panel_application_add_new_item`
- [ ] `panel_application_new_window`
- [ ] `panel_application_remove_window`
- [ ] `panel_application_get_windows`
- [ ] `panel_application_get_window`
- [ ] `panel_application_window_select`
- [ ] `panel_application_windows_blocked`
- [ ] `panel_application_get_locked`
- [ ] `panel_application_logout`

## panel/panel-base-window.c

- [ ] `panel_base_window_class_init`
- [ ] `panel_base_window_scale_factor_changed`
- [ ] `panel_base_window_init`
- [ ] `panel_base_window_get_property`
- [ ] `panel_base_window_set_property`
- [ ] `panel_base_window_finalize`
- [ ] `panel_base_window_screen_changed`
- [ ] `panel_base_window_composited_changed`
- [ ] `panel_base_window_active_timeout`
- [ ] `panel_base_window_active_timeout_destroyed`
- [ ] `panel_base_window_set_background_color_css`
- [ ] `panel_base_window_set_background_image_css`
- [ ] `panel_base_window_set_background_css`
- [ ] `panel_base_window_reset_background_css`
- [ ] `panel_base_window_orientation_changed`
- [ ] `panel_base_window_set_plugin_data`
- [ ] `panel_base_window_set_plugin_enter_opacity`
- [ ] `panel_base_window_set_plugin_leave_opacity`
- [ ] `panel_base_window_set_plugin_opacity`
- [ ] `panel_base_window_set_plugin_background_color`
- [ ] `panel_base_window_set_plugin_background_image`
- [ ] `panel_base_window_set_borders`
- [ ] `panel_base_window_get_borders`
- [ ] `panel_base_window_opacity_enter`
- [ ] `panel_base_window_opacity_is_enter`
- [ ] `panel_base_window_is_composited`
- [ ] `panel_base_window_get_background_style`
- [ ] `panel_base_window_get_background_rgba`
- [ ] `panel_base_window_get_background_image`

## panel/panel-dbus-client.c

- [ ] `panel_dbus_client_get_proxy`
- [ ] `panel_dbus_client_display_preferences_dialog`
- [ ] `panel_dbus_client_display_items_dialog`
- [ ] `panel_dbus_client_save`
- [ ] `panel_dbus_client_add_new_item`
- [ ] `panel_dbus_client_gtype_from_string`
- [ ] `panel_dbus_client_plugin_event`
- [ ] `panel_dbus_client_terminate`

## panel/panel-dbus-service.c

- [ ] `panel_dbus_service_class_init`
- [ ] `panel_dbus_service_init`
- [ ] `panel_dbus_service_finalize`
- [ ] `panel_dbus_service_display_preferences_dialog`
- [ ] `panel_dbus_service_display_items_dialog`
- [ ] `panel_dbus_service_save`
- [ ] `panel_dbus_service_add_new_item`
- [ ] `panel_dbus_service_plugin_event`
- [ ] `panel_dbus_service_terminate`
- [ ] `panel_dbus_service_plugin_event_free`
- [ ] `panel_dbus_service_plugin_event_result`
- [ ] `panel_dbus_service_get`
- [ ] `panel_dbus_service_exit_panel`
- [ ] `panel_dbus_service_get_restart`

## panel/panel-dialogs.c

- [ ] `panel_dialogs_show_about_email_hook`
- [ ] `panel_dialogs_show_about`
- [ ] `panel_dialogs_choose_panel_combo_get_id`
- [ ] `panel_dialogs_choose_panel_combo_changed`
- [ ] `panel_dialogs_choose_panel`
- [ ] `panel_dialogs_kiosk_warning`

## panel/panel-item-dialog.c

- [ ] `panel_item_dialog_class_init`
- [ ] `panel_item_dialog_init`
- [ ] `panel_item_dialog_finalize`
- [ ] `panel_item_dialog_response`
- [ ] `panel_item_dialog_unique_changed`
- [ ] `panel_item_dialog_unique_changed_foreach`
- [ ] `panel_item_dialog_separator_func`
- [ ] `panel_item_dialog_selection_changed`
- [ ] `panel_item_dialog_get_selected_module`
- [ ] `panel_item_dialog_row_activated`
- [ ] `panel_item_dialog_drag_begin`
- [ ] `panel_item_dialog_drag_data_get`
- [ ] `panel_item_dialog_drag_data_received`
- [ ] `panel_item_dialog_populate_store`
- [ ] `panel_item_dialog_compare_func`
- [ ] `search_text_in_module_string`
- [ ] `panel_item_dialog_visible_func`
- [ ] `panel_item_dialog_text_renderer`
- [ ] `panel_item_dialog_show`
- [ ] `panel_item_dialog_show_from_id`
- [ ] `panel_item_dialog_visible`

## panel/panel-itembar.c

- [ ] `panel_itembar_class_init`
- [ ] `panel_itembar_init`
- [ ] `panel_itembar_set_property`
- [ ] `panel_itembar_get_property`
- [ ] `panel_itembar_finalize`
- [ ] `panel_itembar_get_preferred_length`
- [ ] `panel_itembar_get_preferred_width`
- [ ] `panel_itembar_get_preferred_height`
- [ ] `panel_itembar_size_allocate`
- [ ] `panel_itembar_draw`
- [ ] `panel_itembar_add`
- [ ] `panel_itembar_unref`
- [ ] `panel_itembar_remove`
- [ ] `panel_itembar_forall`
- [ ] `panel_itembar_child_type`
- [ ] `panel_itembar_set_child_property`
- [ ] `panel_itembar_get_child_property`
- [ ] `panel_itembar_get_child`
- [ ] `panel_itembar_new`
- [ ] `panel_itembar_insert`
- [ ] `panel_itembar_reorder_child`
- [ ] `panel_itembar_get_child_index`
- [ ] `panel_itembar_get_n_children`
- [ ] `panel_itembar_get_drop_index`
- [ ] `panel_itembar_set_drop_highlight_item`

## panel/panel-module-factory.c

- [ ] `panel_module_factory_class_init`
- [ ] `panel_module_factory_init`
- [ ] `panel_module_factory_finalize`
- [ ] `panel_module_factory_load_modules_dir`
- [ ] `panel_module_factory_load_modules`
- [ ] `panel_module_factory_modules_cleanup`
- [ ] `panel_module_factory_remove_plugin`
- [ ] `panel_module_factory_unique_id_exists`
- [ ] `panel_module_factory_get`
- [ ] `panel_module_factory_force_run_mode`
- [ ] `panel_module_factory_has_launcher`
- [ ] `panel_module_factory_emit_unique_changed`
- [ ] `panel_module_factory_get_modules`
- [ ] `panel_module_factory_has_module`
- [ ] `panel_module_factory_get_plugins`
- [ ] `panel_module_factory_new_plugin`

## panel/panel-module-static.c

- [ ] `panel_module_static_lookup`

## panel/panel-module.c

- [ ] `panel_module_class_init`
- [ ] `panel_module_init`
- [ ] `panel_module_dispose`
- [ ] `panel_module_load`
- [ ] `panel_module_unload`
- [ ] `panel_module_plugin_destroyed`
- [ ] `panel_module_new_from_desktop_file`
- [ ] `panel_module_new_plugin`
- [ ] `panel_module_get_name`
- [ ] `panel_module_get_filename`
- [ ] `panel_module_get_display_name`
- [ ] `panel_module_get_comment`
- [ ] `panel_module_get_icon_name`
- [ ] `panel_module_get_api`
- [ ] `panel_module_get_from_plugin_provider`
- [ ] `panel_module_is_valid`
- [ ] `panel_module_is_unique`
- [ ] `panel_module_is_usable`

## panel/panel-plugin-external-wrapper-broadway.c

- [ ] `panel_plugin_external_wrapper_broadway_class_init`
- [ ] `panel_plugin_external_wrapper_broadway_init`
- [ ] `panel_plugin_external_wrapper_broadway_constructed`
- [ ] `panel_plugin_external_wrapper_broadway_finalize`
- [ ] `panel_plugin_external_wrapper_broadway_window_configured`
- [ ] `panel_plugin_external_wrapper_broadway_size_allocate`
- [ ] `panel_plugin_external_wrapper_broadway_spawn`
- [ ] `panel_plugin_external_wrapper_broadway_get_argv`
- [ ] `panel_plugin_external_wrapper_broadway_set_background_color`
- [ ] `panel_plugin_external_wrapper_broadway_set_background_image`
- [ ] `panel_plugin_external_wrapper_broadway_set_geometry`
- [ ] `panel_plugin_external_wrapper_broadway_proxy_set_requisition`
- [ ] `panel_plugin_external_wrapper_broadway_proxy_embedded`
- [ ] `panel_plugin_external_wrapper_broadway_proxy_pointer_enter`
- [ ] `panel_plugin_external_wrapper_broadway_proxy_pointer_leave`
- [ ] `panel_plugin_external_wrapper_broadway_pointer_is_outside`

## panel/panel-plugin-external-wrapper-wayland.c

- [ ] `panel_plugin_external_wrapper_wayland_class_init`
- [ ] `panel_plugin_external_wrapper_wayland_init`
- [ ] `panel_plugin_external_wrapper_wayland_constructed`
- [ ] `panel_plugin_external_wrapper_wayland_finalize`
- [ ] `panel_plugin_external_wrapper_wayland_size_allocate`
- [ ] `panel_plugin_external_wrapper_wayland_spawn`
- [ ] `panel_plugin_external_wrapper_wayland_get_argv`
- [ ] `panel_plugin_external_wrapper_wayland_set_background_color`
- [ ] `panel_plugin_external_wrapper_wayland_set_background_image`
- [ ] `panel_plugin_external_wrapper_wayland_set_geometry`
- [ ] `panel_plugin_external_wrapper_wayland_proxy_set_requisition`
- [ ] `panel_plugin_external_wrapper_wayland_proxy_embedded`
- [ ] `panel_plugin_external_wrapper_wayland_proxy_pointer_enter`
- [ ] `panel_plugin_external_wrapper_wayland_proxy_pointer_leave`
- [ ] `panel_plugin_external_wrapper_wayland_pointer_is_outside`

## panel/panel-plugin-external-wrapper-x11.c

- [ ] `panel_plugin_external_wrapper_x11_class_init`
- [ ] `panel_plugin_external_wrapper_x11_init`
- [ ] `panel_plugin_external_wrapper_x11_size_allocate`
- [ ] `panel_plugin_external_wrapper_x11_get_argv`
- [ ] `panel_plugin_external_wrapper_x11_spawn_child_setup`
- [ ] `panel_plugin_external_wrapper_x11_spawn`
- [ ] `panel_plugin_external_wrapper_x11_set_background_color`
- [ ] `panel_plugin_external_wrapper_x11_set_background_image`
- [ ] `panel_plugin_external_wrapper_x11_set_geometry`
- [ ] `panel_plugin_external_wrapper_x11_pointer_is_outside`
- [ ] `panel_plugin_external_wrapper_x11_socket_plug_added`
- [ ] `panel_plugin_external_wrapper_x11_socket_plug_removed`

## panel/panel-plugin-external-wrapper.c

- [ ] `panel_plugin_external_wrapper_class_init`
- [ ] `panel_plugin_external_wrapper_init`
- [ ] `panel_plugin_external_wrapper_get_property`
- [ ] `panel_plugin_external_wrapper_constructed`
- [ ] `panel_plugin_external_wrapper_finalize`
- [ ] `panel_plugin_external_wrapper_get_argv`
- [ ] `panel_plugin_external_wrapper_gvalue_prop_to_gvariant`
- [ ] `panel_plugin_external_wrapper_set_properties`
- [ ] `panel_plugin_external_wrapper_remote_event`
- [ ] `panel_plugin_external_wrapper_get_show_configure`
- [ ] `panel_plugin_external_wrapper_get_show_about`
- [ ] `panel_plugin_external_wrapper_dbus_provider_signal`
- [ ] `panel_plugin_external_wrapper_dbus_remote_event_result`
- [ ] `panel_plugin_external_wrapper_new`

## panel/panel-plugin-external.c

- [ ] `panel_plugin_external_class_init`
- [ ] `panel_plugin_external_init`
- [ ] `panel_plugin_external_provider_init`
- [ ] `plugin_property_free`
- [ ] `panel_plugin_external_finalize`
- [ ] `panel_plugin_external_get_property`
- [ ] `panel_plugin_external_set_property`
- [ ] `panel_plugin_external_realize`
- [ ] `panel_plugin_external_unrealize`
- [ ] `panel_plugin_external_child_ask_restart_dialog`
- [ ] `panel_plugin_external_remove`
- [ ] `panel_plugin_external_child_ask_restart`
- [ ] `panel_plugin_external_child_spawn`
- [ ] `panel_plugin_external_child_respawn`
- [ ] `panel_plugin_external_child_respawn_destroyed`
- [ ] `panel_plugin_external_child_respawn_schedule`
- [ ] `panel_plugin_external_child_watch`
- [ ] `panel_plugin_external_child_watch_destroyed`
- [ ] `panel_plugin_external_queue_send_to_child`
- [ ] `panel_plugin_external_get_name`
- [ ] `panel_plugin_external_get_unique_id`
- [ ] `panel_plugin_external_hidden_event`
- [ ] `panel_plugin_external_set_size`
- [ ] `panel_plugin_external_set_icon_size`
- [ ] `panel_plugin_external_set_dark_mode`
- [ ] `panel_plugin_external_set_mode`
- [ ] `panel_plugin_external_set_nrows`
- [ ] `panel_plugin_external_set_screen_position`
- [ ] `panel_plugin_external_save`
- [ ] `panel_plugin_external_get_show_configure`
- [ ] `panel_plugin_external_show_configure`
- [ ] `panel_plugin_external_get_show_about`
- [ ] `panel_plugin_external_show_about`
- [ ] `panel_plugin_external_removed`
- [ ] `panel_plugin_external_remote_event`
- [ ] `panel_plugin_external_set_locked`
- [ ] `panel_plugin_external_ask_remove`
- [ ] `panel_plugin_external_set_sensitive`
- [ ] `panel_plugin_external_queue_add`
- [ ] `panel_plugin_external_queue_add_action`
- [ ] `panel_plugin_external_restart`
- [ ] `panel_plugin_external_set_opacity`
- [ ] `panel_plugin_external_set_background_color`
- [ ] `panel_plugin_external_set_background_image`
- [ ] `panel_plugin_external_set_geometry`
- [ ] `panel_plugin_external_pointer_is_outside`
- [ ] `panel_plugin_external_get_embedded`
- [ ] `panel_plugin_external_set_embedded`
- [ ] `panel_plugin_external_get_pid`

## panel/panel-preferences-dialog.c

- [ ] `panel_preferences_dialog_class_init`
- [ ] `panel_preferences_dialog_init`
- [ ] `panel_preferences_dialog_finalize`
- [ ] `panel_preferences_dialog_response`
- [ ] `panel_preferences_dialog_bindings_unbind`
- [ ] `panel_preferences_dialog_bindings_add`
- [ ] `panel_preferences_dialog_bindings_update`
- [ ] `panel_preferences_dialog_output_changed`
- [ ] `panel_preferences_dialog_autohide_changed`
- [ ] `panel_preferences_dialog_bg_style_changed`
- [ ] `panel_preferences_dialog_bg_image_file_set`
- [ ] `panel_preferences_dialog_bg_image_notified`
- [ ] `panel_preferences_dialog_length_max_notified`
- [ ] `panel_preferences_dialog_length_transform_to`
- [ ] `panel_preferences_dialog_length_transform_from`
- [ ] `panel_preferences_dialog_panel_sensitive`
- [ ] `panel_preferences_dialog_panel_combobox_changed`
- [ ] `panel_preferences_dialog_monitors_changed`
- [ ] `panel_preferences_dialog_panel_combobox_rebuild`
- [ ] `panel_preferences_dialog_panel_add`
- [ ] `panel_preferences_dialog_panel_remove`
- [ ] `panel_preferences_dialog_icon_size_state_set`
- [ ] `panel_preferences_dialog_icon_size_changed`
- [ ] `panel_preferences_dialog_compositing_clicked`
- [ ] `panel_preferences_dialog_panel_switch`
- [ ] `panel_preferences_dialog_item_get_selected`
- [ ] `get_launcher_data`
- [ ] `panel_preferences_dialog_item_store_rebuild`
- [ ] `panel_preferences_dialog_before_item_move`
- [ ] `panel_preferences_dialog_items_remove`
- [ ] `panel_preferences_dialog_before_item_remove`
- [ ] `panel_preferences_dialog_item_add`
- [ ] `panel_preferences_dialog_item_properties`
- [ ] `panel_preferences_dialog_item_about`
- [ ] `panel_preferences_dialog_item_selection_changed`
- [ ] `panel_preferences_dialog_plug_deleted`
- [ ] `panel_preferences_dialog_show_internal`
- [ ] `panel_preferences_dialog_show`
- [ ] `panel_preferences_dialog_show_from_id`
- [ ] `panel_preferences_dialog_visible`

## panel/panel-tic-tac-toe.c

- [ ] `panel_tic_tac_toe_class_init`
- [ ] `panel_tic_tac_toe_init`
- [ ] `panel_tic_tac_toe_response`
- [ ] `panel_tic_tac_toe_has_winner`
- [ ] `panel_tic_tac_toe_best_opening`
- [ ] `panel_tic_tac_toe_get_random_move`
- [ ] `panel_tic_tac_toe_get_legal_moves`
- [ ] `panel_tic_tac_toe_get_winner_move`
- [ ] `panel_tic_tac_toe_get_move_rate`
- [ ] `panel_tic_tac_toe_get_move`
- [ ] `panel_tic_tac_toe_get_state`
- [ ] `panel_tic_tac_toe_move`
- [ ] `panel_tic_tac_toe_highlight_winner`
- [ ] `panel_tic_tac_toe_button_clicked`
- [ ] `panel_tic_tac_toe_new_game`
- [ ] `panel_tic_tac_toe_show`

## panel/panel-window.c

- [ ] `panel_window_class_init`
- [ ] `panel_window_decrease_size`
- [ ] `panel_window_force_redraw`
- [ ] `panel_window_is_active_changed`
- [ ] `panel_window_keep_below`
- [ ] `panel_window_init`
- [ ] `panel_window_get_property`
- [ ] `panel_window_set_property`
- [ ] `panel_window_constructed`
- [ ] `panel_window_finalize`
- [ ] `panel_window_draw`
- [ ] `panel_window_delete_event`
- [ ] `panel_window_enter_notify_event`
- [ ] `panel_window_leave_notify_event`
- [ ] `panel_window_drag_motion`
- [ ] `panel_window_drag_leave`
- [ ] `panel_window_motion_notify_event`
- [ ] `panel_window_button_press_event`
- [ ] `panel_window_button_release_event`
- [ ] `set_anchor`
- [ ] `set_anchor_default`
- [ ] `panel_window_get_preferred_width`
- [ ] `panel_window_get_preferred_height`
- [ ] `panel_window_get_preferred_width_for_height`
- [ ] `panel_window_get_preferred_height_for_width`
- [ ] `panel_window_size_allocate`
- [ ] `panel_window_size_allocate_set_xy`
- [ ] `panel_window_move_plugin`
- [ ] `panel_window_move`
- [ ] `panel_window_get_position`
- [ ] `panel_window_screen_changed`
- [ ] `panel_window_style_updated`
- [ ] `panel_window_filter`
- [ ] `set_all_provider_info`
- [ ] `panel_window_realize`
- [ ] `panel_window_hide`
- [ ] `panel_window_unmap`
- [ ] `panel_window_screen_struts_edge`
- [ ] `panel_window_screen_struts_set`
- [ ] `panel_window_screen_update_borders`
- [ ] `panel_window_snap_edge_gravity`
- [ ] `panel_window_snap_position`
- [ ] `panel_window_layer_set_anchor`
- [ ] `panel_window_display_layout_debug`
- [ ] `panel_window_screen_layout_changed_idle`
- [ ] `panel_window_show`
- [ ] `panel_window_screen_layout_changed`
- [ ] `panel_window_active_window_monitors_idle`
- [ ] `panel_window_update_active_window`
- [ ] `panel_window_active_window_changed`
- [ ] `panel_window_pointer_is_outside`
- [ ] `panel_window_active_window_geometry_changed`
- [ ] `panel_window_xfw_window_on_panel_monitor`
- [ ] `panel_window_active_window_state_changed`
- [ ] `panel_window_active_window_monitors`
- [ ] `panel_window_xfw_window_closed`
- [ ] `panel_window_plugins_get_embedded`
- [ ] `panel_window_autohide_timeout`
- [ ] `panel_window_autohide_timeout_destroy`
- [ ] `panel_window_cubic_ease_out`
- [ ] `panel_window_autohide_ease_out`
- [ ] `panel_window_autohide_ease_out_timeout_destroy`
- [ ] `panel_window_autohide_queue`
- [ ] `panel_window_opacity_enter_timeout`
- [ ] `panel_window_opacity_enter_queue`
- [ ] `panel_window_autohide_drag_motion`
- [ ] `panel_window_autohide_drag_leave`
- [ ] `panel_window_autohide_event`
- [ ] `panel_window_set_autohide_behavior`
- [ ] `panel_window_update_xfw_screen`
- [ ] `panel_window_menu_toggle_locked`
- [ ] `panel_window_menu_help`
- [ ] `panel_window_menu_deactivate`
- [ ] `panel_window_menu_popup`
- [ ] `panel_window_plugins_update`
- [ ] `panel_window_plugin_emit_hidden_event`
- [ ] `panel_window_plugin_set_mode`
- [ ] `panel_window_plugin_set_size`
- [ ] `panel_window_plugin_set_icon_size`
- [ ] `panel_window_plugin_set_dark_mode`
- [ ] `panel_window_plugin_set_nrows`
- [ ] `panel_window_plugin_set_screen_position`
- [ ] `panel_window_new`
- [ ] `panel_window_get_id`
- [ ] `panel_window_has_position`
- [ ] `panel_window_set_provider_info`
- [ ] `panel_window_freeze_autohide`
- [ ] `panel_window_thaw_autohide`
- [ ] `panel_window_set_locked`
- [ ] `panel_window_get_locked`
- [ ] `panel_window_focus_x11`
- [ ] `panel_window_focus`
- [ ] `panel_window_migrate_old_properties`

## libxfce4panel/libxfce4panel-config.c

- [ ] `libxfce4panel_check_version`

## libxfce4panel/xfce-arrow-button.c

- [ ] `xfce_arrow_button_class_init`
- [ ] `xfce_arrow_button_init`
- [ ] `xfce_arrow_button_set_property`
- [ ] `xfce_arrow_button_get_property`
- [ ] `xfce_arrow_button_dispose`
- [ ] `xfce_arrow_button_draw`
- [ ] `xfce_arrow_button_get_preferred_width`
- [ ] `xfce_arrow_button_get_preferred_height`
- [ ] `xfce_arrow_button_size_allocate`
- [ ] `xfce_arrow_button_blinking_timeout`
- [ ] `xfce_arrow_button_blinking_timeout_destroyed`
- [ ] `xfce_arrow_button_new`
- [ ] `xfce_arrow_button_get_arrow_type`
- [ ] `xfce_arrow_button_set_arrow_type`
- [ ] `xfce_arrow_button_get_blinking`
- [ ] `xfce_arrow_button_set_blinking`

## libxfce4panel/xfce-panel-convenience.c

- [ ] `xfce_panel_create_button`
- [ ] `xfce_panel_create_toggle_button`
- [ ] `xfce_panel_get_channel_name`
- [ ] `xfce_panel_pixbuf_from_source_at_size_and_scale`
- [ ] `xfce_panel_pixbuf_from_source_at_size`
- [ ] `xfce_panel_pixbuf_from_source`
- [ ] `xfce_panel_set_image_from_source`
- [ ] `xfce_panel_gtk_show_about_dialog`

## libxfce4panel/xfce-panel-image.c

- [ ] `xfce_panel_image_class_init`
- [ ] `xfce_panel_image_init`
- [ ] `xfce_panel_image_get_property`
- [ ] `xfce_panel_image_set_property`
- [ ] `xfce_panel_image_finalize`
- [ ] `xfce_panel_image_padding_correction`
- [ ] `xfce_panel_image_get_preferred_width`
- [ ] `xfce_panel_image_get_preferred_height`
- [ ] `xfce_panel_image_size_allocate`
- [ ] `xfce_panel_image_draw`
- [ ] `xfce_panel_image_style_updated`
- [ ] `xfce_panel_image_load`
- [ ] `xfce_panel_image_load_destroy`
- [ ] `xfce_panel_image_scale_pixbuf`
- [ ] `xfce_panel_image_new`
- [ ] `xfce_panel_image_new_from_pixbuf`
- [ ] `xfce_panel_image_new_from_source`
- [ ] `xfce_panel_image_set_from_pixbuf`
- [ ] `xfce_panel_image_set_from_source`
- [ ] `xfce_panel_image_set_size`
- [ ] `xfce_panel_image_get_size`
- [ ] `xfce_panel_image_clear`

## libxfce4panel/xfce-panel-plugin-provider.c

- [ ] `xfce_panel_plugin_provider_default_init`
- [ ] `xfce_panel_plugin_provider_get_name`
- [ ] `xfce_panel_plugin_provider_get_unique_id`
- [ ] `xfce_panel_plugin_provider_emit_hidden_event`
- [ ] `xfce_panel_plugin_provider_set_size`
- [ ] `xfce_panel_plugin_provider_set_icon_size`
- [ ] `xfce_panel_plugin_provider_set_dark_mode`
- [ ] `xfce_panel_plugin_provider_set_mode`
- [ ] `xfce_panel_plugin_provider_set_nrows`
- [ ] `xfce_panel_plugin_provider_set_screen_position`
- [ ] `xfce_panel_plugin_provider_save`
- [ ] `xfce_panel_plugin_provider_emit_signal`
- [ ] `xfce_panel_plugin_provider_get_show_configure`
- [ ] `xfce_panel_plugin_provider_show_configure`
- [ ] `xfce_panel_plugin_provider_get_show_about`
- [ ] `xfce_panel_plugin_provider_show_about`
- [ ] `xfce_panel_plugin_provider_removed`
- [ ] `xfce_panel_plugin_provider_remote_event`
- [ ] `xfce_panel_plugin_provider_set_locked`
- [ ] `xfce_panel_plugin_provider_ask_remove`

## libxfce4panel/xfce-panel-plugin.c

- [ ] `xfce_panel_plugin_class_init`
- [ ] `xfce_panel_plugin_init`
- [ ] `xfce_panel_plugin_provider_init`
- [ ] `xfce_panel_plugin_constructor`
- [ ] `xfce_panel_plugin_get_property`
- [ ] `xfce_panel_plugin_set_property`
- [ ] `xfce_panel_plugin_dispose`
- [ ] `xfce_panel_plugin_finalize`
- [ ] `xfce_panel_plugin_realize`
- [ ] `xfce_panel_plugin_button_press_event`
- [ ] `xfce_panel_plugin_idle_move`
- [ ] `xfce_panel_plugin_menu_move`
- [ ] `xfce_panel_plugin_menu_remove`
- [ ] `xfce_panel_plugin_menu_add_items`
- [ ] `xfce_panel_plugin_menu_panel_preferences`
- [ ] `xfce_panel_plugin_menu_panel_logout`
- [ ] `xfce_panel_plugin_menu_panel_about`
- [ ] `xfce_panel_plugin_menu_panel_help`
- [ ] `xfce_panel_plugin_menu_get`
- [ ] `xfce_panel_plugin_relative_filename`
- [ ] `xfce_panel_plugin_unregister_menu`
- [ ] `xfce_panel_plugin_set_size`
- [ ] `xfce_panel_plugin_set_icon_size`
- [ ] `xfce_panel_plugin_set_dark_mode`
- [ ] `xfce_panel_plugin_hidden_event`
- [ ] `xfce_panel_plugin_set_mode`
- [ ] `xfce_panel_plugin_set_nrows`
- [ ] `xfce_panel_plugin_set_screen_position`
- [ ] `xfce_panel_plugin_save`
- [ ] `xfce_panel_plugin_get_show_configure`
- [ ] `xfce_panel_plugin_show_configure`
- [ ] `xfce_panel_plugin_get_show_about`
- [ ] `xfce_panel_plugin_show_about`
- [ ] `xfce_panel_plugin_removed`
- [ ] `xfce_panel_plugin_remote_event`
- [ ] `xfce_panel_plugin_set_locked`
- [ ] `xfce_panel_plugin_ask_remove`
- [ ] `xfce_panel_plugin_get_name`
- [ ] `xfce_panel_plugin_get_display_name`
- [ ] `xfce_panel_plugin_get_comment`
- [ ] `xfce_panel_plugin_get_unique_id`
- [ ] `xfce_panel_plugin_get_property_base`
- [ ] `xfce_panel_plugin_get_arguments`
- [ ] `xfce_panel_plugin_get_size`
- [ ] `xfce_panel_plugin_get_expand`
- [ ] `xfce_panel_plugin_set_expand`
- [ ] `xfce_panel_plugin_get_shrink`
- [ ] `xfce_panel_plugin_set_shrink`
- [ ] `xfce_panel_plugin_get_small`
- [ ] `xfce_panel_plugin_set_small`
- [ ] `xfce_panel_plugin_get_icon_size`
- [ ] `xfce_panel_plugin_get_orientation`
- [ ] `xfce_panel_plugin_get_mode`
- [ ] `xfce_panel_plugin_get_nrows`
- [ ] `xfce_panel_plugin_get_screen_position`
- [ ] `xfce_panel_plugin_take_window`
- [ ] `xfce_panel_plugin_add_action_widget`
- [ ] `xfce_panel_plugin_menu_insert_item`
- [ ] `xfce_panel_plugin_menu_show_configure`
- [ ] `xfce_panel_plugin_menu_show_about`
- [ ] `xfce_panel_plugin_menu_destroy`
- [ ] `xfce_panel_plugin_get_locked`
- [ ] `xfce_panel_plugin_remove`
- [ ] `xfce_panel_plugin_block_menu`
- [ ] `xfce_panel_plugin_unblock_menu`
- [ ] `xfce_panel_plugin_register_menu`
- [ ] `xfce_panel_plugin_arrow_type`
- [ ] `xfce_panel_plugin_position_widget`
- [ ] `xfce_panel_plugin_position_menu`
- [ ] `xfce_panel_plugin_popup_menu_reposition`
- [ ] `xfce_panel_plugin_popup_menu`
- [ ] `xfce_panel_plugin_popup_window_key_press_event`
- [ ] `xfce_panel_plugin_popup_window_button_press_event`
- [ ] `xfce_panel_plugin_popup_window_hide_idle`
- [ ] `xfce_panel_plugin_popup_window_has_toplevel_focus`
- [ ] `xfce_panel_plugin_popup_window_hide`
- [ ] `xfce_panel_plugin_popup_window_reposition`
- [ ] `xfce_panel_plugin_popup_window`
- [ ] `xfce_panel_plugin_focus_widget`
- [ ] `xfce_panel_plugin_block_autohide`
- [ ] `xfce_panel_plugin_lookup_rc_file`
- [ ] `xfce_panel_plugin_save_location`

## plugins/applicationsmenu/applicationsmenu.c

- [ ] `applications_menu_plugin_class_init`
- [ ] `applications_menu_plugin_init`
- [ ] `applications_menu_plugin_get_property`
- [ ] `applications_menu_plugin_set_property`
- [ ] `applications_menu_plugin_construct`
- [ ] `applications_menu_plugin_free_data`
- [ ] `applications_menu_plugin_size_changed`
- [ ] `applications_menu_plugin_mode_changed`
- [ ] `applications_menu_plugin_configure_plugin_file_set`
- [ ] `applications_menu_plugin_configure_plugin_icon_chooser`
- [ ] `applications_menu_plugin_configure_plugin_edit`
- [ ] `applications_menu_plugin_configure_plugin`
- [ ] `applications_menu_plugin_remote_event`
- [ ] `applications_menu_plugin_menu_popdown`
- [ ] `applications_menu_plugin_set_garcon_menu`
- [ ] `applications_menu_plugin_menu`
- [ ] `applications_menu_button_theme_changed`

## plugins/tasklist/tasklist-widget.c

- [ ] `xfce_tasklist_app_get_name`
- [ ] `xfce_tasklist_class_init`
- [ ] `xfce_tasklist_init`
- [ ] `xfce_tasklist_get_property`
- [ ] `xfce_tasklist_set_property`
- [ ] `xfce_tasklist_finalize`
- [ ] `xfce_tasklist_get_preferred_width`
- [ ] `xfce_tasklist_get_preferred_height`
- [ ] `xfce_tasklist_get_preferred_length`
- [ ] `xfce_tasklist_size_sort_window`
- [ ] `xfce_tasklist_size_layout`
- [ ] `xfce_tasklist_size_allocate`
- [ ] `xfce_tasklist_style_updated`
- [ ] `xfce_tasklist_realize`
- [ ] `xfce_tasklist_unrealize`
- [ ] `xfce_tasklist_scroll_event`
- [ ] `xfce_tasklist_free_child`
- [ ] `xfce_tasklist_remove`
- [ ] `xfce_tasklist_forall`
- [ ] `xfce_tasklist_child_type`
- [ ] `xfce_tasklist_arrow_button_menu_destroy`
- [ ] `xfce_tasklist_arrow_button_toggled`
- [ ] `workspace_group_created`
- [ ] `workspace_group_destroyed`
- [ ] `xfce_tasklist_connect_screen`
- [ ] `xfce_tasklist_disconnect_screen`
- [ ] `xfce_tasklist_configure_event`
- [ ] `xfce_tasklist_active_window_changed`
- [ ] `xfce_tasklist_active_workspace_changed`
- [ ] `xfce_tasklist_window_added`
- [ ] `xfce_tasklist_window_removed`
- [ ] `xfce_tasklist_viewports_changed`
- [ ] `xfce_tasklist_skipped_windows_state_changed`
- [ ] `xfce_tasklist_sort`
- [ ] `xfce_tasklist_update_icon_geometries`
- [ ] `xfce_tasklist_update_icon_geometries_destroyed`
- [ ] `xfce_tasklist_update_monitor_geometry_idle`
- [ ] `xfce_tasklist_update_monitor_geometry_idle_destroy`
- [ ] `xfce_tasklist_child_drag_motion_timeout`
- [ ] `xfce_tasklist_child_drag_motion_timeout_destroyed`
- [ ] `xfce_tasklist_child_drag_motion`
- [ ] `xfce_tasklist_child_drag_leave`
- [ ] `xfce_tasklist_child_drag_begin_event`
- [ ] `xfce_tasklist_child_drag_end_event`
- [ ] `xfce_tasklist_child_new`
- [ ] `xfce_tasklist_wireframe_hide`
- [ ] `xfce_tasklist_wireframe_destroy`
- [ ] `xfce_tasklist_wireframe_update`
- [ ] `xfce_tasklist_find_my_monitor`
- [ ] `xfce_tasklist_button_visible`
- [ ] `xfce_tasklist_button_compare`
- [ ] `force_box_layout_update`
- [ ] `xfce_tasklist_button_icon_changed`
- [ ] `xfce_tasklist_button_name_changed`
- [ ] `xfce_tasklist_button_state_changed`
- [ ] `xfce_tasklist_button_workspace_changed`
- [ ] `xfce_tasklist_button_monitors_changed`
- [ ] `xfce_tasklist_button_application_changed`
- [ ] `xfce_tasklist_button_geometry_changed`
- [ ] `xfce_tasklist_button_leave_notify_event`
- [ ] `xfce_tasklist_button_enter_notify_event`
- [ ] `xfce_tasklist_button_get_child_path`
- [ ] `xfce_tasklist_button_start_new_instance_clicked`
- [ ] `xfce_tasklist_button_add_launch_new_instance_item`
- [ ] `xfce_tasklist_button_menu_destroy`
- [ ] `xfce_tasklist_menu_deactivate`
- [ ] `xfce_tasklist_button_button_press_event`
- [ ] `xfce_tasklist_button_button_release_event`
- [ ] `xfce_tasklist_button_enter_notify_event_disconnected`
- [ ] `xfce_tasklist_button_proxy_menu_item_activate`
- [ ] `xfce_tasklist_button_proxy_menu_item`
- [ ] `xfce_tasklist_button_activate`
- [ ] `xfce_tasklist_button_drag_data_get`
- [ ] `xfce_tasklist_button_drag_begin`
- [ ] `xfce_tasklist_button_drag_data_received`
- [ ] `xfce_tasklist_button_new`
- [ ] `xfce_tasklist_group_button_menu_minimize_all`
- [ ] `xfce_tasklist_group_button_menu_unminimize_all`
- [ ] `xfce_tasklist_group_button_menu_maximize_all`
- [ ] `xfce_tasklist_group_button_menu_unmaximize_all`
- [ ] `xfce_tasklist_group_button_menu_close_all`
- [ ] `xfce_tasklist_group_button_menu_close`
- [ ] `xfce_tasklist_group_button_menu`
- [ ] `xfce_tasklist_group_button_menu_destroy`
- [ ] `xfce_tasklist_group_button_button_draw`
- [ ] `xfce_tasklist_group_button_button_press_event`
- [ ] `xfce_tasklist_group_button_button_release_event`
- [ ] `xfce_tasklist_group_button_button_size_allocate`
- [ ] `xfce_tasklist_group_button_name_changed`
- [ ] `xfce_tasklist_group_button_icon_changed`
- [ ] `xfce_tasklist_group_button_remove`
- [ ] `xfce_tasklist_group_button_keep_dnd_position`
- [ ] `xfce_tasklist_group_button_child_visible_changed`
- [ ] `xfce_tasklist_group_button_child_destroyed`
- [ ] `xfce_tasklist_group_button_sort`
- [ ] `xfce_tasklist_group_button_add_window`
- [ ] `xfce_tasklist_group_button_new`
- [ ] `xfce_tasklist_set_include_all_workspaces`
- [ ] `xfce_tasklist_set_monitors_to_include`
- [ ] `xfce_tasklist_set_button_relief`
- [ ] `xfce_tasklist_set_show_labels`
- [ ] `xfce_tasklist_set_show_only_minimized`
- [ ] `xfce_tasklist_set_show_wireframes`
- [ ] `xfce_tasklist_set_label_decorations`
- [ ] `xfce_tasklist_set_grouping`
- [ ] `xfce_tasklist_update_orientation`
- [ ] `xfce_tasklist_set_nrows`
- [ ] `xfce_tasklist_set_mode`
- [ ] `xfce_tasklist_set_size`
- [ ] `xfce_tasklist_update_monitor_geometry`
- [ ] `xfce_tasklist_monitors_to_include_changed`
- [ ] `xfce_tasklist_populate_output_list`

## plugins/tasklist/tasklist.c

- [ ] `tasklist_plugin_class_init`
- [ ] `tasklist_plugin_init`
- [ ] `tasklist_plugin_construct`
- [ ] `tasklist_plugin_mode_changed`
- [ ] `tasklist_plugin_size_changed`
- [ ] `tasklist_plugin_nrows_changed`
- [ ] `tasklist_plugin_screen_position_changed`
- [ ] `tasklist_plugin_configure_plugin`
- [x] `tasklist_plugin_handle_draw` - 00dd6638, tasklist handle geometry unit and exact C1/C2/F1/F2 region on 50a186b5

## plugins/separator/separator.c

- [ ] `separator_plugin_class_init`
- [ ] `separator_plugin_init`
- [ ] `separator_plugin_get_property`
- [ ] `separator_plugin_set_property`
- [ ] `separator_plugin_draw`
- [ ] `separator_plugin_construct`
- [ ] `separator_plugin_size_changed`
- [ ] `separator_plugin_configure_plugin`
- [ ] `separator_plugin_orientation_changed`

## plugins/pager/pager-buttons.c

- [ ] `pager_buttons_class_init`
- [ ] `pager_buttons_init`
- [ ] `pager_buttons_get_property`
- [ ] `workspace_group_created`
- [ ] `workspace_group_destroyed`
- [ ] `pager_buttons_set_property`
- [ ] `pager_buttons_finalize`
- [ ] `pager_buttons_button_press_event`
- [ ] `pager_buttons_rebuild_idle`
- [ ] `pager_buttons_rebuild_idle_destroyed`
- [ ] `pager_buttons_queue_rebuild`
- [ ] `pager_buttons_screen_workspace_changed`
- [ ] `pager_buttons_screen_workspace_created`
- [ ] `pager_buttons_screen_workspace_destroyed`
- [ ] `pager_buttons_screen_monitors_changed`
- [ ] `pager_buttons_screen_viewports_changed`
- [ ] `pager_buttons_workspace_button_label`
- [ ] `pager_buttons_workspace_button_toggled`
- [ ] `pager_buttons_viewport_button_toggled`
- [ ] `pager_buttons_new`
- [ ] `pager_buttons_set_orientation`
- [ ] `pager_buttons_set_n_rows`
- [ ] `pager_buttons_set_numbering`

## plugins/pager/pager.c

- [ ] `pager_plugin_class_init`
- [ ] `pager_plugin_init`
- [ ] `pager_plugin_get_property`
- [ ] `pager_plugin_set_property`
- [ ] `pager_plugin_style_updated`
- [ ] `pager_plugin_scroll_event`
- [ ] `pager_plugin_drag_begin_event`
- [ ] `pager_plugin_drag_end_event`
- [ ] `pager_plugin_set_ratio`
- [ ] `pager_plugin_get_master_plugin`
- [ ] `pager_plugin_screen_layout_changed_idle`
- [ ] `pager_plugin_screen_layout_changed`
- [ ] `pager_plugin_screen_changed`
- [ ] `pager_plugin_construct`
- [ ] `pager_plugin_free_data`
- [ ] `pager_plugin_size_changed`
- [ ] `pager_plugin_mode_changed`
- [ ] `pager_plugin_configure_workspace_settings`
- [ ] `pager_plugin_configure_n_workspaces_changed`
- [ ] `pager_plugin_configure_destroyed`
- [ ] `pager_plugin_configure_plugin`
- [ ] `pager_plugin_get_preferred_width`
- [ ] `pager_plugin_get_preferred_height`
- [ ] `pager_plugin_get_preferred_width_for_height`
- [ ] `pager_plugin_get_preferred_height_for_width`

## plugins/systray/sn-backend.c

- [ ] `sn_backend_class_init`
- [ ] `sn_backend_init`
- [ ] `sn_backend_finalize`
- [ ] `sn_backend_new`
- [ ] `sn_backend_start`
- [ ] `sn_backend_watcher_bus_acquired`
- [ ] `sn_backend_watcher_name_lost`
- [ ] `sn_backend_watcher_name_owner_changed`
- [ ] `sn_backend_watcher_register_item`
- [ ] `sn_backend_watcher_register_host`
- [ ] `sn_backend_watcher_collect_item_keys`
- [ ] `sn_backend_watcher_update_items`
- [ ] `sn_backend_watcher_clear_item`
- [ ] `sn_backend_watcher_clear_items`
- [ ] `sn_backend_host_parse_name_path`
- [ ] `sn_backend_host_callback`
- [ ] `sn_backend_host_name_appeared`
- [ ] `sn_backend_host_name_vanished`
- [ ] `sn_backend_host_item_expose`
- [ ] `sn_backend_host_item_seal`
- [ ] `sn_backend_host_item_finish`
- [ ] `sn_backend_host_item_registered`
- [ ] `sn_backend_host_item_unregistered`
- [ ] `sn_backend_host_items_changed_remove_item`
- [ ] `sn_backend_host_items_changed`
- [ ] `sn_backend_host_add_item`
- [ ] `sn_backend_host_remove_item`
- [ ] `sn_backend_host_clear_item`
- [ ] `sn_backend_host_clear_items`

## plugins/systray/sn-box.c

- [ ] `sn_box_class_init`
- [ ] `sn_box_init`
- [ ] `sn_box_get_property`
- [ ] `sn_box_finalize`
- [ ] `sn_box_new`
- [ ] `sn_box_collect_known_items_callback`
- [ ] `sn_box_collect_known_items`
- [ ] `sn_box_list_changed`
- [ ] `sn_box_add`
- [ ] `sn_box_remove`
- [ ] `sn_box_forall`
- [ ] `sn_box_child_type`
- [ ] `sn_box_measure_and_allocate`
- [ ] `sn_box_get_preferred_width`
- [ ] `sn_box_get_preferred_height`
- [ ] `sn_box_size_allocate`
- [ ] `sn_box_remove_item`
- [ ] `sn_box_has_hidden_items`
- [ ] `sn_box_set_show_hidden`

## plugins/systray/sn-button.c

- [ ] `sn_button_class_init`
- [ ] `sn_button_init`
- [ ] `sn_button_get_item`
- [ ] `sn_button_get_name`
- [ ] `sn_button_new`
- [ ] `sn_button_finalize`
- [ ] `sn_button_menu_deactivate`
- [ ] `sn_button_button_press`
- [ ] `sn_button_button_release`
- [ ] `sn_button_scroll_event`
- [ ] `sn_button_unrealize`
- [ ] `sn_button_menu_size_changed_idle`
- [ ] `sn_button_menu_size_changed`
- [ ] `sn_button_menu_changed`
- [ ] `sn_button_query_tooltip`

## plugins/systray/sn-config.c

- [ ] `sn_config_class_init`
- [ ] `sn_config_init`
- [ ] `sn_config_finalize`
- [ ] `sn_config_free_array_element`
- [ ] `sn_config_collect_keys`
- [ ] `sn_config_get_property`
- [ ] `sn_config_set_property`
- [ ] `sn_config_get_icon_size`
- [ ] `sn_config_get_icon_size_is_automatic`
- [ ] `sn_config_get_dimensions`
- [ ] `sn_config_get_single_row`
- [ ] `sn_config_get_square_icons`
- [ ] `sn_config_get_symbolic_icons`
- [ ] `sn_config_get_menu_is_primary`
- [ ] `sn_config_set_orientation`
- [ ] `sn_config_get_orientation`
- [ ] `sn_config_get_panel_orientation`
- [ ] `sn_config_set_size`
- [ ] `sn_config_get_nrows`
- [ ] `sn_config_get_panel_size`
- [ ] `sn_config_is_hidden`
- [ ] `sn_config_set_hidden`
- [ ] `sn_config_get_known_items`
- [ ] `sn_config_get_hidden_legacy_items`
- [ ] `sn_config_add_known_item`
- [ ] `sn_config_swap_known_items`
- [ ] `sn_config_items_clear_callback`
- [ ] `sn_config_items_clear`
- [ ] `sn_config_legacy_items_clear`
- [ ] `sn_config_new`

## plugins/systray/sn-dialog.c

- [ ] `sn_dialog_class_init`
- [ ] `sn_dialog_init`
- [ ] `sn_dialog_finalize`
- [ ] `sn_dialog_add_item`
- [ ] `sn_dialog_update_names`
- [ ] `sn_dialog_selection_changed`
- [ ] `sn_dialog_hidden_toggled`
- [ ] `sn_dialog_swap_rows`
- [ ] `sn_dialog_iter_equal`
- [ ] `sn_dialog_item_up_clicked`
- [ ] `sn_dialog_item_down_clicked`
- [ ] `sn_dialog_clear_clicked`
- [ ] `sn_dialog_dialog_unref`
- [ ] `reveal_icon_size`
- [ ] `sn_dialog_build`
- [ ] `sn_dialog_new`
- [ ] `sn_dialog_present`

## plugins/systray/sn-icon-box.c

- [ ] `sn_icon_box_class_init`
- [ ] `sn_icon_box_init`
- [ ] `sn_icon_box_child_type`
- [ ] `sn_icon_box_forall`
- [ ] `sn_icon_box_remove`
- [ ] `sn_icon_box_new`
- [ ] `sn_icon_box_load_icon`
- [ ] `sn_icon_box_apply_icon`
- [ ] `sn_icon_box_icon_changed`
- [ ] `sn_icon_box_get_preferred_size`
- [ ] `sn_icon_box_get_preferred_width`
- [ ] `sn_icon_box_get_preferred_height`
- [ ] `sn_icon_box_size_allocate`

## plugins/systray/sn-item.c

- [ ] `sn_item_class_init`
- [ ] `sn_item_init`
- [ ] `sn_item_finalize`
- [ ] `sn_item_get_property`
- [ ] `sn_item_set_property`
- [ ] `sn_item_subscription_context_unsubscribe`
- [ ] `sn_item_name_owner_changed`
- [ ] `sn_item_properties_callback`
- [ ] `sn_item_item_callback`
- [ ] `sn_item_start_failed`
- [ ] `sn_item_start`
- [ ] `sn_item_invalidate`
- [ ] `sn_item_signal_received`
- [ ] `sn_item_pixbuf_equals`
- [ ] `sn_item_free`
- [ ] `sn_item_extract_pixbuf`
- [ ] `sn_item_get_all_properties_result`
- [ ] `sn_item_get_name`
- [ ] `sn_item_get_icon`
- [ ] `sn_item_get_tooltip`
- [ ] `sn_item_is_menu_only`
- [ ] `sn_item_get_menu`
- [ ] `sn_item_activate`
- [ ] `sn_item_secondary_activate`
- [ ] `sn_item_scroll`

## plugins/systray/sn-plugin.c

- [ ] `sn_plugin_class_init`
- [ ] `sn_plugin_init`
- [ ] `sn_plugin_free`
- [ ] `sn_plugin_size_changed`
- [ ] `sn_plugin_mode_changed`
- [ ] `sn_plugin_unblock_autohide`
- [ ] `sn_plugin_configure_plugin`
- [ ] `sn_plugin_item_added`
- [ ] `sn_plugin_legacy_item_added`
- [ ] `sn_plugin_item_removed`
- [ ] `update_button_visibility`
- [ ] `systray_has_hidden_cb`
- [ ] `snbox_has_hidden_cb`
- [ ] `sn_plugin_button_toggled`
- [ ] `sn_plugin_construct`

## plugins/systray/sn-util.c

- [ ] `sn_weak_handler_destroy_data`
- [ ] `sn_weak_handler_destroy_instance`
- [ ] `sn_signal_connect_weak_internal`
- [ ] `sn_signal_connect_weak`
- [ ] `sn_signal_connect_weak_swapped`
- [ ] `sn_container_has_children_callback`
- [ ] `sn_container_has_children`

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

- [ ] `xfce_clock_analog_class_init`
- [ ] `xfce_clock_analog_init`
- [ ] `xfce_clock_analog_set_property`
- [ ] `xfce_clock_analog_get_property`
- [ ] `xfce_clock_analog_finalize`
- [x] `xfce_clock_analog_draw`
- [x] `xfce_clock_analog_draw_ticks`
- [x] `xfce_clock_analog_draw_pointer`
- [x] `xfce_clock_analog_get_preferred_width_for_height`
- [x] `xfce_clock_analog_get_preferred_height_for_width`
- [ ] `xfce_clock_analog_get_request_mode`
- [ ] `xfce_clock_analog_update`
- [ ] `xfce_clock_analog_new`

## plugins/clock/clock-binary.c

- [ ] `xfce_clock_binary_class_init`
- [ ] `xfce_clock_binary_init`
- [ ] `xfce_clock_binary_set_property`
- [ ] `xfce_clock_binary_get_property`
- [ ] `xfce_clock_binary_finalize`
- [x] `xfce_clock_binary_algo_value`
- [x] `xfce_clock_binary_draw_true_binary`
- [x] `xfce_clock_binary_draw_binary`
- [x] `xfce_clock_binary_draw_binary_time`
- [ ] `xfce_clock_binary_draw`
- [x] `xfce_clock_binary_get_cols`
- [x] `xfce_clock_binary_get_rows`
- [ ] `xfce_clock_binary_get_preferred_width_for_height`
- [ ] `xfce_clock_binary_get_preferred_height_for_width`
- [ ] `xfce_clock_binary_get_request_mode`
- [ ] `xfce_clock_binary_update`
- [ ] `xfce_clock_binary_new`

## plugins/clock/clock-digital.c

- [ ] `xfce_clock_digital_class_init`
- [ ] `xfce_clock_digital_init`
- [ ] `xfce_clock_digital_set_property`
- [ ] `xfce_clock_digital_get_property`
- [ ] `xfce_clock_digital_finalize`
- [ ] `xfce_clock_digital_update`
- [ ] `xfce_clock_digital_update_layout`
- [ ] `xfce_clock_digital_anchored`
- [ ] `xfce_clock_digital_new`

## plugins/clock/clock-fuzzy.c

- [ ] `xfce_clock_fuzzy_class_init`
- [ ] `xfce_clock_fuzzy_init`
- [ ] `xfce_clock_fuzzy_set_property`
- [ ] `xfce_clock_fuzzy_get_property`
- [ ] `xfce_clock_fuzzy_finalize`
- [ ] `xfce_clock_fuzzy_update`
- [ ] `xfce_clock_fuzzy_new`

## plugins/clock/clock-lcd.c

- [ ] `xfce_clock_lcd_class_init`
- [ ] `xfce_clock_lcd_init`
- [ ] `xfce_clock_lcd_set_property`
- [ ] `xfce_clock_lcd_get_property`
- [ ] `xfce_clock_lcd_finalize`
- [ ] `xfce_clock_lcd_draw`
- [x] `xfce_clock_lcd_get_ratio`
- [ ] `xfce_clock_lcd_get_preferred_width_for_height`
- [ ] `xfce_clock_lcd_get_preferred_height_for_width`
- [ ] `xfce_clock_lcd_get_request_mode`
- [ ] `xfce_clock_lcd_draw_dots`
- [ ] `xfce_clock_lcd_draw_digit`
- [ ] `xfce_clock_lcd_update`
- [ ] `xfce_clock_lcd_new`

## plugins/clock/clock-sleep-monitor.c

- [ ] `clock_sleep_monitor_class_init`
- [ ] `clock_sleep_monitor_init`
- [ ] `clock_sleep_monitor_finalize`
- [ ] `clock_sleep_dbus_monitor_class_init`
- [ ] `clock_sleep_dbus_monitor_init`
- [ ] `clock_sleep_dbus_monitor_finalize`
- [ ] `on_prepare_sleep_signal`
- [ ] `proxy_ready`
- [ ] `clock_sleep_dbus_monitor_create`
- [ ] `clock_sleep_monitor_create`

## plugins/clock/clock-time.c

- [ ] `clock_time_class_init`
- [ ] `clock_time_init`
- [ ] `clock_time_finalize`
- [ ] `clock_time_get_property`
- [ ] `clock_time_set_property`
- [ ] `clock_time_get_time`
- [ ] `clock_time_strdup_strftime`
- [ ] `clock_time_interval_from_format`
- [ ] `clock_time_timeout_running`
- [ ] `clock_time_timeout_destroyed`
- [ ] `clock_time_timeout_sync`
- [ ] `clock_time_timeout_new`
- [ ] `clock_time_timeout_set_interval`
- [ ] `clock_time_timeout_restart`
- [ ] `clock_time_timeout_free`
- [ ] `clock_time_new`

## plugins/clock/clock.c

- [ ] `clock_plugin_class_init`
- [ ] `clock_plugin_init`
- [ ] `clock_plugin_get_property`
- [ ] `clock_plugin_set_property`
- [ ] `clock_plugin_leave_notify_event`
- [ ] `clock_plugin_enter_notify_event`
- [ ] `clock_plugin_button_press_event`
- [ ] `clock_plugin_construct`
- [ ] `clock_plugin_free_data`
- [ ] `clock_plugin_size_changed`
- [ ] `clock_plugin_mode_changed`
- [ ] `clock_plugin_get_preferred_height_for_width`
- [ ] `clock_plugin_get_preferred_width_for_height`
- [ ] `clock_plugin_get_request_mode`
- [ ] `clock_plugin_configure_plugin_mode_changed`
- [ ] `clock_plugin_digital_layout_changed`
- [ ] `clock_plugin_configure_plugin_chooser_changed`
- [ ] `clock_plugin_configure_plugin_chooser_separator`
- [ ] `clock_plugin_validate_format_specifier`
- [ ] `clock_plugin_validate_entry_text`
- [ ] `clock_plugin_validate_timezone`
- [ ] `clock_plugin_validate_entry_tz`
- [ ] `clock_plugin_tz_match_func`
- [ ] `clock_plugin_configure_plugin_chooser_fill`
- [ ] `clock_plugin_configure_plugin_free`
- [ ] `clock_plugin_configure_config_tool_changed`
- [ ] `clock_plugin_configure_run_config_tool`
- [ ] `clock_plugin_configure_zoneinfo_model_insert`
- [ ] `clock_plugin_configure_zoneinfo_model`
- [ ] `clock_plugin_configure_plugin`
- [ ] `clock_plugin_set_mode`
- [ ] `clock_plugin_calendar_hide`
- [ ] `clock_plugin_calendar_show`
- [ ] `clock_plugin_popup_calendar`
- [ ] `clock_plugin_tooltip`
- [ ] `clock_plugin_set_calendar_options`

## plugins/actions/actions.c

- [ ] `actions_plugin_class_init`
- [ ] `name_appeared`
- [ ] `name_vanished`
- [ ] `actions_plugin_init`
- [ ] `actions_plugin_free_array_element`
- [ ] `actions_plugin_get_property`
- [ ] `actions_plugin_set_property`
- [ ] `actions_plugin_construct`
- [ ] `actions_plugin_free_data`
- [ ] `actions_plugin_size_changed`
- [ ] `actions_plugin_configure_store`
- [ ] `actions_plugin_configure_store_idle`
- [ ] `actions_plugin_configure_visible_toggled`
- [ ] `actions_plugin_lookup_entry`
- [ ] `actions_plugin_combo_title_changed_cb`
- [ ] `actions_plugin_configure_plugin`
- [ ] `actions_plugin_mode_changed`
- [ ] `actions_plugin_nrows_changed`
- [ ] `actions_plugin_action_confirmation_time`
- [ ] `actions_plugin_action_confirmation`
- [ ] `actions_plugin_action_dbus_xfsm`
- [ ] `actions_plugin_action_dbus_can`
- [ ] `actions_plugin_actions_allowed`
- [ ] `actions_plugin_action_activate`
- [ ] `actions_plugin_action_button`
- [ ] `actions_plugin_action_menu_item`
- [ ] `actions_plugin_pack_idle`
- [ ] `actions_plugin_pack_idle_destoyed`
- [ ] `actions_plugin_pack`
- [ ] `actions_plugin_default_array`
- [ ] `actions_plugin_menu_deactivate`
- [ ] `actions_plugin_menu`

## plugins/showdesktop/showdesktop.c

- [ ] `show_desktop_plugin_class_init`
- [ ] `show_desktop_plugin_init`
- [ ] `show_desktop_plugin_construct`
- [ ] `show_desktop_plugin_screen_changed`
- [ ] `show_desktop_plugin_free_data`
- [ ] `show_desktop_plugin_size_changed`
- [ ] `show_desktop_plugin_update_tooltip`
- [ ] `show_desktop_plugin_toggled`
- [ ] `show_desktop_plugin_button_release_event`
- [ ] `show_desktop_plugin_show_desktop_changed`
- [ ] `show_desktop_plugin_drag_timeout`
- [ ] `show_desktop_plugin_drag_leave`
- [ ] `show_desktop_plugin_drag_motion`
- [ ] `show_desktop_plugin_enter_timeout`
- [ ] `show_desktop_plugin_enter`
- [ ] `show_desktop_plugin_leave`
- [ ] `show_desktop_plugin_set_property`
- [ ] `show_desktop_plugin_get_property`
- [ ] `show_desktop_plugin_remote_event`
- [ ] `showdesktop_configure`

## plugins/launcher/launcher-dialog.c

- [ ] `launcher_dialog_add_visible_function`
- [ ] `launcher_dialog_add_store_insert`
- [ ] `launcher_dialog_add_populate_model_idle`
- [ ] `launcher_dialog_add_populate_model_idle_destroyed`
- [ ] `launcher_dialog_add_populate_model`
- [ ] `launcher_dialog_add_drag_data_get`
- [ ] `launcher_dialog_add_selection_changed`
- [ ] `launcher_dialog_add_button_press_event`
- [ ] `launcher_dialog_add_key_press_event`
- [ ] `launcher_dialog_add_response`
- [ ] `launcher_dialog_tree_save_foreach`
- [ ] `launcher_dialog_tree_save`
- [ ] `launcher_dialog_tree_drag_data_received`
- [ ] `launcher_dialog_press_event`
- [ ] `launcher_dialog_item_desktop_item_edit`
- [ ] `launcher_dialog_response`
- [ ] `launcher_dialog_item_changed_foreach`
- [ ] `launcher_dialog_item_changed`
- [ ] `launcher_dialog_item_list_changed`
- [ ] `launcher_dialog_items_set_item`
- [ ] `launcher_dialog_items_unload`
- [ ] `launcher_dialog_items_load`
- [ ] `launcher_dialog_item_edit`
- [ ] `launcher_dialog_item_add`
- [ ] `launcher_dialog_item_remove_items`
- [ ] `launcher_dialog_item_new`
- [ ] `launcher_dialog_item_new_link`
- [ ] `launcher_dialog_show`

## plugins/launcher/launcher.c

- [ ] `launcher_plugin_class_init`
- [ ] `launcher_plugin_init`
- [ ] `launcher_free_array_element`
- [ ] `launcher_plugin_get_property`
- [ ] `launcher_plugin_item_changed`
- [ ] `launcher_plugin_item_duplicate`
- [ ] `launcher_plugin_item_load`
- [ ] `launcher_plugin_items_delete_configs`
- [ ] `launcher_plugin_items_load`
- [ ] `launcher_plugin_set_property`
- [ ] `launcher_plugin_file_changed`
- [ ] `launcher_plugin_construct`
- [ ] `launcher_plugin_free_data`
- [ ] `launcher_plugin_removed`
- [ ] `launcher_plugin_remote_event`
- [ ] `launcher_plugin_save_delayed_timeout_destroyed`
- [ ] `launcher_plugin_save_delayed_timeout`
- [ ] `launcher_plugin_save_delayed`
- [ ] `launcher_plugin_mode_changed`
- [ ] `launcher_plugin_size_changed`
- [ ] `launcher_plugin_configure_plugin`
- [ ] `launcher_plugin_screen_position_changed`
- [ ] `launcher_plugin_default_arrow_type`
- [ ] `launcher_plugin_pack_widgets`
- [ ] `launcher_plugin_tooltip_icon`
- [ ] `launcher_plugin_menu_deactivate`
- [ ] `launcher_plugin_menu_item_activate`
- [ ] `launcher_plugin_menu_item_drag_data_received`
- [ ] `launcher_plugin_menu_construct`
- [ ] `launcher_plugin_menu_popup_destroyed`
- [ ] `launcher_plugin_menu_popup`
- [ ] `launcher_plugin_menu_destroy`
- [ ] `launcher_plugin_button_update`
- [ ] `launcher_plugin_add_desktop_actions`
- [ ] `launcher_plugin_button_update_action_menu`
- [ ] `launcher_plugin_button_state_changed`
- [ ] `launcher_plugin_button_press_event`
- [ ] `launcher_plugin_button_release_event`
- [ ] `launcher_plugin_button_query_tooltip`
- [ ] `launcher_plugin_button_drag_data_received`
- [ ] `launcher_plugin_supported_drop`
- [ ] `launcher_plugin_button_drag_motion`
- [ ] `launcher_plugin_button_drag_drop`
- [ ] `launcher_plugin_button_drag_leave`
- [ ] `launcher_plugin_button_draw`
- [ ] `launcher_plugin_arrow_visibility`
- [ ] `launcher_plugin_arrow_press_event`
- [ ] `launcher_plugin_arrow_drag_motion`
- [ ] `launcher_plugin_arrow_drag_leave_timeout`
- [ ] `launcher_plugin_arrow_drag_leave`
- [ ] `launcher_plugin_tooltip_icon_invalidate`
- [ ] `launcher_plugin_icon_invalidate`
- [ ] `launcher_plugin_item_query_tooltip`
- [ ] `launcher_plugin_item_exec_on_screen`
- [ ] `launcher_plugin_item_exec`
- [ ] `launcher_plugin_item_exec_from_clipboard`
- [ ] `launcher_plugin_uri_list_extract`
- [ ] `launcher_plugin_get_items`
- [ ] `launcher_plugin_unique_filename`
- [ ] `launcher_plugin_garcon_menu_pool_add`
- [ ] `launcher_plugin_garcon_menu_pool`
- [ ] `launcher_plugin_item_is_editable`
- [ ] `launcher_plugin_get_settings_dialog_pointer`
- [ ] `launcher_plugin_set_settings_dialog`

## plugins/directorymenu/directorymenu.c

- [ ] `directory_menu_plugin_class_init`
- [ ] `directory_menu_plugin_init`
- [ ] `directory_menu_plugin_get_property`
- [ ] `directory_menu_plugin_set_property`
- [ ] `directory_menu_plugin_construct`
- [ ] `directory_menu_plugin_free_data`
- [ ] `directory_menu_plugin_size_changed`
- [ ] `directory_menu_plugin_configure_plugin_file_set`
- [ ] `directory_menu_plugin_configure_plugin_icon_chooser`
- [ ] `directory_menu_plugin_configure_plugin`
- [ ] `directory_menu_plugin_remote_event`
- [ ] `directory_menu_plugin_deactivate`
- [ ] `directory_menu_plugin_menu_sort`
- [ ] `directory_menu_plugin_menu_launch_desktop_file`
- [ ] `directory_menu_plugin_menu_launch`
- [ ] `directory_menu_plugin_menu_open`
- [ ] `directory_menu_plugin_menu_open_terminal`
- [ ] `directory_menu_plugin_menu_open_folder`
- [ ] `directory_menu_plugin_menu_name_entry_changed`
- [ ] `directory_menu_plugin_create_new`
- [ ] `directory_menu_plugin_menu_new_folder`
- [ ] `directory_menu_plugin_menu_new_document`
- [ ] `directory_menu_plugin_menu_unload`
- [ ] `directory_menu_plugin_menu_load`
- [ ] `directory_menu_plugin_menu`

