# Roblox Studio open replica specification

This document specifies the UI layout, window hierarchy, rendering pipeline, place loading flow, import surface, and browser OAuth login IPC of the staged `RobloxStudioBeta.exe` binary shipped in vibeOS. All addresses are 32-bit virtual addresses (VAs) in `RobloxStudioBeta.exe` (PE32 `pei-i386`, `ImageBase = 0x00400000`, `ImageSize = 0x05f2c000`, SHA-256 `1f2956b5217887b877eefef8c37d60ddceb3c8e6f5091dcd6e2766872f2ba837`, compiled 2023-05-30). Upstream reference for an open-source replica: `https://github.com/kiemfp/Roblox`.

## Binary inventory

The staged Studio distribution (138 MiB top-level binaries and XML configs; 6,099 total files / 369,135,346 bytes when chunked into `public/app-bundles/roblox-studio/` via `manifest.json`) contains the following top-level binaries and configs:

### Main executable and companion DLLs

| Path (relative to staged Studio root) | Size (bytes) | Role |
|---|---:|---|
| `RobloxStudioBeta.exe` | 94,935,168 | Main Studio executable (PE32 x86, Qt5 + Qtitan + Roblox engine) |
| `Qt5Core.dll` | 5,444,592 | Qt 5 core object model, event loop, QFile, QString, QMetaObject |
| `Qt5Gui.dll` | 5,720,048 | Qt 5 windowing, QPainter, QImage, OpenGL surface abstraction |
| `Qt5Widgets.dll` | 4,487,664 | Qt 5 desktop widgets (QMainWindow, QDockWidget, QFileDialog, QTreeWidget) |
| `Qt5Quick.dll` | 3,529,200 | Qt Quick scene graph (Start Page QML view) |
| `Qt5Qml.dll` | 3,013,616 | QML engine for Start Page and modern Studio views |
| `Qt5QuickTemplates2.dll` | 942,576 | Qt Quick Controls 2 templates |
| `Qt5Network.dll` | 843,248 | `QLocalServer` / `QLocalSocket` named-pipe IPC and Qt HTTP helpers |
| `Qt5QuickParticles.dll` | 399,856 | Qt Quick particle effects |
| `Qt5QmlModels.dll` | 356,848 | QML list/item models |
| `Qt5OpenGL.dll` | 275,440 | Legacy Qt OpenGL module |
| `Qt5PrintSupport.dll` | 272,880 | Qt print support |
| `Qt5QuickShapes.dll` | 180,208 | Qt Quick vector shapes |
| `Qt5Xml.dll` | 178,672 | `QDomDocument` / `QDomElement` (parses `RobloxStudioRibbon.xml`) |
| `Qt5Sql.dll` | 168,944 | Qt SQL driver layer |
| `Qt5QuickControls2.dll` | 143,856 | Qt Quick Controls 2 |
| `Qt5QmlWorkerScript.dll` | 53,232 | QML worker script support |
| `Qt5Concurrent.dll` | 33,776 | Qt concurrent helpers |
| `QtitanRibbon.dll` | 3,173,376 | Developer Machines QtitanRibbon (`RibbonMainWindow`, `RibbonBar`, `RibbonQuickAccessBar`) |
| `QtitanBase.dll` | 1,104,384 | Qtitan shared style and window base (`Office2016Style`) |
| `QtitanDocking.dll` | 513,024 | QtitanDocking (`DockPanelManager`, `DockWidgetPanel`, `DockDocumentPanel`) |
| `libfbxsdk.dll` | 8,212,864 | Autodesk FBX SDK (3D mesh/avatar import and export) |
| `d3dcompiler_47.dll` | 4,111,304 | Direct3D HLSL compiler |
| `libGLESv2.dll` | 2,955,248 | ANGLE OpenGL ES 2.0/3.0 runtime (used by Qt Quick / Web views) |
| `d3dcsx_47.dll` | 1,856,456 | Direct3D compute shader extensions |
| `sgCore.dll` | 890,368 | Solid modeling / CSG geometry kernel |
| `libEGL.dll` | 27,632 | ANGLE EGL loader |
| `Plugins/Qt5/platforms/qwindows.dll` | 1,228,784 | Qt5 Win32 platform plugin (HWND creation, message pump, DPI) |
| `Plugins/Qt5/imageformats/qjpeg.dll` | 394,224 | Qt5 JPEG decoder plugin |
| `Plugins/Qt5/styles/qwindowsvistastyle.dll` | 134,640 | Qt5 Windows Vista native style plugin |
| `Plugins/Qt5/imageformats/qgif.dll` | 38,384 | Qt5 GIF decoder plugin |

### Staged configuration, shaders, and built-in plugins

- `AppSettings.xml` (144 bytes): sets `<ContentFolder>content</ContentFolder>` and `<BaseUrl>https://roblox.in.net</BaseUrl>`.
- `GlobalSettings_13.xml` (378 bytes): sets `<Item class="RenderSettings">` with `<token name="GraphicsMode">9</token>`.
- `RobloxStudioRibbon.xml` (99,179 bytes, 639 lines): declarative XML definition of the Quick Access Bar, File system menu, and all 9 Ribbon tabs (6 always-visible and 3 contextual).
- `Places/Crossroads.rbxl` (1,254,798 bytes): staged local binary place file.
- `shaders/`: 6 precompiled shader packs totaling 19.6 MiB (`shaders_d3d10.pack`, `shaders_d3d10_1.pack`, `shaders_d3d11.pack`, `shaders_glsl.pack`, `shaders_glsl3.pack`, `shaders_vulkan_desktop.pack`). No D3D9 shader pack is present.
- `BuiltInPlugins/Optimized_Embedded_Signature/` (51 `.rbxm` plugins) and `BuiltInStandalonePlugins/Optimized_Embedded_Signature/` (6 `.rbxm` plugins): Toolbox, AssetManager, TerrainEditor, TerrainToolsV2, MaterialManager, MaterialGenerator, AnimationClipEditor, Debugger, DeviceEmulator, PlayerEmulator, GameSettings, AlignmentTool, PivotEditor, SelectDragger, MoveDragger, ScaleDragger, RotateDragger, TransformDragger, UIEditor, ViewSelector, TagEditor, CollisionGroupsEditor, PluginManagement, and others.

## IDA Pro reverse-engineering findings

### PE section map

| Section | Virtual Address | Size | Permissions | Purpose |
|---|---:|---:|---|---|
| `.text` | `0x00401000` | `0x0310c000` | `rx` | Native x86 application and engine code |
| `.idata` | `0x0350d000` | `0x00005968` | `r` | Import Address Table (IAT) |
| `.rdata` | `0x03512968` | `0x0231d698` | `r` | Read-only strings, vtables, `QMetaObject` static structs |
| `.data` | `0x05830000` | `0x0079b000` | `rw` | Mutable globals and Qt5 `QByteArrayData` meta-object strings |
| `.vmpx` | `0x05fcb000` | `0x00001000` | `r` | Reserved stub section |
| `.rodata` | `0x05fcc000` | `0x00001000` | `r` | Read-only data |
| `_RDATA` | `0x05fcd000` | `0x00016000` | `r` | Auxiliary read-only data |

### Key functions, symbols, and string evidence

| Address | Symbol / Label | Evidence and what it proves |
|---|---|---|
| `0x00eb5ff0` | `RobloxMainWindow` setup | References `"RobloxMainWindow"` (`0x03f70570`, xref `0x00eb613b`) and `QMetaObject` at `0x04d66540` (class string in `.data` at `0x058878c0`). |
| `0x00ef6de0` | `RobloxRibbonMainWindow` ribbon loader | Opens `"RobloxStudioRibbon.xml"` (`0x03f776ec`) via `QFile::open`, parses XML via `QDomDocument::setContent`, checks root `<MainWindow>` tag, and configures `Qtitan::RibbonMainWindow::ribbonBar()` (`0x03511d1c`) and `Qtitan::RibbonBar::systemButton()` (`0x03511d58`). |
| `0x00ed6780` | `RobloxMainWindow` dock panel registration | Removes legacy `QDockWidget` children (`QMainWindow::removeDockWidget`), fetches the `StudioDockPanelManager` singleton, and creates all 14 native `Qtitan::DockWidgetPanel` instances via `sub_DA0D30`. |
| `0x00da0d30` | `StudioDockPanelManager::createPanel` | Logs `"[FLog::StudioDockingAnalytics] Creating a Qtitan::DockWidgetPanel with ID: {}"` (`0x03f579b8`), calls `Qtitan::DockWidgetPanel::DockWidgetPanel` (`0x03511b9c`), sets `QObject::setObjectName` (`0x0350e8f0`) to the panel ID, wires `visibleAction`, and forces native HWND creation via `QWidget::winId()` (`0x03510920`). |
| `0x00ec15f0` | `RobloxMainWindow::fileOpen` | Queries `QDir::absolutePath`, builds file filter via `sub_C39E70`, calls `QFileDialog::getOpenFileName` (`0x035112e0`) with `"Studio.App.MainWindow.OpenRobloxFile"` (`0x03f6fb20`), and dispatches the selected path to `sub_EBFF30`. |
| `0x00c39e70` | Place file filter builder | Selects file filter enum sets from `0x03f3f490` `(1, 9, 10, 5)` or `0x03f3f4a0` `(1, 2, 5, 6)` referencing the static filter map built at `0x005b2760` (`*.rbxl *.rbxlx` at `0x047c4b78`, `*.rbxm *.rbxmx` at `0x047c4b88`, `*.rbxl` at `0x047c4b98`, `*.rbxlx` at `0x047c4ba0`). |
| `0x00ebff30` | Local place open dispatcher | Receives the selected `QString` file path from `sub_EC15F0` and opens or activates a `RobloxIDEDoc`. |
| `0x00c4880f` | `RobloxIDEDoc::open` | Logs `"RobloxIDEDoc::open - start (placeId: %lld)"` (`0x03f3e6d8`, xref `0x00c48928`) and `"RobloxIDEDoc::openPlaceSessionConfigWithStream - end"` (`0x03f3e728`, xrefs `0x00c492af`, `0x00c494e3`). |
| `0x01665c60` | `Serializer::checkHeaderForXML` | Reads 8 bytes from `std::istream` (`MSVCP140`), rewinds via `clear` + `seekg(0, 0)`, and compares against `"<roblox!"` (`0x04a28adc`). Returns `0` for binary `.rbxl`/`.rbxm`, `1` for XML `.rbxlx`/`.rbxmx`, or throws `std::runtime_error("Serializer::checkHeaderForXML can't read header")` (`0x04a28ca8`). |
| `0x015874b0` | `SerializerBinary` deserializer | References `"<roblox!"` (`0x04a1702c`, xref `0x01587571`) and decodes binary RBXL/RBXM chunk streams (`INST`, `PROP`, `PRNT`, `META`, `SSTR`, `END`). |
| `0x01231480` | `DeviceD3D11` library and DXGI factory loader | Dynamically loads `"d3d11.dll"` (`0x03fc22d8`) via `LoadLibraryA` + `GetProcAddress("D3D11CreateDevice")` (`0x03fc22c4`), then loads `"dxgi.dll"` (`0x03fc2238`) for `CreateDXGIFactory1` / `CreateDXGIFactory`. |
| `0x012266a0` | `DeviceD3D11` constructor | Calls `sub_1231480`, enumerates DXGI adapters, logs `"[FLog::Graphics] D3D11 Adapter: %s"` (`0x03fc0fd4`) and `"[FLog::Graphics] D3D11 Adapter: Vendor %04x Device %04x VRAM %d RAM %d"` (`0x03fc0ff8`). |
| `0x01242430` | OpenGL WGL extension loader | Calls `OPENGL32!wglGetProcAddress` (`0x0350d8c4`) for `wglGetExtensionsStringARB`, `wglGetExtensionsStringEXT`, and `wglCreateContextAttribsARB` (`0x03fc58ec`). |
| `0x0122ef20` | `DeviceGL::validate` | Validates OpenGL device state; logs `"[FLog::Graphics] DeviceGL::validate failed because %s"` (`0x03fc1b50`, xref `0x0122f028`). |
| `0x01264360` / `0x01264398` | Vulkan loader | Loads `"vulkan-1.dll"` (`0x03fcca84`, xref `0x012643a1`) dynamically; Vulkan device filter logs live at `0x0125e113`..`0x0125e175` (`0x03fcaaf8`..`0x03fcab74`). |
| `0x02b53b80` | Direct3D9 GPU adapter probe | Loads `"d3d9.dll"` (`0x04cb9bf8`) + `"Direct3DCreate9"` (`0x04cb9c04`) with SDK version `32`, then calls `IDirect3D9::GetAdapterIdentifier` (`vtable+0x14`) and `StringFromGUID2` to record GPU driver metadata into globals `0x0587cc78`..`0x0587ccf8`. Used for hardware telemetry only, not viewport rendering. |
| `0x01044370` | `RenderView` constructor | Creates the viewport `RenderView` (logs `"[FLog::ViewRbxInit] RenderView created - %p"` at `0x03f94008`), binds the graphics `Device*` from `VisualEngine` (`*(a2 + 132)`), and initializes vertex layouts and MicroProfiler buffers. |
| `0x00bf75e0` | `RobloxViewStudio::updateView` | Per-frame viewport update gate. Logs `"[FLog::RenderRequest] RobloxViewStudio(%p)::updateView"` (`0x03f36fdc`), checks `QWidget::isMinimized` (`0x0350fae8`), throttles inactive views (1 of 4 frames via `(*(this+44) + 1) & 3`), and drives `RenderJob` / `VisualEngine` frame rendering. |
| `0x00bf57f0` | `RenderJobCyclic` | TaskScheduler render job (`"RenderJobCyclic"` at `0x03f36f24`, xref `0x00bf5968`) that schedules periodic viewport frames. |
| `0x00fc7e90` | `UIThreadNotifier::startListening` | Formats `"RBX_STUDIO_NS-<pid>"` (`"RBX_STUDIO_NS"` at `0x03f843ac`) and calls `QLocalServer::listen` (`0x0350f778`) to create `\\.\pipe\RBX_STUDIO_NS-<pid>`. |

## UI framework and class inventory

Roblox Studio uses a four-layer UI architecture:

1. **Qt 5 Widgets (`Qt5Core.dll`, `Qt5Gui.dll`, `Qt5Widgets.dll`, `Qt5Xml.dll`)**: Owns the top-level window, native Win32 HWND host (`qwindows.dll`), menus, toolbars, native dialogs (`QFileDialog`, `QMessageBox`, `QColorDialog`), Explorer tree (`QTreeWidget`), Properties grid, Output log, Command Bar, and Script Editor (`PlainTextEdit`).
2. **QtitanRibbon and QtitanDocking (`QtitanBase.dll`, `QtitanRibbon.dll`, `QtitanDocking.dll`)**: Supplies the Office 2016-style Ribbon bar (`Qtitan::RibbonMainWindow`, `Qtitan::RibbonBar`, `Qtitan::RibbonQuickAccessBar`, `Qtitan::RibbonSystemMenu`) and the multi-zone tear-off docking layout (`Qtitan::DockPanelManager`, `Qtitan::DockWidgetPanel`, `Qtitan::DockDocumentPanel`), with layout persistence via `loadStateFromDevice` (`0x03511b30`) and `saveStateToDevice` (`0x03511b34`).
3. **Qt Quick / QML (`Qt5Quick.dll`, `Qt5Qml.dll`, `Qt5QuickControls2.dll`)**: Renders the Start Page (`StartPageQmlView` at `0x0589a56c`, `RBX::Studio::StartPageQmlController` at `0x058a6ab4`) over ANGLE (`libEGL.dll` + `libGLESv2.dll`). On build `0.578.0.5780566` under `QT_QUICK_BACKEND=software`, the Start Page right template pane stays black (`#000000`) because `QSGSoftwareRenderer` does not support `ShaderEffect` (`QtGraphicalEffects` `DropShadow`, `OpacityMask`, `GaussianBlur`) and `LoadLibrary("libEGL")` truthfully returns `0` (`ERROR_MOD_NOT_FOUND`, `126`) with no fake EGL stub; see the Start Page guest capability limit in [roblox-studio-workspace-layout.md](roblox-studio-workspace-layout.md).
4. **Embedded WebView2 + Luau BuiltInPlugins (`WebView2Loader.dll`, `PluginDockWidgetRelay` at `0x0589f008`)**: WebView2 handles embedded web auth dialogs (`RBX::EmbeddedAuthorizationDialog` at `0x05888f34`), while Luau/Roact built-in plugins render inside `DockWidgetPanel` hosts (Toolbox, Asset Manager, Terrain Editor, Material Manager, Debugger, Game Settings, Animation Editor, Device Emulator).

### Main windows and document classes (`.data` `QMetaObject` strings)

| Class name | VA | Role |
|---|---:|---|
| `RobloxMainWindow` | `0x058878c0` | Root application window (`QMainWindow` base) |
| `RobloxRibbonMainWindow` | `0x05896268` | Ribbon window subclass (`Qtitan::RibbonMainWindow`) |
| `StudioDockPanelManager` | `0x0588aa84` | Manages `Qtitan::DockPanelManager` and panel serialization |
| `RobloxIDEDoc` | `0x05884d5c` | Active 3D place document (`IRobloxIDEDoc` at `0x04d64ea8`) |
| `RobloxViewStudio` | `0x05885454` | Embedded 3D viewport widget inside `RobloxIDEDoc` |
| `RobloxScriptDoc` | `0x0589b6ec` | Tabbed Lua/Luau script editor document |
| `StudioScriptEditor` | `0x0589ba74` | Host widget for `RBX::ScriptEditor::ScriptEditor` (`0x05898f20`) |
| `RobloxScriptDiffDoc` | `0x058a2d40` | Side-by-side script diff document |
| `RobloxObjectBrowserDoc` | `0x058a1edc` | Reflection API Object Browser document tab |
| `StartPageQmlView` | `0x0589a56c` | Start Page (Templates, My Games, Recent Places) |
| `RibbonChannelBar` | `0x058a6fe0` | Top-right channel indicator bar |
| `RibbonUpdatesBar` | `0x058a6f6c` | Studio update notification bar |

### Native dock panels (`sub_ED6780` -> `sub_DA0D30`)

Every native dock panel is instantiated as a `Qtitan::DockWidgetPanel` with a deterministic `objectName`:

| Panel `objectName` | String VA | Creation xref | Default dock zone (decompiled) | Implementing class / VA |
|---|---:|---:|---|---|
| `explorerWidgetPanel` | `0x03f6f2fc` | `0x00ed69a7` | Right (`2`; hidden by default on a clean profile per `docs/roblox-studio-place-open-flow.md`) | `RBX::Studio::ExplorerWidget` (`0x0588d0f0`), `ExplorerTreeWidget` (`0x058a0820`) |
| `propertiesWidgetPanel` | `0x03f6f310` | `0x00ed6a5e` | Right (`2`; hidden by default on a clean profile per `docs/roblox-studio-place-open-flow.md`) | `PropertiesWidget::*` (`0x0588d9b4`..`0x0588e808`) |
| `outputWidgetPanel` | `0x03f6f3dc` | `0x00ed711b` | Bottom (`8`; hidden by default, togglable in View tab) | `OutputWidgetRibbon` (`0x058a4ad8`), `OutputSearchBar_*` (`0x04d7410c`) |
| `basicObjectsPanel` | `0x03f6f328` | `0x00ed6b15` | Left (`1`; Insert Basic Objects) | Insert Basic Objects palette |
| `findReplacePanel` | `0x03f6f37c` | `0x00ed6df1` | Bottom (`8`) | `FindReplaceViewController` (`0x058971f4`), `FindReplaceResultsTreeView` (`0x05898874`) |
| `scriptAnalysisPanel` | `0x03f6f390` | `0x00ed6ea8` | Bottom (`8`) | Luau linter / static analysis diagnostics |
| `codeSnippetPanel` | `0x03f6f3a4` | `0x00ed71fa` | Bottom (`8`; FFlag `CodeSnippet_Alpha4`) | Code snippets dock |
| `scriptReviewPanel` | `0x03f6f33c` | `0x00ed6bcc` | Left (`1`) | `RobloxScriptReview` (`0x058a1d6c`, Script Performance) |
| `taskSchedulerPanel` | `0x03f6f350` | `0x00ed6c83` | Left (`1`) | `RobloxTaskScheduler` (`0x058a258c`) |
| `diagnosticsWidgetPanel` | `0x03f6f364` | `0x00ed6d3a` | Left (`1`) | `RobloxDiagnosticsView` (`0x058a1b7c`, Performance) |
| `teamCreatePanel` | `0x03f6f3b8` | `0x00ed6f68` | Left (`1`) | `RobloxTeamCreateWidget` (`0x0588b1a4`) |
| `teamCreateChatPanel` | `0x03f6f45c` | `0x00ed72d9` | Left (`1`) | Team Create chat dock |
| `scriptRecoveryPanel` | `0x03f6f3c8` | `0x00ed7048` | Left (`1`) | `DEPRECATED_ScriptRecoveryWidget` (`0x0588be70`) |
| `internalDebugPanel` | `0x03f6f470` | `0x00ed73b8` | Left (`1`; ribbon toggle is `debugOnly="true"`, not a separate dock zone) | Internal Studio debugger dock |

On a clean profile (`docs/roblox-studio-place-open-flow.md`, `.studio-verify/workspace-capture-report.json`), `cleanProfileVisibleDockPanels` is empty (`[]`): zero side or bottom dock panels are visible by default until opened from the View ribbon tab. All seven panels from `scriptReviewPanel` through `internalDebugPanel` (plus `basicObjectsPanel`) have decompiled `defaultArea = Left (1)` in `docs/roblox-studio-workspace-layout.json` and `docs/roblox-studio-live-geometry.md`.

Additional non-dock / plugin panels:

- **Command Bar**: `commandBar` (`0x03f33574`, `CommandBar` at `0x03f4b1e4`), single-line Luau execution bar docked at the bottom edge above the status bar, toggled by `viewCommandBarAction`. History key: `rbxCommandHistory` (`0x03f6f3f0`).
- **Toolbox**: Built-in plugin `Toolbox.rbxm` hosted in `PluginDockWidgetRelay` (`0x0589f008`), left dock zone by default, toggled by `luaToolboxAction`.
- **Asset Manager**: Built-in plugin `AssetManager.rbxm` backed by `Studio::AssetManagerService` (`0x05890b6c`), toggled by `toggleAssetManagerDockAction`.
- **Terrain Editor**: Built-in plugin `TerrainEditor.rbxm` / `TerrainToolsV2.rbxm`, toggled by `toggleTerrainToolsDockAction`.
- **Debugger docks**: Built-in standalone plugin `Debugger.rbxm` providing Call Stack (`callStackDockWidgetActionV2`), Breakpoints (`breakpointsDockWidgetActionV2`), and Watch (`watchDockWidgetActionV2`).

### Dialogs (`.data` `QMetaObject` strings)

| Dialog class | VA | Purpose |
|---|---:|---|
| `RBX::EmbeddedAuthorizationDialog` | `0x05888f34` | Studio login / OAuth dialog (`LoginManager` `0x058890c0`, `RBX::AuthorizationController` `0x05888c80`) |
| `SettingsDialog::RobloxSettingsDialog` | `0x058a6098` | Studio Settings (Rendering, Studio, Script Editor, Network, Diagnostics) |
| `AboutStudioDialog` | `0x058a3724` | Version and build info |
| `BetaFeaturesDialog` | `0x058a5e60` | Opt-in beta feature toggles |
| `StudioFlagEditorDialog` | `0x058a3430` | FastFlag override editor |
| `InsertServiceDialog` | `0x058a1230` | Insert Roblox service into DataModel |
| `QuickAccessConfigDialog` | `0x058967e8` | Customize Quick Access Toolbar |
| `QuickOpenDialog` | `0x058a58fc` | Fuzzy file/script quick opener (`Ctrl+P`) |
| `PlaceVersionHistoryDialog` | `0x058a2018` | Cloud place version history |
| `AutoSaveDialog` | `0x058a36d0` | Auto-save recovery prompt |
| `RobloxInputConfigDialog` | `0x058a5fac` | Keyboard shortcut customization |
| `ManageEmulationDeviceDialog` | `0x058a18a4` | Custom device emulator profiles |
| `TeamCreateConnectionDialog` | `0x0588cd34` | Team Create connection status |
| `RBX::Studio::BreakpointEditDialog` | `0x0588fb1c` | Conditional breakpoint editor |
| `PropertiesWidget::AddNewAttributeDialog` | `0x0588e808` | Add custom Instance attribute |

## Ribbon and toolbar inventory (`RobloxStudioRibbon.xml`)

### Top chrome geometry

1. **Title bar + Quick Access Bar (`<QuickAccessBar>`)**:
   - Default visible buttons (16x16 icons): `fileNewAction`, `undoAction`, `redoAction`, `simulationPlayAction`, `simulationResetAction`.
   - Hidden-by-default customizable buttons: `fileOpenAction`, `fileOpenRecentAction`, `fileSaveAction`, `cutAction`, `copyAction`, `pasteAction`, `duplicateSelectionAction`.
2. **File system button (`<SystemButton name="File">`)**:
   - Opens `<SystemPopup>` containing: New, Open from File, Open Recent, Close Place, separator, Save to File, Save to File As, Save to Roblox, Save to Roblox As, Publish to Roblox, Publish to Roblox As, Download a Copy, separator, `Advanced` submenu (Open Auto-Saves, Export Selection/Place, Keyboard Shortcuts, Manage Plugins, Flag Editor), separator, Game Settings, Studio Settings, Beta Features, Help, About Roblox Studio.
3. **Ribbon Bar (`<RibbonBar minimizeButton="true">`)**:
   - In `/res/Office2016/styleconfig.xml` (`docs/roblox-studio-workspace-layout.json`), the source icon metrics are `LargeIconSize = 32` (`style="textundericon"`), `SmallIconSize = 16`, and `ButtonIconSize = 16` (`style="textbesideicon"`). Measured QAB glyph ink bboxes in `docs/roblox-studio-live-geometry.md` (`.studio-verify/layout-ide-workspace.png`) are `10x14`, `13x12`, and `13x11` px inside the `26 px` tab strip.
   - 6 always-visible tabs + 3 contextual tabs (9 tabs total; contextual tabs have `visible="false"` until the matching document or tool is active):

| Tab name | Visibility | Groups and primary controls |
|---|---|---|
| `Home` | Always visible | **Clipboard** (Paste, Copy, Cut, Duplicate); **Tools** (Select, Move, Scale, Rotate, Dragger Mode combobox Geometric/Physical, Collisions checkbox, Join Surfaces checkbox); **Terrain** (Terrain Editor); **Insert** (Toolbox, Part split-button: Block/Sphere/Wedge/CornerWedge/Cylinder, UI); **File** (Import 3D); **Edit** (Material Manager, Material Generator, Color picker, Group/Folder/Ungroup, Lock/Unlock All, Anchor); **Test** (Play/Play Here/Run split-button, Current Client/Server toggle, Resume, Stop); **Settings** (Game Settings); **Team Test** (Team Test, Exit Game). |
| `Model` | Always visible | **Tools** (Select, Move, Scale, Rotate, Transform, Dragger Mode, Collisions, Join Surfaces); **Snap to Grid** (Rotate checkbox + degree spinbox step `5`, Move checkbox + studs spinbox step `0.2`); **Pivot** (Edit Pivot, Snap, Reset); **Alignment** (Align Tool); **UI** (UI Editor); **Parts** (Part split-button, Material Manager, Color, Group/Ungroup, Lock, Anchor); **Solid Modeling** (Union, Intersect, Negate, Separate); **Constraints** (Create gallery: Rigid, BallInSocket, Hinge, Prismatic, Cylindrical, Universal, Plane, Rope, Rod, Spring, TorsionSpring, Weld, NoCollision, AlignOrientation, AlignPosition, VectorForce, LineForce, Torque, AngularVelocity, LinearVelocity, Attachment; Show Welds, Constraint Details, Draw On Top, Gizmo Scale spinbox); **Gameplay** (Effects menu: Explosion, Fire, PointLight, Smoke, Trail, Beam, Sparkles, SpotLight, SurfaceLight, ParticleEmitter; SpawnLocation); **Advanced** (Insert Object, Model from File, Service, Collision Groups, Run Script, Script/LocalScript/ModuleScript). |
| `Avatar` | Always visible (FFlag `AvatarPluginsTab3`) | **Tools**, **Snap to Grid**, **Accessory** (Accessory Fitting Tool, Create Accessory), **File** (Import 3D), **Rig** (Rig Builder), **Animation** (Animation Editor), **AvatarUnification**. |
| `Test` | Always visible | **Simulation** (Play/Play Here/Run, Client/Server toggle, Pause, Resume, Stop); **Clients and Servers** (Start, Server combobox None/Local Server, Players combobox 0-8 Players, Cleanup); **Emulation** (Device Emulator, Player Emulator); **Audio** (Mute). |
| `View` | Always visible | **Show** (Explorer, Properties, Asset Manager, Toolbox, Object Browser, Output, Script Analysis, Code Snippets, Command Bar, Performance/Diagnostics, Task Scheduler, Script Performance, Find All/Replace All, Team Create, Script Recovery, Terrain Editor, Drafts, Chat, Internal Debug, Tag Editor, Call Stack, Breakpoints, Watch); **Layouts** (Layout Manager); **Actions** (View Selector, Global Wind, Full Screen, Screen Shot, Record Video); **Settings** (Grid Size 2/4/16 Studs radio, Show Grid, Grid Material, Wireframe Rendering, UI Visibility, Switch Windows, Selection Rendering Outlines/BoundingBoxes/Both); **Stats** (Stats, Render, Physics, Network, Summary, Clear). |
| `Plugins` | Always visible | **Tools** (Manage Plugins, Plugins Folder) plus dynamic groups registered by loaded plugins. |
| `UI` | Contextual (`contextcolor="4"`) | ScreenGui, Frame, ScrollingFrame, TextLabel, TextButton, TextBox, ImageButton, ImageLabel. |
| `scriptMenu` | Contextual (`contextcolor="4"`) | Clipboard, Navigate (Back/Fwd), Edit (Find/Replace/Select), Format (Format Selection/Document), Test, Debugger (Step Into/Over/Out), Debug Errors (Never/All/Unhandled), Script Actions (Go To Error, Reload, Apply/Commit, Toggle Comment, Fold/Unfold All). |
| `diffMenu` | Contextual (`contextcolor="4"`) | Navigate (Previous/Next Hunk), View (Expand/Collapse All). |

### Default workspace layout geometry

```
+-----------------------------------------------------------------------------+
| [File] [QAT] | Home | Model | Avatar | Test | View | Plugins |  (26 px)     |
| [ Ribbon body: 94 px measured (120 px total); styleconfig 32/16/16 icons ]  |
+---------------+---------------------------------------------+---------------+
| Left dock     | [ baseplate.rbxlx ] (26 px doc tab strip)   | Explorer      |
| (Toolbox /    +---------------------------------------------+ (Right,       |
|  Asset Mgr:   |                                             |  223 px meas, |
|  unmeasured,  |          3D Viewport (RobloxViewStudio)     |  200x300 dec) |
|  0 plugins    |          or ScriptEditor (RobloxScriptDoc)  +---------------+
|  loaded)      |          (Central DockDocumentPanel area)   | Properties    |
|               |                                             | (Right,       |
|               +---------------------------------------------+  223 px meas, |
|               | Output / Find Results / Script Analysis     |  200x300 dec) |
|               | (Bottom dock, Output measured 224 px tall)  |               |
+---------------+---------------------------------------------+---------------+
| Command Bar: [ Run a command ] (22 px measured, + 33 px bottom strip)       |
+-----------------------------------------------------------------------------+
| Status Bar (32 px measured on clean profile)                                |
+-----------------------------------------------------------------------------+
```

Measured and decompiled layout dimensions (kept distinct; see `docs/roblox-studio-live-geometry.md`, `docs/roblox-studio-workspace-layout.md`, and `docs/roblox-studio-place-open-flow.md`):
- Title bar + Quick Access Bar: decompiled `titleBarHeight = 0` (`setTitleBarVisible(false)` and `setFrameThemeEnabled(false)` at `0x00eeefe0` to `0x00eeefee`, `QtitanRibbon.dll!0x10013510`); the Quick Access Bar sits inside the measured `26 px` ribbon tab strip (`.studio-verify/layout-ide-workspace.png`, `docs/roblox-studio-live-geometry.md`).
- Ribbon tab strip + Ribbon bar: measured `120 px` total (`26 px` tab strip + `94 px` ribbon body, with a `1 px` separator at `y=120`, per `docs/roblox-studio-live-geometry.md` and `.studio-verify/layout-ide-workspace.png`); collapsible to the `26 px` tab strip (`Qtitan::RibbonBar::setMinimizedFlag` sets ribbon body height to `0` at `QtitanRibbon.dll!0x1000fc4b`). Icon sizes `32`, `16`, and `16` are the `/res/Office2016/styleconfig.xml` source values (`LargeIconSize`, `SmallIconSize`, `ButtonIconSize` in `docs/roblox-studio-workspace-layout.json`), while measured QAB glyph bboxes are `10x14`, `13x12`, and `13x11` px.
- Left dock (Toolbox / Asset Manager): width is unmeasured because 0 plugins loaded in the minimal-mount capture (`docs/roblox-studio-live-geometry.md`, `.studio-verify/workspace-capture-report.json`). Decompiled default area for the 8 built-in left panels (`basicObjectsPanel` through `internalDebugPanel`) is `Left (1)` with `QSize()` (`-1x-1`), while Toolbox and Asset Manager are `PluginDockWidgetPanel` hosts (`0x02efacd5`) whose default area and size come dynamically from `DockWidgetPluginGuiInfo` (`docs/roblox-studio-workspace-layout.md`).
- Right dock (Explorer / Properties, hidden by default on a clean profile): measured client width is `223 px` (`231 px` outer frame; Explorer alone `223x556 px`, split Explorer `223x276 px` / `49.7%` and Properties `223x278 px` / `50.1%`, per `docs/roblox-studio-live-geometry.md` and `.studio-verify/layout-explorer.png`, `.studio-verify/layout-properties.png`, `.studio-verify/layout-command-bar.png`). Decompiled default size is `QSize(200, 300)` (`0x00d9ce79` for `explorerWidgetPanel`, `0x00d9cef8` for `propertiesWidgetPanel`, per `docs/roblox-studio-workspace-layout.md`).
- Bottom dock (Output / Find Results / Script Analysis, hidden by default on a clean profile): measured Output dock height is `224 px` (`798x224 px` client, `42.0%` of the central column, per `docs/roblox-studio-live-geometry.md` and `.studio-verify/layout-output.png`, `.studio-verify/layout-command-bar.png`). Decompiled default size is `QSize()` (`-1x-1`, not statically determined).
- Command Bar + Status Bar: measured Command Bar is `22 px` (`y=654..675`, shrinking central container `0x10060` from `555 px` to `533 px`) with a `33 px` bottom strip (`y=675..707` including border, per `docs/roblox-studio-live-geometry.md` and `.studio-verify/layout-command-bar.png`); measured Status Bar is `32 px` on a clean profile (`docs/roblox-studio-place-open-flow.md`, `.studio-verify/workspace-capture-report.json`).
- Central document tab strip (`DockDocumentPanel`): measured `26 px` (`rows 121..146` in `.studio-verify/layout-ide-workspace.png`, `docs/roblox-studio-live-geometry.md`), hosting 3D place viewports (`RobloxIDEDoc`) and script editors (`RobloxScriptDoc`).

## Viewport rendering pipeline

### Supported graphics backends

`RenderSettings::GraphicsMode` enum table at `0x03f47868`..`0x03f47898` maps token values to backend names: `1 = Automatic` (`0x03f0073c`), `2 = Direct3D11` (`0x03f47898`), `4 = OpenGL` (`0x03f478a4`), `5 = Metal` (`0x03f47818`, macOS), `6 = Vulkan` (`0x03f478ac`), and `9 = NoGraphics` (`0x03f478b4`). Staged `GlobalSettings_13.xml` sets `<token name="GraphicsMode">9</token>` (`NoGraphics`), which returns `nullptr` from `RobloxViewStudio::createView` (`0x00bf6660`) unless overridden by a `DebugGraphicsPrefer*` FFlag or changed to `1`/`2`/`4`/`6`. Under `Automatic (1)`, Studio tries `Direct3D11 (2)` first and falls back to `OpenGL (4)` (if `GraphicsGLDisableOnWindows` `0x0584f560` is `0`); Vulkan (`6`) is explicit-only.

See [roblox-studio-viewport-pipeline.md](roblox-studio-viewport-pipeline.md) for the full decompiled-code-derived pseudocode, backend selection table, shader pack mapping, resize paths, and exact native hook points:
- **D3D11 present**: `DeviceD3D11::endFrame` (`0x01229410`) -> `presentSwapChain` (`0x01231bf0`) -> `IDXGISwapChain::Present(0, 0)` (vtable `+0x20`), with `IDXGISwapChain::ResizeBuffers(0, 0, 0, DXGI_FORMAT_UNKNOWN, 0)` at `0x01231c70`.
- **OpenGL present**: `DeviceGL::endFrame` (`0x0122dd70`) -> `ContextGLWin32::swapBuffers` (`0x0123fd30`) -> `GDI32!SwapBuffers(hdc)` (IAT `0x0350d0ec`), with `wglSwapIntervalEXT(0)` at `0x0123faa5` and `DeviceGL::validate` (`0x0122ef20`) syncing `GetClientRect` dimensions into `FramebufferGL`.
- **Vulkan present**: `DeviceVulkan::endFrame` (`0x0125aff0`) -> `vkQueuePresentKHR` (`dword_5BBFE44` at `0x0125b599`), with swapchain creation at `0x0125a5ef` (`vkCreateSwapchainKHR`) and recreation at `0x012603d0` -> `0x0125f180`.

1. **Direct3D 11 (Windows default)**:
   - `DeviceD3D11` constructor (`0x012266a0`) calls `sub_1231480` (`0x01231480`), which dynamically loads `d3d11.dll` (`0x03fc22d8`), resolves `D3D11CreateDevice` (`0x03fc22c4`), loads `dxgi.dll` (`0x03fc2238`), and creates a `DXGIFactory1` / `DXGIFactory`.
   - Uses `shaders_d3d11.pack` (4.14 MiB), `shaders_d3d10_1.pack` (3.78 MiB), or `shaders_d3d10.pack` (3.66 MiB) depending on feature level.
   - Binds swap chains directly to the native HWND of the `RobloxViewStudio` QWidget (`QWidget::winId()`).
2. **OpenGL**:
   - Links `OPENGL32.dll` directly in the IAT (`0x0350d84c`..`0x0350d8c4`: `wglCreateContext`, `wglMakeCurrent`, `wglDeleteContext`, `wglGetCurrentDC`, `wglGetProcAddress`, `glViewport`, `glDrawArrays`, `glDrawElements`, `glTexImage2D`, `glReadPixels`, etc.).
   - WGL extension loader at `0x01242430` resolves `wglGetExtensionsStringARB`, `wglGetExtensionsStringEXT`, and `wglCreateContextAttribsARB` (`0x03fc58ec`).
   - Validation lives in `DeviceGL::validate` (`0x0122ef20`). Uses `shaders_glsl3.pack` (1.97 MiB) or `shaders_glsl.pack` (0.87 MiB).
3. **Vulkan**:
   - Dynamically loads `vulkan-1.dll` (`0x03fcca84`, xref `0x012643a1` in `sub_1264398` / `sub_1264360`).
   - Filters physical devices for compatibility/blacklist/emulation at `0x0125e113`..`0x0125e175`. Uses `shaders_vulkan_desktop.pack` (5.63 MiB).
4. **Direct3D 9 (not a viewport renderer)**:
   - `sub_2B53B80` (`0x02b53b80`) loads `d3d9.dll` and calls `Direct3DCreate9(32)` solely to call `IDirect3D9::GetAdapterIdentifier` for GPU driver telemetry.

### Frame loop and scene graph flow

1. `RobloxIDEDoc` creates a `RobloxViewStudio` widget (`0x05885454`) owning a native child HWND.
2. `RenderView` (`0x01044370`) binds `VisualEngine` (`*(a2 + 132)` = `RBX::Graphics::Device*`), registers spatial octrees (`RBX::Graphics::Octree` strings at `0x03bbf528`..`0x03bbf924`), and allocates render targets and vertex layouts.
3. `RenderJobCyclic` (`0x00bf57f0`) runs on the `TaskScheduler` and posts render requests to the UI/render thread.
4. `RobloxViewStudio::updateView` (`0x00bf75e0`) gates rendering:
   - Skips if `QWidget::isMinimized` (`0x0350fae8`) is true or the document is inactive.
   - Throttles background views to 1 in 4 ticks (`(*(this + 44) + 1) & 3`).
   - Invokes the `VisualEngine` / `RenderView` render pass (`vtable+24` at `0x00bf7705`) and swaps the backbuffer.
5. For a web/native open-source replica, map `VisualEngine` to WebGPU or WebGL2/Vulkan with a retained scene graph synchronized from the `DataModel` (`Workspace` parts, meshes, terrain voxels, `Lighting`, `Sky`, `Camera`, selection boxes/gizmos, and `ScreenGui` 2D overlay pass).

## Place and model file load flow

1. **Menu trigger**: User activates `fileOpenAction` (`0x03f38b54`, File -> Open from File or `Ctrl+O`), invoking `RobloxMainWindow::fileOpen` (`0x00ec15f0`).
2. **Dialog and extension filter**:
   - `sub_EC15F0` calls `QDir::absolutePath` for the last directory and `sub_C39E70` (`0x00c39e70`) to build the filter list from the static table at `0x005b2760`:
     - Place files: `*.rbxl *.rbxlx` (`0x047c4b78`), `*.rbxl` (`0x047c4b98`), `*.rbxlx` (`0x047c4ba0`)
     - Model files: `*.rbxm *.rbxmx` (`0x047c4b88`, `0x03f35764`)
     - Packages/plugins: `*.rbxp` (`0x047c4ba8`)
     - 3D assets: `*.fbx *.obj *.gltf *.glb` (`0x047c4bec`)
     - Scripts: `*.lua *.txt` (`0x047c4bcc`)
   - Opens the native dialog via `QFileDialog::getOpenFileName` (`0x035112e0`).
3. **Document open**:
   - Non-empty path is passed to `sub_EBFF30` (`0x00ebff30`), which creates/activates a `RobloxIDEDoc` and calls `RobloxIDEDoc::open` (`0x00c4880f`).
4. **Format detection and deserialization**:
   - `Serializer::checkHeaderForXML` (`0x01665c60`) reads the first 8 bytes of the file stream, resets the stream to offset 0, and compares against the 8-byte binary signature `"<roblox!"` (`0x04a28adc`, bytes `3C 72 6F 62 6C 6F 78 21`).
   - If the magic matches `"<roblox!"`, Studio dispatches to `SerializerBinary` (`0x015874b0`), which parses the binary header (magic + signature bytes `89 FF 0D 0A 1A 0A`, version, class count, instance count) and LZ4/Zstd-compressed chunks (`META`, `SSTR`, `INST`, `PROP`, `PRNT`, `END`).
   - Otherwise, Studio dispatches to the XML serializer (`<roblox version="4">...`) to construct the `DataModel` instance tree, then triggers `ExplorerWidget` refresh and initial `RenderView` build.

## Import table summary (file IO, networking, crypto)

All addresses below are direct IAT slots in `.idata` (`0x0350d000`..`0x03512968`):

| Category | Module | Key imported APIs and IAT addresses |
|---|---|---|
| **File IO** | `KERNEL32.dll` | `CreateFileW` (`0x0350d2c0`), `CreateFileA` (`0x0350d380`), `ReadFile` (`0x0350d2c8`), `WriteFile` (`0x0350d384`), `SetFilePointerEx` (`0x0350d2d0`), `GetFileSizeEx` (`0x0350d2c4`), `CreateFileMappingW` (`0x0350d1ac`), `MapViewOfFile` (`0x0350d1dc`), `UnmapViewOfFile` (`0x0350d1d8`), `FindFirstFileExW` (`0x0350d12c`), `FindFirstFileW` (`0x0350d174`), `FindNextFileW` (`0x0350d170`), `GetFileAttributesExW` (`0x0350d14c`), `MoveFileExW` (`0x0350d258`), `DeleteFileW` (`0x0350d23c`), `GetFileType` (`0x0350d16c`). |
| **Networking (Sockets)** | `WS2_32.dll` | `WSASocketW` (`0x03512158`), `connect` (`0x03512140`), `bind` (`0x035120e8`), `listen` (`0x03512148`), `accept` (`0x0351213c`), `WSASend` (`0x03512138`), `WSARecv` (`0x03512154`), `WSAIoctl` (`0x03512150`), `WSAEventSelect` (`0x03512178`), `WSAEnumNetworkEvents` (`0x03512174`), `getaddrinfo` (`0x03512100`), `getnameinfo` (`0x03512170`), `inet_pton` (`0x035120f4`), `inet_ntop` (`0x035120f8`). Plus `MSWSOCK.dll` and `IPHLPAPI.DLL`. |
| **Networking (HTTP / IPC)** | `WININET.dll`, `Qt5Network.dll` | `WININET!InternetGetConnectedState` (`0x03512074`); `Qt5Network!QLocalServer::listen` (`0x0350f778`), `QLocalServer::newConnection` (`0x0350f768`), `QLocalServer::incomingConnection` (`0x0350f7b4`), `QLocalSocket::connectToServer` (`0x0350f788`), `QLocalSocket::bytesAvailable` (`0x0350f7a0`). (Main HTTP/TLS client is statically linked libcurl/OpenSSL inside `.text`.) |
| **Crypto & TLS / Auth** | `CRYPT32.dll`, `bcrypt.dll`, `Secur32.dll` | `CRYPT32!CertOpenStore` (`0x0350d0c8`), `CertEnumCertificatesInStore` (`0x0350d0d0`), `CertFindCertificateInStore` (`0x0350d0d4`), `CryptDecodeObjectEx` (`0x0350d0c0`), `CryptStringToBinaryA` (`0x0350d0c4`), `CryptUnprotectData` (`0x0350d0e4`, DPAPI credential decryption); `bcrypt!BCryptGenRandom` (`0x0351256c`, CSPRNG for PKCE/nonces); `Secur32!AcquireCredentialsHandleA` (`0x03511ed4`), `InitializeSecurityContextA` (`0x03511ed0`), `CompleteAuthToken` (`0x03511ecc`). |

## Login via Browser OAuth flow (vibeOS x86HLE port)

When Roblox Studio runs inside vibeOS (`src/dom/win32Runner.ts`, `src/nt/x86hle/robloxAuthPipe.ts`, `src/nt/x86hle/winPipes.ts`), the "Log In via Browser" PKCE OAuth flow operates end-to-end without spawning a second Studio process:

### 1. Studio named-pipe notification bus startup

- During initialization, `NotificationManager` constructs `UIThreadNotifier` (`0x00fc5b62`, `0x00fc6142`) with:
  - `pid` at object offset `+0x14` (`GetCurrentProcessId()`)
  - MSVC SSO `std::string` process name `"RBX_STUDIO_NS"` (`0x03f843ac`) at offset `+0x18`
  - MSVC SSO `std::string` `BuildIdentifier` (`"<baseUrl>-Studio"`, e.g. `"https://roblox.in.net-Studio"`, constructed at `0x00fc72c0`..`0x00fc7304`) at offset `+0x30`
- `UIThreadNotifier::startListening` (`0x00fc7e90`) formats `"RBX_STUDIO_NS-<pid>"` and calls `QLocalServer::listen()`, which creates the Win32 overlapped byte-stream named pipe `\\.\pipe\RBX_STUDIO_NS-<pid>` inside `Win32PipeManager` (`src/nt/x86hle/winPipes.ts`).

### 2. Browser authorize URL interception (`src/dom/win32Runner.ts`)

- When the user clicks **Log In via Browser**, Studio generates PKCE `code_verifier`/`code_challenge` and `state` (using `BCryptGenRandom`) and calls `ShellExecuteW` on `https://roblox.in.net/oauth/v1/authorize?...`.
- `handleWin32ShellExecute` (`src/dom/win32Runner.ts:1797-1812`) checks `isRobloxOAuthAuthorizeUrl(target)` (`/^https?:\/\/(?:[a-z0-9-]+\.)?roblox\.in\.net\/oauth\/v1\/authorize(?:\?|$|#)/i`) and verifies an active `roblox-studio` instance exists.
- It calls `runRobloxOAuthAuthorizeFlow(target, { signal, onFallbackOpen })` (`src/dom/win32Runner.ts:1705-1795`):
  1. First attempts a direct `POST` to `${parsed.origin}/oauth/v1/authorizations` with `Content-Type: text/plain` and JSON body of all query params from the authorize URL (trying native `fetch(..., { redirect: 'manual' })` first, then `transportFetch` via Stomp).
  2. Extracts the callback URL from the `Location` response header (or JSON `{ location }` body on HTTP 200).
  3. If no location was returned, falls back to `GET` on the authorize URL via `transportFetch` without following redirects.
  4. If the server returns a redirect matching `matchWin32ProtocolApp(location)` (`roblox-studio-auth:/...`, `roblox-studio-auth://...`, `roblox-studio-auth-in:/...`), it calls `dispatchWin32ProtocolUri(location)` (`src/dom/win32Runner.ts:1533-1558`).
  5. If the request fails or returns a non-redirect status, it invokes `onFallbackOpen(url)` to open the authorize URL in the vibeOS browser.

### 3. Protocol URI dispatch and named-pipe delivery (`src/nt/x86hle/robloxAuthPipe.ts`)

- `dispatchWin32ProtocolUri` finds the running `roblox-studio` instance in `activeWin32AppInstances` (never spawning a duplicate process, which would lack the in-memory PKCE verifier) and calls `inst.deliverProtocolUri(uri)` (`src/dom/win32Runner.ts:6058-6075`).
- `deliverRobloxStudioAuthCallback(kernel, uri)` (`src/nt/x86hle/robloxAuthPipe.ts:353-405`):
  1. Parses the callback URI via `parseRobloxStudioAuthUri(uri)` (`robloxAuthPipe.ts:236-263`) using RFC 3986 `decodeURIComponent` (preserving literal `+` in OAuth `state` while decoding `%2B`, `%2F`, `%3D`) to extract `{ code, state }`.
  2. Locates the listening named pipe matching `/^rbx_studio_ns-(\d+)$/i` via `kernel.win32.pipes.findListeningNamedPipe(...)`.
  3. Reads the live `BuildIdentifier` directly from guest heap (`readRobloxStudioBuildIdentifier` at `robloxAuthPipe.ts:301-345`, scanning above `0x06400000` for the `"RBX_STUDIO_NS"` object layout with matching `pid` at `+0x14` and reading `m_buildIdentifier` at `+0x30`), falling back to `inferBuildIdentifierFromCommandLine` (`-baseUrl` + `"-Studio"`).
  4. Builds the raw UTF-8 JSON notification envelope expected by `UIThreadNotifier` (`0x00fc7610` deserializer, `0x00fc8350` validator):
     ```json
     {
       "SchemaVersion": 1,
       "BuildIdentifier": "https://roblox.in.net-Studio",
       "Event": "ExternalLoginFlow",
       "Message": "{\"code\":\"...\",\"state\":\"...\"}",
       "ProcessContext": 2,
       "Channel": 0,
       "ProcessId": "<pid>"
     }
     ```
  5. Writes the UTF-8 JSON bytes directly to `\\.\pipe\RBX_STUDIO_NS-<pid>` via `kernel.writeNamedPipe(pipeName, envelope, { closeAfterWrite: true })`, triggering `QLocalServer::newConnection` -> `QIODevice::readAll()` (`0x00fc8332`) -> `"ExternalLoginFlow"` handler (`0x03eecbb0`, registered at `0x0090f66b`), which completes the PKCE token exchange inside Studio.

## Open questions requiring a live Studio run

Light-theme IDE geometry, dock titlebars, splitters, ribbon heights, clean-profile dock defaults, and `baseplate.rbxlx` / `Crossroads.rbxl` open behavior have been captured in `docs/roblox-studio-live-geometry.md`, `docs/roblox-studio-workspace-layout.md`, and `docs/roblox-studio-place-open-flow.md`. The following items remain open:

1. **Unmeasured plugin-backed and contextual surfaces**: Toolbox (`luaToolboxAction`), Asset Manager (`toggleAssetManagerDockAction`), and the other built-in `.rbxm` plugins were not measured because 0 plugins loaded in the minimal-mount capture; the contextual Script Editor (`scriptMenu`) was not opened; and the Start Page right-pane template cards (`91, 27, 933x680`) painted `#000000` (`docs/roblox-studio-live-geometry.md`).
2. **Unresolved static-vs-measured layout divergences**: Four genuine divergences in `docs/roblox-studio-workspace-layout.md` Section 6 need runtime widget/painter logging: Explorer/Properties measured `223 px` width vs decompiled `QSize(200, 300)`, active ribbon tab text `#2b579a` vs `#000000`/`#6692dc`, vertical splitter `3 px` and Viewport/Output `2 px` seam vs `SplitterWidth = 4`, and resolved font family via `CreateFontIndirectW` / `QFontInfo::family()`.
3. **Dark theme pixel capture**: Live captures in `.studio-verify/` ran in Light theme (`Office2016Style` theme `1`); Dark theme (`theme = 3`) colors come from decompiled `DarkTheme.json` (`0x03fd88bd`) and have not yet been visually verified from a Dark-theme capture.
4. **Hardware-accelerated 3D viewport capture (`GraphicsMode != 9`)**: Headless captures ran with `GraphicsMode = 9` (`NoGraphics`), rendering the built-in stats table on `#aaaaaa`; live `[FLog::Graphics]` backend selection, 3D scene rendering, grid plane spacing, and selection outline shaders still require a non-`NoGraphics` run.

## Machine-readable inventories and place format specification

The staged UI definitions, built-in plugin packages, and binary place format have been extracted into three companion documents generated by reproducible scripts under `tooling/`:

- [roblox-studio-ribbon-inventory.json](roblox-studio-ribbon-inventory.json) and [roblox-studio-ribbon-inventory.md](roblox-studio-ribbon-inventory.md) (generated by [studio-ribbon-inventory.mjs](../tooling/studio-ribbon-inventory.mjs)): complete parse of `RobloxStudioRibbon.xml` (99,179 bytes, 639 lines), covering the 12-item Quick Access Bar, 25-item File system menu, and all 9 Ribbon tabs (`Home`, `Model`, `Avatar`, `Test`, `View`, `Plugins`, plus contextual tabs `UI`, `scriptMenu`, and `diffMenu`) across 48 groups and 373 items (270 actions, 39 plugin-backed items, 39 FFlag-gated items, 3 `debugOnly` items).
- [roblox-studio-plugin-inventory.json](roblox-studio-plugin-inventory.json) (generated by [studio-rbxm-inventory.mjs](../tooling/studio-rbxm-inventory.mjs)): inventory of all 57 staged built-in `.rbxm` plugins (51 under `BuiltInPlugins/Optimized_Embedded_Signature/` and 6 under `BuiltInStandalonePlugins/Optimized_Embedded_Signature/`, 32,411,907 bytes total), including top-level instance trees, class counts, `SIGN` chunk presence, and ribbon tab mappings (32 plugins mapped directly to ribbon tabs and the File menu).
- [roblox-studio-place-format.md](roblox-studio-place-format.md) (verified by [studio-place-parse.mjs](../tooling/studio-place-parse.mjs)): binary `.rbxl`/`.rbxm` format specification cross-checked against IDA disassembly (`0x01665c60`, `0x015874b0`, `0x01589a00`, `0x00c4880f`) and validated byte-for-byte on `Places/Crossroads.rbxl` (1,254,798 bytes, 102 classes, 4,617 instances, 1,979 chunks).
