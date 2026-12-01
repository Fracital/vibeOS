# Panel dialogs feature table (preferences area)

Upstream paths are relative to xfce4-panel e801d6e2; `glade` is
common/resources/panel-preferences-dialog.glade. JS paths are relative to
src/xfce/panel. Tests are in panel-preferences-dialog.test.mjs (P),
panel-item-dialog.test.mjs (I) and panel-tic-tac-toe.test.mjs (T).

## Panel Preferences dialog

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| "Panel Preferences..." in the panel menu opens the dialog | panel/panel-window.c:3966 | panel.view.ts:pluginMenu, panel-preferences-dialog.view.ts:PanelDialogsHost.showPreferences | works | P "show_internal keeps one dialog..." |
| D-Bus DisplayPreferencesDialog (active, socket_id) | panel/panel-dbus-service.c:191 | port-service.ts DisplayPreferencesDialog, panel-preferences-dialog.ts:panelPreferencesDialogShowFromId | works (socket_id ignored, ENABLE_X11 not built) | P "show_internal keeps one dialog..." |
| one dialog at a time (singleton), first panel when none given | panel/panel-preferences-dialog.c:1632 | panel-preferences-dialog.ts:panelPreferencesDialogShowInternal | works | P "show_internal keeps one dialog..." |
| kiosk lock warning blocks the dialog | panel/panel-dialogs.c:215 | PanelDialogsHost kioskWarning (always FALSE: xfconf locks are not in the snapshot) | missing | P (kioskWarning stub) |
| autohide blocked while the dialog is open | panel/panel-preferences-dialog.c:229 | panel.view.ts windowsBlocked, autohideBlock | works | P (blocked true/false calls) |
| Close button (response 0), window close | glade:152, panel/panel-preferences-dialog.c:432 | PanelPreferencesDialog.response | works | P "show_internal..." |
| Help button (response 1): help page "preferences" | glade:167, panel/panel-preferences-dialog.c:430 | PanelPreferencesDialog.response, panel.worker.ts help, panelHelpUri | works (no "Read the manual" question: libxfce4ui) | P "worker helpers..." |
| panel selector combo "Panel %d" | glade:267, panel/panel-preferences-dialog.c:978 | PanelPreferencesDialog.panelComboboxRebuild | works | P "panel selector, add and remove..." |
| switching panel rebinds every control | panel/panel-preferences-dialog.c:912 | PanelPreferencesDialog.panelComboboxChanged | works | P "panel selector, add and remove..." |
| add panel button | glade:285, panel/panel-preferences-dialog.c:1034 | PanelPreferencesDialog.panelAdd/panelAddFinished, panel-mutations.ts:addPanel | works | P "panel selector, add and remove..." |
| remove panel button with confirmation | glade:309, panel/panel-preferences-dialog.c:1053 | PanelPreferencesDialog.panelRemove, PanelDialogsHost.confirm | works | P "panel selector, add and remove..." |
| remove insensitive with one panel or locked panel | panel/panel-preferences-dialog.c:884 | PanelPreferencesDialog.panelSensitive | works | P "panel selector, add and remove..." |
| Profiles "Backup and restore" button, shown when xfce4-panel-profiles or xfpanel-switch is in PATH | glade:240, panel/panel-preferences-dialog.c:256, 1175 | PanelPreferencesDialog.panelSwitch, panel-item-dialog.ts:loadPanelDialogData programs | works | P "profiles and compositing buttons..." |
| Display: Mode (Horizontal, Vertical, Deskbar), xfconf mode u 0 | glade:390 | bindingsAdd('mode') | works | P "bindings copy the panel properties..." |
| Display: Output selector, shown with several monitors or a set output-name | glade:536, panel/panel-preferences-dialog.c:561 | PanelPreferencesDialog.bindingsUpdate, panelUtilsPopulateOutputList | works | P "output selector follows bindings_update..." |
| Display: Output writes output-name s and span-monitors sensitivity | panel/panel-preferences-dialog.c:655 | PanelPreferencesDialog.outputChanged | works | P "output selector..." |
| Display: Span monitors, span-monitors b FALSE, only visible on X11 with 2+ monitors | glade:408, panel/panel-preferences-dialog.c:625 | bindingsAdd('span-monitors') | excluded (hidden on Broadway) | P "output selector..." |
| Display: Lock panel, position-locked b FALSE | glade:425 | bindingsAdd('position-locked') | works | P "bindings copy..." |
| Display: Automatically hide (Never, Intelligently, Always), autohide-behavior u 0 | glade:496 | bindingsAdd('autohide-behavior'), autohideChanged | works | P "bindings copy..." |
| Display: Reserve space on screen edges, enable-struts b TRUE, insensitive with autohide | glade:442, panel/panel-preferences-dialog.c:688 | bindingsAdd('enable-struts'), autohideChanged | works | P "bindings copy..." |
| Display: Keep panel below windows, keep-below b FALSE, hidden without gtk-layer-shell | glade:459, panel/panel-preferences-dialog.c:267 | constructor keep-below visibility | excluded (hidden on Broadway) | P "bindings copy..." |
| Display: Row size 16-128, size u 48 | glade:104, 681 | bindingsAdd('size') | works | P "bindings copy..." |
| Display: Number of rows 1-6, nrows u 1 | glade:81, 694 | bindingsAdd('nrows') | works | P "bindings copy..." |
| Display: Length in pixels of length-max, length d 10 (percent) | glade:57, 623, panel/panel-preferences-dialog.c:803-865 | lengthMaxNotified, lengthTransformTo/From, panel-preferences-dialog.view.ts:panelLengthMax | works | P "length is shown in pixels..." |
| Display: Border width 0-128, border-width u 0 | glade:111, 651 | bindingsAdd('border-width') | works | P (validation) |
| Display: Automatically increase the length, length-adjust b TRUE | glade:664 | bindingsAdd('length-adjust') | works | P "bindings copy..." |
| Appearance: Dark mode, /panels/dark-mode b FALSE | glade:769 | bindingsAdd('dark-mode'), panel.worker.ts panel-property | works | P "bindings copy..." |
| Appearance: Style (None, Solid color, Background image), background-style u 0 | glade:825, panel/panel-preferences-dialog.c:719 | bgStyleChanged | works | P "background style shows..." |
| Appearance: Color button, background-rgba (array of 4 doubles), alpha when composited | glade:857 | bindingsAdd('background-rgba'), GtkColorButton.openDialog (GtkColorChooserDialog) | works | P "background style..." |
| Appearance: Image file chooser, background-image s (URI) | glade:885, panel/panel-preferences-dialog.c:757, 778 | bgImageFileSet, bgImageNotified, PanelDialogsHost.chooseBackground | works | P "background style..." |
| Appearance: Adjust icon size automatically switch, icon-size u 0 | glade:939, panel/panel-preferences-dialog.c:1095 | iconSizeStateSet | works | P "icon size switch..." |
| Appearance: Fixed icon size 16-100, revealer | glade:951, 977, panel/panel-preferences-dialog.c:1128 | iconSizeChanged | works | P "icon size switch..." |
| Appearance: Enter and Leave opacity 0-100, enter-opacity u 100, leave-opacity u 100 | glade:1123, 1150 | bindingsAdd('enter-opacity'/'leave-opacity') | works | P "bindings copy..." |
| Appearance: "Compositing is currently disabled" info bar | glade:1020, panel/panel-preferences-dialog.c:294 | composited-info GBinding | works (hidden: Broadway is composited) | P "background style..." |
| Appearance: Configure... runs xfwm4-tweaks-settings when installed | glade:1034, panel/panel-preferences-dialog.c:1147 | compositingClicked, panel.worker.ts spawn | works | P "profiles and compositing buttons..." |
| Items: list with icon, name, tooltip "Internal name: name-id" | panel/panel-preferences-dialog.c:1317 | itemStoreRebuild, ItemListWidget (tooltip-column XFCE_ITEM_LIST_MODEL_COLUMN_TOOLTIP, name "sensitive" from COLUMN_ACTIVE) | works | P "item list rebuild...", vgtk treeViewReorder "tooltip-column sets has-tooltip..." |
| Items: launcher shows its first desktop file's Name and Icon | panel/panel-preferences-dialog.c:1244 | readLauncherData | works | P "worker helpers...", I "modules from an earlier data dir..." |
| Items: external plugins marked "(external)" with PID tooltip | panel/panel-preferences-dialog.c:1356 | itemStoreRebuild | works (no external plugins in the JS panel yet) | P "item list rebuild..." |
| Items: Move up, Move down | libxfce4ui xfce-item-list-view.c:656, panel/panel-preferences-dialog.c:1423 | XfceItemListView.moveItem, beforeItemMove | works | P "item list rebuild..." |
| Items: drag to reorder rows | libxfce4ui xfce-item-list-view.c:654, xfce-item-list-model.c:683 | ItemListWidget.recreateButtons (setReorderable from the model flags), ItemListRows (drag interfaces calling XfceItemListStore.move) | works | vgtk treeViewReorder "a model that moves rows itself and returns FALSE..." (ItemListRows itself is a view class, not unit tested) |
| Items: Add new item opens Add New Items | panel/panel-preferences-dialog.c:1534 | itemAdd | works | P "item list rebuild..." |
| Items: Remove with confirmation, Delete key | panel/panel-preferences-dialog.c:1470, libxfce4ui xfce-item-list-view.c:896 | itemsRemove, beforeItemRemove, XfceItemListView.keyReleased | works | P "item list rebuild...", P "single item removal..." |
| Items: Edit (and double click) opens the plugin properties | panel/panel-preferences-dialog.c:1548 | itemProperties, XfceItemListView.rowActivate | works | P "item list rebuild..." |
| Items: About, enabled for one plugin with an about dialog | panel/panel-preferences-dialog.c:336, 1583 | about action, itemSelectionChanged | works (no default plugin has an about dialog) | P "item list rebuild..." |
| Items: right-click context menu with the same actions | libxfce4ui xfce-item-list-view.c:865 | ItemListWidget.popupContextMenu | works | none (DOM) |
| Monitors changed re-reads the output list | panel/panel-preferences-dialog.c:968 | PanelDialogsHost.update monitorsChanged | works (monitor count changes only) | none |
| locked panel makes the notebook insensitive | panel/panel-preferences-dialog.c:890 | panelSensitive | works (no panel is ever locked: xfconf locks not exposed) | P "panel selector..." |

## Add New Items dialog

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| "Add New Items..." in the panel menu and the preferences | panel/panel-window.c:3957, panel/panel-preferences-dialog.c:1539 | PanelDialogsHost.showItems | works | I "populate_store puts the launcher..." |
| D-Bus DisplayItemsDialog (active) | panel/panel-dbus-service.c:209 | panelItemDialogShowFromId | works | I "populate_store..." |
| module list from xfce4/panel/plugins/*.desktop in the data dirs | panel/panel-module-factory.c:195 | readPanelItemModules, moduleDataDirs | works | I "modules from an earlier data dir..." |
| desktop file rules: [Xfce Panel], X-XFCE-API 2.0, Name, Comment, Icon, X-XFCE-Unique | panel/panel-module.c panel_module_new_from_desktop_file | panelModuleFromDesktopFile | works | I "desktop files load like..." |
| sort: Launcher, Separator, a separator row, then names | panel/panel-item-dialog.c:600, 642 | populateStore, panelItemDialogCompareFunc | works | I "populate_store..." |
| row icon (32px), bold name and comment, tooltip "Internal name: %s" | panel/panel-item-dialog.c:278, 618, 774 | PanelItemDialogView (tooltip-column COLUMN_TOOLTIP), panelItemDialogTextRenderer | works | I "populate_store...", vgtk treeViewReorder "tooltip-column sets has-tooltip..." |
| search entry over name, display name and comment | panel/panel-item-dialog.c:221, 728 | visibleFunc, searchTextInModuleString | works (casefold is toLowerCase) | I "populate_store..." |
| unique plugins in use are insensitive | panel/panel-module.c panel_module_is_usable, panel/panel-item-dialog.c:353 | DesktopItemDialogFactory.isUsable, uniqueChanged | works | I "a unique module in use..." |
| Add button and row activation add to the active panel | panel/panel-item-dialog.c:331, 492 | response(GTK_RESPONSE_OK), rowActivated | works | I "populate_store..." |
| Add with no panel chosen asks for a panel when there are several | panel/panel-application.c:1494 | panel.worker.ts add-new-item, addNewItem | works | none |
| Help button: help page "add-new-items" | panel/panel-item-dialog.c:329 | response(GTK_RESPONSE_HELP) | works | I "populate_store..." |
| Close button deselects the panel | panel/panel-item-dialog.c:343 | response(GTK_RESPONSE_CLOSE) | works | I "populate_store..." |
| drag a module onto a panel ("xfce-panel/plugin-name") | panel/panel-item-dialog.c:269, 544 | PanelItemDialogView dragSourceSet, dragDataGet | missing (source works; the panel side drop belongs to panel-application/itembar) | I "populate_store..." |
| drop a plugin back on the list removes it ("xfce-panel/plugin-widget") | panel/panel-item-dialog.c:274, 572 | dragDestSet, dragDataReceived | missing (needs the itembar's plugin drag source) | I "populate_store..." |

## Tic-tac-toe

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| Shift + right click panel menu "Tic Tac Toe" item | panel/panel-window.c:1427, 4028 | panel.view.ts pluginMenu, PanelDialogsHost.showTicTacToe | works | none |
| About dialog tictactoe@xfce.org mail link opens the game | panel/panel-dialogs.c:44 | panel-dialogs.ts:panelDialogsShowAboutEmailHook, panel-dialogs.view.ts:aboutDialog (GtkAboutDialog credits link), panel.view.ts tic-tac-toe | works | core.test.mjs: the about dialog opens tic-tac-toe for its hidden author address |
| Level combo (Novice, Intermediate, Experienced, Expert), default Experienced | panel/panel-tic-tac-toe.c:119 | PanelTicTacToeView | works | T "levels..." |
| New Game button, Close | panel/panel-tic-tac-toe.c:108, 172 | PanelTicTacToe.response | works | T "a game..." |
| board, computer moves, winner highlight (red X, blue O, grey tie) | panel/panel-tic-tac-toe.c:190-592 | hasWinner, getMove, PanelTicTacToe | works | T "has_winner...", T "a game..." |
| the panel starts half the games | panel/panel-tic-tac-toe.c:624 | PanelTicTacToe.newGame | works | T "a game..." |
