"""Workflow J: Live Web Audio System Sounds, Persistent Guest FS/Clipboard Bridge,
Global Windows Hotkeys, Print Spooler, Windows Update & Accessibility/Magnifier (6 parallel).

Zero file overlap with Workflows A, B, D, E, G, H, or I.
"""

SCHEMA = {
    "type": "object",
    "properties": {
        "file": {"type": "string"},
        "verification": {"type": "string"},
        "summary": {"type": "string"},
    },
    "required": ["file", "verification", "summary"],
}

JOBS = [
    (
        "J1: Web Audio Windows System Sound Schemes (winSystemAudio.ts)",
        """Build `src/dom/vibebox/winSystemAudio.ts` implementing a zero-dependency Web Audio API Windows System Sound synthesizer & player for all Windows eras (`win95`, `win98`, `win2k`, `winxp`, `win7`, `win10`, `win11`).

SCOPE: Create ONLY `src/dom/vibebox/winSystemAudio.ts`.

REQUIREMENTS:
1. Export `WinSoundEvent` (`'startup' | 'shutdown' | 'exclamation' | 'critical' | 'asterisk' | 'ding' | 'notify' | 'deviceConnect' | 'deviceDisconnect' | 'recycle' | 'menuPopup'`), `WinSystemAudio` class with `play(editionId, event)`, `setVolume(0..100)`, `setMuted(bool)`, graceful SSR/headless no-op when `AudioContext` is unavailable, and authentic multi-voice chord envelopes for XP/7/10/11 startup & system alerts!
2. Zero em/en dashes. Verify with `npx tsc --project tsconfig.dom.json --noEmit` (0 errors).
3. Call `finish`.""",
    ),
    (
        "J2: Persistent Guest FS & Host Clipboard Bridge (winGuestPersistence.ts)",
        """Build `src/dom/vibebox/winGuestPersistence.ts` providing IndexedDB/localStorage-backed persistence for guest user files (Notepad/Paint/WordPad saves, desktop icon renames, wallpaper/theme preferences) + live `navigator.clipboard` (`Ctrl+C`/`Ctrl+V`) sync!

SCOPE: Create ONLY `src/dom/vibebox/winGuestPersistence.ts`.

REQUIREMENTS:
1. Export `WinGuestStorage` (`saveFile(editionId, path, bytes)`, `loadFile(editionId, path)`, `listFiles(editionId)`, `deleteFile(editionId, path)`, `savePrefs`, `loadPrefs`) with automatic fallback from IndexedDB -> localStorage -> in-memory Map.
2. Export `readHostClipboardText()` and `writeHostClipboardText(text)` wrapping `navigator.clipboard` safely with graceful permission fallback.
3. Zero em/en dashes. Verify with `npx tsc --project tsconfig.dom.json --noEmit` (0 errors).
4. Call `finish`.""",
    ),
    (
        "J3: Global Windows Hotkey Dispatcher (recomp/subsystems/global_hotkeys.rs)",
        """Build `rust/crates/vibe-win/src/recomp/subsystems/global_hotkeys.rs` implementing complete per-edition global Windows keyboard shortcuts!

SCOPE: Create ONLY `rust/crates/vibe-win/src/recomp/subsystems/global_hotkeys.rs` (do NOT edit `recomp/mod.rs`).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Implement `GlobalHotkeyAction` (`OpenStart`, `AltTabNext`, `AltTabPrev`, `WinTabTaskView`, `OpenRunDialog`, `OpenExplorer`, `ToggleShowDesktop`, `LockWorkstation`, `OpenSettings`, `OpenSearch`, `OpenQuickLinkMenuWinX`, `OpenTaskManager`, `AeroSnapLeft`, `AeroSnapRight`, `AeroSnapUp`, `AeroSnapDown`, `CloseActiveWindow`, `CaptureScreenshot`, `OpenHelpF1`), `ModifierState`, and `resolve_global_hotkey(edition_id, mods, vk) -> Option<GlobalHotkeyAction>` respecting era availability (e.g. `Win+X`/`Win+I` on Win 8.1+, `Win+Arrow` Aero Snap on Win 7+, `Ctrl+Shift+Esc` on NT4+)!
3. Include thorough unit tests and verify standalone with `rustc --edition 2021 --test -D warnings`.
4. Call `finish`.""",
    ),
    (
        "J4: Windows Print Spooler & Queue UI (recomp/subsystems/print_spooler.rs)",
        """Build `rust/crates/vibe-win/src/recomp/subsystems/print_spooler.rs` reassembling `spoolsv.exe` / `winspool.drv` Print Queue window (`Document Name | Status | Owner | Pages | Size | Submitted`, Pause/Resume/Cancel/Restart print jobs, `Microsoft Print to PDF` & `XPS Document Writer` printers)!

SCOPE: Create ONLY `rust/crates/vibe-win/src/recomp/subsystems/print_spooler.rs` (do NOT edit `recomp/mod.rs`).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Include `RecompDialogSpec`, `PrintJob`, `PrintSpoolerState`, `WM_COMMAND` dispatch, RGBA32 rendering, and thorough unit tests verified standalone with `rustc --edition 2021 --test -D warnings`.
3. Call `finish`.""",
    ),
    (
        "J5: Per-Edition Windows Update UI (recomp/subsystems/win_update.rs)",
        """Build `rust/crates/vibe-win/src/recomp/subsystems/win_update.rs` reassembling per-edition Windows Update (`Win7` Control Panel green shield, `Win10` Fluent Settings, `Win11` WinUI 3 Mica Update with `Check for updates`, update history list, and active hours)!

SCOPE: Create ONLY `rust/crates/vibe-win/src/recomp/subsystems/win_update.rs` (do NOT edit `recomp/mod.rs`).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Include interactive state machine, RGBA32 rendering, and thorough unit tests verified standalone with `rustc --edition 2021 --test -D warnings`.
3. Call `finish`.""",
    ),
    (
        "J6: Windows Magnifier & StickyKeys (recomp/subsystems/accessibility_mag.rs)",
        """Build `rust/crates/vibe-win/src/recomp/subsystems/accessibility_mag.rs` reassembling `magnify.exe` (100%-400% zoom lens/docked/fullscreen + color inversion) and `sethc.exe` (5x Shift StickyKeys confirmation dialog)!

SCOPE: Create ONLY `rust/crates/vibe-win/src/recomp/subsystems/accessibility_mag.rs` (do NOT edit `recomp/mod.rs`).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Include `magnify_rgba32` pixel zoomer, `StickyKeysDialog` (`RecompDialogSpec`), interactive state machine, and thorough unit tests verified standalone with `rustc --edition 2021 --test -D warnings`.
3. Call `finish`.""",
    ),
]

phase("Workflow J: Web Audio System Sounds, Persistent Guest FS/Clipboard, Global Hotkeys, Print Spooler, Windows Update & Magnifier")
res = await parallel(JOBS, lambda j: agent(prompt=j[1], schema=SCHEMA, role=j[0]))
for r in res:
    log(f"DONE {r['file']}: {r['verification']}")
res
