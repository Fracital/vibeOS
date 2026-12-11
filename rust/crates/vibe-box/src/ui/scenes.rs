//! The vibeBox components, each built the way its TypeScript source builds it:
//! manager (src/dom/vibebox/manager.ts), settings > System (settings.ts), the VM window
//! (runtime.ts) with its status bar LEDs, and About (dialogs.ts). The VM list comes from the
//! same store the browser lists (vms.json from the capture, model.ts presets).

use std::path::Path;

use super::dom::{self, El, div, el};
use super::serde_json_lite::{self as json, Value};
use super::widgets::*;

const WINDOW_ICON: &str = "/tango/apps/24/bash.png";

// VM_GROUPS in src/dom/vibebox/model.ts, then the two fallback groups manager.ts appends
const VM_GROUPS: &[&str] = &["Windows", "Linux", "DOS", "BSD & Unix", "Hobby & Retro OS", "Boot Games", "Systems", "Games"];

/// The captured markup's window sits where the browser placed it; a replay pins it to 0,0
/// like the Rust-built frame.
pub fn pin_to_origin(markup: &str) -> String {
	let Some(start) = markup.find("left: ") else { return markup.to_string() };
	let Some(end) = markup[start..].find("z-index") else { return markup.to_string() };
	format!("{}left: 0px; top: 0px; {}", &markup[..start], &markup[start + end..])
}

pub fn build(body: El, dir: &Path, scene: &str) -> Result<(), String> {
	match scene {
		"about" => body.child(about()),
		"manager" | "statusbar" => body.child(manager(&load_vms(dir)?)),
		"settings" => body.child(settings_system()),
		"runtime" => body.child(runtime("MS-DOS 4.01", 720, 478).0),
		_ => return Err(format!("no scene {scene}")),
	};
	Ok(())
}

pub struct Vm {
	pub id: String,
	pub name: String,
	pub group: String,
	pub icon: String,
	pub state_icon: String,
	pub state_label: String,
	pub badge: Option<(String, String, String)>,
}

pub fn load_vms(dir: &Path) -> Result<Vec<Vm>, String> {
	let text = std::fs::read_to_string(dir.join("vms.json")).map_err(|e| format!("vms.json: {e}"))?;
	let v = json::parse(&text)?;
	let s = |x: &Value, k: &str| x.get(k).and_then(Value::str).unwrap_or("").to_string();
	Ok(v.arr()
		.iter()
		.map(|x| Vm {
			id: s(x, "id"),
			name: s(x, "name"),
			group: s(x, "group"),
			icon: s(x, "icon"),
			state_icon: s(x, "stateIcon"),
			state_label: s(x, "stateLabel"),
			badge: x.get("badge").filter(|b| !matches!(b, Value::Null)).map(|b| (s(b, "cls"), s(b, "text"), s(b, "title"))),
		})
		.collect())
}

/// openAboutWindowDialog + buildAboutDialogContent (src/dom/vibebox/dialogs.ts).
pub fn about() -> El {
	let f = window_frame("About vibeBox", "/vibebox-icons/VirtualBox_16px.png", 440, 320, false, "", true);
	let banner = div("vibebox-about-banner").html(ABOUT_BANNER_SVG).child(
		div("vibebox-about-banner-inner")
			.child(vb_icon("VirtualBox_64px.png", 64).cls("vb-icon vibebox-about-logo").attr("alt", "vibeBox"))
			.child(div("vibebox-about-titles").child(div("vibebox-about-title").text("vibeBox")).child(div("vibebox-about-version").text("Version 7.0.20 (vibeDOS)"))),
	);
	let copy = div("vibebox-about-copy")
		.child(el("p").cls("vibebox-about-copy-line").text("Copyright (C) vibeOS Project. Powered by the vibeDOS x86 engine."))
		.child(el("p").cls("vibebox-about-license").text("VirtualBox UI artwork is licensed under GPL-3.0."));
	let root = div("vqt-widget vibebox-settings vibebox-about-window").child(div("vibebox-about-dialog").child(banner).child(copy)).child(div("vqt-dialog-footer").child(push_button("Close", None, true)));
	f.content.child(root);
	f.section
}

const ABOUT_BANNER_SVG: &str = r##"<svg class="vibebox-about-banner-bg" viewBox="0 0 460 156" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="vbAboutGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#194f94"></stop><stop offset="58%" stop-color="#2a72c4"></stop><stop offset="100%" stop-color="#e9f2fc"></stop></linearGradient></defs><rect width="460" height="156" fill="url(#vbAboutGrad)"></rect><path d="M0 112 C120 82 260 138 460 92 L460 156 L0 156 Z" fill="rgba(255,255,255,0.22)"></path><path d="M0 128 C150 104 290 148 460 118 L460 156 L0 156 Z" fill="rgba(255,255,255,0.88)"></path><g stroke="rgba(255,255,255,0.14)" stroke-width="1" fill="none"><line x1="0" y1="32" x2="460" y2="32"></line><line x1="0" y1="64" x2="460" y2="64"></line><line x1="0" y1="96" x2="460" y2="96"></line><line x1="92" y1="0" x2="92" y2="156"></line><line x1="184" y1="0" x2="184" y2="156"></line><line x1="276" y1="0" x2="276" y2="156"></line><line x1="368" y1="0" x2="368" y2="156"></line></g></svg>"##;

fn vm_row(vm: &Vm, selected: bool) -> El {
	let name = div("vibebox-vm-name").text(&vm.name);
	if let Some((cls, text, title)) = &vm.badge {
		name.text(" ").child(el("span").cls(cls).attr("title", title).text(text));
	}
	div("vibebox-vm-row")
		.toggle("vqt-selected", selected)
		.attr("data-vm-id", &vm.id)
		.child(el("span").cls("vibebox-vm-icon").child(vb_icon_path(&vm.icon, 32)))
		.child(div("vibebox-vm-meta").child(name).child(div("vibebox-vm-state").child(vb_icon_path(&vm.state_icon, 14)).child(el("span").text(&vm.state_label))))
}

/// The VM list: one header per group in VM_GROUPS order with its count, then the group's rows.
fn vm_list(vms: &[Vm], selected: Option<&str>) -> El {
	let list = div("vibebox-vm-list");
	let mut order: Vec<&str> = VM_GROUPS.to_vec();
	for vm in vms {
		if !order.contains(&vm.group.as_str()) {
			order.push(&vm.group);
		}
	}
	for g in order {
		let rows: Vec<&Vm> = vms.iter().filter(|v| v.group == g).collect();
		if rows.is_empty() {
			continue;
		}
		list.child(div("vibebox-group-header").child(el("span").text(&format!("\u{25BE} {g} ({})", rows.len()))));
		for vm in rows {
			list.child(vm_row(vm, selected == Some(vm.id.as_str())));
		}
	}
	list
}

fn tile(icon: &str, title: &str, desc: &str) -> El {
	el("button").cls("vibebox-tile").attr("type", "button").child(vb_icon(icon, 32)).child(div("vibebox-tile-title").text(title)).child(div("vibebox-tile-desc").text(desc))
}

/// The manager window with the Tools > Welcome page, as openVibeBoxManager first shows it.
pub fn manager(vms: &[Vm]) -> El {
	let f = window_frame("vibeBox Manager", WINDOW_ICON, 760, 520, true, "emulator", true);
	f.section.attr("data-desktop-id", "vibeos-emulator");
	let toolbar = div("vqt-widget vqt-toolbar")
		.child(tool_button("vm_new_32px.png", "New", "Create a new virtual machine", true))
		.child(tool_button("vm_add_32px.png", "Add", "Add an existing virtual machine (.vibebox.json)", true))
		.child(div("vqt-toolbar-sep"))
		.child(tool_button("vm_settings_32px.png", "Settings", "Open settings for selected virtual machine", false))
		.child(tool_button("vm_discard_32px.png", "Discard", "Discard the saved state of the selected virtual machine", false))
		.child(
			div("vibebox-split-btn")
				.child(el("button").attr("type", "button").cls("vibebox-split-main").attr("disabled", "").attr("title", "Start virtual machine").child(vb_icon("vm_start_32px.png", 32)).text("Start"))
				.child(el("button").attr("type", "button").cls("vibebox-split-arrow").attr("disabled", "").attr("title", "Start mode").text("\u{25BE}")),
		)
		.child(div("vqt-toolbar-sep"))
		.child(tool_button("tools_global_32px.png", "Tools", "Switch global tools (Welcome, Media, Network, Activity)", true));
	let left = div("vibebox-left-pane")
		.style("flex: 0 0 260px; min-width: 0px; min-height: 0px;")
		.child(
			div("vibebox-tools-header-row vqt-selected")
				.child(div("vibebox-tools-header-left").child(vb_icon("tools_global_32px.png", 20)).child(el("div").child(el("div").text("Tools")).child(div("vibebox-tools-header-sub").text("Welcome"))))
				.child(el("button").attr("type", "button").cls("vibebox-tools-hamburger").attr("title", "Tools Menu").child(vb_icon("tools_menu_24px.png", 16))),
		)
		.child(div("vibebox-search-wrap").child(el("input").cls("vqt-widget vqt-lineedit").attr("type", "text").attr("placeholder", "Search virtual machines...").attr("value", "")))
		.child(vm_list(vms, None));
	let welcome = div("vibebox-scroll-pane")
		.child(
			div("vibebox-welcome-panel")
				.child(el("img").cls("vibebox-welcome-logo").attr("src", &res("/vibebox-icons/VirtualBox_64px.png")).attr("alt", "vibeBox"))
				.child(el("div").child(div("vibebox-welcome-title").text("Welcome to vibeBox!")).child(div("vibebox-welcome-sub").text("The left part of the application window contains global tools and a list of all virtual machines. Select a machine to view its details or double-click to start it."))),
		)
		.child(
			div("vqt-widget")
				.style("display: flex; flex-direction: row; gap: 8px;")
				.child(push_button("New", Some(("vm_new_32px.png", 20)), false))
				.child(push_button("Add", Some(("vm_add_32px.png", 20)), false))
				.child(push_button("Import", Some(("vm_add_32px.png", 20)), false))
				.child(push_button("Export", Some(("vm_clone_32px.png", 20)), false))
				.child(el("div").style("flex: 1 1 0%;")),
		)
		.child(
			el("fieldset").cls("vqt-widget vqt-groupbox").child(el("legend").text("Tools")).child(
				el("div").child(
					div("vibebox-tile-grid")
						.child(tile("media_manager_32px.png", "Media", "Inspect preset, streamed, and uploaded disk images."))
						.child(tile("nw_32px.png", "Network", "Manage Wisp NAT networks, internal LANs, and port forwarding."))
						.child(tile("performance_monitor_32px.png", "Activity", "View live uptime, RAM, disk I/O, and network telemetry.")),
				),
			),
		);
	let right = div("vibebox-right-pane").style("flex: 1 1 0%; min-width: 0px; min-height: 0px;").child(welcome);
	let splitter = div("vqt-widget vqt-splitter").child(left).child(div("vqt-splitter-handle")).child(right);
	let main = div("vqt-widget vqt-mainwindow vibebox-manager")
		.child(menubar("vibeBox Manager Menubar", &["File", "Machine", "Help"]))
		.child(toolbar)
		.child(div("vqt-mainwindow-central").child(splitter))
		.child(el("input").attr("type", "file").attr("accept", ".json,.vibebox.json").style("display: none;").attr("value", ""))
		.child(status_bar(&format!("vibeBox Ready | 0 running / {} total VMs", vms.len()), div("vqt-statusbar-right")));
	f.content.child(main);
	f.section
}

fn settings_cat(icon: &str, label: &str, selected: bool) -> El {
	el("button").attr("type", "button").cls("vibebox-settings-cat").toggle("vqt-selected", selected).child(el("span").cls("vibebox-settings-cat-icon").child(vb_icon(icon, 24))).child(el("span").text(label))
}

fn checkbox(label: &str, checked: bool) -> El {
	let input = el("input").attr("type", "checkbox");
	if checked {
		input.attr("checked", "");
	}
	el("label").cls("vqt-widget vqt-checkbox").child(input).child(el("span").text(label))
}

/// The coloured RAM slider of the System page: green up to half of host RAM, amber to 80 %,
/// red beyond (the stops settings.ts computes for 4 to 3584 MB).
fn memory_slider(value: u32, min: u32, max: u32, recommended: u32) -> El {
	let title = "Controls the amount of RAM (in megabytes) allocated to the virtual machine.";
	let (g, a) = (28.49, 57.09);
	let bar = format!(
		"background: linear-gradient(to right, rgb(83, 182, 68) 0%, rgb(83, 182, 68) {g}%, rgb(230, 159, 40) {g}%, rgb(230, 159, 40) {a}%, rgb(217, 66, 56) {a}%, rgb(217, 66, 56) 100%);"
	);
	el("div")
		.style("display: flex; flex-direction: column; gap: 4px; width: 100%;")
		.child(
			div("vibebox-color-slider-row")
				.child(
					div("vibebox-color-slider-col")
						.child(el("input").attr("type", "range").cls("vibebox-color-slider-input").attr("min", &min.to_string()).attr("max", &max.to_string()).attr("step", "4").attr("title", title).attr("value", &value.to_string()))
						.child(div("vibebox-color-slider-bar").style(&bar))
						.child(div("vibebox-color-slider-ticks").child(el("span").text(&format!("{min} MB"))).child(el("span").text(&format!("{max} MB")))),
				)
				.child(
					div("vibebox-color-slider-spin-wrap")
						.child(el("input").cls("vqt-widget vqt-spinbox").attr("type", "number").attr("min", &min.to_string()).attr("max", &max.to_string()).attr("title", title).attr("value", &value.to_string()).style("width: 62px; flex-shrink: 0;"))
						.child(el("span").cls("vibebox-color-slider-suffix").text("MB")),
				),
		)
		.child(div("vibebox-note").text(&format!("Recommended memory size: {recommended} MB.")))
}

fn boot_row(icon: &str, label: &str, selected: bool) -> El {
	div("vibebox-boot-row").toggle("vqt-selected", selected).child(el("span").cls("vibebox-settings-cat-icon").child(vb_icon(icon, 16))).child(el("span").text(label))
}

/// Settings for Windows XP on the System page, Motherboard tab: engine, base memory slider,
/// boot order and extended features.
pub fn settings_system() -> El {
	let f = window_frame("Windows XP - Settings", WINDOW_ICON, 660, 500, true, "", true);
	let cats = [
		("machine_24px.png", "General"),
		("chipset_24px.png", "System"),
		("vrdp_24px.png", "Display"),
		("hd_24px.png", "Storage"),
		("sound_24px.png", "Audio"),
		("nw_24px.png", "Network"),
		("serial_port_24px.png", "Serial Ports"),
		("usb_24px.png", "USB"),
		("sf_24px.png", "Shared Folders"),
		("interface_24px.png", "User Interface"),
	];
	let sidebar = div("vibebox-settings-sidebar").children(cats.iter().map(|(i, l)| settings_cat(i, l, *l == "System")));
	let engine = el("select").cls("vqt-widget vqt-combobox").child(el("option").attr("value", "ts").attr("selected", "").text("vibeDOS (default)")).child(el("option").attr("value", "rust").text("vibeDOS RS (Rust)"));
	let boot = el("div")
		.style("display: flex; gap: 8px; align-items: flex-start;")
		.child(div("vibebox-boot-list").child(boot_row("hd_16px.png", "1. Hard Disk", true)).child(boot_row("cd_16px.png", "2. Optical", false)).child(boot_row("fd_16px.png", "3. Floppy", false)))
		.child(
			div("vqt-widget")
				.style("display: flex; flex-direction: column; gap: 4px;")
				.child(el("button").cls("vqt-widget vqt-pushbutton vqt-disabled").attr("type", "button").attr("disabled", "").text("Up"))
				.child(push_button("Down", None, false)),
		);
	let features = div("vqt-widget").style("display: flex; flex-direction: column; gap: 4px;").child(checkbox("Enable ACPI", false)).child(checkbox("Fast Boot", false)).child(checkbox("Show F12 Boot Menu", false));
	let form = div("vqt-widget vqt-form-grid")
		.child(el("label").text("Engine:"))
		.child(engine)
		.child(el("label").text("Base Memory:"))
		.child(memory_slider(256, 4, 3584, 256))
		.child(el("label").text("Boot Order:"))
		.child(boot)
		.child(el("label").text("Extended Features:"))
		.child(features);
	let tabs = div("vqt-widget vqt-tabwidget")
		.child(div("vqt-tabbar").child(el("button").attr("type", "button").cls("vqt-tab vqt-active").text("Motherboard")).child(el("button").attr("type", "button").cls("vqt-tab").text("Processor")).child(el("button").attr("type", "button").cls("vqt-tab").text("Acceleration")))
		.child(div("vqt-tab-pages").child(form));
	let page = div("vibebox-settings-page-wrap")
		.style("flex: 1 1 auto; min-height: 0px; display: flex;")
		.child(div("vibebox-settings-page-header").child(el("span").text("System")).child(el("span").cls("vibebox-settings-cat-icon").child(vb_icon("chipset_24px.png", 24))))
		.child(div("vibebox-settings-page-body").child(tabs));
	let pages = div("vqt-widget").style("display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0px; min-width: 0px;").child(page);
	let footer = div("vqt-dialog-footer").style("display: flex; flex-direction: row; gap: 8px;").child(el("div").style("flex: 1 1 0%;")).child(push_button("OK", None, true)).child(push_button("Cancel", None, false));
	f.content.child(div("vibebox-settings").child(div("vibebox-settings-body-frame").child(sidebar).child(pages)).child(footer));
	f.section
}

/// A status bar LED: an icon button, active or inactive, with its tooltip.
fn led(kind: &str, icon: &str, active: bool, clickable: bool, title: &str, text: Option<&str>) -> El {
	let mut cls = String::from("vibebox-led");
	if clickable {
		cls.push_str(" vibebox-led-clickable");
	}
	if kind == "seamless" {
		cls.push_str(" vibebox-led-seamless");
	}
	cls.push_str(if active { " vibebox-led-active" } else { " vibebox-led-inactive" });
	let b = el("button")
		.attr("type", "button")
		.cls(&cls)
		.attr("data-led", kind)
		.attr("title", title)
		.child(el("span").cls("vibebox-led-icon").child(el("img").attr("width", "16").attr("height", "16").attr("alt", "").attr("draggable", "false").attr("src", &res(&format!("/vibebox-icons/{icon}"))).style("display: block; width: 16px; height: 16px;")));
	if let Some(t) = text {
		b.child(el("span").cls("vibebox-led-text").text(t));
	}
	b
}

/// The status bar of a running VM: state message, then the device LEDs (disks, audio, network,
/// USB, shared folders, display, mouse integration, seamless) and the host key.
pub fn runtime_status_bar(state: &str) -> El {
	let right = div("vqt-statusbar-right")
		.child(led("hd", "hd_disabled_16px.png", false, false, "Hard Disk: Not attached", None))
		.child(led("cd", "cd_disabled_16px.png", false, false, "Optical Drive: Empty", None))
		.child(led("fd", "fd_16px.png", true, false, "Floppy Drive: msdos4.img", None))
		.child(led("audio", "audio_16px.png", true, true, "Audio (SB16): Enabled (click to toggle)", None))
		.child(led("nw", "nw_disabled_16px.png", false, true, "Network Adapter 1: Wisp NAT (WispNet)", None))
		.child(led("usb", "usb_disabled_16px.png", false, true, "USB Controller: Disabled", None))
		.child(led("sf", "sf_disabled_16px.png", false, true, "Shared Folders: None", None))
		.child(led("video", "video_capture_16px.png", true, true, "Display - click to capture PNG", None))
		.child(led("mouse", "mouse_can_seamless_16px.png", true, true, "Mouse Integration: Enabled (Host+I to toggle)", None))
		.child(led("seamless", "mouse_can_seamless_16px.png", false, true, "Seamless Mode (Right Ctrl+L) - Integrate guest windows onto the desktop", None))
		.child(led("hostkey", "hostkey_16px.png", true, false, "Host Key: Right Ctrl (Idle)", Some("Right Ctrl")));
	div("vqt-widget vqt-statusbar vibebox-statusbar").child(el("span").cls("vqt-statusbar-msg").text(state)).child(right)
}

/// The VM display window: menubar (File, Machine, View, Input, Devices, Help), the scaled
/// screen with the guest framebuffer canvas, and the LED status bar. Returns the window and
/// the canvas that receives guest frames.
pub fn runtime(vm_name: &str, w: u32, h: u32) -> (El, El) {
	let f = window_frame(&format!("{vm_name} [Running] - vibeBox"), WINDOW_ICON, w, h, true, "vibebox-runtime", true);
	let canvas = el("canvas").cls("vibebox-canvas").style("display: block; width: 100%; height: 100%; object-fit: contain; image-rendering: pixelated;");
	let screen = div("vibebox-screen").attr("tabindex", "0").style("background: rgb(0, 0, 0); width: 100%; height: 100%;").child(canvas);
	let viewport = div("vibebox-viewport vibebox-scaled").style("background: rgb(0, 0, 0); overflow: hidden;").child(screen);
	let main = div("vqt-widget vqt-mainwindow vibebox-runtime")
		.child(menubar(&format!("{vm_name} menu"), &["File", "Machine", "View", "Input", "Devices", "Help"]).cls("vo-gtk-menubar vibebox-runtime-menubar"))
		.child(div("vqt-mainwindow-central").child(div("vibebox-runtime-central").child(viewport)))
		.child(runtime_status_bar("Running"));
	f.content.child(main);
	(f.section, canvas)
}

/// createWindowsBootSplash('winxp') of osBootSplash.ts: the splash element, its stage and the
/// 640x480 screen canvas, shown 1:1 (the browser scales it to the VM viewport the same way).
pub fn splash(host: El) -> El {
	let canvas = el("canvas").cls("vb-splash-screen").attr("width", "640").attr("height", "480").attr("aria-hidden", "true").style("width: 640px; height: 480px;");
	host.child(div("vb-os-boot-splash vb-os-boot-splash-winxp").style("position: fixed; left: 0px; top: 0px; width: 640px; height: 480px; z-index: 99999;").child(div("vb-splash-stage vb-splash-winxp").child(canvas)).child(div("vb-os-boot-splash-error").attr("hidden", "")));
	canvas
}
