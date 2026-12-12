//! x87 environment and state images: FNSTENV/FLDENV and FNSAVE/FRSTOR in their four
//! layouts (16 or 32-bit operand size, real or protected mode), FXSAVE/FXRSTOR in the
//! 32 and 64-bit formats, and the XSAVE family for the x87, SSE and AVX components in the
//! standard and compacted forms (CPUID leaf 0xD sizes 576 and 832).

use iced_x86::{MemorySize, Mnemonic, Register};

use super::{gp0, mxcsr_mask, unimplemented, FpCtx, Fpu, Reg};
use crate::system::{CR4_OSFXSR, FLAG_VM};
use crate::{Fault, Mode};

fn mode_real(x: &mut impl FpCtx) -> bool {
	let cpu = x.cpu();
	!cpu.sys.protected() || cpu.rflags & FLAG_VM != 0
}

/// FNSTENV, FLDENV, FNSAVE, FRSTOR.
pub fn env<C: FpCtx>(x: &mut C) -> Result<(), Fault> {
	use Mnemonic::*;
	let m = x.instruction().mnemonic();
	let ms = x.instruction().memory_size();
	let big = matches!(ms, MemorySize::FpuEnv28 | MemorySize::FpuState108);
	let full = matches!(m, Fnsave | Fsave | Frstor);
	let real = mode_real(x);
	let elen = if big { 28 } else { 14 };
	let total = elen + if full { 80 } else { 0 };
	let a = x.mem_address(total as u64)?;
	let mut b = [0u8; 108];
	if matches!(m, Fldenv | Frstor) {
		x.read_bytes_at(a, &mut b[..total])?;
		let rd16 = |o: usize| u16::from_le_bytes([b[o], b[o + 1]]);
		let rd32 = |o: usize| u32::from_le_bytes(b[o..o + 4].try_into().unwrap());
		let f = &mut x.cpu().fpu;
		let (cw, sw, tw) = if big { (rd16(0), rd16(4), rd16(8)) } else { (rd16(0), rd16(2), rd16(4)) };
		if full {
			for i in 0..8 {
				let o = elen + i * 10;
				let r = Reg { m: u64::from_le_bytes(b[o..o + 8].try_into().unwrap()), se: u16::from_le_bytes([b[o + 8], b[o + 9]]) };
				let p = ((sw >> 11) as usize + i) & 7;
				f.st[p] = r;
			}
		}
		// reserved control word bits read back as on FLDCW, and ES and B summarize the loaded
		// exceptions against the loaded masks
		f.cw = (cw & 0x1F3F) | 0x40;
		let es = if sw & !cw & 0x3F != 0 { 0x8080 } else { 0 };
		f.sw = (sw & !0x3800 & !0x8080) | es;
		f.top = ((sw >> 11) & 7) as u8;
		f.set_full_tag(tw);
		match (big, real) {
			(true, false) => {
				f.fip = rd32(12) as u64;
				f.fcs = rd16(16);
				f.fop = rd16(18) & 0x7FF;
				f.fdp = rd32(20) as u64;
				f.fds = rd16(24);
			}
			(true, true) => {
				f.fip = (rd16(12) as u64) | (((rd32(16) >> 12) as u64 & 0xFFFF) << 16);
				f.fop = rd16(16) & 0x7FF;
				f.fdp = (rd16(20) as u64) | (((rd32(24) >> 12) as u64 & 0xFFFF) << 16);
				f.fcs = 0;
				f.fds = 0;
			}
			(false, false) => {
				f.fip = rd16(6) as u64;
				f.fcs = rd16(8);
				f.fdp = rd16(10) as u64;
				f.fds = rd16(12);
			}
			(false, true) => {
				f.fip = rd16(6) as u64 | (((rd16(8) >> 12) as u64) << 16);
				f.fop = rd16(8) & 0x7FF;
				f.fdp = rd16(10) as u64 | (((rd16(12) >> 12) as u64) << 16);
				f.fcs = 0;
				f.fds = 0;
			}
		}
		return Ok(());
	}
	let f = x.cpu().fpu.clone();
	let (fip, fdp) = if real { (((f.fcs as u64) << 4).wrapping_add(f.fip), ((f.fds as u64) << 4).wrapping_add(f.fdp)) } else { (f.fip, f.fdp) };
	let mut w16 = |o: usize, v: u16| b[o..o + 2].copy_from_slice(&v.to_le_bytes());
	if big {
		w16(0, f.cw);
		w16(2, 0xFFFF);
		w16(4, f.status());
		w16(6, 0xFFFF);
		w16(8, f.full_tag());
		w16(10, 0xFFFF);
		if real {
			w16(12, fip as u16);
			let hi = (((fip >> 16) as u32 & 0xFFFF) << 12) | f.fop as u32;
			b[16..20].copy_from_slice(&hi.to_le_bytes());
			b[20..22].copy_from_slice(&(fdp as u16).to_le_bytes());
			let hi = ((fdp >> 16) as u32 & 0xFFFF) << 12;
			b[24..28].copy_from_slice(&hi.to_le_bytes());
		} else {
			b[12..16].copy_from_slice(&(fip as u32).to_le_bytes());
			b[16..18].copy_from_slice(&f.fcs.to_le_bytes());
			b[18..20].copy_from_slice(&(f.fop & 0x7FF).to_le_bytes());
			b[20..24].copy_from_slice(&(fdp as u32).to_le_bytes());
			b[24..26].copy_from_slice(&f.fds.to_le_bytes());
			b[26..28].copy_from_slice(&0xFFFFu16.to_le_bytes());
		}
	} else {
		w16(0, f.cw);
		w16(2, f.status());
		w16(4, f.full_tag());
		if real {
			w16(6, fip as u16);
			w16(8, ((((fip >> 16) & 0xF) as u16) << 12) | (f.fop & 0x7FF));
			w16(10, fdp as u16);
			w16(12, (((fdp >> 16) & 0xF) as u16) << 12);
		} else {
			w16(6, fip as u16);
			w16(8, f.fcs);
			w16(10, fdp as u16);
			w16(12, f.fds);
		}
	}
	if full {
		for i in 0..8 {
			let r = f.get(i);
			let o = elen + i * 10;
			b[o..o + 8].copy_from_slice(&r.m.to_le_bytes());
			b[o + 8..o + 10].copy_from_slice(&r.se.to_le_bytes());
		}
	}
	x.write_bytes_at(a, &b[..total])?;
	let f = &mut x.cpu().fpu;
	if full {
		f.init();
	} else {
		f.cw |= 0x3F;
	}
	Ok(())
}

/// The legacy (FXSAVE) region: x87 part, MXCSR and XMM registers.
fn fx_image(f: &Fpu, wide: bool, nxmm: usize, sse: bool, mxmask: u32) -> [u8; 512] {
	let mut b = [0u8; 512];
	b[0..2].copy_from_slice(&f.cw.to_le_bytes());
	b[2..4].copy_from_slice(&f.status().to_le_bytes());
	b[4] = f.abridged_tag();
	b[6..8].copy_from_slice(&(f.fop & 0x7FF).to_le_bytes());
	if wide {
		b[8..16].copy_from_slice(&f.fip.to_le_bytes());
		b[16..24].copy_from_slice(&f.fdp.to_le_bytes());
	} else {
		b[8..12].copy_from_slice(&(f.fip as u32).to_le_bytes());
		b[12..14].copy_from_slice(&f.fcs.to_le_bytes());
		b[16..20].copy_from_slice(&(f.fdp as u32).to_le_bytes());
		b[20..22].copy_from_slice(&f.fds.to_le_bytes());
	}
	if sse {
		b[24..28].copy_from_slice(&f.mxcsr.to_le_bytes());
		b[28..32].copy_from_slice(&mxmask.to_le_bytes());
	}
	for i in 0..8 {
		let r = f.get(i);
		let o = 32 + i * 16;
		b[o..o + 8].copy_from_slice(&r.m.to_le_bytes());
		b[o + 8..o + 10].copy_from_slice(&r.se.to_le_bytes());
	}
	if sse {
		for r in 0..nxmm {
			b[160 + r * 16..176 + r * 16].copy_from_slice(&f.xmm[r].to_le_bytes());
		}
	}
	b
}

fn load_x87(f: &mut Fpu, b: &[u8], wide: bool) {
	let rd16 = |o: usize| u16::from_le_bytes([b[o], b[o + 1]]);
	let sw = rd16(2);
	f.cw = rd16(0) | 0x40;
	f.sw = sw & !0x3800;
	f.top = ((sw >> 11) & 7) as u8;
	f.fop = rd16(6) & 0x7FF;
	if wide {
		f.fip = u64::from_le_bytes(b[8..16].try_into().unwrap());
		f.fdp = u64::from_le_bytes(b[16..24].try_into().unwrap());
		f.fcs = 0;
		f.fds = 0;
	} else {
		f.fip = u32::from_le_bytes(b[8..12].try_into().unwrap()) as u64;
		f.fcs = rd16(12);
		f.fdp = u32::from_le_bytes(b[16..20].try_into().unwrap()) as u64;
		f.fds = rd16(20);
	}
	for i in 0..8 {
		let o = 32 + i * 16;
		let p = (f.top as usize + i) & 7;
		f.st[p] = Reg { m: u64::from_le_bytes(b[o..o + 8].try_into().unwrap()), se: u16::from_le_bytes([b[o + 8], b[o + 9]]) };
	}
	f.set_abridged_tag(b[4]);
}

fn load_xmm(f: &mut Fpu, b: &[u8], nxmm: usize) {
	for r in 0..nxmm {
		f.xmm[r] = u128::from_le_bytes(b[160 + r * 16..176 + r * 16].try_into().unwrap());
	}
}

fn init_x87(f: &mut Fpu) {
	f.init();
	f.st = [Reg::default(); 8];
}

pub fn exec<C: FpCtx>(x: &mut C) -> Result<(), Fault> {
	use Mnemonic::*;
	let m = x.instruction().mnemonic();
	let is64 = x.cpu().mode == Mode::Bits64;
	let nxmm = if is64 { 16 } else { 8 };
	let wide = matches!(m, Fxsave64 | Fxrstor64 | Xsave64 | Xrstor64 | Xsaveopt64 | Xsavec64 | Xsaves64 | Xrstors64);
	match m {
		Fxsave | Fxsave64 | Fxrstor | Fxrstor64 => {
			let a = x.mem_address(512)?;
			if a & 15 != 0 {
				return Err(gp0(x));
			}
			let sse = x.cpu().sys.cr4 & CR4_OSFXSR != 0;
			if matches!(m, Fxsave | Fxsave64) {
				let mxmask = mxcsr_mask(x.cpu());
				let img = fx_image(&x.cpu().fpu, wide, nxmm, sse, mxmask);
				// the reserved bytes after the last XMM register are left as they were
				return x.write_bytes_at(a, &img[..160 + nxmm * 16]);
			}
			let mut b = [0u8; 512];
			x.read_bytes_at(a, &mut b)?;
			let mx = u32::from_le_bytes(b[24..28].try_into().unwrap());
			if sse && mx & !mxcsr_mask(x.cpu()) != 0 {
				return Err(gp0(x));
			}
			let f = &mut x.cpu().fpu;
			load_x87(f, &b, wide);
			if sse {
				f.mxcsr = mx;
				load_xmm(f, &b, nxmm);
			}
			Ok(())
		}
		Xsave | Xsave64 | Xsaveopt | Xsaveopt64 | Xsavec | Xsavec64 | Xsaves | Xsaves64 => {
			let supervisor = matches!(m, Xsaves | Xsaves64);
			if supervisor && need_cpl0(x) {
				return Err(gp0(x));
			}
			let compact = matches!(m, Xsavec | Xsavec64 | Xsaves | Xsaves64);
			let rfbm = rfbm(x, supervisor);
			let size = if rfbm & 4 != 0 { 832 } else { 576 };
			let a = x.mem_address(size)?;
			if a & 63 != 0 {
				return Err(gp0(x));
			}
			let mut b = [0u8; 832];
			x.read_bytes_at(a, &mut b[..size as usize])?;
			let f = x.cpu().fpu.clone();
			let img = fx_image(&f, wide, nxmm, true, mxcsr_mask(x.cpu()));
			if rfbm & 1 != 0 {
				b[..24].copy_from_slice(&img[..24]);
				b[32..160].copy_from_slice(&img[32..160]);
			}
			let mxcsr_saved = if compact { rfbm & 2 != 0 } else { rfbm & 6 != 0 };
			if mxcsr_saved {
				b[24..32].copy_from_slice(&img[24..32]);
			}
			if rfbm & 2 != 0 {
				b[160..160 + nxmm * 16].copy_from_slice(&img[160..160 + nxmm * 16]);
			}
			if rfbm & 4 != 0 {
				for r in 0..nxmm {
					b[576 + r * 16..592 + r * 16].copy_from_slice(&f.ymmh[r].to_le_bytes());
				}
			}
			// every saved component counts as in use, which XINUSE allows
			let old_bv = u64::from_le_bytes(b[512..520].try_into().unwrap());
			if compact {
				b[512..576].fill(0);
				b[512..520].copy_from_slice(&(rfbm & 7).to_le_bytes());
				b[520..528].copy_from_slice(&((1u64 << 63) | rfbm).to_le_bytes());
			} else {
				let bv = (old_bv & !rfbm) | (rfbm & 7);
				b[512..520].copy_from_slice(&bv.to_le_bytes());
			}
			x.write_bytes_at(a, &b[..size as usize])
		}
		Xrstor | Xrstor64 | Xrstors | Xrstors64 => {
			let supervisor = matches!(m, Xrstors | Xrstors64);
			if supervisor && need_cpl0(x) {
				return Err(gp0(x));
			}
			let rfbm = rfbm(x, supervisor);
			let a = x.mem_address(576)?;
			if a & 63 != 0 {
				return Err(gp0(x));
			}
			let mut b = [0u8; 832];
			x.read_bytes_at(a, &mut b[..576])?;
			let bv = u64::from_le_bytes(b[512..520].try_into().unwrap());
			let comp = u64::from_le_bytes(b[520..528].try_into().unwrap());
			let compact = comp >> 63 != 0;
			let xcr0 = x.cpu().sys.xcr0;
			let rest_zero = b[528..576].iter().all(|&v| v == 0);
			let bad = if compact {
				!rest_zero || bv & !comp & !(1 << 63) != 0 || comp & !(1 << 63) & !(xcr0 | xss(x)) != 0
			} else {
				supervisor || comp != 0 || b[528..536].iter().any(|&v| v != 0) || bv & !xcr0 != 0
			};
			if bad {
				return Err(gp0(x));
			}
			let avx = rfbm & 4 != 0 && bv & 4 != 0 && (!compact || comp & 4 != 0);
			if avx {
				let mut hi = [0u8; 256];
				x.read_bytes_at(a + 576, &mut hi)?;
				b[576..832].copy_from_slice(&hi);
			}
			let mx = u32::from_le_bytes(b[24..28].try_into().unwrap());
			let load_mx = if compact { rfbm & 2 != 0 && bv & 2 != 0 } else { rfbm & 6 != 0 };
			if load_mx && mx & !mxcsr_mask(x.cpu()) != 0 {
				return Err(gp0(x));
			}
			let f = &mut x.cpu().fpu;
			if rfbm & 1 != 0 {
				if bv & 1 != 0 {
					load_x87(f, &b, wide);
				} else {
					init_x87(f);
				}
			}
			if rfbm & 2 != 0 {
				if bv & 2 != 0 {
					load_xmm(f, &b, nxmm);
				} else {
					f.xmm[..nxmm].fill(0);
				}
			}
			if load_mx {
				f.mxcsr = mx;
			} else if compact && rfbm & 2 != 0 {
				f.mxcsr = 0x1F80;
			}
			if rfbm & 4 != 0 {
				for r in 0..nxmm {
					f.ymmh[r] = if avx { u128::from_le_bytes(b[576 + r * 16..592 + r * 16].try_into().unwrap()) } else { 0 };
				}
			}
			Ok(())
		}
		_ => Err(unimplemented()),
	}
}

fn need_cpl0(x: &mut impl FpCtx) -> bool {
	let cpu = x.cpu();
	cpu.sys.protected() && (cpu.rflags & FLAG_VM != 0 || cpu.sys.cpl != 0)
}

fn xss(x: &mut impl FpCtx) -> u64 {
	x.cpu().sys.msrs.get(&0xDA0).copied().unwrap_or(0)
}

/// Requested-feature bitmap: EDX:EAX masked by XCR0 (and IA32_XSS for the supervisor forms),
/// limited to the components this CPU has.
fn rfbm(x: &mut impl FpCtx, supervisor: bool) -> u64 {
	let mask = x.register_get(Register::EAX) | (x.register_get(Register::EDX) << 32);
	let en = x.cpu().sys.xcr0 | if supervisor { xss(x) } else { 0 };
	mask & en & 7
}
