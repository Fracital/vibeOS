"""Full Tree & Graph Parity Audit Workflow (6 parallel agents, zero overlap with Tracks 1-4).
Audits Rust call/module graphs, HWND window/control trees, Win32 DLL dependency graphs,
TS frontend import/ABI graphs, and asset/sound/replay trees across every Windows app.
"""

AUDITORS = [
    (
        "tooling/audit-vibe-win-callgraph.mjs",
        "Walk the entire rust/crates/vibe-win/src/ module tree (recomp/, ported/, boot_runtimes/, etc.), map every pub mod, RecompAppId -> source_pe -> RecompDialogSpec -> RecompControlSpec -> WndProc/DlgProc edge, detect any unwired/orphan .rs files or competing half-baked app implementations, and write /tmp/vibeos-tree-audit/callgraph-rust.json + print a concise summary.",
    ),
    (
        "tooling/audit-hwnd-window-trees.mjs",
        "Audit every Windows application's HWND parent/child hierarchy across rust/crates/vibe-win/src/recomp/ and replays/index.json + public/replays/*.snapshot.json (verifying Shell_TrayWnd, Progman->SHELLDLL_DefView->SysListView32, and all 54 RecompAppId dialog/control trees for monotonic HWNDs and authentic Win32 class names), writing /tmp/vibeos-tree-audit/hwnd-trees.json + concise summary.",
    ),
    (
        "tooling/audit-win32-dll-graph.mjs",
        "Walk all Win32 DLL emulation/HLE/recomp surfaces across rust/crates/vibe-win/src/, rust/crates/vibe-wasm/src/, rust/crates/vibe-box/src/, and src/dos/ (ntdll, kernel32, user32, gdi32, comctl32, comdlg32, shell32, shlwapi, advapi32, uxtheme, dwmapi, winmm, ole32, wininet), build a per-DLL export/caller dependency graph, flag missing/stubbed APIs, and write /tmp/vibeos-tree-audit/dll-graph.json + concise summary.",
    ),
    (
        "tooling/audit-ts-module-graph.mjs",
        "Walk the entire src/dom/, src/electron/, and src/dos/ TypeScript import graph, detect any circular imports, verify zero Vite acyclic chunk violations (src/dom/vibebox/* must never import ../../electron/*), verify every WASM C ABI export in rust/crates/vibe-wasm/src/native_win.rs matches its TS declaration in src/dom/vibebox/vibeNativeWinSession.ts, and write /tmp/vibeos-tree-audit/ts-graph.json + concise summary.",
    ),
    (
        "tooling/audit-asset-tree-parity.mjs",
        "Walk public/icons/windows-real/, public/sounds/windows-real/, public/replays/, and replays/index.json to verify 1:1 coverage across all 11 Windows editions and all 54 apps (zero broken manifest references, zero corrupt PNG/WAV/JSON files, exact SHA-256 checks), writing /tmp/vibeos-tree-audit/asset-tree.json + concise summary.",
    ),
]

SCHEMA = {
    "type": "object",
    "properties": {
        "script": {"type": "string"},
        "nodes_scanned": {"type": "integer"},
        "findings": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["script", "nodes_scanned", "findings", "summary"],
}


def make_auditor(item):
    script, task = item
    prompt = f"""Build and run `{script}` (pure Node.js, zero new npm dependencies).

SCOPE: Create ONLY `{script}` (and write its JSON output under `/tmp/vibeos-tree-audit/`). Do NOT modify any Rust or TypeScript source files!

GOAL: {task}

REQUIREMENTS:
1. Ensure `/tmp/vibeos-tree-audit` is created with `fs.mkdirSync(..., {{ recursive: true }})`.
2. Zero em/en dashes, zero `wave N` tags, fast execution (<10s).
3. Run `node {script}` and verify exit code 0 and valid JSON report output.
4. Call `finish`."""
    return agent(prompt=prompt, schema=SCHEMA, role=f"Graph Auditor: {script}")


phase("Full Codebase Tree & Graph Parity Audit (5 parallel graph auditors + aggregator)")
res = await parallel(AUDITORS, make_auditor)
for r in res:
    log(f"  DONE {r['script']}: nodes={r['nodes_scanned']} findings={r['findings']}")

agg_prompt = """Create and run `tooling/run-full-tree-audit.mjs` that runs all 5 graph auditors in parallel (`audit-vibe-win-callgraph.mjs`, `audit-hwnd-window-trees.mjs`, `audit-win32-dll-graph.mjs`, `audit-ts-module-graph.mjs`, `audit-asset-tree-parity.mjs`), merges their JSON outputs from `/tmp/vibeos-tree-audit/` into `/tmp/vibeos-tree-audit/master-report.json`, and prints a clean unified scorecard table. Pure Node.js, zero em/en dashes. Run `node tooling/run-full-tree-audit.mjs` and call `finish`."""
agg = await agent(prompt=agg_prompt, schema=SCHEMA, role="Graph Audit Aggregator")
log(f"  AGGREGATOR DONE: nodes={agg['nodes_scanned']} findings={agg['findings']}")
res + [agg]
