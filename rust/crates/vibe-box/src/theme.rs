//! Live Linux desktop GTK/XFCE theme detection, vibeOS palette mapping, native GTK4 CSD
//! HeaderBar / shadow integration, and X11 monitor-centered window placement.

use std::cell::Cell;
use std::ffi::{c_char, c_int, c_ulong, c_void};
use std::path::PathBuf;
use std::process::Command;

use gtk4 as gtk;
use gtk::prelude::*;
use gtk::{gdk, glib};

/// Palette matching `GtkPalette` in `src/dom/gtkTheme.ts`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GtkPalette {
	pub base: &'static str,
	pub text: &'static str,
	pub bg: &'static str,
	pub fg: &'static str,
	pub selected_bg: &'static str,
	pub selected_fg: &'static str,
	pub borders: &'static str,
	pub link: &'static str,
	pub insensitive_fg: &'static str,
	pub header_bg: &'static str,
	pub header_fg: &'static str,
	pub header_border: &'static str,
	pub menu_bg: &'static str,
	pub panel_bg: &'static str,
	pub panel_fg: &'static str,
	pub entry_bg: &'static str,
	pub entry_border: &'static str,
	pub button_bg: &'static str,
	pub button_border: &'static str,
	pub close_hover_bg: &'static str,
	pub close_active_bg: &'static str,
	pub corner_radius_px: u8,
	pub dark: bool,
	pub header_dark: bool,
}

/// Detected desktop theme with canonical name, xfwm4 theme name, and resolved palette.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ThemeInfo {
	/// Raw or canonical GTK theme name (for example "Arc-Dark", "Arc", "Adwaita").
	pub name: String,
	/// Matching xfwm4 decoration theme name.
	pub xfwm_name: String,
	/// Theme family identifier ("arc", "adwaita", "greybird", "generic").
	pub family: &'static str,
	pub palette: GtkPalette,
}

const ARC_LIGHT: GtkPalette = GtkPalette {
	base: "#ffffff",
	text: "#5c616c",
	bg: "#f5f6f7",
	fg: "#5c616c",
	selected_bg: "#5294e2",
	selected_fg: "#ffffff",
	borders: "#dcdfe3",
	link: "#2679db",
	insensitive_fg: "rgb(92 97 108 / 0.55)",
	header_bg: "#e7e8eb",
	header_fg: "rgb(92 97 108 / 0.8)",
	header_border: "#d5d7dd",
	menu_bg: "#ffffff",
	panel_bg: "#2b2e39",
	panel_fg: "#bac3cf",
	entry_bg: "#ffffff",
	entry_border: "#cfd6e6",
	button_bg: "#fbfbfc",
	button_border: "#cfd6e6",
	close_hover_bg: "#cc575d",
	close_active_bg: "#b94a50",
	corner_radius_px: 4,
	dark: false,
	header_dark: false,
};

const ARC_DARK: GtkPalette = GtkPalette {
	base: "#404552",
	text: "#d3dae3",
	bg: "#383c4a",
	fg: "#d3dae3",
	selected_bg: "#5294e2",
	selected_fg: "#ffffff",
	borders: "#2b2e39",
	link: "#a9caf1",
	insensitive_fg: "rgb(211 218 227 / 0.45)",
	header_bg: "#2f343f",
	header_fg: "rgb(211 218 227 / 0.8)",
	header_border: "#262a33",
	menu_bg: "#383c4a",
	panel_bg: "#2b2e39",
	panel_fg: "#bac3cf",
	entry_bg: "#404552",
	entry_border: "#2b2e39",
	button_bg: "#444a58",
	button_border: "#2b2e39",
	close_hover_bg: "#cc575d",
	close_active_bg: "#b94a50",
	corner_radius_px: 4,
	dark: true,
	header_dark: true,
};

const ARC_DARKER: GtkPalette = GtkPalette {
	base: "#ffffff",
	text: "#5c616c",
	bg: "#f5f6f7",
	fg: "#5c616c",
	selected_bg: "#5294e2",
	selected_fg: "#ffffff",
	borders: "#dcdfe3",
	link: "#2679db",
	insensitive_fg: "rgb(92 97 108 / 0.55)",
	header_bg: "#2f343f",
	header_fg: "rgb(211 218 227 / 0.8)",
	header_border: "#262a33",
	menu_bg: "#ffffff",
	panel_bg: "#2b2e39",
	panel_fg: "#bac3cf",
	entry_bg: "#ffffff",
	entry_border: "#cfd6e6",
	button_bg: "#fbfbfc",
	button_border: "#cfd6e6",
	close_hover_bg: "#cc575d",
	close_active_bg: "#b94a50",
	corner_radius_px: 4,
	dark: false,
	header_dark: true,
};

const ARC_LIGHTER: GtkPalette = GtkPalette {
	panel_bg: "#e7e8eb",
	panel_fg: "#5c616c",
	..ARC_LIGHT
};

const ADWAITA_LIGHT: GtkPalette = GtkPalette {
	base: "#ffffff",
	text: "#333334",
	bg: "#fafafb",
	fg: "#323233",
	selected_bg: "#3584e4",
	selected_fg: "#ffffff",
	borders: "rgb(0 0 0 / 0.15)",
	link: "#1b6acb",
	insensitive_fg: "rgb(50 50 51 / 0.5)",
	header_bg: "#ebebed",
	header_fg: "#323233",
	header_border: "rgb(0 0 0 / 0.12)",
	menu_bg: "#ffffff",
	panel_bg: "#242424",
	panel_fg: "#ffffff",
	entry_bg: "#ffffff",
	entry_border: "rgb(0 0 0 / 0.18)",
	button_bg: "#ebebed",
	button_border: "rgb(0 0 0 / 0.15)",
	close_hover_bg: "#e01b24",
	close_active_bg: "#c01c28",
	corner_radius_px: 8,
	dark: false,
	header_dark: false,
};

const ADWAITA_DARK: GtkPalette = GtkPalette {
	base: "#1d1d20",
	text: "#ffffff",
	bg: "#222226",
	fg: "#ffffff",
	selected_bg: "#3584e4",
	selected_fg: "#ffffff",
	borders: "rgb(255 255 255 / 0.15)",
	link: "#78aeed",
	insensitive_fg: "rgb(255 255 255 / 0.5)",
	header_bg: "#2e2e32",
	header_fg: "#ffffff",
	header_border: "rgb(0 0 0 / 0.36)",
	menu_bg: "#36363a",
	panel_bg: "#1d1d20",
	panel_fg: "#ffffff",
	entry_bg: "#303034",
	entry_border: "rgb(255 255 255 / 0.15)",
	button_bg: "#36363a",
	button_border: "rgb(255 255 255 / 0.15)",
	close_hover_bg: "#e01b24",
	close_active_bg: "#c01c28",
	corner_radius_px: 8,
	dark: true,
	header_dark: true,
};

const GREYBIRD_LIGHT: GtkPalette = GtkPalette {
	base: "#fcfcfc",
	text: "#212121",
	bg: "#cecece",
	fg: "#3c3c3c",
	selected_bg: "#398ee7",
	selected_fg: "#ffffff",
	borders: "#828282",
	link: "#2a76c6",
	insensitive_fg: "rgb(60 60 60 / 0.5)",
	header_bg: "#c4c4c4",
	header_fg: "#3c3c3c",
	header_border: "#828282",
	menu_bg: "#fcfcfc",
	panel_bg: "#2c2c2c",
	panel_fg: "#eeeeee",
	entry_bg: "#fcfcfc",
	entry_border: "#9a9a9a",
	button_bg: "#d8d8d8",
	button_border: "#8c8c8c",
	close_hover_bg: "#d41919",
	close_active_bg: "#b01515",
	corner_radius_px: 4,
	dark: false,
	header_dark: false,
};

const GREYBIRD_DARK: GtkPalette = GtkPalette {
	base: "#2d2e30",
	text: "#ffffff",
	bg: "#3b3e3f",
	fg: "#eeeeec",
	selected_bg: "#145ba6",
	selected_fg: "#ffffff",
	borders: "#1d1f1f",
	link: "#5294e2",
	insensitive_fg: "rgb(238 238 236 / 0.5)",
	header_bg: "#323536",
	header_fg: "#eeeeec",
	header_border: "#1d1f1f",
	menu_bg: "#2d2e30",
	panel_bg: "#262829",
	panel_fg: "#eeeeec",
	entry_bg: "#2d2e30",
	entry_border: "#1d1f1f",
	button_bg: "#444748",
	button_border: "#1d1f1f",
	close_hover_bg: "#d41919",
	close_active_bg: "#b01515",
	corner_radius_px: 4,
	dark: true,
	header_dark: true,
};

/// Resolves a raw GTK / XFCE theme string (such as `"Arc-Dark"`, `"Arc:dark"`, `"Arc-Darker"`,
/// `"Adwaita"`, `"Greybird-dark"`) into a vibeOS-compatible `ThemeInfo`.
pub fn resolve_theme_name(raw: &str) -> ThemeInfo {
	let trimmed = raw.trim().trim_matches('\'').trim_matches('"').trim();
	let (base_raw, variant_suffix) = match trimmed.split_once(':') {
		Some((b, v)) => (b.trim(), Some(v.trim().to_ascii_lowercase())),
		None => (trimmed, None),
	};
	let prefer_dark = variant_suffix.as_deref() == Some("dark");
	let lower = base_raw.to_ascii_lowercase();

	if lower == "arc-dark" || lower == "arc-dark-solid" || (lower == "arc" && prefer_dark) {
		return ThemeInfo {
			name: if lower.ends_with("-solid") { "Arc-Dark-solid".into() } else { "Arc-Dark".into() },
			xfwm_name: "Arc-Dark".into(),
			family: "arc",
			palette: ARC_DARK,
		};
	}
	if lower == "arc-darker" || lower == "arc-darker-solid" {
		return ThemeInfo {
			name: if lower.ends_with("-solid") { "Arc-Darker-solid".into() } else { "Arc-Darker".into() },
			xfwm_name: "Arc-Darker".into(),
			family: "arc",
			palette: ARC_DARKER,
		};
	}
	if lower == "arc-lighter" || lower == "arc-lighter-solid" {
		return ThemeInfo {
			name: "Arc-Lighter".into(),
			xfwm_name: "Arc".into(),
			family: "arc",
			palette: ARC_LIGHTER,
		};
	}
	if lower == "arc" || lower == "arc-solid" || lower.starts_with("arc-") {
		let dark = prefer_dark || lower.contains("dark");
		return ThemeInfo {
			name: if dark { "Arc-Dark".into() } else { "Arc".into() },
			xfwm_name: if dark { "Arc-Dark".into() } else { "Arc".into() },
			family: "arc",
			palette: if dark { ARC_DARK } else { ARC_LIGHT },
		};
	}
	if lower.starts_with("greybird") {
		let dark = prefer_dark || lower.contains("dark");
		return ThemeInfo {
			name: if dark { "Greybird-dark".into() } else { "Greybird".into() },
			xfwm_name: if dark { "Greybird-dark".into() } else { "Greybird".into() },
			family: "greybird",
			palette: if dark { GREYBIRD_DARK } else { GREYBIRD_LIGHT },
		};
	}
	if lower.starts_with("adwaita") || lower.starts_with("adw-gtk3") {
		let dark = prefer_dark || lower.contains("dark");
		return ThemeInfo {
			name: if base_raw.is_empty() {
				if dark { "Adwaita-dark".into() } else { "Adwaita".into() }
			} else if dark && !lower.contains("dark") {
				format!("{base_raw}-dark")
			} else {
				base_raw.to_string()
			},
			xfwm_name: "Default".into(),
			family: "adwaita",
			palette: if dark { ADWAITA_DARK } else { ADWAITA_LIGHT },
		};
	}

	let dark = prefer_dark || lower.ends_with("-dark") || lower.contains("-dark-");
	let name = if base_raw.is_empty() {
		if dark { "Adwaita-dark".into() } else { "Adwaita".into() }
	} else {
		base_raw.to_string()
	};
	ThemeInfo {
		name,
		xfwm_name: "Default".into(),
		family: "generic",
		palette: if dark { ADWAITA_DARK } else { ADWAITA_LIGHT },
	}
}

fn cmd_stdout(prog: &str, args: &[&str]) -> Option<String> {
	let out = Command::new(prog).args(args).output().ok()?;
	if !out.status.success() {
		return None;
	}
	let s = String::from_utf8_lossy(&out.stdout).trim().trim_matches('\'').trim_matches('"').trim().to_string();
	(!s.is_empty()).then_some(s)
}

/// Parses `gtk-theme-name` and `gtk-application-prefer-dark-theme` from a GTK `settings.ini`.
pub fn parse_gtk_settings_ini(contents: &str) -> Option<String> {
	let mut theme: Option<String> = None;
	let mut prefer_dark = false;
	for line in contents.lines() {
		let line = line.trim();
		if line.is_empty() || line.starts_with('#') || line.starts_with('[') {
			continue;
		}
		if let Some((k, v)) = line.split_once('=') {
			let k = k.trim();
			let v = v.trim().trim_matches('"').trim_matches('\'');
			if k == "gtk-theme-name" && !v.is_empty() {
				theme = Some(v.to_string());
			} else if k == "gtk-application-prefer-dark-theme" {
				prefer_dark = matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes");
			}
		}
	}
	theme.map(|t| if prefer_dark && !t.to_ascii_lowercase().contains("dark") { format!("{t}:dark") } else { t })
}

fn config_dir() -> Option<PathBuf> {
	if let Some(d) = std::env::var_os("XDG_CONFIG_HOME") {
		if !d.is_empty() {
			return Some(PathBuf::from(d));
		}
	}
	Some(PathBuf::from(std::env::var_os("HOME")?).join(".config"))
}

fn unescape_xml_attr(s: &str) -> String {
	if !s.contains('&') {
		return s.to_string();
	}
	s.replace("&amp;", "&")
		.replace("&lt;", "<")
		.replace("&gt;", ">")
		.replace("&quot;", "\"")
		.replace("&apos;", "'")
}

fn xml_attr<'a>(tag: &'a str, attr: &str) -> Option<&'a str> {
	let bytes = tag.as_bytes();
	let ab = attr.as_bytes();
	let mut i = 0;
	while i + ab.len() + 2 <= bytes.len() {
		if &bytes[i..i + ab.len()] == ab
			&& (i == 0 || bytes[i - 1].is_ascii_whitespace())
			&& bytes[i + ab.len()] == b'='
		{
			let q = bytes[i + ab.len() + 1];
			if q == b'"' || q == b'\'' {
				let start = i + ab.len() + 2;
				if let Some(rel_end) = bytes[start..].iter().position(|&b| b == q) {
					return Some(&tag[start..start + rel_end]);
				}
			}
		}
		i += 1;
	}
	None
}

/// Parses `<property name="prop_name" ... value="..."/>` from an xfconf per-channel XML file.
pub fn parse_xfconf_xml_property(contents: &str, prop_name: &str) -> Option<String> {
	let mut rest = contents;
	while let Some(pos) = rest.find("<property") {
		rest = &rest[pos + 9..];
		if !rest.as_bytes().first().is_some_and(|b| b.is_ascii_whitespace()) {
			continue;
		}
		let Some(end) = rest.find('>') else { break };
		let tag = &rest[..end];
		rest = &rest[end + 1..];
		if xml_attr(tag, "name") == Some(prop_name) {
			if let Some(val) = xml_attr(tag, "value") {
				let unescaped = unescape_xml_attr(val);
				let trimmed = unescaped.trim();
				if !trimmed.is_empty() {
					return Some(trimmed.to_string());
				}
			}
		}
	}
	None
}

fn read_xfconf_xml(rel: &str, prop_name: &str) -> Option<String> {
	let path = config_dir()?.join(rel);
	let text = std::fs::read_to_string(path).ok()?;
	parse_xfconf_xml_property(&text, prop_name)
}

fn read_settings_ini(rel: &str) -> Option<String> {
	let path = config_dir()?.join(rel);
	let text = std::fs::read_to_string(path).ok()?;
	parse_gtk_settings_ini(&text)
}

/// Detects the live Linux desktop GTK / XFCE theme.
/// Priority: `GTK_THEME` -> direct pure-Rust config reads (`xfce4/xfconf/.../xsettings.xml`,
/// `xfwm4.xml`, `gtk-4.0/settings.ini`, `gtk-3.0/settings.ini`) -> subprocess fallback
/// (`xfconf-query`, `gsettings`) only when no config file yielded a theme -> `Adwaita`.
pub fn detect_desktop_theme() -> ThemeInfo {
	if let Ok(v) = std::env::var("GTK_THEME") {
		if !v.trim().is_empty() {
			return resolve_theme_name(&v);
		}
	}
	if let Some(v) = read_xfconf_xml("xfce4/xfconf/xfce-perchannel-xml/xsettings.xml", "ThemeName") {
		return resolve_theme_name(&v);
	}
	if let Some(v) = read_xfconf_xml("xfce4/xfconf/xfce-perchannel-xml/xfwm4.xml", "theme") {
		return resolve_theme_name(&v);
	}
	if let Some(v) = read_settings_ini("gtk-4.0/settings.ini") {
		return resolve_theme_name(&v);
	}
	if let Some(v) = read_settings_ini("gtk-3.0/settings.ini") {
		return resolve_theme_name(&v);
	}
	if let Some(v) = cmd_stdout("xfconf-query", &["-c", "xsettings", "-p", "/Net/ThemeName"]) {
		return resolve_theme_name(&v);
	}
	if let Some(v) = cmd_stdout("xfconf-query", &["-c", "xfwm4", "-p", "/general/theme"]) {
		return resolve_theme_name(&v);
	}
	if let Some(v) = cmd_stdout("gsettings", &["get", "org.gnome.desktop.interface", "gtk-theme"]) {
		return resolve_theme_name(&v);
	}
	resolve_theme_name("Adwaita")
}

/// Checks whether a GTK4 stylesheet for `theme_name` is installed on the host.
pub fn has_native_gtk4_theme(theme_name: &str) -> bool {
	let home = std::env::var_os("HOME").map(PathBuf::from);
	let mut roots: Vec<PathBuf> = vec![PathBuf::from("/usr/share/themes"), PathBuf::from("/usr/local/share/themes")];
	if let Some(h) = home {
		roots.push(h.join(".themes"));
		roots.push(h.join(".local/share/themes"));
	}
	roots.iter().any(|r| r.join(theme_name).join("gtk-4.0/gtk.css").exists())
}

/// Generates the GTK4 application CSS for vibeBox windows and popups.
///
/// When a native `gtk-4.0` theme is installed on disk (such as `/usr/share/themes/Arc-Dark/gtk-4.0`),
/// GTK4 renders the native CSD titlebar, buttons, rounded corners, and drop shadow itself, so we
/// only clear popup chrome and keep the inner picture background transparent to avoid square corner
/// artifacts. When no native `gtk-4.0` theme is present, we supply matching Arc/system CSD rules.
pub fn gtk4_css_for_theme(theme: &ThemeInfo, native_gtk4_installed: bool) -> String {
	let p = &theme.palette;
	let r = p.corner_radius_px;
	let mut css = format!(
		"popover.vb-popup, popover.vb-popup > contents {{\n\
		\tpadding: 0; margin: 0; background-color: transparent; background: none;\n\
		\tborder: none; box-shadow: none; border-radius: 0;\n\
		}}\n\
		picture.vb-content {{\n\
		\tbackground-color: transparent;\n\
		}}\n"
	);
	if !native_gtk4_installed {
		let shadow = if p.dark {
			"0 4px 16px 2px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(0, 0, 0, 0.45)"
		} else {
			"0 4px 14px 1px rgba(0, 0, 0, 0.28), 0 0 0 1px rgba(0, 0, 0, 0.16)"
		};
		css.push_str(&format!(
			"window.vb-window.csd {{\n\
			\tbackground-color: {bg};\n\
			\tcolor: {fg};\n\
			\tborder-radius: {r}px {r}px 0 0;\n\
			\tbox-shadow: {shadow};\n\
			}}\n\
			headerbar.vb-headerbar {{\n\
			\tmin-height: 28px;\n\
			\tpadding: 0 6px;\n\
			\tbackground-color: {hbg};\n\
			\tbackground-image: none;\n\
			\tcolor: {hfg};\n\
			\tborder-bottom: 1px solid {hbd};\n\
			\tborder-radius: {r}px {r}px 0 0;\n\
			\tbox-shadow: none;\n\
			}}\n\
			headerbar.vb-headerbar label.title {{\n\
			\tcolor: {hfg};\n\
			\tfont-weight: 700;\n\
			}}\n\
			headerbar.vb-headerbar windowcontrols button.close:hover {{\n\
			\tbackground-color: {ch};\n\
			\tcolor: #ffffff;\n\
			\tborder-radius: 999px;\n\
			}}\n\
			headerbar.vb-headerbar windowcontrols button.close:active {{\n\
			\tbackground-color: {ca};\n\
			\tcolor: #ffffff;\n\
			\tborder-radius: 999px;\n\
			}}\n",
			bg = p.bg,
			fg = p.fg,
			r = r,
			shadow = shadow,
			hbg = p.header_bg,
			hfg = p.header_fg,
			hbd = p.header_border,
			ch = p.close_hover_bg,
			ca = p.close_active_bg,
		));
	}
	css
}

/// Compact Arc/XFCE-proportioned GTK4 HeaderBar CSS applied at `STYLE_PROVIDER_PRIORITY_USER`
/// so native titlebars stay 28-30px tall instead of GNOME's ~46px default.
pub fn compact_headerbar_css() -> &'static str {
	"headerbar, headerbar.titlebar, headerbar.vb-headerbar {\n\
	\tmin-height: 28px;\n\
	\tpadding: 0 6px;\n\
	\tmargin: 0;\n\
	}\n\
	headerbar > windowhandle > box, headerbar.titlebar > windowhandle > box {\n\
	\tmin-height: 28px;\n\
	\tpadding: 0;\n\
	}\n\
	headerbar .title, headerbar label.title {\n\
	\tfont-size: 12px;\n\
	\tfont-weight: 600;\n\
	\tpadding: 0 4px;\n\
	}\n\
	headerbar windowcontrols {\n\
	\tborder-spacing: 2px;\n\
	}\n\
	headerbar windowcontrols button {\n\
	\tmin-height: 20px;\n\
	\tmin-width: 20px;\n\
	\tpadding: 0;\n\
	\tmargin: 0 1px;\n\
	}\n"
}

/// Syncs `gtk::Settings` to the detected desktop theme and installs vibeBox's GTK4 CSS provider.
pub fn apply_gtk_theme(display: &gdk::Display, theme: &ThemeInfo) {
	let installed = has_native_gtk4_theme(&theme.name);
	if let Some(settings) = gtk::Settings::for_display(display).into() {
		let settings: gtk::Settings = settings;
		if installed {
			settings.set_gtk_theme_name(Some(&theme.name));
		}
		settings.set_gtk_application_prefer_dark_theme(theme.palette.dark);
	}
	let provider = gtk::CssProvider::new();
	provider.load_from_string(&gtk4_css_for_theme(theme, installed));
	gtk::style_context_add_provider_for_display(display, &provider, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);

	let hb_provider = gtk::CssProvider::new();
	hb_provider.load_from_string(compact_headerbar_css());
	gtk::style_context_add_provider_for_display(display, &hb_provider, gtk::STYLE_PROVIDER_PRIORITY_USER);
}

/// Builds a native GTK4 `HeaderBar` with system window buttons (min, max, close) and returns
/// `(headerbar, title_label)` so the title can be updated dynamically.
pub fn build_headerbar(title: &str) -> (gtk::HeaderBar, gtk::Label) {
	let bar = gtk::HeaderBar::new();
	bar.set_show_title_buttons(true);
	bar.add_css_class("vb-headerbar");
	let label = gtk::Label::new(Some(title));
	label.add_css_class("title");
	label.set_ellipsize(gtk::pango::EllipsizeMode::End);
	bar.set_title_widget(Some(&label));
	(bar, label)
}

/// Injects the detected desktop theme, vibeOS `--gtk-*` palette custom properties, transparent
/// root canvas background (preventing opaque square corners), and optional native-chrome hiding
/// into `ui-js/shell.html`.
pub fn apply_to_shell_html(shell: &str, theme: &ThemeInfo, native_chrome: bool) -> String {
	let p = &theme.palette;
	let palette_mode = if p.dark { "dark" } else { "light" };
	let mut out = shell
		.replace("data-gtk-theme=\"vibeOS Classic\"", &format!("data-gtk-theme=\"{}\" data-gtk-palette=\"{palette_mode}\"{}", theme.name, if native_chrome { " data-native-chrome=\"gtk\"" } else { "" }))
		.replace("data-xfwm-theme=\"Default\"", &format!("data-xfwm-theme=\"{}\"", theme.xfwm_name))
		.replace("data-xfce-theme=\"vibeOS Classic\"", &format!("data-xfce-theme=\"{}\"", theme.name))
		.replace("data-xfce-window-theme=\"Default\"", &format!("data-xfce-window-theme=\"{}\"", theme.xfwm_name));

	let palette_vars = format!(
		"--gtk-base:{};--gtk-text:{};--gtk-bg:{};--gtk-fg:{};--gtk-selected-bg:{};--gtk-selected-fg:{};\
		--gtk-borders:{};--gtk-link:{};--gtk-insensitive-fg:{};--gtk-header-bg:{};--gtk-header-fg:{};\
		--gtk-header-border:{};--gtk-menu-bg:{};--gtk-panel-bg:{};--gtk-panel-fg:{};--gtk-entry-bg:{};\
		--gtk-entry-border:{};--gtk-button-bg:{};--gtk-button-border:{};color-scheme:{};",
		p.base,
		p.text,
		p.bg,
		p.fg,
		p.selected_bg,
		p.selected_fg,
		p.borders,
		p.link,
		p.insensitive_fg,
		p.header_bg,
		p.header_fg,
		p.header_border,
		p.menu_bg,
		p.panel_bg,
		p.panel_fg,
		p.entry_bg,
		p.entry_border,
		p.button_bg,
		p.button_border,
		palette_mode,
	);

	// Append the palette tokens to the <html> element's inline style and add a native override
	// stylesheet so html, body, #vibeos-root stay transparent (alpha 0 outside rounded clips)
	// and duplicate HTML titlebars are hidden when GTK4 supplies the native HeaderBar.
	let mut extra_css = format!(
		"<style id=\"vb-native-theme\">\n\
		html {{ {palette_vars} background: transparent !important; background-color: transparent !important; }}\n\
		body, #vibeos-root, .vo-windows {{ background: transparent !important; background-color: transparent !important; }}\n"
	);
	if native_chrome {
		extra_css.push_str(
			"html[data-native-chrome='gtk'] .vo-window > .vo-titlebar,\n\
			html[data-native-chrome='gtk'] .vo-window > .vo-resize,\n\
			html[data-native-chrome='gtk'] .vo-window > .vo-xfwm-frame {\n\
			\tdisplay: none !important;\n\
			}\n\
			html[data-native-chrome='gtk'] .vo-window {\n\
			\tborder-radius: 0 !important;\n\
			\tbox-shadow: none !important;\n\
			\tborder: 0 !important;\n\
			\tpadding: 0 !important;\n\
			}\n\
			html[data-native-chrome='gtk'] .vo-window > .vo-window-content {\n\
			\tborder-radius: 0 !important;\n\
			\ttop: 0 !important;\n\
			\theight: 100% !important;\n\
			\tflex: 1 1 auto !important;\n\
			}\n",
		);
	}
	extra_css.push_str("</style></head>");
	if out.contains("</head>") {
		out = out.replacen("</head>", &extra_css, 1);
	} else {
		out.push_str(&extra_css);
	}
	out
}

// ---- X11 monitor-centered placement (safe no-op on Wayland) ----

const RTLD_LAZY: c_int = 1;

unsafe extern "C" {
	fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
	fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

type GdkX11DisplayGetXdisplay = unsafe extern "C" fn(*mut c_void) -> *mut c_void;
type GdkX11SurfaceGetXid = unsafe extern "C" fn(*mut c_void) -> c_ulong;
type XMoveWindowFn = unsafe extern "C" fn(*mut c_void, c_ulong, c_int, c_int) -> c_int;
type XFlushFn = unsafe extern "C" fn(*mut c_void) -> c_int;
type XDefaultRootWindowFn = unsafe extern "C" fn(*mut c_void) -> c_ulong;
type XInternAtomFn = unsafe extern "C" fn(*mut c_void, *const c_char, c_int) -> c_ulong;
type XQueryPointerFn = unsafe extern "C" fn(
	*mut c_void,
	c_ulong,
	*mut c_ulong,
	*mut c_ulong,
	*mut c_int,
	*mut c_int,
	*mut c_int,
	*mut c_int,
	*mut u32,
) -> c_int;
type XSendEventFn = unsafe extern "C" fn(*mut c_void, c_ulong, c_int, i64, *mut XClientMessageEvent) -> c_int;

#[repr(C)]
struct XClientMessageEvent {
	type_: c_int,
	serial: c_ulong,
	send_event: c_int,
	display: *mut c_void,
	window: c_ulong,
	message_type: c_ulong,
	format: c_int,
	data: [i64; 5],
}

/// Computes centered `(x, y)` inside monitor geometry `(mx, my, mw, mh)` for a window `(w, h)`.
pub fn centered_position(mx: i32, my: i32, mw: i32, mh: i32, w: i32, h: i32) -> (i32, i32) {
	let cx = mx + ((mw - w) / 2).max(0);
	let cy = my + ((mh - h) / 2).max(0);
	(cx, cy)
}

fn try_x11_move(win: &gtk::ApplicationWindow, fallback_w: i32, fallback_h: i32) {
	if win.is_maximized() || win.is_fullscreen() || win.transient_for().is_some() {
		return;
	}
	let Some(surface) = win.surface() else { return };
	if surface.type_().name() != "GdkX11Surface" {
		return;
	}
	let display = WidgetExt::display(win);

	unsafe {
		let self_handle = dlopen(std::ptr::null(), RTLD_LAZY);
		let lookup = |primary: *mut c_void, fallback_lib: &[u8], sym: &[u8]| -> *mut c_void {
			if !primary.is_null() {
				let p = dlsym(primary, sym.as_ptr() as *const c_char);
				if !p.is_null() {
					return p;
				}
			}
			let h = dlopen(fallback_lib.as_ptr() as *const c_char, RTLD_LAZY);
			if h.is_null() {
				return std::ptr::null_mut();
			}
			dlsym(h, sym.as_ptr() as *const c_char)
		};
		let get_xdpy = lookup(self_handle, b"libgtk-4.so.1\0", b"gdk_x11_display_get_xdisplay\0");
		let get_xid = lookup(self_handle, b"libgtk-4.so.1\0", b"gdk_x11_surface_get_xid\0");
		let move_win = lookup(self_handle, b"libX11.so.6\0", b"XMoveWindow\0");
		let flush = lookup(self_handle, b"libX11.so.6\0", b"XFlush\0");
		if get_xdpy.is_null() || get_xid.is_null() || move_win.is_null() || flush.is_null() {
			return;
		}
		let get_xdpy: GdkX11DisplayGetXdisplay = std::mem::transmute(get_xdpy);
		let get_xid: GdkX11SurfaceGetXid = std::mem::transmute(get_xid);
		let move_win: XMoveWindowFn = std::mem::transmute(move_win);
		let flush: XFlushFn = std::mem::transmute(flush);

		let xdpy = get_xdpy(display.as_ptr() as *mut c_void);
		let xid = get_xid(surface.as_ptr() as *mut c_void);
		if xdpy.is_null() || xid == 0 {
			return;
		}

		let default_root = lookup(self_handle, b"libX11.so.6\0", b"XDefaultRootWindow\0");
		let query_ptr = lookup(self_handle, b"libX11.so.6\0", b"XQueryPointer\0");
		let intern_atom = lookup(self_handle, b"libX11.so.6\0", b"XInternAtom\0");
		let send_event = lookup(self_handle, b"libX11.so.6\0", b"XSendEvent\0");

		let root_xid = if !default_root.is_null() {
			let f: XDefaultRootWindowFn = std::mem::transmute(default_root);
			f(xdpy)
		} else {
			0
		};

		// Prefer the monitor under the active X11 pointer before placement assigns monitor 0.
		let mut ptr_mon: Option<gdk::Monitor> = None;
		if root_xid != 0 && !query_ptr.is_null() {
			let qp: XQueryPointerFn = std::mem::transmute(query_ptr);
			let (mut rret, mut cret) = (0 as c_ulong, 0 as c_ulong);
			let (mut rx, mut ry, mut wx, mut wy) = (0i32, 0i32, 0i32, 0i32);
			let mut mask = 0u32;
			if qp(xdpy, root_xid, &mut rret, &mut cret, &mut rx, &mut ry, &mut wx, &mut wy, &mut mask) != 0 {
				let mons = display.monitors();
				for i in 0..mons.n_items() {
					if let Some(m) = mons.item(i).and_then(|o| o.downcast::<gdk::Monitor>().ok()) {
						let g = m.geometry();
						let s = m.scale_factor().max(1);
						let (mx, my, mw, mh) = (g.x() * s, g.y() * s, g.width() * s, g.height() * s);
						if rx >= mx && rx < mx + mw && ry >= my && ry < my + mh {
							ptr_mon = Some(m);
							break;
						}
					}
				}
			}
		}

		let monitor = ptr_mon
			.or_else(|| display.monitor_at_surface(&surface))
			.or_else(|| display.monitors().item(0).and_then(|o| o.downcast::<gdk::Monitor>().ok()));
		let Some(mon) = monitor else { return };
		let geom = mon.geometry();
		let scale = mon.scale_factor().max(1);
		let w = win.width().max(win.default_width()).max(fallback_w).max(1) * scale;
		let h = win.height().max(win.default_height()).max(fallback_h).max(1) * scale;
		let (cx, cy) = centered_position(geom.x() * scale, geom.y() * scale, geom.width() * scale, geom.height() * scale, w, h);

		// Send EWMH _NET_MOVERESIZE_WINDOW with NorthWestGravity (1) | X (1<<8) | Y (1<<9) | source=pager (2<<12).
		if root_xid != 0 && !intern_atom.is_null() && !send_event.is_null() {
			let ia: XInternAtomFn = std::mem::transmute(intern_atom);
			let se: XSendEventFn = std::mem::transmute(send_event);
			let atom = ia(xdpy, b"_NET_MOVERESIZE_WINDOW\0".as_ptr() as *const c_char, 0);
			if atom != 0 {
				let mut ev = XClientMessageEvent {
					type_: 33, // ClientMessage
					serial: 0,
					send_event: 1,
					display: xdpy,
					window: xid,
					message_type: atom,
					format: 32,
					data: [1 | (1 << 8) | (1 << 9) | (2 << 12), cx as i64, cy as i64, 0, 0],
				};
				const SUBSTRUCTURE_NOTIFY_MASK: i64 = 1 << 19;
				const SUBSTRUCTURE_REDIRECT_MASK: i64 = 1 << 20;
				se(xdpy, root_xid, 0, SUBSTRUCTURE_REDIRECT_MASK | SUBSTRUCTURE_NOTIFY_MASK, &mut ev);
			}
		}

		move_win(xdpy, xid, cx, cy);
		flush(xdpy);
	}
}

/// Centers a GTK4 window on its monitor workarea once mapped (X11/xfwm4) so it does not open
/// clamped to `(0, 0)`. No-op on Wayland or for transient/maximized windows.
pub fn center_window_on_monitor(win: &gtk::ApplicationWindow, fallback_w: i32, fallback_h: i32) {
	let done = Cell::new(false);
	win.connect_map(move |w| {
		if done.replace(true) {
			return;
		}
		try_x11_move(w, fallback_w, fallback_h);
		// xfwm4 may apply initial placement right after MapNotify; re-center on idle and 60 ms later.
		let w2 = w.clone();
		glib::idle_add_local_once(move || try_x11_move(&w2, fallback_w, fallback_h));
		let w3 = w.clone();
		glib::timeout_add_local_once(std::time::Duration::from_millis(60), move || try_x11_move(&w3, fallback_w, fallback_h));
	});
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn detects_arc_variants_and_adwaita() {
		let arc = resolve_theme_name("Arc");
		assert_eq!(arc.name, "Arc");
		assert_eq!(arc.family, "arc");
		assert_eq!(arc.palette.header_bg, "#e7e8eb");
		assert_eq!(arc.palette.corner_radius_px, 4);
		assert!(!arc.palette.dark);
		assert!(!arc.palette.header_dark);

		let arc_dark = resolve_theme_name("Arc-Dark");
		assert_eq!(arc_dark.name, "Arc-Dark");
		assert_eq!(arc_dark.palette.header_bg, "#2f343f");
		assert_eq!(arc_dark.palette.bg, "#383c4a");
		assert_eq!(arc_dark.palette.close_hover_bg, "#cc575d");
		assert_eq!(arc_dark.palette.corner_radius_px, 4);
		assert!(arc_dark.palette.dark);
		assert!(arc_dark.palette.header_dark);

		let arc_colon_dark = resolve_theme_name("Arc:dark");
		assert_eq!(arc_colon_dark.name, "Arc-Dark");
		assert!(arc_colon_dark.palette.dark);

		let arc_darker = resolve_theme_name("Arc-Darker");
		assert_eq!(arc_darker.name, "Arc-Darker");
		assert_eq!(arc_darker.palette.header_bg, "#2f343f");
		assert_eq!(arc_darker.palette.bg, "#f5f6f7");
		assert!(!arc_darker.palette.dark);
		assert!(arc_darker.palette.header_dark);

		let adw = resolve_theme_name("Adwaita");
		assert_eq!(adw.name, "Adwaita");
		assert_eq!(adw.family, "adwaita");
		assert_eq!(adw.palette.header_bg, "#ebebed");
		assert!(!adw.palette.dark);

		let adw_dark = resolve_theme_name("'Adwaita-dark'");
		assert_eq!(adw_dark.name, "Adwaita-dark");
		assert!(adw_dark.palette.dark);
	}

	#[test]
	fn parses_settings_ini() {
		let ini = "[Settings]\ngtk-theme-name=Arc-Dark\ngtk-application-prefer-dark-theme=1\n";
		assert_eq!(parse_gtk_settings_ini(ini).as_deref(), Some("Arc-Dark"));
		let ini_light = "[Settings]\ngtk-theme-name=Arc\ngtk-application-prefer-dark-theme=true\n";
		assert_eq!(parse_gtk_settings_ini(ini_light).as_deref(), Some("Arc:dark"));
	}

	#[test]
	fn parses_xfconf_xml_properties() {
		let xsettings = r#"<?xml version="1.1" encoding="UTF-8"?>
<channel name="xsettings" version="1.0">
  <property name="Net" type="empty">
    <property name="ThemeName" type="string" value="Arc-Dark"/>
    <property name="IconThemeName" type="string" value="Tango"/>
  </property>
</channel>"#;
		assert_eq!(parse_xfconf_xml_property(xsettings, "ThemeName").as_deref(), Some("Arc-Dark"));
		assert_eq!(parse_xfconf_xml_property(xsettings, "Missing"), None);

		let xfwm4 = r#"<channel name="xfwm4" version="1.0">
  <property name="general" type="empty">
    <property value='Arc-Darker' name='theme' type='string'/>
  </property>
</channel>"#;
		assert_eq!(parse_xfconf_xml_property(xfwm4, "theme").as_deref(), Some("Arc-Darker"));

		let empty_val = r#"<property name="ThemeName" type="string" value=""/>"#;
		assert_eq!(parse_xfconf_xml_property(empty_val, "ThemeName"), None);
	}

	#[test]
	fn centered_position_never_pins_to_origin_on_standard_monitor() {
		let (x, y) = centered_position(0, 0, 1920, 1080, 960, 640);
		assert_eq!((x, y), (480, 220));
		let (x2, y2) = centered_position(1920, 0, 1920, 1080, 820, 700);
		assert_eq!((x2, y2), (1920 + 550, 190));
	}

	#[test]
	fn shell_html_injects_arc_dark_and_transparent_root() {
		let shell = "<html data-gtk-theme=\"vibeOS Classic\"><head></head><body><div id=\"vibeos-root\" data-xfwm-theme=\"Default\" data-xfce-theme=\"vibeOS Classic\" data-xfce-window-theme=\"Default\"></div></body></html>";
		let theme = resolve_theme_name("Arc-Dark");
		let html = apply_to_shell_html(shell, &theme, true);
		assert!(html.contains("data-gtk-theme=\"Arc-Dark\""));
		assert!(html.contains("data-gtk-palette=\"dark\""));
		assert!(html.contains("data-native-chrome=\"gtk\""));
		assert!(html.contains("--gtk-header-bg:#2f343f"));
		assert!(html.contains("background: transparent !important"));
		assert!(html.contains(".vo-window > .vo-titlebar"));
	}

	#[test]
	fn rounded_corner_render_has_zero_alpha_outside_clip() {
		// Headless software render through vibe-html verifying transparent root canvas
		// outside a 4px rounded corner produces alpha == 0 at (0, 0).
		let html = "<!doctype html><html style=\"background:transparent\"><head><style>\
			html, body { margin: 0; padding: 0; background: transparent; }\
			.card { width: 64px; height: 64px; background: #2f343f; border-radius: 8px; }\
			</style></head><body><div class=\"card\"></div></body></html>";
		let dir = std::ffi::CString::new("/tmp").unwrap();
		let c_html = std::ffi::CString::new(html).unwrap();
		let doc = crate::native::with_doc(std::ptr::null_mut(), || unsafe {
			crate::native::ffi::vibe_html_doc_open_html(dir.as_ptr(), c_html.as_ptr(), 64, 64, 1.0)
		});
		assert!(!doc.is_null());
		let mut px = vec![0u8; 64 * 64 * 4];
		crate::native::with_doc(doc, || unsafe {
			crate::native::ffi::vibe_html_doc_update();
			crate::native::ffi::vibe_html_doc_render(px.as_mut_ptr(), 64, 64, 64 * 4, 0.0, 0.0);
		});
		crate::native::with_doc(doc, || unsafe {
			crate::native::ffi::vibe_html_doc_close(doc);
		});
		// Corner pixel (0, 0) outside the 8px border-radius must be fully transparent (alpha == 0)
		assert_eq!(px[3], 0, "top-left corner outside border-radius must have alpha 0, got {}", px[3]);
		// Center pixel (32, 32) inside the rounded box must be opaque #2f343f
		let center = (32 * 64 + 32) * 4;
		assert_eq!(px[center + 3], 255, "center pixel must be opaque");
		assert_eq!(px[center], 0x2f);
		assert_eq!(px[center + 1], 0x34);
		assert_eq!(px[center + 2], 0x3f);
	}
}
