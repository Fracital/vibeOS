//! CPUID leaves, matching the vibeDOS machine (src/dos/cpuidMsr.ts) so a snapshot taken in
//! the browser resumes on the same feature set it detected at boot (Windows XP picks
//! SYSENTER and FXSAVE from these bits once and keeps them).

use crate::system::CR4_PAE;
use crate::Cpu;

const VENDOR: &[u8; 12] = b"GenuineIntel";
const BRAND: &str = "Intel(R) Core(TM) i7-10700K CPU @ 3.00GHz";
const FAMILY: u32 = 6;
const MODEL: u32 = 0xA5;
const STEPPING: u32 = 5;
const MAX_BASIC: u32 = 0x1F;
const MAX_EXT: u32 = 0x8000_0008;

fn pack(s: &[u8], off: usize) -> u32 {
	let mut b = [b' '; 4];
	for (i, x) in b.iter_mut().enumerate() {
		if let Some(&c) = s.get(off + i) {
			*x = c;
		} else {
			*x = 0;
		}
	}
	u32::from_le_bytes(b)
}

fn next_pow2(n: u32) -> u32 {
	n.max(1).next_power_of_two()
}

fn ceil_log2(n: u32) -> u32 {
	32 - (n.max(1) - 1).leading_zeros()
}

pub fn query(cpu: &Cpu, leaf: u32, sub: u32) -> [u32; 4] {
	let s = &cpu.sys;
	let count = s.cpu_count.max(1);
	let apic = s.apic_id;
	let threads_per_core = if count >= 2 && count % 2 == 0 { 2 } else { 1 };
	let cores = count.div_ceil(threads_per_core);
	match leaf {
		0 => [MAX_BASIC, pack(VENDOR, 0), pack(VENDOR, 8), pack(VENDOR, 4)],
		1 => {
			let sig = STEPPING | ((MODEL & 0xF) << 4) | (FAMILY << 8) | (((MODEL >> 4) & 0xF) << 16);
			let ebx = (apic << 24) | (next_pow2(count).min(255) << 16) | (8 << 8);
			let mut ecx: u32 = 1 | 2 | (1 << 9) | (1 << 12) | (1 << 13) | (1 << 17) | (1 << 19) | (1 << 20) | (1 << 22) | (1 << 23) | (1 << 25)
				| (1 << 26) | (1 << 28) | (1 << 29) | (1 << 30);
			if s.cr4 & (1 << 18) != 0 {
				ecx |= 1 << 27;
			}
			let edx: u32 = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4) | (1 << 5) | (1 << 6) | (1 << 7) | (1 << 8) | (1 << 9)
				| (1 << 11) | (1 << 12) | (1 << 13) | (1 << 14) | (1 << 15) | (1 << 16) | (1 << 17) | (1 << 19) | (1 << 23) | (1 << 24)
				| (1 << 25) | (1 << 26) | (1 << 28);
			let _ = CR4_PAE;
			[sig, ebx, ecx, edx]
		}
		2 => [0x7603_6301, 0x00F0_B5FF, 0, 0x00C3_0000],
		4 => {
			let max_cores = (next_pow2(cores) - 1) & 0x3F;
			let smt = (next_pow2(threads_per_core) - 1) & 0xFFF;
			let pkg = (next_pow2(count) - 1) & 0xFFF;
			match sub {
				0 => [1 | (1 << 5) | (1 << 8) | (smt << 14) | (max_cores << 26), 63 | (7 << 22), 63, 0],
				1 => [2 | (1 << 5) | (1 << 8) | (smt << 14) | (max_cores << 26), 63 | (7 << 22), 63, 0],
				2 => [3 | (2 << 5) | (1 << 8) | (smt << 14) | (max_cores << 26), 63 | (3 << 22), 1023, 0],
				3 => [3 | (3 << 5) | (1 << 8) | (pkg << 14) | (max_cores << 26), 63 | (15 << 22), 16383, 6],
				_ => [0; 4],
			}
		}
		6 => [4, 0, 0, 0],
		7 => {
			if sub != 0 {
				return [0; 4];
			}
			// Omit bit 20 (SMAP) until vibe-jit implements SMAP checks, so kernels do not set CR4.SMAP and fall back to the interpreter.
			let ebx = (1 << 0) | (1 << 1) | (1 << 3) | (1 << 5) | (1 << 7) | (1 << 8) | (1 << 9) | (1 << 10) | (1 << 18) | (1 << 19) | (1 << 23) | (1 << 29);
			[0, ebx, 1 << 22, (1 << 26) | (1 << 27) | (1 << 29) | (1u32 << 31)]
		}
		0xB | 0x1F => match sub {
			0 => [ceil_log2(threads_per_core), threads_per_core, 1 << 8, apic],
			1 => [ceil_log2(count), count, (2 << 8) | 1, apic],
			_ => [0, 0, sub & 0xFF, apic],
		},
		0xD => {
			let size = |m: u64| if m & 4 != 0 { 832 } else { 576 };
			match sub {
				0 => [7, size(s.xcr0), 832, 0],
				1 => [0xF, size(s.xcr0), 0, 0],
				2 => [256, 576, 0, 0],
				_ => [0; 4],
			}
		}
		0x15 => [2, 250, 24_000_000, 0],
		0x16 => [3000, 4800, 100, 0],
		0x8000_0000 => [MAX_EXT, 0, 0, 0],
		0x8000_0001 => [0, 0, 1 | (1 << 5) | (1 << 8), (1 << 11) | (1 << 20) | (1 << 26) | (1 << 27) | (1 << 29)],
		0x8000_0002..=0x8000_0004 => {
			let b = BRAND.as_bytes();
			let base = ((leaf - 0x8000_0002) * 16) as usize;
			[pack(b, base), pack(b, base + 4), pack(b, base + 8), pack(b, base + 12)]
		}
		0x8000_0006 => [0, 0, (256 << 16) | (4 << 12) | 64, 0],
		0x8000_0007 => [0, 0, 0, 0x100],
		0x8000_0008 => [40 | (48 << 8), 0, (count - 1) & 0xFF, 0],
		_ => [0; 4],
	}
}
