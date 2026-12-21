"""8-Agent Interactive Program Functional & Text-Alignment Fan-Out (Batch Size 4).
Fixes Paint shapes/rubber-band/tools, Notepad, Calc, TaskMgr, CMD, WordPad/RegEdit,
Help & Support, and Start Menu text alignment across rust/crates/vibe-win/src/ported/.
Zero overlap with Tracks 2-3, UWP C->Rust, Core C->Rust, VBS2, or Emulator Optimizer.
"""

TARGETS = [
    (
        "mspaint",
        "rust/crates/vibe-win/src/ported/mspaint/",
        "Fix ALL Paint shapes & tools so they work 100% interactively: Line, Curve, Rectangle, RoundedRectangle, Ellipse, Polygon with live rubber-band drag preview on mouse-move and permanent commit on mouse-up, Outline/Fill/Both shape modes, Flood-Fill bucket, Pencil, Brush (round/square/calligraphy), Airbrush, Eraser, Eyedropper, Select cutout/move, Text tool, Undo/Redo stack (Ctrl+Z/Ctrl+Y), and crisp aligned toolbar icons/labels + unit tests.",
    ),
    (
        "notepad",
        "rust/crates/vibe-win/src/ported/notepad/",
        "Fix Notepad text baseline & caret alignment, click-to-place caret, drag selection, Ctrl+C/V/X/A/Z, Find/Replace, Go To Line, Word Wrap, and crisp menu bar & status bar vertical centering + unit tests.",
    ),
    (
        "calc",
        "rust/crates/vibe-win/src/ported/calc/",
        "Fix Calculator button hit-testing, centered button label text alignment (never off-center or clipped!), keyboard input (0-9, +-*/=, Enter, Esc, Backspace), Memory (MC/MR/MS/M+), Scientific & Programmer modes + unit tests.",
    ),
    (
        "taskmgr",
        "rust/crates/vibe-win/src/ported/taskmgr/",
        "Fix Task Manager crisp column alignment, clickable column sorting (Name, CPU, Memory, Disk), live End Task, tab switching (Processes/Performance/Networking/Users/Details/Services), and crisp vertically centered cell text + unit tests.",
    ),
    (
        "cmd",
        "rust/crates/vibe-win/src/ported/cmd/",
        "Fix Command Prompt interactive text selection, copy/paste, Up/Down command history, Tab completion, built-ins (dir/cd/type/mkdir/del/cls/ver/ipconfig/tasklist/whoami/hostname), exact monospace cell alignment & blinking cursor + unit tests.",
    ),
    (
        "wordpad_regedit",
        "rust/crates/vibe-win/src/ported/wordpad_regedit/",
        "Fix WordPad toolbar (Bold/Italic/Underline/Font/Alignment) + caret alignment AND RegEdit expandable tree + key/value editing + crisp row/column text alignment + unit tests.",
    ),
    (
        "help_support",
        "rust/crates/vibe-win/src/ported/help_support/",
        "Fix Windows Help and Support interactive search, topic navigation, Back/Forward/Home history, and crisp vertically centered text alignment across all eras + unit tests.",
    ),
    (
        "start_menu_exact",
        "rust/crates/vibe-win/src/ported/start_menu_exact/metrics.rs",
        "Fix Start Menu typography & vertical text centering in metrics.rs (and banner.rs if needed — do NOT touch animations.rs or profile_menu.rs): exact Segoe UI 9pt (12px) on Win7/8.1/10/11, Tahoma 8pt (11px) on Win2K/XP, MS Sans Serif 8pt (11px) on Win95/98, crisp centered text baselines inside every Start Menu row, exact hover highlight padding, and zero clipped labels + unit tests.",
    ),
]

SCHEMA = {
    "type": "object",
    "properties": {
        "module": {"type": "string"},
        "fixes": {"type": "integer"},
        "tests_passed": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["module", "fixes", "tests_passed", "summary"],
}


def make_agent(item):
    mod_name, scope_path, task = item
    prompt = f"""Fix interactive functionality & text alignment in `{scope_path}`.

SCOPE: Edit ONLY files inside `{scope_path}` (do NOT touch any other modules!).

GOAL: {task}

REQUIREMENTS:
1. Preserve 100% public API compatibility with `vibe-wasm` and `vibe-box`.
2. Make sure every tool/shape/button/text row works interactively end-to-end and text is vertically & horizontally aligned with exact baselines (never clipped or off-center!).
3. Keep `#![forbid(unsafe_code)]`, zero compiler warnings, zero em/en dashes, zero `wave N` tags.
4. Verify with unit tests (use `cargo test -p vibe-win --lib ported::{mod_name} -- --quiet`, or standalone `rustc --test` if sibling concurrent edits block full crate compile).
5. Call `finish`."""
    return agent(prompt=prompt, schema=SCHEMA, role=f"Interactive App Fix: {mod_name}")


phase("8-Agent Interactive Program Functional & Text-Alignment Fan-Out (Batch Size 4)")
results = []
for i in range(0, len(TARGETS), 4):
    batch = TARGETS[i : i + 4]
    log(f"Interactive Batch {i // 4 + 1}: {[x[0] for x in batch]}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['module']}: fixes={r['fixes']} tests={r['tests_passed']}")
results
