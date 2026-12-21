"""Workflow A: Live Runtime Wiring (uxtheme + .msstyles 9-slice + comdlg32 + Win7/2K SSIM push).

4 completely disjoint files:
  A1: rust/crates/vibe-win/src/recomp/mod.rs
  A2: rust/crates/vibe-wasm/src/native_win.rs
  A3: rust/crates/vibe-box/src/native_win_engine.rs
  A4: src/dom/vibebox/vibeNativeWinSession.ts
"""

SCHEMA = {
    "type": "object",
    "properties": {
        "file": {"type": "string"},
        "verification": {"type": "string"},
        "summary": {"type": "string"},
    },
    "required": ["file", "verification", "summary"],
}

JOBS = [
    (
        "Live Wire A1: recomp::mod.rs themed renderer & registry",
        """Upgrade `rust/crates/vibe-win/src/recomp/mod.rs` to wire `uxtheme::draw_theme_background_rgba32` directly into `RecompDialogTree`.

SCOPE: Edit ONLY `rust/crates/vibe-win/src/recomp/mod.rs`.

REQUIREMENTS:
1. Add `pub fn render_rgba32_themed(&self, width: u32, height: u32, era: uxtheme::ThemeEra) -> Vec<u8>` on `RecompDialogTree` so every `BUTTON`, `EDIT`, `COMBOBOX`, `SysTabControl32`, `SysListView32`, `SysTreeView32`, `STATIC`, `SCROLLBAR`, and `msctls_progress32` child HWND renders with authentic per-edition `uxtheme::draw_theme_background_rgba32` + `uxtheme::draw_theme_text_rgba32` (Win 3.1 -> Win 11)!
2. Keep existing `render_rgba32` intact (zero breaking changes to any existing test!).
3. Add `pub fn era_from_edition_id(edition_id: u32) -> uxtheme::ThemeEra` helper.
4. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
5. Verify with `cd rust && CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target cargo test -p vibe-win --lib recomp::uxtheme -- --quiet`.
6. Call `finish`.""",
    ),
    (
        "Live Wire A2: vibe-wasm .msstyles 9-slice & comdlg32 Open/Save",
        """Upgrade `rust/crates/vibe-wasm/src/native_win.rs` to support real `.msstyles` 9-slice bitmap parts and live `comdlg32` Open/Save/Font dialogs + `recomp::applets` launch support.

SCOPE: Edit ONLY `rust/crates/vibe-wasm/src/native_win.rs`.

REQUIREMENTS:
1. Add `msstyles_parts: HashMap<u32, (u32, u32, [u16; 4], Vec<u8>)>` on `NativeWinWasm` and export `#[unsafe(no_mangle)] pub unsafe extern "C" fn vibe_native_win_set_msstyles_part_rgba(h: *mut NativeWinWasm, part_id: u32, ptr: *const u8, w: u32, h_px: u32, ml: u16, mr: u16, mt: u16, mb: u16) -> i32`, using `vibe_win::recomp::uxtheme::{NineSliceBitmap, SizingMargins, draw_9slice_rgba32}` to blit uploaded `.msstyles` 9-slice strips (e.g. taskbar strip, Start button, push buttons) when uploaded!
2. Wire `vibe_win::recomp::gaps::comdlg32_file_open_save` into `NativeWinWasm` so Notepad/WordPad/Paint `File -> Open...` and `File -> Save As...` open a real modal Explorer Open/Save File Dialog (`NEWFILEOPENORD`) rendered via `render_rgba32`!
3. Zero warnings, zero em/en dashes, zero `wave N` tags.
4. Verify with `cd rust && CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target cargo test -p vibe-wasm --lib native_win`.
5. Call `finish`.""",
    ),
    (
        "Live Wire A3: vibe-box Win7 & Win2K SSIM Push + uxtheme",
        """Inspect `/tmp/paired-app-diffs/report.json`, `/tmp/paired-app-diffs/tiny7-paired.png`, and `/tmp/paired-app-diffs/win2k-paired.png` and push Win 7 SSIM (currently 49.2%) and Win 2K SSIM (currently 66.1%) sharply higher in `rust/crates/vibe-box/src/native_win_engine.rs`!

SCOPE: Edit ONLY `rust/crates/vibe-box/src/native_win_engine.rs`.

REQUIREMENTS:
1. Read `/tmp/paired-app-diffs/report.json` to see which exact regions (`topLeftIcons`, `centerDesktop`, `bottomTaskbar`, `startButton`, `trayArea`) have the lowest SSIM / highest MAE on `tiny7` and `win2k`, and inspect the paired PNGs with `read_file`.
2. Fix the top concrete visual mismatches causing pixel divergence on Win 7 (e.g. taskbar height/tint/blur/gloss, Start orb size/position, desktop icon layout/labels, tray clock/icons) and Win 2K (desktop color `#3A6EA5`, classic taskbar/Start button/tray/desktop icon placement).
3. Zero new warnings, zero em/en dashes, zero `wave N` tags.
4. Verify with `cd rust && CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target cargo check -p vibe-box` AND `node tooling/port-pipeline/verify-port.mjs` (0 Anti-Fake-Shortcut findings!).
5. Call `finish`.""",
    ),
    (
        "Live Wire A4: vibeNativeWinSession.ts .msstyles 9-slice upload & multi-size PE icons",
        """Upgrade `src/dom/vibebox/vibeNativeWinSession.ts` to upload extracted `.msstyles` 9-slice parts (`public/icons/windows-real/msstyles/manifest.json`) to `vibe-wasm` via `vibe_native_win_set_msstyles_part_rgba` and use native multi-size PE app icons (`public/icons/windows-real/apps/`).

SCOPE: Edit ONLY `src/dom/vibebox/vibeNativeWinSession.ts`.

REQUIREMENTS:
1. Add optional export `vibe_native_win_set_msstyles_part_rgba?(handle: number, partId: number, ptr: number, width: number, height: number, ml: number, mr: number, mt: number, mb: number): number;` to `NativeWinWasmExports`.
2. Load `/icons/windows-real/msstyles/manifest.json` (graceful no-op if absent or export missing) and upload the active edition's key 9-slice parts (taskbar strip, Start button, push button) with their exact `sizingMargins` `[left, right, top, bottom]`!
3. Zero em/en dashes. Verify with `npx tsc --project tsconfig.dom.json --noEmit` (0 errors).
4. Call `finish`.""",
    ),
]

phase("Workflow A: Live Runtime Wiring (uxtheme + .msstyles 9-slice + comdlg32 + Win7/2K SSIM Push)")
res = await parallel(JOBS, lambda j: agent(prompt=j[1], schema=SCHEMA, role=j[0]))
for r in res:
    log(f"DONE {r['file']}: {r['verification']}")
res
