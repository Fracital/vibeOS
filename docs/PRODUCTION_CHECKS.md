# Production checks

`tooling/check-production.mjs` checks the real Cloudflare Pages build in `dist/`.
It complements `tooling/check-build.mjs` (asset parity and staged runtime hashes)
by looking at what a visitor of the deployed site gets: limits, leaks, response
headers, content types, and a real browser run against a server that behaves
like the Pages asset server.

```sh
npm run build
node tooling/check-production.mjs                 # static checks, then headless Chromium
node tooling/check-production.mjs --no-browser    # static checks only
node tooling/check-production.mjs --serve         # serve dist like Pages and wait (Ctrl+C)
```

Options:

- `--lite`: check the lite variant (default `dist-lite/`): no `/native/` files, no
  native menu entries, and the native browser phases are replaced by a check that
  the applications menu lists no native app. See docs/BUILD_VARIANTS.md.
- `--native-app <label>`: the Demos entry the full variant opens after GTK
  (native) to prove a native XFCE runtime starts (default `Mousepad (native)`).
- `--dist <dir>`: another build directory (default `dist/`, or `VIBEOS_DIST_ROOT`).
- `--headers <file>`: evaluate a candidate `_headers` file without touching `dist/`.
  Use it to try a header change before it lands in `public/_headers`.
- `--cdp-port <port>`: Chromium DevTools port (default 9421). The script refuses to
  start when the port is taken, so it never attaches to someone else's browser.
- `--chrome <path>`: the Chromium binary (default Playwright's
  `~/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`).
- `--offline`: skip the proxied page, which needs the public wisp relay.
- `--json <file>`: write every result as JSON.

Every line of output is `PASS`, `FAIL`, `WARN` or `INFO`. The exit code is 1 when
any line is `FAIL`. Findings inside vendored trees (`appfiles/`, `scripts/v86/`,
`scripts/net/`, `scripts/stomp/`, `tango/`, `themes/`, `dusk/`) are warnings,
because that code is replaced rather than edited (AGENTS.md).

The script starts its own Chromium with a fresh profile under
`/tmp/vibeos-prodcheck-chromium-*` and its own HTTP server on a free port of
127.0.0.1. Both are stopped in a `finally` block, the profile is deleted, and the
output ends with `chromium.stop` and `server.stop` lines confirming it.

## Cloudflare rules the check follows

Sources: developers.cloudflare.com `pages/platform/limits`, `pages/configuration/headers`,
`pages/configuration/redirects`, `pages/configuration/serving-pages`, and the asset
server and parsers in `cloudflare/workers-sdk` (`pages-shared/asset-server/handler.ts`,
`workers-shared/utils/configuration/parseHeaders.ts` and `parseRedirects.ts`).

- At most 25 MiB per file and 20,000 files per site on the Free plan (100,000 on
  paid plans). The check fails at 20,000 and warns above 15,000 so there is headroom.
- `_headers`: at most 100 rules (Pages stops reading at the 101st) and 2,000
  characters per line (a longer line is skipped). A rule starts with `/` or
  `https://` (no port), has at most one `*`, and `*` cannot be combined with
  `:splat`. `:name` matches one path segment. Rules are matched against the
  incoming request path, also for proxied (200) redirects and the single-page
  fallback, and every matching rule applies in file order.
- A header set by two matching rules is joined with `, `. For COOP and COEP that
  produces a list, which browsers do not accept as a policy, so the page silently
  loses cross-origin isolation. The check fails on any joined COOP, COEP, CORP or
  Content-Type value. `! Name` detaches a header set by an earlier rule.
- Redirects run before headers and before assets ("Redirects are always followed,
  regardless of whether or not an asset matches"). `_redirects` allows 2,000 static
  and 100 dynamic rules, 1,000 characters per line, status 200, 301, 302, 303, 307
  or 308, and proxying (200) only to relative paths. `/* /index.html` (and
  `/ /index`) is rejected with "Infinite loop detected in this rule and has been
  ignored".
- HTML handling: `/name.html` redirects (308) to `/name`, `/dir/index.html` to
  `/dir/`, `/name` serves `name.html`, `/dir` redirects to `/dir/` when
  `dir/index.html` exists. Without any `404.html` Pages runs in single-page mode and
  answers unknown paths with `/index.html` and status 200.
- Default headers on every asset: `Access-Control-Allow-Origin: *`,
  `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff`,
  `ETag`, and `Cache-Control: public, max-age=0, must-revalidate`. `_headers` values
  replace these.
- Content-Type comes from the `mime` package (mime-db), with
  `application/octet-stream` for unknown extensions. With `nosniff`, a script or
  worker with a non-JavaScript type is refused, and `WebAssembly.instantiateStreaming`
  needs `application/wasm`. The check carries a table for the extensions vibeOS
  ships and lists the extensions it had to assume.

The check server implements the redirect, HTML handling, single-page fallback,
default header and `_headers` behavior above with `node:http`. It does not answer
Range requests (it returns 200 with the full body) and reports how many it saw;
the current flows make none. Host-specific `https://` rules are listed but not
matched, because the server runs on 127.0.0.1.

## What is checked

Static checks on `dist/`:

- `limits.*`: file sizes, file count (served files, plus the Pages config files
  counted separately), the largest 20 files, files per top-level directory, symlinks.
- `leaks.*`: `.map` files, inline `data:` source maps, `sourceMappingURL` comments
  whose map is not deployed, any `.parity/` path inside a served file (text and
  binary, including wasm and Emscripten data packages), absolute paths of the build
  machine (the repository root and the home directory), dotfiles.
- `headers.*` and `redirects.*`: syntax and limits as above, rules that match no file.
- `isolation.*`: which files need isolation (wasm modules that import or define
  shared memory, scripts using `SharedArrayBuffer` or `Atomics.wait`), then the
  effective headers per path: `/`, `/index.html` and a deep link need COOP
  `same-origin` and COEP `credentialless` or `require-corp`; every HTML file needs an
  isolating COEP because the isolated desktop embeds it in a frame; every script in
  a thread directory and every `*worker*` script needs one, because a dedicated
  worker without COEP is blocked inside an isolated page. Joined values fail.
  COEP `require-corp` on the desktop is a warning, because it blocks no-cors
  cross-origin subresources without `Cross-Origin-Resource-Policy`.
- `assets.*`: references from built HTML (`src`, `href`, `poster`, `data`,
  `srcset`, inline styles), CSS (`url()`, `@import`) and JavaScript (static and
  dynamic import specifiers, `importScripts`, `new URL(..., import.meta.url)`, and
  complete root-relative string literals into a top-level `dist` directory) must
  resolve to a file through the Pages HTML handling, not through the single-page
  fallback. Cross-origin URLs are listed.
- `mime.*`: the Content-Type every extension gets and whether `_headers` overrides it.

Browser checks (Chromium over the DevTools protocol, one tab, 1280x800):

- `chromium.boot`, `chromium.isolation`, `chromium.features`: the desktop boots at
  `/`; `crossOriginIsolated`, `SharedArrayBuffer`, shared `WebAssembly.Memory`,
  OPFS (`navigator.storage.getDirectory()`), Web Locks, `Element.prototype.moveBefore`,
  CSS `:has()` and service workers are probed.
- `chromium.deep-link`: `/vibeos/production/check?deep=1` boots through the
  single-page fallback, isolated, with its path kept.
- `chromium.native-gtk`: the native XFCE shell takes over within 120 s
  (`vibeosNativeShell.state ()` is `native`), with one xfce4-panel and one
  xfdesktop process in `/native/session/`, two visible panels and a desktop
  surface of at least 1200x700. The lite build passes when its applications menu
  has entries and no native ones.
- `chromium.native-app`: Applications > Accessories > Mousepad (or
  `--native-app`) opens a window of the shared session whose frame under
  `/native/session/` is isolated and draws a surface; the window closes and the
  program exits. Lite builds skip it.
- `chromium.emulator`: Applications > System > Emulator boots FreeDOS from the
  local floppy image (status "Running FreeDOS"), on both builds: the full build's
  menu is the native panel's, which lists the native programs plus the HTML apps
  no native program replaces (vibeBrowser and the Emulator, src/dom/apps.ts). The
  window closes, then a second Emulator window closes while its machine loads;
  an error logged during either close fails the check.
- `chromium.stomp`: vibeBrowser opens `https://example.com/` through Stomp. The
  proxied frame must be a same-origin document that COEP did not block. Network or
  relay failures are warnings; a COEP block is a failure.
- `chromium.console.*`: console errors, uncaught exceptions and browser log errors
  per phase (page, frames and workers). Errors during the proxy phase are warnings
  because they depend on the remote relay.
- `chromium.blocked`, `chromium.mime`, `chromium.missing-assets`,
  `chromium.cross-origin`, `chromium.range`: requests blocked by COEP, CORP or COOP;
  Content-Type of every script, stylesheet and wasm response; asset paths that only
  the single-page fallback answered; cross-origin responses and whether they carry
  CORP or CORS (what `require-corp` would need).

## Results

Runs 1 and 2 predate the retirement of the per-app native runtimes on 2026-11-25:
`/native/broadway/` and `/native/xfce-session/`, which they name, are no longer staged,
and `/native/session/` is the only native runtime.

### Run 1 (2026-11-22, build from `npm run build` at 23:41 UTC)

`FAIL production check: 20 passed, 5 failed, 7 warnings`

| Check | Result |
| --- | --- |
| No file over 25 MiB | PASS, largest `/native/broadway/gtk-client.wasm` 12.55 MiB |
| File count | PASS, 4,048 served files plus `_headers` and `_redirects`, 103.57 MiB |
| Source maps | PASS no `.map` files; WARN 20 dangling `sourceMappingURL` comments (`dusk/`, `scripts/stomp/`, `native/broadway/rawinflate.min.js`) |
| `.parity` paths | FAIL, 5 files under `/native/broadway/` (see below) |
| Build machine paths | WARN, the same native files contain `/home/dev/src/vibeos/...` and `/home/dev/src/xfce-demo/...` |
| `_headers` syntax | PASS, 1 of 100 rules, longest line 46 of 2,000 characters |
| `_redirects` | WARN, its only rule `/* /index.html 200` is ignored by Pages |
| COOP/COEP coverage | PASS on `/`, the fallback, all 6 HTML files, worker scripts and the 5 thread directories (`/_astro/`, `/dusk/`, `/dusk/assets/`, `/dusk/chunks/`, `/native/broadway/`) |
| Asset references | PASS, 143 references; WARN 5 in vendored code (`appfiles/2048` asks for a missing `favicon.ico`, false positives in Babel and the epoxy default wasm URL) |
| Content types | PASS; `.cur`, `.ani`, `.data`, `.dsk` and extensionless files are `application/octet-stream` |
| Chromium boot, isolation, deep link | PASS |
| Native GTK demo | PASS, running in 627 ms, frame isolated, 7 native worker targets |
| Emulator | PASS, FreeDOS booted |
| vibeBrowser (Stomp) | FAIL, proxied frame blocked: `coep-frame-resource-needs-coep-header` |
| Console errors at boot | FAIL, 6 errors |
| Console errors closing the emulator | FAIL, `InvalidStateError: AudioContext is closed.` |
| Requests blocked by COEP/CORP | FAIL, the Stomp document above |
| Runtime MIME, missing assets | PASS, 190 same-origin responses, 208 requests, 0 Range requests |

The largest 20 files:

```
 1.  12.55 MiB  /native/broadway/gtk-client.wasm
 2.  11.12 MiB  /dusk/esbuild.wasm
 3.   8.24 MiB  /scripts/v86/images/linux3.iso
 4.   7.30 MiB  /scripts/v86/fs.json
 5.   6.27 MiB  /dusk/ssh/lunassh.wasm
 6.   5.40 MiB  /scripts/v86/images/linux.iso
 7.   4.39 MiB  /dusk/chunks/babel-hzFt5WO5.js
 8.   4.07 MiB  /native/broadway/broadwayd.wasm
 9.   3.89 MiB  /tango/wallpapers/GardenTilesCT.png
10.   3.44 MiB  /dusk/duskjs.js
11.   2.72 MiB  /scripts/stomp/epoxy/index.mjs
12.   1.91 MiB  /scripts/v86/v86.wasm
13.   1.57 MiB  /tango/wallpapers/a.png
14.   1.55 MiB  /dusk/nova/nova_wasm_bg.wasm
15.   1.47 MiB  /native/broadway/gtk-client.data
16.   1.41 MiB  /scripts/v86/images/bootchess.img
17.   1.41 MiB  /scripts/v86/images/doof-1440.img
18.   1.41 MiB  /scripts/v86/images/floppybird.img
19.   1.41 MiB  /scripts/v86/images/kolibri.img
20.   1.41 MiB  /scripts/v86/images/msdos4.img
```

Files per directory: `tango/` 3,718, `themes/` 103, `appfiles/` 53, `scripts/` 41,
`cursors/` 36, `native/` 35, `dusk/` 25, `wasm-apps/` 15, `stomp-bookmarks/` 12,
root 4, `_astro/` 3, `licenses/` 2, `icons/` 1.

### Run 2 (2026-11-22, rebuilt at 23:55 UTC with the integration changes)

`FAIL production check: 20 passed, 5 failed, 7 warnings`, the same five failures
as run 1. What changed:

- The build now stages a second runtime, `/native/xfce-session/` (72 files), and
  `_headers` gained a `/native/*` rule with `Cache-Control: no-cache`. Both pass:
  2 of 100 rules, longest line 71 characters, no joined values, COOP/COEP on all 7
  HTML files and the 6 thread directories (`/native/xfce-session/` added; ten
  wasm modules there and in `/native/broadway/` use shared memory).
- 4,124 served files plus the two config files, 160.83 MiB. Largest file
  `/native/xfce-session/xfce4-session.wasm`, 15.85 MiB (63% of the 25 MiB limit).
- `.parity` paths now appear in 17 files: the 5 above plus 12 in
  `/native/xfce-session/` (manifest `source` fields, the Emscripten loaders, the
  wasm modules and data packages, including `.parity/dbus-wasm/...` and
  `.parity/xfce-session-wasm/...`).
- Chromium results are unchanged: boot, isolation, deep link, GTK (native) (618 ms)
  and the emulator pass; the Stomp document is blocked by COEP; the boot and
  emulator console errors remain; 196 same-origin responses with correct types,
  214 requests, no missing asset.

The largest 20 files in run 2:

```
 1.  15.85 MiB  /native/xfce-session/xfce4-session.wasm
 2.  12.67 MiB  /native/xfce-session/xfce4-session-logout.wasm
 3.  12.55 MiB  /native/broadway/gtk-client.wasm
 4.  11.12 MiB  /dusk/esbuild.wasm
 5.   8.24 MiB  /scripts/v86/images/linux3.iso
 6.   7.30 MiB  /scripts/v86/fs.json
 7.   6.27 MiB  /dusk/ssh/lunassh.wasm
 8.   5.40 MiB  /scripts/v86/images/linux.iso
 9.   5.06 MiB  /native/xfce-session/xfce4-session-logout.data
10.   5.06 MiB  /native/xfce-session/xfce4-session.data
11.   4.39 MiB  /dusk/chunks/babel-hzFt5WO5.js
12.   4.07 MiB  /native/broadway/broadwayd.wasm
13.   4.07 MiB  /native/xfce-session/broadwayd.wasm
14.   3.89 MiB  /tango/wallpapers/GardenTilesCT.png
15.   3.44 MiB  /dusk/duskjs.js
16.   3.24 MiB  /native/xfce-session/xfce4-session.js
17.   2.72 MiB  /scripts/stomp/epoxy/index.mjs
18.   2.12 MiB  /native/xfce-session/xsmp-client.wasm
19.   2.09 MiB  /native/xfce-session/xfconfd.wasm
20.   2.08 MiB  /native/xfce-session/gdbus-wasm-bus.wasm
```

`/native/xfce-session/` ships its own 4.07 MiB `broadwayd.wasm` next to the
one in `/native/broadway/`; the two files are byte-identical, so sharing one copy
saves 4 MiB and one file.

## Findings and recommendations

### vibeBrowser is blocked inside the isolated desktop

The desktop sends COEP `credentialless`, so every document in one of its frames
must send COEP too. Stomp's service worker synthesizes the proxied documents, and
it removes `Cross-Origin-Embedder-Policy` from upstream responses (its `s8` header
list) without adding one. Chromium then blocks the proxied frame with
`coep-frame-resource-needs-coep-header`. `_headers` cannot fix this: service worker
responses never pass through the Pages asset server.

Verified with `--headers` and `--dist` on scratch copies, never on `dist/`:

- Without COEP on `/*`, the proxy loads `https://example.com/` ("Example Domain"),
  but the desktop is not isolated and GTK (native) reports
  "The native runtime needs a cross-origin isolated page".
- With COEP `require-corp` the proxy is blocked the same way.
- With the current headers and a service worker wrapper that adds
  `Cross-Origin-Embedder-Policy: credentialless` to responses for navigations and
  `document`, `iframe`, `frame`, `worker` and `sharedworker` destinations, then
  `importScripts` the unmodified Stomp worker, every Chromium check passed except
  the console errors listed below: the proxied page loaded, its frame was
  `crossOriginIsolated`, and the desktop, GTK (native) and the emulator stayed
  isolated. Shipping this needs a first-party wrapper next to `scripts/stomp/`
  and a registration change in `src/dom/browser.ts` (Stomp registers
  `serviceWorker.js` by name), or an upstream Stomp option. That is a decision for
  the maintainer; nothing was changed.

### Console errors

- At boot, `refreshBuiltinMetadata()` in `src/dom/apps.ts` calls `inspectSite()`
  (`src/dom/catalog.ts`), which fetches `https://canvas.apps.chrome/`,
  `https://duckduckgo.com/` and `https://bing.com/` directly. None of them send CORS
  headers, so every fresh profile logs three CORS errors and three
  `net::ERR_FAILED`. The `catch` hides the rejection but not the console output.
  Skipping the direct fetch for hosts known to send no CORS (or reading them only
  through the Stomp frame) would remove them.
- Closing the emulator window throws `InvalidStateError: AudioContext is closed.`
  (uncaught, from the page).

### `.parity` and build machine paths in the native runtimes

Run 2 found these in 17 files across `/native/broadway/` and `/native/xfce-session/`;
the `/native/broadway/` cases show the three sources:

- `/native/broadway/manifest.json`: 20 `"source": ".parity/broadway-wasm/www/..."`
  entries, written by `tooling/stage-native.mjs`. Recommend recording the build
  script and SHA-256 only, or a path relative to the build output.
- `/native/broadway/gtk-client.js`: `PACKAGE_NAME` and the run dependency name hold
  `/home/dev/src/vibeos/.parity/broadway-wasm/www/gtk-client.data`. Emscripten's
  `file_packager` records the path it was given; running it from the output
  directory with a relative `gtk-client.data` avoids this.
- `/native/broadway/gtk-client.wasm`, `broadwayd.wasm` and `gtk-client.data`: the
  fontconfig, GTK and GIO prefixes compiled in are
  `/home/dev/src/vibeos/wasm/xfce/../../.parity/xfce-gtk3-build/...` and
  `/home/dev/src/xfce-demo/build/prefix/...`. Configuring the wasm builds with a
  neutral prefix (for example `/usr` and `/etc/fonts`, which only exist in the
  Emscripten virtual file system) removes them.

Status on 2026-11-25: the manifest and `PACKAGE_NAME` cases were fixed earlier,
and the GTK chain rebuild of 2026-11-25 configures the chain for `/usr` and maps
`__FILE__` out of `.parity` (`docs/NATIVE_INTEGRATION.md`, "Build machine paths
in the modules"). `node tooling/check-production.mjs --cdp-port 9483` on that
build: 27 passed, 1 failed, 5 warnings. `leaks.parity-paths` passes (16 files of
`/native/session` failed it before); `leaks.build-host-paths` still warns about
15 files, for the GLib prefix under `/home/dev/src/xfce-demo/build/prefix`. The
one failure is `chromium.emulator` ("menu entry missing: Emulator"), there since
53f09e2 hid the HTML launchers on the full build.

### `_headers`

The current rules are correct for isolation and need no change for coverage:

```
/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: credentialless

/native/*
  Cache-Control: no-cache
```

- Keep `/*` the only rule that sets COOP and COEP. Adding either header to a
  second matching rule (for example `/native/*`) joins the values into
  `credentialless, require-corp`, which browsers reject, and isolation is lost
  without any error. If a subtree ever needs another value, detach first in that
  rule: `! Cross-Origin-Embedder-Policy` followed by the new value.
- Keep COEP `credentialless` on `/*` for Chromium and Firefox. `require-corp`
  passed the same Chromium run (every cross-origin response observed, from
  `fonts.googleapis.com`, `fonts.gstatic.com` and `cojmar.github.io`, carried CORP
  or CORS), and it is the only value Safari accepts, but it blocks any no-cors
  cross-origin image or media without CORP, such as icons of web apps users add.
  Switching is a trade-off for the maintainer, not a fix.
- Optional: Astro's hashed assets never change under the same name, so
  `/_astro/*` can be cached for a year without revalidation:

  ```
  /_astro/*
    Cache-Control: public, max-age=31536000, immutable
  ```

### `_redirects`

`/* /index.html 200` is rejected by Pages ("Infinite loop detected"), and the
deploy log warns about it. The site already runs in single-page mode because there
is no `404.html`, which the deep link check confirms. Removing the line silences
the warning and changes nothing else.

## Browsers

| Browser | Run | Result |
| --- | --- | --- |
| Chromium 159.0.8154.6 (Playwright `chromium-1255`, headless) | yes | isolated, all probed features present: `SharedArrayBuffer`, wasm threads, OPFS, Web Locks, `moveBefore`, CSS `:has()`, service workers |
| Firefox | no | `node_modules` has no `playwright` or `playwright-core`, so Playwright Firefox was not downloaded |
| WebKit | no | same |

To add them, the project would need `playwright` as a devDependency (then
`npx playwright install firefox webkit` into the user cache). It was not added,
because AGENTS.md asks first. The script already runs the boot and feature probe
in Playwright Firefox and WebKit when the package is present; that path has not
been exercised here.

Expected gaps from published compatibility data (MDN), not verified by a run:

- Firefox: supports COEP `credentialless` (since 119), `SharedArrayBuffer` under
  isolation, OPFS, Web Locks and `:has()`. `Element.prototype.moveBefore` is not
  available; `src/dom/browser.ts` uses it to move live tab iframes between windows.
- Safari and WebKit: no COEP `credentialless`, so with the current headers the
  desktop is not cross-origin isolated: no `SharedArrayBuffer`, so the kernel, Dusk
  and GTK (native) cannot start. OPFS, Web Locks and `:has()` exist; `moveBefore`
  does not.
