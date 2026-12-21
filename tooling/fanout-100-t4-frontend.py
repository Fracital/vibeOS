"""100-Agent Fan-Out Track 4 (Agents 66-80): Frontend TypeScript stub elimination, vibe-html parity, icon cleanup & 4x4 Open Apps Collage.
Zero file overlap with Tracks 1-3. Batch size 3.
"""

TARGETS = [
    ("src/dom/vibebox/vibeDosHost.ts", "Audit and replace remaining placeholder/stub host hooks with clean typed implementations; verify tsc 0 errors"),
    ("src/dom/vibebox/runtime.ts", "Clean up remaining legacy sizing/fallback stubs while keeping getWindowedBootWorkarea intact; verify tsc & windowSizing.test.mjs"),
    ("src/dom/vibebox/vibeDosBridge.ts", "Replace fallback bridge shims with direct typed message handlers; verify tsc 0 errors"),
    ("src/dom/vibebox/seamlessMode.ts", "Tighten per-window clipping and z-order sync; verify tsc & seamlessMode.test.mjs"),
    ("src/dom/vibebox/vibeRustCursor.ts", "Guarantee zero stuck cursors across native windows, menus, titlebars, and Electron iframes (always restore arrow on menu/titlebar); verify tsc 0 errors"),
    ("src/dom/vibebox/vibeRustEngine.ts", "Unify engine telemetry and hot-resume handle sync; verify tsc & rustEngineSelection.test.mjs"),
    ("src/dom/vibebox/winGuestPersistence.ts", "Harden per-edition IndexedDB quota hygiene, versioned schema, and instant boot hydration; verify tsc 0 errors"),
    ("src/dom/vibebox/electronWindowsBridge.ts", "Verify all Electron apps (VS Code, Claude, Cursor, OpenCode, Antigravity, Vesktop, Prism Launcher) have authentic icons, cursors, and zero vibeOS-inside-vibeOS recursion; verify tsc & electronWindowsBridge.test.mjs"),
    ("native/vibe-html/src/engine/paint.c", "Improve vibe-html Start button / Start orb sprite compositing and 3D bevel painting for 1:1 parity with native Windows; verify cmake build 0 errors"),
    ("native/vibe-html/src/engine/layout_flex.c", "Tighten taskbar flex item vertical centering and icon spacing parity in vibe-html; verify cmake build 0 errors"),
    ("tooling/render-vibe-html-collage.mjs", "Upgrade HTML desktop templates in render-vibe-html-collage.mjs to use authentic per-edition Start button/orb sprites and exact taskbar colors so vibe-html pushes past 97.5% SSIM"),
    ("tooling/fix-opaque-icon-cutouts.mjs", "Create & run a small pure-Node script to fix the remaining opaque-corner PNG cutouts flagged by audit-all-apps-irregularities.mjs (public/icons/windows-real/win10/calc.png, apps/vapp-hpsw-*.png, apps/vapp-madonion*.png, apps/vapp-nethack*.png) using corner flood-fill transparency"),
    ("tooling/render-apps-collage.mjs", "Create & run a pure-Node 4x4 Open Apps Collage renderer (using vibebox) showing live open Explorer, Settings, Notepad, Calculator, Task Manager, Paint, CMD, Control Panel, Start Menu, etc. saved to /home/dev/.gemini/antigravity/brain/d02e8dfa-ffb7-4737-905a-0b3ab7206e65/windows-open-apps-collage.png"),
    ("tooling/verify-windows-replays.mjs", "Extend verify-windows-replays.mjs to also verify all 11 public/replays/<edition>.snapshot.json files and public/replays/index.json for valid schema, shellHandles, and monotonic nextHwnd"),
    ("tooling/audit-all-apps-irregularities.mjs", "Add a check verifying public/sounds/windows-real/manifest.json covers all 11 editions with valid RIFF WAVE files on disk"),
]

SCHEMA = {
    "type": "object",
    "properties": {
        "target": {"type": "string"},
        "tests_passed": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["target", "tests_passed", "summary"],
}


def make_agent(item):
    target, task = item
    prompt = f"""Execute Track 4 task on `{target}`.

SCOPE: Edit/create ONLY `{target}` (plus public/icons/windows-real/ PNGs ONLY if target is `tooling/fix-opaque-icon-cutouts.mjs`, or collage PNG ONLY if target is `tooling/render-apps-collage.mjs`). Do NOT touch any other source files!

GOAL: {task}

REQUIREMENTS:
1. Preserve 100% public API compatibility and keep Vite acyclic chunk rule (no `../../electron/*` imports inside `src/dom/vibebox/*`).
2. Zero em/en dashes, zero `wave N` tags, zero new npm or Cargo dependencies.
3. Run the relevant verification command (`tsc --noEmit`, unit tests, `cmake --build`, or `node tooling/...`) and confirm exit code 0.
4. Call `finish`."""
    return agent(prompt=prompt, schema=SCHEMA, role=f"T4 Frontend/Parity: {target}")


phase("Track 4 (15 Agents): Frontend TS Stubs, vibe-html Parity, Icon Cutouts & 4x4 Apps Collage (Batch Size 3)")
results = []
for i in range(0, len(TARGETS), 3):
    batch = TARGETS[i : i + 3]
    log(f"T4 Batch {i // 3 + 1}: {[x[0] for x in batch]}")
    res = await parallel(batch, make_agent)
    results.extend(res)
    for r in res:
        log(f"  DONE {r['target']}: tests={r['tests_passed']}")
results
