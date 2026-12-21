"""Workflow G: Kill 26 Cross-Era Icon Duplicates + System-Wide Irregularity Auditor + Explorer Column Sorting.

Zero file overlap with Workflows A, B, D, E, or active subagents:
  G1: public/icons/windows-real/{win10,win11,win31}/*.png (replace cross-era Win7/XP duplicates with authentic Win10/Win11 PE/MUN icons + fix win31 opaque corners)
  G2: tooling/audit-all-apps-irregularities.mjs (unified ruthless irregularity auditor covering canonical taskbar icons, idle icon backgrounds, bitmap/alpha/duplicate checks & runtime_guard)
  G3: rust/crates/vibe-win/src/ported/explorer/window_chrome.rs (clickable column headers, sort_explorer_items & sort chevrons)
"""

SCHEMA = {
    "type": "object",
    "properties": {
        "files": {"type": "array", "items": {"type": "string"}},
        "verification": {"type": "string"},
        "summary": {"type": "string"},
    },
    "required": ["files", "verification", "summary"],
}

JOBS = [
    (
        "Fix G1: Replace Cross-Era Duplicate Icons in Win10/Win11 with Authentic PE/MUN Icons",
        """Fix the cross-era icon contamination caught by our bitmap audit in `public/icons/windows-real/win10/`, `public/icons/windows-real/win11/`, and `public/icons/windows-real/win31/`.

SCOPE: Edit ONLY PNG files under `public/icons/windows-real/{win10,win11,win31}/` (and `sources.json` if present in those dirs). Do NOT edit `.rs` or `.ts` files.

SPECIFIC IRREGULARITIES TO FIX:
1. Search `/home/dev/.cache/vibebox/rsrc/`, `/home/dev/.cache/vibeos-vpack/`, `/tmp/recomp-pe/`, and local Windows disk images (`tiny11-x64.img`, `tiny10-x86.img`, `imageres.dll.mun`, `shell32.dll.mun`, `explorer.exe`, `notepad.exe`, `mspaint.exe`, `cmd.exe`) for authentic Win 10 and Win 11 icons to replace cross-era duplicates:
   - `win11/{explorer,notepad,calc,mspaint,cmd}.png` (currently identical SHA-256 to 2009 `win7/*.png`!)
   - `win10/{explorer,notepad,calc,mspaint,cmd,cd-drive-16,floppy-16,hard-disk-16}.png` (currently identical to `win7` / 2001 `winxp`!)
2. Fix opaque-corner transparency on `win31/ms-dos-editor.png` and `win31/qbasic.png` if their background corners are solid non-transparent color.
3. Verify with `node tooling/audit-windows-file-coverage.mjs` (stays 100.0%) and check SHA-256 uniqueness of `win11/*.png` vs `win7/*.png` and `win10/*.png` vs `winxp/*.png`.
4. Call `finish`.""",
    ),
    (
        "Build G2: Ruthless System-Wide Irregularity Auditor (tooling/audit-all-apps-irregularities.mjs)",
        """Build `tooling/audit-all-apps-irregularities.mjs` to audit EVERY app, taskbar, and bitmap across vibeDOS for irregularities and print a loud, actionable scorecard!

SCOPE: Create ONLY `tooling/audit-all-apps-irregularities.mjs`. Do NOT edit `.rs` or `.ts` files.

REQUIREMENTS:
1. Check **Bitmap & Cross-Era Icon Irregularities** across `public/icons/windows-real/{win31..win11}` and `apps/`:
   - Corrupt PNGs, solid opaque-corner cutouts, undersized icons, >85% dark silhouettes, and cross-era SHA-256 duplicates (e.g. Win 11 reusing Win 7 icons!).
2. Check **Canonical Taskbar Icons & No Invented Icon Backgrounds**:
   - Inspect live rendered taskbar strips from `vibebox run --engine=native` (or existing `/tmp/paired-app-diffs/` captures) and verify canonical taskbar icons are present and idle/unhovered pinned taskbar buttons do NOT draw invented opaque borders/backgrounds on Win 7/10/11!
3. Check **Anti-Fake-Shortcut & Real Boot Guard**:
   - Invoke `node tooling/verify-real-boot-and-menu-cache.mjs --json` and `node tooling/port-pipeline/verify-port.mjs`, aggregating all findings into `/tmp/all-apps-irregularity-report.json`.
4. Run `node tooling/audit-all-apps-irregularities.mjs` and report its exact findings! Zero em/en dashes.
5. Call `finish`.""",
    ),
    (
        "Upgrade G3: Clickable Column Sorting & Sort Chevrons in Explorer window_chrome.rs",
        """Upgrade `rust/crates/vibe-win/src/ported/explorer/window_chrome.rs` to support clickable column header sorting (`Name`, `Date modified`, `Type`, `Size`) with authentic Windows ascending/descending sort chevrons!

SCOPE: Edit ONLY `rust/crates/vibe-win/src/ported/explorer/window_chrome.rs`.

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Add `pub column_header_rects: Vec<(usize, Rect)>` to `ExplorerHitZones` (populated during rendering for every column header in all 6 eras!).
3. Add `pub fn sort_explorer_items(items: &mut [ExplorerItem], col: usize, ascending: bool)` implementing authentic Windows Explorer sorting:
   - Folders always group together (first when ascending, last when descending, just like Windows Explorer!).
   - Col 0: case-insensitive natural Name sort.
   - Col 1: Date modified sort.
   - Col 2: Type sort.
   - Col 3: Numeric Size sort (parses `B`, `KB`, `MB`, `GB` cleanly!).
4. Add `pub fn render_explorer_window_sorted_rgba32(vm: &ExplorerViewModel<'_>, width: u32, height: u32, sort_col: usize, sort_asc: bool) -> (Vec<u8>, ExplorerHitZones)` drawing a crisp ascending/descending sort chevron (`^` / `v` triangle) on the active column header, while keeping `render_explorer_window_rgba32` calling it with `(0, true)` for 100% backward compatibility!
5. Add unit tests verifying `column_header_rects` hit-testing, folder-first sorting, numeric size sorting (`512 B < 2 KB < 1 MB`), and sort chevron rendering; verify with `cd rust && CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target cargo test -p vibe-win --lib ported::explorer::window_chrome -- --quiet`.
6. Call `finish`.""",
    ),
]

phase("Workflow G: Kill Cross-Era Icon Duplicates + System-Wide Irregularity Auditor + Explorer Column Sorting")
res = await parallel(JOBS, lambda j: agent(prompt=j[1], schema=SCHEMA, role=j[0]))
for r in res:
    log(f"DONE {r['files']}: {r['verification']}")
res
