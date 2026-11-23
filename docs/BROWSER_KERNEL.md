# vibeOS Browser Kernel and XFCE Terminal

Implemented November 21, 2026. This document describes the worker-based
runtime in the Astro desktop. It is a browser process manager and POSIX-like
userspace, not a Linux kernel. Running an actual Linux kernel with native XFCE4
is a separate migration target documented in `docs/NATIVE_XFCE.md`.

## Runtime and source files

| Area | Implementation |
| --- | --- |
| Worker process lifecycle and shared filesystem | `src/dom/kernel.ts` using `@nightnetwork/dusk@1.0.1` |
| Node-style browser host child process APIs | `src/dom/childProcess.ts` |
| Async host filesystem facade | `src/dom/fsPromises.ts` |
| Browser Git commands and Wisp transport | `src/dom/git.ts` using `isomorphic-git` and Nova |
| SSH over Wisp | `@nightnetwork/lunassh/dusk`, registered by `kernel.ts` |
| XFCE-style terminal UI and persistent Node REPL | `src/dom/terminal.ts` and `terminal.css` |
| Cursor speed and image size | `src/dom/mouse.ts`, `mouse.css` and desktop window dragging |
| Staged worker, shell and networking WASM | `tooling/stage-dusk.mjs` and ignored `public/dusk/` |

The runtime initializes lazily on first terminal use. It mounts a persistent
filesystem in the browser Origin Private File System (OPFS) and manages processes
in independent Web Workers, each with a PID and process-specific resources. The
shell starts in `/home/user/workspace`. Dusk includes a Node-compatible
SpiderMonkey worker runtime and standard userland commands such as `ls`,
`cat`, `find`, `grep`, `sed`, `awk`, `curl`, `node`, `npm`,
`python` and `dsh`.

### Persistent filesystem: root cause and replacement backend

Under File Manager, Directory Menu and Trash workloads, Dusk 1.0.1's TFS
backend reported `ENOENT` for files and for `/.dusk-metadata.json` that
existed, and the browser logged unhandled `NotFoundError` and
`NotReadableError` from the TFS chunk. Earlier staging patches retried
those reads and serialized the `.TFS_STORE` writer. They hid symptoms; the
root cause was elsewhere:

- Chromium OPFS gives no isolation between a reader and a concurrent
  `createWritable().close()`. A reader in that window sees
  `NotFoundError`, `NotReadableError` or a torn file.
- Dusk's TFS backend took its mutation lock only for writes. File reads,
  `exists()` and the metadata read ran unlocked, and `exists()` mapped any
  transient error to `false`.
- `stat()` rewrote the metadata file on every call, so plain reads were
  also writers.
- TFS rewrote `/.TFS_STORE` from fire-and-forget promises that nothing
  awaited or serialized, and a failed read could replace the store with
  an empty one.

`src/dom/guestFs.ts` replaces TFS as the persistent mount:

- Every operation holds an origin-wide readers-writer Web Lock
  (`navigator.locks`, shared for reads, exclusive for mutations), so no
  reader can overlap a writable commit in any tab or worker of the origin.
- All inode metadata (mode, owner, times, symlink targets) lives in one
  journal, `.vibeos-inodes.json`, rewritten only under the exclusive lock.
  A generation token in `.vibeos-inodes.gen` is replaced first, so a
  context that crashed between the two writes makes every other context
  reload instead of keeping a stale cache.
- `stat` and `exists` never write. Only `ENOENT` and `ENOTDIR` mean
  "missing"; any other error propagates.
- Writes go through `createWritable()`, which commits on `close()` and
  discards on `abort()`, so a reload or tab close mid-write leaves the
  previous or the new contents, never a mix.
- `QuotaExceededError` maps to `ENOSPC` and leaves the old file intact. An
  optional byte cap is enforced before writing.
- Appends (`O_APPEND`, Node `appendFile`, shell `>>`) read and rewrite under
  one exclusive lock, so concurrent appenders do not lose data.
- On first use the old `.dusk-metadata.json` directory times are imported.
  Files are left in place, so existing user data is kept.

`tooling/patch-dusk-backend.mjs` is the only staging change to `duskjs.js`.
It checks the exact upstream SHA-256 and lets `bootRepl` accept an
`FSBackend` object as `options.fs`; the `"tfs"` and `"memory"` string
choices are unchanged. Unknown upstream bundles fail closed. The previous
`patch-dusk-tfs.mjs` and `patch-dusk-tfs-store.mjs` retry patches are
removed.

Tests:

- `node tooling/smoke-dusk-fs-patch.mjs` runs in `npm run check` and
  verifies the staged patch and its fail-closed behavior.
- `node --experimental-websocket tooling/smoke-guest-fs.mjs` runs in
  Chromium:
  - three tabs with eight workers each run without `ENOENT`, `EIO` or torn
    reads, and hot `exists` and `stat` loops stay correct during rewrites;
  - the journal stays valid with no entries for removed paths;
  - tab close and reload during a 4 MiB rewrite leave a complete file, a
    valid journal and a released lock;
  - an interrupted generation publish forces a reload without losing
    metadata;
  - contents, modes, times and symlinks persist into a new browser
    context;
  - the size cap and a real `QuotaExceededError` report `ENOSPC` without
    partial files.
- `tooling/smoke-linux-compat.mjs` adds a `parallel-guest-writers` probe:
  six guest Node processes write private files and append to one shared
  log, and all 240 lines arrive.

### Guest VFS, signals and job control

`src/dom/guestVfs.ts` layers POSIX-like behavior over Dusk's mount table and
IPC:

- modes, ownership and umask, with permission checks for guest processes
  as uid 1000;
- symbolic links with loop detection;
- synthetic `/proc`, `/dev` and `/sys`;
- POSIX errors for writes into missing directories.

`src/dom/jobControl.ts` replaces Dusk's signal delivery:

- `SIGKILL` and default-fatal signals end a process with status `128+n`.
- Handlers installed with `process.on('SIG...')` run instead.
- `SIGSTOP`, `SIGTSTP` and `SIGCONT` hold and release the process's IPC.
- Interactive shells get foreground `^C` and `^Z`, `jobs`, `fg`, `bg` and
  `kill %n`.

`tooling/patch-dusk-path.mjs` pins these changes to the Dusk world chunk:

- **Metadata calls.** Node `fs` metadata calls (`chmod`, `chown`, `utimes`,
  `access` modes, `realpath`, `umask`) were silent no-ops; they now reach
  the VFS. `Stats` gains its real fields.
- **Paths and binary data.** Relative paths now resolve against
  `process.cwd()`. `readFileSync` and `writeFileSync` keep binary data and
  honor encodings. `appendFileSync` appends atomically in the kernel.
- **Signal listeners.** `process.on` now reports every signal listener, not
  only `SIGCHLD`.
- **Kernel eval.** The world's queue of kernel-dispatched code (timer
  callbacks, signal handlers) captures the real `eval` at startup. Before
  this, the eval proxy that just-bash installs during a dsh script
  rejected those callbacks in a worker, so `sleep` inside the shell never
  woke and signals were never dispatched. This was an upstream bug, not a
  vibeOS regression.

`kernel.ts` patches the dsh shell source at boot, and each marker must match
exactly once. The patches cover:

- IPC calls run in trusted scope;
- `$$` and `$PPID` hold real guest PIDs;
- in-process `node` follows `cd`;
- failed redirections print `bash: path: reason` and set status 1 instead of
  aborting the script;
- writes no longer create parent directories implicitly;
- `ls -l` shows real modes, owners and symlink arrows;
- `$?` reflects signal exits.

At least localhost or HTTPS, OPFS, SharedArrayBuffer and cross-origin isolation
are required. `public/_headers` sets COOP `same-origin` and COEP
`credentialless` for deployment. The Astro development and preview servers
also set these headers. Browsers and deployments that block cross-origin
isolation cannot start the runtime and receive an explicit error.

## Using the terminal

Applications > System > Terminal launches the POSIX-like Dusk shell.
Applications > System > JS Terminal launches an interactive Node REPL.
The first use starts the browser process manager and creates a worker process
for each shell or REPL tab. Both share the persistent filesystem.

The user interface follows the actual XFCE Terminal source:

https://github.com/xfce-mirror/xfce4-terminal/blob/master/terminal/terminal-window.c

It has the File, Edit, View, Terminal, Tabs and Help menus, GTK-like tabs,
middle-click close, tab drag/reorder, live tab detachment into separate
terminal windows, undo close, previous/next tab, search, copy/paste, select all,
save terminal contents, zoom and preferences. Each terminal window owns
its tabs. Detachment transfers the same running process, preserving the
screen output and PTY session. The toolbar is hidden by default; it can be
enabled through View or Preferences. There is no Files pane or bottom PID
status strip. Terminal content uses the available height.

Common shortcuts:

| Action | Shortcut |
| --- | --- |
| Open new tab | Ctrl+Shift+T |
| New terminal window | Ctrl+Shift+N |
| Close tab | Ctrl+Shift+W |
| Undo close tab | Ctrl+Shift+D |
| Previous or next tab | Ctrl+PageUp / Ctrl+PageDown |
| Move tab left or right | Ctrl+Shift+PageUp / Ctrl+Shift+PageDown |
| Focus numbered tab | Alt+1 through Alt+9 |
| Search | Ctrl+Shift+F |
| Rename active tab | Ctrl+Shift+S |
| Copy or paste | Ctrl+Shift+C / Ctrl+Shift+V |
| Zoom in, out, normal | Ctrl+Plus / Ctrl+Minus / Ctrl+0 |
| Toggle menu bar | F10 |
| Maximize or restore | F11 |

The Node REPL is backed by Dusk's `node:repl` implementation. Its persistent
worker input loop corrects a premature-exit issue in the packaged entry point.
It supplies interactive history, multiline input, Node-style inspection,
error formatting and `util.format`. Node processes support many `node:`
modules, including `node:fs/promises`, `node:util`, `node:stream`,
`node:crypto`, `node:path`, `node:events`, `node:net` and
`node:child_process`, subject to Dusk's implementation and browser
limitations. It is not the official Node binary or a complete Node API port.

## Async filesystem

Inside a guest Node program, use standard Node imports:

```js
import {readFile, writeFile, mkdir} from 'node:fs/promises';

await mkdir('/home/user/workspace/demo', {recursive: true});
await writeFile('/home/user/workspace/demo/hello.txt', 'vibeOS\n');
console.log(await readFile('/home/user/workspace/demo/hello.txt', 'utf8'));
```

The exact import form above was tested in an actual `.mjs` guest worker.
`require('node:fs/promises')` was also tested in CommonJS.

Browser host TypeScript modules can import from `./fsPromises`. That facade
implements tested read/write, append, copy, rename, mkdir, rm, stat/lstat,
readdir, file handles, truncate, directory iteration, watch, globs, vector
I/O and readable streams using the Dusk FSBackend.

`chmod`, `chown`, `lchown`, `utimes`, `symlink`, `readlink`, `realpath`,
`access` with `R_OK`/`W_OK`/`X_OK`, `statfs` (from
`navigator.storage.estimate()`) and `writeFile` with `mode` work and persist
through the guest VFS. Host callers act as root, except that `access()`
checks as the desktop user, uid 1000. Hard links, `lchmod` and `lutimes`
return `ENOSYS`. The glob syntax and watch event semantics are documented
compatible subsets, and not all overloads of Node's `fs/promises` are
supported. No API changes host operating-system files or permissions.

## Child processes

The browser host wrapper exports asynchronous APIs similar to
`node:child_process`:

```ts
import {spawn, exec, execFile, fork} from './childProcess';

const child = await spawn('/bin/cat');
const output = child.stdout.getReader();
await child.stdin.write(new TextEncoder().encode('hello\n'));
await child.stdin.close();
const chunk = await output.read();
console.log(new TextDecoder().decode(chunk.value));
console.log(await child.wait());

const result = await exec('printf hello | cat');
console.log(result.stdout);
```

The wrapper supports PID, arguments, stdin, stdout and stderr streams,
`spawn`/`exit`/`close`/`error` listeners, `once`/`off`, wait,
kill, AbortSignal, timeouts, maximum buffered output, `execFile`,
`exec`, and `fork` to execute another Node script in a worker.
An `exec`/`execFile` failure rejects with stdout, stderr and the code.
There are important differences from Node:

- All browser host spawns are async and return promises.
- `spawnSync` deliberately fails because blocking the desktop main thread
  would freeze the UI.
- `fork` currently starts a worker but has no Node IPC message channel;
  `child.send` reports `ERR_IPC_CHANNEL_CLOSED`.
- `kill(signal)` delivers any signal through the guest job control. Default
  dispositions and handlers follow Linux; a stopped worker is paused at its
  next kernel call, not preempted.
- Node's process permissions, native add-ons and unrestricted local network
  sockets are unavailable in a browser.

The user-provided Node source references used for this design are:
https://nodejs.org/api/child_process.html ,
https://nodejs.org/api/fs.html#promises-api and
https://github.com/nodejs/node/blob/main/lib/repl.js .

## Linux-like guest process commands

The current runtime is Dusk Web Workers, not a Linux kernel. Guest
commands ps, pgrep and kill expose real worker PIDs, PPIDs and process
groups. The virtual uname, id, hostname and groups commands report the
guest identity and do not inspect the host operating system.

The process tools in src/dom/processTools.ts support both shell invocation
and direct kernel.execFile calls using Dusk streaming host processes.
The structured kernel.processes() API returns guest process metadata
without leaking environment variables into that snapshot. This is not
a substitute for a multi-user security boundary.

Signals follow Linux defaults:

- `TERM`, `INT`, `HUP`, `USR1` and other fatal signals end an unhandled
  process with status `128+n`.
- Installed `process.on` handlers run instead.
- `SIGKILL` gives 137.
- `STOP` and `TSTP` show `T` in `ps` and `/proc/<pid>/status`, and `CONT`
  resumes.

A process that ignores a fatal signal without a handler is force-terminated
after one second, because a busy JavaScript loop cannot be interrupted any
other way. Consult `docs/LINUX_COMPAT_AUDIT.md` for the command-level audit
probes and `tooling/smoke-process-tools.mjs` for process creation, signal
and cleanup tests.

## Git, SSH, Wisp

`git` and `ssh` are registered as commands in the shell and exposed
through the browser process manager. `git init`, `git add`,
`git config`, `git commit`, `git status`, `git log` and branch
operations work on the OPFS filesystem. Public HTTPS `git clone`
was verified through the Wisp relay against
`https://github.com/octocat/Hello-World.git`; the temporary cloned repository
was removed after the test.

`git clone`, fetch, pull and push use `isomorphic-git` over Nova's HTTP
client and the configured Wisp relay. HTTPS credentials can be provided
through process environment variables `GIT_USERNAME` and `GIT_TOKEN`.
The implementation is not feature-complete compared with desktop Git;
unsupported subcommands report errors.

`ssh` uses the LunaSSH WASM transport over Wisp. The shell command is
registered, and the Terminal menu has a direct `Connect over SSH...`
action to create a dedicated interactive SSH session. The SSH adapter supports
known-host verification and a trust-on-first-use policy. Familiar `user@host`
syntax is translated into LunaSSH's `-l user host` arguments. A live
connection to `ssh.github.com:443` successfully completed its SSH handshake
with the ECDSA key fingerprint independently checked against GitHub's official
list: https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints .
GitHub then rejected authentication as expected because the test supplied no
credentials. Key management, credential lifetime and a successful authenticated
login remain to be verified before treating SSH as production-ready.

`curl` in the shell and the Node worker transport use
`wss://holywisp.fracit.al/`. A real network test fetched
`https://example.com/` with HTTP 200 through Wisp; direct
`kernel.execFile('/bin/curl', ...)` uses the shell command adapter
for correct streaming output.

## Verification

Serve with `npm run dev` on localhost, and start Chromium with remote
debugging port 9357. Run:

```sh
npm run check
node tooling/smoke-kernel.mjs
node tooling/smoke-kernel.mjs --network --git-remote
node tooling/smoke-kernel.mjs --ssh-network
node tooling/smoke-fs-promises.mjs
node tooling/smoke-network.mjs
VIBEOS_TEST_URL=http://127.0.0.1:4342/ node tooling/smoke-xfce-terminal.mjs
node tooling/smoke-xfce-settings.mjs
```

The terminal smoke checks live shell input/output, Git/SSH commands,
multitab reordering, detached live PTY, independent windows,
Node REPL formatting/exit, menu behavior and absence of the old
Files/status UI. It writes `xfce-terminal.png` to the directory named by
`VIBEOS_SCREENSHOT_DIR`, by default `vibeos-smoke-shots` in the OS temp dir.

The compiled static production application was also exercised using Astro
preview with COOP/COEP headers enabled. This test drives Git, SSH and Node
through the real terminal and uses no development-only TypeScript imports:

```sh
VIBEOS_TEST_URL=http://127.0.0.1:4343/ VIBEOS_SMOKE_PRODUCTION=1 node tooling/smoke-xfce-terminal.mjs
```

A separate network verification uses `VIBEOS_SMOKE_SSH_NETWORK=1` with
the same preview command. It completed GitHub's host-key verified SSH
handshake through Wisp using the production build and observed the expected
unauthenticated rejection. This verifies transport and host-key processing,
but does not establish a successful authenticated login.

The production build was tested with
`npx astro build --outDir /dev/shm/vibeos-kernel-final` followed by
`VIBEOS_DIST_ROOT=/dev/shm/vibeos-kernel-final node tooling/check-build.mjs`.
It contains 3,897 static files, all 3,815 original assets match SHA-256,
and its largest static asset is 11.12 MiB, under the Cloudflare Pages limit.

## REPL expression completeness compatibility

Dusk's Node REPL detects whether a line is complete with a bracket scanner
that does not tokenize regular expression literals. It previously treated
a syntactically valid expression such as `/import\(/.test("import(")`
as unfinished input and remained at the continuation prompt. vibeOS's
`/bin/vibe-repl` checks slash-containing input with JavaScript's parser
(without executing it), evaluates complete expressions normally, and lets
Dusk handle actually incomplete multiline statements and REPL dot commands.

The REPL also rewrites genuine dynamic `import(...)` tokens to the Dusk
loader's `__import__` bridge without rewriting occurrences in quoted strings,
template literal text, regular expressions, comments or object methods.
The external Chromium smoke `node tooling/smoke-repl-errors.mjs` covers
15 cases, including module imports, regular expressions, template strings,
concise error output without generated loader paths, history and `.exit`.
This is a browser worker compatibility adjustment, not a complete native
Node.js REPL parser or standard POSIX TTY.
