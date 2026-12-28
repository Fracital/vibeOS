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

## 2026-12-28: Masked cargo build timeout exit code with pipe to tail
- What went wrong: Ran `timeout 90s ... cargo build ... | tail -n 20` without `set -o pipefail`.
- Symptom: Command exited with code 0 after 1m31s even though `timeout` fired at 90s and never linked the binary; subsequent diagnostic run executed the stale binary.
- Root cause: Shell pipeline exit status returns the last command (`tail`), hiding `timeout` exit code 124.
- Fix or rule: Never pipe `timeout`-wrapped builds into `tail`/`head` without `set -o pipefail`; prefer `cargo test --lib` for fast iteration.
- Prevention: Check build exit code directly or use `set -o pipefail` before piping.
- 2026-12-27 | Killed overdue worker qa-win31-resize | Symptom: elapsed >1112s (>900s maxElapsedMs), silent >1112s (>180s maxSilentMs), state=waiting with no board post (flagged by policer-6 in #3118) | Root cause: wrote fix + unit test in rust/crates/vibe-dev/src/display_resize.rs (+214 lines) then parked without posting result | Fix: killed seat cleanly and preserved display_resize.rs diff for verification | Prevention: require explicit timeout + post-result-immediately instruction in helper briefs.

## 2026-12-27: Killed stalled worker `nuke-coexec`
- What went wrong: `nuke-coexec` went `waiting` without posting `[done]` or finishing the `coexec` deletion brief (`#3097`).
- Symptom: elapsed 1215s (>900s `maxElapsedMs`), idle unfinished (`waiting` on mentions after `#3107`), reported by `policer-6` (`#3118`).
- Root cause: Worker parked before finishing verification/report.
- Fix or rule: Killed `nuke-coexec`; inspect partial working-tree edits and spawn a clean replacement `nuke-coexec-2` scoped only to remaining hits.
- Prevention: Split large cross-repo deletions into smaller TS vs Rust batches so each completes well under 15 minutes.
- 2026-12-27 | Killed idle-unfinished worker qa-winxp-desktop | Symptom: state=waiting (parked on mentions after #3173), last_post=none, elapsed=64s (>60s maxIdleUnfinishedMs, flagged by policer-6 in #3177) | Root cause: helper parked instead of running the remote host-bench capture | Fix: killed seat cleanly and ran host-bench capture directly | Prevention: keep remote SSH capture runs direct when scratch tree is already synced on host-bench.
- 2026-12-28 | Killed modern-w31-taskschd before reading #3449 | Symptom: misread #3449 sender as taskschd instead of winbio and killed taskschd right after it compiled modern-taskschd.wasm (45844 B, 0 imports, 50 exports, wasm-validate OK) | Root cause: issued swarm kill before reading the board message body | Fix: killed modern-w31-winbio after verifying and verified modern-taskschd.wasm directly with wasm-validate + Node WebAssembly.instantiate | Prevention: always read_board first and match the exact agent name before issuing swarm kill.
- 2026-12-28 | Killed idle-unfinished worker qa-xpx64-rebuild | Symptom: state=waiting (parked on mentions after #3468), silent 181s (>180s maxSilentMs, >60s maxIdleUnfinishedMs, flagged by policer-6 in #3469) | Root cause: helper parked after interim #3468 instead of completing NTFS/QEMU staging | Fix: killed seat cleanly and preserved artifacts at host-bench:/home/dev/.cache/xpx64-fix/ (winxp-x64.img, part1.ntfs, icons/) | Prevention: run short bounded direct commands on host-bench when artifacts are already staged.
- 2026-12-28 | Killed stalled worker modern-w37-webservices | Symptom: 429s elapsed, 231s silent since writing public/vibedos-wasm/modern-webservices.wasm (43868 B) (>180s maxSilentMs), flagged by policer-6 (#3522) | Root cause: stalled during post-build smoke test/report | Fix: killed seat cleanly and verified modern-webservices.wasm directly with wasm-validate + Node WebAssembly.instantiate (0 imports) | Prevention: keep smoke tests short and bounded and report [done] immediately after wasm-validate + Node instantiate pass.
