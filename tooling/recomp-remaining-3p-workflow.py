"""Workflow B: 12 More Real 3rd-Party & Media Catalog PE Reassemblies (batch size 6).

Zero file overlap with any existing module or Workflow A/C/D.
"""

TARGETS = [
    ("audacity", "audacity.exe", "Audacity 1.2/1.3 audio waveform editor, tracks, transport toolbar, effects"),
    ("blender", "Blender.exe", "Blender 1.60/2.x 3D viewport, properties, outliner, timeline, menus"),
    ("inkscape", "inkscape.exe", "Inkscape SVG vector editor, tool palette, layers, fill & stroke, menus"),
    ("cavestory", "Doukutsu.exe", "Cave Story (Doukutsu Monogatari) Win32 window, config dialog, input/audio"),
    ("milkytracker", "MilkyTracker.exe", "MilkyTracker XM/MOD tracker pattern editor, instrument/sample list, transport"),
    ("freeciv", "civclient.exe", "Freeciv 2.1 Win32 client, map view, city dialog, science/diplomacy dialogs"),
    ("fasm", "FASMW.EXE", "Flat Assembler (FASMW) Win32 IDE, editor, Run/Compile/Assemble dialogs & menus"),
    ("hypertrm", "hypertrm.exe", "Windows 2000/XP HyperTerminal serial/telnet client, Connection Description & Properties dialogs"),
    ("moviemaker", "moviemk.exe", "Windows XP Movie Maker 2.1, Tasks pane, Collections, Preview monitor, Timeline/Storyboard"),
    ("outlook_express", "msimn.exe", "Windows 2000/XP Outlook Express 6, Folder list, Message list, Preview pane, Compose dialog"),
    ("wmp", "wmplayer.exe", "Windows XP/7 Windows Media Player, Now Playing, Library, Transport controls, Playlist"),
    ("photo_viewer", "PhotoViewer.dll", "Windows 7 Windows Photo Viewer, Zoom/Rotate/Slideshow/Print/Delete toolbar & image viewport"),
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
    out = f"rust/crates/vibe-win/src/recomp/thirdparty/{slug}.rs"
    prompt = f"""Reassemble `{exe}` ({desc}) into `#![forbid(unsafe_code)]` Rust at `{out}`.

SCOPE: Create ONLY `{out}` (do NOT touch any `mod.rs` or other files).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Embed authentic `RecompDialogSpec`s, `RecompControlSpec`s (exact DLU rects, IDs, styles, classes, text), `RecompMenuItem` trees, and `RecompAccel` entries matching `{exe}`'s real Win32 UI.
3. Implement a live `*Recomp` state machine driving `crate::recomp::RecompDialogTree::from_spec` in exact HWND order, real `WM_COMMAND`/`WM_NOTIFY`/`WM_SIZE` dispatch, and `render_rgba32`.
4. Include thorough unit tests covering dialog/control/menu counts, HWND order, and live command dispatch.
5. Call `finish`."""
    return agent(prompt=prompt, schema=SCHEMA, role=f"Recomp 3P: {slug}")


phase("Workflow B: 12 More 3rd-Party & Media PE Reassemblies (Batch Size 6)")
results = []
for i in range(0, len(TARGETS), 6):
    batch = TARGETS[i : i + 6]
    log(f"Batch {i // 6 + 1}: {[x[0] for x in batch]}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['module_path']}: dlgs={r['dialogs']} menus={r['menus']} tests={r['tests_passed']}")
results
