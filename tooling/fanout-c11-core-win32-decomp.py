"""12-Agent C11-First -> 1:1 Rust Core Win32 Binaries, Shell DLLs & Authentic Edge Fluent Redesign Fan-Out.
Zero file overlap with Tracks 2-3, UWP C->Rust, Emulator Optimizer, ms_terminal, explorer/dwm, uxtheme, or box86_parity.
Batch size 4.
"""

TARGETS = [
    ("calc_xp_c", "calc.exe (NT 5.1)", "Exact calc.exe arithmetic/scientific/memory/stat state machine + exact DLU layout math"),
    ("notepad_xp_c", "notepad.exe (NT 5.1)", "Exact NPWndProc, Find/Replace, GoTo line, WordWrap, PageSetup header/footer tokens (&f, &p, &d, &t)"),
    ("mspaint_xp_c", "mspaint.exe (NT 5.1)", "Exact flood-fill scanline algorithm, Bresenham line/ellipse/rounded-rect, airbrush/eraser, selection cut/paste"),
    ("taskmgr_xp_c", "taskmgr.exe (NT 5.1)", "Exact CProcPage sorting, CPerfPage CPU/Commit ring-buffer graph math, CTaskPage EndTask, CSysTray CPU meter"),
    ("cmd_xp_c", "cmd.exe (NT 5.1)", "Exact cmd.exe tokenizer, %VAR% expansion, pipe/redirect parser, batch IF/FOR/GOTO, and built-in commands"),
    ("regedit_xp_c", "regedit.exe (NT 5.1)", "Exact .reg v4/v5 import/export serializer, REG_DWORD/REG_SZ/REG_BINARY hex editor, and key/value Find engine"),
    ("comctl32_c", "comctl32.dll", "Exact ListView column layout/sort, TreeView expand/indent math, Header divider drag, TabCtrl AdjustRect, Tooltip TTDT_INITIAL/RESHOW/AUTOPOP"),
    ("comdlg32_c", "comdlg32.dll", "Exact GetOpenFileNameW filter matching, ChooseColorW HSL<->RGB 240-scale math, ChooseFontW point->height MulDiv, PrintDlgW"),
    ("shell32_c", "shell32.dll", "Exact SHFileOperationW copy/move/delete/rename, PathCompactPathExW ellipsis truncation, SHGetFolderPathW (C:\\Users\\user), Recycle Bin $I/$R"),
    ("user32_wm_c", "user32.dll", "Exact DefWindowProcW hit-testing (HTCAPTION/HTLEFT..HTBOTTOMRIGHT), AdjustWindowRectEx, MapDialogRect, TrackPopupMenuEx flip/clamp"),
    ("gdi32_blt_c", "gdi32.dll", "Exact BitBlt ROP3 (SRCCOPY/SRCINVERT/PATCOPY/MERGECOPY/DSTINVERT), StretchBlt, AlphaBlend AC_SRC_ALPHA premul, ClearType 5-tap FIR"),
    ("edge_fluent_c", "msedge.exe (Win11 Authentic Fluent)", "Authentic Windows 11 Microsoft Edge Fluent UI (tabs merged directly inside titlebar with ZERO double titlebar, NO ugly colored C/S/T/D right-sidebar blobs, subtle scenic Bing gradient NTP, 4-color Microsoft Start logo, crisp shadowed pill search bar with magnifying glass/mic/Copilot glyphs, clean white rounded quick-link cards)"),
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
    c_out = f"recomp-c/core/{slug}.c"
    rs_out = f"rust/crates/vibe-win/src/recomp/core_c_ports/{slug}.rs"
    prompt = f"""Perform a faithful **C11-first -> 1:1 `#![forbid(unsafe_code)]` Rust port** of `{exe}` ({desc}).

SCOPE: Create ONLY `{c_out}` AND `{rs_out}` (do NOT edit any `mod.rs` or other files yet — Track 5 will wire them!).

REQUIREMENTS:
1. **C11 Reference (`{c_out}`)**:
   - Clean, self-contained C11 implementation compiling with `cc -std=c11 -Wall -Wextra -Werror -c {c_out} -o /tmp/{slug}.o && rm -f /tmp/{slug}.o` (exit 0, 0 warnings!).
   - Define exact Win32 `#define ID_*` / `#define WM_*` constants, structs, and core algorithms.
2. **1:1 Rust Port (`{rs_out}`)**:
   - `#![forbid(unsafe_code)]`, identical constants, identical math/state machines, and thorough unit tests verified via `rustc --edition=2024 --test -D warnings {rs_out} -o /tmp/{slug}_test && /tmp/{slug}_test && rm -f /tmp/{slug}_test` (0 warnings, all tests pass!).
3. Zero em/en dashes, zero `wave N` tags.
4. Call `finish`."""
    return agent(prompt=prompt, schema=SCHEMA, role=f"C11->Rust Core: {slug}")


phase("12-Agent C11 -> 1:1 Rust Core Win32 Binaries, Shell DLLs & Authentic Edge Fluent Redesign (Batch Size 4)")
results = []
for i in range(0, len(TARGETS), 4):
    batch = TARGETS[i : i + 4]
    log(f"Core C->Rust Batch {i // 4 + 1}: {[x[0] for x in batch]}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['c_path']} -> {r['rs_path']}: c_ok={r['c_compiled']} tests={r['tests_passed']}")
results
