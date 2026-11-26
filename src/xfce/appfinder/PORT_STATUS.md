# Appfinder / xfrun4 upstream function audit

Pinned upstream: xfce4-appfinder 4.21.1, 1ce6be94d8bc0abdd8fd565a55133a1be90496b8.

Done denotes source logic translated at its owning JS boundary, not a real-session parity pass.
NOT DONE includes existing code that still lacks a required GTK, service or semantic behavior.
No function is declared visually exact until the real-session gate passes.
The order below is the upstream definition order. GTK GType macros are not callable functions.

## Next work

1. Capture real wasm Alt+F3 / Alt+F2 windows, 1x and 2x in both engines.
2. Integrate real descriptor after vgtk-hooks and adapters land; compare exact RGBA and fix differences.
3. Continue each NOT DONE function in upstream order, including CLI/lifecycle, completion, menus, geometry and persistence.
4. Run full real shell, session and GTK WM gates, preserve default-off.

## appfinder-actions.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `xfce_appfinder_actions_class_init` | DONE | worker-owned initialization/disposal, no GType ABI |
| `xfce_appfinder_actions_init` | DONE | XfceAppfinderActions.init |
| `xfce_appfinder_actions_finalize` | DONE | dispose |
| `xfce_appfinder_actions_free` | DONE | JS ownership, no external regex/refcount resources |
| `xfce_appfinder_actions_load_defaults` | DONE | loadDefaults |
| `xfce_appfinder_actions_sort` | DONE | reverse UTF-8 ordering, supplementary-codepoint test |
| `xfce_appfinder_actions_get_default_name` | DONE | getDefaultName |
| `xfce_appfinder_actions_load` | NOT DONE | steal and lazy initialization corrected; verify real xfconf variant types |
| `xfce_appfinder_actions_reload_idle` | DONE | reloadIdle |
| `xfce_appfinder_actions_reload_idle_destroyed` | DONE | reloadIdle clears pending timer |
| `xfce_appfinder_actions_save` | NOT DONE | real xfconf adapter and array signature |
| `xfce_appfinder_actions_changed` | NOT DONE | exact signal timing and typed variants |
| `xfce_appfinder_actions_expand_command` | DONE | expandCommand |
| `xfce_appfinder_actions_get` | DONE | single action object per worker |
| `xfce_appfinder_actions_get_unique_id` | DONE | getUniqueId |
| `xfce_appfinder_actions_execute` | NOT DONE | GLib replacement parser matches host oracle for 66 cases; full PCRE matching and guest oracle pending |

## appfinder-category-model.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `xfce_appfinder_category_model_class_init` | NOT DONE | GObject properties and live icon/theme notification |
| `xfce_appfinder_category_model_init` | NOT DONE | constructor exists; verify defaults/columns |
| `xfce_appfinder_category_model_tree_model_init` | NOT DONE | vgtk tree store adapter; verify column/iterator semantics |
| `xfce_appfinder_category_model_get_property` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_set_property` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_finalize` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_get_flags` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_get_n_columns` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_get_column_type` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_get_iter` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_get_path` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_get_value` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_iter_next` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_iter_children` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_iter_has_child` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_iter_n_children` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_iter_nth_child` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_model_iter_parent` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_category_category_free` | DONE | JS ownership |
| `xfce_appfinder_category_model_new` | DONE | XfceAppfinderCategoryModel constructor |
| `xfce_appfinder_category_model_set_categories` | NOT DONE | setCategories; verify actual Garcon directory ordering and duplicates |
| `xfce_appfinder_category_model_row_separator_func` | DONE | rowSeparatorFunc |
| `xfce_appfinder_category_model_icon_theme_changed` | NOT DONE | worker icon cache invalidation and per-scale theme reload |
| `xfce_appfinder_category_model_find_category` | DONE | findCategory |

## appfinder-gdbus.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `appfinder_gdbus_method_call` | NOT DONE | port.ts handlers; Quit and startup-id semantics, real bus |
| `appfinder_gdbus_bus_acquired` | NOT DONE | exportObject/requestName; real bus registration |
| `appfinder_gdbus_service` | NOT DONE | persistent service and name ownership, shutdown |
| `appfinder_gdbus_action` | NOT DONE | command invocation/exit semantics and real bus forwarding |

## appfinder-model.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `xfce_appfinder_model_class_init` | NOT DONE | properties and model signals in actual session |
| `xfce_appfinder_model_init` | NOT DONE | live garcon/FS/scale initialization |
| `xfce_appfinder_model_tree_model_init` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_get_property` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_set_property` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_finalize` | NOT DONE | worker teardown and watches; real service lifecycle |
| `xfce_appfinder_model_get_flags` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_get_n_columns` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_get_column_type` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_get_iter` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_get_path` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_get_menu_item_name` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_get_value` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_iter_next` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_iter_children` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_iter_has_child` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_iter_n_children` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_iter_nth_child` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_iter_parent` | NOT DONE | GTK tree interface, stable iterator/column/property contract and live model signal parity |
| `xfce_appfinder_model_categories_changed_idle` | NOT DONE | worker refresh coalescing and category signal ordering |
| `xfce_appfinder_model_categories_changed` | NOT DONE | category invalidation on menu diff |
| `xfce_appfinder_model_collect_idle` | NOT DONE | initial collection signal order/idle insertion |
| `xfce_appfinder_model_collect_idle_destroy` | NOT DONE | initial collection cancellation |
| `xfce_appfinder_model_item_compare` | DONE | itemCompare |
| `xfce_appfinder_model_item_compare_command` | DONE | itemCompareCommand |
| `xfce_appfinder_model_item_compare_command_strict` | DONE | itemCompareCommandStrict |
| `xfce_appfinder_model_item_key` | DONE | itemKey |
| `xfce_appfinder_model_item_new` | NOT DONE | desktop entry visibility, URI, tooltip and icon data |
| `xfce_appfinder_model_item_changed` | DONE | menuChangedIdle applies changed metadata to existing object |
| `xfce_appfinder_model_item_free` | DONE | JS-owned entries |
| `xfce_appfinder_model_history_remove_items` | DONE | historyRemoveItems |
| `xfce_appfinder_model_reset_frecency` | DONE | resetFrecency |
| `xfce_appfinder_model_file_get_mtime` | DONE | fileGetMtime converts guest milliseconds to GFile seconds and sentinel |
| `xfce_appfinder_model_create_model_item` | NOT DONE | verify hidden history duplicates against C oracle |
| `xfce_appfinder_model_history_insert` | NOT DONE | verify strict duplicate semantics and row insertion |
| `xfce_appfinder_model_history_changed` | NOT DONE | mtime/delete semantics translated and tested; typed GFile event parity awaits shared FS monitor |
| `xfce_appfinder_model_history_monitor_stop` | DONE | monitorStop or monitor rebind after successful writes |
| `xfce_appfinder_model_history_monitor` | DONE | monitorStop or monitor rebind after successful writes |
| `xfce_appfinder_model_favorites_collect` | NOT DONE | verify file parse and model notifications |
| `xfce_appfinder_model_favorites_changed` | NOT DONE | mtime/delete semantics translated and tested; typed GFile event parity awaits shared FS monitor |
| `xfce_appfinder_model_favorites_monitor_stop` | DONE | monitorStop or monitor rebind after successful writes |
| `xfce_appfinder_model_favorites_monitor` | DONE | monitorStop or monitor rebind after successful writes |
| `xfce_appfinder_model_category_compare` | DONE | categoryCompare |
| `xfce_appfinder_model_ptr_array_find` | DONE | array membership via includes/find |
| `xfce_appfinder_model_collect_history` | DONE | collectHistory |
| `xfce_appfinder_model_collect_item` | NOT DONE | Garcon duplicate/category/visibility semantics |
| `xfce_appfinder_model_directory_changed` | NOT DONE | directory change notifications |
| `xfce_appfinder_model_collect_items` | NOT DONE | recursive Garcon menu and category ordering |
| `xfce_appfinder_model_collect_menu` | NOT DONE | real Garcon menu loader |
| `xfce_appfinder_model_menu_changed_remove` | DONE | menuChangedIdle retains matching desktop path rows and removes remaining old rows |
| `xfce_appfinder_model_menu_changed_idle` | DONE | same-path mutation, sorted insertion, retained history and category swap |
| `xfce_appfinder_model_menu_changed` | DONE | live Garcon subscribe, coalesced 1000ms timeout and dispose cancellation |
| `xfce_appfinder_model_rename_bookmarks_file` | DONE | XDG lookup, no-overwrite rename and diagnostic on conflict |
| `xfce_appfinder_model_collect_thread` | NOT DONE | worker collection ordering, file monitoring and startup |
| `xfce_appfinder_model_item_compare_frecency` | DONE | itemCompareFrecency, guint wrap and alphabetical fallback |
| `xfce_appfinder_model_frecency_collect` | DONE | frecencyCollect, GLib base-zero guint/guint64 conversion and newline records |
| `xfce_appfinder_model_frecency_free` | DONE | JS-owned Map entries |
| `xfce_appfinder_model_calculate_frecency` | DONE | calculateFrecency |
| `xfce_appfinder_model_update_frecency` | NOT DONE | exact persisted integer ordering, failures and model signals |
| `xfce_appfinder_model_get` | NOT DONE | worker singleton; service lifecycle |
| `xfce_appfinder_model_get_or_create` | NOT DONE | worker singleton; scale and multi-window shared model |
| `xfce_appfinder_model_get_categories` | DONE | getCategories |
| `xfce_appfinder_model_get_visible` | NOT DONE | fuzzy/regular matching and category fidelity |
| `xfce_appfinder_model_get_visible_command` | NOT DONE | fuzzy matching and case behavior |
| `xfce_appfinder_model_execute` | NOT DONE | launcher adapter, desktop actions, field codes and startup id |
| `xfce_appfinder_model_load_pixbuf` | NOT DONE | theme lookup, fallback, actual logical/physical size |
| `xfce_appfinder_model_save_command` | NOT DONE | history write errors and mtime/watch parity |
| `xfce_appfinder_model_get_icon_for_command` | NOT DONE | command hash lookup and icon fallback/scale |
| `xfce_appfinder_model_icon_theme_changed` | NOT DONE | per-scale live theme reload |
| `xfce_appfinder_model_generic_names_changed` | NOT DONE | model notifications and selection retention |
| `xfce_appfinder_model_clear_command_history` | NOT DONE | real file unlink and row notifications |
| `xfce_appfinder_model_clear_frecency_history` | NOT DONE | real file unlink and row notifications |
| `xfce_appfinder_model_favorite_toggle` | NOT DONE | real persistence, exact duplicate IDs and error handling |
| `xfce_appfinder_model_get_command_category` | DONE | commandCategory constant |
| `xfce_appfinder_model_get_favorites_category` | DONE | favoritesCategory constant |
| `xfce_appfinder_model_fuzzy_match` | NOT DONE | GLib PCRE regex semantics, Unicode boundaries |
| `xfce_appfinder_model_regular_match` | DONE | regularMatch |

## appfinder-preferences.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `xfce_appfinder_preferences_class_init` | NOT DONE | GtkBuilder lifecycle and transient window integration |
| `xfce_appfinder_preferences_init` | NOT DONE | glade widget tree and bindings; exact visual state |
| `xfce_appfinder_preferences_finalize` | NOT DONE | real dialog lifecycle |
| `xfce_appfinder_preferences_response` | NOT DONE | help URI, focus, transient WM |
| `xfce_appfinder_preferences_beside_sensitive` | DONE | AppfinderPreferencesView.update sensitivity |
| `xfce_appfinder_preferences_single_window_sensitive` | DONE | AppfinderPreferencesView.update sensitivity |
| `xfce_appfinder_preferences_hide_category_sensitive` | DONE | AppfinderPreferencesView.update sensitivity |
| `xfce_appfinder_preferences_clear_command_history` | NOT DONE | confirm text/button/icon and file behavior |
| `xfce_appfinder_preferences_clear_frecency_history` | NOT DONE | confirm text/button/icon and file behavior |
| `xfce_appfinder_preferences_action_save_foreach` | DONE | actionPopulate/actionSave ID order |
| `xfce_appfinder_preferences_action_save` | NOT DONE | xfconf real array writes |
| `xfce_appfinder_preferences_action_add` | NOT DONE | initial selection and row defaults |
| `xfce_appfinder_preferences_action_remove` | NOT DONE | confirm exact text and next selection |
| `xfce_appfinder_preferences_action_changed_func` | NOT DONE | row changes and typed properties |
| `xfce_appfinder_preferences_action_changed` | NOT DONE | signal timing and field synchronization |
| `xfce_appfinder_preferences_action_populate` | NOT DONE | real xfconf ID ordering |
| `xfce_appfinder_preferences_selection_changed` | NOT DONE | GtkSelection browse and field sensitivity |
| `xfce_appfinder_preferences_show` | NOT DONE | persistent/transient preferences window host |

## appfinder-window.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `xfce_appfinder_window_class_init` | NOT DONE | window state/unmap events in real WM |
| `xfce_appfinder_window_init` | NOT DONE | actual GTK widget tree and allocation parity |
| `xfce_appfinder_window_finalize` | NOT DONE | release all real window/model resources |
| `xfce_appfinder_window_focus_out` | NOT DONE | modal and popup WM focus semantics |
| `xfce_appfinder_window_unmap` | NOT DONE | real expanded geometry and pane persistence |
| `xfce_appfinder_window_key_press_event` | NOT DONE | modifier/keypad and GTK key propagation |
| `xfce_appfinder_window_window_state_event` | NOT DONE | collapsed mode maximize/fullscreen rejection |
| `xfce_appfinder_window_set_item_width` | NOT DONE | width/padding implemented; GTK cell renderers and font metrics |
| `xfce_appfinder_window_view_button_press_event` | NOT DONE | single-click/right-click/drag event parity |
| `xfce_appfinder_window_view_motion_notify_event` | NOT DONE | hover cursor on single-click mode |
| `xfce_appfinder_window_view` | NOT DONE | list/icon layout and drag/tooltip parity |
| `xfce_appfinder_window_view_get_selected` | NOT DONE | GTK selection state and stable paths |
| `xfce_appfinder_window_view_get_selected_path` | NOT DONE | GTK selection state and stable paths |
| `xfce_appfinder_window_popup_menu_toggle_favorite` | NOT DONE | URI ID and error semantics |
| `xfce_appfinder_window_popup_menu_execute` | NOT DONE | launch without close; model/launcher parity |
| `xfce_appfinder_window_popup_menu_edit` | NOT DONE | --xid and error dialog via real launcher |
| `xfce_appfinder_window_popup_menu_revert` | NOT DONE | real confirmation and error dialog |
| `xfce_appfinder_window_popup_menu_hide` | NOT DONE | XfceRc resource overlay and confirmation text |
| `xfce_appfinder_window_popup_menu_launch_action` | NOT DONE | desktop action and selected row/error semantics |
| `xfce_appfinder_window_popup_menu` | NOT DONE | exact GTK item tree, icons, focus and separators |
| `xfce_appfinder_window_update_image` | NOT DONE | 48px icon vs 32px find fallback, DPR, theme |
| `xfce_appfinder_window_set_padding` | NOT DONE | GTK allocation-dependent padding |
| `xfce_appfinder_window_completion_match_func` | NOT DONE | worker fuzzy results; toolkit custom matcher |
| `xfce_appfinder_window_entry_changed_idle` | NOT DONE | selection clearing and first match, scroll, error icon |
| `xfce_appfinder_window_entry_changed_idle_destroyed` | NOT DONE | coalesced worker idle signal lifecycle |
| `xfce_appfinder_window_entry_changed` | NOT DONE | coalesced worker idle signal lifecycle |
| `xfce_appfinder_window_entry_activate` | NOT DONE | selection/command activation and error behavior |
| `xfce_appfinder_window_pointer_is_grabbed` | NOT DONE | vgtk completion popup seat grab |
| `xfce_appfinder_window_entry_key_press_event` | NOT DONE | completion popup navigation, Tab and arrows |
| `xfce_appfinder_window_drag_begin` | NOT DONE | real URI drag icon and WM/GTK drag bridge |
| `xfce_appfinder_window_drag_data_get` | NOT DONE | real URI drag payload |
| `xfce_appfinder_window_treeview_key_press_event` | NOT DONE | correct GTK event propagation and category focus |
| `xfce_appfinder_window_execute_with_delay` | NOT DONE | Ctrl completion delayed execution |
| `xfce_appfinder_window_completion_match_selected` | NOT DONE | Ctrl selection and GTK event state |
| `xfce_appfinder_window_entry_icon_released` | DONE | toggleView |
| `xfce_appfinder_window_category_changed` | NOT DONE | selection and remembered category behavior |
| `xfce_appfinder_window_category_set_categories` | NOT DONE | actual Garcon and model change selection restoration |
| `xfce_appfinder_window_preferences` | NOT DONE | lazy action init and transient preferences |
| `xfce_appfinder_window_property_changed` | NOT DONE | all bindings, immediate selection and WM decoration |
| `xfce_appfinder_window_item_visible` | DONE | visibleItems delegates to model filter (matching parity tracked in model) |
| `xfce_appfinder_window_item_changed` | NOT DONE | launch sensitivity and selected icon |
| `xfce_appfinder_window_row_activated` | NOT DONE | single/double click activation and no duplicate launch |
| `xfce_appfinder_window_icon_theme_changed` | NOT DONE | actual Xsettings and monitor scale notifications |
| `xfce_appfinder_window_execute_command` | NOT DONE | GLib shell parsing 537/537 host oracle; variables/PCRE and live guest spawn semantics pending |
| `xfce_appfinder_window_launch_clicked` | DONE | launchClicked |
| `xfce_appfinder_window_execute` | NOT DONE | exact error/frecency/history handling |
| `xfce_appfinder_window_update_frecency` | NOT DONE | URI desktop basename and file error behavior |
| `xfce_appfinder_window_keep_open` | NOT DONE | suspend real focus-out while preferences visible |
| `xfce_appfinder_window_set_expanded` | NOT DONE | real window resize and completion prefix/selection |
| `xfce_appfinder_window_sort_items` | NOT DONE | GLib byte offset arithmetic and sort stability |
| `xfce_appfinder_window_sort_items_frecency` | DONE | window comparator uses guint subtraction converted to gint and sortItems fallback |
| `xfce_appfinder_parse_envp` | NOT DONE | upstream env assignment parser; last equals and literal-space offset; invalid GEnviron names and all-assignment edge cases pending |
| `xfce_appfinder_get_navigation_key` | DONE | navigationKey (audit Ctrl modifiers separately) |

## main.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `appfinder_refcount_debug_weak_notify` | DONE | C-only DEBUG object lifetime; no manual GObject refcounts in JS |
| `appfinder_refcount_debug_print` | DONE | C-only DEBUG object lifetime |
| `appfinder_refcount_debug_add` | DONE | C-only DEBUG object lifetime |
| `appfinder_refcount_debug_init` | DONE | C-only DEBUG object lifetime |
| `appfinder_refcount_debug_finalize` | DONE | C-only DEBUG object lifetime |
| `appfinder_window_destroyed` | NOT DONE | last-window lifetime, service owner and model cache |
| `appfinder_window_open` | NOT DONE | one/multiple window semantics, startup-id, toggle and hidden daemon |
| `main` | NOT DONE | early GOption help/version/error renderer matches eight real guest line captures; actual conditional CLI dispatch, Quit, disable-server, daemon and multi-window lifecycle pending |

## Headers, resources and build metadata

| Source | Status | Work |
| --- | --- | --- |
| `appfinder-actions.h` | NOT DONE | Check declarations, defaults and constants against corresponding translated interfaces. |
| `appfinder-category-model.h` | NOT DONE | Check declarations, defaults and constants against corresponding translated interfaces. |
| `appfinder-gdbus.h` | NOT DONE | Check declarations, defaults and constants against corresponding translated interfaces. |
| `appfinder-model.h` | NOT DONE | Check declarations, defaults and constants against corresponding translated interfaces. |
| `appfinder-preferences-ui.gresource.xml` | NOT DONE | Resource ownership and actual dialog translation. |
| `appfinder-preferences.glade` | NOT DONE | Translate every GtkBuilder object, child packing, property and signal; compare real dialog. |
| `appfinder-preferences.h` | NOT DONE | Check declarations, defaults and constants against corresponding translated interfaces. |
| `appfinder-private.h` | NOT DONE | Check declarations, defaults and constants against corresponding translated interfaces. |
| `appfinder-window.h` | NOT DONE | Check declarations, defaults and constants against corresponding translated interfaces. |
| `meson.build` | NOT DONE | JS staging and registration through native port build hooks; keep wasm fallback. |

## Gate status

Functions: 58 source-boundary DONE, 142 NOT DONE.
Exact appfinder/xfrun4 real-session initial pairs: 0/8 client and 0/8 frame, actual shortcuts at both DPRs in both engines. Latest matrix and successive real comparisons in PARITY.md.
Live boot integration: real opt-in hooks work, production default remains wasm.
