"""100-Agent Fan-Out Track 3 (Agents 41-65): Deep real interactive features across all Windows apps, applets, CPL/MMC & 3rd-party PEs.
Zero file overlap with Tracks 1, 2, 4. Batch size 3.
"""

TARGETS = [
    ("recomp/notepad/win11.rs", "Add real Win 11 Notepad tabs (+ new tab, close tab), Find/Replace, Go To Line, Word Wrap, Ln/Col status bar, and comdlg32 Open/Save hooks + unit tests"),
    ("recomp/calc/win7.rs", "Verify and deepen Win 7 Calculator Standard/Scientific/Programmer/Statistics modes + Memory (MC/MR/MS/M+/M-) & History tape + unit tests"),
    ("recomp/modern/calc_win10_uwp.rs", "Deepen Win 10/11 UWP Calculator Hamburger nav, Programmer HEX/DEC/OCT/BIN bit-toggles, Scientific, and Date/Unit converters + unit tests"),
    ("recomp/mspaint/winxp.rs", "Add real XP Paint interactive Pencil/Brush/Flood-Fill/Eyedropper/Eraser/Line/Rect/Ellipse/Text/Zoom + Undo/Redo stack + unit tests"),
    ("recomp/modern/mspaint_win11.rs", "Add real Win 11 Paint Mica toolbar + interactive multi-layer compositing (add/delete/opacity/visibility/merge) + Dark/Light Fluent theme + unit tests"),
    ("recomp/taskmgr/win11.rs", "Deepen Win 11 Task Manager: live process list sync, End Task action, CPU/Mem/Disk sparklines, per-row vs background context menu + unit tests"),
    ("recomp/cmd/win11.rs", "Deepen CMD: real text selection, command history (Up/Down), tab completion, dir/cd/type/mkdir/del/cls/ver/ipconfig/tasklist + blinking cursor + unit tests"),
    ("recomp/modern/terminal_win11.rs", "Deepen Windows Terminal: multi-tab (+ new tab, close tab, PowerShell/CMD/Bash profile dropdown), split panes, Acrylic/Mica styling + unit tests"),
    ("recomp/regedit/win2k_xp.rs", "Deepen RegEdit: live HKCU/HKLM/HKCR tree, create/edit/delete keys & DWORD/SZ values, Find key dialog + unit tests"),
    ("recomp/wordpad/winxp.rs", "Deepen WordPad: live bold/italic/underline/font-size/color/alignment formatting toolbar + Open/Save RTF/TXT hooks + unit tests"),
    ("ported/control_panel/mod.rs", "Deepen Control Panel: authentic Category & Large/Small Icons views per edition, clicking any applet returns its real RecompAppId (appwiz/main/ncpa/intl/powercfg/firewall/sysdm/timedate) + unit tests"),
    ("recomp/modern/settings_win11.rs", "Deepen Win 11 Settings: all 11 categories interactive (System/Display/Sound/About, Personalization/Wallpaper/Theme/Accent, Apps, Accounts Darcy Reed, Windows Update) + unit tests"),
    ("recomp/modern/edge_win11.rs", "Deepen Win 11 Edge: Fluent rounded tabs, pill omnibox, Favorites bar, Downloads/History/Settings flyouts, InPrivate mode + unit tests"),
    ("recomp/applets/sol.rs", "Deepen Solitaire: full playable drag/click card rules, draw-1/draw-3, double-click auto-foundation, victory cascade & score tracking + unit tests"),
    ("recomp/applets/winmine.rs", "Deepen Minesweeper: Beginner/Intermediate/Expert, safe first-click, chord-click, flood-fill reveal, right-click flag, smiley states & timer + unit tests"),
    ("recomp/applets/charmap.rs", "Deepen Character Map: font selector, Unicode grid click-zoom, Select/Copy to clipboard, search by character name + unit tests"),
    ("recomp/applets/snipping_tool.rs", "Deepen Snipping Tool: New/Mode/Delay/Cancel toolbar, rectangular/window/fullscreen region capture, Pen/Highlighter/Eraser annotations + unit tests"),
    ("recomp/cpl/services_msc.rs", "Deepen Services MMC: live Start/Stop/Pause/Restart service state transitions, Startup Type dialog, Dependency tree + unit tests"),
    ("recomp/cpl/eventvwr_msc.rs", "Deepen Event Viewer MMC: live Application/Security/System log entries, filter by level/source, Event Properties hex view + unit tests"),
    ("recomp/cpl/diskmgmt_msc.rs", "Deepen Disk Management MMC: interactive Disk 0 partition bar selection, Format/Change Drive Letter/Properties dialogs + unit tests"),
    ("recomp/thirdparty/notepadpp.rs", "Deepen Notepad++: multi-tab syntax-highlighted editor, Find in Files, line numbers, folding margin, status bar encoding + unit tests"),
    ("recomp/thirdparty/devcpp.rs", "Deepen Dev-C++: Project tree, C/C++ editor tabs, Compile/Run/Debug toolbar & Compiler output log pane + unit tests"),
    ("recomp/thirdparty/idafree.rs", "Deepen IDA Free: Functions list, IDA View-A disassembly/graph toggle, Hex View-1, Imports/Exports/Strings tabs + unit tests"),
    ("recomp/thirdparty/wmp.rs", "Deepen Windows Media Player: Now Playing/Library/Rip/Burn/Sync, interactive transport/seek/volume/shuffle/repeat + live visualization bars + unit tests"),
    ("recomp/subsystems/global_hotkeys.rs", "Deepen Global Hotkeys: complete Win, Win+E, Win+R, Win+D, Win+L, Win+Arrow (Aero Snap), Alt+Tab, Alt+F4, Ctrl+Shift+Esc dispatch + unit tests"),
]

SCHEMA = {
    "type": "object",
    "properties": {
        "file": {"type": "string"},
        "features_added": {"type": "integer"},
        "tests_passed": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["file", "features_added", "tests_passed", "summary"],
}


def make_agent(item):
    rel, task = item
    path = f"rust/crates/vibe-win/src/{rel}"
    prompt = f"""Deepen real interactive Windows behaviors in `{path}`.

SCOPE: Edit ONLY `{path}` (do NOT touch any other files).

GOAL: {task}

REQUIREMENTS:
1. Read `{path}` first and preserve 100% public API compatibility.
2. Replace any stub/no-op handlers with real interactive state transitions and crisp RGBA32 rendering.
3. Keep `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
4. Verify compilation & unit tests pass with 0 warnings.
5. Call `finish`."""
    return agent(prompt=prompt, schema=SCHEMA, role=f"T3 Apps: {rel}")


phase("Track 3 (25 Agents): Deep Real Interactive Features Across Apps, Applets, CPL/MMC & 3P PEs (Batch Size 3)")
results = []
for i in range(0, len(TARGETS), 3):
    batch = TARGETS[i : i + 3]
    log(f"T3 Batch {i // 3 + 1}: {[x[0] for x in batch]}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['file']}: features={r['features_added']} tests={r['tests_passed']}")
results
