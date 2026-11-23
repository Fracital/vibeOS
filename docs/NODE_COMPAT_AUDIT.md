# Dusk Node.js builtin compatibility audit

## Scope and reproduction

This report records live Chromium guest-process observations on November 21,
2026, including a follow-up run after adding events and OPFS tests. It
checks the actual Dusk Node runtime in vibeOS, not Node on
the development host. This is sampled API and behavior coverage, not a
complete conformance certification.

With the existing Astro dev server on port 4342 and Chrome CDP on port
9357, run the command:

    node tooling/smoke-node-modules.mjs

Override VIBEOS_TEST_URL and VIBEOS_CDP_PORT to change the endpoints.
The smoke creates one disposable Chromium tab, loads vibeOS, and uses
kernel.execFile('/bin/node', ...) to run actual Dusk worker processes.
One process executes CommonJS require() tests through Node's -e mode.
A second process executes dynamic await import() tests from a temporary
.mjs file. That file has a unique name under /home/user/workspace and
is removed in a finally block. A second unique temporary test file is
written and read from a guest process through the persistent OPFS-backed
home mount, read back by the host filesystem, and removed in finally.
The CDP tab is also closed in finally.

The script prints each test result, the guest exit codes, actual
loader errors, and machine-readable NODE_COMPAT_RESULTS and
NODE_BEHAVIOR_RESULTS lines.

## Module availability and API samples

Both guest processes exited 0 with empty stderr. CommonJS require()
and dynamic ESM import() produced the same outcomes.

| Builtin | require() | import() | Tested capability |
| --- | --- | --- | --- |
| node:fs | Supported | Supported | readFileSync and promises.readFile are functions |
| node:fs/promises | Supported | Supported | readFile and stat are functions |
| node:path | **Partial** | **Partial** | resolve exists, but join returns an unnormalized path |
| node:os | Supported | Supported | platform and homedir are functions |
| node:util | Supported | Supported | format returns ok:42; inspect exists |
| node:events | Supported | Supported | EventEmitter and once functions exist |
| node:stream | Supported | Supported | Readable and Writable constructors exist |
| node:child_process | Supported | Supported | spawn and execFile are functions |
| node:not_a_real_builtin | Missing, expected | Missing, expected | Both loaders reject nonexistent module |

Supported here means only that the explicitly named probes passed.
It does not establish complete Node 20 or POSIX parity.

The node:path result shown above originally applied to the unmodified
Dusk 1.0.1 bundle. The staged compatibility patch described below now
passes the tested join() vectors through both loaders. The underlying
node_modules copy remains unchanged and still contains the defect.

### Confirmed node:path incompatibility

With a call to path.join('/home', 'user', '..', 'tmp'), the Dusk
guest returns /home/user/../tmp. Standard Node returns /home/tmp.
Dusk path.normalize('/home/user/../tmp') and
path.resolve('/home/user', '../tmp') both correctly return /home/tmp.
Both the require() and ESM import() probes found this discrepancy.
This could affect scripts that expect join() to normalize dot segments.

### Focused upstream implementation audit, November 21 follow-up

The installed Dusk browser bundle contains the actual implementation in
node_modules/@nightnetwork/dusk/lib/chunks/world-BkznAZzk.js, around
character offset 115000, in the nodePath object construction. The
implementation is equivalent to:

    join=(...paths)=>paths.filter(Boolean)
      .map((p,i)=>i===0?p.replace(/\/+$/,''):p.replace(/^\/+|\/+$/g,''))
      .join('/')

This concatenates path segments but never calls normalize(), so the
defect is in the Dusk module implementation rather than the vibeOS
kernel, OPFS backend, ESM loader or Node terminal. The adjacent
normalizePath2() and normalize() implementations do resolve dot
segments; resolve() calls normalize() and behaved correctly in the
previous smoke. Both require() and dynamic import() reach the same
faulty join() implementation.

The updated tooling/smoke-node-modules.mjs compares 13 join() calls in
real Chromium Dusk workers against the installed host Node's
path.posix.join(). Nine of 13 cases differ with both module loading
methods, four match:

| Input arguments | Native Node | Dusk |
| --- | --- | --- |
| '/home', 'user', '..', 'tmp' | /home/tmp | /home/user/../tmp |
| '/a', 'b', '.', 'c' | /a/b/c | /a/b/./c |
| '/a/', '//b//', 'c/' | /a/b/c/ | /a/b/c |
| '', '' | . | empty string |
| 'a', '..' | . | a/.. |
| 'a', '..', '..' | .. | a/../.. |
| '/a', '..', '..', 'b' | /b | /a/../../b |
| 'foo', 'bar', '../../baz' | baz | foo/bar/../../baz |
| './a', '../b' | b | ./a/../b |

Other probes with empty arguments, absolute following components and
straight joining happened to match. This does not establish support
for every POSIX path function.

The live guest API inventory additionally verifies that
node:path.join, normalize, resolve, relative and posix.join exist as
functions. node:path.win32.join and node:path.toNamespacedPath are
**unsupported or absent** in this version (both evaluate to
undefined), not merely untested. These two absent exports did not
affect the basic POSIX smoke checks.

### Staged compatibility patch, verified in Chromium

The first-party scripts tooling/patch-dusk-path.mjs and
tooling/stage-dusk.mjs implement a narrow staging-time patch for this
exact Dusk 1.0.1 world chunk. They do not edit or install npm packages
or modify the vibeOS kernel. The source comes directly from the
installed node_modules/@nightnetwork/dusk/lib/chunks/world-BkznAZzk.js.

The patch checks the expected source SHA-256 and exact original join()
function and its neighboring signature before making any changes to
the staged tree. An upstream change or duplicate signature causes an
error before staging begins. Only
public/dusk/chunks/world-BkznAZzk.js is rewritten after copying Dusk
to public/dusk. The patch also parses the JavaScript source embedded
inside Dusk's exported world string, since syntactically valid wrapper
code can still contain invalid guest JavaScript.

The replacement validates that every argument is a string, filters
empty segments, joins with '/', and invokes Dusk's existing POSIX
normalize() implementation. An all-empty join returns '.'. The
normalized result preserves trailing separators and properly resolves
parent and current-directory segments. Invalid arguments raise
TypeError with code ERR_INVALID_ARG_TYPE. Error message wording is
not yet byte-for-byte identical to native Node.

The staging .version stamp contains the Dusk and LunaSSH versions, the
explicit patch revision, and upstream and patched SHA-256 digests.
Stage reuse additionally verifies the actual staged world chunk
checksum. This prevents a stale prepatch stage from being silently
reused. The output is checked against the 25 MiB file limit.

Originally verified staged revision: node-path-posix-join-v2. The current
revision is `node-path-posix-join-v2+posix-metadata-signals-v3`, which adds
the metadata, path, binary I/O and signal patches described below. The SHA-256
values in this paragraph are for the original join-only patch.
The installed upstream world chunk SHA-256 is
9c6d6301de57a651397d32fb1364e58a60150b8e5482475eb7fa3e23d4450aed
(280703 bytes). The patched staged world SHA-256 is
8f177c744a98ef6a8512b71d92b1ded04e391647d5fb8d4f773bc6ec62329530
(280872 bytes). The dist/ copy matches those patched bytes. An
intentional altered-source test is rejected before staging. The full
npm run build passed, including strict TypeScript, Astro compilation,
3815/3815 SHA-256 static asset checks for both public and dist,
3910 files under the 20000-file budget, and the largest file at
11.12 MiB under the 25 MiB Cloudflare Pages limit.

Before patching, nine of 13 path.join vectors disagreed with Node
through both loaders. After patching, the real Chromium Dusk worker
smoke passed 16 of 16 vectors via require('node:path') and 16 of 16
through ESM import('node:path'), including three additional root,
trailing slash and zero-argument cases. Four invalid argument vectors
(null, number, boolean, object) were rejected with TypeError and
ERR_INVALID_ARG_TYPE through both loaders. The other module,
subprocess and OPFS round-trip checks still passed.

The root issue should ultimately be corrected in upstream Dusk. The
staging patch is pinned intentionally, and new Dusk releases require
review rather than silently adapting an unknown bundle. The POSIX
join vectors do not claim full path.win32 or Node.js module parity.

### Exact nonexistent-module error

Both guest import methods reject node:not_a_real_builtin with:

    Error: Error: Cannot find module node:not_a_real_builtin
        at resolveModule (http://127.0.0.1:4342/dusk/duskjs.js:1270:9)
        at async http://127.0.0.1:4342/dusk/duskjs.js:3910:23

The rejection is correct, but its double Error: prefix and Dusk
internal stack are less concise than native Node's module error.
This control does not indicate any of the requested builtins is missing.

## Node fs metadata, paths, binary I/O and signals (November 22)

Before this work, Dusk 1.0.1's guest `fs` had these problems:

- `chmodSync`, `chownSync`, `lchownSync` and `utimesSync` were silent
  no-ops.
- `accessSync` checked only existence, and `realpathSync` returned its
  input.
- `Stats` reported fixed modes, uid and gid.
- `process.umask()` was constant.
- Relative paths reached the kernel unresolved and landed under `/`.
- `writeFileSync(Buffer)` went through UTF-8 text: `[0xff, 0x0a]` was
  stored as `ef bf bd`.
- `readFileSync` ignored encodings such as `base64`.
- `appendFileSync` read and rewrote the whole file in the guest, so
  concurrent appenders lost data.
- `process.on` reported only `SIGCHLD` listeners to the kernel.

`tooling/patch-dusk-path.mjs` replaces each exact upstream signature in the
staged world chunk and fails closed if any one is missing or duplicated:

- **Metadata.** `chmod`, `chown`, `lchown`, `utimes`, `access` with a mode,
  `realpath` and `umask` call the vibeOS guest VFS (`src/dom/guestVfs.ts`)
  over IPC and persist in the OPFS inode journal.
- **Stats.** `Stats` carries the real `mode`, `uid`, `gid`, `ino`, `nlink`,
  `rdev` and `blocks`. `isFile()`, `isDirectory()`, `isSymbolicLink()` and
  `isCharacterDevice()` derive from `mode`.
- **Paths.** Relative paths resolve against `process.cwd()`. dsh's
  in-process `node` follows the shell's `cd`.
- **Binary data.** `readFileSync` without an encoding, and
  `writeFileSync` with a Buffer or a non-UTF-8 encoding, use the byte IPC.
- **Appends.** `appendFileSync` and the shell's `>>` append in the kernel
  under the filesystem's exclusive lock.
- **Signals.** `process.on('SIG...')` registers with job control, so a
  handled signal runs the handler and an unhandled one ends the process
  with `128+n`.

Verified in Chromium by `tooling/smoke-linux-compat.mjs` probes:

- `node-metadata` prints `400 1000 EACCES nm.txt true true`.
- `node-binary-fs` prints `00ff0afe hi`.
- `signal-handler` gives exit 7 with `GOT_USR1`.
- `parallel-guest-writers` keeps all 240 appended lines from six concurrent
  processes.

The host facade `src/dom/fsPromises.ts` gained the matching APIs. Its
`smoke-fs-promises.mjs` assertions:

- `chmod` persists `0o100777`;
- `chown` persists uid 1;
- `utimes` persists the time;
- `statfs` succeeds;
- `link` returns `ENOSYS`;
- an invalid `mode` raises `RangeError`.

Not implemented: hard links, `lchmod`, `lutimes` and uid switching.

## Real behavior checks in a guest ESM process

| Operation | Observed result |
| --- | --- |
| fs.readFileSync('/etc/hostname', 'utf8') | vibeos |
| fs/promises.readFile('/etc/hostname', 'utf8') | vibeos |
| path.posix.normalize('/a/b/../c') | /a/c |
| os.homedir() | /home/user |
| util.promisify(callback)(41) | 42 |
| events.EventEmitter event delivery | 42 |
| stream.Readable.from(['a','b']) consumed with for await | ab |
| child_process.execFile('/bin/true', callback) | Callback completed, stdout and stderr empty |

The follow-up also confirmed that the browser exposes
navigator.storage.getDirectory, the Dusk Node worker can write and read
guest-opfs-roundtrip with require('node:fs/promises') under the persistent
/home/user/workspace mount, and kernel.fs.readFile from the main page
sees the identical bytes. Guest process exit was 0 with empty stderr.
The temporary OPFS-backed test file was deleted after verification.
This establishes an actual shared filesystem round-trip, not direct
exposure of the browser OPFS API inside the guest process, and does
not independently test persistence after a browser restart.

The child-process callback has a five-second timeout, so lack of
completion would produce an explicit failure. These probes do not
require external network services or mutate user data.

## Limits and next steps

The smoke does not exercise every Node built-in, ESM named bindings,
Buffer edge cases, stream backpressure, sockets, IPC or async callback
ordering. Signals, modes, ownership and symlinks are now covered by the
Linux compatibility audit probes listed above.

The clearest demonstrated compatibility bug is node:path.join()
dot-segment normalization. Fix it upstream in Dusk, or design a
narrowly scoped compatibility adapter after reviewing downstream
consumers. Compare against standard Node path.posix test vectors
rather than relying on one sample.

Resolver error formatting can be improved independently of builtin
availability. The separate Node REPL error-stack and builtin-context
issues are outside this audit and are not modified here.
