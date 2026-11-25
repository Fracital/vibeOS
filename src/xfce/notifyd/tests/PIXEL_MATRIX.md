# Notifyd session pixel gate (2026-11-25)

This is a capture plan, not a passing result. Run only after the shared
port-vgtk host, real component ThemeEngine, staged SQLite module, and
js-dbus-bus activation guard have landed. The settings dialog also has a separate opt-in native descriptor. Keep the WASM settings dialog for daemon differential captures; use a separate dialog matrix with the WASM daemon on both arms.

## Paired capture conditions

- Ask lil xan for the browser/build slots with disk, RAM and minutes.
- Use the same integrated build and browser version for both modes.
  Run each pair with native-notifyd=0 and native-notifyd=1 respectively.
  Other native switches stay off. Use private independent profiles and
  equivalent guest homes cloned from one seed, never the user's live home.
- Match viewport CSS dimensions, actual device scale (1 and 2), locale,
  text direction, GTK theme, font, icon theme, monitor geometry and
  workarea, panel, wallpaper, opacity, and pointer coordinates. Verify
  actual devicePixelRatio and PNG dimensions, not just browser flags.
  Record the exact build commit, settings, browser, scale and guest input.
- Verify each of the two bus names resolves to the expected owner before
  sending anything, and exactly one notifyd is active. Verify the native
  mode did not also start xfce4-notifyd.wasm. With the switch off the wasm
  owner must remain selectable.
- Send identical guest D-Bus Notify calls (or notify-send with matching
  hints) in both modes. Freeze expiration with timeout=0 for static cases.
  Wait for icon resolution, popup mapping, theme reload and layout;
  capture the original PNG, no resizing or color transformations.
- For a popup, record its physical screenshot rectangle derived from the
  real overlay canvas bounds (wasm) or popup element bounds (native).
  Include shadow and compositing background if present. For stacks use
  the bounding union and record the individual rectangles separately.
  Compare geometry, including origin, before pixel bytes. Capture the
  same surrounding desktop region in both modes to check clipping.
- History comparisons use the same wasm settings dialog, same fixed
  database rows, stable UUIDs, timestamps and timezone, icons, action
  blobs and unread state. First seed via wasm then read and mutate via
  native, and reverse the process. Stop one daemon before starting the
  other; never run simultaneous writers against the same SQLite file.
  Capture history after each transaction has completed. Fix the clock
  or choose timestamps whose displayed relative date stays constant.
- Animation comparisons record the actual opacity, displacement and
  rendered frame, not a wall-clock screenshot taken at an arbitrary
  delay. Capture after each corresponding fade/slide tick where
  observable, including final removal. Keep timing traces separately.
  Do not normalize coordinates, size, opacity or font rasterization to
  make a mismatch disappear.

## Required cases for each browser and scale

| Group | Cases |
| --- | --- |
| Text | summary only, summary and multiline body, long wrapping text, markup, safe link, invalid markup, RTL |
| Icons | theme icon, desktop-entry icon, image-data RGB/RGBA with stride, temporary file icon, missing icon |
| Actions | one button, multiple buttons, icon actions, default action, click and dismissal |
| Gauge | empty, 42 percent, full, with and without text, icon-only |
| Placement | all six locations, stack, wrap, monitor workarea offsets, active/primary/all monitor modes, monitor removal |
| State | update/replacement, critical, DND, muted application, denied critical, pointer enter/motion/leave |
| Animation | opacity-only, slide-only, both, neither; fade/slide steps, hover cancellation, expiration |
| Themes | Default, Smoke, Bright, Retro, XP-Balloon, ZOMG-PONIES!; every supported theme shipped by the build, live theme reload |
| History | initial empty, populated, unread, replacement, transient omitted, DND logging, cached icons, mark read, delete, clear, max-size truncation, restart in opposite mode |

In each group record distinct case names for all listed variants; repeat
static bubble variants for every shipped theme. If a guest supports only
one monitor or a theme is absent, report that case as blocked rather
than silently dropping it. Test input behavior alongside the pixels,
including link dispatch and D-Bus action/closed signal ordering.

## Independent settings dialog differential

Use the immutable ref-aefc3ef site for the WASM settings dialog, and
the integrated candidate with native-notifyd-config=1 only. Launch
xfce4-notifyd-config and compare actual client rectangle and RGBA, not
a standalone widget fixture. Required pages: General, Appearance,
Applications (empty, populated, expanded, muted), Log (empty, populated,
unread, selected, context menu, clear confirmation). Use identical
settings, history, clock, locale, icon assets and guest homes. Start
with the default settings and test state transitions on each page.
The session-pixel.mjs --all-pages runner captures all four initial pages.
Populated and interactive states remain required; an initial-state run
cannot pass the overall settings gate.

## Exact comparator

Save the capture list in private .parity/notifyd-pixels/pairs.json,
with relative PNG paths and physical screenshot rectangles:

```json
[
  {
    "case": "Default/plain",
    "browser": "Chromium",
    "scale": 1,
    "wasm": {"png": "wasm/chromium-1/plain.png", "rect": [400, 56, 384, 100]},
    "native": {"png": "native/chromium-1/plain.png", "rect": [400, 56, 384, 100]}
  }
]
```

The coordinates above are illustrative, not measurements. Repeat every
case for Chromium/Firefox at 1x/2x. Use the installed ImageMagick only
to decode cropped RGBA pixels at 8 bits per channel:

```sh
python3 src/xfce/notifyd/tests/pixel-compare.py .parity/notifyd-pixels/pairs.json > .parity/notifyd-pixels/results.json
```

The comparator fails on missing browser/scale pairs for a submitted
case, different rectangle geometry, or any differing RGBA pixel.
It reports the number, maximum channel difference and bounding box of
differences. A separate checklist against the required cases above
is necessary; an incomplete capture list is not a parity pass.
No tolerance, image resize, or screenshot alignment is allowed.

Run the actual shell 18/18, session 12/12 and GTK WM smoke on both
browsers with the native switch enabled, using the shared test owner's
updated native-aware harness. The existing session smoke that requires
a wasm notifyd process cannot establish the native gate unchanged.
Do not run old parity scripts that use reserved CDP port 9357 or 4321.
