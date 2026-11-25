# XFWM settings port status

Source: xfwm4 4.20, commit 7cadce332, settings-dialogs, with the
repository Broadway patches. Initial base d8f6bd5. Native descriptor
replaces all three executables behind native-xfwm4-settings=1 (default off).
The production registry is owned by port-vgtk. Isolated fixture checks are
not evidence of production parity.

## Function inventory

DONE means a translation or explicit platform equivalent exists, not that
exact pixel or real-session behavioral parity is certified. NOT DONE means
there is an outstanding behavior or integration gap. Entries follow C
definition order. GObject setup maps to typed construction and lifetime;
X11-only embedding must follow the patched Broadway behavior.

### range-debouncer.c

| Upstream function | Status / implementation |
| --- | --- |
| range_debouncer_class_init | DONE - RangeDebouncer class and callback contract |
| range_debouncer_init | DONE - fields initialized at construction |
| range_debouncer_bind | DONE - bind |
| range_debouncer_finalize | DONE - finalize |
| range_debouncer_get_property | DONE - range getter |
| range_debouncer_set_property | DONE - range setter |
| range_debouncer_weak_notify | DONE - destroy subscription |
| range_debouncer_value_changed | DONE - value-changed callback |
| range_debouncer_button_pressed | DONE - pointer press callback |
| range_debouncer_button_released | DONE - pointer release callback |

### tweaks-settings.c

| Upstream function | Status / implementation |
| --- | --- |
| cb_easy_click_combo_box_changed | DONE - cbEasyClickComboBoxChanged |
| cb_use_compositing_check_button_toggled | DONE - model/view sensitivity |
| cb_prevent_focus_stealing_check_button_toggled | DONE - upstream disabled with #if 0 |
| cb_activate_action_bring_radio_toggled | DONE - cbActivateActionBringRadioToggled |
| cb_activate_action_switch_radio_toggled | DONE - cbActivateActionSwitchRadioToggled |
| cb_activate_action_none_radio_toggled | DONE - cbActivateActionNoneRadioToggled |
| cb_activate_placement_center_radio_toggled | DONE - cbActivatePlacementCenterRadioToggled |
| cb_activate_placement_mouse_radio_toggled | DONE - cbActivatePlacementMouseRadioToggled |
| cb_urgent_blink_button_toggled | NOT DONE - coupled write exists, external property callback parity pending |
| cb_tile_on_move_check_toggled | NOT DONE - coupled write exists, external property callback parity pending |
| cb_borderless_maximize_button_toggled | NOT DONE - coupled write exists, external property callback parity pending |
| wm_tweaks_dialog_configure_widgets | DONE - tweaks-settings.ts and tweaks-settings.view.ts, all six tabs |
| wm_tweaks_dialog_response | NOT DONE - close and help URI exist, exact libxfce4ui help confirmation pending |
| main | NOT DONE - per-launch descriptor exists, production launch and command line options not verified |

### workspace-settings.c

| Upstream function | Status / implementation |
| --- | --- |
| get_default_wnck_screen | DONE - Broadway equivalent uses xfconf/display host |
| workspace_names_update_xfconf | DONE - workspaceNamesUpdateXfconf |
| treeview_ws_names_cell_edited | DONE - treeviewWsNamesCellEdited |
| xfconf_workspace_names_update | DONE - workspace names snapshot |
| xfconf_workspace_names_changed | DONE - xfconf subscription |
| xfconf_workspace_count_changed | DONE - count binding and snapshot |
| workspace_dialog_count_changed | DONE - count binding / set |
| workspace_dialog_setup_names_treeview | DONE - workspace-settings.view.ts |
| workspace_dialog_configure_widgets | DONE - model/view, both tabs |
| workspace_dialog_response | NOT DONE - exact help confirmation pending |
| main | NOT DONE - production launch and options not verified |

### xfwm4-settings.c

| Upstream function | Status / implementation |
| --- | --- |
| xfwm_settings_class_init | DONE - XfwmSettings class |
| xfwm_settings_init | DONE - constructor and initial state |
| xfwm_settings_constructed | DONE - constructed, view construction and bindings |
| xfwm_settings_finalize | DONE - finalize and view dispose |
| xfwm_settings_get_property | DONE - typed model/view state |
| xfwm_settings_set_property | DONE - typed construction and bindings |
| xfwm_settings_new | DONE - createWorker and createView |
| xfwm_settings_theme_sort_func | DONE - themeSortFunc |
| xfwm_settings_load_themes | DONE - loadThemes |
| xfwm_settings_create_dialog | DONE - per-launch view |
| xfwm_settings_create_plug | DONE - no X11 plug in Broadway path |
| xfwm_settings_response | NOT DONE - exact help confirmation pending |
| main | NOT DONE - production launch and options not verified |
| xfwm_settings_theme_selection_changed | DONE - themeSelectionChanged and sensitivity |
| xfwm_settings_title_alignment_changed | DONE - titleAlignmentChanged |
| xfwm_settings_active_frame_drag_data | DONE - TitlebarLayout.activeFrameDragData |
| xfwm_settings_active_frame_drag_motion | DONE - activeFrameDragMotion |
| xfwm_settings_active_frame_drag_leave | DONE - activeFrameDragLeave |
| xfwm_settings_hidden_frame_drag_data | DONE - hiddenFrameDragData |
| xfwm_settings_title_button_press_event | NOT DONE - native drag behavior exists, GTK press propagation not exact |
| xfwm_settings_title_button_drag_data | DONE - typed dragSourceSet |
| xfwm_settings_title_button_drag_begin | DONE - titleButtonDragBegin |
| xfwm_settings_title_button_drag_end | DONE - titleButtonDragEnd |
| xfwm_settings_active_frame_draw | DONE - activeFrameDraw, translated Cairo polygon |
| xfwm_settings_signal_blocker | NOT DONE - explicit GTK signal suppression audit pending |
| xfwm_settings_create_icon_from_widget | DONE - upstream disabled with #if 0 |
| xfwm_settings_button_layout_property_changed | NOT DONE - layout works, repeated-key and hidden ordering audit pending |
| xfwm_settings_title_alignment_property_changed | DONE - view apply |
| xfwm_settings_save_button_layout | DONE - saveButtonLayout |
| xfwm_settings_double_click_action_changed | DONE - doubleClickActionChanged |
| xfwm_settings_title_button_alignment_changed | DONE - setTitleAlignment |
| xfwm_settings_double_click_action_property_changed | DONE - view apply |
| xfwm_settings_click_to_focus_property_changed | DONE - view apply and sensitivity |
| cb_wrap_windows_toggled | NOT DONE - coupled user write exists, external change parity pending |
| xfwm_settings_initialize_shortcuts | DONE - initializeShortcuts |
| xfwm_settings_clear_shortcuts_view | DONE - clearShortcutsView |
| xfwm_settings_reload_shortcut | DONE - reloadShortcut |
| xfwm_settings_reload_shortcuts | DONE - reloadShortcuts |
| xfwm_settings_shortcut_added | DONE - subscription reload |
| xfwm_settings_shortcut_removed | DONE - subscription reload |
| free_row | DONE - managed JS row lifetime |
| free_path | DONE - managed JS path lifetime |
| xfwm_settings_shortcut_edit_clicked | DONE - stable feature identities, sequential validation and retry |
| xfwm_settings_shortcut_clear_clicked | DONE - shortcutClearClicked |
| xfwm_settings_shortcut_reset_clicked | DONE - confirmation and shortcutResetClicked |
| xfwm_settings_update_treeview_on_conflict_replace | DONE - refresh from xfconf |
| xfwm_settings_validate_shortcut | NOT DONE - conflict lookup and reject/retry exist; exact key-release and keycap preview pending |
| xfwm_settings_shortcut_row_activated | NOT DONE - edit and clear exist, serialized conflict/retry; real capture and dialog parity pending |

## Verification

- 1863a34: strict TypeScript, 5/5 model tests, 40/40 isolated browser
  checks in each Chromium and headed Firefox. All three descriptors and
  main dialog controls present. No claim of real-session parity.
- Frozen real reference: /home/dev/src/vibeos/.parity/ref-aefc3ef, master
  aefc3ef. Chromium 1x initial Style, Cycling, General tabs captured
  using actual wasm launches; Broadway backing stores 599x488, 607x480,
  470x389 respectively. Whole desktop window frames are 599x518,
  607x510, 470x419. The measured reference is not a candidate comparison.
- Chromium 1x/2x and Firefox 2x: 36/36 reference tabs captured. Firefox 1x pending. All 48 reference/candidate tab pairs, all subdialogs, exact behavior
  against production xfconf, and final real-session gates remain pending.
  41/41 isolated browser checks per engine after the shortcut and binding fixes.
  No pixel-equality claim. No push. Production host integration by
  port-vgtk/main-integration is required before real candidate capture.
