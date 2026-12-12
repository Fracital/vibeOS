//! `win32kfull.sys` Kernel Window Manager and Message Queue (`#![no_std]` + `alloc`).
//!
//! Implements:
//! - Window Station -> Desktop -> HWND hierarchy (`WinStaKernel`, `DesktopKernel`,
//!   `HwndKernel`) with Z-order bands (`WS_EX_TOPMOST` above normal windows) and
//!   front-to-back hit-testing.
//! - `NtUserCreateWindowEx`, `NtUserDestroyWindow`, `NtUserSetWindowPos`, and
//!   `NtUserShowWindow`.
//! - Per-thread message queues (`NtUserPostMessage`, `NtUserGetMessage`,
//!   `NtUserPeekMessage`), kernel timers, and `QS_KEY` / `QS_MOUSE` / `QS_PAINT` /
//!   `QS_TIMER` wake masks.
//! - `dom_backed` paint-suppression flag so windows rendered by the native DOM
//!   shell keep full HWND geometry, Z-order, hit-testing, and input routing while
//!   suppressing redundant kernel `WM_PAINT` and `QS_PAINT` synthesis.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::String;
use alloc::vec::Vec;

use super::Win32kError;
use super::win32kbase::{Point, Rect};

// ---------------------------------------------------------------------------
// Identifiers and Win32 constants
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct WinStaId(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct DesktopId(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Hwnd(pub u32);

impl Hwnd {
	pub const NULL: Self = Self(0);

	pub const fn is_null(self) -> bool {
		self.0 == 0
	}
}

// Window styles (WS_*)
pub const WS_OVERLAPPED: u32 = 0x0000_0000;
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_MINIMIZE: u32 = 0x2000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_MAXIMIZE: u32 = 0x0100_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_THICKFRAME: u32 = 0x0004_0000;
pub const WS_OVERLAPPEDWINDOW: u32 = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME;

// Extended window styles (WS_EX_*)
pub const WS_EX_TOPMOST: u32 = 0x0000_0008;
pub const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
pub const WS_EX_LAYERED: u32 = 0x0008_0000;

// SetWindowPos flags (SWP_*)
pub const SWP_NOSIZE: u32 = 0x0001;
pub const SWP_NOMOVE: u32 = 0x0002;
pub const SWP_NOZORDER: u32 = 0x0004;
pub const SWP_NOACTIVATE: u32 = 0x0010;
pub const SWP_FRAMECHANGED: u32 = 0x0020;
pub const SWP_SHOWWINDOW: u32 = 0x0040;
pub const SWP_HIDEWINDOW: u32 = 0x0080;

// Queue status wake mask bits (QS_*)
pub const QS_KEY: u32 = 0x0001;
pub const QS_MOUSEMOVE: u32 = 0x0002;
pub const QS_MOUSEBUTTON: u32 = 0x0004;
pub const QS_POSTMESSAGE: u32 = 0x0008;
pub const QS_TIMER: u32 = 0x0010;
pub const QS_PAINT: u32 = 0x0020;
pub const QS_SENDMESSAGE: u32 = 0x0040;
pub const QS_HOTKEY: u32 = 0x0080;
pub const QS_MOUSE: u32 = QS_MOUSEMOVE | QS_MOUSEBUTTON;
pub const QS_INPUT: u32 = QS_MOUSE | QS_KEY;
pub const QS_ALLEVENTS: u32 = QS_INPUT | QS_POSTMESSAGE | QS_TIMER | QS_PAINT | QS_HOTKEY;
pub const QS_ALLINPUT: u32 = QS_ALLEVENTS | QS_SENDMESSAGE;

// Common window messages (WM_*)
pub const WM_NULL: u32 = 0x0000;
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_MOVE: u32 = 0x0003;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_QUIT: u32 = 0x0012;
pub const WM_SHOWWINDOW: u32 = 0x0018;
pub const WM_WINDOWPOSCHANGED: u32 = 0x0047;
pub const WM_NCDESTROY: u32 = 0x0082;
pub const WM_KEYFIRST: u32 = 0x0100;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_KEYLAST: u32 = 0x0109;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_MOUSEFIRST: u32 = 0x0200;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_RBUTTONUP: u32 = 0x0205;
pub const WM_MOUSEWHEEL: u32 = 0x020A;
pub const WM_MOUSELAST: u32 = 0x020E;
pub const WM_USER: u32 = 0x0400;

/// `ShowWindow` command (`SW_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShowWindowCmd {
	Hide,
	ShowNormal,
	ShowMinimized,
	ShowMaximized,
	ShowNoActivate,
	Show,
	Restore,
}

/// Z-order placement target for `NtUserSetWindowPos`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ZOrderInsert {
	Top,
	Bottom,
	TopMost,
	NoTopMost,
	After(Hwnd),
}

/// Parameters for `NtUserCreateWindowEx`.
#[derive(Debug, Clone)]
pub struct CreateWindowParams {
	pub desktop_id: DesktopId,
	pub parent: Option<Hwnd>,
	pub class_name: String,
	pub title: String,
	pub owner_pid: u32,
	pub owner_tid: u32,
	pub style: u32,
	pub ex_style: u32,
	pub rect: Rect,
	/// When true, visuals are backed by the native DOM shell and kernel
	/// `WM_PAINT` / `QS_PAINT` generation is suppressed for this HWND.
	pub dom_backed: bool,
}

/// Kernel window station (`tagWINDOWSTATION`).
#[derive(Debug, Clone)]
pub struct WinStaKernel {
	pub id: WinStaId,
	pub name: String,
	pub session_id: u32,
	pub interactive: bool,
	pub desktops: Vec<DesktopId>,
	pub clipboard_owner: Option<Hwnd>,
	pub clipboard_seq: u32,
}

/// Kernel desktop (`tagDESKTOP`) owned by a `WinStaKernel`.
#[derive(Debug, Clone)]
pub struct DesktopKernel {
	pub id: DesktopId,
	pub winsta_id: WinStaId,
	pub name: String,
	pub bounds: Rect,
	pub desktop_hwnd: Hwnd,
	pub foreground_hwnd: Option<Hwnd>,
	pub focus_hwnd: Option<Hwnd>,
	pub capture_hwnd: Option<Hwnd>,
}

/// Kernel window object (`tagWND`).
#[derive(Debug, Clone)]
pub struct HwndKernel {
	pub hwnd: Hwnd,
	pub desktop_id: DesktopId,
	pub parent: Option<Hwnd>,
	/// Child HWNDs ordered front-to-back (index 0 is visually topmost).
	pub children: Vec<Hwnd>,
	pub class_name: String,
	pub title: String,
	pub owner_pid: u32,
	pub owner_tid: u32,
	pub style: u32,
	pub ex_style: u32,
	pub window_rect: Rect,
	pub client_rect: Rect,
	pub restore_rect: Rect,
	pub show_cmd: ShowWindowCmd,
	pub dirty_region: Option<Rect>,
	/// Paint-suppression flag for DOM-backed windows.
	pub dom_backed: bool,
}

impl HwndKernel {
	pub const fn is_visible(&self) -> bool {
		(self.style & WS_VISIBLE) != 0
	}

	pub const fn is_topmost(&self) -> bool {
		(self.ex_style & WS_EX_TOPMOST) != 0
	}

	pub const fn is_minimized(&self) -> bool {
		(self.style & WS_MINIMIZE) != 0
	}

	pub const fn is_transparent_hit(&self) -> bool {
		(self.ex_style & WS_EX_TRANSPARENT) != 0
	}
}

/// Win32 message structure (`MSG`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Msg {
	pub hwnd: Hwnd,
	pub message: u32,
	pub wparam: usize,
	pub lparam: isize,
	pub time_ms: u64,
	pub pt: Point,
}

/// Result of `NtUserGetMessage`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GetMessageResult {
	/// Normal message retrieved (`GetMessage` returns > 0).
	Message(Msg),
	/// `WM_QUIT` retrieved (`GetMessage` returns 0).
	Quit(Msg),
	/// Queue has no matching message ready; thread should sleep on `wake_mask`.
	WouldBlock,
}

/// Periodic kernel timer attached to a thread message queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KernelTimer {
	pub timer_id: usize,
	pub hwnd: Hwnd,
	pub interval_ms: u64,
	pub next_fire_ms: u64,
	pub ready: bool,
}

/// Per-thread message queue (`tagTHREADINFO` + `tagQ`).
#[derive(Debug, Clone, Default)]
pub struct ThreadMessageQueue {
	pub tid: u32,
	posted: VecDeque<Msg>,
	input_key: VecDeque<Msg>,
	input_mouse: VecDeque<Msg>,
	timers: Vec<KernelTimer>,
	quit_pending: Option<(isize, u64, Point)>,
	wake_mask: u32,
	changed_mask: u32,
}

impl ThreadMessageQueue {
	pub fn new(tid: u32) -> Self {
		Self {
			tid,
			posted: VecDeque::new(),
			input_key: VecDeque::new(),
			input_mouse: VecDeque::new(),
			timers: Vec::new(),
			quit_pending: None,
			wake_mask: 0,
			changed_mask: 0,
		}
	}

	pub const fn wake_mask(&self) -> u32 {
		self.wake_mask
	}

	pub const fn changed_mask(&self) -> u32 {
		self.changed_mask
	}

	pub fn signal_bits(&mut self, bits: u32) {
		self.wake_mask |= bits;
		self.changed_mask |= bits;
	}

	pub fn clear_wake_bits(&mut self, bits: u32) {
		self.wake_mask &= !bits;
	}

	fn has_ready_timer(&self) -> bool {
		self.timers.iter().any(|t| t.ready)
	}

	fn recompute_queue_bits(&mut self, has_dirty_paint: bool) {
		let mut mask = 0u32;
		if !self.input_key.is_empty() {
			mask |= QS_KEY;
		}
		if !self.input_mouse.is_empty() {
			for m in &self.input_mouse {
				if m.message == WM_MOUSEMOVE {
					mask |= QS_MOUSEMOVE;
				} else {
					mask |= QS_MOUSEBUTTON;
				}
			}
		}
		if !self.posted.is_empty() || self.quit_pending.is_some() {
			mask |= QS_POSTMESSAGE;
		}
		if self.has_ready_timer() {
			mask |= QS_TIMER;
		}
		if has_dirty_paint {
			mask |= QS_PAINT;
		}
		self.wake_mask = mask;
	}
}

/// `win32kfull.sys` kernel window manager and message queue subsystem.
#[derive(Debug, Default)]
pub struct Win32kFull {
	next_winsta_id: u32,
	next_desktop_id: u32,
	next_hwnd: u32,
	winstas: BTreeMap<WinStaId, WinStaKernel>,
	desktops: BTreeMap<DesktopId, DesktopKernel>,
	windows: BTreeMap<Hwnd, HwndKernel>,
	thread_queues: BTreeMap<u32, ThreadMessageQueue>,
}

impl Win32kFull {
	pub fn new() -> Self {
		Self {
			next_winsta_id: 1,
			next_desktop_id: 1,
			next_hwnd: 0x0001_0000,
			winstas: BTreeMap::new(),
			desktops: BTreeMap::new(),
			windows: BTreeMap::new(),
			thread_queues: BTreeMap::new(),
		}
	}

	/// Creates a window station (for example, `"WinSta0"`).
	pub fn create_winsta(&mut self, name: &str, session_id: u32, interactive: bool) -> WinStaId {
		let id = WinStaId(self.next_winsta_id);
		self.next_winsta_id += 1;
		self.winstas.insert(
			id,
			WinStaKernel {
				id,
				name: String::from(name),
				session_id,
				interactive,
				desktops: Vec::new(),
				clipboard_owner: None,
				clipboard_seq: 0,
			},
		);
		id
	}

	pub fn winsta(&self, id: WinStaId) -> Option<&WinStaKernel> {
		self.winstas.get(&id)
	}

	/// Creates a desktop attached to `winsta_id` and its root desktop HWND.
	pub fn create_desktop(
		&mut self,
		winsta_id: WinStaId,
		name: &str,
		bounds: Rect,
	) -> Result<DesktopId, Win32kError> {
		if bounds.is_empty() {
			return Err(Win32kError::InvalidParameter);
		}
		let winsta = self
			.winstas
			.get_mut(&winsta_id)
			.ok_or(Win32kError::NotFound)?;
		let id = DesktopId(self.next_desktop_id);
		self.next_desktop_id += 1;
		winsta.desktops.push(id);

		let desktop_hwnd = self.alloc_hwnd();
		let root = HwndKernel {
			hwnd: desktop_hwnd,
			desktop_id: id,
			parent: None,
			children: Vec::new(),
			class_name: String::from("#32769"),
			title: String::from(name),
			owner_pid: 0,
			owner_tid: 0,
			style: WS_VISIBLE,
			ex_style: 0,
			window_rect: bounds,
			client_rect: bounds,
			restore_rect: bounds,
			show_cmd: ShowWindowCmd::ShowNormal,
			dirty_region: None,
			dom_backed: false,
		};
		self.windows.insert(desktop_hwnd, root);
		self.desktops.insert(
			id,
			DesktopKernel {
				id,
				winsta_id,
				name: String::from(name),
				bounds,
				desktop_hwnd,
				foreground_hwnd: None,
				focus_hwnd: None,
				capture_hwnd: None,
			},
		);
		Ok(id)
	}

	pub fn desktop(&self, id: DesktopId) -> Option<&DesktopKernel> {
		self.desktops.get(&id)
	}

	pub fn window(&self, hwnd: Hwnd) -> Option<&HwndKernel> {
		self.windows.get(&hwnd)
	}

	pub fn z_order_children(&self, parent: Hwnd) -> Option<&[Hwnd]> {
		self.windows.get(&parent).map(|w| w.children.as_slice())
	}

	/// `NtUserCreateWindowEx`: creates an `HwndKernel` in the target desktop/parent,
	/// inserts it into the appropriate Z-order band, posts `WM_CREATE`, and sets
	/// `QS_PAINT` if visible and not `dom_backed`.
	pub fn nt_user_create_window_ex(
		&mut self,
		params: CreateWindowParams,
	) -> Result<Hwnd, Win32kError> {
		let desktop = self
			.desktops
			.get(&params.desktop_id)
			.ok_or(Win32kError::NotFound)?;
		let parent_hwnd = params.parent.unwrap_or(desktop.desktop_hwnd);
		let parent_desktop = self
			.windows
			.get(&parent_hwnd)
			.ok_or(Win32kError::InvalidHandle)?
			.desktop_id;
		if parent_desktop != params.desktop_id {
			return Err(Win32kError::InvalidParameter);
		}

		let hwnd = self.alloc_hwnd();
		let is_visible = (params.style & WS_VISIBLE) != 0;
		let is_topmost = (params.ex_style & WS_EX_TOPMOST) != 0;
		let initial_dirty = if is_visible && !params.dom_backed && !params.rect.is_empty() {
			Some(params.rect)
		} else {
			None
		};

		let wnd = HwndKernel {
			hwnd,
			desktop_id: params.desktop_id,
			parent: Some(parent_hwnd),
			children: Vec::new(),
			class_name: params.class_name,
			title: params.title,
			owner_pid: params.owner_pid,
			owner_tid: params.owner_tid,
			style: params.style,
			ex_style: params.ex_style,
			window_rect: params.rect,
			client_rect: params.rect,
			restore_rect: params.rect,
			show_cmd: if is_visible {
				ShowWindowCmd::ShowNormal
			} else {
				ShowWindowCmd::Hide
			},
			dirty_region: initial_dirty,
			dom_backed: params.dom_backed,
		};
		self.windows.insert(hwnd, wnd);

		// Insert into parent's Z-order: topmost windows go at index 0; normal
		// windows go immediately after the last topmost sibling.
		let insert_idx = self.top_index_for_band(parent_hwnd, is_topmost);
		if let Some(parent) = self.windows.get_mut(&parent_hwnd) {
			parent.children.insert(insert_idx, hwnd);
		}

		if is_visible && parent_hwnd == self.desktops[&params.desktop_id].desktop_hwnd {
			if let Some(d) = self.desktops.get_mut(&params.desktop_id) {
				d.foreground_hwnd = Some(hwnd);
			}
		}

		// Enqueue WM_CREATE and signal QS_PAINT if applicable.
		let tid = params.owner_tid;
		if tid != 0 {
			let _ = self.enqueue_thread_msg(
				tid,
				Msg {
					hwnd,
					message: WM_CREATE,
					wparam: 0,
					lparam: 0,
					time_ms: 0,
					pt: Point::new(params.rect.left, params.rect.top),
				},
			);
			if initial_dirty.is_some() {
				self.ensure_queue(tid).signal_bits(QS_PAINT);
			}
		}
		Ok(hwnd)
	}

	/// `NtUserDestroyWindow`: recursively destroys a window and its children,
	/// detaches from parent Z-order, clears desktop focus/foreground pointers,
	/// and posts `WM_DESTROY` / `WM_NCDESTROY`.
	pub fn nt_user_destroy_window(
		&mut self,
		hwnd: Hwnd,
		caller_pid: u32,
	) -> Result<(), Win32kError> {
		let (owner_pid, owner_tid, parent, children, desktop_id) = {
			let w = self.windows.get(&hwnd).ok_or(Win32kError::InvalidHandle)?;
			if w.parent.is_none() {
				// Root desktop window cannot be destroyed directly.
				return Err(Win32kError::AccessDenied);
			}
			if caller_pid != 0 && w.owner_pid != caller_pid {
				return Err(Win32kError::AccessDenied);
			}
			(
				w.owner_pid,
				w.owner_tid,
				w.parent,
				w.children.clone(),
				w.desktop_id,
			)
		};

		// Recursively destroy children first.
		for child in children {
			let _ = self.nt_user_destroy_window(child, 0);
		}

		if let Some(parent_hwnd) = parent {
			if let Some(p) = self.windows.get_mut(&parent_hwnd) {
				p.children.retain(|&c| c != hwnd);
			}
		}

		if let Some(d) = self.desktops.get_mut(&desktop_id) {
			if d.foreground_hwnd == Some(hwnd) {
				d.foreground_hwnd = None;
			}
			if d.focus_hwnd == Some(hwnd) {
				d.focus_hwnd = None;
			}
			if d.capture_hwnd == Some(hwnd) {
				d.capture_hwnd = None;
			}
		}

		let _ = owner_pid;
		self.windows.remove(&hwnd);

		if owner_tid != 0 {
			let _ = self.enqueue_thread_msg(
				owner_tid,
				Msg {
					hwnd,
					message: WM_DESTROY,
					wparam: 0,
					lparam: 0,
					time_ms: 0,
					pt: Point::default(),
				},
			);
			let _ = self.enqueue_thread_msg(
				owner_tid,
				Msg {
					hwnd,
					message: WM_NCDESTROY,
					wparam: 0,
					lparam: 0,
					time_ms: 0,
					pt: Point::default(),
				},
			);
			self.refresh_paint_bit(owner_tid);
		}
		Ok(())
	}

	/// `NtUserSetWindowPos`: updates window geometry, visibility, and Z-order.
	pub fn nt_user_set_window_pos(
		&mut self,
		hwnd: Hwnd,
		insert_after: ZOrderInsert,
		x: i32,
		y: i32,
		cx: i32,
		cy: i32,
		flags: u32,
	) -> Result<(), Win32kError> {
		let (parent_hwnd, owner_tid, old_rect, dom_backed) = {
			let w = self.windows.get(&hwnd).ok_or(Win32kError::InvalidHandle)?;
			let parent = w.parent.ok_or(Win32kError::AccessDenied)?;
			(parent, w.owner_tid, w.window_rect, w.dom_backed)
		};

		let new_x = if (flags & SWP_NOMOVE) != 0 {
			old_rect.left
		} else {
			x
		};
		let new_y = if (flags & SWP_NOMOVE) != 0 {
			old_rect.top
		} else {
			y
		};
		let new_w = if (flags & SWP_NOSIZE) != 0 {
			old_rect.width()
		} else {
			cx.max(0)
		};
		let new_h = if (flags & SWP_NOSIZE) != 0 {
			old_rect.height()
		} else {
			cy.max(0)
		};
		let new_rect = Rect::from_xywh(new_x, new_y, new_w, new_h);

		// Update geometry and show/hide flags.
		if let Some(w) = self.windows.get_mut(&hwnd) {
			w.window_rect = new_rect;
			w.client_rect = new_rect;
			if (flags & SWP_SHOWWINDOW) != 0 {
				w.style |= WS_VISIBLE;
			}
			if (flags & SWP_HIDEWINDOW) != 0 {
				w.style &= !WS_VISIBLE;
			}
		}

		// Update Z-order unless SWP_NOZORDER is set.
		if (flags & SWP_NOZORDER) == 0 {
			match insert_after {
				ZOrderInsert::TopMost => {
					if let Some(w) = self.windows.get_mut(&hwnd) {
						w.ex_style |= WS_EX_TOPMOST;
					}
					self.reposition_in_parent(parent_hwnd, hwnd, 0);
				}
				ZOrderInsert::NoTopMost => {
					if let Some(w) = self.windows.get_mut(&hwnd) {
						w.ex_style &= !WS_EX_TOPMOST;
					}
					self.remove_from_parent(parent_hwnd, hwnd);
					let idx = self.top_index_for_band(parent_hwnd, false);
					if let Some(p) = self.windows.get_mut(&parent_hwnd) {
						p.children.insert(idx, hwnd);
					}
				}
				ZOrderInsert::Top => {
					let is_topmost = self.windows[&hwnd].is_topmost();
					self.remove_from_parent(parent_hwnd, hwnd);
					let idx = self.top_index_for_band(parent_hwnd, is_topmost);
					if let Some(p) = self.windows.get_mut(&parent_hwnd) {
						p.children.insert(idx, hwnd);
					}
				}
				ZOrderInsert::Bottom => {
					let is_topmost = self.windows[&hwnd].is_topmost();
					self.remove_from_parent(parent_hwnd, hwnd);
					let idx = self.bottom_index_for_band(parent_hwnd, is_topmost);
					if let Some(p) = self.windows.get_mut(&parent_hwnd) {
						p.children.insert(idx, hwnd);
					}
				}
				ZOrderInsert::After(target) => {
					if target != hwnd {
						self.remove_from_parent(parent_hwnd, hwnd);
						let pos = self
							.windows
							.get(&parent_hwnd)
							.and_then(|p| p.children.iter().position(|&c| c == target))
							.map(|i| i + 1);
						if let (Some(idx), Some(p)) = (pos, self.windows.get_mut(&parent_hwnd)) {
							p.children.insert(idx, hwnd);
						} else if let Some(p) = self.windows.get_mut(&parent_hwnd) {
							p.children.push(hwnd);
						}
					}
				}
			}
		}

		// Notify owning thread of position / size change and invalidate if not dom_backed.
		if owner_tid != 0 {
			let _ = self.enqueue_thread_msg(
				owner_tid,
				Msg {
					hwnd,
					message: WM_WINDOWPOSCHANGED,
					wparam: flags as usize,
					lparam: 0,
					time_ms: 0,
					pt: Point::new(new_x, new_y),
				},
			);
			if (flags & SWP_NOMOVE) == 0 && (new_x != old_rect.left || new_y != old_rect.top) {
				let lparam = ((new_y as u16 as usize) << 16 | (new_x as u16 as usize)) as isize;
				let _ = self.enqueue_thread_msg(
					owner_tid,
					Msg {
						hwnd,
						message: WM_MOVE,
						wparam: 0,
						lparam,
						time_ms: 0,
						pt: Point::new(new_x, new_y),
					},
				);
			}
			if (flags & SWP_NOSIZE) == 0
				&& (new_w != old_rect.width() || new_h != old_rect.height())
			{
				let lparam = ((new_h as u16 as usize) << 16 | (new_w as u16 as usize)) as isize;
				let _ = self.enqueue_thread_msg(
					owner_tid,
					Msg {
						hwnd,
						message: WM_SIZE,
						wparam: 0,
						lparam,
						time_ms: 0,
						pt: Point::new(new_x, new_y),
					},
				);
			}
		}

		let is_visible = self.windows[&hwnd].is_visible();
		if is_visible && !dom_backed && !new_rect.is_empty() {
			let _ = self.invalidate_window(hwnd, None);
		}
		Ok(())
	}

	/// `NtUserShowWindow`: changes visibility/minimized/maximized state and
	/// returns the previous visibility flag.
	pub fn nt_user_show_window(
		&mut self,
		hwnd: Hwnd,
		cmd: ShowWindowCmd,
	) -> Result<bool, Win32kError> {
		let (was_visible, desktop_id, owner_tid, dom_backed) = {
			let w = self.windows.get(&hwnd).ok_or(Win32kError::InvalidHandle)?;
			(w.is_visible(), w.desktop_id, w.owner_tid, w.dom_backed)
		};
		let desktop_bounds = self.desktops[&desktop_id].bounds;

		if let Some(w) = self.windows.get_mut(&hwnd) {
			w.show_cmd = cmd;
			match cmd {
				ShowWindowCmd::Hide => {
					w.style &= !WS_VISIBLE;
				}
				ShowWindowCmd::ShowNormal | ShowWindowCmd::Show | ShowWindowCmd::ShowNoActivate => {
					w.style |= WS_VISIBLE;
					w.style &= !(WS_MINIMIZE | WS_MAXIMIZE);
				}
				ShowWindowCmd::ShowMinimized => {
					w.style |= WS_VISIBLE | WS_MINIMIZE;
					w.style &= !WS_MAXIMIZE;
				}
				ShowWindowCmd::ShowMaximized => {
					if (w.style & (WS_MINIMIZE | WS_MAXIMIZE)) == 0 {
						w.restore_rect = w.window_rect;
					}
					w.style |= WS_VISIBLE | WS_MAXIMIZE;
					w.style &= !WS_MINIMIZE;
					w.window_rect = desktop_bounds;
					w.client_rect = desktop_bounds;
				}
				ShowWindowCmd::Restore => {
					w.style |= WS_VISIBLE;
					w.style &= !(WS_MINIMIZE | WS_MAXIMIZE);
					w.window_rect = w.restore_rect;
					w.client_rect = w.restore_rect;
				}
			}
		}

		let now_visible = self.windows[&hwnd].is_visible();
		if now_visible && cmd != ShowWindowCmd::ShowNoActivate && cmd != ShowWindowCmd::ShowMinimized
		{
			if let Some(d) = self.desktops.get_mut(&desktop_id) {
				d.foreground_hwnd = Some(hwnd);
			}
		}

		if owner_tid != 0 && was_visible != now_visible {
			let _ = self.enqueue_thread_msg(
				owner_tid,
				Msg {
					hwnd,
					message: WM_SHOWWINDOW,
					wparam: usize::from(now_visible),
					lparam: 0,
					time_ms: 0,
					pt: Point::default(),
				},
			);
		}
		if now_visible && !dom_backed {
			let _ = self.invalidate_window(hwnd, None);
		} else if !now_visible && owner_tid != 0 {
			if let Some(w) = self.windows.get_mut(&hwnd) {
				w.dirty_region = None;
			}
			self.refresh_paint_bit(owner_tid);
		}
		Ok(was_visible)
	}

	/// Toggles the `dom_backed` paint-suppression flag on an HWND.
	///
	/// Enabling `dom_backed` immediately clears any pending dirty region on the
	/// window and clears `QS_PAINT` on the owning thread if no other non-DOM
	/// windows owned by that thread remain dirty.
	pub fn set_dom_backed(&mut self, hwnd: Hwnd, dom_backed: bool) -> Result<(), Win32kError> {
		let owner_tid = {
			let w = self.windows.get_mut(&hwnd).ok_or(Win32kError::InvalidHandle)?;
			w.dom_backed = dom_backed;
			if dom_backed {
				w.dirty_region = None;
			}
			w.owner_tid
		};
		if owner_tid != 0 {
			self.refresh_paint_bit(owner_tid);
		}
		Ok(())
	}

	/// Marks `hwnd` dirty for `WM_PAINT` synthesis.
	///
	/// Returns `Ok(false)` when paint is suppressed (`dom_backed == true` or
	/// window is hidden/minimized), and `Ok(true)` when a dirty region was
	/// recorded and `QS_PAINT` signaled.
	pub fn invalidate_window(
		&mut self,
		hwnd: Hwnd,
		rect: Option<Rect>,
	) -> Result<bool, Win32kError> {
		let (owner_tid, marked) = {
			let w = self.windows.get_mut(&hwnd).ok_or(Win32kError::InvalidHandle)?;
			if w.dom_backed || !w.is_visible() || w.is_minimized() {
				return Ok(false);
			}
			let target = rect.unwrap_or(w.client_rect);
			let Some(clipped) = target.intersect(w.client_rect) else {
				return Ok(false);
			};
			w.dirty_region = Some(match w.dirty_region {
				Some(existing) => existing.union(clipped),
				None => clipped,
			});
			(w.owner_tid, true)
		};
		if marked && owner_tid != 0 {
			self.ensure_queue(owner_tid).signal_bits(QS_PAINT);
		}
		Ok(marked)
	}

	/// Front-to-back Z-order hit-testing (`WindowFromPoint`).
	///
	/// Skips hidden, minimized, and `WS_EX_TRANSPARENT` windows, recursing into
	/// visible child windows front-to-back to return the deepest hit HWND.
	pub fn window_from_point(&self, desktop_id: DesktopId, pt: Point) -> Option<Hwnd> {
		let desktop = self.desktops.get(&desktop_id)?;
		self.hit_test_recursive(desktop.desktop_hwnd, pt)
	}

	fn hit_test_recursive(&self, hwnd: Hwnd, pt: Point) -> Option<Hwnd> {
		let w = self.windows.get(&hwnd)?;
		if !w.is_visible() || w.is_minimized() || !w.window_rect.contains_point(pt) {
			return None;
		}
		// Check children front-to-back (index 0 is visually on top).
		for &child in &w.children {
			if let Some(child_w) = self.windows.get(&child) {
				if child_w.is_transparent_hit() {
					continue;
				}
			}
			if let Some(hit) = self.hit_test_recursive(child, pt) {
				return Some(hit);
			}
		}
		Some(hwnd)
	}

	// -----------------------------------------------------------------------
	// Message queue syscalls: PostMessage, PeekMessage, GetMessage, Timers
	// -----------------------------------------------------------------------

	/// `NtUserPostMessage`: posts a message to the owning thread of `hwnd`.
	pub fn nt_user_post_message(
		&mut self,
		hwnd: Hwnd,
		message: u32,
		wparam: usize,
		lparam: isize,
		time_ms: u64,
		pt: Point,
	) -> Result<(), Win32kError> {
		let tid = self
			.windows
			.get(&hwnd)
			.ok_or(Win32kError::InvalidHandle)?
			.owner_tid;
		if tid == 0 {
			return Err(Win32kError::InvalidParameter);
		}
		self.enqueue_thread_msg(
			tid,
			Msg {
				hwnd,
				message,
				wparam,
				lparam,
				time_ms,
				pt,
			},
		)
	}

	/// Posts a message directly to a thread (`PostThreadMessage` / `WM_QUIT`).
	pub fn nt_user_post_thread_message(
		&mut self,
		tid: u32,
		message: u32,
		wparam: usize,
		lparam: isize,
		time_ms: u64,
		pt: Point,
	) -> Result<(), Win32kError> {
		if tid == 0 {
			return Err(Win32kError::InvalidParameter);
		}
		self.enqueue_thread_msg(
			tid,
			Msg {
				hwnd: Hwnd::NULL,
				message,
				wparam,
				lparam,
				time_ms,
				pt,
			},
		)
	}

	/// Registers or replaces a periodic kernel timer on `hwnd`'s owning thread.
	pub fn set_timer(
		&mut self,
		hwnd: Hwnd,
		timer_id: usize,
		interval_ms: u64,
		now_ms: u64,
	) -> Result<(), Win32kError> {
		let tid = self
			.windows
			.get(&hwnd)
			.ok_or(Win32kError::InvalidHandle)?
			.owner_tid;
		if tid == 0 || interval_ms == 0 {
			return Err(Win32kError::InvalidParameter);
		}
		let q = self.ensure_queue(tid);
		if let Some(existing) = q
			.timers
			.iter_mut()
			.find(|t| t.hwnd == hwnd && t.timer_id == timer_id)
		{
			existing.interval_ms = interval_ms;
			existing.next_fire_ms = now_ms.saturating_add(interval_ms);
			existing.ready = false;
		} else {
			q.timers.push(KernelTimer {
				timer_id,
				hwnd,
				interval_ms,
				next_fire_ms: now_ms.saturating_add(interval_ms),
				ready: false,
			});
		}
		Ok(())
	}

	pub fn kill_timer(&mut self, hwnd: Hwnd, timer_id: usize) -> Result<(), Win32kError> {
		let tid = self
			.windows
			.get(&hwnd)
			.ok_or(Win32kError::InvalidHandle)?
			.owner_tid;
		if let Some(q) = self.thread_queues.get_mut(&tid) {
			let before = q.timers.len();
			q.timers
				.retain(|t| !(t.hwnd == hwnd && t.timer_id == timer_id));
			if q.timers.len() == before {
				return Err(Win32kError::NotFound);
			}
		}
		self.refresh_all_queue_bits(tid);
		Ok(())
	}

	/// Advances kernel timer deadlines across all threads and signals `QS_TIMER`.
	pub fn tick_timers(&mut self, now_ms: u64) -> usize {
		let mut fired = 0usize;
		for q in self.thread_queues.values_mut() {
			let mut thread_fired = false;
			for t in &mut q.timers {
				if now_ms >= t.next_fire_ms {
					t.ready = true;
					t.next_fire_ms = now_ms.saturating_add(t.interval_ms);
					thread_fired = true;
					fired += 1;
				}
			}
			if thread_fired {
				q.signal_bits(QS_TIMER);
			}
		}
		fired
	}

	/// `NtUserPeekMessage`: inspects (and optionally removes) the next message
	/// for `tid` in canonical Win32 priority order:
	/// 1. Posted messages
	/// 2. Hardware input (keyboard, mouse)
	/// 3. `WM_QUIT`
	/// 4. Synthesized `WM_PAINT` (only for non-`dom_backed`, dirty, visible windows)
	/// 5. Ready `WM_TIMER` messages
	pub fn nt_user_peek_message(
		&mut self,
		tid: u32,
		filter_hwnd: Option<Hwnd>,
		msg_min: u32,
		msg_max: u32,
		remove: bool,
	) -> Option<Msg> {
		let matches = |m: &Msg| -> bool {
			if let Some(fh) = filter_hwnd {
				if !fh.is_null() && m.hwnd != fh {
					return false;
				}
			}
			if msg_min != 0 || msg_max != 0 {
				m.message >= msg_min && m.message <= msg_max
			} else {
				true
			}
		};

		// 1. Posted messages
		if let Some(msg) = Self::take_matching_from_queue(
			self.thread_queues.get_mut(&tid).map(|q| &mut q.posted),
			&matches,
			remove,
		) {
			if remove {
				self.refresh_all_queue_bits(tid);
			}
			return Some(msg);
		}

		// 2. Keyboard and mouse input messages
		if let Some(msg) = Self::take_matching_from_queue(
			self.thread_queues.get_mut(&tid).map(|q| &mut q.input_key),
			&matches,
			remove,
		) {
			if remove {
				self.refresh_all_queue_bits(tid);
			}
			return Some(msg);
		}
		if let Some(msg) = Self::take_matching_from_queue(
			self.thread_queues.get_mut(&tid).map(|q| &mut q.input_mouse),
			&matches,
			remove,
		) {
			if remove {
				self.refresh_all_queue_bits(tid);
			}
			return Some(msg);
		}

		// 3. Pending WM_QUIT
		let quit_msg = self
			.thread_queues
			.get(&tid)
			.and_then(|q| q.quit_pending)
			.map(|(code, time_ms, pt)| Msg {
				hwnd: Hwnd::NULL,
				message: WM_QUIT,
				wparam: code as usize,
				lparam: 0,
				time_ms,
				pt,
			});
		if let Some(qm) = quit_msg {
			if matches(&qm) {
				if remove {
					if let Some(q) = self.thread_queues.get_mut(&tid) {
						q.quit_pending = None;
					}
					self.refresh_all_queue_bits(tid);
				}
				return Some(qm);
			}
		}

		// 4. Synthesized WM_PAINT for dirty, visible, non-dom_backed windows
		let paint_hwnd = self
			.windows
			.values()
			.find(|w| {
				w.owner_tid == tid
					&& w.is_visible()
					&& !w.is_minimized()
					&& !w.dom_backed
					&& w.dirty_region.is_some()
					&& filter_hwnd.is_none_or(|fh| fh.is_null() || fh == w.hwnd)
			})
			.map(|w| w.hwnd);
		if let Some(hwnd) = paint_hwnd {
			let pm = Msg {
				hwnd,
				message: WM_PAINT,
				wparam: 0,
				lparam: 0,
				time_ms: 0,
				pt: Point::default(),
			};
			if matches(&pm) {
				if remove {
					if let Some(w) = self.windows.get_mut(&hwnd) {
						w.dirty_region = None;
					}
					self.refresh_all_queue_bits(tid);
				}
				return Some(pm);
			}
		}

		// 5. Ready WM_TIMER
		let timer_hit = self.thread_queues.get_mut(&tid).and_then(|q| {
			for t in &mut q.timers {
				if !t.ready {
					continue;
				}
				let tm = Msg {
					hwnd: t.hwnd,
					message: WM_TIMER,
					wparam: t.timer_id,
					lparam: 0,
					time_ms: t.next_fire_ms,
					pt: Point::default(),
				};
				if matches(&tm) {
					if remove {
						t.ready = false;
					}
					return Some(tm);
				}
			}
			None
		});
		if let Some(tm) = timer_hit {
			if remove {
				self.refresh_all_queue_bits(tid);
			}
			return Some(tm);
		}

		None
	}

	/// `NtUserGetMessage`: removes and returns the next message for `tid`,
	/// distinguishing `WM_QUIT` from normal messages and `WouldBlock`.
	pub fn nt_user_get_message(
		&mut self,
		tid: u32,
		filter_hwnd: Option<Hwnd>,
		msg_min: u32,
		msg_max: u32,
	) -> GetMessageResult {
		match self.nt_user_peek_message(tid, filter_hwnd, msg_min, msg_max, true) {
			Some(msg) if msg.message == WM_QUIT => GetMessageResult::Quit(msg),
			Some(msg) => GetMessageResult::Message(msg),
			None => GetMessageResult::WouldBlock,
		}
	}

	/// Returns `(changed_bits, current_wake_mask)` masked by `flags` and clears
	/// the returned `changed_bits` (matching `GetQueueStatus`).
	pub fn get_queue_status(&mut self, tid: u32, flags: u32) -> (u32, u32) {
		let Some(q) = self.thread_queues.get_mut(&tid) else {
			return (0, 0);
		};
		let changed = q.changed_mask & flags;
		let wake = q.wake_mask & flags;
		q.changed_mask &= !flags;
		(changed, wake)
	}

	/// Returns the current `QS_*` wake mask for `tid` without mutating state.
	pub fn thread_wake_mask(&self, tid: u32) -> u32 {
		self.thread_queues
			.get(&tid)
			.map_or(0, |q| q.wake_mask())
	}

	// -----------------------------------------------------------------------
	// Internal helpers
	// -----------------------------------------------------------------------

	fn alloc_hwnd(&mut self) -> Hwnd {
		let id = self.next_hwnd;
		self.next_hwnd = self.next_hwnd.wrapping_add(0x10);
		if self.next_hwnd == 0 {
			self.next_hwnd = 0x0001_0000;
		}
		Hwnd(id)
	}

	fn ensure_queue(&mut self, tid: u32) -> &mut ThreadMessageQueue {
		self.thread_queues
			.entry(tid)
			.or_insert_with(|| ThreadMessageQueue::new(tid))
	}

	fn enqueue_thread_msg(&mut self, tid: u32, msg: Msg) -> Result<(), Win32kError> {
		let q = self.ensure_queue(tid);
		match msg.message {
			WM_QUIT => {
				q.quit_pending = Some((msg.wparam as isize, msg.time_ms, msg.pt));
				q.signal_bits(QS_POSTMESSAGE);
			}
			WM_KEYFIRST..=WM_KEYLAST => {
				q.input_key.push_back(msg);
				q.signal_bits(QS_KEY);
			}
			WM_MOUSEFIRST..=WM_MOUSELAST => {
				let bit = if msg.message == WM_MOUSEMOVE {
					QS_MOUSEMOVE
				} else {
					QS_MOUSEBUTTON
				};
				q.input_mouse.push_back(msg);
				q.signal_bits(bit);
			}
			_ => {
				q.posted.push_back(msg);
				q.signal_bits(QS_POSTMESSAGE);
			}
		}
		Ok(())
	}

	fn take_matching_from_queue(
		queue: Option<&mut VecDeque<Msg>>,
		pred: &impl Fn(&Msg) -> bool,
		remove: bool,
	) -> Option<Msg> {
		let q = queue?;
		let idx = q.iter().position(pred)?;
		if remove {
			q.remove(idx)
		} else {
			q.get(idx).copied()
		}
	}

	fn has_dirty_paint_window(&self, tid: u32) -> bool {
		self.windows.values().any(|w| {
			w.owner_tid == tid
				&& w.is_visible()
				&& !w.is_minimized()
				&& !w.dom_backed
				&& w.dirty_region.is_some()
		})
	}

	fn refresh_paint_bit(&mut self, tid: u32) {
		let has_paint = self.has_dirty_paint_window(tid);
		if let Some(q) = self.thread_queues.get_mut(&tid) {
			if has_paint {
				q.signal_bits(QS_PAINT);
			} else {
				q.clear_wake_bits(QS_PAINT);
			}
		}
	}

	fn refresh_all_queue_bits(&mut self, tid: u32) {
		let has_paint = self.has_dirty_paint_window(tid);
		if let Some(q) = self.thread_queues.get_mut(&tid) {
			q.recompute_queue_bits(has_paint);
		}
	}

	fn remove_from_parent(&mut self, parent_hwnd: Hwnd, hwnd: Hwnd) {
		if let Some(p) = self.windows.get_mut(&parent_hwnd) {
			p.children.retain(|&c| c != hwnd);
		}
	}

	fn reposition_in_parent(&mut self, parent_hwnd: Hwnd, hwnd: Hwnd, idx: usize) {
		self.remove_from_parent(parent_hwnd, hwnd);
		if let Some(p) = self.windows.get_mut(&parent_hwnd) {
			let clamped = idx.min(p.children.len());
			p.children.insert(clamped, hwnd);
		}
	}

	/// Index at the front of the topmost band (0) or immediately after the last
	/// topmost sibling for normal windows.
	fn top_index_for_band(&self, parent_hwnd: Hwnd, is_topmost: bool) -> usize {
		if is_topmost {
			return 0;
		}
		let Some(parent) = self.windows.get(&parent_hwnd) else {
			return 0;
		};
		parent
			.children
			.iter()
			.take_while(|&&c| self.windows.get(&c).is_some_and(HwndKernel::is_topmost))
			.count()
	}

	/// Index at the end of the topmost band or at the very end for normal windows.
	fn bottom_index_for_band(&self, parent_hwnd: Hwnd, is_topmost: bool) -> usize {
		let Some(parent) = self.windows.get(&parent_hwnd) else {
			return 0;
		};
		if is_topmost {
			parent
				.children
				.iter()
				.take_while(|&&c| self.windows.get(&c).is_some_and(HwndKernel::is_topmost))
				.count()
		} else {
			parent.children.len()
		}
	}
}
