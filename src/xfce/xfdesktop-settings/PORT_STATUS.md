# Desktop settings port status

Private integration only. The production WASM executable remains the reference;
the native descriptor is not approved for main integration. Upstream xfdesktop
37729c47 (4.21.1) and libxfce4ui 4.21.9.

## Function and UI coverage

| Source | Candidate coverage | Remaining work |
|---|---|---|
| settings/main.c | Descriptor/start and close geometry, guest xfconf bindings and accelerator model | Exact launch/response/help semantics; real WM instance geometry |
| xfdesktop-background-settings.c | Property key generation and legacy fallback, monitor/workspace selection, folder discovery, image enumeration and preview queue, last-image writes, style/cycle/workspace bindings, async generation and release handling | Exact GIO/GdkPixbuf format, collation and raster semantics; chooser folder shortcuts/filter; video-specific callbacks; real-window monitor identification and signal lifecycle; color dialog and icon-cell fidelity |
| xfdesktop-menu-settings.c | Menu initialization and property bindings | GTK widget visual parity and real interaction coverage |
| xfdesktop-icon-settings.c | Icon style, size timer, orientation confirmation and settings bindings | GTK color button/dialog; exact natural allocation and visual parity; real interaction coverage |
| xfdesktop-file-icon-settings.c | Special icon list, model sensitivity/toggle property writes | GtkCellRendererToggle with per-row sensitivity and actual UI signal; exact tree appearance |
| xfdesktop-keyboard-shortcuts-settings.c | All upstream sections and 46 entries, accelerator map in guest config | Real modal capture, conflict dialog and clear/reset verification; exact key-release semantics |
| libxfce4kbd-private/xfce-shortcuts-editor.c, xfce-shortcut-dialog.c | Section/action grid, edit/clear/reset dispatch, conflict validation, capture modal | Exact GTK grid, button and accelerator rendering; physical grab and dialog flow verification |

Named upstream methods implemented or bridged in the background model include:
`path_has_image_files`, `xfdesktop_g_file_compare`, `find_background_directories`,
`cb_folder_selection_changed`, `xfdesktop_settings_free_pdata`,
`xfdesktop_settings_do_single_preview`, `xfdesktop_settings_create_previews`,
`xfdesktop_settings_add_file_to_queue`, `cb_thumbnail_ready`,
`xfdesktop_settings_queue_preview`, `image_list_compare`,
`xfdesktop_settings_image_iconview_add`, `dir_data_free`,
`cb_enumerator_file_ready`, `xfdesktop_image_list_add_dir`,
`find_workspace_by_number`, `workspace_count_total`,
`xfdesktop_settings_update_iconview_frame_name`,
`xfdesktop_settings_generate_per_workspace_binding_string`,
`xfdesktop_settings_generate_old_binding_string`,
`xfdesktop_settings_get_backdrop_image`, `cb_image_selection_changed`,
`update_backdrop_random_order_chkbox`, `update_backdrop_cycle_spinbox`,
`cb_combo_backdrop_cycle_period_change`, `cb_xfdesktop_chk_cycle_backdrop_toggled`,
`stop_image_loading`, `update_icon_view_model`, `cb_folder_apply_clicked`,
`cb_xfdesktop_combo_image_style_changed`, `cb_xfdesktop_combo_color_changed`,
`xfdesktop_settings_update_iconview_folder`, `last_image_changed`,
`xfdesktop_settings_background_tab_change_bindings`,
`xfdesktop_settings_get_active_workspace`, `combobox_allow_only_supported_image_styles`,
`show_only_supported_settings`, `get_monitor_name_from_gtk_widget`,
`cb_update_background_tab`, `cb_workspace_changed`, `cb_window_opened`,
`cb_monitor_changed`, `cb_xfdesktop_chk_apply_to_all`,
`xfdesktop_settings_setup_image_iconview`, `cb_workspace_group_created`,
`cb_workspace_count_changed`, `workspace_tracking_init`,
`xfdesktop_background_settings_init`, `xfdesktop_background_settings_destroy`.
The chooser construction is in the view rather than a same-named C function.
This inventory is not a declaration of line-by-line or behavioral equivalence.
Video callbacks and exact window identity/active-window behavior are not complete.

## Verification, 2026-11-25

Strict TypeScript and 12 model tests passed. Frozen reference:
`/home/dev/src/vibeos/.parity/ref-aefc3ef`, native base
`0a2a5de8c9da0b53`. Initial private candidate 4f532a2,
native base `33d9bf6da821c93f`. All 40 screenshots are actual real-session
captures (20 per implementation), not replayed pixels. Initial exact frame
comparison (different pixels; zero required):

| Tab | Chromium 1x | Chromium 2x | Firefox 1x | Firefox 2x |
|---|---:|---:|---:|---:|
| Background | 155132 | 739736 | 153603 | 1537196 |
| Menus | 119384 | 447492 | 117854 | 442180 |
| Desktop Icons | 153079 | 592494 | 150780 | 589915 |
| File/Launcher Icons | 114394 | 436272 | 112770 | 430016 |
| Keyboard Shortcuts | 161860 | 632741 | 133699 | 530984 |

Each comparison is 387229 pixels at 1x or 1548916 at 2x. 0/20 exact.
19/20 match image dimensions; Firefox 2x Background reference was initially
648 CSS px wide before subsequent tabs expanded to 653; candidate is 653.
Guest theme/font/xfconf settings match between both sessions. Initial artifacts
are preserved in `.parity/xfdesktop-settings-pixels/`.

Initial UI defects: missing selected tab and icon-cell theme styling, missing
check mark, flat GTK frames drawn with borders, overflow from notebook stack,
oversized spin entry, missing color buttons and default icon toggle cells,
shortcut buttons missing icons after premature initial model publication.
The b422510 candidate fixes component allocation and icon publication and
adds the live native wallpaper behavior test. This is still a diagnostic
candidate, not parity.

Shared vgtk requirements relayed to coordinator: GtkColorButton with RGBA and
dialog behavior; GtkCellRendererToggle with active/sensitive model columns;
GtkIconView item-padding, tooltip and DPR-aware pixbuf allocation, selected
background; notebook/check mark theme rendering and correct GtkFrame
shadow-type none and spin natural sizes. No fake controls are accepted.

WASM wallpaper bug: not reproduced in the earlier 8cf6876 baseline, which
verified actual xfconf change signals, desktop paint and persistence in
Chromium and headed Firefox. This is not a live bug fix claim.

## Allocation follow-up

Private build b422510, native base `7d2e7cac1856e491`, Chromium 1x:
all five frame dimensions match. Strict TypeScript and 12/12 model tests pass.
The exact mismatches fell on every page; the acceptance threshold remains zero.

| Tab | Initial differing pixels | Follow-up differing pixels |
|---|---:|---:|
| Background | 155132 | 124003 |
| Menus | 119384 | 72486 |
| Desktop Icons | 153079 | 113571 |
| File/Launcher Icons | 114394 | 71845 |
| Keyboard Shortcuts | 161860 | 128275 |

Follow-up artifacts: `.parity/xfdesktop-settings-pixels-v2/`.
Real native picker behavior passed via actual pointer clicks on both thumbnails:
`xfce-verticals.png -> xfce-stripes.png -> xfce-verticals.png`,
at `/backdrop/screen0/monitorBroadway-0/workspace0/last-image`.
Live guest desktop canvas 32000-pixel sample hashes:
`-1144037155 -> 450271553 -> -1144037155`.
The original wallpaper paint was restored. This establishes behavior on the
private Chromium candidate only, not persistence or live production repair.

The follow-up fixes clipping of the Background controls, confines shortcut
scrolling to its viewport, narrows spin entry allocation, removes incorrect
flat-frame borders and shows real guest clear/reset shortcut icons. Remaining
visual differences include GTK theme-state glyphs, folder button appearance,
swatches and color dialogs, native combo presentation, icon toggle cells,
selection rendering, text metrics and allocation. The original complete
matrix is not overwritten. Follow-up captures were authorized for Chromium
1x only; a new complete matrix is required after the missing shared widget
primitives and theme corrections land.
