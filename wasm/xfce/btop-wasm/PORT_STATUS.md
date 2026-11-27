# btop 1.4.5 WASM port

Status: builds and renders live session processes; NOT release ready.

## Provenance and build

- Branch: claude/port-btop-wasm, base 0dea1dc.
- Official tag archive: https://github.com/aristocratos/btop/archive/refs/tags/v1.4.5.tar.gz
- Archive SHA256: 0ffe03d3e26a3e9bbfd5375adf34934137757994f297d6b699a46edd43c3fc02
- Read-only source: /home/dev/src/vibeos/.claude/upstream-src/btop-1.4.5.
- Upstream Linux C++ collector, UI, config, menus, themes, key and mouse
  decoder; not a rewrite. All 10 translation units use Emscripten em++
  7.0.1, C++20, pthreads, exceptions, upstream bundled fmt.
- GPU_SUPPORT is off: no NVML/ROCm/Intel driver ABI in the browser.
  Native comparison build also has GPU_SUPPORT=false.
- build-btop-wasm.sh verifies the archive, extracts a private copy, applies
  patches/btop-1.4.5-vibeos.patch, packages themes and license texts, then
  links the real vibeOS process runtime. The session build supplies its
  stage-1 objects through BTOP_RUNTIME_OBJECTS and outputs to its own www.
  Standalone builds require those objects to exist first.
- Patch: two Linux preprocessor guards select the Linux btop behavior on
  Emscripten without telling libc++ it is Linux (which selects unresolved
  native futex templates). Upstream bug fix: IfAddrsPtr initializes its
  pointer and frees the result only on getifaddrs success. musl does not
  write the output pointer on failure. No fake network interfaces.
- Session descriptor: /usr/bin/btop, #!vibeos-wasm btop; factory createBtop.
  Stage-native includes source offer, Apache-2.0 and bundled fmt MIT texts.
- Final measured wasm: 2,395,748 bytes (first link 2,395,684).
  SHA256: 1f456764ec3412e4fee5efd2a125881aaaa566b00fb637eecd5261b25f3c5dce
- Loader: 257,013 bytes. Reported sizes to lil xan before staging or shipping.
  Node WebAssembly.validate: true. bash -n, node --check, git diff --check
  and --rootfs-only pass. No full session release build or staging run.

## Validation (2026-11-26 UTC)

Built native btop from the same tarball on devbox, GPU_SUPPORT=false, using
the upstream Makefile. The Makefile picked the containing worktree's git
revision for native --version (1.4.5+0dea1dc); WASM version reports 1.4.5
with compiler and configure metadata. Native oracle PTY 80x24,
TERM=xterm-256color, LANG=C.UTF-8, fresh config, keys m, Escape, q:
start emitted 28,411 bytes, including alternate-screen and mouse enable;
menu 9,548 bytes; Escape 14,958 bytes; quit 84 bytes including alternate
screen disable, exit status 0. Counts are observations, not fixed expected
values (live metrics and timing vary).

Browser smoke used a private copy of .parity/ref-aefc3ef/native/session,
with btop.js/wasm, programs.json entry and appended rootfs descriptor,
upstream themes and licenses. The frozen reference is untouched. Serve
with COOP same-origin, COEP credentialless, no-store. Launch
?fresh=1&apps=xfce4-terminal, set 1400x900 CSS viewport at DPR 1 or 2,
call vibeosSession.run(["btop","--version"]), focus the actual Terminal,
type btop and Enter, wait for process rows, press q. Inspect session
processes, kernel.transcriptText, and log; take a screenshot before q.
Chromium headless; Firefox headed under isolated xvfb-run. No use of the
shared desktop or debug port. The standalone native terminal is BusyBox
sh; this is not a claim about the host Dusk terminal.

Before IfAddrsPtr fix: both Chromium runs printed correct version and
alternate-screen outline; runner trapped memory access out of bounds.
Symbolized diagnostic (private generated loader only) identified:
emscripten_builtin_free -> freeifaddrs -> Net::collect(bool) ->
Runner::_runner. The guard removed the trap.

After fix:
| Browser | DPR | Version status | Interactive | Quit |
| --- | --- | --- | --- | --- |
| Chromium | 1 | 0 | Live session process rows, truecolor, no worker errors | Screen restored; PID still registered after 1.8s |
| Chromium | 2 | 0 | Live session process rows, truecolor, no worker errors | Screen restored; PID still registered after 1.8s |
| Firefox | 1 | 0 | Trusted content focus failed before typing | Not tested |
| Firefox | 2 | 0 | Trusted content focus failed before typing | Not tested |

Version checks: 4/4. Interactive launch and drawing: 2/2 Chromium.
Process exit/reap: 0/2 Chromium. Firefox interaction: 0/2, blocked by
trusted focus. Full key/mouse parity and exact RGBA not established.
The frozen reference has no btop pixels; an approved comparable btop
oracle and the same live data are required. Do not normalize or invent
metrics to make screenshots match.

## Exact outstanding ABI requests sent through lil xan

- native-port-plan: /proc/filesystems (Linux nodev/type rows);
  /proc/self/mountinfo and /proc/PID/mountinfo (actual mount IDs, parent,
  major:minor, root, mount point, options, separator, type, source, super
  options); /proc/PID/statm (pages of size/RSS at _SC_PAGESIZE and other
  fields only if tracked); /proc/loadavg and getloadavg (actual session
  runnable averages and counts). /sys/class/net/<iface>/address and
  statistics/{rx_bytes,tx_bytes}, getifaddrs actual session interfaces
  and addresses, flags and ownership semantics, no fake host metrics.
- native-port-plan: pselect signal-mask semantics; common PTY pair for
  foreground process, master write and resize, real termios raw/cbreak
  and line discipline, foreground PGID Ctrl+C/Z, SIGWINCH, mouse bytes.
  port-terminal owns frontend routing and suspending dsh line editing.
  Consume common ABI, not a btop-specific keyboard bridge.
- native-port-plan: quick_exit/_Exit process termination with
  PROXY_TO_PTHREAD. quick_exit invokes _Exit -> __wasi_proc_exit;
  generated _proc_exit sees runtimeKeepaliveCounter and skips onExit.
  Unlike __wrap_exit, there is no explicit Module.vibeosProc.exiting
  report. Preserve quick-exit handler semantics (no normal atexit),
  actual exit status, shell wait4 release and vfork behavior.
- Firefox interactive test focus needs repair (trusted click did not
  acquire content focus, even with larger isolated Xvfb screen).
- Once those land, rerun real Dusk terminal with mouse, menu, filter,
  sort, signals, resize, quit, all upstream keys; compare against native
  oracle at 1x and 2x in Chromium and headed Firefox, exact RGBA.

No ship. Local commit held per lil xan's 01:52Z relay pending explicit
maintainer authorization.

Retained read-only archive: /home/dev/src/vibeos/.claude/upstream-src/btop-1.4.5.tar.gz (1,250,099 bytes). SHA256 reverified. Removed private scratch (244,183,040 bytes allocated, including overlay, both builds, logs and captures); no generated artifacts staged.

## Held provider retest (2026-11-26 02:25Z onward)

The earlier exit and Firefox focus results above are superseded by these
tests, not by a shipping integration. Private test provenance:

- Base source archive: dfa92d5, separate private Git root under
  .parity/held-btop/tree, no changes to the port branch's provider code.
- Applied native-port-plan-held.patch from
  /home/dev/src/vibeos/.claude/worktrees/c-kernel-005765/.parity/
  SHA256 7f9266d72a818e6cc5fd3ca9a3dcfe180eeb28972763592a1879210381c068d2.
  Hash verified before applying, source presence of foregroundPty and
  __wrap_quick_exit verified afterward.
- Private compile workarounds: force include stddef.h for C because
  vibeos-proc.h uses NULL before the definition; convert the three JS
  library entries vibeos_kfd_js_block_ioctl, vibeos_kfd_js_shared_sync
  and vibeos_kfd_js_allocate from arrows to ordinary functions because
  Emscripten 7.0.1 rejects the arrows in modifyJSFunction. Same bodies.
  Relink btop with the provider's quick_exit, fsync, fdatasync, fallocate
  and posix_fallocate wraps. Both provider defects reported via lil xan.
  These changes are NOT part of the port branch.
- Recompiled all eight common C runtime objects used by btop, reused
  existing musl passwd objects; upstream btop C++ objects rebuilt with
  the existing port patch, no new application workaround for exit.
- Private reference overlay: copied .parity/ref-aefc3ef/native/session,
  replaced session and process-kernel JS files from that private tree,
  added btop descriptor, themes and btop artifacts. Existing frozen GTK,
  Broadway and BusyBox binary assets were not relinked. The reference
  remains read-only. No full Dusk desktop build or release test.

Held-provider artifact: btop.wasm 2,396,060 bytes, SHA256
d72c8098619908e1c9be5254155bd27e5ec58141a65950a083cb1b95faee9d0d;
btop.js 258,545 bytes, SHA256
04e0468d2b3942c215c4de5b2afc176013424b3f75226fdf958d84da0961c2b4.
Both reported to lil xan before shipping (no ship).
Kept read-only for port-terminal private testing in
.parity/held-btop/artifact/ by explicit coordinator request.

### Functional verification

Actual XFCE Terminal / BusyBox shell: launch by typing btop, Enter,
capture truecolor fullscreen and live process list, type q. Chromium
uses trusted CDP keyboard input, headed Firefox uses xdotool windowfocus,
click, type and key within private Xvfb, VIBEOS_FIREFOX_HEADED=1.
All four combinations passed: --version exit 0; live btop, q, alternate
screen restored, shell prompt "~ $ " returned within 1.2s, child PID gone.
No browser errors. Firefox earlier failure was the harness not launching
truly headed Firefox and not establishing X11 focus, not a proven product
keyboard bug.

Direct foreground PTY test against the common session.pty.spawn API:
TERM=xterm-256color, COLORTERM=truecolor, 80x24, 800x480. Wait for
live process rows, then check each action's output after its input:
m opens main menu (upstream box glyph sequence), Escape restores process
header, SGR mouse click at column 13 row 1 opens main menu, Escape
restores process header; resize to 100x30 and 1000x600, verify output
cursor at column 100; single q, wait status 0, onExit 0, onEnd true,
alternate screen restored and PID gone. The first exploratory sequence
had an extra Escape which opened the main menu; q closes that menu
rather than exits, per upstream mainMenu. The state-checked sequence
passes all four cases.

| Engine | DPR | Menu key/close | Mouse/close | Resize | Single q, wait, EOF, PID removal | Elapsed ms |
| --- | --- | --- | --- | --- | --- | --- |
| Chromium | 1 | PASS | PASS | PASS | PASS | 259 |
| Chromium | 2 | PASS | PASS | PASS | PASS | 257 |
| Firefox headed | 1 | PASS | PASS | PASS | PASS | 300 |
| Firefox headed | 2 | PASS | PASS | PASS | PASS | 297 |

Elapsed includes a deliberate 100ms post-wait observation and RPC,
not a precise process exit latency. Direct state assertion cases 4/4;
actual terminal launch/quit 4/4. This is not a claim that all btop
bindings, Dusk foreground editor handoff or mouse frontend routing have
been checked. Reusable direct test: smoke-btop-pty.mjs, pointing at the
private session overlay and private scratch output. Run with coordinator
permission and slot browser, Firefox with xvfb-run and headed flag.
The final wrapper differs from the tested scratch script only in paths,
argument guards, assertions for the reported version and browser errors,
and ASCII escapes; syntax checked.

### Native oracle and RGBA

Built official btop 1.4.5 on devbox with GPU_SUPPORT=false. Native
xfce4-terminal 1.1.4, isolated Xvfb and dbus-run-session; verified
stty reports 24 80 for both GDK_SCALE=1 and 2. DejaVu Sans Mono 12,
Tango icons, DejaVu Sans 9 GTK settings, black/cccccc terminal colors,
default upstream btop theme. Captured initial, m menu and q screens
using real X11 input. Guest capture at 1400x900 CSS viewport, DPR 1/2.

Could not establish a fixed identical process set: unshare -Urpf
--mount-proc fails "Operation not permitted". Native host processes,
CPU, memory, network and guest measurements differ. No fake process
list or data, no resampling or pixel normalization. The approximate
black terminal viewport bounds measured from screenshots are different:
native 802x458 vs guest 806x464 at 1x; native 1604x916 vs guest
1610x926 at 2x. Thus full exact RGBA equality fails immediately.
Diagnostic raw RGBA comparison of unscaled native-sized intersection
at respective black area origins:

| Engine | DPR | Compared pixels | Different RGBA pixels |
| --- | --- | --- | --- |
| Chromium | 1 | 367316 | 42689 (11.622%) |
| Firefox | 1 | 367316 | 42752 (11.639%) |
| Chromium | 2 | 1469264 | 262093 (17.838%) |
| Firefox | 2 | 1469264 | 263663 (17.945%) |

These are diagnostic counts, not comparable fixed-workload parity.
Frozen ref-aefc3ef has no btop-specific baseline. Exact RGBA remains
unmet in every case. Terminal metrics/font rendering and a legitimate
matched proc workload need verification with terminal and kernel owners.

### Remaining blockers

- Common provider fixes and release integration (no private workarounds
  shipped). The held snapshot supplies JS procAvailable, but native C
  btop needs a synchronous caller-scoped availability ABI to suppress
  unsupported values. Test found /proc/stat user false, PID RSS false,
  uptime true. Compatibility text still yields misleading placeholder
  resource numbers in upstream btop; not release ready. Request sent
  to native-port-plan. Network interface data still missing; no fake
  network data. Other missing /proc fields remain as listed above.
- Real Dusk foreground handoff, complete upstream key/mouse suite and
  comparable exact RGBA remain unverified. PTY and quick_exit passed
  the direct state assertions with the private provider and real XFCE
  terminal. No app-specific input or exit implementation.
- Commit authorization for this local branch confirmed in lil xan
  relay 02:31Z. No provider snapshot committed because it is test-only.
  No push, no staging of generated release assets.

Retest cleanup: 337985536 bytes removed; 2666496 bytes retained (private test artifact allocation).

## Deployed master retest (2026-11-26 21:57Z onward)

- True merge 6c946bb9, parents 4b87ea34 and deployed master 02d36131.
  One stage-native.mjs conflict: preserved master's asset/source-offer list
  and btop entries. No rebase, cherry-pick, push, or deployment.
- The held dfa92d5 provider's required foreground PTY, quick_exit,
  stddef.h and Emscripten JS library corrections are now in master.
  The prior held private artifacts and workarounds are superseded.
  Recompiled the canonical common C runtime and musl passwd objects
  without private compiler workarounds; matched the session's wrapper
  list (quick_exit, setpriority/getpriority, fsync/fdatasync/fallocate).
- Upstream production binary (NOT the proc snapshot replay binary):
  btop.wasm 2,396,073 bytes,
  SHA256 ac18d2614c0851d17394ce919fcb22dce41d4e634db7079fc4187944616abeef;
  btop.js 258,925 bytes,
  SHA256 61be0c65e8fe0ced08e126ec1f6184ea40adac4e3f983ce69a1ce6a2e88fb21d.
  Artifact: .parity/btop-wasm/www/{btop.wasm,btop.js}.
- Original smoke-btop-pty.mjs passed C1/C2/F1/F2 (0 browser errors)
  against private deployed native/session assets with btop descriptor,
  binary, loader, themes and licenses added. Menu, Escape, real SGR mouse
  sequence, resize, q, wait 0, EOF, alternate-screen restoration, PID
  removal; quit-to-observation ms 264/259/299/299, including 100ms delay.
  This is a direct foreground PTY test, not the Dusk shell handoff.

### Real desktop command gate (C1)

Booted the deployed desktop assets with native-kernel=1 and private
session overlay; actual native xfce4-terminal, matching 99x39 grid
(798x669 client). Typed plain btop in the Dusk shell. Registry resolved
/bin/btop; pid 22, parent dsh pid 21, runtime wasm. Actual upstream btop
reported "No tty detected!" and exited status 1. Prompt returned.
The direct PTY tests above show the same executable works with a PTY.

- Staging: wasm/xfce/vibeos-session-wasm/build-vibeos-session-wasm.sh
  stage 2 builds rootfs descriptor /usr/bin/btop, stage 3 compiles own
  module btop/createBtop and emits programs.json. tooling/stage-native.mjs
  carries source offer and program/component entries. The native session
  must be staged, content-addressed and deployed via main integration.
- Registration: src/dom/nativeHost.ts installNativeCommands reads
  nativeSessionBase + programs.json and registers streaming host binary
  btop plus /bin/btop alias and wasm runtime metadata. No JS-native port
  descriptor is needed for this upstream WASM program. This loop registers
  every allowed entry, independently of the feature selector. There is no
  dedicated native-btop default-off command registration gate on this base.
  native-kernel=1 opts into the new foreground launcher, native-kernel=0
  forces it off; generic native-*=1 also enables it unless overridden.
  Do not mistake the foreground selector for a btop availability gate.
  Recommend an explicit default-off btop gate until release checks pass;
  shared registry/gating decisions belong to integration/native-port-plan.
- Foreground: nativeHost.ts nativeCommand checks startsToTerminal(callerPid)
  and the matching bridge to choose PTY; otherwise spawnStream (pipe).
  Its new setForegroundLauncher/terminalPty port exists under the opt-in,
  but jobControl.ts runChild still calls manager.spawn directly without
  calling launchForeground; it closes host-binary stdin in the legacy
  path. This was reproduced, not merely inferred from source. Lil xan
  assigned the common fix to native-port-plan-2, which must retest btop
  and fastfetch color in C1 and F1. No btop-only keyboard or isatty hack.
  Hold live launch gate for that provider sha.

### Availability and network ownership

The synchronous C API vibeos_proc_available(path, field) now exists in
master wasm/xfce/session-wasm/proc/vibeos-proc.h/.c (opcode 21). Native
procAvailable in kernel-proc.mjs distinguishes field measurements from
Linux-shaped compatibility bytes. This supersedes the missing C API
blocker. The btop collector does not yet call it; port-btop-wasm owns
consumption and honest unavailable rendering, including aggregate CPU,
physical memory, per-process CPU denominator and RSS semantics.
Availability was observed false for /proc/stat:user, /proc/meminfo:
MemTotal and MemFree, /proc/loadavg:load1 and true for /proc/stat:btime
and /proc/uptime:uptime. Per-process memory counters, when present, are
WASM heap allocation/limit rather than physical Linux RSS; availability
at launch can be false before the module is initialized. Do not claim
host RAM, CPU or network numbers from the compatibility bytes.
native-port-plan-2 owns kernel measurement availability, /proc/statm,
/proc/loadavg, /proc/filesystems, /proc/PID/mountinfo, /proc/PID/io and
other absent procfs nodes, plus real session network interfaces and
statistics (/sys/class/net and getifaddrs). The existing upstream
getifaddrs failure cleanup guard does not create interfaces.

### Matched frozen-workload RGBA replay (2026-11-26 22:13Z)

The frozen aefc3ef session has no btop descriptor or btop screenshot.
Both the master and frozen session received private overlays; neither
deployed assets nor the immutable reference were modified. Captured 19
files from real guest procfs at 22:06:54Z with processes 100 xfconfd,
101 xfce4-notifyd, 103 btop. Snapshot manifest SHA256:
a2ecc00e6cc1d75ba445d41bcc5786c4d2379a170bbdb58cac9eb33183ed7b1a.
The same byte hashes were verified in native directory and guest rootfs.
The TEST-ONLY replay collector redirects procPath to this snapshot.
No fake production counters and no production replay flag. Both use
btop 1.4.5, proc-only view, PID ordering, no clock/battery/uptime, and
identical configuration. Native Linux page size (4 KiB) vs WASM (64 KiB)
and uid name dev vs user are not normalized.

Matched 99x39 grid, 798x669 (1x) and 1596x1338 (2x) raw client RGBA,
frozen font bytes, Inconsolata 10.5 fallback to DejaVu Sans Mono,
same terminal palette. No click/selection differences: both master
and frozen harnesses show empty input transcript in their captures.

cell | master vs frozen overlay | master vs native Linux
C1   | 0 / 533862               | 4806 / 533862
C2   | 0 / 2135448              | 17549 / 2135448
F1   | 0 / 533862               | 4806 / 533862
F2   | 0 / 2135448              | 17549 / 2135448

The four guest-vs-guest cells are exact. Native Linux RGBA is NOT
exact. The native oracle still reflects platform accounting and
rendering differences. Static/no-boxes comparisons native vs master
were 2011 pixels at 1x and 7900 at 2x in both engines; separate help
capture was not green (Firefox desktop key harness failed). Direct
PTY input passes independently. The first clicked proc replay was
discarded for mismatched selection state.

Evidence .parity/btop-wasm/results/{proc-snapshot,master-replay-noclick,
frozen-replay-noclick,native-1-snapshot-proc.rgba,native-2-snapshot-proc.rgba}.
Test-only replay binary SHA256
7a710102111598d5506db13cc578ef1d249fad65e76c3ad8780b70083f3ba898.
Do not stage the replay binary.

### Availability-aware live rendering (named native difference)

On top of dbaa0f24, the existing btop draw paths now consult
vibeos_proc_available(path, field) == 1. Negative errno and false are
unavailable. The collector and input paths remain upstream; numeric
compatibility fields are not exposed as physical/aggregate measures.
Unknown metrics use N/A in the existing boxes, meters/graphs are omitted,
and unavailable per-process values do not drive row colors. Preserve
known uptime, process identity, controls, and thread count when backed.
No new standalone UI, no new guest data provider. As backing becomes
available these guards allow the corresponding upstream display.
Current field contract and upstream 1.4.5 collector read sites:

- /proc/stat:user,nice,system,idle,iowait,irq,softirq,steal (aggregate
  CPU and process CPU denominator, btop_collect.cpp:944-1057,2849-2856);
  per-core cpuN row availability is a proposed explicit key. CPU graph
  needs aggregate plus per-core rows; aggregate number alone may be
  shown once aggregate fields exist. CPU freq /proc/cpuinfo:cpu MHz
  (555-589); loadavg:load1,load5,load15 (937). All unavailable today.
- /proc/meminfo:MemTotal (1899-1909), MemAvailable,MemFree,Cached,
  SwapTotal,SwapFree (1943-1985). Total and independently backed
  byte fields use the normal memory slots; derived used/percent and
  graphs require the corresponding complete input set. Swap uses
  the upstream absent-swap path until both swap fields are backed.
- /proc/self/mountinfo and /proc/filesystems (2029-2150), actual
  statvfs (2182-2199). Disk pane and toggles remain in upstream
  layout, with N/A while discovery is missing. I/O requires actual
  per-device stats; current provider has no discovered devices.
- getifaddrs (2473-2528) and
  /sys/class/net/<iface>/statistics/{rx_bytes,tx_bytes} (2538);
  net box remains present, N/A until selected interface and both
  counters exist. Network provider owned by native-port-plan-2.
- /proc/PID/stat:utime,stime (2970-2976) plus aggregate CPU
  denominator; rss (2993), plus proposed physical_rss semantic key.
  rss alone is WASM heap pages, not physical Linux RSS; physical_rss
  is intentionally unavailable on current provider. statm fallback
  (3015), smaps RSS (2713-2737) not presently provided.
- /proc/PID/stat:num_threads,nice,starttime,state (2977-2999 and
  process state parsing); detail status, elapsed and thread/nice
  display guarded. /proc/PID/io:read_bytes,write_bytes (2750-2766).
  Unavailable process CPU/RSS and other fields render N/A. Existing
  collector sort preferences still operate on compatibility records;
  metric ordering is not a measured ranking until counters exist.
- /proc/uptime:uptime (3142) is available and still shown. All
  provider counter/semantic-key work is assigned to native-port-plan-2;
  btop owns only its consumption. The test-only snapshot replay
  remains separate from live missing-data presentation.

Final availability-aware wasm SHA256
976ad30e087c88e1fa120d48a505921a8a7c6a5af530c61b23804b8d32a50d01,
2420481 bytes; loader SHA256
3f7f0da6f992f13ceee4a1bcd3ca93dfd65463d0554b609b8e787ad129051107,
258924 bytes. Supersedes the earlier production binary on dbaa0f24.
The direct smoke includes assertions for CPU N/A, MemTotal N/A, per-
process CPU/RSS N/A and measured uptime. C1/C2/F1/F2 all PASS with no
browser errors; q/wait/EOF/PID release observation 260/258/298/297ms.
Network N/A and memory field N/A also visible in the recorded ANSI.
Live Dusk handoff remains a separate provider gate; no shared registry,
kernel, terminal or other owner files changed.

Evidence .parity/btop-wasm/results/available-final and production
artifacts .parity/btop-wasm/available-www. No push or deployment.

All-available regression after the availability patch: separately linked
test-only btop draw object with measured() returning true; reused the
same snapshot-replay collector object. No production availability
override. Replay wasm SHA256
71d747ec28c148e23e2e2561f1e0e7e9d53b90c227b96ad30039b0e0d7a2e34a.
C1/C2/F1/F2 raw client vs the original frozen private replay overlay:
0/533862, 0/2135448, 0/533862, 0/2135448. All captures passed and
contain empty terminal input transcripts. The native Linux oracle
counts remain nonzero as documented above. Evidence
.parity/btop-wasm/results/{replay-all-available,rgba-summary.json}.

Additional C1 detail smoke at 99x39: Down/Enter opens actual upstream
process details, status and IO/R N/A, measured elapsed, memory N/A,
Enter closes, q/wait/EOF/PID release PASS (258ms); zero browser errors.
Evidence .parity/btop-wasm/results/detail-availability and its harness.
Cleanup removed the private overlays and build intermediates (about
650 MiB); retained 64086016 allocated bytes of artifacts, snapshot/oracle,
harnesses and evidence. Production artifact and both test-only replay
binaries remain distinctly located. No frozen source permissions changed.

## Production 3e9b0827 dock-terminal regression (2026-11-27 02:41Z)

True merge 01c9b70c parents ed6dc43e,3e9b0827, no push/deploy.
Used private physical copy of the existing locally built/deployed
3e9b0827 site, native asset version 3b96ce8e57c902a7. Production btop
WASM SHA256 26d2f2ea034ed22682c644500c6a2c53ca7356c3c256b9265b5e57a84f4ca411,
matches composition 2 record. No live site access or modifications.
All browsers private Xvfb, serial, assigned HTTP 4660/4661 CDP 9650/9651.

Reproduced in C1 on plain URL with real native dock click (328,576
on the 800x600 desktop), actual default WASM xfce4-terminal, no
terminal config override. Dock invokes xfce-open --launch TerminalEmulator
and xfce4-terminal --working-directory /home/user. Fresh profile
window 793x513, client 793x483, stty size 24 77. User reported 24 79
on their profile; both are below upstream minimum. Same frozen
aefc3ef real dock launch at 800x600 also 77x24. This is not new btop
geometry. Upstream xfce4-terminal-c99590fe
terminal/terminal-preferences.c:900-904 misc-default-geometry 80x24.
btop 1.4.5 btop_draw.cpp:1139,1505 min widths Mem=36, Proc=44;
btop_tools.cpp:125-148 computes 80x24 from shown boxes. Do not
change upstream minimum or lie to TIOCGWINSZ. At 800px our fresh
profile has ~10px character width, even maximize is 78 cols. Terminal
owner must reconcile actual VTE allocation, font, decorations and
workarea against upstream geometry and the inherited frozen result.

### Actual default-URL PTY evidence (C1)

Outer PTY 0 fg dsh19, flags iflag16384/oflag4/lflag2608
(ISIG, ICANON, ECHO cleared), VMIN1; inner PTY1 fg btop21,
flags 17664/5/35377 (ISIG set, ICANON/ECHO cleared), VMIN0.
These are correct outer byte channel and upstream btop noncanonical
mode. btop warning "Width = 77 Height = 24", "Needed ... 80 ... 24".
Inner input exactly 0x04 before/after q. Outer input stty size CR,
btop CR, q; q echoed at end of warning. btop stays alive. On real
maximize outer 77x24 -> 78x27, inner remains 77x24 with unchanged
warning. Ctrl+C outer 0x03, kernel logs btop[21] killed by signal 15;
btop disappears and prompt is emitted but NO alternate screen
restore ESC[?1049l. Do not call that a clean Ctrl+C pass.

### Owner requests (relayed to lil xan before commits)

- native-port-plan: src/dom/nativeKernelFeatures.ts:3-8 and
  nativeHost.ts:829-847 install generic launchForeground only under
  native-* opt-in, although btop native binary registration is
  unconditional at nativeHost.ts:898. Default URL routes to legacy
  nativeCommand:664-695, separate PTY with initial winsize and
  stdin reader, not TerminalPtyPort active foreground. Enable the
  generic foreground ownership path for shipped native interactive
  commands on default URL; do not enable unrelated experimental
  features or special-case btop's keys/termios. Keep explicit
  redirect/pipeline/background semantics. Native VTE bridge
  :476-529 makes outer raw and registers a TerminalPtyPort already;
  :600-609 forwards SIGWINCH to the port/shell only. With actual
  active job, terminalPty.ts:64-80,112-116 forwards real size to
  job.resize, which drives kernel-tty.mjs:546-555 TIOCSWINSZ and
  SIGWINCH to child foreground group. In legacy path there is no
  such active job. NativeHost.ts:687 injects EOF into inner PTY
  when host stream closes.
- dsh-readline: jobControl.ts:419-447 uses launchForeground for
  interactive uncaptured terminal stdin; :448-467 falls through
  and closes host binary stdin when no worker dispatch owner.
  Use real active foreground transport for shipped command rather
  than legacy stream closure. :227-257,259-264 and :818-829
  must route Ctrl+C to foreground signal or actual PTY ISIG,
  not abort/force-TERM host job. Restore alternate screen before
  returning prompt. Preserve interactive and pipeline/redirection
  behavior; test both default URL and explicit opt-ins.
- port-terminal-2 (+ WM as necessary): verify initial upstream
  80x24 geometry preference and actual VTE grid; fresh frozen
  and deployed local 77x24 at 800x600, earlier frozen 79x24
  at larger viewport. Fix actual geometry, not stty reporting;
  coordinate with WM constraint if 80 columns cannot fit.
  No btop-owned modification to preferences or min dimensions.
  Historical request superseded by the coordinator geometry ruling below.

### Isolation controls

Same copied deployed site, same real dock, only ?native-kernel=1:
77x24 initial warning as before. Inner input starts empty (no EOF).
q exits status0 and emits alternate-screen restoration; prompt
returns. Relaunch then maximize: both outer and inner 78x27,
warning redraws actual width78 height27; Ctrl+C exits status0,
emits second ESC[?1049l and prompt returns. This isolates generic
foreground routing, not app termios/handlers.

Direct deployed-binary control C1/F1: original 80x24 full UI,
availability, menu, mouse, resize, q/EOF/restore/PID removal PASS.
New 77x24 undersize cases independently launch the same program:
q, actual 0x03 with ISIG, and TIOCSWINSZ resize to 100x30 into
real process table then q. All three pass in BOTH engines, status0,
EOF, alternate-screen restoration, PID removal, no browser errors.
Upstream btop.cpp:165-170 polls q while undersized, :261-269 SIGINT
handler cleans up, :285 handles SIGWINCH; btop_tools.cpp:67-87,
:155-178 configures/restores termios. No btop production code
change is indicated by these bugs. Do not ship an app-specific
workaround for the shell/terminal owner defects.

Evidence .parity/live-3e9b0827/results/{C1,ref-C1,opt-C1,direct-C1,
direct-F1} plus logs. C1 original test identified prompt-only
false pass on Ctrl+C; strict dock gate below requires real restoration.
First F1 harness attempt hit xdotool literal-space error, corrected
to keysym space before final matrix.

### Real dock baseline (all four cells)

The default-URL 3e9b0827 local release assets were copied privately;
no production writes or remote live browser. C1/C2/F1/F2 at 800x600
all reproduce 77x24, the upstream 80x24 minimum warning, q stuck,
outer maximize to 78x27 with inner size unchanged, and Ctrl+C
without alternate-screen restoration. F1's corrected trusted BiDi
input retry records SIGINT then SIGTERM 0.76ms later. Both outer
and inner termios are already correct. Frozen aefc3ef at identical
viewport is 77x24; larger frozen reference is 79x24. The upstream
terminal preference is 80x24, not a promise of the allocated grid.
No geometry fudge or change of minimum is justified in btop.

Added smoke-btop-terminal.mjs, real dock click and trusted keyboard,
actual stty size, live inner/outer PTYs and signal events, fresh output
on resize, alternate-screen restore and child removal, and a second
shell command after each quit. Initially the test required 80x24 and
actual process-table output; the constrained control used
BTOP_EXPECT_UNDERSIZE=1 with BTOP_EXPECT_GRID. The coordinator
release ruling below supersedes that initial gate policy.
Use BTOP_SITE, BTOP_TEST_OUTPUT, BTOP_VIEWPORT_WIDTH/HEIGHT, ENGINE,
DPR, DEBUG_PORT and HTTP_PORT under private Xvfb; never opt in a
feature for a default-route release test. BTOP_REFERENCE=1 only
captures reference terminal geometry (frozen ref has no btop).

Neighbor c1d5ff23 fixes foreground dispatch on default URL. Its
private candidate at 800x600 passes q and fresh shell command,
resize to actual 78x27 and child SIGWINCH in C1/F1, but Ctrl+C
following undersize resize sometimes stalls despite child SIGINT.
A second, app-owned issue is isolated below. Both candidate 1024x768
runs failed native desktop boot before btop, not btop test results.
Coordinator attribution: GDK Broadway monitor bug (see ruling below).

### WASM signal-dispatch fix (4b9f3378)

On the default-foreground candidate c1d5ff23, actual dock C1/F1
reproduced a second stall: q and resize work, but a burst of SIGWINCH
while the grid stays undersized can leave btop waiting after SIGINT.
The upstream SIGWINCH handler calls term_resize (btop.cpp:285), which
can take the resize lock and enter the indefinite undersize input loop
(:142-188). The session's WASM dispatcher runs handlers serially on
one signal thread (vibeos-proc.c:371-387). Do not block that thread.
WASM-only btop handlers now set the existing atomic resize/quit flags
and return; the main thread checks quit inside the undersize loop and
owns term_resize and cleanup. Native upstream behavior stays intact.
This addresses the schedule-dependent app-owned stall, not the legacy
route or incorrect initial allocation.

Rebuilt with current merged master C runtime source and pinned btop
1.4.5. WebAssembly.validate passed. Raw artifacts: btop.wasm 2423563
bytes SHA256 3e8b69d1def55274121a512524e0ea6c83f5345e95b00f0233f88e767595d66b;
btop.js 258925 bytes SHA256 c72e417149fe4d3ee116f925b610160cf4b17357acd7e995138e59b1d1ba0244.
Build output and hashes completed; outer helper returned status 1
without a fatal compile/link error in its log. Browser execution
validates the resulting binary. Test-only private copy of c1d5ff23
candidate, replacing btop JS/WASM in versioned/native session dirs;
manifest not restaged, so not a deployable site. Owner candidate and
production trees untouched. New artifact must go through release stage.

Added direct 77x24 -> 78x27 -> 77x27 -> 78x27 burst then actual
Ctrl+C, checking the fresh warning and clean exit/EOF/restore. Old
binary happens to pass this direct timing; real dock candidate C1/F1
is the failing control. New C1/F1 direct suites pass all steps, with
no browser errors. Combined private candidate C1/F1 at 800x600:
actual initial 77x24, q clean, shell reusable, maximize to 78x27
both PTYs, fresh warning, child SIGWINCH, child SIGINT, exit 0/no
SIGTERM and alternate-screen restore, shell reusable. At 1280x800:
actual initial 79x24 warning, q clean, maximize fresh btop to full
126x37 UI, Ctrl+C clean and shell reusable in C1/F1. Both native
shell boot failures at 1024x768 belong to the earlier candidate
control, before btop was started. No pixel-equivalence claim for btop
because original frozen ref contains no btop scene. At this test
checkpoint the strict 80x24 initial UI gate remained red; see the
subsequent coordinator ruling.

Final corrected matrix: C1/C2/F1/F2 direct PTY suites PASS,
including burst SIGWINCH then SIGINT; no browser errors. Real dock
800x600 constrained control PASS in all four cells. All four traces
show both btop children exit code 0/signal 0, without SIGTERM/SIGKILL;
actual SIGWINCH and SIGINT, restore and shell reuse verified. C1/F1
1280x800 control PASS (full UI after maximize). Added explicit normal
exit/no forced termination assertions in dock gate, executed in C2/F2;
C1/F1 saved traces independently verified against same assertions.
All evidence: .parity/live-3e9b0827/results/fixed-*. No production
push/deploy. The strict initial UI gate is red on frozen geometry;
the coordinator has now ruled it out of the release criteria below.


### Release ruling (lil xan, 2026-11-27 03:04:07Z)

Accepted owner HEAD 75f26763 (app fix 4b9f3378, dock gate 0b78001c,
direct gate 4203ab33, true merge 01c9b70c), release-cleared together
with Dusk c1d5ff23.

Named difference: frozen default grid below upstream minimum.
The actual dock-launched grid is 77x24 at 800x600 and 79x24 at
1280x800, matching frozen ref-aefc3ef. Preserve both allocations;
no terminal owner geometry change and no btop minimum-size workaround.
Upstream btop 1.4.5 requires 80x24 for its default box configuration
(btop_draw.cpp:1139/1505, btop_tools.cpp:125-148). The real warning is
correct. Strict initial 80x24/full UI is diagnostic-only, available
with BTOP_STRICT_INITIAL_UI=1, and is not a release criterion.

Accepted release gate on the default URL:
- 800x600, C1/C2/F1/F2: constrained lifecycle 4/4 PASS. Real 77x24
  warning; q, shell reuse, maximize to actual 78x27 with fresh warning,
  SIGWINCH, SIGINT, normal exit, alternate-screen restore and shell reuse.
- 1280x800, C1/F1: maximize full UI 2/2 PASS. Real 79x24 warning,
  q and shell reuse, relaunch, maximize to 126x37, full process table
  with fresh output, SIGWINCH, SIGINT, normal exit and shell reuse.

smoke-btop-terminal.mjs now defaults to the accepted 800x600 profile;
set BTOP_VIEWPORT_WIDTH=1280 BTOP_VIEWPORT_HEIGHT=800 for the second
profile, which explicitly requires full UI after maximize. The old
BTOP_EXPECT_UNDERSIZE=1 override is no longer necessary. For a
non-release diagnostic viewport, supply BTOP_EXPECT_GRID as needed.
No new browser run was necessary for the policy change: the existing
fixed-{C1,C2,F1,F2}-small and fixed-{C1,F1}-roomy reports record
the accepted results. No pixel-parity claim added.

Named unrelated failure: GDK Broadway monitor bug (port-xfdesktop).
The earlier 1024x768 native-shell fallbacks occurred before btop
launched and also fail on 5c86bafb. Patched factory 43f4587a is under
test by the owning chat, per coordinator. Not a btop release failure.

HOLD after this local status/gate commit. main-integration-2 owns
release staging; no staging, push or deploy from port-btop-wasm.
