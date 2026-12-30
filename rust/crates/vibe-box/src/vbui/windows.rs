//! The host windows of native vibeBox (GTK main thread). Each vibeNative view the UI opens is a
//! vibeBox window (an undecorated GTK window showing its section.vo-window, xfwm frame included)
//! or a popup (a menu the UI appended to document.body, shown in a GtkPopover on the window under
//! it, so it can extend past the window like a real menu). Frames arrive premultiplied from the
//! app thread; pointer, wheel and keys go back as page coordinates.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

use gtk4 as gtk;
use gtk::prelude::*;
use gtk::{gdk, glib};

use crate::native::window as native_window;
use crate::native::{AppEvent, AppHandle, Input, Mods};

enum Shell {
	Window(gtk::ApplicationWindow),
	Popup(gtk::Popover),
}

#[derive(Debug, PartialEq, Eq)]
enum TickResizeAction {
	SyncLastSent(i32, i32),
	WaitPending,
	EmitResize(i32, i32),
	Noop,
}

#[derive(Default)]
struct ViewResizeTracker {
	/// deadline while a programmatic move_view resize is settling so the tick callback does not clobber it
	pending_resize_until: Option<Instant>,
	/// allocation sizes recently posted by GTK's tick callback to JS so echoed ViewMove calls do not ping-pong
	host_reported_sizes: VecDeque<(i32, i32)>,
	/// deadline while the host window manager / user is actively resizing this window
	user_resizing_until: Option<Instant>,
}

impl ViewResizeTracker {
	fn on_begin_resize(&mut self, now: Instant) {
		self.pending_resize_until = None;
		self.user_resizing_until = Some(now + Duration::from_millis(400));
	}

	fn on_tick_allocation(
		&mut self,
		v_w: &mut f32,
		v_h: &mut f32,
		pw: i32,
		ph: i32,
		last_sent: (i32, i32),
		now: Instant,
	) -> TickResizeAction {
		let same = (v_w.round() as i32 - pw).abs() <= 1 && (v_h.round() as i32 - ph).abs() <= 1;
		if same {
			self.pending_resize_until = None;
			return TickResizeAction::SyncLastSent(pw, ph);
		}
		let pending = self.pending_resize_until.map(|until| now < until).unwrap_or(false);
		if pending {
			return TickResizeAction::WaitPending;
		}
		self.pending_resize_until = None;
		if (pw, ph) != last_sent {
			// Update stored view size immediately so in-flight ticks and echoed ViewMove do not treat
			// GTK's own allocation change as a programmatic shrink/grow request.
			*v_w = pw as f32;
			*v_h = ph as f32;
			if self.host_reported_sizes.len() >= 32 {
				self.host_reported_sizes.pop_front();
			}
			self.host_reported_sizes.push_back((pw, ph));
			self.user_resizing_until = Some(now + Duration::from_millis(300));
			return TickResizeAction::EmitResize(pw, ph);
		}
		TickResizeAction::Noop
	}

	fn on_move_view(
		&mut self,
		v_x: &mut f32,
		v_y: &mut f32,
		v_w: &mut f32,
		v_h: &mut f32,
		x: f32,
		y: f32,
		w: f32,
		h: f32,
		cw: i32,
		ch: i32,
		now: Instant,
	) -> Option<(i32, i32)> {
		let (tw, th) = (w.round() as i32, h.round() as i32);
		*v_x = x;
		*v_y = y;
		if let Some(pos) = self
			.host_reported_sizes
			.iter()
			.position(|&(hw, hh)| (hw - tw).abs() <= 1 && (hh - th).abs() <= 1)
		{
			self.host_reported_sizes.drain(..=pos);
			return None;
		}
		if self.user_resizing_until.map(|until| now < until).unwrap_or(false) {
			return None;
		}
		self.user_resizing_until = None;
		let resized = (v_w.round() as i32 - tw).abs() > 1 || (v_h.round() as i32 - th).abs() > 1;
		*v_w = w;
		*v_h = h;
		if resized && ((cw - tw).abs() > 1 || (ch - th).abs() > 1) {
			self.pending_resize_until = Some(now + Duration::from_millis(150));
			return Some((tw, th));
		}
		None
	}
}

struct ViewWin {
	shell: Shell,
	title: String,
	title_label: Option<gtk::Label>,
	picture: gtk::Picture,
	cursor_era: Option<&'static str>,
	/// Real guest-translated or era-matched cursor active for this VM window.
	vm_cursor: Option<gdk::Cursor>,
	/// False while a graphical Windows VM has not yet confirmed guest cursor suppression.
	guest_cursor_suppressed: bool,
	x: f32,
	y: f32,
	w: f32,
	h: f32,
	/// the press that started a title bar drag or an edge resize: device, button, surface x, y, time
	press: Option<(gdk::Device, u32, f64, f64, u32)>,
	frame_seq: u64,
	resize_tracker: ViewResizeTracker,
	takeover_state: crate::seamless_host::SeamlessTakeoverState,
}

struct Ui {
	app: AppHandle,
	gtk_app: gtk::Application,
	views: HashMap<String, ViewWin>,
	/// win.open arrived before the view: title, centered, resizable
	pending: HashMap<String, (String, bool)>,
	/// Known Windows cursor eras keyed by lowercased VM display name from vm.start.
	vm_eras: HashMap<String, Option<&'static str>>,
	focused: Option<String>,
}

thread_local! {
	static UI: RefCell<Option<Ui>> = const { RefCell::new(None) };
}

/// The window state, or None while it is borrowed: GTK emits some signals synchronously from
/// calls made with the state borrowed (set_default_size notifies default-width at once), and
/// those handlers then skip their bookkeeping instead of panicking.
fn with_ui<R>(f: impl FnOnce(&mut Ui) -> R) -> Option<R> {
	UI.with(|u| u.try_borrow_mut().ok().and_then(|mut g| g.as_mut().map(f)))
}

pub fn install(app: AppHandle, gtk_app: gtk::Application, theme: crate::theme::ThemeInfo) {
	if let Some(d) = gdk::Display::default() {
		crate::theme::apply_gtk_theme(&d, &theme);
	}
	UI.with(|u| {
		*u.borrow_mut() = Some(Ui {
			app,
			gtk_app,
			views: HashMap::new(),
			pending: HashMap::new(),
			vm_eras: HashMap::new(),
			focused: None,
		})
	});
}

fn is_vm_runtime_title(title: &str) -> bool {
	title.contains("[Running]")
		|| title.contains("[Paused]")
		|| title.contains("[Starting]")
		|| title.contains("[Powered Off]")
}

fn is_vibebox_manager_title(title: &str) -> bool {
	let t = title.trim();
	t.eq_ignore_ascii_case("vibebox") || t.to_ascii_lowercase().contains("vibebox manager")
}

fn resolve_view_cursor_era(title: &str, vm_eras: &HashMap<String, Option<&'static str>>) -> Option<&'static str> {
	if !is_vm_runtime_title(title) {
		return None;
	}
	let lower = title.to_ascii_lowercase();
	for (vm_name, era) in vm_eras {
		if !vm_name.is_empty() && lower.contains(vm_name) {
			return *era;
		}
	}
	crate::win_cursors::cursor_era_for_preset(title)
}

fn is_vm_chrome_cursor(raw_name: &str) -> bool {
	matches!(
		normalize_host_cursor(raw_name),
		"ew-resize"
			| "ns-resize"
			| "nwse-resize"
			| "nesw-resize"
			| "col-resize"
			| "row-resize"
			| "n-resize"
			| "s-resize"
			| "e-resize"
			| "w-resize"
			| "ne-resize"
			| "nw-resize"
			| "se-resize"
			| "sw-resize"
			| "grab"
			| "grabbing"
	)
}

fn apply_view_cursor(v: &mut ViewWin, raw_name: &str) {
	if !v.guest_cursor_suppressed && is_vm_runtime_title(&v.title) && !is_vm_chrome_cursor(raw_name) {
		v.picture.set_cursor_from_name(Some("none"));
		return;
	}
	if let Some(era) = v.cursor_era {
		let scale = crate::win_cursors::cursor_scale_for_widget(&v.picture);
		let cur = crate::win_cursors::cursor_for(era, raw_name, scale);
		v.vm_cursor = cur.clone();
		v.picture.set_cursor(cur.as_ref());
	} else {
		let css = normalize_host_cursor(raw_name);
		v.picture.set_cursor_from_name(Some(css));
	}
}

/// Updates whether the matching VM has confirmed guest software cursor suppression. While false,
/// the host GTK4 cursor stays hidden (`none`) except over VM chrome resize handles.
pub fn set_vm_cursor_suppressed(vm_name: &str, suppressed: bool) {
	let key = vm_name.trim().to_ascii_lowercase();
	with_ui(|ui| {
		for v in ui.views.values_mut() {
			if matches_vm_view(&v.title, &key) {
				if v.guest_cursor_suppressed != suppressed {
					v.guest_cursor_suppressed = suppressed;
					if suppressed {
						if let Some(ref cur) = v.vm_cursor {
							v.picture.set_cursor(Some(cur));
						} else {
							apply_view_cursor(v, "arrow");
						}
					} else {
						v.picture.set_cursor_from_name(Some("none"));
					}
				}
			}
		}
	});
}

fn matches_vm_view(title: &str, key: &str) -> bool {
	if !key.is_empty() && title.to_ascii_lowercase().contains(key) {
		return is_vm_runtime_title(title) || !title.to_ascii_lowercase().contains("manager");
	}
	false
}

/// Registers the Windows cursor era for a started VM and immediately applies the authentic cursor
/// on its GTK4 Picture if the VM window is already open. Must be called on the GTK main thread.
pub fn set_vm_cursor_era(vm_name: &str, era: Option<&'static str>) {
	let key = vm_name.trim().to_ascii_lowercase();
	with_ui(|ui| {
		if !key.is_empty() {
			ui.vm_eras.insert(key.clone(), era);
		}
		for v in ui.views.values_mut() {
			if matches_vm_view(&v.title, &key) || (is_vm_runtime_title(&v.title) && v.cursor_era.is_none()) {
				v.cursor_era = era.or_else(|| crate::win_cursors::cursor_era_for_preset(&v.title));
				if v.cursor_era.is_some() && v.vm_cursor.is_none() {
					apply_view_cursor(v, "arrow");
				}
			}
		}
	});
}

/// Updates the active Windows cursor shape on the matching VM window directly from the guest
/// thread using the era cursor set (fallback when the guest has not exposed a raw bitmap yet).
/// Must be called on the GTK main thread.
pub fn set_vm_cursor(vm_name: &str, era: Option<&'static str>, raw_name: &str) {
	let key = vm_name.trim().to_ascii_lowercase();
	with_ui(|ui| {
		for v in ui.views.values_mut() {
			if matches_vm_view(&v.title, &key) {
				if v.cursor_era.is_none() {
					v.cursor_era = era.or_else(|| crate::win_cursors::cursor_era_for_preset(&v.title));
				}
				apply_view_cursor(v, raw_name);
			}
		}
	});
}

/// Translates a raw straight-alpha RGBA guest cursor bitmap and hotspot directly into a native
/// GTK4 `gdk::Cursor::from_texture` on the matching VM window. Must be called on the GTK thread.
pub fn set_vm_cursor_bitmap(
	vm_name: &str,
	w: u32,
	h: u32,
	hot_x: i32,
	hot_y: i32,
	rgba: Vec<u8>,
) {
	if w == 0 || h == 0 || w > 256 || h > 256 {
		return;
	}
	let expected = (w as usize).saturating_mul(h as usize).saturating_mul(4);
	if rgba.len() != expected {
		return;
	}
	if !vibe_dev::mouse::is_valid_cursor_rgba(&rgba) {
		return;
	}
	let key = vm_name.trim().to_ascii_lowercase();
	let fallback = gdk::Cursor::from_name("default", None);
	let raw = crate::win_cursors::DecodedCursor {
		width: w,
		height: h,
		hot_x: hot_x.clamp(0, w.saturating_sub(1) as i32),
		hot_y: hot_y.clamp(0, h.saturating_sub(1) as i32),
		rgba,
	};
	let mut cached: Option<(u32, gdk::Cursor)> = None;
	with_ui(|ui| {
		for v in ui.views.values_mut() {
			if matches_vm_view(&v.title, &key) {
				let scale = crate::win_cursors::cursor_scale_for_widget(&v.picture);
				let cursor = if let Some((s, ref cur)) = cached {
					if s == scale {
						cur.clone()
					} else {
						let scaled = crate::win_cursors::scale_cursor_rgba(&raw, scale);
						let bytes = glib::Bytes::from_owned(scaled.rgba);
						let texture = gdk::MemoryTexture::new(
							scaled.width as i32,
							scaled.height as i32,
							gdk::MemoryFormat::R8g8b8a8,
							&bytes,
							(scaled.width * 4) as usize,
						);
						let cur = gdk::Cursor::from_texture(&texture, scaled.hot_x, scaled.hot_y, fallback.as_ref());
						cached = Some((scale, cur.clone()));
						cur
					}
				} else {
					let scaled = crate::win_cursors::scale_cursor_rgba(&raw, scale);
					let bytes = glib::Bytes::from_owned(scaled.rgba);
					let texture = gdk::MemoryTexture::new(
						scaled.width as i32,
						scaled.height as i32,
						gdk::MemoryFormat::R8g8b8a8,
						&bytes,
						(scaled.width * 4) as usize,
					);
					let cur = gdk::Cursor::from_texture(&texture, scaled.hot_x, scaled.hot_y, fallback.as_ref());
					cached = Some((scale, cur.clone()));
					cur
				};
				v.vm_cursor = Some(cursor.clone());
				if v.guest_cursor_suppressed || !is_vm_runtime_title(&v.title) {
					v.picture.set_cursor(Some(&cursor));
				} else {
					v.picture.set_cursor_from_name(Some("none"));
				}
			}
		}
	});
}

/// An app event, on the GTK thread.
pub fn event(ev: AppEvent) {
	match ev {
		AppEvent::ViewOpen { id, x, y, w, h } => open_view(&id, x, y, w, h),
		AppEvent::ViewMove { id, x, y, w, h } => move_view(&id, x, y, w, h),
		AppEvent::ViewClose { id } => close_view(&id),
		AppEvent::Frame { view } => present(&view),
		AppEvent::Cursor(name) => {
			with_ui(|ui| {
				for v in ui.views.values_mut() {
					if v.vm_cursor.is_some() || is_vm_runtime_title(&v.title) {
						if is_vm_chrome_cursor(&name) {
							let css = normalize_host_cursor(&name);
							v.picture.set_cursor_from_name(Some(css));
						} else if !v.guest_cursor_suppressed && is_vm_runtime_title(&v.title) {
							v.picture.set_cursor_from_name(Some("none"));
						} else if let Some(ref cur) = v.vm_cursor {
							v.picture.set_cursor(Some(cur));
						} else {
							apply_view_cursor(v, &name);
						}
					} else {
						apply_view_cursor(v, &name);
					}
				}
			});
		}
		AppEvent::Fullscreen(on) => {
			with_ui(|ui| {
				let id = ui.focused.clone();
				if let Some(ViewWin { shell: Shell::Window(w), .. }) = id.and_then(|i| ui.views.get(&i)) {
					if on { w.fullscreen() } else { w.unfullscreen() }
				}
				ui.app.send(Input::FullscreenChanged(on));
			});
		}
		// GTK 4 has no pointer lock; the VM keeps absolute pointer input
		AppEvent::PointerLock(_) => {
			with_ui(|ui| ui.app.send(Input::PointerLockChanged(false)));
		}
		AppEvent::Title(_) => {}
		AppEvent::Emit { name, json } => {
			if name == "clipboard" {
				native_window::write_clipboard_to_gtk(&json);
			}
		}
		AppEvent::Exited(err) => {
			if let Some(e) = err {
				eprintln!("vibebox: the UI stopped: {e}");
			}
			with_ui(|ui| ui.gtk_app.quit());
		}
	}
}

/// `win.*` host calls, on the GTK thread.
pub fn host(name: &str, a: &super::json::Json) {
	let id = a.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
	let flag = a.get("value").and_then(|v| v.as_bool()).unwrap_or(false);
	match name {
		"win.open" => {
			let title = a.get("title").and_then(|v| v.as_str()).unwrap_or("vibeBox").to_string();
			let center = a.get("center").and_then(|v| v.as_bool()).unwrap_or(false);
			with_ui(|ui| {
				let era = resolve_view_cursor_era(&title, &ui.vm_eras);
				match ui.views.get_mut(&id) {
					Some(v) => {
						v.title = title.clone();
						if era.is_some() {
							v.cursor_era = era;
							apply_view_cursor(v, "arrow");
						}
						if let Shell::Window(w) = &v.shell {
							w.set_title(Some(&title));
						}
						if let Some(lbl) = &v.title_label {
							lbl.set_text(&title);
						}
					}
					_ => {
						ui.pending.insert(id.clone(), (title, center));
					}
				}
			});
		}
		"win.title" => {
			let t = a.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
			with_ui(|ui| {
				let era = resolve_view_cursor_era(&t, &ui.vm_eras);
				if let Some(v) = ui.views.get_mut(&id) {
					v.title = t.clone();
					if era.is_some() && v.cursor_era != era {
						v.cursor_era = era;
						apply_view_cursor(v, "arrow");
					}
					if let Shell::Window(w) = &v.shell {
						w.set_title(Some(&t));
					}
					if let Some(lbl) = &v.title_label {
						lbl.set_text(&t);
					}
				}
			});
		}
		"win.focus" => window_of(&id, |w| w.present()),
		"win.minimize" => window_of(&id, |w| w.minimize()),
		"win.maximize" => window_of(&id, |w| if flag { w.maximize() } else { w.unmaximize() }),
		"win.fullscreen" => window_of(&id, |w| if flag { w.fullscreen() } else { w.unfullscreen() }),
		"win.modal" => window_of(&id, |w| w.set_modal(flag)),
		"win.transient" => {
			let parent = a.get("parent").and_then(|v| v.as_str()).map(str::to_string);
			with_ui(|ui| {
				let p = parent.and_then(|p| match ui.views.get(&p) {
					Some(ViewWin { shell: Shell::Window(w), .. }) => Some(w.clone()),
					_ => None,
				});
				if let Some(ViewWin { shell: Shell::Window(w), .. }) = ui.views.get(&id) {
					w.set_transient_for(p.as_ref());
				}
			});
		}
		"win.beginMove" | "win.beginResize" => {
			let edge = match a.get("edge").and_then(|v| v.as_str()).unwrap_or("") {
				"left" => gdk::SurfaceEdge::West,
				"right" => gdk::SurfaceEdge::East,
				"top" => gdk::SurfaceEdge::North,
				"bottom" => gdk::SurfaceEdge::South,
				"top-left" => gdk::SurfaceEdge::NorthWest,
				"top-right" => gdk::SurfaceEdge::NorthEast,
				"bottom-left" => gdk::SurfaceEdge::SouthWest,
				_ => gdk::SurfaceEdge::SouthEast,
			};
			let resize = name == "win.beginResize";
			with_ui(|ui| {
				let Some(v) = ui.views.get_mut(&id) else { return };
				let Shell::Window(w) = &v.shell else { return };
				let Some((dev, button, x, y, time)) = v.press.take() else { return };
				let Some(top) = w.surface().and_then(|s| s.downcast::<gdk::Toplevel>().ok()) else { return };
				// the page saw the press and asked for the drag; the host window manager takes the
				// pointer from here, so the page gets the release it will not see
				ui.app.send(Input::MouseButton { button: 0, down: false, mods: Mods::default() });
				if resize {
					v.resize_tracker.on_begin_resize(Instant::now());
					top.begin_resize(edge, Some(&dev), button as i32, x, y, time);
				} else {
					top.begin_move(&dev, button as i32, x, y, time);
				}
			});
		}
		_ => {}
	}
}

fn window_of(id: &str, f: impl FnOnce(&gtk::ApplicationWindow)) {
	with_ui(|ui| {
		if let Some(ViewWin { shell: Shell::Window(w), .. }) = ui.views.get(id) {
			f(w);
		}
	});
}

fn post_win(app: &AppHandle, id: &str, kind: &str, extra: &str) {
	app.post("win", &format!("{{\"id\":{},\"type\":\"{kind}\"{extra}}}", super::json::quote(id)));
}

fn mods(state: gdk::ModifierType) -> Mods {
	native_window::mods_of(state)
}

/// Normalizes a CSS cursor name for GTK4: maps "auto" and "none" to "default" so the crisp 0ms
/// host GTK4 cursor is never hidden while the VM engine suppresses guest-drawn cursors.
fn normalize_host_cursor(name: &str) -> &str {
	match name.trim() {
		"" | "auto" | "none" => "default",
		other => other,
	}
}

/// Maps Picture widget coordinates `(wx, wy)` onto page CSS coordinates `(px, py)` for a view
/// filling `pic_w x pic_h` with logical page rect `(view_x, view_y, view_w, view_h)`, clamping
/// cleanly at the edges so out-of-bounds motion never snaps or wraps.
pub(crate) fn map_picture_to_page(
	wx: f64,
	wy: f64,
	pic_w: f64,
	pic_h: f64,
	view_x: f64,
	view_y: f64,
	view_w: f64,
	view_h: f64,
) -> (f32, f32) {
	let vw = view_w.max(1.0);
	let vh = view_h.max(1.0);
	let max_x = (vw - 1.0).max(0.0);
	let max_y = (vh - 1.0).max(0.0);
	let lx = if pic_w > 0.0 { (wx * vw / pic_w).clamp(0.0, max_x) } else { wx.clamp(0.0, max_x) };
	let ly = if pic_h > 0.0 { (wy * vh / pic_h).clamp(0.0, max_y) } else { wy.clamp(0.0, max_y) };
	((view_x + lx) as f32, (view_y + ly) as f32)
}

/// Pointer, wheel and press bookkeeping for a view's picture; positions go out in page CSS px.
fn wire_input(id: &str, picture: &gtk::Picture, app: &AppHandle) {
	let to_page = {
		let (id, pic) = (id.to_string(), picture.clone());
		move |x: f64, y: f64| -> (f32, f32) {
			let (vx, vy, vw, vh) = with_ui(|ui| {
				ui.views.get(&id).map(|v| (v.x as f64, v.y as f64, v.w as f64, v.h as f64))
			})
			.flatten()
			.unwrap_or((0.0, 0.0, pic.width().max(1) as f64, pic.height().max(1) as f64));
			map_picture_to_page(x, y, pic.width() as f64, pic.height() as f64, vx, vy, vw, vh)
		}
	};
	let motion = gtk::EventControllerMotion::new();
	{
		let (a, tp) = (app.clone(), to_page.clone());
		motion.connect_enter(move |_, x, y| {
			let (px, py) = tp(x, y);
			a.send(Input::MouseMove { x: px, y: py });
		});
		let (a, tp) = (app.clone(), to_page.clone());
		motion.connect_motion(move |_, x, y| {
			let (px, py) = tp(x, y);
			a.send(Input::MouseMove { x: px, y: py });
		});
		let a = app.clone();
		motion.connect_leave(move |_| a.send(Input::MouseLeave));
	}
	picture.add_controller(motion);

	let click = gtk::GestureClick::new();
	click.set_button(0);
	{
		let pressed_btn = std::rc::Rc::new(std::cell::Cell::new(0u32));
		let (a, tp, id, pb) = (app.clone(), to_page.clone(), id.to_string(), pressed_btn.clone());
		click.connect_pressed(move |g, _, x, y| {
			let button = g.current_button();
			let Some(glfw_btn) = dom_button(button) else { return };
			pb.set(button);
			if let (Some(dev), Some(ev)) = (g.current_event_device(), g.current_event()) {
				let time = ev.time();
				with_ui(|ui| {
					if let Some(v) = ui.views.get_mut(&id) {
						v.press = Some((dev, button, x, y, time));
					}
				});
			}
			let (px, py) = tp(x, y);
			let m = mods(g.current_event_state());
			a.send(Input::MouseMove { x: px, y: py });
			a.send(Input::MouseButton { button: glfw_btn, down: true, mods: m });
		});
		let (a, tp, pb) = (app.clone(), to_page.clone(), pressed_btn.clone());
		click.connect_released(move |g, _, x, y| {
			let raw = g.current_button();
			let btn = if raw != 0 { raw } else { pb.get() };
			pb.set(0);
			let Some(glfw_btn) = dom_button(btn) else { return };
			let (px, py) = tp(x, y);
			let m = mods(g.current_event_state());
			a.send(Input::MouseMove { x: px, y: py });
			a.send(Input::MouseButton { button: glfw_btn, down: false, mods: m });
		});
		let (a, pb) = (app.clone(), pressed_btn.clone());
		click.connect_cancel(move |g, _| {
			let btn = pb.replace(0);
			if let Some(glfw_btn) = dom_button(btn) {
				a.send(Input::MouseButton { button: glfw_btn, down: false, mods: mods(g.current_event_state()) });
			}
		});
	}
	picture.add_controller(click);

	let scroll = gtk::EventControllerScroll::new(gtk::EventControllerScrollFlags::BOTH_AXES);
	{
		let app = app.clone();
		scroll.connect_scroll(move |c, dx, dy| {
			// A wheel notch is 1.0 here (~53 CSS px in vibe-html). Touchpad/surface deltas can be
			// fractional, so scale and ensure any non-zero scroll produces at least 1 px after rounding.
			let scale = if c.unit() == gdk::ScrollUnit::Wheel { 53.0 } else { 4.0 };
			let clamp_nz = |v: f64| -> f32 {
				if v.abs() < 1e-4 {
					0.0
				} else {
					let s = v * scale;
					if s.abs() < 1.0 { s.signum() as f32 } else { s as f32 }
				}
			};
			app.send(Input::Wheel { dx: clamp_nz(dx), dy: clamp_nz(dy) });
			glib::Propagation::Stop
		});
	}
	picture.add_controller(scroll);
}

/// GTK buttons (1 left, 2 middle, 3 right) to the runtime's GLFW numbering (0, 2, 1).
fn dom_button(b: u32) -> Option<u8> {
	match b {
		1 => Some(0),
		3 => Some(1),
		2 => Some(2),
		_ => None,
	}
}

fn wire_keys(widget: &impl IsA<gtk::Widget>, app: &AppHandle, view_id: &str) {
	let keys = gtk::EventControllerKey::new();
	keys.set_propagation_phase(gtk::PropagationPhase::Capture);
	let app2 = app.clone();
	let vid = view_id.to_string();
	keys.connect_key_pressed(move |_, key, code, state| {
		// Only handle Ctrl+Q directly on the vibeBox Manager window so VM windows (including
		// titles without "[Running]" such as "Windows XP") pass Ctrl+Q straight to the guest.
		let is_manager_window = with_ui(|ui| ui.views.get(&vid).map(|v| is_vibebox_manager_title(&v.title)).unwrap_or(false)).unwrap_or(false);
		let ctrl = state.contains(gdk::ModifierType::CONTROL_MASK);
		let alt = state.contains(gdk::ModifierType::ALT_MASK);
		let shift = state.contains(gdk::ModifierType::SHIFT_MASK);
		let super_key = state.contains(gdk::ModifierType::SUPER_MASK);
		if is_manager_window && ctrl && !alt && !shift && !super_key && (key == gdk::Key::q || key == gdk::Key::Q) {
			post_win(&app2, &vid, "close", "");
			return glib::Propagation::Stop;
		}
		let evdev = code.saturating_sub(8);
		app2.send(Input::Key { down: true, key: native_window::dom_key(key), code: native_window::dom_code(evdev).to_string(), mods: native_window::mods_for_key(state, evdev, true), repeat: false });
		glib::Propagation::Stop
	});
	let app3 = app.clone();
	keys.connect_key_released(move |_, key, code, state| {
		let evdev = code.saturating_sub(8);
		app3.send(Input::Key { down: false, key: native_window::dom_key(key), code: native_window::dom_code(evdev).to_string(), mods: native_window::mods_for_key(state, evdev, false), repeat: false });
	});
	widget.add_controller(keys);
}

fn new_picture() -> gtk::Picture {
	let p = gtk::Picture::new();
	p.set_content_fit(gtk::ContentFit::Fill);
	p.set_can_shrink(true);
	p.set_hexpand(true);
	p.set_vexpand(true);
	p.set_focusable(true);
	p
}

fn open_view(id: &str, x: f32, y: f32, w: f32, h: f32) {
	with_ui(|ui| {
		if ui.views.contains_key(id) {
			return;
		}
		let picture = new_picture();
		let (shell, title, title_label, cursor_era, init_vm_cursor) = if id.starts_with("popup-") {
			// the window whose slot holds the popup's corner, else the focused one
			let parent = ui
				.views
				.iter()
				.filter(|(_, v)| matches!(v.shell, Shell::Window(_)))
				.find(|(_, v)| x >= v.x && y >= v.y && x < v.x + v.w.max(1.0) + 4096.0 && y < v.y + v.h.max(1.0) + 2400.0 && x - v.x < 4096.0 && y - v.y < 2400.0)
				.map(|(k, v)| (k.clone(), v.picture.clone(), v.x, v.y))
				.or_else(|| ui.focused.as_ref().and_then(|f| ui.views.get(f).map(|v| (f.clone(), v.picture.clone(), v.x, v.y))));
			let Some((_, anchor, px, py)) = parent else { return };
			let pop = gtk::Popover::new();
			pop.add_css_class("vb-popup");
			pop.set_has_arrow(false);
			pop.set_autohide(false);
			pop.set_position(gtk::PositionType::Bottom);
			pop.set_parent(&anchor);
			picture.set_size_request(w.ceil() as i32, h.ceil() as i32);
			pop.set_child(Some(&picture));
			// Bottom centers the popover under the rectangle; a rectangle as wide as the popup puts
			// its left edge at the popup's x and its top at the popup's y
			pop.set_pointing_to(Some(&gdk::Rectangle::new((x - px) as i32, (y - py) as i32 - 1, w.ceil() as i32, 1)));
			pop.popup();
			wire_keys(&pop, &ui.app, id);
			(Shell::Popup(pop), String::new(), None, None, None)
		} else {
			let win_w = w.ceil() as i32;
			let win_h = h.ceil() as i32 + 28;
			let win = gtk::ApplicationWindow::builder().application(&ui.gtk_app).decorated(true).default_width(win_w).default_height(win_h).build();
			win.add_css_class("vb-window");
			picture.add_css_class("vb-content");
			let (title, _center) = ui.pending.remove(id).unwrap_or_else(|| ("vibeBox".into(), false));
			let cursor_era = resolve_view_cursor_era(&title, &ui.vm_eras);
			let is_vm_runtime = is_vm_runtime_title(&title);
			let guest_cursor_suppressed = !is_vm_runtime || cursor_era.is_none();
			let init_vm_cursor = cursor_era.and_then(|era| {
				let scale = crate::win_cursors::cursor_scale_for_widget(&picture);
				let cur = crate::win_cursors::cursor_for(era, "arrow", scale);
				if guest_cursor_suppressed {
					picture.set_cursor(cur.as_ref());
				} else {
					picture.set_cursor_from_name(Some("none"));
				}
				cur
			});
			win.set_title(Some(&title));
			let (header, title_label) = crate::theme::build_headerbar(&title);
			win.set_titlebar(Some(&header));
			win.set_child(Some(&picture));
			wire_keys(&win, &ui.app, id);
			{
				let (app, id) = (ui.app.clone(), id.to_string());
				win.connect_close_request(move |_| {
					post_win(&app, &id, "close", "");
					glib::Propagation::Stop
				});
			}
			{
				let (app, id) = (ui.app.clone(), id.to_string());
				win.connect_is_active_notify(move |w| {
					let active = w.is_active();
					with_ui(|ui| {
						if active {
							ui.focused = Some(id.clone());
							native_window::sync_clipboard_from_gtk();
						}
					});
					post_win(&app, &id, "focus", &format!(",\"value\":{active}"));
				});
			}
			{
				let (app, id) = (ui.app.clone(), id.to_string());
				win.connect_maximized_notify(move |w| post_win(&app, &id, "maximized", &format!(",\"value\":{}", w.is_maximized())));
			}
			{
				let (app, id) = (ui.app.clone(), id.to_string());
				win.connect_fullscreened_notify(move |w| post_win(&app, &id, "fullscreen", &format!(",\"value\":{}", w.is_fullscreen())));
			}
			// Sync the exact live client-area Picture allocation (excluding the GTK4 HeaderBar)
			// back to vibe-html so dialogs and windows always render 1:1 with zero stretching.
			{
				let (app, id) = (ui.app.clone(), id.to_string());
				let last_sent = std::cell::Cell::new((0i32, 0i32));
				let pending_ipc = std::cell::Cell::new(None::<(i32, i32, Instant)>);
				let last_ipc_at = std::cell::Cell::new(None::<Instant>);
				picture.add_tick_callback(move |pic, _| {
					let (pw, ph) = (pic.width(), pic.height());
					if pw > 0 && ph > 0 {
						let prev = last_sent.get();
						let now = Instant::now();
						let action = with_ui(|ui| {
							ui.views
								.get_mut(&id)
								.map(|v| v.resize_tracker.on_tick_allocation(&mut v.w, &mut v.h, pw, ph, prev, now))
						})
						.flatten()
						.unwrap_or(TickResizeAction::Noop);
						match action {
							TickResizeAction::SyncLastSent(w, h) => last_sent.set((w, h)),
							TickResizeAction::EmitResize(w, h) => {
								last_sent.set((w, h));
								if is_vm_runtime {
									// Coalesce rapid drag ticks before emitting resize IPC for VM runtimes.
									pending_ipc.set(Some((w, h, now)));
								} else {
									post_win(&app, &id, "resize", &format!(",\"width\":{w},\"height\":{h}"));
								}
							}
							TickResizeAction::WaitPending | TickResizeAction::Noop => {}
						}
						if is_vm_runtime {
							if let Some((rw, rh, at)) = pending_ipc.get() {
								let debounced = now.saturating_duration_since(at) >= Duration::from_millis(80);
								let cooled = last_ipc_at
									.get()
									.map_or(true, |t| now.saturating_duration_since(t) >= Duration::from_millis(120));
								if debounced && cooled {
									pending_ipc.set(None);
									last_ipc_at.set(Some(now));
									post_win(&app, &id, "resize", &format!(",\"width\":{rw},\"height\":{rh}"));
								}
							}
						}
					}
					glib::ControlFlow::Continue
				});
			}
			crate::theme::center_window_on_monitor(&win, win_w, win_h);
			win.present();
			(Shell::Window(win), title, Some(title_label), cursor_era, init_vm_cursor)
		};
		wire_input(id, &picture, &ui.app);
		ui.views.insert(id.to_string(), ViewWin { shell, title: title.clone(), title_label, picture, cursor_era, vm_cursor: init_vm_cursor, guest_cursor_suppressed: !is_vm_runtime_title(&title) || cursor_era.is_none(), x, y, w, h, press: None, frame_seq: 0, resize_tracker: ViewResizeTracker::default(), takeover_state: crate::seamless_host::SeamlessTakeoverState::new(crate::seamless_host::WindowChromeState::default()) });
	});
	present(id);
}

fn move_view(id: &str, x: f32, y: f32, w: f32, h: f32) {
	with_ui(|ui| {
		// a popup's parent picture and its page origin, looked up before the popup is borrowed
		let parent_origin = match ui.views.get(id).map(|v| &v.shell) {
			Some(Shell::Popup(pop)) => pop.parent().and_then(|parent| ui.views.values().find(|o| o.picture.upcast_ref::<gtk::Widget>() == &parent).map(|o| (o.x, o.y))),
			_ => None,
		};
		let Some(v) = ui.views.get_mut(id) else { return };
		match &v.shell {
			Shell::Window(win) => {
				let (cw, ch) = if v.picture.width() > 0 && v.picture.height() > 0 {
					(v.picture.width(), v.picture.height())
				} else {
					(win.default_width(), (win.default_height() - 28).max(1))
				};
				if let Some((tw, th)) = v.resize_tracker.on_move_view(
					&mut v.x,
					&mut v.y,
					&mut v.w,
					&mut v.h,
					x,
					y,
					w,
					h,
					cw,
					ch,
					Instant::now(),
				) {
					resize_window(win, &v.picture, tw, th);
				}
			}
			Shell::Popup(pop) => {
				(v.x, v.y, v.w, v.h) = (x, y, w, h);
				v.picture.set_size_request(w.ceil() as i32, h.ceil() as i32);
				if let Some((px, py)) = parent_origin {
					pop.set_pointing_to(Some(&gdk::Rectangle::new((x - px) as i32, (y - py) as i32 - 1, w.ceil() as i32, 1)));
				}
			}
		}
	});
}

/// Resizes a host GTK4 window programmatically without unmapping/remapping it.
fn resize_window(win: &gtk::ApplicationWindow, picture: &gtk::Picture, w: i32, h: i32) {
	if win.is_maximized() || win.is_fullscreen() {
		return;
	}
	let header_h = if win.is_mapped() && picture.height() > 0 && win.height() > picture.height() {
		win.height() - picture.height()
	} else {
		28
	};
	// Clear any prior grow size request before applying the new default size, and never
	// unmap/remap a mapped window with set_visible(false/true), which breaks grabs and
	// lets Wayland/X11 move the window around.
	picture.set_size_request(-1, -1);
	win.set_default_size(w, h + header_h);
	if !win.is_mapped() {
		return;
	}
	if w > picture.width() || h > picture.height() {
		picture.set_size_request(w, h);
		let p = picture.clone();
		glib::timeout_add_local_once(std::time::Duration::from_millis(100), move || p.set_size_request(-1, -1));
	} else {
		win.queue_resize();
	}
}

/// Toggles full-bleed multi-monitor borderless desktop-layer takeover (`_NET_WM_STATE_BELOW`)
/// for a VM window, cleanly restoring its exact prior bounds, chrome, and stacking on exit.
/// Must be called on the GTK main thread.
pub fn set_seamless_takeover(id: &str, enabled: bool) {
	let monitors = crate::seamless_host::query_monitors();
	with_ui(|ui| {
		let target_id = if !id.is_empty() && ui.views.contains_key(id) {
			Some(id.to_string())
		} else {
			ui.focused
				.as_deref()
				.filter(|fid| ui.views.contains_key(*fid))
				.map(str::to_string)
				.or_else(|| {
					ui.views
						.iter()
						.find(|(_, v)| matches!(v.shell, Shell::Window(_)) && is_vm_runtime_title(&v.title))
						.map(|(k, _)| k.clone())
				})
		};
		let Some(key) = target_id else { return };
		let Some(v) = ui.views.get_mut(&key) else { return };
		let Shell::Window(win) = &v.shell else { return };

		if enabled && !v.takeover_state.is_active() {
			let cur = crate::seamless_host::WindowChromeState {
				bounds: crate::seamless_host::MonitorBounds {
					x: v.x.round() as i32,
					y: v.y.round() as i32,
					width: win.width().max(v.w.round() as i32).max(1) as u32,
					height: win.height().max(v.h.round() as i32).max(1) as u32,
					monitor_count: 1,
				},
				decorated: win.is_decorated(),
				fullscreen: win.is_fullscreen(),
				maximized: win.is_maximized(),
				stacking: crate::seamless_host::StackingLayer::Normal,
			};
			v.takeover_state.update_windowed_chrome(cur);
			let target = v.takeover_state.enter(monitors);
			if cur.maximized {
				win.unmaximize();
			}
			win.set_decorated(target.decorated);
			win.fullscreen();
			win.set_default_size(target.bounds.width as i32, target.bounds.height as i32);
		} else if !enabled && v.takeover_state.is_active() {
			let restored = v.takeover_state.exit();
			win.unfullscreen();
			win.set_decorated(restored.decorated);
			win.set_default_size(restored.bounds.width as i32, restored.bounds.height as i32);
			if restored.maximized {
				win.maximize();
			}
		}
	});
}

fn close_view(id: &str) {
	let last = with_ui(|ui| {
		if let Some(v) = ui.views.remove(id) {
			match v.shell {
				Shell::Window(w) => w.destroy(),
				Shell::Popup(p) => {
					p.popdown();
					p.unparent();
				}
			}
		}
		if ui.focused.as_deref() == Some(id) {
			ui.focused = None;
		}
		!ui.views.values().any(|v| matches!(v.shell, Shell::Window(_)))
	});
	// the manager and every VM window closed: vibeBox quits, as the page's app does with its last window
	if last == Some(true) {
		with_ui(|ui| ui.gtk_app.quit());
	}
}

fn present(id: &str) {
	with_ui(|ui| {
		let Some(f) = ui.app.view_frame(id) else { return };
		let Some(v) = ui.views.get_mut(id) else { return };
		if f.seq == v.frame_seq || f.w == 0 || f.h == 0 {
			return;
		}
		v.frame_seq = f.seq;
		v.picture.set_paintable(Some(&native_window::texture(&f)));
	});
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn normalize_host_cursor_never_hides_pointer() {
		assert_eq!(normalize_host_cursor("none"), "default");
		assert_eq!(normalize_host_cursor("auto"), "default");
		assert_eq!(normalize_host_cursor(""), "default");
		assert_eq!(normalize_host_cursor("text"), "text");
		assert_eq!(normalize_host_cursor("nwse-resize"), "nwse-resize");
	}

	#[test]
	fn map_picture_to_page_scales_and_clamps_cleanly() {
		// 1:1 match
		assert_eq!(map_picture_to_page(120.0, 80.0, 800.0, 600.0, 10.0, 20.0, 800.0, 600.0), (130.0, 100.0));
		// Scaled 2x picture to logical view
		assert_eq!(map_picture_to_page(800.0, 600.0, 1600.0, 1200.0, 50.0, 40.0, 800.0, 600.0), (450.0, 340.0));
		// Out-of-bounds clamping on all edges
		assert_eq!(map_picture_to_page(-15.0, -5.0, 800.0, 600.0, 10.0, 20.0, 800.0, 600.0), (10.0, 20.0));
		assert_eq!(map_picture_to_page(900.0, 700.0, 800.0, 600.0, 10.0, 20.0, 800.0, 600.0), (809.0, 619.0));
	}

	#[test]
	fn resize_tracker_suppresses_echoed_view_moves_during_drag_and_allows_settled_programmatic_resize() {
		let mut tracker = ViewResizeTracker::default();
		let t0 = Instant::now();
		let (mut vx, mut vy, mut vw, mut vh) = (0.0f32, 0.0f32, 640.0f32, 480.0f32);

		tracker.on_begin_resize(t0);
		assert_eq!(
			tracker.on_tick_allocation(&mut vw, &mut vh, 800, 600, (640, 480), t0 + Duration::from_millis(16)),
			TickResizeAction::EmitResize(800, 600)
		);
		assert_eq!(
			tracker.on_tick_allocation(&mut vw, &mut vh, 860, 640, (800, 600), t0 + Duration::from_millis(32)),
			TickResizeAction::EmitResize(860, 640)
		);
		assert_eq!((vw, vh), (860.0, 640.0));

		// Echoed ViewMove for (800, 600) arrives while live picture is already 860x640: must NOT ping-pong
		assert_eq!(
			tracker.on_move_view(&mut vx, &mut vy, &mut vw, &mut vh, 0.0, 0.0, 800.0, 600.0, 860, 640, t0 + Duration::from_millis(40)),
			None
		);
		assert_eq!((vw, vh), (860.0, 640.0));

		// Unrelated programmatic ViewMove while user drag is still active must NOT fight pointer
		assert_eq!(
			tracker.on_move_view(&mut vx, &mut vy, &mut vw, &mut vh, 0.0, 0.0, 640.0, 480.0, 860, 640, t0 + Duration::from_millis(100)),
			None
		);

		// Echoed ViewMove for (860, 640) settles cleanly
		assert_eq!(
			tracker.on_move_view(&mut vx, &mut vy, &mut vw, &mut vh, 0.0, 0.0, 860.0, 640.0, 860, 640, t0 + Duration::from_millis(120)),
			None
		);

		// After drag settles (>300ms), genuine programmatic resize (e.g. Host+A) applies cleanly
		assert_eq!(
			tracker.on_move_view(&mut vx, &mut vy, &mut vw, &mut vh, 0.0, 0.0, 1024.0, 768.0, 860, 640, t0 + Duration::from_millis(500)),
			Some((1024, 768))
		);
	}

	#[test]
	fn ctrl_q_only_matches_vibebox_manager_titles() {
		assert!(is_vibebox_manager_title("vibeBox Manager"));
		assert!(is_vibebox_manager_title("vibeBox"));
		assert!(is_vibebox_manager_title("  vibebox manager  "));
		assert!(!is_vibebox_manager_title("Windows XP"));
		assert!(!is_vibebox_manager_title("Windows XP x64"));
		assert!(!is_vibebox_manager_title("Windows XP [Running]"));
		assert!(!is_vibebox_manager_title("Windows NT 4.0"));
	}
}
