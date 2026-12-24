# Roblox Studio ribbon and menu action bindings

Binary analyzed: `/home/dev/.cache/vibeos-roblox-studio/stage/RobloxStudioBeta.exe` (PE32 i386, ImageBase `0x00400000`, version `0.578.0.5780566`).
Staged ribbon XML: `/home/dev/.cache/vibeos-roblox-studio/stage/RobloxStudioRibbon.xml`.
Machine-readable data: [roblox-studio-ribbon-actions.json](roblox-studio-ribbon-actions.json) (schema version `1`).

## 1. Runtime ribbon construction and action binding mechanism

### Startup sequence

1. `RobloxMainWindow::RobloxMainWindow()` (`0x00eb6700`, vtable `0x03f75e50`, subclass of `RobloxRibbonMainWindow` vtable `0x03f77ed0`) calls `Ui_RBXMainWindow::setupUi()` (`0x00eda060`, called at `0x00eb75ea`). `setupUi` allocates 272 `QAction` and widget pointers at `this + 0x18` (24 bytes) and assigns each `QAction` its XML `name` via `QObject::setObjectName()`.
2. `Ui_RBXMainWindow::retranslateUi()` (`0x00ec9fa0`) assigns localized text and tooltips via `QMetaObject::tr` from the embedded localization CSV in `.rdata`.
3. `RobloxMainWindow::setupActions()` (`0x00ed7b60`) connects direct `RobloxMainWindow` slots via `QObject::connectImpl`, wires the four dragger tools (`advArrowToolAction`, `advTranslateAction`, `resizeAction`, `advRotateAction`) through a `QSignalMapper` (`0x00ed9dfd` to `0x00ed9fd7`, targeting `0x00ec7720` and `0x00ec76e0`), and registers actions with `UpdateUIManager` (`0x00c08050`).
4. `RobloxRibbonMainWindow::parseAndCreateRibbonBar()` (`0x00ef6de0`, called at `0x00eb7ce4`) loads `RobloxStudioRibbon.xml` (string at `0x03f776ec`) into a `QDomDocument` (`0x00ef6f22`), verifies the `<MainWindow>` root tag, collects all child `QAction*` via `qt_qFindChildren_helper` (`0x00ef6fb5`) and attaches them to `this` via `QWidget::addAction` (`0x00ef6fee`), then builds:
   - `<SystemButton>` and `<SystemPopup>` via `0x00ef5e60` (also attaches `RibbonPageSystemRecentFileList` at `0x00ef62b4`).
   - `<RibbonBar>` via `0x00ef42f0`.
   - `<QuickAccessBar>` via `0x00ef3750` (with default visibility map parsed by `0x00eef170`).

### Recursive XML tag dispatcher (`0x00ef01b0`)

`parseAndCreateChildren` (`0x00ef01b0`) checks `ismaconly`, `debugOnly`, `fflag`, and `luobuHide` attributes, then dispatches:
- `tabpage`: `0x00ef4f10`
- `group`: `0x00ef4bf0`
- `colorpicker`: `0x00ef14a0`
- `menupopupbutton`: `0x00ee9810`
- `menubutton`: `0x00ee91b0`
- `addaction` (`type="checkbox"`): `0x00eefe50`; (`type="radio"`): `0x00ef3cc0`; (`type="spinbox"`): `0x00ef5120`; (`type="plugin"` or default): `0x00ef4080`
- `addseparator`: `QMenu::addSeparator` (`0x00ef0a8c`) / `Qtitan::RibbonGroup::addSeparator` (`0x00ef0aaa`)
- `actiongroup`: `0x00eef9a0`; `buttongroup`: `0x00eef730`; `addradiobutton`: `0x00ef3cc0`; `galleryitem`: `0x00ee8fc0`
- `addcheckbox`: `0x00eefe50`; `addcombobox`: `0x00ef19c0`; `groupoptionsmenu`: `0x00ef23c0`; `submenu`: `QMenu::addMenu` (`0x00ef0dca`) + recursive `0x00ef01b0`; `addspinbox`: `0x00ef5120`; `gallery`: `0x00ef2090`

### Exact XML name-to-handler lookup (`0x00eeba20` -> `0x00ec2130`)

1. `getAction` (`0x00eeba20`) reads the XML `name` attribute (`0x00eeba81`) and invokes virtual slot `+184` (`0xb8`) on `this`: `RobloxMainWindow::findActionByName` (`0x00ec2130`).
2. `findActionByName` (`0x00ec2130`) first queries the global `ActionManager` (`0x05837f38`) via `0x00f11f40` (which owns `*_ScriptingCmd` and `*_GeneralCmd` actions).
3. If not found in `ActionManager`, it falls back to `qt_qFindChild_helper(this, name, QAction::staticMetaObject, Qt::FindChildrenRecursively)` (`0x00ec21f0`), resolving any `QAction` created by `Ui_RBXMainWindow::setupUi()` (`0x00eda060`).
4. If still `nullptr`, `0x00eeba20` dynamically allocates a `PluginQAction` (vtable `0x03f780cc`, when `type="plugin"`) or `QAction` (vtable `0x03ef402c`), sets `objectName(name)`, attaches it to `this`, and applies XML attributes (`text`, `icon`/`modernIcon`, `tooltip`, `value` -> `QAction::setData`, `ischeckable`).

### Runtime action dispatch (`commonSlot`, `IRobloxDoc`, `RBX::Verb`, and Plugin bridges)

- **Direct Qt slots**: Actions wired in `RobloxMainWindow::setupActions()` (`0x00ed7b60`) invoke their `RobloxMainWindow` slot directly on `QAction::triggered`.
- **Common slot dispatch**: `addAction` (`0x00ef4080`) connects `QAction::triggered(bool)` at `0x00ef41dd` to virtual thunk `0x00a5e358` -> vtable slot `+200` (`0xc8`) = `RobloxMainWindow::commonSlot(bool)` (`0x00ebea10`) -> `0x00ebeac0`. `0x00ebeac0` reads `sender()->objectName()`, queries `RobloxDocManager::Instance()` (`0x00c4f8e0`) for the active `IRobloxDoc*`, and calls `RobloxBasicDoc::handleAction` (`0x00c56cf0`) -> `doHandleAction` (`0x00c2da60` on `RobloxIDEDoc`, `0x00b03930` on `RobloxScriptDoc`).
- **`RBX::Verb` table**: Inside `RobloxIDEDoc` (`0x00c2d000` to `0x00c43500`), action IDs are mapped via `0x00c27e10` (`m_actionToVerbMap`) to `RBX::Verb` subclasses (base vtable `0x04b32904`), whose `doIt()` method sits at vtable offset `+20` (`0x14`).
- **Dock widget toggles**: `UpdateUIManager::initDockWidgetActions` (`0x00d9cc70`) binds 14 dock toggle actions to Studio dock widgets.
- **Plugin bridges**: Built-in plugins (`BuiltInPlugins`) are mapped from `(tab, group, pluginFile, toolbarId, ribbonActionId, buttonId)` in `0x02eede90` (24 entries), and standalone built-in plugins (`BuiltInStandalonePlugins`) in `0x02eef680` (4 plugins, 11 action IDs).

## 2. Quick Access Bar (12 actions)

| Order | Action ID | Label | Default visible | Handler address | Behavior |
|---:|---|---|---|---|---|
| 1 | `fileNewAction` | New | true | `0x00ec1310` | Connected at 0x00ed7c54 via Qt5 slot lambda 0x00ec40e0 (in 0x00ed7b60) to RobloxMainWindow::fileNew (0x00ec1310); logs Action telemetry and opens a new place document via 0x008c39b0. |
| 2 | `fileOpenAction` | Open from File... | false | `0x00ec1460` | Connected at 0x00ed7cb4 via Qt5 slot lambda 0x00ec3b20 (in 0x00ed7b60) to RobloxMainWindow::fileOpen (0x00ec1460); opens QFileDialog::getOpenFileName (0x00ec1570) and loads the selected place via 0x00ebff30 -> RobloxIDEDoc::open (0x00c4880f). |
| 3 | `fileOpenRecentAction` | Open from Roblox... | false | `0x00ec1780` | Connected at 0x00ed7d14 via Qt5 slot lambda 0x00ec3dd0 (in 0x00ed7b60) to 0x00ec1780 (RobloxMainWindow::fileOpenRecent), opening the Roblox cloud/recent place picker. |
| 4 | `fileSaveAction` | Save to File | false | `0x00ed4940` | Connected at 0x00ed7d77 via Qt5 slot lambda 0x00ec39d0 (in 0x00ed7b60) to 0x00ed4940 (RobloxMainWindow::fileSave), saving the active document to disk. |
| 5 | `undoAction` | Undo | true | `0xc996d0` | Executes UndoVerb@Studio@RBX::doIt (0xc996d0, vtable 0x3f43468, registered at 0xc3fa80) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc996d0, behavior not statically determined beyond verb class name. |
| 6 | `redoAction` | Redo | true | `0xc99590` | Executes RedoVerb@Studio@RBX::doIt (0xc99590, vtable 0x3f43484, registered at 0xc3fb11) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc99590, behavior not statically determined beyond verb class name. |
| 7 | `simulationPlayAction` | Play | true | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc413ea) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| 8 | `simulationResetAction` | Stop | true | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc41650) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| 9 | `cutAction` | Cut | false | `0xc9c5a0` | Executes CutVerb@Studio@RBX::doIt (0xc9c5a0, vtable 0x3f437a0, registered at 0xc3320f) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9c5a0, behavior not statically determined beyond verb class name. |
| 10 | `copyAction` | Copy | false | `0xc9bb30` | Executes CopyVerb@Studio@RBX::doIt (0xc9bb30, vtable 0x3f437bc, registered at 0xc332a7) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9bb30, behavior not statically determined beyond verb class name. |
| 11 | `pasteAction` | Paste | false | `0xc333e6` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc333e6); handler located at 0xc333e6, behavior not statically determined. |
| 12 | `duplicateSelectionAction` | Duplicate | false | `0x14c4412` | Executes DuplicateSelectionVerb@Studio@RBX::doIt (0x14c4412, vtable 0x3f43824, registered at 0xc3367e) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0x14c4412, behavior not statically determined beyond verb class name. |

## 3. File system menu (25 items, 20 direct `<SystemPopup>` children)

SystemButton text: `File` (`Studio.Common.Action.File`), tooltip: `Click here to open, save or publish, and to see everything else you can do with the document` (`Studio.App.RobloxRibbonMainWindow.OpenSaveManageDoc`).

| Order | Action ID | Exact menu string | Text key | Handler address | Behavior |
|---:|---|---|---|---|---|
| 1 | `fileNewAction` | New | `Studio.Common.Action.New` | `0x00ec1310` | Connected at 0x00ed7c54 via Qt5 slot lambda 0x00ec40e0 (in 0x00ed7b60) to RobloxMainWindow::fileNew (0x00ec1310); logs Action telemetry and opens a new place document via 0x008c39b0. |
| 2 | `fileOpenAction` | Open from File... | `Studio.App.MainWindow.OpenFromFilePrompt` | `0x00ec1460` | Connected at 0x00ed7cb4 via Qt5 slot lambda 0x00ec3b20 (in 0x00ed7b60) to RobloxMainWindow::fileOpen (0x00ec1460); opens QFileDialog::getOpenFileName (0x00ec1570) and loads the selected place via 0x00ebff30 -> RobloxIDEDoc::open (0x00c4880f). |
| 3 | `fileOpenRecentAction` | Open from Roblox... | `Studio.App.MainWindow.OpenFromRobloxPrompt` | `0x00ec1780` | Connected at 0x00ed7d14 via Qt5 slot lambda 0x00ec3dd0 (in 0x00ed7b60) to 0x00ec1780 (RobloxMainWindow::fileOpenRecent), opening the Roblox cloud/recent place picker. |
| 4 | `placeCloseAction` | Close Place | `Studio.App.MainWindow.ClosePlace` | `0x00ec1110` | Connected at 0x00ed7e3d via Qt5 slot lambda 0x00ec3c30 (in 0x00ed7b60) to 0x00ec1110 (RobloxMainWindow::fileClose), closing the active place document. |
| 5 | (separator) | --- | | `0x00ef0a8c` | Visual menu separator (QMenu::addSeparator at 0x00ef0a8c). |
| 6 | `fileSaveAction` | Save to File | `Studio.App.MainWindow.SaveToFile` | `0x00ed4940` | Connected at 0x00ed7d77 via Qt5 slot lambda 0x00ec39d0 (in 0x00ed7b60) to 0x00ed4940 (RobloxMainWindow::fileSave), saving the active document to disk. |
| 7 | `fileSaveAsAction` | Save to File As... | `Studio.App.MainWindow.SaveToFileAsPrompt` | `0x00ec1a90` | Connected at 0x00ed7dda via Qt5 slot lambda 0x00ec3d50 (in 0x00ed7b60) to 0x00ec1a90 (RobloxMainWindow::fileSaveAs); logs SavePlaceToFileAs and prompts for a destination file path. |
| 8 | `savePlaceToRobloxAction` | Save to Roblox | `Studio.App.RBXMainWindow.SaveToRoblox` | `0xc6e590` | Executes SavePlaceToRobloxVerb@Studio@RBX::doIt (0xc6e590, vtable 0x3f4084c, registered at 0xc3fede) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc6e590, behavior not statically determined beyond verb class name. |
| 9 | `savePlaceToRobloxAsAction` | Save to Roblox As... | `Studio.App.RBXMainWindow.SaveToRobloxAsElps` | `0xc6e4d0` | Executes SavePlaceToRobloxAsVerb@Studio@RBX::doIt (0xc6e4d0, vtable 0x3f40868, registered at 0xc40148) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc6e4d0, behavior not statically determined beyond verb class name. |
| 10 | `publishToRobloxAction` | Publish to Roblox | `Studio.App.RBXMainWindow.PublishToRoblox` | `0xc6e260` | Executes PublishToRobloxVerb@Studio@RBX::doIt (0xc6e260, vtable 0x3f40884, registered at 0xc3ff76) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc6e260, behavior not statically determined beyond verb class name. |
| 11 | `publishToRobloxAsAction` | Publish to Roblox As... | `Studio.App.RBXMainWindow.PublishToRobloxAsElps` | `0xc6e0e0` | Executes PublishToRobloxAsVerb@Studio@RBX::doIt (0xc6e0e0, vtable 0x3f408a0, registered at 0xc4000e) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc6e0e0, behavior not statically determined beyond verb class name. |
| 12 | `downloadPlaceCopyAction` | Download a copy of the active document | `Studio.App.RBXMainWindow.DownloadActiveDocument` | `0xc2e5d9` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2e5d9, 0xc36f04); handler located at 0xc2e5d9, behavior not statically determined. |
| 13 | (separator) | --- | | `0x00ef0a8c` | Visual menu separator (QMenu::addSeparator at 0x00ef0a8c). |
| 14 | `Advanced` | **Advanced** | `Studio.App.RobloxRibbonMainWindow.Advanced` | `0x00ef0dca` | Submenu created by QMenu::addMenu (0x00ef0dca) inside parseAndCreateChildren (0x00ef01b0). |
| 15 | `fileOpenAutoSavesAction` | Advanced > Open Auto Saves | `Studio.App.RBXMainWindow.OpenAutoSaves` | `0x00ec15f0` | Connected at 0x00ed7fe9 (in 0x00ed7b60) to 0x00ec15f0 (RobloxMainWindow::fileOpenAutoSaves); opens QFileDialog::getOpenFileName (0x00ec1716) rooted at the auto-saves QDir::absolutePath (0x00ec16c9) and opens via 0x00ebff30. |
| 16 | `exportPlaceAction` | Advanced > Export as Obj | `Studio.App.RBXMainWindow.ExportAsObj` | `0xc8b8e0` | Executes ExportPlaceVerb@Studio@RBX::doIt (0xc8b8e0, vtable 0x3f425b8, registered at 0xc402ff) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc8b8e0, behavior not statically determined beyond verb class name. |
| 17 | `shortcutHelpAction` | Advanced > Customize Shortcuts... | `Studio.App.RBXMainWindow.CustomizeShortcutsElps` | `0x00ee55d0` | Connected at 0x00ed87c3 (in 0x00ed7b60) to 0x00ee55d0; lazily constructs shortcut config dialog via 0x02e45cf0 into this+0x548 and toggles hide/show+raise. |
| 18 | `managePluginsAction` | Advanced > Manage Plugins | `Studio.App.RBXMainWindow.ManagePlugins` | `0x02eefab5` | Plugin-backed action registered at 0x02eefab5 (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/PluginManagement.rbxm button 'sabuiltin_PluginManagement.rbxm_luaManagePluginsToolbar_luaManagePluginsButton'. |
| 19 | `flagEditorAction` | Advanced > Open Flag Editor | `Studio.App.RBXMainWindow.OpenFlagEditor` | `0x00ee5a50` | Connected at 0x00ed88b9 (in 0x00ed7b60) to 0x00ee5a50; checks internal flag gate 0x01932d60, lazily constructs Flag Editor dialog via 0x02e7c700 into this+335, and invokes 0x02e813f0. |
| 20 | (separator) | --- | | `0x00ef0a8c` | Visual menu separator (QMenu::addSeparator at 0x00ef0a8c). |
| 21 | `gameSettingsAction` | Game Settings... | `Studio.App.RBXMainWindow.GameSettings` | `0x00ec5e50` | Connected at 0x00ed84ea (in 0x00ed7b60) to 0x00ec5e50 (RobloxMainWindow::openGameSettingsDialog); looks up luaGameSettingsAction via UpdateUIManager (0x00c09560) and calls QAction::activate (0x00ec5ec0) to launch GameSettings.rbxm. |
| 22 | `settingsAction` | Settings... | `Studio.App.RBXMainWindow.SettingsElps` | `0x00ec6980` | Connected at 0x00ed8569 (in 0x00ed7b60) to 0x00ec6980 (RobloxMainWindow::openSettingsDialog); lazily constructs settings dialog via 0x02e469d0 and shows it. |
| 23 | `betaFeaturesAction` | Beta Features | `Studio.App.BetaFeatures.BetaFeatures` | `0x02e45aa0` | Connected via Qt5 slot lambda 0x00ec3900 (at 0x00ed85c6 in 0x00ed7b60) jumping to 0x02e45aa0 (Beta Features dialog). |
| 24 | `onlineHelpAction` | Online Help... | `Studio.App.RBXMainWindow.OnlineHelpElps` | `0x00ec5bf0` | Connected at 0x00ed8748 (in 0x00ed7b60) to 0x00ec5bf0; opens the Roblox documentation URL path 'learn-roblox/all-tutorials' (0x00ec5c31). |
| 25 | `aboutRobloxAction` | About Roblox Studio | `Studio.App.RBXMainWindow.AboutRobloxStudio` | `0x00ebc930` | Connected at 0x00ed86cd (in 0x00ed7b60) to 0x00ebc930 (RobloxMainWindow::aboutRoblox), calling 0x02e6f310 on this+0x464 to show the About Roblox Studio dialog. |

## 4. Ribbon tabs and groups (9 tabs, 48 groups)

### Tab: `Home` (Home)

#### Group: `Clipboard` (Clipboard)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `pasteAction` | Paste | action | `0xc333e6` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc333e6); handler located at 0xc333e6, behavior not statically determined. |
| `copyAction` | Copy | action | `0xc9bb30` | Executes CopyVerb@Studio@RBX::doIt (0xc9bb30, vtable 0x3f437bc, registered at 0xc332a7) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9bb30, behavior not statically determined beyond verb class name. |
| `cutAction` | Cut | action | `0xc9c5a0` | Executes CutVerb@Studio@RBX::doIt (0xc9c5a0, vtable 0x3f437a0, registered at 0xc3320f) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9c5a0, behavior not statically determined beyond verb class name. |
| `duplicateSelectionAction` | Duplicate | action | `0x14c4412` | Executes DuplicateSelectionVerb@Studio@RBX::doIt (0x14c4412, vtable 0x3f43824, registered at 0xc3367e) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0x14c4412, behavior not statically determined beyond verb class name. |

#### Group: `Tools` (Tools)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `advArrowToolAction` | Select | action | `0x02eedf21` | Plugin-backed action registered at 0x02eedf21 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/SelectDragger.rbxm button 'builtin_SelectDragger.rbxm_Home_Select' (also QSignalMapper -> 0x00ec7720). |
| `advTranslateAction` | Move | action | `0x02eee004` | Plugin-backed action registered at 0x02eee004 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/MoveDragger.rbxm button 'builtin_MoveDragger.rbxm_Home_Move' (also QSignalMapper -> 0x00ec7720). |
| `resizeAction` | Scale | action | `0x02eee0e7` | Plugin-backed action registered at 0x02eee0e7 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/ScaleDragger.rbxm button 'builtin_ScaleDragger.rbxm_Home_Scale' (also QSignalMapper -> 0x00ec7720). |
| `advRotateAction` | Rotate | action | `0x02eee1ca` | Plugin-backed action registered at 0x02eee1ca (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/RotateDragger.rbxm button 'builtin_RotateDragger.rbxm_Home_Rotate' (also QSignalMapper -> 0x00ec7720). |
| `draggerMode` | Mode: | combobox | `0xc7bb70` | Executes DraggerModeChangedVerb@Studio@RBX::doIt (0xc7bb70, vtable 0x3f418e4, registered at 0xc3deac) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7bb70, behavior not statically determined beyond verb class name. |
| (none) | Geometric | comboboxItem | `unresolved` | container/structural item without action id |
| (none) | Physical | comboboxItem | `unresolved` | container/structural item without action id |
| `toggleCollisionCheckAction` | Collisions | checkbox | `0xc7bd70` | Executes ToggleCollisionCheckVerb@Studio@RBX::doIt (0xc7bd70, vtable 0x3f41900, registered at 0xc3de21) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7bd70, behavior not statically determined beyond verb class name. |
| `toggleJointCreationAction` | Join Surfaces | checkbox | `0xc7be50` | Executes ToggleJointCreationVerb@Studio@RBX::doIt (0xc7be50, vtable 0x3f4191c, registered at 0xc3d991) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7be50, behavior not statically determined beyond verb class name. |

#### Group: `Terrain` (Terrain)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `toggleTerrainToolsDockAction` | Editor | action | `0x02eee4f2` | Plugin-backed action registered at 0x02eee4f2 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/TerrainToolsV2.rbxm button 'builtin_TerrainToolsV2.rbxm_TerrainToolsLuaToolbarName_Editor'. |

#### Group: `Insert` (Insert)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `luaToolboxAction` | Toolbox | action | `0x02eee659` | Plugin-backed action registered at 0x02eee659 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/Toolbox.rbxm button 'builtin_Toolbox.rbxm_luaToolboxToolbar_luaToolboxButton'. |
| `placePartAction` | Part | menuPopupButton | `0xc30268` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30268); handler located at 0xc30268, behavior not statically determined. |
| `insertBasicObject` | insertBasicObject | actionGroup | `0xc9a250` | Executes InsertObjectVerb@Studio@RBX::doIt (0xc9a250, vtable 0x3f43664, registered at 0xc33bdd) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9a250, behavior not statically determined beyond verb class name. |
| `PartLargeAction` | Block | action | `0xc3005a` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3005a); handler located at 0xc3005a, behavior not statically determined. |
| `SphereLargeAction` | Sphere | action | `0xc3006d` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3006d); handler located at 0xc3006d, behavior not statically determined. |
| `WedgeLargeAction` | Wedge | action | `0xc30083` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30083); handler located at 0xc30083, behavior not statically determined. |
| `CornerWedgeLargeAction` | Corner Wedge | action | `0xc30096` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30096); handler located at 0xc30096, behavior not statically determined. |
| `CylinderLargeAction` | Cylinder | action | `0xc300a9` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc300a9); handler located at 0xc300a9, behavior not statically determined. |
| (none) | (unnamed) | gallery | `unresolved` | container/structural item without action id |
| `insertBasicObject` | insertBasicObject | actionGroup | `0xc9a250` | Executes InsertObjectVerb@Studio@RBX::doIt (0xc9a250, vtable 0x3f43664, registered at 0xc33bdd) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9a250, behavior not statically determined beyond verb class name. |
| `PartLargeAction` | Block | action | `0xc3005a` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3005a); handler located at 0xc3005a, behavior not statically determined. |
| `SphereLargeAction` | Sphere | action | `0xc3006d` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3006d); handler located at 0xc3006d, behavior not statically determined. |
| `WedgeLargeAction` | Wedge | action | `0xc30083` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30083); handler located at 0xc30083, behavior not statically determined. |
| `CornerWedgeLargeAction` | Corner Wedge | action | `0xc30096` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30096); handler located at 0xc30096, behavior not statically determined. |
| `CylinderLargeAction` | Cylinder | action | `0xc300a9` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc300a9); handler located at 0xc300a9, behavior not statically determined. |
| `toggleUIMenuAction` | UI | action | `0xc93e60` | Executes ToggleUITabVerb@Studio@RBX::doIt (0xc93e60, vtable 0x3f42eec, registered at 0xc423ff) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc93e60, behavior not statically determined beyond verb class name. |

#### Group: `File` (File)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `meshImporterAction` | Import 3D | action | `0x02eef22e` | Plugin-backed action registered at 0x02eef22e (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/AssetImporter.rbxm button 'builtin_AssetImporter.rbxm_Mesh Importer_Import'. |

#### Group: `Edit` (Edit)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| (none) | (unnamed) | groupOptionsMenu | `unresolved` | container/structural item without action id |
| `colorFillActionAsTool` | Color Action as Tool | action | `0xc2dcbd` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2dcbd, 0xc36cd8); handler located at 0xc2dcbd, behavior not statically determined. |
| `materialManagerAction` | Material Manager | action | `0x02eeead5` | Plugin-backed action registered at 0x02eeead5 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/MaterialManager.rbxm button 'builtin_MaterialManager.rbxm_Edit_MaterialManager'. |
| `materialGeneratorAction` | Material Generator | action | `0x02eeebc5` | Plugin-backed action registered at 0x02eeebc5 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/MaterialGenerator.rbxm button 'builtin_MaterialGenerator.rbxm_MaterialGenerator_MaterialGenerator'. |
| `actionColorSelector` | Color | colorPicker | `0xc9df00` | Executes ColorVerb@Studio@RBX::doIt (0xc9df00, vtable 0x3f43994, registered at 0xc3d453) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9df00, behavior not statically determined beyond verb class name. |
| `groupSelectionAction` | Group | menuPopupButton | `0xc750d0` | Executes GroupSelectionUnderModelVerb@Studio@RBX::doIt (0xc750d0, vtable 0x3f4132c, registered at 0xc40621) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc750d0, behavior not statically determined beyond verb class name. |
| `groupSelectionAction` | Group As a Model | action | `0xc750d0` | Executes GroupSelectionUnderModelVerb@Studio@RBX::doIt (0xc750d0, vtable 0x3f4132c, registered at 0xc40621) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc750d0, behavior not statically determined beyond verb class name. |
| `groupSelectionFolderAction` | Group As a Folder | action | `0xc750d0` | Executes GroupSelectionUnderFolderVerb@Studio@RBX::doIt (0xc750d0, vtable 0x3f4134c, registered at 0xc406af) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc750d0, behavior not statically determined beyond verb class name. |
| `ungroupSelectionAction` | Ungroup | action | `0xc75580` | Executes UngroupSelectionVerb@Studio@RBX::doIt (0xc75580, vtable 0x3f4136c, registered at 0xc4073d) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc75580, behavior not statically determined beyond verb class name. |
| `lockAction` | Lock | menuPopupButton | `0xc3f95c` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3f95c); handler located at 0xc3f95c, behavior not statically determined. |
| `lockAction` | Lock Tool | action | `0xc3f95c` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3f95c); handler located at 0xc3f95c, behavior not statically determined. |
| `unlockAllAction` | Unlock All | action | `0xc3f9c2` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3f9c2); handler located at 0xc3f9c2, behavior not statically determined. |
| `anchorAction` | Anchor  | action | `0xc3d3ba` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3d3ba); handler located at 0xc3d3ba, behavior not statically determined. |

#### Group: `Test` (Test)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `playGameActionGroup` | Play | menuPopupButton | `0xc2fc22` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2fc22, 0xc2fd52); handler located at 0xc2fc22, behavior not statically determined. |
| `simulationPlayAction` | Play | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc413ea) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| `simulationPlayFromCameraAction` | Play Here | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc41533) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| `simulationRunAction` | Run | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc412a1) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| `simulationToggleAccuratePlaySoloAction` | Current: Client | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc4176d) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| `simulationResumeActionV2` | Resume | action | `0x02eef86c` | Plugin-backed action registered at 0x02eef86c (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/Debugger.rbxm button 'sabuiltin_Debugger.rbxm_Debugger_Resume'. |
| `simulationResetAction` | Stop | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc41650) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |

#### Group: `Settings` (Settings)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `luaGameSettingsAction` | Game Settings | action | `0x02eee90f` | Plugin-backed action registered at 0x02eee90f (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/GameSettings.rbxm button 'builtin_GameSettings.rbxm_gameSettingsToolbar_gameSettingsButton'. |

#### Group: `Team Test` (Team Test)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `startTeamTestAction` | Team Test | action | `0xc7a0f0` | Executes StartTeamTestVerb@Studio@RBX::doIt (0xc7a0f0, vtable 0x3f41578, registered at 0xc41ed6) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7a0f0, behavior not statically determined beyond verb class name. |
| `cleanupTeamTestAction` | Exit Game | action | `0x00ec1090` | Connected at 0x00ed8d57 (in 0x00ed7b60) to 0x00ec1090; stops and cleans up active Team Test session. |

### Tab: `Model` (Model)

#### Group: `Tools` (Tools)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `advArrowToolAction` | Select | action | `0x02eedf21` | Plugin-backed action registered at 0x02eedf21 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/SelectDragger.rbxm button 'builtin_SelectDragger.rbxm_Home_Select' (also QSignalMapper -> 0x00ec7720). |
| `advTranslateAction` | Move | action | `0x02eee004` | Plugin-backed action registered at 0x02eee004 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/MoveDragger.rbxm button 'builtin_MoveDragger.rbxm_Home_Move' (also QSignalMapper -> 0x00ec7720). |
| `resizeAction` | Scale | action | `0x02eee0e7` | Plugin-backed action registered at 0x02eee0e7 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/ScaleDragger.rbxm button 'builtin_ScaleDragger.rbxm_Home_Scale' (also QSignalMapper -> 0x00ec7720). |
| `advRotateAction` | Rotate | action | `0x02eee1ca` | Plugin-backed action registered at 0x02eee1ca (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/RotateDragger.rbxm button 'builtin_RotateDragger.rbxm_Home_Rotate' (also QSignalMapper -> 0x00ec7720). |
| `Transform` | Transform | action | `0x02eef711` | Plugin-backed action registered at 0x02eef711 (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/TransformDragger.rbxm button 'sabuiltin_TransformDragger.rbxm_Transform_Transform'. |
| `draggerMode` | Mode: | combobox | `0xc7bb70` | Executes DraggerModeChangedVerb@Studio@RBX::doIt (0xc7bb70, vtable 0x3f418e4, registered at 0xc3deac) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7bb70, behavior not statically determined beyond verb class name. |
| (none) | Geometric | comboboxItem | `unresolved` | container/structural item without action id |
| (none) | Physical | comboboxItem | `unresolved` | container/structural item without action id |
| `toggleCollisionCheckAction` | Collisions | checkbox | `0xc7bd70` | Executes ToggleCollisionCheckVerb@Studio@RBX::doIt (0xc7bd70, vtable 0x3f41900, registered at 0xc3de21) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7bd70, behavior not statically determined beyond verb class name. |
| `toggleJointCreationAction` | Join Surfaces | checkbox | `0xc7be50` | Executes ToggleJointCreationVerb@Studio@RBX::doIt (0xc7be50, vtable 0x3f4191c, registered at 0xc3d991) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7be50, behavior not statically determined beyond verb class name. |

#### Group: `Snap to Grid` (Snap to Grid)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `toggleRotateGridAction` | Rotate | checkbox | `0xc7e190` | Executes ToggleRotateGridVerb@Studio@RBX::doIt (0xc7e190, vtable 0x3f41b84, registered at 0xc342b9) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7e190, behavior not statically determined beyond verb class name. |
| `toggleDragGridAction` | Move | checkbox | `0xc7dcd0` | Executes ToggleDragGridVerb@Studio@RBX::doIt (0xc7dcd0, vtable 0x3f41b68, registered at 0xc34221) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7dcd0, behavior not statically determined beyond verb class name. |
| `setRotateIncrementAction` | Rotate - Edit | spinbox | `0xc3004b` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3004b, 0xc34189); handler located at 0xc3004b, behavior not statically determined. |
| `setDragGridIncrementAction` | Move - Edit | spinbox | `0xc7cd90` | Executes SetDragGridIncrementVerb@Studio@RBX::doIt (0xc7cd90, vtable 0x3f41b30, registered at 0xc340f1) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7cd90, behavior not statically determined beyond verb class name. |
| `setRotateIncrementAction` | Rotate - Edit | spinbox | `0xc3004b` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3004b, 0xc34189); handler located at 0xc3004b, behavior not statically determined. |
| `setDragGridIncrementAction` | Move - Edit | spinbox | `0xc7cd90` | Executes SetDragGridIncrementVerb@Studio@RBX::doIt (0xc7cd90, vtable 0x3f41b30, registered at 0xc340f1) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7cd90, behavior not statically determined beyond verb class name. |

#### Group: `Pivot` (Pivot)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `editPivotAction` | Edit Pivot | action | `0x02eee2d0` | Plugin-backed action registered at 0x02eee2d0 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/PivotEditor.rbxm button 'builtin_PivotEditor.rbxm_Pivot_EditPivot'. |
| `togglePivotSnapAction` | Snap | checkbox | `0xc34351` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc34351); handler located at 0xc34351, behavior not statically determined. |
| `clearPivotAction` | Reset | action | `0x02eee303` | Plugin-backed action registered at 0x02eee303 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/PivotEditor.rbxm button 'builtin_PivotEditor.rbxm_Pivot_ClearPivot'. |

#### Group: `Alignment` (Alignment)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `alignToolAction` | Align Tool | action | `0x02eee412` | Plugin-backed action registered at 0x02eee412 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/AlignmentTool.rbxm button 'builtin_AlignmentTool.rbxm_Alignment_AlignTool'. |

#### Group: `UI` (UI)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `RobloxUIEditor` | UI Editor | action | `0x02eee9f2` | Plugin-backed action registered at 0x02eee9f2 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/UIEditor.rbxm button 'builtin_UIEditor.rbxm_RobloxUIEditor_RobloxUIEditor'. |

#### Group: `Parts` (Parts)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| (none) | (unnamed) | groupOptionsMenu | `unresolved` | container/structural item without action id |
| `colorFillActionAsTool` | Color Action as Tool | action | `0xc2dcbd` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2dcbd, 0xc36cd8); handler located at 0xc2dcbd, behavior not statically determined. |
| `placePartAction` | Part | menuPopupButton | `0xc30268` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30268); handler located at 0xc30268, behavior not statically determined. |
| `insertBasicObject` | insertBasicObject | actionGroup | `0xc9a250` | Executes InsertObjectVerb@Studio@RBX::doIt (0xc9a250, vtable 0x3f43664, registered at 0xc33bdd) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9a250, behavior not statically determined beyond verb class name. |
| `PartLargeAction` | Block | action | `0xc3005a` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3005a); handler located at 0xc3005a, behavior not statically determined. |
| `SphereLargeAction` | Sphere | action | `0xc3006d` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3006d); handler located at 0xc3006d, behavior not statically determined. |
| `WedgeLargeAction` | Wedge | action | `0xc30083` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30083); handler located at 0xc30083, behavior not statically determined. |
| `CornerWedgeLargeAction` | Corner Wedge | action | `0xc30096` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30096); handler located at 0xc30096, behavior not statically determined. |
| `CylinderLargeAction` | Cylinder | action | `0xc300a9` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc300a9); handler located at 0xc300a9, behavior not statically determined. |
| (none) | (unnamed) | gallery | `unresolved` | container/structural item without action id |
| `insertBasicObject` | insertBasicObject | actionGroup | `0xc9a250` | Executes InsertObjectVerb@Studio@RBX::doIt (0xc9a250, vtable 0x3f43664, registered at 0xc33bdd) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9a250, behavior not statically determined beyond verb class name. |
| `PartLargeAction` | Block | action | `0xc3005a` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3005a); handler located at 0xc3005a, behavior not statically determined. |
| `SphereLargeAction` | Sphere | action | `0xc3006d` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3006d); handler located at 0xc3006d, behavior not statically determined. |
| `WedgeLargeAction` | Wedge | action | `0xc30083` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30083); handler located at 0xc30083, behavior not statically determined. |
| `CornerWedgeLargeAction` | Corner Wedge | action | `0xc30096` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30096); handler located at 0xc30096, behavior not statically determined. |
| `CylinderLargeAction` | Cylinder | action | `0xc300a9` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc300a9); handler located at 0xc300a9, behavior not statically determined. |
| `materialManagerAction` | Material Manager | action | `0x02eeead5` | Plugin-backed action registered at 0x02eeead5 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/MaterialManager.rbxm button 'builtin_MaterialManager.rbxm_Edit_MaterialManager'. |
| `actionColorSelector` | Color | colorPicker | `0xc9df00` | Executes ColorVerb@Studio@RBX::doIt (0xc9df00, vtable 0x3f43994, registered at 0xc3d453) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9df00, behavior not statically determined beyond verb class name. |
| `groupSelectionAction` | Group | menuPopupButton | `0xc750d0` | Executes GroupSelectionUnderModelVerb@Studio@RBX::doIt (0xc750d0, vtable 0x3f4132c, registered at 0xc40621) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc750d0, behavior not statically determined beyond verb class name. |
| `groupSelectionAction` | Group As a Model | action | `0xc750d0` | Executes GroupSelectionUnderModelVerb@Studio@RBX::doIt (0xc750d0, vtable 0x3f4132c, registered at 0xc40621) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc750d0, behavior not statically determined beyond verb class name. |
| `groupSelectionFolderAction` | Group As a Folder | action | `0xc750d0` | Executes GroupSelectionUnderFolderVerb@Studio@RBX::doIt (0xc750d0, vtable 0x3f4134c, registered at 0xc406af) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc750d0, behavior not statically determined beyond verb class name. |
| `ungroupSelectionAction` | Ungroup | action | `0xc75580` | Executes UngroupSelectionVerb@Studio@RBX::doIt (0xc75580, vtable 0x3f4136c, registered at 0xc4073d) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc75580, behavior not statically determined beyond verb class name. |
| `lockAction` | Lock | menuPopupButton | `0xc3f95c` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3f95c); handler located at 0xc3f95c, behavior not statically determined. |
| `lockAction` | Lock Tool | action | `0xc3f95c` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3f95c); handler located at 0xc3f95c, behavior not statically determined. |
| `unlockAllAction` | Unlock All | action | `0xc3f9c2` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3f9c2); handler located at 0xc3f9c2, behavior not statically determined. |
| `anchorAction` | Anchor  | action | `0xc3d3ba` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3d3ba); handler located at 0xc3d3ba, behavior not statically determined. |

#### Group: `Solid Modeling` (Solid Modeling)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `unionSelectionAction` | Union | action | `0xca15e0` | Executes UnionSelectionVerb@Studio@RBX::doIt (0xca15e0, vtable 0x3f43b50, registered at 0xc407cb) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xca15e0, behavior not statically determined beyond verb class name. |
| `intersectSelectionAction` | Intersect | action | `0xca0a90` | Executes IntersectSelectionVerb@Studio@RBX::doIt (0xca0a90, vtable 0x3f43b6c, registered at 0xc40874) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xca0a90, behavior not statically determined beyond verb class name. |
| `negateSelectionAction` | Negate | action | `0xca0ac0` | Executes NegateSelectionVerb@Studio@RBX::doIt (0xca0ac0, vtable 0x3f43b88, registered at 0xc40991) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xca0ac0, behavior not statically determined beyond verb class name. |
| `separateSelectionAction` | Separate | action | `0xca15b0` | Executes SeparateSelectionVerb@Studio@RBX::doIt (0xca15b0, vtable 0x3f43ba4, registered at 0xc40a1f) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xca15b0, behavior not statically determined beyond verb class name. |

#### Group: `Constraints` (Constraints)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `createConstraintAction` | Create | menuPopupButton | `0x7c7580` | Executes ShowConstraintToolVerb@Studio@RBX::doIt (0x7c7580, vtable 0x3f411fc, registered at 0xc3f29f) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0x7c7580, behavior not statically determined beyond verb class name. |
| `createRigidConstraintAction` | Rigid Constraint | action | `0xc85280` | Executes CreateRigidConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b728, registered at 0xc3e238) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createBallInSocketConstraintAction` | Ball in Socket | action | `0xc85280` | Executes CreateBallInSocketConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b76c, registered at 0xc3e324) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createHingeConstraintAction` | Hinge | action | `0xc85280` | Executes CreateHingeConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b7b8, registered at 0xc3e410) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createPrismaticConstraintAction` | Prismatic | action | `0xc85280` | Executes CreatePrismaticConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b88c, registered at 0xc3e810) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createCylindricalConstraintAction` | Cylindrical | action | `0xc85280` | Executes CreateCylindricalConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b844, registered at 0xc3e616) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createUniversalConstraintAction` | Universal | action | `0xc85280` | Executes CreateUniversalConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b8d4, registered at 0xc3e713) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createPlaneConstraintAction` | Plane | action | `0xc85280` | Executes CreatePlaneConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3bbe4, registered at 0xc3f657) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createRopeConstraintAction` | Rope | action | `0xc85280` | Executes CreateRopeConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b91c, registered at 0xc3e8bd) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createRodConstraintAction` | Rod | action | `0xc85280` | Executes CreateRodConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b960, registered at 0xc3e968) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createSpringConstraintAction` | Spring | action | `0xc85280` | Executes CreateSpringConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b9a0, registered at 0xc3ea13) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createTorsionSpringConstraintAction` | Torsion Spring | action | `0xc85280` | Executes CreateTorsionSpringConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b9e4, registered at 0xc3eabe) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createWeldConstraintAction` | Weld | action | `0xc863c0` | Executes CreateWeldVerb@Studio@RBX::doIt (0xc863c0, vtable 0x3f41f1c, registered at 0xc3ec0b) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc863c0, behavior not statically determined beyond verb class name. |
| `createNoCollisionConstraintAction` | No Collision | action | `0xc85b50` | Executes CreateNoCollisionConstraintVerb@Studio@RBX::doIt (0xc85b50, vtable 0x3f41f38, registered at 0xc3f004) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createAlignOrientationAction` | Align Orientation | action | `0xc85280` | Executes CreateOrientationConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3ba74, registered at 0xc3ecb6) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createAlignPositionAction` | Align Position | action | `0xc85280` | Executes CreateMoveToConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3ba30, registered at 0xc3eb69) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createVectorForceAction` | Vector Force | action | `0xc85280` | Executes CreateVectorForceConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3babc, registered at 0xc3ed61) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createLineForceAction` | Line Force | action | `0xc85280` | Executes CreateLineForceConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3bb04, registered at 0xc3ee0c) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createTorqueAction` | Torque | action | `0xc85280` | Executes CreateTorqueConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3bb4c, registered at 0xc3eeb7) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createAngularVelocityAction` | Angular Velocity | action | `0xc85280` | Executes CreateAngularVelocityActuatorConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3bb90, registered at 0xc3ef62) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createLinearVelocityConstraintAction` | Linear Velocity | action | `0xc85280` | Executes CreateLinearVelocityConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3bc28, registered at 0xc3f0af) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createAttachmentAction` | Attachment | action | `0xc3e13d` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3e13d); handler located at 0xc3e13d, behavior not statically determined. |
| `createConstraintAction` | Create | menuPopupButton | `0x7c7580` | Executes ShowConstraintToolVerb@Studio@RBX::doIt (0x7c7580, vtable 0x3f411fc, registered at 0xc3f29f) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0x7c7580, behavior not statically determined beyond verb class name. |
| (none) | (unnamed) | gallery | `unresolved` | container/structural item without action id |
| `createRigidConstraintAction` | Rigid Constraint | action | `0xc85280` | Executes CreateRigidConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b728, registered at 0xc3e238) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createBallInSocketConstraintAction` | Ball in Socket | action | `0xc85280` | Executes CreateBallInSocketConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b76c, registered at 0xc3e324) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createHingeConstraintAction` | Hinge | action | `0xc85280` | Executes CreateHingeConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b7b8, registered at 0xc3e410) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createPrismaticConstraintAction` | Prismatic | action | `0xc85280` | Executes CreatePrismaticConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b88c, registered at 0xc3e810) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createCylindricalConstraintAction` | Cylindrical | action | `0xc85280` | Executes CreateCylindricalConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b844, registered at 0xc3e616) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createUniversalConstraintAction` | Universal | action | `0xc85280` | Executes CreateUniversalConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b8d4, registered at 0xc3e713) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createRopeConstraintAction` | Rope | action | `0xc85280` | Executes CreateRopeConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b91c, registered at 0xc3e8bd) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createRodConstraintAction` | Rod | action | `0xc85280` | Executes CreateRodConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b960, registered at 0xc3e968) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createSpringConstraintAction` | Spring | action | `0xc85280` | Executes CreateSpringConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b9a0, registered at 0xc3ea13) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createTorsionSpringConstraintAction` | Torsion Spring | action | `0xc85280` | Executes CreateTorsionSpringConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3b9e4, registered at 0xc3eabe) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createWeldConstraintAction` | Weld | action | `0xc863c0` | Executes CreateWeldVerb@Studio@RBX::doIt (0xc863c0, vtable 0x3f41f1c, registered at 0xc3ec0b) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc863c0, behavior not statically determined beyond verb class name. |
| `createNoCollisionConstraintAction` | No Collision | action | `0xc85b50` | Executes CreateNoCollisionConstraintVerb@Studio@RBX::doIt (0xc85b50, vtable 0x3f41f38, registered at 0xc3f004) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createPlaneConstraintAction` | Plane | action | `0xc85280` | Executes CreatePlaneConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3bbe4, registered at 0xc3f657) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createAlignOrientationAction` | Align Orientation | action | `0xc85280` | Executes CreateOrientationConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3ba74, registered at 0xc3ecb6) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createAlignPositionAction` | Align Position | action | `0xc85280` | Executes CreateMoveToConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3ba30, registered at 0xc3eb69) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createVectorForceAction` | Vector Force | action | `0xc85280` | Executes CreateVectorForceConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3babc, registered at 0xc3ed61) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createLineForceAction` | Line Force | action | `0xc85280` | Executes CreateLineForceConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3bb04, registered at 0xc3ee0c) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createTorqueAction` | Torque | action | `0xc85280` | Executes CreateTorqueConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3bb4c, registered at 0xc3eeb7) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createAngularVelocityAction` | Angular Velocity | action | `0xc85280` | Executes CreateAngularVelocityActuatorConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3bb90, registered at 0xc3ef62) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createLinearVelocityConstraintAction` | Linear Velocity | action | `0xc85280` | Executes CreateLinearVelocityConstraintVerb@Studio@RBX::doIt (0xc85280, vtable 0x3f3bc28, registered at 0xc3f0af) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60) to enter constraint creation mode. |
| `createAttachmentAction` | Attachment | action | `0xc3e13d` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3e13d); handler located at 0xc3e13d, behavior not statically determined. |
| `showWeldsAction` | Show Welds | action | `0xc74190` | Executes ShowConstraintDetailsVerb@Studio@RBX::doIt (0xc74190, vtable 0x3f41218, registered at 0xc3f4ab) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc74190, behavior not statically determined beyond verb class name. |
| `showConstraintDetailsAction` | Constraint Details | action | `0xc74190` | Executes ShowConstraintDetailsVerb@Studio@RBX::doIt (0xc74190, vtable 0x3f41218, registered at 0xc3f428) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc74190, behavior not statically determined beyond verb class name. |
| `constraintDrawOnTopAction` | Draw On Top | action | `0xc73ba0` | Executes ConstraintDrawOnTopVerb_DEPRECATED@Studio@RBX::doIt (0xc73ba0, vtable 0x3f41250, registered at 0xc3f5ac) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc73ba0, behavior not statically determined beyond verb class name. |
| `constraintGizmoScaleAction` | Scale | spinbox | `0xc73c60` | Executes ConstraintGizmoScaleVerb@Studio@RBX::doIt (0xc73c60, vtable 0x3f41234, registered at 0xc3f527) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc73c60, behavior not statically determined beyond verb class name. |
| `constraintGizmoScaleAction` | Scale | spinbox | `0xc73c60` | Executes ConstraintGizmoScaleVerb@Studio@RBX::doIt (0xc73c60, vtable 0x3f41234, registered at 0xc3f527) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc73c60, behavior not statically determined beyond verb class name. |

#### Group: `Gameplay` (Gameplay)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `actionParticleEffects` | Effects | menuButton | `0xc3000e` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3000e); handler located at 0xc3000e, behavior not statically determined. |
| `insertBasicObject` | insertBasicObject | actionGroup | `0xc9a250` | Executes InsertObjectVerb@Studio@RBX::doIt (0xc9a250, vtable 0x3f43664, registered at 0xc33bdd) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9a250, behavior not statically determined beyond verb class name. |
| `Explosion` | Explosion | action | `0x00c3000e` | Effect gallery item under actionParticleEffects (0x00c3000e in 0x00c2fb90); passes instance class name 'Explosion' via QAction::data to RobloxIDEDoc::doHandleAction (0x00c2da60). |
| `Fire` | Fire | action | `0x00c3000e` | Effect gallery item under actionParticleEffects (0x00c3000e in 0x00c2fb90); passes instance class name 'Fire' via QAction::data to RobloxIDEDoc::doHandleAction (0x00c2da60). |
| `PointLight` | PointLight | action | `0x00c3000e` | Effect gallery item under actionParticleEffects (0x00c3000e in 0x00c2fb90); passes instance class name 'PointLight' via QAction::data to RobloxIDEDoc::doHandleAction (0x00c2da60). |
| `Smoke` | Smoke | action | `0x00c3000e` | Effect gallery item under actionParticleEffects (0x00c3000e in 0x00c2fb90); passes instance class name 'Smoke' via QAction::data to RobloxIDEDoc::doHandleAction (0x00c2da60). |
| `Trail` | Trail | action | `0x00c3000e` | Effect gallery item under actionParticleEffects (0x00c3000e in 0x00c2fb90); passes instance class name 'Trail' via QAction::data to RobloxIDEDoc::doHandleAction (0x00c2da60). |
| `Beam` | Beam | action | `0x00c3000e` | Effect gallery item under actionParticleEffects (0x00c3000e in 0x00c2fb90); passes instance class name 'Beam' via QAction::data to RobloxIDEDoc::doHandleAction (0x00c2da60). |
| `Sparkles` | Sparkles | action | `0x00c3000e` | Effect gallery item under actionParticleEffects (0x00c3000e in 0x00c2fb90); passes instance class name 'Sparkles' via QAction::data to RobloxIDEDoc::doHandleAction (0x00c2da60). |
| `SpotLight` | SpotLight | action | `0x00c3000e` | Effect gallery item under actionParticleEffects (0x00c3000e in 0x00c2fb90); passes instance class name 'SpotLight' via QAction::data to RobloxIDEDoc::doHandleAction (0x00c2da60). |
| `SurfaceLight` | SurfaceLight | action | `0x00c3000e` | Effect gallery item under actionParticleEffects (0x00c3000e in 0x00c2fb90); passes instance class name 'SurfaceLight' via QAction::data to RobloxIDEDoc::doHandleAction (0x00c2da60). |
| `ParticleEmitter` | ParticleEmitter | action | `0x00c3000e` | Effect gallery item under actionParticleEffects (0x00c3000e in 0x00c2fb90); passes instance class name 'ParticleEmitter' via QAction::data to RobloxIDEDoc::doHandleAction (0x00c2da60). |
| (none) | (unnamed) | gallery | `unresolved` | container/structural item without action id |
| `insertBasicObject` | insertBasicObject | actionGroup | `0xc9a250` | Executes InsertObjectVerb@Studio@RBX::doIt (0xc9a250, vtable 0x3f43664, registered at 0xc33bdd) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9a250, behavior not statically determined beyond verb class name. |
| `createExplosionAction` | Explosion | action | `0xc3036e` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3036e); handler located at 0xc3036e, behavior not statically determined. |
| `createFireAction` | Fire | action | `0xc30381` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30381); handler located at 0xc30381, behavior not statically determined. |
| `createPointLightAction` | PointLight | action | `0xc30391` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30391); handler located at 0xc30391, behavior not statically determined. |
| `createSmokeAction` | Smoke | action | `0xc303a1` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc303a1); handler located at 0xc303a1, behavior not statically determined. |
| `createTrailAction` | Trail | action | `0xc303b1` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc303b1); handler located at 0xc303b1, behavior not statically determined. |
| `createBeamAction` | Beam | action | `0xc303c1` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc303c1); handler located at 0xc303c1, behavior not statically determined. |
| `createSparklesAction` | Sparkles | action | `0xc303d1` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc303d1); handler located at 0xc303d1, behavior not statically determined. |
| `createSpotLightAction` | SpotLight | action | `0xc303e1` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc303e1); handler located at 0xc303e1, behavior not statically determined. |
| `createSurfaceLightAction` | SurfaceLight | action | `0xc303f4` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc303f4); handler located at 0xc303f4, behavior not statically determined. |
| `createParticleEmitterAction` | ParticleEmitter | action | `0xc30404` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30404); handler located at 0xc30404, behavior not statically determined. |
| `insertBasicObject` | insertBasicObject | actionGroup | `0xc9a250` | Executes InsertObjectVerb@Studio@RBX::doIt (0xc9a250, vtable 0x3f43664, registered at 0xc33bdd) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9a250, behavior not statically determined beyond verb class name. |
| `startLocationAction` | Spawn | action | `0xc300bc` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc300bc); handler located at 0xc300bc, behavior not statically determined. |

#### Group: `Advanced` (Advanced)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `toggleBasicObjectsDockAction` | Insert Object | action | `0x00d9cd9a` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9cd9a); toggles visibility of the corresponding Studio dock widget. |
| `insertModelAction` | Model | action | `0xc99b80` | Executes InsertModelVerb@Studio@RBX::doIt (0xc99b80, vtable 0x3f435e4, registered at 0xc40fdb) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc99b80, behavior not statically determined beyond verb class name. |
| `insertServiceAction` | Service | action | `unresolved` | unresolved (QAction created in Ui_RBXMainWindow::setupUi (0x5126e4, 0xedf5a4) but slot/verb dispatch target was not statically traced) |
| `collisionGroupsEditorAction` | Collision Groups | action | `0x02eef9d2` | Plugin-backed action registered at 0x02eef9d2 (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/CollisionGroupsEditor.rbxm button 'sabuiltin_CollisionGroupsEditor.rbxm_collisionGroupsEditorToolbar_collisionGroupsEditorButton'. |
| `executeScriptAction` | Run Script | action | `0xc2e417` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2e417); handler located at 0xc2e417, behavior not statically determined. |
| `insertBasicObject` | insertBasicObject | actionGroup | `0xc9a250` | Executes InsertObjectVerb@Studio@RBX::doIt (0xc9a250, vtable 0x3f43664, registered at 0xc33bdd) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9a250, behavior not statically determined beyond verb class name. |
| `ScriptLargeAction` | Script | action | `0xc30288` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30288); handler located at 0xc30288, behavior not statically determined. |
| `LocalScriptLargeAction` | LocalScript | action | `0xc30298` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30298); handler located at 0xc30298, behavior not statically determined. |
| `ModuleScriptLargeAction` | ModuleScript | action | `0xc302a8` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc302a8); handler located at 0xc302a8, behavior not statically determined. |

### Tab: `Avatar` (Avatar)

#### Group: `Tools` (Tools)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `advArrowToolAction` | Select | action | `0x02eedf21` | Plugin-backed action registered at 0x02eedf21 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/SelectDragger.rbxm button 'builtin_SelectDragger.rbxm_Home_Select' (also QSignalMapper -> 0x00ec7720). |
| `advTranslateAction` | Move | action | `0x02eee004` | Plugin-backed action registered at 0x02eee004 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/MoveDragger.rbxm button 'builtin_MoveDragger.rbxm_Home_Move' (also QSignalMapper -> 0x00ec7720). |
| `resizeAction` | Scale | action | `0x02eee0e7` | Plugin-backed action registered at 0x02eee0e7 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/ScaleDragger.rbxm button 'builtin_ScaleDragger.rbxm_Home_Scale' (also QSignalMapper -> 0x00ec7720). |
| `advRotateAction` | Rotate | action | `0x02eee1ca` | Plugin-backed action registered at 0x02eee1ca (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/RotateDragger.rbxm button 'builtin_RotateDragger.rbxm_Home_Rotate' (also QSignalMapper -> 0x00ec7720). |
| `Transform` | Transform | action | `0x02eef711` | Plugin-backed action registered at 0x02eef711 (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/TransformDragger.rbxm button 'sabuiltin_TransformDragger.rbxm_Transform_Transform'. |
| `draggerMode` | Mode: | combobox | `0xc7bb70` | Executes DraggerModeChangedVerb@Studio@RBX::doIt (0xc7bb70, vtable 0x3f418e4, registered at 0xc3deac) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7bb70, behavior not statically determined beyond verb class name. |
| (none) | Geometric | comboboxItem | `unresolved` | container/structural item without action id |
| (none) | Physical | comboboxItem | `unresolved` | container/structural item without action id |
| `toggleCollisionCheckAction` | Collisions | checkbox | `0xc7bd70` | Executes ToggleCollisionCheckVerb@Studio@RBX::doIt (0xc7bd70, vtable 0x3f41900, registered at 0xc3de21) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7bd70, behavior not statically determined beyond verb class name. |
| `toggleJointCreationAction` | Join Surfaces | checkbox | `0xc7be50` | Executes ToggleJointCreationVerb@Studio@RBX::doIt (0xc7be50, vtable 0x3f4191c, registered at 0xc3d991) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7be50, behavior not statically determined beyond verb class name. |

#### Group: `Snap to Grid` (Snap to Grid)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `toggleRotateGridAction` | Rotate | checkbox | `0xc7e190` | Executes ToggleRotateGridVerb@Studio@RBX::doIt (0xc7e190, vtable 0x3f41b84, registered at 0xc342b9) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7e190, behavior not statically determined beyond verb class name. |
| `toggleDragGridAction` | Move | checkbox | `0xc7dcd0` | Executes ToggleDragGridVerb@Studio@RBX::doIt (0xc7dcd0, vtable 0x3f41b68, registered at 0xc34221) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7dcd0, behavior not statically determined beyond verb class name. |
| `setRotateIncrementAction` | Rotate - Edit | spinbox | `0xc3004b` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3004b, 0xc34189); handler located at 0xc3004b, behavior not statically determined. |
| `setDragGridIncrementAction` | Move - Edit | spinbox | `0xc7cd90` | Executes SetDragGridIncrementVerb@Studio@RBX::doIt (0xc7cd90, vtable 0x3f41b30, registered at 0xc340f1) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7cd90, behavior not statically determined beyond verb class name. |
| `setRotateIncrementAction` | Rotate - Edit | spinbox | `0xc3004b` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3004b, 0xc34189); handler located at 0xc3004b, behavior not statically determined. |
| `setDragGridIncrementAction` | Move - Edit | spinbox | `0xc7cd90` | Executes SetDragGridIncrementVerb@Studio@RBX::doIt (0xc7cd90, vtable 0x3f41b30, registered at 0xc340f1) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7cd90, behavior not statically determined beyond verb class name. |

#### Group: `Accessory` (Accessory)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `layeredClothingEditorAction` | Accessory Fitting Tool | action | `0x02eeecb5` | Plugin-backed action registered at 0x02eeecb5 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/LayeredClothingEditor.rbxm button 'builtin_LayeredClothingEditor.rbxm_Avatar_LayeredClothingEditorButton'. |
| `createAccessoryAction` | Create Accessory | action | `0x02eeed98` | Plugin-backed action registered at 0x02eeed98 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/LayeredClothingEditor.rbxm button 'builtin_LayeredClothingEditor.rbxm_Avatar_CreateAccessory'. |

#### Group: `File` (File)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `meshImporterAction` | Import 3D | action | `0x02eef22e` | Plugin-backed action registered at 0x02eef22e (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/AssetImporter.rbxm button 'builtin_AssetImporter.rbxm_Mesh Importer_Import'. |

#### Group: `Rig` (Rig)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `rigBuilderAction` | Rig Builder | action | `0x02eeee7b` | Plugin-backed action registered at 0x02eeee7b (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/RigGenerator.rbxm button 'builtin_RigGenerator.rbxm_Rig Generator_Generate Rig'. |

#### Group: `Animation` (Animation)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `animationEditorAction` | Animation Editor | action | `0x02eeef5e` | Plugin-backed action registered at 0x02eeef5e (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/AnimationClipEditor.rbxm button 'builtin_AnimationClipEditor.rbxm_Animations_Animation Editor'. |

#### Group: `AvatarUnification` (Avatar Unification)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `r15migratorAction` | R15 Migrator | action | `0x02eef05b` | Plugin-backed action registered at 0x02eef05b (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/R15Migrator.rbxm button 'builtin_R15Migrator.rbxm_AvatarUnification_r15_migration_button'. |
| `robloxClassicAction` | Roblox Classic | action | `0x02eef14b` | Plugin-backed action registered at 0x02eef14b (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/RobloxClassic.rbxm button 'builtin_RobloxClassic.rbxm_AvatarUnification_RobloxClassicButton'. |

### Tab: `Test` (Test)

#### Group: `Simulation` (Simulation)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `playGameActionGroup` | Play | menuPopupButton | `0xc2fc22` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2fc22, 0xc2fd52); handler located at 0xc2fc22, behavior not statically determined. |
| `simulationPlayAction` | Play | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc413ea) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| `simulationPlayFromCameraAction` | Play Here | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc41533) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| `simulationRunAction` | Run | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc412a1) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| `simulationToggleAccuratePlaySoloAction` | Current: Client | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc4176d) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| `simulationPauseActionV2` | Pause | action | `0x02eef88c` | Plugin-backed action registered at 0x02eef88c (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/Debugger.rbxm button 'sabuiltin_Debugger.rbxm_Debugger_Pause'. |
| `simulationResumeActionV2` | Resume | action | `0x02eef86c` | Plugin-backed action registered at 0x02eef86c (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/Debugger.rbxm button 'sabuiltin_Debugger.rbxm_Debugger_Resume'. |
| `simulationResetAction` | Stop | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc41650) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |

#### Group: `Clients and Servers` (Clients and Servers)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `startServerAndPlayersAction` | Start | action | `0xc796b0` | Executes StartServerAndPlayerVerb@Studio@RBX::doIt (0xc796b0, vtable 0x3f4163c, registered at 0xc41e3c) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc796b0, behavior not statically determined beyond verb class name. |
| `serverMode` | serverMode | combobox | `0xc2f63d` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2f63d, 0xc2fb0f); handler located at 0xc2f63d, behavior not statically determined. |
| (none) | None | comboboxItem | `unresolved` | container/structural item without action id |
| (none) | Local Server | comboboxItem | `unresolved` | container/structural item without action id |
| `playersMode` | playersMode | combobox | `0xc2f807` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2f807, 0xc2facc); handler located at 0xc2f807, behavior not statically determined. |
| (none) | 0 Player | comboboxItem | `unresolved` | container/structural item without action id |
| (none) | 1 Player | comboboxItem | `unresolved` | container/structural item without action id |
| (none) | 2 Players | comboboxItem | `unresolved` | container/structural item without action id |
| (none) | 3 Players | comboboxItem | `unresolved` | container/structural item without action id |
| (none) | 4 Players | comboboxItem | `unresolved` | container/structural item without action id |
| (none) | 5 Players | comboboxItem | `unresolved` | container/structural item without action id |
| (none) | 6 Players | comboboxItem | `unresolved` | container/structural item without action id |
| (none) | 7 Players | comboboxItem | `unresolved` | container/structural item without action id |
| (none) | 8 Players | comboboxItem | `unresolved` | container/structural item without action id |
| `cleanupServersAndPlayersAction` | Cleanup | action | `0x00ebe1b0` | Connected at 0x00ed8cdc (in 0x00ed7b60) to 0x00ebe1b0; stops and cleans up spawned local test servers and player processes. |

#### Group: `Emulation` (Emulation)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `deviceEmulatorToggleAction` | Device | action | `0xc7ed50` | Executes EmulatorToggleVerb@Studio@RBX::doIt (0xc7ed50, vtable 0x3f41c3c, registered at 0xc42163) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7ed50, behavior not statically determined beyond verb class name. |
| `playerEmulatorToggleAction` | Player | action | `0x02eef3f4` | Plugin-backed action registered at 0x02eef3f4 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/PlayerEmulator.rbxm button 'builtin_PlayerEmulator.rbxm_luaPlayerEmulatorToolbar_luaPlayerEmulatorButton'. |

#### Group: `Audio` (Audio)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `audioToggleAction` | Mute | action | `0xc7ac50` | Executes AudioToggleVerb@Studio@RBX::doIt (0xc7ac50, vtable 0x3f417fc, registered at 0xc421fd) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7ac50, behavior not statically determined beyond verb class name. |

### Tab: `View` (View)

#### Group: `Show` (Show)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `toggleObjectExplorerDockAction` | Explorer | action | `0x00d9ce8e` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9ce8e); toggles visibility of the corresponding Studio dock widget. |
| `togglePropertiesDockAction` | Properties | action | `0x00d9cf0d` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9cf0d); toggles visibility of the corresponding Studio dock widget. |
| `toggleAssetManagerDockAction` | toggleAssetManagerDockAction | action | `0x02eef4d7` | Plugin-backed action registered at 0x02eef4d7 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/AssetManager.rbxm button 'builtin_AssetManager.rbxm_assetManagerToolbar_assetManagerToolButton'. |
| `luaToolboxAction` | Toolbox | action | `0x02eee659` | Plugin-backed action registered at 0x02eee659 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/Toolbox.rbxm button 'builtin_Toolbox.rbxm_luaToolboxToolbar_luaToolboxButton'. |
| `objectBrowserAction` | Object Browser | action | `0x00ec5ee0` | Connected at 0x00ed883e (in 0x00ed7b60) to 0x00ec5ee0 (Object Browser toggle/open); handler located at 0x00ec5ee0, behavior not statically determined. |
| `toggleOutputWindowDockAction` | Output | action | `0x00d9cf82` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9cf82); toggles visibility of the corresponding Studio dock widget. |
| `toggleScriptAnalysisDockAction` | Script Analysis | action | `0x00d9d06c` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9d06c); toggles visibility of the corresponding Studio dock widget. |
| `toggleCodeSnippetsDockAction` | Code Snippet | action | `0x00d9d1dd` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9d1dd); toggles visibility of the corresponding Studio dock widget. |
| `viewCommandBarAction` | Command Bar | action | `0x00a5e360` | Connected at 0x00ed893d (in 0x00ed7b60) via virtual slot thunk 0x00a5e360; toggles Command Bar visibility. |
| `toggleDiagnosticsDockAction` | Performance | action | `0x00d9cca8` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9cca8); toggles visibility of the corresponding Studio dock widget. |
| `toggleTaskSchedulerDockAction` | Task Scheduler | action | `0x00d9cd25` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9cd25); toggles visibility of the corresponding Studio dock widget. |
| `toggleScriptPerformanceDockAction` | Script Performance | action | `0x00d9ce0f` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9ce0f); toggles visibility of the corresponding Studio dock widget. |
| `toggleFindReplaceWidgetAction` | Find All / Replace All | action | `0x00d9cff9` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9cff9); toggles visibility of the corresponding Studio dock widget. |
| `toggleTeamCreateDockAction` | Team Create | action | `0x00d9d0e1` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9d0e1); toggles visibility of the corresponding Studio dock widget. |
| `toggleScriptRecoveryDockAction` | Script Recovery | action | `0x00d9d15f` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9d15f); toggles visibility of the corresponding Studio dock widget. |
| `toggleTerrainToolsDockAliasAction` | Terrain Editor | action | `0x00ed961f` | Wired inside RobloxMainWindow::setupActions (0x00ed7b60 at 0x00ed961f) as an alias to toggleTerrainToolsDockAction (builtin_TerrainToolsV2.rbxm). |
| `toggleDraftsDockAction` | Drafts | action | `0x02eef311` | Plugin-backed action registered at 0x02eef311 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/DraftsWidget.rbxm button 'builtin_DraftsWidget.rbxm_draftsToolbar_draftsButton'. |
| `toggleChatDockAction` | Team Chat | action | `0x00d9d25b` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9d25b); toggles visibility of the corresponding Studio dock widget. |
| `toggleStudioInternalDebuggerDockAction` | Internal Debug | action | `0x00d9d2d9` | Registered in UpdateUIManager::initDockWidgetActions (0x00d9cc70 at 0x00d9d2d9); toggles visibility of the corresponding Studio dock widget. |
| `toggleTagEditorDockAction` | Tag Editor | action | `0x02eef5c7` | Plugin-backed action registered at 0x02eef5c7 (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/TagEditor.rbxm button 'builtin_TagEditor.rbxm_tagEditorToolbar_TagEditor'. |
| `callStackDockWidgetActionV2` | Call Stack | action | `0x02eef809` | Plugin-backed action registered at 0x02eef809 (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/Debugger.rbxm button 'sabuiltin_Debugger.rbxm_Debugger_Callstack'. |
| `breakpointsDockWidgetActionV2` | Breakpoints | action | `0x02eef829` | Plugin-backed action registered at 0x02eef829 (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/Debugger.rbxm button 'sabuiltin_Debugger.rbxm_Debugger_Breakpoints'. |
| `watchDockWidgetActionV2` | Watch | action | `0x02eef84c` | Plugin-backed action registered at 0x02eef84c (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/Debugger.rbxm button 'sabuiltin_Debugger.rbxm_Debugger_Watch'. |
| `remoteDebugDockWidgetAction` | Remote Debugging | action | `unresolved` | unresolved (disabled in this build: string in .rdata (0x03f38c20) is renamed to DISABLED_remoteDebugDockWidgetAction) |

#### Group: `Layouts` (Layouts)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `layoutMenu` | Layout Manager | menuButton | `0x00c07050` | Built and populated in UpdateUIManager layout menu builder 0x00c07050 (at 0x00c0722b, gated by fflag StudioDockLayoutManager). |

#### Group: `Actions` (Actions)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `viewSelectorAction` | View Selector | action | `0x02eee73c` | Plugin-backed action registered at 0x02eee73c (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/ViewSelector.rbxm button 'builtin_ViewSelector.rbxm_ViewSelector_ViewSelector'. |
| `toggleGlobalWindControlDockAction` | Wind Direction | action | `0x02eee82c` | Plugin-backed action registered at 0x02eee82c (in 0x02eede90); delegates to BuiltInPlugins/Optimized_Embedded_Signature/WindControl.rbxm button 'builtin_WindControl.rbxm_windControl_WindControl'. |
| `actionFullScreen` | Full Screen | action | `0x00ee7070` | Connected at 0x00ed9d82 (in 0x00ed7b60) via QAction::toggled to 0x00ee7070; toggles Studio main window fullscreen mode. |
| `screenShotAction` | Screen Shot | action | `0x14c4412` | Executes ScreenshotVerb@Studio@RBX::doIt (0x14c4412, vtable 0x3f42b2c, registered at 0xc41d03) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0x14c4412, behavior not statically determined beyond verb class name. |
| `toggleVideoRecordAction` | Video Record | action | `0x14c4412` | Executes RecordToggleVerb@Studio@RBX::doIt (0x14c4412, vtable 0x3f42b78, registered at 0xc3bc73) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0x14c4412, behavior not statically determined beyond verb class name. |

#### Group: `Settings` (Settings)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `gridSizeToTwoAction` | 2 Studs | action | `0xc7be50` | Executes ToggleJointCreationVerb@Studio@RBX::doIt (0xc7be50, vtable 0x3f4191c, registered at 0xc3d9ff) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc7be50, behavior not statically determined beyond verb class name. |
| `gridSizeToFourAction` | 4 Studs | action | `0xc3da5b` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3da5b); handler located at 0xc3da5b, behavior not statically determined. |
| `gridSizeToSixteenAction` | 16 Studs | action | `0xc3dab7` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3dab7); handler located at 0xc3dab7, behavior not statically determined. |
| `toggle3DGridAction` | Show Grid | action | `0xc96680` | Executes Toggle3DGridVerb@Studio@RBX::doIt (0xc96680, vtable 0x3f42ff0, registered at 0xc42b6a) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc96680, behavior not statically determined beyond verb class name. |
| `toggleGridMaterialAction` | Grid Material | action | `0xc966c0` | Executes ToggleGridMaterialVerb@Studio@RBX::doIt (0xc966c0, vtable 0x3f4300c, registered at 0xc42bee) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc966c0, behavior not statically determined beyond verb class name. |
| `toggleWireframeRenderingAction` | Wireframe Rendering | action | `0xc967d0` | Executes ToggleWireframeRenderingVerb@Studio@RBX::doIt (0xc967d0, vtable 0x3f43028, registered at 0xc42c72) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc967d0, behavior not statically determined beyond verb class name. |
| `toggleUIVisibilityAction` | UI Visibility | action | `0xc96740` | Executes ToggleUIVisibilityVerb@Studio@RBX::doIt (0xc96740, vtable 0x3f43044, registered at 0xc42d1b) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc96740, behavior not statically determined beyond verb class name. |
| `switchWindowsMenu` | Switch Windows | menuButton | `0x00ed81a1` | Populated and wired inside RobloxMainWindow::setupActions (0x00ed7b60 at 0x00ed81a1) to switch between open Studio document windows. |
| `DEPRECATED_toggleBoundingBoxVisibilityAction` | Bounding Boxes | action | `0xc42e77` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc42e77); handler located at 0xc42e77, behavior not statically determined. |
| `selectionRenderModeGroup` | Selection Style | menuPopupButton | `0xc2fd98` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2fd98); handler located at 0xc2fd98, behavior not statically determined. |
| `setSelectionRenderModeAction` | setSelectionRenderModeAction | actionGroup | `0xc42e24` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc42e24); handler located at 0xc42e24, behavior not statically determined. |
| `viewOutlinesAction` | Outlines | action | `0xc2fdd0` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2fdd0); handler located at 0xc2fdd0, behavior not statically determined. |
| `viewBoundingBoxesAction` | Bounding Boxes | action | `0xc2fe08` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2fe08); handler located at 0xc2fe08, behavior not statically determined. |
| `viewBothAction` | Both | action | `0xc2fe40` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2fe40); handler located at 0xc2fe40, behavior not statically determined. |

#### Group: `Stats` (Stats)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `testStatsAction` | Stats | action | `0xc792e0` | Executes StartPlayerVerb@Studio@RBX::doIt (0xc792e0, vtable 0x3f415cc, registered at 0xc41ae6) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc792e0, behavior not statically determined beyond verb class name. |
| `testRenderStatsAction` | Render | action | `0xc36a74` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc36a74, 0xc41b42); handler located at 0xc36a74, behavior not statically determined. |
| `testPhysicsStatsAction` | Physics | action | `0xc36ab5` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc36ab5, 0xc41c02); handler located at 0xc36ab5, behavior not statically determined. |
| `testNetworkStatsAction` | Network | action | `0xc36af9` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc36af9, 0xc41bac); handler located at 0xc36af9, behavior not statically determined. |
| `testSummaryStatsAction` | Summary | action | `0xc36b3d` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc36b3d, 0xc41c5b); handler located at 0xc36b3d, behavior not statically determined. |
| `testClearStatsAction` | Clear | action | `0xc2e427` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2e427, 0xc36b81); handler located at 0xc2e427, behavior not statically determined. |

### Tab: `Plugins` (Plugins)

#### Group: `Tools` (Tools)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `managePluginsAction` | Manage Plugins | action | `0x02eefab5` | Plugin-backed action registered at 0x02eefab5 (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/PluginManagement.rbxm button 'sabuiltin_PluginManagement.rbxm_luaManagePluginsToolbar_luaManagePluginsButton'. |
| `openPluginsFolderAction` | Plugins Folder | action | `0x00ec6570` | Connected at 0x00ed8652 (in 0x00ed7b60) to 0x00ec6570 (RobloxMainWindow::openPluginsFolder); handler located at 0x00ec6570, behavior not statically determined beyond opening the local plugins folder. |

### Tab: `UI` (UI)

#### Group: `(unnamed)` ((unnamed))

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `createScreenGuiAction` | ScreenGUI | action | `0xc93270` | Executes CreateScreenGuiVerb@Studio@RBX::doIt (0xc93270, vtable 0x3f42cd0, registered at 0xc42495) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc93270, behavior not statically determined beyond verb class name. |

#### Group: ` ` ( )

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `createFrameAction` | Frame | action | `0xc92dc0` | Executes CreateFrameVerb@Studio@RBX::doIt (0xc92dc0, vtable 0x3f42cec, registered at 0xc4252b) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc92dc0, behavior not statically determined beyond verb class name. |
| `createScrollingFrameAction` | Scrolling Frame | action | `0xc934c0` | Executes CreateScrollingFrameVerb@Studio@RBX::doIt (0xc934c0, vtable 0x3f42d08, registered at 0xc425c1) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc934c0, behavior not statically determined beyond verb class name. |
| `createTextLabelAction` | Text Label | action | `0xc93970` | Executes CreateTextVerb@Studio@RBX::doIt (0xc93970, vtable 0x3f42d24, registered at 0xc4265c) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc93970, behavior not statically determined beyond verb class name. |
| `createTextButtonAction` | Text Button | action | `0xc937e0` | Executes CreateTextButtonVerb@Studio@RBX::doIt (0xc937e0, vtable 0x3f42d40, registered at 0xc426f7) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc937e0, behavior not statically determined beyond verb class name. |
| `createTextBoxAction` | Text Box | action | `0xc93650` | Executes CreateTextBoxVerb@Studio@RBX::doIt (0xc93650, vtable 0x3f42d5c, registered at 0xc42792) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc93650, behavior not statically determined beyond verb class name. |
| `createImageButtonAction` | Image Button | action | `0xc92f50` | Executes CreateImageButtonVerb@Studio@RBX::doIt (0xc92f50, vtable 0x3f42d78, registered at 0xc4282d) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc92f50, behavior not statically determined beyond verb class name. |
| `createImageLabelAction` | Image Label | action | `0xc930e0` | Executes CreateImageVerb@Studio@RBX::doIt (0xc930e0, vtable 0x3f42d94, registered at 0xc428c8) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc930e0, behavior not statically determined beyond verb class name. |

### Tab: `scriptMenu` (Script)

#### Group: `Clipboard` (Clipboard)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `pasteAction` | Paste | action | `0xc333e6` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc333e6); handler located at 0xc333e6, behavior not statically determined. |
| `cutAction` | Cut | action | `0xc9c5a0` | Executes CutVerb@Studio@RBX::doIt (0xc9c5a0, vtable 0x3f437a0, registered at 0xc3320f) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9c5a0, behavior not statically determined beyond verb class name. |
| `copyAction` | Copy | action | `0xc9bb30` | Executes CopyVerb@Studio@RBX::doIt (0xc9bb30, vtable 0x3f437bc, registered at 0xc332a7) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc9bb30, behavior not statically determined beyond verb class name. |

#### Group: `Navigate` (Navigate)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `goToPreviousScriptLocation` | Back | action | `unresolved` | unresolved (QAction created in Ui_RBXMainWindow::setupUi (0x5126d1, 0xee3b8b) but slot/verb dispatch target was not statically traced) |
| `goToNextScriptLocation` | Fwd | action | `unresolved` | unresolved (QAction created in Ui_RBXMainWindow::setupUi (0x5126c5, 0xee3b1f) but slot/verb dispatch target was not statically traced) |

#### Group: `Edit` (Edit)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `actionFindMenu` | Find | menuButton | `0x00b01c50` | Container menu for Find/Replace actions in RobloxScriptDoc (0x00b01c50 at 0x00b01ef2). |
| `findAction` | Find... | action | `0x00b14c60` | Handled in ScriptEditor/RobloxScriptDoc action dispatcher 0x00b14c60 (at 0x00b14dda) and 0x00b01c50 (at 0x00b01ec2); handler located at 0x00b14c60, behavior not statically determined. |
| `findNextAction` | Find Next | action | `0x00b14c60` | Handled in ScriptEditor/RobloxScriptDoc action dispatcher 0x00b14c60 (at 0x00b14eb6) and 0x00b14210 (at 0x00b142c9); handler located at 0x00b14c60, behavior not statically determined. |
| `findPreviousAction` | Find Previous | action | `0x00b14c60` | Handled in ScriptEditor/RobloxScriptDoc action dispatcher 0x00b14c60 (at 0x00b14ef7) and 0x00b14210 (at 0x00b142f9); handler located at 0x00b14c60, behavior not statically determined. |
| `FINDALL_GeneralCmd` | FINDALL_GeneralCmd | action | `0x00f11f40` | Resolved via ActionManager (dword_5837F38 -> 0x00f11f40, GeneralCmd namespace at 0x03f7a950); handler located at 0x00f11f40, behavior not statically determined. |
| `GOTOLINE_ScriptingCmd` | GOTOLINE_ScriptingCmd | action | `0x00f11f40` | Resolved via ActionManager (dword_5837F38 -> 0x00f11f40) using ScriptingCmd string GOTOLINE (0x03f660bc); handler located at 0x00f11f40, behavior not statically determined. |
| `quickOpenAction` | Quick Open | action | `0x00b03930` | Dispatched in RobloxScriptDoc::doHandleAction (0x00b03930 at 0x00b039f3); handler located at 0x00b03930, behavior not statically determined. |
| `quickOpenActionsAction` | Quick Open Actions | action | `0x00b03930` | Dispatched in RobloxScriptDoc::doHandleAction (0x00b03930 at 0x00b03a21); handler located at 0x00b03930, behavior not statically determined. |
| `INVOKESYMBOLS_ScriptingCmd` | INVOKESYMBOLS_ScriptingCmd | action | `0x00b15cba` | Registered as ScriptingCmd INVOKESYMBOLS in 0x00b15580; opens script symbol quick-jump. |
| `replaceAction` | Replace | action | `0xc2e5b6` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2e5b6); handler located at 0xc2e5b6, behavior not statically determined. |
| `actionSelectMenu` | Select | menuButton | `0xc30021` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc30021); handler located at 0xc30021, behavior not statically determined. |
| `selectAllAction` | Select All | action | `0xc3f81a` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc3f81a); handler located at 0xc3f81a, behavior not statically determined. |
| `selectParentsAction` | Select Parent(s) | action | `0xc6b430` | Executes SelectParentsVerb@Studio@RBX::doIt (0xc6b430, vtable 0x3f40790, registered at 0xc40aba) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc6b430, behavior not statically determined beyond verb class name. |
| `selectChildrenAction` | Select Children | action | `0xc6b430` | Executes SelectParentsVerb@Studio@RBX::doIt (0xc6b430, vtable 0x3f40790, registered at 0xc40b0d) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc6b430, behavior not statically determined beyond verb class name. |
| `expandAllAction` | Expand All | action | `0xca4680` | Executes ExpandAllVerb@Studio@RBX::doIt (0xca4680, vtable 0x3f43fb4, registered at 0xc40b94) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xca4680, behavior not statically determined beyond verb class name. |
| `collapseAllAction` | Collapse All | action | `0xca4430` | Executes CollapseAllVerb@Studio@RBX::doIt (0xca4430, vtable 0x3f43f50, registered at 0xc40cfe) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xca4430, behavior not statically determined beyond verb class name. |

#### Group: `Format` (Format)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `formatSelectionActionMenu` | Format Selection | menuButton | `0xc2fbea` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2fbea); handler located at 0xc2fbea, behavior not statically determined. |
| `FORMATSEL_ScriptingCmd` | FORMATSEL_ScriptingCmd | action | `0x00b15b4c` | Registered as ScriptingCmd FORMATSEL in 0x00b15580 (ActionManager 0x00f11f40); formats selected lines in active script editor. |
| `FORMATALL_ScriptingCmd` | FORMATALL_ScriptingCmd | action | `0x00e66240` | Registered as ScriptingCmd FORMATALL at 0x00b15b69 (in 0x00b15580), handler at 0x00e66240; formats the entire active script document. |

#### Group: `Test` (Test)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `playGameActionGroup` | Play | menuPopupButton | `0xc2fc22` | Dispatched via commonSlot (0x00ebea10) -> RobloxIDEDoc (referenced at 0xc2fc22, 0xc2fd52); handler located at 0xc2fc22, behavior not statically determined. |
| `simulationPlayAction` | Play | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc413ea) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| `simulationPlayFromCameraAction` | Play Here | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc41533) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| `simulationRunAction` | Run | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc412a1) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| `simulationToggleAccuratePlaySoloAction` | Current: Client | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc4176d) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |
| `simulationPauseActionV2` | Pause | action | `0x02eef88c` | Plugin-backed action registered at 0x02eef88c (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/Debugger.rbxm button 'sabuiltin_Debugger.rbxm_Debugger_Pause'. |
| `simulationResumeActionV2` | Resume | action | `0x02eef86c` | Plugin-backed action registered at 0x02eef86c (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/Debugger.rbxm button 'sabuiltin_Debugger.rbxm_Debugger_Resume'. |
| `simulationResetAction` | Stop | action | `0xc37610` | Executes BoundVerb@RBX::doIt (0xc37610, vtable 0x3f3b5dc, registered at 0xc41650) via commonSlot (0x00ebea10) -> RobloxIDEDoc::doHandleAction (0x00c2da60); handler located at 0xc37610, behavior not statically determined beyond verb class name. |

#### Group: `Debugger` (Debugger)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `stepIntoActionV2` | Step Into | action | `0x02eef8cf` | Plugin-backed action registered at 0x02eef8cf (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/Debugger.rbxm button 'sabuiltin_Debugger.rbxm_Debugger_StepInto'. |
| `stepOverActionV2` | Step Over | action | `0x02eef8ac` | Plugin-backed action registered at 0x02eef8ac (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/Debugger.rbxm button 'sabuiltin_Debugger.rbxm_Debugger_StepOver'. |
| `stepOutActionV2` | Step Out | action | `0x02eef8ef` | Plugin-backed action registered at 0x02eef8ef (in 0x02eef680); delegates to BuiltInStandalonePlugins/Optimized_Embedded_Signature/Debugger.rbxm button 'sabuiltin_Debugger.rbxm_Debugger_StepOut'. |

#### Group: `Debug Errors` (Debug Errors)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `neverBreakOnScriptErrorsAction` | Never | action | `0x00b5c4f0` | Handled by debugger error-break state dispatcher 0x00b5c4f0 (matched at 0x00b5c522; sets/checks dword_5B37530 == 0). |
| `breakOnAllScriptErrorsAction` | On All Exceptions | action | `0x00b5c4f0` | Handled by debugger error-break state dispatcher 0x00b5c4f0 (matched at 0x00b5c56c; sets/checks dword_5B37530 == 1). |
| `breakOnUnhandledScriptErrorsAction` | On Unhandled Exceptions | action | `0x00b5c4f0` | Handled by debugger error-break state dispatcher 0x00b5c4f0 (matched at 0x00b5c5b3; sets/checks dword_5B37530 == 2). |

#### Group: `Script Actions` (Actions)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `GOTOERR_ScriptingCmd` | GOTOERR_ScriptingCmd | action | `0x00b15c70` | Registered as ScriptingCmd GOTOERR in 0x00b15580; navigates to next script error. |
| `RELOADSCRIPT_ScriptingCmd` | RELOADSCRIPT_ScriptingCmd | action | `0x00f11f40` | Resolved via ActionManager (dword_5837F38 -> 0x00f11f40) using ScriptingCmd.RELOADSCRIPT (0x03f23787); handler located at 0x00f11f40, behavior not statically determined. |
| `applyScriptEditsAction` | Apply Edits | action | `0x00b03930` | Dispatched in RobloxScriptDoc::doHandleAction (0x00b03930 at 0x00b03a9b); handler located at 0x00b03930, behavior not statically determined. |
| `commitScriptAction` | Commit | action | `0x00b03930` | Dispatched in RobloxScriptDoc::doHandleAction (0x00b03930 at 0x00b03afd); handler located at 0x00b03930, behavior not statically determined. |
| `TOGGLECOMMENT_ScriptingCmd` | TOGGLECOMMENT_ScriptingCmd | action | `0x00e6cb20` | Registered as ScriptingCmd TOGGLECOMMENT at 0x00b15ce6 (in 0x00b15580), handler at 0x00e6cb20; toggles line comments in active script editor. |
| `UNFOLDALL_ScriptingCmd` | UNFOLDALL_ScriptingCmd | action | `0x00b15d12` | Registered as ScriptingCmd UNFOLDALL in 0x00b15580; unfolds all code folding regions. |
| `FOLDALL_ScriptingCmd` | FOLDALL_ScriptingCmd | action | `0x00b15d32` | Registered as ScriptingCmd FOLDALL in 0x00b15580; folds all code folding regions. |

### Tab: `diffMenu` (Diff Menu)

#### Group: `Navigate` (Navigate)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `goToPreviousHunkAction` | Previous | action | `0x00750803` | Handled in RobloxDiffDoc action handler around 0x00750803; handler located at 0x00750803, behavior not statically determined. |
| `goToNextHunkAction` | Next | action | `0x007507e3` | Handled in RobloxDiffDoc action handler around 0x007507e3; handler located at 0x007507e3, behavior not statically determined. |

#### Group: `View` (View)

| Action ID | Label | Kind | Handler address | Behavior |
|---|---|---|---|---|
| `expandAllDiffAction` | Expand All | action | `0x007507c3` | Handled in RobloxDiffDoc action handler around 0x007507c3; handler located at 0x007507c3, behavior not statically determined. |
| `collapseAllDiffAction` | Collapse All Folds | action | `0x00750783` | Handled in RobloxDiffDoc action handler around 0x00750783; handler located at 0x00750783, behavior not statically determined. |

## 5. Plugin-backed actions (all 57 built-in `.rbxm` plugins)

Binary bridge tables: `0x02eede90` (BuiltInPlugins) and `0x02eef680` (BuiltInStandalonePlugins).

| Plugin | Category | In binary bridge | Ribbon action IDs | Bridge registration addresses |
|---|---|---|---|---|
| `9SliceEditor.rbxm` | BuiltInPlugins | no | none | none |
| `AlignmentTool.rbxm` | BuiltInPlugins | yes | `alignToolAction` | `0x02eee412` |
| `AnimationClipEditor.rbxm` | BuiltInPlugins | yes | `animationEditorAction` | `0x02eeef5e` |
| `AssetImporter.rbxm` | BuiltInPlugins | yes | `meshImporterAction` | `0x02eef22e` |
| `AssetManager.rbxm` | BuiltInPlugins | yes | `toggleAssetManagerDockAction` | `0x02eef4d7` |
| `AudioDiscovery.rbxm` | BuiltInPlugins | no | none | none |
| `AvatarCompatibilityPreviewer.rbxm` | BuiltInPlugins | no | none | none |
| `AvatarImporter.rbxm` | BuiltInPlugins | no | none | none |
| `BootcampPlugin.rbxm` | BuiltInPlugins | no | none | none |
| `BulkFaceImporter.rbxm` | BuiltInPlugins | no | none | none |
| `CageMeshMigrationTool.rbxm` | BuiltInPlugins | no | none | none |
| `CompositorDebugger.rbxm` | BuiltInPlugins | no | none | none |
| `ConvertToPackage.rbxm` | BuiltInPlugins | no | none | none |
| `DebugVisualizerUI.rbxm` | BuiltInPlugins | no | none | none |
| `DeveloperInspector.rbxm` | BuiltInPlugins | no | none | none |
| `DeveloperStorybook.rbxm` | BuiltInPlugins | no | none | none |
| `DeviceEmulator.rbxm` | BuiltInPlugins | no | none | none |
| `DraftsWidget.rbxm` | BuiltInPlugins | yes | `toggleDraftsDockAction` | `0x02eef311` |
| `DynamicHeadExportTool.rbxm` | BuiltInPlugins | no | none | none |
| `ErrorReporterBuiltIn.rbxm` | BuiltInPlugins | no | none | none |
| `EventEmulator.rbxm` | BuiltInPlugins | no | none | none |
| `GameSettings.rbxm` | BuiltInPlugins | yes | `luaGameSettingsAction` | `0x02eee90f` |
| `GuiDevEnv.rbxm` | BuiltInPlugins | no | none | none |
| `InternalAvatarTools.rbxm` | BuiltInPlugins | no | none | none |
| `LayeredClothingEditor.rbxm` | BuiltInPlugins | yes | `layeredClothingEditorAction`, `createAccessoryAction` | `0x02eeecb5`, `0x02eeed98` |
| `LightGuides.rbxm` | BuiltInPlugins | no | none | none |
| `LocalizationTools.rbxm` | BuiltInPlugins | no | none | none |
| `ManageCollaborators.rbxm` | BuiltInPlugins | no | none | none |
| `MaterialGenerator.rbxm` | BuiltInPlugins | yes | `materialGeneratorAction` | `0x02eeebc5` |
| `MaterialManager.rbxm` | BuiltInPlugins | yes | `materialManagerAction` | `0x02eeead5` |
| `MaterialPicker.rbxm` | BuiltInPlugins | no | none | none |
| `MoveDragger.rbxm` | BuiltInPlugins | yes | `advTranslateAction` | `0x02eee004` |
| `NestedPackagePublisher.rbxm` | BuiltInPlugins | no | none | none |
| `PivotEditor.rbxm` | BuiltInPlugins | yes | `editPivotAction`, `clearPivotAction` | `0x02eee2d0`, `0x02eee303` |
| `PlayerEmulator.rbxm` | BuiltInPlugins | yes | `playerEmulatorToggleAction` | `0x02eef3f4` |
| `PublishPlaceAs.rbxm` | BuiltInPlugins | no | none | none |
| `R15Migrator.rbxm` | BuiltInPlugins | yes | `r15migratorAction` | `0x02eef05b` |
| `RigGenerator.rbxm` | BuiltInPlugins | yes | `rigBuilderAction` | `0x02eeee7b` |
| `RobloxClassic.rbxm` | BuiltInPlugins | yes | `robloxClassicAction` | `0x02eef14b` |
| `RotateDragger.rbxm` | BuiltInPlugins | yes | `advRotateAction` | `0x02eee1ca` |
| `ScaleDragger.rbxm` | BuiltInPlugins | yes | `resizeAction` | `0x02eee0e7` |
| `SelectDragger.rbxm` | BuiltInPlugins | yes | `advArrowToolAction` | `0x02eedf21` |
| `StyleEditor.rbxm` | BuiltInPlugins | no | none | none |
| `TagEditor.rbxm` | BuiltInPlugins | yes | `toggleTagEditorDockAction` | `0x02eef5c7` |
| `TerrainEditor.rbxm` | BuiltInPlugins | no | none | none |
| `TerrainToolsV2.rbxm` | BuiltInPlugins | yes | `toggleTerrainToolsDockAction` | `0x02eee4f2` |
| `Toolbox.rbxm` | BuiltInPlugins | yes | `luaToolboxAction` | `0x02eee659` |
| `TutorialLinks.rbxm` | BuiltInPlugins | no | none | none |
| `UIEditor.rbxm` | BuiltInPlugins | yes | `RobloxUIEditor` | `0x02eee9f2` |
| `ViewSelector.rbxm` | BuiltInPlugins | yes | `viewSelectorAction` | `0x02eee73c` |
| `WindControl.rbxm` | BuiltInPlugins | yes | `toggleGlobalWindControlDockAction` | `0x02eee82c` |
| `CollisionGroupsEditor.rbxm` | BuiltInStandalonePlugins | yes | `collisionGroupsEditorAction` | `0x02eef9d2` |
| `Debugger.rbxm` | BuiltInStandalonePlugins | yes | `callStackDockWidgetActionV2`, `breakpointsDockWidgetActionV2`, `watchDockWidgetActionV2`, `simulationResumeActionV2`, `simulationPauseActionV2`, `stepOverActionV2`, `stepIntoActionV2`, `stepOutActionV2` | `0x02eef809`, `0x02eef829`, `0x02eef84c`, `0x02eef86c`, `0x02eef88c`, `0x02eef8ac`, `0x02eef8cf`, `0x02eef8ef` |
| `ErrorReporter.rbxm` | BuiltInStandalonePlugins | no | none | none |
| `PluginManagement.rbxm` | BuiltInStandalonePlugins | yes | `managePluginsAction` | `0x02eefab5` |
| `TransformDragger.rbxm` | BuiltInStandalonePlugins | yes | `Transform` | `0x02eef711` |
| `UserInputPlayback.rbxm` | BuiltInStandalonePlugins | no | none | none |

## 6. Unresolved items (not statically determined)

Total unresolved entries: 26.

| Action ID | Label | Location | Reason |
|---|---|---|---|
| (none) | Geometric | Home/Tools | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | Physical | Home/Tools | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | (unnamed) | Home/Insert | XML Gallery element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | (unnamed) | Home/Edit | XML groupoptionsmenu element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | Geometric | Model/Tools | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | Physical | Model/Tools | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | (unnamed) | Model/Parts | XML groupoptionsmenu element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | (unnamed) | Model/Constraints | XML Gallery element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | (unnamed) | Model/Gameplay | XML Gallery element has no name/action attribute in RobloxStudioRibbon.xml |
| `insertServiceAction` | Service | Model/Advanced | QAction created in Ui_RBXMainWindow::setupUi (0x5126e4, 0xedf5a4) but slot/verb dispatch target was not statically traced |
| (none) | Geometric | Avatar/Tools | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | Physical | Avatar/Tools | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | None | Test/Clients and Servers | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | Local Server | Test/Clients and Servers | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | 0 Player | Test/Clients and Servers | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | 1 Player | Test/Clients and Servers | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | 2 Players | Test/Clients and Servers | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | 3 Players | Test/Clients and Servers | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | 4 Players | Test/Clients and Servers | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | 5 Players | Test/Clients and Servers | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | 6 Players | Test/Clients and Servers | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | 7 Players | Test/Clients and Servers | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| (none) | 8 Players | Test/Clients and Servers | XML comboboxitem element has no name/action attribute in RobloxStudioRibbon.xml |
| `remoteDebugDockWidgetAction` | Remote Debugging | View/Show | disabled in this build: string in .rdata (0x03f38c20) is renamed to DISABLED_remoteDebugDockWidgetAction |
| `goToPreviousScriptLocation` | Back | scriptMenu/Navigate | QAction created in Ui_RBXMainWindow::setupUi (0x5126d1, 0xee3b8b) but slot/verb dispatch target was not statically traced |
| `goToNextScriptLocation` | Fwd | scriptMenu/Navigate | QAction created in Ui_RBXMainWindow::setupUi (0x5126c5, 0xee3b1f) but slot/verb dispatch target was not statically traced |
