# Open-Shell-Menu source study, skin/paint architecture, and vibeDOS support

Source studied: `https://github.com/Open-Shell/Open-Shell-Menu` (cloned to `/tmp/open-shell-menu` on 2026-12-13).

## 1. StartMenuDLL architecture

### 1.1 SkinManager (`SkinManager.h`, `SkinManager.cpp`)

- **Skin engine versions (`MAX_SKIN_VERSION = 3`)**:
  - v1: basic single-bitmap classic skin.
  - v2: `fullglass` / `fullalpha`, skinnable submenus, pager buttons, split-button selections, and custom arrows.
  - v3: skinnable scrollbars, 3-channel RGB mask tinting (`_tint1`, `_tint2`, `_tint3`), and dynamic Windows 8/10 Metro/Immersive color tokens (`$StartPrimaryText`, `$SystemAccentDark1`, `$ImmersiveSystemBackground`, `$System*` fallbacks with `|` chaining).
- **Opacity modes (`MenuSkin::TOpacity`, `SkinManager.h:91-99`)**:
  - `OPACITY_SOLID`: filled with `Main_background`, bitmap drawn on top.
  - `OPACITY_REGION`: alpha == 0 pixels cut out via `HRGN`; non-zero pixels opaque.
  - `OPACITY_ALPHA` / `OPACITY_FULLALPHA`: per-pixel 32-bit alpha via `DwmExtendFrameIntoClientArea(hwnd, {-1})`.
  - `OPACITY_GLASS` / `OPACITY_FULLGLASS`: DWM blur behind (`DwmEnableBlurBehindWindow` on Win7, `SetWindowCompositionAttribute` on Win10).
  - **FakeGlass fallback (`SkinManager.cpp:2880-2894`, `MenuPaint.cpp:2571-2596`)**: when glass is disabled on Win8/Win10, `OPACITY_GLASS`/`OPACITY_FULLGLASS` downgrade to `OPACITY_ALPHA`/`OPACITY_FULLALPHA`, and `OnPaint` remaps every pixel alpha using a 256-byte LUT `remapAlpha[i] = (unsigned char)(255 * pow(i / 255.f, 0.2f))`.
- **Multi-slice bitmap layout (`SkinManager.h:240-314`)**:
  - `Main_bitmap_slices_X[9]` and `Main_bitmap_slices_Y[6]`: supports 3-slice (single column), 6-slice (caption + column or 2-column), and 9-slice horizontal / 6-slice vertical (2-column + search bar).
  - `Search_background_slices_X[9]` and `Search_background_slices_Y[9]`: 9x9 slicing around the search box.
  - Selection bitmaps use 3x3 slices (`selSlicesX[3]`, `selSlicesY[3]`) for standard items and 6x3 slices (`selSlicesX[6]`) for split buttons (3 slices for main button + 3 slices for arrow zone).
- **DPI scaling (`SkinManager.cpp:323-332`)**:
  - `ScaleSkinElement(num, scale)` computes `(num * (9600 + (dpi - 96) * scale) + 4800) / 9600` (with `-4800` for negative values), allowing per-property percentage scale factors (e.g. `Main_padding=7,7,8,7,100%,100%,88%,100%`).
- **Font parsing (`SkinManager.cpp:517-565`)**:
  - Syntax: `"FontName", normal|bold|italic|bold_italic, pointSize[, scale%]`.
  - Negative point sizes map directly to GDI character height (`CreateFont`); scaled height is `ScaleSkinElement((int)(size * 96), scale) / 72.f`.
  - Default menu font falls back to `SystemParametersInfoForDpi(SPI_GETNONCLIENTMETRICS, ..., Dpi)` (`lfMenuFont`).
- **Glass colorization and 3-channel mask tinting (`SkinManager.cpp:583-884`)**:
  - Windows 7 `DwmGetColorizationColor` overflows on saturated colors (e.g., orange with full intensity and no transparency returns alpha=0 green). Open-Shell calls undocumented `dwmapi.dll` ordinal 127 (`DwmGetColorizationParameters`, `DWMCOLORIZATIONPARAMS`).
  - Color balance is gamma-boosted: `balance = (int)(100.f * powf(balance / 100.f, 0.5f))`.
  - Luminance: `brightness = (ir * 21 + ig * 72 + ib * 7) / 255`; `glowBalance = (brightness * afterglowBalance) / 100`.
  - Per-pixel/per-color 3-tint blend (`BlendColor`, lines 777-806): mask channels R, G, B act as weights `a1`, `a2`, `a3` for `tintColor1` (default system glass), `tintColor2` (default `Main_background`), and `tintColor3`, with base pixel weight `a4 = max(0, 255*255 - a1*a1m - a2 - a3)`.
- **Metro/Immersive color resolution (`SkinManager.cpp:110-118, 334-424`)**:
  - Resolves `uxtheme.dll` exports `GetImmersiveUserColorSetPreference`, `GetImmersiveColorFromColorSetEx`, and `GetImmersiveColorTypeFromName`, caching results by FNV hash and supporting `|` fallback chains ending in `#RRGGBB` or `$System*` (`GetSysColor`).

### 1.2 MenuPaint (`MenuPaint.cpp`)

- **9-slice blitting with RTL fix (`MarginsBlit`, `StretchBlt2`, lines 71-85, 188-226)**:
  - Uses `AlphaBlend` (`AC_SRC_OVER`, `AC_SRC_ALPHA`) for 32-bit bitmaps, `StretchBlt` (`COLORONCOLOR`) for stretched 24-bit bitmaps, and `BitBlt` when `wDest == wSrc && hDest == hSrc` to avoid a Windows GDI bug where RTL `StretchBlt` shifts by 1 pixel.
- **4-channel pretiled pattern blending (`BlendPatterns`, lines 307-421)**:
  - Maps R, G, B, A channels of a pattern mask to up to 4 pretiled textures (`Patterns[0..3]`).
  - Includes a single-channel fast path that increments `mask` by 1 so `>> 8` replaces `/ 255`.
- **User Picture loading and floating frame (`LoadUserImage`, lines 87-186; `CreateBackground`, lines 1130-1225; `CUserWindow`, `MenuContainer.cpp:94-230`)**:
  - Queries `CLSID_UserTileStore` (`{09c5dd34-009d-40fa-bcb9-0165ad0c15d4}`) via versioned `IUserTileStore8` / `IUserTileStore81` / `IUserTileStore10` (`GetDynamicPathBySize` / `GetUserTilePathBySize`), falling back to `shell32.dll` ordinal 261 (`SHGetUserPicturePath`).
  - Applies 32-bit `User_mask` alpha premultiplication pixel-by-pixel, then composites `User_bitmap` glass frame over it (or `DrawEdge(..., EDGE_BUMP, BF_RECT)` if no bitmap/mask).
  - In Windows 7 style with `User_bitmap_outside=1`, `CUserWindow` is a separate `WS_EX_LAYERED` window floating across the top border of the Start Menu, updated via `UpdateLayeredWindow(..., ULW_ALPHA)`. Hovering right-column items starts a `SPI_GETMOUSEHOVERTIME` timer and crossfades (`TIMER_BLEND`, 15 ms) between the user tile and the hovered folder's extra-large icon.
- **Composited text and shadows (`MenuPaint.cpp:473, 1021, 1290, 2087, 2380, 2891`)**:
  - Renders text onto 32-bit DIBs using `DrawThemeTextEx` (`DTT_COMPOSITED | DTT_TEXTCOLOR | DTT_GLOWSIZE`).
  - Text shadow is drawn by offsetting `rc2` by `(1, 1)` and calling `DrawThemeTextEx` with `textShadowColors[state]` before drawing the foreground text at `rc`.
- **Buffered paint and blur (`OnPaint`, lines 2514-2600)**:
  - Uses `BeginBufferedPaint(..., BPBF_TOPDOWNDIB, BPPF_ERASE)` so all GDI/UxTheme drawing lands in a top-down 32-bit DIB with valid alpha before DWM composition.
  - Calls `DwmEnableBlurBehindWindow` for `OPACITY_GLASS` / `OPACITY_FULLGLASS` / `OPACITY_REGION`.
- **Open/cascade animations (`AnimateMenu`, lines 3018-3191)**:
  - Fade (`AW_BLEND`): temporarily adds `WS_EX_LAYERED`, loops `SetLayeredWindowAttributes(LWA_ALPHA)` over `speed` ms while updating `CUserWindow`, then removes `WS_EX_LAYERED` so DWM blur behind works.
  - Slide (`AW_SLIDE`): quintic ease-out `f = powf(1 - dt / speed, 5)`, clipping via `SetWindowRgn` + `OffsetViewportOrgEx(hdc, m_PaintOffset)` + `ExtCreateRegion` for RTL mirroring, while sliding `CUserWindow` via `UpdatePartial`.

### 1.3 MenuContainer & StartMenuDLL (`MenuContainer.cpp`, `StartMenuDLL.cpp`)

- **Win10 Acrylic/Blur (`MenuContainer.cpp:4427-4451`)**:
  - Calls `user32.dll!SetWindowCompositionAttribute` with `WCA_ACCENT_POLICY = 0x13`, `ACCENT_ENABLE_BLURBEHIND = 3`, `AccentFlags = 0x13`, and ABGR gradient color `(glassOpacity * 255 / 100) << 24 | bgr`.
- **Taskbar & Explorer hooking (`StartMenuDLL.cpp:412-475, 1571-2335, 2790-3195`)**:
  - Subclasses `Shell_TrayWnd`, `ReBarWindow32`, `MSTaskListWClass`, `Start` button, `TrayNotifyWnd`, clock, and Show Desktop via `comctl32.dll!SetWindowSubclass(..., 'CLSH', taskbarId)`.
  - Uses IAT hooks (`SetIatHook`) on `explorer.exe` for `uxtheme.dll!DrawThemeBackground`, `uxtheme.dll!DrawThemeText`, `uxtheme.dll!DrawThemeTextEx`, and `user32.dll!SetWindowCompositionAttribute` to restyle the taskbar and text color without replacing Explorer.

### 1.4 JumpLists (`JumpLists.cpp`)

- **COM interfaces (`JumpLists.cpp:15-189`)**:
  - Automatic destinations (Pinned + Recent/Frequent): `CLSID_AutomaticDestinationList` (`{f0ae1542-f497-484b-a175-a20db09144ba}`), queried for `IID_IAutomaticDestinationList` (`{bc10dce3-...}`) or Win10 10547+ `IID_IAutomaticDestinationList10b` (`{e9c5ef8d-...}`, which adds a `flags` parameter to `GetList`).
  - `PinItem(pItem, pinIndex)`: `-1` pins, `-2` unpins; `GetList(0, ...)` returns Pinned, `GetList(1, ...)` returns Recent/Frequent.
  - Custom destinations (Tasks & app categories): `CLSID_DestinationList` queried for `IID_IDestinationList` / `IID_IDestinationList10a` / `IID_IDestinationList10b`.
- **Deduplication (`JumpLists.cpp:216-338`)**:
  - `IShellItem` entries deduplicated via `IShellItem::Compare(..., SICHINT_CANONICAL | SICHINT_TEST_FILESYSPATH_IF_NOT_EQUAL)`.
  - `IShellLink` entries deduplicated via FNV hash of uppercased `SIGDN_DESKTOPABSOLUTEPARSING` + `PKEY_Link_Arguments`.
  - Task separators detected via `PKEY_AppUserModel_IsDestListSeparator`.

### 1.5 SearchManager (`SearchManager.cpp`)

- **Threaded asynchronous search (`SearchManager.cpp:54-135, 566-650`)**:
  - Worker thread pool wakes on `m_SearchEvent` and checks monotonic `m_LastRequestId` to cancel stale queries immediately.
  - Collects programs from `FOLDERID_StartMenu`, `FOLDERID_CommonStartMenu`, pinned folder, and `PATH` executables (`.EXE`, `.COM`, `.BAT`, `.CMD`, `.MSC`, `.CPL`, `.SCR`), plus Control Panel / Metro settings and Windows Search OLE DB (`CLSID_CSearchManager2`, `SELECT ... FROM SYSTEMINDEX`).
  - Path autocomplete (`ParseAutoCompletePath`, lines 80-106) detects `X:\...`, `\\server\...`, and `%ENV%\...` and filters via `PathMatchSpec`.
- **Matching & ranking (`SearchManager.cpp:208-276, 374-391, 1368-1497`)**:
  - Persists launch counts and timestamps in `HKCU\...\ItemRanks` (capped at `RANK_LIST_SIZE = 256`, magic `'CLSH'`).
  - `MatchTextInt` splits the query on spaces; in word-prefix mode (`!bSearchSubWord`) every token must match the start of a word delimited by `" \t.,$&[]{}();|"` using `FindNLSStringEx(FIND_STARTSWITH | LINGUISTIC_IGNORECASE | LINGUISTIC_IGNOREDIACRITIC)`; in sub-word mode it uses `FIND_FROMSTART`.
  - Deduplicates programs by name + `AppUserModelID`.

---

## 2. ClassicExplorer architecture (`ExplorerBand.cpp`, `ExplorerBHO.cpp`, `ClassicCopy.cpp`)

- **Explorer toolbar (`ExplorerBand.cpp`)**:
  - Implements an `IDeskBand` / `IObjectWithSite` toolbar (`CBandWindow`) hosting 41 standard commands (`up`, `cut`, `copy`, `paste`, `delete`, `properties`, `moveto`, `copyto`, `undo`, `redo`, `newfolder`, `zipfolder`, `nav_pane`, `details_pane`, `preview_pane`, view modes, `show_extensions`, `hidden_files`, `system_files`) plus custom commands and submenus.
  - Toggles panes via `SID_PerBrowserPropertyBag` (`PageSpaceControlSizer_Visible`, `PreviewPaneSizer_Visible`, `ReadingPaneSizer_Visible`) and intercepts `IPropertyBag::Write`.
  - Works around a Windows `WM_SETTINGCHANGE` split-button toolbar bug (`ToolbarSubclassProc`, lines 210-244) by deleting and recreating toolbar buttons asynchronously and applying `DarkMode_Explorer` theme to tooltips.
- **Navigation pane, Up button, and Status bar (`ExplorerBHO.cpp`)**:
  - Installs a `WH_CBT` hook (`HookExplorer`, lines 233-250) to catch `SysTreeView32` creation inside `CabinetWClass` and subclass it (`SubclassTreeProc`):
    - Suppresses Win7's bogus root-node `TVM_ENSUREVISIBLE` jump on first expand.
    - Adds `Alt+Enter` properties, `Ctrl+Click` open in new window, keyboard auto-navigate timer (`TIMER_NAVIGATE`), and XP/Classic tree styles (`TVS_HASLINES`, `TVS_SINGLEEXPAND`, `TVS_EX_FADEINOUTEXPANDOS`).
  - Inserts an Up button band into the Explorer ReBar (`RB_INSERTBAND`) and optionally disables breadcrumbs (`SubclassBreadcrumbProc`).
  - Status bar (`SubclassStatusProc` on Win7, custom `STATUSCLASSNAME` `m_Status8` on Win8+): computes item count, total selected size, infotip, and `GetDiskFreeSpaceEx` free space, rendering 3 parts (text, size, zone).
- **Classic file copy conflict dialog (`ClassicCopy.cpp`)**:
  - Hooks the Vista/Win7 copy conflict TaskDialog via MSAA (`IAccessible`, `AccessibleChildren`), scrapes source/dest filenames, sizes, timestamps, and icons, presents a classic XP-style modal dialog (`DialogBoxParam`), and drives the hidden TaskDialog buttons via `IAccessible::accDoDefaultAction` with `PumpMessages()` between clicks (supporting `Shift+No` = No to All).

---

## 3. ClassicIE architecture (`ClassicIEBHO.cpp`, `DrawCaption.cpp`)

- **Integrity-level broker (`ClassicIEBHO.cpp:17-125`)**:
  - IE tabs run at Low Integrity (`SECURITY_MANDATORY_MEDIUM_RID` check via `GetTokenInformation(TokenIntegrityLevel)`), so the BHO cannot directly subclass the Medium-Integrity top-level IE frame. It spawns `ClassicIE_32.exe` / `ClassicIE_64.exe` with the root `HWND` to inject `ClassicIEDLL`.
- **Status bar zone & progress hooks (`ClassicIEBHO.cpp:153-355`)**:
  - Advises `DIID_DWebBrowserEvents2` on `IWebBrowser2` (`OnNavigateComplete`, `OnProgressChange`).
  - Subclasses the IE status bar (`FCW_STATUS`), rewrites `SB_SETPARTS` into 4 parts (`PART_TEXT`, `PART_PROGRESS`, `PART_ZONE`, `PART_ZOOM`), embeds a `PROGRESS_CLASS` child bar (`PBS_SMOOTH`), and queries `IInternetSecurityManager::MapUrlToZone` + `IInternetZoneManager::GetZoneAttributes` to display the zone name, Protected Mode suffix, and 16x16 zone icon.
- **Title bar caption & glow rendering (`DrawCaption.cpp`)**:
  - Hooks IE's `"Client Caption"` window class (`SetClassLongPtr(GCLP_WNDPROC)`) and frame (`WM_SETTEXT`, `WM_ACTIVATE`, `WM_GETTITLEBARINFOEX`).
  - Queries `DwmIsCompositionEnabled`: on Aero, uses `BeginBufferedPaint(..., BPBF_TOPDOWNDIB)`, draws a 3-slice premultiplied glow bitmap (`g_GlowBmp`, 11px left + 2px stretched center + 11px right, 24px tall) behind the caption, then `DrawThemeTextEx(..., DTT_COMPOSITED | DTT_TEXTCOLOR)`. On Basic theme, calls `DefCaptionProc` then draws into `GetWindowDC`.

---

## 4. Skin definitions comparison (`Src/Skins/`)

| Property | Classic (`ClassicSkin`) | WinXP Luna (`WinXP`) | Win7 Aero (`Win7Aero7`) | Win8 (`Win87`) | Win10 Fluent (`Immersive7`) |
| --- | --- | --- | --- | --- | --- |
| Engine `Version` | 2 | 2 | 2 | 2 | 3 |
| `Main_opacity` / `Main2_opacity` | `solid` / `solid` | `alpha` / `alpha` | `glass` / `fullglass` | `glass` / `fullglass` | `region` / `region` |
| `Submenu_opacity` | `solid` | `region` | `solid` | `solid` | `region` |
| `Main_bitmap_slices_X` | `2,1,2,0,1,0` | `10,144,2,2,168,10` | `13,1,6,0,1,7` | `13,1,6,0,1,7` | `12,1,6,3,1,3` |
| `Main_bitmap_slices_Y` | `2,96,2` | `15,1,8` (header `66,1,8`) | `13,360,12` | `13,10,12` | `12,10,11` |
| `Main_padding` (L,T,R,B) | `0,2,2,2` (2-col `2,2,3,2`) | `4,18,2,9` (header top `67`) | `10,10,3,8` | `11,11,4,9` | `7,7,8,7` |
| `Main2_padding` (L,T,R,B) | `4,2,2,2` | `3,18,4,9` | `3,10,4,8` | `3,10,5,9` | `5,7,5,7` |
| `Main_font` | system menu font (caption Segoe UI 18) | `"Segoe UI",normal,-10` (user: Franklin Gothic Medium 22) | `"Segoe UI",normal,-9` (large `-10`) | `"Segoe UI",normal,-9` (large `-10`) | `"Segoe UI",normal,-9` (headers Semibold `-9`) |
| `Main_background` | system menu | `#FFFFFF` | `#FFFFFF` | `#FFFFFF` | `$StartPrimaryText` + `$ImmersiveSystemBackground` |
| `Main_text_color` (N,S,D,DS) | `#000000,#000000,#7F7F7F,#7F7F7F` | `#000000,#FFFFFF,#7F7F7F,#7F7F7F` | `#000000,#000000,#7F7F7F,#7F7F7F` | `#000000,#000000,#7F7F7F,#7F7F7F` | `$StartPrimaryText,$StartSelectionPrimaryText,...` |
| `Main2_text_color` | system | inherits `#000000/#FFFFFF` | `#FFFFFF,#FFFFFF,#7F7F7F,#7F7F7F` | `#FFFFFF,#FFFFFF,#7F7F7F,#7F7F7F` | `$StartPrimaryText,$StartSelectionPrimaryText,...` |
| `Main_selection` | bitmap 2 (`3,1,3` x `4,66,4`) | `#316AC5` (new `#FEEEAA`) | bitmap 3 (`3,1,3` x `4,66,4`) | bitmap 3 (`3,1,3` x `4,6,4`) | `$StartPrimaryText` mask 28 (`2,2,2` x `2,2,2`) |
| Text shadow / glow | none (`User_glow_size=0`) | `User_glow_color=#0C50B1`, `User_glow_size=2` | none by default | `GLASS_SHADOW`: `#404040` on Col2 & Shutdown | none (flat Fluent) |
| Icon sizes (96 DPI) | Large 32x32 / Small 16x16 | Large 32x32 / Small 16x16 | Large 32x32 / Small 16x16 | Large 32x32 / Small 16x16 | Large 32x32 / Small 16x16 |
| User picture | 48px (32px small), inside `(-10,6)` | 48px, frame bmp 19 at `(10,8)`, offset `(2,2)` | 48px (64px HiDPI), `User_bitmap_outside=1`, frame pos `36`, offset `(8,8)` | 48px (64px HiDPI), `User_bitmap_outside=1`, frame pos `36`, offset `(8,8)` | 48px, optional outside or inline |

---

## 5. Win32 and COM API import checklist for vibeDOS

### Core windowing and composition (`user32.dll`, `dwmapi.dll`, `uxtheme.dll`)
- `user32.dll`: `SetWindowCompositionAttribute` (undocumented, `WCA_ACCENT_POLICY = 0x13`), `UpdateLayeredWindow`, `SetLayeredWindowAttributes`, `SetWindowRgn`, `SetWindowsHookEx` (`WH_CBT`, `WH_GETMESSAGE`, `WH_KEYBOARD`), `SystemParametersInfo` / `SystemParametersInfoForDpi` (`SPI_GETNONCLIENTMETRICS`, `SPI_GETMOUSEHOVERTIME`), `GetSysColor`, `DrawEdge`, `DrawIconEx`, `FindWindowEx`, `EnumThreadWindows`, `ChangeWindowMessageFilter`, `WM_GETTITLEBARINFOEX`.
- `dwmapi.dll`: `DwmEnableBlurBehindWindow`, `DwmExtendFrameIntoClientArea`, `DwmIsCompositionEnabled`, ordinal 127 `DwmGetColorizationParameters` (`DWMCOLORIZATIONPARAMS`).
- `uxtheme.dll`: `OpenThemeData`, `CloseThemeData`, `DrawThemeTextEx` (`DTT_COMPOSITED`, `DTT_TEXTCOLOR`, `DTT_GLOWSIZE`, `DTT_CALCRECT`), `DrawThemeBackground`, `GetThemeSysFont`, `SetWindowTheme`, `IsAppThemed`, `BufferedPaintInit`, `BeginBufferedPaint` (`BPBF_TOPDOWNDIB`), `EndBufferedPaint`, plus Metro color exports (`GetImmersiveUserColorSetPreference`, `GetImmersiveColorFromColorSetEx`, `GetImmersiveColorTypeFromName`).

### GDI and imaging (`gdi32.dll`, `msimg32.dll`)
- `gdi32.dll`: `CreateDIBSection`, `CreateCompatibleDC`, `CreateFont` / `CreateFontIndirect`, `BitBlt`, `StretchBlt`, `SetStretchBltMode`, `OffsetViewportOrgEx`, `CreateRectRgn`, `CombineRgn`, `OffsetRgn`, `GetRegionData`, `ExtCreateRegion`.
- `msimg32.dll`: `AlphaBlend` (`AC_SRC_OVER`, `AC_SRC_ALPHA`).

### Common controls (`comctl32.dll`)
- `SetWindowSubclass`, `RemoveWindowSubclass`, `DefSubclassProc`, `ImageList_GetIconSize`, `STATUSCLASSNAME` (`SB_SETPARTS`, `SB_GETPARTS`, `SB_SETTEXT`, `SB_GETRECT`, `SB_SIMPLE`, `SB_SETMINHEIGHT`), `PROGRESS_CLASS` (`PBM_SETRANGE`, `PBM_SETPOS`), `TOOLTIPS_CLASS` (`TTM_ADDTOOL`, `TTM_NEWTOOLRECT`, `TTM_UPDATETIPTEXT`), `WC_TREEVIEW` (`TVM_ENSUREVISIBLE`, `TVM_SETEXTENDEDSTYLE`, `TVM_SETITEMHEIGHT`), ReBar (`RB_INSERTBAND`), Toolbar (`TB_BUTTONCOUNT`, `TB_GETBUTTON`, `TB_DELETEBUTTON`).

### Shell, COM, and Search (`shell32.dll`, `ole32.dll`, `oleacc.dll`, `urlmon.dll`, `shlwapi.dll`, `kernel32.dll`, `advapi32.dll`)
- `shell32.dll`: `SHGetKnownFolderPath` (`FOLDERID_StartMenu`, `FOLDERID_CommonStartMenu`, `FOLDERID_Programs`, `FOLDERID_CommonPrograms`, `FOLDERID_Desktop`, `FOLDERID_Documents`, `FOLDERID_ControlPanelFolder`), `SHCreateItemFromParsingName`, `SHGetIDListFromObject`, `SHGetNameFromIDList`, `SHParseDisplayName`, `SHBindToObject`, `SHRestricted`, `ShellExecuteEx`, `DoEnvironmentSubst`, `ILCombine`, `ILClone`, `ILIsEqual`, ordinal 261 `SHGetUserPicturePath`.
- COM Shell interfaces: `IStartMenuPinnedList` (`CLSID_StartMenuPin`), `IAutomaticDestinationList` / `IAutomaticDestinationList10b` (`CLSID_AutomaticDestinationList`), `IDestinationList` (`CLSID_DestinationList`), `IObjectCollection`, `IShellItem` / `IShellItem2`, `IShellLink`, `IPropertyStore`, `IUserTileStore8/81/10` (`CLSID_UserTileStore`), `IShellBrowser`, `IFolderView`, `IPersistFolder2`, `IDeskBand`, `IObjectWithSite`, `IServiceProvider`, `IConditionFactory2`, `ISearchFolderItemFactory`.
- `oleacc.dll`: `IAccessible`, `AccessibleChildren` (used by `ClassicCopy.cpp` and `Accessibility.cpp`).
- `urlmon.dll`: `IInternetSecurityManager::MapUrlToZone`, `IInternetZoneManager::GetZoneAttributes` (used by `ClassicIEBHO.cpp`).
- `shlwapi.dll`: `PathMatchSpec`, `PathFindExtension`, `PathRemoveFileSpec`, `AssocQueryString`, `SHLoadIndirectString`.
- `kernel32.dll` / `advapi32.dll`: `FindNLSStringEx`, `GetDiskFreeSpaceEx`, `OpenProcessToken`, `GetTokenInformation` (`TokenIntegrityLevel`), `OpenSCManager` / `OpenService` / `QueryServiceStatus` (`WSearch`).
