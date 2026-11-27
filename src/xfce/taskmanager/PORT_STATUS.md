# Task manager port status

Pinned upstream: xfce4-taskmanager 1.6.0, SHA256 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.

## 2026-11-27: owner initial clear icon snapshot guard

Coordinator GO mcp-20261127T023925-3849f3. Fast default-rate same-data trace before fix transient secondary-icon changes 103 device pixels [743,90,768,118] on pairs5->6 and6->7, in addition to required graph updates. Owner view called setIconFromUrl on each process snapshot even when URL/symbolic identical, clearing the shared pixbuf canvas and briefly exposing fallback. Guard only identical selected URL+symbolic, still applies a new theme source, DPR variant, fallback or representation; normal typed/cleared icon state unchanged. Unit tests 38/38, strict TS and protected build pass (private 3025d2be / 7cc5f74af781bf06). No shared widget, timer or gate change.

Fresh pinned first-refresh F2 reference/native both pass original 15s full-frame gate in 598/861ms. Client/frame34, viewport111258: header1/corners33, rows/graphs/status/toolbar/search/icons/titlebar/empty0. Real typed and clear interaction pass. Same default-rate fast fixture F2 trace after guard: 19 frames, 18 consecutive pairs, intervals 581–949ms, regions {'caret': 5, 'memory-graph': 18, 'cpu-graph': 18}. Zero primary/secondary icon changes across the trace. Default-rate gate still fails due expected upstream graph repaint; no claimed default-rate fix. Owner transient icon issue corrected, remaining capture cadence and shared header/corner/legend paint open. Raw captures .parity/taskmanager-pixels-clear-guard-{pinned,default}-F2; parity-widgets/initial-clear-guard-proof.json. No full frozen parity claim.

## 2026-11-27: default-rate F2 causal repaint trace (OPEN)

Same private 8e88a8fa / protected 0bd0516f486a29d3, clean profiles, no refresh/blink override. Both upstream settings.c:96 and owner settings.ts default 750ms. Reference and native F2 recorded under (a) identical labelled 8fc540a /proc data, (b) unmodified ref-aefc3ef/live candidate. Original 15s consecutive-frame gate; fixture full frame, historical live gate excludes process rows from settling only (all raw trace pixels retained). Results:

| Protocol | Data | Reference settle | Ref interval ms | Native settle | Native interval ms |
|---|---|---|---|---|---|
| Original | pinned /proc, default rate | PASS, 4 frames, 1349ms | 359–394 | FAIL, 20 frames | 704–859 |
| Original | live frozen | PASS, 4 frames, 1421ms | 393–398 | FAIL, 17 frames | 734–1827 |
| Fast diagnostic, full frame | pinned /proc, default rate | PASS, 4 frames, 1350ms | 358–367 | FAIL, 19 frames | 663–922 |
| Fast diagnostic, full frame | live frozen | PASS, 4 frames, 1318ms | 353–369 | FAIL, 17 frames | 699–1717 |

First original same-data native pair frame-001 -> frame-002 (715ms): CPU 26 pixels bbox [385,311,391,314], memory 59 bbox [789,307,796,314], all 85 exact before/after RGBA and coordinate tuples equal actual WASM reference pair 2->3 graph repaint. Reproduce default-rate-repaint.mjs. Reference first pair caret 68 [374,88,375,121], second pair caret68+graphs85, third pair zero. Native changes both graphs in all 19 pairs, caret in 10, no row/status/header changes. Live original native first pair 209 pixels (caret68, CPU30, memory111), all 16 pairs both graphs, 13 caret, two row changes (live rows not parity measure). Thus the upstream history shift, not incorrect graph rendering, is sufficient to prevent settling. The native screenshot cadence crosses refresh boundaries at ~750ms; reference samples ~360–400ms. Worker collectData/sampleSequence and view addPeak/queueDraw implement upstream main.c g_timeout_add and process-monitor.c prepend/invalidate. Do not slow production sampling. Caret is shared vGTK EmptyEntryCaret GTK blink; expected phase changes, not a fixed icon or allocation residual.

Coordinator approved one symmetric fast-observation diagnostic (mcp-20261127T023503-737f4e). Optional TASKMANAGER_FAST_SETTLE=1, same 15s deadline and two consecutive identical whole-frame RGBA, no region exclusions even in live mode. Disjoint pairs: full state() before first screenshot and after matching second screenshot, combined fast focus/visibility/geometry/surface observation before both and postcapture check before acceptance, failed full-state check explicitly rejected and retained; no timer/settings change. No default protocol change. Reference accepted pair3/4 and both full-state checks in each variant. Within-pair intervals ref fixture358–367, live353–359; native fixture663–851, live742–1680. Native both graphs change in every pair (18 fixture / 16 live), caret8/11, two transient secondary-icon pairs on fixture (shared vGTK icon paint timing), live status1/rows2. First fast fixture pair 150 pixels (caret68 CPU28 memory54), live pair351 (caret68 CPU24 memory93 status166). No speedup to ~360ms cadence, no accepted native pair. Retain experiment as opt-in only; no further retries and no gate relaxation.

**Owner: default-rate F2 capture harness / protected browser capture cadence (port-taskmanager and shared harness coordinator), with expected upstream graph refresh and shared vGTK caret blink, not Taskmanager application paint defect.** Same-data default-rate failure is now causally proven against upstream repaint. Default-rate F2 remains OPEN; approved pinned first-refresh full-frame gate separately passes 4/4. Full frozen parity NOT DONE. Exact trace paths, first screenshot hashes, all frame pair regions/intervals, full-state acceptance checks and matched graph RGBA in parity-widgets/default-rate-F2-proof.json; raw traces in .parity/taskmanager-pixels-18c290c1-{default-rate,fast-default-rate}-{fixture,frozen}-F2. No runtime modifications or new shared code.

## 2026-11-27: 18c290c1 merged widget checkpoint and same-data matrix

True merge ca253d740c79217bd8c3f4bf84bde1ee21a79672, parents ab12d8ae / 18c290c12e443851cb9518fe58233302d9ec71fd, tree 32463040db03dce411c8e95a010116e39c1e3965. Only root PORT_STATUS.md append/append conflict, concatenated both exact additions relative to base 943c7b70. Owner taskmanager subtree unchanged, shared widget/theme files exact provider, acc85339 excluded. Private retained Cairo composition 8e88a8fa3b7ab97a96731451901dd77720d03d62, protected site 0bd0516f486a29d3, strict TS and 37/37 owner tests pass. Fresh labelled 8fc540a WASM reference and native candidate in same shell, same recorded /proc hash 4f997c9313bf3c53d7dd01c2af15166f5e64997874f5ae1d38d1a4c03c0c603e, 9 PIDs/40 files checked at actual caller. Approved first-refresh settings 60000ms and GTK cursor blink off on both, original strict 15s gate, no excluded pixels. Ref settle 332/571/287/571ms, candidate 437/701/542/799ms, two frames each with zero within-side differences. All eight accepted.

| Region | C1 | C2 | F1 | F2 |
|---|---:|---:|---:|---:|
| Toolbar/search/settings | 0 | 0 | 0 | 0 |
| CPU graph | 0 | 0 | 0 | 0 |
| Memory graph | 0 | 0 | 0 | 0 |
| Status | 0 | 0 | 0 | 0 |
| Header | 1 | 1 | 1 | 1 |
| Rows | 0 | 0 | 0 | 0 |
| Empty | 0 | 0 | 0 | 0 |
| Legend | 35 | 41 | 20 | 33 |
| Titlebar/icon | 0 | 0 | 0 | 0 |
| Client/frame | 36 | 42 | 21 | 34 |
| Full viewport | 28138 | 111391 | 28131 | 111398 |

Matches port-vgtk-4 independent same-data matrix exactly. Owner split: vgtk-render header separator pixel (39,161 fefefeff -> ffffffff at 1x; 78,323 fcfcfcff -> ffffffff at 2x). Legend corners 29/41/20/33 are known shared grouped client clipping/paint (xfwm-parity-3 and vGTK renderer). C1 non-corner six pixels x=12,29,133,150,264,281 y=585 immediately outside nominal exact 16x17 dot rasters: vgtk-render roundedLabelPaint, likely underlying CSS rounded background AA not suppressed when exact Cairo canvas is overlaid. Taskmanager uses upstream GtkLabel 16x16 request, 50% radius, colors and packing; no app-specific offsets. All row crops exact, no owner layout residual. Live /proc rows are diagnostic only; this same-data labelled-reference gate is not default-rate release proof or a replacement for ref-aefc3ef. Default-rate F2 remains OPEN until separately traced.

First matrix old optional post-capture clear-icon smoke falsely failed because CSS background/mask are both none with a valid GDK compositor canvas. Owner harness now verifies explicit source and actual 16*dpr canvas paint or CSS image fallback, typed symbolic icon enabled/focused/rendered, and hidden/disabled cleared icon with entry focus retained. Four fresh candidate interaction captures against retained identical-data reference all passed (exit 0), exact same client and residual coordinate/RGBA lists 36/42/21/34. No runtime source changes. Evidence parity-widgets/fixture-residuals.mjs and fixture-18c290c1-proof.json; raw captures in .parity/taskmanager-pixels-18c290c1-fixture{,-interaction}. Logs in private .parity/merge-18c290c1.

## 2026-11-27: pinned first-refresh F2 settle and 29fa78e5 WM corner recount

Coordinator 00:38Z confirmed harness-only symmetric xfconf refresh-rate=60000 and GTK cursor blink=false; not default-rate release proof. Restaged retained pre-WM source e761cb49761b395093b09f777a10ec66df99f444 as protected base 7e5ac5b580aba279 (not identical old faa49e047226d964 site). Same recorded /proc fixture SHA256 4f997c9313bf3c53d7dd01c2af15166f5e64997874f5ae1d38d1a4c03c0c603e, 9 PIDs / 40 files, checked actual caller bytes on both sides, labelled 8fc540a WASM reference in same private shell. Both read back refresh=60000, /Net/CursorBlink=false and user GTK settings.ini gtk-cursor-blink=false before launch; native computed blink=0, focused. Initial immediate sample only; 3305/11063ms launch-to-capture (<60000). The original 15s strict gate uses the entire frame in fixture mode, no excluded rows, tolerance, or masks. Reference settled in 647ms, candidate 864ms, both 2 attempts, adjacent full-frame RGBA 0/0. Cross-implementation client/frame 34, viewport 111401; header 1, legend/corners 33, all toolbar/search/icons/graphs/status/rows/empty/titlebar 0. Graph step size follows test refresh setting, so this is a same-settings diagnostic, not frozen default-rate parity. **Default-rate F2 settling remains OPEN**.

True owner merge 9e67db15fc247e59d1adf43fe913e2e9adbb5867, parents ded0e69335f713948cb0a3b96e7fb68cc3b3cd6a / 29fa78e536798c124a8b8b84679ad8b5ded830ec, tree 418328f2fb452aa14aefea4af57a193b4ba74fe1. Thirteen shared vGTK conflicts: preserved exact owner widget/test files (11 paths with zero net incoming changes against merge base 5b5c978a); combined incoming FileClipboardService type/import/member into platform index/types and kept auto-merged RPC and exclusive tests. WM desktop.css and xfwmBehavior.ts byte-identical incoming; owner taskmanager subtree unchanged by merge. Private retained Cairo composition e6b661beddf524fd2d7a456fba5ade999ec8cbee / 0eee2f173848089707b18ef021dbb19c82cb41a9, private runtime kernel-fs.mjs updated to exact merged source b194bc1420b1c8fbb41428be0394c603782731ab0b62173ee837aab79ae2a7ee. Protected site 99d127b7f005acc6, strict TS and 37/37 owner units pass. Default compositor, no upstream opt-in.

Default-rate raw frozen comparison against retained ref-aefc3ef stack-0558/frozen-ref (same geometry and protocol; F2 failure capture diagnostic only):

| Region | C1 | C2 | F1 | F2 diagnostic |
|---|---:|---:|---:|---:|
| Toolbar | 17 | 0 | 0 | 0 |
| CPU graph | 3 | 32 | 3 | 112 |
| Memory graph | 12 | 83 | 20 | 533 |
| Status | 132 | 422 | 204 | 625 |
| Header | 2437 | 8207 | 2437 | 8207 |
| Rows | 17684 | 54871 | 17684 | 54871 |
| Legend entire | 35 | 41 | 20 | 33 |
| Bottom corner subset | 29 | 41 | 20 | 33 |
| Left corner | 15 | 24 | 11 | 19 |
| Right corner | 14 | 17 | 9 | 14 |
| Non-corner legend | 6 | 0 | 0 | 0 |
| Client/frame | 20320 | 63656 | 20368 | 64381 |
| Full viewport | 48541 | 175449 | 48610 | 176198 |

Settings/Identify, empty, titlebar and titlebar icon exact all four. C1/C2/F1 accepted. F2 default-rate original settle failed as before; separate post-WM first-refresh candidate passes in 921ms, 2 attempts, zero consecutive-frame differing pixels, and against the frozen reference legend/corners 33/33 (19 left, 14 right), same exact coordinate/RGBA delta list as both pre-WM and default-rate failure screenshot. This is a settled corner-specific comparison, not acceptance of default-rate F2. All four pre/post legend difference lists are byte-for-byte identical in coordinates and RGBA. Pre-WM composition does not contain fc245cd6, already has legacy #ccc background and CSS shadow. Therefore 29fa78e5 cannot be expected to remove this pre-existing Task Manager residual; not a regression from its native compositor change. Six C1 non-corner pixels at legend-dot AA edges (shared renderer); corner residual routed to xfwm-parity-3 / shared client clipping/paint for investigation, no app-local offset or radius patch. Exact full frozen parity remains NOT DONE.

Evidence: parity-widgets/settle-wm-proof.json and legend-corner-comparison.mjs; raw screenshots/metadata in .parity/taskmanager-pixels-943c7b70-first-refresh-F2, .parity/taskmanager-pixels-29fa78e5-frozen and .parity/taskmanager-pixels-29fa78e5-first-refresh-F2. Private logs in .parity/master-9388e75/.parity/settle-wm. All new harness logic fixture-only. No push/deploy.

## 2026-11-26: 943c7b70 tree requisition and owner-function release gate

True owner merge 48960d483577b08ac521b67c8500a7577b057056 (parents 6b578439e7cd5af876e93769c97eaebd2482704b / 943c7b70087342ca88d1453f46c9b1cb34123695), tree 829bfc28d72d8c77824bc75a15c9120f29dbae77, no conflict or owner source change. Private retained guest Cairo composition e761cb49761b395093b09f777a10ec66df99f444 / ed29234a5b2a0db63eda27272b7fea489363b3b7, protected native base faa49e047226d964. Existing staged guest binaries and retained text rasterizer from the preceding 211dcf78 composition, no shared source edits beyond the true merge. Strict TS, protected build and 37/37 owner unit tests passed. Native default remains off. All four frozen cells attempted; C1/C2/F1 accepted, F2 failed the unchanged 15s settle gate, so only the failure screenshot is diagnostic. Unmasked RGBA, no tolerance/alignment, against retained same-protocol ref-aefc3ef captures in .parity/stack-0558/frozen-ref:

| Region | C1 | C2 | F1 | F2 diagnostic |
|---|---:|---:|---:|---:|
| Toolbar | 17 | 0 | 17 | 68 |
| Settings/Identify | 0 | 0 | 0 | 0 |
| Search | 17 | 0 | 17 | 68 |
| CPU graph | 3 | 70 | 3 | 88 |
| Memory graph | 12 | 144 | 20 | 341 |
| Status | 132 | 422 | 204 | 625 |
| Header | 2437 | 8207 | 2437 | 8207 |
| Rows | 17684 | 54871 | 17684 | 54828 |
| Empty | 0 | 0 | 0 | 0 |
| Legend/bottom corners | 35 | 41 | 20 | 33 |
| Titlebar | 0 | 0 | 0 | 0 |
| Titlebar icon | 0 | 0 | 0 | 0 |
| Client/frame | 20320 | 63755 | 20385 | 64190 |
| Full viewport | 48542 | 175460 | 48576 | 175815 |

**427px table is matched upstream behavior, not a residual.** Same nine real rows extracted from accepted C1 DOM state, GtkTreeView host diagnostic with GTK 3.24.49 Adwaita at both GDK_SCALE=1 and 2; upstream column configuration, 400px viewport. Without bf457213 runtime suffix: requests/allocations 64/39/73/93/44/94 = 407px. With the requested non-expanding suffix renderer and xpad=0: 84/39/73/93/44/94 = 427px, exactly candidate six columns. Frozen header separators 63/102/175/268/312 match unlabelled GTK; last column extends 7px beyond viewport, not an 87px natural width. Suffix adds 20px solely in Task column. No app-local width or shared shrink workaround. Frozen wasm SHA256 c2500e3ca67c8a56269984460154eb012d53ab1d2b734ebd056d708e87591b54 has neither runtime suffix literal; the newer 8fc540a pinned labelled fixture separately confirms visible header edges. Host GTK 3.24.49 is a requisition diagnostic, not the pinned GTK 3.24.53 frozen pixel oracle. Reproduce via cc tree-column-oracle.c with pkg-config gtk+-3.0 and feed tree-column-oracle-rows.tsv under private Xvfb at each GDK scale with plain/suffix argv.

All three accepted captures have 25px header, 400x600 client and 400x630 frame. Against retained labelled GTK fixture (not the frozen release comparison), row crops 0/0/0/220 (F2 diagnostic/live differing), header 1/1/1/1; the remaining accepted one-pixel header delta is x39,y161 ref fefefeff vs white at 1x, x78,y323 fcfcfcff vs white at 2x. No owner cell width or text residual shown. Runtime labels and real live process data differ from the old frozen reference; do not mask them. C1/C2 status labels exact vs labelled fixture, F1/F2 live values differ. Legend dot nominal 16x17 crops exact, C1 six extra edge pixels outside nominal crop and other tiny bottom-corner compositing changes belong to shared rounded paint/WM. No owner runtime code change justified by these measurements.

Coordinator approved exactly one unchanged F2 retry with frame trace. Again failed, active/documentFocus/entry owner correct, no running animation. Retry diagnostic client/frame 64183, viewport175787, header8207, rows54828, toolbar0, status625, CPU102, memory388, legend33; empty/titlebar/icon/settings0. 11 ordered frames, 10 pairs; all pairs change CPU (34..80px, union frame-local device bbox [371,311,392,314]), memory (110..117px, union [775,299,796,314]), caret (68px, [374,88,375,121], hidden toggles each pair). Five pairs change live row CPU text (197..220px [617,736,631,755]). Frame intervals 884..2145ms exceed upstream 750ms collection cadence; worker schedule/collectData increments sampleSequence, view adds Cairo history; shared GTK caret blink toggles. No status/header/icon changes across pairs. Trace is observational, not a gate relaxation. No further retry or app timer alteration. Exact full frozen parity remains NOT DONE.

Evidence: parity-widgets/tree-943c7b70-proof.json, tree-column-oracle.c and tree-column-oracle-rows.tsv. Raw PNGs, traces and allocations retained in .parity/taskmanager-pixels-943c7b70-frozen{,-F2-retry}; logs and host oracle in .parity/master-9388e75/.parity/943c7b70. Owner-only evidence commit follows; no push or deployment. Shared F2 settling and header paint relayed to lil xan.

## 2026-11-26: f524f209 entry compositor and 211dcf78 integer status packing

Owner merge d0a7d71096dde663fd9354d919402ca900261dad (parents 8d0fb48d/f524f209), tree cb332b5ededfd7649726e10071a49fa8ed3b5988, clean true merge with no cherry-pick. Existing wasm picker patch/build and taskmanager owner files unchanged. Detached test composition 4d0075fbfbb6133ccba9048a3c832ffc68c62c9a / 8bb61f54c639786ad5baa2f4a4bb2951295a6ad5, private retained guest Cairo API/module required for TS as in prior green-tip runs. Site 9b3ed8849b3598af, strict TS/protected build pass. Real native Task Manager default Identify hidden; no changes to native opt-in or live wasm behavior. C1/C2/F1 accepted, F2 diagnostic only (same named consecutive-full-frame settling limit; active, documentFocus, entry owner, zero animations). Raw frozen RGBA counts, no masking, shifting or tolerance:

| Cell | Toolbar | Search entry | Primary icon | Secondary icon | Client/frame | Full viewport |
|---|---:|---:|---:|---:|---:|---:|
| C1 | 0 | 0 | 0/256 | 0/256 | 20804 | 48986 |
| C2 | 0 | 0 | 0/1024 | 0/1024 | 64878 | 176500 |
| F1 | 17 | 17 | 0/256 | 0/256 | 20888 | 49118 |
| F2 diagnostic | 0 | 0 | 0/1024 | 0/1024 | 65527 | 177307 |

All settings icon crops exact. Entry allocation [156,6,239,34], primary [165,15,16,16], explicit URL secondary [370,15,16,16]; accepted DOM proofs show painted compositor canvases 16/32 device px, computed theme RGB88,93,94. F1 all 17 toolbar residual pixels are caret phase, entry-local x31 y8..24: ref RGB46,52,54, candidate white; not an icon residual. Named blink-phase difference routed to port-vgtk-2 by coordinator. F2 capture from original failure screenshot, not a relaxed gate; coordinator confirmed no retry because full-frame live graph settling remains a named limit. Full frozen RGBA parity still 0/4.

211dcf78 missing from d0a7d710, merged as ece85128941c2123ba33b1d3ab80f182826f875e (parents d0a7d710/211dcf78), tree 6103bdc6c6fa24dbfaa6a080f4314e90f074a316, exact shared box/requisition files. Detached b8a7cc21fad94613ddda568c05dad5ef2954887e / 689e8b99ab5dde64ede0cd2d8115a563056760fd, site 336d8dd4b4706bea, strict TS/protected build pass. Only status-label follow-up: same recorded /proc fixture and pinned 8fc540a WASM oracle as previous green-tip matrix, explicit unprotected kernel-proc fixture overlay, verified same fixture and shipping manifest hashes. Actual three labels CPU: 0%, Processes: 9, Memory: 3% (1.0 GiB / 32.0 GiB). Entire status bar (400x17 logical) RGBA 0/6800, 0/27200, 0/6800, 0/27200, C1/C2/F1/F2 respectively; CPU, Processes, Memory subcrops all 0. F2 again failed original full-frame settle (diagnostic only); no retry or gate weakening. Prior pinned status counts 501/1222/503/1222 (last diagnostic) now eliminated. Live frozen status has differing process/CPU/memory data and is not a same-data alignment oracle. Status follow-up did not rerun full frozen matrix.

Evidence: parity-widgets/entry-status-proof.json and entry-status-comparison.mjs, original raw PNGs and traces in .parity/taskmanager-pixels-f524f209-frozen and .parity/taskmanager-pixels-211dcf78-status-fixture; logs .parity/master-9388e75/.parity/{f524f209,211dcf78}. Reserved integration/CDP ports excluded, private Xvfb only. No push/deploy.

## 2026-11-26: default wasm Identify Window restoration (handoff item 3)

Owner commit 1f5c2596487e39d1cfc50259855beeb0727f7bb3, clean Lane B branch `claude/taskmanager-identify` commit 3dfa0af2f9ae0d2e0665656d8239b9791c6ccb4b directly on a8e483fe3d9b45070033b5d9318537b75e33ff51; only wasm patch and build script, byte-identical to owner files. Scratch c08dc565c3bfcf8e340651c8dffff30e4f93c65e, WM provider 76dc7622f2be7d34db8629386b6c7fb2ec00720e. `native-taskmanager=0`; no native-default change. Emscripten Broadway connects existing Identify GtkToolButton to `vibeos_pick_window()` (ABI 20); positive PID uses existing tree highlight, zero quietly preserves selection, negative retains original property-failure message. X11 body unchanged. Meson probe link only may leave session ABI unresolved; actual saved session link enforces `ERROR_ON_UNDEFINED_SYMBOLS=1`. One taskmanager Meson build, session relink passed. Nested scratch path exposed relink.py:51-52 first `/.parity/` regex rewrite bug; private saved-link prefix normalized, no shared edit. Lane B must use ordinary worktree link inputs.

Build encodes original upstream crosshair SVG as 16/32 symbolic PNG in hicolor actions; initial site 384f4ad1f886ec47 retained stale icon cache, causing missing-image glyph despite 4/4 functional passes. Canonical stage2 regenerates cache; private cache-corrected site 7c519104885b7f44 verified 13,614 of 13,615 existing rootfs paths byte/mode unchanged, only generated hicolor cache changed, two new PNGs. Same JS/WASM pair throughout; no second wasm rebuild. WASM SHA256 36bbf58f0afe3dcc212ab485477dfc330ffc6520252ca343ea770a270b06c7da, JS SHA256 8db24480561b3a66df8ecf734436b063e81626429d835cc11a741915b931acdd. Strict/protected build checks pass. Immediate-refocus icon difference 0/316/96/316 due to GTK 200ms backdrop tint transition; final 600ms wait in harness only yields exact oracle composition (active #2e3436 over #f6f5f4), no product timer modification.

Final real-browser smoke exit 0; actual wasm Task Manager PID20, actual wasm terminal PID21, filtered real GTK row selected after trusted picker click, shield consumes target click; Escape releases shield and preserves selection. All four cells pass. Frozen reference predates Identify restoration and deliberately has no button; raw live-data diagnostic comparison unmasked, no alignment/tolerance, not full-frame parity acceptance:

| Cell | Selected PID | Escape | Icon RGBA difference | Frozen toolbar | Frozen client/frame | Frozen viewport |
|---|---:|---|---:|---:|---:|---:|
| C1 | 21 | pass | 0/256 | 949 | 21381 | 21550 |
| C2 | 21 | pass | 0/1024 | 3584 | 67789 | 68324 |
| F1 | 21 | pass | 0/256 | 949 | 21308 | 21436 |
| F2 | 21 | pass | 0/1024 | 3584 | 67489 | 68025 |

Evidence `parity-widgets/wasm-identify-proof.json`, comparator `wasm-identify-comparison.mjs`, retained PNGs in `.parity/taskmanager-wasm-identify-{live,cache,settled}`; logs and rootfs proof `.parity/master-9388e75/.parity/wasm-identify`. New toolbar is a requested difference, not an assertion of full frozen RGBA equality. Existing native-port parity limits remain. Lane B integration/deployment pending; local commits only, no push.

## 2026-11-26: a8e483fe green integration, F2 settling and scale-aware icons

Owner merge 7c446e88f9e8b4464a1411d2de314e4ba207ec3a, first parent 1154bf4a01d959fd5bf3f12501c6e8680ab08810, second parent a8e483fe3d9b45070033b5d9318537b75e33ff51, tree 17d70abcfc0ab9e574137abeea47073763f24aaa. All 32 shared add/add conflicts resolved with exact green tree, verified all paths outside src/xfce/taskmanager equal a8e483fe, all owner paths equal 1154bf4a. No rebase, no push. Existing whitespace in green upstream patches/license was retained. Green default-off baseline independently browser-green per native-port-plan-2; this is not a claim that the taskmanager port is green.

The green tip lacks shared vgtk-render guest Cairo surface API, so only detached test composition e21055eca2ae68b4c29778b8ce354fc1fac34ed8 / 609ca41b5c2c90fc928860be18edca20d8f0b044 uses 7af4b65/98b5ebb. Coordinator-approved conflicts preserve scoped font options and guarded C cursor oracle while adding Cairo API/disposal; no frozen placement overlay. Rebuilt text module from exact merged C source: mjs SHA256 2b2e4862dbdde5bf0a803b57fc3a8e90ee4d7858b68c9de73a83fbbaa14c008d, wasm SHA256 c13578453120fb072e84a4a244ee88d9cd8d985b3a7b2bd7c87164bf3f640a0b. Shared vgtk-render dependency must land before bare owner branch can compile; no private shared seam committed. NP2 retained generated link assets (including relinked BusyBox pair), all retained JS source counterparts match the merged source SHA256, staging and protected checks passed, strict TS and 24/24 owner tests. Candidate site 88f50b3fc67a721f. Input hashes/logs .parity/master-9388e75/.parity/stack-a8e483fe. Fixture overlay source is explicit unprotected kernel-proc.mjs; frozen serves the protected bytes.

| Cell | Pinned client/frame | Pinned viewport | Frozen client/frame | Frozen viewport |
|---|---:|---:|---:|---:|
| C1 | 537 | 28734 | 20804 | 49031 |
| C2 | 2094 | 113743 | 65626 | 177435 |
| F1 | 658 | 28892 | 21012 | 49254 |
| F2 (diagnostic; settle fail) | 2497 | 114271 | 66379 | 178163 |

All 8 attempted, 6/8 strict. Pinned toolbar 0/748/123/937, settings 0/748/0/748, search 0/0/123/189, status 501/1222/503/1222. C1/F1 settings symbolic tint now exact (old 35 opaque pixels ref RGB46,52,54 to black, frozen GResource Adwaita CSS .background line5 and button line215 set #2e3436). DPR2 settings difference before owner correction confined device bbox [34,28,65,59]; allocation 16x27 intact. Firefox primary and secondary separate 55/68 at 1x, 86/103 at 2x diagnostic. Logical client primary [165,15,16,16], secondary [370,15,16,16]; changed device bounds F1 [165,15,179,29]/[370,15,385,30], F2 [330,30,359,59]/[743,30,768,58]. Example F1 primary 95,99,100 ->95,100,100 (6px), secondary 248,246,236 ->248,247,236; F2 primary 134,137,138 ->134,138,138 (8px), secondary 254,254,253 ->255,255,253. Shared entry masks/PNG composition owner port-vgtk-2. Pinned status now only process-count label, C1/F1 bbox [102,131,182,140] and C2/F2 [204,262,364,281] device. Diagnostic +1 device x translation gives 0 at C2/F1, C1 weighted ink centroid +0.502 logical px; unshifted counts above. GtkBox processesLabel packStart(expand=true,fill=false,padding=0), actual text identical. No app-local alignment offset. Shared specs routed via lil xan.

Named F2 settling limit: after caret correction, 17 pinned trace frames: both CPU/memory graph change on every 1->2 through 16->17 pair, interval 695..1550 ms vs upstream taskmanager refresh 750 ms (settings.ts:20; worker schedule/collectData; view.ts adds peak on sampleSequence). Caret 68 device pixels at frame bbox [374,88,375,121] on 2->3,3->4,4->5,6->7,7->8,8->9,9->10,10->11,11->12,12->13. No icon pixel/state changes; settings force ready/opaque and computed RGB46,52,54. Example 1->2 CPU30 mem60, 16->17 CPU30 mem60. Frozen live-data candidate trace 16 frames, graph changes on all 15 pairs, intervals 696..1965ms; caret on 1->2..10->11 and 13->14,14->15; rows197px on 8->9 and 9->10; status166px 1->2. This is the candidate using live data, not an independent frozen-ref trace. Coordinator holds further sampling work, names live app F2 settling limit. No gate weakening, no masks in raw comparisons, no app timer changes. Original ordered frame PNGs and frames.json in .parity/taskmanager-pixels-a8e483fe-trace-{fixture,frozen}/candidate-firefox-2x-settle-frames; compact per-pair reports and exact widget comparisons in parity-widgets. Frame observations precede screenshots; actual PNG diffs are authoritative. Both trace runs fail the original settle gate. Full frozen parity still not reached.

Owner c47c0d19b030ec25f4e2516bd182097453effe96 resolves 16 logical scale1/2 toolbar icon URLs, selects device scale, falls back to scale1 only if selected scale absent. Identify remains hidden and lookup skipped by default. Actual GuestIconLookup read-only packed rootfs probe (Tango theme, inherited Adwaita) selects /usr/share/icons/Adwaita/16x16/categories/preferences-system-symbolic.symbolic.png (16x16 SHA256 32b6e36d82bc803d20c8ccd36446d471f66a90ad518d32d7ada622f32385517f) and /usr/share/icons/Adwaita/32x32/categories/preferences-system-symbolic.symbolic.png (32x32 SHA256 b29fcf65d80f8278ab9723615123c41030de4c586a57e41d0bedb4a0769d14c6). Rootfs SHA256 e2873ca7a9139f891eba135af30e6b35adf9b31fc9c70a9b8bae75ef721dbcb9. Repro rootfs-icon-lookup.mjs and verified JSON in parity-widgets. Private 4cd7cb044c20baae8cbf9571b664738b9e9514cd / be9203d178c61ef124b161c2338fec04212b4025, protected site 38f40d9b2672f40d; strict TS, protected build, 25/25 owner units pass. No Cairo overlay in owner commit.

Final DPR correction: owner commit c47c0d19b030ec25f4e2516bd182097453effe96; private tested commit 4cd7cb044c20baae8cbf9571b664738b9e9514cd / be9203d178c61ef124b161c2338fec04212b4025, protected site 38f40d9b2672f40d. Strict TS and 25/25 owner tests pass. All eight attempted, six meet strict settle gate. Raw client/frame counts identical:

| Cell | Pinned frame | Pinned viewport | Frozen frame | Frozen viewport |
|---|---:|---:|---:|---:|
| C1 | 565 | 28803 | 20804 | 48987 |
| C2 | 1346 | 113107 | 64887 | 176545 |
| F1 | 658 | 28888 | 20994 | 49216 |
| F2 diagnostic | 1749 | 113469 | 65664 | 177425 |

Settings/Identify region 0/0/0/0 in each matrix, including F2 diagnostic; 748 DPR2 settings pixels eliminated. Pinned search 17/0/123/189 (C1 17 caret-phase pixels at [187,14,187,30]); frozen search 0/0/123/257 (F2 189 icon plus 68 caret-phase pixels). Pinned status 501/1222/503/1222, unchanged residual. Frozen rows and headers reflect live-data difference; no parity claim. F2 remains diagnostic only; no additional retry or altered gate/timer, per coordinator. Full frozen parity still blocked. Detailed raw counts in parity-widgets/green-tip-dpr-matrix.json and original .parity/taskmanager-pixels-a8e483fe-dpr-{fixture,frozen}. Shared specs and final settings proof routed to lil xan.

## 2026-11-26: entry border, integrated image allocation, picker and caret

Run A isolated shared 2caa961b atop the prior provider stack, with no production shared-file changes. Private ffcde5b0dd21cad1024de2c4c5d183d99bf6f3e5 / 5772c372989f5b702f060a2734f18b97a4cec46c, site 85f2b27c27a7dac5. Coordinator-approved retention of prior unrelated browser test fixture on cherry-pick. Strict TS, 23/23 owner units, 1/1 entry border oracle. Eight strict capture prerequisites pass; all raw RGBA counts below, no masks, no alignment/rescaling.

| Cell | A pinned client/frame | A pinned viewport | A frozen client/frame | A frozen viewport |
|---|---:|---:|---:|---:|
| C1 | 336 | 28531 | 20592 | 48819 |
| C2 | 1375 | 113015 | 64862 | 176606 |
| F1 | 418 | 28610 | 20760 | 48984 |
| F2 | 2713 | 114356 | 66413 | 178188 |

A pinned search 32/68/140/257, frozen search 32/128/140/257, settings 255/1075/255/1075. Entry border exact; remaining caret and Firefox icon compositing differences. C1 reference caret x31, y8..24 #2e3436 vs candidate x25 black, C2 reference caret x62..63 y16..49 and candidate absent. All 12 legend-dot crops exact. Evidence .parity/taskmanager-pixels-2caa961b-A-{fixture,frozen}, .parity/stack-2caa961b-A/widget.

Initial B image commits required newer shared GtkContainer and registry dependencies. With coordinator approval, aborted partial B and composed B/C from native-integration-base b755887c, owner snapshot, Pango/Cairo 7af4b65/98b5ebb, WM placement/focus 3011689/8d195f7/170041f/79e7971, 85a15dd3 and 2caa961b. Includes integrated f0986494 allocation fix and 28d1ae34 process-owned picker bridge, generic a0d74e46 opt-in registry. Approved conflict resolution preserves prior guestText scoped options + Cairo API, dom/types identity + setSize options, incoming WM status docs, canonical pixbufPng implementation. Owner d05bdaae declares optInKeys and tests forwarding only for enabled port, plus fixture validation before serving. No shared source edits committed to owner branch. 24/24 owner units, shared entry/image/picker 5 pass/1 host icon skipped; production/protected build checks pass. B/C runtime 8ba2b70ba1bf9869c8d5f87e273102c069108e9f / bb748ce17e0f134b735a485c6171655bb80bd0d9, site 19e8bcab27b6c639. Test-only followup 0ef644c0 and dd24df0c do not change built runtime.

NP2 stage was freed; coordinator approved staging from retained NP2 www, exact source audit, owner Cairo rasterizer pair and NP2 C-kernel pair, 163 staged files. SHA256 provenance and build logs .parity/master-9388e75/.parity/stack-2caa961b-BC. Initial protected fixture boot timed out because obfuscation removed injection marker. Production-style CDP boot diagnostic succeeded. Explicit unprotected fixture input public/native/session/kernel-proc.mjs (SHA256 a2de9bcac87371f05416c996b3fe7cb9b73d0b1bc29ed2598b0abca7f4c54329) differs from protected served kernel bytes; only fixture mode serves the validated overlay, logs source and overlay SHA256. Frozen mode serves unchanged protected bytes. Initial failure kept, not a parity cell.

| Cell | B/C pinned client/frame | B/C pinned viewport | B/C frozen client/frame | B/C frozen viewport |
|---|---:|---:|---:|---:|
| C1 | 1076 | 29318 | 21317 | 49550 |
| C2 | 3755 | 115489 | 67363 | 179111 |
| F1 | 1175 | 29418 | 21511 | 49748 |
| F2 (diagnostic; settle fail) | 3516 | 115317 | 67444 | 179241 |

B/C strict gates 6/8; both F2 fail identical-consecutive-frame settle despite active/documentFocus/entry focus/zero animations. Approved unchanged pinned F2 retry also fails; no further retry. Pinned search 32/128/140/257, frozen 17/128/140/257; settings 143/768/143/768, status 852/2709/858/2141 pinned (F2 diagnostic). Settings image allocation restored 16x27. Pinned status text same as A; observed process-count dark glyph bounds x102..181 A/ref vs x101..180 B/C. Shared GtkBox integer alignment/pack.fill changes present; cause not yet proven. No owner-specific CSS correction. Rows/empty/titlebar exact on accepted pinned cells. B/C raw evidence .parity/taskmanager-pixels-2caa961b-BC-{fixture-v2,frozen,fixture-F2-retry,identify}; compare logs .parity/stack-2caa961b-BC-{pinned,frozen}-comparison.log. Separate C1 opt-in live picker passes, real terminal vo-window-3 PID23 selected as xfce4-terminal (WASM) PID23, Escape cancellation true. No opt-in visual parity claim; default remains off.

Run D adds only shared caret 091267a3 to B/C (private bcc6deac1f23504919d97f6739d4403aa7dcf512 / c688dbeb691fec19ce4f2a2c3f94c0d89a0e262e; protected site e3af89cf03bb7371). Strict TS and protected build checks pass. All eight cells attempted, 6/8 strict gates. Unmasked RGBA differences:

| Cell | D pinned client/frame | D pinned viewport | D frozen client/frame | D frozen viewport |
|---|---:|---:|---:|---:|
| C1 | 1044 | 29272 | 21300 | 49486 |
| C2 | 3604 | 115362 | 67136 | 178754 |
| F1 | 1158 | 29396 | 21494 | 49730 |
| F2 (diagnostic; settle fail) | 3400 | 115151 | 67412 | 179206 |

D search 0/0/123/189 in both pinned and frozen (F2 diagnostic only). Chromium search exact at both scales. Firefox remaining icon compositing; caret correction did not resolve F2 full-frame settling. Both F2 active/document focus/entry owner correct, zero animations; no accepted main images and no gate weakening. Pinned settings 143/768/143/768, status 852/2709/858/2141, legend 37/44/22/36; titlebar and pinned process rows exact in accepted cells. C1 settings glyph diff bbox x17..32 y14..29, 35 opaque pixels expected #2e3436 instead #000000, indicating remaining symbolic color/composite problem, not allocation. Status diff bbox x9..181 y131..140. Relayed shared findings to lil xan; no app-local CSS override. Evidence .parity/taskmanager-pixels-091267a3-D-{fixture,frozen}, raw-comparison.json and raw diff PNGs, logs .parity/stack-091267a3-D-{pinned,frozen}-comparison.log. Live process data not masked. Exact full frozen parity 0/4. Native taskmanager and Identify default off. No push.

## 2026-11-26: Broadway toolbar + exact rounded legend dots

Owner commit 6c4585e0: process-window.c:318-324 hides Identify without an X11 display. Broadway is not X11. Toolbar now uses BOTH_HORIZ and Identify is hidden by default. Native-only extension `?native-taskmanager=1&taskmanager-identify=1` opts in to the process-owned kernel picker; the worker receives the explicit flag through NativePortContext.search and guards the intent as well as the view. Default remains off. Worker tests verify both flag states, no picker invocation and no Identify icon lookup without the flag. The opt-in interaction is a named difference, never a parity cell.

Private prior 4e13269 stack with owned 7a547959 plus six unmodified shared Cairo TS commits 00b2014c, dd1a820c, 6471f37f, 9187ea04, 5457a591, b56722fc, rounded label f1c9008a, BOTH_HORIZ tool button 35fe7a2f. No conflict. Private f5580f7e45dc848c682b68d69edfef536ab67f7c, tree f3b02e0c924a139262183ebdbf2cbb38b341818f, candidate d63e0e9f7ee3a2ce. Strict DOM TypeScript and 23/23 units. Toolbar geometry in every cell: 400x45, settings (4,4,43,38), alignment (49,6,346,34), entry (156,6,239,34), Identify hidden. This resolves the previous host 226 vs frozen 239 width mismatch: earlier isolated probe used ICONS and two buttons, not Broadway's actual toolbar. All 12 colored legend-dot crops exact with shared TS Cairo; entire legend residual 37/44/22/36 (C1/C2/F1/F2), outside the rounded dots.

All eight strict prerequisites passed for f5580f7e/f3b02e0c. Unmasked RGBA differing pixels:

| Cell | Private commit / tree | Pinned client/frame | Frozen client/frame | Pinned viewport | Frozen viewport |
|---|---|---:|---:|---:|---:|
| C1 | f5580f7e / f3b02e0c | 807 | 21048 | 28958 | 49236 |
| C2 | f5580f7e / f3b02e0c | 2890 | 66431 | 114352 | 178047 |
| F1 | f5580f7e / f3b02e0c | 831 | 21173 | 28967 | 49321 |
| F2 | f5580f7e / f3b02e0c | 4085 | 67785 | 115614 | 179311 |

Pinned toolbar 758/2763/808/2704, settings icon 255/1075/255/1075, focused entry 503/1688/553/1629, header 1/1/1/1, rows/empty/titlebar zero, status 0/0/0/1222, CPU plots 3/28/0/42, memory plots 8/54/0/80. Real GTK image in toolbar shrinks from expected allocation 16x27 to 16x16 after async setFromFile, because GtkImage.update resets style.height=16px despite BOTH_HORIZ height:auto. Relayed to vgtk owner; no app-specific style override. Search entry focus border difference dominates; standalone native GTK 3.24.49 with exact 239x34 upstream entry properties and true focus=1, flags=160, GDK_SCALE=1 and 2 gives 0/8126, 0/32504, 0/8126, 0/32504 against pinned reference. Candidate C2 border 1620, other 68, icons 0/0; F2 border 1372, other 68, primary 86, secondary 103. C1 icons both exact, F1 primary55/secondary68. Native focused oracle and exact crop evidence relayed to port-vgtk-2. Initial unfocused GTK draw and 2x destination with GDK_SCALE=1 are rejected/diagnostic only; neither used as the exact oracle. Evidence under .parity/stack-35fe7a2f/widget, source and compact JSON in parity-widgets; complete raw matrices .parity/taskmanager-pixels-35fe7a2f-{fixture,frozen}.

Opt-in initial test on f5580f7e blocked at Identify visibility because src/dom/nativeSession.ts filtered the custom query key. Coordinator-approved temporary private 1b9b2841 forwarded exactly one query key and proved visible=true, entry (173,6,222,34), main capture and normal prerequisites, but missing shared WM crosshair provider prevented picker interaction. The private diagnostic commit was discarded and replaced by shared 6dfe3f9c; no owner shared-file edits. With xfwm 43b3b24b and 6c342a46 real crosshair provider, latest private 4bd5a0d3cc644d43704ac9ae14a7966575e6caed tree 07ae3ac9c99bf1c373095230412c320c3b3d3ee7, candidate 27dc9bd296470962, strict TS +23/23. Env commits 4b429649 and 11b5f3a0 deferred with coordinator approval: 4b429649 conflicts on worker initialize RPC signature (needs newer 15222312/1073e8ad), aborted without shared conflict edits. Static env audit: sessionPage.ts sends nativeDataDirs as desktopEnvironment; NativePortRuntime merges it into taskmanager ctx.env/services.env. However shared GuestIconLookup was constructed from initial sessionEnv XDG_DATA_DIRS=/usr/share and scopeProcessServices retains shared icons. Full frozen icon lookup search order not established on this private stack; 4b429649/11b5f3a0 are pending integration. Actual titlebar/clear icon captures pass, but that is not proof of identical icon search order.

Latest default-off provider stack 4bd5a0d3 / 07ae3ac9: pinned and frozen browser runs each exit 0, strict capture prerequisites 8/8. Exact unmasked RGBA counts:

| Cell | Private commit / tree | Pinned client/frame | Frozen client/frame | Pinned viewport | Frozen viewport |
|---|---|---:|---:|---:|---:|
| C1 | 4bd5a0d3 / 07ae3ac9 | 807 | 21063 | 28995 | 49202 |
| C2 | 4bd5a0d3 / 07ae3ac9 | 3005 | 66412 | 114585 | 177898 |
| F1 | 4bd5a0d3 / 07ae3ac9 | 831 | 21173 | 29004 | 49360 |
| F2 | 4bd5a0d3 / 07ae3ac9 | 4085 | 67787 | 115686 | 179413 |

Toolbar and legend region counts unchanged from f5580f7e; pinned C2 variation is recent graph samples, CPU 48/mem149 instead of 28/54. All four toolbar proofs exact allocations with Identify false. Frozen process data remain real and unmasked. Raw evidence .parity/taskmanager-pixels-35fe7a2f-provider-{fixture,frozen}, compare logs .parity/stack-35fe7a2f/{pinned,frozen}-provider-comparison.log. No exact full frozen cell.

Separate opt-in C1 on 4bd5a0d3 / 07ae3ac9 with shared 6dfe3f9c and 6c342a46 proves Identify visible=true, entry (173,6,222,34), main capture and all regular prerequisites, target terminal launch and real PID row. Interaction fails timed out live crosshair; normal cursor remains. No claim of live identify pass. Native worker uses WindowList.pickWindow, which is absent in src/vgtk/platform/types.ts:151 and wmClient.ts:35, and scoped services share that windows object. Kernel facade and WM provider already exist, but no process-owned RPC binding from native worker to kernel picker. Native-port-plan-2 owns this bridge (coordinator relayed 15:37Z). It must validate registered caller PID and propagate cancellation; no fake PID or direct global WM bypass. Opt-in evidence .parity/taskmanager-pixels-35fe7a2f-provider-opt-in, retained error and raw main capture. Port-vgtk-2 owns GtkImage height reset after async setFromFile, search-entry border/focus ring and Firefox icon density. Shared env commits deferred as above. Coordinator confirmed no more shared corrections ready at 15:39Z. Exact parity NOT DONE. No push, default off.

## 2026-11-26: shared vgtk 58cdc75 + XFWM 79e7971 matrix

Toolbar height first: **45px in C1/C2/F1/F2**, previously 42px. GtkSearchEntry now uses entry.search and is 226x34 at (169,6). Graph y45, scrolled/tree header y146 and process rows y171 are restored. Shared ce94bc16 fixes the 3px downstream shift. Strict DOM TypeScript and 22/22 taskmanager units pass.

Reused detached private tree on 9388e75: 37eb4bd/c41f9a9, raw Pango 7af4b65 and Cairo 98b5ebb, XFWM through 79e7971 (default placement and frame focus, no opt-in query), shared vgtk through 58cdc75, owned 8710e02. Private commit 4e13269d409772ad763bccc4bc01cdaae2afb9b6, tree 3a4ef996aeccd8b81b4004404fb206ecf88e9071, site 3788f819837f88ea. Resolved d642a24 guestText.ts conflict only by preserving both scoped font options and the previous Cairo surface API/disposal; prior WM types conflict resolution remains. No shared changes on the owned branch. Pinned native rasterizer pair from held17/98b5ebb reused with verified SHA256.

Initial pinned C2 failed the two-identical-consecutive-frame settle gate despite active=true, documentFocus=true, owner Task Manager, zero animations. Coordinator-approved retry on the exact same site, no changed gates, passed. Three original accepted fixture cells and C2 retry linked in .parity/taskmanager-pixels-58cdc75-fixture-accepted; original failure retained separately. Frozen all four pass. Accepted strict capture prerequisites 8/8 (identity, placement, focus, Cairo, Pango, clear icon, viewport dimensions, fixture proc bytes when applicable). Raw unmasked differing RGBA pixels, no rescaling, no coordinate alignment or masks:

| Cell | Private commit / tree | Pinned client/frame | Frozen client/frame | Pinned viewport | Frozen viewport |
|---|---|---:|---:|---:|---:|
| C1 | 4e13269 / 3a4ef99 | 1738 | 21994 | 29933 | 50223 |
| C2 | 4e13269 / 3a4ef99 | 6259 | 69749 | 117988 | 181503 |
| F1 | 4e13269 / 3a4ef99 | 1702 | 22044 | 29898 | 50276 |
| F2 | 4e13269 / 3a4ef99 | 7112 | 70814 | 118765 | 182576 |

Pinned client region counts on the same commit/tree, order C1/C2/F1/F2: toolbar 1477/5541/1465/5204, search 1160/4245/1148/3908, toolbuttons 317/1296/317/1296, CPU plot 3/46/0/42, memory plot 8/78/0/80, status 0/0/0/1222, header 1/1/1/1, rows/empty/titlebar zero in every cell, legend 249/593/236/563. Real process data remain a named live-versus-pinned difference; do not mask them or substitute pinned fixture as release oracle. Frozen 0/4 exact, pinned 0/4 exact.

Widget-level repro sent to port-vgtk-2 via lilxan-ask. Host GTK 3.24.49 isolated upstream process-window.ui toolbar 400x45, min/nat 253x45; buttons (4,4,37,38) and (41,4,37,38), image alloc (14,9,16,27) and (51,9,16,27); inner toolitem/alignment (80,6,315,34), search min/nat168x34 alloc (169,6,226,34). Candidate agrees, but reference entry visible border (156,6,239,34). Thus no justified taskmanager alignment tweak. Frozen manifest GTK 3.24.53 f90db0289333c52b86b08060d6c5ee49742adb28; recovered GResource byte-identical directly from frozen xfce4-taskmanager.wasm at offset 9688592, length 1685884, SHA256 de361e578853cdc08518ee54243af96ed3cc224658d2f3c7381f1e7c4acd6cc0. Frozen Adwaita CSS SHA256 311834c1118157502b3b31259dbb71a97d5fe4cc2ba273ae81c2c6caa0d1c892, entry min-height32 padding8 border1 radius5, left/right image margins6, focus inset1. No special entry.search rule except emoji picker. Frozen settings.ini Tango, DejaVu Sans 9; actual app Sans 10.

Legend independent native GTK gtk_widget_draw 16x17 device-scaled at 1x and 2x gives zero diffs against all 12 reference dot crops. Client bounding boxes (13,577,16,17), (134,577,16,17), (265,577,16,17). Candidate C1 dots 70/74/74, C2 182/182/185, F1 70/72/72, F2 175/176/176. Source upstream process-window.c:389-418 GtkLabel(NULL), size request16x16, CSS border-radius50% and #aed581/#fff176/#e57373; gtk_label_draw -> gtk_css_gadget_draw -> gtk_css_style_render_background -> _gtk_rounded_box_path -> cairo_fill. Shared CSS rounded background rasterization remains the blocker. Native C probes, comparison driver and compact evidence committed in parity-widgets; all raw crops, PNG diffs, direct native oracle, extracted CSS, provenance and logs retained in .parity/stack-58cdc75/widget. No shared correction newer than 58cdc75 available at completion per coordinator. Default-off, no push. Exact parity NOT DONE.

## 2026-11-26: held-17 kernel and guest Cairo graph integration

Private detached 9388e75 stack: 37eb4bd and c41f9a9 (kernel lstat/picker), 7af4b65 and 98b5ebb (shared text/Cairo bridge), owned 1c7753c. The font catalog initializes and strict DOM TypeScript and all 22 units pass, including the kernel picker. No shared source fixes in the owned branch. The graph port 35e85eb requires the Cairo bridge; integrate that dependency before the taskmanager commit.

The graph renderer now uses guest Cairo image surfaces, preserves the upstream path and dash state, paints the logical-scale graph source into the device-scale destination via Cairo, and transfers final opaque RGBA to the canvas with putImageData. No Canvas2D path fallback. Direct upstream C oracle: 24 cases, CPU and memory/swap, light and dark, 100x30/197x83/198x83, 1x/2x, 715700 exact RGBA pixels, 0 differences. Source process-monitor.c SHA256 4c267e33eb20a1983dc5d84d9f31ad2d874db3ad76040562073b07e25c2a4845; extracted upstream paint functions with explicit allocation and a zero sentinel for the final history read, compiled against native Cairo 1.18.4. Source, driver, hashes, logs and staging recipe retained in .parity/master-9388e75/.parity and .parity/stack-held17-cairo. Guest rasterizer mjs SHA256 5e9e65dbd5a3ff2ba89e04e8468769c931080302fd30abc8bc6b8c4352ea9b46, wasm SHA256 1a0b852785a3e52033076f5f08cbf7b640c8bada8f1e80b1d86651536aa64c2b.

Original requested stack site 2ec34992f07f174a: all eight main cells attempted; strict titlebar focus fails and frame is (0,27,400,630) instead of (440,85,400,630). Unmasked diagnostic actual-client crops / full viewport counts, C1/C2/F1/F2: pinned client 35485/125128/35465/125178, viewport 599977/2393676/600047/2393619; frozen client 40763/140068/40772/140261, viewport 599998/2393676/600039/2393658. Not passing release captures. Raw evidence .parity/taskmanager-pixels-held17-cairo-base-{fixture,frozen}.

Coordinator approved private integration of xfwm 3011689, 8d195f7 and 170041f, with xfwm-frame-focus=1. The types.ts cherry-pick conflict preserves the kernel identity setter and xfwm setSize options. The graph candidate 265daf8156e06228 passes strict compile and 22/22 units; pinned four main captures pass settled focus, placement, Cairo/Pango and actual proc-fixture proof. Identity gate is explicitly disabled for collection because the shared NativeViewOptions lacks desktopId/iconName; the resulting absent titlebar identity remains a release failure. Original pinned clear interaction was blocked by an obsolete CSS selector after main capture; the harness now uses the actual input parent, retains the same interaction assertions and records its CSS class.

Raw initial pinned candidate client counts 35260/124541/35247/124588, full frame 35653/125986/35623/126090, viewport 64120/238632/64099/238690. No masking, resizing or viewport alignment. Pinned widget-local graph diagnostics (not release comparisons) compare each actual plot allocation to the corresponding GTK plot allocation: CPU/memory 3/8,28/54,0/0,42/80 versus Canvas2D baseline 670/721,3300/3519,670/719,3300/3511. Remaining plot pixels lie in recent-sample regions; timing is a possible cause, not proved. The shared search entry uses g-searchentry rather than entry.search, actual x179 y6 w216 h17 with zero padding; GTK natural entry is 168x34. Toolbar 42px vs GTK 45px, moving tree rows 3px up; toolbutton image 16x24 vs 16x27. Fixed-region toolbar differences 9605/38468/9605/38468, header 3347/11985/3347/11985, rows 14605/47262/14605/47262, empty region zero in all cells. Titlebar icon 393/1445/376/1502. Reported to lil xan; no taskmanager-specific style override, fake identity or coordinate adjustment. Shared legend rounded background/frame and live process history remain differences. Exact parity NOT DONE, default-off.

Frozen graph candidate all four cells completed (exit 0); focus, placement, Cairo/Pango and clear-icon interaction pass. Raw unmasked client/frame/viewport differences against ref-aefc3ef:

| Cell | Client | Frame | Viewport |
|---|---:|---:|---:|
| Chromium 1x | 40541 | 40934 | 69404 |
| Chromium 2x | 139498 | 140943 | 253578 |
| Firefox 1x | 40514 | 40890 | 69362 |
| Firefox 2x | 139508 | 141010 | 253659 |

Evidence .parity/taskmanager-pixels-held17-cairo-graph-{fixture,frozen}; raw-comparison.json, raw PNG diffs and graph-widget-local-diagnostics.json (fixture) retain exact counts. No identity pass; the titlebar still has image-missing.png. No exact release cells pass.

The corrected pinned harness rerun also exits 0 in all four cells. Raw client 35260/124530/35247/124588, full frame 35653/125975/35623/126090, full viewport 64138/238494/64064/238713. Evidence .parity/taskmanager-pixels-held17-cairo-graph-fixture-clear. The shared CSS node remains g-searchentry and the gate proves actual initial guest icon, typed symbolic icon, and cleared hidden state; no styling workaround.

Coordinator then approved private shared identity 6558280 (cherry-picked 9eb8225). Owned 593517b restores desktopId=xfce4-taskmanager.desktop and iconName=org.xfce.taskmanager on view.open. Sources: upstream 1.6.0 xfce4-taskmanager.desktop.in and process-window.ui:8 icon_name; wasm/xfce/taskmanager-wasm/build-taskmanager-wasm.sh:133 installs the desktop file and :138 the real application icon PNGs. The port test verifies these values plus actual launch argv[0] forwarded by NativePortRuntime. New candidate 835bea73a5d62fbd passes strict DOM TypeScript and 22/22 units. Requires 6558280 before applying 593517b; no bare-master build claim. Browser matrix enables the strict identity gate.

Final identity-enabled candidate 835bea73a5d62fbd: both four-cell runs exit 0, all strict capture prerequisites pass (focus, exact placement, real identity, Cairo, Pango, clear icon, and pinned proc bytes). Canonical desktop ID xfce4-taskmanager, actual launch program xfce4-taskmanager, loaded 64x64 PNG at titlebar rect [12,5,20,20]. Exact titlebar zero in all eight captures. Unmasked raw RGBA counts:

| Cell | Pinned client/frame | Frozen client/frame | Pinned viewport | Frozen viewport | Titlebar pinned/frozen |
|---|---:|---:|---:|---:|---:|
| chromium 1x | 35260 | 40541 | 63482 | 68763 | 0/0 |
| chromium 2x | 124541 | 139479 | 236275 | 251221 | 0/0 |
| firefox 1x | 35247 | 40514 | 63477 | 68704 | 0/0 |
| firefox 2x | 124588 | 139508 | 236356 | 251132 | 0/0 |

Exact full frozen comparison still 0/4. Evidence .parity/taskmanager-pixels-held17-cairo-identity-{fixture,frozen}, including all main PNGs, allocation, interaction, focus, Cairo proofs, raw diff PNGs and raw-comparison.json. Both raw comparison logs and build/unit/browser logs retained in .parity/stack-held17-cairo. Shared GtkSearchEntry CSS-node regression remains the major client geometry blocker; no owner-side CSS or identity workaround. The observed multiline tree markup commit 4095d7f is not that fix and is not integrated. Preserve default-off; no push.

## 2026-11-26: master 9388e75 compatibility

Detached master 9388e75 plus the 29 taskmanager-owned files from Lane B 4f1b451, with owned fix 1c7753c. NativeViewOptions on master lacks desktopId and iconName; removed both rather than cast or modify shared interfaces. Filter icon wire values are plain {url,symbolic} objects (including structured-clone test). GtkToolItem border-width=2 replaces the temporary GtkAlignment padding now that 7f58038 is on master. Master also contains 316203c and 32b5d64. No shared source edits, no push, native flag remains default-off.

Strict DOM compile with --allowImportingTsExtensions: PASS, zero errors. Fresh CJS unit build and tests: 21/22 pass; kernel-pick.test.mjs fails because master facade.pickWindow is absent (shared API not merged). All other units pass. Private site d69edf5665773424 built from detached source with Lane B staged native binary assets; manifest and rasterizer input hashes recorded in .parity/stack-master-9388e75/input-sha256.txt. No private held-17 identity shim or unmerged Cairo b7e0871.

All eight candidate cells (pinned and frozen, Chromium/Firefox 1x/2x) were attempted. Each fails before rendering the taskmanager: "No guest font matching Sans 10". There are no valid candidate client images and no new differing-pixel counts. Identity prerequisite was explicitly unavailable on master; no claim of passing strict visual gates. Failure PNGs and JSON preserved in .parity/taskmanager-pixels-master-9388e75-{fixture,frozen}; browser logs in .parity/stack-master-9388e75.

Root cause: GuestFileSystem.metadata calls lstat unconditionally (9b4fc38), createSessionFiles forwards normal paths to files.page, but both master nativeFs.ts and kernel-fs.mjs lack lstat. GuestFontService.list skips failed stat entries, leaving an empty font catalog even though the staged rootfs contains real DejaVuSans.ttf and Fontconfig aliases. Direct master KernelFs probe: list and stat succeed, lstat throws "unknown fs operation lstat". Reported to lil xan. Do not substitute host fonts, fake metadata, patch shared files in this port, or mask failed cells. Await the owner filesystem contract fix and picker/identity integration. Cairo bridge b7e0871 is still not merged. Exact parity NOT DONE.

## 2026-11-26: held-22 through held-24 takeover

Owned work committed locally as 13ed0fd on claude/port-taskmanager. The existing worktree is on the private integration branch, so an alternate index was used to commit only owned taskmanager files without disturbing the shared integration overlay. The supplied historical 769097cf is absent from the local object store; the existing held-21 evidence and source overlay were retained. The port remains default-off. No push.

Shared vgtk stack applied privately: 75d6cf2 (scrolled shadow), 392c6e6 (paned allocation), 74ae4d3 (mandatory deferred observer), 8a03c36 (additive toolbar margins). The production shared files match the owner commits; earlier local browser tests were preserved while applying the test hunks. Held-24 verification: vgtk browser 209/209 in both engines, vgtk Node 85/85, taskmanager Node 20/20.

Two invalid staging attempts are preserved in .parity/stack-held24 and .parity/taskmanager-pixels-held24-invalid-staging. The first lacked the window identity helper; the second staged an obsolete text rasterizer without vgtk_text_font_metrics and aborted tree measurement. Neither is valid visual parity evidence. The corrected staging recipe .parity/stack-held24/build-pinned.sh verifies the prior rasterizer pair (mjs SHA256 9302a36a00f53d01ca927f7937d9328b9124a11b3aa9826685d9f04b10241c81; wasm SHA256 536d457fcca2d7fed6dbfb8918f494a036ee7e97f234eaa43e59ff39bfd43e7a) and identity helper inputs. Capture harness now logs allocation and browser exceptions, including Firefox BiDi exceptions, and rejects rasterizer ABI aborts under the strict Pango gate.

Correct rasterizer site c84cbaea3d32bbe9, held-24 without GtkAlignment: all eight strict capture cells completed. Exact RGBA differing pixels:

| Cell | Pinned client | Frozen client | Pinned viewport | Frozen viewport |
|---|---:|---:|---:|---:|
| Chromium 1x | 21848 | 30284 | 50032 | 58466 |
| Chromium 2x | 69883 | 98689 | 181600 | 210325 |
| Firefox 1x | 21754 | 30171 | 49975 | 58400 |
| Firefox 2x | 69633 | 98419 | 181253 | 210184 |

Pinned fixture is diagnostic only; frozen ref-aefc3ef is the release comparison. Exact titlebar and empty viewport remain zero differences; tree widths restored to 84/39/73/93/44/94. The held-24 margin on the GtkBox approximation of GtkAlignment increases toolbar height from 45px to 46px, shifting downstream content one pixel. Host GTK 3.24.49 probe using upstream process-window.ui (.parity/stack-held24/toolbar-gtk.c and log) confirms GtkAlignment ignores CSS gadget margins; native toolbar height is 45px. The probe also shows native GtkToolButton centers its image horizontally while the vgtk inner GtkBox left-aligns it. Both observations were sent to lil xan for port-vgtk.

Owner GtkAlignment commit 316203c applied privately. Taskmanager now uses xalign=1 and xscale=.4 from process-window.ui; the upstream GtkToolItem border_width=2 inset is represented by alignment padding until a generic toolitem border-width API exists. vgtk Node 86/86, taskmanager Node 22/22, vgtk browser 212/212 in both engines. Private build b5f72974554b65f1 passes four strict fixture captures. Toolbar height 45px restored. Pinned client 5280/21759/5286/22806, toolbar 3682/14463/3687/14319, header 1/1/16/42, process rows/titlebar/empty viewport 0/0/0/0 (C1/C2/F1/F2); pinned full viewport 33500/133493/33507/134590. Frozen client 25533/85211/25601/86497; frozen full viewport 53727/196874/53826/198270. All eight strict capture prerequisites passed; 0/4 exact frozen cells. Evidence .parity/taskmanager-pixels-held24-alignment-{fixture,frozen}, including unscaled RGBA diffs, allocations, browser exceptions and viewport reports.

Remaining toolbar blocker: GtkWidget.measure replaces the GtkSearchEntry width=150px with max-content when querying the natural requisition, so GtkAlignment allocates search width 156px, x239 rather than GTK's natural 168px plus scaled surplus. Native GtkToolButton image centering also differs. Both are reported to the shared vgtk owner. Graphs still need exact Cairo path rasterization rather than Canvas2D; requested generic Cairo surface/path operations from vgtk-render through lil xan. Legend C1 residual 249 pixels comprises 218 rounded-dot edge pixels, 29 outer frame corner pixels, 2 label pixels. F2 status labels differ 1222 pixels; not exact. No fixture masking, coordinate adjustment, or screenshot replay. Exact parity remains NOT DONE.

Status of every C function in source order. Implemented means an identified JS counterpart exists; it does not assert line-by-line or exact visual equivalence. Until individually audited, implemented counterparts remain NOT DONE for the release gate. Non-Linux backends are not compiled by the pinned wasm target.

Parity is NOT DONE. Real-session main-window captures completed against frozen ref-aefc3ef (native base 0a2a5de8c9da0b53). All exact gates failed. No native default takeover.

Private integration only: 01e5b8e (kernel Worker) and claude/vgtk-hooks at 21582d9, merge 3360c2b. 59cc191 bridges real ProcFs read/list/stat and acknowledged kill RPC; 5b3f1c1 verifies them against the actual kernel Worker. STOP/CONT and nice priority remain unsupported by the kernel; native process identity is absent from ProcFs. No synthetic accounting or host PID substitution.

### Exact RGBA main-window results

Both candidate sites used the frozen reference's wasm binaries and real session data, with native-taskmanager=1 and kernel=worker. Each comparison is an unscaled client crop at the selected DPR, not a fixture. All dimensions match (400x600 CSS pixels). Dynamic process data is not masked, so the missing native PID and real live samples contribute to the measured difference.

| Engine | DPR | Pixels | Baseline 2a07d42599336d0e | Allocation fix 60950f0dd5e836fb |
|---|---:|---:|---:|---:|
| Chromium | 1 | 240000 | 196669 | 191832 |
| Chromium | 2 | 960000 | 780665 | 758637 |
| Firefox | 1 | 240000 | 197021 | 191108 |
| Firefox | 2 | 960000 | 781141 | 755553 |

Baseline and revised PNGs, viewport captures, JSON provenance and exact diff images: .parity/taskmanager-pixels and .parity/taskmanager-pixels-layout, respectively. The revised site includes a5a2521 (client allocation, transient mounting); 65fbdd0 (keyboard shortcuts and signal/priority error wording) is source-tested but not included in those captures.

Concrete residuals: native 8 processes vs reference 9 (including wasm taskmanager); 1.0 GiB vs 1.3 GiB guest accounting. Native WM starts at (0,27), reference centers. Native toolbar 41px vs GTK 45px, missing search icons; native header 43px vs GTK 25px, wrapped cells vs single-line ellipsized GTK rows, theme backgrounds and header sort icon differ. Request shared GTK allocation/rendering and kernel process identity rather than hard-coded screenshot dimensions. Full smoke gates remain incomplete.

### Chromium 1x secondary-surface triage

First reference captured real context menu (250x145) and kill confirmation (447x112). Candidate menu is 147x135 rounded raster bounds, with 20728/36250 differing pixels; confirmation content is 500x92 within a 500x438 outer frame, vs reference 447x142 outer frame. The confirmation content crop is not the full native client (blank host client below the dialog); do not count it as a complete exact comparison. Both attempts opened the candidate settings dialog (500x377 widget in 500x438 outer frame) and all candidate actions completed, including explicit No in attempt 2. Reference settings discovery timed out twice. First reference Escape also closed the parent; second attempt therefore did settings first and explicit No, but failed reference settings and subsequent menu discovery. No kill was confirmed. Evidence: .parity/taskmanager-secondary and .parity/taskmanager-secondary-r2. Harness now records actual managed client and widget rect separately and focuses the main title before settings; these last harness changes are syntax checked, not browser rerun. Settings and remaining secondary exact gates are NOT DONE. Shared natural-size transient and message dialog/button order/packing, GtkAccelLabel and focus semantics remain blockers.

## Runtime labels (vida, 2026-11-25)

The kernel owner confirmed the field in native-ports.md: /proc/PID/status contains VibeosRuntime followed by a tab and js or wasm. The patched C reader stores a display-only suffix, separate from the plain command/comm/PID, and a trailing non-expanding GtkCellRendererText preserves the suffix when the command is ellipsized. The JS port reads the same status line and appends it only in rowValues; unknown/missing metadata remains unlabeled. No ps/pgrep or process identity changes in this port. The JS suffix-cell API for narrow allocations is requested from port-vgtk.

Owned branch commits: 1f8f9df independent Meson archive link fix, bf45721 wasm patch, a39d519 JS reader/renderer, cac3e75 actual patched C reader fixture, f468ecb native fixture browser smoke. App-only taskmanager-wasm --link passed (17758369 bytes); real session app-only relink --stage=3 --only=xfce4-taskmanager passed (13565898 bytes). Actual patched C reader compiled against the private source; checks cover both labels, unknown/missing field, same PID runtime switch, plain name/cmdline. JS tests 13/13 on owned branch, 15/15 on integrated branch. Isolated real vgtk view smoke: 23 checks per Chromium/Firefox 1x/2x. All fixture evidence, not live kernel runtime labels.

Real frozen comparison on c157257138073503 (integration 7bbe2c8, vgtk f291b1a and 48bf5ab) uses unchanged ref-aefc3ef, live process data, no fixture labels:

| Engine | DPR | Pixels | Differing pixels |
|---|---:|---:|---:|
| Chromium | 1 | 240000 | 191819 |
| Chromium | 2 | 960000 | 758788 |
| Firefox | 1 | 240000 | 67745 |
| Firefox | 2 | 960000 | 240290 |

All client geometries match, exact FAIL 0/4. .parity/taskmanager-pixels-runtime-baseline retains raw captures/diffs/provenance. New real relinked wasm launch passed Chromium 1x and headed Firefox 1x on the private site (native-taskmanager=0, kernel=worker); no kernel metadata injected. Captures .parity/taskmanager-pixels-patched-wasm. These are compatibility checks, not labelled screenshots.

Historical pre-integration blocker (resolved by the 2026-11-26 integration below): native-port-plan must land actual runtime/status metadata and page-process registration in 0e; The generic native controller register/unregister RPC and ctx.pid landed in vgtk 8931eb7 (private merge 14289a5). The task manager reads /proc/<registered-pid>/status for its owner UID (owned ff78c06, integrated 394aa58), without assuming the shell worker identity. The unit fixture supplies a different /proc/self UID and verifies the registered process runtime and filter. Kernel registration and metadata remain missing on 01e5b8e; the new vgtk registration cannot launch against that kernel. The trailing-cell renderer remains requested from port-vgtk. No synthetic self row. The labelled-variant real-session harness requires actual own and panel proc metadata, records every live process's runtime and checks the native self label. Variant captures are separate from ref-aefc3ef, not a replacement for the exact frozen comparison. Since self runtime intentionally differs, do not mask it to claim exact parity.

## Runtime integration and settings trace (2026-11-26)

Private merges 8abdc2b, cb6b87e, b183521 contain kernel 67873d6, vgtk 1af687d (trailing cell 42a1f56), D-Bus 006264d, with conflicts in the shared kernel/staging files resolved from port-xfdesktop's tested 05eaee6; Dusk restaged with tooling/stage-dusk.mjs. Task column now uses separate suffixColumn and ellipsized primary text, single-line cells (integration 1647b36, owned be9965c). Private site 322acf939e36039d produced 8/8 real main captures, 9 real records per session, every record explicitly JS or WASM. The actual taskmanager PID 20 is JS in native and WASM in wasm; no synthetic row. Native self row textContent verified at both scales/browsers. Linux comm truncates to 15 characters; full executable is read from cmdline. The labelled pair comparison is NOT the frozen release reference.

| Browser | DPR | Frozen ref differing | Labelled pair differing | Total |
|---|---:|---:|---:|---:|
| Chromium | 1 | 191817 | 191801 | 240000 |
| Chromium | 2 | 758748 | 758667 | 960000 |
| Firefox | 1 | 138137 | 138736 | 240000 |
| Firefox | 2 | 526170 | 527813 | 960000 |

All geometries equal; exact 0/4 in both comparisons. No masking or normalization. Evidence .parity/taskmanager-pixels-labelled and .parity/taskmanager-pixels-live-frozen. At the upstream default 400px client, the suffix is visible but the primary task name is heavily ellipsized; shared column requisition still needs work. Do not claim complete visual parity.

Settings: native dialog opened all four browser/scale cells. Real wasm toolbar click in focused Firefox at 1x/2x failed to open dialog. Actual generated GResource extracted and settings-dialog.ui byte-compared against upstream, identical. Diagnostic build site a28839be1f63ff32 (private temporary C instrumentation, restored afterwards) proved identical failure in Chromium and headed Firefox 1x: settings button sensitive=1; GDK event 10,4,7; clicked emitted; gtk_builder_add_from_resource returns 0 with .:48:1 Invalid object type 'XfceTitledDialog'; dialog null; gtk_dialog_run returns -1. This is a missing static type registration, not pointer routing, absent resource or nested event-loop failure. Evidence .parity/taskmanager-settings-diagnostic/*.json. Patch explicitly ensures XFCE_TYPE_TITLED_DIALOG before builder loading, checks result/GError, retains original modal loop. Rebuilt with 840 self symbols (was 839), xfce_titled_dialog_get_type now present. Fixed site 5bfd67a1510a8987: real wasm dialog opens, saves legend=false, restores legend, saves refresh-rate=1000, closes without closing parent, PASS Chromium and headed Firefox at both DPR 1 and 2. Chromium 1 initial optional dropdown restore timed out; clean-profile rerun without unnecessary restore passed. Evidence .parity/taskmanager-settings-actions and .parity/taskmanager-settings-actions-rerun. Settings fix 73f5c29; no nested-loop replacement.

Native settings change/close and extended proc checks PASS Chromium and headed Firefox 1x. Firefox's first popup-driven refresh selection failed to persist; trusted Tab from the preceding checkbox, then ArrowDown on the focused closed select, passed on rerun. Both browsers saved legend=false, restored legend, saved refresh-rate=1000 and closed with parent intact. Both launched real xfce4-terminal (WASM), settings HTML app (JS), and dsh (JS), observed actual kernel PIDs, and confirmed ps -o pid,args contains plain names and pgrep xfce4-panel returns its actual PID 5. Evidence .parity/taskmanager-native-settings and .parity/taskmanager-native-settings-rerun. No script-injected selection or metadata. Integrated Node tests 15/15 and DOM TypeScript check passed.

Window picker: agreed surface result and requested PID host bridge in taskmanager-toolbar.md; native-port-plan must name actual wasm entry point and JS host RPC. GTK tree cursor/scroll-to-cell methods requested in vgtk-api-requests.md. No fake picker or fabricated process ID.


## 2026-11-26 owner function audit (offline, coordinator 22:25Z)

All 208 upstream function rows individually classified: **133 DONE**, **50 N/A**, **25 blocked by named owner**, **0 NOT DONE**. DONE denotes audited owner behavior, not a new visual parity result. N/A is a build/configuration exclusion, not a missing port. The app-manager compilation unit is excluded by the pinned build; the X11 status icon is unavailable in Broadway. JS typed object lifecycle and snapshots/incremental model updates replace GObject registration and signal plumbing. Where a toolkit callback still lacks a shared API, the row is BLOCKED even if its owner policy is tested.

### Context menu and kill-confirmation ownership split

Taskmanager-owned: upstream menu ordering and text (Stop/Continue based on actual proc state; Terminate; Kill; Priority submenu with five entries; Copy command line with Ctrl+C), fresh row-correlated menu requests, stable process selection, exact signal mapping, kill always asks confirmation, terminate follows its setting, only GTK_RESPONSE_YES authorizes, errors retain upstream titles/text; selection clearing follows upstream menu callback. The message dialog requests GTK question/yes-no or error/close, not app-defined button geometry. Settings uses upstream settings-dialog.ui spacing, border, frame captions, margins, option order, column labels and refresh list. Help/About/Close metadata, image names, mnemonics, response codes and upstream About metadata are explicit in settings-ui.ts. Owner behavior regression: owner-behavior.test.mjs, taskmanager.worker.test.mjs, settings.test.mjs, process-key.test.mjs.

Shared vgtk-3: GtkMenu/AccelLabel requisition, indicator/accelerator/submenu allocation/paint and keyboard bin-window popupAtRect; GtkMessageDialog natural/minimum sizing, response controls, GTK_WIN_POS_MOUSE, focus, nested transient parent; XfceTitledDialog, GtkAboutDialog, libxfce4ui help, button image/mnemonic support, GtkTreeView header requisition and Pango end-ellipsize. Requests in .handoff/vgtk-api-requests.md 2026-11-25 22:05Z/22:08Z (#82/#83), plus precise 2026-11-26 22:33Z follow-ups routed via lil xan. Previously measured menu 250x145 reference vs 147x135 candidate; confirmation 447x112 reference vs 500x92 client and 500x438 frame. These are historical measurements, not new captures. No owner hardcoded pixel width/height to conceal these shared gaps. Tree callbacks additionally need getCursor, expandRow(path,false), typeahead setSearchEqualFunc, query-tooltip context/setTooltipRow, and GtkScrolledWindow adjustment correction and scrollbar events.

Shared np2: real STOP/CONT result and /proc T state, setpriority errno/nice; NativePortRuntime per-argv singleton bypass, no-window hidden completion, idempotent present/hide and live geometry callbacks with modal guard. Requests #44/#46/#81 (2026-11-25) and #45 follow-up. Owner only issues real kernel requests and propagates rejection.

### Offline verification

Strict TypeScript compile and **37/37 Node tests pass**, in the private scratch composition with the existing guest Cairo surface bridge (7af4b65/98b5ebb dependency, not committed to the owner branch). Model regression exercises stable iterators, child promotion/reparenting, row signals, permutations, and actual incremental GtkTreeStore updates; no bulk tree reset for ordinary snapshots. Command-line normalization generated from pinned guest GLib 2.86.0 / Unicode 16.0.0 (libglib archive SHA256 d305dc3e50f3660859603a268d6b909fda4784731b7f7394a4ddcfaccf390df4; generated table SHA256 d5baf1c6e5fe62e4fcecf6aee73c0b1fa555f97e580ae051620cb98d8cbc9ebb); parity-widgets/cmdline-oracle.c and JSON record 519 exact byte cases. No browser run, no current 1x/2x RGBA claim. Prior frozen results and named F1/F2 limitations above remain historical; full parity still NOT DONE.

## app-manager.c

JS: not implemented; Wnck application mapping excluded by Broadway configuration

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `xtm_app_manager_class_init` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `xtm_app_manager_init` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `xtm_app_manager_finalize` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `app_get_pid` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `app_pid_compare_fn` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `apps_add_application` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `apps_remove_application` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `apps_lookup_pid` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `apps_lookup_app` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `application_opened` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `application_closed` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `scale_factor_changed` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `xtm_app_manager_new` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |
| `xtm_app_manager_get_app_from_pid` | N/A | Wnck-only compilation unit (src/meson.build, libwnck.found()); pinned Broadway build disables X11/Wnck. No fake application mapping. |

## main.c

JS: taskmanager.worker.ts / port.ts

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `status_icon_activated` | N/A | Tray path unreachable in pinned Broadway configuration: settings.c binds show-status-icon only for GDK_IS_X11_DISPLAY; default false. No X11 tray instance. |
| `status_icon_popup_menu` | N/A | Tray path unreachable in pinned Broadway configuration: settings.c binds show-status-icon only for GDK_IS_X11_DISPLAY; default false. No X11 tray instance. |
| `create_status_icon` | N/A | Tray path unreachable in pinned Broadway configuration: settings.c binds show-status-icon only for GDK_IS_X11_DISPLAY; default false. No X11 tray instance. |
| `status_icon_get_visible` | N/A | Tray path unreachable in pinned Broadway configuration: settings.c binds show-status-icon only for GDK_IS_X11_DISPLAY; default false. No X11 tray instance. |
| `show_hide_status_icon` | N/A | Tray path unreachable in pinned Broadway configuration: settings.c binds show-status-icon only for GDK_IS_X11_DISPLAY; default false. No X11 tray instance. |
| `destroy_window` | DONE | port.ts dispose/beforeClose, worker dispose; port.test.cjs verifies close, geometry persistence, unregister/reopen; taskmanager.worker.test.mjs verifies disconnect/cancel. |
| `delete_window` | DONE | port.ts dispose/beforeClose, worker dispose; port.test.cjs verifies close, geometry persistence, unregister/reopen; taskmanager.worker.test.mjs verifies disconnect/cancel. |
| `collect_data` | DONE | worker collectData: system info before model refresh, sequence and snapshot; taskmanager.worker.test.mjs initial real proc fixture and filtering; task-manager.test.mjs totals. |
| `init_timeout_cb` | DONE | worker schedule/collectData and refresh-rate setting callback (one pending timeout, reschedule after collection, clear on disposal); taskmanager.worker.test.mjs worker creation/disposal; settings.test.mjs refresh binding. No new timer/render timing measurement. |
| `init_timeout` | DONE | worker schedule/collectData and refresh-rate setting callback (one pending timeout, reschedule after collection, clear on disposal); taskmanager.worker.test.mjs worker creation/disposal; settings.test.mjs refresh binding. No new timer/render timing measurement. |
| `refresh_rate_changed` | DONE | worker schedule/collectData and refresh-rate setting callback (one pending timeout, reschedule after collection, clear on disposal); taskmanager.worker.test.mjs worker creation/disposal; settings.test.mjs refresh binding. No new timer/render timing measurement. |
| `main` | BLOCKED (np2) | port.ts ordinary singleton activation and cleanup proven in port.test.cjs; NativePortRuntime per-argv singleton bypass for --standalone and successful initial --start-hidden without window, .handoff/vgtk-api-requests.md #44 (2026-11-25). |

## process-monitor.c

JS: process-monitor.ts

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `xtm_process_monitor_class_init` | DONE | XtmProcessMonitor typed construction, accessors, clamp, clear/dispose; process-monitor.test.mjs construction/property/lifetime test (JS lifetime replaces GObject). |
| `xtm_process_monitor_on_notify_theme_name` | DONE | XtmProcessMonitor draw/history/Cairo bridge and dark inversion; process-monitor.test.mjs path, logical source, inversion, compositing and disposal. Prior 24-case Cairo oracle documented above; shared Cairo bridge required. |
| `xtm_process_monitor_init` | DONE | XtmProcessMonitor typed construction, accessors, clamp, clear/dispose; process-monitor.test.mjs construction/property/lifetime test (JS lifetime replaces GObject). |
| `xtm_process_monitor_finalize` | DONE | XtmProcessMonitor typed construction, accessors, clamp, clear/dispose; process-monitor.test.mjs construction/property/lifetime test (JS lifetime replaces GObject). |
| `xtm_process_monitor_get_property` | DONE | XtmProcessMonitor typed construction, accessors, clamp, clear/dispose; process-monitor.test.mjs construction/property/lifetime test (JS lifetime replaces GObject). |
| `xtm_process_monitor_set_property` | DONE | XtmProcessMonitor typed construction, accessors, clamp, clear/dispose; process-monitor.test.mjs construction/property/lifetime test (JS lifetime replaces GObject). |
| `xtm_process_monitor_draw` | DONE | XtmProcessMonitor draw/history/Cairo bridge and dark inversion; process-monitor.test.mjs path, logical source, inversion, compositing and disposal. Prior 24-case Cairo oracle documented above; shared Cairo bridge required. |
| `xtm_process_monitor_cairo_set_source_rgba` | DONE | XtmProcessMonitor draw/history/Cairo bridge and dark inversion; process-monitor.test.mjs path, logical source, inversion, compositing and disposal. Prior 24-case Cairo oracle documented above; shared Cairo bridge required. |
| `xtm_process_monitor_cairo_set_source_rgb` | DONE | XtmProcessMonitor draw/history/Cairo bridge and dark inversion; process-monitor.test.mjs path, logical source, inversion, compositing and disposal. Prior 24-case Cairo oracle documented above; shared Cairo bridge required. |
| `xtm_process_monitor_graph_surface_create` | DONE | XtmProcessMonitor draw/history/Cairo bridge and dark inversion; process-monitor.test.mjs path, logical source, inversion, compositing and disposal. Prior 24-case Cairo oracle documented above; shared Cairo bridge required. |
| `xtm_process_monitor_paint` | DONE | XtmProcessMonitor draw/history/Cairo bridge and dark inversion; process-monitor.test.mjs path, logical source, inversion, compositing and disposal. Prior 24-case Cairo oracle documented above; shared Cairo bridge required. |
| `xtm_process_monitor_new` | DONE | XtmProcessMonitor typed construction, accessors, clamp, clear/dispose; process-monitor.test.mjs construction/property/lifetime test (JS lifetime replaces GObject). |
| `xtm_process_monitor_add_peak` | DONE | XtmProcessMonitor draw/history/Cairo bridge and dark inversion; process-monitor.test.mjs path, logical source, inversion, compositing and disposal. Prior 24-case Cairo oracle documented above; shared Cairo bridge required. |
| `xtm_process_monitor_set_step_size` | DONE | XtmProcessMonitor typed construction, accessors, clamp, clear/dispose; process-monitor.test.mjs construction/property/lifetime test (JS lifetime replaces GObject). |
| `xtm_process_monitor_set_type` | DONE | XtmProcessMonitor typed construction, accessors, clamp, clear/dispose; process-monitor.test.mjs construction/property/lifetime test (JS lifetime replaces GObject). |
| `xtm_process_monitor_clear` | DONE | XtmProcessMonitor typed construction, accessors, clamp, clear/dispose; process-monitor.test.mjs construction/property/lifetime test (JS lifetime replaces GObject). |

## process-statusbar.c

JS: process-statusbar.ts / taskmanager.view.ts

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `xtm_process_statusbar_class_init` | DONE | createView owns label construction/disposal and typed statusbarLabels; process-monitor.test.mjs label formatting/swap visibility; prior status-row oracle above (not a new pixel run). |
| `xtm_process_statusbar_set_label_style` | DONE | statusbarColors and snapshot theme selection in createView; process-monitor.test.mjs dark-mode predicate; prior status-row oracle above; theme repaint remains shared rendering gate. |
| `xtm_process_statusbar_on_notify_theme_name` | DONE | statusbarColors and snapshot theme selection in createView; process-monitor.test.mjs dark-mode predicate; prior status-row oracle above; theme repaint remains shared rendering gate. |
| `xtm_process_statusbar_init` | DONE | createView owns label construction/disposal and typed statusbarLabels; process-monitor.test.mjs label formatting/swap visibility; prior status-row oracle above (not a new pixel run). |
| `xtm_process_statusbar_finalize` | DONE | createView owns label construction/disposal and typed statusbarLabels; process-monitor.test.mjs label formatting/swap visibility; prior status-row oracle above (not a new pixel run). |
| `rounded_float_value` | DONE | roundedFloat, floatPercent and statusbarLabels; owner-behavior.test.mjs gfloat ties/precision; process-monitor.test.mjs CPU/memory/swap formatting. |
| `xtm_process_statusbar_set_property` | DONE | roundedFloat, floatPercent and statusbarLabels; owner-behavior.test.mjs gfloat ties/precision; process-monitor.test.mjs CPU/memory/swap formatting. |
| `xtm_process_statusbar_new` | DONE | createView owns label construction/disposal and typed statusbarLabels; process-monitor.test.mjs label formatting/swap visibility; prior status-row oracle above (not a new pixel run). |

## process-tree-model.c

JS: process-tree-model.ts

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `xtm_cross_link_new` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_cross_link_free` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_class_init` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_iface_init` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_init` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_finalize` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_set_property` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_get_property` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_get_flags` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_get_n_columns` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_get_column_type` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_get_iter` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_get_path` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_get_value` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_iter_next` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_iter_children` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_iter_has_child` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_iter_n_children` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_iter_nth_child` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `xtm_process_tree_model_iter_parent` | DONE | ProcessTreeModel stable JS links/parents, column schema, flags, path/iterator/accessor methods and disposal; process-tree-model.test.mjs persistent-model test (typed sync/property replaces GObject). |
| `find_node` | DONE | ProcessTreeModel sync, insert/change/delete/reparent/reorder and notifications, TreeProjection incremental GtkTreeStore ops; process-tree-model.test.mjs orphans/cycles/persistent iterators/signals/order; tree-projection.test.cjs real store stable IDs and path changes. |
| `signal_insert` | DONE | ProcessTreeModel sync, insert/change/delete/reparent/reorder and notifications, TreeProjection incremental GtkTreeStore ops; process-tree-model.test.mjs orphans/cycles/persistent iterators/signals/order; tree-projection.test.cjs real store stable IDs and path changes. |
| `signal_children` | DONE | ProcessTreeModel sync, insert/change/delete/reparent/reorder and notifications, TreeProjection incremental GtkTreeStore ops; process-tree-model.test.mjs orphans/cycles/persistent iterators/signals/order; tree-projection.test.cjs real store stable IDs and path changes. |
| `find_sibling` | DONE | ProcessTreeModel sync, insert/change/delete/reparent/reorder and notifications, TreeProjection incremental GtkTreeStore ops; process-tree-model.test.mjs orphans/cycles/persistent iterators/signals/order; tree-projection.test.cjs real store stable IDs and path changes. |
| `xtm_process_tree_model_row_changed` | DONE | ProcessTreeModel sync, insert/change/delete/reparent/reorder and notifications, TreeProjection incremental GtkTreeStore ops; process-tree-model.test.mjs orphans/cycles/persistent iterators/signals/order; tree-projection.test.cjs real store stable IDs and path changes. |
| `do_path` | DONE | ProcessTreeModel sync, insert/change/delete/reparent/reorder and notifications, TreeProjection incremental GtkTreeStore ops; process-tree-model.test.mjs orphans/cycles/persistent iterators/signals/order; tree-projection.test.cjs real store stable IDs and path changes. |
| `xtm_process_tree_model_row_inserted` | DONE | ProcessTreeModel sync, insert/change/delete/reparent/reorder and notifications, TreeProjection incremental GtkTreeStore ops; process-tree-model.test.mjs orphans/cycles/persistent iterators/signals/order; tree-projection.test.cjs real store stable IDs and path changes. |
| `xtm_process_tree_model_row_deleted` | DONE | ProcessTreeModel sync, insert/change/delete/reparent/reorder and notifications, TreeProjection incremental GtkTreeStore ops; process-tree-model.test.mjs orphans/cycles/persistent iterators/signals/order; tree-projection.test.cjs real store stable IDs and path changes. |
| `reorder_children` | DONE | ProcessTreeModel sync, insert/change/delete/reparent/reorder and notifications, TreeProjection incremental GtkTreeStore ops; process-tree-model.test.mjs orphans/cycles/persistent iterators/signals/order; tree-projection.test.cjs real store stable IDs and path changes. |
| `xtm_process_tree_model_rows_reordered` | DONE | ProcessTreeModel sync, insert/change/delete/reparent/reorder and notifications, TreeProjection incremental GtkTreeStore ops; process-tree-model.test.mjs orphans/cycles/persistent iterators/signals/order; tree-projection.test.cjs real store stable IDs and path changes. |
| `xtm_process_tree_model_set_model` | DONE | ProcessTreeModel sync, insert/change/delete/reparent/reorder and notifications, TreeProjection incremental GtkTreeStore ops; process-tree-model.test.mjs orphans/cycles/persistent iterators/signals/order; tree-projection.test.cjs real store stable IDs and path changes. |
| `xtm_process_tree_model_new` | DONE | ProcessTreeModel sync, insert/change/delete/reparent/reorder and notifications, TreeProjection incremental GtkTreeStore ops; process-tree-model.test.mjs orphans/cycles/persistent iterators/signals/order; tree-projection.test.cjs real store stable IDs and path changes. |

## process-tree-view.c

JS: process-tree-view.ts / taskmanager.view.ts

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `xtm_process_tree_view_class_init` | BLOCKED (vgtk-3) | Owner columns/store/renderers wired. Need GtkTreeView column-header requisition, Pango end-ellipsize and packed cell allocation per 2026-11-25 22:05Z request (#82); runtime-label.test.mjs and tree-projection.test.cjs prove owner data/projection, not widget geometry. |
| `xtm_process_tree_view_init` | BLOCKED (vgtk-3) | Owner columns/store/renderers wired. Need GtkTreeView column-header requisition, Pango end-ellipsize and packed cell allocation per 2026-11-25 22:05Z request (#82); runtime-label.test.mjs and tree-projection.test.cjs prove owner data/projection, not widget geometry. |
| `xtm_process_tree_view_finalize` | DONE | createView dispose removes handlers and destroys popup/dialog/content; port.test.cjs close/dispose lifecycle; tree-projection.test.cjs store behavior. |
| `column_task_pack_cells` | DONE | Runtime suffix and ellipsized primary renderer match six upstream GTK column allocations at both scales; tree-943c7b70-proof.json and tree-column-oracle.c, accepted same-row labelled diagnostic crops 0/0/0 (F2 not accepted). Shared one-pixel header paint tracked separately. |
| `columns_changed` | DONE | columns-changed/column-clicked settings intents, readColumnsPositions/saveColumnsPositions/columnClicked; settings.test.mjs order and sort round trip. |
| `read_columns_positions` | DONE | columns-changed/column-clicked settings intents, readColumnsPositions/saveColumnsPositions/columnClicked; settings.test.mjs order and sort round trip. |
| `save_columns_positions` | DONE | columns-changed/column-clicked settings intents, readColumnsPositions/saveColumnsPositions/columnClicked; settings.test.mjs order and sort round trip. |
| `cb_send_signal` | BLOCKED (np2 + vgtk-3) | Owner confirmation, priority map, error texts, selection clearing and signal intents tested in owner-behavior.test.mjs and taskmanager.worker.test.mjs. np2 actual STOP/CONT and setpriority errno/nice (#46/#81); vgtk-3 GtkMessageDialog requisition/paint, GTK_WIN_POS_MOUSE and response/focus (#82/#83, 22:05Z/22:08Z). |
| `cb_set_priority` | BLOCKED (np2 + vgtk-3) | Owner confirmation, priority map, error texts, selection clearing and signal intents tested in owner-behavior.test.mjs and taskmanager.worker.test.mjs. np2 actual STOP/CONT and setpriority errno/nice (#46/#81); vgtk-3 GtkMessageDialog requisition/paint, GTK_WIN_POS_MOUSE and response/focus (#82/#83, 22:05Z/22:08Z). |
| `cb_copy_command_line` | DONE | liveCommandLine/copyCommandLine, shared clipboard; owner-behavior.test.mjs raw command and missing/terminated row. Stable ID avoids targeting reused PID; string clipboard cannot retain invalid UTF-8 bytes. |
| `build_context_menu` | DONE | contextMenuItems/openContextMenu: upstream order, stop/continue from worker status, five priorities and Ctrl+C; owner-behavior.test.mjs and taskmanager.worker.test.mjs menu-state/stale row. Shared menu dimensions separately blocked below. |
| `create_popup_menu` | BLOCKED (vgtk-3) | Owner replaces/destroys popup, correlates menu-state request to row; shared GtkMenu/GtkAccelLabel submenu/toggle/accelerator requisition/paint and keyboard popupAtRect bin-window NW/NW anchor (#82/#83). Prior measured menu 250x145 vs 147x135. No hardcoded width. |
| `treeview_clicked` | DONE | onContextMenu selects live row and requests its menu; tree-projection.test.cjs path identity and taskmanager.worker.test.mjs menu-state validation; GTK popup requisition separately blocked. |
| `treeview_key_pressed` | DONE | onKey/processKeyAction; process-key.test.mjs exact modifiers, selection, copy/kill/terminate/menu policy; popup geometry separately blocked. |
| `column_clicked` | DONE | columns-changed/column-clicked settings intents, readColumnsPositions/saveColumnsPositions/columnClicked; settings.test.mjs order and sort round trip. |
| `xtm_process_tree_view_set_filter` | DONE | worker filter/publish + visibleFunc, settings.test.mjs ASCII filter/UID/sort and taskmanager.worker.test.mjs filter intent. |
| `visible_func` | DONE | worker filter/publish + visibleFunc, settings.test.mjs ASCII filter/UID/sort and taskmanager.worker.test.mjs filter intent. |
| `search_func` | BLOCKED (vgtk-3) | searchEqual implements GTK false-on-match predicate, owner-behavior.test.mjs; need GtkTreeView setSearchEqualFunc and typeahead using actual model rows (22:05Z #82 follow-up). |
| `settings_changed` | DONE | worker setting callback/view snapshot; settings.test.mjs binding/filter/sort, taskmanager.worker.test.mjs snapshot; toolkit column geometry separate. |
| `expand_row` | BLOCKED (vgtk-3) | TreeProjection tracks parents gaining children; tree-projection.test.cjs; current expandAll fallback needs GtkTreeView.expandRow(path,false) for row-has-child-toggled without opening unrelated branches (22:05Z #82 follow-up). |
| `xtm_process_tree_view_new` | BLOCKED (vgtk-3) | Owner columns/store/renderers wired. Need GtkTreeView column-header requisition, Pango end-ellipsize and packed cell allocation per 2026-11-25 22:05Z request (#82); runtime-label.test.mjs and tree-projection.test.cjs prove owner data/projection, not widget geometry. |
| `xtm_process_tree_view_get_model` | DONE | TreeProjection maps actual GtkTreeStore and ProcessTreeModel sync; tree-projection.test.cjs stable iter/path behavior. |
| `xtm_process_tree_view_highlight_pid` | DONE | findProcessPath then selectPath/setCursor/scrollToCell; owner-behavior.test.mjs filtered path selection, taskmanager.worker.test.mjs picker/cancel; prior picker bridge verified. Shared cursor event gap tracked under unstick callback. |
| `treeview_query_tooltip` | BLOCKED (vgtk-3) | Need GtkTreeView query-tooltip context/path and setTooltipRow using actual row hit/keyboard tooltip, #82 22:05Z and follow-up. No fabricated hover geometry. |

## process-window.c

JS: taskmanager.view.ts / port.ts

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `filter_entry_icon_pressed_cb` | DONE | icon-press/changed filter intent; process-key.test.mjs clear/focus policy, taskmanager.worker.test.mjs filter; prior entry icon oracle above. |
| `Select_Window` | N/A | Original X11 pointer/server-grab implementation excluded with X11 disabled; opt-in JS picker delegates to guest ABI20, no X11 emulation. |
| `xwininfo_clicked_cb` | DONE | opt-in identify-window delegates to kernel window picker, PID/error/cancel; kernel-pick.test.mjs, taskmanager.worker.test.mjs and port.test.cjs opt-in. |
| `filter_entry_keyrelease_handler` | DONE | icon-press/changed filter intent; process-key.test.mjs clear/focus policy, taskmanager.worker.test.mjs filter; prior entry icon oracle above. |
| `xtm_process_window_class_init` | DONE | typed createView/NativePortDescriptor and construction; port.test.cjs launch and lifecycle, process-monitor.test.mjs labels and graphs. Shared sizing tracked separately. |
| `xtm_process_window_size_allocate` | BLOCKED (np2) | Owner beforeClose receives WM size (port.test.cjs); need live size-allocation notification including normal vs maximized state and settings-modal guard, NativePortHost/WM request #44/#45 follow-up. |
| `show_settings_dialog` | BLOCKED (vgtk-3 + np2) | Owner settings button and settings model; owner-behavior.test.mjs settings metadata. vgtk-3 XfceTitledDialog and actual nested transient parent/mnemonic/image buttons (#82/#83); np2 host size-notify guard while modal open (#44/#45 follow-up). |
| `xtm_process_window_stick_view` | BLOCKED (vgtk-3) | ScrollStick policy tested in owner-behavior.test.mjs, real adjustment/wheel wired. Need nonlogical GtkScrolledWindow.sync to honor corrected value during syncing and real vertical scrollbar press/scroll events (22:05Z #82 follow-up). |
| `xtm_process_window_unstick_view_event` | BLOCKED (vgtk-3) | ScrollStick policy tested in owner-behavior.test.mjs, real adjustment/wheel wired. Need nonlogical GtkScrolledWindow.sync to honor corrected value during syncing and real vertical scrollbar press/scroll events (22:05Z #82 follow-up). |
| `xtm_process_window_unstick_view_cursor` | BLOCKED (vgtk-3) | ScrollStick.cursorChanged comparison tested; need GtkTreeView.getCursor():TreePath or undefined and cursor-changed with visibleRange.end (22:05Z #82 follow-up, #130 cursor/scroll). |
| `xtm_process_window_init` | DONE | typed createView/NativePortDescriptor and construction; port.test.cjs launch and lifecycle, process-monitor.test.mjs labels and graphs. Shared sizing tracked separately. |
| `xtm_process_window_finalize` | DONE | createView.dispose, requestClose, port.ts saveGeometry and dispose; port.test.cjs actual runtime closure, normal/maximized geometry, release bus and reopen. |
| `xtm_process_window_store_size` | DONE | createView.dispose, requestClose, port.ts saveGeometry and dispose; port.test.cjs actual runtime closure, normal/maximized geometry, release bus and reopen. |
| `emit_delete_event_signal` | DONE | createView.dispose, requestClose, port.ts saveGeometry and dispose; port.test.cjs actual runtime closure, normal/maximized geometry, release bus and reopen. |
| `emit_destroy_signal` | DONE | createView.dispose, requestClose, port.ts saveGeometry and dispose; port.test.cjs actual runtime closure, normal/maximized geometry, release bus and reopen. |
| `xtm_process_window_key_pressed` | DONE | onKey/processKeyAction; process-key.test.mjs Escape/close/Ctrl+F/Ctrl+Q and modifiers. |
| `monitor_update_step_size` | DONE | snapshot refresh-rate/1000 -> both monitors setStepSize; process-monitor.test.mjs clamp/property and graph path; settings.test.mjs refresh binding. |
| `xtm_process_window_new` | DONE | typed createView/NativePortDescriptor and construction; port.test.cjs launch and lifecycle, process-monitor.test.mjs labels and graphs. Shared sizing tracked separately. |
| `xtm_process_window_show` | BLOCKED (np2) | Owner host.openView on launch and Activate (port.test.cjs); require idempotent openView presenting existing frame without resetting geometry, #44 (2026-11-25). |
| `xtm_process_window_hide` | BLOCKED (np2) | Tray path unavailable in pinned Broadway; initial --start-hidden successful no-window lifecycle and native host hide/present preserving frame position, #44. No guessed window geometry. |
| `xtm_process_window_get_model` | DONE | ProcessTreeModel/TreeProjection actual store, tree-projection.test.cjs. |
| `xtm_process_window_set_system_info` | DONE | snapshot statusbarLabels, tooltips, history by sequence and swap visibility; process-monitor.test.mjs graph and status formatting, taskmanager.worker.test.mjs snapshot totals. |
| `xtm_process_window_show_swap_usage` | DONE | snapshot statusbarLabels, tooltips, history by sequence and swap visibility; process-monitor.test.mjs graph and status formatting, taskmanager.worker.test.mjs snapshot totals. |

## settings-dialog.c

JS: settings-dialog.ts

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `button_toggled` | DONE | bindToggle, refreshRateId/Value and rate list; owner-behavior.test.mjs settings options/actions/refresh binding and settings.test.mjs property round trip. |
| `builder_bind_toggle_button` | DONE | bindToggle, refreshRateId/Value and rate list; owner-behavior.test.mjs settings options/actions/refresh binding and settings.test.mjs property round trip. |
| `combobox_changed` | DONE | bindToggle, refreshRateId/Value and rate list; owner-behavior.test.mjs settings options/actions/refresh binding and settings.test.mjs property round trip. |
| `combobox_foreach` | DONE | bindToggle, refreshRateId/Value and rate list; owner-behavior.test.mjs settings options/actions/refresh binding and settings.test.mjs property round trip. |
| `builder_bind_combobox` | DONE | bindToggle, refreshRateId/Value and rate list; owner-behavior.test.mjs settings options/actions/refresh binding and settings.test.mjs property round trip. |
| `show_about_dialog` | BLOCKED (vgtk-3) | Owner aboutInfo populated from upstream metadata (owner-behavior.test.mjs); need actual GtkAboutDialog metadata/authors/license/translator tabs and nested transient parent (#82 22:05Z). Current fallback not equivalent. |
| `show_help` | BLOCKED (vgtk-3) | Owner helpUri and host URI launch; need libxfce4ui xfce_dialog_show_help_with_version confirmation/preference behavior (#82 follow-up). |
| `dialog_close` | DONE | XtmSettingsDialog response/dispose; owner-behavior.test.mjs Close response -7; port.test.cjs close lifecycle. |
| `xtm_settings_dialog_new` | BLOCKED (vgtk-3) | Owner layout and labels from pinned settings-dialog.ui, owner-behavior.test.mjs metadata/rate tests; need actual XfceTitledDialog, mnemonic/image buttons, nested transient geometry and GTK dialog run behavior (#82/#83). |
| `xtm_settings_dialog_run` | BLOCKED (vgtk-3) | Owner layout and labels from pinned settings-dialog.ui, owner-behavior.test.mjs metadata/rate tests; need actual XfceTitledDialog, mnemonic/image buttons, nested transient geometry and GTK dialog run behavior (#82/#83). |

## settings.c

JS: settings.ts

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `xtm_settings_class_init` | DONE | XtmSettings typed defaults/constructor/property access/xfconf bind/reset/disconnect; settings.test.mjs binding, reset, typed property writes and dispose; port.test.cjs lifecycle. |
| `xtm_settings_init` | DONE | XtmSettings typed defaults/constructor/property access/xfconf bind/reset/disconnect; settings.test.mjs binding, reset, typed property writes and dispose; port.test.cjs lifecycle. |
| `xtm_settings_get_property` | DONE | XtmSettings typed defaults/constructor/property access/xfconf bind/reset/disconnect; settings.test.mjs binding, reset, typed property writes and dispose; port.test.cjs lifecycle. |
| `xtm_settings_set_property` | DONE | XtmSettings typed defaults/constructor/property access/xfconf bind/reset/disconnect; settings.test.mjs binding, reset, typed property writes and dispose; port.test.cjs lifecycle. |
| `xtm_settings_finalize` | DONE | XtmSettings typed defaults/constructor/property access/xfconf bind/reset/disconnect; settings.test.mjs binding, reset, typed property writes and dispose; port.test.cjs lifecycle. |
| `xtm_settings_bind_xfconf` | DONE | XtmSettings typed defaults/constructor/property access/xfconf bind/reset/disconnect; settings.test.mjs binding, reset, typed property writes and dispose; port.test.cjs lifecycle. |
| `xtm_settings_get_default` | DONE | XtmSettings typed defaults/constructor/property access/xfconf bind/reset/disconnect; settings.test.mjs binding, reset, typed property writes and dispose; port.test.cjs lifecycle. |

## task-manager-bsd.c

JS: Non-Linux backend; outside pinned wasm configuration

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `get_task_list` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `pid_is_sleeping` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_cpu_usage` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_memory_usage` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |

## task-manager-darwin.c

JS: Non-Linux backend; outside pinned wasm configuration

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `mach_state_order` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `mach_time_nsec` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_cpu_percent` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_task_list` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `pid_is_sleeping` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_cpu_usage` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_memory_usage` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |

## task-manager-freebsd.c

JS: Non-Linux backend; outside pinned wasm configuration

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `get_mem_by_bytes` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_mem_by_pages` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_memory_usage` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_cpu_usage` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_task_details` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_task_list` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `pid_is_sleeping` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |

## task-manager-linux.c

JS: task-manager-linux.ts

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `get_memory_usage` | DONE | TaskManagerLinux /proc parsing, 65536-byte guest page ABI, cmdline bytes/NUL handling, gfloat deltas, sorted process scan; task-manager-linux.test.mjs memory fallback, deltas, UID, parentheses, RSS and disappeared processes; kernel-proc.test.mjs and runtime-label.test.mjs integration fixtures. |
| `get_cpu_usage` | DONE | TaskManagerLinux /proc parsing, 65536-byte guest page ABI, cmdline bytes/NUL handling, gfloat deltas, sorted process scan; task-manager-linux.test.mjs memory fallback, deltas, UID, parentheses, RSS and disappeared processes; kernel-proc.test.mjs and runtime-label.test.mjs integration fixtures. |
| `get_pagesize` | DONE | TaskManagerLinux /proc parsing, 65536-byte guest page ABI, cmdline bytes/NUL handling, gfloat deltas, sorted process scan; task-manager-linux.test.mjs memory fallback, deltas, UID, parentheses, RSS and disappeared processes; kernel-proc.test.mjs and runtime-label.test.mjs integration fixtures. |
| `get_task_cmdline` | DONE | TaskManagerLinux /proc parsing, 65536-byte guest page ABI, cmdline bytes/NUL handling, gfloat deltas, sorted process scan; task-manager-linux.test.mjs memory fallback, deltas, UID, parentheses, RSS and disappeared processes; kernel-proc.test.mjs and runtime-label.test.mjs integration fixtures. |
| `get_cpu_percent` | DONE | TaskManagerLinux /proc parsing, 65536-byte guest page ABI, cmdline bytes/NUL handling, gfloat deltas, sorted process scan; task-manager-linux.test.mjs memory fallback, deltas, UID, parentheses, RSS and disappeared processes; kernel-proc.test.mjs and runtime-label.test.mjs integration fixtures. |
| `get_task_details` | DONE | TaskManagerLinux /proc parsing, 65536-byte guest page ABI, cmdline bytes/NUL handling, gfloat deltas, sorted process scan; task-manager-linux.test.mjs memory fallback, deltas, UID, parentheses, RSS and disappeared processes; kernel-proc.test.mjs and runtime-label.test.mjs integration fixtures. |
| `get_task_list` | DONE | TaskManagerLinux /proc parsing, 65536-byte guest page ABI, cmdline bytes/NUL handling, gfloat deltas, sorted process scan; task-manager-linux.test.mjs memory fallback, deltas, UID, parentheses, RSS and disappeared processes; kernel-proc.test.mjs and runtime-label.test.mjs integration fixtures. |
| `pid_is_sleeping` | BLOCKED (np2) | Owner /proc status State:T reader tested in task-manager-linux.test.mjs and taskmanager.worker.test.mjs menu-state; actual STOP/CONT acknowledgment and /proc T transition on kernel Worker (#46/#81). |

## task-manager-skel.c

JS: Non-Linux backend; outside pinned wasm configuration

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `get_memory_usage` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_cpu_usage` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_task_details` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_task_list` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `pid_is_sleeping` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |

## task-manager-solaris.c

JS: Non-Linux backend; outside pinned wasm configuration

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `init_stats` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_memory_usage` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_cpu_percent` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_cpu_usage` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_task_details` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `get_task_list` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |
| `pid_is_sleeping` | N/A | Non-Linux/skeleton backend; not compiled in pinned Broadway Linux build. |

## task-manager.c

JS: task-manager.ts / taskmanager.worker.ts

| Upstream function | Release status | Counterpart or gap |
|---|---|---|
| `xtm_task_manager_class_init` | DONE | XtmTaskManager typed backend/model construction/dispose; task-manager.test.mjs model lifetime and tree-projection.test.cjs actual store. |
| `xtm_task_manager_init` | DONE | XtmTaskManager typed backend/model construction/dispose; task-manager.test.mjs model lifetime and tree-projection.test.cjs actual store. |
| `xtm_task_manager_finalize` | DONE | XtmTaskManager typed backend/model construction/dispose; task-manager.test.mjs model lifetime and tree-projection.test.cjs actual store. |
| `setting_changed` | DONE | XtmTaskManager settingChanged/updateModel, stable row IDs, state colors, descendant aggregation and timed removal; task-manager.test.mjs lifecycle/aggregation/precision/command mode. |
| `pretty_cmdline` | DONE | cmdline.ts + generated pinned GLib 2.86.0 predicate table; owner-behavior.test.mjs matches all 519 byte-oracle cases including malformed UTF-8; task-manager.test.mjs short/full path mode. |
| `_xtm_task_manager_set_model` | DONE | XtmTaskManager typed backend/model construction/dispose; task-manager.test.mjs model lifetime and tree-projection.test.cjs actual store. |
| `model_add_task` | DONE | XtmTaskManager settingChanged/updateModel, stable row IDs, state colors, descendant aggregation and timed removal; task-manager.test.mjs lifecycle/aggregation/precision/command mode. |
| `model_mark_tree_iter_as_removed` | DONE | XtmTaskManager settingChanged/updateModel, stable row IDs, state colors, descendant aggregation and timed removal; task-manager.test.mjs lifecycle/aggregation/precision/command mode. |
| `model_remove_tree_iter` | DONE | XtmTaskManager settingChanged/updateModel, stable row IDs, state colors, descendant aggregation and timed removal; task-manager.test.mjs lifecycle/aggregation/precision/command mode. |
| `model_update_tree_iter` | DONE | XtmTaskManager settingChanged/updateModel, stable row IDs, state colors, descendant aggregation and timed removal; task-manager.test.mjs lifecycle/aggregation/precision/command mode. |
| `task_list_find_for_pid` | DONE | taskListFindForPid/currentTimestamp/getUidName/taskPidCompareFn; task-manager.test.mjs lookup/time/UID fallback/order. |
| `__current_timestamp` | DONE | taskListFindForPid/currentTimestamp/getUidName/taskPidCompareFn; task-manager.test.mjs lookup/time/UID fallback/order. |
| `xtm_task_manager_new` | DONE | XtmTaskManager typed backend/model construction/dispose; task-manager.test.mjs model lifetime and tree-projection.test.cjs actual store. |
| `xtm_task_manager_get_system_info` | DONE | getSystemInfo/getSwapUsage/getTaskList; task-manager.test.mjs totals/swap/list/lifetime and taskmanager.worker.test.mjs snapshot. |
| `xtm_task_manager_get_swap_usage` | DONE | getSystemInfo/getSwapUsage/getTaskList; task-manager.test.mjs totals/swap/list/lifetime and taskmanager.worker.test.mjs snapshot. |
| `xtm_task_manager_get_task_list` | DONE | getSystemInfo/getSwapUsage/getTaskList; task-manager.test.mjs totals/swap/list/lifetime and taskmanager.worker.test.mjs snapshot. |
| `xtm_task_manager_task_aggregate_children` | DONE | XtmTaskManager settingChanged/updateModel, stable row IDs, state colors, descendant aggregation and timed removal; task-manager.test.mjs lifecycle/aggregation/precision/command mode. |
| `xtm_task_manager_aggregate_children` | DONE | XtmTaskManager settingChanged/updateModel, stable row IDs, state colors, descendant aggregation and timed removal; task-manager.test.mjs lifecycle/aggregation/precision/command mode. |
| `xtm_task_manager_update_model` | DONE | XtmTaskManager settingChanged/updateModel, stable row IDs, state colors, descendant aggregation and timed removal; task-manager.test.mjs lifecycle/aggregation/precision/command mode. |
| `get_uid_name` | DONE | taskListFindForPid/currentTimestamp/getUidName/taskPidCompareFn; task-manager.test.mjs lookup/time/UID fallback/order. |
| `send_signal_to_pid` | BLOCKED (np2) | Owner dispatch maps TERM/STOP/CONT/KILL to 15/19/18/9, validates live stable row and confirmation; taskmanager.worker.test.mjs confirms KILL dispatch, stale ID rejection; need actual STOP/CONT acknowledgment and /proc state (#46/#81). |
| `set_priority_to_pid` | BLOCKED (np2) | Owner five nice values and actual service request/error reporting; owner-behavior.test.mjs values and taskmanager.worker.test.mjs unsupported priority error. Need actual setpriority result/errno and stat nice (#46/#81); no fake success. |
| `task_pid_compare_fn` | DONE | taskListFindForPid/currentTimestamp/getUidName/taskPidCompareFn; task-manager.test.mjs lookup/time/UID fallback/order. |
| `xtm_gtk_widget_is_dark_mode` | DONE | widgetIsDarkMode RGB luminance predicate, process-monitor.test.mjs light/dark inversion. |
