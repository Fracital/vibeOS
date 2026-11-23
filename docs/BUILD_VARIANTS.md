# Build variants and obfuscation

vibeOS builds in two variants from the same source. Both are Cloudflare Pages
builds, both are protected by estrogen after the Astro build, and both must pass
a leak gate before the build counts as done.

| | Full | Lite |
| --- | --- | --- |
| Command | `npm run build` | `npm run build:lite` |
| Output | `dist/` | `dist-lite/` |
| Native wasm XFCE runtimes (`/native/`) | yes | no |
| Native menu entries (Demos > GTK (native), Mousepad (native), ...) | yes | no |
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
  run inside the build commands, before estrogen. Both check asset parity, the
  Pages limits and the isolation headers. Full verifies every native manifest
  and requires the native entries in the bundle and the `/native/*` header rule;
  lite requires that `/native/`, the native entries and the `/native/` rule are
  absent.
- `node tooling/check-production.mjs` (full, `dist/`) and
  `node tooling/check-production.mjs --lite` (`dist-lite/`) check the built
  output and drive a headless Chromium. Full opens GTK (native) and a native
  XFCE app (`--native-app`, default `Mousepad (native)`); lite checks that the
  applications menu has no native entry. Both boot the desktop, a deep link, the
  emulator (v86 FreeDOS) and vibeBrowser on `https://example.com/` through Stomp.
  Use a separate `--cdp-port` for each when running them together.

After estrogen, the static checks that read JavaScript text see less, because
the strings are encrypted: `assets.references` finds fewer references and
`isolation.thread-users` fewer `SharedArrayBuffer` users. The browser checks
are the ones that show the protected build still works.

## estrogen

`@sysce/estrogen` (devDependency) rewrites the built directory in place, as the
last build step: `node tooling/protect-build.mjs <dir>` runs
`estrogen -c estrogen.toml --canary estrogen.canaries.json <dir>` and then the
leak gate. Every served script is compiled to estrogen's bytecode VM (its
strings and names go into an encrypted per-file pool), HTML, CSS and SVG are
minified, and estrogen fails closed on a canary. It must run on fresh Astro
output, because a second run skips files that already carry its header.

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
   runtime: a literal-pool fallback or an unprotected file fails.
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
`55d0b032f11faf9c...`). `estrogen.toml` `[options]` sets `inline_vm = true` and
`require_vm = true`, so estrogen exits 4 if any chunk ends up protected by
anything but the VM. The gate requires `--check` to exit 0.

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
| Served scripts in the VM (estrogen 0.5.5) | 151 of 151, no fallback | 50 of 50, no fallback |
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
