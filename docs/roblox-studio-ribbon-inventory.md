# Roblox Studio ribbon inventory

Generated from `RobloxStudioRibbon.xml` (99179 bytes, 639 lines) by `tooling/studio-ribbon-inventory.mjs`. Full machine-readable tree: [roblox-studio-ribbon-inventory.json](roblox-studio-ribbon-inventory.json).

## Summary

- Quick Access Bar items: 12 (5 visible by default)
- File system menu items: 25 (including Advanced submenu)
- Ribbon tabs: 9 (6 default visible, 3 contextual)
- Ribbon groups: 48
- Ribbon items (including nested menus, galleries, combobox items, and group option menus): 373
- Action nodes: 270 (39 with `type="plugin"`)
- Condition-gated items: 39 with `fflag`, 3 with `debugOnly="true"`
- Inline XML `shortcut` attributes: 0 (shortcuts are bound in C++ action registration and `RobloxInputConfigDialog`, not in `RobloxStudioRibbon.xml`)

## Quick access bar

| Order | Action ID | Default visible |
|---:|---|---|
| 1 | `fileNewAction` | true |
| 2 | `fileOpenAction` | false |
| 3 | `fileOpenRecentAction` | false |
| 4 | `fileSaveAction` | false |
| 5 | `undoAction` | true |
| 6 | `redoAction` | true |
| 7 | `simulationPlayAction` | true |
| 8 | `simulationResetAction` | true |
| 9 | `cutAction` | false |
| 10 | `copyAction` | false |
| 11 | `pasteAction` | false |
| 12 | `duplicateSelectionAction` | false |

## Ribbon tabs and groups

| Tab ID | Text key | Visibility / conditions | Group ID | Direct items | Nested items | Plugin actions |
|---|---|---|---|---:|---:|---|
| `Home` | `Studio.Common.Action.Home` | always | `Clipboard` | 4 | 4 | none |
| `Home` | `Studio.Common.Action.Home` | always | `Tools` | 8 | 10 | none |
| `Home` | `Studio.Common.Action.Home` | always | `Terrain` | 1 | 1 | `toggleTerrainToolsDockAction` |
| `Home` | `Studio.Common.Action.Home` | always | `Insert` | 5 | 18 | `luaToolboxAction` |
| `Home` | `Studio.Common.Action.Home` | always | `File` | 1 | 1 | `meshImporterAction` |
| `Home` | `Studio.Common.Action.Home` | always | `Edit` | 8 | 15 | `materialManagerAction`, `materialGeneratorAction` |
| `Home` | `Studio.Common.Action.Home` | always | `Test` | 4 | 7 | `simulationResumeActionV2` |
| `Home` | `Studio.Common.Action.Home` | always | `Settings` | 1 | 1 | none |
| `Home` | `Studio.Common.Action.Home` | always | `Team Test` | 3 | 3 | none |
| `Model` | `Studio.App.RobloxRibbonMainWindow.Model` | always | `Tools` | 9 | 11 | `Transform` |
| `Model` | `Studio.App.RobloxRibbonMainWindow.Model` | always | `Snap to Grid` | 7 | 7 | none |
| `Model` | `Studio.App.RobloxRibbonMainWindow.Model` | always | `Pivot` | 3 | 3 | none |
| `Model` | `Studio.App.RobloxRibbonMainWindow.Model` | always | `Alignment` | 1 | 1 | `alignToolAction` |
| `Model` | `Studio.App.RobloxRibbonMainWindow.Model` | always | `UI` | 1 | 1 | `RobloxUIEditor` |
| `Model` | `Studio.App.RobloxRibbonMainWindow.Model` | always | `Parts` | 9 | 29 | `materialManagerAction` |
| `Model` | `Studio.App.RobloxRibbonMainWindow.Model` | always | `Solid Modeling` | 4 | 4 | none |
| `Model` | `Studio.App.RobloxRibbonMainWindow.Model` | always | `Constraints` | 8 | 55 | none |
| `Model` | `Studio.App.RobloxRibbonMainWindow.Model` | always | `Gameplay` | 2 | 26 | none |
| `Model` | `Studio.App.RobloxRibbonMainWindow.Model` | always | `Advanced` | 6 | 9 | `collisionGroupsEditorAction` |
| `Avatar` | `Studio.App.RobloxRibbonMainWindow.Avatar` | fflag=AvatarPluginsTab3 | `Tools` | 9 | 11 | `Transform` |
| `Avatar` | `Studio.App.RobloxRibbonMainWindow.Avatar` | fflag=AvatarPluginsTab3 | `Snap to Grid` | 7 | 7 | none |
| `Avatar` | `Studio.App.RobloxRibbonMainWindow.Avatar` | fflag=AvatarPluginsTab3 | `Accessory` (fflag=EnableAccessoryTool) | 2 | 2 | `layeredClothingEditorAction`, `createAccessoryAction` |
| `Avatar` | `Studio.App.RobloxRibbonMainWindow.Avatar` | fflag=AvatarPluginsTab3 | `File` | 1 | 1 | `meshImporterAction` |
| `Avatar` | `Studio.App.RobloxRibbonMainWindow.Avatar` | fflag=AvatarPluginsTab3 | `Rig` | 1 | 1 | `rigBuilderAction` |
| `Avatar` | `Studio.App.RobloxRibbonMainWindow.Avatar` | fflag=AvatarPluginsTab3 | `Animation` | 1 | 1 | `animationEditorAction` |
| `Avatar` | `Studio.App.RobloxRibbonMainWindow.Avatar` | fflag=AvatarPluginsTab3 | `AvatarUnification` (fflag=AvatarUnificationToolbar) | 2 | 2 | `r15migratorAction`, `robloxClassicAction` |
| `Test` | `Studio.App.RobloxRibbonMainWindow.Test` | always | `Simulation` | 5 | 8 | `simulationPauseActionV2`, `simulationResumeActionV2` |
| `Test` | `Studio.App.RobloxRibbonMainWindow.Test` | always | `Clients and Servers` | 6 | 17 | none |
| `Test` | `Studio.App.RobloxRibbonMainWindow.Test` | always | `Emulation` | 3 | 3 | none |
| `Test` | `Studio.App.RobloxRibbonMainWindow.Test` | always | `Audio` | 1 | 1 | none |
| `View` | `Studio.App.RobloxRibbonMainWindow.View` | always | `Show` | 26 | 26 | `callStackDockWidgetActionV2`, `breakpointsDockWidgetActionV2`, `watchDockWidgetActionV2` |
| `View` | `Studio.App.RobloxRibbonMainWindow.View` | always | `Layouts` (fflag=StudioDockLayoutManager) | 1 | 1 | none |
| `View` | `Studio.App.RobloxRibbonMainWindow.View` | always | `Actions` | 5 | 5 | `viewSelectorAction`, `toggleGlobalWindControlDockAction` |
| `View` | `Studio.App.RobloxRibbonMainWindow.View` | always | `Settings` | 11 | 15 | none |
| `View` | `Studio.App.RobloxRibbonMainWindow.View` | always | `Stats` | 6 | 6 | none |
| `Plugins` | `Studio.App.RobloxRibbonMainWindow.Plugins` | always | `Tools` | 2 | 2 | none |
| `UI` | `Studio.App.RBXMainWindow.UI` | visible=false, context=UI | `(unnamed)` | 1 | 1 | `createScreenGuiAction` |
| `UI` | `Studio.App.RBXMainWindow.UI` | visible=false, context=UI | `(unnamed)` | 7 | 7 | `createFrameAction`, `createScrollingFrameAction`, `createTextLabelAction`, `createTextButtonAction`, `createTextBoxAction`, `createImageButtonAction`, `createImageLabelAction` |
| `scriptMenu` | `Studio.App.RobloxRibbonMainWindow.Script` | visible=false, context=Script | `Clipboard` | 3 | 3 | none |
| `scriptMenu` | `Studio.App.RobloxRibbonMainWindow.Script` | visible=false, context=Script | `Navigate` | 2 | 2 | none |
| `scriptMenu` | `Studio.App.RobloxRibbonMainWindow.Script` | visible=false, context=Script | `Edit` | 3 | 16 | none |
| `scriptMenu` | `Studio.App.RobloxRibbonMainWindow.Script` | visible=false, context=Script | `Format` | 1 | 3 | none |
| `scriptMenu` | `Studio.App.RobloxRibbonMainWindow.Script` | visible=false, context=Script | `Test` | 5 | 8 | `simulationPauseActionV2`, `simulationResumeActionV2` |
| `scriptMenu` | `Studio.App.RobloxRibbonMainWindow.Script` | visible=false, context=Script | `Debugger` (debugOnly) | 3 | 3 | `stepIntoActionV2`, `stepOverActionV2`, `stepOutActionV2` |
| `scriptMenu` | `Studio.App.RobloxRibbonMainWindow.Script` | visible=false, context=Script | `Debug Errors` (debugOnly) | 3 | 3 | none |
| `scriptMenu` | `Studio.App.RobloxRibbonMainWindow.Script` | visible=false, context=Script | `Script Actions` | 8 | 8 | none |
| `diffMenu` | `Studio.App.RobloxRibbonMainWindow.DiffMenu` | visible=false, context=Script tools | `Navigate` | 2 | 2 | none |
| `diffMenu` | `Studio.App.RobloxRibbonMainWindow.DiffMenu` | visible=false, context=Script tools | `View` | 2 | 2 | none |
