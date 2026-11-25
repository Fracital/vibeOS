# Upstream GTK 3 Broadway display in the browser

Status: **working in Chromium on 2026-11-22.** Real GTK 3.24.53 applications
initialize their GdkDisplay, render Adwaita-themed windows with client-side
decorations and Pango text, run an unmodified `gtk_main ()` that sleeps until
a GLib timeout or input is due, and receive keyboard, pointer, maximize,
viewport resize and close input inside a browser page. One display serves
several separately loaded wasm modules: broadwayd in the page, every GTK
application in its own Web Worker, focus and keyboard routed by broadwayd as
on a desktop. This resolves the display blocker recorded at the end of
[`XFCE_GTK3_BROADWAY.md`](XFCE_GTK3_BROADWAY.md). It is a display, input and
main loop layer: no XFCE program runs on it yet.

## What runs, and what is ours

| Piece | Source | Changed? |
| --- | --- | --- |
| GTK 3 widgets, theme, layout, GDK Broadway client (`libgtk-3.a`, `libgdk-3.a`) | upstream GTK 3.24.53 | no, archives from `build-gtk3-broadway.sh` |
| GLib main loop (`gtk_main ()`, `g_main_loop_run ()`, timeouts) | upstream GLib | no; the host installs a poll function through public API |
| `gdkbroadway-server.c` (GDK side of the wire protocol) | upstream | narrow `__EMSCRIPTEN__` patch |
| `broadwayd.c`, `broadway-server.c` (display daemon, HTTP and WebSocket server) | upstream | narrow `__EMSCRIPTEN__` patch |
| `broadway-output.c`, `broadway-buffer.c` (frame encoding, diffing) | upstream | no |
| `broadway.js`, `rawinflate.min.js` (browser renderer and input) | upstream | no, SHA-256 pinned and served as is |
| `broadway-wasm-host.c` (streams, shared memory, poll function; three roles) | vibeOS | new |
| `www/broadway-socket.js` (WebSocket-compatible byte stream for broadway.js) | vibeOS | new |
| `www/broadway-host.js`, `www/index.html` (single module page, Asyncify sleep) | vibeOS | new |
| `www/broadway-split.js`, `www/split.html`, `www/gtk-client-worker.js` (one daemon, many client modules) | vibeOS | new |
| `gtk-broadway-demo.c` (test application, ends in `gtk_main ()`) | vibeOS | new, plain GTK API |

Broadway's design is a GDK client talking to `broadwayd` over a socket, with
window pixels passed through POSIX shared memory, and `broadwayd` talking to
`broadway.js` over HTTP plus a WebSocket. The port keeps all three protocols
and replaces only the operating system services under them. The host is
compiled in one of three roles (`-DBROADWAY_WASM_ROLE`):

| Role | Module | Runs on | Contains |
| --- | --- | --- | --- |
| `ALL` (0) | `gtk-broadway.wasm` | browser main thread (`index.html`) | GDK client, broadwayd, application |
| `CLIENT` (1) | `gtk-client.wasm` | one Web Worker per application (`split.html`) | GDK client, application |
| `DAEMON` (2) | `broadwayd.wasm` | browser main thread (`split.html`) | broadwayd only, no GTK |

### Wire protocol, both layouts

1. **Client to daemon.** The `:wasm` display name makes GDK call
   `broadway_wasm_client_stream ()` instead of `g_socket_client_connect ()`;
   it returns a `GSimpleIOStream` over two `pipe ()` pairs, and the unchanged
   Broadway request/reply structs travel over it. In `ALL` the daemon end goes
   straight to broadwayd's own `incoming_client ()`. In `CLIENT` and `DAEMON`
   the far ends of the pipes are bridged by the page (below).
2. **Browser to daemon.** `broadway-socket.js` installs a `WebSocket`
   replacement for `broadway.js`. It writes a genuine HTTP `GET /socket`
   upgrade with a random `Sec-WebSocket-Key`, checks broadwayd's
   `Sec-WebSocket-Accept` with SHA-1, masks every client frame and unframes
   the server's binary frames. broadwayd's own HTTP and RFC 6455 parser reads
   all of it, through `broadway_server_wasm_accept_browser ()`, the non-TLS
   body of upstream `handle_incoming_connection ()`.
3. **Daemon main context.** broadwayd owns a separate `GMainContext`; its
   idle and source attachments are redirected to it. broadwayd has no
   timeouts, so it only runs when bytes arrive: `broadway_wasm_pump_daemon ()`
   iterates that context without blocking.

### Main loop: unmodified `gtk_main ()`

When GDK opens the display, the host calls
`g_main_context_set_poll_func (g_main_context_default (), broadway_wasm_poll)`.
GLib keeps computing the poll timeout from its own sources, so
`g_timeout_add ()` and `g_timeout_add_seconds ()` keep their schedule.
`broadway_wasm_poll ()` moves the Broadway stream (pumps the in-process daemon,
or flushes and reads the worker stream), probes the file descriptors with a
zero timeout, and if nothing is ready sleeps until the GLib timeout, a byte
from the display, or a wakeup, then probes again:

- **Browser main thread (`ALL`): Asyncify.** The sleep is an
  `EM_ASYNC_JS` import; the whole wasm stack unwinds to the browser event
  loop and is rewound when `broadway-host.js` resolves it (timer, or
  `wake ()` after every browser message). Only the chain from `main ()` to
  the poll function is instrumented (`ASYNCIFY_ONLY`: `main`, `gtk_main`,
  `g_main_loop_run`, `g_main_context_iteration`,
  `g_main_context_iterate_unlocked`, `broadway_wasm_poll` and its
  `byn$fpcast-emu$` thunk). The sleep is capped at 500 ms so a GLib worker
  thread that wakes the context (a pipe write proxied to the main thread,
  which Asyncify cannot observe) is seen within half a second, and a client
  that never runs out of work yields every 50 ms so the page keeps painting.
  After `wake ()` resumes GTK, a `setTimeout (0)` pumps the daemon once more,
  so requests sent just before `main ()` returns (the destroyed window) still
  reach the browser.
- **Worker (`CLIENT`): `emscripten_futex_wait`.** A worker may block, so the
  poll function waits on the sequence word of the daemon-to-client ring (see
  below) with the GLib timeout. The page's `Atomics.notify` wakes it on
  input; emscripten wakes it to serve calls other threads proxy to it.

JSPI would avoid Asyncify, but emscripten 7.0.1 rejects `-sJSPI` together
with pthreads and `-sEMULATE_FUNCTION_POINTER_CASTS` (`DYNCALLS cannot be used
with JSPI`, from the pthread entry point in `libpthread.js`), and this module
needs both (see "Optimized link").

Two `poll ()` details matter, both handled by a `poll ()` definition in the
host that replaces libc's at link time:

- With Asyncify, emscripten's `poll ()` with a nonzero timeout is itself a
  suspending import, and GLib calls it from uninstrumented frames
  (`g_unix_output_stream_write ()` polls with -1 before every write). On the
  browser main thread every `poll ()` other than the one in the poll function
  is therefore a nonblocking probe, as it was before Asyncify. Other threads
  keep libc's blocking poll, proxied to the main thread. An earlier version
  made every thread probe, and the GLib worker thread then spun at 110% CPU.
- In a client worker, a blocking `poll ()` from another thread (GLib's
  worker thread `glib_worker_main`) is proxied to the module's main thread,
  and emscripten completes it asynchronously, which needs that worker's event
  loop. While `gtk_main ()` sleeps in `emscripten_futex_wait` that loop never
  runs, so such a thread would hang forever. In `CLIENT` other threads probe
  (a synchronous proxied call, which the sleeping main thread does serve) and
  back off from 1 ms to 250 ms between probes. In a vibeOS session process
  the wait between probes is on the process's change word
  (`vibeos_proc_change_wait ()`), which every write, close and inbox frame
  advances, so it ends as soon as data arrives (docs/VIBEOS_SESSION.md).

### One display, several modules (`split.html`)

```text
page, main thread                                    worker A (one per application)
  broadway.js                                          gtk-client.wasm, main () in gtk_main ()
     ^  RFC 6455 bytes (broadway-socket.js)               |  ^
     v                                                    |  |
  broadwayd.wasm (DAEMON) <-- postMessage: requests ------+  |
     client stream A, B: pipe pairs                          |
     <-- postMessage: surface name + address (shm) ----------+
     --> ring in A's shared memory + Atomics.notify ---------+  events, replies
  broadway-split.js copies A's surface into broadwayd at every UPDATE
```

- **broadwayd in the page.** `broadwayd.wasm` is linked from the same
  patched daemon objects as the single module, without GTK. It is event
  driven: a client message or a browser message is written into the matching
  pipe, the daemon context is pumped, and every output pipe is drained.
  The output pipes are drained only after the pump returns, so the DAEMON
  role has its own `poll ()` (in `broadway-wasm-host.c`): on the main
  thread it reports the write end of every blocking pipe writable.
  `g_unix_output_stream_write ()` polls for `POLLOUT` before each write,
  and Emscripten's pipe stops reporting it above 64 KiB minus `PIPE_BUF`
  queued. Without the override, one dispatch that queued more than that for
  one reader spun in `poll ()` forever with the page frozen. The frozen
  pages were in that loop writing the stacking reply to the vibeOS window
  manager's registry stream; `WATCH_TOPLEVELS` answers every listed
  toplevel with its info and an icon of up to 64x64, then the stacking,
  all in one dispatch. A blocking write to an
  Emscripten pipe never waits, so the write after the poll completes.
- **Each application in a worker.** `gtk-client-worker.js` loads
  `gtk-client.wasm` and runs its `main ()` with its own argv and environment.
  `main ()` blocks in `gtk_main ()`; the factory promise resolves only when
  `main ()` returns, and the worker then reports `exit`. The proof runs two
  instances (`--name A`, `--name B`) of one client binary in two workers,
  each with its own linear memory, like two processes of one program; the
  daemon is a separately built module.
- **Client to daemon bytes.** In the worker, `broadway_wasm_poll ()` and the
  GDK reply wait read what GDK wrote and `postMessage` it (transferred).
- **Daemon to client bytes.** A 1 MiB single producer, single consumer ring
  (`BroadwayWasmRing`: `seq`, `head`, `tail`, `closed`, `cap`, data) lives in
  the client's own linear memory, which is a `SharedArrayBuffer` because the
  module uses pthreads. The client posts its `WebAssembly.Memory` and the
  ring address once. The page copies bytes in, advances `head` with
  `Atomics.store`, increments `seq` and calls `Atomics.notify`; the client
  advances `tail`. A full ring is retried every 2 ms. End of stream from
  broadwayd sets `closed`, and GDK sees end of file.
- **GDK reply waits.** GDK blocks for replies (sync, grabs, new window ids).
  In `CLIENT` the patched `read_some_input_blocking ()` calls
  `broadway_wasm_pump_daemon ()`, which flushes and then waits on the ring
  with `emscripten_futex_wait`, so a real block replaces the in-process pump.
- **Window pixels.** GDK renders into `broadway_wasm_shm_create ()` memory in
  its own linear memory and publishes the surface name and address to the
  page (`shm` message, ordered before the stream bytes that name it on the
  same port). broadwayd maps a surface with `broadway_wasm_shm_open ()`,
  which allocates a local region and copies the client's bytes from the
  client's shared memory (`shmSource ()` in `broadway-split.js`). broadwayd
  caches that mapping by name and reads it again at every later update, so
  the host refreshes the copy before each `BROADWAY_REQUEST_UPDATE` that names
  it: `daemon_client_scan ()` walks the request framing (every request starts
  with its size) of the bytes the page is about to write into broadwayd's
  pipe. **Why the copy is never stale or torn:** GDK sends `UPDATE` from
  `update_dirty_windows_and_sync ()` in `gdkwindow-broadway.c` and then
  blocks in `gdk_display_sync ()` until broadwayd answers the sync, which it
  does only after processing the `UPDATE` (requests are handled in order).
  Upstream relies on exactly this ("We sync here to ensure all references to
  the impl->surface memory is done, as we may later paint new data in
  them"). So between the client posting the `UPDATE` and broadwayd reading
  the surface, the client cannot paint it; the pixels the page copies are
  the pixels broadwayd would have read through a real shared mapping. The
  surface also cannot be freed in that interval, and a freed surface's
  `shmforget` arrives after the last `UPDATE` that names it. Name collisions
  between modules (28 random characters) are reported as a `FAIL`.
- **Lifecycle.** When a client's `main ()` returns, the page closes that
  client's stream into broadwayd; broadwayd sees end of file and destroys
  that client's windows, exactly as when a process dies, and the worker is
  terminated. Focus, stacking and keyboard routing across clients are
  broadwayd's own: a click focuses the window under it, and key events go to
  the focused window's client.

`split.html?apps=A:40:40,B:470:80` (the default) chooses names and initial
positions; `?gdk_debug=events` reaches GDK in every module.

### Installable host, several streams per client, pipe mode

Other programs link the host like a library.
`build-broadway-wasm.sh` installs the patched GDK Broadway objects and
`broadway-wasm-host.c`, compiled once per role, as static archives with one
pkg-config file each under `.parity/broadway-wasm/prefix`:

| `.pc` | Archive | `role` variable | Requires |
| --- | --- | --- | --- |
| `vibeos-broadway-wasm-client` | `libvibeos-broadway-wasm-client.a` | `client` | `gdk-3.0 >= 3.24.53`, `gio-unix-2.0` |
| `vibeos-broadway-wasm-all` | `libvibeos-broadway-wasm-all.a` | `all` | `gdk-3.0 >= 3.24.53`, `gio-unix-2.0`, `cairo` |
| `vibeos-broadway-wasm-daemon` | `libvibeos-broadway-wasm-daemon.a` | `daemon` | `gio-unix-2.0`, `cairo` |

Each links `--whole-archive` (the patched GDK objects must replace GTK's
own, and the host's `poll ()` replaces libc's) and sets
`-DBROADWAY_WASM_ROLE`. The two GTK modules above are linked through these
files, and so is xfce4-panel (`docs/XFCE_PANEL_WASM.md`); a program that
links libxfce4windowing's Broadway backend resolves
`broadway_wasm_client_stream ()` and `broadway_wasm_pump_daemon ()` from the
client archive.

A CLIENT module may hold up to 8 streams to broadwayd (GDK's display
connection and, for example, libxfce4windowing's manager connection), each
a pipe pair in the module and a separate broadwayd client on the page. The
worker announces each one with `open`. Daemon to client bytes take one of
two paths, chosen when the first stream opens:

- **ring** (`gtk-client.wasm`, `gtk-client-worker.js`): `main ()` runs on
  the worker's own thread and sleeps there in `emscripten_futex_wait`. The
  page copies bytes into a ring per stream in the module's shared memory
  and bumps one doorbell word per module, which the sleeping thread waits
  on.
- **pipe** (programs linked with `-sPROXY_TO_PTHREAD`, such as
  xfce4-panel, `xfce-client-worker.js`): `main ()` runs on a pthread, so the
  worker's own thread is free. The page posts `deliver` to the worker,
  which writes the bytes into the stream's pipe with the exported
  `broadway_wasm_client_deliver ()`. GLib's ordinary blocking `poll ()`
  then wakes as for a socket, as do D-Bus and every other descriptor, so
  pipe mode needs no probing or backoff.

In both roles the host's `poll ()` passes only the entries with a
descriptor of 0 or more to the syscall. POSIX says a negative `fd` is
ignored and its `revents` is 0, but Emscripten's `__syscall_poll` answers
`POLLNVAL` for it, so a GLib main loop that disables a source by setting its
descriptor to -1 would wake at once on every iteration. The host compacts the
live entries (up to 128; more go to the syscall unfiltered), polls them and
copies `revents` back.

`xfce-client-worker.js` is generic: its start message names the module
script, factory, argv, environment and process name, it bridges D-Bus
connections as `MessageChannel` ports to the bus module (the
`dbus-wasm-host.mjs` port protocol), and Emscripten's pthread workers are
started from the same file (`?script=<module>.js`).

### Upstream issues found on the way

- `broadwayd.c` `client_fill_cb ()` loops forever when the buffer ends in a
  partial request (`size > remaining` never advances). Batched pipe reads hit
  this; the patch adds the missing `break`.
- broadwayd stamps key events with the focused window when it *parses* them
  but moves focus on a button press when it *processes* it. A click and the
  keys typed right after it in one read go to the previous focus. The hosts
  therefore run the daemon after every browser write, so each message is
  parsed and processed on arrival, as separate socket reads usually are.
- Binaryen: `--post-emscripten` breaks `--fpcast-emu` (see below).
- broadway.js reports the browser's size (`d`) and installs its resize
  handler only in `start ()`, which `handleCommands ()` calls when broadwayd
  first draws. Until then broadwayd tells each new client the default
  1024x768, and GDK's `_gdk_broadway_screen_size_changed ()` returns early
  for an unchanged size, so the client's monitor stays 0x0. A first client
  that maps nothing while it has no monitor never gets out of that:
  xfce4-panel started by xfce4-session logs `monitor (null) not found,
  hiding window` and never draws (on the panel page a GTK demo window drew
  first, which hid the issue). `broadway-socket.js` therefore does on
  `open` what the first command does: it calls upstream's `start ()` and
  sets `active`, and logs `vibeos-host: browser size WxH sent to
  broadwayd`. broadway.js itself is unchanged. Pages that copy
  `broadway-socket.js` from `wasm/xfce/broadway-wasm/www` pick this up at
  their next staging.

## Build and test

```sh
cd /home/dev/src/vibeos
bash wasm/xfce/build-gtk3-broadway.sh            # once, core GTK archives
bash wasm/xfce/broadway-wasm/build-broadway-wasm.sh
node wasm/xfce/broadway-wasm/smoke-broadway-browser.mjs
```

The build prints:

```text
PASS patched upstream Broadway client, server and daemon into /home/dev/src/vibeos/.parity/broadway-wasm/src
PASS installed libvibeos-broadway-wasm-{client,all,daemon}.a and their .pc files into /home/dev/src/vibeos/.parity/broadway-wasm/prefix
PASS linked single module gtk-broadway.wasm (client + broadwayd) in 17 s, 20795464 bytes, -O2 15874144 bytes
PASS linked client module gtk-client.wasm (GDK client, one per worker) in 14 s, 17422779 bytes, -O2 13158974 bytes
PASS linked daemon module broadwayd.wasm (upstream broadwayd, no GTK) in 5 s, 5095812 bytes, -O2 4268398 bytes
PASS linked upstream GTK 3.24.53 client and broadwayd into /home/dev/src/vibeos/.parity/broadway-wasm/www (single, client and daemon modules)
```

The smoke serves `.parity/broadway-wasm/www` with
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp` (the modules use pthread shared
memory), starts its **own** headless Playwright Chromium on CDP port 9411
(`BROADWAY_CDP_PORT`, `VIBEOS_CHROME`), and drives trusted CDP input. Phase 1
loads `index.html` (single module), phase 2 `split.html` (daemon module and
two client workers); `--only=single` or `--only=split` runs one. `--keep`
leaves the page served for manual use; otherwise the smoke stops Chromium and deletes its scratch profile. `BROADWAY_QUERY='?gdk_debug=events'`
forwards `GDK_DEBUG`/`GTK_DEBUG`. Idle CPU is the renderer process CPU time
from `SystemInfo.getProcessInfo` (page, workers and their pthreads). V8
recompiles hot wasm functions with TurboFan in background threads in bursts
for a while after load, also while idle (none appear with
`--js-flags=--no-wasm-tier-up`), so up to three 3 s windows are measured and
the quietest counts; a spinning loop could not produce one quiet window.
Result, stable over repeated runs:

```text
PASS gtk_init_check opened GdkDisplay ":wasm" in Chromium (371 ms)
PASS upstream broadway.js completed a real RFC 6455 handshake with upstream broadwayd
PASS GTK toplevel rendered as browser surface [{"x":14,"y":17,"w":412,"h":289,"visible":true}]
PASS surface contains 325 distinct sampled colors from GTK rendering
PASS configure-event delivered 412x289
PASS idle: renderer CPU 1.00% over 3 s (30 ms, window 1), 9 gtk_main poll calls
PASS GLib g_timeout_add_seconds (1) fired on schedule inside gtk_main (): last intervals 999, 1001 ms
PASS keyboard: GtkEntry text "vibe" from 4 GDK key presses, focus-in 1
PASS pointer: GtkButton clicked 2 times through browser mouse events
PASS CSD maximize button resized the toplevel to 900x600
PASS browser viewport resize reached GTK: maximized window now 700x480
PASS CSD close button: delete-event destroyed the GtkWindow and broadwayd removed its browser surface
PASS clean quit: gtk_main_quit () returned from gtk_main (), main () ended, no poll calls in the next second (total 184 calls, 78 sleeps)
PASS no uncaught page errors, no GTK/GDK/GLib criticals, no host failures
PASS split: broadwayd.wasm on the page and 2 gtk-client.wasm instances in 2 workers, 3 separate linear memories, both clients connected (317 ms)
PASS split: one broadway.js page shows both clients' toplevels [{"x":14,"y":17,"w":412,"h":289},{"x":444,"y":57,"w":412,"h":289}]
PASS split: clicks moved focus A -> B -> A (focus-in A 2, B 1); keys went only to the focused module: A "aa" then "c" (3 keys), B "bb" (2 keys)
PASS split idle: renderer CPU 2.00% over 3 s (60 ms, window 1) with broadwayd and two gtk_main () loops asleep in Atomics.wait
PASS split: both workers' g_timeout_add_seconds (1) on schedule: A 1001, 999, 1000 ms, B 1000, 1001, 1000 ms
PASS split: closing B ran gtk_main_quit (), B's main () returned and its worker ended, broadwayd removed only B's surface; A still takes keys ("cd") and ticks
PASS split: no uncaught page errors, no GTK/GDK/GLib criticals, no host failures
PASS 21 checks
```

The idle CPU includes one clock label repaint per second per application
(the demo's `g_timeout_add_seconds (1)` updates a label, which sends a frame
through broadwayd and broadway.js). GtkEntry selects its text when its window
regains focus, so the `c` typed after returning to A replaces `aa`.

Screenshots land in `.parity/broadway-wasm/screenshots/` and the module logs
in `.parity/broadway-wasm/browser-log.txt` and `browser-log-split.txt`.

Build paths: `build-broadway-wasm.sh` compiles the patched sources in
`.parity/broadway-wasm/src` with `-ffile-prefix-map` for the checkout (as
`$repo` and as its resolved path), so `__FILE__` in GLib's assertion
messages is `broadway-wasm/src/gdkwindow-broadway.c`, not an absolute path,
and GTK below it is configured for `/usr` (since 2026-11-25;
`docs/NATIVE_INTEGRATION.md`, "Build machine paths in the modules").

## Optimized link

Before this change every module was linked at `-O0`: Binaryen `-O2` after
`--fpcast-emu` failed validation in libpng (`png_create_png_struct`, call to
`byn$fpcast-emu$png_set_error_fn`: `call* param number must match`).

**Cause.** Bisecting the passes emcc runs (`--fpcast-emu --strip-target-features
--post-emscripten -O2 ...`) on the raw link output shows that `--fpcast-emu`
plus `-O2` validates, and adding `--post-emscripten` breaks it (first error
then in cairo, `_cairo_boxes_intersect` calling
`byn$fpcast-emu$sweep_line_init`). Emscripten's JavaScript setjmp/longjmp
routes calls inside a function that calls `setjmp ()` through `invoke_*`
imports; PostEmscripten turns an `invoke_*` of a table entry that cannot throw
back into a direct call, but `--fpcast-emu` has already replaced that table
entry with a thunk taking the emulated 16 or 20 `i64` parameters, so the
direct call has the original argument count. Reduced test case (15 lines):

```c
#include <setjmp.h>
#include <stdio.h>
struct ctx { void *p; int a, b; };
static jmp_buf env;
static struct ctx g;
__attribute__((noinline)) void set_handler(struct ctx *c, int a, int b) { c->a = a; c->b = b; }
int main(int argc, char **argv) {
  if (setjmp(env)) return 1;
  set_handler(&g, argc, 2);
  printf("%d %d\n", g.a, g.b);
  return 0;
}
```

`emcc r.c -O2 -c -o r.o && emcc r.o -O2 -sEMULATE_FUNCTION_POINTER_CASTS=1`
fails with `[wasm-validator error in function 2] unexpected false: call*
param number must match`; without fpcast emulation it prints `1 2`.

**Fix in the build.** emcc links at `-O0`, so its Binaryen run is only
`--fpcast-emu` (plus Asyncify in the single module), and the build then runs
`wasm-opt -O2 -g` on each module itself, which is the `-O2` pipeline without
PostEmscripten (`BROADWAY_POST_OPT`, default `-O2`; empty to skip).
`BINARYEN_CORES` defaults to 4. Measured on this machine (median of 5
headless Chromium loads of `index.html`, `ready` = the demo's "ready" line,
first surface = first GTK canvas, maximize = CSD click to a 900x600 canvas):

| | `-O0` (before) | `-O2` (now) |
| --- | --- | --- |
| `gtk-broadway.wasm` | 20,789,067 B (gzip -9: 5,748,081) | 15,865,836 B (gzip -9 stripped: 4,587,693) |
| `gtk-client.wasm` | 17,419,343 B (5,056,537) | 13,153,497 B (4,130,747) |
| `broadwayd.wasm` | 5,093,802 B (1,703,021) | 4,266,249 B (1,392,656) |
| `ready` | 456 ms | 352 ms |
| first surface | 510 ms | 399 ms |
| maximize repaint | 26 ms | 24 ms |

The single module before Asyncify (the previous `-O0` build) was 17,535,584
bytes and reached `ready` in about 400 ms; Asyncify adds 3.2 MB at `-O0`,
almost all from `-sASSERTIONS=1` (Binaryen then checks every uninstrumented
import call for an unexpected unwind; with `-sASSERTIONS=0` the `-O0` single
module is 17,543,875 bytes). Names are kept
(`--profiling-funcs`, `-g`); `wasm-opt --strip-debug` saves another
1.0 MB per GTK module.

**Dropping fpcast emulation** would also unlock JSPI. A probe build of the
single module without `-sEMULATE_FUNCTION_POINTER_CASTS` traps during
`gtk_init ()` with `function signature mismatch` in `type_class_init_Wm`
(`g_type_class_ref` from `pango_cairo_font_map_new`): the
`G_DEFINE_TYPE` class init callback shape that `patch-gobject-wasm.py` and
`probe-pango-strict-abi.sh` already fix for GObject and Pango. Extending that
to GTK means rebuilding GLib, Pango, ATK, gdk-pixbuf, cairo-gobject, GDK and
GTK against the patched `gtype.h`, then fixing every signal handler that
takes fewer arguments than its marshaller passes: GTK 3.24.53 has 538
`G_DEFINE_*` uses and 1,137 `G_CALLBACK ()` sites in `gtk/` and `gdk/`. That
is a separate project and is not done here.

## Known limits, in priority order

1. **Nested main loops on the browser main thread.** In the single module
   only the outermost `gtk_main ()` can suspend (Asyncify instruments that
   chain only). A nested loop (`gtk_dialog_run ()`, a second `gtk_main ()`)
   is detected by its deeper stack pointer and polls without sleeping, which
   blocks the page until it ends; a warning is printed once. In a worker
   (`split.html`) nested loops block properly. Real XFCE programs should use
   the worker layout.
2. **Single module wakeups from threads** are seen within 500 ms (the sleep
   cap), and in a worker other threads' blocking `poll ()` calls are probes
   with up to 250 ms backoff: GLib worker context sources (GDBus, file
   monitors, child watches) react with that latency.
3. **Callback ABI.** Function pointer cast emulation is still required (see
   above), which rules out JSPI with this emscripten.
4. **Split layout scope.** Two instances of one client binary and
   xfce4-panel (with the D-Bus bus and xfconfd) are proven. Client modules
   are started by the page (`vibeosSpawn (name, argv)` or the panel page);
   these pages have no process launcher, so a GTK program cannot start
   another one yet (the xfce4-session port adds a process runtime in
   `wasm/xfce/session-wasm/proc/`). A ring that stays full is retried every
   2 ms.
5. `g_module_open ()` has no dynamic loader, so GTK logs two GModule
   criticals while probing for modules (`_gtk_module_has_mixed_deps ()`).
   Programs that link `wasm/xfce/self-dlsym/self-dlfcn.c` (xfce4-panel)
   get `dlopen (NULL)` and `dlsym ()` on themselves and do not log them.
   xfce4-panel's plugins are linked in statically
   (`docs/XFCE_PANEL_WASM.md`).
6. Only the Chromium path is tested. Firefox and WebKit, high-DPI scaling,
   IME and touch are untested. Clipboard and drag and drop between GTK and the
   page are not wired.
7. The pages are standalone under `.parity/`; they are not yet part of the
   vibeOS app, the `xfce-demo` asset loader or `npm run build`.
8. Pipe mode needs a module linked with `-sPROXY_TO_PTHREAD`; a module
   whose `main ()` runs on the worker thread uses the ring.
