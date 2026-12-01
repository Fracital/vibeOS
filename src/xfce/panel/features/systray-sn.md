# Status Tray, StatusNotifier side (systray-sn) features

Area systray-sn, 2026-11-28. Upstream paths are under xfce4-panel e801d6e2
(plugins/systray, common/resources/sn-dialog.glade); JS paths are under
src/xfce/panel/plugins/systray. Tests: sn-watcher.test.mjs (bus, items,
plugin) and systray.test.mjs (config, layout, dialog rows).

The wasm panel is built with `-Ddbusmenu=disabled` and `-Dx11=disabled`.
Without HAVE_DBUSMENU sn_plugin_construct never creates the backend
(sn-plugin.c:384), so the wasm panel neither owns
org.kde.StatusNotifierWatcher nor shows items. `sn-util.ts:HAVE_DBUSMENU` is
false to match; "works (HAVE_DBUSMENU)" rows run with
`SnPluginOptions.haveDbusmenu` true and are tested that way, but are off in
the default JS panel exactly as in wasm.

## Plugin entry

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| module systray, name "Status Tray Plugin", unique per screen | plugins/systray/systray.desktop.in.in:4-8 | panel-module.ts (shared entry, xembed area) | works | not in this area |
| Properties item in the plugin menu | sn-plugin.c:336 | panel.view.ts openProperties 'systray' | works | not unit tested (view) |
| arrow button shows hidden items, arrow points right/left (down/up vertical) | sn-plugin.c:290-314,394 | sn-plugin.view.ts:SnPluginView.buttonToggled | works | not unit tested (view) |
| arrow button visible only while the box has hidden items | sn-plugin.c:257-288 | sn-plugin.view.ts:SnPluginView.updateButtonVisibility | works | sn_box measure and allocate follows known items, hidden items and square icons |
| right click on the arrow shows the panel menu (action widget) | sn-plugin.c:401 | panel.view.ts accept callback | works | not unit tested (view) |

## xfconf properties (/plugins/plugin-N/...)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| icon-size (int 0-64, 22; 0 follows the panel icon size) | sn-config.c:117 | sn-config.ts:SnConfig.setProperty, getIconSize | works | sn_config defaults, property signals and dimensions |
| single-row (bool, false) | sn-config.c:123 | sn-config.ts:SnConfig.getDimensions, sn-box.ts:snBoxMeasureAndAllocate | works | sn_config defaults, property signals and dimensions |
| square-icons (bool, false) | sn-config.c:129 | sn-box.ts:snBoxMeasureAndAllocate | works | sn_box measure and allocate follows known items, hidden items and square icons |
| symbolic-icons (bool, false) | sn-config.c:135 | sn-icon-box.ts:snIconBoxLoadIcon | works (HAVE_DBUSMENU) | not unit tested |
| menu-is-primary (bool, false) | sn-config.c:141 | sn-button.view.ts:SnButtonView.buttonPress, buttonRelease | works (HAVE_DBUSMENU) | not unit tested (view) |
| hide-new-items (bool, false) | sn-config.c:147 | sn-config.ts:SnConfig.addKnownItem | works | sn_config known items: prepend, hide new, swap and clear |
| known-items (string array, newest first, written when an item appears) | sn-config.c:153,818 | sn-config.ts:SnConfig.addKnownItem, sn-plugin.ts:SnPlugin.persist | works | sn_plugin with HAVE_DBUSMENU: item to button, menu, actions, persistence and removal |
| hidden-items (string array) | sn-config.c:160 | sn-config.ts:SnConfig.setHidden, sn-plugin.ts:SnPlugin.persist | works | sn_plugin with HAVE_DBUSMENU: item to button, menu, actions, persistence and removal |
| known-legacy-items, hidden-legacy-items (string arrays; cleared by Clear) | sn-config.c:167,174,948 | sn-config.ts:SnConfig.legacyItemsClear | works | sn_plugin with HAVE_DBUSMENU: item to button, menu, actions, persistence and removal |
| an empty array is stored as a reset property | panel_properties_bind (common/panel-xfconf.c) | sn-plugin.ts:SnPlugin.persist | works | sn_plugin with HAVE_DBUSMENU: item to button, menu, actions, persistence and removal |

## D-Bus: org.kde.StatusNotifierWatcher at /StatusNotifierWatcher (HAVE_DBUSMENU)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| own the name org.kde.StatusNotifierWatcher | sn-backend.c:241 | sn-backend.ts:SnBackend.ownName | works (HAVE_DBUSMENU) | sn_backend watcher: both registration forms, properties, owner loss and finalize |
| method RegisterStatusNotifierItem(s): bus name or object path form | sn-backend.c:339-408 | sn-backend.ts:SnBackend.watcherRegisterItem | works (HAVE_DBUSMENU) | sn_backend watcher: both registration forms, properties, owner loss and finalize |
| invalid bus name error (G_IO_ERROR_INVALID_ARGUMENT "Invalid bus name") | sn-backend.c:366 | sn-backend.ts:gIoErrorInvalidArgument | works (HAVE_DBUSMENU) | sn_backend watcher: both registration forms, properties, owner loss and finalize |
| method RegisterStatusNotifierHost(s) | sn-backend.c:413 | sn-backend.ts:snBackendWatcherRegisterHost | works (HAVE_DBUSMENU) | sn_backend watcher: both registration forms, properties, owner loss and finalize |
| property RegisteredStatusNotifierItems (as) | sn-backend.c:436 | sn-watcher.ts:SnWatcherSkeleton | works (HAVE_DBUSMENU) | sn_backend watcher: both registration forms, properties, owner loss and finalize |
| property IsStatusNotifierHostRegistered (b, true) | sn-backend.c:271 | sn-watcher.ts:SnWatcherSkeleton | works (HAVE_DBUSMENU) | sn_backend watcher: both registration forms, properties, owner loss and finalize |
| property ProtocolVersion (i, 0) | sn-backend.c:273 | sn-watcher.ts:SnWatcherSkeleton | works (HAVE_DBUSMENU) | sn_backend watcher: both registration forms, properties, owner loss and finalize |
| signal StatusNotifierItemRegistered(s) | sn-backend.c:405 | sn-watcher.ts:SnWatcherSkeleton.emitStatusNotifierItemRegistered | works (HAVE_DBUSMENU) | sn_backend watcher: both registration forms, properties, owner loss and finalize |
| signal StatusNotifierItemUnregistered(s) when the item's name loses its owner | sn-backend.c:308-334 | sn-backend.ts:SnBackend.watcherNameOwnerChanged | works (HAVE_DBUSMENU) | sn_backend watcher: both registration forms, properties, owner loss and finalize |
| signal StatusNotifierHostRegistered | sn-watcher.xml:26 | none: upstream never emits it | excluded | upstream has no emitter |
| org.freedesktop.DBus.Properties Get, GetAll, Set (read only), PropertiesChanged on idle | gdbus-codegen of sn-watcher.xml | sn-watcher.ts:SnWatcherSkeleton.export, emitChanged | works (HAVE_DBUSMENU) | sn_backend watcher: both registration forms, properties, owner loss and finalize |
| host: read any watcher (also another process's) and follow its signals | sn-backend.c:248,509-704 | sn-backend.ts:SnBackend.watchName, hostCallback, hostItemsChanged | works (HAVE_DBUSMENU) | sn_backend: a second watcher loses the name but still hosts the items |

## D-Bus: org.kde.StatusNotifierItem client (HAVE_DBUSMENU)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| Properties.GetAll on start and on any item signal (NewIcon, NewTitle, NewStatus, NewToolTip, ...) | sn-item.c:534,547 | sn-item.ts:SnItem.invalidate | works (HAVE_DBUSMENU) | sn_item properties, tooltip precedence, pixmaps and actions |
| Id names the item; required before it is shown | sn-item.c:726,838 | sn-item.ts:SnItem.getAllPropertiesResult | works (HAVE_DBUSMENU) | sn_item properties, tooltip precedence, pixmaps and actions |
| Status: Passive hides the item, NeedsAttention selects the attention icon | sn-item.c:731,863 | sn-item.ts:SnItem.getAllPropertiesResult | works (HAVE_DBUSMENU) | sn_item properties, tooltip precedence, pixmaps and actions |
| Title, ToolTip (struct or string), IconAccessibleDesc, AttentionAccessibleDesc tooltip precedence | sn-item.c:742-817,929 | sn-item.ts:SnItem.getTooltip | works (HAVE_DBUSMENU) | sn_item properties, tooltip precedence, pixmaps and actions |
| IconName, AttentionIconName, OverlayIconName, IconThemePath | sn-item.c:784-822 | sn-icon-box.ts:snIconBoxApplyIcon | works (HAVE_DBUSMENU) | sn_plugin with HAVE_DBUSMENU: item to button, menu, actions, persistence and removal |
| IconPixmap, AttentionIconPixmap, OverlayIconPixmap (largest ARGB32 image) | sn-item.c:597 | sn-item.ts:snItemExtractPixbuf, sn-icon-box.ts:snIconBoxPixbufImage | works (HAVE_DBUSMENU) | sn_item_extract_pixbuf keeps the largest well formed ARGB image |
| ItemIsMenu (default true) and Menu object path | sn-item.c:273,770,779 | sn-item.ts:SnItem.isMenuOnly, getMenu | works (HAVE_DBUSMENU) | sn_plugin with HAVE_DBUSMENU: item to button, menu, actions, persistence and removal |
| item removed when its bus name loses its owner | sn-item.c:399 | sn-item.ts:SnItem.nameOwnerChanged | works (HAVE_DBUSMENU) | sn_item properties, tooltip precedence, pixmaps and actions |
| Activate(ii) on left click (middle click with menu-is-primary) | sn-button.c:299-308, sn-item.c:1059 | sn-button.view.ts:SnButtonView.buttonRelease, sn-item.ts:SnItem.activate | works (HAVE_DBUSMENU) | sn_item properties, tooltip precedence, pixmaps and actions |
| SecondaryActivate(ii) on middle click | sn-button.c:310, sn-item.c:1076 | sn-item.ts:SnItem.secondaryActivate | works (HAVE_DBUSMENU) | sn_item properties, tooltip precedence, pixmaps and actions |
| Scroll(is) per axis, at least one step | sn-button.c:359-366, sn-item.c:1093-1107 | sn-button.view.ts:snScrollSteps, sn-item.ts:SnItem.scroll | works (HAVE_DBUSMENU) | sn_item properties, tooltip precedence, pixmaps and actions |
| ContextMenu(ii) | not called by sn-item.c | none | excluded | upstream never calls it; the old JS port did |

## D-Bus: com.canonical.dbusmenu (HAVE_DBUSMENU, libdbusmenu-gtk3)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| item menu from GetLayout, followed by LayoutUpdated and ItemsPropertiesUpdated | sn-item.c:1032 | sn-dbusmenu.ts:DbusMenuClient | works (HAVE_DBUSMENU) | sn_plugin with HAVE_DBUSMENU: item to button, menu, actions, persistence and removal |
| AboutToShow before a menu or submenu opens | libdbusmenu-gtk | sn-dbusmenu.ts:DbusMenuClient.aboutToShow | works (HAVE_DBUSMENU) | sn_plugin with HAVE_DBUSMENU: item to button, menu, actions, persistence and removal |
| Event "clicked" on activation | libdbusmenu-gtk | sn-dbusmenu.ts:DbusMenuClient.event | works (HAVE_DBUSMENU) | sn_plugin with HAVE_DBUSMENU: item to button, menu, actions, persistence and removal |
| labels with mnemonics, separators, check and radio items, icons, shortcuts, submenus | libdbusmenu-gtk | sn-button.view.ts:SnButtonView.buildMenu (items with use-underline) | works (HAVE_DBUSMENU) | vgtk menuMnemonicReposition (menu mnemonics); the view is not unit tested |
| menu on left click for menu-only items or with menu-is-primary, on right click otherwise | sn-button.c:244-275 | sn-button.view.ts:SnButtonView.buttonPress | works (HAVE_DBUSMENU) | not unit tested (view) |
| Ctrl+right click, or right click with menu-is-primary or without a menu, shows the panel menu | sn-button.c:244-273 | sn-button.view.ts:SnButtonView.buttonPress, panel.view.ts accept | works | not unit tested (view) |
| open menu repositioned after its size changes | sn-button.c:393-413 | sn-button.view.ts:SnButtonView.menuSizeChanged, menuSizeChangedIdle | works (GtkMenu.reposition) | vgtk menuMnemonicReposition "reposition places an open menu..."; the view is not unit tested |
| tooltip "<b>title</b>\nsubtitle" markup | sn-button.c:452-487 | sn-button.view.ts:SnButtonView.buttonQueryTooltip | works | vgtk tooltipQuery; the view is not unit tested |

## Properties dialog "Status Tray Items" (sn-dialog.glade)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| Adjust size automatically switch (icon-size 0, or 22 when turned off) | sn-dialog.c:462-480,525 | sn-dialog.view.ts:SnDialogView.revealIconSize | works | not unit tested (view) |
| Fixed icon size (pixels) spin 0-64 in a revealer | sn-dialog.c:514, sn-dialog.glade:156 | sn-dialog.view.ts:SnDialogView | works | not unit tested (view) |
| Arrange items in a single row, Hide items by default, Square items | sn-dialog.c:534-562 | sn-dialog.view.ts:SnDialogView.check | works | not unit tested (view) |
| Known Items list: icon and title from the item's desktop entry, Hidden toggle, up and down | sn-dialog.c:135-419 | sn-dialog.ts:snDialogUpdateNames, sn-dialog.view.ts:SnDialogView | works (page hidden without HAVE_DBUSMENU) | sn_dialog rows use the desktop entry name and icon, then a search match |
| Menu is primary action, Request symbolic icons | sn-dialog.c:546-556 | sn-dialog.view.ts:SnDialogView.check | works (page hidden without HAVE_DBUSMENU) | not unit tested (view) |
| Status Notifiers / Systray Icons stack switcher | sn-dialog.c:625-638 | sn-dialog.view.ts:SnDialogView.constructor | excluded: hidden on Broadway (no X11) as upstream does | not unit tested (view) |
| Clear Known Items with the "clear the list of known items?" question | sn-dialog.c:424-445 | sn-dialog.view.ts:SnDialogView.clearClicked, sn-config.ts:SnConfig.itemsClear | works | sn_config known items: prepend, hide new, swap and clear |
| item name as the row tooltip | sn-dialog.c:570,598 | sn-dialog.view.ts:SnDialogView.itemList (setTooltipColumn COLUMN_TIP) | works | vgtk treeViewReorder "tooltip-column sets has-tooltip..." (the dialog view is not unit tested) |
| Close | sn-dialog.glade:64 | sn-dialog.view.ts:SnDialogView | works | not unit tested (view) |
| panel autohide blocked while the dialog is open | sn-plugin.c:225-232 | panel.view.ts:openProperties (systray), panel-utils.view.ts:PanelDialogAutohideLocks | works (block with the dialog, unblock on its destroy) | wave2-popups.test.mjs: panel_utils_builder_new blocks autohide while a plugin dialog is shown, per plugin across re-renders (the lock counter) |

## Files read

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| applications/<name>.desktop (Name, Icon) and a desktop entry search for the dialog | sn-dialog.c:149-168 | sn-dialog.ts:snDialogUpdateNames, gDesktopAppInfoSearch | works | sn_dialog rows use the desktop entry name and icon, then a search match |
| icon files named by absolute IconName, and the item's IconThemePath | sn-icon-box.c:254-282 | sn-icon-box.ts:snIconBoxApplyIcon, snIconBoxLoadIcon | works (IconThemePath: unthemed and hicolor only) | not unit tested |
