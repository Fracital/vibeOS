"""Fifth parallel workflow tackling the 3 missing runtime/visual pieces simultaneously:
  1. Per-edition uxtheme.dll 9-slice & control skinning engine (rust/crates/vibe-win/src/recomp/uxtheme.rs)
  2. Real .msstyles 9-slice bitmap extractor (tooling/extract-msstyles-parts.mjs)
  3. Side-by-side Real-Windows vs vibeDOS App Diff Harness (tooling/paired-app-diff.mjs)

Zero file overlap with Workflows 1, 2, 3, or 4.
"""

SCHEMA = {
    "type": "object",
    "properties": {
        "files_created": {"type": "array", "items": {"type": "string"}},
        "verification": {"type": "string"},
        "summary": {"type": "string"},
    },
    "required": ["files_created", "verification", "summary"],
}

JOBS = [
    (
        "Build recomp::uxtheme 9-Slice & Control Skinning Engine",
        """Build the per-edition `uxtheme.dll` 9-slice & Win32 control skinning engine at `rust/crates/vibe-win/src/recomp/uxtheme.rs`.

SCOPE: Create ONLY `rust/crates/vibe-win/src/recomp/uxtheme.rs` (do NOT edit `recomp/mod.rs` yet).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Implement `ThemeEra` (`Win31`, `Classic9x2k`, `WinXpLuna`, `Win7Aero`, `Win81Metro`, `Win10Fluent`, `Win11WinUi3`) and `ControlState` (`Normal`, `Hot`, `Pressed`, `Disabled`, `Defaulted`, `Checked`).
3. Implement `NineSliceBitmap<'a>` + `draw_9slice_rgba32` (authentic `uxtheme.dll` `SIZINGMARGINS` 9-slice scaling without corner distortion).
4. Implement authentic `draw_theme_background_rgba32` for `Button`, `Edit`, `ComboBox`, `TabItem`, `ListViewHeader`, `ListViewItem`, `CheckBox`, `RadioButton`, `GroupBox`, `ProgressBar`, `ScrollBar` across ALL 7 `ThemeEra`s, using `crate::ported::text_render` for AA TrueType labels!
5. Include unit tests covering 9-slice corner preservation and all 7 theme eras, and verify standalone with `rustc --edition 2021 --test` or `cargo test`.
6. Call `finish` with files_created, verification, and summary.""",
    ),
    (
        "Extract Real .msstyles 9-Slice Bitmap Parts",
        """Build `tooling/extract-msstyles-parts.mjs` to locate and extract real `.msstyles` (`luna.msstyles`, `aero.msstyles`) 9-slice theme bitmaps from local Windows images/caches on devbox into `public/icons/windows-real/msstyles/` + `manifest.json`.

SCOPE: Create ONLY `tooling/extract-msstyles-parts.mjs` and files under `public/icons/windows-real/msstyles/`. Do NOT edit `.rs` files.

REQUIREMENTS:
1. Search `/home/dev/.cache/vibeos-vpack/`, `/home/dev/.cache/vibebox/`, `public/icons/windows-real/`, and local Windows disk images for `luna.msstyles`, `aero.msstyles`, or already-extracted theme PNGs/BMPs (`win7-aero/*.png`, `xp-luna`, etc.).
2. Parse PE `.rsrc` (`IMAGE` / `BITMAP` / `PNG` resources) from any `.msstyles` found, or stage/verify authentic real Windows theme strips (Start button/orb, taskbar strip, caption buttons, push button 9-slices) with exact `sizingMargins` metadata in `public/icons/windows-real/msstyles/manifest.json`.
3. Zero em/en dashes, zero invented procedural graphics. Run `node tooling/extract-msstyles-parts.mjs` and report exact extracted parts.
4. Call `finish` with files_created, verification, and summary.""",
    ),
    (
        "Build Paired Real-Windows vs vibeDOS App Diff Harness",
        """Build `tooling/paired-app-diff.mjs` to generate automated side-by-side PNG comparisons (Real Windows reference | vibeDOS Native | Red Pixel-Diff Heatmap) + SSIM %, MAE %, and contrast/shape metrics across Windows editions & core apps.

SCOPE: Create ONLY `tooling/paired-app-diff.mjs` (writes output PNGs/JSON to `/tmp/paired-app-diffs/`). Do NOT edit `.rs` files.

REQUIREMENTS:
1. Reuse existing real-boot reference screenshots in `.parity/` or `/home/dev/.gemini/antigravity/brain/d02e8dfa-ffb7-4737-905a-0b3ab7206e65/` (`real-ref-winxp.png`, `real-ref-tiny7.png`, etc.) and live `vibebox run --engine=native` captures for `win2k`, `winxp`, `tiny7`, `tiny81`, `tiny10`, `tiny11`.
2. Compute exact per-edition SSIM %, mean absolute pixel error (MAE %), and region-by-region scores (top-left desktop icons, center desktop, bottom taskbar, Start button, tray area), and write side-by-side 3-panel PNGs (`real | vibedos | diff-heatmap`) into `/tmp/paired-app-diffs/` plus `/tmp/paired-app-diffs/report.json`.
3. Run `node tooling/paired-app-diff.mjs` and verify it executes cleanly and prints the full scorecard table!
4. Zero em/en dashes. Call `finish` with files_created, verification, and summary.""",
    ),
]

phase("Shooting Ropes on the 3 Missing Runtime/Visual Pieces (uxtheme + .msstyles + paired-app-diff)")
res = await parallel(JOBS, lambda j: agent(prompt=j[1], schema=SCHEMA, role=j[0]))
for r in res:
    log(f"DONE {r['files_created']}: {r['verification']}")
res
