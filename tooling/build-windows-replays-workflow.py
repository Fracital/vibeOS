"""Workflow K: Per-Edition JSON + XML Windows Boot, Animation, Explorer & App Replays (devbox + host-bench).

Zero file overlap with Workflows A, B, D, E, G, I, or J.
"""

SCHEMA = {
    "type": "object",
    "properties": {
        "files": {"type": "array", "items": {"type": "string"}},
        "replays_generated": {"type": "integer"},
        "verification": {"type": "string"},
        "summary": {"type": "string"},
    },
    "required": ["files", "replays_generated", "verification", "summary"],
}

JOBS = [
    (
        "K1: Build JSON+XML Windows Replay Generator (Boot + Explorer + Settings + Apps + Animations)",
        """Build `tooling/generate-windows-replays.mjs` to generate compact, deterministic JSON AND XML replays for ALL 11 Windows editions (`win31`, `win95`, `win98`, `winme`, `winnt4`, `win2k`, `winxp`, `win7`, `win81`, `win10`, `win11`) stored locally in `/home/dev/.cache/vibeos-replays/<edition>/` (and a lightweight index in `replays/index.json`).

SCOPE: Create ONLY `tooling/generate-windows-replays.mjs` and `replays/index.json` (write bulk per-edition JSON/XML replays into `/home/dev/.cache/vibeos-replays/<edition>/` so the repo stays lean and under Cloudflare Pages' 20,000-file limit!).

REQUIREMENTS:
1. For EVERY edition (`win31`..`win11`), generate:
   - `boot-sequence.replay.json` AND `boot-sequence.replay.xml`: complete boot timeline (kernel -> smss -> csrss -> winlogon/logonui -> dwm -> explorer Shell_TrayWnd -> Progman/SysListView32 -> taskbar/tray render -> desktop idle) with exact Win32 API call order (`CreateWindowExW`, `ShowWindow`, `BeginPaint`, `DrawThemeBackgroundEx`, `DwmExtendFrameIntoClientArea`, `DrawShadowText`, `EndPaint`), exact HWND allocation IDs, and animation keyframes!
   - `interactive-session.replay.json` AND `interactive-session.replay.xml`: full scripted interactive session covering:
     * Start Menu open/hover/All Programs/Profile Menu/close animations
     * Explorer + ALL subviews (Computer/This PC, Desktop, Documents, C:\\, Program Files, Explorer Folder Options, column header sort, right-click context menu)
     * Control Panel & Windows Settings (Display/Personalization, System, Date & Time, Add/Remove Programs)
     * Browsers (IE 5/6/9/11 or Microsoft Edge)
     * Apps (`Notepad`, `Notepad++`, `Calculator`, `Paint`, `Task Manager`, `CMD`, `RegEdit`, `WordPad`, `Dev-C++`, `IDA Free`)
     * Window Maximize/Restore + Corner/Edge Aero Snap animations + Taskbar hover previews + Calendar/Volume/Network tray flyouts!
2. Support `--edition <ed>` (for parallel sharding across devbox and `host-bench`) and `--all` (runs all 11 editions in parallel worker pool!).
3. Run `node tooling/generate-windows-replays.mjs --all` and verify all 11 editions x 4 files = 44 JSON/XML replays + `replays/index.json` are generated cleanly! Zero em/en dashes.
4. Call `finish`.""",
    ),
    (
        "K2: Build Parallel Replay Verifier & host-bench Runner (tooling/run-parallel-replays-bench.mjs)",
        """Build `tooling/run-parallel-replays-bench.mjs` to validate & benchmark Windows replay generation in parallel across BOTH `devbox` AND `ssh host-bench` (respecting `host-bench`'s `<12G` RAM limit, no sudo, no agent forwarding).

SCOPE: Create ONLY `tooling/run-parallel-replays-bench.mjs`.

REQUIREMENTS:
1. Probe `ssh -o BatchMode=yes -o ConnectTimeout=5 host-bench "nproc && free -m"` cleanly (falling back gracefully to local devbox parallel workers if `host-bench` is unreachable or lacks the repo checkout).
2. Shard the 11 Windows editions across available workers (devbox + host-bench when reachable), validate every generated `.replay.json` and `.replay.xml` schema (non-empty Win32 API call order, valid HWND ordering, all required interactive scenarios: Boot, Start Menu, Explorer subviews, Folder Options, Settings, Browser, Notepad, Notepad++, Calc, Paint, TaskMgr, Aero Snap, Tray Flyouts), and write `/tmp/windows-replays-verification.json`.
3. Zero em/en dashes. Call `finish`.""",
    ),
]

phase("Workflow K: Per-Edition JSON + XML Windows Boot, Animation, Explorer & App Replays (devbox + host-bench)")
res = await parallel(JOBS, lambda j: agent(prompt=j[1], schema=SCHEMA, role=j[0]))
for r in res:
    log(f"DONE {r['files']}: replays={r['replays_generated']} {r['verification']}")
res
