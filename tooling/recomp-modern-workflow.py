"""Third parallel PE-to-Rust reassembly workflow covering modern Win7/10/11 Notepad, CMD,
PowerShell, SnippingTool, WinVer, and Win2K Internet Explorer.

Zero file overlap with tooling/recomp-workflow.py or tooling/recomp-catalog-workflow.py.
"""

TARGETS = [
    {"app": "notepad", "edition": "win7", "slug": "win7-notepad_win7", "exe": "notepad.exe"},
    {"app": "notepad", "edition": "win10", "slug": "win10-notepad_win10", "exe": "notepad.exe"},
    {"app": "notepad", "edition": "win11", "slug": "win11-notepad_win11", "exe": "notepad.exe"},
    {"app": "cmd", "edition": "winxp", "slug": "winxp-cmd_winxp", "exe": "cmd.exe"},
    {"app": "cmd", "edition": "win7", "slug": "win7-cmd_win7", "exe": "cmd.exe"},
    {"app": "cmd", "edition": "win10", "slug": "win10-cmd_win10", "exe": "cmd.exe"},
    {"app": "cmd", "edition": "win11", "slug": "win11-cmd_win11", "exe": "cmd.exe"},
    {"app": "powershell", "edition": "win11", "slug": "win11-powershell_win11", "exe": "powershell.exe"},
    {"app": "applets", "edition": "win7_snippingtool", "slug": "win7-snippingtool_win7", "exe": "SnippingTool.exe"},
    {"app": "applets", "edition": "winxp_winver", "slug": "winxp-winver_winxp", "exe": "winver.exe"},
    {"app": "iexplore", "edition": "win2k", "slug": None, "exe": "iexplore.exe"},
    {"app": "shell32", "edition": "win32_trace", "slug": None, "exe": "shell32.dll"},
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
    if app == "shell32":
        prompt = f"""Build the Win32 API Call-Trace & Shape Accuracy Verifier in `{out_file}`.

SCOPE: Edit ONLY `{out_file}` (do NOT edit other modules or `recomp/mod.rs`).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Implement `Win32CallRecorder` logging exact Win32 API call sequences (`CreateWindowExW`, `CreateDialogIndirectParamW`, `MapDialogRect`, `SetDlgItemTextW`, `SendMessageW`, `DrawTextW`, `FillRect`, `DrawEdge`, `BitBlt`, `ImageList_DrawEx`, `DrawThemeBackgroundEx`) plus `ShapeDiffReport` comparing rendered `PxRect` bounds against real `MapDialogRect` PE bounds!
3. Include unit tests verifying call-order diffing, HWND allocation-order verification, and 0-px shape error scoring.
4. Call `finish` with module_path, dialogs=0, menus=0, tests_passed, and summary."""
    elif app == "iexplore":
        prompt = f"""Reassemble Windows 2000 Internet Explorer 5/6 (`iexplore.exe` / `shdocvw.dll` / `browseui.dll`) in `{out_file}`.

SCOPE: Edit ONLY `{out_file}` (do NOT edit other modules or `recomp/mod.rs`).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Embed authentic IE 5/6 `RecompDialogSpec`s (Open URL, Internet Options, Find on Page), exact `RT_MENU` (`&File`, `&Edit`, `&View`, `F&avorites`, `&Tools`, `&Help`), exact `RT_ACCELERATOR` table, and `Win2kIeRecomp` driving `RecompDialogTree` + `CTravelLog` Back/Forward/Stop/Refresh/Home!
3. Include unit tests verifying dialog/menu/accel counts, HWND order, and navigation commands.
4. Call `finish` with module_path, dialogs, menus, tests_passed, and summary."""
    else:
        prompt = f"""Reassemble real Windows PE binary `/tmp/recomp-pe/{slug}/{exe}` using its extracted
metadata `/tmp/recomp-pe/{slug}.rsrc.json` and IDA Pro MCP (`ida-pro-mcp`) into `{out_file}`.

SCOPE: Edit ONLY `{out_file}` (do NOT edit other modules or `recomp/mod.rs`).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Inspect `/tmp/recomp-pe/{slug}.rsrc.json` (and use `ida-pro-mcp` `idb_open` on `/tmp/recomp-pe/{slug}/{exe}` to inspect `WinMain`/`wmain`, imports, dialog/command IDs, or CLI command dispatch!).
3. For GUI apps (`notepad`, `SnippingTool`, `winver`): embed authentic `RecompDialogSpec`s, `RecompMenuItem` trees, and `RecompAccel` entries, plus a live `*Recomp` state machine driving `crate::recomp::RecompDialogTree` and `WM_COMMAND`.
4. For CLI apps (`cmd`, `powershell`): reassemble the authentic edition's command table, version banner (`ver` / `$PSVersionTable`), built-in command handlers (`dir`, `set`, `echo`, `if`, `for`, `cd`, `type`, `ver`, `vol`, `exit`, pipes/redirection), and differential stdout/exit-code unit tests!
5. Call `finish` with module_path, dialogs, menus, tests_passed, and summary."""
    return agent(prompt=prompt, schema=RESULT_SCHEMA, role=f"Recomp {app}/{ed}")


phase("Modern Win7/10/11 & Core CLI/IE/Trace PE-to-Rust Reassembly Fan-Out (Batch Size 6)")
results = []
for i in range(0, len(TARGETS), BATCH_SIZE):
    batch = TARGETS[i : i + BATCH_SIZE]
    labels = [f"{t['app']}/{t['edition']}" for t in batch]
    log(f"Batch {i // BATCH_SIZE + 1}: {labels}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['module_path']}: dlgs={r['dialogs']} menus={r['menus']} tests={r['tests_passed']}")

log(f"Completed {len(results)} modern/CLI PE-to-Rust reassemblies.")
results
