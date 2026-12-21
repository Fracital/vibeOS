"""UWP Apps, Complete Taskbar Settings & C-to-Rust Line-by-Line Decompilation Parity Workflow.
Zero file overlap with Tracks 1-3 or Emulator Optimizer. Batch size 5.
"""

TARGETS = [
    ("uwp_taskbar_settings", "TaskbarSettings.dll / SystemSettings.exe", "Complete Win 7/10/11 Taskbar Settings (Alignment Center/Left, Auto-hide, Lock, Small buttons, Search Box/Icon/Hidden, Task View, Widgets, Combine buttons, Badges, Tray Clock Seconds, Show Desktop sliver)"),
    ("uwp_notepad", "Notepad.exe (Win11 UWP)", "Windows 11 Tabbed UWP Notepad (Mica tabs, + new tab, unsaved dot, File/Edit/View menus, Find/Replace, Settings gear, Ln/Col/Encoding status bar)"),
    ("uwp_clock", "Time.exe (Win11 Clock)", "Windows 11 Clock UWP (Focus sessions, Timer, Alarm, Stopwatch, World clock with live tick state)"),
    ("uwp_photos", "Microsoft.Photos.exe", "Windows 11 Photos UWP (All Photos/Favorites/Folders sidebar, zoom/rotate/crop toolbar, filmstrip, EXIF info drawer)"),
    ("uwp_store", "WinStore.App.exe", "Microsoft Store UWP (Home/Apps/Gaming/Library/Downloads nav rail, featured hero banner, app cards, install queue)"),
    ("uwp_weather", "Microsoft.Msn.Weather.exe", "Windows 11 Weather UWP (Current conditions card, hourly strip, 7-day forecast, humidity/wind/UV metrics)"),
    ("uwp_sticky_notes", "Microsoft.Notes.exe", "Windows 11 Sticky Notes UWP (Multi-color sticky notes yellow/green/pink/purple/blue/charcoal, Notes list, bold/italic/list formatting)"),
    ("uwp_media_player", "Microsoft.Media.Player.exe", "Windows 11 Media Player UWP (Mica Home/Music/Video/Play Queue/Playlists sidebar, album art, transport controls, seek/volume)"),
]

SCHEMA = {
    "type": "object",
    "properties": {
        "c_path": {"type": "string"},
        "rs_path": {"type": "string"},
        "c_compiled": {"type": "boolean"},
        "tests_passed": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["c_path", "rs_path", "c_compiled", "tests_passed", "summary"],
}


def make_agent(item):
    slug, exe, desc = item
    c_out = f"recomp-c/uwp/{slug}.c"
    rs_out = f"rust/crates/vibe-win/src/recomp/modern/{slug}.rs"
    prompt = f"""Perform a faithful **C11-first -> 1:1 Rust port** of `{exe}` ({desc}).

SCOPE: Create ONLY `{c_out}` AND `{rs_out}` (do NOT edit any `mod.rs` or other files yet — Track 5 will wire them!).

REQUIREMENTS:
1. **Step 1 — C11 Reference Decompilation (`{c_out}`)**:
   - Write a clean, self-contained, zero-warning C11 reference implementation (`cc -std=c11 -Wall -Wextra -Werror -fsyntax-only {c_out}` MUST exit 0!) containing:
     - Exact Win32 / UWP control IDs (`#define ID_* ...`), dialog/layout structs, WndProc/command dispatch switch, state transitions, and layout geometry functions.
2. **Step 2 — 1:1 Line-by-Line Rust Port (`{rs_out}`)**:
   - Port `{c_out}` 1:1 into `#![forbid(unsafe_code)]` Rust with identical control IDs, identical layout math, `RecompDialogSpec` / `RecompMenuItem` / `RecompAccel`, live interactive state machine, and crisp `RecompDialogTree` / `uxtheme` RGBA32 rendering!
   - Include thorough unit tests verifying all UI controls, state transitions, hit-testing, and RGBA32 rendering.
3. Verify:
   - `cc -std=c11 -Wall -Wextra -Werror -c {c_out} -o /tmp/{slug}.o && rm -f /tmp/{slug}.o` (exit 0, 0 warnings!)
   - Zero em/en dashes, zero `wave N` tags, `#![forbid(unsafe_code)]`.
4. Call `finish`."""
    return agent(prompt=prompt, schema=SCHEMA, role=f"C->Rust UWP: {slug}")


phase("UWP Apps, Taskbar Settings & C11-to-Rust 1:1 Decompilation Parity (8 Apps + 2 Verifiers)")
results = []
for i in range(0, len(TARGETS), 4):
    batch = TARGETS[i : i + 4]
    log(f"UWP Batch {i // 4 + 1}: {[x[0] for x in batch]}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['c_path']} -> {r['rs_path']}: c_ok={r['c_compiled']} tests={r['tests_passed']}")

verifiers = [
    (
        "tooling/verify-c-to-rust-parity.mjs",
        "Create and run tooling/verify-c-to-rust-parity.mjs: compiles every recomp-c/**/*.c with `cc -std=c11 -Wall -Wextra -Werror -fsyntax-only`, parses `#define ID_*` constants from each .c file, verifies 1:1 matching constants and functions in the paired rust/crates/vibe-win/src/recomp/**/*.rs file, and writes /tmp/vibeos-tree-audit/c-to-rust-parity.json.",
    ),
    (
        "tooling/capture-settings-cpl-references.mjs",
        "Create and run tooling/capture-settings-cpl-references.mjs: captures live vibebox reference screenshots of Control Panel (win7/win10) and UWP Settings (win10/win11) into /tmp/real-settings-cpl-refs/ and writes /tmp/real-settings-cpl-refs/report.json with pixel metrics and panel coverage.",
    ),
]

V_SCHEMA = {
    "type": "object",
    "properties": {
        "script": {"type": "string"},
        "passed": {"type": "boolean"},
        "summary": {"type": "string"},
    },
    "required": ["script", "passed", "summary"],
}


def make_verifier(item):
    script, task = item
    return agent(
        prompt=f"{task}\nSCOPE: Create ONLY `{script}`. Pure Node.js, zero new deps, zero em/en dashes. Run `node {script}` and call `finish`.",
        schema=V_SCHEMA,
        role=f"Verifier: {script}",
    )


v_res = await parallel(verifiers, make_verifier)
for vr in v_res:
    log(f"  VERIFIER {vr['script']}: passed={vr['passed']}")
{"uwp_ports": results, "verifiers": v_res}
