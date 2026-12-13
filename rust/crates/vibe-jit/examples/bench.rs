//! Micro benchmarks: two 64-bit guest loops run by vibe-jit (with and without block linking
//! and in-function loops) and, with `--features vibe-cpu`, by the vibe-cpu interpreter.
//!
//! cargo run -p vibe-jit --release --example bench [--features vibe-cpu] -- [scale=1]
//!
//! sumxor:  add rax,rcx / xor rbx,rax / dec rcx / jnz        (100M iterations, 400M insns)
//! memcpy:  mov eax,[rsi] / mov [rdi],eax / add rsi,4 / add rdi,4 / dec rcx / jnz
//!          (16M iterations over 64 MiB, 96M insns)
//! calls:   call f / dec rcx / jnz, f: add rax,rcx / ret   (20M iterations, 100M insns;
//!          linked exits, RET through the dispatcher)

use std::time::Instant;

use vibe_jit::{Exit, Jit, JitState, MemoryModel, Options};

const MEM: usize = 160 << 20;

struct Prog {
	name: &'static str,
	code: Vec<u8>,
	insns: u64,
}

fn progs(scale: u64) -> Vec<Prog> {
	let n1 = 100_000_000 / scale;
	let mut sumxor = vec![0x48, 0xC7, 0xC1];
	sumxor.extend_from_slice(&(n1 as u32).to_le_bytes());
	sumxor.extend_from_slice(&[0x48, 0x01, 0xC8, 0x48, 0x31, 0xC3, 0x48, 0xFF, 0xC9, 0x75, 0xF5, 0x0F, 0x0B]);
	let n2 = 16_777_216 / scale;
	let mut memcpy = vec![0x48, 0xC7, 0xC6, 0x00, 0x00, 0x01, 0x00, 0x48, 0xC7, 0xC7, 0x00, 0x00, 0x00, 0x05, 0x48, 0xC7, 0xC1];
	memcpy.extend_from_slice(&(n2 as u32).to_le_bytes());
	memcpy.extend_from_slice(&[0x8B, 0x06, 0x89, 0x07, 0x48, 0x83, 0xC6, 0x04, 0x48, 0x83, 0xC7, 0x04, 0x48, 0xFF, 0xC9, 0x75, 0xEF, 0x0F, 0x0B]);
	let n3 = 20_000_000 / scale;
	// 0: mov rsp,0x9000000 / 7: mov rcx,n3 / 14: call 24 / 19: dec rcx / 22: jnz 14 / 24: ...
	let mut calls = vec![0x48, 0xC7, 0xC4, 0x00, 0x00, 0x00, 0x09, 0x48, 0xC7, 0xC1];
	calls.extend_from_slice(&(n3 as u32).to_le_bytes());
	// 14: E8 rel32 -> 26 (next 19): rel = 7
	calls.extend_from_slice(&[0xE8, 0x07, 0x00, 0x00, 0x00]);
	// 19: dec rcx / 22: jnz 14 (next 24): rel = -10
	calls.extend_from_slice(&[0x48, 0xFF, 0xC9, 0x75, 0xF6]);
	// 24: ud2 / 26: add rax,rcx / 29: ret
	calls.extend_from_slice(&[0x0F, 0x0B, 0x48, 0x01, 0xC8, 0xC3]);

	// polycalls: 3 distinct call sites to the same helper f (exercises RAS vs 1-entry IC thrashing)
	//  0: mov rsp,0x9000000 / 7: mov rcx,n4 / 14: call f / 19: call f / 24: call f / 29: dec rcx / 32: jnz 14 / 34: ud2 / 36 (f): add rax,rcx / ret
	let n4 = 5_000_000 / scale;
	let mut polycalls = vec![0x48, 0xC7, 0xC4, 0x00, 0x00, 0x00, 0x09, 0x48, 0xC7, 0xC1];
	polycalls.extend_from_slice(&(n4 as u32).to_le_bytes());
	polycalls.extend_from_slice(&[
		0xE8, 17, 0, 0, 0, // 14: call 36 (next 19)
		0xE8, 12, 0, 0, 0, // 19: call 36 (next 24)
		0xE8, 7, 0, 0, 0, // 24: call 36 (next 29)
		0x48, 0xFF, 0xC9, // 29: dec rcx
		0x75, 0xEC, // 32: jnz 14 (next 34, rel = -20)
		0x0F, 0x0B, // 34: ud2
		0x48, 0x01, 0xC8, 0xC3, // 36: add rax, rcx; ret
	]);

	// shlmul: hot hash/mix loop with dead flags on SHL, IMUL, SHR, INC before XOR/DEC/JNZ
	let n5 = 50_000_000 / scale;
	let mut shlmul = vec![
		0x48, 0xC7, 0xC0, 0x01, 0x00, 0x00, 0x00, // mov rax, 1
		0x48, 0xC7, 0xC2, 0xB3, 0x01, 0x00, 0x01, // mov rdx, 0x010001B3
		0x48, 0xC7, 0xC1,
	];
	shlmul.extend_from_slice(&(n5 as u32).to_le_bytes());
	let ls = shlmul.len();
	shlmul.extend_from_slice(&[
		0x48, 0xC1, 0xE0, 0x03, // shl rax, 3
		0x48, 0x0F, 0xAF, 0xC2, // imul rax, rdx
		0x48, 0xD1, 0xE8, // shr rax, 1
		0x48, 0xFF, 0xC3, // inc rbx
		0x48, 0x31, 0xD8, // xor rax, rbx
		0x48, 0xFF, 0xC9, // dec rcx
	]);
	let rel = (ls as i64 - (shlmul.len() as i64 + 2)) as i8;
	shlmul.extend_from_slice(&[0x75, rel as u8, 0x0F, 0x0B]);

	// wcslen: repeated UTF-16 REPNE SCASW over 4096 wchars (8 KiB)
	let n6 = 50_000 / scale;
	let mut wcslen = vec![
		0x48, 0xC7, 0xC3, // mov rbx, n6
	];
	wcslen.extend_from_slice(&(n6 as u32).to_le_bytes());
	let ws = wcslen.len();
	wcslen.extend_from_slice(&[
		0x48, 0xC7, 0xC7, 0x00, 0x00, 0x01, 0x00, // mov rdi, 0x10000
		0x48, 0xC7, 0xC1, 0x00, 0x10, 0x00, 0x00, // mov rcx, 4096
		0x31, 0xC0, // xor eax, eax
		0xF2, 0x66, 0xAF, // repne scasw
		0x48, 0xFF, 0xCB, // dec rbx
	]);
	let wrel = (ws as i64 - (wcslen.len() as i64 + 2)) as i8;
	wcslen.extend_from_slice(&[0x75, wrel as u8, 0x0F, 0x0B]);

	// branchloop: multi-block loop with an internal conditional branch (test rcx, 1; jz skip; add rax, rcx; skip: xor rbx, rax; dec rcx; jnz loop)
	let n7 = 50_000_000 / scale;
	let mut branchloop = vec![
		0x48, 0xC7, 0xC1, // mov rcx, n7
	];
	branchloop.extend_from_slice(&(n7 as u32).to_le_bytes());
	let bl_start = branchloop.len();
	branchloop.extend_from_slice(&[
		0x48, 0xF7, 0xC1, 0x01, 0x00, 0x00, 0x00, // test rcx, 1
		0x74, 0x03, // jz +3 (skip add rax, rcx)
		0x48, 0x01, 0xC8, // add rax, rcx
		0x48, 0x31, 0xC3, // xor rbx, rax
		0x48, 0xFF, 0xC9, // dec rcx
	]);
	let brel = (bl_start as i64 - (branchloop.len() as i64 + 2)) as i8;
	branchloop.extend_from_slice(&[0x75, brel as u8, 0x0F, 0x0B]);

	vec![
		Prog { name: "sumxor", code: sumxor, insns: 1 + 4 * n1 },
		Prog { name: "memcpy", code: memcpy, insns: 3 + 6 * n2 },
		Prog { name: "calls", code: calls, insns: 2 + 5 * n3 },
		Prog { name: "polycalls", code: polycalls, insns: 2 + 11 * n4 },
		Prog { name: "shlmul", code: shlmul, insns: 3 + 7 * n5 },
		Prog { name: "wcslen", code: wcslen, insns: 1 + 6 * n6 },
		// n7 iterations: 2 insns (test+jz) + 0.5*1 (add) + 3 insns (xor+dec+jnz) = 5.5 insns/iter
		Prog { name: "branchloop", code: branchloop, insns: 1 + 5 * n7 + (n7 / 2) },
	]
}

const CODE: u64 = 0x1000;

fn run_jit(p: &Prog, mem: &mut [u8], opts: Options) -> (f64, u64, vibe_jit::Stats) {
	mem[CODE as usize..CODE as usize + p.code.len()].copy_from_slice(&p.code);
	let mut jit = Jit::new(opts);
	let mut st = JitState::new(64);
	st.rip = CODE;
	st.mem_base = mem.as_mut_ptr();
	st.mem_size = mem.len() as u64;
	st.budget = i64::MAX / 2;
	let start_budget = st.budget;
	let t = Instant::now();
	let exit = jit.run(&mut st);
	let secs = t.elapsed().as_secs_f64();
	assert_eq!(exit, Exit::Fault(6), "{}: expected the closing UD2, got {exit:?} at {:#x}", p.name, st.rip);
	let retired = (start_budget - st.budget) as u64;
	(secs, retired, jit.stats)
}

#[cfg(feature = "vibe-cpu")]
fn run_interp(p: &Prog, mem: &mut [u8]) -> (f64, u64) {
	use vibe_cpu::{Bus, Cpu, Mode};
	struct Flat<'a>(&'a mut [u8]);
	impl Bus for Flat<'_> {
		fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
			let a = addr as usize;
			match self.0.get(a..a + buf.len()) {
				Some(s) => {
					buf.copy_from_slice(s);
					true
				}
				None => false,
			}
		}
		fn write(&mut self, addr: u64, data: &[u8]) -> bool {
			let a = addr as usize;
			match self.0.get_mut(a..a + data.len()) {
				Some(s) => {
					s.copy_from_slice(data);
					true
				}
				None => false,
			}
		}
	}
	mem[CODE as usize..CODE as usize + p.code.len()].copy_from_slice(&p.code);
	let mut cpu = Cpu::new(Mode::Bits64);
	cpu.rip = CODE;
	let mut bus = Flat(mem);
	let t = Instant::now();
	let mut n = 0u64;
	while cpu.step(&mut bus).is_ok() {
		n += 1;
	}
	(t.elapsed().as_secs_f64(), n)
}

fn main() {
	let scale: u64 = std::env::args().nth(1).and_then(|s| s.parse().ok()).unwrap_or(1);
	// filled, not zeroed: first-touch page faults would land on whichever run comes first
	let mut mem = vec![1u8; MEM];
	let base = Options { memory: MemoryModel::Flat, ..Options::default() };
	let configs = [
		("jit linked+loops", base),
		("jit linked, no loops", Options { loops: false, ..base }),
		("jit dispatcher only", Options { loops: false, link: false, ..base }),
	];
	for p in progs(scale) {
		println!("{} ({} guest instructions)", p.name, p.insns);
		for (label, opts) in configs {
			let (secs, retired, stats) = run_jit(&p, &mut mem, opts);
			assert_eq!(retired, p.insns, "{} {label}: retired count", p.name);
			println!(
				"  {label:<22} {:>8.1} MIPS  {:>7.3} s  blocks {} dispatches {} compile {:.2} ms",
				retired as f64 / secs / 1e6,
				secs,
				stats.blocks,
				stats.dispatches,
				stats.compile_ns as f64 / 1e6
			);
		}
		#[cfg(feature = "vibe-cpu")]
		{
			let (secs, n) = run_interp(&p, &mut mem);
			assert_eq!(n, p.insns, "{} interpreter: retired count", p.name);
			println!("  {:<22} {:>8.1} MIPS  {:>7.3} s", "vibe-cpu interpreter", n as f64 / secs / 1e6, secs);
		}
	}
}
