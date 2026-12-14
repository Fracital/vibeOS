"""Second parallel PE-to-Rust reassembly workflow across the remaining real Windows PE catalog.

Zero file overlap with tooling/recomp-workflow.py. Runs 6 parallel agents per batch.
"""

TARGETS = [
    {"app": "applets", "edition": "win2k_freecell", "slug": "win2k-freecell_winxp", "exe": "freecell.exe"},
    {"app": "applets", "edition": "win2k_winmine", "slug": "win2k-winmine_winxp", "exe": "winmine.exe"},
    {"app": "applets", "edition": "winxp_charmap", "slug": "winxp-charmap_winxp", "exe": "charmap.exe"},
    {"app": "applets", "edition": "winxp_clipbrd", "slug": "winxp-clipbrd_winxp", "exe": "clipbrd.exe"},
    {"app": "applets", "edition": "winxp_sndvol32", "slug": "winxp-sndvol32_winxp", "exe": "sndvol32.exe"},
    {"app": "applets", "edition": "winxp_osk", "slug": "winxp-osk_winxp", "exe": "osk.exe"},
    {"app": "applets", "edition": "winxp_mplay32", "slug": "winxp-mplay32_winxp", "exe": "mplay32.exe"},
    {"app": "applets", "edition": "winxp_mshearts", "slug": "winxp-mshearts_winxp", "exe": "mshearts.exe"},
    {"app": "applets", "edition": "winxp_spider", "slug": "winxp-spider_winxp", "exe": "spider.exe"},
    {"app": "applets", "edition": "winxp_pinball", "slug": "winxp-pinball_winxp", "exe": "PINBALL.EXE"},
    {"app": "explorer", "edition": "winme", "slug": "winme-hle-desktop", "exe": "EXPLORER.EXE"},
    {"app": "dwm", "edition": "compositor", "slug": None, "exe": "dwm.exe"},
]

BATCH_SIZE = int(args.get("batch_size", 6))

RESULT_SCHEMA = {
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


def make_agent(t):
    app = t["app"]
    ed = t["edition"]
    slug = t["slug"]
    exe = t["exe"]
    out_file = f"rust/crates/vibe-win/src/recomp/{app}/{ed}.rs"
    if slug is None:
        prompt = f"""Build the real DWM compositor Win32/DWMAPI reassembly & call-trace verification module in `{out_file}`.

SCOPE: Edit ONLY `{out_file}` (do NOT edit other modules or `recomp/mod.rs`).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Reassemble `dwm.exe` / `udwm.dll` Win32/DWMAPI call surface (`DwmEnableComposition`, `DwmExtendFrameIntoClientArea`, `DwmEnableBlurBehindWindow`, `DwmSetWindowAttribute` for Vista/7/8.1/10/11 Mica/Acrylic/CornerPreference/DarkMode, `DwmRegisterThumbnail`, `DwmUpdateThumbnailProperties`, `DwmGetWindowAttribute` extended frame bounds) with an exact `DwmApiCallLog` trace recorder and per-edition shape/geometry verifier!
3. Include unit tests verifying Vista/7 Aero glass frame extension, Win 8.1/10 flat DWM bounds, Win 11 Mica + 8px rounded corners, thumbnail registration, and API call-order logging.
4. Call `finish` with module_path, dialogs=0, menus=0, tests_passed, and summary."""
    else:
        prompt = f"""Reassemble real Windows PE binary `/tmp/recomp-pe/{slug}/{exe}` using its extracted
resource table `/tmp/recomp-pe/{slug}.rsrc.json` and IDA Pro MCP (`ida-pro-mcp`) into `{out_file}`.

SCOPE: Edit ONLY `{out_file}` (do NOT edit other modules or `recomp/mod.rs`).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Embed the EXACT `RecompDialogSpec`s, `RecompControlSpec`s (exact DLU coords, IDs, styles, classes, text),
   `RecompMenuItem` trees, and `RecompAccel` entries from `/tmp/recomp-pe/{slug}.rsrc.json`.
3. Use `ida-pro-mcp` (`idb_open` on `/tmp/recomp-pe/{slug}/{exe}`) to inspect `WinMain` and the main
   `WndProc`/`DlgProc` dispatch tables and reassemble the real command/message logic in Rust driving
   `crate::recomp::RecompDialogTree` in exact `DLGTEMPLATE` HWND order.
4. Include unit tests verifying dialog/control/menu counts, exact HWND order, and live WM_COMMAND dispatch.
5. Call `finish` with module_path, dialogs, menus, tests_passed, and summary."""
    return agent(prompt=prompt, schema=RESULT_SCHEMA, role=f"Recomp {app}/{ed}")


phase("Full Catalog PE-to-Rust Reassembly Fan-Out (Batch Size 6)")
results = []
for i in range(0, len(TARGETS), BATCH_SIZE):
    batch = TARGETS[i : i + BATCH_SIZE]
    labels = [f"{t['app']}/{t['edition']}" for t in batch]
    log(f"Batch {i // BATCH_SIZE + 1}: {labels}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['module_path']}: dlgs={r['dialogs']} menus={r['menus']} tests={r['tests_passed']}")

log(f"Completed {len(results)} catalog PE-to-Rust reassemblies.")
results
