"""Workflow C: 12 Core Windows CPLs, MMC Snap-Ins & Classic Win3.1 Shells (batch size 6).

Zero file overlap with any existing module or Workflow A/B/D.
"""

TARGETS = [
    ("appwiz_cpl", "appwiz.cpl", "Add or Remove Programs (Change/Remove, Add New Programs, Add/Remove Windows Components, Set Program Access)"),
    ("ncpa_cpl", "ncpa.cpl", "Network Connections (LAN/Wi-Fi adapters, Status, Properties TCP/IP v4 dialog, Disable/Repair)"),
    ("main_cpl", "main.cpl", "Mouse Properties (Buttons, Pointers scheme selector, Pointer Options speed/snap, Wheel, Hardware)"),
    ("intl_cpl", "intl.cpl", "Regional and Language Options (Standards & formats, Languages, Advanced code pages)"),
    ("powercfg_cpl", "powercfg.cpl", "Power Options Properties (Power Schemes, Advanced, Hibernate, UPS/Battery)"),
    ("firewall_cpl", "firewall.cpl", "Windows Firewall (General On/Off, Exceptions port/program list, Advanced)"),
    ("services_msc", "services.msc", "Services MMC Snap-In (Start/Stop/Pause/Restart, Startup Type Auto/Manual/Disabled, Dependencies)"),
    ("eventvwr_msc", "eventvwr.msc", "Event Viewer MMC Snap-In (Application/Security/System logs, Event Properties modal, Filter/Clear)"),
    ("diskmgmt_msc", "diskmgmt.msc", "Disk Management MMC Snap-In (Volume list, Disk 0 graphical partition bars, Format/Change Drive Letter)"),
    ("msconfig_exe", "msconfig.exe", "System Configuration Utility (General, BOOT.INI, Services, Startup checkboxes, Tools)"),
    ("winfile_exe", "winfile.exe", "Windows 3.1 File Manager MDI (Drive bar, split Directory Tree + File List, File/Disk/Tree/View/Options/Window/Help)"),
    ("progman_exe", "progman.exe", "Windows 3.1 Program Manager MDI (Main/Accessories/Games/StartUp group windows, New/Move/Copy/Delete/Properties, Cascade/Tile)"),
]

SCHEMA = {
    "type": "object",
    "properties": {
        "module_path": {"type": "string"},
        "dialogs": {"type": "integer"},
        "menus": {"type": "integer"},
        "tests_passed": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["module_path", "dialogs", "menus", "tests_passed", "summary"],
}


def make_agent(item):
    slug, exe, desc = item
    out = f"rust/crates/vibe-win/src/recomp/cpl/{slug}.rs"
    prompt = f"""Reassemble `{exe}` ({desc}) into `#![forbid(unsafe_code)]` Rust at `{out}`.

SCOPE: Create ONLY `{out}` (do NOT touch any `mod.rs` or other files).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Embed authentic `RecompDialogSpec`s, `RecompControlSpec`s (exact DLU rects, IDs, styles, classes, text), `RecompMenuItem` trees, and `RecompAccel` entries matching `{exe}`'s real Win32 UI.
3. Implement a live `*Recomp` state machine driving `crate::recomp::RecompDialogTree::from_spec` in exact HWND order, real `WM_COMMAND`/`WM_NOTIFY`/`WM_SIZE` dispatch, and `render_rgba32`.
4. Include thorough unit tests covering dialog/control/menu counts, HWND order, and live command dispatch.
5. Call `finish`."""
    return agent(prompt=prompt, schema=SCHEMA, role=f"Recomp CPL/MMC: {slug}")


phase("Workflow C: 12 Core Windows CPLs, MMC Snap-Ins & Win3.1 Shells (Batch Size 6)")
results = []
for i in range(0, len(TARGETS), 6):
    batch = TARGETS[i : i + 6]
    log(f"Batch {i // 6 + 1}: {[x[0] for x in batch]}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['module_path']}: dlgs={r['dialogs']} menus={r['menus']} tests={r['tests_passed']}")
results
