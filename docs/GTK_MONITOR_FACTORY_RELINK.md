# GTK Broadway monitor fix: historical factory relink

Composition 4 input; owner: native-port-plan-3, 2026-11-27.
Base release: `3e9b082764305a1fe8685979794b1118e243eb16` (tested source
`56ff4b6b128a1bfca34aa7fb8d028fa88e1147cb`, native `3b96ce8e57c902a7`).
Parent of the recipe commit: lazy packed MEMFS `19dcd87b4f42d5679bad2f9262641bc93d77cf52`.
This historical relink gate deliberately excludes the lazy change from its browser stage.

## Why this is a binary-only input for composition 4

The upstream GDK Broadway monitor starts with uninitialized geometry; the
screen defaults to 1024x768. An equal-sized first screen notification used to
return before setting the monitor. Commit `0b6e2a23` fixes this and pins the
patch in the GTK build script; `af5e0d4f` documents the exact gtk-shell
reconstruction. Composition 3 already supplies the patched gtk-shell.wasm
(16,803,656 bytes, SHA256
`43f4587a9545ab3ae23522d7f5b6e01678016c36c23cff806ab69d69c117d2c8`).
For this item, link the other eleven GDK consumers against that exact patched
GDK archive. Do not relink unrelated factories or substitute the current
checkout's ABI, toolchain, rootfs or runtime modules.

## Reproduction

These are historical retained-build commands, not a general-purpose clean
build. A new full release build should use the newly pinned GTK source
normally and relink all consumers. Read-only inputs are retained in:

- `/home/dev/src/vibeos/.claude/worktrees/port-xfdesktop/.parity/stored-profile`
  (see the recipe in `git show af5e0d4f:src/xfce/xfdesktop/PORT_STATUS.md`);
- `/home/dev/src/vibeos/.parity/hotfix-composition-3` (main integration's
  verified reconstruction, in particular `runtime-exact/obj`, `gdk`,
  `xfconf-cache-exact.sh`, and `control-corrected.sh`);
- `/home/dev/src/vibeos/.handoff/lane-a/release-composition-3/base-11-factories.sha256`;
- `/home/dev/src/vibeos/.claude/worktrees/c-kernel-005765/.parity/vibeos-session-wasm`
  (historical raw factories in www, saved link recipes in work).

The full runnable commands and logs are retained at
`/home/dev/src/vibeos/.claude/worktrees/c-kernel-005765/.parity/gtk-monitor-relinks`
(hereafter P). Rebuild under a coordinator-authorized private build slot.

1. Source `/home/dev/src/xfce-demo/toolchains/emsdk/emsdk_env.sh`. Compiler:
   Emscripten 7.0.1, ac0578743420bcbe9a4f77d0b6599c25f8d43702.
   `BINARYEN_CORES=4`; use the pinned
   `/home/dev/src/xfce-demo/toolchains/emsdk/upstream/bin/wasm-opt`,
   version 133 (version_133-210-ge7a4b90f3), SHA256
   `7b43a12f37036ba98dc751f47fa44a51c87f2868dd877bf1015ecd3934e69cc2`.
   Set PATH only for the private invocation; do not edit the SDK.
2. Recompile the original gdkscreen-broadway.c with the retained
   `gdk/unpatched-command.txt`, from the original
   `/home/dev/src/vibeos/.parity/xfce-gtk3-build/gtk-build-b28d16586dcb`
   directory; redirect dependency/object outputs into P/gdk. Verify
   SHA256 `1a3ed2a69dcccd37a064921618db424b980a27de48fc5815e0d181f52f0eea69`.
   Original libgdk-3.a from the retained gtk-stage has SHA256
   `7fc683bd67b9eaceb15102c5d46388803ea811789f46f0e832fc8f7b9cf109da`.
   Copy the exact composition 3 patched archive (gdk/libgdk-3.a) and compare
   all 58 ordered members: 57 identical, only gdkscreen-broadway.c.o changed.
   The patched object in this archive has SHA256
   `12ba6b606b24449f135bb05a455668b5ce9a6685f885520e01058c9e65776b92`.
   Debug-source paths account for the object hash difference from the earlier
   owner private compile; use composition 3's accepted archive. Verify its
   source by applying the pinned patch to the retained original and comparing
   the complete patched C file. P/prepare.sh and archive-proof.json retain the
   independent original object and ordered-member proof.
3. Copy the verified composition-3 reconstructed stage-1 objects into
   P/runtime/obj. If unavailable, reproduce stage 1 with the retained
   runtime-rebuild-exact.sh (redirect only output directory), and reproduce
   xfconf-cache.c via the original compile command with the compile-only
   additional flag `-ffile-prefix-map=<private-runtime-output>=vibeos-session-wasm`.
   The `__FILE__` string must be
   `vibeos-session-wasm/obj/xfconf-cache-src/xfconf/xfconf-cache.c`;
   otherwise the optimized output has a path-dependent residual. See the
   corrected compile command in P/commands/xfconf-cache-exact-owner.sh.
   Verify the copied object strings and record all object hashes.
4. For the nine saved-link factories, replay the final emcc/em++ invocation
   in each original `work/NAME-link.sh`, from its recorded cwd. Redirect
   missing runtime-object paths to P/runtime/obj and output to
   P/control/NAME.js, substituting the verified original GDK archive at
   the same argument position (including -lgdk-3). Keep argument order,
   all other libraries, sources, wrapper flags, and compiler settings.
   For gtk-apps, reuse the retained generated multicall objects.
   For xfce4-taskmanager use the retained owner objects at
   `../port-taskmanager/.parity/master-9388e75/.parity/taskmanager-wasm/build`;
   for wrapper-2.0 use
   `/home/dev/src/vibeos/.parity/xfce-panel-wasm/build`.
   These substitutions are validated by the exact unpatched control, not
   assumed equivalent merely because source names match.
   P/link.py captures both complete command lines.
5. For xfce4-about and vibeos-window-icon, use the original
   `link_about()` and `link_window_icon()` in
   `wasm/xfce/vibeos-session-wasm/build-vibeos-session-wasm.sh`.
   Copy the script, pin its original here path, redirect its out to
   P/runtime and www to P/control or P/patched. Set a private emcc wrapper
   on PATH *after* the SDK setup, changing only -lgdk-3 or the full GDK
   archive argument to the appropriate private archive. Run
   `--stage=3 --only=NAME` for each. This preserves the generated flags
   and window-icon's original validation-only optimization sequence.
   P/special.sh, bin/emcc, special-all.sh and the recorded .invocations files
   retain the full commands.
6. For each of the eleven, validate the control via
   `wasm-opt --all-features NAME.wasm -o /dev/null`, then run the original
   optimization `wasm-opt NAME.wasm -O2 -g -o NAME.wasm` (except the
   window-icon helper, which has no extra optimization step).
   Both raw JS and WASM **must** match the release before patching.
   Repeat with the patched archive; validate and optimize identically.
   Check that the JS is unchanged. Normalize output and archive paths
   in the paired command lists and assert every remaining argument is
   identical. P/link-all.sh, special-all.sh, factory-results.json,
   base-11-factories.sha256, patched-factories.sha256 and commands.sha256
   retain the proof.
7. For the private gate, clone the original protected composition 2 dist,
   not a newly built checkout (which would also include lazy MEMFS). Copy
   exactly the eleven patched WASM factories and composition 3 gtk-shell.wasm
   into fixed native/session paths. Remove the old version directory and
   pointer in the private copy **before** replacing any file.
   Because the raw loaders are byte-identical, keep the exact original
   protected JS bytes. Run `node tooling/version-native.mjs <private-dist>`
   and `VIBEOS_DIST_ROOT=<private-dist> node tooling/check-build.mjs --protected`.
   These regenerate the protected manifest, content address and immutable
   manifest and run the leak gate. Check every other session file is
   unchanged. Never mutate deployed immutable paths. P/stage.sh implements
   this gate. Composition 4 should merge the authorized patch and stage the
   newly composed raw runtime using the standard build chain; do not deploy
   this historical private clone.

## Factory result table

Unpatched raw JS and WASM are exact for all eleven controls; patched raw JS
remains exact. All WASM validated. Every patched WASM is 66 bytes larger.
Raw JS digests below are the original factory inputs, not the protected
loader digests (protected loaders are preserved byte for byte in the stage).

| Factory | Original bytes | Original SHA256 | Patched bytes | Patched SHA256 |
|---|---:|---|---:|---|
| thunar.wasm | 14818438 | `486cdf19f992fa2369c3728e132fda1be8283f7c90d7298ce2e317d90a8b91d7` | 14818504 | `30157aae0e07e8cd757e0c3aa76972b0ae1a916be7dbfd0f7fa0de0a4a0d9211` |
| mousepad.wasm | 15002964 | `6ab2fa8e048b5e621b55bc23f991dc263b1c712e1da0b8d36f52376f1c6143fb` | 15003030 | `4808c0e7440b14dcd9d82afb0eda2721ba981ee43358a41ad2ed725ec909b9d1` |
| xfce4-terminal.wasm | 14067747 | `cb8374ec2925cacafb7b74cf9420f9e04f1e53598318fb19b56840df5ef1b350` | 14067813 | `9f10f7ac2471a83fc1cdb4870dedee0e1f5305e47d7c8c6f9f22a85b9cd38330` |
| xfce4-taskmanager.wasm | 13570416 | `36bbf58f0afe3dcc212ab485477dfc330ffc6520252ca343ea770a270b06c7da` | 13570482 | `0e3ca69c45a435affdf9630220bcbc028b0287ad5438e3e0ff291e815911bed7` |
| gtk-apps.wasm | 14504401 | `8a4ef24c0db415292910d53c8bf6ad8244e3f4582ce1c2ffeeff307e797cb14a` | 14504467 | `b3f15f51a7df398ebc85d9517fc1afa92b305b928acb9c699fc8fc33e28758bc` |
| gtk-client.wasm | 13241636 | `fb1abc7e2c43715c1333a8d45449855e7bf9ba68525679e13e30f6de636ca147` | 13241702 | `097fccb1de7d38e7eedabd085235cf8cc45d9b27b38143bc22c0bb523da1d3f1` |
| wrapper-2.0.wasm | 13993858 | `9e8c62c6712f6ca4f126f53fae14cfb1a5406b69d7946adb1596897477ee8bd4` | 13993924 | `2bae7441cd02e351f4b913a5d63744c5dacb55b25f13660ec34e7abbc332357e` |
| xfce4-about.wasm | 13833732 | `4b45233b920583d478a7336444711c0d2a7b20977dbded1c1245ba1ad17c9641` | 13833798 | `44a9e6806ca79dd7f473c37b5ad1e238d4676e3db24d9afc08ae7da5de31ac0e` |
| xfce4-session.wasm | 13631186 | `438e56f3366a5026fe4848e6647c9dd22469e47a35a5e74f978eeed8674833e1` | 13631252 | `3d4d2b0e3b06885865c77a23489f028d5172f72b45a1276409372f716eaf825d` |
| xfdesktop-settings.wasm | 13720810 | `048a1b31c1ce80207dc4468352d087a74337923f1e29254446c885cea060381e` | 13720876 | `4328c0dc90993089416437991a9fb57f965e66317ce0278c1761f2fc2ea48970` |
| vibeos-window-icon.wasm | 14176647 | `2a608088050a87f3d0be2a078603f3bfd637543a7eec24ce4d484f866d80eefd` | 14176713 | `66a6bc0f054809d4ad65fa32098e2244057570a5b3f77ce6645fa30b9e2c11e7` |

| Factory | Raw JS bytes (both) | Raw JS SHA256 (both) |
|---|---:|---|
| thunar.js | 333607 | `3b49f79234fdd6068768d0ef5067924ea37636cf183a3bdfc7431e5f2625b167` |
| mousepad.js | 321774 | `1a4117d0e5537becb5d78b2bdb8afc5b002e5e640e9ccf92027ab6fe2d2e0aff` |
| xfce4-terminal.js | 326413 | `3665beb5fb6fcaeb664eac74a74bedaddda8bdb634d98ba65ef8505619555f66` |
| xfce4-taskmanager.js | 322276 | `8db24480561b3a66df8ecf734436b063e81626429d835cc11a741915b931acdd` |
| gtk-apps.js | 322460 | `66ac602b24e01e93b31fbdca1109c1bd0e97f2f1377397a3cb84b291aef5047a` |
| gtk-client.js | 321989 | `0198f09edc3c5f463ca5e691dfafc1634e042d2a5867443766a95afc195254d9` |
| wrapper-2.0.js | 325081 | `3b0cfcd2cd16d2f8bc6f8e078e03d9c1d0534d2c1f087cba939933cd51f12f0f` |
| xfce4-about.js | 322240 | `6c769d1e894abdafa3be9408949518db17f04656401355c42bdfbe83ee920012` |
| xfce4-session.js | 324614 | `bfdca669d92019de699adcbc8c72531782d1aaada23cb22cf7ab5391572dcbda` |
| xfdesktop-settings.js | 322772 | `ce8fccf4af639c7c77ac4298edbc4c5aa98d0768e5707cceebddb44e95a4638e` |
| vibeos-window-icon.js | 321520 | `6b6953de1ebcb805799bb5d4102776a7c1aee8c8e683110632fcd3285e653eee` |

## Browser gates on the private protected clone

Native version: `c16b2a62314cf78b`. Protected immutable and leak checks pass.
The fixed-path session audit finds exactly 12 changed WASM files and no
other file differences before regenerating the manifest. All 22 raw control
files and all 24 patched factory files (including gtk-shell) reverified
after the browser runs. Both protected manifests and the baseline remain
unchanged after the gates.

At 1024x768 and 1280x800, the four apps were launched through the actual
session spawn API in fresh profiles, using default WASM factories.
Each first map and settled frame matched within its run; all canvas sizes
are nontrivial, and each frame is contained in the viewport. Each row is
identical for Chromium 1x and headed Firefox 1x. The 1280x800 values match
the unpatched release control exactly (including canvas positions and size).

| App | 1024x768 frame (x,y,w,h) | 1280x800 frame (x,y,w,h) | Canvas backing |
|---|---|---|---|
| Thunar | 192,129,640,510 | 320,145,640,510 | 640x480 |
| Mousepad | 192,129,640,510 | 320,145,640,510 | 640x480 |
| xfce4-terminal | 106,128,813,513 | 234,144,813,513 | 813x483 |
| xfce4-taskmanager | 312,69,400,630 | 440,85,400,630 | 400x600 |

All eight 1024x768 maps pass. Translation from 1280x800 is exactly
(-128,-16), with unchanged frame and client dimensions. The two patched
and two base 1280x800 runs map all four apps each. Task Manager's live
process content is not a same-data pixel oracle; this app-map gate proves
map/position/size, not exact app-content RGBA.

Default-off desktop backing RGBA against ref-aefc3ef is exact in
C1/C2/F1/F2 (0/0/0/0). Shell 36/36 (18 each engine, no uncaught page or
worker errors), terminal lifecycle 4/4. All 24 terminal state geometries
and 72 raw/client/frame layer comparisons versus composition 2 are exact.
The strict frozen terminal comparator is still nonzero: the ref lacks
colored ls, and the frozen prompt frame counts remain
1395/4886/1394/4885. The complete frozen residual report is byte-equivalent
as parsed JSON to the prior lazy-rootfs gate. Do not claim full experimental
app parity from these targeted release gates.

All 16 serial browser invocations completed successfully in one authorized
slot with private Xvfb and assigned ports 4650-4652 / 9630-9646.
The evidence and binaries are retained in P, in particular:
- `control/`, `patched/`, `factory-results.json`, `patched-factories.sha256`,
  `runtime-inputs.sha256`, `commands.sha256`, `source-proof/`
- `dist/`, `fixed-manifests.sha256`, `stage.log`, `version-native.log`
- `map-*/report.json` and screenshots, `map-comparison.json`, `summary.json`
- `gates.log`, `rgba-*.log`, `shell-*.log`, `terminal/`,
  `terminal-delta.json`, `terminal-frozen.json`.

No source or deployment modifications to the release or other worktrees.
The patched archive and rebuilt factories are private build artifacts; this
commit records the recipe and results rather than adding binary artifacts
to Git. The previous lazy-rootfs private dist was removed after saving its
manifests, with all prior gate evidence retained. No push/deploy.
