"""Workflow F: Authentic Per-Edition Tray Flyouts (Calendar, Volume Mixer, Network) & Bilinear Icon Resampler.

Zero file overlap with Workflows A-E or active subagents.
Creates `rust/crates/vibe-win/src/ported/tray_flyouts/{calendar.rs, volume_mixer.rs, network.rs, icon_resample.rs}`
so Win 2K/XP, Win 7 Aero, Win 10 Fluent, and Win 11 WinUI 3 each have 1:1 authentic tray flyouts and
corruption-free bilinear taskbar icon rendering!
"""

SCHEMA = {
    "type": "object",
    "properties": {
        "file": {"type": "string"},
        "tests_passed": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["file", "tests_passed", "summary"],
}

JOBS = [
    (
        "Build 1:1 Per-Edition Calendar & Clock Flyout (XP/Win7/Win10/Win11)",
        """Build `rust/crates/vibe-win/src/ported/tray_flyouts/calendar.rs` implementing authentic per-edition Windows Clock & Calendar tray flyouts.

SCOPE: Create ONLY `rust/crates/vibe-win/src/ported/tray_flyouts/calendar.rs` (do NOT edit `ported/mod.rs` yet).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Implement `TrayFlyoutEra` (`Classic2kXp`, `Win7Aero`, `Win10Fluent`, `Win11Mica`), `CalendarFlyoutState` (year, month, day, hour, minute, second, selected_day, view_month, view_year, focus_minutes), `render_calendar_flyout_rgba32(state, width, height)` using `crate::ported::text_render` and `crate::ported::rounded_corners_sdf`:
   - Win 7 Aero: Authentic analog clock face with live hour/minute/second hands on the right + 7-column monthly calendar grid on the left + `Change date and time settings...` blue link at bottom, Aero glass border.
   - Win 10 Fluent: Tall Acrylic panel with large live digital clock (`1:47:02 PM`), accented date subtitle (`Monday, December 14, 2026`), 7-col calendar with solid accent square on today + crisp border on selected day, `Show agenda` / `No events` footer.
   - Win 11 WinUI 3: 8px SDF rounded Mica floating card (`Monday, December 14`), 7-col calendar with circular blue pill on today, crisp prev/next chevrons, collapsible header button, and Focus timer (`30 mins` + `Focus` pill button).
3. Include interactive `handle_click` (prev/next month, select day, toggle focus) and thorough unit tests verifying all 4 eras, leap-year/calendar math, and rendering!
4. Call `finish`.""",
    ),
    (
        "Build 1:1 Per-Edition Volume & Volume Mixer Flyout (XP/Win7/Win10/Win11)",
        """Build `rust/crates/vibe-win/src/ported/tray_flyouts/volume_mixer.rs` implementing authentic per-edition Windows Volume & Volume Mixer tray flyouts.

SCOPE: Create ONLY `rust/crates/vibe-win/src/ported/tray_flyouts/volume_mixer.rs` (do NOT edit `ported/mod.rs` yet).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Implement `VolumeEra` (`Classic2kXp`, `Win7Aero`, `Win10Fluent`, `Win11Mica`), `AudioChannel` (`Device`, `SystemSounds`, app channels), `VolumeFlyoutState` (master_volume 0..=100, muted, mixer_expanded, output_device, channels), `render_volume_flyout_rgba32` using `crate::ported::text_render` and `crate::ported::rounded_corners_sdf`:
   - Classic Win 2K/XP: Compact vertical 3D beveled trackbar + `Mute` checkbox + `Volume` header.
   - Win 7 Aero: Glossy Aero vertical slider with live green audio level meter bar + mute icon button + `Mixer` link expanding into the multi-channel Volume Mixer (`Speakers`, `System Sounds`, active apps).
   - Win 10 Fluent: Clean horizontal Acrylic bar (`Speakers (High Definition Audio) ^`), crisp speaker mute glyph, horizontal accent slider with thumb + large numeric volume readout (`75`).
   - Win 11 WinUI 3: 8px SDF rounded Mica card with horizontal rounded accent slider, circular thumb with white ring, speaker mute toggle, output device chevron, and expandable per-app Volume Mixer sliders.
3. Include interactive `handle_click` / `handle_drag` (set volume, toggle mute, toggle mixer) and thorough unit tests verifying all 4 eras and clamping!
4. Call `finish`.""",
    ),
    (
        "Build 1:1 Per-Edition Network & Quick Settings Flyout (Win7/Win10/Win11)",
        """Build `rust/crates/vibe-win/src/ported/tray_flyouts/network.rs` implementing authentic per-edition Windows Network / Quick Settings tray flyouts.

SCOPE: Create ONLY `rust/crates/vibe-win/src/ported/tray_flyouts/network.rs` (do NOT edit `ported/mod.rs` yet).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Implement `NetworkEra` (`Classic2kXp`, `Win7Aero`, `Win10Fluent`, `Win11Mica`), `NetworkEntry`, `NetworkFlyoutState` (wifi_enabled, bluetooth_enabled, airplane_mode, night_light, brightness 0..=100, volume 0..=100, networks), `render_network_flyout_rgba32` using `crate::ported::text_render` and `crate::ported::rounded_corners_sdf`:
   - Win 7 Aero: `Currently connected to: vibeOS LAN / Internet access` + Wi-Fi signal bars + `Open Network and Sharing Center` link.
   - Win 10 Fluent: Acrylic network list (`vibeOS-5G Connected, secured`, `Ethernet`), `Network & Internet settings` link, bottom toggle tiles (`Wi-Fi`, `Airplane mode`, `Mobile hotspot`).
   - Win 11 WinUI 3: 8px SDF rounded Mica Quick Settings card with 3x2 rounded toggle tiles (`Wi-Fi`, `Bluetooth`, `Airplane mode`, `Battery saver`, `Night light`, `Accessibility`), crisp Brightness & Volume sliders, and battery/settings footer.
3. Include interactive `handle_click` and thorough unit tests covering all 4 eras!
4. Call `finish`.""",
    ),
    (
        "Build Bilinear Premultiplied Icon Resampler & Exact Context-Menu Positioning Helper",
        """Build `rust/crates/vibe-win/src/ported/tray_flyouts/icon_resample.rs` providing:
1. High-quality premultiplied-alpha bilinear / area-average RGBA icon resampler (`blit_rgba_bilinear_premul`) so 48x48/32x32 Windows PE icons scaled to 16x16, 20x20, or 24x24 on the taskbar NEVER appear corrupt, jagged, or dark-fringed!
2. Exact Win32 `TrackPopupMenuEx` context menu screen-clamping & positioning solver (`place_context_menu_rect(anchor_x, anchor_y, menu_w, menu_h, work_area, taskbar_rect)`) that matches real Windows `user32!TrackPopupMenuEx` (flips upward above cursor when near taskbar/bottom edge, flips left when near right edge, NEVER overlaps the taskbar or clips off-screen!).

SCOPE: Create ONLY `rust/crates/vibe-win/src/ported/tray_flyouts/icon_resample.rs` (do NOT edit `ported/mod.rs` yet).

REQUIREMENTS:
1. `#![forbid(unsafe_code)]`, zero warnings, zero em/en dashes, zero `wave N` tags.
2. Include thorough unit tests covering premultiplied alpha blending (zero dark halo on transparent edges!), exact downscale accuracy (`48x48 -> 24x24`, `48x48 -> 16x16`), and all 4 corner/taskbar flip cases of `place_context_menu_rect`!
3. Call `finish`.""",
    ),
]

phase("Workflow F: 1:1 Per-Edition Calendar, Volume Mixer, Network Flyouts & Bilinear Icon Resampler + Context Menu Placement")
res = await parallel(JOBS, lambda j: agent(prompt=j[1], schema=SCHEMA, role=j[0]))
for r in res:
    log(f"DONE {r['file']}: tests={r['tests_passed']}")
res
