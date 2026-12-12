//! NT Kernel Win32k and DirectX Graphics Bridge (`#![no_std]` + `alloc`):
//! - `win32kbase`: `win32kbase.sys` GDI handle table (`[unique:8 | type:5 | index:16]`),
//!   `PdevDisplay` mode/monitor/DPI/dirty-region state, and `GlobalInputState`
//!   (`gpsi`, `gptCursorAsync`, `grcCursorClip`, raw keyboard/mouse input).
//! - `win32kfull`: `win32kfull.sys` `WinStaKernel` -> `DesktopKernel` -> `HwndKernel`
//!   tree, Z-order hit-testing, per-thread message queues (`QS_*` wake masks), and
//!   the `dom_backed` paint-suppression flag.
//! - `dxgmms2`: `dxgmms2.sys` `VidMmManager` (VRAM/aperture segments, LRU residency
//!   and eviction, 4 KiB / 64 KiB GPU VA page table) and `VidSchScheduler`
//!   (priority bands, monotonic hardware fences, preemption, and TDR watchdog).

extern crate alloc;

pub mod dxgmms2;
pub mod win32kbase;
pub mod win32kfull;

use core::fmt;

pub use dxgmms2::{
	CommandPacket, DEFAULT_TDR_DELAY_MS, GPU_ENGINE_3D, GPU_ENGINE_COPY, GPU_ENGINE_VIDEO,
	GPU_PAGE_SIZE_4K, GPU_PAGE_SIZE_64K, GPU_PTE_LARGE_64K, GPU_PTE_SYSTEM_APERTURE,
	GPU_PTE_VALID, GPU_PTE_WRITE, GpuPageSize, GpuPriorityBand, GpuPte, GpuStepReport,
	GpuVaPageTable, MemorySegment, MonotonicFence, ResidencyState, SegmentKind, TdrEvent,
	VidMmAllocation, VidMmManager, VidSchContext, VidSchScheduler,
};
pub use win32kbase::{
	DEFAULT_GDI_PROCESS_QUOTA, DirtyRegion, DisplayMode, GDI_INDEX_MASK, GDI_STOCK_BIT,
	GDI_TYPE_MASK, GDI_TYPE_SHIFT, GDI_UNIQUE_MASK, GDI_UNIQUE_SHIFT, GdiEntry, GdiHandle,
	GdiHandleTable, GdiObjType, GdiObjectPayload, GlobalInputState, GpsiMetrics, KEY_STATE_DOWN,
	KEY_STATE_PRESSED_SINCE_QUERY, MAX_DIRTY_RECTS, MAX_GDI_TABLE_ENTRIES, MAX_RAW_INPUT_QUEUE,
	MOUSE_BTN_LEFT, MOUSE_BTN_MIDDLE, MOUSE_BTN_RIGHT, MOUSE_BTN_X1, MOUSE_BTN_X2, MonitorInfo,
	PdevDisplay, Point, RawInputEvent, Rect, Size,
};
pub use win32kfull::{
	CreateWindowParams, DesktopId, DesktopKernel, GetMessageResult, Hwnd, HwndKernel, KernelTimer,
	Msg, QS_ALLEVENTS, QS_ALLINPUT, QS_HOTKEY, QS_INPUT, QS_KEY, QS_MOUSE, QS_MOUSEBUTTON,
	QS_MOUSEMOVE, QS_PAINT, QS_POSTMESSAGE, QS_SENDMESSAGE, QS_TIMER, SWP_FRAMECHANGED,
	SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
	ShowWindowCmd, ThreadMessageQueue, WM_CHAR, WM_CLOSE, WM_CREATE, WM_DESTROY, WM_KEYDOWN,
	WM_KEYFIRST, WM_KEYLAST, WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEFIRST, WM_MOUSELAST,
	WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_MOVE, WM_NCDESTROY, WM_NULL, WM_PAINT, WM_QUIT,
	WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SHOWWINDOW, WM_SIZE, WM_TIMER, WM_USER, WM_WINDOWPOSCHANGED,
	WS_CAPTION, WS_CHILD, WS_DISABLED, WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
	WS_EX_TRANSPARENT, WS_MAXIMIZE, WS_MINIMIZE, WS_OVERLAPPED, WS_OVERLAPPEDWINDOW, WS_POPUP,
	WS_SYSMENU, WS_THICKFRAME, WS_VISIBLE, Win32kFull, WinStaId, WinStaKernel, ZOrderInsert,
};

/// Common error type shared across `win32kbase`, `win32kfull`, and `dxgmms2`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win32kError {
	InvalidHandle,
	InvalidParameter,
	AccessDenied,
	QuotaExceeded,
	TableFull,
	NotFound,
	AlreadyExists,
	InvalidState,
	OutOfVideoMemory,
}

impl Win32kError {
	/// Maps this Win32k/DxgMm error to its canonical NTSTATUS code.
	pub const fn to_ntstatus(self) -> u32 {
		match self {
			Self::InvalidHandle => 0xC000_0008,    // STATUS_INVALID_HANDLE
			Self::InvalidParameter => 0xC000_000D, // STATUS_INVALID_PARAMETER
			Self::AccessDenied => 0xC000_0022,     // STATUS_ACCESS_DENIED
			Self::QuotaExceeded => 0xC000_0044,    // STATUS_QUOTA_EXCEEDED
			Self::TableFull => 0xC000_009A,        // STATUS_INSUFFICIENT_RESOURCES
			Self::NotFound => 0xC000_0034,         // STATUS_OBJECT_NAME_NOT_FOUND
			Self::AlreadyExists => 0xC000_0035,    // STATUS_OBJECT_NAME_COLLISION
			Self::InvalidState => 0xC000_0184,     // STATUS_INVALID_DEVICE_STATE
			Self::OutOfVideoMemory => 0xC01E_0100, // STATUS_GRAPHICS_NO_VIDEO_MEMORY
		}
	}
}

impl fmt::Display for Win32kError {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		write!(f, "{:?} (NTSTATUS 0x{:08X})", self, self.to_ntstatus())
	}
}

#[cfg(test)]
mod tests {
	use alloc::string::String;
	use alloc::vec;

	use super::*;

	#[test]
	fn gdi_handle_encoding_freelist_quota_and_ownership() {
		let mut table = GdiHandleTable::with_limits(16, 2);

		let h1 = table
			.alloc_handle(
				100,
				GdiObjType::Bitmap,
				GdiObjectPayload::Bitmap {
					width: 640,
					height: 480,
					bpp: 32,
					pitch: 2560,
				},
			)
			.unwrap();
		assert_eq!(h1.index(), 0);
		assert_eq!(h1.obj_type(), Some(GdiObjType::Bitmap));
		assert_eq!(h1.unique(), 1);
		assert!(!h1.is_stock());

		let h2 = table
			.alloc_handle(100, GdiObjType::Brush, GdiObjectPayload::Brush { color_rgb: 0x00FF00 })
			.unwrap();
		assert_eq!(h2.index(), 1);
		assert_eq!(table.process_handle_count(100), 2);

		// Per-process quota of 2 rejects a third handle for PID 100.
		assert_eq!(
			table.alloc_handle(100, GdiObjType::Pen, GdiObjectPayload::Generic(1)),
			Err(Win32kError::QuotaExceeded)
		);

		// Cross-process access is denied for user PID 200, allowed for owner 100 and kernel 0.
		assert_eq!(table.get(h1, 200), Err(Win32kError::AccessDenied));
		assert_eq!(table.free_handle(h1, 200), Err(Win32kError::AccessDenied));
		assert!(table.get(h1, 100).is_ok());
		assert!(table.get(h1, 0).is_ok());

		// Free h1 -> slot 0 goes to O(1) free-list and bumps unique from 1 to 2.
		table.free_handle(h1, 100).unwrap();
		assert_eq!(table.get(h1, 100), Err(Win32kError::InvalidHandle));
		assert_eq!(table.process_handle_count(100), 1);

		// Re-allocating pops slot 0 in O(1) with unique == 2; stale h1 stays invalid.
		let h1_reused = table
			.alloc_handle(200, GdiObjType::Font, GdiObjectPayload::Font { height: 14, weight: 400 })
			.unwrap();
		assert_eq!(h1_reused.index(), 0);
		assert_eq!(h1_reused.unique(), 2);
		assert_eq!(h1_reused.obj_type(), Some(GdiObjType::Font));
		assert_eq!(table.get(h1, 0), Err(Win32kError::InvalidHandle));

		// Stock object is readable by any process and cannot be freed by user PIDs.
		let stock = table
			.alloc_stock_handle(
				GdiObjType::Brush,
				GdiObjectPayload::Brush { color_rgb: 0xFFFFFF },
			)
			.unwrap();
		assert!(stock.is_stock());
		assert!(table.get(stock, 100).is_ok());
		assert!(table.get(stock, 200).is_ok());
		assert_eq!(table.free_handle(stock, 100), Err(Win32kError::AccessDenied));

		// Process cleanup reclaims PID 100 handles without touching stock or PID 200.
		assert_eq!(table.cleanup_process(100), 1);
		assert_eq!(table.process_handle_count(100), 0);
		assert!(table.get(h1_reused, 200).is_ok());
		assert!(table.get(stock, 200).is_ok());
	}

	#[test]
	fn pdev_display_monitors_dpi_and_dirty_coalescing() {
		let mut pdev = PdevDisplay::new(DisplayMode::new(1280, 720, 32, 60)).unwrap();
		assert_eq!(pdev.scale_percent(), 100);
		pdev.set_dpi(144, 144).unwrap();
		assert_eq!(pdev.scale_percent(), 150);
		let _ = pdev.take_dirty_rects();

		// Add a secondary monitor to the right.
		pdev.add_monitor(MonitorInfo {
			id: 2,
			rect: Rect::from_xywh(1280, 0, 1920, 1080),
			work_area: Rect::from_xywh(1280, 0, 1920, 1040),
			dpi_x: 96,
			dpi_y: 96,
			is_primary: false,
		})
		.unwrap();
		assert_eq!(pdev.virtual_rect(), Rect::new(0, 0, 3200, 1080));
		assert_eq!(pdev.monitor_from_point(Point::new(1500, 200)).unwrap().id, 2);
		let _ = pdev.take_dirty_rects();

		// Overlapping dirty rects coalesce into their union; disjoint ones stay separate.
		pdev.invalidate_rect(Rect::from_xywh(10, 10, 50, 50));
		pdev.invalidate_rect(Rect::from_xywh(40, 20, 60, 40));
		pdev.invalidate_rect(Rect::from_xywh(500, 500, 20, 20));
		assert_eq!(pdev.dirty_region().rects().len(), 2);
		assert_eq!(
			pdev.dirty_region().bounding_rect(),
			Some(Rect::new(10, 10, 520, 520))
		);

		// Adding more than MAX_DIRTY_RECTS disjoint regions collapses into a single bounding rect.
		let _ = pdev.take_dirty_rects();
		for i in 0..=(MAX_DIRTY_RECTS as i32) {
			pdev.invalidate_rect(Rect::from_xywh(i * 40, 0, 10, 10));
		}
		let dirty = pdev.take_dirty_rects();
		assert_eq!(dirty.len(), 1);
		assert!(!pdev.dirty_region().is_dirty());
	}

	#[test]
	fn global_input_state_cursor_clip_and_raw_hid() {
		let mut input = GlobalInputState::new(Rect::from_xywh(0, 0, 1024, 768));

		// Zero-latency absolute cursor update.
		let p = input.set_cursor_pos_absolute(300, 400, 10);
		assert_eq!(p, Point::new(300, 400));
		assert_eq!(input.gpt_cursor_async, Point::new(300, 400));

		// ClipCursor confines both immediate position and subsequent moves.
		input
			.set_cursor_clip(Some(Rect::from_xywh(100, 100, 100, 100)))
			.unwrap();
		assert_eq!(input.gpt_cursor_async, Point::new(199, 199));
		let clamped = input.set_cursor_pos_absolute(50, 50, 20);
		assert_eq!(clamped, Point::new(100, 100));
		let rel = input.move_cursor_relative(500, -50, 30);
		assert_eq!(rel, Point::new(199, 100));

		// Async key state down + pressed-since-query bit clearing + toggle.
		input.inject_key_event(0x41, 0x1E, true, 40);
		assert!(input.is_key_down(0x41));
		assert!(input.is_key_toggled(0x41));
		assert_eq!(input.get_async_key_state(0x41), 0x8001);
		assert_eq!(input.get_async_key_state(0x41), 0x8000);
		input.inject_key_event(0x41, 0x1E, false, 50);
		assert_eq!(input.get_async_key_state(0x41), 0x0000);

		input.inject_mouse_button(MOUSE_BTN_LEFT, true, 60);
		input.inject_mouse_wheel(120, false, 70);
		assert_eq!(input.mouse_buttons(), MOUSE_BTN_LEFT);
		let events = input.drain_raw_input();
		assert_eq!(events.len(), 7);
		assert_eq!(input.pending_raw_input_count(), 0);
	}

	#[test]
	fn win32kfull_window_tree_zorder_hittest_and_messages() {
		let mut wm = Win32kFull::new();
		let winsta = wm.create_winsta("WinSta0", 1, true);
		let desktop = wm
			.create_desktop(winsta, "Default", Rect::from_xywh(0, 0, 1024, 768))
			.unwrap();
		let root = wm.desktop(desktop).unwrap().desktop_hwnd;

		let back = wm
			.nt_user_create_window_ex(CreateWindowParams {
				desktop_id: desktop,
				parent: None,
				class_name: String::from("AppClass"),
				title: String::from("Back"),
				owner_pid: 10,
				owner_tid: 101,
				style: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
				ex_style: 0,
				rect: Rect::from_xywh(50, 50, 300, 300),
				dom_backed: false,
			})
			.unwrap();

		let front = wm
			.nt_user_create_window_ex(CreateWindowParams {
				desktop_id: desktop,
				parent: None,
				class_name: String::from("AppClass"),
				title: String::from("Front"),
				owner_pid: 10,
				owner_tid: 101,
				style: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
				ex_style: 0,
				rect: Rect::from_xywh(100, 100, 300, 300),
				dom_backed: false,
			})
			.unwrap();

		let child = wm
			.nt_user_create_window_ex(CreateWindowParams {
				desktop_id: desktop,
				parent: Some(front),
				class_name: String::from("Button"),
				title: String::from("OK"),
				owner_pid: 10,
				owner_tid: 101,
				style: WS_CHILD | WS_VISIBLE,
				ex_style: 0,
				rect: Rect::from_xywh(120, 120, 80, 30),
				dom_backed: false,
			})
			.unwrap();

		// Front is above back; child is hit inside front.
		assert_eq!(wm.z_order_children(root), Some(&[front, back][..]));
		assert_eq!(wm.window_from_point(desktop, Point::new(140, 130)), Some(child));
		assert_eq!(wm.window_from_point(desktop, Point::new(250, 250)), Some(front));
		assert_eq!(wm.window_from_point(desktop, Point::new(60, 60)), Some(back));

		// Promote back to TopMost -> now back sits above front in hit-testing.
		wm.nt_user_set_window_pos(
			back,
			ZOrderInsert::TopMost,
			0,
			0,
			0,
			0,
			SWP_NOMOVE | SWP_NOSIZE,
		)
		.unwrap();
		assert_eq!(wm.z_order_children(root), Some(&[back, front][..]));
		assert_eq!(wm.window_from_point(desktop, Point::new(140, 130)), Some(back));

		// Hiding back reveals child of front again.
		assert!(wm.nt_user_show_window(back, ShowWindowCmd::Hide).unwrap());
		assert_eq!(wm.window_from_point(desktop, Point::new(140, 130)), Some(child));

		// Drain creation messages, then test key, mouse, timer, and WM_QUIT wake masks.
		while matches!(
			wm.nt_user_get_message(101, None, 0, 0),
			GetMessageResult::Message(_)
		) {}
		assert_eq!(wm.thread_wake_mask(101), 0);

		wm.nt_user_post_message(front, WM_KEYDOWN, 0x41, 0, 100, Point::new(150, 150))
			.unwrap();
		wm.nt_user_post_message(front, WM_LBUTTONDOWN, 1, 0, 105, Point::new(150, 150))
			.unwrap();
		wm.set_timer(front, 7, 50, 100).unwrap();
		assert_eq!(wm.tick_timers(160), 1);

		let (changed, wake) = wm.get_queue_status(101, QS_ALLINPUT);
		assert_ne!(changed & QS_KEY, 0);
		assert_ne!(changed & QS_MOUSE, 0);
		assert_ne!(changed & QS_TIMER, 0);
		assert_eq!(wake & (QS_KEY | QS_MOUSEBUTTON | QS_TIMER), QS_KEY | QS_MOUSEBUTTON | QS_TIMER);

		// Peek without removal leaves queue intact.
		let peeked = wm.nt_user_peek_message(101, None, 0, 0, false).unwrap();
		assert_eq!(peeked.message, WM_KEYDOWN);
		assert_eq!(
			wm.nt_user_get_message(101, None, 0, 0),
			GetMessageResult::Message(peeked)
		);
		assert!(matches!(
			wm.nt_user_get_message(101, None, 0, 0),
			GetMessageResult::Message(m) if m.message == WM_LBUTTONDOWN
		));
		assert!(matches!(
			wm.nt_user_get_message(101, None, 0, 0),
			GetMessageResult::Message(m) if m.message == WM_TIMER && m.wparam == 7
		));
		assert_eq!(wm.nt_user_get_message(101, None, 0, 0), GetMessageResult::WouldBlock);

		wm.nt_user_post_thread_message(101, WM_QUIT, 42, 0, 200, Point::default())
			.unwrap();
		assert!(matches!(
			wm.nt_user_get_message(101, None, 0, 0),
			GetMessageResult::Quit(m) if m.wparam == 42
		));

		// Recursive destroy removes front and its child.
		wm.nt_user_destroy_window(front, 10).unwrap();
		assert!(wm.window(front).is_none());
		assert!(wm.window(child).is_none());
	}

	#[test]
	fn dom_backed_flag_suppresses_wm_paint_and_qs_paint() {
		let mut wm = Win32kFull::new();
		let winsta = wm.create_winsta("WinSta0", 1, true);
		let desktop = wm
			.create_desktop(winsta, "Default", Rect::from_xywh(0, 0, 1024, 768))
			.unwrap();

		// Create a DOM-backed visible window on TID 202.
		let dom_hwnd = wm
			.nt_user_create_window_ex(CreateWindowParams {
				desktop_id: desktop,
				parent: None,
				class_name: String::from("VibeDomWindow"),
				title: String::from("Native DOM App"),
				owner_pid: 20,
				owner_tid: 202,
				style: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
				ex_style: 0,
				rect: Rect::from_xywh(20, 20, 400, 300),
				dom_backed: true,
			})
			.unwrap();

		// Creation does not raise QS_PAINT for dom_backed windows.
		assert_eq!(wm.thread_wake_mask(202) & QS_PAINT, 0);
		// Drain WM_CREATE.
		assert!(matches!(
			wm.nt_user_get_message(202, None, 0, 0),
			GetMessageResult::Message(m) if m.message == WM_CREATE
		));

		// Explicit invalidation and move/resize suppress WM_PAINT and QS_PAINT.
		assert!(!wm.invalidate_window(dom_hwnd, None).unwrap());
		wm.nt_user_set_window_pos(dom_hwnd, ZOrderInsert::Top, 40, 40, 500, 350, 0)
			.unwrap();
		assert_eq!(wm.thread_wake_mask(202) & QS_PAINT, 0);

		// Drain WM_WINDOWPOSCHANGED / WM_MOVE / WM_SIZE; verify no WM_PAINT is synthesized.
		let mut saw_paint = false;
		while let GetMessageResult::Message(m) = wm.nt_user_get_message(202, None, 0, 0) {
			if m.message == WM_PAINT {
				saw_paint = true;
			}
		}
		assert!(!saw_paint);

		// Hit-testing still works for DOM-backed windows.
		assert_eq!(
			wm.window_from_point(desktop, Point::new(100, 100)),
			Some(dom_hwnd)
		);

		// Disabling dom_backed re-enables WM_PAINT; re-enabling clears pending QS_PAINT.
		wm.set_dom_backed(dom_hwnd, false).unwrap();
		assert!(wm.invalidate_window(dom_hwnd, None).unwrap());
		assert_ne!(wm.thread_wake_mask(202) & QS_PAINT, 0);
		wm.set_dom_backed(dom_hwnd, true).unwrap();
		assert_eq!(wm.thread_wake_mask(202) & QS_PAINT, 0);
		assert_eq!(wm.nt_user_get_message(202, None, 0, 0), GetMessageResult::WouldBlock);
	}

	#[test]
	fn vidmm_segments_lru_eviction_and_4k_64k_gpu_page_tables() {
		// 128 KiB VRAM, 256 KiB system aperture.
		let mut mm = VidMmManager::new(128 * 1024, 256 * 1024);

		// Pinned 64 KiB primary surface + non-pinned 64 KiB texture fill VRAM.
		let pinned = mm
			.create_allocation(1, 64 * 1024, SegmentKind::LocalVram, GpuPageSize::Page64KiB, true)
			.unwrap();
		let tex_a = mm
			.create_allocation(1, 64 * 1024, SegmentKind::LocalVram, GpuPageSize::Page64KiB, false)
			.unwrap();
		let tex_b = mm
			.create_allocation(1, 8 * 1024, SegmentKind::LocalVram, GpuPageSize::Page4KiB, false)
			.unwrap();

		let pinned_phys = mm.make_resident(pinned, 1).unwrap();
		let tex_a_phys = mm.make_resident(tex_a, 2).unwrap();
		assert_eq!(mm.vram.free_bytes(), 0);

		let pinned_va = mm.allocate_and_map_gpu_va(pinned, true).unwrap();
		let tex_a_va = mm.allocate_and_map_gpu_va(tex_a, true).unwrap();

		// Translate inside 64 KiB page.
		let (tr_phys, tr_ps, tr_flags) = mm.page_table.translate(pinned_va + 0x1234).unwrap();
		assert_eq!(tr_phys, pinned_phys + 0x1234);
		assert_eq!(tr_ps, GpuPageSize::Page64KiB);
		assert_ne!(tr_flags & GPU_PTE_LARGE_64K, 0);
		assert_eq!(
			mm.page_table.translate(tex_a_va + 4096).unwrap().0,
			tex_a_phys + 4096
		);

		// Making tex_b resident in full VRAM must evict non-pinned LRU victim tex_a
		// (demoted into SystemAperture) without touching pinned primary.
		let tex_b_phys = mm.make_resident(tex_b, 10).unwrap();
		assert_eq!(mm.total_evictions(), 1);
		assert!(matches!(
			mm.allocation(pinned).unwrap().residency,
			ResidencyState::Resident { segment_kind: SegmentKind::LocalVram, .. }
		));
		assert!(matches!(
			mm.allocation(tex_a).unwrap().residency,
			ResidencyState::Resident { segment_kind: SegmentKind::SystemAperture, .. }
		));

		// tex_a's GPU VA PTE was automatically updated to SystemAperture.
		let (_, _, a_flags) = mm.page_table.translate(tex_a_va).unwrap();
		assert_ne!(a_flags & GPU_PTE_SYSTEM_APERTURE, 0);

		// Map tex_b using 4 KiB pages and verify translation.
		let tex_b_va = mm.allocate_and_map_gpu_va(tex_b, true).unwrap();
		let (b_phys, b_ps, b_flags) = mm.page_table.translate(tex_b_va + 5000).unwrap();
		assert_eq!(b_phys, tex_b_phys + 5000);
		assert_eq!(b_ps, GpuPageSize::Page4KiB);
		assert_eq!(b_flags & GPU_PTE_LARGE_64K, 0);

		// Pinned allocation cannot be explicitly evicted.
		assert_eq!(mm.evict_allocation(pinned), Err(Win32kError::AccessDenied));
	}

	#[test]
	fn vidsch_priority_preemption_monotonic_fences_and_tdr() {
		let mut sched = VidSchScheduler::with_tdr_timeout(100);
		let ctx_low = sched.create_context(10, GPU_ENGINE_3D, GpuPriorityBand::Normal);
		let ctx_hi = sched.create_context(20, GPU_ENGINE_3D, GpuPriorityBand::Realtime);

		// Submit a preemptable normal-priority packet (10 work units).
		let f_low = sched
			.submit_packet(ctx_low, 10, vec![1], true, "game_draw", 0)
			.unwrap();
		assert_eq!(f_low, 1);
		assert_eq!(sched.running_packet(GPU_ENGINE_3D).unwrap().fence_value, f_low);

		// Partial progress (4 units), then a Realtime packet preempts it!
		let _ = sched.step_gpu(10, 4);
		let f_hi = sched
			.submit_packet(ctx_hi, 3, vec![2], false, "dwm_present", 15)
			.unwrap();
		assert_eq!(f_hi, 2);
		assert_eq!(sched.preemption_events(), 1);
		assert_eq!(sched.context(ctx_low).unwrap().preempted_count, 1);
		assert_eq!(sched.running_packet(GPU_ENGINE_3D).unwrap().fence_value, f_hi);

		// Waiter on f_hi wakes when Realtime packet finishes.
		assert!(!sched.fence.wait_for(f_hi, 777));
		let rep = sched.step_gpu(20, 3);
		assert_eq!(rep.completed_fences, vec![f_hi]);
		assert_eq!(rep.woken_tids, vec![777]);
		assert_eq!(sched.fence.signaled_value(), f_hi);

		// Preempted normal packet resumes automatically with 6 remaining work units.
		let resumed = sched.running_packet(GPU_ENGINE_3D).unwrap();
		assert_eq!(resumed.fence_value, f_low);
		assert_eq!(resumed.remaining_work_units, 6);

		// Simulate a GPU hang (delta_work == 0 past tdr_timeout_ticks = 100).
		let tdr_rep = sched.step_gpu(150, 0);
		assert_eq!(tdr_rep.tdr_events.len(), 1);
		assert_eq!(tdr_rep.tdr_events[0].guilty_context_id, ctx_low);
		assert_eq!(tdr_rep.tdr_events[0].guilty_pid, 10);
		assert_eq!(sched.context(ctx_low).unwrap().tdr_blame_count, 1);
		assert!(sched.running_packet(GPU_ENGINE_3D).is_none());
	}

	#[test]
	fn end_to_end_win32k_and_dxgmms2_present_pipeline() {
		let mut gdi = GdiHandleTable::new();
		let mut pdev = PdevDisplay::new(DisplayMode::new(1920, 1080, 32, 60)).unwrap();
		let mut input = GlobalInputState::new(pdev.virtual_rect());
		let mut wm = Win32kFull::new();
		let mut vidmm = VidMmManager::new(16 * 1024 * 1024, 32 * 1024 * 1024);
		let mut vidsch = VidSchScheduler::new();

		let winsta = wm.create_winsta("WinSta0", 1, true);
		let desktop = wm.create_desktop(winsta, "Default", pdev.virtual_rect()).unwrap();
		let hwnd = wm
			.nt_user_create_window_ex(CreateWindowParams {
				desktop_id: desktop,
				parent: None,
				class_name: String::from("DxApp"),
				title: String::from("3D Viewport"),
				owner_pid: 42,
				owner_tid: 420,
				style: WS_OVERLAPPEDWINDOW | WS_VISIBLE,
				ex_style: 0,
				rect: Rect::from_xywh(100, 100, 800, 600),
				dom_backed: false,
			})
			.unwrap();

		// Allocate GPU backbuffer in VRAM, map to 64 KiB GPU VA, wrap in GDI Surface handle.
		let alloc_id = vidmm
			.create_allocation(42, 800 * 600 * 4, SegmentKind::LocalVram, GpuPageSize::Page64KiB, true)
			.unwrap();
		let _ = vidmm.make_resident(alloc_id, 1).unwrap();
		let gpu_va = vidmm.allocate_and_map_gpu_va(alloc_id, true).unwrap();
		let hsurf = gdi
			.alloc_handle(
				42,
				GdiObjType::Surface,
				GdiObjectPayload::Surface {
					width: 800,
					height: 600,
					gpu_va,
				},
			)
			.unwrap();
		assert!(gdi.get(hsurf, 42).is_ok());

		// Cursor moves into viewport -> hit-test resolves HWND -> click routed.
		let pt = input.set_cursor_pos_absolute(250, 250, 10);
		assert_eq!(wm.window_from_point(desktop, pt), Some(hwnd));
		wm.nt_user_post_message(hwnd, WM_LBUTTONDOWN, 1, 0, 10, pt)
			.unwrap();

		// Submit GPU present packet and accumulate display dirty region.
		let ctx = vidsch.create_context(42, GPU_ENGINE_3D, GpuPriorityBand::High);
		let fence = vidsch
			.submit_packet(ctx, 2, vec![alloc_id], false, "present_frame", 10)
			.unwrap();
		let _ = vidsch.fence.wait_for(fence, 420);
		let rep = vidsch.step_gpu(12, 2);
		assert_eq!(rep.completed_fences, vec![fence]);
		assert_eq!(rep.woken_tids, vec![420]);

		pdev.invalidate_rect(wm.window(hwnd).unwrap().window_rect);
		assert_eq!(pdev.take_dirty_rects(), vec![Rect::from_xywh(100, 100, 800, 600)]);
	}
}
