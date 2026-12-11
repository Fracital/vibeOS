//! Code discovery and the per-binary instruction census.
//!
//! Code is found by recursive descent from the places a loader or the OS enters a binary:
//! PE entry point, exports, TLS callbacks and .pdata function starts (high confidence), and
//! base relocations that point into executable sections (low confidence: a relocated
//! pointer into .text can be a string or a jump table, so a low-confidence trace that runs
//! into an invalid encoding is thrown away whole). NE: the entry table, CS:IP and internal
//! relocations. MZ and COM: CS:IP and direct far branches inside the load module.
//! Every distinct encoding is keyed by mode, iced-x86 Code, operand kind, address size and
//! the prefixes that change behavior (LOCK, REP/REPNE on string instructions, segment
//! overrides).

use std::collections::HashMap;

use iced_x86::{Code, Decoder, DecoderOptions, FlowControl, Instruction, Mnemonic, OpKind, Register};
use vibe_pe::ne::{NeEntryKind, NeImage, NeRelocTarget};
use vibe_pe::pe::PeImage;

/// Instructions decoded per binary; the largest system DLLs reach about 3M.
const MAX_INSNS: u64 = 8_000_000;
const MAX_TRACE: usize = 200_000;

pub const F_MEM: u8 = 1;
pub const F_ADDR_SHIFT: u8 = 1; // two bits: 0 none, 1 a16, 2 a32, 3 a64
pub const F_RIP: u8 = 8;
pub const F_LOCK: u8 = 16;
pub const F_REP: u8 = 32;
pub const F_REPNE: u8 = 64;
pub const F_SEG: u8 = 128;

#[derive(Clone, Copy)]
pub struct Site {
	pub sites: u32,
	/// Address of the first site: an RVA for PE, segment:offset packed as (seg << 16 | off)
	/// for NE, a load-module offset for MZ and COM.
	pub addr: u64,
	pub len: u8,
	pub bytes: [u8; 15],
}

#[derive(Default)]
pub struct FileCensus {
	pub mode_insns: [u64; 3],
	pub invalid: u64,
	pub dropped_traces: u64,
	pub truncated: bool,
	pub keys: HashMap<u32, Site>,
}

pub fn mode_index(bits: u32) -> u32 {
	match bits {
		16 => 0,
		32 => 1,
		_ => 2,
	}
}

pub fn key_parts(key: u32) -> (u32, u16, u8) {
	let mode = [16, 32, 64][((key >> 24) & 3) as usize];
	(mode, (key & 0xffff) as u16, ((key >> 16) & 0xff) as u8)
}

pub fn key_id(key: u32) -> String {
	let (mode, code, f) = key_parts(key);
	let code: Code = unsafe { std::mem::transmute::<u16, Code>(code) };
	let addr = match (f >> F_ADDR_SHIFT) & 3 {
		1 => "a16",
		2 => "a32",
		3 if f & F_RIP != 0 => "rip",
		3 => "a64",
		_ => "",
	};
	let mut flags = Vec::new();
	for (bit, name) in [(F_LOCK, "lock"), (F_REP, "rep"), (F_REPNE, "repne"), (F_SEG, "seg")] {
		if f & bit != 0 {
			flags.push(name);
		}
	}
	format!("{mode}|{code:?}|{}|{addr}|{}", if f & F_MEM != 0 { "m" } else { "r" }, flags.join(","))
}

fn is_string_op(m: Mnemonic) -> bool {
	use Mnemonic::*;
	matches!(m, Movsb | Movsw | Movsd | Movsq | Stosb | Stosw | Stosd | Stosq | Lodsb | Lodsw | Lodsd | Lodsq | Cmpsb | Cmpsw | Cmpsd | Cmpsq | Scasb | Scasw | Scasd | Scasq | Insb | Insw | Insd | Outsb | Outsw | Outsd)
}

/// Instructions that ASCII text and other data decode to in 32 and 64-bit code but that
/// flat-model compilers never emit: a trace that reaches one has left the code.
fn data_like(ins: &Instruction) -> bool {
	use Mnemonic::*;
	matches!(ins.mnemonic(), Bound | Arpl | Aaa | Aas | Daa | Das | Aam | Aad | Into | Salc | Les | Lds | Lss | Lfs | Lgs | Retf | Iret | Iretd | Iretq)
		|| matches!(ins.op0_kind(), OpKind::FarBranch16 | OpKind::FarBranch32)
		|| (matches!(ins.mnemonic(), Push | Pop) && matches!(ins.op0_register(), Register::ES | Register::CS | Register::SS | Register::DS))
}

/// Privileged or port instructions: real in drivers and the HAL (sure traces keep them),
/// but a low-confidence trace that hits one is data.
fn privileged(ins: &Instruction) -> bool {
	use Mnemonic::*;
	matches!(ins.mnemonic(), In | Out | Insb | Insw | Insd | Outsb | Outsw | Outsd | Hlt | Cli | Sti | Int | Int1 | Lgdt | Lidt | Lldt | Ltr | Clts | Invd | Wbinvd | Wrmsr | Rdmsr)
}

fn encoding_key(ins: &Instruction, mode: u32) -> u32 {
	let mut f = 0u8;
	let has_mem = (0..ins.op_count()).any(|i| matches!(ins.op_kind(i), OpKind::Memory));
	let string = is_string_op(ins.mnemonic());
	if has_mem {
		f |= F_MEM;
		let reg = if ins.memory_base() != Register::None { ins.memory_base() } else { ins.memory_index() };
		let a = if reg == Register::RIP || reg == Register::EIP {
			f |= F_RIP;
			3
		} else if reg == Register::None {
			mode_index(mode) as u8 + 1
		} else {
			match reg.size() {
				2 => 1,
				4 => 2,
				_ => 3,
			}
		};
		f |= a << F_ADDR_SHIFT;
	} else if string {
		// string instructions address through rSI/rDI with the address size of the prefix
		let a = (0..ins.op_count())
			.find_map(|i| match ins.op_kind(i) {
				OpKind::MemorySegSI | OpKind::MemorySegDI | OpKind::MemoryESDI => Some(1u8),
				OpKind::MemorySegESI | OpKind::MemorySegEDI | OpKind::MemoryESEDI => Some(2),
				OpKind::MemorySegRSI | OpKind::MemorySegRDI | OpKind::MemoryESRDI => Some(3),
				_ => None,
			})
			.unwrap_or(0);
		f |= F_MEM | (a << F_ADDR_SHIFT);
	}
	if ins.has_lock_prefix() {
		f |= F_LOCK;
	}
	if string && ins.has_rep_prefix() {
		f |= F_REP;
	}
	if string && ins.has_repne_prefix() {
		f |= F_REPNE;
	}
	if ins.segment_prefix() != Register::None {
		f |= F_SEG;
	}
	(mode_index(mode) << 24) | ((f as u32) << 16) | ins.code() as u32
}

/// One contiguous decodable range: linear address = `base` + offset into `bytes`.
struct Region<'a> {
	base: i64,
	bytes: &'a [u8],
	visited: Vec<u64>,
}

impl Region<'_> {
	fn contains(&self, lin: i64) -> bool {
		lin >= self.base && lin < self.base + self.bytes.len() as i64
	}
	fn seen(&mut self, lin: i64) -> bool {
		let o = (lin - self.base) as usize;
		let (w, b) = (o / 64, o % 64);
		let was = self.visited[w] & (1 << b) != 0;
		self.visited[w] |= 1 << b;
		was
	}
}

/// A place to start decoding: linear address, the segment base it runs under (so 16-bit
/// branches wrap at the segment), and whether the place is known to be code.
#[derive(Clone, Copy)]
struct Seed {
	lin: i64,
	seg: i64,
	sure: bool,
}

struct Walker<'a> {
	mode: u32,
	regions: Vec<Region<'a>>,
	work: Vec<Seed>,
	out: FileCensus,
	/// for NE: map linear back to seg:off for examples
	ne: bool,
}

impl<'a> Walker<'a> {
	fn new(mode: u32, ne: bool) -> Walker<'a> {
		Walker { mode, regions: Vec::new(), work: Vec::new(), out: FileCensus::default(), ne }
	}

	fn add_region(&mut self, base: i64, bytes: &'a [u8]) {
		if !bytes.is_empty() {
			self.regions.push(Region { base, bytes, visited: vec![0; bytes.len().div_ceil(64)] });
		}
	}

	fn region_of(&self, lin: i64) -> Option<usize> {
		self.regions.iter().position(|r| r.contains(lin))
	}

	fn seed(&mut self, lin: i64, seg: i64, sure: bool) {
		if self.region_of(lin).is_some() {
			self.work.push(Seed { lin, seg, sure });
		}
	}

	fn run(mut self) -> FileCensus {
		let mi = mode_index(self.mode) as usize;
		let opts = DecoderOptions::NONE;
		let ip_mask: u64 = match self.mode {
			16 => 0xffff,
			32 => 0xffff_ffff,
			_ => u64::MAX,
		};
		let mut trace: Vec<(u32, i64, Instruction)> = Vec::new();
		let mut targets: Vec<Seed> = Vec::new();
		let mut total: u64 = 0;
		while let Some(s) = self.work.pop() {
			if total >= MAX_INSNS {
				self.out.truncated = true;
				break;
			}
			trace.clear();
			targets.clear();
			let mut lin = s.lin;
			let mut bad = false;
			let mut marked: Vec<(usize, i64)> = Vec::new();
			loop {
				let Some(ri) = self.region_of(lin) else { break };
				if self.regions[ri].seen(lin) {
					break;
				}
				marked.push((ri, lin));
				let r = &self.regions[ri];
				let off = (lin - r.base) as usize;
				let ip = (lin - s.seg) as u64 & ip_mask;
				let mut d = Decoder::with_ip(self.mode, &r.bytes[off..], ip, opts);
				let ins = d.decode();
				if ins.is_invalid() || (self.mode != 16 && data_like(&ins)) || (self.mode != 16 && !s.sure && privileged(&ins)) {
					bad = true;
					break;
				}
				let next = lin + ins.len() as i64;
				let mut stop = false;
				let branch = |t: u64| s.seg + (t & ip_mask) as i64;
				match ins.flow_control() {
					FlowControl::Next | FlowControl::IndirectCall | FlowControl::XbeginXabortXend => {}
					FlowControl::ConditionalBranch => {
						if matches!(ins.op0_kind(), OpKind::NearBranch16 | OpKind::NearBranch32 | OpKind::NearBranch64) {
							targets.push(Seed { lin: branch(ins.near_branch_target()), seg: s.seg, sure: s.sure });
						}
					}
					FlowControl::Call | FlowControl::UnconditionalBranch => {
						match ins.op0_kind() {
							OpKind::NearBranch16 | OpKind::NearBranch32 | OpKind::NearBranch64 => {
								targets.push(Seed { lin: branch(ins.near_branch_target()), seg: s.seg, sure: s.sure })
							}
							// direct far branches are real targets only in DOS images, where the
							// selector is a paragraph relative to the load module
							OpKind::FarBranch16 | OpKind::FarBranch32 if self.mode == 16 && !self.ne => {
								let seg = ins.far_branch_selector() as i64 * 16;
								let off = if ins.op0_kind() == OpKind::FarBranch16 { ins.far_branch16() as i64 } else { ins.far_branch32() as i64 };
								targets.push(Seed { lin: seg + off, seg, sure: s.sure });
							}
							_ => {}
						}
						stop = ins.flow_control() == FlowControl::UnconditionalBranch;
					}
					FlowControl::Interrupt => stop = ins.mnemonic() == Mnemonic::Int3 || (ins.mnemonic() == Mnemonic::Int && ins.immediate8() == 0x20),
					FlowControl::Return | FlowControl::IndirectBranch | FlowControl::Exception => stop = true,
				}
				trace.push((encoding_key(&ins, self.mode), lin, ins));
				if stop || trace.len() >= MAX_TRACE {
					break;
				}
				lin = next;
			}
			if bad && !s.sure {
				// pointer into data: forget the trace and let a real path decode it later
				for (ri, l) in marked {
					let r = &mut self.regions[ri];
					let o = (l - r.base) as usize;
					r.visited[o / 64] &= !(1 << (o % 64));
				}
				self.out.dropped_traces += 1;
				continue;
			}
			if bad {
				self.out.invalid += 1;
			}
			total += trace.len() as u64;
			self.out.mode_insns[mi] += trace.len() as u64;
			for (k, l, ins) in &trace {
				let e = self.out.keys.entry(*k).or_insert_with(|| {
					let ri = self.regions.iter().position(|r| r.contains(*l)).unwrap();
					let r = &self.regions[ri];
					let o = (*l - r.base) as usize;
					let mut bytes = [0u8; 15];
					let n = ins.len().min(r.bytes.len() - o);
					bytes[..n].copy_from_slice(&r.bytes[o..o + n]);
					let addr = if self.ne { ((ri as u64 + 1) << 16) | o as u64 } else { *l as u64 };
					Site { sites: 0, addr, len: n as u8, bytes }
				});
				e.sites += 1;
			}
			self.work.extend(targets.drain(..).filter(|t| self.regions.iter().any(|r| r.contains(t.lin))));
		}
		self.out
	}
}

const EXEC: u32 = 0x2000_0000;
const CNT_CODE: u32 = 0x20;

/// None when the image is not x86 code (ARM64, IA-64, .NET-only images still have a stub).
pub fn census_pe(img: &PeImage<'_>) -> Option<FileCensus> {
	let mode = match img.coff.machine {
		0x14c => 32,
		0x8664 => 64,
		_ => return None,
	};
	let mut w = Walker::new(mode, false);
	for s in &img.sections {
		if s.characteristics & (EXEC | CNT_CODE) == 0 {
			continue;
		}
		let start = s.pointer_to_raw_data as usize;
		let mut len = s.size_of_raw_data as usize;
		if s.virtual_size != 0 {
			len = len.min(s.virtual_size as usize);
		}
		if let Some(b) = img.data.get(start..start.saturating_add(len).min(img.data.len())) {
			w.add_region(s.virtual_address as i64, b);
		}
	}
	if w.regions.is_empty() {
		return Some(FileCensus::default());
	}
	let ep = img.optional.address_of_entry_point;
	if ep != 0 {
		w.seed(ep as i64, 0, true);
	}
	if let Some(e) = &img.exports {
		for f in &e.functions {
			if f.forwarder.is_none() {
				w.seed(f.rva as i64, 0, true);
			}
		}
	}
	if let Some(t) = &img.tls {
		for cb in &t.callbacks {
			if let Some(r) = img.va_to_rva(*cb) {
				w.seed(r as i64, 0, true);
			}
		}
	}
	if let Some(x) = &img.exceptions {
		for f in &x.functions {
			w.seed(f.begin as i64, 0, true);
		}
	}
	for b in &img.relocations {
		for (kind, rva) in b.targets() {
			let va = match kind {
				3 => img.read_u32(rva).map(|v| v as u64),
				10 => img.read_u64(rva),
				_ => None,
			};
			if let Some(r) = va.and_then(|v| img.va_to_rva(v)) {
				w.seed(r as i64, 0, false);
			}
		}
	}
	// high-confidence seeds are popped last-in first-out; put the sure ones on top
	w.work.sort_by_key(|s| s.sure);
	Some(w.run())
}

pub fn census_ne(data: &[u8], img: &NeImage) -> FileCensus {
	let mut w = Walker::new(16, true);
	// each segment gets its own 64 KiB slot of linear space so near branches stay inside it
	let slot = |seg: u16| (seg as i64) << 16;
	let mut code = vec![false; img.segments.len() + 1];
	for s in &img.segments {
		if !s.is_data()
			&& let Some(b) = s.data(data)
		{
			w.add_region(slot(s.index), &b[..b.len().min(0x10000)]);
			code[s.index as usize] = true;
		}
	}
	let mut sure = Vec::new();
	let h = &img.header;
	if h.initial_cs != 0 {
		sure.push((h.initial_cs, h.initial_ip));
	}
	for e in &img.entries {
		if e.kind != NeEntryKind::Constant && e.segment != 0xfe {
			sure.push((e.segment as u16, e.offset));
		}
	}
	let mut loose = Vec::new();
	for s in &img.segments {
		for r in &s.relocations {
			if let NeRelocTarget::Internal { segment, offset } = r.target {
				if segment == 0xff {
					if let Some(e) = img.entries.iter().find(|e| e.ordinal == offset) {
						loose.push((e.segment as u16, e.offset));
					}
				} else {
					loose.push((segment as u16, offset));
				}
			}
		}
	}
	for (seg, off) in loose {
		if (seg as usize) < code.len() && code[seg as usize] {
			w.seed(slot(seg) + off as i64, slot(seg), false);
		}
	}
	for (seg, off) in sure {
		if (seg as usize) < code.len() && code[seg as usize] {
			w.seed(slot(seg) + off as i64, slot(seg), true);
		}
	}
	w.run()
}

/// DOS MZ: the load module starts at the header size; CS:IP is relative to it.
pub fn census_mz(data: &[u8], image_offset: u32, image_size: u32, cs: u16, ip: u16) -> FileCensus {
	let mut w = Walker::new(16, false);
	let start = image_offset as usize;
	let end = start.saturating_add(image_size as usize).min(data.len());
	if let Some(b) = data.get(start..end) {
		w.add_region(0, b);
	}
	let seg = (cs as i16 as i64) * 16;
	w.seed(seg + ip as i64, seg, true);
	w.run()
}

/// .COM: the file is loaded at offset 0x100 of its segment and entered there.
pub fn census_com(data: &[u8]) -> FileCensus {
	let mut w = Walker::new(16, false);
	w.add_region(0, &data[..data.len().min(0xff00)]);
	w.seed(0, -0x100, true);
	w.run()
}
