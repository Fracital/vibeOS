//! A GTK4 window showing one vibeNative app's main view: frames presented on the display clock,
//! pointer, wheel and keyboard input forwarded in page CSS px, the CSS cursor applied.

use std::sync::mpsc;
use std::sync::{Arc, Mutex};

use gtk4 as gtk;
use gtk4::prelude::*;
use gtk4::{gdk, gio, glib};

use super::{AppEvent, AppHandle, AppSpec, Input, Mods, spawn};

/// DOM `code` of an evdev key code (X11 and Wayland hardware keycode minus 8).
pub fn dom_code(evdev: u32) -> &'static str {
	const T: &[&str] = &[
		"", "Escape", "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9", "Digit0", "Minus", "Equal", "Backspace", "Tab", "KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY", "KeyU", "KeyI", "KeyO", "KeyP", "BracketLeft", "BracketRight", "Enter", "ControlLeft", "KeyA", "KeyS", "KeyD", "KeyF", "KeyG", "KeyH", "KeyJ", "KeyK", "KeyL", "Semicolon", "Quote", "Backquote", "ShiftLeft", "Backslash", "KeyZ", "KeyX", "KeyC", "KeyV", "KeyB", "KeyN", "KeyM", "Comma", "Period", "Slash", "ShiftRight", "NumpadMultiply", "AltLeft", "Space", "CapsLock", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "NumLock", "ScrollLock", "Numpad7", "Numpad8", "Numpad9", "NumpadSubtract", "Numpad4", "Numpad5", "Numpad6", "NumpadAdd", "Numpad1", "Numpad2", "Numpad3", "Numpad0", "NumpadDecimal", "", "", "IntlBackslash", "F11", "F12",
	];
	if (evdev as usize) < T.len() {
		return T[evdev as usize];
	}
	match evdev {
		96 => "NumpadEnter",
		97 => "ControlRight",
		98 => "NumpadDivide",
		99 => "PrintScreen",
		100 => "AltRight",
		102 => "Home",
		103 => "ArrowUp",
		104 => "PageUp",
		105 => "ArrowLeft",
		106 => "ArrowRight",
		107 => "End",
		108 => "ArrowDown",
		109 => "PageDown",
		110 => "Insert",
		111 => "Delete",
		119 => "Pause",
		125 => "MetaLeft",
		126 => "MetaRight",
		127 => "ContextMenu",
		_ => "",
	}
}

/// DOM `key` of a GDK keyval.
pub fn dom_key(k: gdk::Key) -> String {
	if let Some(c) = k.to_unicode() {
		if !c.is_control() {
			return c.to_string();
		}
		// Control+A..Z can arrive as ASCII 0x01..=0x1A on some keymaps/IMs; map back to 'a'..='z'.
		if (1..=26).contains(&(c as u32)) {
			return char::from(b'a' + (c as u8 - 1)).to_string();
		}
	}
	let name = k.name().map(|s| s.to_string()).unwrap_or_default();
	match name.as_str() {
		"Return" | "KP_Enter" => "Enter",
		"Escape" => "Escape",
		"Tab" | "ISO_Left_Tab" => "Tab",
		"BackSpace" => "Backspace",
		"Delete" | "KP_Delete" => "Delete",
		"Insert" => "Insert",
		"Left" | "KP_Left" => "ArrowLeft",
		"Right" | "KP_Right" => "ArrowRight",
		"Up" | "KP_Up" => "ArrowUp",
		"Down" | "KP_Down" => "ArrowDown",
		"Home" => "Home",
		"End" => "End",
		"Page_Up" => "PageUp",
		"Page_Down" => "PageDown",
		"Shift_L" | "Shift_R" => "Shift",
		"Control_L" | "Control_R" => "Control",
		"Alt_L" | "Alt_R" => "Alt",
		"Super_L" | "Super_R" | "Meta_L" | "Meta_R" => "Meta",
		"Caps_Lock" => "CapsLock",
		"Menu" => "ContextMenu",
		n if n.len() <= 3 && n.starts_with('F') => return n.to_string(),
		n => return n.to_string(),
	}
	.to_string()
}

pub fn mods_of(m: gdk::ModifierType) -> Mods {
	Mods { shift: m.contains(gdk::ModifierType::SHIFT_MASK), ctrl: m.contains(gdk::ModifierType::CONTROL_MASK), alt: m.contains(gdk::ModifierType::ALT_MASK), meta: m.contains(gdk::ModifierType::SUPER_MASK) }
}

/// Adjusts GDK's pre-event modifier mask for a modifier key's own press/release so DOM
/// `KeyboardEvent` reports `ctrlKey=true` on ControlLeft keydown and `ctrlKey=false` on keyup.
pub fn mods_for_key(m: gdk::ModifierType, evdev: u32, down: bool) -> Mods {
	let mut mods = mods_of(m);
	match evdev {
		29 | 97 => mods.ctrl = down,
		42 | 54 => mods.shift = down,
		56 | 100 => mods.alt = down,
		125 | 126 => mods.meta = down,
		_ => {}
	}
	mods
}

struct ArcFrameBytes(std::sync::Arc<super::Frame>);

impl AsRef<[u8]> for ArcFrameBytes {
	fn as_ref(&self) -> &[u8] {
		&self.0.rgba
	}
}

pub fn texture(f: &super::Frame) -> gdk::MemoryTexture {
	gdk::MemoryTexture::new(f.w as i32, f.h as i32, gdk::MemoryFormat::R8g8b8a8Premultiplied, &glib::Bytes::from(&f.rgba[..]), (f.w * 4) as usize)
}

/// Zero-copy `MemoryTexture` backed directly by the `Arc<Frame>` pixel buffer.
pub fn texture_arc(f: std::sync::Arc<super::Frame>) -> gdk::MemoryTexture {
	let (w, h) = (f.w as i32, f.h as i32);
	let stride = (f.w * 4) as usize;
	gdk::MemoryTexture::new(w, h, gdk::MemoryFormat::R8g8b8a8Premultiplied, &glib::Bytes::from_owned(ArcFrameBytes(f)), stride)
}

/// Detects the active display's scale factor (supporting fractional scaling via GTK 4.14's
/// `Monitor::scale()`), with an optional `VIBEBOX_DPR` environment override.
pub fn display_dpr() -> f32 {
	if let Some(val) = std::env::var("VIBEBOX_DPR").ok().and_then(|s| s.parse::<f32>().ok()) {
		if val.is_finite() && (0.5..=4.0).contains(&val) {
			return val;
		}
	}
	if let Some(display) = gdk::Display::default() {
		let monitors = display.monitors();
		if let Some(mon) = monitors.item(0).and_then(|o| o.downcast::<gdk::Monitor>().ok()) {
			let s = mon.scale() as f32;
			if s.is_finite() && (0.5..=4.0).contains(&s) {
				return s;
			}
			let sf = mon.scale_factor() as f32;
			if (1.0..=4.0).contains(&sf) {
				return sf;
			}
		}
	}
	1.0
}

/// Wires pointer, wheel and keyboard input of `widget` to `app` (page coordinates = widget
/// coordinates + `origin`).
pub fn forward_input(widget: &impl IsA<gtk::Widget>, key_target: &impl IsA<gtk::Widget>, app: &AppHandle, origin: (f32, f32)) {
	let widget = widget.as_ref();
	widget.set_focusable(true);
	let motion = gtk::EventControllerMotion::new();
	{
		let a = app.clone();
		motion.connect_motion(move |_, x, y| a.send(Input::MouseMove { x: x as f32 + origin.0, y: y as f32 + origin.1 }));
		let a = app.clone();
		motion.connect_leave(move |_| a.send(Input::MouseLeave));
	}
	widget.add_controller(motion);
	let click = gtk::GestureClick::new();
	click.set_button(0);
	{
		let pressed_btn = std::rc::Rc::new(std::cell::Cell::new(0u32));
		let (a, w, pb) = (app.clone(), widget.clone(), pressed_btn.clone());
		click.connect_pressed(move |g, _, x, y| {
			w.grab_focus();
			let raw = g.current_button();
			let b = match raw { 1 => 0, 3 => 1, 2 => 2, _ => return };
			pb.set(raw);
			a.send(Input::MouseMove { x: x as f32 + origin.0, y: y as f32 + origin.1 });
			a.send(Input::MouseButton { button: b, down: true, mods: mods_of(g.current_event_state()) });
		});
		let (a, pb) = (app.clone(), pressed_btn.clone());
		click.connect_released(move |g, _, x, y| {
			let raw = g.current_button();
			let used = if raw != 0 { raw } else { pb.get() };
			pb.set(0);
			let b = match used { 1 => 0, 3 => 1, 2 => 2, _ => return };
			a.send(Input::MouseMove { x: x as f32 + origin.0, y: y as f32 + origin.1 });
			a.send(Input::MouseButton { button: b, down: false, mods: mods_of(g.current_event_state()) });
		});
		let (a, pb) = (app.clone(), pressed_btn.clone());
		click.connect_cancel(move |g, _| {
			let used = pb.replace(0);
			let b = match used { 1 => 0, 3 => 1, 2 => 2, _ => return };
			a.send(Input::MouseButton { button: b, down: false, mods: mods_of(g.current_event_state()) });
		});
	}
	widget.add_controller(click);
	let scroll = gtk::EventControllerScroll::new(gtk::EventControllerScrollFlags::BOTH_AXES);
	{
		let a = app.clone();
		scroll.connect_scroll(move |c, dx, dy| {
			let k = if c.unit() == gdk::ScrollUnit::Wheel { 53.0 } else { 1.0 };
			a.send(Input::Wheel { dx: (dx * k) as f32, dy: (dy * k) as f32 });
			glib::Propagation::Stop
		});
	}
	widget.add_controller(scroll);
	let keys = gtk::EventControllerKey::new();
	keys.set_propagation_phase(gtk::PropagationPhase::Capture);
	{
		let a = app.clone();
		let held = Arc::new(Mutex::new(std::collections::HashSet::<u32>::new()));
		let h2 = held.clone();
		keys.connect_key_pressed(move |_, key, code, state| {
			let repeat = !h2.lock().unwrap().insert(code);
			let evdev = code.saturating_sub(8);
			a.send(Input::Key { down: true, key: dom_key(key), code: dom_code(evdev).to_string(), mods: mods_for_key(state, evdev, true), repeat });
			glib::Propagation::Stop
		});
		let a = app.clone();
		keys.connect_key_released(move |_, key, code, state| {
			held.lock().unwrap().remove(&code);
			let evdev = code.saturating_sub(8);
			a.send(Input::Key { down: false, key: dom_key(key), code: dom_code(evdev).to_string(), mods: mods_for_key(state, evdev, false), repeat: false });
		});
	}
	key_target.as_ref().add_controller(keys);
}

pub fn sync_clipboard_from_gtk() {
	if let Some(display) = gdk::Display::default() {
		let cb = display.clipboard();
		cb.read_text_async(None::<&gio::Cancellable>, |res| {
			if let Ok(Some(text)) = res {
				super::set_clipboard_cache(text.to_string());
			}
		});
	}
}

pub fn write_clipboard_to_gtk(text: &str) {
	super::set_clipboard_cache(text.to_string());
	if let Some(display) = gdk::Display::default() {
		display.clipboard().set_text(text);
	}
}

pub fn run(mut spec: AppSpec) -> Result<(), String> {
	gtk::init().map_err(|e| format!("GTK: {e}"))?;
	if spec.dpr <= 0.0 {
		spec.dpr = display_dpr();
	}
	let (etx, erx) = mpsc::channel::<AppEvent>();
	let etx = Mutex::new(etx);
	let wake: Arc<Mutex<Option<glib::SendWeakRef<gtk::Picture>>>> = Arc::new(Mutex::new(None));
	spec.on_event = Some(Arc::new(move |e| {
		let _ = etx.lock().unwrap().send(e);
	}));
	let (w, h) = (spec.width, spec.height);
	let title = spec.name.clone();
	let app = spawn(spec)?;
	let desktop_theme = crate::theme::detect_desktop_theme();
	let gapp = gtk::Application::builder().application_id("al.fracit.vibebox.native").flags(gio::ApplicationFlags::NON_UNIQUE).build();
	let a2 = app.clone();
	let erx = std::rc::Rc::new(std::cell::RefCell::new(erx));
	let _ = wake;
	gapp.connect_activate(move |gapp| {
		gtk::Window::set_default_icon_name("vibeos");
		let win = gtk::ApplicationWindow::builder().application(gapp).decorated(true).title(&title).default_width(w as i32).default_height(h as i32 + 28).build();
		win.add_css_class("vb-window");
		let (header, title_label) = crate::theme::build_headerbar(&title);
		win.set_titlebar(Some(&header));
		crate::theme::apply_gtk_theme(&gtk::prelude::WidgetExt::display(&win), &desktop_theme);
		let pic = gtk::Picture::new();
		pic.add_css_class("vb-content");
		pic.set_content_fit(gtk::ContentFit::Fill);
		pic.set_can_shrink(true);
		pic.set_hexpand(true);
		pic.set_vexpand(true);
		win.set_child(Some(&pic));
		forward_input(&pic, &win, &a2, (0.0, 0.0));
		win.connect_is_active_notify(|w| {
			if w.is_active() {
				sync_clipboard_from_gtk();
			}
		});
		{
			let a_fs = a2.clone();
			win.connect_fullscreened_notify(move |w| {
				a_fs.send(Input::FullscreenChanged(w.is_fullscreen()));
			});
		}
		sync_clipboard_from_gtk();
		let last = std::cell::Cell::new(0u64);
		let size = std::cell::Cell::new((w as i32, h as i32));
		let (a, rx, wn, tl) = (a2.clone(), erx.clone(), win.clone(), title_label.clone());
		pic.add_tick_callback(move |pic, _| {
			let (pw, ph) = (pic.width(), pic.height());
			if pw > 0 && ph > 0 && (pw, ph) != size.get() {
				size.set((pw, ph));
				a.send(Input::Resize { width: pw as u32, height: ph as u32 });
			}
			while let Ok(e) = rx.borrow().try_recv() {
				match e {
					AppEvent::Cursor(c) => pic.set_cursor_from_name(Some(if c == "auto" { "default" } else { &c })),
					AppEvent::Title(t) => {
						wn.set_title(Some(&t));
						tl.set_text(&t);
					}
					AppEvent::Fullscreen(on) => {
						if on {
							wn.fullscreen();
						} else {
							wn.unfullscreen();
						}
						a.send(Input::FullscreenChanged(on));
					}
					AppEvent::PointerLock(_) => {
						a.send(Input::PointerLockChanged(false));
					}
					AppEvent::Emit { name, json } => match name.as_str() {
						"clipboard" => write_clipboard_to_gtk(&json),
						"win.minimize" => wn.minimize(),
						"win.maximize" => {
							if json == "false" {
								wn.unmaximize();
							} else {
								wn.maximize();
							}
						}
						"win.fullscreen" => {
							if json == "false" {
								wn.unfullscreen();
							} else {
								wn.fullscreen();
							}
						}
						"win.close" => wn.close(),
						"win.title" => {
							wn.set_title(Some(&json));
							tl.set_text(&json);
						}
						_ => {}
					},
					AppEvent::Exited(err) => {
						if let Some(e) = err {
							eprintln!("vibebox native: {e}");
						}
						wn.close();
					}
					_ => {}
				}
			}
			if let Some(f) = a.frame() {
				if f.seq != last.get() {
					last.set(f.seq);
					pic.set_paintable(Some(&texture(&f)));
				}
			}
			glib::ControlFlow::Continue
		});
		crate::theme::center_window_on_monitor(&win, w as i32, h as i32 + 28);
		win.present();
	});
	gapp.run_with_args::<&str>(&[]);
	app.quit();
	Ok(())
}
