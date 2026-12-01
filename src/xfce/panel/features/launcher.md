# Launcher plugin features

Upstream: xfce4-panel e801d6e2 plugins/launcher/launcher.c, launcher-dialog.c,
common/resources/launcher-dialog.glade, launcher.desktop.in.in. Paths below
are relative to src/xfce/panel. Tests: launcher.test.mjs (L) and
launcher-exec.test.mjs (E).

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| plugin module "launcher", name "Launcher", comment "Program launcher with optional menu", icon org.xfce.panel.launcher, internal | launcher.desktop.in.in:2 | panel-module.ts, plugin-properties.view.ts:pluginTitles | works | none in this area |
| xfconf `items` (string array, basenames or URIs) | launcher.c:297, launcher.c:456 | plugins/launcher/launcher.ts:LauncherPlugin.getItemsProperty, setProperty | works | L "items_load keeps config files..." |
| xfconf `disable-tooltips` (bool, FALSE) | launcher.c:304 | launcher.ts:LauncherPlugin.setProperty, launcher.view.ts:LauncherView.build | works | L "removing a property resets it..." |
| xfconf `move-first` (bool, FALSE) | launcher.c:311 | launcher.ts:LauncherPlugin.menuItemActivate | works | L "move-first reorders in memory only..." |
| xfconf `show-label` (bool, FALSE) | launcher.c:318 | launcher.view.ts:LauncherView.build | works | L "removing a property resets it..." |
| xfconf `arrow-position` (uint 0-5, 0 default) | launcher.c:325 | launcher.ts:defaultArrowType, launcher.view.ts:LauncherView.build | works | L "launcher_plugin_default_arrow_type..." |
| removed xfconf value resets to the property default, items stays | xfconf-binding.c:376 | launcher.ts:LauncherPlugin.updateProperties | works | L "removing a property resets it..." |
| file read: ~/.config/xfce4/panel/launcher-N/*.desktop | launcher.c:1030, launcher.c:653 | launcher.ts:LauncherPlugin.configDirectory, itemLoad | works | L "items_load keeps config files..." |
| file written: duplicate of an outside .desktop with X-XFCE-Source, other locales and comments dropped | launcher.c:543 | launcher.ts:LauncherPlugin.itemDuplicate | works | L "items_load keeps config files..." |
| desktop id from the applications menu pool, duplicated | launcher.c:757, launcher.c:2712 | launcher.ts:LauncherPlugin.itemsLoad, garconMenuPool | works | L "items_load keeps config files..." |
| unresolved desktop id dropped from the config | launcher.c:760 | launcher.ts:LauncherPlugin.pending | deviation: kept in the list | L "items_load keeps config files..." |
| file deleted: config files of items that left the list | launcher.c:688 | launcher.ts:LauncherPlugin.itemsDeleteConfigs | works | L "items_load deletes configs..." |
| delayed save of items (1 s) after a migration or monitor change | launcher.c:1222 | launcher.ts:LauncherPlugin.saveDelayed, flushSave | works | L "items_load keeps config files..." |
| config directory monitor: created file added, changed file reloaded, deleted file removed | launcher.c:910 | launcher.ts:LauncherPlugin.monitorChanged, fileChanged | works | L "file monitor adds, reloads and drops..." |
| plugin removed from the panel deletes its files and directory | launcher.c:1138 | launcher.ts:LauncherPlugin.removed, panel.worker.ts remove-items | works (directory unlink on the guest kernel unverified) | L "launcher_plugin_removed deletes..." |
| plugin arguments become the initial items (xfce4-panel --add=launcher FILE...) | launcher.c:1047 | panel-mutations.ts:addItem | works | none in this area |
| button icon of the first item, fallback org.xfce.panel.launcher, absolute icon files | launcher.c:1782 | launcher.ts:LauncherPlugin.snapshot, launcher.view.ts:LauncherView.build | works | L "items_load keeps config files..." |
| show-label: item name or "No items", rotated 270 in vertical mode | launcher.c:1808 | launcher.view.ts:LauncherView.build | works | not unit tested (view) |
| button tooltip: bold name and comment with the item icon | launcher.c:2012, launcher.c:2402 | launcher-exec.ts:buttonQueryTooltip, itemQueryTooltip; launcher.view.ts:LauncherView.build | works | wave2-tooltips "launcher_plugin_button_query_tooltip..."; vgtk tooltipQuery |
| click (button 1 release inside the button) launches the first item | launcher.c:1971 | launcher.view.ts:LauncherView.connectButton, launcher.ts:LauncherPlugin.buttonRelease | works | L "a failed spawn shows..." |
| middle click: clipboard text read, nothing run | launcher.c:2544 | launcher.ts:LauncherPlugin.itemExecFromClipboard | works | L "move-first reorders..." |
| Exec field codes %f %F %u %U %i %c %k %%, Terminal=true prefix xfce-open or exo-open | xfce-miscutils.c:498 | launcher-exec.ts:expandFieldCodes, launcher.ts:LauncherPlugin.terminalOpener | works | E "xfce_expand_desktop_entry_field_codes" |
| Exec parsed like g_shell_parse_argv, Path as working directory when it exists | launcher.c:2478, xfce-spawn.c:396 | launcher-exec.ts:shellParseArgv, launcher.ts:LauncherPlugin.spawn | works | E "g_shell_parse_argv quoting rules" |
| Type=Link items run xfce-open 'URL' | garcon-menu-item.c:769 | launcher.ts:garconItemFromText | works | L "garcon_menu_item_new needs Name and Exec or URL" |
| error dialog "Failed to execute command "%s"." | launcher.c:2493 | launcher.ts:LauncherPlugin.spawn, launcher-dialog.view.ts:showErrorDialog | works | L "a failed spawn shows..." |
| startup notification (StartupNotify, X-KDE-StartupNotify) | launcher.c:2484 | launcher.ts:garconItemFromText (read, unused) | excluded: Broadway libxfce4ui is built with -Dstartup-notification=disabled | L "garcon_menu_item_new needs..." |
| arrow button with menu of further items for 2 or more items | launcher.c:2244, launcher.c:1576 | launcher.view.ts:LauncherView.build, menuConstruct | works | not unit tested (view) |
| arrow positions default (east/south, RTL west/north), north, west, east, south, inside button | launcher.c:1374, launcher.c:1398 | launcher.ts:defaultArrowType, launcher.view.ts:LauncherView.build | works | L "launcher_plugin_default_arrow_type..." |
| arrow inside button: press opens the menu, corner arrow drawn | launcher.c:1950, launcher.c:2175 | launcher.view.ts:LauncherView.connectButton, buttonDraw | works (glyph, not theme arrow asset) | not unit tested (view) |
| press and hold (225 ms) opens the menu | launcher.c:1955 | launcher.view.ts:LauncherView.connectButton | works | not unit tested (view) |
| menu order reversed when the menu opens upward; "Unnamed Item" label | launcher.c:1614, launcher.c:1643 | launcher.view.ts:LauncherView.menuConstruct | works | not unit tested (view) |
| menu item click launches; move-first moves it to the button (memory only) | launcher.c:1474 | launcher.ts:LauncherPlugin.menuItemActivate | works | L "move-first reorders..." |
| menu item tooltips unless disable-tooltips | launcher.c:1631 | launcher.view.ts:LauncherView.menuConstruct, launcher-exec.ts:itemQueryTooltip | works | wave2-tooltips "launcher_plugin_item_query_tooltip..." |
| drop files or URIs on the button runs the first item with them, one run per URI without %F/%U | launcher.c:2034, launcher.c:2505 | launcher.view.ts:LauncherView.connectButton, launcher.ts:LauncherPlugin.drop | works | L "item_exec expands field codes..." |
| drop targets text/uri-list, STRING, UTF8_STRING, text/plain; Control blocks the drop | launcher.c:266, launcher.c:2071 | launcher-exec.ts:supportedDrop, uriListExtract | works (browsers offer only text/uri-list and text/plain) | E "launcher_plugin_uri_list_extract and supported_drop" |
| drag over the arrow opens the menu, drop on a menu item runs that item | launcher.c:2277, launcher.c:1523 | launcher.view.ts:LauncherView.arrowDragMotion, menuConstruct | works | not unit tested (view) |
| desktop actions of the first item in the right-click menu, destroyed on the next update | launcher.c:1866, launcher.c:1885 | launcher.ts:LauncherPlugin.buttonUpdateActionMenu, actionActivate, panel.view.ts:pluginMenu | works | L "desktop actions toggle..." |
| D-Bus remote event "popup" (2 or more items, menu hidden) | launcher.c:1179 | panel.worker.ts:remoteEvent, launcher.view.ts:LauncherView.remotePopup | works | none in this area |
| D-Bus remote event "disable-tooltips" (boolean) | launcher.c:1188 | panel.worker.ts:remoteEvent | works | none in this area |
| right-click "Properties" opens the Launcher dialog, one per plugin | launcher.c:1025, panel-utils.c:83 | panel.view.ts:openProperties, launcher-dialog.view.ts:LauncherDialogs.open | works | not unit tested (view) |
| dialog General tab: item list with icon and name markup | launcher-dialog.c:728, glade:298 | launcher-dialog.view.ts:LauncherDialogView | works | not unit tested (view) |
| dialog item list path tooltip | launcher-dialog.c:757 | launcher-dialog.view.ts:itemRow, columns (setTooltipColumn 3, item list and add dialog) | works | vgtk treeViewReorder "tooltip-column sets has-tooltip..." (the dialog view is not unit tested) |
| dialog Move up / Move down (saves after each move) | xfce-item-list-view.c:736, launcher-dialog.c:1004 | launcher-dialog.view.ts:LauncherDialogView.activate, moveRow | works | not unit tested (view) |
| dialog Add new item: Add New Items dialog, search, multi-select, Add, double click, Return | launcher-dialog.c:342, glade:64 | launcher-dialog.view.ts:LauncherAddDialog, launcher-dialog.ts:addVisible | works | E "add dialog search matches..." |
| dialog Remove with "Are you sure..." confirmation, Delete key | launcher-dialog.c:902, xfce-item-list-view.c:896 | launcher-dialog.view.ts:LauncherDialogView.removeItems, launcher-dialog.ts:removeQuestion | works | E "add dialog search matches..., remove question" |
| dialog Edit (editable config-dir items), row activation: xfce-desktop-item-edit 'URI' | launcher-dialog.c:864 | launcher.ts:LauncherPlugin.desktopItemEdit | works (the guest has no xfce-desktop-item-edit, so "Failed to open desktop item editor" shows, as in wasm) | L "the dialog saves URIs, runs the item editor..." |
| dialog "Add a new empty item" and "Add a new hyperlink": xfce-desktop-item-edit -t Application/Link -c FILE | launcher-dialog.c:948, launcher-dialog.c:960 | launcher.ts:LauncherPlugin.desktopItemEdit | works (same failure path) | L "the dialog saves URIs, runs the item editor..." |
| dialog right-click context menu of the list actions | xfce-item-list-view.c:865 | launcher-dialog.view.ts:LauncherDialogView.contextMenu | works | not unit tested (view) |
| dialog drag rows to reorder, drop .desktop URIs into the list | launcher-dialog.c:480, launcher-dialog.c:1062 | launcher-dialog.view.ts:LauncherDialogView.setupDrag, launcher.ts:LauncherPlugin.resolveUris | works | not unit tested (view) |
| dialog Advanced tab: Disable tooltips, Show label instead of icon, Show last used item in panel, Arrow button position | glade:313, launcher-dialog.c:1071 | launcher-dialog.view.ts:LauncherDialogView constructor | works | not unit tested (view) |
| Advanced arrow position and move-first insensitive with fewer than 2 items | launcher-dialog.c:708 | launcher-dialog.view.ts:LauncherDialogView.itemListChanged | works | not unit tested (view) |
| dialog Help opens the launcher documentation | panel-utils.c:109 | launcher-dialog.view.ts:LauncherDialogView response, panel.worker.ts plugin-help | works | none in this area |
| dialog reloads on items-changed, updates rows on item reload, not on its own save | launcher-dialog.c:811, launcher-dialog.c:450 | launcher-dialog.view.ts:LauncherDialogView.refresh, launcher.ts:LauncherPlugin.setItemsFromDialog | works | L "the dialog saves URIs..." |
| dialog blocks panel autohide while shown | panel-utils.c:99 | panel-utils.view.ts:panelUtilsBuilderConnectAutohide, launcher-dialog.view.ts:LauncherDialogs.open (built hook from panel.view.ts) | works | wave2-popups.test.mjs: panel_utils_builder_new blocks autohide while a plugin dialog is shown, per plugin across re-renders |
