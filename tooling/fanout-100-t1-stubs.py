"""100-Agent Fan-Out Track 1 (Agents 1-20): Eliminate remaining placeholder/stub subsystems in vibe-win.
Zero file overlap with Tracks 2-4. Batch size 3.
"""

TARGETS = [
    ("boot_runtimes/rpc_userenv_wts_power.rs", "Replace placeholder UserEnv/WTS/Power stubs with real Darcy Reed profile paths, WTSQuerySessionInformation, and PowerScheme state + unit tests"),
    ("boot_runtimes/mod.rs", "Replace boot runtime stubs with real NT service boot ordering (smss -> csrss -> winlogon -> services -> explorer) + unit tests"),
    ("wininet/rpc.rs", "Replace WinInet/WinHTTP RPC stubs with real HTTP request/response header parsing & cache state + unit tests"),
    ("pe_native_loader/mod.rs", "Replace PE loader stubs with real TLS callback dispatch, delayed import resolution, and manifest activation context + unit tests"),
    ("msi_ucrt/msi_sql.rs", "Replace MSI SQL stubs with real Property/File/Directory/Shortcut table queries for .msi installers + unit tests"),
    ("recomp/gaps/winmm_sound_schemes_synth.rs", "Replace synth stubs with real manifest-backed .wav sound scheme lookup matching public/sounds/windows-real/manifest.json + unit tests"),
    ("native_win_host/mod.rs", "Replace placeholder window/dialog host stubs with real RecompAppInstance dispatch and monotonic HWND tracking + unit tests"),
    ("open_shell_compat.rs", "Replace Open-Shell stubs with real skin metrics, hover transitions, and live search filtering + unit tests"),
    ("start_menu_parity_all_editions.rs", "Replace placeholder Start Menu items with real 11-edition pinned apps, jump lists, and animations + unit tests"),
    ("inbox_editors/notepad_wordpad.rs", "Replace editor stubs with real Find/Replace, Go To Line, Word Wrap, Font selection, and RTF formatting + unit tests"),
    ("exe_hwnd_draw_parity.rs", "Replace placeholder HWND parity stubs with strict monotonic HWND assertions matching replays/index.json + unit tests"),
    ("win_draw_calls/executor.rs", "Replace GDI draw-call executor stubs with real SelectClipRgn clipping, ROP2/ROP3 blits, and hatched brushes + unit tests"),
    ("ported/start_menu_exact/animations.rs", "Replace Start Menu animation stubs with authentic per-edition cubic-bezier slide/fade curves (Win95 instant, XP fade, Win7 glass fade, Win10/11 Fluent slide-up) + unit tests"),
    ("recomp/gaps/advapi32_reg_security.rs", "Deepen HKCU/HKLM registry persistence and ACL checks for user settings and themes + unit tests"),
    ("recomp/gaps/shell32_shlwapi_core.rs", "Deepen SHGetFolderPathW (Darcy Reed profile), ShellExecuteExW, and Recycle Bin metadata + unit tests"),
    ("recomp/gaps/comctl32_controls.rs", "Add real SysListView32 column drag-resize, SysTreeView32 dotted hierarchy lines, and msctls_trackbar32 tick marks + unit tests"),
    ("recomp/gaps/win32_clipboard_multiformat.rs", "Verify and harden CF_UNICODETEXT, CF_DIB, CF_HDROP, and CF_HTML round-trip clipboard ops + unit tests"),
    ("recomp/gaps/win32_keyboard_ime.rs", "Add real dead-key composition, AltGr handling, CapsLock LED state, and CJK composition popup rendering + unit tests"),
    ("recomp/subsystems/print_spooler.rs", "Add real Print Queue management and PDF/XPS print-to-file output buffer + unit tests"),
    ("recomp/subsystems/win_update.rs", "Wire real Windows Update check/download/install state machine and history entries + unit tests"),
]

SCHEMA = {
    "type": "object",
    "properties": {
        "file": {"type": "string"},
        "stubs_replaced": {"type": "integer"},
        "tests_passed": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["file", "stubs_replaced", "tests_passed", "summary"],
}


def make_agent(item):
    rel, task = item
    path = f"rust/crates/vibe-win/src/{rel}"
    prompt = f"""Eliminate remaining placeholder/stub code in `{path}`.

SCOPE: Edit ONLY `{path}` (do NOT touch any other files).

GOAL: {task}

REQUIREMENTS:
1. Read `{path}` first, preserve 100% public API compatibility so downstream crates (`vibe-wasm`, `vibe-box`) keep compiling with 0 errors.
2. Replace placeholder/stub/hardcoded/fake blocks with real, authentic Windows behavior.
3. Keep `#![forbid(unsafe_code)]`, zero compiler warnings, zero em/en dashes, zero `wave N` tags.
4. Run targeted unit tests (or `rustc --test` if sibling edits are concurrent) to verify 0 warnings and all tests pass.
5. Call `finish`."""
    return agent(prompt=prompt, schema=SCHEMA, role=f"T1 Stubs: {rel}")


phase("Track 1 (20 Agents): Eliminate Placeholder/Stub Subsystems in vibe-win (Batch Size 3)")
results = []
for i in range(0, len(TARGETS), 3):
    batch = TARGETS[i : i + 3]
    log(f"T1 Batch {i // 3 + 1}: {[x[0] for x in batch]}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['file']}: stubs={r['stubs_replaced']} tests={r['tests_passed']}")
results
