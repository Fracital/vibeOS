//! Live guest display resize across Windows editions (95/98/Me, NT 4.0, 2000, XP, 7, 8.1, 10, 11).
//!
//! When the host calls `Machine::request_display_resize(w, h)`:
//! 1. SVGA updates its preferred display size, synthetic EDID, and C000:0200 dynamic VBE modes
//!    (0x0160 / 0x0161).
//! 2. VBoxVmmDev raises `EVENT_DISPLAY_CHANGE_REQUEST | EVENT_DISPLAY_CHANGE_REQUEST2` and its
//!    PCI IRQ if Guest Additions are listening.
//! 3. If Guest Additions are not active, `DisplayResizer` locates `USER32.dll` in the running
//!    Windows guest (via TEB->PEB->Ldr on NT x86/x64, or the shared 0xBF000000 arena on Win9x),
//!    temporarily traps a Ring 3 message-pump entry point (`PeekMessageW`/`GetMessageW`/etc.)
//!    with `FE 38 C1`, invokes `USER32!ChangeDisplaySettingsW` (or `ChangeDisplaySettingsA` on
//!    Win9x) on the thread's own user stack with a return trampoline `FE 38 C2` in `.text` slack,
//!    and restores all registers and patched bytes when the call returns.

use vibe_cpu::{Bus, Cpu, Mode, CS, DS, ES, SS};

const RAX: usize = 0;
const RCX: usize = 1;
const RDX: usize = 2;
const RSP: usize = 4;
const R8: usize = 8;
const R9: usize = 9;

use crate::guest_windows::{self, Paging};
use crate::machine::Hw;
use crate::ram::Ram;
use crate::svga::{VBE_DYNAMIC_MODE_16BPP, VBE_DYNAMIC_MODE_32BPP, VBE_DYNAMIC_MODE_32BPP_ALT};

/// Callback IDs for `FE 38 id` traps owned by `DisplayResizer`.
pub const CB_DISPLAY_RESIZE: u8 = 0xC1;
pub const CB_DISPLAY_RESIZE_RET: u8 = 0xC2;

const TRAP_ENTRY: [u8; 3] = [0xFE, 0x38, CB_DISPLAY_RESIZE];
const TRAP_RET: [u8; 3] = [0xFE, 0x38, CB_DISPLAY_RESIZE_RET];

const DM_BITSPERPEL: u32 = 0x0004_0000;
const DM_PELSWIDTH: u32 = 0x0008_0000;
const DM_PELSHEIGHT: u32 = 0x0010_0000;

const DISP_CHANGE_SUCCESSFUL: i32 = 0;
const DISP_CHANGE_FAILED: i32 = -1;
const DISP_CHANGE_BADMODE: i32 = -2;
const DISP_CHANGE_BADPARAM: i32 = -5;

const WM_DISPLAYCHANGE: u64 = 0x007E;
const LVM_ARRANGE: u64 = 0x1016;
const SPI_SETWORKAREA: u64 = 0x002F;

const GW_CHILD: u64 = 5;
const HWND_TOPMOST: u64 = u64::MAX;

const SMTO_ABORTIFHUNG: u64 = 0x0002;
const SMTO_TIMEOUT_MS: u64 = 25;

const SWP_NOZORDER: u64 = 0x0004;
const SWP_NOREDRAW: u64 = 0x0008;
const SWP_NOACTIVATE: u64 = 0x0010;
const SWP_FRAMECHANGED: u64 = 0x0020;
const SWP_SHOWWINDOW: u64 = 0x0040;
const SWP_NOCOPYBITS: u64 = 0x0100;
const SWP_NOSENDCHANGING: u64 = 0x0400;
const SWP_ASYNCWINDOWPOS: u64 = 0x4000;

const RDW_INVALIDATE: u64 = 0x0001;
const RDW_ERASE: u64 = 0x0004;
const RDW_ALLCHILDREN: u64 = 0x0080;
const RDW_UPDATENOW: u64 = 0x0100;
const RDW_ERASENOW: u64 = 0x0200;
const RDW_FRAME: u64 = 0x0400;

/// Identifies Windows CE guests (CE 2.11 through Compact 2013) by their unique PIC vector bases
/// (`0x40`/`0x48`), verified across all 7 CE snapshots with zero overlap with DOS/Win16/9x/NT.
#[inline]
pub fn is_wince_guest(hw: &Hw) -> bool {
	hw.chip.pic[0].vector_base == 0x40 && hw.chip.pic[1].vector_base == 0x48
}

/// Returns true for fixed-resolution Windows editions whose `USER32.dll` lives at a unique,
/// non-ASLR image base and whose `ChangeDisplaySettings` path cannot switch modes cleanly:
/// - `0xBFF6_0000`: Windows 95 (fixed resolution; avoids 1.2M+ insn wasted resize polls/calls)
/// - `0x77EA_0000`, `0x77E6_0000`: Windows NT 3.51 (fixed resolution; avoids 1B+ insn kernel spin)
#[inline]
fn is_fixed_resolution_user32_base(base_va: u64) -> bool {
	matches!(base_va, 0xBFF6_0000 | 0x77EA_0000 | 0x77E6_0000)
}

/// Returns true on ReactOS (`0x77A2_0000`) and Vista+ (x64 or ASLR USER32 bases outside
/// the fixed NT 4.0/2000/XP/2003 range), where XP-era `ClearWallpaper`/`RestoreWallpaper`
/// disk reloads are unnecessary or stall for seconds.
#[inline]
fn is_reactos_or_vista_plus(base_va: u64, is_64bit: bool) -> bool {
	is_64bit
		|| base_va == 0x77A2_0000
		|| !matches!(
			base_va,
			0x7E41_0000
				| 0x77D4_0000
				| 0x77E7_0000
				| 0x77E1_0000
				| 0x77D1_0000
		)
}

#[cfg(not(target_arch = "wasm32"))]
type WallClock = std::time::Instant;
#[cfg(target_arch = "wasm32")]
type WallClock = crate::clock::Instant;

#[inline]
fn wall_clock_now() -> Option<WallClock> {
	Some(WallClock::now())
}

#[inline]
fn wall_clock_elapsed_ms(start: Option<WallClock>) -> u64 {
	start.map_or(0, |t| t.elapsed().as_millis().min(u64::MAX as u128) as u64)
}

/// Maximum guest RAM size for the physical USER32.dll fallback scan (4 GiB on 64-bit hosts,
/// covering 2 GiB modern Windows presets with zero-page skipping).
const MAX_PHYS_SCAN_RAM: usize = if cfg!(target_pointer_width = "64") {
	(4u64 * 1024 * 1024 * 1024) as usize
} else {
	usize::MAX
};

/// Cached `VIBEBOX_RESIZE_LOG` flag so hot poll paths avoid repeated `getenv` calls.
#[inline]
fn resize_log_enabled() -> bool {
	static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
	*ENABLED.get_or_init(|| std::env::var_os("VIBEBOX_RESIZE_LOG").is_some())
}

/// Safety timeout for an in-flight ChangeDisplaySettings call so a crashed/exited thread
/// cannot permanently wedge future resize requests.
const IN_FLIGHT_TIMEOUT_INSTRS: u64 = 4_000_000_000;
/// Tight per-step instruction budget during post-resize shell realignment and redraw.
const SHELL_STEP_TIMEOUT_INSTRS: u64 = 25_000_000;
/// Wall-clock safety timeouts for KVM DR0 execution where `in_flight_instrs` is not incremented.
/// Browser WASM runs significantly slower in software (~6 to 15 MIPS), so give wasm32 generous
/// wall-clock headroom to avoid aborting ChangeDisplaySettingsW or ShellRealign mid-flight.
#[cfg(not(target_arch = "wasm32"))]
const IN_FLIGHT_TIMEOUT_MS: u64 = 2_000;
#[cfg(target_arch = "wasm32")]
const IN_FLIGHT_TIMEOUT_MS: u64 = 15_000;
#[cfg(not(target_arch = "wasm32"))]
const SHELL_STEP_TIMEOUT_MS: u64 = 250;
#[cfg(target_arch = "wasm32")]
const SHELL_STEP_TIMEOUT_MS: u64 = 3_000;

/// Standard VBE and common maximized-desktop modes supported by Windows display drivers
/// (fallback order when an exact arbitrary window size is rejected with DISP_CHANGE_BADMODE).
const FALLBACK_MODES: &[(u32, u32)] = &[
	(2560, 1440),
	(1920, 1080),
	(1856, 960),
	(1840, 968),
	(1760, 990),
	(1680, 1050),
	(1600, 900),
	(1536, 864),
	(1440, 900),
	(1366, 768),
	(1360, 768),
	(1280, 1024),
	(1280, 960),
	(1280, 800),
	(1280, 720),
	(1280, 680),
	(1152, 864),
	(1152, 720),
	(1024, 768),
	(1024, 640),
	(960, 600),
	(800, 600),
	(640, 480),
];

/// Poll interval while a resize request is waiting for a Ring 3 GUI thread.
const POLL_INTERVAL_DISCOVER: u64 = 1_000;
const POLL_INTERVAL_ARMED: u64 = 2_000;
/// Minimum instructions between gentle wake nudges when CPU is halted.
const WAKE_NUDGE_INTERVAL: u64 = 12_000;
/// Maximum number of ChangeDisplaySettings attempts before giving up on one request.
const MAX_ATTEMPTS: u32 = 8;
/// Maximum polls to defer a known non-shell NT process in favor of Explorer/Progman.
const SHELL_PRIORITY_POLLS: u32 = 1;

const HOOK_NAMES_NT: &[&str] = &[
	"PeekMessageW",
	"GetMessageW",
	"PeekMessageA",
	"GetMessageA",
	"WaitMessage",
	"MsgWaitForMultipleObjectsEx",
	"MsgWaitForMultipleObjects",
	"DispatchMessageW",
	"TranslateMessage",
	"DispatchMessageA",
];

const HOOK_NAMES_9X: &[&str] = &[
	"PeekMessageA",
	"GetMessageA",
	"WaitMessage",
	"MsgWaitForMultipleObjects",
	"DispatchMessageA",
];

#[derive(Clone, Debug)]
struct ResizeRequest {
	requested_width: u32,
	requested_height: u32,
	width: u32,
	height: u32,
	bpp: u32,
	include_bpp: bool,
	attempts: u32,
	polls: u32,
	is_fallback: bool,
	needs_mode_patch: bool,
	fallbacks: Vec<(u32, u32)>,
}

#[derive(Clone, Debug)]
struct EntryHook {
	va: u64,
	phys: [u64; 3],
	orig: [u8; 3],
	armed: bool,
	name: &'static str,
	priority: u8,
}

#[derive(Clone, Debug, Default)]
struct User32ShellApi {
	find_window_va: u64,
	find_window_ex_va: u64,
	get_window_va: u64,
	get_window_rect_va: u64,
	set_window_pos_va: u64,
	send_msg_timeout_va: u64,
	send_notify_msg_va: u64,
	post_msg_va: u64,
	redraw_window_va: u64,
	get_foreground_va: u64,
	is_zoomed_va: u64,
	is_window_visible_va: u64,
	system_params_info_va: u64,
}

impl User32ShellApi {
	fn has_any(&self) -> bool {
		self.find_window_va != 0 || self.redraw_window_va != 0 || self.get_foreground_va != 0
	}

	fn has_all(&self) -> bool {
		self.find_window_va != 0
			&& self.get_window_va != 0
			&& self.get_window_rect_va != 0
			&& self.set_window_pos_va != 0
			&& self.send_msg_timeout_va != 0
			&& self.send_notify_msg_va != 0
			&& self.post_msg_va != 0
			&& self.redraw_window_va != 0
			&& self.get_foreground_va != 0
			&& self.is_zoomed_va != 0
			&& self.is_window_visible_va != 0
			&& self.system_params_info_va != 0
	}

	fn notify_va(&self) -> u64 {
		// Prefer PostMessageW/A: SendNotifyMessageW runs synchronously when called on
		// the target window owning thread (Explorer.EXE), stalling NotifyTray for ~1.4M insns.
		// All callers (WM_DISPLAYCHANGE, LVM_ARRANGE) pass integer wParam/lParam only.
		if self.post_msg_va != 0 {
			self.post_msg_va
		} else {
			self.send_notify_msg_va
		}
	}
}

#[derive(Clone, Debug)]
struct User32Target {
	base_va: u64,
	is_64bit: bool,
	is_win9x: bool,
	change_display_va: u64,
	ret_va: u64,
	ret_phys: [u64; 3],
	ret_orig: [u8; 3],
	ret_armed: bool,
	hooks: Vec<EntryHook>,
	unmapped_hooks: Vec<(u64, &'static str, u8)>,
	shell: User32ShellApi,
	get_proc_addr_va: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ShellStep {
	ResolveSetWindowPos,
	ResolveRedrawWindow,
	ResolveSendMsgTimeout,
	ResolveSendNotifyMsg,
	ResolveSystemParamsInfo,
	FindTray,
	RectTray,
	SetWorkArea,
	NotifyTray,
	PosTray,
	FindProgman,
	PosProgman,
	NotifyProgman,
	GetDefView,
	PosDefView,
	GetListView,
	PosListView,
	ArrangeListView,
	FindWorkerW,
	CheckWorkerVisible,
	PosWorkerW,
	GetForeground,
	CheckFgZoomed,
	PosFg,
	QueryWallpaper,
	ClearWallpaper,
	RestoreWallpaper,
	RedrawAfterWallpaper,
	FindTrayNotify,
	RedrawTrayNotify,
	FindTrayClock,
	RedrawTrayClock,
	FindReBar,
	RedrawReBar,
	RedrawTray,
	Done,
}

#[derive(Clone, Debug)]
struct ShellRealignState {
	actual_w: u32,
	actual_h: u32,
	actual_bpp: u32,
	hwnd_progman: u64,
	hwnd_defview: u64,
	hwnd_listview: u64,
	hwnd_tray: u64,
	hwnd_tray_notify: u64,
	hwnd_tray_clock: u64,
	hwnd_rebar: u64,
	hwnd_worker: u64,
	hwnd_fg: u64,
	tb_h: u32,
	tb_left: i32,
	tb_top: i32,
	tb_right: i32,
	tb_bottom: i32,
	tb_vis_h: u32,
	step: ShellStep,
}

#[derive(Clone, Debug)]
enum CallPhase {
	ChangeDisplay,
	ShellRealign(ShellRealignState),
}

#[derive(Clone, Debug)]
struct SavedCall {
	gpr: [u64; 16],
	rip: u64,
	rflags: u64,
	width: u32,
	height: u32,
	bpp: u32,
	include_bpp: bool,
	is_64bit: bool,
	is_win9x: bool,
	#[allow(dead_code)]
	is_shell: bool,
	use_stack_trampoline: bool,
	call_rsp: u64,
	ret_va: u64,
	frame_size: usize,
	prev_xres: u32,
	prev_yres: u32,
	aborted: bool,
	phase: CallPhase,
}

impl SavedCall {
	fn rect_va(&self) -> u64 {
		if self.is_64bit { self.call_rsp + 0x48 } else { self.call_rsp + 0x20 }
	}

	fn str_va(&self) -> u64 {
		if self.is_64bit { self.call_rsp + 0x60 } else { self.call_rsp + 0x30 }
	}
}

/// Cached physical locations of kernel-RAM display mode tables for the dynamic VBE modes
/// (`0x0160` 16bpp / `0x0161` 32bpp) so repeated resizes patch in O(1) without rescanning RAM.
#[derive(Clone, Debug, Default)]
struct DynamicModeCache {
	/// `vgapnp.sys` / `vga.sys` 60-byte `VIDEOMODE` entries: `(phys_base, vbe_lfb_mode)`.
	vgapnp_modes: Vec<(u64, u16)>,
	/// `win32k.sys` cached `DEVMODEW` entries (220 bytes, `"framebuf"`): `(phys_base, bpp)`.
	win32k_devmodes: Vec<(u64, u32)>,
	/// `VIDEO_MODE_INFORMATION` entries (`Length` = `0x74` or `0x50`): `(phys_base, len, bpp)`.
	vmi_entries: Vec<(u64, u32, u32)>,
	/// BearWindows `vbemp.sys` (NT 4.0) alternating pair of 255-byte packed `VBE_MODEINFO`
	/// dynamic 32bpp slots `[slot9, slot10]` as `(mi_pa, mn_pa)`. Alternating between two slots
	/// guarantees consecutive arbitrary resizes never short-circuit `CurrentMode == RequestedMode`.
	vbemp_nt4_pair: Option<[(u64, u64); 2]>,
	/// Original mode numbers for the NT 4.0 alternating slot pair (e.g. `[0x4140, 0x4141]`)
	/// so activating one slot restores the inactive slot instead of leaving two `0x4161` entries.
	nt4_orig_mn: [u16; 2],
	nt4_slot_parity: usize,
	nt4_dm_slot: [Option<u64>; 2],
	/// Additional `"framebuf"` `DEVMODEW` copies matching each NT 4.0 slot beyond the first
	/// (NT 4.0 keeps up to 4 duplicate copies across pool allocations).
	nt4_dm_extra: [Vec<u64>; 2],
	/// Last `(width, height)` written into `vbemp_nt4_pair`, used to locate `win32k.sys`'s
	/// cached `"framebuf"` `DEVMODEW` entries created on the first NT 4.0 mode switch.
	last_nt4_dim: Option<(u32, u32)>,
	/// Initial snapshot `(width, height)` recorded before the first NT 4.0 dynamic mode patch,
	/// used to locate the pre-existing `win32k.sys` `"framebuf"` `DEVMODEW` for `nt4_dm_slot[1]`.
	initial_nt4_dim: Option<(u32, u32)>,
	/// Set after the first full RAM scan so guests without dynamic VBE modes do not rescan on
	/// every subsequent resize request.
	scanned_once: bool,
}

impl DynamicModeCache {
	fn is_empty(&self) -> bool {
		self.vgapnp_modes.is_empty()
			&& self.win32k_devmodes.is_empty()
			&& self.vmi_entries.is_empty()
			&& self.vbemp_nt4_pair.is_none()
	}

	fn clear(&mut self) {
		self.vgapnp_modes.clear();
		self.win32k_devmodes.clear();
		self.vmi_entries.clear();
		self.vbemp_nt4_pair = None;
		self.nt4_orig_mn = [0, 0];
		self.nt4_slot_parity = 0;
		self.nt4_dm_slot = [None, None];
		self.nt4_dm_extra = [Vec::new(), Vec::new()];
		self.last_nt4_dim = None;
		self.initial_nt4_dim = None;
		self.scanned_once = false;
	}
}

#[derive(Clone, Debug)]
struct Win16CallSpec {
	sel: u16,
	off: u16,
	args: Vec<u16>,
}

#[derive(Clone, Debug)]
struct Win16SavedState {
	gpr: [u64; 16],
	rip: u64,
	rflags: u64,
	cs: u16,
	ds: u16,
	es: u16,
	ss: u16,
	expected_ret_sp: u16,
}

#[derive(Clone, Debug)]
struct Win16ResizeBatch {
	hooks: Vec<EntryHook>,
	ret_sel: u16,
	ret_off: u16,
	ret_phys: [u64; 3],
	ret_orig: [u8; 3],
	ret_armed: bool,
	calls: Vec<Win16CallSpec>,
	saved: Option<Win16SavedState>,
	in_flight_instrs: u64,
	polls: u32,
	aborted: bool,
}

#[derive(Default)]
pub struct DisplayResizer {
	pending: Option<ResizeRequest>,
	target: Option<User32Target>,
	mode_cache: DynamicModeCache,
	in_flight: Option<SavedCall>,
	in_flight_instrs: u64,
	in_flight_started: Option<WallClock>,
	/// Expected `(cr3, teb_base, ret_va)` captured at `on_entry_trap` to validate `TRAP_RET` / DR0 hits.
	in_flight_ctx: Option<(u64, u64, u64)>,
	since_poll: u64,
	since_wake: u64,
	phys_scan_attempted: bool,
	fixed_resolution: bool,
	win16_promoted_pitch: bool,
	win16_ldtr: Option<(u64, u32)>,
	win16_batch: Option<Win16ResizeBatch>,
	win16_started: Option<WallClock>,
	win16_pending_resize: Option<(u32, u32)>,
	saved_wallpaper: Option<String>,
	pub last_result: Option<i32>,
	pub log: Vec<String>,
}

impl DisplayResizer {
	pub fn is_active(&self) -> bool {
		self.pending.is_some()
			|| self.in_flight.as_ref().is_some_and(|s| !s.aborted)
			|| self.win16_batch.as_ref().is_some_and(|b| !b.aborted)
	}

	fn in_flight_wall_timeout_ms(saved: &SavedCall) -> u64 {
		match saved.phase {
			CallPhase::ChangeDisplay => IN_FLIGHT_TIMEOUT_MS,
			CallPhase::ShellRealign(_) => SHELL_STEP_TIMEOUT_MS,
		}
	}

	/// Marks the active in-flight call (NT/Win9x or Win16) as timed out/aborted so KVM DR0
	/// execution never wedges permanently when a guest thread stalls without bumping
	/// `in_flight_instrs`. Returns `true` if a live call was marked aborted.
	pub fn mark_in_flight_timeout(&mut self) -> bool {
		if let Some(saved) = self.in_flight.as_mut() {
			if !saved.aborted {
				saved.aborted = true;
				let phase_dbg = format!("{:?}", saved.phase);
				let elapsed_ms = wall_clock_elapsed_ms(self.in_flight_started);
				self.in_flight_instrs = 0;
				self.in_flight_started = None;
				self.pending = None;
				self.note(format!(
					"in-flight {phase_dbg} marked timed out after {elapsed_ms} ms (keeping TRAP_RET armed)"
				));
				return true;
			}
		}
		if let Some(batch) = self.win16_batch.as_mut() {
			if batch.saved.is_some() && !batch.aborted {
				batch.aborted = true;
				batch.calls.clear();
				let elapsed_ms = wall_clock_elapsed_ms(self.win16_started);
				self.win16_started = None;
				self.win16_pending_resize = None;
				self.note(format!(
					"Win16 resize batch marked timed out after {elapsed_ms} ms (keeping TRAP_RET armed)"
				));
				return true;
			}
		}
		false
	}

	/// Queues a guest display resize to `width` x `height` at `bpp`.
	pub fn request(&mut self, hw: &mut Hw, width: u32, height: u32, bpp: u32) {
		if is_wince_guest(hw) || self.fixed_resolution || (!hw.svga.is_enabled() && !hw.svga.is_resize_hold_active()) {
			self.disarm_all_hooks(hw);
			if self.in_flight.is_none() {
				hw.svga.set_resize_hold(false);
			}
			self.pending = None;
			return;
		}
		// If a previous request timed out (aborted or exceeded its wall-clock deadline), clear it
		// before coalescing so new or duplicate resizes are never permanently wedged.
		let in_flight_expired = self.in_flight.as_ref().is_some_and(|s| {
			s.aborted || wall_clock_elapsed_ms(self.in_flight_started) >= Self::in_flight_wall_timeout_ms(s)
		});
		if in_flight_expired {
			self.disarm_ret(hw);
			hw.svga.set_resize_hold(false);
			self.in_flight = None;
			self.in_flight_instrs = 0;
			self.in_flight_started = None;
			self.in_flight_ctx = None;
		}
		// Already at target with no in-flight call: cancel any stale pending resize and return.
		if self.in_flight.is_none()
			&& hw.svga.is_enabled()
			&& hw.svga.xres == width
			&& hw.svga.yres == height
		{
			self.disarm_all_hooks(hw);
			hw.svga.set_resize_hold(false);
			self.pending = None;
			return;
		}
		// Coalesce duplicate requests for the same target so rapid ResizeObserver events do not
		// disarm hooks or reset polls/attempts/fallbacks.
		if let Some(cur) = self.pending.as_ref() {
			if cur.requested_width == width && cur.requested_height == height && cur.bpp == bpp {
				return;
			}
		}
		// If a previous request left hooks armed (not in-flight), disarm them cleanly first.
		if self.in_flight.is_none() {
			self.disarm_all_hooks(hw);
		}
		// Update cached in-RAM Windows video miniport / win32k mode tables for the dynamic VBE
		// modes (0x0160 / 0x0161) so ChangeDisplaySettingsW accepts arbitrary viewport sizes.
		// Defer patching while a previous resize or ShellRealign call is still in-flight so NT 4.0
		// never sees mutated mode tables mid-PosTray.
		let needs_mode_patch = if self.in_flight.is_none() {
			let patched = self.patch_guest_dynamic_modes(hw, width, height);
			if patched > 0 {
				self.note(format!("patched {patched} in-RAM dynamic mode entries to {width}x{height}"));
			}
			false
		} else {
			true
		};
		let fallbacks = fallback_modes_for(width, height);
		self.pending = Some(ResizeRequest {
			requested_width: width,
			requested_height: height,
			width,
			height,
			bpp,
			// Omit DM_BITSPERPEL when color depth is unchanged so XP uxtheme does not tear down
			// cached 32bpp Shell_TrayWnd/TrayNotifyWnd surfaces; line 1746 retries toggled on failure.
			include_bpp: bpp >= 16 && !(hw.svga.is_enabled() && hw.svga.bpp == bpp),
			attempts: 0,
			polls: 0,
			is_fallback: false,
			needs_mode_patch,
			fallbacks,
		});
		self.since_poll = POLL_INTERVAL_DISCOVER;
		self.since_wake = WAKE_NUDGE_INTERVAL;
		self.last_result = None;
	}

	/// Scrubs all armed entry hooks, return traps, and Win16 traps before writing a snapshot.
	pub fn disarm_all(&mut self, hw: &mut Hw) {
		self.disarm_all_hooks(hw);
		self.disarm_ret(hw);
		self.disarm_win16(hw);
	}

	/// Returns true when a guest ChangeDisplaySettings / ShellRealign or Win16 resize batch call
	/// is currently in-flight.
	pub fn is_in_flight(&self) -> bool {
		self.in_flight.is_some()
			|| self.win16_batch.as_ref().is_some_and(|b| b.saved.is_some())
	}

	/// Returns the return-trampoline linear VA when a flat NT/Win9x guest call is in-flight so
	/// KVM can trap on it via a DR0 hardware execute breakpoint. Win16 batches mutate `CS`/`DS`/
	/// `ES` across calls and on restore, so they run in the interpreter with `TRAP_RET` armed
	/// (KVM's `sync_regs_to_kvm_only()` does not sync segment registers).
	pub fn in_flight_kvm_ret_va(&self) -> Option<(u64, bool)> {
		if let Some(saved) = self.in_flight.as_ref() {
			if saved.aborted || saved.ret_va == 0 {
				return None;
			}
			return Some((saved.ret_va, saved.is_64bit));
		}
		None
	}

	/// Returns `(expected_cr3, ret_va, is_64bit)` for the active in-flight call so KVM DR0
	/// handlers can verify exact owning process context (`expected_cr3 == 0` when unpaged Win16
	/// or unset).
	pub fn in_flight_kvm_ret_ctx(&self) -> Option<(u64, u64, bool)> {
		let (ret_va, is_64bit) = self.in_flight_kvm_ret_va()?;
		let cr3 = if self.in_flight.is_some() {
			self.in_flight_ctx.map_or(0, |(c, _, _)| c)
		} else {
			0
		};
		Some((cr3, ret_va, is_64bit))
	}

	/// Restores original guest bytes at the armed return trampoline without dropping `in_flight`,
	/// allowing KVM to execute the call natively and trap on `ret_va` via a DR0 breakpoint.
	pub fn unpatch_ret_for_kvm(&mut self, hw: &mut Hw) {
		if self.in_flight.is_some() {
			self.disarm_ret(hw);
		} else if let Some(batch) = self.win16_batch.as_mut() {
			if batch.ret_armed && bytes_are(&hw.ram, &batch.ret_phys, &TRAP_RET) {
				write_phys_3(hw, &batch.ret_phys, &batch.ret_orig);
			}
			batch.ret_armed = false;
		}
	}

	/// Re-installs `TRAP_RET` bytes at `target.ret_phys` (or `win16_batch.ret_phys`) when an
	/// in-flight return trampoline was unpatched for KVM DR0 and execution is falling back to
	/// the interpreter.
	pub fn repatch_ret_after_kvm(&mut self, hw: &mut Hw) {
		if let Some(saved) = self.in_flight.as_ref() {
			if saved.ret_va == 0 {
				return;
			}
			let Some(target) = self.target.as_mut() else {
				return;
			};
			if saved.use_stack_trampoline && target.ret_phys == [0, 0, 0] {
				return;
			}
			if !target.ret_armed && bytes_are(&hw.ram, &target.ret_phys, &target.ret_orig) {
				write_phys_3(hw, &target.ret_phys, &TRAP_RET);
				target.ret_armed = true;
			}
			return;
		}
		if let Some(batch) = self.win16_batch.as_mut() {
			if batch.saved.is_some()
				&& batch.ret_phys[0] != 0
				&& !batch.ret_armed
				&& bytes_are(&hw.ram, &batch.ret_phys, &batch.ret_orig)
			{
				write_phys_3(hw, &batch.ret_phys, &TRAP_RET);
				batch.ret_armed = true;
			}
		}
	}

	/// Returns up to 4 armed NT or Win16 entry-hook linear VAs (highest-frequency message-pump
	/// hooks first) so KVM can wait for entry using hardware execute breakpoints DR0..DR3
	/// instead of the interpreter.
	pub fn armed_entry_kvm_vas(&self) -> Option<(Vec<u64>, bool)> {
		if self.in_flight.is_some() || self.win16_batch.is_some() {
			return None;
		}
		let target = self.target.as_ref()?;
		// Prefer Unicode and wait hooks (PeekMessageW, GetMessageW, WaitMessage,
		// MsgWaitForMultipleObjectsEx) for the 4 hardware DR0..DR3 slots so idle NT/x64
		// Explorer/dialog threads wake KVM immediately. Match by name rather than Vec index
		// so export-table order never skews slot selection.
		const PREFERRED_NAMES: &[&str] = &[
			"PeekMessageW",
			"GetMessageW",
			"WaitMessage",
			"MsgWaitForMultipleObjectsEx",
		];
		let mut vas: Vec<u64> = Vec::with_capacity(4);
		for &pref in PREFERRED_NAMES {
			if let Some(h) = target.hooks.iter().find(|h| h.name == pref && h.armed && h.va != 0) {
				if !vas.contains(&h.va) {
					vas.push(h.va);
					if vas.len() == 4 {
						break;
					}
				}
			}
		}
		if vas.len() < 4 {
			let mut rest: Vec<&EntryHook> = target
				.hooks
				.iter()
				.filter(|h| h.armed && h.va != 0 && !vas.contains(&h.va))
				.collect();
			rest.sort_by_key(|h| h.priority);
			for h in rest {
				vas.push(h.va);
				if vas.len() == 4 {
					break;
				}
			}
		}
		if vas.is_empty() {
			return None;
		}
		Some((vas, target.is_64bit))
	}

	/// Attempts to resolve and arm any previously unmapped USER32 entry hooks under the current
	/// CPU CR3. Zero-cost when all hooks are already mapped.
	pub fn refresh_hooks_if_mapped(&mut self, cpu: &Cpu, hw: &mut Hw) -> usize {
		if self.in_flight.is_some() || self.win16_batch.is_some() {
			return 0;
		}
		if !self.target.as_ref().is_some_and(|t| {
			!t.unmapped_hooks.is_empty() || t.hooks.iter().any(|h| !h.armed)
		}) {
			return 0;
		}
		self.arm_hooks_if_mapped(cpu, hw)
	}

	/// Restores original 3-byte prologues in RAM for armed entry hooks (NT or Win16) before KVM
	/// DR0..DR3 execution without clearing `h.armed`, so `repatch_entries_after_kvm` can re-arm
	/// them cleanly if the KVM slice times out with zero hits.
	pub fn unpatch_entries_for_kvm(&mut self, hw: &mut Hw) {
		if let Some(batch) = self.win16_batch.as_ref() {
			for h in &batch.hooks {
				if h.armed && bytes_are(&hw.ram, &h.phys, &TRAP_ENTRY) {
					write_phys_3(hw, &h.phys, &h.orig);
				}
			}
		}
		let Some(target) = self.target.as_mut() else {
			return;
		};
		for h in &target.hooks {
			if h.armed && bytes_are(&hw.ram, &h.phys, &TRAP_ENTRY) {
				write_phys_3(hw, &h.phys, &h.orig);
			}
		}
	}

	/// Re-installs `TRAP_ENTRY` bytes for every entry hook (NT or Win16) whose `h.armed` flag is
	/// still set.
	pub fn repatch_entries_after_kvm(&mut self, hw: &mut Hw) {
		if let Some(batch) = self.win16_batch.as_ref() {
			for h in &batch.hooks {
				if h.armed && bytes_are(&hw.ram, &h.phys, &h.orig) {
					write_phys_3(hw, &h.phys, &TRAP_ENTRY);
				}
			}
		}
		let Some(target) = self.target.as_mut() else {
			return;
		};
		for h in &target.hooks {
			if h.armed && bytes_are(&hw.ram, &h.phys, &h.orig) {
				write_phys_3(hw, &h.phys, &TRAP_ENTRY);
			}
		}
	}

	/// Returns true when at least one resize entry hook or return trap is armed in guest RAM.
	pub fn has_active_traps(&self) -> bool {
		let nt_armed = self.target.as_ref().is_some_and(|t| t.ret_armed || t.hooks.iter().any(|h| h.armed));
		let w16_armed = self.win16_batch.as_ref().is_some_and(|b| b.ret_armed || b.hooks.iter().any(|h| h.armed));
		nt_armed || w16_armed
	}

	/// Returns true when `pa` matches any byte of an armed resize entry hook or return trap.
	/// Used by `hle_pm_step` to keep unpaged Win16 far transfers chaining inside `Jit::run`
	/// during a resize repaint batch and yield only when control lands on a trap.
	pub fn is_trap_pa(&self, pa: u64) -> bool {
		if let Some(t) = self.target.as_ref() {
			if (t.ret_armed && t.ret_phys.contains(&pa))
				|| t.hooks.iter().any(|h| h.armed && h.phys.contains(&pa))
			{
				return true;
			}
		}
		if let Some(b) = self.win16_batch.as_ref() {
			if (b.ret_armed && b.ret_phys.contains(&pa))
				|| b.hooks.iter().any(|h| h.armed && h.phys.contains(&pa))
			{
				return true;
			}
		}
		false
	}

	/// Restores original bytes for every armed resize hook and return trap inside `mem` without
	/// mutating live state (used when serializing VDS1 snapshots).
	pub fn unpatch_all_into(&self, mem: &mut dyn crate::hle64::GuestPhysMem64) {
		fn restore_if_match(mem: &mut dyn crate::hle64::GuestPhysMem64, phys: &[u64; 3], trap: &[u8; 3], orig: &[u8; 3]) {
			let mut cur = [0u8; 3];
			let ok = (0..3).all(|k| mem.read_phys_bytes(phys[k], &mut cur[k..k + 1]));
			if ok && &cur == trap {
				for k in 0..3 {
					let _ = mem.write_phys_bytes(phys[k], &orig[k..k + 1]);
				}
			}
		}
		if let Some(target) = self.target.as_ref() {
			for h in &target.hooks {
				if h.armed {
					restore_if_match(mem, &h.phys, &TRAP_ENTRY, &h.orig);
				}
			}
			if target.ret_armed {
				restore_if_match(mem, &target.ret_phys, &TRAP_RET, &target.ret_orig);
			}
		}
		if let Some(batch) = self.win16_batch.as_ref() {
			for h in &batch.hooks {
				if h.armed {
					restore_if_match(mem, &h.phys, &TRAP_ENTRY, &h.orig);
				}
			}
			if batch.ret_armed {
				restore_if_match(mem, &batch.ret_phys, &TRAP_RET, &batch.ret_orig);
			}
		}
	}

	/// Clears all pending state and restores any patched bytes (called on reset/restore).
	pub fn reset(&mut self, hw: &mut Hw) {
		self.disarm_all(hw);
		hw.svga.set_resize_hold(false);
		self.pending = None;
		self.target = None;
		self.mode_cache.clear();
		self.in_flight = None;
		self.in_flight_instrs = 0;
		self.in_flight_started = None;
		self.in_flight_ctx = None;
		self.since_poll = 0;
		self.phys_scan_attempted = false;
		self.fixed_resolution = false;
		self.saved_wallpaper = None;
		self.win16_promoted_pitch = false;
		self.win16_ldtr = None;
		self.win16_batch = None;
		self.win16_started = None;
		self.win16_pending_resize = None;
	}

	/// Safely pre-warms `USER32.dll` and `DynamicModeCache` discovery after snapshot restore.
	///
	/// Runs only when the CPU is in protected or 64-bit mode with paging enabled, a non-zero CR3,
	/// and SVGA active. Never arms traps, never writes to guest RAM, and avoids full physical RAM
	/// fallback scans on restore so non-NT/Win9x/WinCE restores stay fast (falling back lazily in
	/// `poll()` only when a resize is actually requested).
	pub fn prewarm_on_restore(&mut self, cpu: &Cpu, hw: &mut Hw) {
		if is_wince_guest(hw)
			|| !cpu.sys.protected()
			|| !cpu.sys.paging()
			|| cpu.sys.cr3 == 0
			|| !hw.svga.is_enabled()
		{
			return;
		}
		if self.target.is_none() {
			let found = if cpu.sys.cpl == 3 {
				discover_user32(cpu, &hw.ram)
			} else {
				None
			}
			.or_else(|| probe_known_user32(cpu, &hw.ram));
			if let Some(t) = found {
				if is_fixed_resolution_user32_base(t.base_va) {
					self.fixed_resolution = true;
					self.note(format!(
						"prewarmed fixed-resolution USER32.dll at {:#x}; dynamic resize disabled",
						t.base_va,
					));
					return;
				}
				self.note(format!(
					"prewarmed USER32.dll ({}, change_display={:#x}, ret={:#x}, {} hooks)",
					if t.is_64bit { "x64" } else if t.is_win9x { "win9x" } else { "x86-nt" },
					t.change_display_va,
					t.ret_va,
					t.hooks.len(),
				));
				self.target = Some(t);
			}
		}
		if self.mode_cache.is_empty()
			&& !self.mode_cache.scanned_once
			&& self.target.as_ref().is_some_and(|t| !t.is_win9x)
			&& hw.ram.len() <= MAX_PHYS_SCAN_RAM
		{
			let skip_nt4 = (cpu.sys.efer & 0x400) != 0
				|| self.target.as_ref().is_some_and(|t| t.is_64bit || t.base_va == 0x77A2_0000)
				|| hw.ram.total_size() > 512 * 1024 * 1024;
			self.mode_cache = scan_guest_dynamic_modes_with_opts(&hw.ram, hw.svga.lfb_base, skip_nt4);
			if self.mode_cache.vbemp_nt4_pair.is_some()
				&& self.mode_cache.initial_nt4_dim.is_none()
				&& hw.svga.xres > 0
				&& hw.svga.yres > 0
			{
				self.mode_cache.initial_nt4_dim = Some((hw.svga.xres, hw.svga.yres));
			}
			if !self.mode_cache.is_empty() {
				self.note(format!(
					"prewarmed dynamic mode cache (vgapnp={}, devmode={}, vmi={}, nt4={})",
					self.mode_cache.vgapnp_modes.len(),
					self.mode_cache.win32k_devmodes.len(),
					self.mode_cache.vmi_entries.len(),
					self.mode_cache.vbemp_nt4_pair.is_some(),
				));
			}
		}
	}

	/// Locates and updates cached kernel-RAM display mode tables for the dynamic VBE modes
	/// (`0x0160` 16bpp and `0x0161` 32bpp):
	/// - `vgapnp.sys` / `vga.sys` 60-byte `VIDEOMODE` entries (`0x4F02`, `0x4160`/`0x4161`)
	/// - `win32k.sys` cached `DEVMODEW` entries (`"framebuf"`, following `2560x1440x32`)
	/// - `vbemp.sys` / miniport `VIDEO_MODE_INFORMATION` entries (`Length = 0x74` or `0x50`)
	///
	/// Returns the number of entries patched.
	fn patch_guest_dynamic_modes(&mut self, hw: &mut Hw, width: u32, height: u32) -> usize {
		if is_wince_guest(hw) || self.target.as_ref().is_some_and(|t| t.is_win9x) {
			return 0;
		}
		let lfb_base = hw.svga.lfb_base;
		let vram_cap = hw.svga.vram_size().min(u32::MAX as u64) as u32;

		// Fast path: revalidate per-entry so one moved/freed copy never discards valid entries.
		if !self.mode_cache.is_empty() {
			self.mode_cache.vgapnp_modes.retain(|&(pa, mode)| {
				is_vgapnp_dynamic_entry(&hw.ram, pa, mode, lfb_base)
			});
			self.mode_cache.win32k_devmodes.retain(|&(pa, bpp)| {
				is_framebuf_devmode(&hw.ram, pa, Some(bpp))
			});
			self.mode_cache.vmi_entries.retain(|&(pa, len, bpp)| {
				is_vmi_entry(&hw.ram, pa, len, Some(bpp))
			});
			if self.mode_cache.vbemp_nt4_pair.is_some_and(|pair| {
				!is_vbemp_nt4_modeinfo(&hw.ram, pair[0].0, lfb_base)
					|| !is_vbemp_nt4_modeinfo(&hw.ram, pair[1].0, lfb_base)
			}) {
				self.mode_cache.vbemp_nt4_pair = None;
				self.mode_cache.nt4_orig_mn = [0, 0];
				self.mode_cache.nt4_slot_parity = 0;
				self.mode_cache.nt4_dm_slot = [None, None];
				self.mode_cache.nt4_dm_extra = [Vec::new(), Vec::new()];
				self.mode_cache.last_nt4_dim = None;
				self.mode_cache.initial_nt4_dim = None;
			}
		}

		if self.mode_cache.is_empty() && !self.mode_cache.scanned_once && hw.ram.len() <= MAX_PHYS_SCAN_RAM {
			let skip_nt4 = self.target.as_ref().is_some_and(|t| t.is_64bit || t.base_va == 0x77A2_0000)
				|| hw.ram.total_size() > 512 * 1024 * 1024;
			self.mode_cache = scan_guest_dynamic_modes_with_opts(&hw.ram, lfb_base, skip_nt4);
		}
		// On NT 4.0, alternate between slot 9 and slot 10 on consecutive resizes so vbemp.sys
		// never short-circuits CurrentMode == RequestedMode, and pick up win32k.sys's cached
		// `"framebuf"` DEVMODEW entries using the snapshot's initial mode (not hardcoded 800x600).
		let cur_svga = (hw.svga.is_enabled() && hw.svga.xres > 0 && hw.svga.yres > 0)
			.then_some((hw.svga.xres, hw.svga.yres));
		update_nt4_dm_slots(&hw.ram, &mut self.mode_cache, cur_svga);

		let patched = apply_dynamic_mode_patches(&mut hw.ram, &self.mode_cache, width, height, vram_cap, cur_svga);
		patched
	}

	/// Called periodically from `Machine::run_instructions` only while `is_active()` is true.
	pub fn poll(&mut self, cpu: &Cpu, hw: &mut Hw, executed: u64) {
		if self.win16_batch.is_some() {
			self.poll_win16(cpu, hw, executed);
			return;
		}
		if self.in_flight.as_ref().is_some_and(|s| s.aborted) {
			// Release any resize hold set before timeout while keeping TRAP_RET armed and
			// SavedCall intact so the guest can still restore cleanly if it returns later
			// (re-arming if KVM unpatched it).
			hw.svga.set_resize_hold(false);
			if self.target.as_ref().is_some_and(|t| !t.ret_armed) {
				self.repatch_ret_after_kvm(hw);
			}
			return;
		}
		if let Some(saved) = self.in_flight.as_mut() {
			self.in_flight_instrs = self.in_flight_instrs.saturating_add(executed);
			if resize_log_enabled()
				&& executed > 0
				&& (self.in_flight_instrs / 25_000_000)
					> (self.in_flight_instrs.saturating_sub(executed) / 25_000_000)
			{
				let phase_dbg = match &saved.phase {
					CallPhase::ChangeDisplay => "ChangeDisplay".to_string(),
					CallPhase::ShellRealign(st) => format!("ShellRealign({:?})", st.step),
				};
				let proc_name = if cpu.sys.cpl == 3 {
					read_process_name(cpu, &hw.ram).unwrap_or_default()
				} else {
					String::new()
				};
				let ret_armed = self.target.as_ref().is_some_and(|t| t.ret_armed);
				eprintln!(
					"[display-resize] in-flight {phase_dbg} @ {}M insns: cpl={} mode={:?} cr3={:#x} proc='{}' rip={:#x} rsp={:#x} halted={} ret_va={:#x} ret_armed={} svga={}x{}x{}",
					self.in_flight_instrs / 1_000_000,
					cpu.sys.cpl,
					cpu.mode,
					cpu.sys.cr3,
					proc_name,
					cpu.rip,
					cpu.gpr[RSP],
					cpu.sys.halted,
					saved.ret_va,
					ret_armed,
					hw.svga.xres,
					hw.svga.yres,
					hw.svga.bpp
				);
			}
			let timeout = match saved.phase {
				CallPhase::ChangeDisplay => IN_FLIGHT_TIMEOUT_INSTRS,
				CallPhase::ShellRealign(_) => SHELL_STEP_TIMEOUT_INSTRS,
			};
			let wall_timeout_ms = Self::in_flight_wall_timeout_ms(saved);
			let elapsed_ms = wall_clock_elapsed_ms(self.in_flight_started);
			if self.in_flight_instrs >= timeout || elapsed_ms >= wall_timeout_ms {
				saved.aborted = true;
				hw.svga.set_resize_hold(false);
				let phase_dbg = format!("{:?}", saved.phase);
				let instrs = self.in_flight_instrs;
				self.in_flight_started = None;
				self.pending = None;
				self.note(format!(
					"in-flight {phase_dbg} timed out after {instrs} instructions ({elapsed_ms} ms); marking aborted (keeping TRAP_RET armed)"
				));
			}
			return;
		}
		if self.pending.is_none() {
			return;
		}
		if is_wince_guest(hw) || self.fixed_resolution {
			self.disarm_all_hooks(hw);
			hw.svga.set_resize_hold(false);
			self.pending = None;
			return;
		}
		// Apply any dynamic mode table patch that was deferred while a previous call was in-flight.
		let deferred_patch = self.pending.as_mut().and_then(|req| {
			if req.needs_mode_patch {
				req.needs_mode_patch = false;
				Some((req.width, req.height))
			} else {
				None
			}
		});
		if let Some((pw, ph)) = deferred_patch {
			hw.svga.set_preferred_display_size(pw, ph);
			hw.svga.sync_dynamic_vbe_rom_modes(&mut hw.ram);
			let patched = self.patch_guest_dynamic_modes(hw, pw, ph);
			if patched > 0 {
				self.note(format!("patched {patched} deferred in-RAM dynamic mode entries to {pw}x{ph}"));
			}
		}
		self.since_poll = self.since_poll.saturating_add(executed);
		self.since_wake = self.since_wake.saturating_add(executed);
		let interval = if self.target.is_none() { POLL_INTERVAL_DISCOVER } else { POLL_INTERVAL_ARMED };
		// On a halted/idle guest, `executed` can be tiny per slice, so also poll when halted.
		if self.since_poll < interval && !cpu.sys.halted {
			return;
		}
		self.since_poll = 0;
		let (req_w, req_h, polls) = {
			let req = self.pending.as_mut().unwrap();
			req.polls += 1;
			(req.width, req.height, req.polls)
		};

		// Already at the requested resolution? Done!
		if hw.svga.is_enabled() && hw.svga.xres == req_w && hw.svga.yres == req_h {
			self.disarm_all_hooks(hw);
			hw.svga.set_resize_hold(false);
			self.pending = None;
			return;
		}

		// Need protected mode with paging and SVGA enabled (or held across a rapid resize
		// transition) to inspect user-mode USER32.dll.
		if !cpu.sys.protected()
			|| !cpu.sys.paging()
			|| (!hw.svga.is_enabled() && !hw.svga.is_resize_hold_active())
		{
			hw.svga.set_resize_hold(false);
			self.pending = None;
			return;
		}

		// Try to discover USER32.dll if we haven't yet.
		if self.target.is_none() {
			if polls > 300 {
				self.note(format!("giving up USER32.dll discovery after {polls} polls"));
				hw.svga.set_resize_hold(false);
				self.pending = None;
				return;
			}
			let found = if cpu.sys.cpl == 3 {
				discover_user32(cpu, &hw.ram)
			} else {
				None
			}
			.or_else(|| {
				// O(1) probe of known fixed USER32.dll bases (32-bit and 64-bit) under current
				// CR3 and stock desktop paging candidates before falling back to a physical RAM scan.
				if cpu.sys.paging() && (polls == 1 || polls == 5 || polls % 40 == 0) {
					probe_known_user32(cpu, &hw.ram)
				} else {
					None
				}
			})
			.or_else(|| {
				// Cap physical RAM fallback scan to at most 1 attempt per session and guests
				// <= 1 GiB (prevents 2 GiB scans on win2k-smp/tiny7 and repeated 128 MiB scans
				// on 8bpp win95).
				let allow_phys = !self.phys_scan_attempted && hw.ram.len() <= MAX_PHYS_SCAN_RAM;
				if allow_phys && polls >= 5 {
					self.phys_scan_attempted = true;
					let (sw, sh) = if hw.svga.is_enabled() {
						(hw.svga.xres as i32, hw.svga.yres as i32)
					} else {
						(640, 480)
					};
					discover_user32_phys(cpu, &hw.ram, sw, sh)
				} else {
					None
				}
			});
			if let Some(t) = found {
				if is_fixed_resolution_user32_base(t.base_va) {
					self.fixed_resolution = true;
					hw.svga.set_resize_hold(false);
					self.pending = None;
					self.note(format!(
						"detected fixed-resolution USER32.dll at {:#x}; cancelling dynamic resize",
						t.base_va,
					));
					return;
				}
				self.note(format!(
					"discovered USER32.dll ({}, change_display={:#x}, ret={:#x}, {} hooks, smto={:#x} getw={:#x} rdw={:#x} swp={:#x})",
					if t.is_64bit { "x64" } else if t.is_win9x { "win9x" } else { "x86-nt" },
					t.change_display_va,
					t.ret_va,
					t.hooks.len(),
					t.shell.send_msg_timeout_va,
					t.shell.get_window_va,
					t.shell.redraw_window_va,
					t.shell.set_window_pos_va,
				));
				self.target = Some(t);
			} else if polls <= 3 || polls % 40 == 0 {
				self.note(format!(
					"poll #{polls}: cpl={} mode={:?} rip={:#x} halted={} svga={}x{}",
					cpu.sys.cpl, cpu.mode, cpu.rip, cpu.sys.halted, hw.svga.xres, hw.svga.yres
				));
			}
		}

		if self.target.is_some() {
			let newly_armed = self.arm_hooks_if_mapped(cpu, hw);
			if newly_armed > 0 {
				self.note(format!("armed {newly_armed} USER32 hooks (poll #{polls}, cpl={})", cpu.sys.cpl));
			}
		}

		// Gently wake a genuinely halted desktop with a harmless Left Ctrl break (0x9D).
		// Never inject Shift (can trigger StickyKeys) or stray input into an active guest.
		if cpu.sys.halted && polls % 3 == 1 && hw.chip.kbd_queue_len().0 == 0 {
			self.since_wake = 0;
			hw.chip.push_scancode(0x9D);
			hw.service();
		}
	}

	/// Handles `CB_DISPLAY_RESIZE` (0xC1) and `CB_DISPLAY_RESIZE_RET` (0xC2).
	pub fn callback(&mut self, cpu: &mut Cpu, hw: &mut Hw, id: u8) -> bool {
		if self.win16_batch.is_some() {
			return match id {
				CB_DISPLAY_RESIZE => self.on_win16_entry_trap(cpu, hw),
				CB_DISPLAY_RESIZE_RET => self.on_win16_ret_trap(cpu, hw),
				_ => false,
			};
		}
		match id {
			CB_DISPLAY_RESIZE => self.on_entry_trap(cpu, hw),
			CB_DISPLAY_RESIZE_RET => self.on_ret_trap(cpu, hw),
			_ => false,
		}
	}

	fn on_entry_trap(&mut self, cpu: &mut Cpu, hw: &mut Hw) -> bool {
		let trap_va = cpu.rip.wrapping_sub(3);
		if std::env::var_os("VIBE_RESIZE_TRACE").is_some() {
			if let Some(target) = self.target.as_ref() {
				if let Some((idx, h)) = target.hooks.iter().enumerate().find(|(_, h)| h.va == trap_va) {
					eprintln!("[resize-trace] entry trap hit idx={idx} name={} va=0x{:x}", h.name, h.va);
				} else {
					eprintln!("[resize-trace] entry trap hit unknown va=0x{trap_va:x}");
				}
			}
		}
		// Always disarm entry hooks immediately so no other thread hits them.
		self.disarm_all_hooks(hw);

		// Restore rip to the trapped function's first instruction by default (decline path).
		cpu.rip = trap_va;

		if cpu.sys.cpl != 3 || self.in_flight.is_some() {
			return true;
		}
		let Some(req) = self.pending.clone() else {
			return true;
		};
		let Some((target_is_64, target_is_win9x, change_va, ret_va)) =
			self.target.as_ref().map(|t| (t.is_64bit, t.is_win9x, t.change_display_va, t.ret_va))
		else {
			return true;
		};

		// Verify target bitness matches current CPU mode.
		let is_64 = cpu.mode == Mode::Bits64;
		if is_64 != target_is_64 {
			self.note(format!("decline at {trap_va:#x}: bitness mismatch (cpu 64={is_64})"));
			return true;
		}

		// Skip system compositor/session/notification processes (dwm.exe, csrss.exe,
		// winlogon.exe, smss.exe, logonui.exe, dinotify.exe): calling ChangeDisplaySettings
		// from dwm.exe deadlocks because ChangeDisplaySettings synchronously waits on DWM to
		// handle the mode switch, and dinotify.exe (Win7 device-install notification host)
		// hangs inside ChangeDisplaySettingsW without returning.
		let proc_name = if target_is_win9x {
			String::new()
		} else {
			read_process_name(cpu, &hw.ram).unwrap_or_default()
		};
		let proc_lower = proc_name.to_ascii_lowercase();
		if proc_lower.ends_with("dwm.exe")
			|| proc_lower.ends_with("csrss.exe")
			|| proc_lower.ends_with("winlogon.exe")
			|| proc_lower.ends_with("smss.exe")
			|| proc_lower.ends_with("logonui.exe")
			|| proc_lower.ends_with("dinotify.exe")
		{
			self.note(format!("skipping system process '{proc_name}' at {trap_va:#x}"));
			self.since_poll = POLL_INTERVAL_ARMED;
			return true;
		}

		// Prefer Explorer.EXE / Progman.EXE briefly on NT when a known non-shell process hits
		// the hook first. Never defer on Win9x (no NT PEB) or when process name is unavailable.
		if should_defer_non_shell(target_is_win9x, &proc_lower, req.polls) {
			self.note(format!("deferring non-shell '{proc_name}' (poll #{}) so Explorer/Progman realigns first", req.polls));
			self.since_poll = POLL_INTERVAL_ARMED;
			return true;
		}
		// demand-page it cleanly as soon as we transfer Ring 3 RIP to it.
		// Resolve return trampoline: either USER32 .text slack (ret_va != 0) or an inline
		// 3-byte trampoline on the thread's own user stack (32-bit non-NX guests like NT 3.51/4.0).
		// When target.ret_va was 0 at discovery time (e.g. paged-out padding in NT 4.0), probe
		// live mapped pages near the active Ring 3 trap and ChangeDisplaySettings before falling
		// back to the stack trampoline.
		let mut ret_va = ret_va;
		if ret_va == 0 && !is_64 {
			if let Some(va) = find_padding_near(cpu, &hw.ram, trap_va)
				.or_else(|| find_padding_near(cpu, &hw.ram, change_va))
			{
				if let Some(target) = self.target.as_mut() {
					target.ret_va = va;
				}
				ret_va = va;
			}
		}
		let use_stack_trampoline = ret_va == 0 && !is_64 && (cpu.sys.efer & 0x800) == 0;
		let ret_phys_opt = if use_stack_trampoline {
			None
		} else {
			match translate_3(cpu, &hw.ram, ret_va) {
				Some(p) => Some(p),
				None => {
					self.note(format!("decline at {trap_va:#x}: ret_va {ret_va:#x} not mapped"));
					return true;
				}
			}
		};

		// Prepare stack frame below current user RSP/ESP (staying compact so we stay inside the
		// already-committed stack page and never touch a guard page).
		let orig_rsp = if is_64 { cpu.gpr[RSP] } else { cpu.gpr[RSP] & 0xFFFF_FFFF };
		if orig_rsp < 0x10000 {
			self.note(format!("decline at {trap_va:#x}: low rsp {orig_rsp:#x}"));
			return true;
		}

		let (call_rsp, devmode_va, frame_size) = if is_64 {
			// Reserve 0x280 bytes, align 16, then subtract 8 for return address (RSP % 16 == 8 at entry).
			let base = (orig_rsp.wrapping_sub(0x280)) & !0xFu64;
			let call_rsp = base.wrapping_sub(8);
			// [call_rsp + 0] = ret_va (8), [call_rsp + 8..40] = shadow space (32), [call_rsp + 48] = DEVMODEW (220)
			let devmode_va = call_rsp + 48;
			(call_rsp, devmode_va, 0x240usize)
		} else {
			let call_rsp = (orig_rsp.wrapping_sub(0x260)) & !0xFu64;
			// [call_rsp + 0] = ret_va (4), [call_rsp + 4] = devmode_va (4), [call_rsp + 8] = flags (4)
			// [call_rsp + 16] = DEVMODEW (220) or DEVMODEA (156), [call_rsp + 0x30..0x210] = str_va (480 bytes),
			// [call_rsp + 240] = optional stack trampoline (3)
			let devmode_va = call_rsp + 16;
			(call_rsp, devmode_va, 0x220usize)
		};
		let effective_ret_va = if use_stack_trampoline { call_rsp + 0x210 } else { ret_va };

		// Verify the entire scratch stack region is already mapped and writable in RAM
		// (so we never trigger a page fault from host injection).
		if !is_range_writable(cpu, &hw.ram, call_rsp, frame_size) {
			self.note(format!("decline at {trap_va:#x}: stack {call_rsp:#x}..+{frame_size:#x} not mapped"));
			return true;
		}

		// Build DEVMODEW (NT) or DEVMODEA (Win9x)
		let fields = DM_PELSWIDTH | DM_PELSHEIGHT | if req.include_bpp { DM_BITSPERPEL } else { 0 };
		if target_is_win9x {
			let mut dm = [0u8; 156];
			dm[36..38].copy_from_slice(&(156u16).to_le_bytes()); // dmSize
			dm[40..44].copy_from_slice(&fields.to_le_bytes()); // dmFields
			dm[104..108].copy_from_slice(&req.bpp.to_le_bytes()); // dmBitsPerPel
			dm[108..112].copy_from_slice(&req.width.to_le_bytes()); // dmPelsWidth
			dm[112..116].copy_from_slice(&req.height.to_le_bytes()); // dmPelsHeight
			if !write_guest_virt(cpu, hw, devmode_va, &dm) {
				return true;
			}
		} else {
			let mut dm = [0u8; 220];
			dm[68..70].copy_from_slice(&(220u16).to_le_bytes()); // dmSize
			dm[72..76].copy_from_slice(&fields.to_le_bytes()); // dmFields
			dm[168..172].copy_from_slice(&req.bpp.to_le_bytes()); // dmBitsPerPel
			dm[172..176].copy_from_slice(&req.width.to_le_bytes()); // dmPelsWidth
			dm[176..180].copy_from_slice(&req.height.to_le_bytes()); // dmPelsHeight
			if !write_guest_virt(cpu, hw, devmode_va, &dm) {
				return true;
			}
		}

		// Arm return trampoline in USER32 .text slack or on the thread's user stack.
		// Track ret_phys/ret_orig/ret_armed for stack trampolines too so KVM unpatch/repatch
		// and snapshot scrubbing handle both trampoline kinds uniformly.
		if use_stack_trampoline {
			let Some(ret_phys) = translate_3(cpu, &hw.ram, effective_ret_va) else {
				return true;
			};
			let mut ret_orig = [0u8; 3];
			for k in 0..3 {
				let Some(b) = read_phys_u8(&hw.ram, ret_phys[k]) else {
					return true;
				};
				ret_orig[k] = b;
			}
			if !write_guest_virt(cpu, hw, effective_ret_va, &TRAP_RET) {
				return true;
			}
			if let Some(target) = self.target.as_mut() {
				target.ret_phys = ret_phys;
				target.ret_orig = ret_orig;
				target.ret_armed = true;
			}
		} else if let (Some(target), Some(ret_phys)) = (self.target.as_mut(), ret_phys_opt) {
			target.ret_phys = ret_phys;
			for k in 0..3 {
				let Some(b) = read_phys_u8(&hw.ram, ret_phys[k]) else {
					return true;
				};
				target.ret_orig[k] = b;
			}
			write_phys_3(hw, &ret_phys, &TRAP_RET);
			target.ret_armed = true;
		}

		// Write call frame on user stack.
		if is_64 {
			let mut frame = [0u8; 40];
			frame[0..8].copy_from_slice(&effective_ret_va.to_le_bytes());
			if !write_guest_virt(cpu, hw, call_rsp, &frame) {
				self.disarm_ret(hw);
				return true;
			}
		} else {
			let mut frame = [0u8; 12];
			frame[0..4].copy_from_slice(&(effective_ret_va as u32).to_le_bytes());
			frame[4..8].copy_from_slice(&(devmode_va as u32).to_le_bytes());
			frame[8..12].copy_from_slice(&0u32.to_le_bytes()); // dwFlags = 0
			if !write_guest_virt(cpu, hw, call_rsp, &frame) {
				self.disarm_ret(hw);
				return true;
			}
		}

		let is_shell = target_is_win9x
			|| proc_lower.ends_with("explorer.exe")
			|| proc_lower.ends_with("progman.exe");

		self.in_flight = Some(SavedCall {
			gpr: cpu.gpr,
			rip: trap_va,
			rflags: cpu.rflags,
			width: req.width,
			height: req.height,
			bpp: req.bpp,
			include_bpp: req.include_bpp,
			is_64bit: is_64,
			is_win9x: target_is_win9x,
			is_shell,
			use_stack_trampoline,
			call_rsp,
			ret_va: effective_ret_va,
			frame_size,
			prev_xres: hw.svga.xres,
			prev_yres: hw.svga.yres,
			aborted: false,
			phase: CallPhase::ChangeDisplay,
		});
		let teb_base = if target_is_win9x {
			0
		} else if is_64 {
			cpu.seg[5].base
		} else {
			cpu.seg[4].base & 0xFFFF_FFFF
		};
		self.in_flight_instrs = 0;
		self.in_flight_started = wall_clock_now();
		self.in_flight_ctx = Some((cpu.sys.cr3, teb_base, effective_ret_va));

		// Hold the last committed SVGA geometry across transient DISPI disable/re-enable
		// frames while ChangeDisplaySettings and ShellRealign execute.
		hw.svga.set_resize_hold(true);

		// Redirect CPU to ChangeDisplaySettingsW / ChangeDisplaySettingsA.
		if is_64 {
			cpu.gpr[RCX] = devmode_va;
			cpu.gpr[RDX] = 0;
			cpu.gpr[RSP] = call_rsp;
		} else {
			cpu.gpr[RSP] = call_rsp;
		}
		cpu.rip = change_va;
		self.note(format!(
			"invoking ChangeDisplaySettings({}x{}x{}, bpp_flag={}) in '{}' at {:#x} from trap {:#x}",
			req.width, req.height, req.bpp, req.include_bpp, proc_name, change_va, trap_va
		));
		true
	}

	fn finish_in_flight(&mut self, cpu: &mut Cpu, hw: &mut Hw, saved: &SavedCall) {
		self.disarm_ret(hw);
		let keep_hold = self.pending.is_some() && !saved.aborted && !self.fixed_resolution;
		hw.svga.set_resize_hold(keep_hold);
		self.in_flight = None;
		self.in_flight_instrs = 0;
		self.in_flight_started = None;
		self.in_flight_ctx = None;
		cpu.gpr = saved.gpr;
		cpu.rip = saved.rip;
		cpu.rflags = saved.rflags;
	}

	/// Immediately prepares and re-arms a newer pending resize right after an earlier
	/// in-flight call completes so rapid back-to-back resizes never wait an extra poll cycle.
	fn arm_pending_after_in_flight(&mut self, cpu: &Cpu, hw: &mut Hw) {
		if self.in_flight.is_some() || self.pending.is_none() || self.fixed_resolution || is_wince_guest(hw) {
			return;
		}
		if let Some(req) = self.pending.as_ref() {
			if hw.svga.is_enabled() && hw.svga.xres == req.width && hw.svga.yres == req.height {
				self.disarm_all_hooks(hw);
				hw.svga.set_resize_hold(false);
				self.pending = None;
				return;
			}
		}
		let deferred_patch = self.pending.as_mut().and_then(|req| {
			if req.needs_mode_patch {
				req.needs_mode_patch = false;
				Some((req.width, req.height))
			} else {
				None
			}
		});
		if let Some((pw, ph)) = deferred_patch {
			hw.svga.set_preferred_display_size(pw, ph);
			hw.svga.sync_dynamic_vbe_rom_modes(&mut hw.ram);
			let patched = self.patch_guest_dynamic_modes(hw, pw, ph);
			if patched > 0 {
				self.note(format!("patched {patched} deferred in-RAM dynamic mode entries to {pw}x{ph}"));
			}
		}
		self.since_poll = POLL_INTERVAL_ARMED;
		if self.target.is_some() && cpu.sys.protected() && cpu.sys.paging() {
			let newly_armed = self.arm_hooks_if_mapped(cpu, hw);
			if newly_armed > 0 {
				self.note(format!("re-armed {newly_armed} USER32 hooks immediately for queued resize"));
			}
		}
	}

	fn on_ret_trap(&mut self, cpu: &mut Cpu, hw: &mut Hw) -> bool {
		let Some(mut saved) = self.in_flight.take() else {
			self.disarm_ret(hw);
			return false;
		};
		// Validate owning (cr3, rip) before touching guest registers so sibling Ring 3
		// processes sharing an ASLR USER32 ret_va cannot corrupt registers or steal the trap.
		// Accept either ret_va (KVM DR0 fires before executing) or ret_va + 3 (interpreter FE 38 C2).
		if !saved.aborted {
			if let Some((expected_cr3, expected_teb, expected_ret_va)) = self.in_flight_ctx {
				let cur_teb = if saved.is_win9x {
					0
				} else if saved.is_64bit {
					cpu.seg[5].base
				} else {
					cpu.seg[4].base & 0xFFFF_FFFF
				};
				let rip_ok = expected_ret_va == 0
					|| cpu.rip == expected_ret_va
					|| cpu.rip == expected_ret_va.wrapping_add(3);
				let cr3_ok = expected_cr3 == 0 || cpu.sys.cr3 == expected_cr3;
				let teb_ok = expected_teb == 0 || cur_teb == expected_teb;
				if !rip_ok || !cr3_ok || !teb_ok {
					if expected_ret_va != 0 && cpu.rip == expected_ret_va.wrapping_add(3) {
						cpu.rip = expected_ret_va;
					}
					self.in_flight = Some(saved);
					return true;
				}
			}
		}
		let step_instrs = self.in_flight_instrs;
		self.in_flight_instrs = 0;
		self.in_flight_started = wall_clock_now();
		if saved.aborted {
			let ctx_matches = self.in_flight_ctx.is_none_or(|(expected_cr3, expected_teb, _)| {
				let cur_teb = if saved.is_win9x {
					0
				} else if saved.is_64bit {
					cpu.seg[5].base
				} else {
					cpu.seg[4].base & 0xFFFF_FFFF
				};
				let cr3_ok = expected_cr3 == 0 || cpu.sys.cr3 == expected_cr3;
				let teb_ok = expected_teb == 0 || cur_teb == expected_teb;
				cr3_ok && teb_ok
			});
			if ctx_matches {
				self.note("timed-out call hit TRAP_RET; restoring registers and disarming".to_string());
				self.finish_in_flight(cpu, hw, &saved);
			} else {
				// A sibling process hit the shared TRAP_RET after timeout; disarm without
				// overwriting its registers with the timed-out thread's SavedCall state.
				if let Some((_, _, expected_ret_va)) = self.in_flight_ctx {
					if expected_ret_va != 0 && cpu.rip == expected_ret_va.wrapping_add(3) {
						cpu.rip = expected_ret_va;
					}
				}
				self.disarm_ret(hw);
				hw.svga.set_resize_hold(false);
				self.in_flight = None;
				self.in_flight_instrs = 0;
				self.in_flight_started = None;
				self.in_flight_ctx = None;
				self.note("timed-out call TRAP_RET hit by sibling process; disarmed without clobbering regs".to_string());
			}
			return true;
		}

		let ret_val = if saved.is_64bit { cpu.gpr[RAX] } else { cpu.gpr[RAX] & 0xFFFF_FFFF };
		let ret_bool = (ret_val & 0xFFFF_FFFF) != 0;
		let str_va = saved.str_va();

		match &mut saved.phase {
			CallPhase::ChangeDisplay => {
				let rc = (ret_val & 0xFFFF_FFFF) as i32;
				self.last_result = Some(rc);
				self.note(format!(
					"ChangeDisplaySettings({}x{}x{}, bpp_flag={}) returned {} (svga now {}x{}x{})",
					saved.width, saved.height, saved.bpp, saved.include_bpp, rc, hw.svga.xres, hw.svga.yres, hw.svga.bpp
				));

				if rc == DISP_CHANGE_SUCCESSFUL {
					// Only clear pending if no newer resize was queued while this call was in flight.
					if self.pending.as_ref().is_some_and(|p| {
						p.width == saved.width && p.height == saved.height && p.bpp == saved.bpp
					}) {
						self.pending = None;
					} else if self.pending.is_some() {
						self.since_poll = POLL_INTERVAL_ARMED;
					}

					// NT 3.51 ChangeDisplaySettingsW can return 0 (DISP_CHANGE_SUCCESSFUL) as a
					// no-op without changing the SVGA mode. Bail cleanly instead of running shell
					// realignment or treating the unchanged mode as a stuck failure.
					let noop_unchanged = hw.svga.is_enabled()
						&& (hw.svga.xres != saved.width || hw.svga.yres != saved.height)
						&& hw.svga.xres == saved.prev_xres
						&& hw.svga.yres == saved.prev_yres;
					if noop_unchanged {
						self.note(format!(
							"ChangeDisplaySettings({}x{}) returned 0 as a no-op (svga stayed {}x{}); bailing cleanly",
							saved.width, saved.height, hw.svga.xres, hw.svga.yres
						));
						self.finish_in_flight(cpu, hw, &saved);
						hw.svga.set_resize_hold(false);
						return true;
					}

					if self.mode_cache.vbemp_nt4_pair.is_some()
						&& hw.svga.xres == saved.width
						&& hw.svga.yres == saved.height
					{
						self.mode_cache.last_nt4_dim = Some((saved.width, saved.height));
					}

					// Chain instant post-resize shell/taskbar/desktop/foreground realignment & redraw
					// unless a newer resize request is already queued waiting to run.
					if self.pending.is_none()
						&& cpu.sys.cpl == 3
						&& (cpu.mode == Mode::Bits64) == saved.is_64bit
					{
						if let Some(target) = self.target.as_mut() {
							// Re-scan USER32 exports under the live Ring 3 process CR3 only when
							// any export is still missing (pages not present at discovery time).
							if !target.shell.has_all() || target.shell.find_window_ex_va == 0 {
								refresh_user32_shell_exports(
									cpu,
									&hw.ram,
									target.base_va,
									target.is_64bit,
									target.is_win9x,
									&mut target.shell,
								);
							}
							if target.get_proc_addr_va == 0
								&& (target.shell.set_window_pos_va == 0
									|| target.shell.redraw_window_va == 0
									|| target.shell.send_msg_timeout_va == 0
									|| target.shell.system_params_info_va == 0)
							{
								target.get_proc_addr_va =
									discover_get_proc_address(cpu, &hw.ram, target.is_64bit, target.is_win9x)
										.unwrap_or(0);
							}
						}
						let shell_and_gpa = self.target.as_ref().and_then(|t| {
							(t.shell.has_any() || t.get_proc_addr_va != 0)
								.then(|| (t.base_va, t.get_proc_addr_va, t.shell.clone()))
						});
						if let Some((user32_base, gpa_va, shell)) = shell_and_gpa {
							let actual_w = if hw.svga.is_enabled() && hw.svga.xres > 0 {
								hw.svga.xres
							} else {
								saved.width
							};
							let actual_h = if hw.svga.is_enabled() && hw.svga.yres > 0 {
								hw.svga.yres
							} else {
								saved.height
							};
							let actual_bpp = if hw.svga.is_enabled() && hw.svga.bpp > 0 {
								hw.svga.bpp
							} else {
								saved.bpp
							};
							saved.phase = CallPhase::ShellRealign(ShellRealignState {
								actual_w,
								actual_h,
								actual_bpp,
								hwnd_progman: 0,
								hwnd_defview: 0,
								hwnd_listview: 0,
								hwnd_tray: 0,
								hwnd_tray_notify: 0,
								hwnd_tray_clock: 0,
								hwnd_rebar: 0,
								hwnd_worker: 0,
								hwnd_fg: 0,
								tb_h: 0,
								tb_left: 0,
								tb_top: 0,
								tb_right: 0,
								tb_bottom: 0,
								tb_vis_h: 0,
								step: ShellStep::ResolveSetWindowPos,
							});
							if dispatch_shell_step(cpu, hw, &mut saved, user32_base, gpa_va, &shell, &mut self.saved_wallpaper) {
								self.in_flight = Some(saved);
								return true;
							}
						}
					}

					self.finish_in_flight(cpu, hw, &saved);
					if self.pending.is_some() {
						self.arm_pending_after_in_flight(cpu, hw);
					}
					return true;
				}

				self.finish_in_flight(cpu, hw, &saved);

				let mut note_msg = None;
				let mut newer_pending = false;
				if let Some(req) = self.pending.as_mut() {
					if req.width == saved.width && req.height == saved.height && req.bpp == saved.bpp {
						req.attempts += 1;
						if !req.is_fallback && req.attempts == 1 {
							// Retry the exact target once with DM_BITSPERPEL toggled in case the driver rejects or requires explicit bpp.
							req.include_bpp = !req.include_bpp;
						} else if rc == DISP_CHANGE_BADMODE || rc == DISP_CHANGE_FAILED || rc == DISP_CHANGE_BADPARAM {
							if !req.fallbacks.is_empty() {
								let (fw, fh) = req.fallbacks.remove(0);
								if hw.svga.is_enabled() && fw == hw.svga.xres && fh == hw.svga.yres {
									note_msg = Some(format!(
										"mode {}x{} rejected (rc={rc}); guest is already at best fitting standard mode {}x{}",
										req.width, req.height, fw, fh
									));
									self.pending = None;
									hw.svga.set_resize_hold(false);
								} else {
									note_msg = Some(format!(
										"mode {}x{} rejected (rc={rc}), falling back to standard mode {}x{}",
										req.width, req.height, fw, fh
									));
									req.width = fw;
									req.height = fh;
									req.is_fallback = true;
									req.include_bpp = req.bpp >= 16;
									req.needs_mode_patch = true;
								}
							} else {
								note_msg = Some(format!(
									"giving up on {}x{} (rc={rc}, no more fallback modes)",
									req.width, req.height
								));
								self.pending = None;
								hw.svga.set_resize_hold(false);
							}
						} else if req.attempts >= MAX_ATTEMPTS {
							note_msg = Some(format!("giving up after {} attempts (last rc={rc})", req.attempts));
							self.pending = None;
							hw.svga.set_resize_hold(false);
						}
					} else {
						newer_pending = true;
					}
				}
				if let Some(msg) = note_msg {
					self.note(msg);
				}
				if newer_pending {
					self.arm_pending_after_in_flight(cpu, hw);
				} else if self.pending.is_some() {
					self.since_poll = POLL_INTERVAL_ARMED;
				}
				true
			}
			CallPhase::ShellRealign(state) => {
				if std::env::var_os("VIBEBOX_RESIZE_LOG").is_some() {
					eprintln!(
						"[display-resize] shell step {:?} returned {:#x} after {} insns",
						state.step, ret_val, step_instrs
					);
				}
				let rect_va = if saved.is_64bit { saved.call_rsp + 0x48 } else { saved.call_rsp + 0x20 };
				let mut resolved_any = false;
				match state.step {
					ShellStep::ResolveSetWindowPos => {
						if ret_val != 0 {
							if let Some(t) = self.target.as_mut() {
								t.shell.set_window_pos_va = ret_val;
							}
							resolved_any = true;
						}
						state.step = ShellStep::ResolveRedrawWindow;
					}
					ShellStep::ResolveRedrawWindow => {
						if ret_val != 0 {
							if let Some(t) = self.target.as_mut() {
								t.shell.redraw_window_va = ret_val;
							}
							resolved_any = true;
						}
						state.step = ShellStep::ResolveSendMsgTimeout;
					}
					ShellStep::ResolveSendMsgTimeout => {
						if ret_val != 0 {
							if let Some(t) = self.target.as_mut() {
								t.shell.send_msg_timeout_va = ret_val;
							}
							resolved_any = true;
						}
						state.step = ShellStep::ResolveSendNotifyMsg;
					}
					ShellStep::ResolveSendNotifyMsg => {
						if ret_val != 0 {
							if let Some(t) = self.target.as_mut() {
								t.shell.send_notify_msg_va = ret_val;
							}
							resolved_any = true;
						}
						state.step = ShellStep::ResolveSystemParamsInfo;
					}
					ShellStep::ResolveSystemParamsInfo => {
						if ret_val != 0 {
							if let Some(t) = self.target.as_mut() {
								t.shell.system_params_info_va = ret_val;
							}
							resolved_any = true;
						}
						state.step = ShellStep::FindTray;
					}
					ShellStep::FindTray => {
						state.hwnd_tray = ret_val;
						state.step = if ret_val != 0 { ShellStep::RectTray } else { ShellStep::SetWorkArea };
					}
					ShellStep::RectTray => {
						let mut rect_buf = [0u8; 16];
						if ret_bool && read_guest_virt(cpu, &hw.ram, rect_va, &mut rect_buf) {
							let left = i32::from_le_bytes(rect_buf[0..4].try_into().unwrap());
							let top = i32::from_le_bytes(rect_buf[4..8].try_into().unwrap());
							let right = i32::from_le_bytes(rect_buf[8..12].try_into().unwrap());
							let bottom = i32::from_le_bytes(rect_buf[12..16].try_into().unwrap());
							let (_, _, _, tb_h, tb_vis_h) = tray_rect_geometry(
								left,
								top,
								right,
								bottom,
								saved.prev_xres,
								saved.prev_yres,
								state.actual_w,
								state.actual_h,
							);
							state.tb_left = left;
							state.tb_top = top;
							state.tb_right = right;
							state.tb_bottom = bottom;
							state.tb_h = tb_h;
							state.tb_vis_h = tb_vis_h;
							if resize_log_enabled() {
								eprintln!(
									"[display-resize] RectTray=({left},{top},{right},{bottom}) prev={}x{} tb_h={} tb_vis_h={}",
									saved.prev_xres, saved.prev_yres, state.tb_h, state.tb_vis_h
								);
							}
						} else {
							state.tb_h = 30;
							state.tb_vis_h = 30;
						}
						state.step = ShellStep::SetWorkArea;
					}
					ShellStep::SetWorkArea => {
						// Position Shell_TrayWnd before WM_DISPLAYCHANGE so TrayNotifyWnd computes its
						// right-edge offset against the new width instead of leaving a black 95px gap.
						state.step = if state.hwnd_tray != 0 { ShellStep::PosTray } else { ShellStep::FindProgman };
					}
					ShellStep::PosTray => {
						state.step = ShellStep::NotifyTray;
					}
					ShellStep::NotifyTray => {
						state.step = ShellStep::FindProgman;
					}
					ShellStep::FindProgman => {
						state.hwnd_progman = ret_val;
						// On Explorer shells (hwnd_tray != 0), skip PosProgman: calling SetWindowPos
						// directly on Progman stalls inside win32k on Win10 (tiny10) and Win11 (tiny11)
						// even with SWP_ASYNCWINDOWPOS | SWP_NOSENDCHANGING. On Progman-only shells
						// (NT 3.1 / NT 3.51, hwnd_tray == 0), Progman is the real top-level MDI frame,
						// so resize it directly via PosProgman.
						state.step = next_step_after_find_progman(state.hwnd_tray, ret_val);
					}
					ShellStep::PosProgman => {
						state.step = ShellStep::NotifyProgman;
					}
					ShellStep::NotifyProgman => {
						state.step = next_step_after_notify_progman(state.hwnd_tray);
					}
					ShellStep::GetDefView => {
						state.hwnd_defview = ret_val;
						state.step = if ret_val != 0 { ShellStep::PosDefView } else { ShellStep::FindWorkerW };
					}
					ShellStep::PosDefView => {
						state.step = ShellStep::GetListView;
					}
					ShellStep::GetListView => {
						state.hwnd_listview = ret_val;
						state.step = if ret_val != 0 { ShellStep::PosListView } else { ShellStep::FindWorkerW };
					}
					ShellStep::PosListView => {
						state.step = ShellStep::ArrangeListView;
					}
					ShellStep::ArrangeListView => {
						state.step = ShellStep::FindWorkerW;
					}
					ShellStep::FindWorkerW => {
						state.hwnd_worker = ret_val;
						state.step = if ret_val != 0 { ShellStep::CheckWorkerVisible } else { ShellStep::GetForeground };
					}
					ShellStep::CheckWorkerVisible => {
						state.step = if ret_bool { ShellStep::PosWorkerW } else { ShellStep::GetForeground };
					}
					ShellStep::PosWorkerW => {
						state.step = ShellStep::GetForeground;
					}
					ShellStep::GetForeground => {
						if ret_val != 0
							&& ret_val != state.hwnd_progman
							&& ret_val != state.hwnd_defview
							&& ret_val != state.hwnd_listview
							&& ret_val != state.hwnd_tray
							&& ret_val != state.hwnd_worker
						{
							state.hwnd_fg = ret_val;
							state.step = ShellStep::CheckFgZoomed;
						} else {
							state.step = ShellStep::QueryWallpaper;
						}
					}
					ShellStep::CheckFgZoomed => {
						if ret_bool {
							state.step = ShellStep::PosFg;
						} else {
							state.hwnd_fg = 0;
							state.step = ShellStep::QueryWallpaper;
						}
					}
					ShellStep::PosFg => {
						state.step = ShellStep::QueryWallpaper;
					}
					ShellStep::QueryWallpaper => {
						let queried = if ret_bool {
							read_queried_wallpaper(cpu, &hw.ram, str_va)
						} else {
							None
						};
						let skip_wp_reload = self
							.target
							.as_ref()
							.is_some_and(|t| is_reactos_or_vista_plus(t.base_va, t.is_64bit));
						if resize_log_enabled() {
							eprintln!("[display-resize] QueryWallpaper ret_bool={ret_bool} path={queried:?} skip_reload={skip_wp_reload}");
						}
						match queried {
							Some(path) => {
								let lower = path.to_ascii_lowercase();
								let is_bmp = !lower.ends_with(".jpg") && !lower.ends_with(".jpeg");
								if is_bmp && !skip_wp_reload {
									self.saved_wallpaper = Some(path);
									state.step = ShellStep::ClearWallpaper;
								} else {
									self.saved_wallpaper = None;
									state.step = ShellStep::RedrawAfterWallpaper;
								}
							}
							None => {
								if ret_bool {
									self.saved_wallpaper = None;
								}
								state.step = if state.hwnd_tray != 0 || state.hwnd_progman != 0 {
									ShellStep::RedrawTray
								} else {
									ShellStep::Done
								};
							}
						}
					}
					ShellStep::ClearWallpaper => {
						state.step = if ret_bool {
							ShellStep::RestoreWallpaper
						} else {
							ShellStep::RedrawAfterWallpaper
						};
					}
					ShellStep::RestoreWallpaper => {
						state.step = ShellStep::RedrawAfterWallpaper;
					}
					ShellStep::RedrawAfterWallpaper => {
						state.step = ShellStep::FindTrayNotify;
					}
					ShellStep::FindTrayNotify => {
						state.hwnd_tray_notify = ret_val;
						state.step = if ret_val != 0 { ShellStep::RedrawTrayNotify } else { ShellStep::FindReBar };
					}
					ShellStep::RedrawTrayNotify => {
						state.step = ShellStep::FindTrayClock;
					}
					ShellStep::FindTrayClock => {
						state.hwnd_tray_clock = ret_val;
						state.step = if ret_val != 0 { ShellStep::RedrawTrayClock } else { ShellStep::FindReBar };
					}
					ShellStep::RedrawTrayClock => {
						state.step = ShellStep::FindReBar;
					}
					ShellStep::FindReBar => {
						state.hwnd_rebar = ret_val;
						state.step = if ret_val != 0 { ShellStep::RedrawReBar } else { ShellStep::RedrawTray };
					}
					ShellStep::RedrawReBar => {
						state.step = ShellStep::RedrawTray;
					}
					ShellStep::RedrawTray | ShellStep::Done => {
						state.step = ShellStep::Done;
					}
				}

				if resolved_any {
					if let Some(t) = self.target.as_mut() {
						refresh_user32_shell_exports(cpu, &hw.ram, t.base_va, t.is_64bit, t.is_win9x, &mut t.shell);
					}
				}

				let shell_info = self.target.as_ref().map(|t| (t.base_va, t.get_proc_addr_va, t.shell.clone()));
				if let Some((user32_base, gpa_va, shell)) = shell_info {
					if cpu.sys.cpl == 3
						&& (cpu.mode == Mode::Bits64) == saved.is_64bit
						&& dispatch_shell_step(cpu, hw, &mut saved, user32_base, gpa_va, &shell, &mut self.saved_wallpaper)
					{
						self.in_flight = Some(saved);
						return true;
					}
				}

				if let CallPhase::ShellRealign(ref st) = saved.phase {
					let (swp, rdw, spi, smto) = self
						.target
						.as_ref()
						.map(|t| (t.shell.set_window_pos_va, t.shell.redraw_window_va, t.shell.system_params_info_va, t.shell.send_msg_timeout_va))
						.unwrap_or((0, 0, 0, 0));
					self.note(format!(
						"shell realign done ({}x{}, progman={:#x} defview={:#x} lv={:#x}, tray={:#x} h={}, worker={:#x}, fg={:#x}, swp={:#x} rdw={:#x} spi={:#x} smto={:#x})",
						st.actual_w, st.actual_h, st.hwnd_progman, st.hwnd_defview, st.hwnd_listview,
						st.hwnd_tray, st.tb_h, st.hwnd_worker, st.hwnd_fg, swp, rdw, spi, smto
					));
				}
				self.finish_in_flight(cpu, hw, &saved);
				if self.pending.is_some() {
					self.arm_pending_after_in_flight(cpu, hw);
				}
				true
			}
		}
	}

	fn arm_hooks_if_mapped(&mut self, cpu: &Cpu, hw: &mut Hw) -> usize {
		let Some(target) = self.target.as_mut() else {
			return 0;
		};
		let mut newly_armed = 0;
		if !target.unmapped_hooks.is_empty() {
			let mut still_unmapped = Vec::new();
			let mut promoted = false;
			for (va, name, priority) in target.unmapped_hooks.drain(..) {
				let mut orig = [0u8; 3];
				if let Some(phys) = translate_3(cpu, &hw.ram, va) {
					if read_guest_virt(cpu, &hw.ram, va, &mut orig) {
						target.hooks.push(EntryHook {
							va,
							phys,
							orig,
							armed: false,
							name,
							priority,
						});
						promoted = true;
						continue;
					}
				}
				still_unmapped.push((va, name, priority));
			}
			target.unmapped_hooks = still_unmapped;
			if promoted {
				target.hooks.sort_by_key(|h| h.priority);
			}
		}
		for h in &mut target.hooks {
			if h.armed {
				// Check if page is still intact.
				if bytes_are(&hw.ram, &h.phys, &TRAP_ENTRY) {
					continue;
				}
				h.armed = false;
			}
			// Prefer current CR3 translation, falling back to the physical addresses captured
			// during discovery (which come from the desktop's page tables when discovered at CPL 0).
			let phys = translate_3(cpu, &hw.ram, h.va).unwrap_or(h.phys);
			if !bytes_are(&hw.ram, &phys, &h.orig) {
				continue;
			}
			h.phys = phys;
			write_phys_3(hw, &phys, &TRAP_ENTRY);
			h.armed = true;
			newly_armed += 1;
		}
		newly_armed
	}

	fn disarm_all_hooks(&mut self, hw: &mut Hw) {
		let Some(target) = self.target.as_mut() else {
			return;
		};
		for h in &mut target.hooks {
			if h.armed {
				if bytes_are(&hw.ram, &h.phys, &TRAP_ENTRY) {
					write_phys_3(hw, &h.phys, &h.orig);
				}
				h.armed = false;
			}
		}
	}

	fn disarm_ret(&mut self, hw: &mut Hw) {
		let Some(target) = self.target.as_mut() else {
			return;
		};
		if target.ret_armed {
			if bytes_are(&hw.ram, &target.ret_phys, &TRAP_RET) {
				write_phys_3(hw, &target.ret_phys, &target.ret_orig);
			}
			target.ret_armed = false;
		}
	}

	fn note(&mut self, msg: String) {
		if std::env::var_os("VIBEBOX_RESIZE_LOG").is_some() {
			eprintln!("[display-resize] {msg}");
		}
		if self.log.len() < 64 {
			self.log.push(msg);
		}
	}
}

/// Returns true when a Ring 3 trap should briefly defer to Explorer/Progman.
/// Never defers on Win95/98/Me (which lack an NT PEB) or when process name is unavailable.
fn should_defer_non_shell(is_win9x: bool, proc_lower: &str, polls: u32) -> bool {
	if is_win9x || proc_lower.is_empty() || polls > SHELL_PRIORITY_POLLS {
		return false;
	}
	!(proc_lower.ends_with("explorer.exe") || proc_lower.ends_with("progman.exe"))
}

fn is_shell_export_name(fname: &str, is_win9x: bool) -> bool {
	matches!(
		fname,
		"GetWindow"
			| "GetWindowRect"
			| "SetWindowPos"
			| "RedrawWindow"
			| "GetForegroundWindow"
			| "IsZoomed"
			| "IsWindowVisible"
	) || if is_win9x {
		matches!(
			fname,
			"FindWindowA"
				| "FindWindowExA"
				| "SendMessageTimeoutA"
				| "SendNotifyMessageA"
				| "PostMessageA"
				| "SystemParametersInfoA"
		)
	} else {
		matches!(
			fname,
			"FindWindowW"
				| "FindWindowExW"
				| "SendMessageTimeoutW"
				| "SendNotifyMessageW"
				| "PostMessageW"
				| "SystemParametersInfoW"
		)
	}
}

fn record_shell_export(shell: &mut User32ShellApi, fname: &str, fn_va: u64, is_win9x: bool) {
	match fname {
		"FindWindowW" if !is_win9x => shell.find_window_va = fn_va,
		"FindWindowA" if is_win9x => shell.find_window_va = fn_va,
		"FindWindowExW" if !is_win9x => shell.find_window_ex_va = fn_va,
		"FindWindowExA" if is_win9x => shell.find_window_ex_va = fn_va,
		"GetWindow" => shell.get_window_va = fn_va,
		"GetWindowRect" => shell.get_window_rect_va = fn_va,
		"SetWindowPos" => shell.set_window_pos_va = fn_va,
		"SendMessageTimeoutW" if !is_win9x => shell.send_msg_timeout_va = fn_va,
		"SendMessageTimeoutA" if is_win9x => shell.send_msg_timeout_va = fn_va,
		"SendNotifyMessageW" if !is_win9x => shell.send_notify_msg_va = fn_va,
		"SendNotifyMessageA" if is_win9x => shell.send_notify_msg_va = fn_va,
		"PostMessageW" if !is_win9x => shell.post_msg_va = fn_va,
		"PostMessageA" if is_win9x => shell.post_msg_va = fn_va,
		"RedrawWindow" => shell.redraw_window_va = fn_va,
		"GetForegroundWindow" => shell.get_foreground_va = fn_va,
		"IsZoomed" => shell.is_zoomed_va = fn_va,
		"IsWindowVisible" => shell.is_window_visible_va = fn_va,
		"SystemParametersInfoW" if !is_win9x => shell.system_params_info_va = fn_va,
		"SystemParametersInfoA" if is_win9x => shell.system_params_info_va = fn_va,
		_ => {}
	}
}

fn read_queried_wallpaper(cpu: &Cpu, ram: &Ram, str_va: u64) -> Option<String> {
	let mut first = [0u8; 2];
	if !read_guest_virt(cpu, ram, str_va, &mut first) || u16::from_le_bytes(first) == 0 {
		return None;
	}
	let mut raw_w = [0u8; 400];
	if !read_guest_virt(cpu, ram, str_va, &mut raw_w) {
		return None;
	}
	let mut units = Vec::with_capacity(200);
	for chunk in raw_w.chunks_exact(2) {
		let u = u16::from_le_bytes([chunk[0], chunk[1]]);
		if u == 0 {
			break;
		}
		units.push(u);
	}
	(!units.is_empty()).then(|| String::from_utf16_lossy(&units))
}

fn write_class_name(cpu: &Cpu, hw: &mut Hw, va: u64, name: &str, is_win9x: bool) -> bool {
	if is_win9x {
		let mut buf = Vec::with_capacity(name.len() + 1);
		buf.extend_from_slice(name.as_bytes());
		buf.push(0);
		write_guest_virt(cpu, hw, va, &buf)
	} else {
		let mut buf = Vec::with_capacity((name.len() + 1) * 2);
		for unit in name.encode_utf16() {
			buf.extend_from_slice(&unit.to_le_bytes());
		}
		buf.push(0);
		buf.push(0);
		write_guest_virt(cpu, hw, va, &buf)
	}
}

/// Sets up a Ring 3 Win32 call frame (32-bit stdcall or 64-bit MS x64) inside the already
/// validated scratch region below `orig_rsp` and redirects RIP to `func_va`.
fn dispatch_win32_call(cpu: &mut Cpu, hw: &mut Hw, saved: &SavedCall, func_va: u64, args: &[u64]) -> bool {
	if func_va == 0 || args.len() > 7 {
		return false;
	}
	if !is_range_writable(cpu, &hw.ram, saved.call_rsp, saved.frame_size) {
		return false;
	}
	if saved.is_64bit {
		let mut frame = [0u8; 64];
		frame[0..8].copy_from_slice(&saved.ret_va.to_le_bytes());
		for (idx, &arg) in args.iter().enumerate().skip(4) {
			let off = 40 + (idx - 4) * 8;
			frame[off..off + 8].copy_from_slice(&arg.to_le_bytes());
		}
		if !write_guest_virt(cpu, hw, saved.call_rsp, &frame) {
			return false;
		}
		cpu.gpr[RCX] = args.first().copied().unwrap_or(0);
		cpu.gpr[RDX] = args.get(1).copied().unwrap_or(0);
		cpu.gpr[R8] = args.get(2).copied().unwrap_or(0);
		cpu.gpr[R9] = args.get(3).copied().unwrap_or(0);
		cpu.gpr[RSP] = saved.call_rsp;
	} else {
		let nbytes = 4 + args.len() * 4;
		let mut frame = [0u8; 32];
		frame[0..4].copy_from_slice(&(saved.ret_va as u32).to_le_bytes());
		for (idx, &arg) in args.iter().enumerate() {
			let off = 4 + idx * 4;
			frame[off..off + 4].copy_from_slice(&(arg as u32).to_le_bytes());
		}
		if !write_guest_virt(cpu, hw, saved.call_rsp, &frame[..nbytes]) {
			return false;
		}
		if saved.use_stack_trampoline && !write_guest_virt(cpu, hw, saved.ret_va, &TRAP_RET) {
			return false;
		}
		cpu.gpr[RSP] = saved.call_rsp;
	}
	// Clear DF before calling into Win32 while keeping original interrupt/status flags.
	cpu.rflags = saved.rflags & !(1 << 10);
	cpu.rip = func_va;
	if std::env::var_os("VIBEBOX_RESIZE_LOG").is_some() {
		if let CallPhase::ShellRealign(ref st) = saved.phase {
			eprintln!(
				"[display-resize] shell step {:?} -> call {:#x} args={args:x?}",
				st.step, func_va
			);
		}
	}
	true
}

/// Advances the post-ChangeDisplaySettings shell/taskbar/desktop/foreground realignment state
/// machine and dispatches the next runnable USER32 call. Returns `false` when finished or aborted.
fn dispatch_shell_step(
	cpu: &mut Cpu,
	hw: &mut Hw,
	saved: &mut SavedCall,
	user32_base: u64,
	gpa_va: u64,
	shell: &User32ShellApi,
	saved_wallpaper: &mut Option<String>,
) -> bool {
	let is_win9x = saved.is_win9x;
	let rect_va = saved.rect_va();
	let str_va = saved.str_va();

	loop {
		let CallPhase::ShellRealign(ref mut st) = saved.phase else {
			return false;
		};
		let w = st.actual_w as u64;
		let h = st.actual_h as u64;
		let bpp = st.actual_bpp as u64;
		let lparam = ((h & 0xFFFF) << 16) | (w & 0xFFFF);
		// Always pass SWP_ASYNCWINDOWPOS | SWP_NOSENDCHANGING: even inside Explorer.EXE, the
		// hooked thread is often not the thread that owns Shell_TrayWnd / Progman / DefView /
		// ListView, and a synchronous cross-thread SetWindowPos or WM_WINDOWPOSCHANGING
		// handshake can deadlock or stall for >100M instructions.
		let swp_shell = SWP_NOZORDER
			| SWP_NOREDRAW
			| SWP_NOACTIVATE
			| SWP_SHOWWINDOW
			| SWP_NOSENDCHANGING
			| SWP_ASYNCWINDOWPOS;
		let rdw_shell = RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_FRAME;

		match st.step {
			ShellStep::ResolveSetWindowPos => {
				if shell.set_window_pos_va != 0 || gpa_va == 0 || user32_base == 0 {
					st.step = ShellStep::ResolveRedrawWindow;
					continue;
				}
				if !write_class_name(cpu, hw, str_va, "SetWindowPos", true) {
					return false;
				}
				return dispatch_win32_call(cpu, hw, saved, gpa_va, &[user32_base, str_va]);
			}
			ShellStep::ResolveRedrawWindow => {
				if shell.redraw_window_va != 0 || gpa_va == 0 || user32_base == 0 {
					st.step = ShellStep::ResolveSendMsgTimeout;
					continue;
				}
				if !write_class_name(cpu, hw, str_va, "RedrawWindow", true) {
					return false;
				}
				return dispatch_win32_call(cpu, hw, saved, gpa_va, &[user32_base, str_va]);
			}
			ShellStep::ResolveSendMsgTimeout => {
				if shell.send_msg_timeout_va != 0 || gpa_va == 0 || user32_base == 0 {
					st.step = ShellStep::ResolveSendNotifyMsg;
					continue;
				}
				let name = if is_win9x { "SendMessageTimeoutA" } else { "SendMessageTimeoutW" };
				if !write_class_name(cpu, hw, str_va, name, true) {
					return false;
				}
				return dispatch_win32_call(cpu, hw, saved, gpa_va, &[user32_base, str_va]);
			}
			ShellStep::ResolveSendNotifyMsg => {
				if shell.send_notify_msg_va != 0 || shell.send_msg_timeout_va != 0 || gpa_va == 0 || user32_base == 0 {
					st.step = ShellStep::ResolveSystemParamsInfo;
					continue;
				}
				let name = if is_win9x { "SendNotifyMessageA" } else { "SendNotifyMessageW" };
				if !write_class_name(cpu, hw, str_va, name, true) {
					return false;
				}
				return dispatch_win32_call(cpu, hw, saved, gpa_va, &[user32_base, str_va]);
			}
			ShellStep::ResolveSystemParamsInfo => {
				if shell.system_params_info_va != 0 || gpa_va == 0 || user32_base == 0 {
					st.step = ShellStep::FindTray;
					continue;
				}
				let name = if is_win9x { "SystemParametersInfoA" } else { "SystemParametersInfoW" };
				if !write_class_name(cpu, hw, str_va, name, true) {
					return false;
				}
				return dispatch_win32_call(cpu, hw, saved, gpa_va, &[user32_base, str_va]);
			}
			ShellStep::FindTray => {
				if shell.find_window_va == 0 {
					st.step = ShellStep::SetWorkArea;
					continue;
				}
				if !write_class_name(cpu, hw, str_va, "Shell_TrayWnd", is_win9x) {
					return false;
				}
				return dispatch_win32_call(cpu, hw, saved, shell.find_window_va, &[str_va, 0]);
			}
			ShellStep::RectTray => {
				if shell.get_window_rect_va == 0 {
					st.tb_h = 30;
					st.step = ShellStep::SetWorkArea;
					continue;
				}
				let hwnd = st.hwnd_tray;
				return dispatch_win32_call(cpu, hw, saved, shell.get_window_rect_va, &[hwnd, rect_va]);
			}
			ShellStep::SetWorkArea => {
				if shell.system_params_info_va == 0 {
					st.step = if st.hwnd_tray != 0 { ShellStep::PosTray } else { ShellStep::FindProgman };
					continue;
				}
				let vis_h = if st.tb_vis_h > 0 { st.tb_vis_h } else { st.tb_h }.clamp(24, 64) as u64;
				let work_h = if st.hwnd_tray != 0 { h.saturating_sub(vis_h) } else { h };
				let mut rect = [0u8; 16];
				rect[0..4].copy_from_slice(&0i32.to_le_bytes());
				rect[4..8].copy_from_slice(&0i32.to_le_bytes());
				rect[8..12].copy_from_slice(&(w as i32).to_le_bytes());
				rect[12..16].copy_from_slice(&(work_h as i32).to_le_bytes());
				if !write_guest_virt(cpu, hw, rect_va, &rect) {
					st.step = if st.hwnd_tray != 0 { ShellStep::PosTray } else { ShellStep::FindProgman };
					continue;
				}
				return dispatch_win32_call(
					cpu,
					hw,
					saved,
					shell.system_params_info_va,
					&[SPI_SETWORKAREA, 0, rect_va, 0],
				);
			}
			ShellStep::NotifyTray => {
				let hwnd = st.hwnd_tray;
				let nva = shell.notify_va();
				if nva != 0 {
					return dispatch_win32_call(cpu, hw, saved, nva, &[hwnd, WM_DISPLAYCHANGE, bpp, lparam]);
				}
				if shell.send_msg_timeout_va != 0 {
					return dispatch_win32_call(
						cpu,
						hw,
						saved,
						shell.send_msg_timeout_va,
						&[hwnd, WM_DISPLAYCHANGE, bpp, lparam, SMTO_ABORTIFHUNG, SMTO_TIMEOUT_MS, rect_va],
					);
				}
				st.step = ShellStep::FindProgman;
				continue;
			}
			ShellStep::PosTray => {
				if shell.set_window_pos_va == 0 {
					st.step = ShellStep::FindProgman;
					continue;
				}
				let (tb_x, tb_y, tb_w, tb_h, _) = tray_rect_geometry(
					st.tb_left,
					st.tb_top,
					st.tb_right,
					st.tb_bottom,
					saved.prev_xres,
					saved.prev_yres,
					st.actual_w,
					st.actual_h,
				);
				let hwnd = st.hwnd_tray;
				let is_xp = !saved.is_64bit && matches!(user32_base, 0x7E41_0000 | 0x77D4_0000);
				// On XP, discard stale cached bits (SWP_NOCOPYBITS) and drop SWP_NOREDRAW so
				// Shell_TrayWnd and TrayNotifyWnd repaint instead of keeping stale pixels.
				let swp_tray = if is_xp {
					SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_NOCOPYBITS | SWP_ASYNCWINDOWPOS
				} else {
					SWP_NOACTIVATE | SWP_NOREDRAW | SWP_SHOWWINDOW | SWP_FRAMECHANGED | SWP_ASYNCWINDOWPOS
				};
				return dispatch_win32_call(
					cpu,
					hw,
					saved,
					shell.set_window_pos_va,
					&[hwnd, HWND_TOPMOST, tb_x, tb_y, tb_w, tb_h as u64, swp_tray],
				);
			}
			ShellStep::FindProgman => {
				if shell.find_window_va == 0 {
					st.step = ShellStep::GetForeground;
					continue;
				}
				if !write_class_name(cpu, hw, str_va, "Progman", is_win9x) {
					return false;
				}
				return dispatch_win32_call(cpu, hw, saved, shell.find_window_va, &[str_va, 0]);
			}
			ShellStep::PosProgman => {
				if shell.set_window_pos_va == 0 {
					st.step = ShellStep::NotifyProgman;
					continue;
				}
				let hwnd = st.hwnd_progman;
				return dispatch_win32_call(
					cpu,
					hw,
					saved,
					shell.set_window_pos_va,
					&[hwnd, 0, 0, 0, w, h, swp_shell],
				);
			}
			ShellStep::NotifyProgman => {
				let hwnd = st.hwnd_progman;
				let nva = shell.notify_va();
				if nva != 0 {
					return dispatch_win32_call(cpu, hw, saved, nva, &[hwnd, WM_DISPLAYCHANGE, bpp, lparam]);
				}
				if shell.send_msg_timeout_va != 0 {
					return dispatch_win32_call(
						cpu,
						hw,
						saved,
						shell.send_msg_timeout_va,
						&[hwnd, WM_DISPLAYCHANGE, bpp, lparam, SMTO_ABORTIFHUNG, SMTO_TIMEOUT_MS, rect_va],
					);
				}
				st.step = ShellStep::GetDefView;
				continue;
			}
			ShellStep::GetDefView => {
				if shell.get_window_va == 0 {
					st.step = ShellStep::FindWorkerW;
					continue;
				}
				let hwnd = st.hwnd_progman;
				return dispatch_win32_call(cpu, hw, saved, shell.get_window_va, &[hwnd, GW_CHILD]);
			}
			ShellStep::PosDefView => {
				if shell.set_window_pos_va == 0 {
					st.step = ShellStep::GetListView;
					continue;
				}
				let hwnd = st.hwnd_defview;
				return dispatch_win32_call(
					cpu,
					hw,
					saved,
					shell.set_window_pos_va,
					&[hwnd, 0, 0, 0, w, h, swp_shell],
				);
			}
			ShellStep::GetListView => {
				if shell.get_window_va == 0 {
					st.step = ShellStep::FindWorkerW;
					continue;
				}
				let hwnd = st.hwnd_defview;
				return dispatch_win32_call(cpu, hw, saved, shell.get_window_va, &[hwnd, GW_CHILD]);
			}
			ShellStep::PosListView => {
				if shell.set_window_pos_va == 0 {
					st.step = ShellStep::ArrangeListView;
					continue;
				}
				let vis_h = if st.tb_vis_h > 0 { st.tb_vis_h } else { st.tb_h }.clamp(24, 64) as u64;
				let work_h = if st.hwnd_tray != 0 { h.saturating_sub(vis_h) } else { h };
				let hwnd = st.hwnd_listview;
				return dispatch_win32_call(
					cpu,
					hw,
					saved,
					shell.set_window_pos_va,
					&[hwnd, 0, 0, 0, w, work_h, swp_shell],
				);
			}
			ShellStep::ArrangeListView => {
				let hwnd = st.hwnd_listview;
				if hwnd == 0 {
					st.step = ShellStep::FindWorkerW;
					continue;
				}
				let nva = shell.notify_va();
				if nva != 0 {
					return dispatch_win32_call(cpu, hw, saved, nva, &[hwnd, LVM_ARRANGE, 0, 0]);
				}
				if shell.send_msg_timeout_va != 0 {
					return dispatch_win32_call(
						cpu,
						hw,
						saved,
						shell.send_msg_timeout_va,
						&[hwnd, LVM_ARRANGE, 0, 0, SMTO_ABORTIFHUNG, SMTO_TIMEOUT_MS, rect_va],
					);
				}
				st.step = ShellStep::FindWorkerW;
				continue;
			}
			ShellStep::FindWorkerW => {
				if shell.find_window_va == 0 || shell.set_window_pos_va == 0 {
					st.step = ShellStep::GetForeground;
					continue;
				}
				if !write_class_name(cpu, hw, str_va, "WorkerW", is_win9x) {
					return false;
				}
				return dispatch_win32_call(cpu, hw, saved, shell.find_window_va, &[str_va, 0]);
			}
			ShellStep::CheckWorkerVisible => {
				if st.hwnd_worker == 0 || shell.set_window_pos_va == 0 {
					st.step = ShellStep::GetForeground;
					continue;
				}
				if shell.is_window_visible_va == 0 {
					st.step = ShellStep::PosWorkerW;
					continue;
				}
				let hwnd = st.hwnd_worker;
				return dispatch_win32_call(cpu, hw, saved, shell.is_window_visible_va, &[hwnd]);
			}
			ShellStep::PosWorkerW => {
				if st.hwnd_worker == 0 || shell.set_window_pos_va == 0 {
					st.step = ShellStep::GetForeground;
					continue;
				}
				let hwnd = st.hwnd_worker;
				let flags = SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_NOSENDCHANGING | SWP_ASYNCWINDOWPOS;
				return dispatch_win32_call(cpu, hw, saved, shell.set_window_pos_va, &[hwnd, 0, 0, 0, w, h, flags]);
			}
			ShellStep::GetForeground => {
				if shell.get_foreground_va == 0 || shell.is_zoomed_va == 0 || shell.set_window_pos_va == 0 {
					st.step = ShellStep::QueryWallpaper;
					continue;
				}
				return dispatch_win32_call(cpu, hw, saved, shell.get_foreground_va, &[]);
			}
			ShellStep::CheckFgZoomed => {
				let hwnd = st.hwnd_fg;
				return dispatch_win32_call(cpu, hw, saved, shell.is_zoomed_va, &[hwnd]);
			}
			ShellStep::PosFg => {
				let vis_h = if st.tb_vis_h > 0 { st.tb_vis_h } else { st.tb_h }.clamp(24, 64) as u64;
				let work_h = if st.hwnd_tray != 0 { h.saturating_sub(vis_h) } else { h };
				let hwnd = st.hwnd_fg;
				let flags = SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_NOSENDCHANGING | SWP_ASYNCWINDOWPOS;
				return dispatch_win32_call(
					cpu,
					hw,
					saved,
					shell.set_window_pos_va,
					&[hwnd, 0, 0, 0, w, work_h, flags],
				);
			}
			ShellStep::QueryWallpaper => {
				// Skip XP ClearWallpaper/RestoreWallpaper reload: Bliss.bmp RestoreWallpaper fails
				// (ret=0) on 1024x768 and times out (253 ms / 3.69M insns) on 1280x720.
				let skip_wp = is_win9x || is_reactos_or_vista_plus(user32_base, saved.is_64bit) || matches!(user32_base, 0x7E41_0000 | 0x77D4_0000);
				if skip_wp || shell.system_params_info_va == 0 {
					st.step = ShellStep::RedrawAfterWallpaper;
					continue;
				}
				const SPI_GETDESKWALLPAPER: u64 = 0x0073;
				const MAX_CHARS: u64 = 200;
				let _ = write_guest_virt(cpu, hw, str_va, &[0u8, 0u8]);
				return dispatch_win32_call(
					cpu,
					hw,
					saved,
					shell.system_params_info_va,
					&[SPI_GETDESKWALLPAPER, MAX_CHARS, str_va, 0],
				);
			}
			ShellStep::ClearWallpaper => {
				// Windows XP's xxxSetDeskWallpaper short-circuits when the new path equals the
				// current path, leaving the solid background color after resize. Skip on Win9x,
				// ReactOS (stalls 1-2.5s reloading BMP from disk), and Vista+ (native DWM scaling).
				let skip_wp = is_win9x || is_reactos_or_vista_plus(user32_base, saved.is_64bit);
				if skip_wp || shell.system_params_info_va == 0 {
					st.step = ShellStep::RedrawAfterWallpaper;
					continue;
				}
				if saved_wallpaper.is_none() {
					st.step = if st.hwnd_tray != 0 || st.hwnd_progman != 0 { ShellStep::RedrawTray } else { ShellStep::Done };
					continue;
				}
				const SPI_SETDESKWALLPAPER: u64 = 0x0014;
				if resize_log_enabled() {
					eprintln!("[display-resize] ClearWallpaper target={saved_wallpaper:?}");
				}
				let _ = write_guest_virt(cpu, hw, str_va, &[0u8, 0u8]);
				return dispatch_win32_call(
					cpu,
					hw,
					saved,
					shell.system_params_info_va,
					&[SPI_SETDESKWALLPAPER, 0, str_va, 0],
				);
			}
			ShellStep::RestoreWallpaper => {
				// Re-apply the queried wallpaper path with fWinIni = 0 so win32k reloads and
				// stretches the bitmap in-kernel without stalling on a synchronous
				// WM_SETTINGCHANGE broadcast across every window. Skip on Win9x/ReactOS/Vista+.
				let skip_wp = is_win9x || is_reactos_or_vista_plus(user32_base, saved.is_64bit);
				if skip_wp || shell.system_params_info_va == 0 {
					st.step = ShellStep::RedrawAfterWallpaper;
					continue;
				}
				let Some(path) = saved_wallpaper.as_deref() else {
					st.step = ShellStep::RedrawAfterWallpaper;
					continue;
				};
				const SPI_SETDESKWALLPAPER: u64 = 0x0014;
				let _ = write_class_name(cpu, hw, str_va, path, false);
				return dispatch_win32_call(
					cpu,
					hw,
					saved,
					shell.system_params_info_va,
					&[SPI_SETDESKWALLPAPER, 0, str_va, 0],
				);
			}
			ShellStep::RedrawAfterWallpaper => {
				if shell.redraw_window_va == 0 {
					st.step = ShellStep::Done;
					return false;
				}
				let is_xp = !saved.is_64bit && matches!(user32_base, 0x7E41_0000 | 0x77D4_0000);
				// On XP, flush WM_ERASEBKGND synchronously (RDW_ERASENOW) so SysListView32's
				// old client rect never lingers as a 90-95% black rectangle after mode switch.
				// Keep RDW_UPDATENOW off on hwnd=0 to avoid stalling on all children or tiny10.
				let rdw_flags = if is_xp { rdw_shell | RDW_ERASENOW } else { rdw_shell };
				return dispatch_win32_call(
					cpu,
					hw,
					saved,
					shell.redraw_window_va,
					&[0, 0, 0, rdw_flags],
				);
			}
			ShellStep::FindTrayNotify => {
				// Do not post synthetic WM_THEMECHANGED on XP: it causes CTray, ReBarWindow32,
				// TrayNotifyWnd, and TrayClockWClass to tear down their Luna theme handles and
				// erase to COLOR_3DFACE (#ECE9D8) beige with classic black text.
				let is_xp = !saved.is_64bit && matches!(user32_base, 0x7E41_0000 | 0x77D4_0000);
				if !is_xp || st.hwnd_tray == 0 || shell.find_window_ex_va == 0 {
					st.step = ShellStep::RedrawTray;
					continue;
				}
				if !write_class_name(cpu, hw, str_va, "TrayNotifyWnd", is_win9x) {
					st.step = ShellStep::RedrawTray;
					continue;
				}
				let hwnd_tray = st.hwnd_tray;
				return dispatch_win32_call(cpu, hw, saved, shell.find_window_ex_va, &[hwnd_tray, 0, str_va, 0]);
			}
			ShellStep::RedrawTrayNotify => {
				if st.hwnd_tray_notify == 0 || shell.redraw_window_va == 0 {
					st.step = ShellStep::FindTrayClock;
					continue;
				}
				let hwnd = st.hwnd_tray_notify;
				return dispatch_win32_call(cpu, hw, saved, shell.redraw_window_va, &[hwnd, 0, 0, rdw_shell]);
			}
			ShellStep::FindTrayClock => {
				if st.hwnd_tray_notify == 0 || shell.find_window_ex_va == 0 {
					st.step = ShellStep::FindReBar;
					continue;
				}
				if !write_class_name(cpu, hw, str_va, "TrayClockWClass", is_win9x) {
					st.step = ShellStep::FindReBar;
					continue;
				}
				let hwnd_notify = st.hwnd_tray_notify;
				return dispatch_win32_call(cpu, hw, saved, shell.find_window_ex_va, &[hwnd_notify, 0, str_va, 0]);
			}
			ShellStep::RedrawTrayClock => {
				if st.hwnd_tray_clock == 0 || shell.redraw_window_va == 0 {
					st.step = ShellStep::FindReBar;
					continue;
				}
				let hwnd = st.hwnd_tray_clock;
				return dispatch_win32_call(cpu, hw, saved, shell.redraw_window_va, &[hwnd, 0, 0, rdw_shell]);
			}
			ShellStep::FindReBar => {
				if st.hwnd_tray == 0 || shell.find_window_ex_va == 0 {
					st.step = ShellStep::RedrawTray;
					continue;
				}
				if !write_class_name(cpu, hw, str_va, "ReBarWindow32", is_win9x) {
					st.step = ShellStep::RedrawTray;
					continue;
				}
				let hwnd_tray = st.hwnd_tray;
				return dispatch_win32_call(cpu, hw, saved, shell.find_window_ex_va, &[hwnd_tray, 0, str_va, 0]);
			}
			ShellStep::RedrawReBar => {
				if st.hwnd_rebar == 0 || shell.redraw_window_va == 0 {
					st.step = ShellStep::RedrawTray;
					continue;
				}
				let hwnd = st.hwnd_rebar;
				return dispatch_win32_call(cpu, hw, saved, shell.redraw_window_va, &[hwnd, 0, 0, rdw_shell]);
			}
			ShellStep::RedrawTray => {
				let target_hwnd = if st.hwnd_tray != 0 { st.hwnd_tray } else { st.hwnd_progman };
				if shell.redraw_window_va == 0 || target_hwnd == 0 {
					st.step = ShellStep::Done;
					return false;
				}
				let is_xp = !saved.is_64bit && matches!(user32_base, 0x7E41_0000 | 0x77D4_0000);
				let rdw_tray = if is_xp && st.hwnd_tray != 0 {
					// Same-thread Explorer.EXE CTray repaint (bounded by SHELL_STEP_TIMEOUT_MS).
					rdw_shell | RDW_ERASENOW | RDW_UPDATENOW
				} else {
					rdw_shell
				};
				return dispatch_win32_call(
					cpu,
					hw,
					saved,
					shell.redraw_window_va,
					&[target_hwnd, 0, 0, rdw_tray],
				);
			}
			ShellStep::Done => return false,
		}
	}
}

/// Computes Shell_TrayWnd destination `(x, y, w, h, vis_h)` from its current window rect,
/// preserving any 1..=8 px off-screen WS_THICKFRAME overhang without miscomputing `vis_h` when
/// the shell already moved the taskbar to `actual_h` before RectTray ran.
fn tray_rect_geometry(
	left: i32,
	top: i32,
	right: i32,
	bottom: i32,
	prev_w: u32,
	prev_h: u32,
	actual_w: u32,
	actual_h: u32,
) -> (u64, u64, u64, u32, u32) {
	let raw_h = bottom.saturating_sub(top);
	let tb_h = if raw_h > 0 { (raw_h as u32).clamp(24, 64) } else { 30 };
	let pw = prev_w as i32;
	let ph = prev_h as i32;
	let aw = actual_w as i32;
	let ah = actual_h as i32;
	let over_l = if left < 0 && left >= -8 { (-left) as u64 } else { 0 };
	let over_r = if aw > 0 && right > aw && right - aw <= 8 {
		(right - aw) as u64
	} else if pw > 0 && right > pw && right - pw <= 8 {
		(right - pw) as u64
	} else {
		0
	};
	let over_b = if ah > 0 && bottom > ah && bottom - ah <= 8 {
		(bottom - ah) as u64
	} else if ph > 0 && bottom > ph && bottom - ph <= 8 {
		(bottom - ph) as u64
	} else {
		0
	};
	let tb_vis_h = if raw_h > 0 {
		raw_h.saturating_sub(over_b as i32).clamp(24, 64) as u32
	} else {
		tb_h
	};
	let tb_x = (-(over_l as i64)) as u64;
	let tb_w = (actual_w as u64).saturating_add(over_l).saturating_add(over_r);
	let tb_y = (actual_h as u64).saturating_add(over_b).saturating_sub(tb_h as u64);
	(tb_x, tb_y, tb_w, tb_h, tb_vis_h)
}

/// Builds a ranked fallback list of standard VBE modes that fit within `(w, h)`,
/// ordered from largest pixel area to smallest (never overflowing the viewport).
/// If `(w, h)` is smaller than 640x480, falls back to `(640, 480)`.
fn fallback_modes_for(w: u32, h: u32) -> Vec<(u32, u32)> {
	let mut fitting: Vec<(u32, u32)> = FALLBACK_MODES
		.iter()
		.copied()
		.filter(|&(mw, mh)| mw <= w && mh <= h && !(mw == w && mh == h))
		.collect();
	fitting.sort_by(|&(aw, ah), &(bw, bh)| {
		let area_a = (aw as u64) * (ah as u64);
		let area_b = (bw as u64) * (bh as u64);
		let dist_a = aw.abs_diff(w) as u64 + ah.abs_diff(h) as u64;
		let dist_b = bw.abs_diff(w) as u64 + bh.abs_diff(h) as u64;
		area_b.cmp(&area_a).then_with(|| dist_a.cmp(&dist_b))
	});
	if fitting.is_empty() && !(w == 640 && h == 480) {
		fitting.push((640, 480));
	}
	fitting
}

const FRAMEBUF_UTF16: [u8; 18] = [
	b'f', 0, b'r', 0, b'a', 0, b'm', 0, b'e', 0, b'b', 0, b'u', 0, b'f', 0, 0, 0,
];
const DEVMODEW_SIZE: u64 = 220;
const VGAPNP_MODE_SIZE: u64 = 0x3C;
const VBE_LFB_DYNAMIC_16BPP: u16 = VBE_DYNAMIC_MODE_16BPP | 0x4000;
const VBE_LFB_DYNAMIC_32BPP: u16 = VBE_DYNAMIC_MODE_32BPP | 0x4000;
const VBE_LFB_DYNAMIC_32BPP_ALT: u16 = VBE_DYNAMIC_MODE_32BPP_ALT | 0x4000;
const DYNAMIC_MODE_SCAN_CAP: usize = MAX_PHYS_SCAN_RAM;

fn read_phys_u16(ram: &Ram, pa: u64) -> Option<u16> {
	let mut b = [0u8; 2];
	ram.read_phys(pa, &mut b).then(|| u16::from_le_bytes(b))
}

/// Validates a 60-byte `vgapnp.sys` / `vga.sys` `VIDEOMODE` entry at `pa` for dynamic VBE mode
/// `0x4160` (16bpp) or `0x4161` (32bpp).
fn is_vgapnp_dynamic_entry(ram: &Ram, pa: u64, mode: u16, lfb_base: u32) -> bool {
	if pa < 0x10_0000 || !ram.contains_range(pa, VGAPNP_MODE_SIZE as usize) {
		return false;
	}
	let expected_bpp: u16 = match mode {
		VBE_LFB_DYNAMIC_16BPP => 16,
		VBE_LFB_DYNAMIC_32BPP => 32,
		_ => return false,
	};
	let Some(ax) = read_phys_u16(ram, pa + 0x24) else { return false };
	let Some(bx) = read_phys_u16(ram, pa + 0x26) else { return false };
	if ax != 0x4F02 || bx != mode {
		return false;
	}
	let Some(lfb) = read_phys_u32(ram, pa + 0x28) else { return false };
	if lfb != lfb_base && lfb != crate::svga::LFB_BASE_DEFAULT {
		return false;
	}
	let Some(planes) = read_phys_u16(ram, pa + 0x0A) else { return false };
	let Some(bpp) = read_phys_u16(ram, pa + 0x0C) else { return false };
	if planes != 1 || bpp != expected_bpp {
		return false;
	}
	let Some(w) = read_phys_u16(ram, pa + 0x12) else { return false };
	let Some(h) = read_phys_u16(ram, pa + 0x14) else { return false };
	let Some(stride) = read_phys_u32(ram, pa + 0x18) else { return false };
	let Some(bitmap_w) = read_phys_u32(ram, pa + 0x38) else { return false };
	let w32 = w as u32;
	let h32 = h as u32;
	(320..=4096).contains(&w32)
		&& (200..=4096).contains(&h32)
		&& stride == w32 * (expected_bpp as u32 / 8)
		&& bitmap_w == w32
}

/// Validates a 220-byte `win32k.sys` cached `DEVMODEW` entry for `"framebuf"` at `pa`.
fn is_framebuf_devmode(ram: &Ram, pa: u64, expected_bpp: Option<u32>) -> bool {
	if pa < 0x10_0000 || !ram.contains_range(pa, DEVMODEW_SIZE as usize) {
		return false;
	}
	let mut name = [0u8; 18];
	if !ram.read_phys(pa, &mut name) || name != FRAMEBUF_UTF16 {
		return false;
	}
	let Some(dm_size) = read_phys_u16(ram, pa + 68) else { return false };
	if dm_size != DEVMODEW_SIZE as u16 {
		return false;
	}
	let Some(fields) = read_phys_u32(ram, pa + 72) else { return false };
	if (fields & (DM_PELSWIDTH | DM_PELSHEIGHT)) != (DM_PELSWIDTH | DM_PELSHEIGHT) {
		return false;
	}
	let Some(bpp) = read_phys_u32(ram, pa + 168) else { return false };
	if let Some(exp) = expected_bpp {
		if bpp != exp {
			return false;
		}
	} else if bpp != 16 && bpp != 32 {
		return false;
	}
	let Some(w) = read_phys_u32(ram, pa + 172) else { return false };
	let Some(h) = read_phys_u32(ram, pa + 176) else { return false };
	(320..=4096).contains(&w) && (200..=4096).contains(&h)
}

/// Validates a `VIDEO_MODE_INFORMATION` entry (`Length = 0x74` or `0x50`) at `pa`.
fn is_vmi_entry(ram: &Ram, pa: u64, expected_len: u32, expected_bpp: Option<u32>) -> bool {
	if (expected_len != 0x74 && expected_len != 0x50)
		|| pa < 0x10_0000
		|| !ram.contains_range(pa, expected_len as usize)
	{
		return false;
	}
	let Some(len) = read_phys_u32(ram, pa) else { return false };
	if len != expected_len {
		return false;
	}
	let Some(w) = read_phys_u32(ram, pa + 0x08) else { return false };
	let Some(h) = read_phys_u32(ram, pa + 0x0C) else { return false };
	let Some(stride) = read_phys_u32(ram, pa + 0x10) else { return false };
	let Some(planes) = read_phys_u32(ram, pa + 0x14) else { return false };
	let Some(bpp) = read_phys_u32(ram, pa + 0x18) else { return false };
	if planes != 1 || !(320..=4096).contains(&w) || !(200..=4096).contains(&h) {
		return false;
	}
	if let Some(exp) = expected_bpp {
		if bpp != exp {
			return false;
		}
	} else if bpp != 16 && bpp != 32 {
		return false;
	}
	if stride != w * (bpp / 8) {
		return false;
	}
	let Some(rmask) = read_phys_u32(ram, pa + 0x34) else { return false };
	let Some(gmask) = read_phys_u32(ram, pa + 0x38) else { return false };
	let Some(bmask) = read_phys_u32(ram, pa + 0x3C) else { return false };
	match bpp {
		32 => rmask == 0x00FF_0000 && gmask == 0x0000_FF00 && bmask == 0x0000_00FF,
		16 => rmask == 0x0000_F800 && gmask == 0x0000_07E0 && bmask == 0x0000_001F,
		_ => false,
	}
}

/// Returns true if every byte in `page` is zero, scanning in 8-byte chunks.
#[inline]
fn is_zero_page(page: &[u8]) -> bool {
	let mut chunks = page.chunks_exact(8);
	chunks.all(|c| u64::from_ne_bytes(c.try_into().unwrap()) == 0)
		&& chunks.remainder().iter().all(|&b| b == 0)
}

/// Scans physical RAM once for kernel-cached dynamic VBE mode entries (`vgapnp.sys` `VIDEOMODE`,
/// `win32k.sys` `"framebuf"` `DEVMODEW`, and `vbemp.sys` `VIDEO_MODE_INFORMATION`).
#[cfg_attr(not(test), allow(dead_code))]
fn scan_guest_dynamic_modes(ram: &Ram, lfb_base: u32) -> DynamicModeCache {
	scan_guest_dynamic_modes_with_opts(ram, lfb_base, false)
}

/// Variant of `scan_guest_dynamic_modes` that skips the NT 4.0 `NT4_MODE_NUMS` fallback scan on
/// Vista+, x64, and ReactOS guests where it cannot match.
fn scan_guest_dynamic_modes_with_opts(ram: &Ram, lfb_base: u32, skip_nt4: bool) -> DynamicModeCache {
	let mut cache = DynamicModeCache::default();
	let scan_end = ram.len().min(DYNAMIC_MODE_SCAN_CAP);
	if scan_end <= 0x10_0000 + 4 {
		cache.scanned_once = true;
		return cache;
	}

	let sig_16 = ((VBE_LFB_DYNAMIC_16BPP as u32) << 16) | 0x4F02;
	let sig_32 = ((VBE_LFB_DYNAMIC_32BPP as u32) << 16) | 0x4F02;
	const FRAMEBUF_PREFIX: u32 = 0x0072_0066; // "fr" in UTF-16LE

	let raw: &[u8] = &ram[..scan_end];
	let mut page_start = 0x10_0000usize;
	while page_start + 4 <= scan_end {
		let page_end = (page_start + 0x1000).min(scan_end);
		if !is_zero_page(&raw[page_start..page_end]) {
			let mut pa = page_start;
			while pa + 4 <= page_end {
				let word = u32::from_le_bytes(raw[pa..pa + 4].try_into().unwrap());
				if word == sig_16 || word == sig_32 {
					let mode = (word >> 16) as u16;
					if let Some(base) = pa.checked_sub(0x24) {
						let base_pa = base as u64;
						if is_vgapnp_dynamic_entry(ram, base_pa, mode, lfb_base)
							&& !cache.vgapnp_modes.contains(&(base_pa, mode))
						{
							cache.vgapnp_modes.push((base_pa, mode));
						}
					}
				} else if word == FRAMEBUF_PREFIX {
					let base_pa = pa as u64;
					// Anchor on the last fixed VBE mode (0x0152: 2560x1440x32); the dynamic 16bpp and
					// 32bpp entries (0x0160 / 0x0161) immediately follow at +0xDC and +2*0xDC.
					if is_framebuf_devmode(ram, base_pa, Some(32))
						&& read_phys_u32(ram, base_pa + 172) == Some(2560)
						&& read_phys_u32(ram, base_pa + 176) == Some(1440)
					{
						for step in 1..=2u64 {
							let cand = base_pa + step * DEVMODEW_SIZE;
							if is_framebuf_devmode(ram, cand, None) {
								if let Some(bpp) = read_phys_u32(ram, cand + 168) {
									if !cache.win32k_devmodes.contains(&(cand, bpp)) {
										cache.win32k_devmodes.push((cand, bpp));
									}
								}
							}
						}
					}
				} else if (word == 0x74 || word == 0x50) && pa + 0x1C <= raw.len() {
					let w = u32::from_le_bytes(raw[pa + 0x08..pa + 0x0C].try_into().unwrap());
					let h = u32::from_le_bytes(raw[pa + 0x0C..pa + 0x10].try_into().unwrap());
					let planes = u32::from_le_bytes(raw[pa + 0x14..pa + 0x18].try_into().unwrap());
					let bpp = u32::from_le_bytes(raw[pa + 0x18..pa + 0x1C].try_into().unwrap());
					if planes == 1
						&& (320..=4096).contains(&w)
						&& (200..=2160).contains(&h)
						&& matches!(bpp, 8 | 16 | 24 | 32)
					{
						let base_pa = pa as u64;
						if is_vmi_entry(ram, base_pa, word, None) {
							let mode_idx = read_phys_u32(ram, base_pa + 0x04).unwrap_or(0);
							let low_mode = (mode_idx & 0x0FFF) as u16;
							if low_mode == VBE_DYNAMIC_MODE_16BPP || low_mode == VBE_DYNAMIC_MODE_32BPP {
								if !cache.vmi_entries.contains(&(base_pa, word, bpp)) {
									cache.vmi_entries.push((base_pa, word, bpp));
								}
							} else if w == 2560 && h == 1440 && bpp == 32 {
								for step in 1..=2u64 {
									let cand = base_pa + step * (word as u64);
									if is_vmi_entry(ram, cand, word, None) {
										if let Some(cbpp) = read_phys_u32(ram, cand + 0x18) {
											if !cache.vmi_entries.contains(&(cand, word, cbpp)) {
												cache.vmi_entries.push((cand, word, cbpp));
											}
										}
									}
								}
							}
						}
					}
				}
				pa += 4;
			}
		}
		page_start = page_end;
	}
	// Fallback scan for BearWindows `vbemp.sys` (NT 4.0) packed 255-byte `VBE_MODEINFO` array
	// when the snapshot's VBE BIOS predates dynamic modes 0x0160/0x0161: locate the 12-entry
	// `ModeNumbers` table (`0x4101..0x4142`) and the matching 32bpp `VBE_MODEINFO` triple
	// (`640x480x32`, `800x600x32`, `1024x768x32` spaced 0xFF bytes apart) and repurpose the
	// `0x4140` slot as dynamic mode `0x4161`.
	if cache.is_empty() && !skip_nt4 {
		const NT4_MODE_NUMS: [u8; 24] = [
			0x01, 0x41, 0x03, 0x41, 0x05, 0x41, 0x11, 0x41, 0x12, 0x41, 0x14, 0x41,
			0x15, 0x41, 0x17, 0x41, 0x18, 0x41, 0x40, 0x41, 0x41, 0x41, 0x42, 0x41,
		];
		let mut mode_num_pa: Option<u64> = None;
		let mn_limit = scan_end.saturating_sub(NT4_MODE_NUMS.len() - 1);
		let mut p_page = 0x10_0000usize;
		'mn_search: while p_page < mn_limit {
			let p_end = (p_page + 0x1000).min(scan_end);
			if !is_zero_page(&raw[p_page..p_end]) {
				let search_end = p_end.min(mn_limit);
				let mut p = p_page;
				while p < search_end {
					if raw[p..p + 24] == NT4_MODE_NUMS {
						mode_num_pa = Some((p + 18) as u64); // slot 9: 0x4140
						break 'mn_search;
					}
					p += 2;
				}
			}
			p_page = p_end;
		}
		if let Some(mn_pa) = mode_num_pa {
			let lfb_bytes = lfb_base.to_le_bytes();
			let pos_min = 0x10_0000usize + 0x28;
			let pos_limit = scan_end.saturating_sub(3 + 0x1FE);
			let mut q_page = 0x10_0000usize;
			'lfb_search: while q_page < scan_end {
				let q_end = (q_page + 0x1000).min(scan_end);
				if !is_zero_page(&raw[q_page..q_end]) {
					// Step back 3 bytes so a cross-page pattern whose leading bytes are zero
					// (such as 0xE000_0000 in LE) is still matched when this page holds its tail.
					let start_pos = q_page.saturating_sub(3).max(pos_min);
					let end_pos = q_end.min(pos_limit);
					let mut pos = start_pos;
					while pos < end_pos {
						if raw[pos..pos + 4] == lfb_bytes {
							let base0 = (pos - 0x28) as u64;
							if is_vbemp_nt4_modeinfo(ram, base0, lfb_base)
								&& is_vbemp_nt4_modeinfo(ram, base0 + 0xFF, lfb_base)
								&& is_vbemp_nt4_modeinfo(ram, base0 + 0x1FE, lfb_base)
								&& read_phys_u16(ram, base0 + 0x12) == Some(640)
								&& read_phys_u16(ram, base0 + 0x14) == Some(480)
								&& read_phys_u16(ram, base0 + 0xFF + 0x12) == Some(800)
								&& read_phys_u16(ram, base0 + 0xFF + 0x14) == Some(600)
								&& read_phys_u16(ram, base0 + 0x1FE + 0x12) == Some(1024)
								&& read_phys_u16(ram, base0 + 0x1FE + 0x14) == Some(768)
							{
								cache.vbemp_nt4_pair = Some([(base0, mn_pa), (base0 + 0xFF, mn_pa + 2)]);
								cache.nt4_orig_mn = [
									read_phys_u16(ram, mn_pa).unwrap_or(0x4140),
									read_phys_u16(ram, mn_pa + 2).unwrap_or(0x4141),
								];
								break 'lfb_search;
							}
						}
						pos += 1;
					}
				}
				q_page = q_end;
			}
		}
	}

	cache.scanned_once = true;
	cache
}

/// Updates NT 4.0 `vbemp.sys` dynamic mode slot parity and resolves all `win32k.sys` cached
/// `"framebuf"` `DEVMODEW` copies without overwriting the currently active mode's entries.
fn update_nt4_dm_slots(ram: &Ram, cache: &mut DynamicModeCache, cur_svga: Option<(u32, u32)>) {
	if cache.vbemp_nt4_pair.is_none() {
		return;
	}
	if cache.initial_nt4_dim.is_none() {
		cache.initial_nt4_dim = cur_svga;
	}
	if let Some((pw, ph)) = cache.last_nt4_dim {
		cache.nt4_slot_parity ^= 1;
		let claim_slot = |slot: usize, w: u32, h: u32, cache: &mut DynamicModeCache| {
			let other = slot ^ 1;
			let matches = find_nt4_cached_framebuf_devmodes(ram, w, h);
			for dm in matches {
				let in_other = cache.nt4_dm_slot[other] == Some(dm)
					|| cache.nt4_dm_extra[other].contains(&dm);
				if in_other {
					continue;
				}
				if cache.nt4_dm_slot[slot].is_none() {
					cache.nt4_dm_slot[slot] = Some(dm);
				} else if cache.nt4_dm_slot[slot] != Some(dm)
					&& !cache.nt4_dm_extra[slot].contains(&dm)
				{
					cache.nt4_dm_extra[slot].push(dm);
				}
			}
		};
		let prev_slot = cache.nt4_slot_parity ^ 1;
		let cur_slot = cache.nt4_slot_parity;
		if cache.nt4_dm_slot[prev_slot].is_none() {
			claim_slot(prev_slot, pw, ph, cache);
		}
		if cache.nt4_dm_slot[1].is_none() {
			if let Some((iw, ih)) = cache.initial_nt4_dim {
				claim_slot(1, iw, ih, cache);
			}
		}
		if cache.nt4_dm_slot[cur_slot].is_none() {
			if let Some(pair) = cache.vbemp_nt4_pair {
				let mi_pa = pair[cur_slot].0;
				if let (Some(mi_w), Some(mi_h)) =
					(read_phys_u16(ram, mi_pa + 0x12), read_phys_u16(ram, mi_pa + 0x14))
				{
					let mi_dim = (mi_w as u32, mi_h as u32);
					if Some(mi_dim) != cur_svga {
						claim_slot(cur_slot, mi_dim.0, mi_dim.1, cache);
					}
				}
			}
		}
	}
}

/// Scans RAM for all NT 4.0 `win32k.sys` cached `"framebuf"` `DEVMODEW` copies matching
/// `(w, h, 32)`. NT 4.0 can keep up to 4 identical copies across pool allocations.
fn find_nt4_cached_framebuf_devmodes(ram: &Ram, w: u32, h: u32) -> Vec<u64> {
	let mut found = Vec::new();
	let scan_end = ram.len().min(DYNAMIC_MODE_SCAN_CAP);
	if scan_end <= 0x10_0000 + DEVMODEW_SIZE as usize {
		return found;
	}
	const FRAMEBUF_PREFIX: u32 = 0x0072_0066; // "fr" in UTF-16LE
	let raw: &[u8] = &ram[..scan_end];
	let limit = scan_end - DEVMODEW_SIZE as usize;
	let mut page_start = 0x10_0000usize;
	while page_start <= limit {
		let page_end = (page_start + 0x1000).min(scan_end);
		if !is_zero_page(&raw[page_start..page_end]) {
			let search_end = page_end.min(limit + 1);
			let mut pa = page_start;
			while pa < search_end {
				let word = u32::from_le_bytes(raw[pa..pa + 4].try_into().unwrap());
				if word == FRAMEBUF_PREFIX {
					let base_pa = pa as u64;
					if is_framebuf_devmode(ram, base_pa, Some(32))
						&& read_phys_u32(ram, base_pa + 172) == Some(w)
						&& read_phys_u32(ram, base_pa + 176) == Some(h)
						&& !found.contains(&base_pa)
					{
						found.push(base_pa);
					}
				}
				pa += 4;
			}
		}
		page_start = page_end;
	}
	found
}

/// Validates a 255-byte packed BearWindows `vbemp.sys` 32bpp `VBE_MODEINFO` entry at `pa`.
fn is_vbemp_nt4_modeinfo(ram: &Ram, pa: u64, lfb_base: u32) -> bool {
	if pa < 0x10_0000 || !ram.contains_range(pa, 0x40) {
		return false;
	}
	let Some(lfb) = read_phys_u32(ram, pa + 0x28) else { return false };
	if lfb != lfb_base && lfb != crate::svga::LFB_BASE_DEFAULT {
		return false;
	}
	let Some(planes) = read_phys_u8(ram, pa + 0x18) else { return false };
	let Some(bpp) = read_phys_u8(ram, pa + 0x19) else { return false };
	let Some(pitch) = read_phys_u16(ram, pa + 0x10) else { return false };
	let Some(w) = read_phys_u16(ram, pa + 0x12) else { return false };
	let Some(h) = read_phys_u16(ram, pa + 0x14) else { return false };
	planes == 1
		&& bpp == 32
		&& (320..=4096).contains(&w)
		&& (200..=4096).contains(&h)
		&& pitch as u32 == (w as u32) * 4
}

/// Applies `(width, height)` to every cached kernel-RAM dynamic mode entry.
fn apply_dynamic_mode_patches(
	ram: &mut Ram,
	cache: &DynamicModeCache,
	width: u32,
	height: u32,
	vram_cap: u32,
	cur_svga: Option<(u32, u32)>,
) -> usize {
	let mut count = 0usize;
	let cap = vram_cap.max(0x20_0000);

	for &(pa, mode) in &cache.vgapnp_modes {
		let bpp: u32 = if mode == VBE_LFB_DYNAMIC_16BPP { 16 } else { 32 };
		let stride = width * (bpp / 8);
		let raw_fb = stride.saturating_mul(height);
		let fb_size = raw_fb.checked_next_power_of_two().unwrap_or(raw_fb).max(0x20_0000).min(cap);
		let ok = ram.write_phys(pa + 0x0E, &((width / 8) as u16).to_le_bytes())
			&& ram.write_phys(pa + 0x10, &((height / 16) as u16).to_le_bytes())
			&& ram.write_phys(pa + 0x12, &(width as u16).to_le_bytes())
			&& ram.write_phys(pa + 0x14, &(height as u16).to_le_bytes())
			&& ram.write_phys(pa + 0x18, &stride.to_le_bytes())
			&& ram.write_phys(pa + 0x1C, &fb_size.to_le_bytes())
			&& ram.write_phys(pa + 0x30, &fb_size.to_le_bytes())
			&& ram.write_phys(pa + 0x34, &fb_size.to_le_bytes())
			&& ram.write_phys(pa + 0x38, &width.to_le_bytes());
		if ok {
			count += 1;
		}
	}

	for &(pa, _bpp) in &cache.win32k_devmodes {
		let ok = ram.write_phys(pa + 172, &width.to_le_bytes())
			&& ram.write_phys(pa + 176, &height.to_le_bytes());
		if ok {
			count += 1;
		}
	}

	for &(pa, _len, bpp) in &cache.vmi_entries {
		let old_w = read_phys_u32(ram, pa + 0x08).unwrap_or(0);
		let old_h = read_phys_u32(ram, pa + 0x0C).unwrap_or(0);
		let old_bmw = read_phys_u32(ram, pa + 0x44).unwrap_or(0);
		let old_bmh = read_phys_u32(ram, pa + 0x48).unwrap_or(0);
		let stride = width * (bpp / 8);
		let mut ok = ram.write_phys(pa + 0x08, &width.to_le_bytes())
			&& ram.write_phys(pa + 0x0C, &height.to_le_bytes())
			&& ram.write_phys(pa + 0x10, &stride.to_le_bytes());
		if ok && old_bmw == old_w {
			ok = ram.write_phys(pa + 0x44, &width.to_le_bytes());
		}
		if ok && old_bmh == old_h {
			ok = ram.write_phys(pa + 0x48, &height.to_le_bytes());
		}
		if ok {
			count += 1;
		}
	}

	if let Some(pair) = cache.vbemp_nt4_pair {
		let idx = cache.nt4_slot_parity & 1;
		let other = idx ^ 1;
		let (_, other_mn_pa) = pair[other];
		let orig_other = if cache.nt4_orig_mn[other] != 0 {
			cache.nt4_orig_mn[other]
		} else if other == 0 {
			0x4140
		} else {
			0x4141
		};
		// Restore the inactive slot's original mode number so consecutive NT 4.0 resizes never
		// leave two slots aliased to 0x4161 (which causes CurrentMode == RequestedMode no-ops).
		let _ = ram.write_phys(other_mn_pa, &orig_other.to_le_bytes());

		let (mi_pa, mn_pa) = pair[idx];
		let pitch = ((width * 4) as u16).to_le_bytes();
		let dyn_mode = if idx == 0 {
			VBE_LFB_DYNAMIC_32BPP
		} else {
			VBE_LFB_DYNAMIC_32BPP_ALT
		};
		let ok = ram.write_phys(mn_pa, &dyn_mode.to_le_bytes())
			&& ram.write_phys(mi_pa + 0x10, &pitch)
			&& ram.write_phys(mi_pa + 0x32, &pitch)
			&& ram.write_phys(mi_pa + 0x12, &(width as u16).to_le_bytes())
			&& ram.write_phys(mi_pa + 0x14, &(height as u16).to_le_bytes());
		if ok {
			count += 1;
		}
		for dm_pa in cache.nt4_dm_slot[idx]
			.into_iter()
			.chain(cache.nt4_dm_extra[idx].iter().copied())
		{
			if !is_framebuf_devmode(ram, dm_pa, Some(32)) {
				continue;
			}
			// Never overwrite a DEVMODEW that currently holds the active SVGA mode:
			// win32k.sys updates its active/current DEVMODEW buffer in place on mode
			// switches, so mutating it to the requested size makes ChangeDisplaySettingsW
			// conclude Requested == Current and return DISP_CHANGE_SUCCESSFUL as a no-op.
			if let Some((sw, sh)) = cur_svga {
				if read_phys_u32(ram, dm_pa + 172) == Some(sw)
					&& read_phys_u32(ram, dm_pa + 176) == Some(sh)
				{
					continue;
				}
			}
			if ram.write_phys(dm_pa + 172, &width.to_le_bytes())
				&& ram.write_phys(dm_pa + 176, &height.to_le_bytes())
			{
				count += 1;
			}
		}
	}

	count
}

fn write_phys_3(hw: &mut Hw, phys: &[u64; 3], bytes: &[u8; 3]) {
	for k in 0..3 {
		hw.write(phys[k], &bytes[k..k + 1]);
	}
}

fn read_phys_u8(ram: &Ram, pa: u64) -> Option<u8> {
	let mut b = [0u8; 1];
	ram.read_phys(pa, &mut b).then_some(b[0])
}

fn read_phys_u32(ram: &Ram, pa: u64) -> Option<u32> {
	let mut b = [0u8; 4];
	ram.read_phys(pa, &mut b).then(|| u32::from_le_bytes(b))
}

fn read_phys_u64(ram: &Ram, pa: u64) -> Option<u64> {
	let mut b = [0u8; 8];
	ram.read_phys(pa, &mut b).then(|| u64::from_le_bytes(b))
}

fn bytes_are(ram: &Ram, phys: &[u64; 3], bytes: &[u8; 3]) -> bool {
	(0..3).all(|k| read_phys_u8(ram, phys[k]) == Some(bytes[k]))
}

/// Pure read-only linear-to-physical translation for 32-bit, PAE, and 64-bit 4-level paging,
/// supporting both contiguous flat RAM and lazy ChunkedRam above the flat cap.
fn translate_ro(cpu: &Cpu, ram: &Ram, lin: u64) -> Option<u64> {
	if !cpu.sys.paging() {
		return ram.contains_range(lin, 1).then_some(lin);
	}
	let cr4_pae = (cpu.sys.cr4 & 0x20) != 0;
	let efer_lma = (cpu.sys.efer & 0x400) != 0;

	if efer_lma {
		// 64-bit 4-level paging
		let pml4_base = cpu.sys.cr3 & 0x000F_FFFF_FFFF_F000;
		let pml4e = read_phys_u64(ram, pml4_base + (((lin >> 39) & 0x1FF) * 8))?;
		if pml4e & 1 == 0 {
			return None;
		}
		let pdpte = read_phys_u64(ram, (pml4e & 0x000F_FFFF_FFFF_F000) + (((lin >> 30) & 0x1FF) * 8))?;
		if pdpte & 1 == 0 {
			return None;
		}
		if pdpte & 0x80 != 0 {
			let pa = (pdpte & 0x000F_FFFF_C000_0000) | (lin & 0x3FFF_FFFF);
			return ram.contains_range(pa, 1).then_some(pa);
		}
		let pde = read_phys_u64(ram, (pdpte & 0x000F_FFFF_FFFF_F000) + (((lin >> 21) & 0x1FF) * 8))?;
		if pde & 1 == 0 {
			return None;
		}
		if pde & 0x80 != 0 {
			let pa = (pde & 0x000F_FFFF_FFE0_0000) | (lin & 0x1F_FFFF);
			return ram.contains_range(pa, 1).then_some(pa);
		}
		let pte = read_phys_u64(ram, (pde & 0x000F_FFFF_FFFF_F000) + (((lin >> 12) & 0x1FF) * 8))?;
		if pte & 1 == 0 {
			return None;
		}
		let pa = (pte & 0x000F_FFFF_FFFF_F000) | (lin & 0xFFF);
		return ram.contains_range(pa, 1).then_some(pa);
	}

	let lin32 = lin & 0xFFFF_FFFF;
	if cr4_pae {
		let pdpt_base = cpu.sys.cr3 & 0xFFFF_FFE0;
		let pdpte = read_phys_u64(ram, pdpt_base + (((lin32 >> 30) & 3) * 8))?;
		if pdpte & 1 == 0 {
			return None;
		}
		let pde = read_phys_u64(ram, (pdpte & 0x000F_FFFF_FFFF_F000) + (((lin32 >> 21) & 0x1FF) * 8))?;
		if pde & 1 == 0 {
			return None;
		}
		if pde & 0x80 != 0 {
			let pa = (pde & 0x000F_FFFF_FFE0_0000) | (lin32 & 0x1F_FFFF);
			return ram.contains_range(pa, 1).then_some(pa);
		}
		let pte = read_phys_u64(ram, (pde & 0x000F_FFFF_FFFF_F000) + (((lin32 >> 12) & 0x1FF) * 8))?;
		if pte & 1 == 0 {
			return None;
		}
		let pa = (pte & 0x000F_FFFF_FFFF_F000) | (lin32 & 0xFFF);
		return ram.contains_range(pa, 1).then_some(pa);
	}

	// Classic 32-bit paging
	let pd_base = cpu.sys.cr3 & 0xFFFF_F000;
	let pde = read_phys_u32(ram, pd_base + (((lin32 >> 22) & 0x3FF) * 4))?;
	if pde & 1 == 0 {
		return None;
	}
	if pde & 0x80 != 0 && (cpu.sys.cr4 & 0x10) != 0 {
		let pa = ((pde & 0xFFC0_0000) as u64) | (lin32 & 0x3F_FFFF);
		return ram.contains_range(pa, 1).then_some(pa);
	}
	let pte = read_phys_u32(ram, ((pde & 0xFFFF_F000) as u64) + (((lin32 >> 12) & 0x3FF) * 4))?;
	if pte & 1 == 0 {
		return None;
	}
	let pa = ((pte & 0xFFFF_F000) as u64) | (lin32 & 0xFFF);
	ram.contains_range(pa, 1).then_some(pa)
}

/// On 64-bit Windows (e.g. Windows 11), `USER32.dll` is a shared image section backed by
/// identical physical frames across processes, yet an individual process's CR3 often only has
/// a subset of USER32's message-pump pages faulted into its working set. When at least one
/// hook is mapped in the current CR3, scan 4 KiB PT pages in RAM that map that same anchor
/// `(va -> pfn)` inside the same 2 MiB region and promote any executable User+Present sibling
/// hooks (selecting the most common physical frame across matching PT pages).
fn resolve_x64_sibling_pt_hooks(
	ram: &Ram,
	hooks: &mut Vec<EntryHook>,
	unmapped_hooks: &mut Vec<(u64, &'static str, u8)>,
) -> usize {
	const PTE_PRESENT: u64 = 1 << 0;
	const PTE_USER: u64 = 1 << 2;
	const PTE_NX: u64 = 1 << 63;
	const PTE_ADDR_MASK: u64 = 0x000F_FFFF_FFFF_F000;
	const MAX_SCAN_RAM: usize = MAX_PHYS_SCAN_RAM;
	const QUORUM_VOTES: usize = 3;

	if hooks.is_empty() || unmapped_hooks.is_empty() || ram.len() > MAX_SCAN_RAM {
		return 0;
	}
	let anchor_va = hooks[0].va;
	let anchor_region = anchor_va & !0x1F_FFFF;
	let anchor_pt_idx = ((anchor_va >> 12) & 0x1FF) as usize;
	let anchor_pfn = hooks[0].phys[0] & PTE_ADDR_MASK;
	let anchor_off = (anchor_pt_idx * 8) as u64;

	// Only consider unmapped hooks inside the same 2 MiB page-table range.
	let eligible: Vec<usize> = unmapped_hooks
		.iter()
		.enumerate()
		.filter(|&(_, &(va, _, _))| {
			(va & !0x1F_FFFF) == anchor_region
				&& (va.wrapping_add(2) & !0x1F_FFFF) == anchor_region
		})
		.map(|(i, _)| i)
		.collect();
	if eligible.is_empty() {
		return 0;
	}

	let mut votes: Vec<Vec<([u64; 3], usize)>> = vec![Vec::new(); eligible.len()];
	let ram_len = ram.len() as u64;
	let raw: &[u8] = ram;
	let mut pt_pa = 0u64;
	while pt_pa + 0x1000 <= ram_len {
		if let Some(page) = raw.get(pt_pa as usize..(pt_pa + 0x1000) as usize) {
			if is_zero_page(page) {
				pt_pa += 0x1000;
				continue;
			}
		}
		if let Some(anchor_pte) = read_phys_u64(ram, pt_pa + anchor_off) {
			if (anchor_pte & (PTE_PRESENT | PTE_USER)) == (PTE_PRESENT | PTE_USER)
				&& (anchor_pte & PTE_NX) == 0
				&& (anchor_pte & PTE_ADDR_MASK) == anchor_pfn
			{
				for (slot, &ui) in eligible.iter().enumerate() {
					let va = unmapped_hooks[ui].0;
					let mut phys = [0u64; 3];
					let mut ok = true;
					for k in 0..3 {
						let bva = va.wrapping_add(k as u64);
						let idx = ((bva >> 12) & 0x1FF) as u64;
						let Some(pte) = read_phys_u64(ram, pt_pa + idx * 8) else {
							ok = false;
							break;
						};
						if (pte & (PTE_PRESENT | PTE_USER)) != (PTE_PRESENT | PTE_USER)
							|| (pte & PTE_NX) != 0
						{
							ok = false;
							break;
						}
						let pa = (pte & PTE_ADDR_MASK) | (bva & 0xFFF);
						if !ram.contains_range(pa, 1) {
							ok = false;
							break;
						}
						phys[k] = pa;
					}
					if ok {
						if let Some(entry) = votes[slot].iter_mut().find(|(p, _)| *p == phys) {
							entry.1 += 1;
						} else {
							votes[slot].push((phys, 1));
						}
					}
				}
				if votes.iter().all(|sv| sv.iter().any(|&(_, c)| c >= QUORUM_VOTES)) {
					break;
				}
			}
		}
		pt_pa += 0x1000;
	}

	let mut promoted_indices = Vec::new();
	for (slot, &ui) in eligible.iter().enumerate() {
		let Some(&(phys, _count)) = votes[slot].iter().max_by_key(|(_, c)| *c) else {
			continue;
		};
		let mut orig = [0u8; 3];
		if (0..3).all(|k| {
			if let Some(b) = read_phys_u8(ram, phys[k]) {
				orig[k] = b;
				true
			} else {
				false
			}
		}) {
			let (va, name, priority) = unmapped_hooks[ui];
			hooks.push(EntryHook {
				va,
				phys,
				orig,
				armed: false,
				name,
				priority,
			});
			promoted_indices.push(ui);
		}
	}
	if !promoted_indices.is_empty() {
		promoted_indices.sort_unstable();
		for &ui in promoted_indices.iter().rev() {
			unmapped_hooks.remove(ui);
		}
	}
	promoted_indices.len()
}

fn translate_3(cpu: &Cpu, ram: &Ram, va: u64) -> Option<[u64; 3]> {
	Some([
		translate_ro(cpu, ram, va)?,
		translate_ro(cpu, ram, va.wrapping_add(1))?,
		translate_ro(cpu, ram, va.wrapping_add(2))?,
	])
}

fn read_guest_virt(cpu: &Cpu, ram: &Ram, va: u64, out: &mut [u8]) -> bool {
	let mut off = 0;
	while off < out.len() {
		let cur = va.wrapping_add(off as u64);
		let Some(pa) = translate_ro(cpu, ram, cur) else {
			return false;
		};
		let page_rem = 0x1000 - (cur as usize & 0xFFF);
		let n = page_rem.min(out.len() - off);
		if !ram.read_phys(pa, &mut out[off..off + n]) {
			return false;
		}
		off += n;
	}
	true
}

fn is_range_writable(cpu: &Cpu, ram: &Ram, va: u64, len: usize) -> bool {
	let mut off = 0;
	while off < len {
		let cur = va.wrapping_add(off as u64);
		if translate_ro(cpu, ram, cur).is_none() {
			return false;
		}
		let page_rem = 0x1000 - (cur as usize & 0xFFF);
		off += page_rem.min(len - off);
	}
	true
}

fn write_guest_virt(cpu: &Cpu, hw: &mut Hw, va: u64, data: &[u8]) -> bool {
	let mut off = 0;
	while off < data.len() {
		let cur = va.wrapping_add(off as u64);
		let Some(pa) = translate_ro(cpu, &hw.ram, cur) else {
			return false;
		};
		let page_rem = 0x1000 - (cur as usize & 0xFFF);
		let n = page_rem.min(data.len() - off);
		hw.write(pa, &data[off..off + n]);
		off += n;
	}
	true
}

fn read_u16_v(cpu: &Cpu, ram: &Ram, va: u64) -> Option<u16> {
	let mut b = [0u8; 2];
	read_guest_virt(cpu, ram, va, &mut b).then(|| u16::from_le_bytes(b))
}

fn read_u32_v(cpu: &Cpu, ram: &Ram, va: u64) -> Option<u32> {
	let mut b = [0u8; 4];
	read_guest_virt(cpu, ram, va, &mut b).then(|| u32::from_le_bytes(b))
}

fn read_u64_v(cpu: &Cpu, ram: &Ram, va: u64) -> Option<u64> {
	let mut b = [0u8; 8];
	read_guest_virt(cpu, ram, va, &mut b).then(|| u64::from_le_bytes(b))
}

fn read_cstr_v(cpu: &Cpu, ram: &Ram, va: u64, max_len: usize) -> Option<String> {
	let mut buf = Vec::with_capacity(32);
	for i in 0..max_len {
		let mut b = [0u8; 1];
		if !read_guest_virt(cpu, ram, va.wrapping_add(i as u64), &mut b) {
			return None;
		}
		if b[0] == 0 {
			break;
		}
		buf.push(b[0]);
	}
	String::from_utf8(buf).ok()
}

/// Reads the current Ring 3 process image path from `PEB->ProcessParameters->ImagePathName`
/// (NT x86 and x64), returning the basename (e.g. "explorer.exe" or "dwm.exe").
fn read_process_name(cpu: &Cpu, ram: &Ram) -> Option<String> {
	let (len_bytes, buf_va) = if cpu.mode == Mode::Bits64 {
		let teb = cpu.seg[5].base;
		let peb = read_u64_v(cpu, ram, teb.wrapping_add(0x60))?;
		let params = read_u64_v(cpu, ram, peb.wrapping_add(0x20))?;
		let len = read_u16_v(cpu, ram, params.wrapping_add(0x60))? as usize;
		let buf = read_u64_v(cpu, ram, params.wrapping_add(0x68))?;
		(len, buf)
	} else {
		let teb = cpu.seg[4].base & 0xFFFF_FFFF;
		let peb = read_u32_v(cpu, ram, teb.wrapping_add(0x30))? as u64;
		let params = read_u32_v(cpu, ram, peb.wrapping_add(0x10))? as u64;
		let len = read_u16_v(cpu, ram, params.wrapping_add(0x38))? as usize;
		let buf = read_u32_v(cpu, ram, params.wrapping_add(0x3C))? as u64;
		(len, buf)
	};
	if len_bytes == 0 || len_bytes > 520 || buf_va < 0x10000 {
		return None;
	}
	let mut raw = vec![0u8; len_bytes];
	if !read_guest_virt(cpu, ram, buf_va, &mut raw) {
		return None;
	}
	let u16s: Vec<u16> = raw.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
	let full = String::from_utf16_lossy(&u16s);
	Some(full.rsplit(['\\', '/']).next().unwrap_or(&full).to_string())
}

/// Re-scans USER32.dll's export directory under the live CPL 3 CR3 to fill in any shell exports
/// whose `.edata` pages were paged out during initial CPL 0 discovery.
fn refresh_user32_shell_exports(
	cpu: &Cpu,
	ram: &Ram,
	base: u64,
	is_64: bool,
	is_win9x: bool,
	shell: &mut User32ShellApi,
) {
	if shell.has_all() || base < 0x10000 || read_u16_v(cpu, ram, base) != Some(0x5A4D) {
		return;
	}
	let Some(lfanew) = read_u32_v(cpu, ram, base + 0x3C).map(|v| v as u64) else { return };
	if lfanew == 0 || lfanew > 0x1000 {
		return;
	}
	let pe = base + lfanew;
	if read_u32_v(cpu, ram, pe) != Some(0x0000_4550) {
		return;
	}
	let opt = pe + 24;
	let Some(magic) = read_u16_v(cpu, ram, opt) else { return };
	let (export_dir_rva, export_dir_size) = match magic {
		0x010B if !is_64 => (
			read_u32_v(cpu, ram, opt + 96).unwrap_or(0) as u64,
			read_u32_v(cpu, ram, opt + 100).unwrap_or(0) as u64,
		),
		0x020B if is_64 => (
			read_u32_v(cpu, ram, opt + 112).unwrap_or(0) as u64,
			read_u32_v(cpu, ram, opt + 116).unwrap_or(0) as u64,
		),
		_ => return,
	};
	if export_dir_rva == 0 {
		return;
	}
	let exp = base + export_dir_rva;
	let Some(num_names) = read_u32_v(cpu, ram, exp + 24).map(|v| v.min(4096) as u64) else { return };
	let Some(funcs_rva) = read_u32_v(cpu, ram, exp + 28).map(|v| v as u64) else { return };
	let Some(names_rva) = read_u32_v(cpu, ram, exp + 32).map(|v| v as u64) else { return };
	let Some(ords_rva) = read_u32_v(cpu, ram, exp + 36).map(|v| v as u64) else { return };

	for i in 0..num_names {
		let Some(nrva) = read_u32_v(cpu, ram, base + names_rva + i * 4).map(|v| v as u64) else { continue };
		let Some(fname) = read_cstr_v(cpu, ram, base + nrva, 64) else { continue };
		if !is_shell_export_name(&fname, is_win9x) {
			continue;
		}
		let Some(ord) = read_u16_v(cpu, ram, base + ords_rva + i * 2).map(|v| v as u64) else { continue };
		let Some(fn_rva) = read_u32_v(cpu, ram, base + funcs_rva + ord * 4).map(|v| v as u64) else { continue };
		if export_dir_size > 0 && fn_rva >= export_dir_rva && fn_rva < export_dir_rva + export_dir_size {
			continue;
		}
		record_shell_export(shell, &fname, base + fn_rva, is_win9x);
	}
}

/// Inspects a PE image at `base` for `KERNEL32.dll!GetProcAddress`.
fn inspect_kernel32_gpa(cpu: &Cpu, ram: &Ram, base: u64, is_64: bool) -> Option<u64> {
	if read_u16_v(cpu, ram, base)? != 0x5A4D {
		return None;
	}
	let lfanew = read_u32_v(cpu, ram, base + 0x3C)? as u64;
	if lfanew == 0 || lfanew > 0x1000 {
		return None;
	}
	let pe = base + lfanew;
	if read_u32_v(cpu, ram, pe)? != 0x0000_4550 {
		return None;
	}
	let opt = pe + 24;
	let magic = read_u16_v(cpu, ram, opt)?;
	let (export_dir_rva, export_dir_size) = match magic {
		0x010B if !is_64 => (
			read_u32_v(cpu, ram, opt + 96)? as u64,
			read_u32_v(cpu, ram, opt + 100).unwrap_or(0) as u64,
		),
		0x020B if is_64 => (
			read_u32_v(cpu, ram, opt + 112)? as u64,
			read_u32_v(cpu, ram, opt + 116).unwrap_or(0) as u64,
		),
		_ => return None,
	};
	if export_dir_rva == 0 {
		return None;
	}
	let exp = base + export_dir_rva;
	let name_rva = read_u32_v(cpu, ram, exp + 12)? as u64;
	let dll_name = read_cstr_v(cpu, ram, base + name_rva, 64)?;
	if !dll_name.eq_ignore_ascii_case("KERNEL32.dll") {
		return None;
	}
	let num_names = read_u32_v(cpu, ram, exp + 24)?.min(4096) as u64;
	let funcs_rva = read_u32_v(cpu, ram, exp + 28)? as u64;
	let names_rva = read_u32_v(cpu, ram, exp + 32)? as u64;
	let ords_rva = read_u32_v(cpu, ram, exp + 36)? as u64;
	for i in 0..num_names {
		let Some(nrva) = read_u32_v(cpu, ram, base + names_rva + i * 4).map(|v| v as u64) else { continue };
		let Some(fname) = read_cstr_v(cpu, ram, base + nrva, 64) else { continue };
		if fname != "GetProcAddress" {
			continue;
		}
		let ord = read_u16_v(cpu, ram, base + ords_rva + i * 2)? as u64;
		let fn_rva = read_u32_v(cpu, ram, base + funcs_rva + ord * 4)? as u64;
		if export_dir_size > 0 && fn_rva >= export_dir_rva && fn_rva < export_dir_rva + export_dir_size {
			return None;
		}
		return Some(base + fn_rva);
	}
	None
}

/// Locates `KERNEL32.dll!GetProcAddress` in the live CPL 3 process (NT x86/x64 PEB or Win9x shared arena).
fn discover_get_proc_address(cpu: &Cpu, ram: &Ram, is_64: bool, is_win9x: bool) -> Option<u64> {
	if is_64 {
		let teb = cpu.seg[5].base;
		let peb = read_u64_v(cpu, ram, teb.wrapping_add(0x60))?;
		let ldr = read_u64_v(cpu, ram, peb.wrapping_add(0x18))?;
		let head = ldr.wrapping_add(0x10);
		let mut cur = read_u64_v(cpu, ram, head)?;
		for _ in 0..256 {
			if cur == 0 || cur == head {
				break;
			}
			if let Some(base) = read_u64_v(cpu, ram, cur.wrapping_add(0x30)) {
				if base > 0x10000 {
					if let Some(gpa) = inspect_kernel32_gpa(cpu, ram, base, true) {
						return Some(gpa);
					}
				}
			}
			cur = read_u64_v(cpu, ram, cur)?;
		}
		return None;
	}
	if !is_win9x {
		let teb = cpu.seg[4].base & 0xFFFF_FFFF;
		if teb >= 0x10000 {
			if let Some(peb) = read_u32_v(cpu, ram, teb.wrapping_add(0x30)) {
				if peb >= 0x10000 && peb < 0x8000_0000 {
					if let Some(ldr) = read_u32_v(cpu, ram, (peb as u64).wrapping_add(0x0C)) {
						if ldr >= 0x10000 {
							let head = (ldr as u64).wrapping_add(0x0C);
							if let Some(mut cur) = read_u32_v(cpu, ram, head) {
								for _ in 0..256 {
									if cur == 0 || cur as u64 == head {
										break;
									}
									if let Some(base) = read_u32_v(cpu, ram, (cur as u64).wrapping_add(0x18)) {
										if base >= 0x10000 {
											if let Some(gpa) = inspect_kernel32_gpa(cpu, ram, base as u64, false) {
												return Some(gpa);
											}
										}
									}
									cur = match read_u32_v(cpu, ram, cur as u64) {
										Some(next) => next,
										None => break,
									};
								}
							}
						}
					}
				}
			}
		}
	}
	let mut addr = 0xBFF0_0000u64;
	while addr < 0xC000_0000 {
		if let Some(gpa) = inspect_kernel32_gpa(cpu, ram, addr, false) {
			return Some(gpa);
		}
		addr += 0x10000;
	}
	None
}

/// Discovers `USER32.dll` in the current Ring 3 process and extracts ChangeDisplaySettings,
/// message-pump hook addresses, and a 3-byte `.text` slack return trampoline.
fn discover_user32(cpu: &Cpu, ram: &Ram) -> Option<User32Target> {
	let is_64 = cpu.mode == Mode::Bits64;
	if is_64 {
		let teb = cpu.seg[5].base; // GS base
		let peb = read_u64_v(cpu, ram, teb.wrapping_add(0x60))?;
		let ldr = read_u64_v(cpu, ram, peb.wrapping_add(0x18))?;
		let head = ldr.wrapping_add(0x10);
		let mut cur = read_u64_v(cpu, ram, head)?;
		for _ in 0..256 {
			if cur == 0 || cur == head {
				break;
			}
			if let Some(base) = read_u64_v(cpu, ram, cur.wrapping_add(0x30)) {
				if base > 0x10000 {
					if let Some(t) = inspect_user32_pe(cpu, ram, base, true, false) {
						return Some(t);
					}
				}
			}
			cur = read_u64_v(cpu, ram, cur)?;
		}
		return None;
	}

	// 32-bit NT: TEB at FS base -> PEB at +0x30 -> Ldr at +0x0C -> InLoadOrderModuleList at +0x0C
	let teb = cpu.seg[4].base & 0xFFFF_FFFF; // FS base
	if teb >= 0x10000 {
		if let Some(peb) = read_u32_v(cpu, ram, teb.wrapping_add(0x30)) {
			if peb >= 0x10000 && peb < 0x8000_0000 {
				if let Some(ldr) = read_u32_v(cpu, ram, (peb as u64).wrapping_add(0x0C)) {
					if ldr >= 0x10000 {
						let head = (ldr as u64).wrapping_add(0x0C);
						if let Some(mut cur) = read_u32_v(cpu, ram, head) {
							for _ in 0..256 {
								if cur == 0 || cur as u64 == head {
									break;
								}
								if let Some(base) = read_u32_v(cpu, ram, (cur as u64).wrapping_add(0x18)) {
									if base >= 0x10000 {
										if let Some(t) = inspect_user32_pe(cpu, ram, base as u64, false, false) {
											return Some(t);
										}
									}
								}
								cur = match read_u32_v(cpu, ram, cur as u64) {
									Some(next) => next,
									None => break,
								};
							}
						}
					}
				}
			}
		}
	}

	// Fallback for Win95/98/Me: USER32.dll lives in the shared 0xBF000000..0xC0000000 arena.
	let mut addr = 0xBF00_0000u64;
	while addr < 0xC000_0000 {
		if let Some(t) = inspect_user32_pe(cpu, ram, addr, false, true) {
			return Some(t);
		}
		addr += 0x10000;
	}
	None
}

/// Fallback for Win9x `USER32.dll` when demand paging has evicted page 0 (the MZ/PE header)
/// while code and export pages (`base + 0x1000..`) remain resident in RAM.
///
/// Scans mapped pages in `base + 0x1000 .. base + 0x20000` for `"USER32.dll\0"` and a matching
/// 40-byte `IMAGE_EXPORT_DIRECTORY` whose `Name` RVA points to it.
/// Returns `(export_dir_rva, num_names, funcs_rva, names_rva, ords_rva)`.
fn find_headerless_user32_export_dir<R>(read_v: R, base: u64) -> Option<(u64, u64, u64, u64, u64)>
where
	R: Fn(u64, &mut [u8]) -> bool,
{
	const SCAN_LIMIT: u64 = 0x20000;
	const NEEDLE: &[u8] = b"user32.dll\0";

	let mut probe = [0u8; 4];
	if !read_v(base + 0x1000, &mut probe) {
		return None;
	}

	let mut pages: Vec<(u64, [u8; 0x1000])> = Vec::new();
	let mut name_rvas: Vec<u32> = Vec::new();
	let mut rva = 0x1000u64;
	while rva < SCAN_LIMIT {
		let mut buf = [0u8; 0x1000];
		if read_v(base + rva, &mut buf) {
			for i in 0..=(0x1000 - NEEDLE.len()) {
				if buf[i..i + NEEDLE.len()].eq_ignore_ascii_case(NEEDLE) {
					name_rvas.push((rva + i as u64) as u32);
				}
			}
			pages.push((rva, buf));
		}
		rva += 0x1000;
	}
	if name_rvas.is_empty() {
		return None;
	}

	for &(page_rva, ref buf) in &pages {
		let mut off = 0usize;
		while off + 40 <= 0x1000 {
			let chars = u32::from_le_bytes(buf[off..off + 4].try_into().unwrap());
			let name_rva = u32::from_le_bytes(buf[off + 12..off + 16].try_into().unwrap());
			if chars == 0 && name_rvas.contains(&name_rva) {
				let num_funcs = u32::from_le_bytes(buf[off + 20..off + 24].try_into().unwrap());
				let num_names = u32::from_le_bytes(buf[off + 24..off + 28].try_into().unwrap());
				let funcs_rva = u32::from_le_bytes(buf[off + 28..off + 32].try_into().unwrap());
				let names_rva = u32::from_le_bytes(buf[off + 32..off + 36].try_into().unwrap());
				let ords_rva = u32::from_le_bytes(buf[off + 36..off + 40].try_into().unwrap());
				if (100..=4096).contains(&num_funcs)
					&& (100..=num_funcs).contains(&num_names)
					&& (0x1000..0x40000).contains(&funcs_rva)
					&& (0x1000..0x40000).contains(&names_rva)
					&& (0x1000..0x40000).contains(&ords_rva)
				{
					return Some((
						page_rva + off as u64,
						num_names as u64,
						funcs_rva as u64,
						names_rva as u64,
						ords_rva as u64,
					));
				}
			}
			off += 4;
		}
	}
	None
}

fn inspect_user32_pe(cpu: &Cpu, ram: &Ram, base: u64, is_64: bool, is_win9x: bool) -> Option<User32Target> {
	let (num_sections, opt, opt_size, export_dir_rva, export_dir_size, num_names, funcs_rva, names_rva, ords_rva) =
		if let Some(mz) = read_u16_v(cpu, ram, base) {
			if mz != 0x5A4D {
				return None;
			}
			let lfanew = read_u32_v(cpu, ram, base + 0x3C)? as u64;
			if lfanew == 0 || lfanew > 0x1000 {
				return None;
			}
			let pe = base + lfanew;
			if read_u32_v(cpu, ram, pe)? != 0x0000_4550 {
				return None;
			}
			let num_sections = read_u16_v(cpu, ram, pe + 6)?;
			let opt_size = read_u16_v(cpu, ram, pe + 20)? as u64;
			let opt = pe + 24;
			let magic = read_u16_v(cpu, ram, opt)?;
			let (export_dir_rva, export_dir_size) = match magic {
				0x010B if !is_64 => (
					read_u32_v(cpu, ram, opt + 96)? as u64,
					read_u32_v(cpu, ram, opt + 100).unwrap_or(0) as u64,
				),
				0x020B if is_64 => (
					read_u32_v(cpu, ram, opt + 112)? as u64,
					read_u32_v(cpu, ram, opt + 116).unwrap_or(0) as u64,
				),
				_ => return None,
			};
			if export_dir_rva == 0 {
				return None;
			}
			let exp = base + export_dir_rva;
			let name_rva = read_u32_v(cpu, ram, exp + 12)? as u64;
			let dll_name = read_cstr_v(cpu, ram, base + name_rva, 64)?;
			if !dll_name.eq_ignore_ascii_case("USER32.dll") {
				return None;
			}
			let num_names = read_u32_v(cpu, ram, exp + 24)?.min(4096) as u64;
			let funcs_rva = read_u32_v(cpu, ram, exp + 28)? as u64;
			let names_rva = read_u32_v(cpu, ram, exp + 32)? as u64;
			let ords_rva = read_u32_v(cpu, ram, exp + 36)? as u64;
			(num_sections, opt, opt_size, export_dir_rva, export_dir_size, num_names, funcs_rva, names_rva, ords_rva)
		} else if !is_64 && is_win9x {
			let (export_dir_rva, num_names, funcs_rva, names_rva, ords_rva) =
				find_headerless_user32_export_dir(|va, buf| read_guest_virt(cpu, ram, va, buf), base)?;
			(0u16, 0u64, 0u64, export_dir_rva, 0u64, num_names, funcs_rva, names_rva, ords_rva)
		} else {
			return None;
		};

	let change_name = if is_win9x { "ChangeDisplaySettingsA" } else { "ChangeDisplaySettingsW" };
	let hook_names = if is_win9x { HOOK_NAMES_9X } else { HOOK_NAMES_NT };

	let mut change_va = None;
	let mut hooks = Vec::new();
	let mut unmapped_hooks = Vec::new();
	let mut shell = User32ShellApi::default();

	for i in 0..num_names {
		let Some(nrva) = read_u32_v(cpu, ram, base + names_rva + i * 4).map(|v| v as u64) else {
			continue;
		};
		let Some(fname) = read_cstr_v(cpu, ram, base + nrva, 64) else {
			continue;
		};
		let is_change = fname == change_name;
		let hook_match = hook_names
			.iter()
			.enumerate()
			.find(|&(_, &h)| h == fname)
			.map(|(idx, &h)| (h, idx as u8));
		let is_shell_exp = is_shell_export_name(&fname, is_win9x);
		if !is_change && hook_match.is_none() && !is_shell_exp {
			continue;
		}
		let Some(ord) = read_u16_v(cpu, ram, base + ords_rva + i * 2).map(|v| v as u64) else {
			continue;
		};
		let Some(fn_rva) = read_u32_v(cpu, ram, base + funcs_rva + ord * 4).map(|v| v as u64) else {
			continue;
		};
		if export_dir_size > 0 && fn_rva >= export_dir_rva && fn_rva < export_dir_rva + export_dir_size {
			continue;
		}
		let fn_va = base + fn_rva;
		if is_change {
			change_va = Some(fn_va);
		}
		if is_shell_exp {
			record_shell_export(&mut shell, &fname, fn_va, is_win9x);
		}
		if let Some((hname, priority)) = hook_match {
			let mut orig = [0u8; 3];
			if let Some(phys) = translate_3(cpu, ram, fn_va) {
				if read_guest_virt(cpu, ram, fn_va, &mut orig) {
					hooks.push(EntryHook {
						va: fn_va,
						phys,
						orig,
						armed: false,
						name: hname,
						priority,
					});
					continue;
				}
			}
			unmapped_hooks.push((fn_va, hname, priority));
		}
	}
	if is_64 && !is_win9x && !hooks.is_empty() && !unmapped_hooks.is_empty() {
		let promoted = resolve_x64_sibling_pt_hooks(ram, &mut hooks, &mut unmapped_hooks);
		if promoted > 0 && std::env::var_os("VIBEBOX_RESIZE_LOG").is_some() {
			eprintln!(
				"[display-resize] USER32 at {base:#x}: promoted {promoted} x64 hooks from sibling PT pages"
			);
		}
	}
	hooks.sort_by_key(|h| h.priority);
	if std::env::var_os("VIBEBOX_RESIZE_LOG").is_some() {
		let mapped_desc: Vec<String> = hooks.iter().map(|h| format!("{}:{:#x}", h.name, h.va)).collect();
		let unmapped_desc: Vec<String> =
			unmapped_hooks.iter().map(|(va, name, _)| format!("{name}:{va:#x}")).collect();
		eprintln!(
			"[display-resize] USER32 at {base:#x}: mapped=[{}] unmapped=[{}]",
			mapped_desc.join(","),
			unmapped_desc.join(",")
		);
	}

	let change_display_va = match change_va {
		Some(v) => v,
		None => {
			if std::env::var_os("VIBEBOX_RESIZE_LOG").is_some() {
				eprintln!("[display-resize] USER32 at {base:#x} (win9x={is_win9x}): missing {change_name} (num_names={num_names})");
			}
			return None;
		}
	};
	if hooks.is_empty() {
		if std::env::var_os("VIBEBOX_RESIZE_LOG").is_some() {
			eprintln!("[display-resize] USER32 at {base:#x} (win9x={is_win9x}): 0 mapped hooks (change={change_display_va:#x})");
		}
		return None;
	}

	// Find 3 bytes of executable slack/padding in `.text`:
	// 1. Hotpatch / alignment padding (3x 0x90 or 3x 0xCC) on a hooked message-pump page
	//    (guaranteed paged-in when a GUI thread hits the hook, avoiding ret_va page-out stalls).
	// 2. Padding near ChangeDisplaySettings.
	// 3. Trailing slack at the end of the first executable section (.text).
	let mut ret_va = None;
	for h in &hooks {
		if let Some(va) = find_padding_near(cpu, ram, h.va) {
			ret_va = Some(va);
			break;
		}
	}
	if ret_va.is_none() {
		ret_va = find_padding_near(cpu, ram, change_display_va);
	}
	if ret_va.is_none() {
		let sec_start = opt + opt_size;
		for s in 0..num_sections.min(32) as u64 {
			let sh = sec_start + s * 40;
			let Some(chars) = read_u32_v(cpu, ram, sh + 36) else { continue };
			if chars & 0x2000_0000 == 0 {
				continue; // not IMAGE_SCN_MEM_EXECUTE
			}
			let Some(vsize) = read_u32_v(cpu, ram, sh + 8).map(|v| v as u64) else { continue };
			let Some(vaddr) = read_u32_v(cpu, ram, sh + 12).map(|v| v as u64) else { continue };
			let page_end = (vaddr + vsize + 0xFFF) & !0xFFF;
			let slack_rva = (vaddr + vsize + 3) & !3;
			if slack_rva + 3 <= page_end {
				let cand = base + slack_rva;
				if translate_3(cpu, ram, cand).is_some() {
					ret_va = Some(cand);
					break;
				}
			}
			// Scan mapped pages of this executable section for 3+ consecutive 0xCC/0x90 padding bytes
			// (covers NT 3.51 / NT 4.0 DLLs whose .text tail page is paged out or lacks /hotpatch).
			let max_pages = ((vsize + 0xFFF) / 0x1000).min(96);
			for p in 0..max_pages {
				let page_va = base + ((vaddr + p * 0x1000) & !0xFFF);
				if let Some(va) = find_padding_in_page(|a, buf| read_guest_virt(cpu, ram, a, buf), |a| translate_3(cpu, ram, a).is_some(), page_va) {
					ret_va = Some(va);
					break;
				}
			}
			if ret_va.is_some() {
				break;
			}
		}
	}
	let (ret_va, ret_phys, ret_orig) = match ret_va {
		Some(v) => {
			let rp = translate_3(cpu, ram, v)?;
			let mut orig = [0u8; 3];
			read_guest_virt(cpu, ram, v, &mut orig);
			(v, rp, orig)
		}
		None if !is_64 => (0u64, [0u64; 3], [0u8; 3]),
		None => {
			if std::env::var_os("VIBEBOX_RESIZE_LOG").is_some() {
				eprintln!("[display-resize] USER32 at {base:#x} (win9x={is_win9x}): no ret_va slack (change={change_display_va:#x}, hooks={})", hooks.len());
			}
			return None;
		}
	};

	Some(User32Target {
		base_va: base,
		is_64bit: is_64,
		is_win9x,
		change_display_va,
		ret_va,
		ret_phys,
		ret_orig,
		ret_armed: false,
		hooks,
		unmapped_hooks,
		shell,
		get_proc_addr_va: 0,
	})
}

/// Checks for 3 consecutive 0x90 (NOP) or 0xCC (INT3) alignment/hotpatch padding bytes
/// immediately preceding `fn_va`, falling back to any 4-byte `0xCC`/`0x90` inter-function pad
/// on the same 4 KiB code page (for older NT 4.0 / Win95 DLLs without `/hotpatch`).
fn find_padding_near(cpu: &Cpu, ram: &Ram, fn_va: u64) -> Option<u64> {
	let page_start = fn_va & !0xFFF;
	let start = fn_va.saturating_sub(16).max(page_start);
	let len = (fn_va - start) as usize;
	if len >= 3 {
		let mut buf = [0u8; 16];
		if read_guest_virt(cpu, ram, start, &mut buf[..len]) {
			for i in (0..=len - 3).rev() {
				let b = buf[i];
				if (b == 0x90 || b == 0xCC) && buf[i + 1] == b && buf[i + 2] == b {
					let cand = start + i as u64;
					if translate_3(cpu, ram, cand).is_some() {
						return Some(cand);
					}
				}
			}
		}
	}
	// Fallback: scan the entire 4 KiB code page for 3+ consecutive 0xCC or 0x90 bytes.
	find_padding_in_page(|a, buf| read_guest_virt(cpu, ram, a, buf), |a| translate_3(cpu, ram, a).is_some(), page_start)
}

/// Scans a single 4 KiB executable page for 4+ consecutive `0xCC`/`0x90` bytes, or a `RET` (`0xC3`)
/// immediately followed by 3+ `0xCC`/`0x90` alignment padding bytes (common in NT 3.51 / NT 4.0).
fn find_padding_in_page<R, T>(read_v: R, is_mapped3: T, page_start: u64) -> Option<u64>
where
	R: Fn(u64, &mut [u8]) -> bool,
	T: Fn(u64) -> bool,
{
	let mut page = [0u8; 0x1000];
	if !read_v(page_start, &mut page) {
		return None;
	}
	for i in 0..=0x1000 - 4 {
		let b = page[i];
		if (b == 0xCC || b == 0x90) && page[i + 1] == b && page[i + 2] == b && page[i + 3] == b {
			let cand = page_start + i as u64;
			if is_mapped3(cand) {
				return Some(cand);
			}
		}
	}
	for i in 0..=0x1000 - 4 {
		if page[i] == 0xC3 {
			let b = page[i + 1];
			if (b == 0xCC || b == 0x90) && page[i + 2] == b && page[i + 3] == b {
				let cand = page_start + (i + 1) as u64;
				if is_mapped3(cand) {
					return Some(cand);
				}
			}
		}
	}
	None
}

/// Extracts `(image_base, is_win9x)` from a 4 KiB page containing a PE DLL header with an
/// export directory matching `is_64`. Returns `None` for non-DLLs or headers without exports.
fn pe_dll_image_base(page: &[u8], is_64: bool) -> Option<(u64, bool)> {
	if page.len() < 0x200 || page[0] != b'M' || page[1] != b'Z' {
		return None;
	}
	let lfanew = u32::from_le_bytes(page[0x3C..0x40].try_into().ok()?) as usize;
	if lfanew < 0x40 || lfanew + 0x98 > page.len() {
		return None;
	}
	let pe = lfanew;
	if &page[pe..pe + 4] != b"PE\0\0" {
		return None;
	}
	let characteristics = u16::from_le_bytes([page[pe + 22], page[pe + 23]]);
	if (characteristics & 0x2000) == 0 {
		return None; // not IMAGE_FILE_DLL
	}
	let opt = pe + 24;
	let magic = u16::from_le_bytes([page[opt], page[opt + 1]]);
	let (image_base, export_dir_rva) = match magic {
		0x010B if !is_64 => (
			u32::from_le_bytes(page[opt + 28..opt + 32].try_into().ok()?) as u64,
			u32::from_le_bytes(page[opt + 96..opt + 100].try_into().ok()?),
		),
		0x020B if is_64 => (
			u64::from_le_bytes(page[opt + 24..opt + 32].try_into().ok()?),
			u32::from_le_bytes(page[opt + 112..opt + 116].try_into().ok()?),
		),
		_ => return None,
	};
	if image_base < 0x1000_0000 || export_dir_rva == 0 {
		return None;
	}
	let is_win9x = !is_64 && (0xBF00_0000..0xC000_0000).contains(&image_base);
	Some((image_base, is_win9x))
}

const KNOWN_USER32_NT_BASES: &[u64] = &[
	0x7E41_0000, // XP SP2/SP3
	0x77D4_0000, // XP SP1/2003
	0x77E7_0000, // NT 4.0
	0x77E1_0000, // Win 2000
	0x77EA_0000, // NT 3.51
	0x77E6_0000, // NT 3.51 (alt)
	0x77A2_0000, // ReactOS
	0x77D1_0000,
];
const KNOWN_USER32_9X_BASES: &[u64] = &[0xBFF6_0000, 0xBFF5_0000, 0xBFF2_0000];
const KNOWN_USER32_X64_BASES: &[u64] = &[
	0x77C2_0000, // Windows XP x64 / Server 2003 x64 SP2
	0x77C3_0000,
	0x77C1_0000,
	0x77C0_0000,
	0x77D4_0000,
	0x77D0_0000,
];

/// Stock snapshot desktop page tables matching `guest_windows::KNOWN`. Probed directly because
/// `guest_windows::detect` falls through to a full RAM scan when no known desktop entry matches.
const KNOWN_NT_PAGING: &[Paging] = &[
	Paging::Pae(0x0368_0040), // XP
	Paging::Pae(0x02cc_0040), // XP
	Paging::X86(0x04fc_e000), // NT 4.0 explorer.exe
	Paging::X86(0x0003_0000), // Win 2000 / NT 4.0
	Paging::X86(0x136a_2000), // Win 7 x86
];
const KNOWN_9X_PAGING: &[Paging] = &[
	Paging::X86(0x006b_0000),
	Paging::X86(0x007e_8000),
	Paging::X86(0x005e_2000),
];

/// O(1) probe of known fixed `USER32.dll` image bases (32-bit and 64-bit) under the current CR3
/// and stock desktop page table candidates (never scans physical RAM).
fn probe_known_user32(cpu: &Cpu, ram: &Ram) -> Option<User32Target> {
	let log_en = std::env::var_os("VIBEBOX_RESIZE_LOG").is_some();
	let is_64 = cpu.mode == Mode::Bits64;
	if is_64 {
		for &base in KNOWN_USER32_X64_BASES {
			if let Some(t) = inspect_user32_pe(cpu, ram, base, true, false) {
				if log_en {
					eprintln!("[display-resize] probe_known_user32: O(1) hit x64 base {base:#x} (cur cr3)");
				}
				return Some(t);
			}
		}
		return None;
	}
	for &base in KNOWN_USER32_NT_BASES {
		if let Some(t) = inspect_user32_pe(cpu, ram, base, false, false) {
			if log_en {
				eprintln!("[display-resize] probe_known_user32: O(1) hit NT base {base:#x} (cur cr3)");
			}
			return Some(t);
		}
	}
	for &base in KNOWN_USER32_9X_BASES {
		if let Some(t) = inspect_user32_pe(cpu, ram, base, false, true) {
			if log_en {
				eprintln!("[display-resize] probe_known_user32: O(1) hit Win9x base {base:#x} (cur cr3)");
			}
			return Some(t);
		}
	}
	for &pg in KNOWN_NT_PAGING {
		for &base in KNOWN_USER32_NT_BASES {
			if guest_windows::translate(ram, pg, base as u32).is_some() {
				if let Some(t) = inspect_user32_pe_with_paging(ram, pg, base, false) {
					if log_en {
						eprintln!("[display-resize] probe_known_user32: O(1) hit NT base {base:#x} ({pg:?})");
					}
					return Some(t);
				}
			}
		}
	}
	for &pg in KNOWN_9X_PAGING {
		for &base in KNOWN_USER32_9X_BASES {
			if guest_windows::translate(ram, pg, base as u32).is_some()
				|| guest_windows::translate(ram, pg, (base + 0x1000) as u32).is_some()
			{
				if let Some(t) = inspect_user32_pe_with_paging(ram, pg, base, true) {
					if log_en {
						eprintln!("[display-resize] probe_known_user32: O(1) hit Win9x base {base:#x} ({pg:?})");
					}
					return Some(t);
				}
			}
		}
	}
	None
}

/// Scans physical RAM (4 KiB aligned) for a loaded `USER32.dll` PE header and resolves it via
/// its `OptionalHeader.ImageBase` in either the current address space or the desktop's page
/// tables (`guest_windows::detect`), so it works even while the CPU is halted at CPL 0.
fn discover_user32_phys(cpu: &Cpu, ram: &Ram, screen_w: i32, screen_h: i32) -> Option<User32Target> {
	let is_64 = cpu.mode == vibe_cpu::Mode::Bits64;
	let log_en = std::env::var_os("VIBEBOX_RESIZE_LOG").is_some();

	if !cpu.sys.protected() || !cpu.sys.paging() || cpu.sys.cr3 == 0 || screen_w <= 0 || screen_h <= 0 {
		if log_en {
			eprintln!(
				"[display-resize] discover_user32_phys: skipping fallback scan (protected={} paging={} cr3={:#x} screen={}x{})",
				cpu.sys.protected(),
				cpu.sys.paging(),
				cpu.sys.cr3,
				screen_w,
				screen_h
			);
		}
		return None;
	}

	if let Some(t) = probe_known_user32(cpu, ram) {
		return Some(t);
	}

	if ram.len() > MAX_PHYS_SCAN_RAM {
		if log_en {
			eprintln!(
				"[display-resize] discover_user32_phys: skipping fallback scan (ram_mb={} > {})",
				ram.len() / (1024 * 1024),
				MAX_PHYS_SCAN_RAM / (1024 * 1024)
			);
		}
		return None;
	}

	let mut desktop_paging: Option<Option<Paging>> = None;
	let mut derived_paging: Option<Paging> = None;
	let mut derive_calls = 0usize;

	if log_en {
		eprintln!("[display-resize] discover_user32_phys: fallback scan is_64={is_64} ram_mb={}", ram.len() / (1024 * 1024));
	}
	let raw: &[u8] = ram;
	let mut pa = 0x10_0000usize;
	while pa + 0x1000 <= raw.len() {
		let page = &raw[pa..pa + 0x1000];
		if page[0] == b'M' && page[1] == b'Z' {
			if let Some((image_base, is_win9x)) = pe_dll_image_base(page, is_64) {
				if let Some(t) = inspect_user32_pe(cpu, ram, image_base, is_64, is_win9x) {
					return Some(t);
				}
				// If current CR3 already maps image_base to this exact physical page, we already
				// inspected this DLL and confirmed it is not USER32.dll.
				let inspected_in_cur = translate_ro(cpu, ram, image_base) == Some(pa as u64);
				if !is_64 && !inspected_in_cur {
					let mut inspected_in_pg = false;
					let pg_opt = *desktop_paging.get_or_insert_with(|| {
						guest_windows::detect(ram, screen_w, screen_h, false).map(|r| r.paging)
					});
					if let Some(pg) = pg_opt {
						if let Some(t) = inspect_user32_pe_with_paging(ram, pg, image_base, is_win9x) {
							return Some(t);
						}
						if guest_windows::translate(ram, pg, image_base as u32) == Some(pa) {
							inspected_in_pg = true;
						}
					}
					if !inspected_in_pg {
						if let Some(pg) = derived_paging {
							if let Some(t) = inspect_user32_pe_with_paging(ram, pg, image_base, is_win9x) {
								return Some(t);
							}
							if guest_windows::translate(ram, pg, image_base as u32) == Some(pa) {
								inspected_in_pg = true;
							}
						}
					}
					if !inspected_in_pg && derive_calls < 64 {
						derive_calls += 1;
						if let Some(pg) = guest_windows::derive_paging(ram, image_base as u32, pa) {
							derived_paging = Some(pg);
							if let Some(t) = inspect_user32_pe_with_paging(ram, pg, image_base, is_win9x) {
								return Some(t);
							}
						}
					}
				}
			}
		}
		pa += 0x1000;
	}

	// Also scan non-zero pages in ChunkedRam (for WASM or >flat-cap guests).
	if ram.has_chunked() {
		let mut found: Option<User32Target> = None;
		ram.for_each_nonzero_chunk_page(0x1000, |_page_idx, page| {
			if found.is_some() {
				return;
			}
			if page.len() >= 2 && page[0] == b'M' && page[1] == b'Z' {
				if let Some((image_base, is_win9x)) = pe_dll_image_base(page, is_64) {
					if let Some(t) = inspect_user32_pe(cpu, ram, image_base, is_64, is_win9x) {
						found = Some(t);
					}
				}
			}
		});
		if found.is_some() {
			return found;
		}
	}
	None
}

/// Same as `inspect_user32_pe` for 32-bit guests, translating through an explicit `Paging`
/// (e.g. `explorer.exe`'s desktop page directory when the CPU is halted in the System process).
fn inspect_user32_pe_with_paging(ram: &Ram, paging: Paging, base: u64, is_win9x: bool) -> Option<User32Target> {
	let tr = |va: u64| -> Option<u64> { guest_windows::translate(ram, paging, va as u32).map(|p| p as u64) };
	let tr3 = |va: u64| -> Option<[u64; 3]> { Some([tr(va)?, tr(va + 1)?, tr(va + 2)?]) };
	let read_v = |va: u64, out: &mut [u8]| -> bool {
		let mut off = 0;
		while off < out.len() {
			let cur = va + off as u64;
			let Some(pa) = tr(cur) else { return false };
			let page_rem = 0x1000 - (cur as usize & 0xFFF);
			let n = page_rem.min(out.len() - off);
			if !ram.read_phys(pa, &mut out[off..off + n]) {
				return false;
			}
			off += n;
		}
		true
	};
	let r16 = |va: u64| -> Option<u16> {
		let mut b = [0u8; 2];
		read_v(va, &mut b).then(|| u16::from_le_bytes(b))
	};
	let r32 = |va: u64| -> Option<u32> {
		let mut b = [0u8; 4];
		read_v(va, &mut b).then(|| u32::from_le_bytes(b))
	};
	let rcstr = |va: u64, max_len: usize| -> Option<String> {
		let mut buf = Vec::with_capacity(32);
		for i in 0..max_len {
			let mut b = [0u8; 1];
			if !read_v(va + i as u64, &mut b) {
				return None;
			}
			if b[0] == 0 {
				break;
			}
			buf.push(b[0]);
		}
		String::from_utf8(buf).ok()
	};

	let (num_sections, opt, opt_size, export_dir_rva, export_dir_size, num_names, funcs_rva, names_rva, ords_rva) =
		if let Some(mz) = r16(base) {
			if mz != 0x5A4D {
				return None;
			}
			let lfanew = r32(base + 0x3C)? as u64;
			if lfanew == 0 || lfanew > 0x1000 {
				return None;
			}
			let pe = base + lfanew;
			if r32(pe)? != 0x0000_4550 {
				return None;
			}
			let num_sections = r16(pe + 6)?;
			let opt_size = r16(pe + 20)? as u64;
			let opt = pe + 24;
			if r16(opt)? != 0x010B {
				return None;
			}
			let export_dir_rva = r32(opt + 96)? as u64;
			let export_dir_size = r32(opt + 100).unwrap_or(0) as u64;
			if export_dir_rva == 0 {
				return None;
			}
			let exp = base + export_dir_rva;
			let name_rva = r32(exp + 12)? as u64;
			let dll_name = rcstr(base + name_rva, 64)?;
			if !dll_name.eq_ignore_ascii_case("USER32.dll") {
				return None;
			}
			let num_names = r32(exp + 24)?.min(4096) as u64;
			let funcs_rva = r32(exp + 28)? as u64;
			let names_rva = r32(exp + 32)? as u64;
			let ords_rva = r32(exp + 36)? as u64;
			(num_sections, opt, opt_size, export_dir_rva, export_dir_size, num_names, funcs_rva, names_rva, ords_rva)
		} else if is_win9x {
			let (export_dir_rva, num_names, funcs_rva, names_rva, ords_rva) =
				find_headerless_user32_export_dir(&read_v, base)?;
			(0u16, 0u64, 0u64, export_dir_rva, 0u64, num_names, funcs_rva, names_rva, ords_rva)
		} else {
			return None;
		};

	let change_name = if is_win9x { "ChangeDisplaySettingsA" } else { "ChangeDisplaySettingsW" };
	let hook_names = if is_win9x { HOOK_NAMES_9X } else { HOOK_NAMES_NT };

	let mut change_va = None;
	let mut hooks = Vec::new();
	let mut unmapped_hooks = Vec::new();
	let mut shell = User32ShellApi::default();
	for i in 0..num_names {
		let Some(nrva) = r32(base + names_rva + i * 4).map(|v| v as u64) else { continue };
		let Some(fname) = rcstr(base + nrva, 64) else { continue };
		let is_change = fname == change_name;
		let hook_match = hook_names
			.iter()
			.enumerate()
			.find(|&(_, &h)| h == fname)
			.map(|(idx, &h)| (h, idx as u8));
		let is_shell_exp = is_shell_export_name(&fname, is_win9x);
		if !is_change && hook_match.is_none() && !is_shell_exp {
			continue;
		}
		let Some(ord) = r16(base + ords_rva + i * 2).map(|v| v as u64) else { continue };
		let Some(fn_rva) = r32(base + funcs_rva + ord * 4).map(|v| v as u64) else { continue };
		if export_dir_size > 0 && fn_rva >= export_dir_rva && fn_rva < export_dir_rva + export_dir_size {
			continue;
		}
		let fn_va = base + fn_rva;
		if is_change {
			change_va = Some(fn_va);
		}
		if is_shell_exp {
			record_shell_export(&mut shell, &fname, fn_va, is_win9x);
		}
		if let Some((hname, priority)) = hook_match {
			let mut orig = [0u8; 3];
			if let Some(phys) = tr3(fn_va) {
				if read_v(fn_va, &mut orig) {
					hooks.push(EntryHook {
						va: fn_va,
						phys,
						orig,
						armed: false,
						name: hname,
						priority,
					});
					continue;
				}
			}
			unmapped_hooks.push((fn_va, hname, priority));
		}
	}
	hooks.sort_by_key(|h| h.priority);

	let change_display_va = match change_va {
		Some(v) => v,
		None => {
			if std::env::var_os("VIBEBOX_RESIZE_LOG").is_some() {
				eprintln!("[display-resize] USER32(pg) at {base:#x} (win9x={is_win9x}): missing {change_name} (num_names={num_names})");
			}
			return None;
		}
	};
	if hooks.is_empty() {
		if std::env::var_os("VIBEBOX_RESIZE_LOG").is_some() {
			eprintln!("[display-resize] USER32(pg) at {base:#x} (win9x={is_win9x}): 0 mapped hooks (change={change_display_va:#x})");
		}
		return None;
	}

	let find_pad = |fn_va: u64| -> Option<u64> {
		let page_start = fn_va & !0xFFF;
		let start = fn_va.saturating_sub(16).max(page_start);
		let len = (fn_va - start) as usize;
		if len >= 3 {
			let mut buf = [0u8; 16];
			if read_v(start, &mut buf[..len]) {
				for i in (0..=len - 3).rev() {
					let b = buf[i];
					if (b == 0x90 || b == 0xCC) && buf[i + 1] == b && buf[i + 2] == b {
						let cand = start + i as u64;
						if tr3(cand).is_some() {
							return Some(cand);
						}
					}
				}
			}
		}
		find_padding_in_page(&read_v, |a| tr3(a).is_some(), page_start)
	};

	let mut ret_va = find_pad(change_display_va);
	if ret_va.is_none() {
		for h in &hooks {
			if let Some(va) = find_pad(h.va) {
				ret_va = Some(va);
				break;
			}
		}
	}
	if ret_va.is_none() {
		let sec_start = opt + opt_size;
		for s in 0..num_sections.min(32) as u64 {
			let sh = sec_start + s * 40;
			let Some(chars) = r32(sh + 36) else { continue };
			if chars & 0x2000_0000 == 0 {
				continue;
			}
			let Some(vsize) = r32(sh + 8).map(|v| v as u64) else { continue };
			let Some(vaddr) = r32(sh + 12).map(|v| v as u64) else { continue };
			let page_end = (vaddr + vsize + 0xFFF) & !0xFFF;
			let slack_rva = (vaddr + vsize + 3) & !3;
			if slack_rva + 3 <= page_end {
				let cand = base + slack_rva;
				if tr3(cand).is_some() {
					ret_va = Some(cand);
					break;
				}
			}
			let max_pages = ((vsize + 0xFFF) / 0x1000).min(96);
			for p in 0..max_pages {
				let page_va = base + ((vaddr + p * 0x1000) & !0xFFF);
				if let Some(va) = find_padding_in_page(&read_v, |a| tr3(a).is_some(), page_va) {
					ret_va = Some(va);
					break;
				}
			}
			if ret_va.is_some() {
				break;
			}
		}
	}
	let (ret_va, ret_phys, ret_orig) = match ret_va {
		Some(v) => {
			let rp = tr3(v)?;
			let mut orig = [0u8; 3];
			read_v(v, &mut orig);
			(v, rp, orig)
		}
		None => (0u64, [0u64; 3], [0u8; 3]),
	};

	Some(User32Target {
		base_va: base,
		is_64bit: false,
		is_win9x,
		change_display_va,
		ret_va,
		ret_phys,
		ret_orig,
		ret_armed: false,
		hooks,
		unmapped_hooks,
		shell,
		get_proc_addr_va: 0,
	})
}

// ---------------------------------------------------------------------------
// Windows 3.1 (16-bit Standard Mode, SVGA256.DRV 8bpp) live arbitrary resize
// ---------------------------------------------------------------------------

const WIN31_PITCH_BYTES: u16 = 2048;
const WIN31_SCANLINES_PER_BANK: u16 = 32; // 65536 / 2048
const WIN31_WS_MINIMIZE: u32 = 0x2000_0000;
const WIN31_WS_VISIBLE: u32 = 0x1000_0000;
const WIN31_WS_MAXIMIZE: u32 = 0x0100_0000;
const WIN31_WS_CAPTION: u32 = 0x00C0_0000;

#[derive(Clone, Copy)]
struct Win16LdtDesc {
	base: u64,
	limit: u32,
	is_code: bool,
}

struct Win16NeModule {
	base: u64,
	limit: u32,
	auto_ds: u16,
	segs: Vec<u16>,
}

fn write_phys_u16(hw: &mut Hw, pa: u64, v: u16) {
	hw.write(pa, &v.to_le_bytes());
}

fn write_phys_u8(hw: &mut Hw, pa: u64, v: u8) {
	hw.write(pa, &[v]);
}

fn win16_ldt_desc(ram: &Ram, ldtr_base: u64, ldtr_limit: u32, sel: u16) -> Option<Win16LdtDesc> {
	let idx = (sel >> 3) as u32;
	let byte_off = idx.checked_mul(8)?;
	if byte_off.checked_add(7)? > ldtr_limit {
		return None;
	}
	let pa = ldtr_base.checked_add(byte_off as u64)?;
	let mut raw = [0u8; 8];
	if !ram.read_phys(pa, &mut raw) {
		return None;
	}
	let lo = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]);
	let hi = u32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]);
	let present = (hi & 0x8000) != 0;
	let dtype = (hi >> 8) & 0x1F;
	if !present || dtype == 0 {
		return None;
	}
	let base = (((lo >> 16) & 0xFFFF) | ((hi & 0xFF) << 16) | (hi & 0xFF00_0000)) as u64;
	let mut limit = (lo & 0xFFFF) | (hi & 0x000F_0000);
	if (hi & 0x0080_0000) != 0 {
		limit = (limit << 12) | 0xFFF;
	}
	if base.checked_add(limit as u64)? >= ram.len() as u64 {
		return None;
	}
	Some(Win16LdtDesc { base, limit, is_code: (dtype & 8) != 0 })
}

fn win16_find_ne_module(ram: &Ram, ldtr_base: u64, ldtr_limit: u32, target: &str) -> Option<Win16NeModule> {
	let count = ((ldtr_limit as usize + 1) / 8).min(8192);
	let target_bytes = target.as_bytes();
	for i in 1..count {
		let sel = ((i as u16) << 3) | 7;
		let Some(d) = win16_ldt_desc(ram, ldtr_base, ldtr_limit, sel) else {
			continue;
		};
		if d.is_code || d.limit < 0x40 {
			continue;
		}
		if read_phys_u16(ram, d.base) != Some(0x454E) {
			continue; // 'NE'
		}
		let res_off = read_phys_u16(ram, d.base + 0x26)? as u32;
		if res_off == 0 || res_off + 1 + target_bytes.len() as u32 > d.limit {
			continue;
		}
		let name_len = read_phys_u8(ram, d.base + res_off as u64)? as usize;
		if name_len != target_bytes.len() {
			continue;
		}
		let mut name_buf = [0u8; 32];
		if name_len > name_buf.len()
			|| !ram.read_phys(d.base + res_off as u64 + 1, &mut name_buf[..name_len])
		{
			continue;
		}
		if !name_buf[..name_len].eq_ignore_ascii_case(target_bytes) {
			continue;
		}
		let seg_count = read_phys_u16(ram, d.base + 0x1C)? as usize;
		let seg_tab = read_phys_u16(ram, d.base + 0x22)? as u32;
		let auto_ds = read_phys_u16(ram, d.base + 0x0E)?;
		if seg_count == 0 || seg_count > 128 || seg_tab + (seg_count as u32) * 10 > d.limit + 1 {
			continue;
		}
		let mut segs = Vec::with_capacity(seg_count);
		for s in 0..seg_count {
			let h = read_phys_u16(ram, d.base + seg_tab as u64 + (s as u64) * 10 + 8).unwrap_or(0);
			segs.push(if h != 0 { h | 7 } else { 0 });
		}
		return Some(Win16NeModule { base: d.base, limit: d.limit, auto_ds, segs });
	}
	None
}

fn win16_resolve_ordinal(ram: &Ram, m: &Win16NeModule, ord: u16) -> Option<(u16, u16)> {
	let mut pos = read_phys_u16(ram, m.base + 0x04)? as u32;
	for _ in 0..512 {
		if pos == 0 || pos + 6 > m.limit {
			break;
		}
		let first_ord = read_phys_u16(ram, m.base + pos as u64)?;
		let last_ord = read_phys_u16(ram, m.base + pos as u64 + 2)?;
		let next_bundle = read_phys_u16(ram, m.base + pos as u64 + 4)? as u32;
		if ord > first_ord && ord <= last_ord {
			let entry_off = pos + 6 + ((ord - first_ord - 1) as u32) * 5;
			if entry_off + 5 > m.limit + 1 {
				return None;
			}
			let seg_num = read_phys_u8(ram, m.base + entry_off as u64 + 2)? as usize;
			let off = read_phys_u16(ram, m.base + entry_off as u64 + 3)?;
			if seg_num == 0 || seg_num > m.segs.len() {
				return None;
			}
			let sel = m.segs[seg_num - 1];
			return (sel != 0).then_some((sel, off));
		}
		if next_bundle == 0 || next_bundle <= pos {
			break;
		}
		pos = next_bundle;
	}
	None
}

fn win16_find_sys_metrics_off(ram: &Ram, user_ds: Win16LdtDesc, old_w: u16, old_h: u16) -> Option<u32> {
	let mut off = 0x20u32;
	while off + 40 <= user_ds.limit {
		let a = user_ds.base + off as u64;
		if read_phys_u16(ram, a) == Some(old_w) && read_phys_u16(ram, a + 2) == Some(old_h) {
			let cx_vscroll = read_phys_u16(ram, a + 4).unwrap_or(0);
			let cy_hscroll = read_phys_u16(ram, a + 6).unwrap_or(0);
			let cy_caption = read_phys_u16(ram, a + 8).unwrap_or(0);
			let cx_border = read_phys_u16(ram, a + 10).unwrap_or(0);
			if (12..=24).contains(&cx_vscroll)
				&& cy_hscroll == cx_vscroll
				&& (16..=32).contains(&cy_caption)
				&& (1..=2).contains(&cx_border)
			{
				return Some(off);
			}
		}
		off += 2;
	}
	None
}

fn next_step_after_find_progman(hwnd_tray: u64, hwnd_progman: u64) -> ShellStep {
	if hwnd_progman == 0 {
		ShellStep::FindWorkerW
	} else if hwnd_tray == 0 {
		ShellStep::PosProgman
	} else {
		ShellStep::NotifyProgman
	}
}

fn next_step_after_notify_progman(hwnd_tray: u64) -> ShellStep {
	if hwnd_tray == 0 {
		// On NT 3.1 / 3.51 Progman shells, Progman's child is MDIClient and its grandchild
		// is the first MDI group window (not SHELLDLL_DefView / SysListView32).
		ShellStep::FindWorkerW
	} else {
		ShellStep::GetDefView
	}
}

fn clamp_win16_top_level_rect(
	left: i16,
	top: i16,
	right: i16,
	bottom: i16,
	style: u32,
	old_w: i16,
	old_h: i16,
	new_w: i16,
	new_h: i16,
) -> Option<(i16, i16, u16, u16, bool)> {
	if (style & WIN31_WS_MAXIMIZE) != 0 {
		return Some((-4, -4, (new_w + 8) as u16, (new_h + 8) as u16, true));
	}
	if (style & WIN31_WS_MINIMIZE) != 0 {
		return None;
	}
	let win_w = right.saturating_sub(left);
	let win_h = bottom.saturating_sub(top);
	// Snap full-viewport shells (such as Program Manager) even if a prior drag/resize left negative coords.
	if win_w >= old_w.saturating_sub(16) && win_h >= old_h.saturating_sub(16) {
		if left >= -8 && left < 0 && top >= -8 && top < 0 && right >= old_w - 4 && bottom >= old_h - 4 {
			return Some((-4, -4, (new_w + 8) as u16, (new_h + 8) as u16, true));
		}
		return Some((0, 0, new_w as u16, new_h as u16, true));
	}
	if left < 0 || top < 0 || right > new_w || bottom > new_h {
		let cw = win_w.clamp(120.min(new_w), new_w);
		let ch = win_h.clamp(80.min(new_h), new_h);
		let cx = left.clamp(0, new_w.saturating_sub(cw));
		let cy = top.clamp(0, new_h.saturating_sub(ch));
		return Some((cx, cy, cw as u16, ch as u16, false));
	}
	None
}

fn clamp_win16_mdi_child_rect(
	rel_left: i16,
	rel_top: i16,
	width: i16,
	height: i16,
	mdi_w: i16,
	mdi_h: i16,
) -> Option<(i16, i16, u16, u16)> {
	if mdi_w <= 0 || mdi_h <= 0 {
		return None;
	}
	if rel_left < 0 || rel_top < 0 || rel_left.saturating_add(width) > mdi_w || rel_top.saturating_add(height) > mdi_h {
		let cw = width.clamp(120.min(mdi_w), mdi_w);
		let ch = height.clamp(60.min(mdi_h), mdi_h);
		let cx = rel_left.clamp(0, mdi_w.saturating_sub(cw));
		let cy = rel_top.clamp(0, mdi_h.saturating_sub(ch));
		return Some((cx, cy, cw as u16, ch as u16));
	}
	None
}

fn win16_find_desktop_hwnd(ram: &Ram, user_ds: Win16LdtDesc, old_w: u16, old_h: u16) -> Option<u16> {
	let mut off = 0x400u32;
	while off + 0x2C <= user_ds.limit {
		let a = user_ds.base + off as u64;
		if read_phys_u16(ram, a) == Some(0)
			&& read_phys_u16(ram, a + 4) == Some(0)
			&& read_phys_u16(ram, a + 6) == Some(0)
		{
			let child = read_phys_u16(ram, a + 2).unwrap_or(0);
			if child != 0
				&& (child as u32) < user_ds.limit
				&& read_phys_u16(ram, a + 0x08) == Some(0)
				&& read_phys_u16(ram, a + 0x0A) == Some(0)
				&& read_phys_u16(ram, a + 0x0C) == Some(old_w)
				&& read_phys_u16(ram, a + 0x0E) == Some(old_h)
				&& read_phys_u16(ram, a + 0x10) == Some(0)
				&& read_phys_u16(ram, a + 0x12) == Some(0)
				&& read_phys_u16(ram, a + 0x14) == Some(old_w)
				&& read_phys_u16(ram, a + 0x16) == Some(old_h)
			{
				return Some(off as u16);
			}
		}
		off += 2;
	}
	None
}

fn win16_find_code_slack(
	ram: &Ram,
	ldtr_base: u64,
	ldtr_limit: u32,
	sel: u16,
) -> Option<(u16, u16, [u64; 3], [u8; 3])> {
	let d = win16_ldt_desc(ram, ldtr_base, ldtr_limit, sel)?;
	if !d.is_code || d.limit < 8 {
		return None;
	}
	let end = d.limit.min(0xFFFE);
	let tail_start = end.saturating_sub(7);
	let mut tail = [0u8; 8];
	if !ram.read_phys(d.base + tail_start as u64, &mut tail) {
		return None;
	}
	// Require 8 contiguous 0x00 or 0x90 alignment-padding bytes at the very end of the
	// code segment so TRAP_RET never lands inside live instruction immediates or INT 3 traps.
	if !tail.iter().all(|&x| x == 0x00 || x == 0x90) {
		return None;
	}
	let off = end.saturating_sub(2);
	let pa0 = d.base + off as u64;
	let orig = [tail[5], tail[6], tail[7]];
	Some((sel, off as u16, [pa0, pa0 + 1, pa0 + 2], orig))
}

impl DisplayResizer {
	/// Performs a live arbitrary-resolution display resize on a running Windows 3.1 Standard Mode
	/// (SVGA256.DRV 8bpp) guest and arms a non-blocking Win16 message-loop batch to resize and
	/// repaint Program Manager and any maximized top-level windows.
	pub fn request_win31(&mut self, cpu: &Cpu, hw: &mut Hw, width: u32, height: u32) -> bool {
		if cpu.sys.paging() || !hw.svga.is_enabled() || hw.svga.bpp != 8 {
			return false;
		}
		// Win3.1 Standard Mode (DOSX) frequently dips into real mode for BIOS/idle waits
		// (e.g. cs=F000 HLT). Reuse the last valid LDT descriptor table during real-mode dips,
		// but invalidate it if protected mode reports a cleared/small LDTR or if the cached
		// table no longer contains the Win16 DISPLAY module (DOSX exit/relaunch).
		let used_cached_ldtr;
		let (ldtr_base, ldtr_limit) = if cpu.sys.protected() {
			if cpu.sys.ldtr.limit >= 0x40 {
				let ldtr = (cpu.sys.ldtr.base, cpu.sys.ldtr.limit);
				self.win16_ldtr = Some(ldtr);
				used_cached_ldtr = false;
				ldtr
			} else {
				self.win16_ldtr = None;
				return false;
			}
		} else if let Some(cached) = self.win16_ldtr {
			used_cached_ldtr = true;
			cached
		} else {
			return false;
		};
		let new_w = (width / 8 * 8).clamp(640, 2048) as u16;
		let new_h = (height / 2 * 2).clamp(480, 1600) as u16;
		let old_w = hw.svga.xres as u16;
		let old_h = hw.svga.yres as u16;
		if old_w == new_w && old_h == new_h {
			self.win16_pending_resize = None;
			return true;
		}
		// Never clobber an in-flight Win16 call stack; remember the latest size and apply on return.
		// If the in-flight batch already timed out (aborted), report false rather than queuing a
		// pending resize that on_win16_ret_trap will discard.
		if let Some(b) = self.win16_batch.as_ref() {
			if b.saved.is_some() {
				if b.aborted {
					return false;
				}
				self.win16_pending_resize = Some((width, height));
				return true;
			}
		}
		self.disarm_win16(hw);
		self.win16_batch = None;

		let Some(mod_disp) = win16_find_ne_module(&hw.ram, ldtr_base, ldtr_limit, "DISPLAY") else {
			if used_cached_ldtr {
				self.win16_ldtr = None;
			}
			return false;
		};
		let Some(mod_gdi) = win16_find_ne_module(&hw.ram, ldtr_base, ldtr_limit, "GDI") else {
			return false;
		};
		let Some(mod_user) = win16_find_ne_module(&hw.ram, ldtr_base, ldtr_limit, "USER") else {
			return false;
		};
		if mod_disp.segs.len() < 17
			|| mod_disp.auto_ds < 1
			|| mod_gdi.auto_ds < 1
			|| mod_user.auto_ds < 2
		{
			return false;
		}

		let (Some(d_disp1), Some(d_disp2), Some(d_disp5), Some(d_disp_bank), Some(d_disp_ds)) = (
			win16_ldt_desc(&hw.ram, ldtr_base, ldtr_limit, mod_disp.segs[0]),
			win16_ldt_desc(&hw.ram, ldtr_base, ldtr_limit, mod_disp.segs[1]),
			win16_ldt_desc(&hw.ram, ldtr_base, ldtr_limit, mod_disp.segs[4]),
			win16_ldt_desc(&hw.ram, ldtr_base, ldtr_limit, mod_disp.segs[10]),
			win16_ldt_desc(&hw.ram, ldtr_base, ldtr_limit, mod_disp.segs[mod_disp.auto_ds as usize - 1]),
		) else {
			return false;
		};
		// Segment 7 (DISPLAY.7) is discardable in Standard Mode and may be marked not-present
		// until first use; patch its scanline pitch whenever it is resident.
		let d_disp7 = win16_ldt_desc(&hw.ram, ldtr_base, ldtr_limit, mod_disp.segs[6]);
		let (Some(d_gdi_ds), Some(d_user44), Some(d_user_ds)) = (
			win16_ldt_desc(&hw.ram, ldtr_base, ldtr_limit, mod_gdi.segs[mod_gdi.auto_ds as usize - 1]),
			win16_ldt_desc(&hw.ram, ldtr_base, ldtr_limit, mod_user.segs[mod_user.auto_ds as usize - 2]),
			win16_ldt_desc(&hw.ram, ldtr_base, ldtr_limit, mod_user.segs[mod_user.auto_ds as usize - 1]),
		) else {
			return false;
		};

		// Verify SVGA256.DRV instruction signatures before patching.
		if d_disp1.limit < 0x2AD5
			|| d_disp2.limit < 0x10DC
			|| d_disp5.limit < 0x245
			|| d_disp_bank.limit < 0x18
			|| read_phys_u8(&hw.ram, d_disp1.base + 0x1A80) != Some(0x3D)
			|| read_phys_u8(&hw.ram, d_disp1.base + 0x2903) != Some(0xBA)
			|| read_phys_u8(&hw.ram, d_disp_bank.base + 0x0D) != Some(0x80)
			|| read_phys_u8(&hw.ram, d_disp_bank.base + 0x0E) != Some(0xFA)
		{
			return false;
		}

		let Some(sys_met_off) = win16_find_sys_metrics_off(&hw.ram, d_user_ds, old_w, old_h) else {
			return false;
		};
		let Some(hwnd_desktop) = win16_find_desktop_hwnd(&hw.ram, d_user_ds, old_w, old_h) else {
			return false;
		};

		// Track whether we are transitioning out of the initial 1024px pitch before promoting to 2048px.
		let promoted_now = !self.win16_promoted_pitch || hw.svga.virt_width != WIN31_PITCH_BYTES as u32;
		// 1. Promote SVGA256.DRV to 2048-byte scanline pitch (32 scanlines/bank, 127-bank limit).
		if promoted_now {
			write_phys_u8(hw, d_disp_bank.base + 0x0F, 0x7F);
			for off in [0x2904u64, 0x2A7E, 0x2AD1] {
				if matches!(read_phys_u16(&hw.ram, d_disp1.base + off), Some(0x0400) | Some(WIN31_PITCH_BYTES)) {
					write_phys_u16(hw, d_disp1.base + off, WIN31_PITCH_BYTES);
				}
			}
			if matches!(read_phys_u16(&hw.ram, d_disp2.base + 0x722), Some(0x0400) | Some(WIN31_PITCH_BYTES)) {
				write_phys_u16(hw, d_disp2.base + 0x722, WIN31_PITCH_BYTES);
			}
			if read_phys_u8(&hw.ram, d_disp2.base + 0x10C7) == Some(0xC1)
				&& read_phys_u8(&hw.ram, d_disp2.base + 0x10C8) == Some(0xEA)
			{
				write_phys_u8(hw, d_disp2.base + 0x10C9, 5);
			}
			if read_phys_u8(&hw.ram, d_disp2.base + 0x10D6) == Some(0xC1)
				&& read_phys_u8(&hw.ram, d_disp2.base + 0x10D7) == Some(0xE9)
			{
				write_phys_u8(hw, d_disp2.base + 0x10D8, 5);
			}
			for off in [0x210u64, 0x241] {
				if matches!(read_phys_u16(&hw.ram, d_disp5.base + off), Some(0x0400) | Some(WIN31_PITCH_BYTES)) {
					write_phys_u16(hw, d_disp5.base + off, WIN31_PITCH_BYTES);
				}
			}
			if let Some(d_disp7) = d_disp7 {
				if d_disp7.limit >= 0xB0
					&& matches!(read_phys_u16(&hw.ram, d_disp7.base + 0xAB), Some(0x0400) | Some(WIN31_PITCH_BYTES))
				{
					write_phys_u16(hw, d_disp7.base + 0xAB, WIN31_PITCH_BYTES);
				}
			}
			self.win16_promoted_pitch = true;
		} else if let Some(d_disp7) = d_disp7 {
			if d_disp7.limit >= 0xB0 && read_phys_u16(&hw.ram, d_disp7.base + 0xAB) == Some(0x0400) {
				write_phys_u16(hw, d_disp7.base + 0xAB, WIN31_PITCH_BYTES);
			}
		}

		// 2. Update SVGA256.DRV screen/cursor clamps and DGROUP screen size.
		write_phys_u16(hw, d_disp1.base + 0x1A81, new_w);
		write_phys_u16(hw, d_disp1.base + 0x1A86, new_w - 1);
		write_phys_u16(hw, d_disp1.base + 0x1A91, new_h);
		write_phys_u16(hw, d_disp1.base + 0x1A96, new_h - 1);
		write_phys_u16(hw, d_disp1.base + 0x2516, new_w);
		write_phys_u16(hw, d_disp1.base + 0x28D1, new_w.saturating_sub(0x30));
		write_phys_u16(hw, d_disp1.base + 0x28D7, new_w.saturating_sub(0x30));
		write_phys_u16(hw, d_disp1.base + 0x28F7, new_h - 1);
		write_phys_u16(hw, d_disp1.base + 0x28FD, new_h - 1);
		write_phys_u16(hw, d_disp2.base + 0x6D2, new_w);
		write_phys_u16(hw, d_disp2.base + 0x6D8, new_w);
		if d_disp_ds.limit >= 0x102 {
			write_phys_u16(hw, d_disp_ds.base + 0xFE, new_w);
			write_phys_u16(hw, d_disp_ds.base + 0x100, new_h);
		}

		// 3. Patch screen PDEVICE (bmType=0x024F, bmWidth=old_w, bmHeight=old_h).
		let ldt_count = ((ldtr_limit as usize + 1) / 8).min(8192);
		for i in 1..ldt_count {
			let sel = ((i as u16) << 3) | 7;
			let Some(d) = win16_ldt_desc(&hw.ram, ldtr_base, ldtr_limit, sel) else {
				continue;
			};
			if d.is_code || d.limit < 0x1C {
				continue;
			}
			if read_phys_u16(&hw.ram, d.base) == Some(0x024F)
				&& read_phys_u16(&hw.ram, d.base + 2) == Some(old_w)
				&& read_phys_u16(&hw.ram, d.base + 4) == Some(old_h)
			{
				write_phys_u16(hw, d.base + 2, new_w);
				write_phys_u16(hw, d.base + 4, new_h);
				write_phys_u16(hw, d.base + 6, WIN31_PITCH_BYTES);
				write_phys_u16(hw, d.base + 0x18, WIN31_SCANLINES_PER_BANK);
			}
		}

		// 4. Patch GDI DGROUP (GDIINFO + screen HRGN / DC visrgns).
		let mut off = 0u32;
		while off + 3 <= d_gdi_ds.limit {
			let a = d_gdi_ds.base + off as u64;
			if read_phys_u16(&hw.ram, a) == Some(old_w) && read_phys_u16(&hw.ram, a + 2) == Some(old_h) {
				write_phys_u16(hw, a, new_w);
				write_phys_u16(hw, a + 2, new_h);
			}
			off += 2;
		}
		let mut off = 4u32;
		while off + 5 <= d_gdi_ds.limit {
			let a = d_gdi_ds.base + off as u64;
			if read_phys_u16(&hw.ram, a - 4) == Some(old_h)
				&& read_phys_u16(&hw.ram, a - 2) == Some(0)
				&& read_phys_u16(&hw.ram, a) == Some(old_w)
			{
				write_phys_u16(hw, a - 4, new_h);
				write_phys_u16(hw, a, new_w);
			}
			off += 2;
		}

		// 5. Patch USER:SEG44 (rcCursorClip + rcScreen next to ptCursor), clamping ptCursor/ptCursor2
		// inside the new clip rect so shrinking never leaves ptCursor out of bounds.
		let mut off = 0u32;
		while off + 3 <= d_user44.limit {
			let a = d_user44.base + off as u64;
			if read_phys_u16(&hw.ram, a) == Some(old_w) && read_phys_u16(&hw.ram, a + 2) == Some(old_h) {
				write_phys_u16(hw, a, new_w);
				write_phys_u16(hw, a + 2, new_h);
				if off >= 22
					&& read_phys_u16(&hw.ram, a - 4) == Some(0)
					&& read_phys_u16(&hw.ram, a - 2) == Some(0)
					&& read_phys_u16(&hw.ram, a - 22) == Some(0x0001)
					&& read_phys_u16(&hw.ram, a - 20) == Some(0x0002)
					&& read_phys_u16(&hw.ram, a - 18) == Some(0)
					&& read_phys_u16(&hw.ram, a - 16) == Some(0)
					&& read_phys_u16(&hw.ram, a - 14) == Some(0)
				{
					for pt_off in [off - 12, off - 8] {
						let pa = d_user44.base + pt_off as u64;
						if let (Some(rx), Some(ry)) = (read_phys_u16(&hw.ram, pa), read_phys_u16(&hw.ram, pa + 2)) {
							let cx = (rx as i16).clamp(0, new_w.saturating_sub(1) as i16) as u16;
							let cy = (ry as i16).clamp(0, new_h.saturating_sub(1) as i16) as u16;
							if cx != rx {
								write_phys_u16(hw, pa, cx);
							}
							if cy != ry {
								write_phys_u16(hw, pa + 2, cy);
							}
						}
					}
				}
			}
			off += 2;
		}

		// 6. Patch USER DGROUP (rgwSysMet, rcScreen, rgptMinMax, Desktop WND).
		let cy_caption = read_phys_u16(&hw.ram, d_user_ds.base + sys_met_off as u64 + 8).unwrap_or(20);
		write_phys_u16(hw, d_user_ds.base + sys_met_off as u64, new_w);
		write_phys_u16(hw, d_user_ds.base + sys_met_off as u64 + 2, new_h);
		write_phys_u16(hw, d_user_ds.base + sys_met_off as u64 + 32, new_w);
		write_phys_u16(hw, d_user_ds.base + sys_met_off as u64 + 34, new_h.saturating_sub(cy_caption));

		let global_end = d_user_ds.limit.saturating_sub(3).min(hwnd_desktop as u32);
		let mut off = sys_met_off + 88;
		while off <= global_end {
			let a = d_user_ds.base + off as u64;
			let v0 = read_phys_u16(&hw.ram, a).unwrap_or(0);
			let v1 = read_phys_u16(&hw.ram, a + 2).unwrap_or(0);
			if v0 == old_w && v1 == old_h {
				write_phys_u16(hw, a, new_w);
				write_phys_u16(hw, a + 2, new_h);
			} else if v0 == old_w.wrapping_add(8) && v1 == old_h.wrapping_add(8) {
				write_phys_u16(hw, a, new_w.wrapping_add(8));
				write_phys_u16(hw, a + 2, new_h.wrapping_add(8));
			}
			off += 2;
		}

		let desk_pa = d_user_ds.base + hwnd_desktop as u64;
		write_phys_u16(hw, desk_pa + 0x0C, new_w);
		write_phys_u16(hw, desk_pa + 0x0E, new_h);
		write_phys_u16(hw, desk_pa + 0x14, new_w);
		write_phys_u16(hw, desk_pa + 0x16, new_h);

		// 7. Reprogram Bochs VBE SVGA registers (8bpp, 2048-byte virtual pitch).
		let vbe_write = |hw: &mut Hw, idx: u16, val: u16| {
			hw.svga.io_write(0x01CE, 2, idx as u32);
			hw.svga.io_write(0x01CF, 2, val as u32);
		};
		vbe_write(hw, 0x04, 0x00); // disable
		vbe_write(hw, 0x01, new_w); // XRES
		vbe_write(hw, 0x02, new_h); // YRES
		vbe_write(hw, 0x03, 8); // BPP
		vbe_write(hw, 0x06, WIN31_PITCH_BYTES); // VIRT_WIDTH
		vbe_write(hw, 0x08, 0); // X_OFFSET
		vbe_write(hw, 0x09, 0); // Y_OFFSET
		// Keep banked 0xA0000 routing enabled for Win3.1 SVGA256.DRV (setting DISPI_LFB_ENABLED
		// routes 0xA0000 writes to planar VGA, corrupting the 640x480 boot splash). Always keep
		// DISPI_NOCLEARMEM (0x80) set so initial pitch promotion never wipes VRAM to black before
		// Win 3.1 repaints the desktop and Program Manager.
		let _ = promoted_now;
		vbe_write(hw, 0x04, 0x81);

		// 8. Build queued Win16 calls for ALL visible maximized/oversized top-level windows,
		// visible non-minimized MDI children (e.g. Progman groups), and desktop repaint.
		let mut move_specs: Vec<(u16, i16, i16, u16, u16, bool)> = Vec::new();
		let mut mdi_move_specs: Vec<(u16, i16, i16, u16, u16)> = Vec::new();
		let mut visible_windows: Vec<u16> = Vec::new();
		let mut hwnd = read_phys_u16(&hw.ram, desk_pa + 0x02).unwrap_or(0);
		for _ in 0..64 {
			if hwnd == 0 || (hwnd as u32) + 0x2C > d_user_ds.limit {
				break;
			}
			let a = d_user_ds.base + hwnd as u64;
			let style_lo = read_phys_u16(&hw.ram, a + 0x28).unwrap_or(0) as u32;
			let style_hi = read_phys_u16(&hw.ram, a + 0x2A).unwrap_or(0) as u32;
			let style = style_lo | (style_hi << 16);
			if (style & WIN31_WS_VISIBLE) != 0 {
				visible_windows.push(hwnd);
				let left = read_phys_u16(&hw.ram, a + 0x08).unwrap_or(0) as i16;
				let top = read_phys_u16(&hw.ram, a + 0x0A).unwrap_or(0) as i16;
				let right = read_phys_u16(&hw.ram, a + 0x0C).unwrap_or(0) as i16;
				let bottom = read_phys_u16(&hw.ram, a + 0x0E).unwrap_or(0) as i16;
				let top_moved = clamp_win16_top_level_rect(
					left,
					top,
					right,
					bottom,
					style,
					old_w as i16,
					old_h as i16,
					new_w as i16,
					new_h as i16,
				);
				if let Some((nx, ny, nw, nh, arrange_children)) = top_moved {
					move_specs.push((hwnd, nx, ny, nw, nh, arrange_children));
				}

				// Clamp any non-minimized/non-maximized MDI child (e.g. Progman group window) inside MDICLIENT.
				let hwnd_mdi = read_phys_u16(&hw.ram, a + 0x02).unwrap_or(0);
				if hwnd_mdi != 0 && (hwnd_mdi as u32) + 0x2C <= d_user_ds.limit {
					let mdi_a = d_user_ds.base + hwnd_mdi as u64;
					let mdi_cl = read_phys_u16(&hw.ram, mdi_a + 0x10).unwrap_or(0) as i16;
					let mdi_ct = read_phys_u16(&hw.ram, mdi_a + 0x12).unwrap_or(0) as i16;
					let mdi_cr = read_phys_u16(&hw.ram, mdi_a + 0x14).unwrap_or(0) as i16;
					let mdi_cb = read_phys_u16(&hw.ram, mdi_a + 0x16).unwrap_or(0) as i16;
					let (est_mdi_w, est_mdi_h) = if let Some((nx, ny, nw, nh, _)) = top_moved {
						let dx = (nw as i16).saturating_sub(right.saturating_sub(left));
						let dy = (nh as i16).saturating_sub(bottom.saturating_sub(top));
						let base_w = mdi_cr.saturating_sub(mdi_cl).saturating_add(dx).max(120);
						let base_h = mdi_cb.saturating_sub(mdi_ct).saturating_add(dy).max(80);
						let max_w = (new_w as i16).saturating_sub(nx.max(0)).max(120);
						let max_h = (new_h as i16).saturating_sub(ny.max(0)).max(80);
						(base_w.min(max_w), base_h.min(max_h))
					} else {
						(mdi_cr.saturating_sub(mdi_cl), mdi_cb.saturating_sub(mdi_ct))
					};
					let mut child = read_phys_u16(&hw.ram, mdi_a + 0x02).unwrap_or(0);
					for _ in 0..32 {
						if child == 0 || (child as u32) + 0x2C > d_user_ds.limit {
							break;
						}
						let ca = d_user_ds.base + child as u64;
						let c_style_lo = read_phys_u16(&hw.ram, ca + 0x28).unwrap_or(0) as u32;
						let c_style_hi = read_phys_u16(&hw.ram, ca + 0x2A).unwrap_or(0) as u32;
						let c_style = c_style_lo | (c_style_hi << 16);
						if (c_style & WIN31_WS_VISIBLE) != 0
							&& (c_style & WIN31_WS_MINIMIZE) == 0
							&& (c_style & WIN31_WS_MAXIMIZE) == 0
							&& (c_style & WIN31_WS_CAPTION) == WIN31_WS_CAPTION
						{
							let cl = read_phys_u16(&hw.ram, ca + 0x08).unwrap_or(0) as i16;
							let ct = read_phys_u16(&hw.ram, ca + 0x0A).unwrap_or(0) as i16;
							let cr = read_phys_u16(&hw.ram, ca + 0x0C).unwrap_or(0) as i16;
							let cb = read_phys_u16(&hw.ram, ca + 0x0E).unwrap_or(0) as i16;
							let rel_x = cl.saturating_sub(mdi_cl);
							let rel_y = ct.saturating_sub(mdi_ct);
							let cw = cr.saturating_sub(cl);
							let ch = cb.saturating_sub(ct);
							if let Some((cx, cy, nw, nh)) =
								clamp_win16_mdi_child_rect(rel_x, rel_y, cw, ch, est_mdi_w, est_mdi_h)
							{
								mdi_move_specs.push((child, cx, cy, nw, nh));
							}
						}
						child = read_phys_u16(&hw.ram, ca).unwrap_or(0);
					}
				}
			}
			hwnd = read_phys_u16(&hw.ram, a).unwrap_or(0);
		}

		let fn_wait = win16_resolve_ordinal(&hw.ram, &mod_user, 112);
		let fn_peek = win16_resolve_ordinal(&hw.ram, &mod_user, 109);
		let fn_get = win16_resolve_ordinal(&hw.ram, &mod_user, 108);
		let fn_move = win16_resolve_ordinal(&hw.ram, &mod_user, 56);
		let fn_inval = win16_resolve_ordinal(&hw.ram, &mod_user, 125);
		let fn_update = win16_resolve_ordinal(&hw.ram, &mod_user, 124);
		let fn_arrange = win16_resolve_ordinal(&hw.ram, &mod_user, 170);
		let fn_redraw = win16_resolve_ordinal(&hw.ram, &mod_user, 290);

		let mut calls = Vec::new();
		if let Some((msel, moff)) = fn_move {
			for &(h, x, y, w, ht, arrange_children) in &move_specs {
				calls.push(Win16CallSpec {
					sel: msel,
					off: moff,
					args: vec![h, x as u16, y as u16, w, ht, 0],
				});
				if arrange_children {
					if let Some((asel, aoff)) = fn_arrange {
						let child = read_phys_u16(&hw.ram, d_user_ds.base + h as u64 + 0x02).unwrap_or(0);
						if child != 0 {
							calls.push(Win16CallSpec { sel: asel, off: aoff, args: vec![child] });
						}
					}
				}
			}
			for &(ch, cx, cy, cw, ch_px) in &mdi_move_specs {
				calls.push(Win16CallSpec {
					sel: msel,
					off: moff,
					args: vec![ch, cx as u16, cy as u16, cw, ch_px, 0],
				});
			}
		}
		if let Some((asel, aoff)) = fn_arrange {
			calls.push(Win16CallSpec { sel: asel, off: aoff, args: vec![hwnd_desktop] });
		}
		if let Some((rsel, roff)) = fn_redraw {
			// RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW | RDW_ERASENOW | RDW_FRAME
			// covers desktop and all child windows in one pass without redundant InvalidateRect/UpdateWindow calls.
			calls.push(Win16CallSpec { sel: rsel, off: roff, args: vec![hwnd_desktop, 0, 0, 0, 0x0785] });
		} else {
			if let Some((isel, ioff)) = fn_inval {
				calls.push(Win16CallSpec { sel: isel, off: ioff, args: vec![0, 0, 0, 1] });
				for &vh in &visible_windows {
					calls.push(Win16CallSpec { sel: isel, off: ioff, args: vec![vh, 0, 0, 1] });
				}
			}
			if let Some((usel, uoff)) = fn_update {
				calls.push(Win16CallSpec { sel: usel, off: uoff, args: vec![hwnd_desktop] });
				for &vh in &visible_windows {
					calls.push(Win16CallSpec { sel: usel, off: uoff, args: vec![vh] });
				}
			}
		}

		let mut hooks = Vec::new();
		let mut ret_target: Option<(u16, u16, [u64; 3], [u8; 3])> = None;
		for proc in [fn_wait, fn_peek, fn_get].into_iter().flatten() {
			if ret_target.is_none() {
				if let Some((ssel, soff, sphys, sorig)) =
					win16_find_code_slack(&hw.ram, ldtr_base, ldtr_limit, proc.0)
				{
					ret_target = Some((ssel, soff, sphys, sorig));
				}
			}
			let Some(d) = win16_ldt_desc(&hw.ram, ldtr_base, ldtr_limit, proc.0) else {
				continue;
			};
			if (proc.1 as u32) + 3 > d.limit + 1 {
				continue;
			}
			let pa0 = d.base + proc.1 as u64;
			let phys = [pa0, pa0 + 1, pa0 + 2];
			let mut orig = [0u8; 3];
			if !hw.ram.read_phys(pa0, &mut orig) {
				continue;
			}
			if ret_target.is_none() {
				ret_target = Some((proc.0, proc.1, phys, orig));
			}
			write_phys_3(hw, &phys, &TRAP_ENTRY);
			hooks.push(EntryHook {
				va: ((proc.0 as u64) << 16) | (proc.1 as u64),
				phys,
				orig,
				armed: true,
				name: "win16",
				priority: 0,
			});
		}

		if !calls.is_empty() && !hooks.is_empty() {
			if let Some((ret_sel, ret_off, ret_phys, ret_orig)) = ret_target {
				self.win16_batch = Some(Win16ResizeBatch {
					hooks,
					ret_sel,
					ret_off,
					ret_phys,
					ret_orig,
					ret_armed: false,
					calls,
					saved: None,
					in_flight_instrs: 0,
					polls: 0,
					aborted: false,
				});
				if hw.chip.kbd_queue_len().0 == 0 {
					// Nudge Win3.1's message loop (Left Ctrl break) immediately so idle
					// GetMessage/WaitMessage returns into the armed entry trap before the
					// host pump burns its slice budget spinning with halted=false.
					hw.chip.push_scancode(0x9D);
					hw.service();
				}
			}
		}

		self.note(format!(
			"Win3.1 resized {old_w}x{old_h} -> {new_w}x{new_h} (pitch=2048, {} moved / {} visible windows)",
			move_specs.len(),
			visible_windows.len()
		));
		true
	}

	fn disarm_win16(&mut self, hw: &mut Hw) {
		if let Some(batch) = self.win16_batch.as_mut() {
			for h in &mut batch.hooks {
				if h.armed {
					if bytes_are(&hw.ram, &h.phys, &TRAP_ENTRY) {
						write_phys_3(hw, &h.phys, &h.orig);
					}
					h.armed = false;
				}
			}
			if batch.ret_armed {
				if bytes_are(&hw.ram, &batch.ret_phys, &TRAP_RET) {
					write_phys_3(hw, &batch.ret_phys, &batch.ret_orig);
				}
				batch.ret_armed = false;
			}
		}
	}

	fn poll_win16(&mut self, cpu: &Cpu, hw: &mut Hw, executed: u64) {
		if self.win16_batch.as_ref().is_some_and(|b| b.aborted) {
			// Keep TRAP_RET armed and batch intact so the guest can still restore cleanly
			// if it eventually returns from the timed-out call (re-arming if KVM unpatched it).
			if self.win16_batch.as_ref().is_some_and(|b| b.saved.is_some() && !b.ret_armed) {
				self.repatch_ret_after_kvm(hw);
			}
			return;
		}
		let mut timed_out_entry = false;
		let mut timed_out_in_flight: Option<u64> = None;
		let mut need_wake = false;
		if let Some(batch) = self.win16_batch.as_mut() {
			if batch.saved.is_some() {
				batch.in_flight_instrs = batch.in_flight_instrs.saturating_add(executed);
				let elapsed_ms = wall_clock_elapsed_ms(self.win16_started);
				if batch.in_flight_instrs >= IN_FLIGHT_TIMEOUT_INSTRS || elapsed_ms >= IN_FLIGHT_TIMEOUT_MS {
					batch.aborted = true;
					batch.calls.clear();
					self.win16_started = None;
					timed_out_in_flight = Some(batch.in_flight_instrs);
				}
			} else {
				batch.polls = batch.polls.saturating_add(1);
				if batch.polls > 600 {
					timed_out_entry = true;
				} else if (cpu.sys.halted && batch.polls % 4 == 1 || batch.polls % 16 == 1)
					&& hw.chip.kbd_queue_len().0 == 0
				{
					need_wake = true;
				}
			}
		}
		if let Some(instrs) = timed_out_in_flight {
			self.win16_pending_resize = None;
			self.note(format!(
				"Win16 resize batch timed out after {instrs} instructions; marking aborted (keeping TRAP_RET armed)"
			));
			return;
		}
		if timed_out_entry {
			// No call is in flight yet (saved is None), so the guest stack does not point to
			// TRAP_RET. Safe to disarm entry hooks and drop the batch.
			self.note("Win16 resize batch timed out waiting for entry trap".to_string());
			self.disarm_win16(hw);
			self.win16_batch = None;
			self.win16_pending_resize = None;
			return;
		}
		if need_wake {
			hw.chip.push_scancode(0x9D);
			hw.service();
		}
	}

	fn dispatch_next_win16_call(cpu: &mut Cpu, hw: &mut Hw, batch: &mut Win16ResizeBatch) -> bool {
		if batch.calls.is_empty() {
			return false;
		}
		let call = batch.calls.remove(0);
		let ss_base = cpu.seg[SS].base;
		let orig_sp = (cpu.gpr[RSP] & 0xFFFF) as u16;
		if let Some(saved) = batch.saved.as_mut() {
			saved.expected_ret_sp = orig_sp;
		}
		let mut sp = orig_sp;
		for &arg in &call.args {
			sp = sp.wrapping_sub(2);
			write_phys_u16(hw, ss_base + sp as u64, arg);
		}
		sp = sp.wrapping_sub(2);
		write_phys_u16(hw, ss_base + sp as u64, batch.ret_sel);
		sp = sp.wrapping_sub(2);
		write_phys_u16(hw, ss_base + sp as u64, batch.ret_off);
		cpu.gpr[RSP] = (cpu.gpr[RSP] & !0xFFFF) | (sp as u64);
		if !cpu.load_segment(hw, CS, call.sel) {
			cpu.gpr[RSP] = (cpu.gpr[RSP] & !0xFFFF) | (orig_sp as u64);
			return false;
		}
		cpu.rip = call.off as u64;
		true
	}

	fn on_win16_entry_trap(&mut self, cpu: &mut Cpu, hw: &mut Hw) -> bool {
		let trap_ip = cpu.rip.wrapping_sub(3) & 0xFFFF;
		self.disarm_win16(hw);
		cpu.rip = trap_ip;

		let Some(mut batch) = self.win16_batch.take() else {
			return true;
		};
		if (cpu.gpr[RSP] & 0xFFFF) < 0x200 || batch.calls.is_empty() {
			self.win16_pending_resize = None;
			return true;
		}
		batch.saved = Some(Win16SavedState {
			gpr: cpu.gpr,
			rip: trap_ip,
			rflags: cpu.rflags,
			cs: cpu.seg[CS].selector,
			ds: cpu.seg[DS].selector,
			es: cpu.seg[ES].selector,
			ss: cpu.seg[SS].selector,
			expected_ret_sp: (cpu.gpr[RSP] & 0xFFFF) as u16,
		});
		batch.in_flight_instrs = 0;
		self.win16_started = wall_clock_now();

		write_phys_3(hw, &batch.ret_phys, &TRAP_RET);
		batch.ret_armed = true;

		if !Self::dispatch_next_win16_call(cpu, hw, &mut batch) {
			write_phys_3(hw, &batch.ret_phys, &batch.ret_orig);
			if let Some(saved) = batch.saved {
				cpu.gpr = saved.gpr;
				cpu.rip = saved.rip;
				cpu.rflags = saved.rflags;
				let _ = cpu.load_segment(hw, CS, saved.cs);
				let _ = cpu.load_segment(hw, DS, saved.ds);
				let _ = cpu.load_segment(hw, ES, saved.es);
				if cpu.seg[SS].selector != saved.ss {
					let _ = cpu.load_segment(hw, SS, saved.ss);
				}
			}
			self.win16_started = None;
			self.win16_pending_resize = None;
			self.last_result = Some(DISP_CHANGE_FAILED);
			self.note("Win16 resize batch failed to dispatch initial call: could not load CS selector".to_string());
			return true;
		}
		self.win16_batch = Some(batch);
		true
	}

	fn on_win16_ret_trap(&mut self, cpu: &mut Cpu, hw: &mut Hw) -> bool {
		let Some(mut batch) = self.win16_batch.take() else {
			return false;
		};
		// Check aborted before wrong_task so a timed-out Win16 batch disarms TRAP_RET and bails
		// instead of rewinding onto the armed trap forever.
		if !batch.aborted {
			if let Some(saved) = batch.saved.as_ref() {
				let cur_ss = cpu.seg[SS].selector;
				let cur_sp = (cpu.gpr[RSP] & 0xFFFF) as u16;
				let wrong_task = cur_ss != saved.ss || cur_sp != saved.expected_ret_sp;
				if wrong_task {
					if (cpu.rip & 0xFFFF) == batch.ret_off.wrapping_add(3) as u64 {
						cpu.rip = batch.ret_off as u64;
					}
					self.win16_batch = Some(batch);
					return true;
				}
			}
		}
		batch.in_flight_instrs = 0;
		let mut dispatch_failed = false;
		if !batch.aborted && !batch.calls.is_empty() {
			if Self::dispatch_next_win16_call(cpu, hw, &mut batch) {
				self.win16_started = wall_clock_now();
				self.win16_batch = Some(batch);
				return true;
			}
			dispatch_failed = true;
		}
		if batch.ret_armed {
			if bytes_are(&hw.ram, &batch.ret_phys, &TRAP_RET) {
				write_phys_3(hw, &batch.ret_phys, &batch.ret_orig);
			}
			batch.ret_armed = false;
		}
		if let Some(saved) = batch.saved {
			cpu.gpr = saved.gpr;
			cpu.rip = saved.rip;
			cpu.rflags = saved.rflags;
			let _ = cpu.load_segment(hw, CS, saved.cs);
			let _ = cpu.load_segment(hw, DS, saved.ds);
			let _ = cpu.load_segment(hw, ES, saved.es);
			if cpu.seg[SS].selector != saved.ss {
				let _ = cpu.load_segment(hw, SS, saved.ss);
			}
		}
		if batch.aborted {
			self.win16_started = None;
			self.note("timed-out Win16 resize batch hit TRAP_RET; restoring registers and disarming".to_string());
		} else if dispatch_failed {
			self.win16_started = None;
			self.last_result = Some(DISP_CHANGE_FAILED);
			self.win16_pending_resize = None;
			self.note("Win16 resize batch aborted: failed to load CS selector for queued Win16 call".to_string());
		} else {
			self.win16_started = None;
			self.last_result = Some(DISP_CHANGE_SUCCESSFUL);
			if let Some((pw, ph)) = self.win16_pending_resize.take() {
				let _ = self.request_win31(cpu, hw, pw, ph);
			}
		}
		true
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn fallback_modes_never_overflow_viewport() {
		// 1120x680: 1024x768 is taller than 680, so best fitting mode is 1024x640 (not jumping straight to 800x600).
		let m1120 = fallback_modes_for(1120, 680);
		assert_eq!(m1120[0], (1024, 640));
		assert!(m1120.iter().all(|&(w, h)| w <= 1120 && h <= 680));
		// 1300x760: 1280x720 fits cleanly first.
		let m1300 = fallback_modes_for(1300, 760);
		assert_eq!(m1300[0], (1280, 720));
		assert!(m1300.iter().all(|&(w, h)| w <= 1300 && h <= 760));
		// 1500x950: 1440x900 is the largest fitting standard mode.
		let m1500 = fallback_modes_for(1500, 950);
		assert_eq!(m1500[0], (1440, 900));
		assert!(m1500.iter().all(|&(w, h)| w <= 1500 && h <= 950));
		// Exact standard mode 1280x720 is excluded from its own fallbacks and prefers 1280x680 over 800x600.
		let m1280 = fallback_modes_for(1280, 720);
		assert!(!m1280.contains(&(1280, 720)));
		assert_eq!(m1280[0], (1280, 680));
		// Tiny viewport below 640x480 falls back to 640x480.
		assert_eq!(fallback_modes_for(500, 400), vec![(640, 480)]);
	}

	#[test]
	fn translate_and_bytes_work_in_chunked_ram() {
		// 32 MiB guest RAM with a 16 MiB flat cap so 0x0100_0000..0x0200_0000 lives in ChunkedRam.
		let mut ram = Ram::try_zeroed_with_flat_cap(32 * 1024 * 1024, 16 * 1024 * 1024).unwrap();
		assert!(ram.has_chunked());
		let chunk_pa: u64 = 20 * 1024 * 1024; // 0x0140_0000 (inside ChunkedRam)
		let pd_pa: u64 = 0x0010_0000; // flat RAM
		let pt_pa: u64 = 20 * 1024 * 1024 + 0x1000; // page table in ChunkedRam
		let target_va: u64 = 0x7700_0123;
		let pd_idx = (target_va >> 22) & 0x3FF;
		let pt_idx = (target_va >> 12) & 0x3FF;
		assert!(ram.write_phys(pd_pa + pd_idx * 4, &((pt_pa as u32) | 7).to_le_bytes()));
		assert!(ram.write_phys(pt_pa + pt_idx * 4, &((chunk_pa as u32) | 7).to_le_bytes()));
		assert!(ram.write_phys(chunk_pa + 0x123, &TRAP_ENTRY));

		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.sys.cr0 = 0x8000_0001; // PE | PG
		cpu.sys.cr3 = pd_pa;

		let phys = translate_3(&cpu, &ram, target_va).expect("translate_3 in ChunkedRam");
		assert_eq!(phys, [chunk_pa + 0x123, chunk_pa + 0x124, chunk_pa + 0x125]);
		assert!(bytes_are(&ram, &phys, &TRAP_ENTRY));
		let mut buf = [0u8; 3];
		assert!(read_guest_virt(&cpu, &ram, target_va, &mut buf));
		assert_eq!(buf, TRAP_ENTRY);
	}

	#[test]
	fn pe_dll_filter_rejects_non_dll_and_no_exports() {
		let mut page = vec![0u8; 0x1000];
		page[0] = b'M';
		page[1] = b'Z';
		page[0x3C..0x40].copy_from_slice(&0x80u32.to_le_bytes());
		page[0x80..0x84].copy_from_slice(b"PE\0\0");
		let opt = 0x80 + 24;
		page[opt..opt + 2].copy_from_slice(&0x010Bu16.to_le_bytes());
		page[opt + 28..opt + 32].copy_from_slice(&0x77E1_0000u32.to_le_bytes());
		// Missing IMAGE_FILE_DLL and export_dir_rva -> None
		assert_eq!(pe_dll_image_base(&page, false), None);
		// Set IMAGE_FILE_DLL but still no export_dir_rva -> None
		page[0x80 + 22..0x80 + 24].copy_from_slice(&0x2000u16.to_le_bytes());
		assert_eq!(pe_dll_image_base(&page, false), None);
		// Set export_dir_rva -> accepted
		page[opt + 96..opt + 100].copy_from_slice(&0x1000u32.to_le_bytes());
		assert_eq!(pe_dll_image_base(&page, false), Some((0x77E1_0000, false)));
	}

	#[test]
	fn fallback_modes_include_maximized_desktop_modes() {
		let m_max = fallback_modes_for(1860, 980);
		assert_eq!(m_max[0], (1856, 960));
		assert_eq!(m_max[1], (1840, 968));
		assert!(m_max.iter().all(|&(w, h)| w <= 1860 && h <= 980));

		let m_1840 = fallback_modes_for(1840, 970);
		assert_eq!(m_1840[0], (1840, 968));

		let m_1800 = fallback_modes_for(1800, 1000);
		assert_eq!(m_1800[0], (1760, 990));

		let m_1550 = fallback_modes_for(1550, 880);
		assert_eq!(m_1550[0], (1536, 864));

		let m_1364 = fallback_modes_for(1364, 770);
		assert_eq!(m_1364[0], (1360, 768));

		let m_1280 = fallback_modes_for(1280, 980);
		assert_eq!(m_1280[0], (1280, 960));

		let m_1200 = fallback_modes_for(1200, 900);
		assert_eq!(m_1200[0], (1152, 864));
	}

	fn write_vgapnp_entry(ram: &mut Ram, pa: u64, mode: u16, w: u16, h: u16, bpp: u16) {
		let stride = (w as u32) * (bpp as u32 / 8);
		let fb_size = (stride * h as u32).next_power_of_two().max(0x20_0000);
		assert!(ram.write_phys(pa + 0x06, &1u16.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x08, &0x0103u16.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x0A, &1u16.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x0C, &bpp.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x0E, &(w / 8).to_le_bytes()));
		assert!(ram.write_phys(pa + 0x10, &(h / 16).to_le_bytes()));
		assert!(ram.write_phys(pa + 0x12, &w.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x14, &h.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x16, &1u16.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x18, &stride.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x1C, &fb_size.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x24, &0x4F02u16.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x26, &mode.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x28, &crate::svga::LFB_BASE_DEFAULT.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x30, &fb_size.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x34, &fb_size.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x38, &(w as u32).to_le_bytes()));
	}

	fn write_framebuf_dm(ram: &mut Ram, pa: u64, w: u32, h: u32, bpp: u32) {
		assert!(ram.write_phys(pa, &FRAMEBUF_UTF16));
		assert!(ram.write_phys(pa + 68, &(DEVMODEW_SIZE as u16).to_le_bytes()));
		assert!(ram.write_phys(pa + 72, &(DM_BITSPERPEL | DM_PELSWIDTH | DM_PELSHEIGHT).to_le_bytes()));
		assert!(ram.write_phys(pa + 168, &bpp.to_le_bytes()));
		assert!(ram.write_phys(pa + 172, &w.to_le_bytes()));
		assert!(ram.write_phys(pa + 176, &h.to_le_bytes()));
	}

	fn write_vmi(ram: &mut Ram, pa: u64, len: u32, mode_idx: u32, w: u32, h: u32, bpp: u32) {
		let stride = w * (bpp / 8);
		let (rm, gm, bm): (u32, u32, u32) = if bpp == 32 {
			(0x00FF_0000, 0x0000_FF00, 0x0000_00FF)
		} else {
			(0x0000_F800, 0x0000_07E0, 0x0000_001F)
		};
		assert!(ram.write_phys(pa, &len.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x04, &mode_idx.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x08, &w.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x0C, &h.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x10, &stride.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x14, &1u32.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x18, &bpp.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x34, &rm.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x38, &gm.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x3C, &bm.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x44, &w.to_le_bytes()));
		assert!(ram.write_phys(pa + 0x48, &h.to_le_bytes()));
	}

	#[test]
	fn patch_vgapnp_and_win32k_dynamic_modes_in_ram() {
		let mut ram = Ram::zeroed(4 * 1024 * 1024);
		let vga_16 = 0x0020_0100u64;
		let vga_32 = vga_16 + VGAPNP_MODE_SIZE;
		write_vgapnp_entry(&mut ram, vga_16, VBE_LFB_DYNAMIC_16BPP, 1280, 720, 16);
		write_vgapnp_entry(&mut ram, vga_32, VBE_LFB_DYNAMIC_32BPP, 1280, 720, 32);

		let dm_anchor = 0x0030_0000u64;
		let dm_16 = dm_anchor + DEVMODEW_SIZE;
		let dm_32 = dm_anchor + 2 * DEVMODEW_SIZE;
		write_framebuf_dm(&mut ram, dm_anchor, 2560, 1440, 32);
		write_framebuf_dm(&mut ram, dm_16, 1280, 720, 16);
		write_framebuf_dm(&mut ram, dm_32, 1280, 720, 32);

		let cache = scan_guest_dynamic_modes(&ram, crate::svga::LFB_BASE_DEFAULT);
		assert_eq!(cache.vgapnp_modes, vec![(vga_16, VBE_LFB_DYNAMIC_16BPP), (vga_32, VBE_LFB_DYNAMIC_32BPP)]);
		assert_eq!(cache.win32k_devmodes, vec![(dm_16, 16), (dm_32, 32)]);

		let patched = apply_dynamic_mode_patches(&mut ram, &cache, 1800, 960, 32 * 1024 * 1024, None);
		assert_eq!(patched, 4);

		// Verify 32bpp vgapnp entry updated cleanly
		assert_eq!(read_phys_u16(&ram, vga_32 + 0x0E), Some(1800 / 8));
		assert_eq!(read_phys_u16(&ram, vga_32 + 0x10), Some(960 / 16));
		assert_eq!(read_phys_u16(&ram, vga_32 + 0x12), Some(1800));
		assert_eq!(read_phys_u16(&ram, vga_32 + 0x14), Some(960));
		assert_eq!(read_phys_u32(&ram, vga_32 + 0x18), Some(1800 * 4));
		assert_eq!(read_phys_u32(&ram, vga_32 + 0x1C), Some(0x80_0000));
		assert_eq!(read_phys_u32(&ram, vga_32 + 0x38), Some(1800));

		// Verify win32k DEVMODEW dynamic entries updated while 2560x1440 anchor is untouched
		assert_eq!(read_phys_u32(&ram, dm_anchor + 172), Some(2560));
		assert_eq!(read_phys_u32(&ram, dm_anchor + 176), Some(1440));
		assert_eq!(read_phys_u32(&ram, dm_16 + 172), Some(1800));
		assert_eq!(read_phys_u32(&ram, dm_16 + 176), Some(960));
		assert_eq!(read_phys_u32(&ram, dm_32 + 172), Some(1800));
		assert_eq!(read_phys_u32(&ram, dm_32 + 176), Some(960));

		// Re-validate cached entries still match and can be re-patched to a second arbitrary size
		assert!(is_vgapnp_dynamic_entry(&ram, vga_32, VBE_LFB_DYNAMIC_32BPP, crate::svga::LFB_BASE_DEFAULT));
		assert!(is_framebuf_devmode(&ram, dm_32, Some(32)));
		assert_eq!(apply_dynamic_mode_patches(&mut ram, &cache, 1840, 968, 32 * 1024 * 1024, None), 4);
		assert_eq!(read_phys_u16(&ram, vga_32 + 0x12), Some(1840));
		assert_eq!(read_phys_u16(&ram, vga_32 + 0x14), Some(968));
		assert_eq!(read_phys_u32(&ram, vga_32 + 0x18), Some(1840 * 4));
		assert_eq!(read_phys_u32(&ram, dm_32 + 172), Some(1840));
		assert_eq!(read_phys_u32(&ram, dm_32 + 176), Some(968));
	}

	#[test]
	fn patch_video_mode_information_in_ram() {
		let mut ram = Ram::zeroed(4 * 1024 * 1024);
		// Length = 0x74 entry matched by ModeIndex = 0x0161
		let vmi74 = 0x0022_0000u64;
		write_vmi(&mut ram, vmi74, 0x74, VBE_DYNAMIC_MODE_32BPP as u32, 1280, 720, 32);

		// Length = 0x50 array matched by anchor (2560x1440x32) followed by dynamic 32bpp mode
		let vmi50_anchor = 0x0024_0000u64;
		let vmi50_dyn = vmi50_anchor + 0x50;
		write_vmi(&mut ram, vmi50_anchor, 0x50, 30, 2560, 1440, 32);
		write_vmi(&mut ram, vmi50_dyn, 0x50, 31, 1280, 720, 32);

		let cache = scan_guest_dynamic_modes(&ram, crate::svga::LFB_BASE_DEFAULT);
		assert_eq!(cache.vmi_entries, vec![(vmi74, 0x74, 32), (vmi50_dyn, 0x50, 32)]);

		let patched = apply_dynamic_mode_patches(&mut ram, &cache, 1800, 960, 32 * 1024 * 1024, None);
		assert_eq!(patched, 2);

		for pa in [vmi74, vmi50_dyn] {
			assert_eq!(read_phys_u32(&ram, pa + 0x08), Some(1800));
			assert_eq!(read_phys_u32(&ram, pa + 0x0C), Some(960));
			assert_eq!(read_phys_u32(&ram, pa + 0x10), Some(1800 * 4));
			assert_eq!(read_phys_u32(&ram, pa + 0x44), Some(1800));
			assert_eq!(read_phys_u32(&ram, pa + 0x48), Some(960));
		}
		// Anchor remains 2560x1440
		assert_eq!(read_phys_u32(&ram, vmi50_anchor + 0x08), Some(2560));
		assert_eq!(read_phys_u32(&ram, vmi50_anchor + 0x0C), Some(1440));
	}

	#[test]
	fn patch_nt4_vbemp_dynamic_slot_in_ram() {
		let mut ram = Ram::zeroed(4 * 1024 * 1024);
		let mn_base = 0x0021_0000u64;
		let mode_nums: [u16; 12] = [
			0x4101, 0x4103, 0x4105, 0x4111, 0x4112, 0x4114,
			0x4115, 0x4117, 0x4118, 0x4140, 0x4141, 0x4142,
		];
		for (i, m) in mode_nums.iter().enumerate() {
			assert!(ram.write_phys(mn_base + (i as u64) * 2, &m.to_le_bytes()));
		}
		let mi_base = 0x0022_0000u64;
		for (idx, (w, h)) in [(640u16, 480u16), (800, 600), (1024, 768)].iter().enumerate() {
			let pa = mi_base + (idx as u64) * 0xFF;
			assert!(ram.write_phys(pa + 0x10, &(*w * 4).to_le_bytes()));
			assert!(ram.write_phys(pa + 0x12, &w.to_le_bytes()));
			assert!(ram.write_phys(pa + 0x14, &h.to_le_bytes()));
			assert!(ram.write_phys(pa + 0x18, &[1u8, 32u8]));
			assert!(ram.write_phys(pa + 0x28, &crate::svga::LFB_BASE_DEFAULT.to_le_bytes()));
		}

		let cache = scan_guest_dynamic_modes(&ram, crate::svga::LFB_BASE_DEFAULT);
		assert_eq!(cache.vbemp_nt4_pair, Some([(mi_base, mn_base + 18), (mi_base + 0xFF, mn_base + 20)]));

		let patched = apply_dynamic_mode_patches(&mut ram, &cache, 1280, 696, 32 * 1024 * 1024, None);
		assert_eq!(patched, 1);
		assert_eq!(read_phys_u16(&ram, mn_base + 18), Some(VBE_LFB_DYNAMIC_32BPP));
		assert_eq!(read_phys_u16(&ram, mi_base + 0x10), Some(1280 * 4));
		assert_eq!(read_phys_u16(&ram, mi_base + 0x32), Some(1280 * 4));
		assert_eq!(read_phys_u16(&ram, mi_base + 0x12), Some(1280));
		assert_eq!(read_phys_u16(&ram, mi_base + 0x14), Some(696));
	}

	#[test]
	fn shell_priority_never_stalls_win9x_or_unknown_process() {
		// Win95/98/Me have no NT PEB so proc_name is empty: never defer
		assert!(!should_defer_non_shell(true, "", 1));
		assert!(!should_defer_non_shell(true, "notepad.exe", 1));
		// NT with unavailable process name: never defer
		assert!(!should_defer_non_shell(false, "", 1));
		// NT shell processes: never defer
		assert!(!should_defer_non_shell(false, "explorer.exe", 1));
		assert!(!should_defer_non_shell(false, "progman.exe", 1));
		// NT non-shell app: defer briefly (up to SHELL_PRIORITY_POLLS), then proceed
		assert!(should_defer_non_shell(false, "notepad.exe", 1));
		assert!(should_defer_non_shell(false, "notepad.exe", SHELL_PRIORITY_POLLS));
		assert!(!should_defer_non_shell(false, "notepad.exe", SHELL_PRIORITY_POLLS + 1));
	}

	#[test]
	fn request_coalesces_duplicates_and_cancels_at_current_svga_size() {
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = crate::Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");
		m.board.hw.svga.enable = 1;
		m.board.hw.svga.xres = 1024;
		m.board.hw.svga.yres = 768;

		let mut resizer = DisplayResizer::default();
		resizer.request(&mut m.board.hw, 1280, 720, 32);
		assert!(resizer.is_active());
		resizer.pending.as_mut().unwrap().polls = 3;
		resizer.pending.as_mut().unwrap().attempts = 1;

		// Duplicate request for the same target must not reset polls or attempts.
		resizer.request(&mut m.board.hw, 1280, 720, 32);
		assert_eq!(resizer.pending.as_ref().unwrap().polls, 3);
		assert_eq!(resizer.pending.as_ref().unwrap().attempts, 1);

		// New target replaces pending and resets counters.
		resizer.request(&mut m.board.hw, 1440, 900, 32);
		assert_eq!(resizer.pending.as_ref().unwrap().width, 1440);
		assert_eq!(resizer.pending.as_ref().unwrap().polls, 0);

		// Request matching current SVGA size cancels pending cleanly when not in flight.
		resizer.request(&mut m.board.hw, 1024, 768, 32);
		assert!(!resizer.is_active());
	}

	#[test]
	fn shell_exports_resolve_nt_and_win9x_variants() {
		let mut nt = User32ShellApi::default();
		assert!(!nt.has_any());
		for (name, va) in [
			("FindWindowW", 0x1001),
			("FindWindowA", 0x9999),
			("GetWindow", 0x1002),
			("GetWindowRect", 0x1003),
			("SetWindowPos", 0x1004),
			("SendMessageTimeoutW", 0x1005),
			("SendNotifyMessageW", 0x1006),
			("PostMessageW", 0x1007),
			("RedrawWindow", 0x1008),
			("GetForegroundWindow", 0x1009),
			("IsZoomed", 0x100A),
			("IsWindowVisible", 0x100B),
		] {
			if is_shell_export_name(name, false) {
				record_shell_export(&mut nt, name, va, false);
			}
		}
		assert!(nt.has_any());
		assert_eq!(nt.find_window_va, 0x1001);
		assert_eq!(nt.get_window_va, 0x1002);
		assert_eq!(nt.get_window_rect_va, 0x1003);
		assert_eq!(nt.set_window_pos_va, 0x1004);
		assert_eq!(nt.send_msg_timeout_va, 0x1005);
		assert_eq!(nt.notify_va(), 0x1007);
		assert_eq!(nt.redraw_window_va, 0x1008);
		assert_eq!(nt.get_foreground_va, 0x1009);
		assert_eq!(nt.is_zoomed_va, 0x100A);
		assert_eq!(nt.is_window_visible_va, 0x100B);

		let mut w9x = User32ShellApi::default();
		for (name, va) in [
			("FindWindowW", 0x9999),
			("FindWindowA", 0x2001),
			("SendMessageTimeoutA", 0x2002),
			("PostMessageA", 0x2003),
			("RedrawWindow", 0x2004),
		] {
			if is_shell_export_name(name, true) {
				record_shell_export(&mut w9x, name, va, true);
			}
		}
		assert_eq!(w9x.find_window_va, 0x2001);
		assert_eq!(w9x.send_msg_timeout_va, 0x2002);
		assert_eq!(w9x.notify_va(), 0x2003);
		assert_eq!(w9x.redraw_window_va, 0x2004);
	}

	#[test]
	fn progman_shell_routing_distinguishes_nt3x_from_explorer() {
		// Progman-only shell (NT 3.1 / 3.51, hwnd_tray == 0): resize Progman directly and skip DefView/ListView.
		assert_eq!(next_step_after_find_progman(0, 0x10020), ShellStep::PosProgman);
		assert_eq!(next_step_after_notify_progman(0), ShellStep::FindWorkerW);
		assert_eq!(next_step_after_find_progman(0, 0), ShellStep::FindWorkerW);

		// Explorer shell (hwnd_tray != 0): skip PosProgman (Win10/11 deadlock workaround) and realign DefView/ListView.
		assert_eq!(next_step_after_find_progman(0x20010, 0x10020), ShellStep::NotifyProgman);
		assert_eq!(next_step_after_notify_progman(0x20010), ShellStep::GetDefView);
		assert_eq!(next_step_after_find_progman(0x20010, 0), ShellStep::FindWorkerW);
	}

	#[test]
	fn win16_window_clamping_keeps_progman_and_mdi_children_visible() {
		// Offscreen full-size un-maximized Progman snaps cleanly back to (0, 0, new_w, new_h).
		let snap = clamp_win16_top_level_rect(-215, -82, 809, 686, WIN31_WS_VISIBLE, 1024, 768, 1400, 702);
		assert_eq!(snap, Some((0, 0, 1400, 702, true)));

		// Normal non-fullscreen window drifted partially off top-left clamps strictly >= (0, 0).
		let clamped = clamp_win16_top_level_rect(-120, -45, 380, 255, WIN31_WS_VISIBLE, 1024, 768, 800, 520);
		assert_eq!(clamped, Some((0, 0, 500, 300, false)));

		// MDI child window drifted negatively or past new MDICLIENT bottom-right clamps strictly inside.
		let mdi = clamp_win16_mdi_child_rect(-30, -25, 420, 260, 1392, 640);
		assert_eq!(mdi, Some((0, 0, 420, 260)));
		let mdi_br = clamp_win16_mdi_child_rect(900, 500, 400, 300, 800, 500);
		assert_eq!(mdi_br, Some((400, 200, 400, 300)));
	}

	#[test]
	fn win16_code_slack_finds_trailing_padding_only() {
		let mut ram = Ram::zeroed(1024 * 1024);
		let ldtr_base = 0x0002_0000u64;
		let sel = 0x000Fu16; // index 1
		let code_base = 0x0004_0000u32;
		let limit = 0x0040u16;
		// Write LDT code descriptor (type=0x9A, present=1, D=0, limit=0x40, base=0x40000).
		let mut desc = [0u8; 8];
		desc[0..2].copy_from_slice(&limit.to_le_bytes());
		desc[2..4].copy_from_slice(&(code_base as u16).to_le_bytes());
		desc[4] = ((code_base >> 16) & 0xFF) as u8;
		desc[5] = 0x9A;
		desc[6] = 0x00;
		desc[7] = ((code_base >> 24) & 0xFF) as u8;
		assert!(ram.write_phys(ldtr_base + 8, &desc));

		// Fill with non-slack instructions: must return None.
		let non_slack = vec![0xCB; limit as usize + 1];
		assert!(ram.write_phys(code_base as u64, &non_slack));
		assert!(win16_find_code_slack(&ram, ldtr_base, 0x00FF, sel).is_none());

		// Place 8 trailing NOP bytes at offset 0x39..0x40: must return Some((sel, 0x3E, ...)).
		assert!(ram.write_phys(code_base as u64 + 0x39, &[0x90; 8]));
		let hit = win16_find_code_slack(&ram, ldtr_base, 0x00FF, sel).expect("slack found");
		assert_eq!(hit.0, sel);
		assert_eq!(hit.1, 0x3E);
		assert_eq!(hit.3, [0x90, 0x90, 0x90]);
	}

	#[test]
	fn dynamic_mode_cache_sets_and_clears_scanned_once() {
		let ram = Ram::zeroed(4 * 1024 * 1024);
		let mut cache = scan_guest_dynamic_modes(&ram, crate::svga::LFB_BASE_DEFAULT);
		assert!(cache.is_empty());
		assert!(cache.scanned_once);
		cache.clear();
		assert!(!cache.scanned_once);
	}

	#[test]
	fn scan_nt4_fallback_matches_cross_page_boundaries() {
		let mut ram = Ram::zeroed(4 * 1024 * 1024);
		// Place NT4_MODE_NUMS straddling 0x0020_F000 -> 0x0021_0000.
		let mn_base = 0x0020_FFF6u64;
		let mode_nums: [u16; 12] = [
			0x4101, 0x4103, 0x4105, 0x4111, 0x4112, 0x4114,
			0x4115, 0x4117, 0x4118, 0x4140, 0x4141, 0x4142,
		];
		for (i, m) in mode_nums.iter().enumerate() {
			assert!(ram.write_phys(mn_base + (i as u64) * 2, &m.to_le_bytes()));
		}
		// Place lfb_base (0xE000_0000) straddling 0x0021_F000 -> 0x0022_0000.
		let mi_base = 0x0021_FFD6u64;
		for (idx, (w, h)) in [(640u16, 480u16), (800, 600), (1024, 768)].iter().enumerate() {
			let pa = mi_base + (idx as u64) * 0xFF;
			assert!(ram.write_phys(pa + 0x10, &(*w * 4).to_le_bytes()));
			assert!(ram.write_phys(pa + 0x12, &w.to_le_bytes()));
			assert!(ram.write_phys(pa + 0x14, &h.to_le_bytes()));
			assert!(ram.write_phys(pa + 0x18, &[1u8, 32u8]));
			assert!(ram.write_phys(pa + 0x28, &crate::svga::LFB_BASE_DEFAULT.to_le_bytes()));
		}
		let cache = scan_guest_dynamic_modes(&ram, crate::svga::LFB_BASE_DEFAULT);
		assert!(cache.scanned_once);
		assert_eq!(cache.vbemp_nt4_pair, Some([(mi_base, mn_base + 18), (mi_base + 0xFF, mn_base + 20)]));

		// Also verify find_nt4_cached_framebuf_devmodes skips zero pages and finds all entries.
		let dm_pa = 0x0025_0080u64;
		let dm_pa2 = 0x0025_0480u64;
		write_framebuf_dm(&mut ram, dm_pa, 1280, 720, 32);
		write_framebuf_dm(&mut ram, dm_pa2, 1280, 720, 32);
		assert_eq!(find_nt4_cached_framebuf_devmodes(&ram, 1280, 720), vec![dm_pa, dm_pa2]);
		assert_eq!(find_nt4_cached_framebuf_devmodes(&ram, 1920, 1080), Vec::<u64>::new());
	}

	#[test]
	fn prewarm_on_restore_guards_invalid_cpu_and_svga() {
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = crate::Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");
		let mut resizer = DisplayResizer::default();
		// Real mode / zero CR3 / disabled SVGA must return cleanly without modifying state.
		m.cpu.sys.cr3 = 0;
		resizer.prewarm_on_restore(&m.cpu, &mut m.board.hw);
		assert!(resizer.target.is_none());
		assert!(!resizer.mode_cache.scanned_once);
		assert!(!resizer.is_active());
	}

	#[test]
	fn nt4_dm_slot_uses_initial_snapshot_dims_and_avoids_aliasing() {
		let mut ram = Ram::zeroed(4 * 1024 * 1024);
		let mi_base = 0x0021_0000u64;
		let mn_base = 0x0020_F000u64;
		for (idx, (w, h)) in [(640u16, 480u16), (800, 600), (1024, 768)].iter().enumerate() {
			let pa = mi_base + (idx as u64) * 0xFF;
			assert!(ram.write_phys(pa + 0x10, &(*w * 4).to_le_bytes()));
			assert!(ram.write_phys(pa + 0x12, &w.to_le_bytes()));
			assert!(ram.write_phys(pa + 0x14, &h.to_le_bytes()));
			assert!(ram.write_phys(pa + 0x18, &[1u8, 32u8]));
			assert!(ram.write_phys(pa + 0x28, &crate::svga::LFB_BASE_DEFAULT.to_le_bytes()));
		}
		// Place cached win32k DEVMODEWs for 800x600 (resize #1) and 1024x768 (initial snapshot).
		let dm_800 = 0x0025_0080u64;
		let dm_1024 = 0x0025_0400u64;
		write_framebuf_dm(&mut ram, dm_800, 800, 600, 32);
		write_framebuf_dm(&mut ram, dm_1024, 1024, 768, 32);

		let mut cache = DynamicModeCache {
			vbemp_nt4_pair: Some([(mi_base, mn_base), (mi_base + 0xFF, mn_base + 2)]),
			..Default::default()
		};

		// Resize #1: 1024x768 -> 800x600. Captures initial_nt4_dim=(1024, 768), patches slot 0.
		update_nt4_dm_slots(&ram, &mut cache, Some((1024, 768)));
		assert_eq!(cache.initial_nt4_dim, Some((1024, 768)));
		assert_eq!(cache.nt4_slot_parity, 0);
		assert_eq!(apply_dynamic_mode_patches(&mut ram, &cache, 800, 600, 16 * 1024 * 1024, Some((1024, 768))), 1);
		cache.last_nt4_dim = Some((800, 600));

		// Resize #2: 800x600 -> 1024x768. Flips to slot 1; slot 0 finds dm_800, slot 1 finds
		// dm_1024 (initial snapshot dims, NOT hardcoded 800x600).
		update_nt4_dm_slots(&ram, &mut cache, Some((800, 600)));
		assert_eq!(cache.nt4_slot_parity, 1);
		assert_eq!(cache.nt4_dm_slot, [Some(dm_800), Some(dm_1024)]);
		assert_eq!(apply_dynamic_mode_patches(&mut ram, &cache, 1024, 768, 16 * 1024 * 1024, Some((800, 600))), 2);
		// Current 800x600 DEVMODEW stays untouched at 800x600; slot 1 modeinfo and dm_1024 update.
		assert_eq!(read_phys_u32(&ram, dm_800 + 172), Some(800));
		assert_eq!(read_phys_u32(&ram, dm_800 + 176), Some(600));
		assert_eq!(read_phys_u32(&ram, dm_1024 + 172), Some(1024));
		assert_eq!(read_phys_u32(&ram, dm_1024 + 176), Some(768));
		assert_eq!(read_phys_u16(&ram, mi_base + 0xFF + 0x12), Some(1024));
		assert_eq!(read_phys_u16(&ram, mi_base + 0xFF + 0x14), Some(768));

		// If dm_1024 does not exist, slot 1 must remain None rather than aliasing dm_800.
		let mut ram_only_800 = Ram::zeroed(4 * 1024 * 1024);
		write_framebuf_dm(&mut ram_only_800, dm_800, 800, 600, 32);
		let mut cache2 = DynamicModeCache {
			vbemp_nt4_pair: Some([(mi_base, mn_base), (mi_base + 0xFF, mn_base + 2)]),
			last_nt4_dim: Some((800, 600)),
			initial_nt4_dim: Some((1024, 768)),
			..Default::default()
		};
		update_nt4_dm_slots(&ram_only_800, &mut cache2, Some((800, 600)));
		assert_eq!(cache2.nt4_dm_slot, [Some(dm_800), None]);

		// clear() resets initial_nt4_dim.
		cache.clear();
		assert_eq!(cache.initial_nt4_dim, None);
	}

	#[test]
	fn nt4_skips_active_devmodew_mutated_to_cur_svga() {
		let mut ram = Ram::zeroed(4 * 1024 * 1024);
		let mi_base = 0x0021_0000u64;
		let mn_base = 0x0020_F000u64;
		for (idx, (w, h)) in [(912u16, 684u16), (816, 612), (1024, 768)].iter().enumerate() {
			let pa = mi_base + (idx as u64) * 0xFF;
			assert!(ram.write_phys(pa + 0x10, &(*w * 4).to_le_bytes()));
			assert!(ram.write_phys(pa + 0x12, &w.to_le_bytes()));
			assert!(ram.write_phys(pa + 0x14, &h.to_le_bytes()));
			assert!(ram.write_phys(pa + 0x18, &[1u8, 32u8]));
			assert!(ram.write_phys(pa + 0x28, &crate::svga::LFB_BASE_DEFAULT.to_le_bytes()));
		}
		// Simulate win32k.sys after resize #1 (912x684) -> resize #2 (816x612):
		// dm_active was originally captured for slot 0 at 912x684, then win32k updated it in place
		// to 816x612 (cur_svga). dm_stale still holds 912x684. dm_freed is no longer valid.
		let dm_freed = 0x0025_0080u64;
		let dm_active = 0x0025_0200u64;
		let dm_stale = 0x0025_0400u64;
		write_framebuf_dm(&mut ram, dm_active, 816, 612, 32);
		write_framebuf_dm(&mut ram, dm_stale, 912, 684, 32);

		let cache = DynamicModeCache {
			vbemp_nt4_pair: Some([(mi_base, mn_base), (mi_base + 0xFF, mn_base + 2)]),
			nt4_orig_mn: [0x4140, 0x4141],
			nt4_slot_parity: 0,
			nt4_dm_slot: [Some(dm_freed), None],
			nt4_dm_extra: [vec![dm_active, dm_stale], Vec::new()],
			last_nt4_dim: Some((816, 612)),
			initial_nt4_dim: Some((1024, 768)),
			..Default::default()
		};

		// Resize #3 to 1280x720 while cur_svga is 816x612: patches modeinfo[0] + dm_stale (2),
		// skips dm_freed (invalid) and dm_active (matches cur_svga 816x612).
		let patched = apply_dynamic_mode_patches(
			&mut ram,
			&cache,
			1280,
			720,
			16 * 1024 * 1024,
			Some((816, 612)),
		);
		assert_eq!(patched, 2);
		assert_eq!(read_phys_u16(&ram, mn_base), Some(VBE_LFB_DYNAMIC_32BPP));
		assert_eq!(read_phys_u16(&ram, mn_base + 2), Some(0x4141));
		assert_eq!(read_phys_u16(&ram, mi_base + 0x12), Some(1280));
		assert_eq!(read_phys_u16(&ram, mi_base + 0x14), Some(720));
		assert_eq!(read_phys_u32(&ram, dm_active + 172), Some(816));
		assert_eq!(read_phys_u32(&ram, dm_active + 176), Some(612));
		assert_eq!(read_phys_u32(&ram, dm_stale + 172), Some(1280));
		assert_eq!(read_phys_u32(&ram, dm_stale + 176), Some(720));
	}

	#[test]
	fn in_flight_kvm_ret_va_allows_stack_trampoline() {
		let mut resizer = DisplayResizer::default();
		let make_call = |use_stack_trampoline: bool, ret_va: u64, aborted: bool| SavedCall {
			gpr: [0; 16],
			rip: 0x77E7_1000,
			rflags: 0x202,
			width: 800,
			height: 600,
			bpp: 32,
			include_bpp: true,
			is_64bit: false,
			is_win9x: false,
			is_shell: true,
			use_stack_trampoline,
			call_rsp: 0x0012_F000,
			ret_va,
			frame_size: 0x220,
			prev_xres: 1024,
			prev_yres: 768,
			aborted,
			phase: CallPhase::ChangeDisplay,
		};

		resizer.in_flight = Some(make_call(true, 0x0012_F210, false));
		assert_eq!(resizer.in_flight_kvm_ret_va(), Some((0x0012_F210, false)));

		resizer.in_flight = Some(make_call(true, 0x0012_F210, true));
		assert_eq!(resizer.in_flight_kvm_ret_va(), None);

		resizer.in_flight = Some(make_call(true, 0, false));
		assert_eq!(resizer.in_flight_kvm_ret_va(), None);

		// Verify unpatch_ret_for_kvm and repatch_ret_after_kvm work for stack trampolines
		// when ret_phys is tracked, and safely skip when ret_phys is zero.
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = crate::Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");
		let pa = 0x0020_0210u64;
		let orig = [0x90u8, 0x90, 0x90];
		assert!(m.board.hw.ram.write_phys(pa, &TRAP_RET));
		resizer.in_flight = Some(make_call(true, 0x0020_0210, false));
		resizer.target = Some(User32Target {
			base_va: 0x77E7_0000,
			is_64bit: false,
			is_win9x: false,
			change_display_va: 0x77E7_2000,
			ret_va: 0,
			ret_phys: [pa, pa + 1, pa + 2],
			ret_orig: orig,
			ret_armed: true,
			hooks: Vec::new(),
			unmapped_hooks: Vec::new(),
			shell: User32ShellApi::default(),
			get_proc_addr_va: 0,
		});
		resizer.unpatch_ret_for_kvm(&mut m.board.hw);
		assert!(bytes_are(&m.board.hw.ram, &[pa, pa + 1, pa + 2], &orig));
		resizer.repatch_ret_after_kvm(&mut m.board.hw);
		assert!(bytes_are(&m.board.hw.ram, &[pa, pa + 1, pa + 2], &TRAP_RET));

		// Safe no-op when ret_phys is unset on a stack trampoline target.
		resizer.target.as_mut().unwrap().ret_phys = [0, 0, 0];
		resizer.target.as_mut().unwrap().ret_armed = false;
		resizer.repatch_ret_after_kvm(&mut m.board.hw);
		assert!(!resizer.target.as_ref().unwrap().ret_armed);
	}

	#[test]
	fn discover_user32_phys_bails_fast_without_paging_or_svga() {
		let ram = Ram::zeroed(4 * 1024 * 1024);
		let mut cpu = Cpu::new(Mode::Bits32);
		// Real mode / no paging must return None immediately.
		assert!(discover_user32_phys(&cpu, &ram, 800, 600).is_none());
		// Protected mode + paging + CR3=0 must return None immediately.
		cpu.sys.cr0 = 0x8000_0001;
		cpu.sys.cr3 = 0;
		assert!(discover_user32_phys(&cpu, &ram, 800, 600).is_none());
		// Non-zero CR3 with inactive SVGA dimensions must return None immediately.
		cpu.sys.cr3 = 0x0010_0000;
		assert!(discover_user32_phys(&cpu, &ram, 0, 0).is_none());
	}

	#[test]
	fn prewarm_on_restore_skips_full_phys_scan_when_known_probes_miss() {
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = crate::Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");
		m.cpu.mode = Mode::Bits32;
		m.cpu.sys.cr0 = 0x8000_0001;
		m.cpu.sys.cr3 = 0x0010_0000;
		m.board.hw.svga.enable = 1;
		m.board.hw.svga.xres = 800;
		m.board.hw.svga.yres = 600;
		m.board.hw.svga.bpp = 32;
		let mut resizer = DisplayResizer::default();
		resizer.prewarm_on_restore(&m.cpu, &mut m.board.hw);
		assert!(resizer.target.is_none());
		assert!(!resizer.phys_scan_attempted);
		assert!(!resizer.mode_cache.scanned_once);
	}

	#[test]
	fn redraw_flags_include_sync_update_and_erase() {
		let flags = RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW | RDW_ERASENOW | RDW_FRAME;
		assert_eq!(flags, 0x0785);
	}

	#[test]
	fn shell_exports_include_system_parameters_info_and_has_all() {
		assert!(is_shell_export_name("SystemParametersInfoW", false));
		assert!(!is_shell_export_name("SystemParametersInfoW", true));
		assert!(is_shell_export_name("SystemParametersInfoA", true));
		assert!(!is_shell_export_name("SystemParametersInfoA", false));
		let mut shell = User32ShellApi::default();
		assert!(!shell.has_all());
		shell.find_window_va = 1;
		shell.get_window_va = 2;
		shell.get_window_rect_va = 3;
		shell.set_window_pos_va = 4;
		shell.send_msg_timeout_va = 5;
		shell.send_notify_msg_va = 6;
		shell.post_msg_va = 7;
		shell.redraw_window_va = 8;
		shell.get_foreground_va = 9;
		shell.is_zoomed_va = 10;
		shell.is_window_visible_va = 11;
		assert!(!shell.has_all());
		shell.system_params_info_va = 12;
		assert!(shell.has_all());
	}

	#[test]
	fn armed_entry_kvm_vas_prefers_message_pump_by_name_not_index() {
		let make_hook = |name: &'static str, va: u64, priority: u8| EntryHook {
			va,
			phys: [va, va + 1, va + 2],
			orig: [0x90, 0x90, 0x90],
			armed: true,
			name,
			priority,
		};
		// Deliberately store hooks in PE export alphabetical order, not HOOK_NAMES_NT order.
		let hooks = vec![
			make_hook("DispatchMessageA", 0x1000, 9),
			make_hook("DispatchMessageW", 0x1010, 7),
			make_hook("GetMessageA", 0x1020, 3),
			make_hook("GetMessageW", 0x1030, 1),
			make_hook("MsgWaitForMultipleObjects", 0x1040, 6),
			make_hook("MsgWaitForMultipleObjectsEx", 0x1050, 5),
			make_hook("PeekMessageA", 0x1060, 2),
			make_hook("PeekMessageW", 0x1070, 0),
			make_hook("TranslateMessage", 0x1080, 8),
			make_hook("WaitMessage", 0x1090, 4),
		];
		let mut mgr = DisplayResizer::default();
		mgr.target = Some(User32Target {
			base_va: 0x77C0_0000,
			is_64bit: true,
			is_win9x: false,
			change_display_va: 0x77C8_1CF0,
			ret_va: 0x77C3_FAED,
			ret_phys: [0, 0, 0],
			ret_orig: [0xCC, 0xCC, 0xCC],
			ret_armed: false,
			hooks,
			unmapped_hooks: Vec::new(),
			shell: User32ShellApi::default(),
			get_proc_addr_va: 0,
		});
		let (vas, is_64) = mgr.armed_entry_kvm_vas().expect("expected armed entry VAs");
		assert!(is_64);
		assert_eq!(vas, vec![0x1070, 0x1030, 0x1090, 0x1050]);
	}

	#[test]
	fn win98_headerless_user32_discovery_with_paged_out_pe_header() {
		let mut ram = Ram::zeroed(4 * 1024 * 1024);
		let pd_pa: u32 = 0x0010_0000;
		let pt_pa: u32 = 0x0010_1000;
		let base: u64 = 0xBFF5_0000;

		// PDE for 0xBFC0_0000..0xC000_0000 (index = 0xBFF5_0000 >> 22 = 767).
		let pde_idx = ((base as u32) >> 22) as u64;
		assert!(ram.write_phys(pd_pa as u64 + pde_idx * 4, &(pt_pa | 0x07).to_le_bytes()));

		// Page 0 (0xBFF5_0000, MZ/PE header) is intentionally NOT present (P=0), matching
		// Win98 demand-paging eviction. Pages 1..=9 (0xBFF5_1000..0xBFF5_9000) are mapped.
		let pte_base = (((base as u32) >> 12) & 0x3FF) as u64;
		assert!(ram.write_phys(pt_pa as u64 + pte_base * 4, &0x0134_A204u32.to_le_bytes()));
		for p in 1u64..=9 {
			let pa = 0x0020_0000u32 + (p as u32) * 0x1000;
			assert!(ram.write_phys(pt_pa as u64 + (pte_base + p) * 4, &(pa | 0x25).to_le_bytes()));
		}

		// Write valid code bytes at ChangeDisplaySettingsA (RVA 0x3275), PeekMessageA (RVA 0x580D),
		// and GetMessageA (RVA 0x573D), plus 3x 0xCC padding near PeekMessageA.
		assert!(ram.write_phys(0x0020_3000 + 0x275, &[0xB1, 0x1C, 0x55, 0x8B, 0xEC]));
		assert!(ram.write_phys(0x0020_5000 + 0x73D, &[0xE8, 0x68, 0x2A, 0x00, 0x00]));
		assert!(ram.write_phys(0x0020_5000 + 0x800, &[0xCC, 0xCC, 0xCC, 0xCC]));
		assert!(ram.write_phys(0x0020_5000 + 0x80D, &[0xE8, 0x98, 0x29, 0x00, 0x00]));

		// Write IMAGE_EXPORT_DIRECTORY at RVA 0x83B0 (page 8, pa 0x0020_83B0).
		let exp_pa = 0x0020_83B0u64;
		let name_rva: u32 = 0x9D28;
		let funcs_rva: u32 = 0x8400;
		let names_rva: u32 = 0x8800;
		let ords_rva: u32 = 0x8C00;
		let num_exports: u32 = 128;
		assert!(ram.write_phys(exp_pa, &0u32.to_le_bytes())); // Characteristics
		assert!(ram.write_phys(exp_pa + 12, &name_rva.to_le_bytes())); // Name
		assert!(ram.write_phys(exp_pa + 16, &1u32.to_le_bytes())); // Base
		assert!(ram.write_phys(exp_pa + 20, &num_exports.to_le_bytes())); // NumberOfFunctions
		assert!(ram.write_phys(exp_pa + 24, &num_exports.to_le_bytes())); // NumberOfNames
		assert!(ram.write_phys(exp_pa + 28, &funcs_rva.to_le_bytes())); // AddressOfFunctions
		assert!(ram.write_phys(exp_pa + 32, &names_rva.to_le_bytes())); // AddressOfNames
		assert!(ram.write_phys(exp_pa + 36, &ords_rva.to_le_bytes())); // AddressOfNameOrdinals

		// DLL name and 3 export names in page 9 (pa 0x0020_9000).
		assert!(ram.write_phys(0x0020_9D28, b"USER32.dll\0"));
		let entries: &[(&[u8], u32, u32)] = &[
			(b"ChangeDisplaySettingsA\0", 0x9D40, 0x3275),
			(b"GetMessageA\0", 0x9D60, 0x573D),
			(b"PeekMessageA\0", 0x9D80, 0x580D),
		];
		for (idx, &(name_bytes, str_rva, fn_rva)) in entries.iter().enumerate() {
			let i = idx as u64;
			assert!(ram.write_phys(0x0020_0000 + str_rva as u64, name_bytes));
			assert!(ram.write_phys(0x0020_0000 + funcs_rva as u64 + i * 4, &fn_rva.to_le_bytes()));
			assert!(ram.write_phys(0x0020_0000 + names_rva as u64 + i * 4, &str_rva.to_le_bytes()));
			assert!(ram.write_phys(0x0020_0000 + ords_rva as u64 + i * 2, &(idx as u16).to_le_bytes()));
		}

		// Explicit paging discovery must succeed for Win9x and fail for NT.
		let pg = Paging::X86(pd_pa as usize);
		assert!(inspect_user32_pe_with_paging(&ram, pg, base, false).is_none());
		let target = inspect_user32_pe_with_paging(&ram, pg, base, true)
			.expect("Win98 headerless USER32.dll discovery should succeed with paged-out page 0");
		assert!(target.is_win9x);
		assert_eq!(target.base_va, base);
		assert_eq!(target.change_display_va, base + 0x3275);
		let hook_names: Vec<&str> = target.hooks.iter().map(|h| h.name).collect();
		assert_eq!(hook_names, vec!["PeekMessageA", "GetMessageA"]);

		// Live CPU CR3 O(1) probe must also succeed without physical RAM scan.
		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.sys.cr0 = 0x8000_0001; // PE + PG
		cpu.sys.cr3 = pd_pa as u64;
		let live = probe_known_user32(&cpu, &ram)
			.expect("probe_known_user32 should discover headerless Win98 USER32.dll via CR3");
		assert!(live.is_win9x);
		assert_eq!(live.change_display_va, base + 0x3275);
	}

	#[test]
	fn shell_step_skips_worker_and_wallpaper_round_trips() {
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = crate::Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");
		m.cpu.mode = Mode::Bits32;
		m.cpu.sys.cpl = 3;
		m.cpu.sys.cr0 = 0x0000_0001; // PE, no paging (identity)

		let call_rsp = 0x0020_0000u64;
		let make_saved = |step: ShellStep, hwnd_tray: u64, hwnd_worker: u64| SavedCall {
			gpr: [0; 16],
			rip: 0x0010_0000,
			rflags: 0x202,
			width: 1280,
			height: 720,
			bpp: 32,
			include_bpp: true,
			is_64bit: false,
			is_win9x: false,
			is_shell: true,
			use_stack_trampoline: false,
			call_rsp,
			ret_va: 0x0010_0100,
			frame_size: 0x220,
			prev_xres: 1024,
			prev_yres: 768,
			aborted: false,
			phase: CallPhase::ShellRealign(ShellRealignState {
				actual_w: 1280,
				actual_h: 720,
				actual_bpp: 32,
				hwnd_progman: 0,
				hwnd_defview: 0,
				hwnd_listview: 0,
				hwnd_tray,
				hwnd_tray_notify: 0,
				hwnd_tray_clock: 0,
				hwnd_rebar: 0,
				hwnd_worker,
				hwnd_fg: 0,
				tb_h: 30,
				tb_left: 0,
				tb_top: 690,
				tb_right: 1280,
				tb_bottom: 720,
				tb_vis_h: 30,
				step,
			}),
		};

		// 1. FindWorkerW skips straight to GetForeground when set_window_pos_va is 0.
		let mut saved = make_saved(ShellStep::FindWorkerW, 0, 0);
		let shell_no_swp = User32ShellApi {
			find_window_va: 0x1001,
			..Default::default()
		};
		let mut saved_wp = None;
		assert!(!dispatch_shell_step(&mut m.cpu, &mut m.board.hw, &mut saved, 0x7700_0000, 0, &shell_no_swp, &mut saved_wp));
		match saved.phase {
			CallPhase::ShellRealign(st) => assert_eq!(st.step, ShellStep::Done),
			_ => panic!("expected ShellRealign"),
		}

		// 2. CheckWorkerVisible and PosWorkerW skip when hwnd_worker is 0.
		let shell_with_swp = User32ShellApi {
			find_window_va: 0x1001,
			is_window_visible_va: 0x1002,
			set_window_pos_va: 0x1003,
			..Default::default()
		};
		let mut saved = make_saved(ShellStep::CheckWorkerVisible, 0, 0);
		assert!(!dispatch_shell_step(&mut m.cpu, &mut m.board.hw, &mut saved, 0x7700_0000, 0, &shell_with_swp, &mut saved_wp));
		let mut saved = make_saved(ShellStep::PosWorkerW, 0, 0);
		assert!(!dispatch_shell_step(&mut m.cpu, &mut m.board.hw, &mut saved, 0x7700_0000, 0, &shell_with_swp, &mut saved_wp));

		// 3. QueryWallpaper returning empty string skips ClearWallpaper/RestoreWallpaper/RedrawAfterWallpaper.
		let mut resizer = DisplayResizer::default();
		resizer.saved_wallpaper = Some("C:\\old.bmp".to_string());
		resizer.target = Some(User32Target {
			base_va: 0x7700_0000,
			is_64bit: false,
			is_win9x: false,
			change_display_va: 0x7701_0000,
			ret_va: 0x0010_0100,
			ret_phys: [0, 0, 0],
			ret_orig: [0x90, 0x90, 0x90],
			ret_armed: false,
			hooks: Vec::new(),
			unmapped_hooks: Vec::new(),
			shell: User32ShellApi {
				redraw_window_va: 0x7702_0000,
				..Default::default()
			},
			get_proc_addr_va: 0,
		});
		let saved = make_saved(ShellStep::QueryWallpaper, 0x1234, 0);
		assert!(write_guest_virt(&m.cpu, &mut m.board.hw, saved.str_va(), &[0u8, 0u8]));
		resizer.in_flight = Some(saved);
		m.cpu.gpr[RAX] = 1; // TRUE
		assert!(resizer.on_ret_trap(&mut m.cpu, &mut m.board.hw));
		assert!(resizer.saved_wallpaper.is_none());
		// Should have jumped straight to RedrawTray with hwnd_tray = 0x1234.
		assert_eq!(m.cpu.rip, 0x7702_0000);
		match resizer.in_flight.as_ref().unwrap().phase {
			CallPhase::ShellRealign(ref st) => assert_eq!(st.step, ShellStep::RedrawTray),
			_ => panic!("expected ShellRealign"),
		}

		// 4. QueryWallpaper returning false with no tray skips straight to Done.
		let mut saved = make_saved(ShellStep::QueryWallpaper, 0, 0);
		saved.phase = CallPhase::ShellRealign(ShellRealignState {
			actual_w: 1280,
			actual_h: 720,
			actual_bpp: 32,
			hwnd_progman: 0,
			hwnd_defview: 0,
			hwnd_listview: 0,
			hwnd_tray: 0,
			hwnd_tray_notify: 0,
			hwnd_tray_clock: 0,
			hwnd_rebar: 0,
			hwnd_worker: 0,
			hwnd_fg: 0,
			tb_h: 30,
			tb_left: 0,
			tb_top: 690,
			tb_right: 1280,
			tb_bottom: 720,
			tb_vis_h: 30,
			step: ShellStep::QueryWallpaper,
		});
		resizer.in_flight = Some(saved);
		m.cpu.gpr[RAX] = 0; // FALSE
		assert!(resizer.on_ret_trap(&mut m.cpu, &mut m.board.hw));
		assert!(resizer.in_flight.is_none());
	}

	#[test]
	fn win31_consecutive_resizes_update_all_tables() {
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = crate::Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");

		// Enable Bochs VBE 1024x768x8.
		let vbe_write = |hw: &mut Hw, idx: u16, val: u16| {
			hw.svga.io_write(0x01CE, 2, idx as u32);
			hw.svga.io_write(0x01CF, 2, val as u32);
		};
		vbe_write(&mut m.board.hw, 0x04, 0x00);
		vbe_write(&mut m.board.hw, 0x01, 1024);
		vbe_write(&mut m.board.hw, 0x02, 768);
		vbe_write(&mut m.board.hw, 0x03, 8);
		vbe_write(&mut m.board.hw, 0x06, 1024);
		vbe_write(&mut m.board.hw, 0x04, 0x41);

		let ldtr_base = 0x0002_0000u64;
		let ldtr_limit = 0x01FFu32;
		let write_desc = |ram: &mut Ram, idx: u16, base: u32, limit: u32, is_code: bool| {
			let mut desc = [0u8; 8];
			desc[0..2].copy_from_slice(&(limit as u16).to_le_bytes());
			desc[2..4].copy_from_slice(&(base as u16).to_le_bytes());
			desc[4] = ((base >> 16) & 0xFF) as u8;
			desc[5] = if is_code { 0x9A } else { 0x92 };
			desc[6] = ((limit >> 16) & 0x0F) as u8;
			desc[7] = ((base >> 24) & 0xFF) as u8;
			assert!(ram.write_phys(ldtr_base + (idx as u64) * 8, &desc));
			(idx << 3) | 7
		};
		let write_ne_module = |ram: &mut Ram, base: u32, name: &[u8], auto_ds: u16, seg_sels: &[u16]| {
			let seg_tab = 0x40u16;
			let res_off = seg_tab + (seg_sels.len() as u16) * 10;
			assert!(ram.write_phys(base as u64, &0x454Eu16.to_le_bytes()));
			assert!(ram.write_phys(base as u64 + 0x0E, &auto_ds.to_le_bytes()));
			assert!(ram.write_phys(base as u64 + 0x1C, &(seg_sels.len() as u16).to_le_bytes()));
			assert!(ram.write_phys(base as u64 + 0x22, &seg_tab.to_le_bytes()));
			assert!(ram.write_phys(base as u64 + 0x26, &res_off.to_le_bytes()));
			for (i, &sel) in seg_sels.iter().enumerate() {
				assert!(ram.write_phys(base as u64 + seg_tab as u64 + (i as u64) * 10 + 8, &sel.to_le_bytes()));
			}
			assert!(ram.write_phys(base as u64 + res_off as u64, &[name.len() as u8]));
			assert!(ram.write_phys(base as u64 + res_off as u64 + 1, name));
		};

		let ram = &mut m.board.hw.ram;
		// DISPLAY segments (17 entries; segs 0, 1, 4, 10, and auto_ds=17).
		let disp1_base = 0x0010_0000u32;
		let disp2_base = 0x0010_4000u32;
		let disp5_base = 0x0010_6000u32;
		let disp_bank_base = 0x0010_7000u32;
		let disp_ds_base = 0x0010_8000u32;
		let sel_disp1 = write_desc(ram, 1, disp1_base, 0x3000, true);
		let sel_disp2 = write_desc(ram, 2, disp2_base, 0x1200, true);
		let sel_disp5 = write_desc(ram, 3, disp5_base, 0x0300, true);
		let sel_disp_bank = write_desc(ram, 4, disp_bank_base, 0x0020, true);
		let sel_disp_ds = write_desc(ram, 5, disp_ds_base, 0x0200, false);
		let mut disp_segs = [0u16; 17];
		disp_segs[0] = sel_disp1;
		disp_segs[1] = sel_disp2;
		disp_segs[4] = sel_disp5;
		disp_segs[10] = sel_disp_bank;
		disp_segs[16] = sel_disp_ds;
		let disp_mod_base = 0x0011_0000u32;
		let _ = write_desc(ram, 6, disp_mod_base, 0x0200, false);
		write_ne_module(ram, disp_mod_base, b"DISPLAY", 17, &disp_segs);

		// SVGA256.DRV instruction signatures and initial 0x0400 scanline pitch.
		assert!(ram.write_phys(disp1_base as u64 + 0x1A80, &[0x3D]));
		assert!(ram.write_phys(disp1_base as u64 + 0x2903, &[0xBA]));
		assert!(ram.write_phys(disp1_base as u64 + 0x2904, &0x0400u16.to_le_bytes()));
		assert!(ram.write_phys(disp_bank_base as u64 + 0x0D, &[0x80, 0xFA, 0x3F]));

		// GDI module with auto_ds=1.
		let gdi_ds_base = 0x0012_0000u32;
		let sel_gdi_ds = write_desc(ram, 7, gdi_ds_base, 0x0200, false);
		assert!(ram.write_phys(gdi_ds_base as u64 + 0x10, &1024u16.to_le_bytes()));
		assert!(ram.write_phys(gdi_ds_base as u64 + 0x12, &768u16.to_le_bytes()));
		let gdi_mod_base = 0x0012_1000u32;
		let _ = write_desc(ram, 8, gdi_mod_base, 0x0200, false);
		write_ne_module(ram, gdi_mod_base, b"GDI", 1, &[sel_gdi_ds]);

		// USER module with auto_ds=2 (USER:SEG44 + USER DGROUP).
		let user44_base = 0x0013_0000u32;
		let user_ds_base = 0x0013_1000u32;
		let sel_user44 = write_desc(ram, 9, user44_base, 0x0200, false);
		let sel_user_ds = write_desc(ram, 10, user_ds_base, 0x0800, false);
		assert!(ram.write_phys(user44_base as u64 + 0x20, &1024u16.to_le_bytes()));
		assert!(ram.write_phys(user44_base as u64 + 0x22, &768u16.to_le_bytes()));
		// rgwSysMet at offset 0x40.
		let sm = user_ds_base as u64 + 0x40;
		assert!(ram.write_phys(sm, &1024u16.to_le_bytes()));
		assert!(ram.write_phys(sm + 2, &768u16.to_le_bytes()));
		assert!(ram.write_phys(sm + 4, &16u16.to_le_bytes()));
		assert!(ram.write_phys(sm + 6, &16u16.to_le_bytes()));
		assert!(ram.write_phys(sm + 8, &20u16.to_le_bytes()));
		assert!(ram.write_phys(sm + 10, &1u16.to_le_bytes()));
		// Desktop WND at offset 0x500.
		let desk = user_ds_base as u64 + 0x500;
		assert!(ram.write_phys(desk + 2, &0x0600u16.to_le_bytes())); // child hwnd
		assert!(ram.write_phys(desk + 0x0C, &1024u16.to_le_bytes()));
		assert!(ram.write_phys(desk + 0x0E, &768u16.to_le_bytes()));
		assert!(ram.write_phys(desk + 0x14, &1024u16.to_le_bytes()));
		assert!(ram.write_phys(desk + 0x16, &768u16.to_le_bytes()));
		let user_mod_base = 0x0013_3000u32;
		let _ = write_desc(ram, 11, user_mod_base, 0x0200, false);
		write_ne_module(ram, user_mod_base, b"USER", 2, &[sel_user44, sel_user_ds]);

		// Screen PDEVICE (bmType=0x024F).
		let pdev_base = 0x0014_0000u32;
		let _ = write_desc(ram, 12, pdev_base, 0x0040, false);
		assert!(ram.write_phys(pdev_base as u64, &0x024Fu16.to_le_bytes()));
		assert!(ram.write_phys(pdev_base as u64 + 2, &1024u16.to_le_bytes()));
		assert!(ram.write_phys(pdev_base as u64 + 4, &768u16.to_le_bytes()));

		// 16-bit protected mode without paging.
		m.cpu.sys.cr0 = 0x0000_0001;
		m.cpu.sys.ldtr.base = ldtr_base;
		m.cpu.sys.ldtr.limit = ldtr_limit;

		let mut resizer = DisplayResizer::default();
		// First resize: 1024x768 -> 1280x696.
		assert!(resizer.request_win31(&m.cpu, &mut m.board.hw, 1280, 696));
		assert_eq!((m.board.hw.svga.xres, m.board.hw.svga.yres), (1280, 696));
		assert_eq!(m.board.hw.svga.virt_width, WIN31_PITCH_BYTES as u32);
		assert_eq!(read_phys_u16(&m.board.hw.ram, sm), Some(1280));
		assert_eq!(read_phys_u16(&m.board.hw.ram, sm + 2), Some(696));
		assert_eq!(read_phys_u16(&m.board.hw.ram, desk + 0x0C), Some(1280));
		assert_eq!(read_phys_u16(&m.board.hw.ram, desk + 0x0E), Some(696));
		assert_eq!(read_phys_u16(&m.board.hw.ram, pdev_base as u64 + 2), Some(1280));
		assert_eq!(read_phys_u16(&m.board.hw.ram, pdev_base as u64 + 4), Some(696));

		// Second consecutive resize: 1280x696 -> 1600x900 (also while CPU momentarily dips to real mode).
		m.cpu.sys.cr0 = 0;
		assert!(resizer.request_win31(&m.cpu, &mut m.board.hw, 1600, 900));
		assert_eq!((m.board.hw.svga.xres, m.board.hw.svga.yres), (1600, 900));
		assert_eq!(read_phys_u16(&m.board.hw.ram, sm), Some(1600));
		assert_eq!(read_phys_u16(&m.board.hw.ram, sm + 2), Some(900));
		assert_eq!(read_phys_u16(&m.board.hw.ram, desk + 0x0C), Some(1600));
		assert_eq!(read_phys_u16(&m.board.hw.ram, desk + 0x0E), Some(900));
		assert_eq!(read_phys_u16(&m.board.hw.ram, pdev_base as u64 + 2), Some(1600));
		assert_eq!(read_phys_u16(&m.board.hw.ram, pdev_base as u64 + 4), Some(900));
		assert_eq!(read_phys_u16(&m.board.hw.ram, gdi_ds_base as u64 + 0x10), Some(1600));
		assert_eq!(read_phys_u16(&m.board.hw.ram, gdi_ds_base as u64 + 0x12), Some(900));
		assert_eq!(read_phys_u16(&m.board.hw.ram, user44_base as u64 + 0x20), Some(1600));
		assert_eq!(read_phys_u16(&m.board.hw.ram, user44_base as u64 + 0x22), Some(900));

		// Aborted in-flight Win16 batch must return false rather than queuing a dropped pending resize.
		resizer.win16_batch = Some(Win16ResizeBatch {
			hooks: Vec::new(),
			ret_sel: 0,
			ret_off: 0,
			ret_phys: [0; 3],
			ret_orig: [0; 3],
			ret_armed: false,
			calls: Vec::new(),
			saved: Some(Win16SavedState {
				gpr: [0; 16],
				rip: 0,
				rflags: 0,
				cs: 0,
				ds: 0,
				es: 0,
				ss: 0,
				expected_ret_sp: 0,
			}),
			in_flight_instrs: IN_FLIGHT_TIMEOUT_INSTRS,
			polls: 0,
			aborted: true,
		});
		assert!(!resizer.request_win31(&m.cpu, &mut m.board.hw, 1280, 720));
		assert!(resizer.win16_pending_resize.is_none());
	}

	#[test]
	fn fixed_resolution_fast_returns_for_win95_nt351_and_win101_ega() {
		assert!(is_fixed_resolution_user32_base(0xBFF6_0000)); // Win95
		assert!(is_fixed_resolution_user32_base(0x77EA_0000)); // NT 3.51
		assert!(is_fixed_resolution_user32_base(0x77E6_0000)); // NT 3.51 (alt)
		assert!(!is_fixed_resolution_user32_base(0xBFF5_0000)); // Win98
		assert!(!is_fixed_resolution_user32_base(0x77E7_0000)); // NT 4.0
		assert!(!is_fixed_resolution_user32_base(0x7E41_0000)); // WinXP

		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = crate::Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");

		// Win1.01 EGA 640x350 (SVGA disabled): request() and request_win31() must fast-return
		// without queuing pending state or scanning RAM.
		m.board.hw.svga.enable = 0;
		m.board.hw.vga.width = 640;
		m.board.hw.vga.height = 350;
		let mut resizer = DisplayResizer::default();
		resizer.request(&mut m.board.hw, 800, 600, 32);
		assert!(!resizer.is_active());
		assert!(!resizer.mode_cache.scanned_once);
		assert!(!resizer.request_win31(&m.cpu, &mut m.board.hw, 800, 600));

		// Fixed-resolution guest (Win95 / NT 3.51): request() must fast-return immediately
		// without queuing pending work or scanning RAM, and reset() clears the flag.
		m.board.hw.svga.enable = 1;
		m.board.hw.svga.xres = 1024;
		m.board.hw.svga.yres = 768;
		resizer.fixed_resolution = true;
		resizer.request(&mut m.board.hw, 1280, 720, 32);
		assert!(!resizer.is_active());
		assert!(!resizer.mode_cache.scanned_once);

		resizer.reset(&mut m.board.hw);
		assert!(!resizer.fixed_resolution);
	}

	#[test]
	fn aborted_ret_trap_preserves_sibling_regs_and_releases_resize_hold() {
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = crate::Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");
		m.board.hw.svga.io_write(0x01CE, 2, 0x04);
		m.board.hw.svga.io_write(0x01CF, 2, 0x41);
		m.board.hw.svga.set_resize_hold(true);

		let ret_pa = 0x0020_0100u64;
		let orig = [0xCCu8, 0xCC, 0xCC];
		assert!(m.board.hw.ram.write_phys(ret_pa, &TRAP_RET));

		let mut saved_gpr = [0u64; 16];
		saved_gpr[RAX] = 0x1111_2222;
		let mut resizer = DisplayResizer::default();
		resizer.target = Some(User32Target {
			base_va: 0x7E41_0000,
			is_64bit: false,
			is_win9x: false,
			change_display_va: 0x7E42_0000,
			ret_va: ret_pa,
			ret_phys: [ret_pa, ret_pa + 1, ret_pa + 2],
			ret_orig: orig,
			ret_armed: true,
			hooks: Vec::new(),
			unmapped_hooks: Vec::new(),
			shell: User32ShellApi::default(),
			get_proc_addr_va: 0,
		});
		resizer.in_flight = Some(SavedCall {
			gpr: saved_gpr,
			rip: 0x7E43_0000,
			rflags: 0x202,
			width: 1024,
			height: 768,
			bpp: 32,
			include_bpp: true,
			is_64bit: false,
			is_win9x: false,
			is_shell: true,
			use_stack_trampoline: false,
			call_rsp: 0x0012_F000,
			ret_va: ret_pa,
			frame_size: 0x220,
			prev_xres: 800,
			prev_yres: 600,
			aborted: false,
			phase: CallPhase::ChangeDisplay,
		});
		resizer.in_flight_ctx = Some((0x0238_0000, 0x7FFD_F000, ret_pa));

		assert!(resizer.mark_in_flight_timeout());
		assert!(resizer.in_flight_ctx.is_some());

		// Sibling process hits shared TRAP_RET after timeout: disarm and release resize hold
		// without clobbering the sibling's registers.
		m.cpu.mode = Mode::Bits32;
		m.cpu.sys.cr3 = 0x0333_0000;
		m.cpu.seg[4].base = 0x7FFD_E000;
		m.cpu.gpr[RAX] = 0xAAAA_BBBB;
		m.cpu.rip = ret_pa + 3;
		assert!(resizer.on_ret_trap(&mut m.cpu, &mut m.board.hw));
		assert_eq!(m.cpu.gpr[RAX], 0xAAAA_BBBB);
		assert_eq!(m.cpu.rip, ret_pa);
		assert!(bytes_are(&m.board.hw.ram, &[ret_pa, ret_pa + 1, ret_pa + 2], &orig));
		assert!(!m.board.hw.svga.is_resize_hold_active());
		assert!(resizer.in_flight.is_none());

		// Verify poll() also clears resize hold when a call is already marked aborted.
		m.board.hw.svga.set_resize_hold(true);
		resizer.in_flight = Some(SavedCall {
			gpr: saved_gpr,
			rip: 0x7E43_0000,
			rflags: 0x202,
			width: 1024,
			height: 768,
			bpp: 32,
			include_bpp: true,
			is_64bit: false,
			is_win9x: false,
			is_shell: true,
			use_stack_trampoline: false,
			call_rsp: 0x0012_F000,
			ret_va: ret_pa,
			frame_size: 0x220,
			prev_xres: 800,
			prev_yres: 600,
			aborted: true,
			phase: CallPhase::ChangeDisplay,
		});
		resizer.poll(&m.cpu, &mut m.board.hw, 0);
		assert!(!m.board.hw.svga.is_resize_hold_active());
	}

	#[test]
	fn write_class_name_encodes_utf16le_for_non_ascii_paths() {
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = crate::Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");
		m.cpu.mode = Mode::Bits32;
		m.cpu.sys.cr0 = 0x0000_0001; // PE, identity
		let va = 0x0020_0000u64;
		let path = "C:\\café.bmp";
		assert!(write_class_name(&m.cpu, &mut m.board.hw, va, path, false));
		assert_eq!(read_queried_wallpaper(&m.cpu, &m.board.hw.ram, va), Some(path.to_string()));
	}

	#[test]
	fn rapid_back_to_back_resizes_queue_latest_hold_frame_and_rearm_immediately() {
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = crate::Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_ENABLE as u32);
		m.board.hw.svga.io_write(crate::svga::DISPI_DATA_PORT, 2, 0);
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_XRES as u32);
		m.board.hw.svga.io_write(crate::svga::DISPI_DATA_PORT, 2, 1280);
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_YRES as u32);
		m.board.hw.svga.io_write(crate::svga::DISPI_DATA_PORT, 2, 720);
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_BPP as u32);
		m.board.hw.svga.io_write(crate::svga::DISPI_DATA_PORT, 2, 32);
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_ENABLE as u32);
		m.board.hw.svga.io_write(
			crate::svga::DISPI_DATA_PORT,
			2,
			(crate::svga::DISPI_ENABLED | crate::svga::DISPI_LFB_ENABLED) as u32,
		);

		let hook_pa = 0x0010_0000u64;
		let ret_pa = 0x0010_0100u64;
		let hook_orig = [0x8B, 0xFF, 0x55];
		let ret_orig = [0x90, 0x90, 0x90];
		m.board.hw.ram[hook_pa as usize..hook_pa as usize + 3].copy_from_slice(&hook_orig);
		m.board.hw.ram[ret_pa as usize..ret_pa as usize + 3].copy_from_slice(&TRAP_RET);

		m.cpu.sys.cr0 = 0x8000_0001;
		m.cpu.sys.cr3 = 0x0020_0000;
		m.cpu.sys.cpl = 3;
		m.cpu.mode = Mode::Bits32;
		m.cpu.rip = ret_pa + 3;
		m.cpu.gpr[RAX] = 0; // DISP_CHANGE_SUCCESSFUL

		let mut resizer = DisplayResizer::default();
		resizer.mode_cache.scanned_once = true;
		resizer.target = Some(User32Target {
			base_va: 0x77D4_0000,
			is_64bit: false,
			is_win9x: false,
			change_display_va: 0x77D5_0000,
			ret_va: ret_pa,
			ret_phys: [ret_pa, ret_pa + 1, ret_pa + 2],
			ret_orig,
			ret_armed: true,
			hooks: vec![EntryHook {
				va: hook_pa,
				phys: [hook_pa, hook_pa + 1, hook_pa + 2],
				orig: hook_orig,
				armed: false,
				name: "PeekMessageW",
				priority: 0,
			}],
			unmapped_hooks: Vec::new(),
			shell: User32ShellApi {
				find_window_va: 0x77D6_0000,
				..Default::default()
			},
			get_proc_addr_va: 0,
		});

		// Start first resize (1024x768) in-flight with resize hold active.
		resizer.request(&mut m.board.hw, 1024, 768, 32);
		m.board.hw.svga.set_resize_hold(true);
		resizer.in_flight = Some(SavedCall {
			gpr: m.cpu.gpr,
			rip: hook_pa,
			rflags: m.cpu.rflags,
			width: 1024,
			height: 768,
			bpp: 32,
			include_bpp: true,
			is_64bit: false,
			is_win9x: false,
			is_shell: true,
			use_stack_trampoline: false,
			call_rsp: 0x0012_F000,
			ret_va: ret_pa,
			frame_size: 0x220,
			prev_xres: 1280,
			prev_yres: 720,
			aborted: false,
			phase: CallPhase::ChangeDisplay,
		});
		resizer.in_flight_ctx = Some((m.cpu.sys.cr3, 0, ret_pa));

		// Simulate rapid back-to-back resize burst while 1024x768 is in-flight,
		// including a transient DISPI disable while resize hold is active.
		resizer.request(&mut m.board.hw, 800, 600, 32);
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_ENABLE as u32);
		m.board.hw.svga.io_write(crate::svga::DISPI_DATA_PORT, 2, 0);
		assert!(!m.board.hw.svga.is_enabled());
		assert!(m.board.hw.svga.is_resize_hold_active());
		resizer.request(&mut m.board.hw, 1152, 864, 32);
		resizer.request(&mut m.board.hw, 640, 480, 32);

		// Latest target (640x480) must be queued and not dropped by transient DISPI disable.
		let pending = resizer.pending.as_ref().expect("latest resize must remain pending");
		assert_eq!((pending.width, pending.height, pending.bpp), (640, 480, 32));
		assert!(pending.needs_mode_patch);

		// Re-enable SVGA at 1024x768 as the first ChangeDisplaySettings completes.
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_XRES as u32);
		m.board.hw.svga.io_write(crate::svga::DISPI_DATA_PORT, 2, 1024);
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_YRES as u32);
		m.board.hw.svga.io_write(crate::svga::DISPI_DATA_PORT, 2, 768);
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_ENABLE as u32);
		m.board.hw.svga.io_write(
			crate::svga::DISPI_DATA_PORT,
			2,
			(crate::svga::DISPI_ENABLED | crate::svga::DISPI_LFB_ENABLED) as u32,
		);

		assert!(resizer.on_ret_trap(&mut m.cpu, &mut m.board.hw));
		// First call completion skips ShellRealign, keeps resize hold active (no black flash),
		// clears needs_mode_patch, syncs preferred_display_size, keeps 640x480 pending, and re-arms entry hook immediately.
		assert!(resizer.in_flight.is_none());
		assert!(m.board.hw.svga.is_resize_hold_active());
		assert_eq!(m.board.hw.svga.preferred_display_size(), (640, 480));
		let pending_after = resizer.pending.as_ref().expect("640x480 must stay pending");
		assert_eq!((pending_after.width, pending_after.height), (640, 480));
		assert!(!pending_after.needs_mode_patch);
		assert!(resizer.target.as_ref().unwrap().hooks[0].armed);
		assert_eq!(&m.board.hw.ram[hook_pa as usize..hook_pa as usize + 3], &TRAP_ENTRY);
		assert_eq!(m.cpu.rip, hook_pa);

		// Failure on an older in-flight target must not consume the newer target's attempts or fallbacks.
		resizer.target.as_mut().unwrap().hooks[0].armed = false;
		m.board.hw.ram[hook_pa as usize..hook_pa as usize + 3].copy_from_slice(&hook_orig);
		m.board.hw.ram[ret_pa as usize..ret_pa as usize + 3].copy_from_slice(&TRAP_RET);
		resizer.target.as_mut().unwrap().ret_armed = true;
		resizer.in_flight = Some(SavedCall {
			gpr: m.cpu.gpr,
			rip: hook_pa,
			rflags: m.cpu.rflags,
			width: 1152,
			height: 864,
			bpp: 32,
			include_bpp: true,
			is_64bit: false,
			is_win9x: false,
			is_shell: true,
			use_stack_trampoline: false,
			call_rsp: 0x0012_F000,
			ret_va: ret_pa,
			frame_size: 0x220,
			prev_xres: 1024,
			prev_yres: 768,
			aborted: false,
			phase: CallPhase::ChangeDisplay,
		});
		resizer.in_flight_ctx = Some((m.cpu.sys.cr3, 0, ret_pa));
		m.cpu.rip = ret_pa + 3;
		m.cpu.gpr[RAX] = DISP_CHANGE_BADMODE as u32 as u64;
		assert!(resizer.on_ret_trap(&mut m.cpu, &mut m.board.hw));
		let pending_fail = resizer.pending.as_ref().expect("640x480 must survive older failure");
		assert_eq!((pending_fail.width, pending_fail.height, pending_fail.attempts), (640, 480, 0));
		assert!(resizer.target.as_ref().unwrap().hooks[0].armed);
		assert!(m.board.hw.svga.is_resize_hold_active());

		// When the final 640x480 call completes, pending clears and resize hold releases.
		resizer.target.as_mut().unwrap().shell = User32ShellApi::default();
		resizer.target.as_mut().unwrap().ret_armed = true;
		m.board.hw.ram[ret_pa as usize..ret_pa as usize + 3].copy_from_slice(&TRAP_RET);
		resizer.in_flight = Some(SavedCall {
			gpr: m.cpu.gpr,
			rip: hook_pa,
			rflags: m.cpu.rflags,
			width: 640,
			height: 480,
			bpp: 32,
			include_bpp: true,
			is_64bit: false,
			is_win9x: false,
			is_shell: true,
			use_stack_trampoline: false,
			call_rsp: 0x0012_F000,
			ret_va: ret_pa,
			frame_size: 0x220,
			prev_xres: 1024,
			prev_yres: 768,
			aborted: false,
			phase: CallPhase::ChangeDisplay,
		});
		resizer.in_flight_ctx = Some((m.cpu.sys.cr3, 0, ret_pa));
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_ENABLE as u32);
		m.board.hw.svga.io_write(crate::svga::DISPI_DATA_PORT, 2, 0);
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_XRES as u32);
		m.board.hw.svga.io_write(crate::svga::DISPI_DATA_PORT, 2, 640);
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_YRES as u32);
		m.board.hw.svga.io_write(crate::svga::DISPI_DATA_PORT, 2, 480);
		m.board.hw.svga.io_write(crate::svga::DISPI_INDEX_PORT, 2, crate::svga::DISPI_INDEX_ENABLE as u32);
		m.board.hw.svga.io_write(
			crate::svga::DISPI_DATA_PORT,
			2,
			(crate::svga::DISPI_ENABLED | crate::svga::DISPI_LFB_ENABLED) as u32,
		);
		m.cpu.rip = ret_pa + 3;
		m.cpu.gpr[RAX] = 0;
		assert!(resizer.on_ret_trap(&mut m.cpu, &mut m.board.hw));
		assert!(resizer.pending.is_none());
		assert!(resizer.in_flight.is_none());
		assert!(!m.board.hw.svga.is_resize_hold_active());
	}

	#[test]
	fn win16_rapid_resize_queues_latest_and_cancels_when_back_at_current_size() {
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = crate::Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");
		m.cpu.sys.cr0 = 0x0000_0001;
		m.cpu.sys.ldtr.base = 0x0001_0000;
		m.cpu.sys.ldtr.limit = 0x0100;
		m.board.hw.svga.enable = crate::svga::DISPI_ENABLED | crate::svga::DISPI_LFB_ENABLED;
		m.board.hw.svga.xres = 1024;
		m.board.hw.svga.yres = 768;
		m.board.hw.svga.bpp = 8;

		let mut resizer = DisplayResizer::default();
		resizer.win16_batch = Some(Win16ResizeBatch {
			hooks: Vec::new(),
			ret_sel: 0x0008,
			ret_off: 0x0100,
			ret_phys: [0, 0, 0],
			ret_orig: [0x90, 0x90, 0x90],
			ret_armed: false,
			calls: Vec::new(),
			saved: Some(Win16SavedState {
				gpr: [0; 16],
				rip: 0x0200,
				rflags: 0,
				cs: 0x0008,
				ds: 0x0010,
				es: 0x0010,
				ss: 0x0010,
				expected_ret_sp: 0x1000,
			}),
			in_flight_instrs: 0,
			polls: 0,
			aborted: false,
		});

		assert!(resizer.request_win31(&m.cpu, &mut m.board.hw, 800, 600));
		assert!(resizer.request_win31(&m.cpu, &mut m.board.hw, 1152, 864));
		assert!(resizer.request_win31(&m.cpu, &mut m.board.hw, 640, 480));
		assert_eq!(resizer.win16_pending_resize, Some((640, 480)));

		// Request matching current SVGA size cancels the stale pending resize.
		assert!(resizer.request_win31(&m.cpu, &mut m.board.hw, 1024, 768));
		assert_eq!(resizer.win16_pending_resize, None);
	}

	#[test]
	fn win16_poll_wakes_unhalted_guest_periodically() {
		let mut boot = vec![0u8; 512];
		boot[510] = 0x55;
		boot[511] = 0xAA;
		let mut m = crate::Machine::boot_cold(crate::ColdBootConfig {
			ram_size: 4 * 1024 * 1024,
			vram_size: 4 * 1024 * 1024,
			disks: vec![(0, crate::disk::Disk::new(Box::new(crate::disk::MemSource(boot)), 0, false))],
			..Default::default()
		})
		.expect("cold boot test machine");
		m.cpu.sys.halted = false;

		let mut resizer = DisplayResizer::default();
		resizer.win16_batch = Some(Win16ResizeBatch {
			hooks: Vec::new(),
			ret_sel: 0x0008,
			ret_off: 0x0100,
			ret_phys: [0, 0, 0],
			ret_orig: [0x90, 0x90, 0x90],
			ret_armed: false,
			calls: Vec::new(),
			saved: None,
			in_flight_instrs: 0,
			polls: 0,
			aborted: false,
		});

		assert_eq!(m.board.hw.chip.kbd_queue_len().0, 0);
		resizer.poll_win16(&m.cpu, &mut m.board.hw, 250_000);
		assert!(m.board.hw.chip.kbd_queue_len().0 > 0);
	}

	#[test]
	fn tray_rect_geometry_preserves_overhang_without_inflating_visible_height() {
		// Taskbar already positioned at new height (1280x800 -> 1024x768) must keep vis_h=36, not 64.
		let (x, y, w, h, vis_h) = tray_rect_geometry(0, 732, 1024, 768, 1280, 800, 1024, 768);
		assert_eq!((x, y, w, h, vis_h), (0, 732, 1024, 36, 36));
		// Taskbar with 2px off-screen WS_THICKFRAME overhang keeps negative x and exact overhang width/height.
		let (x, y, w, h, vis_h) = tray_rect_geometry(-2, 562, 802, 602, 800, 600, 1280, 720);
		assert_eq!((x, y, w, h, vis_h), ((-2i64) as u64, 682, 1284, 40, 38));
	}
}
