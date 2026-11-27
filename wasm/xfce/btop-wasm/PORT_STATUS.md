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

### Live counter audit (production 1bbf281d, 2026-11-27)

Owner report: btop starts and enumerates 11 processes, but CPU/load,
memory, process MemB/Cpu% and network are N/A. Production composition
3 is Cloudflare 1c304536, native e2643e998eb00513. Public native pointer
and btop.wasm SHA256
3e8b69d1def55274121a512524e0ea6c83f5345e95b00f0233f88e767595d66b
verified. No tracked btop source differences between owner 91e76a16
and 1bbf281d. Source lines below refer to the pinned upstream
1.4.5 src/linux/btop_collect.cpp and the deployed 1bbf281d
wasm/xfce/session-wasm/www/kernel-proc.mjs (provider).

Real measurement method: fresh private browser profiles, public
production default URL and ?native-kernel=1, 1024x768 DPR1, dock
Terminal Emulator launch, stty size 24 79, maximize, type plain btop
at actual 100x36, wait for process table, then capture two samples
about 2 seconds apart while btop PID21 remains alive. All files read
through the actual running guest session readProc(op,path,pid), not
host /proc or synthesized fixture. procAvailable(path,field,pid)
uses that same ProcFs (proc-kernel.mjs:258,330-331; native C
vibeos-proc.c:657-666 and proc-kernel.mjs:1671-1676 share it).
Captured raw bytes, file sizes/SHA256, missing errno, field booleans,
PTY transcript, screenshots and process identities. q restores shell.
Exact capture harness and audit checker retained at
.parity/counters-1bbf281d/{capture.mjs,audit.py}; each browser/mode has
sample-{0,1}/manifest.json, original files, report.json and btop.ansi.

Collector/availability audit:

| Linux counter | Upstream collector source and input | Deployed provider source / interpretation |
|---|---|---|
| CPU aggregate and per-core | 944-1057, /proc/stat cpu/cpuN fields 1-8; subtract guest slots, compute delta of total and idle+iowait | 426-438 compatibility user=between-futex busy ticks, idle=elapsed*cores-user, equal cpuN shares; 622 explicitly rejects all standard CPU fields and per-core rows |
| CPU frequency / identity | 99,110,368,555-589,624-625 /sys/devices/system/cpu/cpufreq/policy0/scaling_cur_freq, /proc/cpuinfo cpu MHz/model/topology | 205-258 no cpufreq tree; 441-455 browser Wasm model/topology only; 618 no cpu MHz |
| Load avg | 937 getloadavg(3); Linux normally uses system load accounting, not direct file read by btop | 205-258 no /proc/loadavg; 621 all fields false. Also Emscripten 7.0.1 system/lib/libc/emscripten_libc_stubs.c:250-256 weak getloadavg returns 0.1, so providing file alone will not fix collection |
| Physical Total | 1899-1911 /proc/meminfo MemTotal | 287-323 compatibility total derived from navigator.deviceMemory or summed heap maxima; 620 false |
| Physical Free/Available/Cached/Used | 1925-1985 /proc/meminfo MemFree, MemAvailable, Cached; optional ZFS arcstats; Used=Total-Available (fallback Free); percentage 1989-2002 | 287-323 estimated free/available and synthetic Cached/Buffers zero; 620 all false. Actual deduplicated WASM linear allocations/limits at 270-285,320-322 are separately named and true, not physical RAM |
| Swap | 1962-1982 /proc/meminfo SwapTotal/SwapFree | 226-227,319,620 no swap is real; zero/zero and empty /proc/swaps, upstream no-swap layout |
| Process identity | 2860-2948 /proc/PID/{comm,cmdline,status,stat}, passwd/getpwuid | 459-496 process registry, 534-563 identity, UID and known thread count; live list works |
| Process MemB/% | 2993-3023 /proc/PID/stat field 24 RSS*pagesize, statm fallback; 2713-2747 detail smaps | 499-531,544-571 existing stat/statm RSS slot is WASM 65536-byte linear-memory pages; 639-655 reports wasm_heap_pages true where present, physical_rss false. 42 no smaps |
| Process Cpu% | 2849-2856 aggregate /proc/stat denominator; 2970-2976 PID stat fields 14/15 utime/stime; 3025-3032 interval/cumulative ratios | 517-531 and 654-655 per-PID accounting can be true; aggregate standard denominator false at 622. vibeos-cpu.c:1-18,31-43 measures between-futex wall intervals, not host scheduled CPU. Cannot report it as Linux Cpu% |
| Network rate/total/address | 2473-2528 getifaddrs; 2531-2564 /sys/class/net/IFACE/address, statistics/rx_bytes,tx_bytes | 205-258 no interface tree, 614-615 lookup fails, 658 no provider; no session getifaddrs/netlink provider found. Both interface discovery and actual cumulative bytes needed |
| Process detail I/O | 2749-2772 /proc/PID/io read_bytes/write_bytes | 42 pidEntries excludes io and smaps; 680-687 absent |
| Disk discovery and I/O | 2029-2150 /proc/filesystems and /proc/self/mountinfo; 2115 /sys/dev/block/MAJOR:MINOR/stat; 2182-2199 statvfs | 350-385 mount records and fs types, 390-417 statfs, 624-630 measured capacity availability; 230-231,599-611 block registry. Empty /sys/block on these fresh profiles; no /proc/diskstats or /sys/dev/block. Upstream physical filesystem filter excludes nodev types by default; not a rejection of a measured physical device |
| Elapsed uptime | 3142-3154 /proc/uptime first value | 263-267 monotonic elapsed time; 619 true first field, second zero is compatibility only |
| Optional sensors/battery/power | 403-478 /sys/class/hwmon, /sys/devices/platform/coretemp.0/hwmon, /sys/class/thermal; 700 /sys/class/power_supply; 892 /sys/class/powercap/intel-rapl:0/energy_uj | 205-258 absent; no fabricated physical sensors |

Availability-aware port e9bb64f9 (draw patch) checks
vibeos_proc_available == 1. The exact deployed provider contract tests
kernel-btop-providers.test.mjs are unchanged from owner 91e76a16;
8/8 pass, including explicit negatives for physical RAM/RSS,
aggregate/per-core CPU, frequency, loadavg, and network. A file's
existence or nonzero compatibility number is not evidence of the
standard Linux field. Physical RSS and process CPU ratio require
the measured operands, not simply existing WASM page/busy counters.
No unmeasured field promoted to a number. Existing process sorting
still uses compatibility input and is not a measured ranking.

Frozen oracle: .parity/ref-aefc3ef/native/session/programs.json has
no btop entry, and frozen tree contains no btop asset. Used retained
upstream Linux 1.4.5 oracle binary (SHA256
703f5574e66057f983fb78512807eb5eecc7f8da5051c0eefc12b3e7140f40e1);
its only collector alteration is the test proc-root patch
native-proc-root.patch, explicitly set BTOP_REPLAY_PROC=/proc
(actual Linux tree, not old frozen replay). At 100x36 numeric CPU,
load averages, Total/Used/Available/Cached/Free and process MemB/Cpu%
rendered, q exited 0; raw native.ansi and Linux input records under
.parity/counters-1bbf281d/native-oracle. First oracle attempt with
missing required environment variable failed before UI; corrected.
Native Linux values are semantic reference, not a comparable workload
or a new RGBA parity claim. No rendering changes in this audit, no
fabricated pixel counts.

Owner requests delivered to lil xan/np3: provide actual scoped
runnable/blocked task load and route getloadavg to it (or agree WASM
btop parse of real /proc/loadavg), genuine session interface identity
and rx/tx counters plus getifaddrs, per-PID measured I/O if supported,
and a defensible CPU denominator/aggregate only if measurable.
Browser does not expose host physical RSS/RAM, per-core scheduler
counters or interface stats; do not set availability true for
compatibility estimates. Already measured WASM heap and busy intervals
could be displayed with explicit WASM scope and labels as a separately
approved product difference, never as unqualified Linux physical
RAM/RSS/CPU%. No valid Linux operand identified that the current
btop gate wrongly rejects in this report. Therefore no production
btop source or binary change justified; this is provider coverage
and explicit metric semantics, not native-kernel flag gating.

Live result matrix (1024x768, real dock terminal, maximized 100x36):

| Cell / URL | Readable files / missing paths per sample | Process count | Reported counters | q/restore |
|---|---:|---:|---|---|
| C1 default | 84 / 41 | 11 | N/A | PASS |
| C1 native-kernel=1 | 84 / 41 | 11 | N/A | PASS |
| F1 default | 84 / 41 | 11 | N/A | PASS |
| F1 native-kernel=1 | 84 / 41 | 11 | N/A | PASS |

All four browser runs exit 0. Eight sample manifests and all 672
file contents independently verified by SHA256 and byte length.
All 411 field/existence query results, readable path sets and missing
path sets identical across eight samples (values may naturally vary).
The opt-in does not supply these counters. Both URLs use the same
versioned native iframe, /native/v/e2643e998eb00513/index.html?wm=1.
nativeHost.ts:832-851 routes published btop to the same native PTY
regardless of native-kernel; :991 gates block-registry installation,
not this ProcFs accounting.

Actual raw guest samples (sample 0 -> sample 1, ticks at 100 Hz):

| Cell / URL | /proc/stat first user/idle slots | /proc/uptime seconds | btop PID21 stat utime/stime | RSS compatibility pages |
|---|---|---|---|---:|
| C1 default | 200/100995 -> 205/106822 | 37.48 -> 39.64 | 8/4 -> 10/5 | 1024 |
| C1 opt | 197/104388 -> 206/110219 | 38.74 -> 40.90 | 10/4 -> 14/7 | 1024 |
| F1 default | 186/54866 -> 193/61969 | 17.21 -> 19.43 | 6/5 -> 9/8 | 1024 |
| F1 opt | 167/53662 -> 174/60778 | 16.82 -> 19.06 | 6/5 -> 9/8 | 1024 |

C1 default sample 0 literal first /proc/stat line:
`cpu  200 0 0 100995 0 0 0 0 0 0`; cpu0:
`cpu0 7 0 0 3741 0 0 0 0 0 0`. The other cpuN rows are equal
shares, not core measurements. user/nice/system/idle/iowait/irq/
softirq/steal/guest/guest_nice and queried cpu0-3 all false;
vibeos_wasm_busy_ticks and btime true. In C1 default sample 0
/proc/21/stat begins
`21 (btop) R 19 21 21 34817 -1 0 0 0 0 0 8 4 0 0 20 0 5 0 3602 2147483648 1024`;
statm `32768 1024 0 0 0 0 0`, status VmSize 2097152 kB,
VmRSS 65536 kB, Threads 5, VibeosRuntime wasm.
utime/stime/rss/wasm_heap_pages/num_threads/starttime true,
physical_rss false. 1024*65536 = 67108864 allocated linear bytes
(64 MiB), not measured physical RSS.

C1 default sample 0 /proc/meminfo:
```
MemTotal:       33554432 kB
MemFree:        32060613 kB
MemAvailable:   32060613 kB
Buffers:        0 kB
Cached:         0 kB
SwapTotal:      0 kB
SwapFree:       0 kB
VibeosWasmHeapAllocated: 1376256 kB
VibeosWasmHeapLimit: 18874368 kB
```
C1 opt initial MemFree/Available 32060658 kB. Firefox initial and
second samples in both modes have MemTotal 18874368, MemFree and
MemAvailable 17498112 kB; heap allocation/limit identical to C1.
All physical mem keys false; both heap keys and no-swap keys true.
C1 uses browser deviceMemory; F1 fallback uses heap maxima.
Neither is physical RAM. In all cells /proc/loadavg, /sys/class/net,
lo/eth0 address and rx/tx counters, /proc/21/io and smaps,
cpufreq and optional sensor directories return ENOENT (WASM errno44).
/sys/class listing is ["drm"]; /sys/devices ["virtual"];
/sys/block empty. /proc/self/mountinfo has rootfs, vkfs /home/user,
tmpfs /tmp, devtmpfs, proc, sysfs, devpts; /proc/filesystems lists
these as nodev, /proc/partitions header only, /proc/swaps header only.

Evidence index .parity/counters-1bbf281d/audit-summary.json SHA256
1b646c27ef0a183176eebe36e16f23f972fbdebd5e51721cda571b1c1739a370.
Each sample manifest includes exact original path hashes and
availability booleans; capture.mjs SHA256
b59ecc4afc683848954847b2bc85b7223711e81872fbe5942bb32bbafa3fa373,
audit.py SHA256
50f9bfad7ebcb916f92f2e203986d8c3acde8442c1a558a30c1d0aeec7301628.
Only status documentation changed; no new product binary, no staging,
push or deployment. Provider handoff to np3 via lil xan.

### Opt-in browser-measured counters: piece 1, loadavg link

Coordinator handoff .handoff/kernel-browser-counters.md (2026-11-27):
vida approved browser-measured guest counters behind kernel-counters=1,
default OFF. np3 owns the provider, scheduler, memory and network.
This is separate from composition 5; no default-on approval.

The previous Emscripten weak getloadavg returned a constant 0.1
(emscripten_libc_stubs.c:250-256). btop's existing Linux collector
calls getloadavg at upstream btop_collect.cpp:937. Add a strong
btop-only symbol in vibeos-btop-loadavg.c; the build links it into
btop and no other program. Open the guest /proc/loadavg on every
call. Coordinate standard five fields with np3:
1/5/15-minute ASCII decimal loads, runnable/total, last PID.
Parse the first three, cap the return count at three, preserve output
on invalid/truncated/missing input; return -1 for unavailable file,
never invent a value. Native upstream build is unchanged. Source
offer now includes the new C source. Availability-aware rendering
still hides missing load on the default-off provider.

Focused C test:
cc -std=c11 -O2 -Wall -Wextra -Werror \
  wasm/xfce/btop-wasm/{vibeos-btop-loadavg.c,tests/loadavg.c} -lm -o TEST
TEST passes valid decimal/count 3/1/2, real zero, zero count, twelve
malformed/overlong records, invalid count/file, and real Linux
/proc/loadavg. No test-only runtime override or fabricated provider.

Clean private Emscripten build, using the retained composition-3
canonical runtime objects, succeeded. llvm-nm reports strong T
getloadavg, WebAssembly.validate true.
btop.wasm 2425324 bytes SHA256
c67027179f8e9c4c83344174ea98fc9f9b2721199e26a2cd3d930342e0cbbca5;
raw btop.js 258925 bytes remains c72e4171 (same as 1bbf281d).
Private composition-3 site copy from .parity/composition-4/base-dist
(native e2643e998eb00513); replace only btop.wasm in native/session and
versioned session (protected JS unchanged). Immutable manifest not
restaged: test overlay only, not release candidate.
Default-off direct btop PTY suites: C1/C2/F1/F2 12/12 each,
all exits 0, no browser errors. Unknown standard counters remain
N/A; menu, mouse, resize, q, SIGINT, undersize burst unchanged.
Frozen desktop canvas RGBA comparison (same approved pty-root-rgba
oracle, private ports, at 1280x800) C1/C2/F1/F2 0/0/0/0.
C1/F1 hash a0ed3859c3497ce893da4db3b93a0ae3d696f3e12f2818545efc1379dfc1f27c;
C2/F2 hash 0ab2eb5c242e6122a92e4cc4c5ecff55c53cae7c79db8747514b843c20762eda.
This proves the desktop surface, not btop pixel parity (no btop in
ref-aefc3ef) or the future provider switch. Evidence
.parity/kernel-counters-btop/{build-loadavg.log,*-pty.log,*-rgba.log,www}.
Actual flag-on collector/gate remains dependent on np3's measured
provider and exact field contract. No push, deploy or staging.

### Opt-in browser-measured counters: piece 3, dock gate

BTOP_TEST_FLAGS='?kernel-counters=1', BTOP_VIEWPORT_WIDTH=1280,
BTOP_VIEWPORT_HEIGHT=800 selects the real dock gate after maximize.
DPR 1/2 and chromium/firefox are independent cells. The same frozen
initial geometry and warning still apply. Counter gate is not enabled
by default; the default-off dock lifecycle is unchanged.

The gate records caller-scoped real provider files and availability,
rejects missing files, checks aggregate CPU, meminfo and interface
byte counters, and requires two fresh complete synchronized btop
frames with numeric CPU/load/memory/network and btop PID MemB/Cpu%.
The three rendered loads must match a bracketing guest /proc/loadavg
sample. No synthetic procfs or app-launch override. The workload is a
separate native BusyBox shell with bounded CPU-bound chunks and
kill -0 on its own PID between chunks (real guest K_KILL syscall,
not a host signal). Require positive workload Cpu%, increasing raw
PID ticks and higher 1-minute load within 15 seconds; SIGSTOP the
same PID at a syscall boundary, then require zero Cpu%, stable raw
ticks and declining load within 20 seconds; remove only that PID.
No injected measurements. PID comm is read from guest procfs.

Focused frame/parser tests: 4/4, including real numeric zero,
incomplete and stale frames, rejecting N/A, PID row isolation,
malformed loadavg and stat. Syntax and diff checks pass.
Old composition-3 overlay, default-off constrained dock C1/C2/F1/F2:
4/4 pass, seven recorded lifecycle states each, no harness failures.
Desktop canvas RGBA remains 0/0/0/0 as tested for piece 1.
Old provider flag-on negative control C1/F1: both reach full btop
UI, explicitly reject /proc/loadavg, /proc/net/dev, /sys/class/net
(ENOENT 44). C1 exits 1; F1 harness records the expected rejection
but xvfb-run cleanup returns 5. Neither is a positive flag-on pass.
Initial native BusyBox /dev/null-boundary control timed out on legacy
zero ticks in both engines. Revised kill -0 boundary control C1/F1:
2/2, observed actual guest signal-0 event, R -> T, stable ticks while
parked, dedicated PID removed. Legacy CPU ticks are still 0/0, as
expected; this checks the workload lifecycle, not measured CPU.
Evidence .parity/kernel-counters-btop/{*-off-dock,*-final-negative,
*-busy-control2.json,*.log}. Positive measured-provider C1/C2/F1/F2
remains BLOCKED pending np3 contract/site.

Piece 2 remains on coordinator HOLD (04:43:38Z, mcp-20261127T044338-127195):
private network collector draft and native C++ strict sysfs fixture
pass, no btop WASM relink or speculative production collector changes.
Fixture verifies true zero, uint64 max, two interfaces, optional
address/operstate, unavailable and malformed counters. Await confirmed
net interface names/state, availability keys and guest-scoped CPU,
memory/RSS semantics. Private evidence in
.parity/kernel-counters-btop/collector-draft. No default-on approval,
no push, no deploy, no composition 5 changes.

### Opt-in browser-measured counters: piece 2, collector ABI

np3 contract relayed 2026-11-27 05:09Z, counter track base e07946c9.
Coordinator GO mcp-20261127T050907-e163b0: 0.8G/5G/20min,
private relink and browser matrices, serial, no push. The earlier
collector HOLD is lifted. Guest measurement scope (not host Linux):

- CPU aggregate requires only measured user/system/idle. User is elapsed
  runnable guest Worker intervals, system is synchronous guest kernel
  service, idle is virtual hardwareConcurrency capacity minus busy.
  Nice only if attributed; iowait/irq/softirq/steal/guest/guest_nice
  numeric Linux compatibility slots do not imply availability. No cpuN
  physical affinity. Keep aggregate CPU label with "guest" suffix,
  do not draw unmeasured per-core data or offer those graph fields.
  Use actual idle delta (zero is legitimate). Default-off path unchanged.
- /proc/PID/stat utime/stime use USER_HZ 100. MemB uses the measured
  wasm_heap_pages field 24, explicitly 65536 bytes per page. Vsize
  availability key wasm_heap_limit_bytes; no physical RSS or smaps
  inference, no JS heap unless attributed. Do not clamp guest heap
  bytes to a different memory total or substitute statm/smaps.
- Scope is the provider /proc/stat kernel_counters availability marker
  or the actual opt-in wisp0 registry directory; legacy heap pages and
  existence of a load file alone cannot turn the renderer on.
- Loadavg getloadavg from piece 1; render N/A if read fails (clear stale
  samples to NaN) even if the provider had previously marked available.
- Meminfo values/graphs are independently availability-aware; Used needs
  measured Total and Available, cache stays N/A unless actually measured.
- Linux collector's upstream getifaddrs route does not enumerate guest
  relay interfaces. WASM provider path reads /sys/class/net registry,
  strict uint64 rx/tx counters, actual operstate, no fabricated IP/MAC.
  wisp0 is the virtual relay; valid zero rates are measurements, not
  missing data. Native and legacy network paths unchanged.
- New headers vibeos-btop-counters.hpp and vibeos-btop-net.hpp are included
  in the source offer. Build can link the optional canonical
  vibeos-cpu-live.o and --wrap=main,pthread_create when supplied by np3,
  leaving legacy runtime-object builds unchanged. Final provider link
  is contingent on the owner publishing the actual object set.

Gate updated to require measured user/system/idle, unavailable CPU
slots and no cpu0 availability, 5-field loadavg and field availability,
measured PID utime/stime/heap pages/heap limit (physical_rss false),
numeric /proc/net/dev and wisp0 byte/packet counters, actual up/down,
and measured meminfo total/free/available. An unavailable cache must
show explicit N/A, not invented 0. Two fresh synchronized frames must
display guest CPU and match actual guest load and 64KiB MemB within
display rounding, including workload MemB. Busy-loop positive/STOP
requirements remain. Focused JS gate tests 7/7.

Focused native C++ tests:
c++ -std=c++20 -O2 -Wall -Wextra -Werror tests/counters.cpp -o TEST
c++ -std=c++20 -O2 -Wall -Wextra -Werror tests/net.cpp -o TEST
(run from wasm/xfce/btop-wasm). Both PASS: guest scope + legacy hidden
heap, three aggregate fields, unmeasured PID, 64KiB scaling, overflow
guard, strict sysfs unsigned values including 0/uint64 max, two
interfaces, optional state/address, malformed/missing/denied counters.

Clean private relinks with retained legacy canonical runtime objects:
first provisional build 0232a80b, direct PTY C1/C2/F1/F2 12/12
each, frozen desktop RGBA 0/0/0/0. Refined source artifact:
btop.wasm 2454959 B
6d2dcc229edb04e47caadea9ed0737c534a593682392b25a4035b01805160a75
raw btop.js SHA256
8651c340d80250bba70b5773e366f826014a51da27a45327aeeea0cfed72df89
protected btop.js SHA256 (estrogen VM-classic, no fallback)
83d5c3c9974d4c352443afb32dc6cc9ea9e0b627928bec5c847e8c6c01c96d33
WASM.validate PASS. Both raw JS and WASM must be matched: ASM_CONSTS
offsets changed. Old private composition-3 site copied from composition-4
base-dist, only matching protected btop.js and btop.wasm replaced in
fixed and versioned session paths; no production staging or mutation.
The overlay retains the original manifest/version and is test-only,
not a protected production release candidate.

Refined source, final default-off C1/C2/F1/F2:
- direct PTY 12/12 each, unknown CPU/RSS/memory remain N/A,
  measured uptime, menu/mouse/resize/q/SIGINT and undersize burst PASS,
  no browser errors;
- real dock 800x600 lifecycle PASS 4/4, seven states each, no failures;
- frozen desktop canvas 1280x800 RGBA 0/0/0/0, exact same hashes as
  piece 1. No btop frozen pixel oracle (ref-aefc3ef has no btop).

Evidence .parity/kernel-counters-btop/collector-final-summary.json,
collector-final-artifacts.sha256, collector-final-www,
collector-final-protected, *-collector-final-pty.log,
*-collector-final-dock/report.json, *-rgba.log. Positive flag-on
provider matrix remains BLOCKED: np3 has not published the completed
measured provider site with instrumented canonical runtime and
BusyBox factory. The preliminary held WASM probe is not a production
provider and cannot prove btop's actual guest counters. Prepared a
private protected overlay script for the held site, including fresh
native version and immutable checks; not yet exercised on that site.
No fake measurements, no release staging, default-on, push or deploy.

### Composition 6 instrumented runtime relink

Coordinator GO mcp-20261127T054840-3c0d05, 2026-11-27 05:48Z,
0.2G disk / 4G RAM / 5min, serial after np3's 21-factory relink.
Parent 1235da33. Remove --wrap=main for btop's PROXY_TO_PTHREAD
factory; keep --wrap=pthread_create and the canonical live CPU
object. The provider's receiveInstance direct-export workaround
owns the non-proxy main path.

Clean build from pinned btop source with BTOP_RUNTIME_OBJECTS set to
/home/dev/src/vibeos/.claude/worktrees/c-kernel-005765/.parity/browser-counters/relink/obj.
No replacement or independently compiled kernel runtime objects.
Published ../runtime.sha256 SHA256:
4e3b74c85f44c05afdd386f6cf329a3a36c2209f7162e33ec84d9b8f7ebe87d3.
Every listed object verified before and after linking; manifest and
verification output unchanged. Relevant hashes:
vibeos-cpu-live.o d7853ab6322f1b6cd23d5bf134e9335bc15af5bfb5d6d1733325db4c79cb67fc
vibeos-cpu.o 444ad29be38e8558e945edb95ee65f6179a98f375f8df7e59ba713cc837b943a
vibeos-proc.o 39898a5dfd1ec7b56e72d9cb1187ba1184ead5905d5095c90885db04f8f109de.

Raw matching artifact pair in .parity/kernel-counters-btop/comp6/www:
btop.wasm (2457311 bytes)
468ff554a9082fe1ddaa17802b29c03b3b32f95ef45158abf2973f8d562ad51b
btop.js
e63d2655b61cbab6c0b1e6d435097442c35e5a8f015d89da367bbf1c9e8def42.
WebAssembly.validate PASS. Exports __main_argc_argv,
vibeos_cpu_live_main_enter, vibeos_cpu_live_main_leave and
_emscripten_proxy_main present. Build trace confirms canonical
live object and pthread_create wrap, no main wrap.
Evidence: comp6/build.log, artifacts.sha256,
runtime-manifest-{before,after}.sha256, runtime-{before,after}.log.

No browser run or staging in this worktree per coordinator ruling.
Composition 6 (main-integration-2) owns protected staging and the
actual opt-in four-cell positive gate plus default-off exact RGBA.
Prior legacy-runtime test results are not re-attributed to this
instrumented binary. No push or deploy.
