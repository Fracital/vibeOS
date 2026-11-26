# xfce4-screenshooter 1.11.1 port status

Upstream tarball SHA-256: d94c4a37ac9b26f6d73214bdc254624a4ede4e111bee8d34e689f8f04c37d34d.
Base: master 8c25dba. Switch remains off; no parity claims.

Every C definition in application/library scope, in source order. X11/Wayland-only paths and generated marshallers are excluded per native-port plan. Panel plugin is not the standalone application.

## src/main.c

- [ ] `cb_finalize` (line 124)
- [ ] `main` (line 137)

## lib/screenshooter-actions.c

- [ ] `cb_help_response` (line 30)
- [ ] `action_idle` (line 42)
- [ ] `take_screenshot_idle` (line 191)
- [ ] `screenshooter_take_screenshot` (line 215)

## lib/screenshooter-capture-wayland.c

- [x] excluded backend/glue `screenshooter_free_client_data` (line 77)
- [x] excluded backend/glue `screenshooter_free_output_data` (line 93)
- [x] excluded backend/glue `handle_global` (line 114)
- [x] excluded backend/glue `handle_global_remove` (line 129)
- [x] excluded backend/glue `handle_frame_ready` (line 148)
- [x] excluded backend/glue `handle_frame_failed` (line 159)
- [x] excluded backend/glue `handle_frame_flags` (line 170)
- [x] excluded backend/glue `handle_frame_buffer` (line 178)
- [x] excluded backend/glue `screenshooter_initialize_client_data` (line 232)
- [x] excluded backend/glue `screenshooter_convert_buffer_to_pixbuf` (line 266)
- [x] excluded backend/glue `screenshooter_compose_screenshot` (line 320)
- [x] excluded backend/glue `screenshooter_capture_screenshot_wayland` (line 372)

## lib/screenshooter-capture-x11.c

- [x] excluded backend/glue `find_wm_xid` (line 129)
- [x] excluded backend/glue `free_pixmap_data` (line 158)
- [x] excluded backend/glue `get_cursor_pixbuf` (line 164)
- [x] excluded backend/glue `capture_cursor` (line 263)
- [x] excluded backend/glue `get_window_screenshot` (line 331)
- [x] excluded backend/glue `cb_key_pressed` (line 537)
- [x] excluded backend/glue `cb_key_released` (line 561)
- [x] excluded backend/glue `cb_draw` (line 579)
- [x] excluded backend/glue `cb_button_pressed` (line 644)
- [x] excluded backend/glue `cb_button_released` (line 666)
- [x] excluded backend/glue `cb_size_window_draw` (line 689)
- [x] excluded backend/glue `size_window_get_offset` (line 702)
- [x] excluded backend/glue `create_size_window` (line 738)
- [x] excluded backend/glue `cb_motion_notify` (line 781)
- [x] excluded backend/glue `capture_rectangle_screenshot` (line 916)
- [x] excluded backend/glue `try_grab` (line 957)
- [x] excluded backend/glue `get_rectangle_screenshot_composited` (line 980)
- [x] excluded backend/glue `region_filter_func` (line 1088)
- [x] excluded backend/glue `get_rectangle_screenshot` (line 1324)
- [x] excluded backend/glue `screenshooter_capture_screenshot_x11` (line 1463)

## lib/screenshooter-capture.c

- [ ] `screenshooter_capture_screenshot` (line 33)

## lib/screenshooter-custom-actions.c

- [ ] `screenshooter_parse_envp` (line 26)
- [ ] `screenshooter_custom_action_save` (line 68)
- [ ] `screenshooter_custom_action_load` (line 133)
- [ ] `screenshooter_custom_action_execute` (line 193)

## lib/screenshooter-dialogs.c

- [ ] `cb_fullscreen_screen_toggled` (line 124)
- [ ] `cb_active_window_toggled` (line 133)
- [ ] `cb_rectangle_toggled` (line 142)
- [ ] `cb_radiobutton_activate` (line 151)
- [ ] `cb_show_border_toggled` (line 159)
- [ ] `cb_show_mouse_toggled` (line 170)
- [ ] `cb_save_toggled` (line 181)
- [ ] `cb_show_in_folder_toggled` (line 190)
- [ ] `cb_toggle_set_sensi` (line 198)
- [ ] `cb_toggle_set_insensi` (line 207)
- [ ] `cb_open_toggled` (line 215)
- [ ] `cb_custom_action_toggled` (line 223)
- [ ] `cb_clipboard_toggled` (line 231)
- [ ] `cb_delay_spinner_changed` (line 240)
- [ ] `cb_combo_active_item_changed` (line 248)
- [ ] `cb_custom_action_combo_active_item_changed` (line 266)
- [ ] `add_item` (line 292)
- [ ] `populate_liststore` (line 335)
- [ ] `set_default_item` (line 356)
- [ ] `custom_action_load_last_used` (line 415)
- [ ] `screenshot_get_thumbnail` (line 476)
- [ ] `cb_progress_upload` (line 494)
- [ ] `cb_finished_upload` (line 514)
- [ ] `cb_transfer_dialog_response` (line 540)
- [ ] `save_screenshot_to_local_path` (line 555)
- [ ] `save_screenshot_to_remote_location` (line 595)
- [ ] `preview_drag_begin` (line 675)
- [ ] `preview_drag_data_get` (line 682)
- [ ] `preview_drag_end` (line 690)
- [ ] `cb_combo_file_extension_changed` (line 698)
- [ ] `cb_dialog_response` (line 722)
- [ ] `cb_custom_action_tree_selection` (line 748)
- [ ] `cb_custom_action_values_changed` (line 782)
- [ ] `cb_custom_action_add` (line 805)
- [ ] `cb_custom_action_delete` (line 822)
- [ ] `screenshooter_region_dialog_show` (line 844)
- [ ] `screenshooter_region_dialog_new` (line 858)
- [ ] `screenshooter_actions_dialog_new` (line 1115)
- [ ] `screenshooter_save_screenshot` (line 1355)
- [ ] `screenshooter_save_screenshot_to` (line 1425)
- [ ] `screenshooter_preference_dialog_new` (line 1449)
- [ ] `screenshooter_preference_dialog_run` (line 1624)

## lib/screenshooter-format.c

- [x] translated `screenshooter_is_format_supported` (line 42)
- [x] translated (integration pending) `screenshooter_get_image_formats` (line 74)
- [x] translated (integration pending) `screenshooter_image_format_match_extension` (line 94)

## lib/screenshooter-marshal.c

- [x] excluded backend/glue `_screenshooter_marshal_VOID__POINTER_STRING` (line 53)
- [x] excluded backend/glue `_screenshooter_marshal_VOID__STRING_STRING` (line 90)

## lib/screenshooter-utils-x11.c

- [x] excluded backend/glue `get_active_window_from_xlib` (line 36)
- [x] excluded backend/glue `screenshooter_get_screen_geometry` (line 90)
- [x] excluded backend/glue `screenshooter_get_active_window` (line 101)
- [x] excluded backend/glue `screenshooter_pixbuf_get_from_window` (line 172)

## lib/screenshooter-utils.c

- [x] translated (integration pending) `get_datetime` (line 39)
- [x] translated (integration pending) `screenshooter_is_directory_writable` (line 57)
- [x] translated (integration pending) `screenshooter_copy_to_clipboard` (line 99)
- [x] translated (integration pending) `screenshooter_read_rc_file` (line 121)
- [x] translated (integration pending) `screenshooter_write_rc_file` (line 228)
- [ ] `screenshooter_open_screenshot` (line 284)
- [x] translated (integration pending) `screenshooter_get_home_uri` (line 331)
- [x] translated (integration pending) `screenshooter_get_xdg_image_dir_uri` (line 346)
- [x] translated (integration pending) `screenshooter_is_remote_uri` (line 362)
- [ ] `screenshooter_error` (line 384)
- [x] translated (integration pending) `screenshooter_get_filename_for_uri` (line 425)
- [ ] `screenshooter_open_help` (line 493)
- [ ] `screenshooter_f1_key` (line 500)
- [ ] `screenshooter_show_file_in_folder` (line 517)
- [ ] `screenshooter_is_format_supported` (line 551)
- [ ] `screenshooter_restrict_file_permission` (line 582)

## Reference and capture

- Reference build linked successfully from private ordinary-copy freeze (reflink EPERM); input hashes retained in .parity/screenshooter-inputs-2026-11-25.sha256. JS cb84e5a05672dc27b526e7a4f66f6b27be6d06ebccfe1a58b37a583ce2f33278; wasm a9b542afefeed516305b42e7d1c3c099f9cf090e7c7bbf813ec0a174c33525c9. Runtime verification pending. Broadway has neither upstream capture backend; dialog oracle only.
- No Chromium/Firefox comparisons performed.
- Pending actual display Worker framebuffer API, vgtk descriptor and shortcut routing.
- HTML snapshot cannot exactly reproduce cross-origin or tainted content, closed shadow roots, inaccessible fonts/styles, browser native surfaces, or browser compositing differences.

- Region and actions dialog widget construction is in screenshooter-dialogs.ts, with upstream labels, response IDs, layout and option callbacks. The titled-dialog wrapper, icon combo renderer, preview DnD, help/preferences and chooser are not complete.
- Reference uses a generated config.h force-included for C files whose headers omit it; no X11/Wayland. Exo thumbnail preview uses a reference-only shim, not exact Exo behavior.

- Main CLI and action flow translated in main.ts and screenshooter-actions.ts; actual guest host wiring, GOption edge cases and tests pending.
