"""Workflow D: 12 Modern Win7/10/11 Shell Surfaces, UWP Apps & System UIs (batch size 6).

Zero file overlap with any existing module or Workflow A/B/C.
"""

TARGETS = [
    ("settings_win10", "SystemSettings.exe (Win10)", "Windows 10 Settings Fluent Home grid (System, Devices, Network, Personalization, Apps, Accounts, Update & Security)"),
    ("settings_win11", "SystemSettings.exe (Win11)", "Windows 11 Settings WinUI 3 Mica left nav rail, Darcy Reed account header, Personalization/Display/System cards"),
    ("terminal_win11", "WindowsTerminal.exe", "Windows 11 Windows Terminal (multi-tab PowerShell/CMD/Ubuntu/Bash, split panes, settings JSON, Acrylic/Mica)"),
    ("calc_win10_uwp", "Calculator.exe (UWP)", "Windows 10/11 UWP Calculator (Hamburger nav, Standard/Scientific/Programmer/Date/Currency/Length/Temp converters, History/Memory)"),
    ("mspaint_win7", "mspaint.exe (Win7)", "Windows 7 Aero Scenic Ribbon Paint (Paint button menu, Home/View tabs, Brushes/Shapes/Colors, Zoom slider)"),
    ("mspaint_win11", "mspaint.exe (Win11)", "Windows 11 Fluent Paint (Mica toolbar, Layers side panel with opacity/visibility, Dark/Light theme, Zoom)"),
    ("edge_win11", "msedge.exe (Win11)", "Microsoft Edge Win11 Fluent browser (rounded tabs, omnibox, Favorites bar, Downloads/History/Settings flyouts)"),
    ("action_center_win10", "ShellExperienceHost (Win10)", "Windows 10 Action Center (slide-in right drawer, notification groups, expandable Quick Actions tiles + Brightness slider)"),
    ("quick_settings_win11", "ShellExperienceHost (Win11)", "Windows 11 Quick Settings + Notification Center (Wi-Fi/Bluetooth/Airplane/Night Light tiles, Volume & Brightness sliders, Calendar)"),
    ("alt_tab_switcher", "TaskSwitcher (Win95-11)", "Authentic per-edition Alt+Tab & Win+Tab Task View switcher (Win95/XP icon box, Win7 Aero Peek live thumbnails, Win10/11 Acrylic cards)"),
    ("uac_consent", "consent.exe (UAC)", "Windows Vista/7/10/11 User Account Control Secure Desktop dimmer + blue/yellow shield elevation prompt (Yes/No + Show more details)"),
    ("logonui", "logonui.exe (Win2K-11)", "Authentic per-edition Windows Logon & Lock Screen for Darcy Reed (Win2K Ctrl+Alt+Del, XP Welcome, Win7 Aero orb, Win10/11 Spotlight + PIN/Password)"),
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
    out = f"rust/crates/vibe-win/src/recomp/modern/{slug}.rs"
    prompt = f"""Reassemble `{exe}` ({desc}) into `#![forbid(unsafe_code)]` Rust at `{out}`.

SCOPE: Create ONLY `{out}` (do NOT touch any `mod.rs` or other files).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Embed authentic `RecompDialogSpec`s, `RecompControlSpec`s, `RecompMenuItem` trees (where applicable), and a complete interactive `*Recomp` state machine with `RecompDialogTree` / `uxtheme` RGBA32 rendering!
3. Include thorough unit tests covering state transitions, hit-testing, layout geometry, and rendering.
4. Call `finish`."""
    return agent(prompt=prompt, schema=SCHEMA, role=f"Recomp Modern: {slug}")


phase("Workflow D: 12 Modern Win7/10/11 Shell Surfaces, UWP Apps & System UIs (Batch Size 6)")
results = []
for i in range(0, len(TARGETS), 6):
    batch = TARGETS[i : i + 6]
    log(f"Batch {i // 6 + 1}: {[x[0] for x in batch]}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['module_path']}: dlgs={r['dialogs']} menus={r['menus']} tests={r['tests_passed']}")
results
