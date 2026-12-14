"""Sixth parallel workflow: Recursive Discovery -> Dynamic Fan-Out.

Phase 1 fans out 4 Scout agents across completely uncovered OS areas (zero overlap with
Workflows 1-5):
  1. Uncovered Control Panel .cpl & MMC .msc applets
  2. Missing Win32 DLL imports across all 36 extracted PE binaries
  3. Uncovered Win32 subsystems (Clipboard CF_*, System Sounds/WinMM, Keyboard/IME)
  4. Uncovered Win32 common dialogs (comdlg32: GetOpenFileNameW, ChooseFontW, ChooseColorW, PrintDlgW)

Phase 2 dynamically collects the exact gap items returned by all 4 Scouts and fans out
isolated `#![forbid(unsafe_code)]` Rust implementation agents (1 per gap, capped cleanly at
3 top gaps per scout = up to 12 parallel fixer agents!) under `rust/crates/vibe-win/src/recomp/gaps/`.
"""

SCOUT_SCHEMA = {
    "type": "object",
    "properties": {
        "area": {"type": "string"},
        "gaps": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "slug": {"type": "string"},
                    "title": {"type": "string"},
                    "spec": {"type": "string"},
                },
                "required": ["slug", "title", "spec"],
            },
        },
    },
    "required": ["area", "gaps"],
}

FIX_SCHEMA = {
    "type": "object",
    "properties": {
        "file_path": {"type": "string"},
        "tests_passed": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["file_path", "tests_passed", "summary"],
}

SCOUTS = [
    (
        "Scout 1: Uncovered CPL & MMC Applets",
        """Audit `rust/crates/vibe-win/src/` and `public/icons/windows-real/cpl/` (read-only!) to identify the 3 highest-impact uncovered Windows Control Panel `.cpl` / MMC `.msc` applets (e.g., `sysdm.cpl` System Properties, `timedate.cpl` Date & Time, `appwiz.cpl` Add/Remove Programs, `ncpa.cpl` Network Connections, `devmgmt.msc` Device Manager, `services.msc` Services) that lack a full `RecompDialogSpec` + live Win32 dialog reassembly.
Return JSON `{ area: "cpl_mmc", gaps: [{ slug, title, spec }, ...] }` with exactly 3 crisp, unique snake_case slugs and concrete specs. Call `finish`.""",
    ),
    (
        "Scout 2: Missing PE Import DLL Exports",
        """Inspect `/tmp/recomp-pe/*.rsrc.json` import tables and `rust/crates/vibe-win/src/` (read-only!) to identify the 3 highest-impact Win32 DLL import clusters used by our 36 real Windows PE binaries that need deeper 1:1 reassembled behavior (e.g., `comdlg32_dialogs`, `shell32_shfileop`, `advapi32_registry_acl`).
Return JSON `{ area: "win32_dlls", gaps: [{ slug, title, spec }, ...] }` with exactly 3 crisp, unique snake_case slugs and concrete specs. Call `finish`.""",
    ),
    (
        "Scout 3: Uncovered Win32 Subsystems (Clipboard, WinMM Audio, Input)",
        """Inspect `rust/crates/vibe-win/src/` (read-only!) to identify the 3 highest-impact uncovered Win32 desktop subsystems: (1) Clipboard multi-format parity (`CF_TEXT`, `CF_UNICODETEXT`, `CF_DIB`, `CF_HDROP`, `CF_RTF`), (2) Windows System Sound Schemes & `winmm.dll` `PlaySoundW` / `MessageBeep` synth, (3) Win32 Keyboard Layout / Dead-Key / IME composition (`ToUnicodeEx`, `ImmGetCompositionStringW`).
Return JSON `{ area: "subsystems", gaps: [{ slug, title, spec }, ...] }` with exactly 3 crisp, unique snake_case slugs and concrete specs. Call `finish`.""",
    ),
    (
        "Scout 4: Uncovered Common Dialogs (comdlg32.dll)",
        """Inspect `rust/crates/vibe-win/src/` (read-only!) to identify the 3 highest-impact uncovered `comdlg32.dll` standard Windows dialogs (`GetOpenFileNameW` / `GetSaveFileNameW`, `ChooseFontW`, `ChooseColorW` / `PrintDlgW`) that apps like Notepad, Paint, WordPad, and Calc rely on.
Return JSON `{ area: "comdlg32", gaps: [{ slug, title, spec }, ...] }` with exactly 3 crisp, unique snake_case slugs and concrete specs. Call `finish`.""",
    ),
]

phase("Phase 1: Fan-Out 4 Gap-Hunter Scouts")
scout_results = await parallel(SCOUTS, lambda s: agent(prompt=s[1], schema=SCOUT_SCHEMA, role=s[0]))

all_gaps = []
seen = set()
for sr in scout_results:
    area = sr["area"]
    log(f"Scout [{area}] found {len(sr['gaps'])} gaps: {[g['slug'] for g in sr['gaps']]}")
    for g in sr["gaps"][:3]:
        slug = "".join(ch if (ch.isalnum() or ch == "_") else "_" for ch in g["slug"].lower()).strip("_")
        if not slug or slug in seen:
            continue
        seen.add(slug)
        all_gaps.append({"area": area, "slug": slug, "title": g["title"], "spec": g["spec"]})

phase(f"Phase 2: Dynamic Recursive Fan-Out ({len(all_gaps)} Fixer Agents, Batch Size 6)")


def make_fixer(g):
    out_file = f"rust/crates/vibe-win/src/recomp/gaps/{g['slug']}.rs"
    prompt = f"""Implement the uncovered Windows subsystem/applet `{g['title']}` in `{out_file}`.

SCOPE: Create ONLY `{out_file}` (do NOT edit any other file or `recomp/mod.rs`).

SPEC FROM SCOUT ({g['area']}):
{g['spec']}

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Build real, authentic Win32 data structures, dialog/control specs (using `crate::recomp::*` where applicable), state machines, and command/API handlers with zero no-op stubs.
3. Include thorough unit tests covering core behavior and edge cases.
4. Call `finish` with file_path="{out_file}", tests_passed, and summary."""
    return agent(prompt=prompt, schema=FIX_SCHEMA, role=f"Close Gap: {g['slug']}")


fix_results = []
for i in range(0, len(all_gaps), 6):
    batch = all_gaps[i : i + 6]
    log(f"Fixer batch {i // 6 + 1}: {[g['slug'] for g in batch]}")
    res = await parallel(batch, make_fixer)
    fix_results.extend(res)
    for r in res:
        log(f"  CLOSED {r['file_path']} (tests={r['tests_passed']})")

log(f"Recursive Gap Hunter closed {len(fix_results)} uncovered areas.")
{"scouts": len(scout_results), "gaps_closed": len(fix_results), "results": fix_results}
