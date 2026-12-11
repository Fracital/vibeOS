//! The widgets the vibeBox components are made of, built with the same elements, classes,
//! attributes and inline styles as their TypeScript counterparts: the xfwm window frame
//! (src/dom/desktop.ts with the vibeOS Classic xfwm theme), the vqt Qt-style widgets
//! (src/dom/vqt) and the GTK menubar.

use super::dom::{El, div, el};

/// Site path of an icon as the browser build names it (/vibebox-icons/x.png), relative to the
/// UI directory, where the captured assets keep their site paths under res/.
pub fn res(site_path: &str) -> String {
	format!("res/{}", site_path.trim_start_matches('/'))
}

/// `vbIconEl(file, size)` in src/dom/vibebox/wizard.ts.
pub fn vb_icon(file: &str, size: u32) -> El {
	el("img").cls("vb-icon").attr("src", &res(&format!("/vibebox-icons/{file}"))).attr("width", &size.to_string()).attr("height", &size.to_string()).attr("alt", "").attr("draggable", "false")
}

/// Same as vb_icon for a full site path (the VM list's OS and state icons come as paths).
pub fn vb_icon_path(path: &str, size: u32) -> El {
	el("img").cls("vb-icon").attr("src", &res(path)).attr("width", &size.to_string()).attr("height", &size.to_string()).attr("alt", "").attr("draggable", "false")
}

pub struct Frame {
	pub section: El,
	pub content: El,
}

/// The decorated window: section.vo-window with the xfwm titlebar, button positions laid out
/// by the theme (title icon at 12,5; buttons 21 px apart ending 28 px from the right edge) and
/// the eight resize grips. `resizable` false hides minimize and maximize, as xfwm does for
/// dialogs.
pub fn window_frame(title: &str, icon: &str, w: u32, h: u32, resizable: bool, app_id: &str, role_dialog: bool) -> Frame {
	let section = el("section")
		.cls("vo-window vo-active")
		.attr("role", if role_dialog { "dialog" } else { "dialog" })
		.attr("aria-label", title)
		.attr("data-app-id", app_id)
		.style(&format!("width: {w}px; height: {h}px; left: 0px; top: 0px; z-index: 102;"))
		.attr("data-xfwm-layout", "custom")
		.attr("data-workspace", "0");
	let btn = |cls: &str, label: &str, left: Option<u32>, hidden: bool| {
		let b = el("button").cls(cls).attr("type", "button").attr("title", label).attr("aria-label", label);
		if hidden {
			b.attr("hidden", "");
		}
		if let Some(l) = left {
			b.style(&format!("left: {l}px; top: 6px; right: auto;"));
		}
		b
	};
	let stick = el("button").cls("vo-window-stick").attr("type", "button").attr("title", "Always on visible workspace").attr("aria-label", "Always on visible workspace").attr("aria-pressed", "false").attr("data-xfwm-hidden", "true");
	let controls = div("vo-window-controls").children([
		stick,
		btn("vo-window-shade", "Shade window", Some(w - 91), false),
		btn("vo-window-minimize", "Minimize window", Some(w - 70), !resizable),
		btn("vo-window-maximize", "Maximize window", Some(w - 49), !resizable),
		btn("vo-window-close", &format!("Close {title}"), Some(w - 28), false),
	]);
	let titlebar = div("vo-titlebar").children([
		el("img").cls("vo-title-icon").attr("alt", "").attr("src", &res(icon)).attr("data-xfwm-menu", "true").attr("data-no-window-drag", "true").attr("role", "button").attr("aria-label", "Window menu").style("left: 12px; top: 5px; right: auto;"),
		el("span").cls("vo-window-title").style("left: 40px; right: 105px; width: auto; text-align: left;").text(title),
		controls,
	]);
	let content = div("vo-window-content");
	section.child(titlebar).child(content);
	if resizable {
		for edge in ["left", "right", "bottom", "bottom-left", "bottom-right", "top", "top-left", "top-right"] {
			section.child(div(&format!("vo-resize vo-resize-{edge}")).attr("aria-hidden", "true"));
		}
	}
	Frame { section, content }
}

/// The GTK menubar of a vqt main window; the first letter of each label is its mnemonic.
pub fn menubar(label: &str, items: &[&str]) -> El {
	let nav = el("nav").cls("vo-gtk-menubar").attr("role", "menubar").attr("aria-label", label);
	for it in items {
		let mut chars = it.chars();
		let first: String = chars.next().map(|c| c.to_string()).unwrap_or_default();
		let rest: String = chars.collect();
		nav.child(
			div("vo-gtk-menubar-item").attr("role", "menuitem").attr("aria-haspopup", "menu").attr("aria-expanded", "false").child(el("span").cls("vo-gtk-menubar-label").child(el("span").cls("vo-gtk-mnemonic").text(&first)).text(&rest)),
		);
	}
	nav
}

/// QToolButton with a 32 px icon over its label.
pub fn tool_button(icon: &str, label: &str, title: &str, enabled: bool) -> El {
	let b = el("button").cls("vqt-widget vqt-toolbutton").attr("type", "button");
	if !enabled {
		b.attr("disabled", "");
	}
	b.attr("title", title).child(el("span").style("display: inline-flex;").child(vb_icon(icon, 32))).child(el("span").text(label))
}

/// QPushButton, optionally with a leading icon and as the dialog default.
pub fn push_button(label: &str, icon: Option<(&str, u32)>, default: bool) -> El {
	let b = el("button").cls(if default { "vqt-widget vqt-pushbutton vqt-default" } else { "vqt-widget vqt-pushbutton" }).attr("type", "button");
	if let Some((file, size)) = icon {
		b.child(vb_icon(file, size));
	}
	b.text(label)
}

/// QStatusBar with its message and the (empty or filled) right-hand area.
pub fn status_bar(msg: &str, right: El) -> El {
	div("vqt-widget vqt-statusbar").child(el("span").cls("vqt-statusbar-msg").text(msg)).child(right)
}
