# Appfinder / xfrun4 upstream function audit

Pinned upstream: xfce4-appfinder 4.21.1, 1ce6be94d8bc0abdd8fd565a55133a1be90496b8.

Done denotes source logic translated at its owning JS boundary, not a real-session parity pass.
NOT DONE includes existing code that still lacks a required GTK, service or semantic behavior.
No function is declared visually exact until the real-session gate passes.
The order below is the upstream definition order. GTK GType macros are not callable functions.

## 2026-11-28: feature table for default on (.handoff/js-ports-default-on.md)

Bar item 1, from the 4.21.1 sources (main.c, appfinder-window.c,
appfinder-model.c, appfinder-actions.c, appfinder-preferences.c and .glade,
appfinder-gdbus.c). "wasm" is the unpatched program in the default session
(native-appfinder=0); "JS" is this port.

### Equivalent

| Feature | Upstream | JS |
|---|---|---|
| Alt+F3 expanded window, Alt+F2 / xfrun4 collapsed window, --collapsed | main.c, set_expanded | parseLaunch, worker openWindow, view setExpanded |
| Toggle view (entry icon, Down/Ctrl+N collapsed, Up/Ctrl+P expanded), saved width, height and collapsed height | entry_icon_released, entry_key_press_event, set_expanded, unmap | view toggleView/entryKeyPressEvent, worker set-expanded and configure |
| Typed commands: xfce_expand_variables ($NAME, ~, ~user), leading NAME=value environment words, g_shell_parse_argv, spawn into the guest | execute_command, parse_envp | expandVariables, parseEnvp, shellParseArgv, launcher.spawn (differential below) |
| Error icon and tooltip on a failed launch, g_printerr diagnostic, the window stays open | window_execute | execute(), entry-icon message, spawnLikeXfce error text |
| Command history file ~/.cache/xfce4/appfinder/history, saved when the action says so, Commands History category, completion source | save_command, collect_history | ModelFiles, worker; GLib-style descriptor transaction |
| Custom actions: prefix (%s, %S, %%) and regular expression (GRegex/PCRE2 with \0 to \99, \g<name>, \U \L \u \l \E), first match wins, save flag, defaults and migrations | appfinder-actions.c | appfinder-actions.ts, appfinder-regex.ts (24635/24635 against GLib) |
| Menu of desktop entries: categories, Favorites, Commands History, All Applications, NoDisplay/Hidden/ShowIn/TryExec visibility | collect_menu, item_new, category model | collectMenu, itemVisible, GuestGarcon pool |
| Search filter: substring on name, generic name, comment, keywords and command, fuzzy match, ranking by match position, frecency sort | get_visible, fuzzy_match, sort_items, sort_items_frecency | getVisible, fuzzyMatch, sortItems, GtkTreeModelSort order emulation |
| Launching a desktop entry: field codes, Terminal=true through xfce-open, Path, desktop actions | model_execute | modelExecute |
| Frecency file ~/.cache/xfce4/appfinder/frecency updated on every launch attempt | update_frecency | updateFrecency |
| Favorites file ~/.config/xfce4/appfinder/favorites, bookmarks migration | favorite_toggle, rename_bookmarks_file | favoriteToggle |
| Context menu: title, desktop actions, Add to/Remove From Favorites, Launch, Edit (xfce-desktop-item-edit), Revert, Hide, with their confirmation and error dialogs | popup_menu_* | popupMenuEntries, worker desktop-* cases |
| Keys: Escape, Ctrl+L, Ctrl+1/2, Ctrl+plus/minus/0, Return, Left/Right between panes, typing from the list into the entry | key_press_event, treeview_key_press_event | windowKeyAction, treeviewKeyAction |
| Collapsed completion popup and inline prefix, Ctrl+select runs the command, /disable-completion | entry completion | vgtk GtkEntryCompletion |
| List and icon view, item icon size, text beside icons, single-click execute, hand cursor, tooltips, drag of a row as text/uri-list | view, set_item_width, drag_* | createItemView, vgtk iconView, dragSourceSet |
| Mnemonics (_Preferences, La_unch, menu and dialog buttons, every preferences label) | glade use_underline, gtk_label_new_with_mnemonic | vgtk mnemonic labels |
| Preferences dialog: every glade widget, its xfconf binding and sensitivity rule, Custom Actions tab add/remove/edit with the exact xfconf writes, clear history and frecency confirmations, Help | appfinder-preferences.c, .glade | appfinder-preferences.view.ts, appfinder-preferences.ts |
| xfconf channel xfce4-appfinder: every property read or written (/actions/*, /last/*, view and behaviour settings) | all | preferences, actions, worker configure |
| D-Bus org.xfce.Appfinder: OpenWindow, ToggleWindow, Quit, name ownership | appfinder-gdbus.c | port.ts |
| Service lifecycle: --daemon, --toggle-window, /enable-service, /single-window, --disable-server, more than one window | main.c | port.ts closePolicy and nonUnique |
| CLI: --help, --help-all, --help-gtk, --version, option errors, --quit exit codes | main.c | cli descriptor, renderAppfinderCli |
| Close on focus lost, kept open while preferences or a dialog is up | focus_out, keep_open | view focus-out guard |
| Category pane: hide, remember last category, restore | category_changed, category_set_categories | categoryChanged, categorySetCategories |
| Directory visibility and edits | collect_items, directory_changed | GuestGarcon directory metadata and watch paths, appfinder collectItems |
| Live icon refresh on theme or scale change | icon_theme_changed | worker display subscription and view scoped-theme notification |
| Collapsed maximize/fullscreen refusal | window_state_event | WM WindowList fields and actual restore requests |
| History/favorites file monitor event kinds | history_changed, favorites_changed | GLib poll file monitor classification and mtime gates |

### Not equivalent

None at source level as of 2026-12-01. The rows below closed then:

| Feature | Upstream | JS |
|---|---|---|
| Preferences outliving a closed main window | preferences_show (one dialog per process, no transient parent; keep_open on the attached window) | port.ts keyed view 'preferences' (NativePortHost.openKeyedView, carried from terminal-dsh 1a4806eb), createPreferencesView, worker keep-open; ends with the process (gtk_main_quit paths) |
| List view row tooltips | gtk_tree_view_set_tooltip_column (COLUMN_TOOLTIP) | GtkTreeView tooltip-column, row title from the markup text (tooltipMarkupText) |

Real-session equivalence is the differential in the gate status below.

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
| `xfce_appfinder_actions_load` | DONE | int16 and int32 read as G_TYPE_INT, strict s and b, av-only /actions, migrations |
| `xfce_appfinder_actions_reload_idle` | DONE | reloadIdle |
| `xfce_appfinder_actions_reload_idle_destroyed` | DONE | reloadIdle clears pending timer |
| `xfce_appfinder_actions_save` | DONE | NULL strings written as "" (g_dbus_gvalue_to_gvariant); /actions av of i |
| `xfce_appfinder_actions_changed` | DONE | sscanf whitespace rules, reload idle on /actions, per-field updates |
| `xfce_appfinder_actions_expand_command` | DONE | expandCommand |
| `xfce_appfinder_actions_get` | DONE | single action object per worker |
| `xfce_appfinder_actions_get_unique_id` | DONE | getUniqueId |
| `xfce_appfinder_actions_execute` | DONE | appfinder-regex.ts: GRegex (PCRE2 10.44, UTF, UCP, NEWLINE_ANY) backtracking matcher; 24635/24635 corpus cases equal to host GLib 2.84 gregex.c on PCRE2 10.44 (tests/regex.test.cjs, regex-oracle.json); first match wins, expansion errors propagate as the GError |

## appfinder-category-model.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `xfce_appfinder_category_model_class_init` | DONE | icon-size is /category-icon-size (default SMALLER, 24 px), scale from the active monitor |
| `xfce_appfinder_category_model_init` | DONE | allApplications (All Applications, applications-other) |
| `xfce_appfinder_category_model_tree_model_init` | DONE | view categoryModel GtkListStore rows [id, NAME, ICON url]; separator row has id '' |
| `xfce_appfinder_category_model_get_property` | DONE | preference values |
| `xfce_appfinder_category_model_set_property` | DONE | size change refreshes icons |
| `xfce_appfinder_category_model_finalize` | DONE | JS ownership |
| `xfce_appfinder_category_model_get_flags` | DONE | list only |
| `xfce_appfinder_category_model_get_n_columns` | DONE | NAME, ICON, DIRECTORY (id; All Applications maps to no filter) |
| `xfce_appfinder_category_model_get_column_type` | DONE | strings and icon URLs |
| `xfce_appfinder_category_model_get_iter` | DONE | list store rows |
| `xfce_appfinder_category_model_get_path` | DONE | list store path |
| `xfce_appfinder_category_model_get_value` | DONE | name, load_pixbuf chain at category size, DIRECTORY null for All Applications |
| `xfce_appfinder_category_model_iter_next` | DONE | list order |
| `xfce_appfinder_category_model_iter_children` | DONE | list only |
| `xfce_appfinder_category_model_iter_has_child` | DONE | always FALSE |
| `xfce_appfinder_category_model_iter_n_children` | DONE | row count |
| `xfce_appfinder_category_model_iter_nth_child` | DONE | list only |
| `xfce_appfinder_category_model_iter_parent` | DONE | always FALSE |
| `xfce_appfinder_category_category_free` | DONE | JS ownership |
| `xfce_appfinder_category_model_new` | DONE | XfceAppfinderCategoryModel constructor |
| `xfce_appfinder_category_model_set_categories` | DONE | All Applications, Favorites, Commands History, separator, then get_categories reversed back to name order; Garcon directory set itself is limited by collect_items |
| `xfce_appfinder_category_model_row_separator_func` | DONE | rowSeparatorFunc |
| `xfce_appfinder_category_model_icon_theme_changed` | DONE | worker icon cache clear and refresh |
| `xfce_appfinder_category_model_find_category` | DONE | findCategory |

## appfinder-gdbus.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `appfinder_gdbus_method_call` | DONE | OpenWindow, ToggleWindow, Quit (prints "Forced to quit", closes the window) on org.xfce.Appfinder |
| `appfinder_gdbus_bus_acquired` | DONE | bus.exportObject with the introspection XML |
| `appfinder_gdbus_service` | DONE | bus.requestName; released on dispose |
| `appfinder_gdbus_action` | DONE | the CLI descriptor's --quit: NameHasOwner then Quit; no owner returns 1 silently like the C |

## appfinder-model.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `xfce_appfinder_model_class_init` | DONE | icon-size, scale-factor, sort-by-frecency (read once at collectThread, construct-only) and generic-names are preference values and the active monitor scale; categories-changed is window.categorySetCategories after each collection |
| `xfce_appfinder_model_init` | DONE | XfceAppfinderModel fields; the menu comes from services.garcon; no stamp or GObject state |
| `xfce_appfinder_model_tree_model_init` | DONE | the worker state rows plus the view's itemModel GtkListStore carry every column the view reads |
| `xfce_appfinder_model_get_property` | DONE | preference values are read directly |
| `xfce_appfinder_model_set_property` | DONE | icon-size and generic-names changes call refresh(), which re-resolves icons at the new size and recomputes titles and abstracts |
| `xfce_appfinder_model_finalize` | DONE | worker dispose: menu timer cancelled, ModelFiles monitors stopped, Garcon/icon/xfconf subscriptions released |
| `xfce_appfinder_model_get_flags` | DONE | LIST_ONLY rows; syncRows keeps iterators of rows that keep their position (moved rows are reinserted, GtkListStore has no reorder) |
| `xfce_appfinder_model_get_n_columns` | DONE | view itemModel holds id, TITLE, ICON, ABSTRACT, TOOLTIP, URI; COMMAND, FAVORITE and ACTION_ITEMS ride in the state row; FREQUENCY/RECENCY are read by the worker sort |
| `xfce_appfinder_model_get_column_type` | DONE | strings for text columns, icon URLs for ICON/ICON_LARGE/PIXBUF |
| `xfce_appfinder_model_get_iter` | DONE | GtkListStore list rows in filtered model order |
| `xfce_appfinder_model_get_path` | DONE | GtkListStore path of the row id |
| `xfce_appfinder_model_get_menu_item_name` | DONE | XfceAppfinderWindow.title: GenericName when /generic-names and present, else Name |
| `xfce_appfinder_model_get_value` | DONE | ABSTRACT itemAbstract (g_markup_escape_text incl. C0/C1 controls, &#8212; below SMALL); TOOLTIP itemTooltip (garcon prepends Categories and get_value reverses again, so file order); URI localFileUri; ICON/PIXBUF at item size, ICON_LARGE at 48 through the load_pixbuf chain |
| `xfce_appfinder_model_iter_next` | DONE | list store order |
| `xfce_appfinder_model_iter_children` | DONE | list only |
| `xfce_appfinder_model_iter_has_child` | DONE | list only, always FALSE |
| `xfce_appfinder_model_iter_n_children` | DONE | row count |
| `xfce_appfinder_model_iter_nth_child` | DONE | list only |
| `xfce_appfinder_model_iter_parent` | DONE | list only, always FALSE |
| `xfce_appfinder_model_categories_changed_idle` | DONE | one categorySetCategories per collection or reload replaces the HIGH_IDLE coalescing |
| `xfce_appfinder_model_categories_changed` | DONE | same; menuChangedIdle always swaps categories |
| `xfce_appfinder_model_collect_idle` | DONE | completeCollection (sort, items_hash in model order so later rows win) plus favoritesCollect flags |
| `xfce_appfinder_model_collect_idle_destroy` | DONE | no idle source |
| `xfce_appfinder_model_item_compare` | DONE | itemCompare |
| `xfce_appfinder_model_item_compare_command` | DONE | itemCompareCommand |
| `xfce_appfinder_model_item_compare_command_strict` | DONE | itemCompareCommandStrict |
| `xfce_appfinder_model_item_key` | DONE | itemKey |
| `xfce_appfinder_model_item_new` | DONE | itemVisible: Hidden, NoDisplay, OnlyShowIn/NotShowIn, TryExec then Exec argv[0] in PATH (resolvePrograms before each collection); items come from garcon's pool (GuestGarcon load pool option) |
| `xfce_appfinder_model_item_changed` | DONE | menuChangedIdle applies changed metadata to existing object |
| `xfce_appfinder_model_item_free` | DONE | JS-owned entries |
| `xfce_appfinder_model_history_remove_items` | DONE | historyRemoveItems |
| `xfce_appfinder_model_reset_frecency` | DONE | resetFrecency |
| `xfce_appfinder_model_file_get_mtime` | DONE | fileGetMtime converts guest milliseconds to GFile seconds and sentinel |
| `xfce_appfinder_model_create_model_item` | DONE | initial collection checks command equality against all collected rows but strict duplicates only against model->items (empty then), so duplicate history lines both load; runtime insertion skips strict duplicates |
| `xfce_appfinder_model_history_insert` | DONE | g_slist_insert_sorted position (first row with compare <= 0), items_hash replace |
| `xfce_appfinder_model_history_changed` | DONE | GPollFileMonitor (pinned GLib 2.86.0) CREATED/DELETED are dispatched directly; CHANGED and done hints ignored; original mtime and remove-items guard; event regression tests |
| `xfce_appfinder_model_history_monitor_stop` | DONE | monitorStop or monitor rebind after successful writes |
| `xfce_appfinder_model_history_monitor` | DONE | monitorStop or monitor rebind after successful writes |
| `xfce_appfinder_model_favorites_collect` | DONE | favoritesCollect, NUL-terminated newline records, empty lines skipped |
| `xfce_appfinder_model_favorites_changed` | DONE | typed poll monitor as history_changed; CREATED reloads on newer whole-second mtime; DELETED is ignored exactly as the C; regression tests |
| `xfce_appfinder_model_favorites_monitor_stop` | DONE | monitorStop or monitor rebind after successful writes |
| `xfce_appfinder_model_favorites_monitor` | DONE | monitorStop or monitor rebind after successful writes |
| `xfce_appfinder_model_category_compare` | DONE | categoryCompare |
| `xfce_appfinder_model_ptr_array_find` | DONE | array membership via includes/find |
| `xfce_appfinder_model_collect_history` | DONE | collectHistory |
| `xfce_appfinder_model_collect_item` | DONE | first-seen desktop id creates the row with the current first-level category, later menus add categories; entries without Name or Exec are skipped as garcon_menu_item_new returns NULL |
| `xfce_appfinder_model_directory_changed` | DONE | GuestGarcon subscribes to XDG desktop-directories and reloads the model on observed changes; subscription and disposal tested; polling remains the platform monitor mechanism |
| `xfce_appfinder_model_collect_items` | DONE | Garcon pool independent of layout, directory metadata and visibility, pool items before submenus, first visible directory category, post-order category prepend; unit tests |
| `xfce_appfinder_model_collect_menu` | DONE | collectMenu with a fresh desktop id map, sorted categories |
| `xfce_appfinder_model_menu_changed_remove` | DONE | menuChangedIdle retains matching desktop path rows and removes remaining old rows |
| `xfce_appfinder_model_menu_changed_idle` | DONE | same-path mutation, sorted insertion, retained history and category swap |
| `xfce_appfinder_model_menu_changed` | DONE | live Garcon subscribe, coalesced 1000ms timeout and dispose cancellation |
| `xfce_appfinder_model_rename_bookmarks_file` | DONE | XDG lookup, no-overwrite rename and diagnostic on conflict |
| `xfce_appfinder_model_collect_thread` | DONE | worker collectMenu then ModelFiles.collectThread: history, bookmarks rename, favorites, frecency, frecency or name sort; reload subscription after |
| `xfce_appfinder_model_item_compare_frecency` | DONE | itemCompareFrecency, guint wrap and alphabetical fallback |
| `xfce_appfinder_model_frecency_collect` | DONE | frecencyCollect, GLib base-zero guint/guint64 conversion and newline records |
| `xfce_appfinder_model_frecency_free` | DONE | JS-owned Map entries |
| `xfce_appfinder_model_calculate_frecency` | DONE | calculateFrecency |
| `xfce_appfinder_model_update_frecency` | DONE | model order, first matching id, "%s:%u:%llu\n", guint wrap, written even when the id is absent, write errors ignored |
| `xfce_appfinder_model_get` | DONE | one model per instance worker; the C shares one model between the windows of one process, which only saves a reload here |
| `xfce_appfinder_model_get_or_create` | DONE | same; sort-by-frecency and scale read at collection |
| `xfce_appfinder_model_get_categories` | DONE | getCategories |
| `xfce_appfinder_model_get_visible` | DONE | category or Favorites, regular substring on key_basic/key_extended, fuzzy on key_basic; command rows only in Commands History, fuzzy on the raw entry text |
| `xfce_appfinder_model_get_visible_command` | DONE | not_visible rows excluded, fuzzy on the raw entry text |
| `xfce_appfinder_model_execute` | DONE | modelExecute: field codes, unescape, g_shell_parse_argv, xfce-open/exo-open terminal prefix, Path test with the upstream warning, action by display Name, spawned into the guest |
| `xfce_appfinder_model_load_pixbuf` | DONE | worker lookup(): icon, extension stripped, XDG data pixmaps/<name>, applications-other, size times scale |
| `xfce_appfinder_model_save_command` | DONE | cache mkdir literal; GFile contents uses actual guest descriptor for fchmod, partial write/EINTR, conditional fsync, close, rename and best-effort directory sync; phase/errno/actual temp path diagnostics and collision-safe cleanup tested; real-session gate pending |
| `xfce_appfinder_model_get_icon_for_command` | DONE | items_hash exact command lookup; desktop icon at 48, command rows system-run-symbolic |
| `xfce_appfinder_model_icon_theme_changed` | DONE | icons.subscribe clears the scale-keyed cache and refreshes |
| `xfce_appfinder_model_generic_names_changed` | DONE | refresh recomputes titles and abstracts; tooltip keeps Name |
| `xfce_appfinder_model_clear_command_history` | DONE | history_remove_items no-op while history_mtime is 0, then unlink of the cache save location, errors ignored |
| `xfce_appfinder_model_clear_frecency_history` | DONE | reset plus unlink, errors ignored |
| `xfce_appfinder_model_favorite_toggle` | DONE | hash toggle, only the first matching row flips, favorites written in model order to XDG_CONFIG_HOME, monitor rebound on success |
| `xfce_appfinder_model_get_command_category` | DONE | commandCategory constant |
| `xfce_appfinder_model_get_favorites_category` | DONE | favoritesCategory constant |
| `xfce_appfinder_model_fuzzy_match` | DONE | patterns per code point split; metacharacter-free tokens evaluated directly (PCRE2 caseless simple folding, NEWLINE_ANY gap), others through appfinder-regex; 6000 random cases match host GLib g_regex_match_simple |
| `xfce_appfinder_model_regular_match` | DONE | regularMatch |

## appfinder-preferences.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `xfce_appfinder_preferences_class_init` | DONE | AppfinderPreferencesView class, no GType |
| `xfce_appfinder_preferences_init` | DONE | constructor and init: glade order, bound settings, populate, then select the first row without moving the cursor; mnemonic labels and mnemonic_widget targets from the glade |
| `xfce_appfinder_preferences_finalize` | DONE | dispose |
| `xfce_appfinder_preferences_response` | DONE | Help to preferences-help (libxfce4ui question dialog, help.rc auto-online, docs.xfce.org help.php URI, xfce-open --launch WebBrowser); every other response closes and refocuses the main entry |
| `xfce_appfinder_preferences_beside_sensitive` | DONE | AppfinderPreferencesView.update sensitivity |
| `xfce_appfinder_preferences_single_window_sensitive` | DONE | AppfinderPreferencesView.update sensitivity |
| `xfce_appfinder_preferences_hide_category_sensitive` | DONE | AppfinderPreferencesView.update sensitivity |
| `xfce_appfinder_preferences_clear_command_history` | DONE | xfce_dialog_confirm text, dialog-question, Cancel and C_lear with edit-clear-symbolic, then clear-history |
| `xfce_appfinder_preferences_clear_frecency_history` | DONE | same, then clear-frecency |
| `xfce_appfinder_preferences_action_save_foreach` | DONE | actionPopulate/actionSave ID order |
| `xfce_appfinder_preferences_action_save` | DONE | actionSave plus worker blockActions; /actions av of i |
| `xfce_appfinder_preferences_action_add` | DONE | unique ID from actions.getUniqueId, reset /actions/action-N recursive, append a NULL row, select, save /actions |
| `xfce_appfinder_preferences_action_remove` | DONE | confirm text uses name, else pattern, else "(null)"; GTK row_deleted cursor rule for the next selection |
| `xfce_appfinder_preferences_action_changed_func` | DONE | first row with the ID, string values only |
| `xfce_appfinder_preferences_action_changed` | DONE | /actions repopulates; sscanf-style /actions/action-N/{pattern,name} match |
| `xfce_appfinder_preferences_action_populate` | DONE | /actions order, selected ID restored, cursor cleared |
| `xfce_appfinder_preferences_selection_changed` | DONE | bindings dropped and rebound, fields sensitive when an ID is selected |
| `xfce_appfinder_preferences_show` | DONE | 2026-12-01: keyed toplevel view per process, presented on later calls, outlives the main window while the service runs. Earlier note: | the dialog closes with the main window view; in C it outlives it while the service runs and reattaches to the next window (preferences_show :695-701), which needs keyed-view API 1a4806eb (terminal-dsh; unlanded, must preserve dynamic closePolicy); caller preflight in DEPENDENCY_PREFLIGHT.md |

## appfinder-window.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `xfce_appfinder_window_class_init` | DONE | unmap, key_press_event and window_state_event counterparts below |
| `xfce_appfinder_window_init` | DONE | 2026-12-01: list view tooltip-column 4 on GtkTreeView. Earlier note: | widget tree, mnemonics, completion wiring, drag source and set_padding implemented; list view tooltip column requires canonical GtkTreeView tooltip-column atop unlanded Task Manager row API 20337e45; caller preflight in DEPENDENCY_PREFLIGHT.md |
| `xfce_appfinder_window_finalize` | DONE | AppfinderView.dispose clears the completion timer, menu, dialogs, window and stores; worker teardown unchanged |
| `xfce_appfinder_window_focus_out` | DONE | /close-on-focus-lost read live; held off while preferences, the popup menu or a confirm/error dialog is up (keep_open and GTK modal grabs) |
| `xfce_appfinder_window_unmap` | DONE | port beforeClose sends width and height whatever the window state, collapsed windows store last_window_height (or the value read at init), and /last/pane-position is written at every unmap |
| `xfce_appfinder_window_key_press_event` | DONE | capture-phase keydown on the window element (GTK runs the toplevel handler first), skipped while the completion grab is held; keyvals via broadway.js translation (Ctrl+KP_Add is GDK_KEY_k, Ctrl+= is equal, so neither acts); Ctrl+0 sets DEFAULT_ITEM; windowKeyAction tested |
| `xfce_appfinder_window_window_state_event` | DONE | actual WM WindowList fullscreen/maximize fields and unfullscreen/unmaximize requests; collapsed restore/resize and expanded acceptance tested |
| `xfce_appfinder_window_set_item_width` | DONE | widths 60/72/80/96/96/168/160, padding, beside doubles, ellipsize, and the renderer alignment GTK sets per orientation (pixbuf-xalign/yalign, text alignment) |
| `xfce_appfinder_window_view_button_press_event` | DONE | right press selects the row under the pointer (getPathAtPos on both views) then popup_menu; primary press sets the list cursor as GtkTreeView's gesture does |
| `xfce_appfinder_window_view_motion_notify_event` | DONE | GDK_HAND2 through gdkWindowSetCursor over rows in single-click mode, hover_path kept across view rebuilds |
| `xfce_appfinder_window_view` | DONE | createItemView: icon view tooltip column, row spacing, single-click-activate; tree view activate-on-single-click; drag source; rebuild drops the selection |
| `xfce_appfinder_window_view_get_selected` | DONE | selectedId over getSelectedPaths for both views |
| `xfce_appfinder_window_view_get_selected_path` | DONE | selectedIndex |
| `xfce_appfinder_window_popup_menu_toggle_favorite` | DONE | 'favorite' to worker; desktop id is the path basename; failure printed as "failed to save favorites" |
| `xfce_appfinder_window_popup_menu_execute` | DONE | 'activate' with keepOpen (execute with close_on_succeed FALSE) |
| `xfce_appfinder_window_popup_menu_edit` | DONE | worker spawns shellParseArgv("xfce-desktop-item-edit --xid=0x0 '<uri>'") (no GDK_WINDOWING_X11 in the wasm GTK); failure shows "Failed to launch desktop item editor" with the launcher error message as secondary text (tested) |
| `xfce_appfinder_window_popup_menu_revert` | DONE | xfce_dialog_confirm text and buttons, unlink of the file under the save location, "Failed to remove desktop file" on error; the C unlinks the still percent-encoded uri+7, so file names with escaped characters fail there and succeed here |
| `xfce_appfinder_window_popup_menu_hide` | DONE | confirm text and _Hide button, Hidden=true written to the save location copy; XfceRc rewrites the merged file in its own key order where hideDesktopEntry edits the one source file (same keys and values) |
| `xfce_appfinder_window_popup_menu_launch_action` | DONE | launchAction: modelExecute with the action, no frecency, no error icon, window stays; action found by display Name like garcon_menu_item_get_action |
| `xfce_appfinder_window_popup_menu` | DONE | item tree, mnemonic labels, icons, sensitivity and GtkSeparatorMenuItem separators; popup at the pointer, also for the keyboard |
| `xfce_appfinder_window_update_image` | DONE | 48 px item icon, 32 px edit-find-symbolic with nothing selected, previous image kept for command rows (worker lastImage) |
| `xfce_appfinder_window_set_padding` | DONE | setPadding after the first show: margin-top = max(0, (48 - entry height) / 2) on the entry, from its allocated height |
| `xfce_appfinder_window_completion_match_func` | DONE | GtkEntryCompletion setMatchFunc over the worker's get_visible_command rows |
| `xfce_appfinder_window_entry_changed_idle` | DONE | expanded: refilter, scroll to top, first row or unselect on empty filter; collapsed: launch sensitivity, error icon cleared, command icon |
| `xfce_appfinder_window_entry_changed_idle_destroyed` | DONE | no idle id in JS; each 'search' message refreshes in order, same final state |
| `xfce_appfinder_window_entry_changed` | DONE | entryChanged sends 'search' per change |
| `xfce_appfinder_window_entry_activate` | DONE | expanded: execute only with a selection; collapsed: only when Launch is sensitive; pops the completion down like gtk_entry_completion_key_press on Return |
| `xfce_appfinder_window_pointer_is_grabbed` | DONE | completion.hasGrab() |
| `xfce_appfinder_window_entry_key_press_event` | DONE | Tab while grabbed, collapsed Down/Ctrl+N expands unless grabbed, expanded Down moves into the list, Up/Ctrl+P collapses; grabbed keys go to the vgtk completion's GTK navigation |
| `xfce_appfinder_window_drag_begin` | DONE | dragSetIconSurface with the large icon of the selected row, or dialog-error-symbolic at 32 px |
| `xfce_appfinder_window_drag_data_get` | DONE | text/uri-list of the selected row URI (CRLF), as xfdesktop reads it |
| `xfce_appfinder_window_treeview_key_press_event` | DONE | treeviewKeyAction tested: modifiers and Right pass, Left focuses the sidepane if shown, Down/Up move set_cursor from the selected row, Up on row 0 focuses the entry and passes, everything else focuses the entry and replays the key there (entry handler, Return activates, characters inserted, other keys keep their browser default on the entry); sidepane Right focuses the view. stopImmediatePropagation keeps vgtk's own tree keys from running twice |
| `xfce_appfinder_window_execute_with_delay` | DONE | setTimeout 0 then launchClicked after the entry text is set |
| `xfce_appfinder_window_completion_match_selected` | DONE | match-selected with the event modifier state; Ctrl sets the command and executes after a delay |
| `xfce_appfinder_window_entry_icon_released` | DONE | toggleView |
| `xfce_appfinder_window_category_changed` | DONE | categoryChanged stores /last/category only when the category changes and no longer reselects the first row (refilter keeps a visible selection); tested |
| `xfce_appfinder_window_category_set_categories` | DONE | reload keeps the selected category, a new window restores /last/category when remembered, empty category lists skipped, category_changed effects (refilter, store) on a change |
| `xfce_appfinder_window_preferences` | DONE | Preferences button sends 'preferences'; worker preloads actions then shows the dialog |
| `xfce_appfinder_window_property_changed` | DONE | every bound property; /hide-category-pane moves to row 0 through category_changed; /sort-by-frecency read once per window as the sort func is |
| `xfce_appfinder_window_item_visible` | DONE | visibleItems delegates to model filter (matching parity tracked in model) |
| `xfce_appfinder_window_item_changed` | DONE | launch sensitivity from the selection, image as update_image |
| `xfce_appfinder_window_row_activated` | DONE | row-activated/item-activated click Launch only when it is sensitive; single click via activate-on-single-click/single-click-activate, double click otherwise, no duplicate launch |
| `xfce_appfinder_window_icon_theme_changed` | DONE | worker refreshes icon cache on icon theme and display scale changes; view forwards replacements of its own process-scoped theme stylesheet, including prefer-dark; worker regression test, live gate pending |
| `xfce_appfinder_window_execute_command` | DONE | expandVariables (xfce_expand_variables), parseEnvp, g_shell_parse_argv (537/537 host oracle), launcher.spawn into the guest; spawn errors become "Failed to execute child process" with musl strerror (spawnLikeXfce); live differential tests/differential.mjs |
| `xfce_appfinder_window_launch_clicked` | DONE | launchClicked |
| `xfce_appfinder_window_execute` | DONE | execute(canLaunch): only_custom_cmd set when Launch is insensitive in expanded mode, desktop rows through modelExecute then update_frecency, command rows via execute_command without saving, entry text saved when the action says so, entry icon and tooltip left alone under only_custom_cmd, g_printerr text on the console, close on success unless the popup's Launch |
| `xfce_appfinder_window_update_frecency` | DONE | basename of the row URI path to files.updateFrecency, after the attempt whatever its result |
| `xfce_appfinder_window_keep_open` | DONE | focus-out ignored while the preferences view exists; its close refocuses the window |
| `xfce_appfinder_window_set_expanded` | DONE | view: collapse captures the window height (last_window_height), delete_selection while the completion is attached, clears the error icon, then applyState resizes to (width, last height or 80), toggles the pane, go-up/go-down icon and completion, and runs insert_prefix when collapsing with text; worker re-runs entry_changed_idle |
| `xfce_appfinder_window_sort_items` | DONE | sortItems with byte offsets and gint wrap; the GtkTreeModelSort it feeds is emulated (resetView, refilter, insertSorted, sortChanged) so tie order follows GTK's history, tested |
| `xfce_appfinder_window_sort_items_frecency` | DONE | window comparator uses guint subtraction converted to gint and sortItems fallback |
| `xfce_appfinder_parse_envp` | DONE | byte offsets, spaces between assignment words not counted (the C quirk), env overlay; a name containing "=" makes g_environ_setenv fail in the C, which the platform launcher cannot reproduce (child env replaced) |
| `xfce_appfinder_get_navigation_key` | DONE | navigationKey (audit Ctrl modifiers separately) |

## main.c

| Upstream function | Status | Translation or remaining work |
| --- | --- | --- |
| `appfinder_refcount_debug_weak_notify` | DONE | C-only DEBUG object lifetime; no manual GObject refcounts in JS |
| `appfinder_refcount_debug_print` | DONE | C-only DEBUG object lifetime |
| `appfinder_refcount_debug_add` | DONE | C-only DEBUG object lifetime |
| `appfinder_refcount_debug_init` | DONE | C-only DEBUG object lifetime |
| `appfinder_refcount_debug_finalize` | DONE | C-only DEBUG object lifetime |
| `appfinder_window_destroyed` | DONE | the service instance's closePolicy is keep-running while /enable-service is on and dispose when it is off (gtk_main_quit), extra windows always dispose; the shared model cache is one worker per instance |
| `appfinder_window_open` | DONE | with a window open and /enable-service and /single-window on, the service presents or toggles it; otherwise the descriptor nonUnique predicate gives the launch its own instance and window |
| `main` | DONE | --help, --help-all, --help-gtk, --version, option errors and --quit run as a native CLI; --collapsed, xfrun4, --toggle-window and --daemon route to the service; --disable-server opens a non-unique instance that never owns the name; Quit closes the windows, while the C process also exits (the JS service stays registered without a window) |

## Headers, resources and build metadata

| Source | Status | Work |
| --- | --- | --- |
| `appfinder-actions.h` | DONE | action type enum (Prefix 0, Regex 1) and execute/get_unique_id signatures in appfinder-actions.ts |
| `appfinder-category-model.h` | DONE | NAME, ICON, DIRECTORY columns and the find/set API in appfinder-category-model.ts and the view list store |
| `appfinder-gdbus.h` | DONE | service org.xfce.Appfinder, path /org/xfce/Appfinder, OpenWindow/ToggleWindow/Quit in port.ts |
| `appfinder-model.h` | DONE | icon sizes 16/24/32/48/64/96/128 (iconSizes), model columns carried by the state rows and list store |
| `appfinder-preferences-ui.gresource.xml` | DONE | no runtime resource; the glade dialog is built in code |
| `appfinder-preferences.glade` | DONE | every object, label, tooltip, default, mnemonic and response translated in appfinder-preferences.view.ts |
| `appfinder-preferences.h` | DONE | show and the preferences view API |
| `appfinder-private.h` | DONE | icon names in appfinder-window-ui.ts iconNames; IS_STRING as truthy text checks; window hints and appfinder_window_open belong to main.c (owner) |
| `appfinder-window.h` | DONE | keep_open and set_expanded have view counterparts (focus-out guard, AppfinderView.setExpanded plus worker set-expanded) |
| `meson.build` | DONE | tooling/stage-native.mjs stages src/xfce/appfinder into the native port worker; the wasm program stays the fallback behind native-appfinder=0 |

## Gate status

Audit rows (including header/resource rows): 210 source-boundary DONE, 0 NOT DONE (2026-12-01).

2026-11-29 rebase onto 2f70b119: 76 appfinder unit tests and 5 GuestGarcon
unit tests pass; desktop TypeScript check passes. Chromium 2x close poll
now allows 45 seconds; the live differential and all flip gates still need
a fresh run. No release or master landing.
Exact appfinder/xfrun4 real-session initial pairs: 0/8 client and 0/8 frame, actual shortcuts at both DPRs in both engines. Latest matrix and successive real comparisons in PARITY.md.
Live boot integration: real opt-in hooks work. This branch selects appfinder by default; live master has not flipped it.

2026-11-30: 78/78 appfinder units; 11/11 GuestFS and standalone FS tests; DOM TypeScript passes. Fullscreen refusal and GIO file-monitor semantics are implemented; atomic-write error coverage extended, with remaining open-descriptor semantics explicitly named. No real-session gate yet.

2026-11-30 continuation: the GFile contents transaction supersedes the earlier pathname-only chmod/sync page operations with the existing VKFILES descriptor ABI. Standalone real-kernel and RPC error tests pass 10/10; fresh appfinder 78/78 and GuestGarcon 5/5; protected full build passes, native candidate 33b868726add49b2. Browser differential now verifies real quoted argv and a launched process writing printenv output (guest procfs has no environ entry), plus readable history/frecency files. Chromium 2x real differential: 0 differences (7 command scenarios, actual argv and FOO=bar output, expanded launch, four history records byte-exact, normalized frecency and xfconf, exact error diagnostics). Both full and lite protected builds pass. Other matrix cells and the release gates remain pending.

Additional WM client/window picker regressions: 5/5 passed (real fullscreen state and unfullscreen RPC). Corrected C2 evidence: .parity/appfinder-regate-20261130/c2-probes/Chromium-2x{,-diff}.json. The earlier run with /proc/<pid>/environ was invalid because guest procfs does not implement that entry; it was replaced by a real printenv child output probe, not waived.

Nov 30 gate continuation: protected full/lite candidate 33b868726add49b2
passed both real 2x WM smokes (Chromium and headed Firefox, including
Thunar geometry, transient dialogs, maximize/restore, final no-error check).
C1 differential is RED: variable-expansion step did not close or expose a
new process by its 15s deadline, although the final four history records
match byte-for-byte (including that command). Evidence:
.parity/appfinder-regate-20261130/remaining-matrix/Chromium-1x{,-diff}.json
and diff-c1.log. No timing waiver. Harness now records elapsed time,
window/input state on a failed close and final process census.
The later atomic writer EINTR/errno fix 0f21bc93 passes 11/11 filesystem
tests and DOM tsc; the earlier candidate is not a final-build regate.
The F1/F2 sequence was stopped before completion on that superseded
candidate; do not count partial runs as passes. The two shared API rows
remain blocked; full release gates still pending.

2026-12-01 (Claude stream): rebased onto 20306465; appfinder added to
defaultNativePorts. Preferences dialog and list view tooltips closed (rows
above). 79/79 appfinder units, nativePorts 39/39, vgtk 292 pass 0 fail
2 skipped, DOM tsc clean. The differential now also compares the launched
process tree and two keyboard navigation sequences (collapsed Down, Ctrl+1,
Ctrl+plus, Ctrl+2; Down, Left, Down, Down, Right, Return). Matrix results
are in .parity/appfinder-release/m2.
