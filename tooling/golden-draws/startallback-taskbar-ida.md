# StartAllBackX64.dll Taskbar, Start Orb, TaskBand & System Tray (IDA Pro Line-by-Line RE)

Target binary: `/tmp/startallback-unpacked/StartAllBackX64.dll`
- ImageBase: `0x180000000`, ImageSize: `0x103000`, Arch: x86-64
- SHA-256: `a0efde59f3f6d094e8fcd47662034dfc17149eabc3b680acfc39d2d9efe89e12`
- Segments:
  - `.text`: `0x180001000 - 0x1800a4000` (`rx`, 2975 functions)
  - `.idata`: `0x1800a4000 - 0x1800a5850` (`r`) and `0x1800cd8f0 - 0x1800cdcc0` (`rw`)
  - `.rdata`: `0x1800a5850 - 0x1800cd000` (`r`, 2166 strings, source filenames `Taskbars.cpp`, `taskband.cpp`, `tasklist.cpp`, `TrayButtonBase.cpp`, `traycommon.cpp`, `trayui.cpp`)
  - `.data`: `0x1800cd000 - 0x1800cd8f0` and `0x1800cdcc0 - 0x1800d0000` (`rw`)
  - `.pdata`: `0x1800d0000 - 0x1800d7000` (`r`)

## Global settings table (`sub_18002E9AC`, `.text` `0x18002e9ac`)

| Global VA (`.data`) | Registry value | Meaning |
| --- | --- | --- |
| `dword_1800CE3E8` | `TaskbarSmallIcons` | 1 = small 30px taskbar / 16px icons |
| `dword_1800CE80C` | `TaskbarLargerIcons` | 0 = M (24px), 1 = L (32px), >=2 = XL (48px) |
| `dword_1800CE808` | `TaskbarSpacierIcons` | -2..+2 extra spacing delta |
| `dword_1800CE39C` | `FatTaskbar` | 0 = Win7/10 edge-to-edge, 1 = Win11 4px padded, >=2 = floating segments |
| `dword_1800CE5FC` | `TaskbarCenterIcons` | 0 = left, 1 = centered, 2 = centered with start |
| `dword_1800CE5F8` | `TaskbarTranslucentEffect` | Bit 0 = dynamic transparency, Bit 1 = segmented |
| `dword_1800CE3A8` | Light theme flag | 0 = dark taskbar, 1 = light taskbar |
| `dword_1800CE3A4` | `SysTraySpacierIcons` | -2..+2 tray icon width delta |
| `dword_1800CD07C` | `TaskbarAnimations` | 0 = off, 1 = on, 2 = bouncy |
| `dword_1800CD098` | `TaskbarBadges` | 1 = draw overlay/numeric badges |

---

## 1. Start Orb rendering, 3-state sprite, hover fade & taskbar overflow

### Key functions (`.text`)
- `LoadSVGOrb` (`0x180050060`): Loads SVG orb scaled by DPI (`MulDiv(base, dpi, 96) + MulDiv(1, dpi, 96)`, forced odd if `dpi < 192`), where `base` is `16` (small), `20` (M), `24` (L), `32` (XL).
- `sub_180093B74` (`0x180093b74`): Builds a 3-frame vertical sprite sheet (`width x 3 * height`) for SVG orbs. Frame 0 = normal, frame 1 = hover (`TrayNotify::Clock` state 2 or rounded-rect fallback `sub_18009C63C` with `MulDiv(8, dpi, 96)` corner diameter and `sub_18004FD24(1, 255)` fill), frame 2 = pressed (state 3 or `sub_18004FD24(3, 255)`).
- `sub_18009538C` (`0x18009538c`): Orb bitmap loader (`HKCU\Software\StartIsBack\OrbBitmap`, resolved under `Orbs\`). Four fallback stages:
  1. `LoadImageW(..., IMAGE_BITMAP, 0, 0, LR_LOADFROMFILE | LR_CREATEDIBSECTION)` (BMP sprite).
  2. `LoadLibraryExW(..., LOAD_LIBRARY_AS_DATAFILE)` for `.orb` DLLs (such as `Windows 7.orb`). Resource bitmap IDs by DPI:
     - `dpi < 120`: `6805`
     - `120 <= dpi < 144`: `6806`
     - `144 <= dpi < 192`: `6807`
     - `dpi >= 192`: `6808` (if `dpi > 192`, resampled by `dpi / 192` via `sub_18009FF9C`).
  3. `GdipLoadImageFromFile` (PNG/image): resampled into a `32bppPARGB` (`0xE200B`) bitmap of size `MulDiv(54, dpi, 96)` x `MulDiv(162, dpi, 96)` (3 stacked `54x54` frames) with `InterpolationModeHighQualityBicubic` (`7`) and `CompositingModeSourceCopy` (`1`).
  4. `sub_180093B74` (SVG fallback).
  - Final frame dimensions stored at `this+72` (`orbW = bmWidth`) and `this+76` (`orbH = bmHeight / 3`), cached in `Software\StartIsBack\Cache\OrbWidth.<dpi>` and `OrbHeight.<dpi>`.
- `sub_180094FC8` (`0x180094fc8`): Creates a separate layered popup window (`class = "Button"`, `dwExStyle = WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST` = `0x80088`, `dwStyle = 0x94000C00`) subclassed by `sub_180093688` -> `sub_180094024` so the orb can physically overflow above the taskbar window bounds.
- `sub_180094024` (`0x180094024`): Start button subclass WndProc (`WM_WINDOWPOSCHANGING` `0x46`, `WM_MOUSEMOVE` `0x200`, `WM_MOUSELEAVE` `0x2A3`, `BM_SETSTATE` `0xF3`, `WM_PRINTCLIENT` `0x318`).
- `sub_180094A04` (`0x180094a04`): Orb positioning and layered-window composition (`UpdateLayeredWindow`).
- `sub_180094F24` (`0x180094f24`): Starts hover-in (`0 -> 1000`) or hover-out (`1000 -> 0`) animation on `SIBTrayAnimation` with animation ID `5`.

### Exact positioning & overflow formula (`sub_180094A04` & `sub_180094024`)
Given placeholder `Start` window rect `Rect` (height `tbH = Rect.bottom - Rect.top`) and single-frame orb size `(orbW, orbH)`:
- Horizontal taskbar (bottom `ABE_BOTTOM = 3` or top `ABE_TOP = 1`):
  ```c
  X.x = Rect.left + ((TaskbarCenterIcons == 2 || FatTaskbar == 0) ? 0 : MulDiv(4, dpi, 96));
  X.y = Rect.top + (tbH - orbH) / 2;
  if (tbH < (36 * orbH) / 54) {        // < 2/3 of orb height (e.g. 30px small bar vs 54px orb)
      X.y += (edge == ABE_BOTTOM) ? -2 : +2;
  }
  ```
  - For a `54x54` Windows 7 orb on a `40px` taskbar (`96 DPI`): `X.y = Rect.top + (40 - 54) / 2 = Rect.top - 7`, giving a **7px upward overflow above the taskbar top edge** (and 7px below, clipped by screen bottom).
  - On a `30px` small taskbar (`30 < 36`): `X.y = Rect.top + (30 - 54) / 2 - 2 = Rect.top - 14`.
- Vertical taskbar (left/right):
  ```c
  X.x = Rect.left + (Rect.right - Rect.left - orbW) / 2;
  X.y = Rect.top + ((TaskbarCenterIcons == 2 || FatTaskbar == 0) ? 0 : MulDiv(4, dpi, 96));
  ```

### Exact 3-state & fade animation math (`sub_180094A04`, `sub_180075AF0`, `sub_180075E4C`)
- Sprite frame index: `0` = normal, `1` = hovered/focused (`*(BYTE*)(this+60) || *(BYTE*)(this+61)`), `2` = pressed / Start Menu open (`BM_GETSTATE & BST_PUSHED (4)`).
- Start Orb uses StartAllBack's custom `SIBTrayAnimation` engine (`sub_1800759EC`..`sub_180075E4C`, worker thread `sub_180075CE0` with `timeBeginPeriod(1)` + `DwmFlush`), NOT UxTheme `BeginBufferedAnimation` (which is not imported).
- Animation durations (`sub_180075AF0`):
  - ID `1`: `5000 ms`
  - ID `2, 3, 7`: `750 ms`
  - ID `4` (active/inactive pill & state crossfade): `90 ms` (linear `t`)
  - ID `5` (Start Orb hover & TaskBand hover): **`200 ms`**
  - ID `8` (indeterminate progress pulse): `1000 ms`
  - ID `11`: `116 ms` (`sqrt(t)` forward, `t*t` reverse)
- Easing curve (`sub_180075E4C`) for ID `5` (and all default IDs): **cubic Hermite smoothstep** `eased = t * t * (3.0 - 2.0 * t)`.
- Blending in `sub_180094A04`: `BitBlt`s frame 0 (`y = 0`) into a 32-bit DIB, then `GdiAlphaBlend`s frame 1 (`y = orbH`) over it with `SourceConstantAlpha = MulDiv(progress_0_to_1000, 255, 1000)` and `AC_SRC_ALPHA`, then calls `UpdateLayeredWindow(..., ULW_ALPHA)`. Pressing (`frame == 2`) cancels the fade immediately (`sub_180075D28`).

---

## 2. Taskbar height, composition (acrylic/blur/glass), top border line & margins

### Key functions (`.text`)
- `sub_18007799C` (`0x18007799c`) & `sub_180093A5C` (`0x180093a5c`): Taskbar height and Start button width calculation.
- `sub_180098094` (`0x180098094`): `TaskbarSpacierIcons` + tablet posture spacing delta.
- `sub_18007BA38` (`0x18007ba38`): Taskbar minimum width/height clamping.
- `sub_18005C848` (`0x18005c848`): Computes `dword_1800CE898` (taskbar ARGB color) and glass flags.
- `sub_18007C274` (`0x18007c274`): Applies `SetWindowCompositionAttribute(WCA_ACCENT_POLICY = 19)` to `Shell_TrayWnd` and delegates to `sub_18005F9D8`.
- `sub_18005F9D8` (`0x18005f9d8`), `sub_18005E704` (`0x18005e704`), `sub_18005ECB8` (`0x18005ecb8`): `SIBTranslucentLayer` backing window, dynamic transparency alpha (`0xFF` maximized, `0xCD` or `0x00` unmaximized), and rounded segment regions (`MulDiv(8, dpi, 96)`).
- `sub_18004F3F8` (`0x18004f3f8`): Paints taskbar background and top border line.
- `sub_180047634` (`0x180047634`): `DwmSetWindowAttribute` (`DWMWA_WINDOW_CORNER_PREFERENCE = 33`, `DWMWA_BORDER_COLOR = 34` set to `DWMWA_COLOR_NONE = -2`) + `SetWindowCompositionAttribute` for flyout/floating surfaces.

### Exact height & margin formulas (96 DPI base, scaled via `MulDiv(px, dpi, 96)`)
- Row height (`sub_18007799C`):
  - `SmallIcons = 1`: **`30px`** (Start width `36px`, icon `16px`)
  - `SmallIcons = 0, LargerIcons = 0` (Win7/10 M): **`40px`** (Start width `48px`, icon `24px`)
  - `SmallIcons = 0, LargerIcons = 1` (L): **`48px`** (`40 + 8`, Start width `56px`, icon `32px`)
  - `SmallIcons = 0, LargerIcons >= 2` (XL): **`64px`** (`40 + 24`, Start width `72px`, icon `48px`)
- `TaskbarSpacierIcons` (`sub_180098094`): adds `2 * MulDiv(delta + (tablet ? 4 : 0), dpi, 96)` where `delta` is `-4, -2, 0, +2, +4` for settings `-2, -1, 0, +1, +2`.
- `FatTaskbar` (`dword_1800CE39C != 0`, Win11 padded style): adds `MulDiv(4, dpi, 96)` top and bottom padding (`+8px` total; `40px -> 48px`). In floating segment mode (`FatTaskbar >= 2`), `SIBTranslucentLayer` (`sub_18005E704`) insets by `(-MulDiv(4, dpi, 96), -MulDiv(4, dpi, 96))` and clips to rounded rects of corner diameter `MulDiv(8, dpi, 96)` (`sub_18004F974`).

### Exact composition & top border line (`sub_18005C848`, `sub_18007C274`, `sub_18004F3F8`)
- `ACCENT_POLICY` (`WCA_ACCENT_POLICY = 19`):
  - Default (`TaskbarBlur = 2`): `AccentState = 4` (`ACCENT_ENABLE_ACRYLICBLURBEHIND`), `AccentFlags = 0x12` (`0x02` blur + `0x10` border). If alpha == `0xFF`, `AccentState = 1` (`ACCENT_ENABLE_GRADIENT`).
  - `TaskbarBlur = 1` (blur / Win7-like): `AccentState = 4`, `AccentFlags &= ~0x02`.
  - `TaskbarBlur = 0` (clear / transparent): `AccentState = 2` (`ACCENT_ENABLE_TRANSPARENTGRADIENT`).
- Default color & alpha (`sub_18005C848`):
  - Default `TaskbarAlpha`: `128` (`0x80`) when `EnableTransparency = 1`, else `255` (`0xFF`).
  - Default `TaskbarColor` (non-msstyles):
    - Light mode: `0xEEEEEE` (`RGB(238, 238, 238)`)
    - Dark mode + `ColorPrevalence = 0`: `0x282828` (`RGB(40, 40, 40)`)
    - Dark mode + `ColorPrevalence = 1`: `ImmersiveSystemAccentDark2` (`sub_18009BB64(5)`)
    - Custom `msstyles` loaded: 25% blend (`sub_18002F6B0`) of `0xB0B0B0` (light) or `0xFFFFFF` (dark) with DWM colorization color (`sub_180097B80`).
- Top border line (`sub_18004F3F8`, non-msstyles with `FatTaskbar != 0`):
  - Thickness: `dpi / 96` (`1px` at 96 DPI, `2px` at 192 DPI) on the inner edge (`ABE_BOTTOM` -> top edge `rc.top .. rc.top + dpi/96`).
  - Color: **`0x60606060`** (`ARGB(96, 96, 96, 96)` premultiplied gray).
  - With `msstyles` (`Taskbar2Composited::TaskBar`), draws parts `1` (bottom), `2` (right), `3` (top), `4` (left), `5` (floating segment).

---

## 3. TaskBand item button states, hot-tracking glow & underline/pill math

### Key functions (`.text`)
- `sub_18006B750` (`0x18006b750`): Loads `TaskBand2Composited[SmallIcons][Light]::TaskBand2` theme and reads `TMT_CONTENTMARGINS` (`3602`) for part `5`, adding `sub_180098094(96) / 2` to left/right margins.
- `sub_18006B984` (`0x18006b984`): Computes TaskBand button height/width (`16/32/48 + topMargin + bottomMargin + spacing`).
- `sub_18006378C` (`0x18006378c`): TaskBand icon size (`16` small, `24` M, `32` L, `48` XL, scaled by `dpi / 96`).
- `sub_180062508` (`0x180062508`): Builds per-button render state struct (`v80[36]`: running, hovered, active, pressed, stack count `0/2/3`, progress state/value, flashing alpha, hover alpha, active-transition `0..1000`) and invokes `sub_1800606D0`.
- `sub_1800606D0` (`0x1800606d0`, `0x1ABE` bytes): Complete TaskBand item renderer (both `msstyles` Aero path and non-themed Win10/11 path).
- `sub_18004FD24` (`0x18004fd24`): Non-themed TaskBand/Tray RGBA color palette.
- `sub_180029D2C` (`0x180029d2c`): Dominant icon color extractor (27-bucket RGB histogram).
- `sub_1800299C8` (`0x1800299c8`): Elliptical radial hot-tracking glow renderer.
- `sub_18002A158` (`0x18002a158`): 2px inner glowing bevel frame renderer.

### Button states: pinned unboxed vs running inactive vs active vs hovered vs stacked (`sub_1800606D0`)
1. **Windows 7 Aero (`msstyles`) path** (`TaskBand2`, part `5` single or `6/7/8` left/mid/right uncombined):
   - **Pinned (not running)**:
     - Idle: state `-1` (unboxed, zero chrome drawn).
     - Hovered: state `9` with animated alpha `hoverAlpha` (`0..255`, 200ms smoothstep).
     - Pressed: state `10` (alpha `255`).
   - **Running**:
     - Inactive idle: state `1`.
     - Inactive hovered: state `3`.
     - Active (focused) idle: state `4`.
     - Active + hovered: state `6`.
     - Pressed: state `4` + icon and label shifted `(+MulDiv(1, dpi, 96), +MulDiv(1, dpi, 96))`.
     - Active <-> Inactive transition (`a3[33]` in `0..1000`, 90ms linear): crossfades states `1` and `4`.
     - Flashing attention overlay: state `7` with animated alpha `a3[27]`.
   - **Stacked multi-window** (`stackCount = min(windowCount, 3)` when `windowCount > 1`):
     - Main button rect shrinks right by `stackW = (stackCount == 3) ? 8 : 5` px.
     - Right stacked card edge drawn at `[btn.right, btn.right + 8]` using `TaskBand2` part `13` (inactive) or `14` (active), `iStateId = stackCount` (`2` or `3`).
2. **Non-themed (Win10/11) path** (`sub_18004FD24` colors in `0xAARRGGBB`, ABGR in GDI):
   - Corner diameter: `MulDiv(8, dpi, 96)` (`4px` radius at 96 DPI), border stroke `dpi / 96` (`1px`, color `0x66E0E0E0` light / `0x19C0C0C0` dark).
   - State fills (`sub_18004FD24`):
     - Hover (`1`): Light `0x66FFFFFF` (40%), Dark `0x19FFFFFF` (10%)
     - Pressed (`2`): Light `0x33FFFFFF` (20%), Dark `0x0CFFFFFF` (5%)
     - Active (`3`): Light `0x99FFFFFF` (60%), Dark `0x33FFFFFF` (20%)
     - Active + Pressed (`4`): Light `0x63FFFFFF` (39%), Dark `0x3BFFFFFF` (23%)
     - Flashing (`5`): `#FF7200` (50% alpha overlay)
   - Stacked card sliver: shrinks main rect right by `MulDiv(5, dpi, 96)`, draws right card at `x = rect.right - MulDiv(5, dpi, 96) + dpi/96` with `225/255` alpha (`88%`).
   - **Underline / Pill indicator** (`sub_1800606D0` lines 518-680):
     - Thickness: `MulDiv(FatTaskbar ? (TaskbarLargerIcons + 3) : 2, dpi, 96)` -> **`2px`** classic Win10, **`3px`** (M) / **`4px`** (L) / **`5px`** (XL) in Win11 `FatTaskbar`.
     - Bottom inset when `FatTaskbar != 0`: `dpi / 96` (`1px`).
     - Base horizontal inset: `-(MulDiv(5, dpi, 96) + MulDiv(8, dpi, 96)) / 2` (`-6px` at 96 DPI), plus when `FatTaskbar != 0`, `-pillMinW` where `pillMinW = MulDiv(2 * TaskbarLargerIcons + 6, dpi, 96)` (`6px` M, `8px` L, `10px` XL).
     - Active vs inactive pill width (`FatTaskbar != 0`, icon-only):
       - Inactive running: centered pill of width `pillMinW` (`6px` M), color `0xCC606060` (light) / `0xC1C1C1C1` (dark).
       - Active focused: smoothly expands from `pillMinW` (`6px`) to full inset width (`~16px`) over `a3[33]` (`0..1000`, 90ms), blending color to accent (`sub_18004FD24(7)`).
     - Progress colors: Normal `#4DE639`, Paused `#FFF000`, Error `#FF0000`.

### Windows 7 Color Hot-Tracking Glow math (`sub_180029D2C`, `sub_1800299C8`, `sub_18002A158`)
1. **Dominant icon color (`sub_180029D2C`)**:
   - Un-premultiplies non-transparent icon pixels (`c * 255 / a`), discards pixels with chroma `max(R,G,B) - min(R,G,B) <= 48`.
   - Bins remaining pixels into a `3x3x3` (27-bucket) RGB cube: `bucket = (R / 86) + 3 * ((G / 86) + 3 * (B / 86))`.
   - Picks the most populated bucket; if its share of chromatic pixels is in `[8%, 94%]`, returns the mean `(R, G, B)` of that bucket; otherwise falls back to `ImmersiveSystemAccentDark1` (`sub_18009BB64(4)`).
2. **Cursor-tracked elliptical radial glow (`sub_1800299C8`)**:
   - Center `(cx, cy)` tracks mouse X inside button (smoothed by `a3[2] / 1000`), anchored near bottom edge; semi-axes `(rx, ry) = (btnW, btnH)`.
   - Per pixel `(x, y)`:
     ```c
     d2 = (x - cx)^2 + ((rx * (y - cy)) / ry)^2;
     if (d2 <= rx * rx) {
         a = 255 - MulDiv(d2, 255, rx * rx);              // quadratic falloff: 1 - (r/R)^2
         boost = MulDiv(a * a * a, 60, 255 * 255 * 255);  // cubic hot-core white boost (+0..60)
         R' = min(R + boost, 250);
         G' = min(G + boost, 250);
         B' = min(B + boost, 250);
         // premultiply by a/255, then AlphaBlend with SourceConstantAlpha = MulDiv(hoverAlpha, 3, 4) (max 191)
     }
     ```
3. **2px Inner Glow Bevel (`sub_18002A158`)**:
   - Fills `InflateRect(btn, -1, -1)` minus `InflateRect(btn, -3, -3)` with the dominant color at `SourceConstantAlpha = MulDiv(hoverAlpha, 3, 4)` (and `3/4` of that on the stacked right sliver).

---

## 4. System Tray (`TrayNotifyWnd`, `TrayClockWClass`, chevron & Show Desktop sliver)

### Key functions (`.text`)
- `sub_180083BF0` (`0x180083bf0`): `TrayNotifyWnd` WndProc.
- `sub_180084CB0` (`0x180084cb0`): `TrayNotifyWnd` child layout (`BeginDeferWindowPos`).
- `sub_180098040` (`0x180098040`): Tray icon cell width (`20 / 22 / 24 / 28 / 32` px at 96 DPI).
- `sub_180083838` (`0x180083838`): Hidden icons chevron paint (`TrayNotifyHoriz::Button` or Segoe Fluent Icons `0xE0E4` at `12px`).
- `sub_180009318` (`0x180009318`) & `sub_180009C28` (`0x180009c28`): `TrayClockWClass` measurement and 1/2/3-line paint.
- `sub_18001DE58` (`0x18001de58`), `sub_18001DFB8` (`0x18001dfb8`), `sub_18001E168` (`0x18001e168`), `sub_18001E0A8` (`0x18001e0a8`): `TrayShowDesktopButtonWClass` sizing, rendering, and click (`WM_COMMAND 0x197`).
- `sub_180076720` (`0x180076720`), `sub_180076DCC` (`0x180076dcc`), `sub_180076F70` (`0x180076f70`), `sub_1800772D4` (`0x1800772d4`): `TrayButtonBase` shared hover/press/fade/click handler.

### Exact pixel alignment, padding & hover/click rules
- **Left-to-right horizontal layout (`sub_180084CB0`)**:
  `[Optional Left Btn] -> [Hidden Icons Chevron] -> [ToolbarWindow32 Notify Icons] -> [System Icons (Network, Volume, Power, Input, Action Center)] -> [TrayClockWClass] -> [Show Desktop Sliver]`
- **Tray icon cells (`sub_180098040` + `sub_180084CB0`)**:
  - Default width: **`24px`** (16px icon + 8px horizontal padding via `TB_SETPADDING 0x457`; configurable `20, 22, 24, 28, 32` via `SysTraySpacierIcons`, `+4px` tablet).
  - Height padding: `14px` (small 30px bar), `24px` (normal 40px bar), `40px` (XL bar), plus `FatTaskbar ? (8 * LargerIcons + 8) : 0`.
  - All `TrayButtonBase` buttons inset vertically by `MulDiv(4, dpi, 96)` when `FatTaskbar != 0` (`sub_180076DCC`).
- **Hidden icons chevron (`sub_180083838`)**:
  - Themed: `TrayNotifyHoriz::Button` (bottom), `TrayNotifyHorizOpen::Button` (top), `TrayNotifyVert[Open]::Button` (sides), crossfading state 1 (idle) and state 2 (hover) by `hoverAlpha`, state 3 pressed.
  - Non-themed: `TrayButtonBase` rounded-rect hover + Segoe Fluent Icons glyph at `MulDiv(12, dpi, 96)` (`0xE0E4` up on bottom taskbar, `0xE0E5` down on top, `0xE0E2` left on right, `0xE0E3` right on left).
- **Clock (`TrayClockWClass`, `sub_180009318` & `sub_180009C28`)**:
  - Horizontal width: `maxLineWidth + MulDiv(2 * SysTraySpacierIcons + 10, dpi, 96)` (`+10px` default horizontal padding).
  - Adaptive lines (from taskbar height): 3 lines (time + date + weekday) if `timeH + dateH + weekdayH + 4px <= availH`, else 2 lines (time + date) if `timeH + dateH + 2px <= availH`, else 1 line (time only, or inline `date + "  " + time`).
  - Line gap: `MulDiv(2, dpi, 96)`. Vertically centered via `InflateRect(rc, 0, (lines * lineH + (lines - 1) * gap - rc.bottom) / 2)`.
  - Alignment: centered (`DT_CENTER`) in Win7/10 mode; right-aligned (`DT_RIGHT`, right inset `MulDiv(SysTraySpacierIcons + 6, dpi, 96)`) for 2-line horizontal clock in `FatTaskbar` mode.
  - Foreground color (`sub_180077270`): `#FFFFFF` (dark taskbar) or `#000000` (light taskbar).
- **Show Desktop sliver (`TrayShowDesktopButtonWClass`, `sub_18001DFB8`, `sub_18001E168`, `sub_18001E0A8`)**:
  - Width: **`7px`** (`MulDiv(7, dpi, 96)`) non-themed; themed `ShowDesktop::Button` reads `TMT_WIDTH` (`2416`, `15px` in Win7 Aero). Tablet mode scales by `3/2`.
  - Paint (themed): crossfades `ShowDesktop::Button` state `1` (idle) and `2` (hover) by `hoverAlpha`, state `3` when pressed.
  - Paint (non-themed Win11): `InflateRect(rc, -MulDiv(3, dpi, 96), -MulDiv(8, dpi, 96))` = **`1px` vertical line** inset `8px` from top/bottom, drawn with tray foreground color at `hoverAlpha` (and `0xCC` alpha when pressed).
  - Click (`sub_18001E0A8`): posts `WM_COMMAND` (`0x111`), `wParam = 0x197` (`IDM_SHOWDESKTOP`) to `Shell_TrayWnd`. Hover dwell (`WM_MOUSEHOVER`) triggers Aero Peek.
- **Shared `TrayButtonBase` hover/fade timing (`sub_180076720` + `sub_1800772D4`)**:
  - Timer `40` at **`15 ms`** interval stepping `hoverAlpha` by **`+/-34`** per tick (`8` ticks = **`120 ms`** linear fade-in / fade-out).
  - Left-down sets `flags |= 4` (pressed) and captures mouse; left-up inside client rect triggers `OnClick`.

---

## 5. Concrete port checklist for `vibe-box` (`native_win_engine.rs`) & `vibe-wasm` (`native_win.rs`)

1. **Start Orb (`native_win_engine.rs` & `native_win.rs`)**:
   - Render 3-state vertical sprite (`54x162` at 96 DPI -> `54x54` per frame: `0` = normal, `1` = hover, `2` = pressed/menu-open).
   - Position orb centered vertically on the `40px` taskbar so it overflows **`7px` above the taskbar top edge** (`y = tb_top + (tb_h - 54) / 2`, with an extra `-2px` upward shift if `tb_h < 36`). Keep the orb in a top-most overlay pass not clipped to the taskbar rect.
   - Animate hover in/out over **`200 ms`** with cubic Hermite smoothstep `t * t * (3 - 2*t)`, compositing frame 1 over frame 0 with alpha `round(eased * 255)`. Cancel fade immediately on press/open.
2. **Taskbar geometry, glass & top border**:
   - Support exact 96-DPI heights: `30px` (small), `40px` (Win7/10 default), `48px` (L / Win11 `FatTaskbar` with `4px` top/bottom padding).
   - Compose acrylic/blur tint (`#282828` dark or `#EEEEEE` light, default alpha `128/255 = 50%`, or 25% DWM tint blend in Aero mode) with a crisp `1px` (`dpi/96`) top highlight/border line (`#606060` at `96/255` alpha in Win11 mode, or Aero `Taskbar2Composited` top bevel).
3. **TaskBand item buttons & hot-tracking glow**:
   - **Pinned unboxed**: draw zero button chrome when idle; fade in hover chrome over `200 ms`.
   - **Running inactive / active / stacked**:
     - Reserve `5px` (2 windows) or `8px` (3+ windows) on the right edge for the stacked card bevel.
     - On Win7 Aero style: implement `sub_180029D2C` 27-bucket dominant icon color extraction (chroma > 48, 8%-94% dominance threshold) and `sub_1800299C8` cursor-tracking elliptical radial glow (`1 - (r/R)^2` alpha + `min(c + 60 * a^3, 250)` hot-core boost, blended at `75%` of `hoverAlpha`) plus the `2px` inner bevel glow (`InflateRect -1` minus `-3`).
     - On Win11/flat style: `4px` corner radius, `3px` bottom pill (`6px` wide inactive `#C1C1C1` -> expands over `90 ms` to `16px` accent color when active).
     - Shift icon + label by `(+1px, +1px)` on active press.
4. **System Tray, Clock, Chevron & Show Desktop sliver**:
   - Exact right-aligned layout order: `[Chevron] [Tray Icons (24px cell, 16px icon)] [System Icons] [Clock (+10px horiz padding, 2px line gap, 1/2/3-line adaptive)] [Show Desktop sliver]`.
   - Animate tray button hover background at **`120 ms`** (`+/-34` alpha per `15 ms` tick).
   - Show Desktop sliver: `15px` wide glass bevel in Win7 Aero style, or `7px` wide with a hover-faded `1px` vertical line (`8px` vertical inset) in Win11 style; clicking toggles minimize-all (`IDM_SHOWDESKTOP`), hovering triggers Aero Peek.
