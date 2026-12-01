# fastfetch 2.71.0 JS port

Upstream: fastfetch-2.71.0 with
wasm/xfce/fastfetch-wasm/patches/fastfetch-2.71.0-vibeos.patch, configured
as wasm/xfce/fastfetch-wasm/build-fastfetch-wasm.sh builds the session's
fastfetch.wasm (Emscripten, musl, -D__linux__, every optional library off).

The port is a line by line translation on byte strings: fastfetch.c, the
general, display and logo options, printing, format, jsonconfig,
commandoption, yyjson (reader, writer, number writer), musl printf and stdio
buffering, the 547 builtin logos, help.json, and all 76 modules of
src/modules with the Linux detection code the wasm build compiles. Module
metadata, the registry, help text and logo table are generated from the
upstream sources (tools/). port.ts is the CLI descriptor: the session
kernel's process scope (PlatformServices.system, the PID-bound file view,
the launcher's kernel capture, xfconf) answers every libc call the wasm
program makes, through the Guest interface in guest.ts.

Default on since 2026-12-01 (src/vgtk/platform/nativeDefaults.ts);
native-fastfetch=0 runs fastfetch.wasm again.

## Guest answers that are facts of the session libc, not of a file

| Call | Answer | Why |
| --- | --- | --- |
| get_nprocs_conf, get_nprocs | navigator.hardwareConcurrency | emscripten_num_logical_cores () |
| sysconf (_SC_CLK_TCK) | 100 | musl src/conf/sysconf.c |
| socket (AF_NETLINK) | fails | the session kernel has no netlink family: getifaddrs (), if_nameindex () fail |
| TCP connect, send, recv | connect succeeds, recv returns 0 | fastfetch.wasm reports "Empty server response received" (PublicIp, Weather) |
| open of /dev/video*, /dev/mem, /dev/i2c-*, /dev/dri/card* | the stat errno | no such nodes in the session; an existing node stops the port (no ioctl, pread or mmap in Guest) |
| connect (AF_UNIX) to the PulseAudio socket | fails when the path is absent | an existing path stops the port |

## Verification

Replay of real fastfetch.wasm runs (tests/replay-guest.mjs over the
captures of tests/oracle-page.mjs: every opened file, directory listing,
link, statvfs reply and clock sample of each run), both browsers:

| Capture | Exact |
| --- | --- |
| positive (default structure, GPU, terminal font) | 44/44 |
| flags | 46/46 |
| modules (every format argument of 19 modules) | 4/4 |
| expanded | 30/30 |
| help, help_b, help2 | 160/160, 70/70, 140/140 |
| help3 | 104/112 |
| errs1, errs1_b, errs2 | 160/160, 30/30, 144/144 |
| colors | 152/156 |
| units | 136/136 |
| logos (--print-logos) | 4/4 |
| survey (every module, text and JSON) | 254/300 |
| survey2 (recapture of the broken survey runs) | 40/42 |

Replay residuals that the captures cannot answer, not port differences:
40 Chromium survey runs are broken captures (exit 1, no output, no inputs;
survey2 recaptured them); CPUUsage needs two different /proc/stat reads
and the capture holds one; Wallpaper reads xfconf
xfconf_channel_get_properties, which the capture did not record; help3
list-config-paths, list-data-paths and list-presets list home and root
image directories the capture did not record; colors stat and stat-num
print CLOCK_MONOTONIC differences the capture did not record.

The live differential (tests/compare-behavior.mjs, cases in
tests/live-cases.mjs) runs fastfetch.wasm and the port back to back in one
session page of a built dist and compares stdout, stderr and the wait
status byte for byte. Run it through the shared slots:

```sh
node src/xfce/fastfetch/tests/build.mjs
node --test src/xfce/fastfetch/tests/cli-wire.test.cjs
node src/xfce/fastfetch/tests/replay-guest.mjs -positive
flock /home/dev/.cache/vibeos-coord/heavy.lock /home/dev/.cache/vibeos-coord/slot browser env -u DISPLAY FF_BROWSER=Chromium node src/xfce/fastfetch/tests/compare-behavior.mjs
```

## Known differences

- Memory: /proc/meminfo of the session kernel sums the heap limit and the
  allocation of every live wasm process (kernel-proc.mjs meminfoText), so
  fastfetch.wasm counts its own 2 GiB limit and 64 MiB heap and the JS
  port, which is no wasm process, does not. The port prints what the
  kernel answers it. Accepted by vida on 2026-12-01 as a named, deferred
  parity residual for the default-on flip (function over pixels): the
  Memory line and every Memory format argument read real kernel memory.
  Closing it needs a session-www kernel change that counts a JS CLI
  process like the wasm program it replaces.
- Processes and Top, of the same kind: fastfetch.wasm runs with its own
  pthreads and has a /proc/PID/statm, so Processes counts its threads (4 to
  8 more than the port's single-threaded process) and Top lists fastfetch
  itself; the port's process has no statm and Top skips it.
- Top's CPU percentages are rates over each run's own sampling window, and
  Top orders its list by them; Uptime, DateTime and --stat timings read the
  clock at another moment. The live differential names these residuals
  (memory, self, sampling, clock, pid) and never counts them as matches.
  vida accepted "self" and "sampling" for the default-on flip on
  2026-12-01, as she accepted Memory.
