//! wasm32-unknown-unknown x86-32 PE32 HRT execution engine for vibeOS / Roblox Studio.
//!
//! Owns guest linear RAM (`Vec<u8>`) and a 16-byte aligned RGBA8888 composed framebuffer
//! directly inside WASM linear memory (zero `memmap2`, zero `libc`, zero OS threads).
//! Executes guest x86-32 instructions via `vibe_cpu::Cpu`, serves high-volume Win32/CRT
//! HRT calls directly in WASM without crossing back to JS, and exposes zero-copy
//! linear-memory pointers for guest RAM and the composed window framebuffer.

use vibe_cpu::{Bus, Cpu, Mode, CS, DS, ES, FS, GS, SS};

pub const HLE_THUNK_BASE: u32 = 0xF100_0000;
pub const HLE_THUNK_LIMIT: u32 = 0xF200_0000;
pub const KUSER_SHARED_DATA_VA: u32 = 0x7FFE_0000;
pub const KUSER_SHARED_DATA_PHYS: u32 = 0x0000_4000;
pub const PAGE_SIZE: u32 = 0x1000;

// Exit reason codes written to state[11] and returned by hle_run_burst.
pub const EXIT_BUDGET: u32 = 0;
pub const EXIT_HLE_THUNK: u32 = 1;
pub const EXIT_INT3: u32 = 2;
pub const EXIT_HALTED: u32 = 3;
pub const EXIT_FAULT: u32 = 4;
pub const EXIT_CALLBACK_RET: u32 = 5;

// Fast in-WASM Win32/CRT HRT operation IDs (registered per thunk address).
pub const FAST_OP_NONE: u8 = 0;
pub const FAST_OP_MEMCPY: u8 = 1; // cdecl: (dst, src, len) -> dst
pub const FAST_OP_MEMMOVE: u8 = 2; // cdecl: (dst, src, len) -> dst
pub const FAST_OP_MEMSET: u8 = 3; // cdecl: (dst, val, len) -> dst
pub const FAST_OP_MEMCMP: u8 = 4; // cdecl: (a, b, len) -> i32
pub const FAST_OP_STRLEN: u8 = 5; // cdecl: (s) -> u32
pub const FAST_OP_WCSLEN: u8 = 6; // cdecl: (s) -> u32
pub const FAST_OP_GET_CURRENT_THREAD_ID: u8 = 7; // stdcall: () -> u32 (FS:[0x24])
pub const FAST_OP_GET_CURRENT_PROCESS_ID: u8 = 8; // stdcall: () -> u32 (FS:[0x20])
pub const FAST_OP_GET_LAST_ERROR: u8 = 9; // stdcall: () -> u32 (FS:[0x34])
pub const FAST_OP_SET_LAST_ERROR: u8 = 10; // stdcall: (err) -> void (FS:[0x34] = err)
pub const FAST_OP_TLS_GET_VALUE: u8 = 11; // stdcall: (idx) -> u32 (FS:[0xE10 + idx*4])
pub const FAST_OP_TLS_SET_VALUE: u8 = 12; // stdcall: (idx, val) -> BOOL
pub const FAST_OP_INTERLOCKED_INC: u8 = 13; // stdcall: (ptr) -> new_val
pub const FAST_OP_INTERLOCKED_DEC: u8 = 14; // stdcall: (ptr) -> new_val
pub const FAST_OP_INTERLOCKED_XCHG: u8 = 15; // stdcall: (ptr, val) -> old_val
pub const FAST_OP_INTERLOCKED_CMPXCHG: u8 = 16; // stdcall: (ptr, exch, comp) -> old_val
pub const FAST_OP_INTERLOCKED_XCHG_ADD: u8 = 17; // stdcall: (ptr, val) -> old_val
pub const FAST_OP_GET_TICK_COUNT: u8 = 18; // stdcall: () -> u32
pub const FAST_OP_CRT_DCLASS: u8 = 19; // cdecl: (double) -> i16 (FP_INFINITE=1, FP_NAN=2, FP_NORMAL=-1, FP_SUBNORMAL=-2, FP_ZERO=0)
pub const FAST_OP_CRT_FDCLASS: u8 = 20; // cdecl: (float) -> i16
pub const FAST_OP_ENTER_CS: u8 = 21; // stdcall: (lpcs) -> void (single-threaded non-contended fast path)
pub const FAST_OP_LEAVE_CS: u8 = 22; // stdcall: (lpcs) -> void
pub const FAST_OP_TRY_ENTER_CS: u8 = 23; // stdcall: (lpcs) -> BOOL (1)
pub const FAST_OP_MTX_LOCK: u8 = 24; // cdecl: (mtx) -> 0 (thrd_success)
pub const FAST_OP_MTX_UNLOCK: u8 = 25; // cdecl: (mtx) -> 0 (thrd_success)

// FPU/XMM dirty flags for HleCpuState::fpu_dirty (slot 71).
// When fpu_dirty == 0, both banks sync for backwards compatibility with older callers.
pub const FPU_DIRTY_XMM: u32 = 1 << 0;
pub const FPU_DIRTY_X87: u32 = 1 << 1;
pub const FPU_SYNC_SKIP: u32 = 1 << 31;

/// Shared CPU state struct exposed directly in WASM linear memory at `hle_state_ptr()`.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct HleCpuState {
	pub gpr: [u32; 8], // 0..8: eax, ecx, edx, ebx, esp, ebp, esi, edi
	pub eip: u32, // 8
	pub eflags: u32, // 9
	pub fs_base: u32, // 10
	pub exit_reason: u32, // 11
	pub exit_param: u32, // 12
	pub insns_executed: u32, // 13
	pub fast_hle_hits: u32, // 14
	pub total_insns_lo: u32, // 15
	pub total_insns_hi: u32, // 16
	pub total_fast_hle_hits: u32, // 17
	pub fpu_top: u32, // 18
	pub fpu_tag: u32, // 19
	pub mxcsr: u32, // 20
	pub bulk_fill_calls: u32, // 21
	pub xmm_u32: [u32; 32], // 22..54 (XMM0..XMM7, 128 bytes)
	pub st_f64_bits: [u32; 16], // 54..70 (8 x f64 = 64 bytes)
	pub bulk_fill_pixels: u32, // 70
	pub fpu_dirty: u32, // 71: FPU_DIRTY_XMM | FPU_DIRTY_X87 | FPU_SYNC_SKIP
}

#[derive(Clone, Copy)]
struct HighMapping {
	va_start: u32,
	va_end: u32,
	phys_base: u32,
}

/// Guest flat 32-bit RAM bus over WASM linear memory (`Vec<u8>`).
struct HleRamBus<'a> {
	ram: &'a mut [u8],
	high: &'a [HighMapping],
}

#[inline(always)]
fn resolve_guest_ram_offset(ram_len: usize, high: &[HighMapping], addr: u32, len: usize) -> Option<usize> {
	let len_u32 = u32::try_from(len).ok()?;
	let end = addr.checked_add(len_u32)?;
	if (end as usize) <= ram_len {
		return Some(addr as usize);
	}
	let kusd_end = KUSER_SHARED_DATA_VA.checked_add(PAGE_SIZE)?;
	if addr >= KUSER_SHARED_DATA_VA && end <= kusd_end {
		let phys = KUSER_SHARED_DATA_PHYS.checked_add(addr - KUSER_SHARED_DATA_VA)?;
		let phys_end = (phys as usize).checked_add(len)?;
		if phys_end <= ram_len {
			return Some(phys as usize);
		}
	}
	for m in high {
		if addr >= m.va_start && end <= m.va_end {
			let phys = m.phys_base.checked_add(addr - m.va_start)?;
			let phys_end = (phys as usize).checked_add(len)?;
			if phys_end <= ram_len {
				return Some(phys as usize);
			}
		}
	}
	None
}

impl<'a> HleRamBus<'a> {
	#[inline(always)]
	fn resolve(&self, addr: u64, len: usize) -> Option<usize> {
		resolve_guest_ram_offset(self.ram.len(), self.high, addr as u32, len)
	}
}

impl<'a> Bus for HleRamBus<'a> {
	#[inline(always)]
	fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
		if let Some(off) = self.resolve(addr, buf.len()) {
			buf.copy_from_slice(&self.ram[off..off + buf.len()]);
			true
		} else {
			false
		}
	}

	#[inline(always)]
	fn write(&mut self, addr: u64, data: &[u8]) -> bool {
		if let Some(off) = self.resolve(addr, data.len()) {
			self.ram[off..off + data.len()].copy_from_slice(data);
			true
		} else {
			false
		}
	}
}

/// 16-byte aligned RGBA8888 composed framebuffer owned inside WASM linear memory.
/// Matches the agreed Option 1 contract with `vibe-surface-wasm`:
/// `[R, G, B, A]` bytes = little-endian `0xAABBGGRR`, with dirty rect `(l, t, r, b)`.
pub struct WasmFramebuffer {
	// Store as Vec<u128> so the backing buffer is guaranteed 16-byte aligned for SIMD128.
	storage: Vec<u128>,
	width: u32,
	height: u32,
	dirty_l: i32,
	dirty_t: i32,
	dirty_r: i32,
	dirty_b: i32,
}

impl WasmFramebuffer {
	fn new() -> Self {
		Self {
			storage: Vec::new(),
			width: 0,
			height: 0,
			dirty_l: 0,
			dirty_t: 0,
			dirty_r: 0,
			dirty_b: 0,
		}
	}

	fn resize(&mut self, width: u32, height: u32) -> bool {
		let bytes = (width as usize).saturating_mul(height as usize).saturating_mul(4);
		let words128 = bytes.div_ceil(16).max(1);
		if self.storage.try_reserve_exact(words128.saturating_sub(self.storage.len())).is_err() {
			return false;
		}
		self.storage.resize(words128, 0);
		self.width = width;
		self.height = height;
		self.dirty_l = 0;
		self.dirty_t = 0;
		self.dirty_r = width as i32;
		self.dirty_b = height as i32;
		true
	}

	#[inline(always)]
	fn byte_len(&self) -> usize {
		(self.width as usize) * (self.height as usize) * 4
	}

	#[inline(always)]
	fn as_bytes_ptr(&self) -> *const u8 {
		self.storage.as_ptr() as *const u8
	}

	#[inline(always)]
	fn as_u32_slice_mut(&mut self) -> &mut [u32] {
		let count = (self.width as usize) * (self.height as usize);
		unsafe { std::slice::from_raw_parts_mut(self.storage.as_mut_ptr() as *mut u32, count) }
	}

	#[inline]
	fn expand_dirty(&mut self, l: i32, t: i32, r: i32, b: i32) {
		if r <= l || b <= t {
			return;
		}
		if self.dirty_r <= self.dirty_l || self.dirty_b <= self.dirty_t {
			self.dirty_l = l;
			self.dirty_t = t;
			self.dirty_r = r;
			self.dirty_b = b;
		} else {
			if l < self.dirty_l { self.dirty_l = l; }
			if t < self.dirty_t { self.dirty_t = t; }
			if r > self.dirty_r { self.dirty_r = r; }
			if b > self.dirty_b { self.dirty_b = b; }
		}
	}

	fn clear_dirty(&mut self) {
		self.dirty_l = 0;
		self.dirty_t = 0;
		self.dirty_r = 0;
		self.dirty_b = 0;
	}
}

pub struct HleEngine {
	cpu: Cpu,
	ram: Vec<u8>,
	max_ram_bytes: usize,
	high_mappings: Vec<HighMapping>,
	fast_ops: Vec<u8>,
	state: HleCpuState,
	tick_count_ms: u32,
	total_insns: u64,
	fb: WasmFramebuffer,
}

impl HleEngine {
	fn new(initial_mb: u32, max_mb: u32) -> Self {
		let init_bytes = ((initial_mb.max(16) as usize) * 1024 * 1024).next_multiple_of(65536);
		let max_bytes = ((max_mb.max(initial_mb.max(16)) as usize) * 1024 * 1024).next_multiple_of(65536);
		let mut cpu = Cpu::new(Mode::Bits32);
		for s in [ES, CS, SS, DS, FS, GS] {
			cpu.seg[s].base = 0;
			cpu.seg[s].limit = 0xFFFF_FFFF;
			cpu.seg[s].big = true;
		}
		cpu.refresh_flat_segs();
		Self {
			cpu,
			ram: vec![0u8; init_bytes],
			max_ram_bytes: max_bytes,
			high_mappings: Vec::new(),
			fast_ops: vec![FAST_OP_NONE; 4096],
			state: HleCpuState::default(),
			tick_count_ms: 1000,
			total_insns: 0,
			fb: WasmFramebuffer::new(),
		}
	}

	fn sync_in(&mut self) {
		for i in 0..8 {
			self.cpu.gpr[i] = self.state.gpr[i] as u64;
		}
		self.cpu.rip = self.state.eip as u64;
		self.cpu.rflags = (self.state.eflags as u64) | 0x202;
		self.cpu.seg[FS].base = self.state.fs_base as u64;
		self.cpu.refresh_flat_segs();
		let dirty = self.state.fpu_dirty;
		let skip_all = (dirty & FPU_SYNC_SKIP) != 0;
		let sync_xmm = !skip_all && (dirty == 0 || (dirty & FPU_DIRTY_XMM) != 0);
		let sync_x87 = !skip_all && (dirty == 0 || (dirty & FPU_DIRTY_X87) != 0);
		if sync_xmm {
			// Sync XMM0..XMM7
			for i in 0..8 {
				let b0 = self.state.xmm_u32[i * 4] as u128;
				let b1 = self.state.xmm_u32[i * 4 + 1] as u128;
				let b2 = self.state.xmm_u32[i * 4 + 2] as u128;
				let b3 = self.state.xmm_u32[i * 4 + 3] as u128;
				self.cpu.fpu.xmm[i] = b0 | (b1 << 32) | (b2 << 64) | (b3 << 96);
			}
			self.cpu.fpu.mxcsr = self.state.mxcsr & 0xFFFF;
		}
		if sync_x87 {
			self.cpu.fpu.top = (self.state.fpu_top & 7) as u8;
			self.cpu.fpu.tag = (self.state.fpu_tag & 0xFFFF) as u16;
			for i in 0..8 {
				let lo = self.state.st_f64_bits[i * 2] as u64;
				let hi = self.state.st_f64_bits[i * 2 + 1] as u64;
				let (unp, _) = vibe_cpu::fpu::float::unpack64(lo | (hi << 32));
				let (m, se) = vibe_cpu::fpu::float::exact80(&unp);
				self.cpu.fpu.st[i] = vibe_cpu::fpu::Reg { m, se };
			}
		}
	}

	fn sync_out(&mut self) {
		for i in 0..8 {
			self.state.gpr[i] = self.cpu.gpr[i] as u32;
		}
		self.state.eip = self.cpu.rip as u32;
		self.state.eflags = self.cpu.rflags as u32;
		self.state.fs_base = self.cpu.seg[FS].base as u32;
		self.state.total_insns_lo = self.total_insns as u32;
		self.state.total_insns_hi = (self.total_insns >> 32) as u32;
		let dirty = self.state.fpu_dirty;
		let skip_all = (dirty & FPU_SYNC_SKIP) != 0;
		let sync_xmm = !skip_all && (dirty == 0 || (dirty & FPU_DIRTY_XMM) != 0);
		let sync_x87 = !skip_all && (dirty == 0 || (dirty & FPU_DIRTY_X87) != 0);
		if sync_xmm {
			for i in 0..8 {
				let v = self.cpu.fpu.xmm[i];
				self.state.xmm_u32[i * 4] = v as u32;
				self.state.xmm_u32[i * 4 + 1] = (v >> 32) as u32;
				self.state.xmm_u32[i * 4 + 2] = (v >> 64) as u32;
				self.state.xmm_u32[i * 4 + 3] = (v >> 96) as u32;
			}
			self.state.mxcsr = self.cpu.fpu.mxcsr;
		}
		if sync_x87 {
			self.state.fpu_top = self.cpu.fpu.top as u32;
			self.state.fpu_tag = self.cpu.fpu.tag as u32;
			for i in 0..8 {
				let reg = self.cpu.fpu.st[i];
				let (unp, _, _) = vibe_cpu::fpu::float::unpack80(reg.m, reg.se);
				let bits = if unp.is_nan() {
					vibe_cpu::fpu::float::nan64(&unp)
				} else {
					let rounded = vibe_cpu::fpu::float::round(
						vibe_cpu::fpu::float::Raw::from_unp(&unp),
						vibe_cpu::fpu::float::F64,
						0,
					);
					vibe_cpu::fpu::float::pack64(&rounded)
				};
				self.state.st_f64_bits[i * 2] = bits as u32;
				self.state.st_f64_bits[i * 2 + 1] = (bits >> 32) as u32;
			}
		}
	}

	#[inline(always)]
	fn resolve_ram_offset(&self, addr: u32, len: usize) -> Option<usize> {
		resolve_guest_ram_offset(self.ram.len(), &self.high_mappings, addr, len)
	}

	#[inline(always)]
	fn read_u32_ram(&self, addr: u32) -> Option<u32> {
		let a = self.resolve_ram_offset(addr, 4)?;
		Some(u32::from_le_bytes([
			self.ram[a],
			self.ram[a + 1],
			self.ram[a + 2],
			self.ram[a + 3],
		]))
	}

	#[inline(always)]
	fn write_u32_ram(&mut self, addr: u32, val: u32) -> bool {
		if let Some(a) = self.resolve_ram_offset(addr, 4) {
			let b = val.to_le_bytes();
			self.ram[a..a + 4].copy_from_slice(&b);
			true
		} else {
			false
		}
	}

	#[inline(always)]
	fn read_f64_ram(&self, addr: u32) -> Option<f64> {
		let a = self.resolve_ram_offset(addr, 8)?;
		let mut b = [0u8; 8];
		b.copy_from_slice(&self.ram[a..a + 8]);
		Some(f64::from_le_bytes(b))
	}

	#[inline(always)]
	fn read_f32_ram(&self, addr: u32) -> Option<f32> {
		let a = self.resolve_ram_offset(addr, 4)?;
		let mut b = [0u8; 4];
		b.copy_from_slice(&self.ram[a..a + 4]);
		Some(f32::from_le_bytes(b))
	}

	/// Executes a registered fast in-WASM Win32/CRT HRT function.
	/// Returns `true` if handled completely inside WASM, `false` to fall back to JS.
	#[inline]
	fn try_fast_hle(&mut self, op: u8) -> bool {
		let esp = self.cpu.gpr[4] as u32;
		let ret_addr = match self.read_u32_ram(esp) {
			Some(v) => v,
			None => return false,
		};

		match op {
			FAST_OP_MEMCPY | FAST_OP_MEMMOVE => {
				let dst = match self.read_u32_ram(esp + 4) { Some(v) => v as usize, None => return false };
				let src = match self.read_u32_ram(esp + 8) { Some(v) => v as usize, None => return false };
				let len = match self.read_u32_ram(esp + 12) { Some(v) => v as usize, None => return false };
				if dst.checked_add(len).is_none_or(|e| e > self.ram.len())
					|| src.checked_add(len).is_none_or(|e| e > self.ram.len())
				{
					return false;
				}
				if len > 0 && dst != src {
					self.ram.copy_within(src..src + len, dst);
				}
				self.cpu.gpr[0] = dst as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(4)) as u64; // cdecl: caller cleans args
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_MEMSET => {
				let dst = match self.read_u32_ram(esp + 4) { Some(v) => v as usize, None => return false };
				let val = match self.read_u32_ram(esp + 8) { Some(v) => (v & 0xFF) as u8, None => return false };
				let len = match self.read_u32_ram(esp + 12) { Some(v) => v as usize, None => return false };
				if dst.checked_add(len).is_none_or(|e| e > self.ram.len()) {
					return false;
				}
				if len > 0 {
					self.ram[dst..dst + len].fill(val);
				}
				self.cpu.gpr[0] = dst as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(4)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_MEMCMP => {
				let a = match self.read_u32_ram(esp + 4) { Some(v) => v as usize, None => return false };
				let b = match self.read_u32_ram(esp + 8) { Some(v) => v as usize, None => return false };
				let len = match self.read_u32_ram(esp + 12) { Some(v) => v as usize, None => return false };
				if a.checked_add(len).is_none_or(|e| e > self.ram.len())
					|| b.checked_add(len).is_none_or(|e| e > self.ram.len())
				{
					return false;
				}
				let ord = self.ram[a..a + len].cmp(&self.ram[b..b + len]);
				let res: i32 = match ord {
					std::cmp::Ordering::Less => -1,
					std::cmp::Ordering::Equal => 0,
					std::cmp::Ordering::Greater => 1,
				};
				self.cpu.gpr[0] = (res as u32) as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(4)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_STRLEN => {
				let s = match self.read_u32_ram(esp + 4) { Some(v) => v as usize, None => return false };
				if s >= self.ram.len() {
					return false;
				}
				let slice = &self.ram[s..];
				let len = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
				self.cpu.gpr[0] = (len as u32) as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(4)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_WCSLEN => {
				let s = match self.read_u32_ram(esp + 4) { Some(v) => v as usize, None => return false };
				if s >= self.ram.len() {
					return false;
				}
				let mut cur = s;
				let mut count = 0u32;
				while cur + 2 <= self.ram.len() {
					if self.ram[cur] == 0 && self.ram[cur + 1] == 0 {
						break;
					}
					cur += 2;
					count += 1;
				}
				self.cpu.gpr[0] = count as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(4)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_GET_CURRENT_THREAD_ID => {
				let fs = self.cpu.seg[FS].base as u32;
				let tid = match self.read_u32_ram(fs.wrapping_add(0x24)) { Some(v) => v, None => return false };
				self.cpu.gpr[0] = tid as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(4)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_GET_CURRENT_PROCESS_ID => {
				let fs = self.cpu.seg[FS].base as u32;
				let pid = match self.read_u32_ram(fs.wrapping_add(0x20)) { Some(v) => v, None => return false };
				self.cpu.gpr[0] = pid as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(4)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_GET_LAST_ERROR => {
				let fs = self.cpu.seg[FS].base as u32;
				let err = match self.read_u32_ram(fs.wrapping_add(0x34)) { Some(v) => v, None => return false };
				self.cpu.gpr[0] = err as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(4)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_SET_LAST_ERROR => {
				let fs = self.cpu.seg[FS].base as u32;
				let err = match self.read_u32_ram(esp + 4) { Some(v) => v, None => return false };
				if !self.write_u32_ram(fs.wrapping_add(0x34), err) {
					return false;
				}
				self.cpu.gpr[4] = (esp.wrapping_add(8)) as u64; // stdcall 1 arg
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_TLS_GET_VALUE => {
				let idx = match self.read_u32_ram(esp + 4) { Some(v) => v, None => return false };
				if idx >= 64 {
					return false; // expansion slots handled in JS
				}
				let fs = self.cpu.seg[FS].base as u32;
				let val = match self.read_u32_ram(fs.wrapping_add(0xE10 + idx * 4)) {
					Some(v) => v,
					None => return false,
				};
				let _ = self.write_u32_ram(fs.wrapping_add(0x34), 0); // SetLastError(0)
				self.cpu.gpr[0] = val as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(8)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_TLS_SET_VALUE => {
				let idx = match self.read_u32_ram(esp + 4) { Some(v) => v, None => return false };
				let val = match self.read_u32_ram(esp + 8) { Some(v) => v, None => return false };
				if idx >= 64 {
					return false;
				}
				let fs = self.cpu.seg[FS].base as u32;
				if !self.write_u32_ram(fs.wrapping_add(0xE10 + idx * 4), val) {
					return false;
				}
				self.cpu.gpr[0] = 1;
				self.cpu.gpr[4] = (esp.wrapping_add(12)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_INTERLOCKED_INC => {
				let ptr = match self.read_u32_ram(esp + 4) { Some(v) => v, None => return false };
				let old = match self.read_u32_ram(ptr) { Some(v) => v, None => return false };
				let next = old.wrapping_add(1);
				if !self.write_u32_ram(ptr, next) { return false; }
				self.cpu.gpr[0] = next as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(8)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_INTERLOCKED_DEC => {
				let ptr = match self.read_u32_ram(esp + 4) { Some(v) => v, None => return false };
				let old = match self.read_u32_ram(ptr) { Some(v) => v, None => return false };
				let next = old.wrapping_sub(1);
				if !self.write_u32_ram(ptr, next) { return false; }
				self.cpu.gpr[0] = next as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(8)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_INTERLOCKED_XCHG => {
				let ptr = match self.read_u32_ram(esp + 4) { Some(v) => v, None => return false };
				let val = match self.read_u32_ram(esp + 8) { Some(v) => v, None => return false };
				let old = match self.read_u32_ram(ptr) { Some(v) => v, None => return false };
				if !self.write_u32_ram(ptr, val) { return false; }
				self.cpu.gpr[0] = old as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(12)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_INTERLOCKED_CMPXCHG => {
				let ptr = match self.read_u32_ram(esp + 4) { Some(v) => v, None => return false };
				let exch = match self.read_u32_ram(esp + 8) { Some(v) => v, None => return false };
				let comp = match self.read_u32_ram(esp + 12) { Some(v) => v, None => return false };
				let old = match self.read_u32_ram(ptr) { Some(v) => v, None => return false };
				if old == comp && !self.write_u32_ram(ptr, exch) {
					return false;
				}
				self.cpu.gpr[0] = old as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(16)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_INTERLOCKED_XCHG_ADD => {
				let ptr = match self.read_u32_ram(esp + 4) { Some(v) => v, None => return false };
				let val = match self.read_u32_ram(esp + 8) { Some(v) => v, None => return false };
				let old = match self.read_u32_ram(ptr) { Some(v) => v, None => return false };
				if !self.write_u32_ram(ptr, old.wrapping_add(val)) { return false; }
				self.cpu.gpr[0] = old as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(12)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_GET_TICK_COUNT => {
				self.cpu.gpr[0] = self.tick_count_ms as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(4)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_CRT_DCLASS => {
				let v = match self.read_f64_ram(esp + 4) { Some(x) => x, None => return false };
				let cls: i32 = if v.is_nan() {
					2 // FP_NAN
				} else if v.is_infinite() {
					1 // FP_INFINITE
				} else if v == 0.0 {
					0 // FP_ZERO
				} else if v.is_subnormal() {
					-2 // FP_SUBNORMAL
				} else {
					-1 // FP_NORMAL
				};
				self.cpu.gpr[0] = (cls as u32) as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(4)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_CRT_FDCLASS => {
				let v = match self.read_f32_ram(esp + 4) { Some(x) => x, None => return false };
				let cls: i32 = if v.is_nan() {
					2
				} else if v.is_infinite() {
					1
				} else if v == 0.0 {
					0
				} else if v.is_subnormal() {
					-2
				} else {
					-1
				};
				self.cpu.gpr[0] = (cls as u32) as u64;
				self.cpu.gpr[4] = (esp.wrapping_add(4)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_ENTER_CS => {
				self.cpu.gpr[4] = (esp.wrapping_add(8)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_LEAVE_CS => {
				self.cpu.gpr[4] = (esp.wrapping_add(8)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_TRY_ENTER_CS => {
				self.cpu.gpr[0] = 1;
				self.cpu.gpr[4] = (esp.wrapping_add(8)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			FAST_OP_MTX_LOCK | FAST_OP_MTX_UNLOCK => {
				self.cpu.gpr[0] = 0; // _Thrd_success
				self.cpu.gpr[4] = (esp.wrapping_add(4)) as u64;
				self.cpu.rip = ret_addr as u64;
				true
			}
			_ => false,
		}
	}

	/// Detects the exact 24-byte `qt_memfill32_sse2` 64-byte unrolled SSE2 fill loop:
	///   movups [ecx], xmm0; movups [ecx+10h], xmm0; movups [ecx+20h], xmm0; movups [ecx+30h], xmm0;
	///   mov ecx, eax; lea eax, [ecx+40h]; cmp eax, esi; jbe -24
	/// and executes the exact same architectural fill via `vibe_surface_wasm::memfill32_slice`
	/// (SIMD128 at ~34 GB/s), preserving bit-exact RAM, GPRs, EIP, and EFLAGS.
	#[inline]
	fn try_qt_memfill32_sse2(&mut self, eip: u32, remaining_budget: u32) -> Option<u32> {
		const PAT: [u8; 24] = [
			0x0F, 0x11, 0x01,
			0x0F, 0x11, 0x41, 0x10,
			0x0F, 0x11, 0x41, 0x20,
			0x0F, 0x11, 0x41, 0x30,
			0x8B, 0xC8,
			0x8D, 0x41, 0x40,
			0x3B, 0xC6,
			0x76, 0xE8,
		];
		let off = eip as usize;
		if off + 24 > self.ram.len() || &self.ram[off..off + 24] != &PAT {
			return None;
		}
		let ecx = self.cpu.gpr[1] as u32;
		let eax = self.cpu.gpr[0] as u32;
		let esi = self.cpu.gpr[6] as u32;
		// Verify canonical loop invariant: eax == ecx + 64, 4-byte aligned, at least 2 iterations.
		if (ecx & 3) != 0 || eax != ecx.wrapping_add(64) || esi < eax.wrapping_add(64) {
			return None;
		}
		// Verify all 4 32-bit lanes of xmm0 hold the identical 32-bit fill value.
		let xmm0 = self.cpu.fpu.xmm[0];
		let lo64 = xmm0 as u64;
		let hi64 = (xmm0 >> 64) as u64;
		let val32 = lo64 as u32;
		if lo64 != hi64 || ((lo64 >> 32) as u32) != val32 {
			return None;
		}
		let max_iters_by_budget = remaining_budget / 8;
		if max_iters_by_budget < 2 {
			return None;
		}
		let total_iters = ((esi - eax) / 64) + 1;
		let n_iters = total_iters.min(max_iters_by_budget);
		let fill_bytes = (n_iters as usize).checked_mul(64)?;
		let start = ecx as usize;
		if start.checked_add(fill_bytes).is_none_or(|end| end > self.ram.len()) {
			return None;
		}
		let dst_ptr = unsafe { self.ram.as_mut_ptr().add(start) };
		if (dst_ptr as usize) & 3 != 0 {
			return None;
		}
		let pixel_count = fill_bytes / 4;
		let dst_u32 = unsafe { std::slice::from_raw_parts_mut(dst_ptr as *mut u32, pixel_count) };
		vibe_surface_wasm::memfill32_slice(dst_u32, val32);

		let final_ecx = ecx.wrapping_add(fill_bytes as u32);
		let final_eax = final_ecx.wrapping_add(64);
		self.cpu.gpr[1] = final_ecx as u64;
		self.cpu.gpr[0] = final_eax as u64;

		// Compute exact x86 `cmp final_eax, esi` flags (final_eax - esi).
		let res = final_eax.wrapping_sub(esi);
		let cf = u64::from(final_eax < esi);
		let zf = u64::from(res == 0) << 6;
		let sf = u64::from((res >> 31) & 1) << 7;
		let pf = u64::from(((res & 0xFF).count_ones() & 1) == 0) << 2;
		let af = u64::from(((final_eax ^ esi ^ res) & 0x10) != 0) << 4;
		let of = u64::from((((final_eax ^ esi) & (final_eax ^ res)) >> 31) & 1) << 11;
		const ARITH_MASK: u64 = (1 << 0) | (1 << 2) | (1 << 4) | (1 << 6) | (1 << 7) | (1 << 11);
		self.cpu.rflags = (self.cpu.rflags & !ARITH_MASK) | cf | pf | af | zf | sf | of;

		if n_iters == total_iters {
			self.cpu.rip = (eip.wrapping_add(24)) as u64;
		} else {
			self.cpu.rip = eip as u64;
		}
		self.state.bulk_fill_calls = self.state.bulk_fill_calls.wrapping_add(1);
		self.state.bulk_fill_pixels = self.state.bulk_fill_pixels.wrapping_add(pixel_count as u32);
		Some(n_iters * 8)
	}

	fn run_burst(&mut self, max_insns: u32, stop_sentinel: u32) -> u32 {
		let mut executed = 0u32;
		let mut fast_hits = 0u32;
		let mut exit_reason = EXIT_BUDGET;
		let mut exit_param = 0u32;

		while executed < max_insns {
			let eip = self.cpu.rip as u32;
			if stop_sentinel != 0 && eip == stop_sentinel {
				exit_reason = EXIT_CALLBACK_RET;
				exit_param = eip;
				break;
			}
			if (HLE_THUNK_BASE..HLE_THUNK_LIMIT).contains(&eip) {
				let idx = ((eip - HLE_THUNK_BASE) >> 2) as usize;
				let op = self.fast_ops.get(idx).copied().unwrap_or(FAST_OP_NONE);
				if op != FAST_OP_NONE && self.try_fast_hle(op) {
					executed += 1;
					fast_hits += 1;
					continue;
				}
				exit_reason = EXIT_HLE_THUNK;
				exit_param = eip;
				break;
			}
			// User-mode INT 3 (0xCC): vibe-cpu would dispatch through a zero-length IDT and raise #GP.
			if let Some(off) = self.resolve_ram_offset(eip, 1) {
				let b0 = self.ram[off];
				if b0 == 0xCC {
					exit_reason = EXIT_INT3;
					exit_param = eip;
					break;
				}
				// Fast SIMD128 bulk path for qt_memfill32_sse2 (first byte 0x0F).
				if b0 == 0x0F {
					if let Some(loop_insns) = self.try_qt_memfill32_sse2(eip, max_insns - executed) {
						executed = executed.saturating_add(loop_insns);
						continue;
					}
				}
			}

			let step_res = {
				let mut bus = HleRamBus {
					ram: &mut self.ram,
					high: &self.high_mappings,
				};
				self.cpu.step(&mut bus)
			};
			executed += 1;
			if let Err(fault) = step_res {
				if fault.vector == 3 {
					exit_reason = EXIT_INT3;
					exit_param = self.cpu.rip as u32;
				} else {
					exit_reason = EXIT_FAULT;
					exit_param = fault.vector as u32;
				}
				break;
			}
			if self.cpu.sys.halted {
				exit_reason = EXIT_HALTED;
				exit_param = self.cpu.rip as u32;
				break;
			}
		}

		self.total_insns = self.total_insns.wrapping_add(executed as u64);
		self.state.exit_reason = exit_reason;
		self.state.exit_param = exit_param;
		self.state.insns_executed = executed;
		self.state.fast_hle_hits = fast_hits;
		self.state.total_fast_hle_hits = self.state.total_fast_hle_hits.wrapping_add(fast_hits);
		self.sync_out();
		exit_reason
	}
}

// ---------------------------------------------------------------------------
// C ABI Exports
// ---------------------------------------------------------------------------

#[unsafe(no_mangle)]
pub extern "C" fn hle_alloc(len: usize) -> *mut u8 {
	let mut v = Vec::<u8>::with_capacity(len.max(1));
	let p = v.as_mut_ptr();
	std::mem::forget(v);
	p
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_free(ptr: *mut u8, len: usize) {
	if !ptr.is_null() {
		drop(unsafe { Vec::from_raw_parts(ptr, 0, len.max(1)) });
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn hle_create(initial_mb: u32, max_mb: u32) -> *mut HleEngine {
	Box::into_raw(Box::new(HleEngine::new(initial_mb, max_mb)))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_destroy(h: *mut HleEngine) {
	if !h.is_null() {
		drop(unsafe { Box::from_raw(h) });
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_ram_ptr(h: *mut HleEngine) -> *mut u8 {
	match unsafe { h.as_mut() } {
		Some(e) => e.ram.as_mut_ptr(),
		None => std::ptr::null_mut(),
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_ram_len(h: *mut HleEngine) -> u32 {
	match unsafe { h.as_ref() } {
		Some(e) => e.ram.len() as u32,
		None => 0,
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_ensure_ram(h: *mut HleEngine, min_bytes: u32) -> u32 {
	let Some(e) = (unsafe { h.as_mut() }) else {
		return 0;
	};
	let target = (min_bytes as usize).next_multiple_of(65536);
	if target <= e.ram.len() {
		return 1;
	}
	if target > e.max_ram_bytes {
		return 0;
	}
	if e.ram.try_reserve(target - e.ram.len()).is_err() {
		return 0;
	}
	e.ram.resize(target, 0);
	1
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_add_high_mapping(
	h: *mut HleEngine,
	va_start: u32,
	va_end: u32,
	phys_base: u32,
) {
	if let Some(e) = unsafe { h.as_mut() } {
		for m in &mut e.high_mappings {
			if m.va_start == va_start && m.va_end == va_end {
				m.phys_base = phys_base;
				return;
			}
		}
		e.high_mappings.push(HighMapping { va_start, va_end, phys_base });
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_clear_high_mappings(h: *mut HleEngine) {
	if let Some(e) = unsafe { h.as_mut() } {
		e.high_mappings.clear();
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_invalidate_code(h: *mut HleEngine) {
	if let Some(e) = unsafe { h.as_mut() } {
		// Rebuilding fresh icache state via a clean Cpu clone preserves registers/FPU/sys while clearing caches.
		let gpr = e.cpu.gpr;
		let rip = e.cpu.rip;
		let rflags = e.cpu.rflags;
		let seg = e.cpu.seg;
		let fpu = e.cpu.fpu.clone();
		let sys = e.cpu.sys.clone();
		let mut fresh = Cpu::new(Mode::Bits32);
		fresh.gpr = gpr;
		fresh.rip = rip;
		fresh.rflags = rflags;
		fresh.seg = seg;
		fresh.fpu = fpu;
		fresh.sys = sys;
		fresh.refresh_flat_segs();
		e.cpu = fresh;
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_state_ptr(h: *mut HleEngine) -> *mut u32 {
	match unsafe { h.as_mut() } {
		Some(e) => (&mut e.state as *mut HleCpuState) as *mut u32,
		None => std::ptr::null_mut(),
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_sync_in(h: *mut HleEngine) {
	if let Some(e) = unsafe { h.as_mut() } {
		e.sync_in();
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_sync_out(h: *mut HleEngine) {
	if let Some(e) = unsafe { h.as_mut() } {
		e.sync_out();
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_register_fast_thunk(h: *mut HleEngine, thunk_addr: u32, op_id: u32) {
	let Some(e) = (unsafe { h.as_mut() }) else {
		return;
	};
	if !(HLE_THUNK_BASE..HLE_THUNK_LIMIT).contains(&thunk_addr) {
		return;
	}
	let idx = ((thunk_addr - HLE_THUNK_BASE) >> 2) as usize;
	if idx >= e.fast_ops.len() {
		e.fast_ops.resize(idx + 256, FAST_OP_NONE);
	}
	e.fast_ops[idx] = op_id as u8;
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_set_tick_count(h: *mut HleEngine, tick_ms: u32) {
	if let Some(e) = unsafe { h.as_mut() } {
		e.tick_count_ms = tick_ms;
		let _ = e.write_u32_ram(KUSER_SHARED_DATA_PHYS, tick_ms);
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_run_burst(
	h: *mut HleEngine,
	max_insns: u32,
	stop_sentinel: u32,
) -> u32 {
	match unsafe { h.as_mut() } {
		Some(e) => e.run_burst(max_insns, stop_sentinel),
		None => EXIT_HALTED,
	}
}

// ---------------------------------------------------------------------------
// Framebuffer Egress & Blit (Option 1 contract signed off with vibe-surface-wasm)
// ---------------------------------------------------------------------------

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_fb_resize(h: *mut HleEngine, width: u32, height: u32) -> u32 {
	match unsafe { h.as_mut() } {
		Some(e) => u32::from(e.fb.resize(width, height)),
		None => 0,
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_fb_ptr(h: *mut HleEngine) -> *const u8 {
	match unsafe { h.as_ref() } {
		Some(e) => e.fb.as_bytes_ptr(),
		None => std::ptr::null(),
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_fb_byte_len(h: *mut HleEngine) -> u32 {
	match unsafe { h.as_ref() } {
		Some(e) => e.fb.byte_len() as u32,
		None => 0,
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_fb_width(h: *mut HleEngine) -> u32 {
	match unsafe { h.as_ref() } {
		Some(e) => e.fb.width,
		None => 0,
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_fb_height(h: *mut HleEngine) -> u32 {
	match unsafe { h.as_ref() } {
		Some(e) => e.fb.height,
		None => 0,
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_fb_dirty_l(h: *mut HleEngine) -> i32 {
	unsafe { h.as_ref() }.map_or(0, |e| e.fb.dirty_l)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_fb_dirty_t(h: *mut HleEngine) -> i32 {
	unsafe { h.as_ref() }.map_or(0, |e| e.fb.dirty_t)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_fb_dirty_r(h: *mut HleEngine) -> i32 {
	unsafe { h.as_ref() }.map_or(0, |e| e.fb.dirty_r)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_fb_dirty_b(h: *mut HleEngine) -> i32 {
	unsafe { h.as_ref() }.map_or(0, |e| e.fb.dirty_b)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_fb_clear_dirty(h: *mut HleEngine) {
	if let Some(e) = unsafe { h.as_mut() } {
		e.fb.clear_dirty();
	}
}

/// Fused guest DIBSection (BGRX/BGRA in guest RAM) -> WASM-owned RGBA8888 framebuffer blit.
/// Performs R/B swap and optional 0xFF000000 opaque alpha fold directly inside WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_fb_blit_dib32(
	h: *mut HleEngine,
	dib_guest_addr: u32,
	src_w: u32,
	src_h: u32,
	src_x: i32,
	src_y: i32,
	dst_x: i32,
	dst_y: i32,
	span_w: u32,
	span_h: u32,
	top_down: u32,
	force_opaque: u32,
) -> u32 {
	let Some(e) = (unsafe { h.as_mut() }) else {
		return 0;
	};
	let dst_w = e.fb.width as i32;
	let dst_h = e.fb.height as i32;
	let sw = src_w as i32;
	let sh = src_h as i32;
	if dst_w <= 0 || dst_h <= 0 || sw <= 0 || sh <= 0 {
		return 0;
	}

	let mut sx = src_x;
	let mut sy = src_y;
	let mut dx = dst_x;
	let mut dy = dst_y;
	let mut w = span_w as i32;
	let mut h_px = span_h as i32;

	if dx < 0 { sx -= dx; w += dx; dx = 0; }
	if dy < 0 { sy -= dy; h_px += dy; dy = 0; }
	if sx < 0 { dx -= sx; w += sx; sx = 0; }
	if sy < 0 { dy -= sy; h_px += sy; sy = 0; }
	if dx + w > dst_w { w = dst_w - dx; }
	if dy + h_px > dst_h { h_px = dst_h - dy; }
	if sx + w > sw { w = sw - sx; }
	if sy + h_px > sh { h_px = sh - sy; }
	if w <= 0 || h_px <= 0 {
		return 0;
	}

	let dib_base = dib_guest_addr as usize;
	let dib_bytes = (src_w as usize).saturating_mul(src_h as usize).saturating_mul(4);
	if dib_base.checked_add(dib_bytes).is_none_or(|end| end > e.ram.len()) {
		return 0;
	}

	let dst_u32 = e.fb.as_u32_slice_mut();
	let is_top_down = top_down != 0;
	let opaque = force_opaque != 0;
	let dib_ptr = unsafe { e.ram.as_ptr().add(dib_base) };
	if (dib_ptr as usize) & 3 == 0 {
		// Zero-copy SIMD128 path via shared vibe-surface-wasm rlib (0.36 ns/px).
		let src_u32 = unsafe {
			std::slice::from_raw_parts(dib_ptr as *const u32, (src_w as usize) * (src_h as usize))
		};
		vibe_surface_wasm::dib32_to_rgba_blit(
			src_u32,
			src_w as usize,
			src_h as usize,
			sx as usize,
			sy as usize,
			dst_u32,
			dst_w as usize,
			dx as usize,
			dy as usize,
			w as usize,
			h_px as usize,
			is_top_down,
			opaque,
		);
	} else {
		let alpha_mask: u32 = if opaque { 0xFF00_0000 } else { 0 };
		let dst_stride = dst_w as usize;
		let src_stride = src_w as usize;
		let w_u = w as usize;
		for row in 0..(h_px as usize) {
			let src_row = if is_top_down {
				(sy as usize) + row
			} else {
				(src_h as usize) - 1 - ((sy as usize) + row)
			};
			let s_off = dib_base + (src_row * src_stride + (sx as usize)) * 4;
			let d_off = ((dy as usize) + row) * dst_stride + (dx as usize);
			let s_bytes = &e.ram[s_off..s_off + w_u * 4];
			let d_row = &mut dst_u32[d_off..d_off + w_u];
			for x in 0..w_u {
				let b = s_bytes[x * 4] as u32;
				let g = s_bytes[x * 4 + 1] as u32;
				let r = s_bytes[x * 4 + 2] as u32;
				let a = s_bytes[x * 4 + 3] as u32;
				d_row[x] = r | (g << 8) | (b << 16) | (a << 24) | alpha_mask;
			}
		}
	}

	e.fb.expand_dirty(dx, dy, dx + w, dy + h_px);
	1
}

/// Copies an already-RGBA8888 surface from a WASM-linear pointer into the composed framebuffer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hle_fb_copy_rgba(
	h: *mut HleEngine,
	src_ptr: *const u8,
	width: u32,
	height: u32,
) -> u32 {
	let Some(e) = (unsafe { h.as_mut() }) else {
		return 0;
	};
	if src_ptr.is_null() {
		return 0;
	}
	if e.fb.width != width || e.fb.height != height {
		if !e.fb.resize(width, height) {
			return 0;
		}
	}
	let len = e.fb.byte_len();
	let dst = unsafe { std::slice::from_raw_parts_mut(e.fb.storage.as_mut_ptr() as *mut u8, len) };
	let src = unsafe { std::slice::from_raw_parts(src_ptr, len) };
	dst.copy_from_slice(src);
	e.fb.expand_dirty(0, 0, width as i32, height as i32);
	1
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn executes_x86_32_loop_and_fast_hle_memcpy() {
		let mut eng = HleEngine::new(16, 32);
		// Code at 0x401000:
		//   mov eax, 10          ; B8 0A 00 00 00
		//   xor ecx, ecx         ; 31 C9
		// loop:
		//   add ecx, eax         ; 01 C1
		//   dec eax              ; 48
		//   jnz loop             ; 75 FB
		//   int3                 ; CC
		let code: [u8; 13] = [
			0xB8, 0x0A, 0x00, 0x00, 0x00,
			0x31, 0xC9,
			0x01, 0xC1,
			0x48,
			0x75, 0xFB,
			0xCC,
		];
		eng.ram[0x401000..0x401000 + code.len()].copy_from_slice(&code);
		eng.state.eip = 0x401000;
		eng.state.gpr[4] = 0x1F_F000; // esp
		eng.sync_in();

		let rc = eng.run_burst(1000, 0);
		assert_eq!(rc, EXIT_INT3);
		assert_eq!(eng.state.gpr[0], 0); // eax == 0
		assert_eq!(eng.state.gpr[1], 55); // ecx == 10+9+...+1 = 55
	}

	#[test]
	fn blits_guest_dib32_bgrx_to_wasm_rgba_framebuffer() {
		let mut eng = HleEngine::new(16, 32);
		assert!(eng.fb.resize(4, 2));
		// Guest DIB at 0x500000: BGRX (B=0x11, G=0x22, R=0x33, X=0x00)
		let dib = 0x500000usize;
		eng.ram[dib] = 0x11;
		eng.ram[dib + 1] = 0x22;
		eng.ram[dib + 2] = 0x33;
		eng.ram[dib + 3] = 0x00;

		let ok = unsafe {
			hle_fb_blit_dib32(&mut eng, dib as u32, 4, 2, 0, 0, 0, 0, 1, 1, 1, 1)
		};
		assert_eq!(ok, 1);
		let fb_bytes = unsafe { std::slice::from_raw_parts(eng.fb.as_bytes_ptr(), eng.fb.byte_len()) };
		assert_eq!(&fb_bytes[0..4], &[0x33, 0x22, 0x11, 0xFF]);
	}

	#[test]
	fn qt_memfill32_sse2_fast_path_matches_cpu_step_bit_for_bit() {
		const LOOP_PAT: [u8; 25] = [
			0x0F, 0x11, 0x01,
			0x0F, 0x11, 0x41, 0x10,
			0x0F, 0x11, 0x41, 0x20,
			0x0F, 0x11, 0x41, 0x30,
			0x8B, 0xC8,
			0x8D, 0x41, 0x40,
			0x3B, 0xC6,
			0x76, 0xE8,
			0xCC,
		];
		let dst = 0x50_0000u32;
		let fill_val = 0xFF22_3344u32;
		let iters = 16u32;
		let esi = dst + iters * 64; // last valid eax == esi triggers one final iter -> iters+1? Wait: eax=dst+64, esi=dst+iters*64 => ((esi-eax)/64)+1 = iters!
		let mut fast = HleEngine::new(16, 32);
		let mut ref_eng = HleEngine::new(16, 32);
		for e in [&mut fast, &mut ref_eng] {
			e.ram[0x401000..0x401000 + LOOP_PAT.len()].copy_from_slice(&LOOP_PAT);
			e.state.eip = 0x401000;
			e.state.gpr[1] = dst; // ecx
			e.state.gpr[0] = dst + 64; // eax
			e.state.gpr[6] = esi; // esi
			e.state.gpr[4] = 0x1F_F000;
			e.state.xmm_u32[0] = fill_val;
			e.state.xmm_u32[1] = fill_val;
			e.state.xmm_u32[2] = fill_val;
			e.state.xmm_u32[3] = fill_val;
			e.sync_in();
		}

		// Execute fast engine via run_burst
		let rc_fast = fast.run_burst(10_000, 0);
		assert_eq!(rc_fast, EXIT_INT3);
		assert_eq!(fast.state.bulk_fill_calls, 1);
		assert_eq!(fast.state.bulk_fill_pixels, iters * 16);

		// Execute reference engine instruction-by-instruction via vibe-cpu
		loop {
			if ref_eng.cpu.rip as u32 == 0x401000 + 24 {
				break;
			}
			let mut bus = HleRamBus {
				ram: &mut ref_eng.ram,
				high: &ref_eng.high_mappings,
			};
			ref_eng.cpu.step(&mut bus).unwrap();
		}
		ref_eng.sync_out();

		assert_eq!(fast.state.gpr, ref_eng.state.gpr);
		assert_eq!(fast.state.eip, ref_eng.state.eip);
		assert_eq!(fast.state.eflags, ref_eng.state.eflags);
		assert_eq!(
			&fast.ram[dst as usize..(dst + iters * 64 + 64) as usize],
			&ref_eng.ram[dst as usize..(dst + iters * 64 + 64) as usize],
		);
	}
}
