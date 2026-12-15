# vibeDOS and vibeOS Windows parity audit (2026-12-14)

Read-only visual, font, image, audio, chrome, and data/resource parity audit of the recompiled Windows UI and Win32/NT HLE stack in `/home/dev/src/vibeos`, compared against real Windows (Windows 3.11, 95, 98 SE, ME, NT 4.0, 2000, XP, 7, 8.1, 10, 11).

## Evidence sources inspected

- Side-by-side real-OS vs vibeDOS native diff screenshots and metrics in `/tmp/real-os-vs-recomp-diff/` (`winxp-calc-compare.png`, `winxp-notepad-compare.png`, `winxp-mspaint-compare.png`, `winxp-taskmgr-compare.png`, `win2k-calc-compare.png`, `win2k-mspaint-compare.png`, `win2k-explorer-compare.png`, `report.json`).
- All-editions desktop collage and edition captures: `/tmp/windows-all-editions-collage.png`, `/tmp/winxp-v10-final.png`, `/tmp/winxp-v7-start-crop.png`, `/tmp/win98-v4.png`, `/tmp/aero7-parity-desktop.png`, `/tmp/aero7-parity-explorer.png`.
- Automated parity telemetry: `/tmp/windows-file-coverage.json` (2,600 Windows asset files), `/tmp/vibeos-interactive-parity-sweep.json` (13 checks: 9 pass, 4 fail), `/tmp/windows-480-scorecard.txt`.
- Asset directories: `public/fonts/win/`, `~/.cache/vibebox/fonts/`, `public/icons/windows-real/`, `public/sounds/windows-real/`, `public/vibedos-boot/`, `public/vibedos-states/`, `public/app-bundles/`.
- Source code: `src/nt/fontEngine.ts`, `src/nt/fonts/*.ts`, `src/nt/x86hle/resources.ts`, `src/nt/x86hle/win32Hle.ts`, `src/nt/x86hle/dwmCompositor.ts`, `src/dom/vibebox/vibeNativeWinSession.ts`, `src/dom/vibebox/winSystemAudio.ts`, `src/dom/vibebox/windowsCursorFile.ts`, `rust/crates/vibe-box/src/native_win_engine.rs`, `rust/crates/vibe-box/src/native/text.rs`, `rust/crates/vibe-wasm/src/native_win.rs`, `rust/crates/vibe-win/src/ported/*`, `recomp-c/`.

## Executive metrics snapshot

| Metric | Value | Source |
| --- | --- | --- |
| Real-OS vs vibeDOS mean overall SSIM (7 pairs) | 28.74% (MAE 25.09%, dE 31.43) | `/tmp/real-os-vs-recomp-diff/report.json` |
| Mean titlebar SSIM / client-area SSIM | 17.89% / 34.40% | `/tmp/real-os-vs-recomp-diff/report.json` |
| Flagged visual gaps in diff report | 45 total (30 ranked) | `/tmp/real-os-vs-recomp-diff/report.json` |
| Interactive parity sweep | 9/13 passed (69.2%), 4 failed | `/tmp/vibeos-interactive-parity-sweep.json` |
| Extracted Windows asset files unread at runtime | 598 / 2,600 (77.0% read; shared apps 12.1%) | `/tmp/windows-file-coverage.json` |
| Windows TTF fonts bundled in `public/fonts/win/` | 8 files (0 `.fon` bitmap fonts, 0 icon TTFs) | `public/fonts/win/` |
| Windows XP `luna.msstyles` parts extracted | 18 PNGs (0 titlebar/taskbar/Start bitmaps) | `public/icons/windows-real/msstyles/winxp/` |

---

## Severity-ranked findings

### Critical (P0)

#### 1. Wrong wallpaper file shipped as Windows XP Bliss (`winxp-bliss.jpg` is not Bliss)
- **Visual evidence:** `/tmp/windows-all-editions-collage.png` (center panel labeled `WP: Bliss`) and `public/icons/windows-real/wallpapers/winxp-bliss.jpg` (inspected directly).
- **Root cause:** `public/icons/windows-real/wallpapers/winxp-bliss.jpg` (37,946 bytes) is actually the dark blue "Microsoft Windows XP Professional" corporate wallpaper (`Windows XP.jpg`), not the green hill and blue sky `Bliss.bmp`.
- **Code references:** `src/dom/vibebox/vibeNativeWinSession.ts:211`, `src/dom/vibebox/vibeNativeWinSession.ts:288`, `replays/html-desktops/windows-real/wallpapers/winxp-bliss.jpg`.
- **Fix:** Replace `winxp-bliss.jpg` (and `public/icons/windows-real/thumbnails/winxp-bliss-256.jpg`) with the real `Bliss.bmp` from a Windows XP image; move the current corporate logo image to `winxp-pro.jpg` as a separate preset.

#### 2. Missing scrollbars in ported Notepad and MS Paint, plus Notepad status bar on by default
- **Visual evidence:** `/tmp/real-os-vs-recomp-diff/winxp-notepad-compare.png` (SSIM 70.1%, MAE 13.8%), `/tmp/real-os-vs-recomp-diff/winxp-mspaint-compare.png` (SSIM 40.5%, MAE 19.8%), `/tmp/aero7-parity-explorer.png`.
- **Root cause:**
  - `rust/crates/vibe-win/src/ported/notepad/render.rs` tracks `scroll_x` and `scroll_y` (`lines 507-508, 756-769`) but never draws vertical or horizontal scrollbars or a `WS_EX_CLIENTEDGE` 3D sunken frame around `editor_rect`.
  - `rust/crates/vibe-win/src/ported/mspaint/wndproc.rs:750-751` tracks `scroll_x` and `scroll_y`, but the ported MS Paint renderer draws neither scrollbars around the canvas nor the recessed empty tool-options box when Pencil is active (it paints 3 line-width bars even on Pencil).
  - In `winxp-notepad-compare.png`, the bottom status bar (`Ln 1, Col 1`) is visible by default on a fresh Notepad window, whereas real Windows XP Notepad ships with View -> Status Bar disabled by default (`status_bar = false`). The caret is also padded too far down and right instead of flush at `(1, 1)` inside the edit box.
- **Fix:** Implement classic/themed `SCROLLBAR` rendering (16px/17px track, arrows, thumb, corner gripper) in `ported/notepad/render.rs` and `ported/mspaint/`, add the 2px `EDGE_SUNKEN` edit border, default Notepad `status_bar` to `false` in `native_win_engine.rs` / `native_win.rs` window creation, and fix the Pencil tool-options pane to render empty.

#### 3. Severe font asset and pipeline split between browser WASM, native `vibe-box`, and Win32 HLE
- **Evidence:** `public/fonts/win/`, `~/.cache/vibebox/fonts/`, `src/dom/vibebox/vibeNativeWinSession.ts:1274-1331`, `rust/crates/vibe-box/src/native_win_engine.rs:3311-3452`, `rust/crates/vibe-box/src/native/text.rs:110-119`, `rust/crates/vibe-win/src/ported/text_render.rs:21-98`, `src/nt/fonts/*.ts`.
- **Discrepancies:**
  1. **Browser/WASM (`public/fonts/win/`) vs desktop (`~/.cache/vibebox/fonts/`) mismatch:** `public/fonts/win/` has only 8 TTFs (`consola.ttf`, `lucon.ttf`, `marlett.ttf`, `micross.ttf`, `segoeui.ttf`, `segoeuib.ttf`, `tahoma.ttf`, `tahomabd.ttf`). It is missing `segmdl2.ttf` and `SegoeIcons.ttf` (which exist in `~/.cache/vibebox/fonts/`), so Windows 10/11 icon glyphs fail in the browser build. Conversely, `native_win_engine.rs:3313` only searches `~/.cache/vibebox/fonts/` for Windows fonts and never checks `public/fonts/win/`, so `micross.ttf` is never found on native `vibe-box`.
  2. **Missing real Windows fonts in both locations:** Zero `.fon` bitmap fonts (`sserife.fon` MS Sans Serif, `vgafix.fon` Fixedsys, `vgasys.fon` System, `dosapp.fon` Terminal, `smalle.fon`), zero `trebuc.ttf`/`trebucbd.ttf` (XP Luna titlebar caption), zero `framd.ttf`/`framdit.ttf` (XP Luna `start` button), zero `segoeuiz.ttf` (explicitly requested at `native_win_engine.rs:3344` and missing), zero `seguisb.ttf` (Win10/11 Semibold), zero `cour.ttf` / `arial.ttf` / `times.ttf`.
  3. **Browser WASM font atlas omits Marlett and non-ASCII glyphs:** `vibeNativeWinSession.ts:1274-1331` never loads or uploads `marlett.ttf`, `segmdl2.ttf`, `SegoeIcons.ttf`, `framdit.ttf`, or `trebucbd.ttf`. The monospace atlas (`rust/crates/vibe-wasm/src/native_win.rs:21249`) only uploads ASCII `32..=126` (no CP437 box drawing, no CP1252 extended Latin, no Unicode).
  4. **`ported/text_render.rs` has no font-family field and wrong XP default smoothing:** `TextStyle` (`text_render.rs:89-98`) only carries `{ size_px, bold, italic, mono }`, so ported renderers cannot select specific Windows faces (`MS Sans Serif` vs `Tahoma` vs `Trebuchet MS` vs `Marlett`). `WindowsFontSmoothingMode::from_edition_id(6)` (`text_render.rs:41-48`) forces `ClearTypeGdiRgb` on Windows XP, even though real Windows XP shipped with Standard (aliased) font smoothing by default.
  5. **Open-source font substitutes in `src/nt/fonts/*.ts` and `vibe-box/src/native/text.rs`:** Win32/Win16 HLE VFNT tables (`src/nt/fonts/`) substitute Liberation Sans/Serif/Mono, Selawik, Fira Sans, Libre Franklin, DejaVu Sans Mono, and Carlito for Microsoft fonts. `vibe-box/src/native/text.rs:110-119` maps `"tahoma"`, `"segoe ui"`, `"ms sans serif"`, and `"arial"` to `open-sans`, and `"consolas"`/`"fixedsys"`/`"courier new"` to `inconsolata`.
  6. **5x7 bitmap font fallbacks still active:** Four Rust modules still contain hardcoded 5x7 ASCII bitmap rasterizers (`ported/mspaint/canvas.rs:1424`, `nt51_explorer_ie_rewrite.rs:3169`, `dwm_exact/win7_udwm_exact.rs:973`, `nt51_explorer_tray/nc_draw.rs:1133`), and `1c-calc-history` in `/tmp/vibeos-interactive-parity-sweep.json` fails because `has5x7FallbackInUi: true` in `ported/calc/ui.rs`.
- **Fix:** Copy `segmdl2.ttf` and `SegoeIcons.ttf` into `public/fonts/win/`, extract missing Windows `.ttf` and `.fon` files (`sserife.fon`, `vgafix.fon`, `vgasys.fon`, `trebucbd.ttf`, `framdit.ttf`, `seguisb.ttf`, `segoeuiz.ttf`, `cour.ttf`, `arial.ttf`), make `native_win_engine.rs:resolve_font_path` search `public/fonts/win/` as a fallback to `~/.cache/vibebox/fonts/`, add `marlett.ttf` and icon font uploads to `vibeNativeWinSession.ts`, add a `family` enum to `ported/text_render.rs::TextStyle`, default XP (`edition_id == 6`) to `Aliased1Bit` unless ClearType is enabled in registry/prefs, and remove the 5x7 fallback path from `ported/calc/ui.rs` and `ported/mspaint/canvas.rs`.

#### 4. Windows XP `luna.msstyles` bitmap pack is missing all window chrome, taskbar, and Start button assets
- **Visual evidence:** `/tmp/real-os-vs-recomp-diff/winxp-calc-compare.png` (titlebar SSIM 24.95%, dE 49.36), `winxp-notepad-compare.png` (titlebar SSIM 17.18%, dE 68.68), `winxp-mspaint-compare.png` (titlebar SSIM 7.47%, dE 72.83), `winxp-taskmgr-compare.png` (titlebar SSIM 9.13%, dE 54.75), `/tmp/winxp-v7-start-crop.png`.
- **Root cause:** `public/icons/windows-real/msstyles/winxp/` contains only 18 PNGs (push button, checkbox, radio, menu bar, scrollbar thumb/track, tab). It has zero extracted `luna.msstyles` bitmaps for `BLUE_CAPTION_BMP`, `BLUE_CLOSEBUTTON_BMP`, `BLUE_MINBUTTON_BMP`, `BLUE_MAXBUTTON_BMP`, `BLUE_RESTOREBUTTON_BMP`, `BLUE_HELPBUTTON_BMP`, `BLUE_FRAMELEFT/RIGHT/BOTTOM_BMP`, `BLUE_TASKBARBACKGROUND_BMP`, `BLUE_STARTBUTTON_BMP`, `BLUE_TASKBAND_BMP`, `BLUE_TRAYNOTIFYHORIZ_BMP`, or `BLUE_STARTPANEL*_BMP`. Caption buttons and the `start` button fall back to procedural drawing (flat blue boxes and low-res aliased `start` text without Franklin Gothic Medium Italic drop-shadow).
- **Fix:** Extract the complete `luna.msstyles` (Blue, Olive Green, Silver) bitmap set and `aero.msstyles` caption/scrollbar/combobox/header strips into `public/icons/windows-real/msstyles/winxp/` and wire them through `msstyles/manifest.json` and `vibeNativeWinSession.ts:msstylesPartSpecsForEdition`.

#### 5. Window dimension, DLU scaling, and layout clipping mismatches across core Win32 apps
- **Visual evidence & metrics:**
  - **Calculator (`winxp-calc-compare.png`, SSIM 12.7%; `win2k-calc-compare.png`, SSIM 22.9%):** Window size mismatch (`emu 260x252` vs `nat 396x440` on XP; ~25% too narrow on Win2k), button grid compressed, display `0.` too small, and Win2k Calc renders `"sqt"` (clipped/missing `r`) instead of `"sqrt"`.
  - **MS Paint (`winxp-mspaint-compare.png`, SSIM 40.5%):** Window size mismatch (`emu 275x410` vs `nat 610x458`), status bar text `"For Help, click Help Topics on the Help Menu."` is horizontally squished and missing the right-side coordinate/size panes, and the 28 color swatches are narrow vertical rectangles instead of 14x14 squares with a dithered active/background swatch box.
  - **Task Manager (`winxp-taskmgr-compare.png`, SSIM 38.7%):** Active tab `"Applications"` is clipped to `"Application"` because `rust/crates/vibe-box/src/native_win_engine.rs:29316` hardcodes the tab rect width to `76px`; bottom status bar right pane is clipped (`"Mem Usage: 143360K / 2097"`) and uses `"Mem Usage:"` instead of `"Commit Charge:"`, while `native_win_engine.rs:17485` hardcodes `"Commit Charge: 168M / 1247M"`. Column headers (`Task`, `Status`) lack `SysHeader32` 3D raised borders and dividers.
  - **Win32 HLE `MapDialogRect` (`src/nt/x86hle/win32Hle.ts:12862-12876`):** Hardcodes `baseUnitX = 6, baseUnitY = 13` for every dialog regardless of the dialog's `DS_SETFONT` face/size. Real Windows uses `8x16` for `SYSTEM_FONT` and `7x15` for 9pt Segoe UI, causing 15-25% sizing errors on non-8pt dialogs.
- **Fix:** Compute `MapDialogRect` from the dialog's actual `HFONT` (`tmHeight` and 52-letter average width), widen the Task Manager `"Applications"` tab rect to fit bold text (`>= 86px`), replace the hardcoded status bar string with live commit-charge formatting and wider right pane, match real `calc.exe` and `mspaint.exe` default client sizes and 14x14 color swatch geometry, and fix the Win2k `"sqrt"` button width/clipping.

---

### High (P1)

#### 6. Missing and mismatched edition icons, user tiles, and 598 unread app icons
- **Visual evidence:**
  - `/tmp/winxp-v10-final.png`: Start Menu `"E-mail / Outlook Express"` renders the **Internet Explorer `e` icon** instead of Outlook Express; Explorer taskpane items (`Add or remove programs`, `Change a setting`, `My Documents`, `Shared Documents`, `Control Panel`) all reuse the same generic icon.
  - `/tmp/aero7-parity-desktop.png`: Windows 7 Start Menu user picture is a flat blue square with white letter `"U"` instead of a real glass-framed user tile bitmap (`usertile*.bmp`) overhanging the top edge; left pane shows 2-line descriptions under pinned items (real Win7 omits descriptions) and labels Computer as `"My Computer"`.
  - `/tmp/win98-v4.png`: System tray icons are low-contrast monochrome placeholders instead of the Win98 yellow volume speaker (`sndvol32.exe`) and Task Scheduler icon.
- **Asset inventory proof:**
  - `public/icons/windows-real/winxp/` has only **20 PNGs** (vs 142 in `win98/` and 200 in `win2k/`). Missing: `outlook-express.png`, `my-documents.png`, `my-pictures.png`, `my-music.png`, `my-recent-documents.png`, `printers-faxes.png`, `search.png`, `log-off.png`, `turn-off.png`, `add-remove-programs.png`, `shared-documents.png`, `user-tile.png`, plus distinct 16x16 and 32x32 sizes.
  - `/tmp/windows-file-coverage.json` shows **598 of 680 shared files (87.9%)** under `public/icons/windows-real/apps/` (`vapp-audacity-{16,24,32,48}.png`, `vapp-blender-*.png`, `vapp-cavestory-*.png`, `vapp-idafree-*.png`, etc.) have **zero references** in `src/` or `rust/`.
- **Fix:** Extract the missing `shell32.dll` / `msimn.exe` / `explorer.exe` icons into `public/icons/windows-real/winxp/` at 16/32/48px, wire `public/icons/windows-real/apps/manifest.json` into the Start Menu and desktop icon loader, load a real Win7 user tile BMP over the Start Menu top border, and remove 2-line descriptions from Win7 Start Menu items.

#### 7. Missing edition sound schemes (Windows XP and ME play Windows 2000 startup sound)
- **Evidence:** `/tmp/vibeos-interactive-parity-sweep.json` (`2a-edition-boot-chimes` FAIL), `src/dom/vibebox/winSystemAudio.ts:161-215`, `public/sounds/windows-real/`.
- **Discrepancies:**
  - `winxp` (`winSystemAudio.ts:183`) is aliased directly to `WIN2K_SCHEME`, playing `/sounds/windows-real/win2k/logon.wav` instead of `Windows XP Startup.wav` and `Windows XP Shutdown.wav`.
  - `winme` (`winSystemAudio.ts:161-167`) also plays `win2k/logon.wav` and `win2k/logoff.wav`.
  - `public/sounds/windows-real/` has no `winxp/`, `winme/`, `win81/`, or `win10/` directories at all. `win95/` has only 1 file (`startup.wav`, falling back to `win31/` and `win98/` for all other events); `winnt4/` has only 2 files (`logon.wav`, `logoff.wav`).
- **Fix:** Extract authentic `.wav` schemes from Windows XP, ME, 95, NT 4.0, 8.1, and 10 media directories into `public/sounds/windows-real/<edition>/`, update `public/sounds/windows-real/manifest.json`, and map each edition to its own scheme in `winSystemAudio.ts`.

#### 8. Wrong desktop colors, missing edition wallpapers, and anachronistic desktop icons
- **Visual evidence:** `/tmp/windows-all-editions-collage.png`, `rust/crates/vibe-box/src/native_win_engine.rs:25525-25557`.
- **Discrepancies:**
  - **Windows 2000 default desktop color:** `native_win_engine.rs:25535` sets `WindowsEdition::Win2000` to `Rgba8::new(85, 170, 170, 255)` (`#55AAAA`, light teal) instead of real Windows 2000's `COLOR_DESKTOP` `#3A6EA5` (`rgb(58, 110, 165)`).
  - **Windows 98 SE wallpaper:** Collage metadata claims `WP: Clouds`, but `public/icons/windows-real/wallpapers/` has no `Clouds.bmp` (only 5 wallpapers total: `winxp-bliss.jpg`, `win7-img0.jpg`, `win81-img0.jpg`, `win10-img0.jpg`, `win11-img0.jpg`), so Win98 falls back to solid `#008080`.
  - **Anachronistic default desktop icons:** Windows 95 shows `My Documents` (not present on Win95 RTM/OSR2); Windows 98 SE omits `Network Neighborhood`, `Outlook Express`, and the Quick Launch taskbar strip; Windows 7/8.1/10/11 show custom `Command Prompt` and `Notepad` shortcuts on the desktop (real clean installs show only `Recycle Bin`).
- **Fix:** Set `WindowsEdition::Win2000` desktop color to `Rgba8::new(58, 110, 165, 255)`, extract `Clouds.bmp` (Win98) and classic tiled BMPs (`winlogo.bmp`, `tartan.bmp`, `rivets.bmp` for Win3.1), and align default desktop icon lists per edition.

#### 9. PE/NE resource loader gaps (`RT_CURSOR`, `RT_VERSION`, `RT_FONT`, PNG icons, 16x16 icon selection)
- **Code references:** `src/nt/x86hle/resources.ts:9-22, 915-1135`.
- **Discrepancies:**
  1. `ResourceTable.loadIcon()` (`resources.ts:1107-1115`) explicitly skips all PNG-compressed Vista+ icons (`0x89 'P' 'N' 'G'`), breaking icon rendering for Vista/Win7/8/10/11 PEs.
  2. `loadIcon()` (`resources.ts:1093-1101`) hardcodes 32x32 preference and accepts no `(cx, cy)` target size, so 16x16 caption/tray/listview icons downscale 32x32 bitmaps instead of selecting the native 16x16 `RT_ICON`.
  3. Constants `RT_CURSOR` (1), `RT_FONTDIR` (7), `RT_FONT` (8), and `RT_VERSION` (16) are declared at lines 9-22, but `ResourceTable` implements no `loadCursor()` (`RT_GROUP_CURSOR` = 12), `loadFont()`, `loadVersionInfo()`, or `RT_MANIFEST` / `RT_RCDATA` decoders.
  4. `resources.ts` only parses 32-bit PE `.rsrc` directories, not 16-bit NE resource tables for Win3.1/Win16 apps.
- **Fix:** Add PNG icon decoding in `loadIcon()`, add `(cx, cy)` size matching to `loadIcon()`, implement `loadCursor()` (with hotspot extraction), `loadVersionInfo()`, and `loadFont()`, and wire 16-bit NE resource table lookup for Win16 executables.

---

### Medium (P2)

#### 10. Missing cursor sets for Win3.1, Win95, Win98, and WinME
- **Code & asset references:** `src/dom/vibebox/vibeNativeWinSession.ts:45` (`WinCursorEraSet = 'nt4' | 'win2k' | 'xp' | 'win7' | 'win81' | 'win10' | 'win11'`), `public/vibedos-boot/cursors-*`.
- **Discrepancy:** No extracted cursor directories exist for `win31`, `win95`, `win98`, or `winme` (they fall back to `cursors-nt4` or `cursors-win2k`). Also `src/dom/vibebox/windowsCursorFile.ts:33-34` notes that XOR-inverted monochrome cursors (`IDC_IBEAM`, `IDC_CROSS`) are drawn solid black instead of inverting against dark backgrounds, making I-beam cursors invisible over dark terminals or dark-mode edit controls.
- **Fix:** Extract `cursors-win31` and `cursors-win9x` (from `user.exe` / `user32.dll`), and add a 1px white outline around inverted monochrome `IDC_IBEAM` / `IDC_CROSS` cursors so they remain legible on dark surfaces.

#### 11. Incomplete catalog exposure and invented UI copy in ported Rust code
- **Evidence:** `/tmp/vibeos-interactive-parity-sweep.json` (`5a-no-invented-recent-images` FAIL, `5b-full-catalog-exposure` FAIL).
- **Discrepancies:**
  - `rust/crates/vibe-win/src/ported/display_personalization/render.rs:2330` renders an invented `"Recent images"` section that does not exist in real Windows Personalization.
  - `rust/crates/vibe-wasm/src/native_win.rs` is missing catalog exposure for `services` (`services.msc`); `rust/crates/vibe-box/src/native_win_engine.rs` is missing `notepad++`, `audacity`, `services`, `diskmgmt`, `winmine`, and `freecell`.
  - `rust/crates/vibe-win/src/ported/taskmgr/editions.rs:159` uses ASCII `"[A]"` placeholders for Win10/11 sidebar icons instead of Segoe MDL2 / Fluent icon glyphs.
- **Fix:** Remove the invented `"Recent images"` block from `display_personalization/render.rs`, expose the 6 missing catalog apps in `native_win_engine.rs` and `services` in `native_win.rs`, and render real MDL2/Fluent glyphs in `taskmgr/editions.rs`.

#### 12. Minor Explorer and Win7 Aero chrome discrepancies
- **Visual evidence:** `/tmp/aero7-parity-desktop.png`, `/tmp/aero7-parity-explorer.png`, `/tmp/win2k-explorer-compare.png`.
- **Discrepancies:**
  - Windows 7 Start Orb is clipped vertically inside the 40px taskbar instead of protruding cleanly with the 54x54 3-state `explorer.exe` bitmap 6801.
  - Windows 7 Explorer lacks vertical scrollbars in both the navigation pane and file list, omits breadcrumb chevron separators and the refresh/stop button in the address bar, omits `Videos` and `Music` under Libraries, and shows truncated static text in the bottom details pane.
  - `src/nt/x86hle/explorerDlls.ts:1701, 1709` stubs `SHRegOpenKeyA/W` and `SHRegQueryValueExA/W` to always return `ERROR_FILE_NOT_FOUND (2)`, preventing real Explorer/shell extensions from reading shell settings from the registry.
- **Fix:** Blit the real 54x54 Start Orb sprite with overflow, add scrollbars and breadcrumb chevrons to Win7 Explorer, and delegate `SHRegOpenKey*` / `SHRegQueryValueEx*` in `explorerDlls.ts` to the existing `advapi32.dll` registry implementation.

---

## Missing asset checklist

| Category | Missing assets | Target path |
| --- | --- | --- |
| Fonts (browser/WASM) | `segmdl2.ttf`, `SegoeIcons.ttf` (already in `~/.cache/vibebox/fonts/`) | `public/fonts/win/` |
| Fonts (all builds) | `sserife.fon`, `vgafix.fon`, `vgasys.fon`, `dosapp.fon`, `trebuc.ttf`, `trebucbd.ttf`, `framd.ttf`, `framdit.ttf`, `seguisb.ttf`, `segoeuiz.ttf`, `cour.ttf`, `arial.ttf`, `times.ttf` | `public/fonts/win/` |
| Wallpapers | Real `Bliss.bmp` (replacing misnamed `winxp-bliss.jpg`), Win98 `Clouds.bmp`, Win3.1 tiled BMPs (`winlogo.bmp`, `tartan.bmp`, `rivets.bmp`) | `public/icons/windows-real/wallpapers/` |
| MSStyles (WinXP Luna) | Caption bar, min/max/restore/close/help button strips, frame borders, taskbar background, Start button 3-state strip, tray background, Start panel panes | `public/icons/windows-real/msstyles/winxp/` |
| Icons (WinXP) | `outlook-express.png`, `my-documents.png`, `my-pictures.png`, `my-music.png`, `my-recent-documents.png`, `printers-faxes.png`, `search.png`, `log-off.png`, `turn-off.png`, `add-remove-programs.png`, `shared-documents.png`, `user-tile.png` (16/32/48px) | `public/icons/windows-real/winxp/` |
| Icons (shared apps) | 598 extracted PNGs already on disk under `apps/`, currently unread | Wire `public/icons/windows-real/apps/manifest.json` |
| Sounds | `winxp/` (startup, shutdown, logon, logoff, ding, chord, notify, error, exclamation, recycle), `winme/`, `win81/`, `win10/`, remaining `win95/` and `winnt4/` events | `public/sounds/windows-real/` |
| Cursors | `cursors-win31/`, `cursors-win9x/` | `public/vibedos-boot/` |
