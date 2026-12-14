# StartAllBack `DarkMagicX64.dll` IDA Pro Reverse Engineering Notes

Binary: `/tmp/startallback-unpacked/DarkMagicX64.dll` (StartAllBack 3.9.29, x86-64, image base `0x180000000`, size `0x30000`, SHA-256 `2cfb7f55bd0aec39cafba81b4515a3231323e9e9c3bcb03376cad04f818c8afd`, PDB `C:\StartAllBack\StartIsBack11\Release\DarkMagicX64.pdb`).

Segments:

| Segment | Start VA | End VA | Size | Permissions |
|---|---|---|---|---|
| `HEADER` | `0x180000000` | `0x180001000` | `0x1000` | `---` |
| `.text` | `0x180001000` | `0x18001b000` | `0x1a000` | `rx` |
| `.idata` | `0x18001b000` | `0x18001baf8` | `0xaf8` | `r` |
| `.rdata` | `0x18001baf8` | `0x180027000` | `0xb508` | `r` |
| `.data` | `0x180027000` | `0x180028000` | `0x1000` | `rw` |
| `.pdata` | `0x180028000` | `0x18002a000` | `0x2000` | `r` |
| `.idata` | `0x18002a000` | `0x18002a2d0` | `0x2d0` | `rw` |
| `.didat` | `0x18002a2d0` | `0x18002b000` | `0xd30` | `rw` |

## Color Format and Core Drawing Primitives

All 32-bit colors passed to `DarkMagicX64.dll` helpers use Win32 `0xAABBGGRR` (`COLORREF` in the low 24 bits, alpha in bits 24-31). Verified in `sub_180013340` (`.text`, `0x180013340`):

```c
// Premultiplied BGRA DIB pixel layout in sub_180013340 (0x180013397..0x1800133cd)
Bits[3] = HIBYTE(color);                         // A
Bits[0] = HIBYTE(color) * BYTE2(color) / 0xFFu;  // B
Bits[1] = HIBYTE(color) * BYTE1(color) / 0xFFu;  // G
Bits[2] = HIBYTE(color) * (uint8_t)color / 0xFFu;// R
```

Key shared primitives (all in `.text`):

- `sub_180013580` (`0x180013580`): Alpha-aware solid rect fill. Calls `sub_180013340` (`0x180013340`) when `color != 0 || alphaMode != 0xFF`, or `sub_18001351C` (`0x18001351C`) to clear to zero-alpha.
- `sub_180014740` (`0x180014740`): Anti-aliased filled rounded rectangle via AGG scanline rasterizer (`sub_180013C78` -> `sub_1800147B8` -> `sub_180014AB4`). Parameters: `(hdc, &rect, color_AABBGGRR, diameter_px, corner_mask_0xF)`. Note: `sub_180013C78` (`0x180013ce8`) computes `9-slice margin = stroke + diameter / 2` and tile size `diameter + 2 * stroke + 1`.
- `sub_180014378` (`0x180014378`): Anti-aliased stroked rounded rectangle (`(hdc, &rect, color_AABBGGRR, diameter_px, stroke_px)`). Used for popup menu borders and `KB_FOCUS_MENU` keyboard focus rings.
- `sub_180013760` (`0x180013760`): Alpha-safe text drawing wrapper calling `UxTheme_126` (`DrawTextWithGlow` / internal UxTheme text renderer) and preserving `RECT` when `(dtFlags & DT_CALCRECT) == 0`.
- `sub_180008584` (`0x180008584`) / `sub_180008C20` (`0x180008C20`) / `sub_18000899C` (`0x18000899C`): Maps shared config `SIBSharedSettings3.9.29` (size `0x38`):
  - `+0x04`: `DarkMagic`
  - `+0x08`: `RestyleControls` (gates accent-tinted menu highlights via `sub_180008924` at `0x180008924`)
  - `+0x0C`: `ImmersiveMenus`
  - `+0x14`: `NoDarkTooltips`
  - `+0x18`: `Unround` (exported via `UnroundPtr` at `0x1800090C0`)
  - `+0x1C`: `NavBarGlass`
  - `+0x20`: `RestyleIcons`
  - `+0x28`: `DynamicScrollbars` (`HKCU\Control Panel\Accessibility\DynamicScrollbars`)
  - `+0x2C`: `DriveGrouping`
  - `+0x30`: `CanDisplayWin8CopyDialog`
  - `+0x34`: `UseCompactMode` (`HKCU\...\Explorer\Advanced\UseCompactMode`)
- `sub_180008924` (`0x180008924`): Returns true when `RestyleControls != 0` and (when `arg0 != 0`) system accent color `sub_1800135CC(5) & 0xFFFFFF != 0xC06700` (default Windows blue `#0067C0`). When `RestyleControls != 0` and accent is default blue, menu highlight falls back to `0x00FF8C00` (`#008CFF`).

---

## 1. Menu Bar, `#32768` Popup Menu, Corner Rounding, and Drop Shadows

### 1.1 `#32768` Popup Menu Subclass and DWM Attributes

| Function | VA | Segment | Role |
|---|---|---|---|
| `sub_180001000` | `0x180001000` | `.text` | Checks if root owner is `Shell_TrayWnd`, `Shell_SecondaryTrayWnd`, `TaskListThumbnailWnd`, or has prop `WM_SYSMENU`. |
| `sub_180001158` | `0x180001158` | `.text` | Builds menu item font from `SystemParametersInfoForDpi(SPI_GETNONCLIENTMETRICS=41, 504, &ncm, dpi)` -> `ncm.lfMenuFont`; sets `lfWeight = 700` (`FW_BOLD`) when `MFS_DEFAULT` (`0x1000`). |
| `sub_1800011F8` | `0x1800011F8` | `.text` | Builds glyph font `CreateFontW(ncm.lfMenuFont.lfHeight, ..., L"Segoe Fluent Icons")`. |
| `sub_1800012B0` | `0x1800012B0` | `.text` | Owner-draw popup menu item (`WM_UAHDRAWMENUITEM`). |
| `sub_180001BF4` | `0x180001BF4` | `.text` | Non-client popup menu border (`WM_UAHNCPAINTMENUPOPUP`). |
| `sub_180001D54` | `0x180001D54` | `.text` | Applies DWM corner rounding, border color, acrylic backdrop, and cloak to `#32768`. |
| `sub_180001E58` | `0x180001E58` | `.text` | Selection fade-out layered window (`Static` / `"Fade"`, `UpdateLayeredWindow` + `dwmapi_138/139/140`). |
| `sub_180002130` | `0x180002130` | `.text` | `#32768` subclass proc (`WM_NCCALCSIZE`, `WM_WINDOWPOSCHANGING/CHANGED`, `WM_UAHDRAWMENU*`, `MN_SELECTITEM`, `MN_BUTTONUP`). |
| `sub_180002598` | `0x180002598` | `.text` | Locates `#32768` HWND matching `HMENU` via `FindWindowExW(..., L"#32768", ...)` + `GetMenuBarInfo(..., OBJID_CLIENT=-4, 0)`. |
| `sub_180002630` | `0x180002630` | `.text` | Handles `WM_UAHINITMENU` (`0x93`) and `WM_UAHMEASUREMENUITEM` (`0x94`). |
| `sub_180002E10` | `0x180002E10` | `.text` | Tracks touch input (`SIBTouchMenu` prop on top-level window) to switch compact vs touch menu padding. |
| `sub_1800030F0` | `0x1800030F0` | `.text` | System menu (`WM_SYSMENU`) prop tagging and recreation guard. |
| `sub_180012054` | `0x180012054` | `.text` | Forces DWM surface commit with 1x1 `PrintWindow(hwnd, dc, PW_RENDERFULLCONTENT=2)`. |
| `sub_1800120C4` | `0x1800120C4` | `.text` | Sets `DwmSetWindowAttribute(hwnd, DWMWA_CLOAK=13, &val, 4)`. |

### 1.2 Popup Menu DWM Corner Rounding, Acrylic Backdrop, and Flush Shadow (`sub_180001D54`, `sub_180001BF4`, `sub_180002130`)

`DarkMagicX64.dll` does NOT subclass or draw a separate `SysShadow` HWND. Instead, it relies on Windows 11 DWM's native flush rounded shadow by combining `DWMWA_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUNDSMALL`, `DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE`, and `ACCENT_ENABLE_ACRYLICBLURBEHIND`, then painting its own 1px rounded border inside `WM_UAHNCPAINTMENUPOPUP`:

1. **DWM Attributes (`sub_180001D54`, `0x180001d54`)**, guarded by window prop `IsZachMenuDWMAttributeSet`:
   - `DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE (0x21), &3 (DWMWCP_ROUNDSMALL), 4)`
   - `DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR (0x22), &-2 (0xFFFFFFFE = DWMWA_COLOR_NONE), 4)`
   - `SetWindowCompositionAttribute(hwnd, WCA_ACCENT_POLICY (19))`:
     - `AccentState = 4` (`ACCENT_ENABLE_ACRYLICBLURBEHIND`)
     - `AccentFlags = 0x12` (`18`)
     - `GradientColor`:
       - Dark: `0x412C2C2C` (`1093413932`) -> `rgba(44, 44, 44, 0.255)`
       - Light: `0x9EF9F9F9` (`-1627784711`) -> `rgba(249, 249, 249, 0.620)`
   - Cloaks window (`DWMWA_CLOAK = 1`) until `WM_WINDOWPOSCHANGED` (`SWP_SHOWWINDOW`, `0x40`), which calls `DwmTransitionOwnedWindow(hwnd, DWMTRANSITION_OWNEDWINDOW_REPOSITION)`, `PrintWindow(..., PW_RENDERFULLCONTENT)`, and uncloaks (`DWMWA_CLOAK = 0`).
2. **Non-Client Sizing (`sub_180002130`, `0x180002384` and `0x1800023b6`)**:
   - Let `inset = MulDiv(dpi, 2, 96)`.
   - `WM_NCCALCSIZE` (`0x83`): `InflateRect(rc, 2 - inset, 2 - inset)` (replaces classic 3px border with DPI-scaled 2px NC margin, plus 1px top/bottom on first/last item).
   - `WM_WINDOWPOSCHANGING` (`0x46`): `cx += 2 * inset - 4`, `cy += 2 * inset - 4`.
3. **Non-Client Border (`sub_180001BF4`, `0x180001bf4`, called on `WM_UAHNCPAINTMENUPOPUP = 0x95`)**:
   - Excludes `rcClient`, clears NC area to alpha 0 (or `0x60606060` dark / `0x20202020` light when `rcClient.left != rcClient.top`).
   - Draws rounded outer border via `sub_180014378`:
     - Diameter: `MulDiv(8, dpi, 96)` (4px corner radius at 96 DPI, matching `DWMWCP_ROUNDSMALL`).
     - Stroke width: `MulDiv(1, dpi, 96)` (1px at 96 DPI).
     - Color: Dark `0x25FFFFFF` (`rgba(255, 255, 255, 0.145)`), Light `0x20000000` (`rgba(0, 0, 0, 0.125)`).

### 1.3 Popup Menu Item Measurement (`sub_180002630`, `0x180002b27..0x180002ce0`)

- **Separator (`MFT_SEPARATOR = 0x800`)**:
  - `height = (dpi / 96) + 2 * ((dpi / 96) + 2)` = `3 * (dpi / 96) + 4` (`7px` at 96 DPI).
- **Normal item**:
  - `width = textExtent.cx + MulDiv(64, dpi, 96)` (at 96 DPI: `+64px`).
  - If `hSubMenu != NULL`: `width += MulDiv(24, dpi, 96)` (`+24px` at 96 DPI).
  - `height = textExtent.cy + MulDiv(padY, dpi, 96)`, where `padY` depends on `CompactMenus` mode (`LOWORD(dwRefData)`):
    - Mode `2` (auto-enabled when `itemCount > 40`, or `> 30` when `SM_CYSCREEN < 800`): `padY = 7`.
    - Mode `1` (desktop default): `padY = 9`.
    - Mode `0` (touch / `SIBTouchMenu` / taskbar / `WM_SYSMENU`): `padY = 13`.
- **First or last item** (`iPosition == 0 || iPosition == count - 1`): `height += 1`.

### 1.4 Popup Menu Item Rendering (`sub_1800012B0`, `0x1800012b0`)

- **First / last item vertical inset**: `if (iPosition == 0) rc.top += 1; if (iPosition == count - 1) rc.bottom -= 1;`
- **Separator (`MFT_SEPARATOR = 0x800`)**:
  - `InflateRect(&rc, -8, -1)` then `InflateRect(&rc, 0, -(dpi / 96 + 1))` (leaves a 1px horizontal line at 96 DPI with 8px left/right inset).
  - Fill color: `0x3C808080` (`1015054464`) -> `rgba(128, 128, 128, 0.235)`.
- **Buffered paint**: `BeginBufferedPaint(hdc, &rc, BPBF_TOPDOWNDIB, {cbSize=24, dwFlags=0x8001 (BPPF_ERASE | BPPF_NOCLIP)})`.
- **Selected / Hover background (`itemState & ODS_SELECTED (0x01)`)**:
  - Inset rect: `InflateRect(&rc, MulDiv(-1, dpi, 96), MulDiv(-1, dpi, 96))`.
  - Corner diameter: `MulDiv(4, dpi, 96)` (2px corner radius at 96 DPI, all 4 corners `0xF`).
  - Colors:
    - When `RestyleControls` accent tint is OFF:
      - Dark: `0x40808080` (`rgba(128, 128, 128, 0.251)`).
      - Light: `0x40C0C0C0` (`rgba(192, 192, 192, 0.251)`).
    - When `RestyleControls` accent tint is ON:
      - RGB = `sub_1800135CC(3) & 0xFFFFFF` (Immersive accent) or `0x00FF8C00` (`#008CFF`).
      - Alpha: Dark `0x99` (60%), Light `0x66` (40%).
  - Keyboard focus (`GetPropW(hwnd, L"KB_FOCUS_MENU") != NULL`):
    - Draws focus ring via `sub_180014378(hdc, &rc, isDark ? 0xFFFFFFFF : 0xFF000000, MulDiv(4, dpi, 96), dpi / 96)`.
- **Gutter, Checkmark, Icon, Text, and Submenu Arrow**:
  - **Left gutter width**: `MulDiv(32, dpi, 96)` (`32px` at 96 DPI).
  - **Right arrow column width**: `MulDiv(24, dpi, 96)` (`24px` at 96 DPI).
  - **Text rect**: `[rc.left + MulDiv(32, dpi, 96), rc.right - MulDiv(24, dpi, 96)]`.
  - **Text color**: Dark `0xFFFFFF`, Light `GetSysColor(COLOR_MENUTEXT = 7)`.
  - **Checkmark (`MFS_CHECKED = 8`)**: Drawn in `[rc.left, rc.left + 32px]` with `Segoe Fluent Icons`, `DT_CENTER | DT_VCENTER | DT_SINGLELINE (0x25)`:
    - Radio (`MFT_RADIOCHECK = 0x200`): `U+E915` (`-5867`).
    - Check: `U+E0E7` (`-7961`).
  - **Submenu chevron (`hSubMenu != NULL`)**: Drawn in `[rc.right - 24px, rc.right]` with `Segoe Fluent Icons`:
    - LTR: `U+E0E3` (`-7965`).
    - RTL (`GetLayout(hdc) != 0`): `U+E0E2` (`-7966`).
  - **Icons**: Centered in `[rc.left, rc.left + 32px]`. `HBITMAP_CALLBACK` draws `HICON` via `DrawIconEx` at `SM_CXSMICON(49) x SM_CYSMICON(50)`; 32-bit DIBs scale via `sub_180016C18` and `GdiAlphaBlend`.
  - **Accelerator text**: Splits on `\b` (`0x08`) or `\t` (`0x09`); draws label left-aligned (`DT_VCENTER | DT_SINGLELINE = 0x24`, plus `DT_HIDEPREFIX = 0x100000` if `(itemState & 0x100) && !SPI_GETKEYBOARDCUES`) and shortcut right-aligned (`|= DT_RIGHT (2)`).
  - **Disabled item (`itemState & ODS_DISABLED (4)`)**: Multiplies/dims alpha over item rect via `sub_180013580(hdc, &rc, 0, 0xA3)`.

### 1.5 Top-Level Menu Bar (`sub_18000AD90`, `0x18000ad90`)

- **`WM_NCHITTEST` (`0x84`)**: When default returns `HTMENU (5)` and Mica menu bar is active (`prop 0xA913 & 1`), hit-tests every menu item via `GetMenuItemRect` + `PtInRect`; empty menu bar space returns `HTCAPTION (2)` for window dragging.
- **`WM_UAHDRAWMENU` (`0x91`)**:
  - Retrieves bar rect via `GetMenuBarInfo(hwnd, OBJID_MENU=-3, 0)`.
  - Calls `sub_18000C554(hwnd)` (enables Mica extension). If Mica active, extends `rcBar.top -= 1`, excludes all item rects, and clears bar background to alpha 0 (`sub_180013580(..., 0, 0xFF)`).
  - If non-Mica dark (`sub_1800123AC(hwnd)`), clears with `sub_18001351C`.
- **`WM_UAHDRAWMENUITEM` (`0x92`)**:
  - `BeginBufferedPaint` with `BPBF_TOPDOWNDIB (2)` if Mica, `BPBF_COMPATIBLEBITMAP (0)` otherwise, `dwFlags = 0x8004` (`BPPF_NOCLIP | BPPF_NONCLIENT`).
  - Text color: Disabled/Inactive (`itemState & 0x84`) -> `GetSysColor(COLOR_GRAYTEXT = 17)`; Dark -> `0xFFFFFF`; Light -> `GetTextColor(hdc)`.
  - Highlight (`ODS_HOTLIGHT (0x40)` or `ODS_SELECTED (0x01)`):
    - Non-accent:
      - Selected: Dark `0x40808080`, Light `0x40C0C0C0`.
      - Hotlight (`0x40`): Dark `0x2C808080` (`rgba(128,128,128,0.173)`), Light `0x2CC0C0C0` (`rgba(192,192,192,0.173)`).
    - Accent ON:
      - Hotlight (`0x40`): Dark alpha `0x66` (40%), Light alpha `0x33` (20%).
      - Selected (`0x01`): Dark alpha `0x99` (60%), Light alpha `0x66` (40%).
    - Corner diameter: `MulDiv(4, dpi, 96)`.
    - Keyboard focus (`KB_FOCUS_MENU`): `sub_180014378` ring (`0xFFFFFFFF` dark / `0xFF000000` light).
  - Text draw: `sub_180013760` (`UxTheme_126`) when Mica active, else `DrawTextW`, with `DT_CENTER | DT_VCENTER | DT_SINGLELINE (0x25)` (+ `DT_HIDEPREFIX` if hidden).
  - MDI child system icon / min / max / close buttons drawn by `sub_18000AAD4` (`0x18000aad4`) with rounded background `0x20777777` (`544700279`) and diameter `MulDiv(4, dpi, 96)`.
- **`WM_SYSCOMMAND` (`0x112`)**: On `SC_KEYMENU (0xF100)` or `SC_MOUSEMENU (0xF090)`, installs `WH_MSGFILTER` hook `sub_18000B5F0` (`0x18000b5f0`) that sets `KB_FOCUS_MENU` on key messages (`0x100..0x109`) and clears it on mouse messages (`0x200..0x20E`).

---

## 2. Tooltip (`tooltips_class32` and `MicrosoftWindowsTooltip`)

| Function | VA | Segment | Role |
|---|---|---|---|
| `sub_180003328` | `0x180003328` | `.text` | Sets `DWMWA_WINDOW_CORNER_PREFERENCE` and `DWMWA_BORDER_COLOR` on `tooltips_class32`. |
| `sub_1800033F8` | `0x1800033F8` | `.text` | Resolves dark mode for a tooltip by checking `GetSysColor(COLOR_INFOTEXT=23) == 0xFFFFFF`, taskbar thread (`UxTheme_138`), `TTM_GETCURRENTTOOLW (0x43B)` owner chain, and `sub_180012270`. |
| `sub_180003530` | `0x180003530` | `.text` | `tooltips_class32` WndProc hook (`WM_PAINT`, `WM_WINDOWPOSCHANGING`, `WM_THEMECHANGED`, `WM_CREATE`, `WM_GETFONT`, `WM_SETTINGCHANGE`). |
| `sub_180003910` | `0x180003910` | `.text` | `SetLayeredWindowAttributes` hook: suppresses `bAlpha == 255` black flash by tagging prop `blacked` and posting `WM_TIMER` (id 5). |
| `sub_1800039A0` | `0x1800039A0` | `.text` | `TOOLTIP` `DrawThemeBackground` hook: applies acrylic backdrop and clears surface alpha. |
| `sub_180003AB0` | `0x180003AB0` | `.text` | `TOOLTIP` `GetThemeMargins` hook: enforces uniform tooltip padding. |
| `sub_180009AD0` | `0x180009AD0` | `.text` | `GetThemeFont` hook for `Tooltip` and `TaskDialogStyle`: scales `ncm.lfStatusFont` / `ncm.lfMessageFont` by `MulDiv(lfHeight, themeHeight, -12)`. |
| `sub_18000DE90` | `0x18000DE90` | `.text` | `NtUserRegisterClassExWOW` hook for `MicrosoftWindowsTooltip`: adds `CS_DROPSHADOW (0x20000)` and subclasses WndProc to `sub_18000DCE0`. |
| `sub_18000DCE0` | `0x18000DCE0` | `.text` | `MicrosoftWindowsTooltip` WndProc (`WM_CREATE`, `WM_PAINT`, `WM_PRINTCLIENT`). |
| `sub_18000DBB4` | `0x18000DBB4` | `.text` | Buffered text paint for `MicrosoftWindowsTooltip`. |

### Exact Tooltip Metrics, Colors, Border, and Shadow

1. **Corner rounding and border (`sub_180003328` and `sub_18000DCE0`)**:
   - Non-balloon (`(GWL_STYLE & TTS_BALLOON (0x40)) == 0`):
     - `DWMWA_WINDOW_CORNER_PREFERENCE (0x21) = 3` (`DWMWCP_ROUNDSMALL`, 4px radius + native DWM flush drop shadow).
     - `DWMWA_BORDER_COLOR (0x22) = 0xFFFFFFFE` (`DWMWA_COLOR_NONE`).
   - Balloon (`TTS_BALLOON` set): `DWMWA_WINDOW_CORNER_PREFERENCE = 0` (`DWMWCP_DEFAULT`).
   - `MicrosoftWindowsTooltip` also forces class style `CS_DROPSHADOW (0x00020000)` at registration (`sub_18000DE90`, `0x18000df71`).
2. **Backdrop acrylic (`sub_1800039A0` and `sub_18000DCE0`)**:
   - `SetWindowCompositionAttribute(hwnd, WCA_ACCENT_POLICY (19))`:
     - `AccentState = 4` (`ACCENT_ENABLE_ACRYLICBLURBEHIND`)
     - `AccentFlags = 2` (`0x02`)
     - `GradientColor`:
       - Dark: `0x802C2C2C` (`-2144588756`) -> `rgba(44, 44, 44, 0.502)`
       - Light: `0x80F9F9F9` (`-2131101191`) -> `rgba(249, 249, 249, 0.502)`
   - Surface background cleared with `sub_180013580(hdc, &rc, 0, 0xFF)` so acrylic shows through.
3. **Padding / Margins**:
   - `tooltips_class32` (`sub_180003AB0`, `0x180003ae2..0x180003b08`):
     - `m = MulDiv(4, dpi, 96) + 1` -> `5px` at 96 DPI on all 4 sides (`left = right = top = bottom = m`).
   - `MicrosoftWindowsTooltip` (`sub_18000DCE0`, `0x18000dd7e..0x18000ddbe`):
     - Expands window rect on `WM_CREATE` by `pad = MulDiv(4, dpi, 96)` (`4px` at 96 DPI) on all 4 sides (`X - pad, Y - pad, cx + 2*pad, cy + 2*pad`).
4. **Text Color**:
   - `tooltips_class32` (`sub_180003530`, `0x1800035f3..0x180003624`): TLS override mode `3` (`flags = 0x03`: override color + alpha-safe text), color = Dark `0xFFFFFF`, Light `0x1A1A1A` (`1710618`).
   - `MicrosoftWindowsTooltip` (`sub_18000DBB4`, `0x18000dc40..0x18000dc9c`): `UxTheme_126` with `DT_CENTER | DT_VCENTER | DT_SINGLELINE (0x25)`, color = Dark `0xFFFFFF`, Light `0x1A1A1A`.

---

## 3. Scrollbar (`uxtheme` `ScrollBar`)

| Function | VA | Segment | Role |
|---|---|---|---|
| `SetCustomScrollbar` | `0x180007DA0` | `.text` | Exported API: packs flags (`0x40000000` enable, `0x20000000` dark, `0x10000000` always-expanded, `0x08000000` skip-NC-adjust), installs `sub_180007C80`, sends `WM_THEMECHANGED (0x31A)`. |
| `sub_180007C80` | `0x180007C80` | `.text` | Scrollbar window subclass: sets TLS+40 `((dpi << 16) | 0x20)` and adjusts `WM_NCCALCSIZE (0x83)` scrollbar edge by `MulDiv(2, dpi, 96)` (`2px` at 96 DPI). |
| `sub_180007E70` | `0x180007E70` | `.text` | `SCROLLBAR` `DrawThemeBackground` hook: renders pill thumb and transparent-track arrows. |
| `sub_18000F424` | `0x18000F424` | `.text` | DirectUI/Explorer custom draw dispatcher; cases `1433`/`1434` (`0x18000fca4..0x18000fd47`) forward to `OpenThemeData(NULL, isDark ? L"Explorer::Scrollbar" : L"Scrollbar")` with `iPartId = 3` (`SBP_THUMBBTNVERT`) or `6` (`SBP_LOWERTRACKVERT`). |

### Exact Scrollbar Colors, Thumb Sizing, and Hover States (`sub_180007E70`)

- **Vertical Thumb (`iPartId == 3`, `SBP_THUMBBTNVERT`)**:
  - Rect right-edge fixup: `rc.right = pRect->right + 1`.
  - Track width: `trackW = rc.right - rc.left`.
  - **Thumb pill width (`thumbW`)**:
    - Idle (`iStateId == 1`, `SCRBS_NORMAL`) AND `DynamicScrollbars != 0` AND `!alwaysExpanded`: `thumbW = trackW / 8` (thin 2px pill on 17px track).
    - Hovered (`iStateId == 2`, `SCRBS_HOT`), Pressed (`iStateId == 3`, `SCRBS_PRESSED`), Disabled (`4`), `DynamicScrollbars == 0`, or `alwaysExpanded`: `thumbW = trackW / 3` (expanded 5-6px pill on 17px track).
  - Horizontal centering: `InflateRect(&rc, -(trackW - thumbW) / 2, 0)`.
  - Capsule geometry: `sub_180014740(hdc, &rc, color, diameter = thumbW, corners = 0xF)` (full pill cap, radius = `thumbW / 2`).
  - **Thumb colors (`0xAABBGGRR`)**:
    - **Normal / Disabled (`iStateId != 2 && iStateId != 3`)**:
      - Dark: `0x86FFFFFF` (`-2046820353`) -> `rgba(255, 255, 255, 0.525)`
      - Light: `0x70000000` (`1879048192`) -> `rgba(0, 0, 0, 0.439)`
    - **Hot / Pressed (`iStateId == 2 || iStateId == 3`)**:
      - Dark: `0xC7FFFFFF` (`-939524097`) -> `rgba(255, 255, 255, 0.780)`
      - Light: `0x85000000` (`-2063597568`) -> `rgba(0, 0, 0, 0.522)`
- **Arrow Buttons (`iPartId == 1`, `SBP_ARROWBTN`)**:
  - When `alwaysExpanded` (`0x10000000`): promotes normal states to hot (`1->2`, `5->6`, `9->10`, `13->14`).
- **Track / Non-Thumb Parts**:
  - Opens `DarkMode_Explorer::ScrollBar` at current DPI when dark.
  - Temporarily zeroes out the theme bitmap bits (`GetThemeBitmap(..., iPropId=2, GBF_DIRECT=1)` -> `GetBitmapBits` -> `SetBitmapBits(zeros)` -> `DrawThemeBackground` -> restore) so the track background renders transparent while preserving arrow glyphs.

---

## 4. Window Chrome, Frame, Caption, Titlebar, and Text Hooks

| Function | VA | Segment | Role |
|---|---|---|---|
| `sub_18000C554` | `0x18000C554` | `.text` | Manages window Mica bitmask prop `0xA913` and calls `DwmSetWindowAttribute` (`DWMWA_SYSTEMBACKDROP_TYPE (38) = 2 (DWMSBT_MAINWINDOW)` on Win11 22H2+ detected via `sub_180012104` checking `user32!SetAdditionalForegroundBoostProcesses`, or `DWMWA_MICA_EFFECT (1029) = 1` on 21H2). |
| `sub_18000C23C` | `0x18000C23C` | `.text` | `DwmExtendFrameIntoClientArea` `MARGINS` hook driven by prop `0xA913` bits (`0x01` menu bar, `0x04` status bar `HIWORD(prop)`, `0x20` caption+ribbon `SM_CXPADDEDBORDER(92) + SM_CYSIZEFRAME(33) + SM_CYCAPTION(4) + MulDiv(24, dpi, 96)` or `50` at 192 DPI, `0x40` `SysTabControl32` dialog surround). |
| `sub_18000C4D0` | `0x18000C4D0` | `.text` | Triggers `DwmExtendFrameIntoClientArea(hwnd, {0,0,0,0})` with re-entrancy bit `0x08` on prop `0xA913`. |
| `sub_180007B00` | `0x180007B00` | `.text` | Explorer `NavBarGlass` installer: hooks `shcore.dll` ordinal `0xBC`, sets Mica attribute + `DWMWA_CAPTION_COLOR (0x23) = DWMWA_COLOR_NONE (-2)` when `TITLE_BAR_SCAFFOLDING_WINDOW_CLASS` is absent. |
| `sub_180007790` | `0x180007790` | `.text` | Extends `cyTopHeight` via `DwmExtendFrameIntoClientArea` and calls `SetWindowThemeAttribute(ancestor, WTA_NONCLIENT, {flags, mask=3}, 8)` (`WTNCA_NODRAWCAPTION | WTNCA_NODRAWICON` when prop `0xA91C` absent). |
| `sub_1800078E0` | `0x1800078E0` | `.text` | `NavBarGlass` `WM_ERASEBKGND` painter: fills glass strip with `0x753D3D3D` (dark, `rgba(61,61,61,0.459)`) or `0xB3FFFFFF` (light, `rgba(255,255,255,0.702)`) when `TITLE_BAR_SCAFFOLDING_WINDOW_CLASS` is present, plus 1px bottom divider `0x30808080` (`rgba(128,128,128,0.188)`). |
| `sub_18000BC50` / `sub_18000BE14` | `0x18000BC50` / `0x18000BE14` | `.text` | Property sheet (`SysTabControl32`) Mica frame: extends Mica behind tab strip, returns `HTCAPTION (2)` on empty tab header area (`TCM_HITTEST = 0x130D < 0`), clears dialog header to alpha 0. |
| `sub_1800114FC` / `sub_180011690` / `sub_180011720` / `sub_180011550` | `0x1800114FC`..`0x180011720` | `.text` | Corner unrounding (`DarkMagicUnround` / `DarkMagicRound` / `Unround` setting) via `SetWindowCompositionAttribute(hwnd, WCA 27, &val, 4)`. For `Auto-Suggest Dropdown`, sets `WCA 27 = 3` and `WS_EX_COMPOSITED (0x02000000)`. |
| `sub_180012448` | `0x180012448` | `.text` | Sets `SetWindowCompositionAttribute(hwnd, WCA 35, &0xFF000000, 4)` on popup flyouts (`ListviewPopup` at `0x1800071ca`, `sub_180011A70` at `0x180011b32`). |
| `sub_18000E920` / `sub_18000EC50` | `0x18000E920` / `0x18000EC50` | `.text` | `CreateWindowExW` / `SetWindowPos` hooks for `Net UI Tool Window` / `Net UI Tool Window Layered`: sets `DWMWA_WINDOW_CORNER_PREFERENCE = 3`, disables border (`0x22 = -2`) when aligned to parent client width, and fades in on show (`sub_18000EA60`). |
| `sub_180004A40` | `0x180004A40` | `.text` | Popup open animation (`"Tempest Double"`): creates a DWM thumbnail layered window (`DWMWCP_ROUNDSMALL`), animates height and alpha from `40..255` using `sqrt(215 * t / duration) * 215 + 40` via `UpdateLayeredWindow`. |
| `sub_180010D10` | `0x180010D10` | `.text` | `DrawTextW` hook: reads TLS+24 override struct `{flags, color, predicate}`. Bit 0 (`1`) overrides `TextColor`; Bit 1 (`2`) forces alpha-safe rendering via `BeginBufferedPaint(BPBF_TOPDOWNDIB, {dwFlags=0x8001, pBlend={AC_SRC_OVER, 0, 255, AC_SRC_ALPHA}})` + `sub_180013760` (`UxTheme_126`); Bit 2 (`4`) draws directly without double-buffering when `GetDCDpiScaleValue <= 1`. Bypasses when `DT_CALCRECT (0x400)` is set. |
| `sub_180010F20` | `0x180010F20` | `.text` | `DrawThemeText` hook: when `sub_180011980() & 0x4000000` (tab/Mica glass context, set by `sub_180011378` when parent has `prop 0xA913 & 0x40`), pushes TLS+24 `{flags = 2, color = -1}` so internal `DrawTextW` inside `DrawThemeText` renders alpha-safe text via `UxTheme_126` instead of clobbering DWM glass alpha to 0. |
| `DrawThemeTextEx` | `0x180011040` | `.text` | Direct import thunk to `UxTheme!DrawThemeTextEx` (referenced in IAT hook tables at `0x180022b30` / `0x180022b80`). Note: `DarkMagicX64.dll` does NOT pass custom `DTTOPTS` (`DTT_*`) flags through `DrawThemeTextEx`; it achieves alpha-safe composited text by routing `DrawTextW` / `DrawThemeText` through `UxTheme_126` (`sub_180013760`) inside `BeginBufferedPaint(BPBF_TOPDOWNDIB)`. |
| `sub_1800110F0` / `sub_1800111C0` / `sub_180011290` | `0x1800110F0`..`0x180011290` | `.text` | Theme class dispatchers for `DrawThemeBackgroundEx`, `DrawThemeBackground`, and `GetThemeMargins` via `off_1800233F8` (`sub_180011058`). |

---

## 5. Concrete Port Checklist for `vibe-box` and `vibe-wasm`

### Popup Menu (`#32768`) and Flush Drop Shadow
- [ ] **Window chrome**: Apply 4px corner radius (`DWMWCP_ROUNDSMALL`), suppress default frame border, and render a flush DWM-style soft drop shadow directly beneath the rounded popup rect (no offset classic `SysShadow` 4px strip).
- [ ] **Backdrop tint**: Dark `rgba(44, 44, 44, 0.255)` over acrylic blur (or opaque fallback `#2C2C2C` when blur is off), Light `rgba(249, 249, 249, 0.620)`.
- [ ] **Outer border**: 1px DPI-scaled rounded stroke (`radius = 4px * scale`), Dark `rgba(255, 255, 255, 0.145)` (`0x25FFFFFF`), Light `rgba(0, 0, 0, 0.125)` (`0x20000000`).
- [ ] **NC / first-last margins**: 2px DPI-scaled outer padding + 1px extra top on item 0 and 1px extra bottom on last item.
- [ ] **Item metrics**:
  - Left gutter = `32px * scale`, right submenu column = `24px * scale`, base extra width = `64px * scale` (`+24px` if submenu).
  - Item vertical padding = `9px * scale` (desktop), `13px * scale` (touch/taskbar), `7px * scale` (>40 items or >30 on <800px height).
  - Separator height = `3 * floor(scale) + 4` (`7px` at 96 DPI), drawn as 1px line inset 8px horizontally in `rgba(128, 128, 128, 0.235)` (`0x3C808080`).
- [ ] **Item hover/selected pill**: Inset 1px on all sides, 2px corner radius (`diameter = 4px * scale`).
  - Neutral: Dark `rgba(128, 128, 128, 0.251)`, Light `rgba(192, 192, 192, 0.251)`.
  - Accent mode: accent RGB (fallback `#008CFF`) at 60% alpha (dark) / 40% alpha (light).
  - Keyboard focus (`KB_FOCUS_MENU`): 1px rounded stroke (`#FFFFFF` dark / `#000000` light) instead of fill.
- [ ] **Glyphs and text**: `Segoe Fluent Icons` (check `U+E0E7`, radio `U+E915`, chevron `U+E0E3` / RTL `U+E0E2`), default item bold (`700`), tab/backspace right-aligned shortcut, disabled alpha dim (`0xA3 / 255` = 64%).

### Menu Bar
- [ ] **Mica / transparent strip**: Extend frame top into menu bar; empty space hit-tests as `HTCAPTION` (draggable).
- [ ] **Item states**: Hotlight alpha `0x2C` (neutral) or `0x66`/`0x33` (accent dark/light); Selected alpha `0x40` (neutral) or `0x99`/`0x66` (accent dark/light); 2px corner radius (`diameter = 4px * scale`).
- [ ] **Alpha-safe text**: Render menu bar text into premultiplied RGBA (`BPBF_TOPDOWNDIB` equivalent) so glyph AA never zeroes alpha on glass/Mica.

### Tooltips (`tooltips_class32` / `MicrosoftWindowsTooltip`)
- [ ] **Geometry**: 4px corner radius (`DWMWCP_ROUNDSMALL`, disabled when `TTS_BALLOON`), flush drop shadow (`CS_DROPSHADOW`), no system border.
- [ ] **Padding**: `MulDiv(4, dpi, 96) + 1` (`5px` at 96 DPI) uniform padding for Win32 tooltips; `4px` expansion for `MicrosoftWindowsTooltip`.
- [ ] **Colors**: Backdrop `rgba(44, 44, 44, 0.502)` (dark) / `rgba(249, 249, 249, 0.502)` (light); text `#FFFFFF` (dark) / `#1A1A1A` (light).

### Scrollbars (`ScrollBar` / `DarkMode_Explorer::ScrollBar`)
- [ ] **Track**: Transparent background (preserve arrow glyphs only); 2px DPI-scaled NC edge adjustment.
- [ ] **Dynamic pill thumb**: Width = `trackW / 8` when idle (`DynamicScrollbars` on), expands to `trackW / 3` on hover/press/always-expanded; full capsule (`radius = thumbW / 2`), centered in track.
- [ ] **Thumb colors**:
  - Normal: Dark `rgba(255, 255, 255, 0.525)` (`0x86FFFFFF`), Light `rgba(0, 0, 0, 0.439)` (`0x70000000`).
  - Hot / Pressed: Dark `rgba(255, 255, 255, 0.780)` (`0xC7FFFFFF`), Light `rgba(0, 0, 0, 0.522)` (`0x85000000`).

### Window Chrome and Text Compositing
- [ ] **Mica backdrop**: Support `DWMWA_SYSTEMBACKDROP_TYPE = 2` (`DWMSBT_MAINWINDOW`) and `DwmExtendFrameIntoClientArea` margin extensions for menu bar, status bar, `NavBarGlass` (`rgba(61,61,61,0.459)` dark / `rgba(255,255,255,0.702)` light + 1px `rgba(128,128,128,0.188)` divider), and `SysTabControl32` headers.
- [ ] **Text on glass**: Route `DrawTextW` / `DrawThemeText` on Mica/glass surfaces through alpha-preserving composited text (premultiplied alpha, no zero-alpha overwrite).
