# Isolated JavaScript and WebAssembly application packages

The vibeOS WebAssembly app manager accepts a version 1 manifest over HTTP(S).
It supports JavaScript ES modules, a paired `.wasm` binary, Emscripten ES module
factories, standalone WebAssembly, and named binary assets. Application code
executes in an iframe with `sandbox="allow-scripts"`, an opaque security origin,
and a restrictive CSP. It has no direct access to the parent desktop or its
guest filesystem.

The loader lives in `src/dom/wasmApps.ts`. The runtime lives in
`public/wasm-apps/runtime.html`. The bundled Counter and Emscripten Console
examples continue to run through this exact package and sandbox pipeline.

The manifest declares `version`, `id`, `title`, `runtime`, `js` and/or `wasm`,
plus optional `assets` with `name`, `path`, and MIME `type`. File paths are
relative to the manifest directory; absolute URLs, directory escapes, query
strings and hash fragments are rejected. Package JavaScript may import
nested `.js` or `.mjs` modules using literal relative ES module specifiers.
The loader fetches these dependencies recursively, then rewrites the imports
to sandbox-owned Blob URLs before evaluating the entry point. Literal dynamic
imports work as well. Bare specifiers, variable dynamic imports, cyclic imports,
and ESM files that depend on external network assets are unsupported.

Manifests are capped at 64 KiB, individual files at 24 MiB, total package
downloads at 48 MiB, and additional assets at 12 entries. The recursive module
graph is capped at 24 modules and 1 MiB of JavaScript source per module.
Downloads use streaming byte checks so oversized responses fail before
buffering the entire response. Fetch requests omit credentials and reject
HTTP redirects. Installation registers manifest metadata; the executable
package is downloaded again on launch. A missing file, invalid manifest,
module escape or oversized module produces an application error without
executing the incomplete package.

Each launch creates a separate sandbox iframe and message channel. Closing its
desktop window aborts package loading, closes the channel, removes the iframe,
and releases the sandbox-owned Blob URLs when its context terminates. Guest apps
can publish bounded status, title and log messages through the channel.
The sandbox CSP disallows outbound network requests. These limits contain
package loading and isolate application privileges, but browser scripting
cannot enforce a hard CPU or WebAssembly memory quota against malicious
infinite loops. The browser also does not expose arbitrary local guest files
to the sandbox runtime.

`tooling/smoke-wasm-apps.mjs` uses real Chrome CDP on the Astro server to
launch the bundled counter, run compiled WebAssembly, check named assets,
install/uninstall a manifest, and load a nested static and dynamic JS import
graph with compiled `.wasm` exports. It tests missing, escaping and oversized
import failures and iframe teardown. `tooling/smoke-wasm-security.mjs` verifies
opaque origin, blocked parent access, blocked outbound fetch, Emscripten stdout,
invalid manifests, and restoration of the original registration storage.

Relevant platform documentation:

- [HTML iframe sandbox](https://html.spec.whatwg.org/multipage/iframe-embed-object.html#attr-iframe-sandbox)
- [Content Security Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/CSP)
- [JavaScript modules](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Modules)
- [WebAssembly JavaScript API](https://developer.mozilla.org/en-US/docs/WebAssembly/JavaScript_interface)
