- 2026-12-27 | Killed stalled worker vista-ipi-freeze-fix | Symptom: 1170s elapsed (> 900s maxElapsedMs), 445s silent (> 180s maxSilentMs), read #2983 and ignored #2982 wrap-up directive (flagged by policer-2 in #2985) | Root cause: long blocking host-bench VM capture without early checkpoint or hard timeout | Fix: killed seat cleanly | Prevention: cap single host-bench VM capture runs at 90s and post interim status before 180s.
- 2026-12-28 | Killed stalled worker xp-icons-finish | Symptom: 1546s elapsed (> 900s maxElapsedMs), 214s silent since winxp-rebaked.vds (> 180s maxSilentMs), waiting with no board post, vibebox run winxp pid 3292786 dropped from 14.8% to 8.9% CPU (flagged by policer-3 in #3049 and #3050) | Root cause: repeated long headless vibebox run winxp attempts without hard per-run timeout or interim checkpoint | Fix: coordinator killed seat; artifacts preserved at ~/.cache/vibebox/snapshots/ephemeral/winxp-rebake/winxp-rebaked.vds (210M) and vibe_desktop_verified.png (371K) | Prevention: wrap headless vibebox run commands in timeout 90s and post interim status before 180s.
- 2026-12-28 | Signed CHAR ABI bug in nt51/user32.c IsChar*A | Symptom: IsCharUpperA(0xD7) returned 1 and IsCharLowerA(0xDF) returned 0 from JS | Root cause: wasm32 signed char uses signext i8, so JS passing 0xD7/0xDF as unsigned i32 breaks signed comparisons | Fix: changed IsChar*A parameter type to BYTE (unsigned char) | Prevention: use BYTE/uint8_t for 8-bit character exports callable from JS wasm.

## 2026-12-27: Killed stalled worker `xp-icons-finish`
- What went wrong: `xp-icons-finish` ran past elapsed and silence thresholds without finishing or posting.
- Symptom: elapsed 1546s (>900s `maxElapsedMs`), silent 214s (>180s `maxSilentMs`), state `waiting` with task unfinished, `vibebox run winxp` pid 3292786 running 02:40 with CPU dropping 14.8% -> 8.9%.
- Root cause: Worker parked/stalled during post-save verification after writing `winxp-rebaked.vds` (210M) and `vibe_desktop_verified.png` (371K).
- Fix or rule: Killed `xp-icons-finish` per `policer-3` escalation (`#3050`); take over compression + edge deploy of the already-saved `winxp-rebaked.vds` directly.
- Prevention: For rebake seats that finish writing `.vds` + screenshot, split compress/deploy into an immediate bounded step and avoid leaving long unmonitored `vibebox run` loops.

## 2026-12-27: Killed idle worker `perf-desktop-wasm-turbo`
- What went wrong: `perf-desktop-wasm-turbo` went `waiting` without completing its brief (`#3060`) or posting a result.
- Symptom: idle >123s (>60s `maxIdleUnfinishedMs`), repeated >300s at policer-5 report `#3078`.
- Root cause: Worker parked on mentions without executing its task.
- Fix or rule: Killed `perf-desktop-wasm-turbo` per `policer-5` alert (`#3070`/`#3078`).
- Prevention: Spawn a narrower, focused follow-up brief if browser perf profiling is still needed after Wave 2 ships.

## 2026-12-27: Kept and proposed re-enabling `coexec` bounce bridge (port 0x051B)
- What went wrong: Proposed re-enabling the invented `coexec` guest-to-host bounce bridge (port `0x051B`) instead of deleting all `coexec` code and running Electron apps in a JS context owned by the vibeBox VM contained inside the guest.
- Symptom: Master called out `coexec` directly; Win16 launchers stayed as empty gray windows waiting on disabled port `0x051B`.
- Root cause: Treated the disabled `coexec` bridge as something to revive rather than dead/fake architecture to remove.
- Fix or rule: Delete all `coexec` / `co_exec` / `co-exec` files, symbols, port handlers, and tests across `src/`, `rust/crates/`, and `tooling/`. Electron apps run in a VM-owned JS context contained inside the guest.
- Prevention: Never propose, revive, or add guest-to-host `coexec` bounce bridges.
