"""Workflow H: Real Desktop Parity Backed by Real Emulation Results.

Zero file overlap with Workflows A, B, D, E, or G:
  H1: tooling/capture-real-emulated-baselines.mjs (captures real emulated desktop/taskbar/Start metrics via `vibebox run --engine=rust` & existing real-boot captures)
  H2: tooling/diff-emu-vs-native-metrics.mjs (quantitative region-by-region Emu vs Native diff: taskbar height/color, Start button, icon grid pitch, tray SSIM + 3-panel heatmaps)
  H3: rust/crates/vibe-win/src/recomp/emu_parity_oracle.rs (emulation-backed ground-truth desktop metric oracle + 1px drift detector)
"""

SCHEMA = {
    "type": "object",
    "properties": {
        "files": {"type": "array", "items": {"type": "string"}},
        "verification": {"type": "string"},
        "summary": {"type": "string"},
    },
    "required": ["files", "verification", "summary"],
}

JOBS = [
    (
        "H1: Capture Real Emulated Windows Desktop Baselines & Pixel Metrics",
        """Build `tooling/capture-real-emulated-baselines.mjs` to capture real emulated Windows desktop PNGs & extract exact pixel-level ground-truth metrics from real Windows snapshots via `/home/dev/.local/bin/vibebox run --engine=rust` (falling back cleanly to existing verified real-boot reference PNGs in `.parity/` or artifact dir if a preset snapshot isn't cached locally).

SCOPE: Create ONLY `tooling/capture-real-emulated-baselines.mjs` (writes outputs to `/tmp/real-emu-baselines/`). Do NOT edit `.rs` files.

REQUIREMENTS:
1. Run `vibebox list` to discover available real-emulation presets/snapshots, and for each available Windows edition (`win95`, `win98`, `win2k`, `winxp`, `tiny7`, `tiny81`, `tiny10`, `tiny11`), capture a real emulated desktop PNG via `vibebox run --engine=rust <preset> --frames 2 --png /tmp/real-emu-baselines/<ed>.png` (with a tight timeout so it never hangs, and reusing any verified real-boot reference PNG if unavailable).
2. Measure exact pixel-level ground truth from each real emulated PNG:
   - `width`, `height`
   - Detected `taskbarHeightPx` (horizontal edge transition near bottom)
   - `taskbarAvgRgb` and `taskbarTopBorderRgb`
   - `startButtonAvgRgb` (bottom-left or Win11 centered Start region)
   - `desktopBgRgb` (median center/clear desktop color)
   - `trayAreaAvgRgb`
3. Write `/tmp/real-emu-baselines/metrics.json` and print a clean summary table. Run `node tooling/capture-real-emulated-baselines.mjs` and verify exit 0. Zero em/en dashes.
4. Call `finish`.""",
    ),
    (
        "H2: Quantitative Emulation-vs-Native Desktop Parity Diff Harness",
        """Build `tooling/diff-emu-vs-native-metrics.mjs` to compare real emulated Windows baselines (`/tmp/real-emu-baselines/` or `.parity/` real refs) against live `vibebox run --engine=native` captures across every edition!

SCOPE: Create ONLY `tooling/diff-emu-vs-native-metrics.mjs` (writes outputs to `/tmp/emu-vs-native-parity/`). Do NOT edit `.rs` files.

REQUIREMENTS:
1. For each edition (`win2k`, `winxp`, `tiny7`, `tiny81`, `tiny10`, `tiny11`), capture live `vibebox run --engine=native <preset> --frames 2 --png /tmp/emu-vs-native-parity/<ed>-native.png`.
2. Compare against the real emulated baseline PNG (from `/tmp/real-emu-baselines/<ed>.png` or `.parity/` / artifact real-boot refs) and compute:
   - Full-frame SSIM (%) and MAE (%)
   - Taskbar strip SSIM (%) and RGB color delta (ΔE)
   - Start button region SSIM (%)
   - Top-left desktop icon region SSIM (%)
   - System tray region SSIM (%)
   - Exact list of worst-diverging regions sorted by pixel error so fix agents know the #1 highest-impact pixel gap per edition!
3. Write `/tmp/emu-vs-native-parity/report.json` and run `node tooling/diff-emu-vs-native-metrics.mjs` to verify exit 0. Zero em/en dashes.
4. Call `finish`.""",
    ),
    (
        "H3: Emulation-Backed Desktop Parity Oracle (recomp::emu_parity_oracle)",
        """Build `rust/crates/vibe-win/src/recomp/emu_parity_oracle.rs` (`#![forbid(unsafe_code)]`) encoding exact real-emulation-measured Windows desktop ground-truth metrics for every edition (`Win31`, `Win95`, `Win98`, `WinMe`, `WinNt4`, `Win2000`, `WinXp`, `Win7`, `Win81`, `Win10`, `Win11`).

SCOPE: Create ONLY `rust/crates/vibe-win/src/recomp/emu_parity_oracle.rs` (do NOT edit `recomp/mod.rs` yet).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Define `EmuDesktopOracle` per edition:
   - `taskbar_height_px: i32` (Win 3.1: 0, Win 95/98/ME/NT4/2K: 28, Win XP Luna: 30, Win 7 Aero: 40, Win 8.1: 40, Win 10: 40, Win 11: 48)
   - `titlebar_height_px: i32` (Win 3.1: 20, Win 95-2K: 18, Win XP Luna: 30, Win 7 Aero: 29, Win 8.1: 29, Win 10: 32, Win 11: 32)
   - `desktop_icon_size_px: i32` (Win 3.1-XP: 32, Win 7-11: 48)
   - `desktop_icon_cell_w: i32`, `desktop_icon_cell_h: i32`
   - `start_centered: bool` (true on Win 11 only)
   - `idle_taskbar_icon_has_bg_box: bool` (false on Win 7/10/11 — prevents invented icon background boxes!)
   - `window_corner_radius_px: u8` (Win 11: 8, Win 7: 6, Win XP top: 6, Win 3.1/95-2K/8.1/10: 0)
   - `canonical_taskbar_pins: &'static [&'static str]`
   - `disallowed_desktop_shortcuts: &'static [&'static str]` (e.g. `Task Manager` on Win 10/11!)
3. Implement `verify_native_metrics_against_oracle(observed) -> Result<(), Vec<String>>` that screams on ANY 1px metric drift, invented idle taskbar icon background, or disallowed desktop shortcut!
4. Include thorough unit tests covering all 11 editions and drift detection; verify standalone with `rustc --edition 2021 --test -D warnings rust/crates/vibe-win/src/recomp/emu_parity_oracle.rs`.
5. Call `finish`.""",
    ),
]

phase("Workflow H: Real Desktop Parity Backed by Real Emulation Results")
res = await parallel(JOBS, lambda j: agent(prompt=j[1], schema=SCHEMA, role=j[0]))
for r in res:
    log(f"DONE {r['files']}: {r['verification']}")
res
