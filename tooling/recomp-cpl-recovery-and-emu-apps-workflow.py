"""Workflow I: 11 Remaining CPL/MMC/Win3.1 Shells + Real-Emulated App Capture Harness (batch size 6).

Zero file overlap with Workflows A, B, D, E, G, H or existing cpl/ncpa_cpl.rs.
"""

TARGETS = [
    ("cpl/appwiz_cpl", "appwiz.cpl", "Add or Remove Programs (Change/Remove, Add New Programs, Windows Components, Program Access)"),
    ("cpl/main_cpl", "main.cpl", "Mouse Properties (Buttons, Pointers scheme selector, Pointer Options speed/snap, Wheel, Hardware)"),
    ("cpl/services_msc", "services.msc", "Services MMC Snap-In (Start/Stop/Pause/Restart, Startup Type Auto/Manual/Disabled, Dependencies)"),
    ("cpl/msconfig_exe", "msconfig.exe", "System Configuration Utility (General, BOOT.INI, Services, Startup checkboxes, Tools)"),
    ("cpl/winfile_exe", "winfile.exe", "Windows 3.1 File Manager MDI (Drive bar, split Directory Tree + File List, File/Disk/Tree/View/Options/Window/Help)"),
    ("cpl/progman_exe", "progman.exe", "Windows 3.1 Program Manager MDI (Main/Accessories/Games/StartUp group windows, New/Move/Copy/Delete/Properties, Cascade/Tile)"),
    ("cpl/eventvwr_msc", "eventvwr.msc", "Event Viewer MMC Snap-In (Application/Security/System logs, Event Properties modal, Filter/Clear)"),
    ("cpl/diskmgmt_msc", "diskmgmt.msc", "Disk Management MMC Snap-In (Volume list, Disk 0 graphical partition bars, Format/Change Drive Letter)"),
    ("cpl/intl_cpl", "intl.cpl", "Regional and Language Options (Standards & formats, Languages, Advanced code pages)"),
    ("cpl/powercfg_cpl", "powercfg.cpl", "Power Options Properties (Power Schemes, Advanced, Hibernate, UPS/Battery)"),
    ("cpl/firewall_cpl", "firewall.cpl", "Windows Firewall (General On/Off, Exceptions port/program list, Advanced)"),
    ("tool/capture_emu_apps", "capture-real-emulated-apps.mjs", "Real-emulated Windows app capture & draw-call comparison harness"),
]

SCHEMA = {
    "type": "object",
    "properties": {
        "file": {"type": "string"},
        "tests_passed": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["file", "tests_passed", "summary"],
}


def make_agent(item):
    slug, exe, desc = item
    if slug == "tool/capture_emu_apps":
        out = "tooling/capture-real-emulated-apps.mjs"
        prompt = f"""Build `{out}` to launch and capture real Windows apps (`calc`, `notepad`, `taskmgr`, `mspaint`, `explorer`) via `/home/dev/.local/bin/vibebox capture-ui` / `vibebox run --engine=rust` vs `vibebox run --engine=native`, writing structured JSON + paired app PNGs to `/tmp/real-emu-apps/`!

SCOPE: Create ONLY `{out}`. Do NOT edit `.rs` files.
REQUIREMENTS:
1. Discover available presets via `vibebox list`, run fast bounded captures, compare app window geometry, control count, and SSIM against native captures, and write `/tmp/real-emu-apps/report.json`.
2. Run `node {out}` to verify exit 0. Zero em/en dashes.
3. Call `finish` with file="{out}", tests_passed=1, and summary."""
        return agent(prompt=prompt, schema=SCHEMA, role="Real-Emulated App Capture Harness")

    out = f"rust/crates/vibe-win/src/recomp/{slug}.rs"
    prompt = f"""Reassemble `{exe}` ({desc}) into `#![forbid(unsafe_code)]` Rust at `{out}`.

SCOPE: Create ONLY `{out}` (do NOT touch any `mod.rs` or other files).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Embed authentic `RecompDialogSpec`s, `RecompControlSpec`s (exact DLU rects, IDs, styles, classes, text), `RecompMenuItem` trees, and `RecompAccel` entries matching `{exe}`'s real Win32 UI.
3. Implement a live `*Recomp` state machine driving `crate::recomp::RecompDialogTree::from_spec` in exact HWND order, real `WM_COMMAND`/`WM_NOTIFY`/`WM_SIZE` dispatch, and `render_rgba32`.
4. Include thorough unit tests covering dialog/control/menu counts, HWND order, and live command dispatch.
5. Call `finish` with file="{out}", tests_passed, and summary."""
    return agent(prompt=prompt, schema=SCHEMA, role=f"Recomp {slug}")


phase("Workflow I: 11 CPL/MMC/Win3.1 Shells + Real-Emulated App Capture Harness (Batch Size 6)")
results = []
for i in range(0, len(TARGETS), 6):
    batch = TARGETS[i : i + 6]
    log(f"Batch {i // 6 + 1}: {[x[0] for x in batch]}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['file']}: tests={r['tests_passed']}")
results
