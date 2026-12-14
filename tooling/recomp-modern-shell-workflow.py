"""Fourth parallel PE-to-Rust reassembly workflow covering modern Win7/10/11 Explorer & TaskMgr
plus 6 core third-party catalog PE apps (Notepad++, Dev-C++, IDA Free, WinRAR, Everything, Foxit).

Zero file overlap with Workflows 1, 2, or 3. Runs 6 parallel agents per batch.
"""

TARGETS = [
    {"app": "explorer", "edition": "win7", "exe": "explorer.exe (Win7 Aero)"},
    {"app": "explorer", "edition": "win10", "exe": "explorer.exe (Win10 Ribbon)"},
    {"app": "explorer", "edition": "win11", "exe": "explorer.exe (Win11 WinUI3 Tabs)"},
    {"app": "taskmgr", "edition": "win7", "exe": "taskmgr.exe (Win7 6-tab Aero)"},
    {"app": "taskmgr", "edition": "win10", "exe": "Taskmgr.exe (Win10 7-tab Heatmap)"},
    {"app": "taskmgr", "edition": "win11", "exe": "Taskmgr.exe (Win11 WinUI3 Mica)"},
    {"app": "thirdparty", "edition": "notepadpp", "exe": "notepad++.exe"},
    {"app": "thirdparty", "edition": "devcpp", "exe": "devcpp.exe"},
    {"app": "thirdparty", "edition": "idafree", "exe": "idag.exe"},
    {"app": "thirdparty", "edition": "winrar", "exe": "WinRAR.exe"},
    {"app": "thirdparty", "edition": "everything", "exe": "Everything.exe"},
    {"app": "thirdparty", "edition": "foxit", "exe": "Foxit Reader.exe"},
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
    exe = t["exe"]
    out_file = f"rust/crates/vibe-win/src/recomp/{app}/{ed}.rs"
    prompt = f"""Reassemble `{exe}` into `#![forbid(unsafe_code)]` Rust at `{out_file}`.

SCOPE: Edit ONLY `{out_file}` (do NOT edit other modules or `recomp/mod.rs`).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Embed authentic `RecompDialogSpec`s (exact DLU rects, control IDs, styles, classes, text), `RecompMenuItem` trees, and `RecompAccel` entries matching `{exe}`'s real Win32 UI!
3. Implement a live `*Recomp` state machine driving `crate::recomp::RecompDialogTree::from_spec` in exact HWND order, real `WM_COMMAND` / `WM_NOTIFY` / `WM_SIZE` dispatch, and `render_rgba32`.
4. Include thorough unit tests verifying dialog/control/menu/accel counts, exact HWND creation order, and live command dispatch.
5. Call `finish` with module_path, dialogs, menus, tests_passed, and summary."""
    return agent(prompt=prompt, schema=RESULT_SCHEMA, role=f"Recomp {app}/{ed}")


phase("Modern Shell (Win7/10/11 Explorer & TaskMgr) + 3rd-Party Catalog PE Reassembly (Batch Size 6)")
results = []
for i in range(0, len(TARGETS), BATCH_SIZE):
    batch = TARGETS[i : i + BATCH_SIZE]
    labels = [f"{t['app']}/{t['edition']}" for t in batch]
    log(f"Batch {i // BATCH_SIZE + 1}: {labels}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['module_path']}: dlgs={r['dialogs']} menus={r['menus']} tests={r['tests_passed']}")

log(f"Completed {len(results)} modern shell & 3rd-party reassemblies.")
results
