"""100-Agent Fan-Out Track 2 (Agents 21-40): Per-edition UI chrome, shell surfaces, dialogs & tray fidelity.
Zero file overlap with Tracks 1, 3, 4 or running progman_exe/dwm agents. Batch size 3.
"""

TARGETS = [
    ("recomp/cpl/winfile_exe.rs", "Upgrade Win 3.1 File Manager: real drive bar (A:, C:), split tree/list pane, authentic 1-bit MS Sans Serif text, crisp 16-color folder/file icons + unit tests"),
    ("recomp/explorer/win95.rs", "Polish Win 95 Explorer: exact 18px solid #000080 titlebar, 2px 3D raised frame, classic sunken tray clock well, authentic Start banner + unit tests"),
    ("recomp/explorer/winme.rs", "Polish Win ME Explorer: exact #0A246A->#A6CAF0 titlebar gradient, flat-hover toolbar buttons, classic 3D bevels + unit tests"),
    ("recomp/explorer/winnt4.rs", "Polish Win NT 4.0 Explorer: authentic NT 4 Workstation Start banner, classic 3D dialog bevels, crisp 1-bit labels + unit tests"),
    ("recomp/explorer/win2k.rs", "Polish Win 2000 Explorer: exact #0A246A->#A6CAF0 gradient, 3-icon Quick Launch, centered sunken tray clock + unit tests"),
    ("recomp/explorer/winxp.rs", "Polish Win XP Luna Explorer: 30px 12-stop royal-blue Luna titlebar, 21x21 glossy buttons, Bliss wallpaper preview, 2-column Start Menu + unit tests"),
    ("recomp/explorer/win7.rs", "Polish Win 7 Aero Explorer: translucent Aero Glass titlebar & 7px borders, connected caption cluster, glowing Start orb + Aero Peek sliver + unit tests"),
    ("recomp/explorer/win10.rs", "Polish Win 10 Fluent Explorer: 32px #FFFFFF active titlebar, 1px #0078D7 border, 46x32px Segoe MDL2 caption buttons, centered Search box + unit tests"),
    ("recomp/explorer/win11.rs", "Polish Win 11 Mica Explorer: 32px Mica titlebar, 8px SDF rounded corners, 1px #00000024 hairline border, Snap Layouts hover flyout + unit tests"),
    ("recomp/modern/alt_tab_switcher.rs", "Deepen per-edition Alt+Tab & Win+Tab Task View (Classic icon box, Win7 Aero Peek live thumbnails, Win10/11 Acrylic cards + Virtual Desktops) + unit tests"),
    ("recomp/modern/uac_consent.rs", "Deepen Vista/7/10/11 UAC consent secure-desktop dimmer + verified blue/yellow shield elevation prompt + Show more details expander + unit tests"),
    ("recomp/modern/logonui.rs", "Deepen per-edition LogonUI & Lock Screen for Darcy Reed (Win2K Ctrl+Alt+Del, XP Welcome, Win7 Aero orb, Win10/11 Spotlight + PIN/Password) + unit tests"),
    ("recomp/modern/action_center_win10.rs", "Deepen Win 10 Action Center slide-in drawer, notification dismiss/clear-all, expandable Quick Actions tiles + Brightness slider + unit tests"),
    ("recomp/modern/quick_settings_win11.rs", "Deepen Win 11 Quick Settings + Notification Center (Wi-Fi/Bluetooth/Airplane/Night Light toggles, Volume & Brightness sliders, Calendar) + unit tests"),
    ("ported/shell_dialogs/mod.rs", "Upgrade MessageBoxW & Run Dialog (Win+R): crisp per-era MB_ICON* 32x32 icons, authentic autocomplete history, launching any .exe/.cpl/.msc + unit tests"),
    ("ported/inline_rename/mod.rs", "Upgrade inline F2 desktop & Explorer shortcut rename: crisp blinking caret, selection highlight, Enter commit, Escape cancel, validation + unit tests"),
    ("ported/tray_flyouts/calendar.rs", "Polish Win 7/10/11 Calendar tray flyout: live month/year navigation, today highlight ring, agenda pane + crisp ClearType text + unit tests"),
    ("ported/tray_flyouts/volume_mixer.rs", "Polish Win 7/10/11 Volume Mixer tray flyout: smooth drag slider emitting exact 0..100 volume + mute toggle + per-app level meters + unit tests"),
    ("ported/tray_flyouts/network.rs", "Polish Win 7/10/11 Network & Quick Settings flyout: Wi-Fi list, connect/disconnect state, Ethernet status, Airplane mode toggle + unit tests"),
    ("ported/comctl32_treeview_bars.rs", "Upgrade per-era scrollbars (Classic 3D bevel, XP Luna blue thumb, Win7 glossy thumb, Win10 flat gray, Win11 thin pill expanding on hover) + unit tests"),
]

SCHEMA = {
    "type": "object",
    "properties": {
        "file": {"type": "string"},
        "improvements": {"type": "integer"},
        "tests_passed": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["file", "improvements", "tests_passed", "summary"],
}


def make_agent(item):
    rel, task = item
    path = f"rust/crates/vibe-win/src/{rel}"
    prompt = f"""Upgrade UI chrome & pixel-perfect Windows fidelity in `{path}`.

SCOPE: Edit ONLY `{path}` (do NOT touch any other files).

GOAL: {task}

REQUIREMENTS:
1. Read `{path}` first and preserve 100% public API compatibility.
2. Eliminate any placeholder/flat boxes; use authentic Windows colors, 1px crisp borders, per-era typography (`ported::text_render`), and exact geometry.
3. Keep `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
4. Verify compilation & unit tests pass with 0 warnings.
5. Call `finish`."""
    return agent(prompt=prompt, schema=SCHEMA, role=f"T2 Chrome: {rel}")


phase("Track 2 (20 Agents): Per-Edition UI Chrome, Shell Surfaces & Tray Fidelity (Batch Size 3)")
results = []
for i in range(0, len(TARGETS), 3):
    batch = TARGETS[i : i + 3]
    log(f"T2 Batch {i // 3 + 1}: {[x[0] for x in batch]}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['file']}: improvements={r['improvements']} tests={r['tests_passed']}")
results
