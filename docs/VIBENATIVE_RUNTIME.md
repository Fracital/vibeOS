# vibeNative runtime

The vibeNative runtime runs the vibeOS TypeScript UI (src/dom, src/dom/vibebox) natively: one V8
isolate per app, each on its own OS thread with its own event loop, drawing through vibe-html
(native/vibe-html) instead of a browser. vida asked for it on 2026-12-11: "use v8 engines for each
app with threading and make it seamless with vibeBox and vibeDOS rust". It replaces the "no JS
engine" plan of docs/VIBENATIVE_ROADMAP.md phase C for the UI layer; the engine stays C.

Code: rust/crates/vibe-box/src/native/ (Rust: mod.rs API, rt.rs app thread and host functions,
canvas.rs, text.rs, window.rs GTK window, paths.rs native root, cli.rs), rust/crates/vibe-box/native/
prelude.js (the DOM in JS over the host functions), rust/crates/vibe-box/native/bundle.mjs (rolldown
bundler: TS entry to one classic script plus one CSS file), native/vibe-html/src/core/vh_node.c
(node-level DOM API) and vh_canvas_text.c (FreeType glyphs for canvas text).

## Threads and documents

```
GTK main thread: window, input, presents frames      app thread 1: V8 isolate, event loop, vibe-html doc
  |  Input (mouse, key, wheel, resize) ------------>   timers, microtasks, rAF at the display rate,
  |  <------------ Frame (RGBA, seq, timings)          DOM calls, render on rAF when dirty
  |                                                  app thread 2: ...
```

- vibe-html keeps several documents alive (`vibe_html_doc_open`), one per app. The engine is not
  thread safe, so every call into it takes one process-wide reentrant lock and selects the
  calling app's document first (`native::engine::with_doc`). JS runs in parallel; DOM calls and
  rendering are serialized.
- Each app renders its own document on its own thread when its rAF tick finds it dirty, and
  publishes the frame. The window thread only uploads the newest frame.
- Engine events (click, mousedown, input, focus, wheel and the rest that native/vibe-html's
  events.c fires) reach JS through one hook (`vibe_html_set_event_hook`), on the app thread,
  synchronously, so `preventDefault()` cancels the engine's default action (focus, scrolling,
  text insertion). The engine keeps doing hover, :active, focus, text editing, scrollbars and
  `<select>` popups itself.

## Rust API (`crate::native`)

```rust
let mut spec = native::AppSpec::new("vibebox", repo.join("public"), html);
// root: "/x.png", "x.png" and fetch("/x") resolve under it; nothing outside it is reachable, so
//   CSS from elsewhere goes inline as <style> (url()s in it are root-relative)
// html: the document; native::shell_html(&["/a.css"], "<body markup>") builds one
spec.scripts = vec![bundle_js];         // classic scripts (.js) or ES modules (.mjs), in order
spec.width = 1280; spec.height = 800; spec.dpr = 1.0;
spec.refresh_hz = 60.0;                 // requestAnimationFrame and render rate
spec.main_view = false;                 // when the app opens its own views (below)
spec.storage_dir = Some(native::paths::vibebox_config_dir()); // localStorage.json lives here
spec.hosts = vec![("vm.start".into(), Box::new(|arg: &str| -> String { ... }))];
spec.on_event = Some(Arc::new(|e: native::AppEvent| { ... })); // runs on the app thread
let app = native::spawn(spec)?;          // thread + isolate + document; returns at once
app.send(native::Input::MouseMove { x, y });
app.send(native::Input::Key { down: true, key: "a".into(), code: "KeyA".into(), mods, repeat: false });
let f: Option<Arc<native::Frame>> = app.frame();   // newest frame: w, h, rgba (premultiplied), seq
app.post("vmFrame", "{...}");            // message to JS: vibeNative.onmessage(name, json)
let s = native::Surface::new(640, 480);  // a pixel buffer the Rust side writes (VM frames)
app.bind_surface("vm0", s.clone());     // JS: vibeNative.bindSurface(canvas, "vm0")
s.write(|buf, w, h| { ... });           // RGBA8; the app thread puts it into the canvas next frame
```

Input (all coordinates are CSS px of the page): MouseMove, MouseDelta (pointer lock), MouseButton
(0 left, 1 right, 2 middle), MouseLeave, Wheel (px, positive dy scrolls down), Key (DOM key and
physical code), Text (input method commit), Resize (layout viewport), ScreenSize (innerWidth and
innerHeight only), PointerLockChanged, FullscreenChanged, Message, Eval, Wake, Quit.

AppEvent (to `on_event`): Frame{view}, ViewOpen/ViewMove/ViewClose{id, x, y, w, h}, Cursor(css
name), PointerLock(bool), Fullscreen(bool), Emit{name, json}, Title, Exited(error).

Views: `vibeNative.openView(id, x, y, w, h)` / `moveView` / `closeView(id)` render that page rect
as its own frame (`AppHandle::view_frame(id)`), so one document can back several native windows.
Frames are premultiplied RGBA8 (`native::window::texture` makes a GDK texture);
`native::window::forward_input(widget, key_target, &app, origin)` wires a GTK widget's pointer,
wheel and keys to the app with DOM key and code mapping.

Rendering: each frame tick the app thread puts changed canvases and surfaces into the document,
runs `vibe_html_doc_update`, and when `vibe_html_doc_wants_frame` says something changed, renders
every view. An idle app renders nothing and sleeps until input, a timer or a surface write.

`vibebox native run <script.(js|mjs|ts)> [--css a.css] [--size WxH] [--png out.png]
[--frames N] [--window]` runs one app: headless to PNG, or in a GTK window on `$DISPLAY`.
`.ts` entries are bundled first with bundle.mjs (cached in ~/.cache/vibebox/native).

## JS surface

Globals the prelude defines over the host functions (`__vn`), with browser semantics:

- `window`, `self`, `globalThis`, `document`, `navigator`, `location` (file: URL of the root),
  `history` (no-op), `screen`, `devicePixelRatio`, `innerWidth`, `innerHeight`.
- Nodes: `EventTarget`, `Node`, `Element`, `HTMLElement` and the common subclasses
  (`HTMLDivElement`, `HTMLInputElement`, `HTMLButtonElement`, `HTMLSelectElement`,
  `HTMLTextAreaElement`, `HTMLCanvasElement`, `HTMLImageElement`, `HTMLAnchorElement`,
  `HTMLLabelElement`, `HTMLOptionElement`, `HTMLIFrameElement` as an empty box), `SVGElement`,
  `Text`, `Comment`, `DocumentFragment`, `Document`. Every node is a lexbor node in the app's
  vibe-html document; JS wrappers are cached per node, so identity holds.
- Tree: `appendChild`, `insertBefore`, `removeChild`, `replaceChild`, `remove`, `append`,
  `prepend`, `before`, `after`, `replaceWith`, `replaceChildren`, `cloneNode`, `contains`,
  `parentNode`, `parentElement`, `childNodes`, `children`, `firstChild`, `lastChild`,
  `firstElementChild`, `lastElementChild`, `nextSibling`, `previousSibling`,
  `nextElementSibling`, `previousElementSibling`, `childElementCount`, `isConnected`,
  `ownerDocument`, `getRootNode`. Removed nodes are detached, never destroyed, so a wrapper stays
  valid and can be inserted again.
- Content: `textContent`, `innerText`, `innerHTML` and `outerHTML` (get and set; set parses
  with lexbor), `insertAdjacentHTML`, `insertAdjacentElement`, `insertAdjacentText`,
  `nodeValue` and `data` on text nodes.
- Attributes: `getAttribute`, `setAttribute`, `removeAttribute`, `hasAttribute`,
  `toggleAttribute`, `getAttributeNames`, `attributes`, `id`, `className`, `classList`
  (add, remove, toggle, contains, replace, iteration), `dataset`, `style` (properties in camel
  case and `setProperty`, `getPropertyValue`, `removeProperty`, `cssText`), `title`, `hidden`,
  `tabIndex`, `disabled`, `value`, `checked`, `selected`, `selectedIndex`, `options`, `type`,
  `name`, `placeholder`, `src`, `href`, `alt`, `htmlFor`, `width` and `height` on canvas and img.
- Queries: `getElementById`, `querySelector`, `querySelectorAll`, `getElementsByClassName`,
  `getElementsByTagName`, `matches`, `closest` (lexbor selectors).
- Geometry from vibe-html layout: `getBoundingClientRect`, `getClientRects`, `offsetWidth`,
  `offsetHeight`, `offsetLeft`, `offsetTop`, `offsetParent`, `clientWidth`, `clientHeight`,
  `scrollWidth`, `scrollHeight`, `scrollTop`, `scrollLeft`, `scrollTo`, `scrollBy`,
  `scrollIntoView`, `document.elementFromPoint`, `getComputedStyle` (inline declarations plus
  `display`, `width`, `height` from layout).
- Events: `addEventListener` (capture, once, passive, signal), `removeEventListener`,
  `dispatchEvent`, `on<type>` properties, capture and bubble phases along the real parent chain
  to `document` and `window`. `Event`, `CustomEvent`, `UIEvent`, `MouseEvent`, `PointerEvent`
  (synthesized before each mouse event), `WheelEvent`, `KeyboardEvent`, `FocusEvent`,
  `InputEvent`. `dblclick` is synthesized from two clicks. `setPointerCapture` retargets
  pointer and mouse moves. Focus: `focus()`, `blur()`, `document.activeElement`.
- Loop: `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval`, `queueMicrotask`,
  `requestAnimationFrame` (at `refresh_hz`), `cancelAnimationFrame`, `requestIdleCallback`,
  `performance.now`, `Promise` (V8; microtasks run after every task).
- Canvas: `getContext('2d')` with `fillRect`, `clearRect`, `fillStyle` (CSS colors),
  `putImageData`, `getImageData`, `createImageData`, `drawImage` (canvas or ImageData sources),
  `save` and `restore` (state only); `ImageData`. Pixels live in Rust and reach vibe-html once per
  frame when dirty. `vibeNative.bindSurface(canvas, name)` shows a Rust `Surface` in a canvas
  with no JS copy.
- Data: `fetch` (local files under `root`, `file:`, `http:` and `https:` through curl on a host
  thread; `Response` with `text`, `json`, `arrayBuffer`, `blob`, `ok`, `status`, `headers`),
  `localStorage` and `sessionStorage` (localStorage persists to
  ~/.local/share/vibebox/native/<app>/localStorage.json), `TextEncoder`, `TextDecoder`, `URL`,
  `URLSearchParams`, `atob`, `btoa`, `structuredClone`, `crypto.getRandomValues`,
  `crypto.randomUUID`, `AbortController`, `Blob`, `matchMedia` (width and height queries,
  `prefers-color-scheme: light`), `ResizeObserver` (rects compared each frame),
  `MutationObserver` (childList, attributes and characterData records from the prelude's own
  mutation paths), `IntersectionObserver` (everything intersecting).
- `vibeNative`: `host(name, arg)` calls a Rust host function (string in, string out),
  `onmessage` receives `AppHandle::post`, `bindSurface(canvas, name)`, `frameStats()`.

Not implemented: iframes with content, Web Workers, WebAssembly-backed browser APIs beyond V8's
own `WebAssembly`, IndexedDB, WebGL, media elements, CSSOM sheets (`document.styleSheets` is
empty), selection ranges beyond text controls. Unknown properties on elements behave like
plain JS properties.

## Native root

The native vibeOS sees `$XDG_DATA_HOME/vibeos` (default ~/.local/share/vibeos, override with
`VIBEOS_NATIVE_ROOT`) as `/`. `crate::native::paths` resolves it for both the native vibeOS and the
standalone vibebox:

```
<root>/bin  usr/bin  usr/share  etc/passwd  var/cache  var/lib  tmp
<root>/home/<user>/.config  .local/share  .cache  Desktop  Documents  Downloads
<root>/home/<user>/.config/vibebox/            vibeBox settings and the VM list (localStorage.json)
<root>/home/<user>/vibeBox VMs/<VM name>/      config, disk overlays, saved states, screenshots, logs
```

`<user>` is `$VIBEOS_USER`, else `$USER`, else `user`. The root is the upper layer of an overlay:

- Writes always land in the root (`paths::resolve_write`), parents created.
- Reads take the root's file when it exists, else the lower layer: the files the browser build
  loads from the site and the edge, which on a checkout is public/, else the network cache
  `<root>/var/cache/vibeos-net` filled on demand (`paths::resolve_read`).
- Deleting a lower-layer file needs a whiteout in the root (not implemented yet).
- `paths::ensure()` creates the tree and `etc/passwd` on first start.
