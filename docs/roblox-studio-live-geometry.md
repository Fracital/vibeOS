# Roblox Studio live geometry (build 0.578.0.5780566)

Measured from real guest canvas pixels rendered by `RobloxStudioBeta.exe` (version `0.578.0.5780566`, `https://roblox.in.net`) running inside `X86HleKernel`. Every pixel coordinate, dimension, and hex color below was read directly from the capture PNGs under `.studio-verify/` unless explicitly labeled as derived from staged XML or binary resources.

## Measured surfaces

All client rects are in guest coordinates (`x, y, w x h`). Notice on capture filenames: `layout-output.png` captures the **Output** dock, `layout-command-bar.png` captures the **Command Bar** (with Explorer, Properties, and Output open), and `layout-window-options.png` captures the **Switch Windows** popup. Each row below uses the real Studio surface name alongside the PNG file it was measured from.

| Surface | Guest hwnd | Guest class | Client size | Pixel rect (x, y, w x h) | Source PNG / report |
|---|---|---|---|---|---|
| Main Studio window | `0x10024` | `Qt5159QWindowIcon` | 1024x708 | `0, 0, 1024x708` | `layout-ide-workspace.png`, `workspace-capture-report.json` |
| Central document container (no Command Bar) | `0x10060` | `Qt5159QWindowIcon` | 1024x555 | `0, 121, 1024x555` | `layout-ide-workspace.png`, `workspace-capture-report.json` |
| Central document container (with Command Bar) | `0x10060` | `Qt5159QWindowIcon` | 1024x533 | `0, 121, 1024x533` | `layout-command-bar.png`, `docks-capture-report.json` |
| Central viewport host (Explorer + Properties open) | `0x10068` | `Qt5159QWindowIcon` | 798x555 | `0, 121, 798x555` | `layout-explorer.png`, `docks-capture-report.json` |
| Central viewport host (Explorer + Properties + Output + Command Bar) | `0x10068` | `Qt5159QWindowIcon` | 798x307 | `0, 121, 798x307` | `layout-command-bar.png`, `docks-capture-report.json` |
| Ribbon (total: tab strip + body) | `0x10024` | `Qt5159QWindowIcon` | 1024x120 | `0, 0, 1024x120` (rows 0 to 119; 1 px row at y=120) | `layout-ide-workspace.png` |
| Top menu / ribbon tab strip (IDE) | `0x10024` | `Qt5159QWindowIcon` | 1024x26 | `0, 0, 1024x26` (rows 0 to 25, 1 px border at y=25) | `layout-ide-workspace.png` |
| Top bar (Start Page) | `0x10024` | `Qt5159QWindowIcon` | 1024x26 | `0, 0, 1024x26` | `layout-topbar-0x10024.png`, `layout-start-page.png` |
| File system menu popup | `0x1007c` | `Qt5159QWindowPopupDropShadowSaveBits` | 565x504 | `4, 30, 565x504` | `layout-file-menu.png`, `ide-capture-report.json` |
| Login dialog ("Login to continue in Studio") | `0x10078` | `Qt5159QWindowIcon` | 480x173 | client `480x173` (host `459, 362, 482x205`, client at `460, 393`) | `layout-login-dialog.png`, `auth-capture-report.json` |
| Open Roblox File dialog | `0x10080` | `Qt5159QWindowIcon` | 638x410 | `193, 149, 638x410` | `ide-0x10080.png` |
| "Cannot load published place" error modal | `0x10088` | `Qt5159QWindowIcon` | 480x361 | `272, 174, 480x361` | `ide-0x10088.png`, `place-load-crossroads-error.png`, `ide-capture-report.json` |
| Explorer dock (docked alone on right) | `0x10028` (frame `0x10094`) | `Qt5159QWindowIcon` | 223x556 | `797, 91, 223x556` (outer `797, 91, 231x589`) | `layout-explorer.png`, `docks-capture-report.json` |
| Explorer dock (split with Properties) | `0x10028` (frame `0x10094`) | `Qt5159QWindowIcon` | 223x276 | `797, 91, 223x276` (with Command Bar: `797, 91, 223x265`) | `layout-properties.png`, `layout-command-bar.png`, `docks-capture-report.json` |
| Properties dock (split under Explorer) | `0x1002c` (frame `0x10098`) | `Qt5159QWindowIcon` | 223x278 | `797, 369, 223x278` (with Command Bar: `797, 358, 223x267`) | `layout-properties.png`, `layout-command-bar.png`, `docks-capture-report.json` |
| Output dock | `0x10050` (frame `0x100a0`) | `Qt5159QWindowIcon` | 798x224 | `0, 423, 798x224` (with Command Bar: `0, 401, 798x224`) | `layout-output.png`, `layout-command-bar.png`, `docks-capture-report.json` |
| Command Bar | `0x10024` (bottom toolbar) | `Qt5159QWindowIcon` | 1024x22 (plus 33 px bottom strip y=675..707) | input band `y=654..675` (`"Run a command"` text at `16, 660, 88x9`), shrinking `0x10060` from 555 to 533 px; bottom strip rows `675..707` (33 px including border) | `layout-command-bar.png`, `docks-capture-report.json` |
| Switch Windows popup | `0x100a8` | `Qt5159QWindowPopupDropShadowSaveBits` | 175x28 | `812, 132, 175x28` | `layout-window-options.png`, `docks-capture-report.json` |
| Start Page (authenticated QML sidebar) | `0x10074` (inside `0x10024`) | `Qt5159QWindowIcon` | 1022x680 | left nav bar `1, 27, 90x680` (x=1 to 90), right pane `91, 27, 933x680` (painted `#000000`) | `layout-start-page.png`, `ide-capture-report.json` |
| Start Page login banner (pre-transition) | `0x10074` (inside `0x10024`) | `Qt5159QWindowIcon` | 1022x680 | dark header banner `y=27..231` (205 px), wordmark `342, 87, 336x34`, footer `351, 680, 322x11` | `layout-start-page-auth.png` |

Note on the central viewport (`0x10068`): in headless software capture on `baseplate.rbxlx`, the central document area renders Roblox's built-in stats table (`PerformanceStats`, `Workspace`, `Sound -disabled-`, `ChangeHistory`, `Lua`) on `#aaaaaa` rather than a 3D OGRE/D3D11 scene. Its bounding rect is real (`0, 121, 798x307` with all docks open, `0, 121, 1024x555` with no docks open, from `layout-ide-workspace.png` and `layout-command-bar.png`).

## Geometry table (measured from pixels)

| Metric | Measured value | Source PNG |
|---|---|---|
| Ribbon total height | `120 px` (rows `0..119`; 1 px `#f3f3f3` separator at `y=120` before central widget at `y=121`) | `layout-ide-workspace.png` |
| Ribbon tab strip height | `26 px` (rows `0..25`, 1 px `#e3e3e3` bottom border at `y=25`) | `layout-ide-workspace.png` |
| Ribbon body height | `94 px` (rows `26..119`) | `layout-ide-workspace.png` |
| FILE tab button rect | `x=0, y=0, w=56, h=25` | `layout-ide-workspace.png`, `layout-file-menu.png` |
| Active ribbon tab widths | `HOME` `x=228..287` (`60 px`), `MODEL` `x=290..356` (`67 px`), `TEST` `x=359..412` (`54 px`), `VIEW` `x=415..468` (`54 px`), `PLUGINS` `x=471..547` (`77 px`) | `layout-ide-workspace.png`, `layout-ribbon-model.png`, `layout-ribbon-test.png`, `layout-ribbon-view.png`, `layout-ribbon-plugins.png` |
| Collaborate button rect | `x=805, y=0, w=96, h=23` | `layout-ide-workspace.png` |
| Document tab strip height | `26 px` (rows `121..146`; active tab `baseplate.rbxlx` spans `x=1..125`, `125 px` wide) | `layout-ide-workspace.png` |
| Dock titlebar height | `23 px` (Explorer rows `93..115`, Properties rows `360..382`, Output rows `403..425`) | `layout-explorer.png`, `layout-command-bar.png` |
| Vertical splitter handle width (Viewport / right dock column) | `3 px` (`x=796` `#b6b6b6`, `x=797` `#eeeeee`, `x=798` `#ffffff`; `0x10068` w=798, `0x1009c` x=801) | `layout-command-bar.png`, `docks-capture-report.json` |
| Vertical splitter ratio | `798 / 1024 = 77.9%` left, `223 / 1024 = 21.8%` right | `layout-command-bar.png`, `docks-capture-report.json` |
| Horizontal splitter (Explorer / Properties) | Explorer `276 px` (`49.7%`), Properties `278 px` (`50.1%`), `2 px` seam at rows `358..359` (preceded by 4 px `#eeeeee` band at `y=354..357`) | `layout-properties.png`, `layout-command-bar.png`, `docks-capture-report.json` |
| Horizontal splitter (Viewport / Output) | Viewport `307 px` (`57.6%`), Output `224 px` (`42.0%`), `2 px` seam at rows `401..402` | `layout-command-bar.png`, `docks-capture-report.json` |
| Quick Access Bar icon glyph bboxes and pitch | `10x14` at `x=62`, `13x12` at `x=86`, `13x11` at `x=113`, `14 px` wide at `x=138`, `12 px` wide at `x=165`, `13 px` wide at `x=190`, dropdown `7 px` wide at `x=214`; horizontal pitch `24 to 26 px` inside the `26 px` tab strip | `layout-ide-workspace.png` |
| File system menu columns | Total `565x504 px`: left command column `263 px` (`x=0..262`), `2 px` `#cccccc` divider (`x=263..264`), right "Recent Games" column `300 px` (`x=265..564`), bottom "Exit" footer `29 px` (`y=475..503` below 2 px `#cccccc` divider at `y=473..474`) | `layout-file-menu.png` |
| Start Page left navigation sidebar | `90 px` wide (`x=1..90`), active "New" band `y=27..116` (`90 px` tall), below it "My Games", "Recent", "Archive" | `layout-start-page.png` |
| Roblox Studio logo mark | `336x34 px` at `(342, 87)` white `"ROBLOX Studio"` wordmark (tilted `"O"` mark `55x34 px` at `x=360, y=87`); no standalone Roblox icon in the ribbon bar | `layout-start-page-auth.png`, `layout-ide-workspace.png` |
| Login dialog controls (`0x10078`) | Client `480x173` `#ffffff`; red octagon exclamation icon `39, 40, 46x45` (`#f06c6c`); `"Login via Browser"` `95, 107, 177x29` (`#00a2ff`, white text); `"Login via Studio"` `279, 106, 165x31` (7 px gap, white fill, 1 px grey border, dark text) | `layout-login-dialog.png` |

## Colors (measured from pixels)

| Element | Hex color | Source PNG |
|---|---|---|
| Ribbon body background | `#ffffff` | `layout-ide-workspace.png` |
| Ribbon tab strip & QAT background | `#f3f3f3` | `layout-ide-workspace.png` |
| Ribbon borders / tab borders | `#e3e3e3` | `layout-ide-workspace.png` |
| FILE tab background | `#92b5ef` | `layout-ide-workspace.png`, `layout-file-menu.png` |
| Active ribbon tab (`HOME`, `MODEL`, `TEST`, `VIEW`, `PLUGINS`) | background `#ffffff`, label text `#2b579a` | `layout-ide-workspace.png`, `layout-ribbon-model.png` |
| Inactive ribbon tab | background `#f3f3f3`, label text `#000000` | `layout-ide-workspace.png` |
| Collaborate button | background `#008bea`, white text | `layout-ide-workspace.png` |
| Document tab strip | strip `#f2f2f2`, active tab `#ffffff`, tab border `#b6b6b6` | `layout-ide-workspace.png` |
| Dock titlebar (Explorer, Properties, Output) | fill `#e3e3e3`, 1 px top border `#b6b6b6` | `layout-explorer.png`, `layout-command-bar.png` |
| Dock titlebar active vs inactive color | Both active and inactive are `#e3e3e3` (Light theme). Confirmed by decompilation: `styleconfig.xml` L336 and L340 map both `Active` and `Inactive` `DockTitleBar` `Window` to `@clr-Titlebar` (`#E3E3E3` in Light). The active vs inactive distinction is genuinely absent in this theme. | `layout-explorer.png`, `layout-properties.png`, `layout-command-bar.png`, `QtitanRibbon.dll` `styleconfig.xml` L336/L340 |
| Start Page sidebar active item ("New") | `#07588c` | `layout-start-page.png` |
| Start Page sidebar inactive items ("My Games", "Recent", "Archive") | `#0074bd` | `layout-start-page.png` |
| Start Page right pane (unpainted QML cards) | `#000000` | `layout-start-page.png` |
| File system menu dividers | `#cccccc` (2 px vertical and horizontal) | `layout-file-menu.png` |

## Fonts (decompiled per-surface font resolution vs measured pixel cap heights)

These two sets of facts are kept separate: decompiled values come from `RobloxStudioBeta.exe`, `QtitanBase.dll`, `QtitanDocking.dll`, and `QtitanRibbon.dll` addresses; pixel glyph heights come from real capture PNGs.

- **Decompiled global and per-surface font** (from binary addresses):
  - All surfaces share the same family and size: `Source Sans Pro`, `9 pt` (`12 px` em at 96 DPI), set at `0x00bfe38e` to `0x00bfe4bc`, family string at `0x05837de4`. There are no per-surface `setPointSize` or `setPixelSize` overrides anywhere in `QtitanBase.dll`, `QtitanDocking.dll`, or `QtitanRibbon.dll` outside the `SegoeMDL2Font` icon glyphs. Only weight and text case differ across surfaces.
  - **Ribbon tabs**: weight `50`, uppercase. `0x00eeefc0` overrides `OfficeStyle::font` at `QtitanRibbon.dll!0x100763e0`, and `QtitanBase.dll!0x10022aa3` calls `toUpper`.
  - **Dock titlebars**: weight `50`. `QtitanDocking.dll!0x1001ff3d` calls `QApplication::font("QDockWidgetTitle")` with no class override in `RobloxStudioBeta.exe`.
  - **Quick Access Bar**: weight `50`, icon only, built at `0x00ef3750` (`SmallIconSize = 16 px` in `/res/Office2016/styleconfig.xml`).
  - **File system menu**: weight `50` for normal items and weight `75` (Bold) for the "Recent Games" header and bold items, at `QtitanBase.dll!0x10020e82`, `0x10021864`, and `0x10021d8c`.
  - Note: our `fontEngine` fix in `X86HleKernel` is what allows guest text to rasterize at all.
- **Measured pixel glyph heights** (from real guest pixels, reconciled against the shared `9 pt` / `12 px` font without merging them):
  - Ribbon tab labels (`HOME`, `MODEL`, `FILE`): `9 px` (`HOME` bbox `241, 8, 34x9`; `MODEL` bbox `303, 8, 42x9`; `FILE` bbox `16, 8, 23x9` in `layout-ide-workspace.png`). Pure uppercase cap height with no descenders.
  - Dock titlebar text (`Explorer`): `12 px` (bbox `857, 99, 51x12` in `layout-command-bar.png`). Includes the lowercase `p` descender (roughly 9 px cap plus 3 px descender), consistent with the same 12 px font.
  - Quick Access Bar buttons: icon-only (`10x14`, `13x12`, `13x11` px glyph ink bboxes with 24 to 26 px pitch in `layout-ide-workspace.png`), inside the `16 px` `SmallIconSize` slot.
  - File system menu items (`New`, `Recent Games`): `8 px` (`New` bbox `29, 38, 20x8`; `Recent Games` bbox `270, 33, 79x8` in `layout-file-menu.png`). Reflects 1 px rasterizer rounding on a nominal cap height of about 7.92 px.
  - Command Bar placeholder (`Run a command`): `9 px` (bbox `16, 660, 88x9` in `layout-command-bar.png`).

## Decompiled layout and widget architecture (derived from binary addresses)

All values in this section are **derived from decompilation** of `RobloxStudioBeta.exe`, `QtitanDocking.dll`, and `QtitanRibbon.dll`, presented separately from the measured pixel values above.

- **Main window**: `objectName` `RBXMainWindow` (`0x03f708a0`), default size `1280x891` (`0x00eda109`), minimum `640x520` (`0x00eda128`), dock options mask `7` (`0x00eda136`).
- **Dock system (Qtitan replaces legacy `QDockWidget`s)**: `setupDockWidgets` (`0x00ed6780`) removes all 12 legacy `QDockWidget`s (`0x00ed6855`) and constructs `StudioDockPanelManager` (`0x00d99b00`) wrapping `Qtitan::DockPanelManager` (`QtitanDocking.dll!0x10012de0`). 14 built-in `Qtitan::DockWidgetPanel`s are registered at `0x00ed69e6` to `0x00ed7403`:
  - Right: `explorerWidgetPanel` and `propertiesWidgetPanel` at `QSize(200, 300)` (`0x00d9ce79`, `0x00d9cef8`).
  - Bottom: 4 panels.
  - Left: 8 panels with `QSize()` invalid at `-1x-1`.
  - Floating / document / plugin: `bulkImportPanel` floating at `280x300` (`0x00a82687`), `startPageDocumentPanel` as `StartPageDocumentPanel` CenterDocument (`0x008c3ac0`), and `PluginDockWidgetPanel` (`0x02efacd5`).
- **Window Layout Options menu**: `QtitanDocking.dll!0x1002da80` has 4 actions in order: `Float`, `Dock`, `Collapse`, `Close`. `restoreDockPanel` is at `QtitanDocking.dll!0x1001be70` and `setDockWidgetVisible` at `0x00da8f40`.
- **Ribbon construction**: `createRibbonBar` (`0x00ef6de0`) parses `RobloxStudioRibbon.xml` (`0x03f776ec`) into the File system menu (`0x00ef5e60`), 9 tabs and 48 groups (`0x00ef42f0`), and the 12-item QAB (`0x00ef3750`). `setTitleBarVisible(false)`, `setFrameThemeEnabled(false)`, and `setKeyTipsEnable(false)` at `0x00eeefd6` to `0x00eeefee` yield `titleBarHeight = 0` (`QtitanRibbon.dll!0x10013510`).
- **Fixed ribbon style metrics (`/res/Office2016/styleconfig.xml` at `QtitanRibbon.dll!0x1026e767`) vs measured pixels**:
  - Decompiled: `LargeIconSize = 32`, `SmallIconSize = 16`, `ButtonIconSize = 16`, `MenuButtonIndicator = 14`, `SplitterWidth = 4`.
  - Measured side by side (reconciliation in progress, neither overwritten): QAB glyph ink bboxes are `10x14`, `13x12`, `13x11` px inside the `26 px` strip (`layout-ide-workspace.png`); vertical Viewport/right-dock splitter handle is `3 px` (`x=796..798`, `layout-command-bar.png`) and Explorer/Properties `#eeeeee` band is `4 px` (`y=354..357`) with a `2 px` seam at `y=358..359`.
- **Dock titlebar height and color (decompiled)**: `DockTitleBar::minimumSizeHint()` at `QtitanDocking.dll!0x100207c0` (calling `0x10020db0` to `0x10020f02`) computes the 23 px height dynamically from `QFontMetrics` plus `PM_DockWidgetTitleBarButtonMargin = 4` (`styleconfig.xml` L345). `styleconfig.xml` L336 and L340 map both `Active` and `Inactive` `DockTitleBar` `Window` to `@clr-Titlebar` (`#E3E3E3` in Light), so active and inactive dock titlebars intentionally share `#e3e3e3` in this theme.
- **Start Page QML geometry (`qrc:/StartPage/StartPage.qml` at `0x03ee7162`) and QML plugin load order**:
  - Chain: `StartPageQmlView` (`0x008c4700`) loads `qrc:/StartPage/StartPageMain.qml` (`0x03e61a90`) then `qrc:/StartPage/StartPage.qml`.
  - QML root: `1366x768` with `SizeRootObjectToView`.
  - Layout constants: sidebar `90 px` (matches measured `90 px` in `layout-start-page.png`), 4 pages (`New`, `MyGames`, `Recent`, `Archive`), upper header `48 px`, lower filter bar `62 px`, grid cards `150 px` wide with `cellWidth 174 px`, `24 px` cell margin, `36 px` outer margin, card heights `178 px`, `228 px`, and `245 px`.
  - QML plugin load order: the static import and `qmldir` order (`qmlplugin.dll` -> `windowplugin.dll` -> `qquicklayoutsplugin.dll` -> `qtgraphicaleffectsprivate.dll`) is textual declaration order only. The runtime guest capture order (`qquicklayoutsplugin.dll` -> `qtgraphicaleffectsprivate.dll` -> `windowplugin.dll` -> `qmlplugin.dll`) is the true `LoadLibraryW` load order and is authoritative.
- **Status bar (`0x00c09a60`)**: sets `QStatusBar::item { border: none; }` (`0x03f3904c`) and adds 5 permanent `QLabel`s with `setMargin(5)`.

## File system menu count reconciliation (20 vs 25, derived from XML)

Both vibeOS and holyWisp parse the same staged `RobloxStudioRibbon.xml`:

- **20** is the count of direct children of `<SystemPopup>`: 16 direct `<addaction>` + 3 direct `<addseparator />` + 1 direct `<submenu name="Advanced">`. This is what holyWisp's C11 parser `hw_studio_ribbon_inspect_xml()` reports.
- **25** is the count of all items including submenu children: the 20 direct children plus the 5 nested `<addaction>` items inside `<submenu name="Advanced">` (`fileOpenAutoSavesAction`, `exportPlaceAction`, `shortcutHelpAction`, `managePluginsAction`, `flagEditorAction`). This is what `docs/roblox-studio-ribbon-inventory.json` records as `systemMenuItems: 25`.

Neither count is wrong; they count direct `<SystemPopup>` children (20) versus total items including the `Advanced` submenu (25).

## Surfaces absent, gated, or unmeasured in build 0.578.0.5780566

| Surface | Status | Evidence (derived from staged XML / runtime logs) |
|---|---|---|
| Asset Library | **Does not exist in this build** | 0 matches for `Asset Library` in staged `RobloxStudioRibbon.xml`. Build `0.578.0.5780566` has `Toolbox` (`luaToolboxAction`) and `Asset Manager` (`toggleAssetManagerDockAction`). |
| Layouts ribbon group (window layout options) | **FFlag-gated** | `<Group fflag="StudioDockLayoutManager" name="Layouts">` in `RobloxStudioRibbon.xml` (2 matches); hidden when `StudioDockLayoutManager` is off. `Switch Windows` popup (`0x100a8`, `812, 132, 175x28`) was captured in `layout-window-options.png`. |
| Avatar ribbon tab | **FFlag-gated** | Behind `fflag="AvatarPluginsTab3"` in `RobloxStudioRibbon.xml`. |
| Toolbox dock | **Unmeasured (plugin not loaded)** | `luaToolboxAction` has `type="plugin"` in `RobloxStudioRibbon.xml`; runtime log in `workspace-capture-report.json` shows `0 plugins loaded for gst 'StudioGameStateType_Edit'` in the minimal-mount run. |
| Asset Manager dock | **Unmeasured (plugin not loaded)** | `toggleAssetManagerDockAction` in `RobloxStudioRibbon.xml` is backed by a Lua BuiltInPlugin; not loaded in the minimal-mount run (`0 plugins loaded`). |
| Script Editor | **Unmeasured (contextual, not opened)** | Contextual ribbon tab (`visible="false" context="Script"`) in `RobloxStudioRibbon.xml`; no Script instance was opened in `baseplate.rbxlx`. |
| Start Page template cards (right pane) | **Unmeasured (painted `#000000`)** | Right pane (`91, 27, 933x680`) in `layout-start-page.png` remained solid `#000000` while the left QML nav bar (`New`, `My Games`, `Recent`, `Archive`) painted normally. |

## Host-side rendering parity notes (vibeOS)

- Main window host rect is `1026x740` for a `1024x708` client (2 px borders plus the 30 px `.vo-titlebar`); login dialog host rect is `482x205` for a `480x173` client.
- The real Qt5 surface background is `#ffffff`; our `#d4d0c8` fallback was fixed in `src/nt/x86hle/htmlRenderer.ts` for `.w32-window[data-w32-class^="Qt5"]` and its `.w32-client`.
- Owned popups (`0x10078`, `0x1007c`) now group under the single `roblox-studio` taskbar entry instead of creating an orphan `roblox-studio-dialog` button.

## Capture provenance

Every measured pixel value above was read directly from the following real guest capture PNGs in `.studio-verify/` (no values were extrapolated or invented):

- `layout-login-dialog.png` (and `auth-capture-report.json`): `0x10078` login dialog and host window framing.
- `layout-topbar-0x10024.png`: authenticated Start Page top bar (`FILE` + `Roblox` dropdown).
- `layout-start-page-auth.png`: pre-transition `StartPageLogin` dark banner, `"ROBLOX Studio"` wordmark, and version footer.
- `layout-start-page.png` (and `ide-capture-report.json`): authenticated Start Page QML left navigation sidebar.
- `layout-file-menu.png`: `0x1007c` File system menu popup (`565x504`).
- `ide-0x10080.png`: `0x10080` Open Roblox File dialog (`638x410`).
- `ide-0x10088.png` and `place-load-crossroads-error.png`: `0x10088` "Cannot load published place" error modal (`480x361`).
- `layout-ide-workspace.png` (and `workspace-capture-report.json`): `HOME` ribbon tab, QAT, Collaborate button, document tab strip, central doc container.
- `layout-ribbon-model.png`, `layout-ribbon-test.png`, `layout-ribbon-view.png`, `layout-ribbon-plugins.png`: active tab geometry and colors for `MODEL`, `TEST`, `VIEW`, and `PLUGINS`.
- `layout-explorer.png`, `layout-properties.png`, `layout-output.png` (Output), `layout-command-bar.png` (Command Bar + Explorer + Properties + Output), `layout-window-options.png` (Switch Windows popup `0x100a8`), and `docks-capture-report.json`: docked panel rects, dock titlebars, splitters, and Command Bar.
