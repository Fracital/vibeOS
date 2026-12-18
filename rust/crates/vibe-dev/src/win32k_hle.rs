//! win32k.sys HLE for Windows NT guests, the Rust engine's side of src/dos/win32kHle.ts: entry
//! points of the guest's own win32k.sys run as host code through the `FE 38 C0` trap, so the
//! guest stops executing them as x86. Same traps, same discovery, same kill switches and the
//! same differential mode as the TypeScript engine.
//!
//! - EngSetPointerShape, EngMovePointer (exports): the software pointer GDI draws when the display
//!   driver (framebuf.dll on the Bochs adapter) has no hardware pointer. The host records shape,
//!   hot spot, position and visibility, answers SPS_ACCEPT_NOEXCLUDE and creates no sprite.
//! - ProcessMouseInput, ProcessKeyboardInput (signatures): the raw input thread's record readers.
//!   The host's MOUSE_INPUT_DATA (absolute moves, buttons, wheel) and KEYBOARD_INPUT_DATA records
//!   replace what mouclass and kbdclass delivered; one PS/2 byte or key rings the guest per batch.
//! - vSrcAlignCopyMemory, vSrcCopyS32D32Identity, vSrcOpaqCopyS1D32, vSrcTranCopyS1D32
//!   (signatures): scanline and 32bpp source copy blits and 1bpp to 32bpp expansion, on RAM and
//!   the linear framebuffer.
//!
//! A handler reads every guest page it needs before it changes anything; a page that does not
//! translate makes it decline: the overwritten prologue is emulated and the guest code runs (and
//! takes the page fault itself).

use std::collections::HashMap;

use vibe_cpu::system::Access;
use vibe_cpu::{Bus, Cpu, Mode, CS, SS};

use crate::guest_windows::{translate, Paging};
use crate::machine::Hw;

/// The callback id of the guest kernel HLE trap (`FE 38 C0`), as in guestKernelHle.ts.
pub const CB_GUEST_HLE: u8 = 0xC0;
const TRAP: [u8; 3] = [0xFE, 0x38, CB_GUEST_HLE];

const WIN32K_BASES: [u32; 2] = [0xbf80_0000, 0xa000_0000];
const WIN32K_SEARCH: u32 = 0x100_0000;
const WIN32K_STEP: u32 = 0x1_0000;
const POLL_PENDING: u64 = 2_000_000;
const POLL_ARMED: u64 = 20_000_000;

const SPS_ACCEPT_NOEXCLUDE: u32 = 2;
const SPS_ALPHA: u32 = 0x10;
const BMF_1BPP: u32 = 1;
const BMF_4BPP: u32 = 2;
const BMF_8BPP: u32 = 3;
const BMF_16BPP: u32 = 4;
const BMF_24BPP: u32 = 5;
const BMF_32BPP: u32 = 6;
const XO_TRIVIAL: u32 = 1;
const XO_TABLE: u32 = 2;
const MAX_POINTER: u32 = 256;
const MAX_SCAN_SECTION: usize = 16 * 1024 * 1024;
const MAX_BLIT_BYTES: u64 = 16 * 1024 * 1024;

const MOUSE_MOVE_ABSOLUTE: u16 = 1;
const MOUSE_WHEEL: u16 = 0x400;
const MOUSE_INPUT_DATA_SIZE: usize = 0x18;
const KEY_BREAK: u16 = 1;
const KEY_E0: u16 = 2;
const KEY_E1: u16 = 4;
const KEYBOARD_INPUT_DATA_SIZE: usize = 0x0c;
const MAXIMUM_ITEMS_READ: usize = 10;

const IMAGE_SCN_MEM_EXECUTE: u32 = 0x2000_0000;
const IMAGE_SCN_MEM_DISCARDABLE: u32 = 0x0200_0000;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Group {
	Cursor,
	Input,
	Gdi,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
	SetPointerShape,
	MovePointer,
	MouseInput,
	KeyboardInput,
	AlignCopy,
	CopyS32D32,
	OpaqS1D32,
	TranS1D32,
}

struct Target {
	name: &'static str,
	group: Group,
	kind: Kind,
	/// an export of win32k.sys; otherwise `sig` is searched in its code and must match once
	export: bool,
	sig: &'static str,
	/// stdcall argument count (the return pops them)
	args: u32,
}

const TARGETS: [Target; 8] = [
	Target { name: "EngSetPointerShape", group: Group::Cursor, kind: Kind::SetPointerShape, export: true, sig: "", args: 10 },
	Target { name: "EngMovePointer", group: Group::Cursor, kind: Kind::MovePointer, export: true, sig: "", args: 4 },
	Target { name: "ProcessMouseInput", group: Group::Input, kind: Kind::MouseInput, export: false, sig: "8bff558bec 5151 53 e8???????? 33db 391d???????? a3???????? 0f85", args: 1 },
	Target { name: "ProcessKeyboardInput", group: Group::Input, kind: Kind::KeyboardInput, export: false, sig: "8bff558bec 53 56 57 e8???????? a1???????? 85c0 8b7508 74?? 8378??00 77?? 8b7e?? 8d46??", args: 1 },
	Target { name: "vSrcAlignCopyMemory", group: Group::Gdi, kind: Kind::AlignCopy, export: false, sig: "8bff558bec 8b450c 8b4d08 3bc1 72", args: 3 },
	Target { name: "vSrcCopyS32D32Identity", group: Group::Gdi, kind: Kind::CopyS32D32, export: false, sig: "8bff558bec 51 53 56 8b7508 837e0c00 8b4624 8b4e04 57 8d3c81 8b462c 8b4e08 8d1c81", args: 1 },
	Target { name: "vSrcTranCopyS1D32", group: Group::Gdi, kind: Kind::TranS1D32, export: false, sig: "8bff558bec 8b450c 8b4d18 8b5514 53 56 8b7520 57 8bf8 c1f803 034508 8d148a", args: 11 },
	Target { name: "vSrcOpaqCopyS1D32", group: Group::Gdi, kind: Kind::OpaqS1D32, export: false, sig: "8bff558bec 83ec24 8b550c a1???????? 8b4d18 53 56 8bf2 c1fa03 035508 8945fc 8b4514 8d0488", args: 11 },
];

/// The pointer shape GDI handed over, as straight RGBA.
#[derive(Clone, Debug, Default)]
pub struct CursorShape {
	pub width: u32,
	pub height: u32,
	pub hot_x: i32,
	pub hot_y: i32,
	pub rgba: Vec<u8>,
	/// pixels the guest shape inverts (drawn black in `rgba`)
	pub invert: Option<Vec<u8>>,
	/// no visible pixel (the shipped XP disk's system cursors are blank)
	pub empty: bool,
}

#[derive(Clone, Debug, Default)]
pub struct CursorState {
	pub visible: bool,
	pub x: i32,
	pub y: i32,
	/// bumps on every new shape or visibility change
	pub serial: u32,
	pub shape: Option<CursorShape>,
}

struct Trap {
	/// index into TARGETS; `ret_of` set for a differential return trap
	target: usize,
	ret_of: bool,
	va: u32,
	phys: [u64; 3],
	original: [u8; 3],
	active: bool,
	calls: u64,
	declines: u64,
	/// prepare data: DEVICEINFO iosb and record buffer offsets for the input readers
	data: [u32; 2],
}

struct TargetState {
	enabled: bool,
	trap: Option<usize>,
	unresolvable: bool,
	diff_checks: u64,
	diff_mismatches: u64,
}

struct PendingDiff {
	target: usize,
	rows: Vec<(u32, usize)>,
	expected: Vec<u8>,
	return_to: u32,
	esp_after: u32,
	note: String,
}

#[derive(Clone, Copy)]
struct MouseRecord {
	x: i32,
	y: i32,
	flags: u16,
	data: u16,
}

#[derive(Clone)]
struct KeyRecord {
	make: u16,
	flags: u16,
	bytes: Vec<u8>,
}

#[derive(Clone, Copy)]
struct Module {
	base: u32,
}

enum Outcome {
	Return,
	Decline,
}

/// Per-machine win32k HLE state, owned by the Board and polled by the run loop.
pub struct Win32kHle {
	/// the whole layer; off unless the host turns it on (the per-VM guestKernelHle setting)
	pub enabled: bool,
	pub diff: bool,
	module: Option<Module>,
	listed_base: Option<u32>,
	locate_attempts: u32,
	states: Vec<TargetState>,
	traps: Vec<Trap>,
	by_phys: HashMap<u64, usize>,
	return_traps: HashMap<usize, usize>,
	pending: Vec<PendingDiff>,
	since_poll: u64,
	polls: u64,
	session_cr3s: Vec<u64>,
	cursor: CursorState,
	guest_sprite: bool,
	mouse_queue: Vec<MouseRecord>,
	mouse_buttons: u8,
	mouse_x: i32,
	mouse_y: i32,
	host_owns_mouse: bool,
	key_queue: Vec<KeyRecord>,
	key_prefix: u8,
	key_doorbells: usize,
	host_owns_keyboard: bool,
	/// scancode bytes the machine must put in the 8042 queue (keyboard doorbells)
	pub ring: Vec<u8>,
	pub log: Vec<String>,
}

impl Default for Win32kHle {
	fn default() -> Self {
		Win32kHle {
			enabled: std::env::var_os("VIBEBOX_WIN32K_HLE").is_some(),
			diff: std::env::var_os("VIBEBOX_WIN32K_DIFF").is_some(),
			module: None,
			listed_base: None,
			locate_attempts: 0,
			// VIBEBOX_WIN32K_OFF: groups (cursor, input, gdi) or trap names to leave alone
			states: {
				let off = std::env::var("VIBEBOX_WIN32K_OFF").unwrap_or_default().to_ascii_lowercase();
				let off: Vec<&str> = off.split(',').filter(|s| !s.is_empty()).collect();
				TARGETS
					.iter()
					.map(|t| {
						let group = format!("{:?}", t.group).to_ascii_lowercase();
						let enabled = !off.iter().any(|o| *o == group || *o == t.name.to_ascii_lowercase());
						TargetState { enabled, trap: None, unresolvable: false, diff_checks: 0, diff_mismatches: 0 }
					})
					.collect()
			},
			traps: Vec::new(),
			by_phys: HashMap::new(),
			return_traps: HashMap::new(),
			pending: Vec::new(),
			since_poll: POLL_PENDING,
			polls: 0,
			session_cr3s: Vec::new(),
			cursor: CursorState { visible: false, x: -1, y: -1, serial: 0, shape: None },
			guest_sprite: false,
			mouse_queue: Vec::new(),
			mouse_buttons: 0,
			mouse_x: 0,
			mouse_y: 1,
			host_owns_mouse: false,
			key_queue: Vec::new(),
			key_prefix: 0,
			key_doorbells: 0,
			host_owns_keyboard: false,
			ring: Vec::new(),
			log: Vec::new(),
		}
	}
}

fn i32_of(v: u32) -> i32 {
	v as i32
}

fn parse_sig(sig: &str) -> Vec<Option<u8>> {
	let clean: String = sig.chars().filter(|c| !c.is_whitespace()).collect();
	clean.as_bytes().chunks(2).map(|c| if c == b"??" { None } else { u8::from_str_radix(std::str::from_utf8(c).unwrap_or("00"), 16).ok() }).collect()
}

fn find_bytes(hay: &[u8], needle: &[u8]) -> Option<usize> {
	hay.windows(needle.len()).position(|w| w == needle)
}

fn rd16(b: &[u8], o: usize) -> u32 {
	u16::from_le_bytes([b[o], b[o + 1]]) as u32
}

fn rd32(b: &[u8], o: usize) -> u32 {
	u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

/// Guest linear memory through one address space's page tables, for discovery (RAM only).
struct Space<'a> {
	ram: &'a [u8],
	paging: Paging,
}

impl Space<'_> {
	fn tr(&self, va: u32) -> Option<usize> {
		translate(self.ram, self.paging, va)
	}

	fn read(&self, va: u32, len: usize) -> Option<Vec<u8>> {
		let mut out = vec![0u8; len];
		let mut done = 0;
		while done < len {
			let cur = va.wrapping_add(done as u32);
			let n = (len - done).min(0x1000 - (cur & 0xfff) as usize);
			let pa = self.tr(cur)?;
			if pa + n > self.ram.len() {
				return None;
			}
			out[done..done + n].copy_from_slice(&self.ram[pa..pa + n]);
			done += n;
		}
		Some(out)
	}

	fn u16(&self, va: u32) -> Option<u32> {
		self.read(va, 2).map(|b| rd16(&b, 0))
	}

	fn u32(&self, va: u32) -> Option<u32> {
		self.read(va, 4).map(|b| rd32(&b, 0))
	}
}

struct Pe {
	size: u32,
	exports: Vec<(String, u32)>,
	/// (rva, size, characteristics)
	sections: Vec<(u32, u32, u32)>,
	name: String,
}

fn parse_pe(sp: &Space, base: u32) -> Option<Pe> {
	if sp.u16(base)? != 0x5a4d {
		return None;
	}
	let lfanew = sp.u32(base + 0x3c)?;
	if lfanew > 0x1000 {
		return None;
	}
	let nt = base.checked_add(lfanew)?;
	if sp.u32(nt)? != 0x0000_4550 || sp.u16(nt.checked_add(4)?)? != 0x14c {
		return None;
	}
	let nsec = sp.u16(nt.checked_add(6)?)?;
	let optsz = sp.u16(nt.checked_add(20)?)?;
	let opt = nt.checked_add(24)?;
	if sp.u16(opt)? != 0x10b || optsz < 100 {
		return None;
	}
	let size = sp.u32(opt.checked_add(56)?)?;
	let exp_rva = sp.u32(opt.checked_add(96)?)?;
	let mut sections = Vec::new();
	for i in 0..nsec.min(96) {
		let s = opt.checked_add(optsz)?.checked_add(i.checked_mul(40)?)?;
		sections.push((sp.u32(s.checked_add(12)?)?, sp.u32(s.checked_add(8)?)?, sp.u32(s.checked_add(36)?)?));
	}
	let mut exports = Vec::new();
	let mut name = String::new();
	if exp_rva != 0 {
		let ed = base.checked_add(exp_rva)?;
		if let Some(dir) = sp.read(ed, 40) {
			let nnames = rd32(&dir, 24).min(4096);
			let funcs = base.checked_add(rd32(&dir, 28))?;
			let names = base.checked_add(rd32(&dir, 32))?;
			let ords = base.checked_add(rd32(&dir, 36))?;
			let read_str = |va: u32| -> Option<String> {
				let b = sp.read(va, 64).or_else(|| sp.read(va, 0x1000 - (va & 0xfff) as usize))?;
				let end = b.iter().position(|&c| c == 0).unwrap_or(b.len());
				Some(String::from_utf8_lossy(&b[..end]).into_owned())
			};
			if let Some(nva) = base.checked_add(rd32(&dir, 12)) {
				if let Some(n) = read_str(nva) {
					name = n.to_ascii_lowercase();
				}
			}
			for i in 0..nnames {
				let (Some(nptr_va), Some(ord_va)) = (names.checked_add(i * 4), ords.checked_add(i * 2)) else { continue };
				let (Some(np), Some(ord)) = (sp.u32(nptr_va), sp.u16(ord_va)) else { continue };
				let (Some(nva), Some(fva)) = (base.checked_add(np), ord.checked_mul(4).and_then(|o| funcs.checked_add(o))) else { continue };
				let (Some(n), Some(rva)) = (read_str(nva), sp.u32(fva)) else { continue };
				exports.push((n, rva));
			}
		}
	}
	Some(Pe { size, exports, sections, name })
}

fn paging_of(cpu: &Cpu, cr3: u64) -> Paging {
	if cpu.sys.cr4 & 0x20 != 0 {
		Paging::Pae((cr3 & 0xffff_ffe0) as usize)
	} else {
		Paging::X86((cr3 & 0xffff_f000) as usize)
	}
}

/// A trapped call: the CPU and the bus, with guest memory helpers that translate through the
/// CPU's own page tables (setting accessed and dirty bits as the guest's own access would).
struct Ctx<'a> {
	cpu: &'a mut Cpu,
	hw: &'a mut Hw,
}

impl Ctx<'_> {
	fn tr(&mut self, va: u32, write: bool) -> Option<u64> {
		let cr2 = self.cpu.sys.cr2;
		let r = self.cpu.sys.translate(self.hw, va as u64, if write { Access::Write } else { Access::Read }, 0);
		self.cpu.sys.cr2 = cr2;
		r.ok()
	}

	fn chunks(&mut self, va: u32, len: usize, write: bool) -> Option<Vec<(u64, usize)>> {
		let mut out = Vec::new();
		let mut done = 0;
		while done < len {
			let cur = va.wrapping_add(done as u32);
			let n = (len - done).min(0x1000 - (cur & 0xfff) as usize);
			out.push((self.tr(cur, write)?, n));
			done += n;
		}
		Some(out)
	}

	fn read(&mut self, va: u32, len: usize) -> Option<Vec<u8>> {
		let mut out = vec![0u8; len];
		let mut o = 0;
		for (pa, n) in self.chunks(va, len, false)? {
			if !self.hw.read(pa, &mut out[o..o + n]) {
				return None;
			}
			o += n;
		}
		Some(out)
	}

	fn u32(&mut self, va: u32) -> Option<u32> {
		self.read(va, 4).map(|b| rd32(&b, 0))
	}

	fn stack_va(&self, offset: u32) -> Option<u32> {
		if !self.cpu.seg[SS].big {
			return None;
		}
		let ss_base = self.cpu.seg[SS].base as u32;
		let esp = (self.cpu.gpr[4] as u32).checked_add(offset)?;
		Some(ss_base.wrapping_add(esp))
	}

	fn arg(&mut self, i: u32) -> Option<u32> {
		let off = 4u32.checked_add(i.checked_mul(4)?)?;
		let va = self.stack_va(off)?;
		self.u32(va)
	}

	/// Writes after translating every destination page.
	fn write(&mut self, va: u32, data: &[u8]) -> Option<()> {
		let ch = self.chunks(va, data.len(), true)?;
		let mut o = 0;
		for (pa, n) in ch {
			if !self.hw.write(pa, &data[o..o + n]) {
				return None;
			}
			o += n;
		}
		Some(())
	}

	fn ret(&mut self, value: u32, args: u32) -> Option<()> {
		let ra_va = self.stack_va(0)?;
		let ra = self.u32(ra_va)?;
		let esp = self.cpu.gpr[4] as u32;
		self.cpu.gpr[0] = value as u64;
		self.cpu.gpr[4] = esp.wrapping_add(4 + 4 * args) as u64;
		self.cpu.rip = ra as u64;
		Some(())
	}
}

impl Win32kHle {
	// -------------------------------------------------------------------------------------
	// host API
	// -------------------------------------------------------------------------------------

	pub fn set_trap_enabled(&mut self, hw: &mut Hw, name: &str, on: bool) -> bool {
		let Some(i) = TARGETS.iter().position(|t| t.name == name) else { return false };
		self.states[i].enabled = on;
		if !on {
			if let Some(ti) = self.states[i].trap.take() {
				self.disarm(hw, ti);
				if TARGETS[i].group == Group::Cursor {
					self.guest_sprite = true;
				}
			}
		}
		true
	}

	pub fn set_group_enabled(&mut self, hw: &mut Hw, group: Group, on: bool) {
		for (i, t) in TARGETS.iter().enumerate() {
			if t.group == group {
				let name = TARGETS[i].name;
				self.set_trap_enabled(hw, name, on);
			}
		}
	}

	/// Turns the layer off: every trap's original bytes go back.
	pub fn set_enabled(&mut self, hw: &mut Hw, on: bool) {
		self.enabled = on;
		if !on {
			for ti in 0..self.traps.len() {
				self.disarm(hw, ti);
			}
			for s in self.states.iter_mut() {
				s.trap = None;
			}
			self.traps.clear();
			self.by_phys.clear();
			self.return_traps.clear();
			self.module = None;
		}
	}

	pub fn cursor(&self) -> &CursorState {
		&self.cursor
	}

	pub fn is_pointer_trapped(&self) -> bool {
		self.armed(Kind::SetPointerShape) && self.armed(Kind::MovePointer) && !self.guest_sprite
	}

	pub fn is_input_trapped(&self) -> bool {
		self.armed(Kind::MouseInput)
	}

	pub fn is_keyboard_trapped(&self) -> bool {
		self.armed(Kind::KeyboardInput)
	}

	fn armed(&self, kind: Kind) -> bool {
		TARGETS.iter().position(|t| t.kind == kind).and_then(|i| self.states[i].trap).map(|ti| self.traps[ti].active).unwrap_or(false)
	}

	/// One line per target, for logs and the page's status.
	pub fn describe(&self) -> String {
		let base = self.module.map(|m| format!("0x{:x}", m.base)).unwrap_or_else(|| "not found".into());
		let mut s = format!("win32k.sys {}, polls={}\n", base, self.polls);
		for (i, t) in TARGETS.iter().enumerate() {
			let st = &self.states[i];
			let (state, calls, declines) = match st.trap {
				_ if !st.enabled => ("off", 0, 0),
				Some(ti) => (if self.traps[ti].active { "armed" } else { "installed, page out" }, self.traps[ti].calls, self.traps[ti].declines),
				None if st.unresolvable => ("not found", 0, 0),
				None => ("pending", 0, 0),
			};
			s.push_str(&format!("  {}: {} calls={} declines={}", t.name, state, calls, declines));
			if st.diff_checks > 0 {
				s.push_str(&format!(" diff={}/{} bad", st.diff_checks, st.diff_mismatches));
			}
			s.push('\n');
		}
		s
	}

	/// The same as describe(), as JSON for the page.
	pub fn status_json(&self) -> String {
		let mut items = Vec::new();
		for (i, t) in TARGETS.iter().enumerate() {
			let st = &self.states[i];
			let tr = st.trap.map(|ti| &self.traps[ti]);
			items.push(format!(
				"{{\"name\":\"{}\",\"group\":\"{:?}\",\"enabled\":{},\"installed\":{},\"active\":{},\"calls\":{},\"declines\":{},\"va\":{},\"diffChecks\":{},\"diffMismatches\":{}}}",
				t.name,
				t.group,
				st.enabled,
				tr.is_some(),
				tr.map(|x| x.active).unwrap_or(false),
				tr.map(|x| x.calls).unwrap_or(0),
				tr.map(|x| x.declines).unwrap_or(0),
				tr.map(|x| x.va).unwrap_or(0),
				st.diff_checks,
				st.diff_mismatches
			));
		}
		format!("{{\"enabled\":{},\"diff\":{},\"base\":{},\"traps\":[{}]}}", self.enabled, self.diff, self.module.map(|m| m.base).unwrap_or(0), items.join(","))
	}

	/// Queues the pointer at (x, y) on a w x h screen with `buttons` (bit 0 left, 1 right,
	/// 2 middle, 3 X1, 4 X2) and a wheel delta in WHEEL_DELTA units (120 per notch, positive up).
	pub fn push_mouse(&mut self, x: i32, y: i32, buttons: u8, wheel: i32, w: u32, h: u32) {
		let cx = w.max(1) as i64;
		let cy = h.max(1) as i64;
		let px = (x as i64).clamp(0, cx - 1);
		let py = (y as i64).clamp(0, cy - 1);
		// win32k computes (v * cxScreen) >> 16: the smallest v that lands on the pixel
		let mut lx = ((px * 65536 + cx - 1) / cx).min(0xffff) as i32;
		let mut ly = ((py * 65536 + cy - 1) / cy).min(0xffff) as i32;
		if lx == 0 && ly == 0 {
			ly = 1;
		}
		lx = lx.min(0xffff);
		ly = ly.min(0xffff);
		let changed = (buttons ^ self.mouse_buttons) & 0x1f;
		let mut flags = 0u16;
		for b in 0..5 {
			if changed & (1 << b) != 0 {
				flags |= if buttons & (1 << b) != 0 { 1 << (2 * b) } else { 2 << (2 * b) };
			}
		}
		self.mouse_buttons = buttons & 0x1f;
		self.mouse_x = lx;
		self.mouse_y = ly;
		self.host_owns_mouse = true;
		if flags == 0 && wheel == 0 {
			if let Some(last) = self.mouse_queue.last_mut() {
				if last.flags == 0 {
					last.x = lx;
					last.y = ly;
					return;
				}
			}
		}
		self.mouse_queue.push(MouseRecord { x: lx, y: ly, flags, data: 0 });
		if wheel != 0 {
			self.mouse_queue.push(MouseRecord { x: lx, y: ly, flags: MOUSE_WHEEL, data: wheel.clamp(-32768, 32767) as i16 as u16 });
		}
		if self.mouse_queue.len() > 256 {
			let n = self.mouse_queue.len() - 256;
			self.mouse_queue.drain(..n);
		}
	}

	pub fn pending_mouse_records(&self) -> usize {
		self.mouse_queue.len()
	}

	/// One set 1 scancode byte from the host. Doorbell bytes to send land in `ring`.
	pub fn push_scancode(&mut self, byte: u8) {
		if byte == 0xe0 || byte == 0xe1 {
			self.key_prefix = byte;
			return;
		}
		let flags = if byte & 0x80 != 0 { KEY_BREAK } else { 0 } | if self.key_prefix == 0xe0 { KEY_E0 } else { 0 } | if self.key_prefix == 0xe1 { KEY_E1 } else { 0 };
		let bytes = if self.key_prefix == 0xe0 { vec![0xe0, byte] } else { vec![byte] };
		self.key_prefix = 0;
		self.host_owns_keyboard = true;
		self.key_queue.push(KeyRecord { make: (byte & 0x7f) as u16, flags, bytes });
		if self.key_queue.len() > 256 {
			let n = self.key_queue.len() - 256;
			self.key_queue.drain(..n);
		}
		self.ring_if_idle();
	}

	pub fn pending_key_records(&self) -> usize {
		self.key_queue.len()
	}

	fn ring_if_idle(&mut self) {
		if self.key_doorbells > 0 || self.key_queue.is_empty() {
			return;
		}
		self.key_doorbells += 1;
		let b = self.key_queue[0].bytes.clone();
		self.ring.extend(b);
	}

	// -------------------------------------------------------------------------------------
	// discovery and trap lifetime
	// -------------------------------------------------------------------------------------

	/// From the run loop after each slice: finds win32k and installs and revalidates the traps
	/// while an address space that maps session space is at hand.
	pub fn poll(&mut self, cpu: &Cpu, hw: &mut Hw, executed: u64) {
		if !self.enabled {
			return;
		}
		self.since_poll += executed;
		let interval = if self.all_armed() { POLL_ARMED } else { POLL_PENDING };
		if self.since_poll < interval {
			return;
		}
		if !cpu.sys.paging() || cpu.sys.long_mode() {
			return;
		}
		let cur = cpu.sys.cr3;
		if cpu.sys.cpl == 3 && !self.session_cr3s.contains(&cur) {
			self.session_cr3s.insert(0, cur);
			self.session_cr3s.truncate(4);
		}
		let mut candidates = vec![cur];
		candidates.extend(self.session_cr3s.iter().copied().filter(|c| *c != cur));
		for cr3 in candidates {
			if self.poll_space(cpu, hw, paging_of(cpu, cr3)) {
				self.since_poll = 0;
				break;
			}
		}
	}

	fn all_armed(&self) -> bool {
		self.module.is_some() && self.states.iter().all(|s| !s.enabled || s.trap.is_some() || s.unresolvable)
	}

	fn poll_space(&mut self, cpu: &Cpu, hw: &mut Hw, paging: Paging) -> bool {
		if self.module.is_none() {
			let m = {
				let sp = Space { ram: &hw.ram[..], paging };
				self.locate(cpu, &sp)
			};
			let Some(m) = m else { return false };
			self.log.push(format!("win32k HLE: win32k.sys at 0x{:x}", m.base));
			self.module = Some(m);
		}
		let m = self.module.unwrap();
		{
			let sp = Space { ram: &hw.ram[..], paging };
			if sp.u16(m.base) != Some(0x5a4d) {
				return false;
			}
		}
		self.polls += 1;
		self.revalidate(hw, paging);
		for i in 0..TARGETS.len() {
			let st = &self.states[i];
			if !st.enabled || st.trap.is_some() || st.unresolvable {
				continue;
			}
			if let Some(ti) = self.install_target(hw, paging, m, i) {
				self.states[i].trap = Some(ti);
				self.log.push(format!("win32k HLE: trapped {} at 0x{:x}", TARGETS[i].name, self.traps[ti].va));
			}
		}
		true
	}

	fn locate(&mut self, cpu: &Cpu, sp: &Space) -> Option<Module> {
		for base in WIN32K_BASES {
			let mut va = base;
			while va < base + WIN32K_SEARCH {
				if sp.u16(va) == Some(0x5a4d) {
					if let Some(pe) = parse_pe(sp, va) {
						if pe.name == "win32k.sys" {
							return Some(Module { base: va });
						}
					}
				}
				va += WIN32K_STEP;
			}
		}
		// Vista and later: the loaded module list, walked once in a while and remembered
		if self.listed_base.is_none() {
			self.locate_attempts += 1;
			if self.locate_attempts % 8 != 1 {
				return None;
			}
			self.listed_base = Self::from_module_list(cpu, sp);
		}
		let base = self.listed_base?;
		parse_pe(sp, base)?;
		Some(Module { base })
	}

	/// win32k.sys's base from PsLoadedModuleList (KLDR_DATA_TABLE_ENTRY: DllBase 0x18,
	/// BaseDllName 0x2c). The list head comes from the KPCR (GDT descriptor 0x30; KdVersionBlock at
	/// 0x34, its PsLoadedModuleList at 0x18) or from ntoskrnl's export, ntoskrnl found through the
	/// page fault handler; the IDT route fails on kernels whose handlers sit in a KVA shadow mapping.
	fn from_module_list(cpu: &Cpu, sp: &Space) -> Option<u32> {
		if let Some(d) = sp.read(cpu.sys.gdtr.base as u32 + 0x30, 8) {
			if d[5] & 0x80 != 0 {
				let kpcr = (d[2] as u32) | (d[3] as u32) << 8 | (d[4] as u32) << 16 | (d[7] as u32) << 24;
				if let Some(list) = sp.u32(kpcr + 0x34).filter(|&k| k != 0).and_then(|kdv| sp.u32(kdv + 0x18)).filter(|&l| l != 0) {
					if let Some(base) = Self::walk_module_list(sp, list) {
						return Some(base);
					}
				}
			}
		}
		let idt = cpu.sys.idtr.base as u32;
		let g = sp.read(idt + 0x0e * 8, 8)?;
		let handler = rd16(&g, 0) | (rd16(&g, 6) << 16);
		let mut page = handler & !0xfff;
		let mut nt = None;
		for _ in 0..0x2000 {
			if sp.u16(page) == Some(0x5a4d) {
				if let Some(pe) = parse_pe(sp, page) {
					if page.checked_add(pe.size).is_some_and(|end| handler < end) {
						nt = Some((page, pe));
						break;
					}
				}
			}
			page = page.wrapping_sub(0x1000);
		}
		let (base, pe) = nt?;
		let list = base.checked_add(pe.exports.iter().find(|(n, _)| n == "PsLoadedModuleList")?.1)?;
		Self::walk_module_list(sp, list)
	}

	fn walk_module_list(sp: &Space, list: u32) -> Option<u32> {
		let mut e = sp.u32(list)?;
		for _ in 0..512 {
			if e == 0 || e == list {
				break;
			}
			let dll = sp.u32(e.checked_add(0x18)?)?;
			let len = sp.u16(e.checked_add(0x2c)?)? as usize;
			let buf = sp.u32(e.checked_add(0x30)?)?;
			if len > 0 && len & 1 == 0 {
				if let Some(raw) = sp.read(buf, len.min(64)) {
					let name: String = raw.chunks_exact(2).map(|c| (c[0] as char).to_ascii_lowercase()).collect();
					if name == "win32k.sys" {
						return Some(dll);
					}
				}
			}
			e = sp.u32(e)?;
		}
		None
	}

	fn install_target(&mut self, hw: &mut Hw, paging: Paging, m: Module, i: usize) -> Option<usize> {
		let t = &TARGETS[i];
		let (pe, va) = {
			let sp = Space { ram: &hw.ram[..], paging };
			let pe = parse_pe(&sp, m.base)?;
			let va = if t.export {
				let rva = pe.exports.iter().find(|(n, _)| n == t.name)?.1;
				let sec = pe.sections.iter().find(|s| rva >= s.0 && rva < s.0 + s.1.max(1))?;
				if sec.2 & IMAGE_SCN_MEM_EXECUTE == 0 || sec.2 & IMAGE_SCN_MEM_DISCARDABLE != 0 {
					return None;
				}
				m.base.checked_add(rva)?
			} else {
				match self.scan(&sp, m.base, &pe, t.sig) {
					Ok(v) => v,
					Err(fatal) => {
						if fatal {
							self.states[i].unresolvable = true;
						}
						return None;
					}
				}
			};
			(pe, va)
		};
		let _ = pe;
		let entry = {
			let sp = Space { ram: &hw.ram[..], paging };
			sp.read(va, 160)?
		};
		// XP SP2 and later start with the hot patch mov edi,edi; NT 4.0 and 2000 with push ebp
		if !(entry.starts_with(&[0x8b, 0xff, 0x55, 0x8b, 0xec]) || entry.starts_with(&[0x55, 0x8b, 0xec])) {
			return None;
		}
		let data = match t.kind {
			Kind::MouseInput => {
				let mut iosb = None;
				let mut data = None;
				for k in 0..entry.len() - 5 {
					if iosb.is_none() && entry[k] == 0x39 && entry[k + 1] == 0x5f && entry[k + 3] == 0x0f && entry[k + 4] == 0x8c {
						iosb = Some(entry[k + 2] as u32);
					}
					if data.is_none() && entry[k] == 0x8d && entry[k + 1] == 0x77 {
						data = Some(entry[k + 2] as u32);
					}
				}
				let (iosb, data) = (iosb?, data?);
				if data <= iosb {
					return None;
				}
				[iosb, data]
			}
			Kind::KeyboardInput => {
				let at = find_bytes(&entry, &[0x03, 0xf8, 0x3b, 0xc7])?;
				if at < 6 || entry[at - 6] != 0x8b || entry[at - 5] != 0x7e || entry[at - 3] != 0x8d || entry[at - 2] != 0x46 {
					return None;
				}
				let iosb = (entry[at - 4] as u32).checked_sub(4)?;
				let data = entry[at - 1] as u32;
				if data <= iosb {
					return None;
				}
				[iosb, data]
			}
			Kind::AlignCopy => {
				find_bytes(&entry, &[0x0f, 0x6f, 0x06, 0x0f, 0x7f, 0x07])?;
				[0, 0]
			}
			_ => [0, 0],
		};
		self.install(hw, paging, va, i, false, data, &entry[..3])
	}

	/// Ok(va) for exactly one hit; Err(true) when the answer cannot change (several hits, or none
	/// with every page present), Err(false) when a missing page may hold it.
	fn scan(&self, sp: &Space, base: u32, pe: &Pe, sig: &str) -> Result<u32, bool> {
		let pat = parse_sig(sig);
		let Some(Some(first)) = pat.first().copied() else { return Err(true) };
		let mut hits = Vec::new();
		let mut missing = false;
		for &(rva, size, ch) in &pe.sections {
			if ch & IMAGE_SCN_MEM_EXECUTE == 0 || ch & IMAGE_SCN_MEM_DISCARDABLE != 0 {
				continue;
			}
			let size = size as usize;
			if size == 0 || size > MAX_SCAN_SECTION {
				continue;
			}
			let Some(sec_base) = base.checked_add(rva) else {
				continue;
			};
			let mut buf = vec![0u8; size + pat.len()];
			let mut o = 0;
			while o < size {
				let Some(va) = sec_base.checked_add(o as u32) else {
					break;
				};
				let n = (size - o).min(0x1000 - (va & 0xfff) as usize);
				match sp.read(va, n) {
					Some(b) => buf[o..o + n].copy_from_slice(&b),
					None => missing = true,
				}
				o += n;
			}
			let mut p = 0;
			while p + pat.len() <= size {
				if buf[p] == first && pat.iter().enumerate().all(|(k, v)| v.is_none_or(|b| buf[p + k] == b)) {
					if let Some(hit) = sec_base.checked_add(p as u32) {
						hits.push(hit);
						if hits.len() > 1 {
							return Err(true);
						}
					}
				}
				p += 1;
			}
		}
		match hits.len() {
			1 => Ok(hits[0]),
			_ => Err(!missing),
		}
	}

	fn install(&mut self, hw: &mut Hw, paging: Paging, va: u32, target: usize, ret_of: bool, data: [u32; 2], original: &[u8]) -> Option<usize> {
		if original.len() < 3 || (original[0] == 0xfe && original[1] == 0x38) {
			return None;
		}
		let mut phys = [0u64; 3];
		for (k, p) in phys.iter_mut().enumerate() {
			let cur = va.checked_add(k as u32)?;
			*p = translate(&hw.ram[..], paging, cur)? as u64;
		}
		if self.by_phys.contains_key(&phys[0]) {
			return None;
		}
		let ti = self.traps.len();
		self.traps.push(Trap { target, ret_of, va, phys, original: [original[0], original[1], original[2]], active: false, calls: 0, declines: 0, data });
		self.arm(hw, ti);
		Some(ti)
	}

	fn write_bytes(hw: &mut Hw, phys: &[u64; 3], bytes: &[u8; 3]) {
		for k in 0..3 {
			hw.write(phys[k], &bytes[k..k + 1]);
		}
	}

	fn bytes_are(hw: &Hw, phys: &[u64; 3], bytes: &[u8; 3]) -> bool {
		let ram_len = hw.ram.len() as u64;
		(0..3).all(|k| phys[k] < ram_len && hw.ram[phys[k] as usize] == bytes[k])
	}

	fn arm(&mut self, hw: &mut Hw, ti: usize) {
		let t = &mut self.traps[ti];
		Self::write_bytes(hw, &t.phys, &TRAP);
		t.active = true;
		self.by_phys.insert(t.phys[0], ti);
	}

	fn disarm(&mut self, hw: &mut Hw, ti: usize) {
		let t = &mut self.traps[ti];
		if t.active && Self::bytes_are(hw, &t.phys, &TRAP) {
			Self::write_bytes(hw, &t.phys, &t.original);
		}
		if t.active {
			self.by_phys.remove(&t.phys[0]);
		}
		t.active = false;
	}

	/// Returns true when at least one win32k trap is armed in guest RAM.
	pub fn has_active_traps(&self) -> bool {
		self.traps.iter().any(|t| t.active)
	}

	/// Restores original bytes for every armed win32k trap inside `mem` without mutating live
	/// state (used when writing VDS1 snapshots so restored images never contain `#UD` traps).
	pub fn unpatch_all_into(&self, mem: &mut dyn crate::hle64::GuestPhysMem64) {
		for t in &self.traps {
			if !t.active {
				continue;
			}
			let mut cur = [0u8; 3];
			let ok = (0..3).all(|k| mem.read_phys_bytes(t.phys[k], &mut cur[k..k + 1]));
			if ok && cur == TRAP {
				for k in 0..3 {
					let _ = mem.write_phys_bytes(t.phys[k], &t.original[k..k + 1]);
				}
			}
		}
	}

	/// A code page that was discarded and read back from the image loses its trap; it is armed
	/// again once the original bytes are back.
	fn revalidate(&mut self, hw: &mut Hw, paging: Paging) {
		for ti in 0..self.traps.len() {
			if self.is_dead(ti) {
				continue;
			}
			let va = self.traps[ti].va;
			let mut phys = [0u64; 3];
			let mut ok = true;
			for (k, p) in phys.iter_mut().enumerate() {
				match va.checked_add(k as u32).and_then(|a| translate(&hw.ram[..], paging, a)) {
					Some(pa) => *p = pa as u64,
					None => ok = false,
				}
			}
			if !ok {
				// Drop stale physical mapping if the page is no longer present and trap bytes are gone.
				let t = &mut self.traps[ti];
				if t.active && !Self::bytes_are(hw, &t.phys, &TRAP) {
					self.by_phys.remove(&t.phys[0]);
					t.active = false;
				}
				continue;
			}
			let t = &self.traps[ti];
			if t.active && phys[0] == t.phys[0] && Self::bytes_are(hw, &t.phys, &TRAP) {
				continue;
			}
			if t.active {
				self.by_phys.remove(&t.phys[0]);
			}
			let t = &mut self.traps[ti];
			t.active = false;
			t.phys = phys;
			if Self::bytes_are(hw, &phys, &t.original) && !self.by_phys.contains_key(&phys[0]) {
				self.arm(hw, ti);
			}
		}
	}

	/// a trap whose target was turned off (kept in the list so indices stay valid)
	fn is_dead(&self, ti: usize) -> bool {
		let t = &self.traps[ti];
		if t.ret_of {
			return !self.states[t.target].enabled;
		}
		self.states[t.target].trap != Some(ti)
	}

	// -------------------------------------------------------------------------------------
	// dispatch
	// -------------------------------------------------------------------------------------

	/// The `FE 38 C0` trap; false raises #UD (a stale or foreign trap byte sequence).
	pub fn callback(&mut self, cpu: &mut Cpu, hw: &mut Hw) -> bool {
		if cpu.mode != Mode::Bits32 || !cpu.seg[CS].big || !cpu.seg[SS].big {
			return false;
		}
		let entry = (cpu.rip as u32).wrapping_sub(3);
		let lin_entry = (cpu.seg[CS].base as u32).wrapping_add(entry);
		let cr2 = cpu.sys.cr2;
		let pa = cpu.sys.translate(hw, lin_entry as u64, Access::Fetch, cpu.sys.cpl);
		cpu.sys.cr2 = cr2;
		let Ok(pa) = pa else { return false };
		let Some(&ti) = self.by_phys.get(&pa) else { return false };
		if !self.traps[ti].active || cpu.sys.cpl != 0 || self.is_dead(ti) {
			return false;
		}
		if !Self::bytes_are(hw, &self.traps[ti].phys, &TRAP) {
			let old_pa = self.traps[ti].phys[0];
			self.by_phys.remove(&old_pa);
			self.traps[ti].active = false;
			return false;
		}
		self.traps[ti].calls += 1;
		let mut ctx = Ctx { cpu, hw };
		if self.traps[ti].ret_of {
			return self.diff_return(&mut ctx, ti);
		}
		let target = self.traps[ti].target;
		let out = match TARGETS[target].kind {
			Kind::SetPointerShape => self.set_pointer_shape(&mut ctx),
			Kind::MovePointer => self.move_pointer(&mut ctx),
			Kind::MouseInput => self.process_mouse_input(&mut ctx, ti),
			Kind::KeyboardInput => self.process_keyboard_input(&mut ctx, ti),
			Kind::AlignCopy => self.align_copy(&mut ctx, ti),
			Kind::CopyS32D32 => self.copy_s32d32(&mut ctx, ti),
			Kind::OpaqS1D32 => self.expand_s1d32(&mut ctx, ti, false),
			Kind::TranS1D32 => self.expand_s1d32(&mut ctx, ti, true),
		};
		match out {
			Some(Outcome::Return) => true,
			_ => {
				self.traps[ti].declines += 1;
				self.decline(&mut ctx, ti, entry)
			}
		}
	}

	/// Runs the three prologue bytes the trap overwrote and continues in the guest's code.
	fn decline(&mut self, ctx: &mut Ctx, ti: usize, entry: u32) -> bool {
		let o = self.traps[ti].original;
		let push_ebp = |ctx: &mut Ctx| -> Option<()> {
			let new_esp = (ctx.cpu.gpr[4] as u32).checked_sub(4)?;
			let lin_esp = (ctx.cpu.seg[SS].base as u32).wrapping_add(new_esp);
			ctx.write(lin_esp, &(ctx.cpu.gpr[5] as u32).to_le_bytes())?;
			ctx.cpu.gpr[4] = new_esp as u64;
			Some(())
		};
		if o == [0x8b, 0xff, 0x55] {
			if push_ebp(ctx).is_none() {
				return false;
			}
		} else if o == [0x55, 0x8b, 0xec] {
			if push_ebp(ctx).is_none() {
				return false;
			}
			ctx.cpu.gpr[5] = ctx.cpu.gpr[4] & 0xffff_ffff;
		} else {
			return false;
		}
		ctx.cpu.rip = entry.wrapping_add(3) as u64;
		true
	}

	// -------------------------------------------------------------------------------------
	// cursor
	// -------------------------------------------------------------------------------------

	fn set_cursor(&mut self, visible: bool, x: i32, y: i32, shape: Option<Option<CursorShape>>) {
		let changed = self.cursor.visible != visible || shape.is_some();
		if let Some(mut s) = shape.clone().flatten() {
			s.empty = !s.rgba.chunks(4).any(|p| p[3] != 0);
			self.cursor.shape = Some(s);
		} else if let Some(None) = shape {
			self.cursor.shape = None;
		}
		self.cursor.visible = visible;
		self.cursor.x = x;
		self.cursor.y = y;
		if changed {
			self.cursor.serial = self.cursor.serial.wrapping_add(1);
		}
	}

	fn set_pointer_shape(&mut self, ctx: &mut Ctx) -> Option<Outcome> {
		let mut a = [0u32; 10];
		for (i, v) in a.iter_mut().enumerate() {
			*v = ctx.arg(i as u32)?;
		}
		let (pso, mask, color, pxlo) = (a[0], a[1], a[2], a[3]);
		let (x, y, fl) = (i32_of(a[6]), i32_of(a[7]), a[9]);
		if mask == 0 && color == 0 {
			let was = self.guest_sprite;
			self.guest_sprite = false;
			let (cx, cy) = (self.cursor.x, self.cursor.y);
			self.set_cursor(false, cx, cy, None);
			if was {
				return Some(Outcome::Decline);
			}
			ctx.ret(SPS_ACCEPT_NOEXCLUDE, 10)?;
			return Some(Outcome::Return);
		}
		let Some(shape) = self.read_pointer_shape(ctx, pso, mask, color, pxlo, i32_of(a[4]), i32_of(a[5]), fl) else {
			self.guest_sprite = true;
			self.set_cursor(false, x, y, Some(None));
			return Some(Outcome::Decline);
		};
		if self.guest_sprite {
			// let the guest tear its sprite down (mask and color NULL), keep the shape here
			let mask_va = ctx.stack_va(8)?;
			ctx.write(mask_va, &[0; 8])?;
			self.guest_sprite = false;
			self.set_cursor(x != -1, x, y, Some(Some(shape)));
			return Some(Outcome::Decline);
		}
		self.set_cursor(x != -1, x, y, Some(Some(shape)));
		ctx.ret(SPS_ACCEPT_NOEXCLUDE, 10)?;
		Some(Outcome::Return)
	}

	fn move_pointer(&mut self, ctx: &mut Ctx) -> Option<Outcome> {
		if self.guest_sprite {
			return Some(Outcome::Decline);
		}
		let x = i32_of(ctx.arg(1)?);
		let y = i32_of(ctx.arg(2)?);
		if x == -1 {
			let (cx, cy) = (self.cursor.x, self.cursor.y);
			self.set_cursor(false, cx, cy, None);
		} else {
			self.set_cursor(true, x, y, None);
		}
		ctx.ret(0, 4)?;
		Some(Outcome::Return)
	}

	/// SURFOBJ: sizlBitmap at 0x10, pvScan0 0x20, lDelta 0x24, iBitmapFormat 0x2c.
	fn read_surface(ctx: &mut Ctx, so: u32) -> Option<(u32, u32, u32, Vec<Vec<u8>>)> {
		let cx = ctx.u32(so + 0x10)?;
		let cy = ctx.u32(so + 0x14)?;
		let scan0 = ctx.u32(so + 0x20)?;
		let delta = i32_of(ctx.u32(so + 0x24)?);
		let fmt = ctx.u32(so + 0x2c)?;
		if cx == 0 || cy == 0 || cx > MAX_POINTER || cy > 2 * MAX_POINTER || scan0 == 0 {
			return None;
		}
		let bpp = match fmt {
			BMF_1BPP => 1,
			BMF_4BPP => 4,
			BMF_8BPP => 8,
			BMF_16BPP => 16,
			BMF_24BPP => 24,
			BMF_32BPP => 32,
			_ => return None,
		};
		let row = ((cx * bpp + 7) >> 3) as usize;
		if (delta.unsigned_abs() as usize) < row {
			return None;
		}
		let mut rows = Vec::new();
		for y in 0..cy {
			let addr = scan0 as i64 + y as i64 * delta as i64;
			if !(0..=u32::MAX as i64).contains(&addr) {
				return None;
			}
			rows.push(ctx.read(addr as u32, row)?);
		}
		Some((cx, cy, fmt, rows))
	}

	#[allow(clippy::too_many_arguments)]
	fn read_pointer_shape(&self, ctx: &mut Ctx, pso: u32, mask: u32, color: u32, pxlo: u32, hot_x: i32, hot_y: i32, fl: u32) -> Option<CursorShape> {
		if pso == 0 {
			return None;
		}
		let dev = ctx.u32(pso + 0x2c)?;
		if mask == 0 {
			// the alpha surface: 32bpp BGRA, premultiplied
			if fl & SPS_ALPHA == 0 || color == 0 {
				return None;
			}
			let (cx, cy, fmt, rows) = Self::read_surface(ctx, color)?;
			if fmt != BMF_32BPP {
				return None;
			}
			let mut rgba = vec![0u8; (cx * cy * 4) as usize];
			for y in 0..cy as usize {
				for x in 0..cx as usize {
					let p = &rows[y][x * 4..x * 4 + 4];
					let a = p[3];
					if a == 0 {
						continue;
					}
					let d = (y * cx as usize + x) * 4;
					let k = 255.0 / a as f64;
					rgba[d] = (p[2] as f64 * k).round().min(255.0) as u8;
					rgba[d + 1] = (p[1] as f64 * k).round().min(255.0) as u8;
					rgba[d + 2] = (p[0] as f64 * k).round().min(255.0) as u8;
					rgba[d + 3] = a;
				}
			}
			return Some(CursorShape { width: cx, height: cy, hot_x, hot_y, rgba, invert: None, empty: false });
		}
		let (w, mh, mfmt, mrows) = Self::read_surface(ctx, mask)?;
		if mfmt != BMF_1BPP || mh & 1 != 0 {
			return None;
		}
		let h = mh / 2;
		let bit = |x: u32, y: u32| (mrows[y as usize][(x >> 3) as usize] >> (7 - (x & 7))) & 1;
		let mut rgba = vec![0u8; (w * h * 4) as usize];
		let mut invert: Option<Vec<u8>> = None;
		let mark = |i: usize, inv: &mut Option<Vec<u8>>| inv.get_or_insert_with(|| vec![0u8; (w * h) as usize])[i] = 1;
		if color == 0 {
			for y in 0..h {
				for x in 0..w {
					let (a, xo) = (bit(x, y), bit(x, y + h));
					let i = (y * w + x) as usize;
					if a == 1 && xo == 0 {
						continue;
					}
					rgba[i * 4 + 3] = 255;
					if a == 0 && xo == 1 {
						rgba[i * 4..i * 4 + 3].fill(255);
					} else if a == 1 {
						mark(i, &mut invert);
					}
				}
			}
			return Some(CursorShape { width: w, height: h, hot_x, hot_y, rgba, invert, empty: false });
		}
		// color plus AND mask: device colors through the XLATEOBJ, on a 32bpp device only
		if dev != BMF_32BPP {
			return None;
		}
		let (cw, ch, cfmt, crows) = Self::read_surface(ctx, color)?;
		if cw != w || ch != h {
			return None;
		}
		let mut fl_x = XO_TRIVIAL;
		let mut table: Option<Vec<u32>> = None;
		if pxlo != 0 {
			fl_x = ctx.u32(pxlo + 4)?;
			if fl_x & XO_TABLE != 0 {
				let n = ctx.u32(pxlo + 0x0c)?.min(256) as usize;
				let p = ctx.u32(pxlo + 0x10)?;
				if p == 0 || n == 0 {
					return None;
				}
				let raw = ctx.read(p, n * 4)?;
				table = Some((0..n).map(|k| rd32(&raw, k * 4)).collect());
			}
		}
		let indexed = matches!(cfmt, BMF_1BPP | BMF_4BPP | BMF_8BPP);
		if indexed && table.is_none() {
			return None;
		}
		if !indexed && (cfmt != BMF_32BPP || fl_x & XO_TRIVIAL == 0) {
			return None;
		}
		for y in 0..h as usize {
			let row = &crows[y];
			for x in 0..w as usize {
				let v = match cfmt {
					BMF_32BPP => rd32(row, x * 4) & 0xff_ffff,
					_ => {
						let idx = match cfmt {
							BMF_8BPP => row[x] as usize,
							BMF_4BPP => ((row[x >> 1] >> if x & 1 == 0 { 4 } else { 0 }) & 15) as usize,
							_ => ((row[x >> 3] >> (7 - (x & 7))) & 1) as usize,
						};
						let t = table.as_ref().unwrap();
						t[idx.min(t.len() - 1)] & 0xff_ffff
					}
				};
				let i = y * w as usize + x;
				let a = bit(x as u32, y as u32);
				if a == 1 && v == 0 {
					continue;
				}
				rgba[i * 4 + 3] = 255;
				if a == 1 {
					mark(i, &mut invert);
					continue;
				}
				rgba[i * 4] = (v >> 16) as u8;
				rgba[i * 4 + 1] = (v >> 8) as u8;
				rgba[i * 4 + 2] = v as u8;
			}
		}
		Some(CursorShape { width: w, height: h, hot_x, hot_y, rgba, invert, empty: false })
	}

	// -------------------------------------------------------------------------------------
	// input
	// -------------------------------------------------------------------------------------

	fn process_mouse_input(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		if !self.host_owns_mouse {
			return Some(Outcome::Decline);
		}
		let [iosb, data] = self.traps[ti].data;
		let info = ctx.arg(0)?;
		let iosb_va = info.checked_add(iosb)?;
		let iosb_info_va = iosb_va.checked_add(4)?;
		let data_va = info.checked_add(data)?;
		if info == 0 || i32_of(ctx.u32(iosb_va)?) < 0 {
			return Some(Outcome::Decline);
		}
		if self.mouse_queue.is_empty() {
			// a doorbell after its records were delivered: the current position again
			self.mouse_queue.push(MouseRecord { x: self.mouse_x, y: self.mouse_y, flags: 0, data: 0 });
		}
		let n = self.mouse_queue.len().min(MAXIMUM_ITEMS_READ);
		let mut buf = vec![0u8; n * MOUSE_INPUT_DATA_SIZE];
		for (k, r) in self.mouse_queue[..n].iter().enumerate() {
			let o = k * MOUSE_INPUT_DATA_SIZE;
			buf[o + 2..o + 4].copy_from_slice(&MOUSE_MOVE_ABSOLUTE.to_le_bytes());
			buf[o + 4..o + 6].copy_from_slice(&r.flags.to_le_bytes());
			buf[o + 6..o + 8].copy_from_slice(&r.data.to_le_bytes());
			buf[o + 12..o + 16].copy_from_slice(&r.x.to_le_bytes());
			buf[o + 16..o + 20].copy_from_slice(&r.y.to_le_bytes());
		}
		ctx.chunks(data_va, buf.len(), true)?;
		ctx.chunks(iosb_info_va, 4, true)?;
		ctx.write(data_va, &buf)?;
		ctx.write(iosb_info_va, &(buf.len() as u32).to_le_bytes())?;
		self.mouse_queue.drain(..n);
		Some(Outcome::Decline)
	}

	fn process_keyboard_input(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		if !self.host_owns_keyboard {
			return Some(Outcome::Decline);
		}
		let [iosb, data] = self.traps[ti].data;
		let info = ctx.arg(0)?;
		let iosb_va = info.checked_add(iosb)?;
		let iosb_info_va = iosb_va.checked_add(4)?;
		let data_va = info.checked_add(data)?;
		if info == 0 || i32_of(ctx.u32(iosb_va)?) < 0 {
			return Some(Outcome::Decline);
		}
		let guest_records = ctx.u32(iosb_info_va)? as usize / KEYBOARD_INPUT_DATA_SIZE;
		let n = self.key_queue.len().min(MAXIMUM_ITEMS_READ);
		let mut buf = vec![0u8; n * KEYBOARD_INPUT_DATA_SIZE];
		for (k, r) in self.key_queue[..n].iter().enumerate() {
			let o = k * KEYBOARD_INPUT_DATA_SIZE;
			buf[o + 2..o + 4].copy_from_slice(&r.make.to_le_bytes());
			buf[o + 4..o + 6].copy_from_slice(&r.flags.to_le_bytes());
		}
		ctx.chunks(data_va, buf.len().max(1), true)?;
		ctx.chunks(iosb_info_va, 4, true)?;
		if n > 0 {
			ctx.write(data_va, &buf)?;
		}
		ctx.write(iosb_info_va, &(buf.len() as u32).to_le_bytes())?;
		self.key_queue.drain(..n);
		self.key_doorbells = self.key_doorbells.saturating_sub(guest_records.max(1));
		self.ring_if_idle();
		Some(Outcome::Decline)
	}

	// -------------------------------------------------------------------------------------
	// GDI
	// -------------------------------------------------------------------------------------

	/// memmove of guest linear memory (RAM and VRAM): every page translated first.
	fn move_guest(ctx: &mut Ctx, dst: u32, src: u32, n: usize) -> Option<()> {
		if n == 0 || dst == src {
			return Some(());
		}
		let data = ctx.read(src, n)?;
		ctx.write(dst, &data)
	}

	fn align_copy(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		let dst = ctx.arg(0)?;
		let src = ctx.arg(1)?;
		let n = ctx.arg(2)? as usize;
		if n > 0x100_0000 {
			return Some(Outcome::Decline);
		}
		if self.diff {
			let expected = ctx.read(src, n)?;
			return self.begin_diff(ctx, ti, vec![(dst, n)], expected, format!("dst=0x{:x} src=0x{:x} n={}", dst, src, n));
		}
		ctx.chunks(dst, n, true)?;
		Self::move_guest(ctx, dst, src, n)?;
		ctx.ret(0, 3)?;
		Some(Outcome::Return)
	}

	/// BLTINFO: pjSrc 0x04, pjDst 0x08, xDir 0x0c, cx 0x10, cy 0x14, lDeltaSrc 0x1c, lDeltaDst
	/// 0x20, xSrcStart 0x24, xDstStart 0x2c.
	fn copy_s32d32(&mut self, ctx: &mut Ctx, ti: usize) -> Option<Outcome> {
		let psb = ctx.arg(0)?;
		let b = ctx.read(psb, 0x30)?;
		let (pj_src, pj_dst) = (rd32(&b, 4), rd32(&b, 8));
		let (xdir, cx, cy) = (i32_of(rd32(&b, 0x0c)), i32_of(rd32(&b, 0x10)), i32_of(rd32(&b, 0x14)));
		let (dsrc, ddst) = (i32_of(rd32(&b, 0x1c)) as i64, i32_of(rd32(&b, 0x20)) as i64);
		let (xs, xd) = (i32_of(rd32(&b, 0x24)) as i64, i32_of(rd32(&b, 0x2c)) as i64);
		if cx <= 0 || cy <= 0 || cx > 0x10000 || cy > 0x10000 || (cx as u64) * (cy as u64) * 4 > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let back = if xdir < 0 { cx as i64 - 1 } else { 0 };
		let src0 = pj_src as i64 + 4 * (xs - back);
		let dst0 = pj_dst as i64 + 4 * (xd - back);
		let n = cx as usize * 4;
		let row = |base: i64, d: i64, y: i64| -> Option<u32> {
			let addr = base.checked_add(y.checked_mul(d)?)?;
			(0..=u32::MAX as i64).contains(&addr).then_some(addr as u32)
		};
		if self.diff {
			// replay the row moves over an overlay of the bytes already written
			let mut overlay: HashMap<u32, u8> = HashMap::new();
			let mut rows = Vec::new();
			for y in 0..cy as i64 {
				let (sv, dv) = (row(src0, dsrc, y)?, row(dst0, ddst, y)?);
				let mut got = ctx.read(sv, n)?;
				for (k, g) in got.iter_mut().enumerate() {
					if let Some(v) = overlay.get(&sv.wrapping_add(k as u32)) {
						*g = *v;
					}
				}
				for (k, g) in got.iter().enumerate() {
					overlay.insert(dv.wrapping_add(k as u32), *g);
				}
				rows.push((dv, n));
			}
			let mut expected = Vec::with_capacity(n * cy as usize);
			for &(dv, len) in &rows {
				for k in 0..len {
					expected.push(overlay[&dv.wrapping_add(k as u32)]);
				}
			}
			return self.begin_diff(ctx, ti, rows, expected, format!("cx={} cy={} xDir={}", cx, cy, xdir));
		}
		// every page first: a fault after some rows moved would replay overlapping rows wrongly
		for y in 0..cy as i64 {
			ctx.chunks(row(src0, dsrc, y)?, n, false)?;
			ctx.chunks(row(dst0, ddst, y)?, n, true)?;
		}
		for y in 0..cy as i64 {
			Self::move_guest(ctx, row(dst0, ddst, y)?, row(src0, dsrc, y)?, n)?;
		}
		ctx.ret(0, 1)?;
		Some(Outcome::Return)
	}

	/// vSrcOpaqCopyS1D32 / vSrcTranCopyS1D32(pjSrcIn, SrcLeft, DeltaSrcIn, pjDstIn, DstLeft,
	/// DstRight, DeltaDstIn, cy, uF, uB, pSurf): set bits uF, clear bits uB (opaque) or kept.
	fn expand_s1d32(&mut self, ctx: &mut Ctx, ti: usize, transparent: bool) -> Option<Outcome> {
		let mut a = [0u32; 10];
		for (i, v) in a.iter_mut().enumerate() {
			*v = ctx.arg(i as u32)?;
		}
		let (pj_src, src_left, dsrc, pj_dst) = (a[0], i32_of(a[1]), i32_of(a[2]) as i64, a[3]);
		let (dst_left, dst_right, ddst, cy) = (i32_of(a[4]), i32_of(a[5]), i32_of(a[6]) as i64, i32_of(a[7]));
		let (uf, ub) = (a[8].to_le_bytes(), a[9].to_le_bytes());
		let cx = dst_right.checked_sub(dst_left)?;
		// the guest loops never end for an empty rectangle, so it never passes one
		if cx <= 0 || cy <= 0 || cx > 0x10000 || cy > 0x10000 || src_left < 0 || (cx as u64) * (cy as u64) * 4 > MAX_BLIT_BYTES {
			return Some(Outcome::Decline);
		}
		let ix = (src_left & 7) as usize;
		let sbytes = (cx as usize + ix + 7) >> 3;
		let n = cx as usize * 4;
		let mut src_rows = Vec::with_capacity(cy as usize);
		for y in 0..cy as i64 {
			let addr = (pj_src as i64 + (src_left >> 3) as i64).checked_add(y.checked_mul(dsrc)?)?;
			if !(0..=u32::MAX as i64).contains(&addr) {
				return None;
			}
			src_rows.push(ctx.read(addr as u32, sbytes)?);
		}
		let mut rows = Vec::with_capacity(cy as usize);
		let mut out = Vec::with_capacity(n * cy as usize);
		for y in 0..cy as usize {
			let addr = (pj_dst as i64 + dst_left as i64 * 4).checked_add((y as i64).checked_mul(ddst)?)?;
			if !(0..=u32::MAX as i64).contains(&addr) {
				return None;
			}
			let va = addr as u32;
			let mut row = if transparent { ctx.read(va, n)? } else { vec![0u8; n] };
			let bits = &src_rows[y];
			for i in 0..cx as usize {
				let b = ix + i;
				let set = (bits[b >> 3] >> (7 - (b & 7))) & 1 == 1;
				if transparent && !set {
					continue;
				}
				row[i * 4..i * 4 + 4].copy_from_slice(if set { &uf } else { &ub });
			}
			rows.push((va, n));
			out.extend_from_slice(&row);
		}
		if self.diff {
			return self.begin_diff(ctx, ti, rows, out, format!("cx={} cy={} srcLeft={}", cx, cy, src_left));
		}
		for &(va, len) in &rows {
			ctx.chunks(va, len, true)?;
		}
		for (k, &(va, len)) in rows.iter().enumerate() {
			ctx.write(va, &out[k * len..(k + 1) * len])?;
		}
		ctx.ret(0, 11)?;
		Some(Outcome::Return)
	}

	// -------------------------------------------------------------------------------------
	// differential mode
	// -------------------------------------------------------------------------------------

	/// Lets the guest code run after the host computed `expected` for `rows`, and compares when
	/// it returns: the return address goes to a return trap in the five padding bytes in front
	/// of the function (every hot patchable win32k function has them).
	fn begin_diff(&mut self, ctx: &mut Ctx, ti: usize, rows: Vec<(u32, usize)>, expected: Vec<u8>, note: String) -> Option<Outcome> {
		let target = self.traps[ti].target;
		let Some(rt) = self.return_trap(ctx, ti) else { return Some(Outcome::Decline) };
		let esp = ctx.cpu.gpr[4] as u32;
		let sp_va = ctx.stack_va(0)?;
		let return_to = ctx.u32(sp_va)?;
		ctx.write(sp_va, &self.traps[rt].va.to_le_bytes())?;
		self.pending.push(PendingDiff { target, rows, expected, return_to, esp_after: esp.wrapping_add(4 + 4 * TARGETS[target].args), note });
		if self.pending.len() > 64 {
			self.pending.remove(0);
		}
		Some(Outcome::Decline)
	}

	fn return_trap(&mut self, ctx: &mut Ctx, ti: usize) -> Option<usize> {
		let target = self.traps[ti].target;
		if let Some(&rt) = self.return_traps.get(&target) {
			return if self.traps[rt].active { Some(rt) } else { None };
		}
		let va = self.traps[ti].va.checked_sub(5)?;
		let pad = ctx.read(va, 3)?;
		if pad != [0x90, 0x90, 0x90] && pad != [0xcc, 0xcc, 0xcc] {
			return None;
		}
		let paging = paging_of(ctx.cpu, ctx.cpu.sys.cr3);
		let rt = self.install(ctx.hw, paging, va, target, true, [0, 0], &pad)?;
		self.return_traps.insert(target, rt);
		Some(rt)
	}

	fn diff_return(&mut self, ctx: &mut Ctx, _rt: usize) -> bool {
		let esp = ctx.cpu.gpr[4] as u32;
		let Some(idx) = self.pending.iter().position(|p| p.esp_after == esp) else { return false };
		let p = self.pending.remove(idx);
		let mut off = 0;
		let mut bad = None;
		for &(va, len) in &p.rows {
			let Some(got) = ctx.read(va, len) else {
				bad = Some(off);
				break;
			};
			if let Some(k) = (0..len).find(|&k| got[k] != p.expected[off + k]) {
				bad = Some(off + k);
				break;
			}
			off += len;
		}
		let st = &mut self.states[p.target];
		st.diff_checks += 1;
		if let Some(b) = bad {
			st.diff_mismatches += 1;
			self.log.push(format!("win32k HLE diff: {} differs at byte {} ({}); trap disabled", TARGETS[p.target].name, b, p.note));
			let name = TARGETS[p.target].name;
			self.set_trap_enabled(ctx.hw, name, false);
		}
		ctx.cpu.rip = p.return_to as u64;
		true
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn absolute_mouse_records_land_on_the_pixel() {
		for (w, h) in [(800u32, 600u32), (1024, 768), (1366, 768)] {
			for x in 0..w as i64 {
				let lx = (x * 65536 + w as i64 - 1) / w as i64;
				assert_eq!(lx * w as i64 >> 16, x);
			}
			let _ = h;
		}
		let mut hle = Win32kHle::default();
		hle.push_mouse(400, 300, 0, 0, 800, 600);
		hle.push_mouse(401, 300, 0, 0, 800, 600);
		hle.push_mouse(401, 300, 1, 0, 800, 600);
		hle.push_mouse(401, 300, 1, -120, 800, 600);
		assert_eq!(hle.mouse_queue.len(), 4);
		assert_eq!(hle.mouse_queue[1].flags, 1);
		assert_eq!(hle.mouse_queue[3].flags, MOUSE_WHEEL);
		assert_eq!(hle.mouse_queue[3].data as i16, -120);
		assert_eq!((hle.mouse_queue[0].x as i64 * 800) >> 16, 401);
	}

	#[test]
	fn keys_ring_once_per_batch() {
		let mut hle = Win32kHle::default();
		for b in [0x1e, 0x9e, 0xe0, 0x4d, 0xe0, 0xcd] {
			hle.push_scancode(b);
		}
		assert_eq!(hle.ring, vec![0x1e]);
		assert_eq!(hle.key_queue.len(), 4);
		assert_eq!(hle.key_queue[2].flags, KEY_E0);
		assert_eq!(hle.key_queue[3].flags, KEY_E0 | KEY_BREAK);
	}

	#[test]
	fn signatures_parse_wildcards() {
		assert_eq!(parse_sig("8bff ??55"), vec![Some(0x8b), Some(0xff), None, Some(0x55)]);
	}

	#[test]
	fn stale_by_phys_and_non_32bit_stack_are_rejected_without_panic() {
		use crate::machine::{ColdBootConfig, Machine};
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(2 << 20)
				.with_bios_rom(vec![0x90; 0x10000]),
		)
		.unwrap();
		m.cpu.mode = Mode::Bits32;
		m.cpu.sys.cpl = 0;
		m.cpu.sys.cr0 = 1; // protected mode, no paging
		m.cpu.seg[CS].base = 0;
		m.cpu.seg[CS].big = true;
		m.cpu.seg[SS].base = 0;
		m.cpu.seg[SS].big = false;
		let mut hle = Win32kHle::default();
		assert!(!hle.callback(&mut m.cpu, &mut m.board.hw));
		// Even with a 32-bit stack, a stale trap entry whose bytes no longer hold FE 38 C0 is rejected and cleared.
		m.cpu.seg[SS].big = true;
		m.cpu.rip = 0x1003;
		hle.traps.push(Trap {
			target: 0,
			ret_of: false,
			va: 0x1000,
			phys: [0x1000, 0x1001, 0x1002],
			original: [0x55, 0x8b, 0xec],
			active: true,
			calls: 0,
			declines: 0,
			data: [0, 0],
		});
		hle.states[0].trap = Some(0);
		hle.by_phys.insert(0x1000, 0);
		m.board.hw.ram[0x1000..0x1003].copy_from_slice(&[0x55, 0x8b, 0xec]);
		assert!(!hle.callback(&mut m.cpu, &mut m.board.hw));
		assert!(!hle.traps[0].active);
		assert!(!hle.by_phys.contains_key(&0x1000));
	}
}
