"""Repeatable PE-to-Rust per-(app, edition) reassembly workflow for `run_workflow`.

Fans out 1 dedicated agent per (app, edition) binary extracted into /tmp/recomp-pe/,
reading its exact PE .rsrc dump (RT_DIALOG, RT_MENU, RT_STRING, RT_ACCELERATOR) and
decompiling its WndProc/DlgProc routines via IDA Pro MCP into isolated
`rust/crates/vibe-win/src/recomp/<app>/<edition>.rs` modules.
"""

TARGETS = args.get("targets") or [
    {"app": "regedit", "edition": "win2k_xp", "slug": "win2k-regedit_winxp", "exe": "regedit.exe"},
    {"app": "wordpad", "edition": "win2k", "slug": "winxp-wordpad_win2k", "exe": "wordpad.exe"},
    {"app": "wordpad", "edition": "winxp", "slug": "winxp-wordpad_winxp", "exe": "wordpad.exe"},
    {"app": "explorer", "edition": "win95", "slug": "win95-hle-desktop", "exe": "EXPLORER.EXE"},
    {"app": "explorer", "edition": "winnt4", "slug": "winnt4-hle-desktop", "exe": "explorer.exe"},
    {"app": "explorer", "edition": "win2k", "slug": "win2k-hle-desktop", "exe": "explorer.exe"},
    {"app": "explorer", "edition": "winxp", "slug": "winxp-hle-desktop", "exe": "explorer.exe"},
    {"app": "applets", "edition": "win2k_games", "slug": "win2k-sol_winxp", "exe": "sol.exe"},
    {"app": "applets", "edition": "winxp_dxdiag", "slug": "winxp-dxdiag_winxp", "exe": "dxdiag.exe"},
]

BATCH_SIZE = int(args.get("batch_size", 3))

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


def make_recomp_agent(t):
    app = t["app"]
    ed = t["edition"]
    slug = t["slug"]
    exe = t["exe"]
    out_file = f"rust/crates/vibe-win/src/recomp/{app}/{ed}.rs"
    prompt = f"""Reassemble real Windows PE binary `/tmp/recomp-pe/{slug}/{exe}` using its extracted
resource table `/tmp/recomp-pe/{slug}.rsrc.json` and IDA Pro MCP (`ida-pro-mcp`) into `{out_file}`.

SCOPE: Edit ONLY `{out_file}` (do NOT edit other modules or `recomp/mod.rs`).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero compiler warnings, zero em/en dashes, zero `wave N` tags.
2. Embed the EXACT `RecompDialogSpec`s, `RecompControlSpec`s (exact DLU coords, IDs, styles, classes, text),
   `RecompMenuItem` trees, and `RecompAccel` entries from `/tmp/recomp-pe/{slug}.rsrc.json`.
3. Use `ida-pro-mcp` (`idb_open` on `/tmp/recomp-pe/{slug}/{exe}`) to inspect `WinMain` and the main
   `WndProc`/`DlgProc` dispatch tables and reassemble the real command/message logic in Rust driving
   `crate::recomp::RecompDialogTree` in exact `DLGTEMPLATE` HWND order.
4. Include unit tests verifying dialog/control/menu counts, exact HWND order, and live WM_COMMAND dispatch.
5. Call `finish` with module_path, dialogs, menus, tests_passed, and summary."""
    return agent(prompt=prompt, schema=RESULT_SCHEMA, role=f"Recomp {app}/{ed}")


phase("Per-(app, edition) PE-to-Rust Reassembly Fan-Out")
all_results = []
for i in range(0, len(TARGETS), BATCH_SIZE):
    batch = TARGETS[i : i + BATCH_SIZE]
    batch_labels = [f"{t['app']}/{t['edition']}" for t in batch]
    log(f"Running batch {i // BATCH_SIZE + 1}: {batch_labels}")
    res = await parallel(batch, make_recomp_agent)
    all_results.extend(res)
    for r in res:
        log(f"  DONE {r['module_path']}: dlgs={r['dialogs']} menus={r['menus']} tests={r['tests_passed']}")

log(f"Completed {len(all_results)} per-(app, edition) PE-to-Rust reassemblies.")
all_results
