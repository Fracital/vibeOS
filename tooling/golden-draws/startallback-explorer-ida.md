# StartAllBackX64.dll File Explorer Reverse Engineering (IDA Pro)

Binary: `/tmp/startallback-unpacked/StartAllBackX64.dll`
- ImageBase: `0x180000000`, ImageSize: `0x103000`
- SHA-256: `a0efde59f3f6d094e8fcd47662034dfc17149eabc3b680acfc39d2d9efe89e12`
- Segments:
  - `.text`: `0x180001000` - `0x1800a4000` (`0xa3000`, rx)
  - `.idata`: `0x1800a4000` - `0x1800a5850` (`0x1850`, r) and `0x1800cd8f0` - `0x1800cdcc0` (`0x3d0`, rw)
  - `.rdata`: `0x1800a5850` - `0x1800cd000` (`0x277b0`, r)
  - `.data`: `0x1800cd000` - `0x1800cd8f0` (`0x8f0`, rw) and `0x1800cdcc0` - `0x1800d0000` (`0x2340`, rw)
  - `.pdata`: `0x1800d0000` - `0x1800d7000` (`0x7000`, r)
  - `.rsrc`: PE raw `0xd2600`, size `0x29800` (contains `UIFILE_DETAILS` DirectUI XML templates)

## 1. Explorer Frame Styles and Hook Architecture

Registry settings read from `HKCU\Software\StartIsBack`:
- `FrameStyle` (`dword_1800CD050`, read in `sub_180006BE8` at `0x180006be8`, `.text`):
  - `0`: Windows 11 default XAML command bar and tabs.
  - `1`: Windows 10 Ribbon (`CLSID_UIRibbonFramework` `{926749FA-2615-4987-8845-C33E65F2B957}` enabled, XAML command bar blocked).
  - `2`: Windows 7 Command Bar (`CLSID_UIRibbonFramework` blocked with `E_ACCESSDENIED` `0x80070005` in `sub_1800076C8` at `0x1800076c8`, forcing Explorer to instantiate `CCommandModule` / `FolderBand`).
- `NoCommandBar` (`dword_1800CE320`), `NavBarGlass` (`dword_1800CD058`), `ClientAreaOnlyRibbon` (`dword_1800CE324`), `BottomDetails` (`dword_1800CE328`), `RestyleIcons` (`dword_1800CD04C`), `NoXAMLMenus` (`dword_1800CD054`).
- OS build detector `sub_18009A6A8` (`0x18009a6a8`, `.text`): checks `GetProcAddress(GetModuleHandleW(L"user32.dll"), "SetAdditionalForegroundBoostProcesses") != nullptr` (true on Windows 11 22H2 build 22621+).

IAT hook installation in `sub_180008DF0` (`0x180008df0`, `.text`):
- `user32.dll!RegisterClassW` -> `sub_1800086A4` (`0x1800086a4`): intercepts `ShellTabWindowClass` (`sub_1800089B0` -> `sub_180008748`) and `CabinetWClass` (`sub_180008DD4` -> `sub_1800089CC`).
- `shcore.dll!#188` (`SHCreateWorkerWindowW`) -> `sub_1800073A4` (`0x1800073a4`).
- `dwmapi.dll!DwmExtendFrameIntoClientArea` (in both target module and `uxtheme.dll`) -> `sub_180007688` (`0x180007688`).
- `API-MS-WIN-CORE-COM-L1-1-0.DLL!CoCreateInstance` -> `sub_1800076C8` (`0x1800076c8`).

### HTHEME High-Bit Tagging (`sub_18000C174`, `0x18000c174`, `.text`)

`sub_18000F620` (`OpenThemeData` hook) and `sub_180010FBC` (`OpenThemeDataForDpi` hook) tag returned `HTHEME` handles in upper bits:
- `0x100000000`: Dark mode active (`UxTheme_132() != 0` and either `hwnd == nullptr` or window prop `0xA91E` / `AllowDarkModeForWindow` is set).
- `0x200000000`: Restyled Explorer/CFD/ItemsView/ComboBox theme.
- `0x400000000`: Non-ScrollBar window class.
- `0x800000000`: `Desktop` sub-app theme (`prop 0xA911 == L"Desktop"`).
- `0x1000000000`: Composited breadcrumb/toolbar (`BBComposited`, `InactiveBBComposited`, `MaxBBComposited`, `MaxInactiveBBComposited`).

Theme DPI helper `sub_18009A7B4` (`0x18009a7b4`, `.text`):
```c
int GetThemeDpi(HTHEME hTheme, int iPartId, int iPropId) {
  int metric = 0, raw = 0;
  GetThemeMetric(hTheme, nullptr, iPartId, 0, iPropId, &metric);
  GetThemeInt(hTheme, iPartId, 0, iPropId, &raw);
  return MulDiv(metric, 96, raw); // effective DPI (96, 120, 144, 192, ...)
}
```

## 2. Titlebar, Caption Visibility (`WTNCA_*`), and `DwmExtendFrameIntoClientArea`

### `sub_180006DD4` (`0x180006dd4`, `.text`) - Glass Frame Extension and Caption Attributes
```c
HRESULT UpdateNavBarGlassFrame(HWND hwnd) {
  MARGINS m = { 0, 0, 0, 0 };
  m.cyTopHeight = sub_180006D90(hwnd); // bottom of NavBar WorkerW mapped to GA_ROOT
  if (sub_180006D44(hwnd))             // parent window text == L"FloatingWindow"
    m.cyTopHeight = 0;
  HWND root = GetAncestor(hwnd, GA_ROOT /*2*/);
  HRESULT hr = DwmExtendFrameIntoClientArea(root, &m);
  if (dword_1800CE324 == 0) {          // ClientAreaOnlyRibbon == 0
    HANDLE prop = GetPropW(root, (LPCWSTR)0xA91C);
    WTA_OPTIONS opt;
    opt.dwMask  = 3; // WTNCA_NODRAWCAPTION (0x1) | WTNCA_NODRAWICON (0x2)
    opt.dwFlags = (prop == nullptr) ? 3 : 0;
    return SetWindowThemeAttribute(root, WTA_NONCLIENT, &opt, sizeof(opt));
  }
  return hr;
}
```
Behavior across styles:
- **Win 7 (`FrameStyle == 2`, `NavBarGlass == 1`)** and **Win 10 Ribbon (`FrameStyle == 1`, `NavBarGlass == 1`, `ClientAreaOnlyRibbon == 0`)**:
  - `m.cyTopHeight` is computed by `sub_180006D90` (`0x180006d90`): `GetWindowRect(navbarWorkerW)` mapped via `MapWindowPoints(nullptr, root, &rc, 2)`, returning `rc.bottom`.
  - `DwmExtendFrameIntoClientArea(root, &m)` extends Mica/Aero glass down to the bottom of the navigation bar.
  - `SetWindowThemeAttribute(root, WTA_NONCLIENT, { dwFlags: 3, dwMask: 3 }, 8)` sets `WTNCA_NODRAWCAPTION | WTNCA_NODRAWICON` when `prop 0xA91C` is absent, hiding the standard titlebar icon and title text so the extended frame holds only the navbar or ribbon QAT.
  - When `prop 0xA91C` is present (set by `GlassControls` at `0x180020a74` or tabbed host), `dwFlags = 0` restores caption text and icon.
- **Win 10 Client-Area-Only Ribbon (`ClientAreaOnlyRibbon == 1`)**:
  - Skips `SetWindowThemeAttribute` in `sub_180006DD4`.
  - In `sub_18003C1B4` (`0x18003c1b4`, `IUIFramework::Initialize` vtable slot 3 hook), queries `unk_1800B3490` and calls vtable `+24` to restrict the Ribbon to the client area below the native titlebar.
- **Win 11 (`FrameStyle == 0`)**:
  - Leaves `TITLE_BAR_SCAFFOLDING_WINDOW_CLASS` and `DesktopWindowContentBridge` untouched; `sub_1800089CC` (`WM_NCCALCSIZE`) passes directly to original `CabinetWClass` WndProc.

### `sub_1800073A4` (`0x1800073a4`, `.text`) - Mica / Caption Color on `SHCreateWorkerWindowW`
When `dwStyle == 0x46000000` (`WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS`) and `dwExStyle == 0x10000` (`WS_EX_CONTROLPARENT`):
- Sets `SetPropW(parent, L"NavBarGlass", (HANDLE)1)`.
- If `FindWindowExW(parent, nullptr, L"TITLE_BAR_SCAFFOLDING_WINDOW_CLASS", nullptr) == nullptr`:
  - Win 11 22H2+ (`sub_18009A6A8() != 0`): `DwmSetWindowAttribute(parent, DWMWA_SYSTEMBACKDROP_TYPE /*38*/, &val /*2 = DWMSBT_MAINWINDOW*/, 4)`.
  - Win 11 21H2 (`sub_18009A6A8() == 0`): `DwmSetWindowAttribute(parent, DWMWA_MICA_EFFECT /*1029*/, &val /*1*/, 4)`.
  - Always calls `DwmSetWindowAttribute(parent, DWMWA_CAPTION_COLOR /*35*/, &val /*-2 = DWMWA_COLOR_NONE*/, 4)`.
- Subclasses the NavBar `WorkerW` with `sub_180006F14` (`0x180006f14`).

### `sub_180007688` (`0x180007688`, `.text`) - DWM Margin Guard
Blocks Explorer or UxTheme from clobbering the extended frame margin once `NavBarGlass` is active:
```c
if (GetPropW(hWnd, L"NavBarGlass") != nullptr) return S_OK;
return DwmExtendFrameIntoClientArea(hWnd, pMarInset);
```

### `sub_1800089CC` (`0x1800089cc`, `.text`) - `CabinetWClass` WndProc Hook
- `WM_CREATE (0x01)` / `WM_SETTINGCHANGE (0x1A)` (`ImmersiveColorSet`): sets class background brush (`GCLP_HBRBACKGROUND = -10`) to `CreateSolidBrush(0x191919)` in dark mode (`UxTheme_132() != 0`), or `GetSysColorBrush(COLOR_BTNFACE /*15*/)` in light mode.
- `WM_NCCALCSIZE (0x83)`: if not tabbed (no `prop 0xA91C`, no `Windows.UI.Composition.DesktopWindowContentBridge`, no `Microsoft.UI.Content.DesktopChildSiteBridge`), calls `DefWindowProcW`, then if `!IsZoomed(hWnd)` and `NavBarGlass` is set and `ClientAreaOnlyRibbon == 0`, shrinks top non-client inset by 4px (`rgrc[0].top -= 4`).
- `WM_SETTEXT (0x0C)`: when `FrameStyle != 0` on 22H2+, loads `explorerframe.dll` string `0x8920` and truncates `" - File Explorer"` (or localized separator `" - "`, `" : "`) from the window title.

### `sub_180006F14` (`0x180006f14`, `.text`) - NavBar `WorkerW` Subclass
- `WM_WINDOWPOSCHANGED (0x47)` / `WM_TIMER (0x113, id=31337)` / `WM_THEMECHANGED (0x31A)`: re-runs `sub_180006DD4` when NavBar bottom changes, caching last `cyTopHeight` in window prop `L"blacked"`.
- `WM_PARENTNOTIFY (0x210, WM_CREATE)`: subclasses child `ReBarWindow32` with `sub_180006E74` (`0x180006e74`), which strips the `L"DarkMode"` 8-char prefix on `RB_SETWINDOWTHEME` (`0x200B` = `8203`) so the ReBar draws transparently on glass.
- `WM_ERASEBKGND (0x14)`:
  - Computes 1px DPI-scaled bottom separator: `sepH = MulDiv(1, GetDpiForWindow(hWnd), 96)`.
  - Background fill over `[0, height - sepH)`:
    - If `TITLE_BAR_SCAFFOLDING_WINDOW_CLASS` exists (Win 11 tabbed frame): dark `0x753D3D3D` (`rgba(61,61,61,0.46)`), light `0xB3FFFFFF` (`rgba(255,255,255,0.70)`).
    - Otherwise (classic glass frame): `0x00000000` (transparent so DWM Mica/Aero glass shows through).
  - Bottom 1px divider over `[height - sepH, height)`: `0x30808080` (`rgba(128,128,128,0.188)`).

## 3. Command Bar (`FolderBand`), Travel Band, Address Bar, Search Box, and Ribbon SVGs

### Win 7 Command Bar (`CommandModule` / `FolderBand`)
- **`sub_18003882C`** (`0x18003882c`, `.text`, called from `sub_180010C44` at `0x180010c44`):
  - **Part 3 (Button), Part 4 (SplitButton), Part 5 (SplitButtonDropdown)**:
    - Part 4 expands `rc.right += 2`; Part 5 expands `rc.left -= 2` (2px overlap at the split seam).
    - State 1 (Normal) and State 6 (Disabled) draw no background.
    - States 4 and 5 delegate to `ItemsView` part 3 (`state - 3`) in `sub_18000C9A8` (`0x18000c9a8`):
      - `ItemsView` part 3 state 1: dark `0xFF626262` (`-10329502`), light `0x660087FF` (`1711312127`), accent-tinted via `sub_180038CB0`, 1px border, radius `MulDiv(2, dpi, 96)`.
      - `ItemsView` part 3 state 2: dark `0x61616161` (`1633771873`), light `0x240087FF` (`604015871`), radius `MulDiv(2, dpi, 96)`.
    - States 2 (Hot) and 3 (Pressed -> mapped to state 6 HotSelected) delegate to `Explorer::TreeView` part 1 (`sub_18000C9A8`) so Command Bar buttons share the rounded selection pill.
  - **Part 6 (Overflow Chevron), Part 7 (Split Dropdown Arrow), Part 8 (Task/Help Chevron)**:
    - `sub_180038A6C` (`0x180038a6c`, `GetThemePartSize` hook): for `TS_TRUE` and parts 6..8, returns square `cx = cy = MulDiv(14, dpi, 96)` (`14x14` at 96 DPI).
    - All three shift `rc.top += 1` and draw via `sub_18009C078` (`Segoe Fluent Icons`, `sub_18009BF08`):
      - Part 6: glyph `110`, font height `MulDiv(rc.width, 9, 14)`, color light `0x5C391F`, dark `0xFFFFFF`.
      - Part 7: `OffsetRect(&rc, -3, 0)`, glyph `12`, font height `MulDiv(rc.width, 14, 14)`, color light `0x5C391F`, dark `0xFFFFFF`.
      - Part 8: queries `CommandModule` part 9 text color (`sub_1800109A8`, `0x1800109a8`), glyph `110`, font height `MulDiv(rc.width, 9, 14)`.
- **Text colors (`sub_1800109A8`, `0x1800109a8`)**:
  - `CommandModule` part 4, `TMT_TEXTCOLOR (3803)` in dark mode: `#FFFFFF`.
  - `CommandModule` part 9 (task button text): accent color via `UxTheme_121` (`sub_18009BB64`, index 2/3 dark, 4/5 light) or fallback `#F89000` / `#FFC0CC` (COLORREF `16290048` / `16761420`).
- **Control Panel Command Bar (`sub_180010FBC`, `0x180010fbc`)**: remaps `CPLCommandModule::CommandModule` to `CommandModule`.

### Back/Forward Travel Band and Breadcrumb Toolbar
- **Travel Band (`Navigation` class, parts 1..3 = Back, Forward, Dropdown)** in `sub_18003B198` (`0x18003b198`, `.text`):
  - Iterates `iPartId` 1..3 and all DPI bitmap props (`iPropId` 3, 4, ...) calling `sub_180038CE8` (`0x180038ce8`), which backs up the original 32-bpp DIB to `HKCU\Software\StartIsBack\Recolor` and hue-shifts it to the Windows accent color (`sub_18009BB64(4)` -> `sub_18009B448`).
- **Breadcrumb Bar (`BreadcrumbBar` -> `BBComposited::Toolbar`)** in `sub_1800101F8` (`0x1800101f8`) and `sub_18000C9A8` (`0x18000c9a8`):
  - `BreadcrumbBar` draws by opening `BBComposited::Toolbar` (`| 0x1000000000`) and calling `sub_18000C9A8` part 4.
  - `BBComposited::Toolbar` (`Toolbar` with `0x1000000000` flag):
    - Top inset: `rc.top += dpi / 96` (1px at 96 DPI).
    - Corner radius: `MulDiv(4, dpi, 96)` (4px at 96 DPI).
    - Corner bitmask: part 3 (split left) = `5` (left corners only), part 4 (split dropdown right) = `10` (right corners only), others = `15` (all 4 corners).
    - Colors (passed through BGRA-swap `sub_18009BB3C` and optional HSL accent tint `sub_18009B664` inside `sub_180038CB0` at `0x180038cb0`):
      - Hot (states 2, 8): dark ARGB `0x55225A62` (pre-swap `0x55625A22`), light ARGB `0x19FF8700` -> swapped `0x190087FF` (Windows blue at 10% alpha).
      - Pressed/Checked (states 3, 5, 6): dark ARGB `0x80225A62` (pre-swap `0x80625A22`), light ARGB `0x320087FF` (20% alpha).
    - Draws filled rounded rect (`sub_18009CF54`) + 1px DPI-scaled border (`sub_18009CB90`).
    - Part 4 also blits the DPI-selected 8-frame vertical chevron sprite (`GetThemeBitmap` prop 3..9 via `xmmword_1800C12B0` thresholds) centered with `GdiAlphaBlend`.
  - Address bar dropdown `ComboBox` part 6 in `sub_18000C9A8` (offset 1134) delegates background to `BBComposited::Toolbar` part 1 and draws `Segoe Fluent Icons` glyph `114` at `MulDiv(12, dpi, 96)` (`#FFFFFF` dark, `#6A6A6A` light, `#CCCCCC` disabled).

### Translucent Address Bar and Search Box (`sub_1800101F8`, `0x1800101f8`, `.text`)
Both `AddressBand` and `SearchBox` draw an identical translucent rounded container:
- Inset: `InflateRect(&rc, -1, -1)`.
- Corner radius: `8` (`sub_18009CF54` / `sub_18009CB90`, all 4 corners `15`).
- Border stroke width: `GetThemeDpi(hTheme, iPartId, 2401) / 96` (1px at 96 DPI).
- Fill and border ARGB by state (`iStateId`):
  - **Normal (state 1)**:
    - Light fill: `0xB0FFFFFF` (white, 69% alpha); border: `0x23000000` (`rgba(0,0,0,0.137)`).
    - Dark fill: `0xB0191919` (`#191919`, 69% alpha); border: `0xFF535353` (`-11316397`).
  - **Hot (state 2)**:
    - Light fill: `0xE0FFFFFF` (white, 88% alpha); border: `0x23000000`.
    - Dark fill: `0xE0191919` (`#191919`, 88% alpha); border: `0xFF535353`.
  - **Focused (state 4)**:
    - Light fill: `0xFFFFFFFF` (opaque white); border: `0xFFBBBBBB` (`-4473925`).
    - Dark fill: `0xFF191919` (opaque `#191919`); border: `0xFF777777` (`-8947849`).
- **Search Box Magnifying Glass (`sub_180010C44`, `0x180010c44`)**:
  - `SearchBox` part 3: icon size `min(rc.height, MulDiv(dpi, 16, 96))` (capped at 16px at 96 DPI).
  - Draws `Segoe Fluent Icons` glyph `26`, color `#FFFFFF` (dark) or `#6A6A6A` (`6974058`, light).
- **Search Box Edit and Clear Button (`sub_18003C6E0`, `sub_18003C920`, `sub_18003CE5C`, `sub_18003CF94`)**:
  - Applies theme `L"SearchBoxEditComposited"` to the child `Edit` control.
  - Vertically centers the `Edit` using `GetTextExtentPointW("0")` inside `GetThemeBackgroundContentRect(part=1)`, reserving a square right-side slot (`height x height`) for the search/clear icon (`sub_18003CE5C` checks `WM_GETTEXTLENGTH` to switch between part 3 search icon and part 2 clear button).
  - In dark mode (`WM_CTLCOLOREDIT = 0x133`), sets text color `#FFFFFF` and returns `NULL_BRUSH` (`GetStockObject(5)`).

### Ribbon SVG Icons (`Ribbon/theme-{light,dark}/*.svg`)
- Unpacked assets: 22 SVGs in `Ribbon/theme-light/` and 20 SVGs in `Ribbon/theme-dark/`, all `viewBox="0 0 16 16"`.
- **Theme selection (`sub_1800A0FE8`, `0x1800a0fe8`, `.text`)**:
  - Uses `theme-dark` when `UxTheme_132() != 0 && UxTheme_139() != 0`, else `theme-light`.
  - Resolves icon name directly, then falls back through a 25-entry alias table (e.g. `windows.delete` -> `windows.ribbondelete`, `windows.newfolder` -> `newfolder`, `Windows.RecycleBin.properties` -> `windows.properties`, `Windows.LibraryShowInNavPane` -> `windows.showhiddenfiles`), then an 8-entry `Segoe Fluent Icons` glyph fallback (`windows.edit`, `windows.email`, `windows.print`, `windows.fax`, `Windows.MultiVerb.opennewprocess`, `Windows.SearchMru`, `Windows.SearchSave`, `windows.runasuser`, `Windows.HistoryVaultRestore`).
  - If requested `size != svgSize`, centers the rasterized bitmap in a `size x size` 32-bpp DIB at `((size - svgSize) / 2, (size - svgSize) / 2)`.
  - If `a4 != 0` (accent recolor enabled), tints with `UxTheme_121(dark ? 3 : 5)` via `sub_18009B448`.
- **Disk Atlas Cache (`sub_1800A07F8` at `0x1800a07f8`, `sub_1800A0A38` at `0x1800a0a38`, `sub_1800A0AA4` at `0x1800a0aa4`, `sub_1800A0E20` at `0x1800a0e20`)**:
  - Scans `<dll_dir>\Ribbon\<theme>\*.svg` first, then Windows SystemApps (`Client.CBS`, `Client.Core`, `Client.FileExp`) `FileExplorerExtensions\Assets\images\contrast-standard\<theme>\*.svg`.
  - Packs all rasterized `size x size` 32-bpp BGRA icons into a memory-mapped cache file `ribbon-<theme>-<size>` (2-byte count, `count * 128`-byte UTF-16LE name table, `count * 4 * size * size` pixel data). Icons `>= 255px` bypass the atlas (`sub_1800A0C5C` at `0x1800a0c5c`).
- **Ribbon COM Hooks (`sub_18003C4A8` at `0x18003c4a8`, `sub_18003BF5C` at `0x18003bf5c`, `sub_18003C310` at `0x18003c310`)**:
  - Patches `IUIFramework` vtable slots 3 and 11, `IUIApplication` vtable slot 4 (`OnCreateUICommand`), and `explorerframe.dll`'s `Shell_GetCachedImageIndexW` / `SHDefExtractIconW` (mapping resource IDs `-62998`..-`63011` to `windows.iconsize.{details,tile,list,extralarge,large,medium,smallicon,content}`).

## 4. Explorer Navigation Pane (Sidebar / `SysTreeView32` / `Explorer::TreeView`)

- **Background and Text Color (`sub_18000F620`, `0x18000f620`, `.text`)**:
  - Detects `SysTreeView32` (`word_1800CE9A0`), applies sub-app theme `L"Explorer"`, installs subclass `sub_18000EFF4` (`0x18000eff4`), and sends:
    - `TVM_SETTEXTCOLOR (0x111E)`: `#FFFFFF` in dark mode, `CLR_DEFAULT` (`0xFFFFFFFF`) in light mode.
    - `TVM_SETBKCOLOR (0x111D)`: `#191919` in dark mode, `CLR_DEFAULT` (`0xFFFFFFFF`) in light mode.
- **Border / Divider (`sub_18000C9A8` part 0 and `sub_18000EFF4` `WM_NCPAINT = 0x85` / `WM_NCCALCSIZE = 0x83`)**:
  - `TreeView` part 0 draws a rounded border with radius `MulDiv(2, dpi, 96)`, color dark `#9B9B9B` (`0xFF9B9B9B`, `-6579301`), light `#D2D2D2` (`0xFFD2D2D2`, `-2960686`).
  - `sub_18000EFF4` (`WM_NCCALCSIZE`) scales `WS_BORDER` (`0x800000`) by `1 - dpi/96` and `WS_EX_CLIENTEDGE` (`0x200`) by `2 - 2*(dpi/96)` so the pane divider remains crisp `1px * scale`.
- **Selection Pill (`sub_18000C9A8`, `0x18000c9a8`, `TreeView` part 1 = `TVP_TREEITEM`)**:
  - DPI read via `sub_18009A7B4(hTheme, iPartId=2, iPropId=2419)`.
  - Pill corner radius: `MulDiv(2, dpi, 96)` (2px at 96 DPI), all 4 corners (`15`).
  - State fills (pre-`sub_180038CB0` BGRA-swap + optional accent hue-shift):
    - `TREIS_HOT (2)`: dark `0x55625A22` (`rgba(34,90,98,0.33)` -> accent-tinted), light `0x190087FF` (`rgba(0,135,255,0.10)`).
    - `TREIS_SELECTED (3)`: dark `0x80625A22` (50% alpha), light `0x32008AFF` (20% alpha).
    - `TREIS_SELECTEDNOTFOCUS (5)`: dark `0x19FFFFFF` (10% white), light `0x0E000000` (5.5% black).
    - `TREIS_HOTSELECTED (6)`: dark `0x80888888` (50% alpha), light `0x32008AFF` (20% alpha), PLUS a 1px DPI-scaled (`dpi / 96`) rounded outline in the same color via `sub_18009CB90`.
- **Bitmap Recoloring (`sub_18003B198`, `0x18003b198`)**:
  - Recolors `Explorer::TreeView` part 1 states 2..6 (`iPropId = 2`) with system accent color.

## 5. Details Pane and Status Bar

### Bottom Details Pane (`UIFILE_DETAILS` PE Resources + `sub_180007EC0`)
- `sub_180007EC0` (`0x180007ec0`, `.text`) hooks `FindResourceW`: when `lpType == L"UIFILE"` and `BottomDetails != 0` (`dword_1800CE328`), redirects lookup to `StartAllBackX64.dll`'s `UIFILE_DETAILS` resource (`ID` 3 = generic, 4 = music, 5 = photo, etc.).
- Exact DirectUI layout from `UIFILE_DETAILS/3/1033` (raw offset `0xd7140`, 1893 bytes):
  ```xml
  <Element resid="FolderLayout" layout="shellborderlayout()" sheet="genericlayoutstyle">
    <StatusBarModule ModuleID="StatusBarModule" layoutpos="bottom" layout="filllayout()"/>
    <TemplateBackground id="atom(PreviewContainer)" height="53rp" layoutpos="bottom" layout="filllayout()">
      <TemplateBackground id="atom(PreviewShineLayer)"/>
      <PreviewBackground id="atom(BackgroundClear)" background="ARGB(0, 0, 0, 0)" layout="borderlayout()">
        <PreviewThumbnail ModuleID="PreviewThumbnailModule" MaxThumbSize="256" layoutpos="Left"/>
        <Element layoutpos="Client" layout="filllayout()">
          <PreviewMetadata ModuleID="PreviewMetadataModule" layoutpos="Client"/>
        </Element>
      </PreviewBackground>
      <Sizer id="atom(PreviewPaneSizer)" sizingtarget="atom(PreviewContainer)"
             FramePersistType="2" SlidesUpAndDown="true" layoutpos="top" DownOrRightGrowsTarget="false"/>
    </TemplateBackground>
    ...
    <ProperTreeModule id="atom(ProperTree)" ModuleID="ProperTreeModule" layoutpos="Left"/>
  </Element>
  ```
- Key metrics:
  - Bottom Details Pane default height: `53rp` (53px at 96 DPI), resizable via top `PreviewPaneSizer`, stacked directly above `StatusBarModule`.
  - Thumbnail slot: left-aligned, `MaxThumbSize="256"`, metadata fields fill remaining `Client` width.
  - Dark-mode `DarkMode::PreviewPane` part 1 state 1 bitmap patched in `sub_18003B198` (`0x18003b198`) to `#202020` / `#2B2B2B` (`0xFF202020FF2B2B2B`).

### Status Bar (`Status` Theme Class)
- **Background (`sub_18000C9A8`, `0x18000c9a8`, `.text`)**:
  - In dark mode (`hTheme & 0x100000000`), for `iPartId != 3` (excluding resize gripper):
    - `iPartId == 0` (bar border/frame): `FillRect` with `sub_18000BEDC()` (`#383838`).
    - `iPartId != 0` (pane background): `FillRect` with `sub_18000BEA4()` (`#202020`).
- **Text Rendering (`sub_18000FB8C`, `0x18000fb8c`, `.text`, `DrawThemeText` hook)**:
  - For `Status` (and `Tab`) in dark mode: forces `DTTOPTS.dwFlags = DTT_TEXTCOLOR (0x1)`, `crText = 0xFFFFFF`.
  - If `DarkMagicX64.dll!IsCompositedTheme(hTheme)` returns non-zero: adds `DTT_COMPOSITED (0x2000)` and renders through `BeginBufferedPaint(BPBF_TOPDOWNDIB, BPPF_ERASE | BPPF_NOCLIP /*0x8001*/, AC_SRC_ALPHA)` + `DrawThemeTextEx` preserving `dwTextFlags` alignment (`DT_VCENTER | DT_SINGLELINE | DT_LEFT`).

## 6. Concrete Port Checklist for `vibe-box` and `vibe-wasm`

1. **Titlebar & Frame Mode Dispatch (`vibe-box` / `vibe-wasm` Explorer shell)**:
   - Implement the 3 `FrameStyle` modes: `0` (Win 11 tabbed titlebar), `1` (Win 10 Ribbon + optional `ClientAreaOnlyRibbon`), `2` (Win 7 Command Bar + `NavBarGlass`).
   - Support `WTNCA_NODRAWCAPTION | WTNCA_NODRAWICON` (`mask=3, flags=3`) when `NavBarGlass` extends into the top bar without tabs, and subtract 4px from non-maximized top frame inset (`rgrc[0].top -= 4`).
   - Draw the 1px DPI-scaled bottom navbar divider in `rgba(128, 128, 128, 0.188)` (`0x30808080`).
2. **Translucent Address Bar & Search Box**:
   - Inset 1px, corner radius `8px`, 1px DPI-scaled border.
   - Use exact alpha ramp: Normal `0xB0` (69%), Hot `0xE0` (88%), Focused `0xFF` (100%) on `#FFFFFF` (light) or `#191919` (dark); borders `0x23000000` / `#BBBBBB` (light) and `#535353` / `#777777` (dark).
   - Vertically center search edit text via font metrics and reserve a right-aligned `height x height` square for the magnifying glass / clear button (16px capped at 96 DPI).
3. **Win 7 Command Bar (`FolderBand`) & Breadcrumb Bar**:
   - Breadcrumb segments: `4px` DPI-scaled radius, 1px top inset, corner bitmask `5` (left split) / `10` (right dropdown) / `15` (full), accent-tinted hover (`0x19` light / `0x55` dark) and pressed (`0x32` light / `0x80` dark).
   - Command Bar split buttons: 2px seam overlap (`right += 2` on part 4, `left -= 2` on part 5), `14x14` DPI-scaled chevron hitboxes, pill rendering shared with `Explorer::TreeView` part 1.
4. **Ribbon Icon Atlas**:
   - Support `theme-light` and `theme-dark` 16x16 SVG icon sets with alias resolution and optional accent recoloring; cache rasterized sizes in a flat atlas.
5. **Navigation Pane (`TreeView`)**:
   - Dark background `#191919`, white text `#FFFFFF`, divider `#9B9B9B` (dark) / `#D2D2D2` (light).
   - Selection pill: `2px` DPI-scaled radius; Hot (`0x19` light / `0x55` dark), Selected (`0x32` light / `0x80` dark), Unfocused Selected (`0x0E000000` light / `0x19FFFFFF` dark), HotSelected adds 1px DPI-scaled border.
6. **Details Pane & Status Bar**:
   - Stack `PreviewContainer` (`53px` default height at 96 DPI, top resizer, left thumbnail up to 256px, client metadata) directly above `StatusBarModule`.
   - Dark-mode Status Bar: `#202020` pane fill, `#383838` border, `#FFFFFF` composited text; Preview/Details pane `#202020` / `#2B2B2B`.
