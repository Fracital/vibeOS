"""Workflow E: Anti-Pixelation UI Fix + 1:1 Edge Fluent + SDF Context Menus + Authentic Profile Menus.

Zero file overlap with Workflows A, B, C, or D:
  E1: src/dom/vibebox/windowCompositorLayer.ts + src/dom/vibebox/vibebox.css (kill forced `image-rendering: pixelated` on native Windows UI canvases!)
  E2: rust/crates/vibe-win/src/ported/modern_context_menu/render.rs (analytic SDF rounded corners, elevation shadows & crisp vector icons for Win 10/11 context menus)
  E3: rust/crates/vibe-win/src/ported/iexplore_edge/chrome.rs (1:1 Microsoft Edge Fluent tabs, pill omnibox, Darcy Reed profile circle, Favorites bar & NTP)
  E4: rust/crates/vibe-win/src/ported/start_menu_exact/profile_menu.rs (authentic per-edition Windows User Profile menus for Win XP / Win 7 / Win 10 / Win 11)
"""

SCHEMA = {
    "type": "object",
    "properties": {
        "files": {"type": "array", "items": {"type": "string"}},
        "verification": {"type": "string"},
        "summary": {"type": "string"},
    },
    "required": ["files", "verification", "summary"],
}

JOBS = [
    (
        "Fix E1: Kill forced image-rendering: pixelated on native Windows canvases",
        """Fix forced nearest-neighbor `image-rendering: pixelated` on native Windows UI canvases in `src/dom/vibebox/windowCompositorLayer.ts` and `src/dom/vibebox/vibebox.css` so anti-aliased fonts, rounded corners, icons, and context menus stay smooth on HiDPI / scaled viewports!

SCOPE: Edit ONLY `src/dom/vibebox/windowCompositorLayer.ts` and `src/dom/vibebox/vibebox.css`.

REQUIREMENTS:
1. In `windowCompositorLayer.ts`: change `canvas.style.imageRendering = 'pixelated'` on `.vbc-native-win-canvas`, `.vbc-shell-overlay-canvas`, and `.vbc-shell-popup-canvas` to `'auto'`!
2. In `vibebox.css`: keep `pixelated` ONLY for explicit nearest-neighbor retro DOS/VGA shader modes, and set `image-rendering: auto;` on `.vbc-native-win-canvas`, `.vbc-shell-overlay-canvas`, `.vbc-shell-popup-canvas`, and native Windows display canvases so text/UI never staircase-pixelates!
3. Zero em/en dashes. Verify with `npx tsc --project tsconfig.dom.json --noEmit` AND `node --test src/dom/vibebox/windowCompositorLayer.test.mjs`.
4. Call `finish`.""",
    ),
    (
        "Fix E2: SDF Anti-Aliased Context Menus & Crisp Icons",
        """Upgrade `rust/crates/vibe-win/src/ported/modern_context_menu/render.rs` so Windows 10 and Windows 11 context menus are 100% smooth and anti-aliased (zero pixelated corners, borders, or icons!).

SCOPE: Edit ONLY `rust/crates/vibe-win/src/ported/modern_context_menu/render.rs`.

REQUIREMENTS:
1. Use `crate::ported::rounded_corners_sdf::{fill_rounded_rect_sdf_rgba32, stroke_rounded_rect_sdf_rgba32, draw_elevation_shadow_rgba32, CornerRadii, ShadowSpec}` for the outer Win 11 8px rounded Acrylic panel, 4px rounded hover highlight pills, and smooth soft drop shadow (replacing any aliased integer corner masks!).
2. Upgrade the Win 11 top command bar icons (`Cut`, `Copy`, `Rename`, `Share`, `Delete`) and menu item checkmarks/radio dots/submenu chevrons to crisp anti-aliased 1.5px vector strokes!
3. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
4. Verify with `cd rust && CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target cargo test -p vibe-win --lib ported::modern_context_menu -- --quiet`.
5. Call `finish`.""",
    ),
    (
        "Fix E3: 1:1 Microsoft Edge Fluent Chrome & NTP",
        """Upgrade Microsoft Edge (`BrowserEdition::Win10` / `BrowserEdition::Win11`) in `rust/crates/vibe-win/src/ported/iexplore_edge/chrome.rs` to look 1:1 like real Microsoft Edge Fluent!

SCOPE: Edit ONLY `rust/crates/vibe-win/src/ported/iexplore_edge/chrome.rs`.

REQUIREMENTS:
1. Use `crate::ported::rounded_corners_sdf::{fill_rounded_rect_sdf_rgba32, stroke_rounded_rect_sdf_rgba32, CornerRadii}` for:
   - Smooth 8px top-rounded active tab merged seamlessly into the light `#F7F7F7` / `#FFFFFF` toolbar, subtle tab separators, crisp `+` New Tab button, and Tab Search chevron on the left.
   - Smooth circular hoverable Back / Forward / Reload buttons (crisp vector arrows & arc).
   - Smooth 14px full-pill Omnibox (`#EFEFEF` idle / `#FFFFFF` focused with `#0067C0` 2px focus ring), padlock security icon, clean URL text via `ported::text_render`, bookmark star icon, Extensions puzzle icon, circular `DR` (`Darcy Reed`) profile avatar badge, and `...` Settings & more menu button!
   - Clean Favorites Bar (`vibeOS`, `GitHub`, `Docs`, `New Tab`) and modern Microsoft Edge New Tab Page (centered rounded search pill + 4 quick-link cards with SDF rounded corners).
2. Keep Classic IE 5/6/9/11 rendering intact and passing all existing tests!
3. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
4. Verify with `cd rust && CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target cargo test -p vibe-win --lib ported::iexplore_edge -- --quiet`.
5. Call `finish`.""",
    ),
    (
        "Fix E4: Authentic Per-Edition Windows User Profile Menus",
        """Build authentic per-edition Windows Start Menu User Profile menus in `rust/crates/vibe-win/src/ported/start_menu_exact/profile_menu.rs` (and export `pub mod profile_menu;` in `rust/crates/vibe-win/src/ported/start_menu_exact/mod.rs`).

SCOPE: Create `rust/crates/vibe-win/src/ported/start_menu_exact/profile_menu.rs` and add `pub mod profile_menu;` to `rust/crates/vibe-win/src/ported/start_menu_exact/mod.rs`.

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Implement `ProfileMenuEra` (`WinXpLuna`, `Win7Aero`, `Win10Fluent`, `Win11Mica`), `ProfileMenuAction` (`ChangeAccountSettings`, `Lock`, `SignOut`, `SwitchUser`, `ManageMicrosoftAccount`), `ProfileMenuState` (default user `Darcy Reed`, email `darcy@vibeos.local`, hovered index, open state), `compute_profile_menu_layout`, `hit_test`, and `render_profile_menu_rgba32`:
   - Win 11 Mica: 8px SDF rounded floating card above the bottom-left Start user pill, circular 40px avatar ring, `Darcy Reed` + `Local Account`, separator, 4px rounded hover rows (`Change account settings`, `Lock`, `Sign out`) with crisp icons & `ported::text_render` AA text.
   - Win 10 Fluent: crisp Acrylic vertical menu anchored to the 48px left rail (`Change account settings`, `Lock`, `Sign out`).
   - Win 7 Aero: 56x56 glossy glass avatar frame with rounded white inner border + hover state (`User Accounts`, `Lock`, `Switch user`, `Log off`).
   - Win XP Luna: 48x48 white-rimmed avatar frame + Luna blue header (`Darcy Reed`, `Log Off`, `Switch User`).
3. Include thorough unit tests covering all 4 eras, hit-testing, and RGBA32 rendering, and verify with `cd rust && CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target cargo test -p vibe-win --lib ported::start_menu_exact -- --quiet`.
4. Call `finish`.""",
    ),
]

phase("Workflow E: Anti-Pixelation UI + SDF Context Menus + 1:1 Edge Fluent + Windows Profile Menus")
res = await parallel(JOBS, lambda j: agent(prompt=j[1], schema=SCHEMA, role=j[0]))
for r in res:
    log(f"DONE {r['files']}: {r['verification']}")
res
