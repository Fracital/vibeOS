#![forbid(unsafe_code)]

//! Box86 parity core for the vibeOS x86 dynarec and Win32 thunk bridge.
//!
//! Models the core runtime structures from Box86 (`dynablock.c`, `x86run.c`,
//! `bridge.c`, `box86stack.c`) in safe Rust:
//! - [`Box86Config`]: runtime configuration parsed from `BOX86_*` / `VIBEOS_BOX86_*`.
//! - [`JumpTable`]: 2-level direct-indexed O(1) sparse jump table for 32-bit guest EIP.
//! - [`CallRetShadowStack`]: 64-entry circular `CALL`/`RET` return-address predictor.
//! - [`LazyEflags`]: deferred x86 EFLAGS engine (`DF_*` ops) with 256-entry parity LUT.
//! - [`SmcPageTracker`]: 4 KiB protected code-page tracker for self-modifying code.
//! - [`WrappedLibBridge`]: Box86-style signature parser and native Win32 thunk dispatcher.

use std::collections::HashMap;
use std::fmt;

/// Unique identifier for a compiled dynamic translation block.
pub type DynaBlockId = u32;

/// Guest virtual page size in bytes (4 KiB).
pub const PAGE_SIZE: usize = 4096;
/// Page shift for 4 KiB guest pages.
pub const PAGE_SHIFT: u32 = 12;
/// Offset mask within a 4 KiB guest page.
pub const PAGE_MASK: u32 = (PAGE_SIZE as u32) - 1;
/// Number of 4 KiB pages in a 32-bit guest address space (2^20).
const L1_PAGE_COUNT: usize = 1 << (32 - PAGE_SHIFT);

// ---------------------------------------------------------------------------
// 1. Box86Config
// ---------------------------------------------------------------------------

/// Runtime configuration compatible with Box86 environment variables.
///
/// `VIBEOS_BOX86_*` variables take precedence over `BOX86_*` variables.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Box86Config {
	/// Enable dynamic recompilation (`BOX86_DYNAREC`, default `true`).
	pub dynarec: bool,
	/// Multi-block compilation aggressiveness (`BOX86_DYNAREC_BIGBLOCK`, 0..=3, default `1`).
	pub bigblock: u8,
	/// Strong memory ordering emulation level (`BOX86_DYNAREC_STRONGMEM`, 0..=3, default `0`).
	pub strongmem: u8,
	/// Shadow CALL/RET return-address prediction (`BOX86_DYNAREC_CALLRET`, default `true`).
	pub callret: bool,
	/// Skip strict x87/SSE NaN propagation (`BOX86_DYNAREC_FASTNAN`, default `true`).
	pub fastnan: bool,
	/// Skip strict FP rounding mode checks (`BOX86_DYNAREC_FASTROUND`, default `true`).
	pub fastround: bool,
	/// Flag preservation level across calls (`BOX86_DYNAREC_SAFEFLAGS`, 0..=2, default `1`).
	pub safeflags: u8,
	/// Diagnostic verbosity level (`BOX86_LOG`, 0..=3, default `0`).
	pub log_level: u8,
}

impl Default for Box86Config {
	fn default() -> Self {
		Self {
			dynarec: true,
			bigblock: 1,
			strongmem: 0,
			callret: true,
			fastnan: true,
			fastround: true,
			safeflags: 1,
			log_level: 0,
		}
	}
}

impl Box86Config {
	/// Parse configuration from the current process environment.
	pub fn from_env() -> Self {
		Self::from_lookup(|key| std::env::var(key).ok())
	}

	/// Parse configuration from an arbitrary key-value lookup closure.
	pub fn from_lookup<F>(lookup: F) -> Self
	where
		F: Fn(&str) -> Option<String>,
	{
		let mut cfg = Self::default();

		if let Some(v) = lookup_prefixed(&lookup, &["DYNAREC"])
			.and_then(|s| parse_bool(&s))
		{
			cfg.dynarec = v;
		}
		if let Some(v) = lookup_prefixed(&lookup, &["DYNAREC_BIGBLOCK", "BIGBLOCK"])
			.and_then(|s| parse_clamped_u8(&s, 3))
		{
			cfg.bigblock = v;
		}
		if let Some(v) = lookup_prefixed(&lookup, &["DYNAREC_STRONGMEM", "STRONGMEM"])
			.and_then(|s| parse_clamped_u8(&s, 3))
		{
			cfg.strongmem = v;
		}
		if let Some(v) = lookup_prefixed(&lookup, &["DYNAREC_CALLRET", "CALLRET"])
			.and_then(|s| parse_bool(&s))
		{
			cfg.callret = v;
		}
		if let Some(v) = lookup_prefixed(&lookup, &["DYNAREC_FASTNAN", "FASTNAN"])
			.and_then(|s| parse_bool(&s))
		{
			cfg.fastnan = v;
		}
		if let Some(v) = lookup_prefixed(&lookup, &["DYNAREC_FASTROUND", "FASTROUND"])
			.and_then(|s| parse_bool(&s))
		{
			cfg.fastround = v;
		}
		if let Some(v) = lookup_prefixed(&lookup, &["DYNAREC_SAFEFLAGS", "SAFEFLAGS"])
			.and_then(|s| parse_clamped_u8(&s, 2))
		{
			cfg.safeflags = v;
		}
		if let Some(v) = lookup_prefixed(&lookup, &["LOG", "LOG_LEVEL"])
			.and_then(|s| parse_clamped_u8(&s, 3))
		{
			cfg.log_level = v;
		}

		cfg
	}
}

fn lookup_prefixed<F>(lookup: &F, suffixes: &[&str]) -> Option<String>
where
	F: Fn(&str) -> Option<String>,
{
	for suffix in suffixes {
		let vibe_key = format!("VIBEOS_BOX86_{suffix}");
		if let Some(val) = lookup(&vibe_key) {
			return Some(val);
		}
	}
	for suffix in suffixes {
		let box_key = format!("BOX86_{suffix}");
		if let Some(val) = lookup(&box_key) {
			return Some(val);
		}
	}
	None
}

fn parse_bool(raw: &str) -> Option<bool> {
	match raw.trim().to_ascii_lowercase().as_str() {
		"1" | "true" | "yes" | "on" => Some(true),
		"0" | "false" | "no" | "off" => Some(false),
		_ => None,
	}
}

fn parse_clamped_u8(raw: &str, max: u8) -> Option<u8> {
	raw.trim().parse::<u8>().ok().map(|v| v.min(max))
}

// ---------------------------------------------------------------------------
// 2. 2-Level O(1) JumpTable
// ---------------------------------------------------------------------------

/// Metadata stored in a [`JumpTable`] slot for a compiled dynamic block.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DynaBlockEntry {
	pub block_id: DynaBlockId,
	pub start_eip: u32,
	pub end_eip: u32,
	pub version: u32,
}

/// One 4 KiB second-level page of jump table slots.
struct JumpTablePage {
	slots: Box<[Option<DynaBlockEntry>; PAGE_SIZE]>,
	occupied: usize,
}

impl JumpTablePage {
	fn new() -> Self {
		let vec = vec![None; PAGE_SIZE];
		let slots = vec
			.into_boxed_slice()
			.try_into()
			.unwrap_or_else(|_| unreachable!("PAGE_SIZE matches allocated slice length"));
		Self { slots, occupied: 0 }
	}
}

/// 2-level direct-indexed sparse jump table mapping 32-bit guest `eip` to [`DynaBlockEntry`].
///
/// Level 1 indexes the upper 20 bits (`eip >> 12`, one slot per 4 KiB page).
/// Level 2 indexes the lower 12 bits (`eip & 0xFFF`) inside an on-demand 4 KiB page.
/// Hot lookups execute in O(1) with two array loads and zero hashing.
pub struct JumpTable {
	l1: Box<[Option<Box<JumpTablePage>>]>,
	entry_count: usize,
	allocated_pages: usize,
}

impl Default for JumpTable {
	fn default() -> Self {
		Self::new()
	}
}

impl JumpTable {
	/// Allocate an empty 2-level jump table with no level-2 pages allocated yet.
	pub fn new() -> Self {
		let mut l1 = Vec::with_capacity(L1_PAGE_COUNT);
		l1.resize_with(L1_PAGE_COUNT, || None);
		Self {
			l1: l1.into_boxed_slice(),
			entry_count: 0,
			allocated_pages: 0,
		}
	}

	/// Direct O(1) lookup for a compiled block starting at `eip`.
	#[inline]
	pub fn lookup(&self, eip: u32) -> Option<DynaBlockEntry> {
		let l1_idx = (eip >> PAGE_SHIFT) as usize;
		let l2_idx = (eip & PAGE_MASK) as usize;
		self.l1[l1_idx].as_deref().and_then(|page| page.slots[l2_idx])
	}

	/// Insert a compiled block at `block.start_eip`, returning any previous entry.
	pub fn insert(&mut self, block: DynaBlockEntry) -> Option<DynaBlockEntry> {
		let l1_idx = (block.start_eip >> PAGE_SHIFT) as usize;
		let l2_idx = (block.start_eip & PAGE_MASK) as usize;

		let page = self.l1[l1_idx].get_or_insert_with(|| {
			self.allocated_pages += 1;
			Box::new(JumpTablePage::new())
		});

		let prev = page.slots[l2_idx].replace(block);
		if prev.is_none() {
			page.occupied += 1;
			self.entry_count += 1;
		}
		prev
	}

	/// Remove a single block entry at `eip`, pruning its L2 page if empty.
	pub fn remove(&mut self, eip: u32) -> Option<DynaBlockEntry> {
		let l1_idx = (eip >> PAGE_SHIFT) as usize;
		let l2_idx = (eip & PAGE_MASK) as usize;

		let removed = if let Some(page) = self.l1[l1_idx].as_deref_mut() {
			let prev = page.slots[l2_idx].take();
			if prev.is_some() {
				page.occupied -= 1;
				self.entry_count -= 1;
			}
			let empty = page.occupied == 0;
			(prev, empty)
		} else {
			return None;
		};

		if removed.1 {
			self.l1[l1_idx] = None;
			self.allocated_pages -= 1;
		}
		removed.0
	}

	/// Drop all compiled block entries in the 4 KiB page containing `page_addr`.
	///
	/// Returns the number of entries invalidated.
	pub fn invalidate_page(&mut self, page_addr: u32) -> usize {
		let l1_idx = (page_addr >> PAGE_SHIFT) as usize;
		if let Some(page) = self.l1[l1_idx].take() {
			let removed = page.occupied;
			self.entry_count -= removed;
			self.allocated_pages -= 1;
			removed
		} else {
			0
		}
	}

	/// Clear all entries and release all level-2 pages.
	pub fn clear(&mut self) {
		for slot in self.l1.iter_mut() {
			*slot = None;
		}
		self.entry_count = 0;
		self.allocated_pages = 0;
	}

	/// Number of currently registered block entries.
	#[inline]
	pub fn len(&self) -> usize {
		self.entry_count
	}

	/// True when no block entries are registered.
	#[inline]
	pub fn is_empty(&self) -> bool {
		self.entry_count == 0
	}

	/// Number of allocated 4 KiB level-2 pages.
	#[inline]
	pub fn allocated_pages(&self) -> usize {
		self.allocated_pages
	}
}

// ---------------------------------------------------------------------------
// 3. CallRetShadowStack (BOX86_DYNAREC_CALLRET)
// ---------------------------------------------------------------------------

/// Fixed ring size of the CALL/RET shadow stack.
pub const SHADOW_STACK_SIZE: usize = 64;

/// Single entry in the [`CallRetShadowStack`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CallRetEntry {
	pub return_eip: u32,
	pub target_block: DynaBlockId,
	pub valid: bool,
}

/// Fixed-size 64-entry circular shadow stack pairing guest `CALL` return EIPs
/// with their target `DynaBlockId` so `RET` resolves in O(1).
#[derive(Clone, Debug)]
pub struct CallRetShadowStack {
	entries: [CallRetEntry; SHADOW_STACK_SIZE],
	top: usize,
	depth: usize,
	hits: u64,
	misses: u64,
	overflows: u64,
}

impl Default for CallRetShadowStack {
	fn default() -> Self {
		Self::new()
	}
}

impl CallRetShadowStack {
	/// Create an empty shadow stack with zeroed telemetry counters.
	pub fn new() -> Self {
		Self {
			entries: [CallRetEntry::default(); SHADOW_STACK_SIZE],
			top: 0,
			depth: 0,
			hits: 0,
			misses: 0,
			overflows: 0,
		}
	}

	/// Record a guest `CALL` instruction's return `eip` and compiled return target block.
	#[inline]
	pub fn push(&mut self, return_eip: u32, target_block: DynaBlockId) {
		self.entries[self.top] = CallRetEntry {
			return_eip,
			target_block,
			valid: true,
		};
		self.top = (self.top + 1) & (SHADOW_STACK_SIZE - 1);
		if self.depth == SHADOW_STACK_SIZE {
			self.overflows += 1;
		} else {
			self.depth += 1;
		}
	}

	/// Predict the target block for a guest `RET` landing at `actual_return_eip`.
	///
	/// Returns `Some(block_id)` on a hit, or `None` on a miss (caller falls back to
	/// [`JumpTable::lookup`]).
	#[inline]
	pub fn pop_predict(&mut self, actual_return_eip: u32) -> Option<DynaBlockId> {
		if self.depth == 0 {
			self.misses += 1;
			return None;
		}
		let idx = (self.top + SHADOW_STACK_SIZE - 1) & (SHADOW_STACK_SIZE - 1);
		self.top = idx;
		self.depth -= 1;
		let entry = self.entries[idx];
		self.entries[idx].valid = false;

		if entry.valid && entry.return_eip == actual_return_eip {
			self.hits += 1;
			Some(entry.target_block)
		} else {
			self.misses += 1;
			None
		}
	}

	/// Invalidate any shadow-stack prediction pointing to a block evicted by SMC.
	pub fn invalidate_block(&mut self, block_id: DynaBlockId) {
		for entry in &mut self.entries {
			if entry.valid && entry.target_block == block_id {
				entry.valid = false;
			}
		}
	}

	/// Reset all entries while keeping telemetry counters intact.
	pub fn clear(&mut self) {
		for entry in &mut self.entries {
			entry.valid = false;
		}
		self.top = 0;
		self.depth = 0;
	}

	/// Number of active entries currently stacked (0..=64).
	#[inline]
	pub fn depth(&self) -> usize {
		self.depth
	}

	/// Total shadow-stack prediction hits.
	#[inline]
	pub fn hits(&self) -> u64 {
		self.hits
	}

	/// Total shadow-stack prediction misses.
	#[inline]
	pub fn misses(&self) -> u64 {
		self.misses
	}

	/// Total times a push wrapped around and overwrote the oldest entry.
	#[inline]
	pub fn overflows(&self) -> u64 {
		self.overflows
	}

	/// Hit ratio in `[0.0, 1.0]` (returns `0.0` if no predictions have occurred).
	pub fn hit_rate(&self) -> f64 {
		let total = self.hits + self.misses;
		if total == 0 {
			0.0
		} else {
			self.hits as f64 / total as f64
		}
	}
}

// ---------------------------------------------------------------------------
// 4. LazyEflags (Box86 DF_* Deferred Flag Engine)
// ---------------------------------------------------------------------------

/// x86 EFLAGS bit masks.
pub mod eflags_bit {
	pub const CF: u32 = 1 << 0;
	pub const RESERVED1: u32 = 1 << 1;
	pub const PF: u32 = 1 << 2;
	pub const AF: u32 = 1 << 4;
	pub const ZF: u32 = 1 << 6;
	pub const SF: u32 = 1 << 7;
	pub const OF: u32 = 1 << 11;
	pub const ARITH_MASK: u32 = CF | PF | AF | ZF | SF | OF;
}

const fn build_parity_lut() -> [u32; 256] {
	let mut table = [0u32; 256];
	let mut i = 0usize;
	while i < 256 {
		if (i as u8).count_ones() % 2 == 0 {
			table[i] = eflags_bit::PF;
		}
		i += 1;
	}
	table
}

/// 256-entry even-parity lookup table for the low 8 bits of an x86 ALU result.
pub const PARITY_LUT: [u32; 256] = build_parity_lut();

/// Deferred flag operation matching Box86's `d_*` (`DF_*`) flag state machine.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DeferredFlagOp {
	#[default]
	None,
	Add8,
	Add16,
	Add32,
	Sub8,
	Sub16,
	Sub32,
	And8,
	And16,
	And32,
	Or8,
	Or16,
	Or32,
	Xor8,
	Xor16,
	Xor32,
	Shl32,
	Shr32,
	Inc32,
	Dec32,
}

/// Deferred x86 EFLAGS evaluator.
///
/// ALU instructions record `(op, res, op1, op2)` without computing flags.
/// Exact `CF`, `PF`, `AF`, `ZF`, `SF`, and `OF` bits are materialized only when
/// flags or branch conditions are queried.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LazyEflags {
	eflags: u32,
	op: DeferredFlagOp,
	res: u32,
	op1: u32,
	op2: u32,
}

impl Default for LazyEflags {
	fn default() -> Self {
		Self::new(eflags_bit::RESERVED1)
	}
}

impl LazyEflags {
	/// Create a new lazy flags state initialized with `initial_eflags`.
	pub fn new(initial_eflags: u32) -> Self {
		Self {
			eflags: initial_eflags | eflags_bit::RESERVED1,
			op: DeferredFlagOp::None,
			res: 0,
			op1: 0,
			op2: 0,
		}
	}

	/// Current deferred operation tag.
	#[inline]
	pub fn deferred_op(&self) -> DeferredFlagOp {
		self.op
	}

	/// Record a deferred flag operation with zero ALU flag computation.
	///
	/// Preserves `CF` across `Inc32` and `Dec32` by folding any pending `CF`
	/// before replacing the deferred record. Ignores zero-count `Shl32`/`Shr32`
	/// because x86 shift-by-0 leaves all flags unchanged.
	#[inline]
	pub fn set_deferred(&mut self, op: DeferredFlagOp, res: u32, op1: u32, op2: u32) {
		match op {
			DeferredFlagOp::Shl32 | DeferredFlagOp::Shr32 if (op2 & 0x1F) == 0 => {
				return;
			}
			DeferredFlagOp::Inc32 | DeferredFlagOp::Dec32 => {
				// INC and DEC preserve CF from whichever operation preceded them.
				if self.op != DeferredFlagOp::None {
					let cf = self.compute_cf();
					if cf {
						self.eflags |= eflags_bit::CF;
					} else {
						self.eflags &= !eflags_bit::CF;
					}
				}
			}
			_ => {}
		}
		self.op = op;
		self.res = res;
		self.op1 = op1;
		self.op2 = op2;
	}

	/// Directly overwrite EFLAGS and clear any pending deferred operation.
	#[inline]
	pub fn write_eflags(&mut self, value: u32) {
		self.eflags = value | eflags_bit::RESERVED1;
		self.op = DeferredFlagOp::None;
		self.res = 0;
		self.op1 = 0;
		self.op2 = 0;
	}

	/// Materialize any pending deferred flags into `self.eflags` and return it.
	#[inline]
	pub fn materialize(&mut self) -> u32 {
		let flags = self.read_eflags();
		self.eflags = flags;
		self.op = DeferredFlagOp::None;
		flags
	}

	/// Compute the full 32-bit EFLAGS register without mutating the deferred state.
	#[inline]
	pub fn read_eflags(&self) -> u32 {
		if self.op == DeferredFlagOp::None {
			return self.eflags | eflags_bit::RESERVED1;
		}
		let preserved = (self.eflags & !eflags_bit::ARITH_MASK) | eflags_bit::RESERVED1;
		let arith = self.compute_arith_flags();
		preserved | arith
	}

	/// Zero flag (`ZF` / `JE` / `JZ`).
	#[inline]
	pub fn cond_z(&self) -> bool {
		(self.read_eflags() & eflags_bit::ZF) != 0
	}

	/// Carry flag (`CF` / `JB` / `JC`).
	#[inline]
	pub fn cond_c(&self) -> bool {
		self.compute_cf()
	}

	/// Sign flag (`SF` / `JS`).
	#[inline]
	pub fn cond_s(&self) -> bool {
		(self.read_eflags() & eflags_bit::SF) != 0
	}

	/// Overflow flag (`OF` / `JO`).
	#[inline]
	pub fn cond_o(&self) -> bool {
		(self.read_eflags() & eflags_bit::OF) != 0
	}

	/// Parity flag (`PF` / `JP`).
	#[inline]
	pub fn cond_p(&self) -> bool {
		(self.read_eflags() & eflags_bit::PF) != 0
	}

	/// Below-or-equal unsigned condition (`JBE` / `JNA`: `CF == 1 || ZF == 1`).
	#[inline]
	pub fn cond_be(&self) -> bool {
		let f = self.read_eflags();
		(f & (eflags_bit::CF | eflags_bit::ZF)) != 0
	}

	/// Less-than signed condition (`JL` / `JNGE`: `SF != OF`).
	#[inline]
	pub fn cond_l(&self) -> bool {
		let f = self.read_eflags();
		let sf = (f & eflags_bit::SF) != 0;
		let of = (f & eflags_bit::OF) != 0;
		sf != of
	}

	/// Less-or-equal signed condition (`JLE` / `JNG`: `ZF == 1 || SF != OF`).
	#[inline]
	pub fn cond_le(&self) -> bool {
		let f = self.read_eflags();
		let zf = (f & eflags_bit::ZF) != 0;
		let sf = (f & eflags_bit::SF) != 0;
		let of = (f & eflags_bit::OF) != 0;
		zf || (sf != of)
	}

	#[inline]
	fn compute_cf(&self) -> bool {
		match self.op {
			DeferredFlagOp::None | DeferredFlagOp::Inc32 | DeferredFlagOp::Dec32 => {
				(self.eflags & eflags_bit::CF) != 0
			}
			DeferredFlagOp::Add8 => ((self.op1 & 0xFF) + (self.op2 & 0xFF)) > 0xFF,
			DeferredFlagOp::Add16 => ((self.op1 & 0xFFFF) + (self.op2 & 0xFFFF)) > 0xFFFF,
			DeferredFlagOp::Add32 => (self.op1 as u64 + self.op2 as u64) > 0xFFFF_FFFF,
			DeferredFlagOp::Sub8 => (self.op1 & 0xFF) < (self.op2 & 0xFF),
			DeferredFlagOp::Sub16 => (self.op1 & 0xFFFF) < (self.op2 & 0xFFFF),
			DeferredFlagOp::Sub32 => self.op1 < self.op2,
			DeferredFlagOp::And8
			| DeferredFlagOp::And16
			| DeferredFlagOp::And32
			| DeferredFlagOp::Or8
			| DeferredFlagOp::Or16
			| DeferredFlagOp::Or32
			| DeferredFlagOp::Xor8
			| DeferredFlagOp::Xor16
			| DeferredFlagOp::Xor32 => false,
			DeferredFlagOp::Shl32 => {
				let count = self.op2 & 0x1F;
				if count == 0 {
					(self.eflags & eflags_bit::CF) != 0
				} else {
					((self.op1 >> (32 - count)) & 1) != 0
				}
			}
			DeferredFlagOp::Shr32 => {
				let count = self.op2 & 0x1F;
				if count == 0 {
					(self.eflags & eflags_bit::CF) != 0
				} else {
					((self.op1 >> (count - 1)) & 1) != 0
				}
			}
		}
	}

	fn compute_arith_flags(&self) -> u32 {
		use eflags_bit::{AF, CF, OF, SF, ZF};

		match self.op {
			DeferredFlagOp::None => self.eflags & eflags_bit::ARITH_MASK,

			DeferredFlagOp::Add8 => {
				let a = self.op1 & 0xFF;
				let b = self.op2 & 0xFF;
				let r = self.res & 0xFF;
				let mut f = PARITY_LUT[r as usize];
				if a + b > 0xFF {
					f |= CF;
				}
				if ((a ^ b ^ r) & 0x10) != 0 {
					f |= AF;
				}
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x80) != 0 {
					f |= SF;
				}
				if (((a ^ r) & (b ^ r)) & 0x80) != 0 {
					f |= OF;
				}
				f
			}

			DeferredFlagOp::Add16 => {
				let a = self.op1 & 0xFFFF;
				let b = self.op2 & 0xFFFF;
				let r = self.res & 0xFFFF;
				let mut f = PARITY_LUT[(r & 0xFF) as usize];
				if a + b > 0xFFFF {
					f |= CF;
				}
				if ((a ^ b ^ r) & 0x10) != 0 {
					f |= AF;
				}
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x8000) != 0 {
					f |= SF;
				}
				if (((a ^ r) & (b ^ r)) & 0x8000) != 0 {
					f |= OF;
				}
				f
			}

			DeferredFlagOp::Add32 => {
				let a = self.op1;
				let b = self.op2;
				let r = self.res;
				let mut f = PARITY_LUT[(r & 0xFF) as usize];
				if (a as u64 + b as u64) > 0xFFFF_FFFF {
					f |= CF;
				}
				if ((a ^ b ^ r) & 0x10) != 0 {
					f |= AF;
				}
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x8000_0000) != 0 {
					f |= SF;
				}
				if (((a ^ r) & (b ^ r)) & 0x8000_0000) != 0 {
					f |= OF;
				}
				f
			}

			DeferredFlagOp::Sub8 => {
				let a = self.op1 & 0xFF;
				let b = self.op2 & 0xFF;
				let r = self.res & 0xFF;
				let mut f = PARITY_LUT[r as usize];
				if a < b {
					f |= CF;
				}
				if ((a ^ b ^ r) & 0x10) != 0 {
					f |= AF;
				}
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x80) != 0 {
					f |= SF;
				}
				if (((a ^ b) & (a ^ r)) & 0x80) != 0 {
					f |= OF;
				}
				f
			}

			DeferredFlagOp::Sub16 => {
				let a = self.op1 & 0xFFFF;
				let b = self.op2 & 0xFFFF;
				let r = self.res & 0xFFFF;
				let mut f = PARITY_LUT[(r & 0xFF) as usize];
				if a < b {
					f |= CF;
				}
				if ((a ^ b ^ r) & 0x10) != 0 {
					f |= AF;
				}
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x8000) != 0 {
					f |= SF;
				}
				if (((a ^ b) & (a ^ r)) & 0x8000) != 0 {
					f |= OF;
				}
				f
			}

			DeferredFlagOp::Sub32 => {
				let a = self.op1;
				let b = self.op2;
				let r = self.res;
				let mut f = PARITY_LUT[(r & 0xFF) as usize];
				if a < b {
					f |= CF;
				}
				if ((a ^ b ^ r) & 0x10) != 0 {
					f |= AF;
				}
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x8000_0000) != 0 {
					f |= SF;
				}
				if (((a ^ b) & (a ^ r)) & 0x8000_0000) != 0 {
					f |= OF;
				}
				f
			}

			DeferredFlagOp::And8 | DeferredFlagOp::Or8 | DeferredFlagOp::Xor8 => {
				let r = self.res & 0xFF;
				let mut f = PARITY_LUT[r as usize];
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x80) != 0 {
					f |= SF;
				}
				f
			}

			DeferredFlagOp::And16 | DeferredFlagOp::Or16 | DeferredFlagOp::Xor16 => {
				let r = self.res & 0xFFFF;
				let mut f = PARITY_LUT[(r & 0xFF) as usize];
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x8000) != 0 {
					f |= SF;
				}
				f
			}

			DeferredFlagOp::And32 | DeferredFlagOp::Or32 | DeferredFlagOp::Xor32 => {
				let r = self.res;
				let mut f = PARITY_LUT[(r & 0xFF) as usize];
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x8000_0000) != 0 {
					f |= SF;
				}
				f
			}

			DeferredFlagOp::Shl32 => {
				let count = self.op2 & 0x1F;
				if count == 0 {
					return self.eflags & eflags_bit::ARITH_MASK;
				}
				let r = self.res;
				let cf_bit = (self.op1 >> (32 - count)) & 1;
				let mut f = PARITY_LUT[(r & 0xFF) as usize];
				if cf_bit != 0 {
					f |= CF;
				}
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x8000_0000) != 0 {
					f |= SF;
				}
				// OF = MSB(res) ^ CF (defined on x86 for count == 1; matches Box86 d_shl32).
				if (((r >> 31) ^ cf_bit) & 1) != 0 {
					f |= OF;
				}
				f
			}

			DeferredFlagOp::Shr32 => {
				let count = self.op2 & 0x1F;
				if count == 0 {
					return self.eflags & eflags_bit::ARITH_MASK;
				}
				let r = self.res;
				let cf_bit = (self.op1 >> (count - 1)) & 1;
				let mut f = PARITY_LUT[(r & 0xFF) as usize];
				if cf_bit != 0 {
					f |= CF;
				}
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x8000_0000) != 0 {
					f |= SF;
				}
				// For count == 1, OF is the original MSB of op1 (matches x86 and Box86 d_shr32).
				if (self.op1 & 0x8000_0000) != 0 {
					f |= OF;
				}
				f
			}

			DeferredFlagOp::Inc32 => {
				let a = self.op1;
				let r = self.res;
				let mut f = (self.eflags & CF) | PARITY_LUT[(r & 0xFF) as usize];
				if ((a ^ 1 ^ r) & 0x10) != 0 {
					f |= AF;
				}
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x8000_0000) != 0 {
					f |= SF;
				}
				if r == 0x8000_0000 {
					f |= OF;
				}
				f
			}

			DeferredFlagOp::Dec32 => {
				let a = self.op1;
				let r = self.res;
				let mut f = (self.eflags & CF) | PARITY_LUT[(r & 0xFF) as usize];
				if ((a ^ 1 ^ r) & 0x10) != 0 {
					f |= AF;
				}
				if r == 0 {
					f |= ZF;
				}
				if (r & 0x8000_0000) != 0 {
					f |= SF;
				}
				if r == 0x7FFF_FFFF {
					f |= OF;
				}
				f
			}
		}
	}
}

// ---------------------------------------------------------------------------
// 5. SmcPageTracker (protect_db / on_guest_write)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
struct TrackedBlock {
	start_eip: u32,
	end_eip: u32,
	pages: Vec<u32>,
}

/// Tracks 4 KiB guest pages holding compiled dynamic blocks so guest writes
/// invalidate only the affected blocks on dirty code pages.
#[derive(Default, Debug)]
pub struct SmcPageTracker {
	page_blocks: HashMap<u32, Vec<DynaBlockId>>,
	blocks: HashMap<DynaBlockId, TrackedBlock>,
	invalidations: u64,
}

impl SmcPageTracker {
	/// Create an empty SMC page tracker.
	pub fn new() -> Self {
		Self::default()
	}

	/// Protect all 4 KiB pages covered by `[start_eip, end_eip)` for `block_id`.
	pub fn protect_db(&mut self, block_id: DynaBlockId, start_eip: u32, end_eip: u32) {
		if self.blocks.contains_key(&block_id) {
			self.unprotect_db(block_id);
		}
		let pages = covered_pages(start_eip, end_eip);
		for &page in &pages {
			let list = self.page_blocks.entry(page).or_default();
			if !list.contains(&block_id) {
				list.push(block_id);
			}
		}
		self.blocks.insert(
			block_id,
			TrackedBlock {
				start_eip,
				end_eip,
				pages,
			},
		);
	}

	/// Remove `block_id` from all protected pages it occupies.
	pub fn unprotect_db(&mut self, block_id: DynaBlockId) -> bool {
		let Some(meta) = self.blocks.remove(&block_id) else {
			return false;
		};
		for page in meta.pages {
			if let Some(list) = self.page_blocks.get_mut(&page) {
				list.retain(|&id| id != block_id);
				if list.is_empty() {
					self.page_blocks.remove(&page);
				}
			}
		}
		true
	}

	/// True if the 4 KiB page containing `addr` currently holds compiled code.
	#[inline]
	pub fn is_page_protected(&self, addr: u32) -> bool {
		self.page_blocks.contains_key(&(addr & !PAGE_MASK))
	}

	/// Slice of compiled block IDs residing on the 4 KiB page containing `addr`.
	pub fn blocks_on_page(&self, addr: u32) -> &[DynaBlockId] {
		self.page_blocks
			.get(&(addr & !PAGE_MASK))
			.map(Vec::as_slice)
			.unwrap_or(&[])
	}

	/// Handle a guest memory write to `[write_addr, write_addr + write_len)`.
	///
	/// Invalidates only the compiled blocks residing on touched protected code pages,
	/// evicts them from `jump_table` (and optionally from `shadow_stack`), and returns
	/// the list of invalidated block IDs.
	pub fn on_guest_write(
		&mut self,
		write_addr: u32,
		write_len: u32,
		jump_table: &mut JumpTable,
		mut shadow_stack: Option<&mut CallRetShadowStack>,
	) -> Vec<DynaBlockId> {
		let len = write_len.max(1);
		let write_end = write_addr.saturating_add(len);
		let touched_pages = covered_pages(write_addr, write_end);

		let mut affected = Vec::new();
		for page in touched_pages {
			if let Some(ids) = self.page_blocks.get(&page) {
				for &id in ids {
					if !affected.contains(&id) {
						affected.push(id);
					}
				}
			}
		}

		for &block_id in &affected {
			if let Some(meta) = self.blocks.remove(&block_id) {
				for page in meta.pages {
					if let Some(list) = self.page_blocks.get_mut(&page) {
						list.retain(|&id| id != block_id);
						if list.is_empty() {
							self.page_blocks.remove(&page);
						}
					}
				}
				jump_table.remove(meta.start_eip);
				if let Some(ss) = shadow_stack.as_deref_mut() {
					ss.invalidate_block(block_id);
				}
				self.invalidations += 1;
				let _ = meta.end_eip;
			}
		}

		affected
	}

	/// Number of 4 KiB pages currently marked as protected code pages.
	#[inline]
	pub fn protected_page_count(&self) -> usize {
		self.page_blocks.len()
	}

	/// Number of currently tracked dynamic blocks.
	#[inline]
	pub fn tracked_block_count(&self) -> usize {
		self.blocks.len()
	}

	/// Total block invalidations triggered by guest writes.
	#[inline]
	pub fn total_invalidations(&self) -> u64 {
		self.invalidations
	}
}

fn covered_pages(start: u32, end: u32) -> Vec<u32> {
	let first_page = start & !PAGE_MASK;
	let last_addr = if end > start { end - 1 } else { start };
	let last_page = last_addr & !PAGE_MASK;
	let mut pages = Vec::new();
	let mut page = first_page;
	loop {
		pages.push(page);
		if page == last_page {
			break;
		}
		match page.checked_add(PAGE_SIZE as u32) {
			Some(next) => page = next,
			None => break,
		}
	}
	pages
}

// ---------------------------------------------------------------------------
// 6. WrappedLibBridge (bridge.c Native Thunk Marshaler)
// ---------------------------------------------------------------------------

/// Magic prefix bytes for Box86 bridge stubs (`INT3`, `'S'`, `'C'`).
pub const BRIDGE_MAGIC: [u8; 3] = [0xCC, b'S', b'C'];

/// Fixed stride in guest address space between allocated bridge stubs.
pub const BRIDGE_STUB_STRIDE: u32 = 16;

/// Calling convention for a bridged Win32 / C library function.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CallConv {
	/// Callee pops stack arguments (`WINAPI` / `kernel32`, `user32`, `gdi32`, `winmm`, `ws2_32`).
	Stdcall,
	/// Caller pops stack arguments (`msvcrt.dll` C runtime).
	Cdecl,
}

/// Supported Win32 wrapped libraries.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum WrappedLibrary {
	Kernel32,
	User32,
	Gdi32,
	Msvcrt,
	Winmm,
	Ws2_32,
}

impl WrappedLibrary {
	/// Parse a DLL name (case-insensitive, with or without `.dll` suffix).
	pub fn from_dll_name(name: &str) -> Option<Self> {
		let lower = name.trim().to_ascii_lowercase();
		let stem = lower.strip_suffix(".dll").unwrap_or(&lower);
		match stem {
			"kernel32" => Some(Self::Kernel32),
			"user32" => Some(Self::User32),
			"gdi32" => Some(Self::Gdi32),
			"msvcrt" => Some(Self::Msvcrt),
			"winmm" => Some(Self::Winmm),
			"ws2_32" => Some(Self::Ws2_32),
			_ => None,
		}
	}

	/// Canonical lowercase DLL filename.
	pub const fn dll_name(self) -> &'static str {
		match self {
			Self::Kernel32 => "kernel32.dll",
			Self::User32 => "user32.dll",
			Self::Gdi32 => "gdi32.dll",
			Self::Msvcrt => "msvcrt.dll",
			Self::Winmm => "winmm.dll",
			Self::Ws2_32 => "ws2_32.dll",
		}
	}

	/// Default x86 calling convention for exports from this DLL.
	pub const fn default_call_conv(self) -> CallConv {
		match self {
			Self::Msvcrt => CallConv::Cdecl,
			Self::Kernel32
			| Self::User32
			| Self::Gdi32
			| Self::Winmm
			| Self::Ws2_32 => CallConv::Stdcall,
		}
	}
}

/// Compact Box86 wrapper type code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BridgeType {
	Void,
	I8,
	U8,
	I16,
	U16,
	I32,
	U32,
	I64,
	U64,
	Ptr,
	F32,
	F64,
}

impl BridgeType {
	fn from_code(ch: char) -> Option<Self> {
		match ch {
			'v' => Some(Self::Void),
			'c' => Some(Self::I8),
			'C' => Some(Self::U8),
			'w' => Some(Self::I16),
			'W' => Some(Self::U16),
			'i' => Some(Self::I32),
			'u' => Some(Self::U32),
			'I' => Some(Self::I64),
			'U' => Some(Self::U64),
			'p' => Some(Self::Ptr),
			'f' => Some(Self::F32),
			'd' => Some(Self::F64),
			_ => None,
		}
	}

	/// Number of 32-bit stack slots occupied by an argument of this type on x86.
	pub const fn stack_slots(self) -> usize {
		match self {
			Self::Void => 0,
			Self::I8 | Self::U8 | Self::I16 | Self::U16 | Self::I32 | Self::U32 | Self::Ptr | Self::F32 => 1,
			Self::I64 | Self::U64 | Self::F64 => 2,
		}
	}
}

/// Errors produced by signature parsing or bridge dispatch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BridgeError {
	InvalidSignature(String),
	UnknownThunk(u32),
	InsufficientArgs { expected_slots: usize, provided_slots: usize },
	DuplicateSymbol { library: WrappedLibrary, symbol: String },
}

impl fmt::Display for BridgeError {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		match self {
			Self::InvalidSignature(s) => write!(f, "invalid Box86 bridge signature: {s}"),
			Self::UnknownThunk(id) => write!(f, "unknown bridge thunk id: {id}"),
			Self::InsufficientArgs {
				expected_slots,
				provided_slots,
			} => write!(
				f,
				"insufficient guest stack args: expected {expected_slots} slots, got {provided_slots}"
			),
			Self::DuplicateSymbol { library, symbol } => {
				write!(f, "duplicate bridge symbol {}!{}", library.dll_name(), symbol)
			}
		}
	}
}

impl std::error::Error for BridgeError {}

/// Parsed Box86 compact function signature (for example `vFp`, `iFpp`, `uFpuu`, `pFpip`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BridgeSignature {
	pub raw: String,
	pub ret: BridgeType,
	pub args: Vec<BridgeType>,
	arg_stack_slots: usize,
}

impl BridgeSignature {
	/// Parse a Box86 signature string of the form `<ret>F<args...>`.
	pub fn parse(sig: &str) -> Result<Self, BridgeError> {
		let mut chars = sig.chars();
		let ret_ch = chars
			.next()
			.ok_or_else(|| BridgeError::InvalidSignature(sig.to_string()))?;
		let ret = BridgeType::from_code(ret_ch)
			.ok_or_else(|| BridgeError::InvalidSignature(sig.to_string()))?;
		let sep = chars
			.next()
			.ok_or_else(|| BridgeError::InvalidSignature(sig.to_string()))?;
		if sep != 'F' {
			return Err(BridgeError::InvalidSignature(sig.to_string()));
		}

		let mut args = Vec::new();
		let mut arg_stack_slots = 0usize;
		for ch in chars {
			let ty = BridgeType::from_code(ch)
				.ok_or_else(|| BridgeError::InvalidSignature(sig.to_string()))?;
			if ty == BridgeType::Void {
				return Err(BridgeError::InvalidSignature(sig.to_string()));
			}
			arg_stack_slots += ty.stack_slots();
			args.push(ty);
		}

		Ok(Self {
			raw: sig.to_string(),
			ret,
			args,
			arg_stack_slots,
		})
	}

	/// Number of 32-bit guest stack slots consumed by arguments.
	#[inline]
	pub fn arg_stack_slots(&self) -> usize {
		self.arg_stack_slots
	}

	/// Number of bytes consumed by arguments on the 32-bit guest stack.
	#[inline]
	pub fn arg_stack_bytes(&self) -> u32 {
		(self.arg_stack_slots * 4) as u32
	}
}

/// Deterministic guest stub record (`0xCC, b'S', b'C', thunk_id_le`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BridgeStub {
	pub thunk_id: u32,
	pub guest_addr: u32,
	pub bytes: [u8; 8],
	pub library: WrappedLibrary,
	pub symbol: String,
	pub signature: BridgeSignature,
	pub call_conv: CallConv,
}

impl BridgeStub {
	/// Decode a `thunk_id` from a guest bridge stub byte slice starting with `0xCC, b'S', b'C'`.
	pub fn decode_thunk_id(bytes: &[u8]) -> Option<u32> {
		if bytes.len() < 7 || bytes[..3] != BRIDGE_MAGIC {
			return None;
		}
		Some(u32::from_le_bytes([bytes[3], bytes[4], bytes[5], bytes[6]]))
	}
}

/// Result returned from [`WrappedLibBridge::dispatch_bridge`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BridgeDispatchResult {
	/// Low 32 bits of the return value (guest `EAX`).
	pub eax: u32,
	/// High 32 bits of a 64-bit return value (guest `EDX`).
	pub edx: u32,
	/// Number of argument bytes to pop from guest `ESP` (`stdcall` > 0, `cdecl` == 0).
	pub stack_pop_bytes: u32,
	/// Calling convention used by the dispatched thunk.
	pub call_conv: CallConv,
}

/// Native Rust thunk handler receiving 32-bit guest stack argument slots.
pub type BridgeHandler = Box<dyn Fn(&[u32]) -> u64 + Send + Sync>;

struct RegisteredThunk {
	stub: BridgeStub,
	handler: BridgeHandler,
	call_count: u64,
}

/// Native Win32/C library thunk bridge modelled on Box86 `src/wrapped/bridge.c`.
pub struct WrappedLibBridge {
	base_addr: u32,
	thunks: Vec<RegisteredThunk>,
	by_symbol: HashMap<(WrappedLibrary, String), u32>,
}

impl WrappedLibBridge {
	/// Create an empty bridge whose stubs are allocated deterministically from `base_addr`.
	pub fn new(base_addr: u32) -> Self {
		Self {
			base_addr,
			thunks: Vec::new(),
			by_symbol: HashMap::new(),
		}
	}

	/// Create a bridge pre-populated with baseline handlers across all six wrapped Win32 DLLs.
	pub fn with_default_win32_thunks(base_addr: u32) -> Self {
		let mut bridge = Self::new(base_addr);

		let _ = bridge.register_thunk(
			WrappedLibrary::Kernel32,
			"GetLastError",
			"uF",
			None,
			Box::new(|_| 0),
		);
		let _ = bridge.register_thunk(
			WrappedLibrary::Kernel32,
			"SetLastError",
			"vFu",
			None,
			Box::new(|_| 0),
		);
		let _ = bridge.register_thunk(
			WrappedLibrary::User32,
			"GetSystemMetrics",
			"iFi",
			None,
			Box::new(|args| match args[0] {
				0 => 1024, // SM_CXSCREEN
				1 => 768,  // SM_CYSCREEN
				_ => 0,
			}),
		);
		let _ = bridge.register_thunk(
			WrappedLibrary::Gdi32,
			"GetStockObject",
			"pFi",
			None,
			Box::new(|args| 0x8000_0000u64 | (args[0] as u64 & 0xFF)),
		);
		let _ = bridge.register_thunk(
			WrappedLibrary::Msvcrt,
			"abs",
			"iFi",
			None,
			Box::new(|args| (args[0] as i32).wrapping_abs() as u32 as u64),
		);
		let _ = bridge.register_thunk(
			WrappedLibrary::Winmm,
			"timeGetTime",
			"uF",
			None,
			Box::new(|_| 1000),
		);
		let _ = bridge.register_thunk(
			WrappedLibrary::Ws2_32,
			"WSAGetLastError",
			"iF",
			None,
			Box::new(|_| 0),
		);

		bridge
	}

	/// Register a native Rust handler and allocate a deterministic guest bridge stub.
	pub fn register_thunk(
		&mut self,
		library: WrappedLibrary,
		symbol: impl Into<String>,
		sig: &str,
		call_conv: Option<CallConv>,
		handler: BridgeHandler,
	) -> Result<BridgeStub, BridgeError> {
		let symbol = symbol.into();
		let key = (library, symbol.clone());
		if self.by_symbol.contains_key(&key) {
			return Err(BridgeError::DuplicateSymbol { library, symbol });
		}

		let signature = BridgeSignature::parse(sig)?;
		let call_conv = call_conv.unwrap_or_else(|| library.default_call_conv());
		let thunk_id = self.thunks.len() as u32;
		let guest_addr = self.base_addr.wrapping_add(thunk_id.wrapping_mul(BRIDGE_STUB_STRIDE));
		let id_bytes = thunk_id.to_le_bytes();
		let bytes = [
			BRIDGE_MAGIC[0],
			BRIDGE_MAGIC[1],
			BRIDGE_MAGIC[2],
			id_bytes[0],
			id_bytes[1],
			id_bytes[2],
			id_bytes[3],
			0xC3, // RET fallback marker
		];

		let stub = BridgeStub {
			thunk_id,
			guest_addr,
			bytes,
			library,
			symbol,
			signature,
			call_conv,
		};

		self.by_symbol.insert(key, thunk_id);
		self.thunks.push(RegisteredThunk {
			stub: stub.clone(),
			handler,
			call_count: 0,
		});
		Ok(stub)
	}

	/// Look up a bridge stub by `thunk_id`.
	#[inline]
	pub fn lookup_by_id(&self, thunk_id: u32) -> Option<&BridgeStub> {
		self.thunks.get(thunk_id as usize).map(|entry| &entry.stub)
	}

	/// Look up a bridge stub by its allocated guest stub address.
	pub fn lookup_by_addr(&self, guest_addr: u32) -> Option<&BridgeStub> {
		let offset = guest_addr.checked_sub(self.base_addr)?;
		if offset % BRIDGE_STUB_STRIDE != 0 {
			return None;
		}
		self.lookup_by_id(offset / BRIDGE_STUB_STRIDE)
	}

	/// Look up a bridge stub by `(library, symbol)`.
	pub fn lookup_by_symbol(&self, library: WrappedLibrary, symbol: &str) -> Option<&BridgeStub> {
		let id = *self.by_symbol.get(&(library, symbol.to_string()))?;
		self.lookup_by_id(id)
	}

	/// Dispatch a guest IAT call to the native Rust handler registered for `thunk_id`.
	pub fn dispatch_bridge(
		&mut self,
		thunk_id: u32,
		guest_esp_args: &[u32],
	) -> Result<BridgeDispatchResult, BridgeError> {
		let entry = self
			.thunks
			.get_mut(thunk_id as usize)
			.ok_or(BridgeError::UnknownThunk(thunk_id))?;

		let expected_slots = entry.stub.signature.arg_stack_slots();
		if guest_esp_args.len() < expected_slots {
			return Err(BridgeError::InsufficientArgs {
				expected_slots,
				provided_slots: guest_esp_args.len(),
			});
		}

		let raw_ret = (entry.handler)(&guest_esp_args[..expected_slots]);
		entry.call_count += 1;

		let stack_pop_bytes = match entry.stub.call_conv {
			CallConv::Stdcall => entry.stub.signature.arg_stack_bytes(),
			CallConv::Cdecl => 0,
		};

		Ok(BridgeDispatchResult {
			eax: raw_ret as u32,
			edx: (raw_ret >> 32) as u32,
			stack_pop_bytes,
			call_conv: entry.stub.call_conv,
		})
	}

	/// Total number of calls dispatched through `thunk_id`.
	pub fn call_count(&self, thunk_id: u32) -> Option<u64> {
		self.thunks.get(thunk_id as usize).map(|e| e.call_count)
	}

	/// Total number of registered thunks.
	#[inline]
	pub fn len(&self) -> usize {
		self.thunks.len()
	}

	/// True when no thunks are registered.
	#[inline]
	pub fn is_empty(&self) -> bool {
		self.thunks.is_empty()
	}
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
	use super::*;
	use eflags_bit::{AF, CF, OF, PF, RESERVED1, SF, ZF};

	// --- Box86Config tests ---

	#[test]
	fn config_defaults_match_box86() {
		let cfg = Box86Config::default();
		assert!(cfg.dynarec);
		assert_eq!(cfg.bigblock, 1);
		assert_eq!(cfg.strongmem, 0);
		assert!(cfg.callret);
		assert!(cfg.fastnan);
		assert!(cfg.fastround);
		assert_eq!(cfg.safeflags, 1);
		assert_eq!(cfg.log_level, 0);
	}

	#[test]
	fn config_parses_box86_and_vibeos_overrides() {
		let mut env = HashMap::new();
		env.insert("BOX86_DYNAREC", "0");
		env.insert("VIBEOS_BOX86_DYNAREC", "1");
		env.insert("BOX86_DYNAREC_BIGBLOCK", "9"); // clamps to 3
		env.insert("VIBEOS_BOX86_DYNAREC_STRONGMEM", "2");
		env.insert("BOX86_DYNAREC_CALLRET", "false");
		env.insert("BOX86_DYNAREC_FASTNAN", "0");
		env.insert("BOX86_DYNAREC_FASTROUND", "off");
		env.insert("VIBEOS_BOX86_DYNAREC_SAFEFLAGS", "5"); // clamps to 2
		env.insert("BOX86_LOG", "2");

		let cfg = Box86Config::from_lookup(|k| env.get(k).map(|v| (*v).to_string()));
		assert!(cfg.dynarec);
		assert_eq!(cfg.bigblock, 3);
		assert_eq!(cfg.strongmem, 2);
		assert!(!cfg.callret);
		assert!(!cfg.fastnan);
		assert!(!cfg.fastround);
		assert_eq!(cfg.safeflags, 2);
		assert_eq!(cfg.log_level, 2);
	}

	// --- JumpTable tests ---

	#[test]
	fn jump_table_o1_lookup_insert_and_page_invalidation() {
		let mut jt = JumpTable::new();
		assert!(jt.is_empty());
		assert_eq!(jt.allocated_pages(), 0);

		let b1 = DynaBlockEntry {
			block_id: 1,
			start_eip: 0x0040_1000,
			end_eip: 0x0040_1020,
			version: 1,
		};
		let b2 = DynaBlockEntry {
			block_id: 2,
			start_eip: 0x0040_1080,
			end_eip: 0x0040_10A0,
			version: 1,
		};
		let b3 = DynaBlockEntry {
			block_id: 3,
			start_eip: 0x0040_2000,
			end_eip: 0x0040_2040,
			version: 1,
		};

		assert_eq!(jt.insert(b1), None);
		assert_eq!(jt.insert(b2), None);
		assert_eq!(jt.insert(b3), None);
		assert_eq!(jt.len(), 3);
		assert_eq!(jt.allocated_pages(), 2);

		assert_eq!(jt.lookup(0x0040_1000), Some(b1));
		assert_eq!(jt.lookup(0x0040_1080), Some(b2));
		assert_eq!(jt.lookup(0x0040_2000), Some(b3));
		assert_eq!(jt.lookup(0x0040_1004), None);

		// Invalidating page 0x0040_1000 drops b1 and b2, leaving b3 untouched.
		let removed = jt.invalidate_page(0x0040_1055);
		assert_eq!(removed, 2);
		assert_eq!(jt.len(), 1);
		assert_eq!(jt.allocated_pages(), 1);
		assert_eq!(jt.lookup(0x0040_1000), None);
		assert_eq!(jt.lookup(0x0040_1080), None);
		assert_eq!(jt.lookup(0x0040_2000), Some(b3));

		// Removing the last entry on page 0x0040_2000 frees that L2 page.
		assert_eq!(jt.remove(0x0040_2000), Some(b3));
		assert!(jt.is_empty());
		assert_eq!(jt.allocated_pages(), 0);
	}

	// --- CallRetShadowStack tests ---

	#[test]
	fn callret_shadow_stack_hit_miss_and_wraparound() {
		let mut ss = CallRetShadowStack::new();
		assert_eq!(ss.pop_predict(0x401000), None);
		assert_eq!(ss.misses(), 1);

		ss.push(0x401010, 10);
		ss.push(0x401020, 20);
		assert_eq!(ss.depth(), 2);
		assert_eq!(ss.pop_predict(0x401020), Some(20));
		assert_eq!(ss.pop_predict(0x401099), None); // mismatch
		assert_eq!(ss.hits(), 1);
		assert_eq!(ss.misses(), 2);
		assert_eq!(ss.depth(), 0);

		// Push 70 entries to verify 64-entry circular wraparound.
		for i in 0..70u32 {
			ss.push(0x500000 + i * 4, 100 + i);
		}
		assert_eq!(ss.depth(), SHADOW_STACK_SIZE);
		assert_eq!(ss.overflows(), 6);

		// The newest 64 entries (i = 69 down to 6) must hit in LIFO order.
		for i in (6..70u32).rev() {
			assert_eq!(ss.pop_predict(0x500000 + i * 4), Some(100 + i));
		}
		assert_eq!(ss.depth(), 0);
		// Entries 0..6 were overwritten, so popping again misses.
		assert_eq!(ss.pop_predict(0x500000 + 5 * 4), None);
		assert_eq!(ss.hits(), 65);
		assert_eq!(ss.misses(), 3);
	}

	#[test]
	fn callret_invalidation_prevents_stale_block_prediction() {
		let mut ss = CallRetShadowStack::new();
		ss.push(0x401100, 42);
		ss.invalidate_block(42);
		assert_eq!(ss.pop_predict(0x401100), None);
		assert_eq!(ss.misses(), 1);
	}

	// --- LazyEflags tests ---

	#[test]
	fn lazy_eflags_add_widths_carry_overflow_aux_parity() {
		let mut lf = LazyEflags::default();

		// Add8: 0x7F + 0x01 = 0x80 -> OF=1, SF=1, AF=1, CF=0, ZF=0, PF=0 (1 bit set = odd)
		lf.set_deferred(DeferredFlagOp::Add8, 0x80, 0x7F, 0x01);
		assert_eq!(lf.read_eflags(), RESERVED1 | OF | SF | AF);
		assert!(lf.cond_o());
		assert!(lf.cond_s());
		assert!(!lf.cond_c());
		assert!(!lf.cond_z());
		assert!(!lf.cond_p());
		assert!(!lf.cond_l()); // SF == OF (both true)

		// Add8: 0xFF + 0x01 = 0x00 -> CF=1, AF=1, ZF=1, PF=1 (0 bits = even), SF=0, OF=0
		lf.set_deferred(DeferredFlagOp::Add8, 0x00, 0xFF, 0x01);
		assert_eq!(lf.read_eflags(), RESERVED1 | CF | AF | ZF | PF);
		assert!(lf.cond_c());
		assert!(lf.cond_z());
		assert!(lf.cond_be());

		// Add16: 0x7FFF + 0x0001 = 0x8000 -> OF=1, SF=1, AF=1, PF=1 (low byte 0x00)
		lf.set_deferred(DeferredFlagOp::Add16, 0x8000, 0x7FFF, 0x0001);
		assert_eq!(lf.read_eflags(), RESERVED1 | OF | SF | AF | PF);

		// Add32: 0xFFFF_FFFF + 0x0000_0001 = 0 -> CF=1, AF=1, ZF=1, PF=1
		lf.set_deferred(DeferredFlagOp::Add32, 0, 0xFFFF_FFFF, 1);
		assert_eq!(lf.read_eflags(), RESERVED1 | CF | AF | ZF | PF);

		// Add32: 0x8000_0000 + 0x8000_0000 = 0 -> CF=1, OF=1, ZF=1, PF=1
		lf.set_deferred(DeferredFlagOp::Add32, 0, 0x8000_0000, 0x8000_0000);
		assert_eq!(lf.read_eflags(), RESERVED1 | CF | OF | ZF | PF);
	}

	#[test]
	fn lazy_eflags_sub_widths_borrow_overflow_and_signed_conditions() {
		let mut lf = LazyEflags::default();

		// Sub8: 0x00 - 0x01 = 0xFF -> CF=1, AF=1, SF=1, PF=1 (8 bits = even), OF=0, ZF=0
		lf.set_deferred(DeferredFlagOp::Sub8, 0xFF, 0x00, 0x01);
		assert_eq!(lf.read_eflags(), RESERVED1 | CF | AF | SF | PF);
		assert!(lf.cond_l());  // SF=1 != OF=0 -> 0 < 1 signed
		assert!(lf.cond_le());
		assert!(lf.cond_be()); // CF=1 -> 0 <= 1 unsigned

		// Sub8: 0x80 (-128) - 0x01 = 0x7F (+127) -> OF=1, AF=1, SF=0, CF=0, ZF=0, PF=0 (7 bits = odd)
		lf.set_deferred(DeferredFlagOp::Sub8, 0x7F, 0x80, 0x01);
		assert_eq!(lf.read_eflags(), RESERVED1 | OF | AF);
		assert!(lf.cond_l()); // SF=0 != OF=1 -> -128 < 1 signed

		// Sub16: 0x1000 - 0x1000 = 0 -> ZF=1, PF=1
		lf.set_deferred(DeferredFlagOp::Sub16, 0, 0x1000, 0x1000);
		assert_eq!(lf.read_eflags(), RESERVED1 | ZF | PF);
		assert!(lf.cond_z());
		assert!(lf.cond_le());
		assert!(!lf.cond_l());
		assert!(lf.cond_be());

		// Sub32: 5 - 10 = -5 (0xFFFF_FFFB) -> CF=1, AF=1, SF=1, PF=0 (0xFB has 7 ones = odd)
		lf.set_deferred(DeferredFlagOp::Sub32, 5u32.wrapping_sub(10), 5, 10);
		assert_eq!(lf.read_eflags(), RESERVED1 | CF | AF | SF);
		assert!(lf.cond_c());
		assert!(lf.cond_l());
	}

	#[test]
	fn lazy_eflags_logic_ops_clear_cf_of_af() {
		let mut lf = LazyEflags::new(CF | OF | AF);

		// Xor32: x ^ x = 0 -> ZF=1, PF=1, CF=0, OF=0, AF=0, SF=0
		lf.set_deferred(DeferredFlagOp::Xor32, 0, 0x1234_5678, 0x1234_5678);
		assert_eq!(lf.read_eflags(), RESERVED1 | ZF | PF);

		// And8: 0x81 & 0xFF = 0x81 -> SF=1, PF=1 (2 ones = even)
		lf.set_deferred(DeferredFlagOp::And8, 0x81, 0x81, 0xFF);
		assert_eq!(lf.read_eflags(), RESERVED1 | SF | PF);

		// Or16: 0x8001 | 0x0002 = 0x8003 -> SF=1, PF=1 (low byte 0x03 has 2 ones = even)
		lf.set_deferred(DeferredFlagOp::Or16, 0x8003, 0x8001, 0x0002);
		assert_eq!(lf.read_eflags(), RESERVED1 | SF | PF);

		// And32: 0x0000_0007 & 0x0000_0007 = 7 -> PF=0 (3 ones = odd), ZF=0, SF=0
		lf.set_deferred(DeferredFlagOp::And32, 7, 7, 7);
		assert_eq!(lf.read_eflags(), RESERVED1);
	}

	#[test]
	fn lazy_eflags_shifts_and_inc_dec_preserve_cf() {
		let mut lf = LazyEflags::default();

		// Shl32: 0x8000_0000 << 1 = 0 -> CF=1, OF=1 (MSB(0) ^ CF(1) = 1), ZF=1, PF=1
		lf.set_deferred(DeferredFlagOp::Shl32, 0, 0x8000_0000, 1);
		assert_eq!(lf.read_eflags(), RESERVED1 | CF | OF | ZF | PF);

		// Shl32 by 0 must not alter flags.
		lf.set_deferred(DeferredFlagOp::Shl32, 0x1234, 0x1234, 0);
		assert_eq!(lf.read_eflags(), RESERVED1 | CF | OF | ZF | PF);

		// Shr32: 0x8000_0001 >> 1 = 0x4000_0000 -> CF=1, OF=1 (old MSB=1), PF=1 (low byte 0x00)
		lf.set_deferred(DeferredFlagOp::Shr32, 0x4000_0000, 0x8000_0001, 1);
		assert_eq!(lf.read_eflags(), RESERVED1 | CF | OF | PF);

		// Inc32 after an op with CF=1 must preserve CF=1!
		// 0x7FFF_FFFF + 1 = 0x8000_0000 -> CF=1 (preserved), OF=1, SF=1, AF=1, PF=1 (low byte 0x00)
		lf.set_deferred(DeferredFlagOp::Inc32, 0x8000_0000, 0x7FFF_FFFF, 1);
		assert_eq!(lf.read_eflags(), RESERVED1 | CF | OF | SF | AF | PF);

		// Clear CF via Xor32, then Dec32: 0x8000_0000 - 1 = 0x7FFF_FFFF
		// -> CF=0 (preserved), OF=1, AF=1, PF=1 (low byte 0xFF has 8 ones = even), SF=0
		lf.set_deferred(DeferredFlagOp::Xor32, 0, 1, 1);
		lf.set_deferred(DeferredFlagOp::Dec32, 0x7FFF_FFFF, 0x8000_0000, 1);
		assert_eq!(lf.read_eflags(), RESERVED1 | OF | AF | PF);

		// Materialize folds into stored eflags and clears deferred op.
		let materialized = lf.materialize();
		assert_eq!(materialized, RESERVED1 | OF | AF | PF);
		assert_eq!(lf.deferred_op(), DeferredFlagOp::None);
		assert_eq!(lf.read_eflags(), materialized);
	}

	// --- SmcPageTracker tests ---

	#[test]
	fn smc_page_tracker_invalidates_only_affected_blocks() {
		let mut jt = JumpTable::new();
		let mut ss = CallRetShadowStack::new();
		let mut smc = SmcPageTracker::new();

		let b1 = DynaBlockEntry {
			block_id: 1,
			start_eip: 0x0040_1000,
			end_eip: 0x0040_1040,
			version: 1,
		};
		// Block 2 spans the boundary from page 0x0040_1000 into page 0x0040_2000.
		let b2 = DynaBlockEntry {
			block_id: 2,
			start_eip: 0x0040_1FF0,
			end_eip: 0x0040_2020,
			version: 1,
		};
		// Block 3 lives exclusively on page 0x0040_3000.
		let b3 = DynaBlockEntry {
			block_id: 3,
			start_eip: 0x0040_3000,
			end_eip: 0x0040_3050,
			version: 1,
		};

		for b in [b1, b2, b3] {
			jt.insert(b);
			smc.protect_db(b.block_id, b.start_eip, b.end_eip);
		}
		ss.push(0x0040_3000, 3);
		ss.push(0x0040_1000, 1);

		assert_eq!(smc.protected_page_count(), 3);
		assert_eq!(smc.tracked_block_count(), 3);
		assert!(smc.is_page_protected(0x0040_1000));
		assert!(smc.is_page_protected(0x0040_2000));
		assert!(smc.is_page_protected(0x0040_3000));

		// Writing to an unprotected data page invalidates nothing.
		let none = smc.on_guest_write(0x0050_0000, 4, &mut jt, Some(&mut ss));
		assert!(none.is_empty());
		assert_eq!(jt.len(), 3);

		// Writing to page 0x0040_1000 invalidates b1 and b2 (including b2's registration on 0x0040_2000),
		// while b3 on page 0x0040_3000 stays valid!
		let evicted = smc.on_guest_write(0x0040_1010, 4, &mut jt, Some(&mut ss));
		assert_eq!(evicted, vec![1, 2]);
		assert_eq!(smc.total_invalidations(), 2);
		assert!(!smc.is_page_protected(0x0040_1000));
		assert!(!smc.is_page_protected(0x0040_2000));
		assert!(smc.is_page_protected(0x0040_3000));
		assert_eq!(jt.lookup(0x0040_1000), None);
		assert_eq!(jt.lookup(0x0040_1FF0), None);
		assert_eq!(jt.lookup(0x0040_3000), Some(b3));

		// Shadow stack entry for evicted block 1 misses, while block 3 still hits.
		assert_eq!(ss.pop_predict(0x0040_1000), None);
		assert_eq!(ss.pop_predict(0x0040_3000), Some(3));
	}

	// --- WrappedLibBridge tests ---

	#[test]
	fn bridge_signature_parser_handles_box86_codes() {
		let s1 = BridgeSignature::parse("vFp").unwrap();
		assert_eq!(s1.ret, BridgeType::Void);
		assert_eq!(s1.args, vec![BridgeType::Ptr]);
		assert_eq!(s1.arg_stack_bytes(), 4);

		let s2 = BridgeSignature::parse("iFpiu").unwrap();
		assert_eq!(s2.ret, BridgeType::I32);
		assert_eq!(s2.args, vec![BridgeType::Ptr, BridgeType::I32, BridgeType::U32]);
		assert_eq!(s2.arg_stack_bytes(), 12);

		let s3 = BridgeSignature::parse("uF").unwrap();
		assert_eq!(s3.ret, BridgeType::U32);
		assert!(s3.args.is_empty());
		assert_eq!(s3.arg_stack_bytes(), 0);

		let s4 = BridgeSignature::parse("IFpd").unwrap();
		assert_eq!(s4.ret, BridgeType::I64);
		assert_eq!(s4.arg_stack_slots(), 3); // ptr(1) + f64(2)
		assert_eq!(s4.arg_stack_bytes(), 12);

		assert!(BridgeSignature::parse("vXp").is_err());
		assert!(BridgeSignature::parse("iFv").is_err());
		assert!(BridgeSignature::parse("").is_err());
	}

	#[test]
	fn bridge_allocates_deterministic_stubs_and_dispatches_stdcall_vs_cdecl() {
		let mut bridge = WrappedLibBridge::with_default_win32_thunks(0x7E00_0000);
		assert_eq!(bridge.len(), 7);

		// Register custom stdcall handler (kernel32.dll) and cdecl handler (msvcrt.dll).
		let add_std = bridge
			.register_thunk(
				WrappedLibrary::Kernel32,
				"TestAddStd",
				"uFpuu",
				None,
				Box::new(|args| (args[0] + args[1] + args[2]) as u64),
			)
			.unwrap();
		assert_eq!(add_std.call_conv, CallConv::Stdcall);
		assert_eq!(&add_std.bytes[..3], &BRIDGE_MAGIC);
		assert_eq!(BridgeStub::decode_thunk_id(&add_std.bytes), Some(add_std.thunk_id));
		assert_eq!(bridge.lookup_by_addr(add_std.guest_addr), Some(&add_std));

		let mul_cdecl = bridge
			.register_thunk(
				WrappedLibrary::Msvcrt,
				"test_mul_cdecl",
				"iFii",
				None,
				Box::new(|args| ((args[0] as i32) * (args[1] as i32)) as u32 as u64),
			)
			.unwrap();
		assert_eq!(mul_cdecl.call_conv, CallConv::Cdecl);

		// Stdcall pops 3 * 4 = 12 bytes of arguments from guest ESP.
		let res_std = bridge
			.dispatch_bridge(add_std.thunk_id, &[10, 20, 30, 999])
			.unwrap();
		assert_eq!(res_std.eax, 60);
		assert_eq!(res_std.edx, 0);
		assert_eq!(res_std.stack_pop_bytes, 12);
		assert_eq!(res_std.call_conv, CallConv::Stdcall);

		// Cdecl pops 0 bytes (caller cleans stack).
		let res_cdecl = bridge
			.dispatch_bridge(mul_cdecl.thunk_id, &[7, 6])
			.unwrap();
		assert_eq!(res_cdecl.eax, 42);
		assert_eq!(res_cdecl.stack_pop_bytes, 0);
		assert_eq!(res_cdecl.call_conv, CallConv::Cdecl);

		// Baseline Win32 thunks across user32, gdi32, msvcrt, winmm, ws2_32 work out of the box.
		let sm_id = bridge
			.lookup_by_symbol(WrappedLibrary::User32, "GetSystemMetrics")
			.unwrap()
			.thunk_id;
		let sm_res = bridge.dispatch_bridge(sm_id, &[0]).unwrap();
		assert_eq!(sm_res.eax, 1024);
		assert_eq!(sm_res.stack_pop_bytes, 4);

		let abs_id = bridge
			.lookup_by_symbol(WrappedLibrary::Msvcrt, "abs")
			.unwrap()
			.thunk_id;
		let abs_res = bridge.dispatch_bridge(abs_id, &[(-42i32) as u32]).unwrap();
		assert_eq!(abs_res.eax, 42);
		assert_eq!(abs_res.stack_pop_bytes, 0);

		// Insufficient stack arguments returns an explicit error.
		let err = bridge.dispatch_bridge(add_std.thunk_id, &[1, 2]).unwrap_err();
		assert_eq!(
			err,
			BridgeError::InsufficientArgs {
				expected_slots: 3,
				provided_slots: 2,
			}
		);
	}
}
