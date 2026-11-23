# Appearance and window manager themes

vibeOS ships the xfce4-appearance-settings dialog (Appearance) and the Style tab of
xfwm4-settings (Window Manager) as native DOM pages in the Settings Manager. Both read and write
the same xfconf channels and properties as upstream (`xsettings` and `xfwm4`), and every setting
that has a browser equivalent changes the running desktop immediately. The window decorations are
drawn by an xfwm4 theme engine that loads real xfwm4 themes (`themerc` plus part images), so the
bundled Arc themes look the way xfwm4 draws them.

## Original upstream source

- xfce4-settings 4.20.5, commit `02ee2a3ff9c83a4fa9ebce73377c61a77e7549f6`
  (<https://gitlab.xfce.org/xfce/xfce4-settings/-/tree/xfce4-settings-4.20.5>):
  - `dialogs/appearance-settings/appearance-dialog.glade`: notebook pages St_yle, _Icons,
    _Fonts and Setti_ngs, frame labels, mnemonics, tooltips and widget order.
  - `dialogs/appearance-settings/main.c`: the xsettings property bindings, the hinting and
    sub-pixel combo mappings (`hintnone` to `hintfull`, `/Xft/Hinting`), the anti-aliasing
    inconsistent state for -1, the custom DPI toggle with `/Xfce/LastCustomDPI`,
    `theme_selection_changed` and `cb_xfwm4_sync_switch_toggled` for "Set matching Xfwm4 theme",
    and `preview_icons` (folder, go-down, audio-volume-high, web-browser).
  - `xfsettingsd/xsettings.xml`: property defaults (DPI 96, Antialias -1, Hinting -1,
    HintStyle `hintnone`, RGBA `none`, MenuImages and ButtonImages true).
- xfwm4 4.20.0, commit `7cadce33226be955fa2677b97a1969701d246b80`
  (<https://gitlab.xfce.org/xfce/xfwm4/-/tree/xfwm4-4.20.0>):
  - `settings-dialogs/xfwm4-dialog.glade` and `settings-dialogs/xfwm4-settings.c`: the Style tab
    (The_me list with Default first, Title fon_t, Title _alignment, the Active and Hidden button
    layout boxes, "Click and drag the buttons to change the layout", button tooltips, insensitive
    controls when the theme's `themerc` fixes `button_layout` or `title_alignment`), and the
    _Style, _Keyboard, _Focus and _Advanced notebook.
  - `src/settings.c` (`loadTheme`): `themerc` keys and the part and button image names
    (`<button>-<state>` with active, inactive, prelight, pressed and toggled states).
  - `src/frame.c` (`frameCreateTitlePixmap`, `frameDrawWin`): the title-1 to title-5 layout with
    `full_width_title`, `title_horizontal_offset`, `button_offset`, `button_spacing`, button
    vertical centering, `title_shadow` and the maximized frame (`borderless_maximize`,
    `frame_border_top`, `maximized_offset`).
  - `src/client.c` (`clientGetButtonPixmap`, `clientGetButtonState`): toggled image fallback and
    inactive windows always using the inactive images.
- Arc theme release 20221218 (<https://github.com/jnsh/arc-theme>), vendored under
  `themes/arc/`. `themes/arc/SOURCE` records the tarball URL and SHA-256 and the SHA-256 of every
  vendored file; the license is `themes/arc/COPYING` (GPL-3.0). The xfwm4 PNGs ship pre-rendered
  in the release, so no image is rendered or redrawn by vibeOS. The GTK palette is computed from
  the vendored `gtk-3.0/_colors.scss` by `src/dom/gtkTheme.ts`.

## vibeOS implementation

- `src/dom/xfwmTheme.ts` and `src/dom/xfwmTheme.css`: the xfwm4 theme engine. Builtin themes
  (Default, Dark, Light) keep the original vibeOS CSS title bar; pixmap themes (Arc, Arc-Dark,
  Arc-Darker, Arc-Lighter) draw the title and border parts and the button states from the theme.
  Title font, title alignment and button layout come from the `xfwm4` channel. Changes apply live
  to every open window.
- `src/dom/gtkTheme.ts` and `src/dom/gtkTheme.css`: applies the xsettings properties to the
  page (GTK theme palette, default and monospace font, DPI, anti-aliasing, window scaling, menu
  and button images).
- `src/dom/appearanceSettings.ts` and `src/dom/appearanceSettings.css`: the Appearance dialog,
  the xfwm4 Style tab, the GtkFontChooser replacement and GTK style mnemonics (Alt plus the
  underlined letter, underlines shown while Alt is held).
- `src/dom/xfconf.ts`: the new xsettings properties, their defaults and validators.
- `tooling/smoke-appearance.mjs`: end to end check with trusted CDP input.

## Remaining deviations from upstream

- Theme lists: upstream Style rows show only the theme name and comment markup (the preview
  column is empty in 4.20); vibeOS adds a small preview (the Arc thumbnails from the release, or
  a color swatch). The Icons list has a single entry, Tango, which is the only bundled icon theme.
- _Add buttons (theme and icon theme archives) are disabled and marked "Not supported in the
  browser", because themes are bundled with the site instead of installed into a home directory.
- Only the bundled GTK themes are offered: Adwaita, Adwaita-dark, Arc, Arc-Dark, Arc-Darker,
  Arc-Lighter, Greybird, HighContrast and the vibeOS Classic default. Only the Arc entries carry a
  full palette; the others keep their previous vibeOS styling.
- The font chooser is a small GtkFontChooser look-alike limited to the fonts bundled with the
  site (Open Sans, Inconsolata, Roboto Mono) and their available styles.
- Anti-aliasing maps to font smoothing and is honored only where the browser supports it.
  Hinting and sub-pixel order have no browser equivalent and are marked unsupported; the
  sub-pixel combo has no per-entry icons.
- Enable editable accelerators, header bars in dialogs, event sounds and input feedback sounds
  are stored in xfconf but have no browser effect and are marked unsupported.
- Window scaling 2x zooms window contents; the panel and title bars keep their size.
- The default monospace font applies to vibeOS terminals and editors, not to the v86 guest
  console.
- The Help button of both dialogs is not present (Settings Manager has no help viewer).
- Stick (T) is drawn and toggles its button state, but vibeOS has a single workspace, so it has
  no further effect. Shade (S) is functional.
- The button layout boxes show the current theme's active button images (Tango icons for the
  builtin themes and for buttons a theme does not draw) instead of the dialog's own icons.
- The button layout boxes add keyboard reordering (Ctrl+Left and Ctrl+Right move a button,
  Delete hides it, Enter shows it again) on top of upstream drag and drop.
- Alt mnemonics work while the Settings window is focused and only for visible labels, as in
  GTK, but the browser may claim some Alt shortcuts before the page sees them.
- The vibeBrowser window keeps its integrated tab strip controls and layout. Its buttons use the
  theme images, scaled to the existing button size; browser windows get no shade or stick
  buttons.
- Arc's GTK palette restyles vibeOS widgets (panel, menus, window backgrounds, views, buttons,
  entries, selections), not GTK widgets; application specific areas such as the editor gutter
  and status bar keep their own colors.
- The Default theme is the original vibeOS title bar, not the xfwm4 Default theme artwork.
