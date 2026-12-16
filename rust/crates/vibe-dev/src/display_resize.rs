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

use vibe_cpu::{Bus, Cpu, Mode};

const RCX: usize = 1;
const RDX: usize = 2;
const RSP: usize = 4;

use crate::guest_windows::{self, Paging};
use crate::machine::Hw;
use crate::ram::Ram;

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

/// Safety timeout for an in-flight ChangeDisplaySettings call so a crashed/exited thread
/// cannot permanently wedge future resize requests.
const IN_FLIGHT_TIMEOUT_INSTRS: u64 = 4_000_000_000;

/// Standard VBE modes supported by Windows display drivers (fallback order when an exact
/// arbitrary window size is rejected with DISP_CHANGE_BADMODE).
const FALLBACK_MODES: &[(u32, u32)] = &[
	(2560, 1440),
	(1920, 1080),
	(1680, 1050),
	(1600, 900),
	(1440, 900),
	(1366, 768),
	(1280, 1024),
	(1280, 800),
	(1280, 720),
	(1024, 768),
	(800, 600),
	(640, 480),
];

/// Poll interval while a resize request is waiting for a Ring 3 GUI thread.
const POLL_INTERVAL_DISCOVER: u64 = 20_000;
const POLL_INTERVAL_ARMED: u64 = 50_000;
/// Minimum instructions between gentle wake nudges when CPU is halted.
const WAKE_NUDGE_INTERVAL: u64 = 500_000;
/// Maximum number of ChangeDisplaySettings attempts before giving up on one request.
const MAX_ATTEMPTS: u32 = 8;

const HOOK_NAMES_NT: &[&str] = &[
	"PeekMessageW",
	"GetMessageW",
	"PeekMessageA",
	"GetMessageA",
	"WaitMessage",
	"MsgWaitForMultipleObjectsEx",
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
	width: u32,
	height: u32,
	bpp: u32,
	include_bpp: bool,
	attempts: u32,
	polls: u32,
	is_fallback: bool,
	fallbacks: Vec<(u32, u32)>,
}

#[derive(Clone, Debug)]
struct EntryHook {
	va: u64,
	phys: [u64; 3],
	orig: [u8; 3],
	armed: bool,
}

#[derive(Clone, Debug)]
struct User32Target {
	is_64bit: bool,
	is_win9x: bool,
	change_display_va: u64,
	ret_va: u64,
	ret_phys: [u64; 3],
	ret_orig: [u8; 3],
	ret_armed: bool,
	hooks: Vec<EntryHook>,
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
}

#[derive(Default)]
pub struct DisplayResizer {
	pending: Option<ResizeRequest>,
	target: Option<User32Target>,
	in_flight: Option<SavedCall>,
	in_flight_instrs: u64,
	since_poll: u64,
	since_wake: u64,
	pub last_result: Option<i32>,
	pub log: Vec<String>,
}

impl DisplayResizer {
	pub fn is_active(&self) -> bool {
		self.pending.is_some() || self.in_flight.is_some()
	}

	/// Queues a guest display resize to `width` x `height` at `bpp`.
	pub fn request(&mut self, hw: &mut Hw, width: u32, height: u32, bpp: u32) {
		// If a previous request left hooks armed (not in-flight), disarm them cleanly first.
		if self.in_flight.is_none() {
			self.disarm_all_hooks(hw);
		}
		let fallbacks = fallback_modes_for(width, height);
		self.pending = Some(ResizeRequest {
			width,
			height,
			bpp,
			include_bpp: bpp >= 16,
			attempts: 0,
			polls: 0,
			is_fallback: false,
			fallbacks,
		});
		self.since_poll = POLL_INTERVAL_DISCOVER;
		self.since_wake = WAKE_NUDGE_INTERVAL;
		self.last_result = None;
	}

	/// Clears all pending state and restores any patched bytes (called on reset/restore).
	pub fn reset(&mut self, hw: &mut Hw) {
		self.disarm_all_hooks(hw);
		self.disarm_ret(hw);
		self.pending = None;
		self.target = None;
		self.in_flight = None;
		self.in_flight_instrs = 0;
		self.since_poll = 0;
	}

	/// Called periodically from `Machine::run_instructions` only while `is_active()` is true.
	pub fn poll(&mut self, cpu: &Cpu, hw: &mut Hw, executed: u64) {
		if self.in_flight.is_some() {
			self.in_flight_instrs = self.in_flight_instrs.saturating_add(executed);
			if self.in_flight_instrs >= IN_FLIGHT_TIMEOUT_INSTRS {
				self.note(format!(
					"in-flight ChangeDisplaySettings timed out after {} instructions; clearing",
					self.in_flight_instrs
				));
				self.disarm_ret(hw);
				self.in_flight = None;
				self.in_flight_instrs = 0;
			} else {
				return;
			}
		}
		if self.pending.is_none() {
			return;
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
			self.pending = None;
			return;
		}

		// Need protected mode with paging and SVGA enabled to inspect user-mode USER32.dll.
		if !cpu.sys.protected() || !cpu.sys.paging() || !hw.svga.is_enabled() {
			self.pending = None;
			return;
		}

		// Try to discover USER32.dll if we haven't yet.
		if self.target.is_none() {
			if polls > 300 {
				self.note(format!("giving up USER32.dll discovery after {polls} polls"));
				self.pending = None;
				return;
			}
			let is_64 = (cpu.sys.efer & 0x400) != 0;
			let found = if cpu.sys.cpl == 3 {
				discover_user32(cpu, &hw.ram)
			} else {
				None
			}
			.or_else(|| {
				// Scan physical RAM for a non-relocated USER32.dll PE header (using either current
				// CR3 or the desktop's page tables from guest_windows::find_root, which works even
				// while the CPU is halted at CPL 0 in the System idle process).
				// Skip multi-gigabyte physical scans on 64-bit ASLR guests where TEB->PEB->Ldr at
				// CPL 3 is O(1) and handles relocated USER32.dll without stalling execution.
				let allow_phys = !(is_64 && hw.ram.len() > 512 * 1024 * 1024);
				if allow_phys && (polls == 1 || polls % 40 == 0) {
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
				self.note(format!(
					"discovered USER32.dll ({}, change_display={:#x}, ret={:#x}, {} hooks)",
					if t.is_64bit { "x64" } else if t.is_win9x { "win9x" } else { "x86-nt" },
					t.change_display_va,
					t.ret_va,
					t.hooks.len()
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

		// Gently wake a genuinely halted desktop with a harmless Left Shift tap+release.
		// Never inject input into an actively running guest (some guests BSOD on stray i8042 IRQs).
		if cpu.sys.halted && polls % 15 == 1 && hw.chip.kbd_queue_len().0 == 0 {
			self.since_wake = 0;
			hw.chip.push_scancode(0x2A);
			hw.chip.push_scancode(0xAA);
			hw.service();
		}
	}

	/// Handles `CB_DISPLAY_RESIZE` (0xC1) and `CB_DISPLAY_RESIZE_RET` (0xC2).
	pub fn callback(&mut self, cpu: &mut Cpu, hw: &mut Hw, id: u8) -> bool {
		match id {
			CB_DISPLAY_RESIZE => self.on_entry_trap(cpu, hw),
			CB_DISPLAY_RESIZE_RET => self.on_ret_trap(cpu, hw),
			_ => false,
		}
	}

	fn on_entry_trap(&mut self, cpu: &mut Cpu, hw: &mut Hw) -> bool {
		let trap_va = cpu.rip.wrapping_sub(3);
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

		// Skip system compositor/session processes (dwm.exe, csrss.exe, winlogon.exe):
		// calling ChangeDisplaySettings from dwm.exe deadlocks because ChangeDisplaySettings
		// synchronously waits on DWM to handle the mode switch.
		let proc_name = read_process_name(cpu, &hw.ram).unwrap_or_default();
		let proc_lower = proc_name.to_ascii_lowercase();
		if proc_lower.ends_with("dwm.exe")
			|| proc_lower.ends_with("csrss.exe")
			|| proc_lower.ends_with("winlogon.exe")
			|| proc_lower.ends_with("smss.exe")
			|| proc_lower.ends_with("logonui.exe")
		{
			self.note(format!("skipping system process '{proc_name}' at {trap_va:#x}"));
			return true;
		}

		// Note: we do NOT require `change_display_va` to be paged in right now; Windows will
		// demand-page it cleanly as soon as we transfer Ring 3 RIP to it.
		// We DO need `ret_va` mapped so we can write the 3-byte return trampoline.
		let Some(ret_phys) = translate_3(cpu, &hw.ram, ret_va) else {
			self.note(format!("decline at {trap_va:#x}: ret_va {ret_va:#x} not mapped"));
			return true;
		};

		// Prepare stack frame below current user RSP/ESP (staying compact so we stay inside the
		// already-committed stack page and never touch a guard page).
		let orig_rsp = if is_64 { cpu.gpr[RSP] } else { cpu.gpr[RSP] & 0xFFFF_FFFF };
		if orig_rsp < 0x10000 {
			self.note(format!("decline at {trap_va:#x}: low rsp {orig_rsp:#x}"));
			return true;
		}

		let (call_rsp, devmode_va, frame_size) = if is_64 {
			// Reserve 0x180 bytes, align 16, then subtract 8 for return address (RSP % 16 == 8 at entry).
			let base = (orig_rsp.wrapping_sub(0x180)) & !0xFu64;
			let call_rsp = base.wrapping_sub(8);
			// [call_rsp + 0] = ret_va (8), [call_rsp + 8..40] = shadow space (32), [call_rsp + 48] = DEVMODEW (220)
			let devmode_va = call_rsp + 48;
			(call_rsp, devmode_va, 0x130usize)
		} else {
			let call_rsp = (orig_rsp.wrapping_sub(0x140)) & !0xFu64;
			// [call_rsp + 0] = ret_va (4), [call_rsp + 4] = devmode_va (4), [call_rsp + 8] = flags (4)
			// [call_rsp + 16] = DEVMODEW (220) or DEVMODEA (156)
			let devmode_va = call_rsp + 16;
			(call_rsp, devmode_va, 0x100usize)
		};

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

		// Arm return trampoline at ret_va in USER32 .text slack.
		if let Some(target) = self.target.as_mut() {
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
			frame[0..8].copy_from_slice(&ret_va.to_le_bytes());
			if !write_guest_virt(cpu, hw, call_rsp, &frame) {
				self.disarm_ret(hw);
				return true;
			}
		} else {
			let mut frame = [0u8; 12];
			frame[0..4].copy_from_slice(&(ret_va as u32).to_le_bytes());
			frame[4..8].copy_from_slice(&(devmode_va as u32).to_le_bytes());
			frame[8..12].copy_from_slice(&0u32.to_le_bytes()); // dwFlags = 0
			if !write_guest_virt(cpu, hw, call_rsp, &frame) {
				self.disarm_ret(hw);
				return true;
			}
		}

		self.in_flight = Some(SavedCall {
			gpr: cpu.gpr,
			rip: trap_va,
			rflags: cpu.rflags,
			width: req.width,
			height: req.height,
			bpp: req.bpp,
			include_bpp: req.include_bpp,
		});
		self.in_flight_instrs = 0;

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

	fn on_ret_trap(&mut self, cpu: &mut Cpu, hw: &mut Hw) -> bool {
		let rc = (cpu.gpr[0] & 0xFFFF_FFFF) as i32;
		self.disarm_ret(hw);

		let Some(saved) = self.in_flight.take() else {
			return false;
		};
		self.in_flight_instrs = 0;

		// Restore original thread state cleanly so the original message-pump call proceeds.
		cpu.gpr = saved.gpr;
		cpu.rip = saved.rip;
		cpu.rflags = saved.rflags;

		self.last_result = Some(rc);
		self.note(format!(
			"ChangeDisplaySettings({}x{}x{}, bpp_flag={}) returned {} (svga now {}x{}x{})",
			saved.width, saved.height, saved.bpp, saved.include_bpp, rc, hw.svga.xres, hw.svga.yres, hw.svga.bpp
		));

		if rc == DISP_CHANGE_SUCCESSFUL {
			// Only clear pending if no newer resize was queued while this call was in flight.
			if self.pending.as_ref().is_some_and(|p| p.width == saved.width && p.height == saved.height) {
				self.pending = None;
			}
		} else {
			let mut note_msg = None;
			if let Some(req) = self.pending.as_mut() {
				if req.width == saved.width && req.height == saved.height {
					req.attempts += 1;
					if !req.is_fallback && req.attempts == 1 {
						// Retry the exact target once with DM_BITSPERPEL toggled in case the driver rejects or requires explicit bpp.
						req.include_bpp = !req.include_bpp;
					} else if rc == DISP_CHANGE_BADMODE || rc == DISP_CHANGE_FAILED {
						if !req.fallbacks.is_empty() {
							let (fw, fh) = req.fallbacks.remove(0);
							if hw.svga.is_enabled() && fw == hw.svga.xres && fh == hw.svga.yres {
								note_msg = Some(format!(
									"mode {}x{} rejected (rc={rc}); guest is already at best fitting standard mode {}x{}",
									req.width, req.height, fw, fh
								));
								self.pending = None;
							} else {
								note_msg = Some(format!(
									"mode {}x{} rejected (rc={rc}), falling back to standard mode {}x{}",
									req.width, req.height, fw, fh
								));
								req.width = fw;
								req.height = fh;
								req.is_fallback = true;
								req.include_bpp = req.bpp >= 16;
							}
						} else {
							note_msg = Some(format!(
								"giving up on {}x{} (rc={rc}, no more fallback modes)",
								req.width, req.height
							));
							self.pending = None;
						}
					} else if req.attempts >= MAX_ATTEMPTS {
						note_msg = Some(format!("giving up after {} attempts (last rc={rc})", req.attempts));
						self.pending = None;
					}
				}
			}
			if let Some(msg) = note_msg {
				self.note(msg);
			}
		}
		true
	}

	fn arm_hooks_if_mapped(&mut self, cpu: &Cpu, hw: &mut Hw) -> usize {
		let Some(target) = self.target.as_mut() else {
			return 0;
		};
		let mut newly_armed = 0;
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

fn inspect_user32_pe(cpu: &Cpu, ram: &Ram, base: u64, is_64: bool, is_win9x: bool) -> Option<User32Target> {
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
	let num_sections = read_u16_v(cpu, ram, pe + 6)?;
	let opt_size = read_u16_v(cpu, ram, pe + 20)? as u64;
	let opt = pe + 24;
	let magic = read_u16_v(cpu, ram, opt)?;
	let export_dir_rva = match magic {
		0x010B if !is_64 => read_u32_v(cpu, ram, opt + 96)? as u64,
		0x020B if is_64 => read_u32_v(cpu, ram, opt + 112)? as u64,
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

	let change_name = if is_win9x { "ChangeDisplaySettingsA" } else { "ChangeDisplaySettingsW" };
	let hook_names = if is_win9x { HOOK_NAMES_9X } else { HOOK_NAMES_NT };

	let mut change_va = None;
	let mut hooks = Vec::new();

	for i in 0..num_names {
		let nrva = read_u32_v(cpu, ram, base + names_rva + i * 4)? as u64;
		let Some(fname) = read_cstr_v(cpu, ram, base + nrva, 64) else {
			continue;
		};
		let is_change = fname == change_name;
		let hook_match = hook_names.iter().copied().find(|&h| h == fname);
		if !is_change && hook_match.is_none() {
			continue;
		}
		let ord = read_u16_v(cpu, ram, base + ords_rva + i * 2)? as u64;
		let fn_rva = read_u32_v(cpu, ram, base + funcs_rva + ord * 4)? as u64;
		let fn_va = base + fn_rva;
		if is_change {
			change_va = Some(fn_va);
		}
		if hook_match.is_some() {
			let mut orig = [0u8; 3];
			if let Some(phys) = translate_3(cpu, ram, fn_va) {
				if read_guest_virt(cpu, ram, fn_va, &mut orig) {
					hooks.push(EntryHook {
						va: fn_va,
						phys,
						orig,
						armed: false,
					});
				}
			}
		}
	}

	let change_display_va = change_va?;
	if hooks.is_empty() {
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
			let chars = read_u32_v(cpu, ram, sh + 36)?;
			if chars & 0x2000_0000 == 0 {
				continue; // not IMAGE_SCN_MEM_EXECUTE
			}
			let vsize = read_u32_v(cpu, ram, sh + 8)? as u64;
			let vaddr = read_u32_v(cpu, ram, sh + 12)? as u64;
			let page_end = (vaddr + vsize + 0xFFF) & !0xFFF;
			let slack_rva = (vaddr + vsize + 3) & !3;
			if slack_rva + 3 <= page_end {
				let cand = base + slack_rva;
				if translate_3(cpu, ram, cand).is_some() {
					ret_va = Some(cand);
					break;
				}
			}
		}
	}
	let ret_va = ret_va?;
	let ret_phys = translate_3(cpu, ram, ret_va)?;
	let mut ret_orig = [0u8; 3];
	read_guest_virt(cpu, ram, ret_va, &mut ret_orig);

	Some(User32Target {
		is_64bit: is_64,
		is_win9x,
		change_display_va,
		ret_va,
		ret_phys,
		ret_orig,
		ret_armed: false,
		hooks,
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
	// Fallback: scan the entire 4 KiB code page for 4+ consecutive 0xCC or 0x90 bytes.
	let mut page = [0u8; 0x1000];
	if read_guest_virt(cpu, ram, page_start, &mut page) {
		for i in 0..=0x1000 - 4 {
			let b = page[i];
			if (b == 0xCC || b == 0x90) && page[i + 1] == b && page[i + 2] == b && page[i + 3] == b {
				let cand = page_start + i as u64;
				if translate_3(cpu, ram, cand).is_some() {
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

/// Scans physical RAM (4 KiB aligned) for a loaded `USER32.dll` PE header and resolves it via
/// its `OptionalHeader.ImageBase` in either the current address space or the desktop's page
/// tables (`guest_windows::detect`), so it works even while the CPU is halted at CPL 0.
fn discover_user32_phys(cpu: &Cpu, ram: &Ram, screen_w: i32, screen_h: i32) -> Option<User32Target> {
	let is_64 = (cpu.sys.efer & 0x400) != 0;
	let desktop_paging: Option<Paging> = if !is_64 {
		guest_windows::detect(ram, screen_w, screen_h, false).map(|r| r.paging)
	} else {
		None
	};
	let mut derived_paging: Option<Paging> = None;
	let mut derive_calls = 0usize;

	let mut pa = 0x10_0000usize;
	while pa + 0x1000 <= ram.len() {
		if let Some((image_base, is_win9x)) = pe_dll_image_base(&ram[pa..pa + 0x1000], is_64) {
			if let Some(t) = inspect_user32_pe(cpu, ram, image_base, is_64, is_win9x) {
				return Some(t);
			}
			// If current CR3 already maps image_base to this exact physical page, we already
			// inspected this DLL and confirmed it is not USER32.dll.
			let inspected_in_cur = translate_ro(cpu, ram, image_base) == Some(pa as u64);
			if !is_64 && !inspected_in_cur {
				let mut inspected_in_pg = false;
				if let Some(pg) = desktop_paging {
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
				if !inspected_in_pg && derive_calls < 16 {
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
		pa += 0x1000;
	}

	// Also scan non-zero pages in ChunkedRam (for WASM or >flat-cap guests).
	if ram.has_chunked() {
		let mut found: Option<User32Target> = None;
		ram.for_each_nonzero_chunk_page(0x1000, |_page_idx, page| {
			if found.is_some() {
				return;
			}
			if let Some((image_base, is_win9x)) = pe_dll_image_base(page, is_64) {
				if let Some(t) = inspect_user32_pe(cpu, ram, image_base, is_64, is_win9x) {
					found = Some(t);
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

	if r16(base)? != 0x5A4D {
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

	let change_name = if is_win9x { "ChangeDisplaySettingsA" } else { "ChangeDisplaySettingsW" };
	let hook_names = if is_win9x { HOOK_NAMES_9X } else { HOOK_NAMES_NT };

	let mut change_va = None;
	let mut hooks = Vec::new();
	for i in 0..num_names {
		let nrva = r32(base + names_rva + i * 4)? as u64;
		let Some(fname) = rcstr(base + nrva, 64) else { continue };
		let is_change = fname == change_name;
		let hook_match = hook_names.iter().copied().find(|&h| h == fname);
		if !is_change && hook_match.is_none() {
			continue;
		}
		let ord = r16(base + ords_rva + i * 2)? as u64;
		let fn_rva = r32(base + funcs_rva + ord * 4)? as u64;
		let fn_va = base + fn_rva;
		if is_change {
			change_va = Some(fn_va);
		}
		if hook_match.is_some() {
			let mut orig = [0u8; 3];
			if let Some(phys) = tr3(fn_va) {
				if read_v(fn_va, &mut orig) {
					hooks.push(EntryHook { va: fn_va, phys, orig, armed: false });
				}
			}
		}
	}

	let change_display_va = change_va?;
	if hooks.is_empty() {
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
		let mut page = [0u8; 0x1000];
		if read_v(page_start, &mut page) {
			for i in 0..=0x1000 - 4 {
				let b = page[i];
				if (b == 0xCC || b == 0x90) && page[i + 1] == b && page[i + 2] == b && page[i + 3] == b {
					let cand = page_start + i as u64;
					if tr3(cand).is_some() {
						return Some(cand);
					}
				}
			}
		}
		None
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
			let chars = r32(sh + 36)?;
			if chars & 0x2000_0000 == 0 {
				continue;
			}
			let vsize = r32(sh + 8)? as u64;
			let vaddr = r32(sh + 12)? as u64;
			let page_end = (vaddr + vsize + 0xFFF) & !0xFFF;
			let slack_rva = (vaddr + vsize + 3) & !3;
			if slack_rva + 3 <= page_end {
				let cand = base + slack_rva;
				if tr3(cand).is_some() {
					ret_va = Some(cand);
					break;
				}
			}
		}
	}
	let ret_va = ret_va?;
	let ret_phys = tr3(ret_va)?;
	let mut ret_orig = [0u8; 3];
	read_v(ret_va, &mut ret_orig);

	Some(User32Target {
		is_64bit: false,
		is_win9x,
		change_display_va,
		ret_va,
		ret_phys,
		ret_orig,
		ret_armed: false,
		hooks,
	})
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn fallback_modes_never_overflow_viewport() {
		// 1120x680: 1024x768 is taller than 680, so best fitting modes are 800x600 then 640x480.
		assert_eq!(fallback_modes_for(1120, 680), vec![(800, 600), (640, 480)]);
		// 1300x760: 1280x720 fits cleanly, then 800x600, 640x480.
		let m1300 = fallback_modes_for(1300, 760);
		assert_eq!(m1300[0], (1280, 720));
		assert!(m1300.iter().all(|&(w, h)| w <= 1300 && h <= 760));
		// 1500x950: 1440x900 is the largest fitting standard mode.
		let m1500 = fallback_modes_for(1500, 950);
		assert_eq!(m1500[0], (1440, 900));
		assert!(m1500.iter().all(|&(w, h)| w <= 1500 && h <= 950));
		// Exact standard mode 1280x720 is excluded from its own fallbacks.
		let m1280 = fallback_modes_for(1280, 720);
		assert!(!m1280.contains(&(1280, 720)));
		assert_eq!(m1280[0], (800, 600));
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
}
