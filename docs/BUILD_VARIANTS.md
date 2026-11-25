# Build variants and obfuscation

vibeOS builds in two variants from the same source. Both are Cloudflare Pages
builds, both are protected by estrogen after the Astro build, and both must pass
a leak gate before the build counts as done.

| | Full | Lite |
| --- | --- | --- |
| Command | `npm run build` | `npm run build:lite` |
| Output | `dist/` | `dist-lite/` |
| Native wasm XFCE runtimes (`/native/`) | yes | no |
| Native menu entries (Mousepad (native), Thunar (native), ...) | yes | no |
| Cross-origin isolation (COOP and COEP in `_headers`) | yes | yes |
| Stomp service worker | `vibeos-isolation-sw.js` wrapper | `vibeos-isolation-sw.js` wrapper |
| v86, games, Terminal, file manager, vibeBrowser, wasm-apps demos | yes | yes |

`npm run build:all` builds both. `npm run preview` and `npm run preview:lite`
serve them with Astro, and `npm run check:leaks` reruns the leak gate on both.

## The switch

One build-time variable selects the variant: `VIBEOS_VARIANT=full` (the default)
or `VIBEOS_VARIANT=lite`. `astro.config.mjs` reads it and:

- sets the output directory (`dist` or `dist-lite`);
- defines `__VIBEOS_NATIVE__` (`true` or `false`) for the client, which
  `src/dom/variant.ts` exports as `nativeEnabled`. `src/dom/apps.ts` lists the
  native Demos entries only when it is true; with `false` the bundler drops them
  and the native loader (`src/dom/nativeGtk.ts`), so the lite bundle has no
  native entry and no "Native runtime not built" text;
- for lite, removes `/native/` from the output after the build and drops the
  `_headers` rules for `/native/` paths (`astro:build:done` hook).

`npm run build` stages Dusk and the native runtimes first (`prebuild`);
`npm run build:lite` stages only Dusk.

## Why lite stays cross-origin isolated

The browser kernel (`src/dom/kernel.ts`, on Dusk) refuses to start without
`crossOriginIsolated` and `SharedArrayBuffer`, and the Terminal, the file
manager, the desktop icons, the trash and `fs.promises` all run on it. Lite
keeps those apps, so it keeps `/*` COOP `same-origin` and COEP `credentialless`
in `_headers`, and with them the Stomp wrapper service worker that adds COEP to
proxied documents (docs/PRODUCTION_CHECKS.md). The rest would work without
isolation: v86 (`libv86.js`) does not use `SharedArrayBuffer`, and the
wasm-apps demos run in a sandboxed opaque-origin frame without it.

Headers per variant:

```
dist/_headers                     dist-lite/_headers
/*                                /*
  Cross-Origin-Opener-Policy        Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy      Cross-Origin-Embedder-Policy: credentialless
/native/*
  Cache-Control: no-cache
```

## Checks

- `node tooling/check-build.mjs` (full) and `node tooling/check-build.mjs --lite`
  run inside the build commands, before estrogen. The final protected output
  also runs `check-build.mjs --protected` (with `--lite` for lite). The check
  automatically selects protected mode when the immutable manifest is present.
  The raw check verifies asset parity; both modes check Pages limits and
  isolation headers. Full verifies every native manifest
  and requires the native entries in the bundle and the `/native/*` header rule;
  lite requires that `/native/`, the native entries and the `/native/` rule are
  absent.
- `node tooling/check-production.mjs` (full, `dist/`) and
  `node tooling/check-production.mjs --lite` (`dist-lite/`) check the built
  output and drive a headless Chromium. Full checks the native XFCE shell
  (xfce4-panel and xfdesktop in the resolved session directory) and opens a native XFCE
  app (`--native-app`, default `Mousepad (native)`); lite checks that the
  applications menu has no native entry. Both boot the desktop, a deep link, the
  emulator (v86 FreeDOS) and vibeBrowser on `https://example.com/` through Stomp.
  Use a separate `--cdp-port` for each when running them together.

After estrogen, the static checks that read JavaScript text see less, because
the strings are encrypted: `assets.references` finds fewer references and
`isolation.thread-users` fewer `SharedArrayBuffer` users. The browser checks
are the ones that show the protected build still works.

## estrogen

`@sysce/estrogen` (devDependency) rewrites the built directory in place, as the
production protection step: `node tooling/protect-build.mjs <dir>` runs
estrogen with the config, canaries and a content-derived `--seed`, then the
leak gate. Every served script except the native session's 26 (see
[The native session's scripts](#the-native-sessions-scripts)) is compiled to
estrogen's bytecode VM (its strings and names go into an encrypted per-file
pool), HTML, CSS and SVG are minified, and estrogen fails closed on a canary.
It must run on fresh Astro output, because a second run skips files that
already carry its header.

### Immutable production assets

Vite hashes raw chunks, not estrogen's protected output. The build instead
walks the Astro asset dependency graph from leaves to entry, rewrites each
importer to the final names of its dependencies before protecting it, and
names each asset with the full SHA-256 of its final bytes. The page chunks
are combined because they originally formed a circular import graph: exact
final-byte addresses cannot reference one another in a cycle. Worker
entrypoints, CSS and wasm remain separate. References in HTML, import maps
and other served files are rewritten before protection as well.

Estrogen receives a SHA-256 seed of the sorted pre-protection paths and
bytes of each independent protection group (one Astro asset at a time, the
native tree, and the remaining output). The seed changes whenever the input
code changes, so different code still gets different seeds. This is for
reproducible obfuscation, not a secret cryptographic key; a random per-build
seed would defeat immutable caching and make unchanged input change URLs.
An unrelated page change does not change the native tree's seed.

After protection, the native session manifest is refreshed to describe its
served bytes and the version directory is named from the final tree hash.
The final check verifies every immutable file against its name and the
release manifest, the native pointer, and the contents of both native
trees. The release manifest records the full digest of each Astro asset
and of the native directory as a whole. Set `VIBEOS_PREVIOUS_IMMUTABLE_MANIFEST` to a prior release manifest
to also check for URL reuse. Deploy checks the current manifest against the
one served by the previous release before uploading. HTML and
`immutable-manifest.json` remain revalidated.


`estrogen.toml` turns the proxy name rename off (a token that matches nothing):
in its build scope estrogen fails on any file whose path carries a proxy name,
and vibeOS keeps `/scripts/stomp/`, `/scripts/stomp/epoxy/` and
`/scripts/net/libcurl.*` at their historic URLs (AGENTS.md). The VM hides the
names inside the scripts instead.

To try another estrogen build without changing the dependency, set
`ESTROGEN_BINARY` (or `ESTROGEN_BIN`) to its path; both tooling scripts spawn
that binary directly and print its version.

### Canaries

`estrogen.canaries.json` holds three lists:

- `canaries`: strings that must appear in no served file in any form. They are
  passed to estrogen and scanned by the gate: Stomp's globals, worker message
  fields, IndexedDB and Cache Storage names and internal headers, the vibeBrowser
  bookmark path, the epoxy client class, the wisp relay host and URLs
  (`holywisp.fracit.al`, `wss://holywisp`, `wisps://holywisp`, `fracit.al`), the
  relay config keys (`network_relay_url`, `wispUrl`, `wisp-v2`), and the names of
  proxies vibeOS does not use (Scramjet, Ultraviolet, bare) as a guard.
- `watch`: the proxy and transport names themselves (`stomp`, `Stomp`, `STomp`,
  `epoxy`, `libcurl`, `wisp`, `powerMouse`, `@sysce/stomp`, the Stomp worker file
  names, `epoxy/index.mjs`, `libcurl.wasm`, `vibeos-isolation-sw` and so on).
  A few served files carry them for reasons obfuscation cannot remove, so each
  hit must match an entry in `exposures`.
- `exposures`: those files, with the values and, where possible, the exact text
  around the hit that is allowed. Every run lists every covered hit, and
  `node tooling/leak-gate.mjs <dir> --strict` fails on them too.

The documented exposures, all outside estrogen's reach:

| Where | What | Why |
| --- | --- | --- |
| `index.html` | `/scripts/stomp/Controller.js`, `/scripts/net/libcurl.js` | historic vendor script URLs in `<script src>` |
| `scripts/stomp/{SOURCE,THIRD_PARTY,LICENSE}`, `scripts/stomp/epoxy/{UPSTREAM,THIRD_PARTY,LICENSE}`, `scripts/net/{SOURCE,LICENSE,COPYING.GPL-3}`, `stomp-bookmarks/SOURCE` | every watched name | license, provenance and source offer notices for the GPL, AGPL and LGPL code |
| `scripts/stomp/epoxy/index.mjs` | `epoxyInfo` | the module's public export name |
| `scripts/net/libcurl.js` | `const libcurl=` | the classic page global vibeOS reads by name |
| `scripts/net/libcurl.wasm` | libcurl's own strings | vendored wasm |
| `dusk/nova/nova_wasm_bg.wasm`, `dusk/ssh/lunassh.wasm` | wisp and libcurl glue and type names | Dusk's network wasm |
| `dusk/duskjs.js`, `dusk/nova/nova_wasm.js` | `createWispTcpProvider`, `NovaWispConnection`, ... | ES module export names |
| `scripts/v86/fs.json`, `scripts/v86/images/*` | `libcurl.so`, `libepoxy`, `g-wispch.ads` | file names inside the Linux guest |
| `native/**` (full) | `epoxy`; `stomp` in GTK's emoji keywords and `gtkcustompaperunixdialog.c` | libepoxy and GTK, not the proxy |

Hiding the first rows needs decisions outside the build: serving the vendored
proxy under other paths, and where the license notices live.

### The leak gate

`node tooling/leak-gate.mjs <dir> [--strict] [--json <file>]` fails when:

1. `estrogen --check` (with the canaries) finds an unprotected or not yet
   protected JavaScript file, or a canary. estrogen 0.5.4's `--check` also
   reports HTML and SVG files that have nothing left to rewrite (and image SVGs
   it would minify again), so with 0.5.4 the gate accepts exit code 2 when only
   HTML and SVG files are named; from 0.5.5 on it requires exit 0.
2. Any served `.js`, `.mjs` or `.cjs` file lacks the estrogen header and VM
   runtime, or an inline HTML script lacks the VM runtime: a literal-pool
   fallback or an unprotected file fails. The exceptions are the exact paths
   in `estrogen.toml`'s `no_vm_globs`, which must carry the literal pool
   instead. A glob in that list fails, and so does an entry missing from a
   directory the build serves (lite serves no `/native/`, so it has nothing
   to exempt).
3. Its own scan finds a `canaries` value, or a `watch` value without a matching
   exposure, in any served file (scripts, workers, the service worker, HTML,
   JSON, wasm and other binaries): plain, with `%XX`, `\xXX` and `\uXXXX`
   escapes decoded, and in base64 (standard and URL safe, all three byte
   alignments). As in estrogen, a value under 8 bytes made only of base64
   characters gets no base64 form, and its plain hits inside a run of 64 or more
   base64 characters are chance. This scan matters with 0.5.4, whose own canary
   check skips files it does not rewrite and matches only the literal.

### Inline scripts

The 3 inline scripts in lite and 8 in full (`wasm-apps/runtime.html`, the
breakout and tetris pages, the native runtime pages) go through the bytecode VM
with estrogen 0.5.5 and `inline_vm = true`; each carries its own copy of the
runtime. Under 0.5.4, which has no `--inline-vm`, they took the literal pool.

### estrogen 0.5.5

The dependency is `@sysce/estrogen ^0.5.5` (npm, linux-x64 binary sha256
`55d0b032f11faf9c...`). `estrogen.toml` `[options]` sets `inline_vm = true`.
The gate requires `--check` to exit 0.

Until 2026-11-25 the config also set `require_vm = true`, so estrogen exited 4
if any chunk ended up protected by anything but the VM. That gate has no
exemption (0.5.6 to 0.5.8 fail a `no_vm_globs` file as well), so it is off now
and `tooling/protect-build.mjs` keeps the same guarantee itself. After estrogen
it reads the run's `--report` and the built files (`vmInventory` in
`tooling/leak-gate.mjs`): every served script and every inline HTML script must
be a VM chunk, except the files in `no_vm_globs`, which must carry the literal
pool for that reason and no other. Anything else exits 4. Before it protects
anything, it runs a self-test on a scratch build (also
`node tooling/protect-build.mjs --self-test`): the clean build must pass, and
an unprotected script, an unprotected inline script, a listed file the build
does not serve, a VM chunk on the list and a glob on the list must each fail.

### The Stomp proxy's scripts

15 of the Stomp scripts in `scripts/stomp/` (served as `/scripts/stomp/`)
take the literal pool too, listed by exact path in `estrogen.toml`: the
controller, the service worker, the page and worker inject scripts, the
rewrite, transport and RTC workers, and the controller and site frame
scripts. Under the VM, Firefox 153 threw `InternalError: too much recursion`
in `injectDocument.js` on every YouTube load through vibeBrowser
(2026-11-25, Stomp 4.2.0-nightly.202611230121.gbd761ab): the VM's frames
deepen each call past Firefox's stack limit. The same page loads with the
literal pool and with the unprotected files.

`rewriterLib.js` is served unmodified. The inject scripts read it back as
text, cut it at markers and evaluate the pieces with `Function`: under the
literal pool its functions call the file's pool helper, which the pieces
cannot reach, and under the VM the markers are gone, so either way the
cosmetic ad-block rules failed (`Stomp: the cosmetic rules could not be
applied`). The unmodified file carries the Stomp names and the canaries
`stompBodyPort` and `stompError`; the owner accepted that on 2026-11-25. It
is listed under `verbatim` in `estrogen.canaries.json`:
`tooling/protect-build.mjs` copies the source back after estrogen, the VM
inventory requires the served bytes to equal the source, and the leak gate
reports every name in that one file as a documented exposure while still
failing the same names in any other file.

Watch names spelled by chance: estrogen redraws a literal pool entry, a key
or a generated name whose base64 would contain a canary, case-insensitively.
`stomp`, `epoxy`, `wisp`, `libcurl` and `powerMouse` are in `canaries` with
`"word": true` for that alone: estrogen never substring-scans a word canary,
and the leak gate skips them (they stay `watch` names there). Before, a pool
string such as `NCYO1KqgkMFepoxyxXBqhVNO` failed the gate at random.

### The native session's scripts

The 28 scripts of the native session (`public/native/session`, served as
`/native/session/`) take estrogen's literal pool and name passes instead of the
VM: every string still goes through the per-file ChaCha20 pool and local names
are still shortened. They are the Emscripten loaders of the session's wasm
programs (`broadwayd.js`, `xfconfd.js`, `gdbus-wasm-bus.mjs` and the other
program loaders), its kernel and process workers (`proc-kernel.mjs`,
`proc-worker.js`, `kernel-fs.mjs`, `kernel-tty.mjs`, `kernel-proc.mjs`), the D-Bus host and the
bus Worker (`dbus-wasm-bus-worker.mjs`, added after the measurements below,
since every D-Bus message crosses it), the Broadway client and
`vibeos-session.mjs`. `estrogen.toml` lists each by its
exact path, so a new session script stays in the VM until it is added. None of
them holds a canary or watched name, and the canary scan covers them as
before.

Every wasm import and system call of a session program runs through these
files, so under the VM they slowed the boot most in Firefox. Medians of 5
interleaved cold and warm boots per browser and build (Chromium 1255 headless
and Firefox 153 ESR headless, against the same local build with no Range
support, devbox load 7 to 20, 2026-11-25). "xfconfd" is xfconfd's start to its
"ready" log line, "takeover" is navigation to the native panel and desktop
taking over from the HTML shell:

| Build | Chromium xfconfd, cold / warm | Chromium takeover | Firefox xfconfd | Firefox takeover |
| --- | --- | --- | --- | --- |
| Every script in the VM | 709 / 627 ms | 13.3 / 10.8 s | 2053 / 1934 ms | 17.2 / 14.9 s |
| The 15 program loaders out of the VM | 238 / 273 ms | 11.6 / 8.6 s | 287 / 247 ms | 14.1 / 9.0 s |
| All 25 session scripts out of the VM | 246 / 306 ms | 10.2 / 7.4 s | 308 / 203 ms | 11.7 / 7.6 s |

An earlier round of the same kind (load 12 to 63) put the 9 kernel, worker,
D-Bus and Broadway scripts alone out of the VM: no gain (Firefox xfconfd 1965
ms, takeover 16.7 / 14.4 s), because the loaders dominate. The unprotected
build was the floor there: takeover 10.0 / 7.7 s in Chromium and 9.6 / 6.5 s
in Firefox, against 11.3 / 8.0 s and 13.1 / 9.2 s with the 25 scripts out of
the VM in the same round.

Still open: a site-specific or empty `marker` (the default header
`/* generated by https://estro.help */` is the same on every site). An empty
marker removes the header the gate uses to classify VM chunks, so the inventory
would then have to come from `--report`. The build-scope proxy rename (`[proxy]
scope = "build"` with `keep` and `keep_files`) is in 0.5.5 but not enabled.

## Results (2026-11-23)

| | Full `dist/` | Lite `dist-lite/` |
| --- | --- | --- |
| Files (with `_headers`, `_redirects`) | 4,497 | 4,039 |
| Served bytes after estrogen | 581.8 MiB | 77.9 MiB |
| Largest file | `/native/session/mousepad.wasm`, 17.41 MiB | `/dusk/esbuild.wasm`, 11.12 MiB |
| Served scripts in the VM (estrogen 0.5.5) | 151 of 151, no fallback (2026-11-25, 0.5.6: 129 of 154, the other 25 the session scripts in the literal pool) | 50 of 50, no fallback (2026-11-25: 52 of 52) |
| Inline scripts in the VM (`inline_vm`) | 8 of 8 | 3 of 3 |
| `check-production.mjs` | 27 passed, 1 failed (`leaks.parity-paths`, the known native runtime paths) | 27 passed, 0 failed |

Chromium after obfuscation, both variants: the desktop boots, a deep link
boots, v86 boots FreeDOS, vibeBrowser loads `https://example.com/` through Stomp,
and the Terminal runs a shell, `node` and `curl https://example.com/` through
the wisp relay. Full also runs GTK (native) and Mousepad (native) in the shared
session. With 0.5.5 and `inline_vm`, `wasm-apps/runtime.html` runs the WASM
Counter (tooling/smoke-wasm-apps.mjs, its first two checks; the rest import a
dev-server module) and the breakout and tetris pages render with no console
error. The full build has fewer files than under 0.5.4 because the per-app
native runtimes were retired for the shared session
(docs/VIBEOS_NATIVE_SESSION.md).

The `exposures` context for the Dusk export names matches the binding estrogen
writes around an export (`Name=$<id>_e["Name"]` in 0.5.4, `Name=$<id>_e[7]` in
0.5.5, where `<id>` is random per build and may contain `$`). If a later
estrogen writes exports another way, the gate fails on those names until the
context is updated.
