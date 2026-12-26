import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory, HLE_THUNK_BASE, STACK_TOP, TEB_ADDR } = await import('./memory.ts');
const { X86Cpu, REG, EFLAGS } = await import('./cpu.ts');

const CODE_BASE = 0x0040_1000;
const DATA_BASE = 0x0041_0000;

function u32le(v) {
	const u = v >>> 0;
	return [u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff];
}

function u16le(v) {
	const u = v & 0xffff;
	return [u & 0xff, (u >>> 8) & 0xff];
}

/**
 * Runs the exact same program on a pure-interpreter X86Cpu and a JIT-enabled
 * X86Cpu (hotThreshold=1), asserting bit-for-bit parity of all 8 GPRs, EFLAGS,
 * EIP, instructionCount, and data/stack memory.
 */
function assertJitParity({
	code,
	initRegs = {},
	initEflags = 0x0000_0202,
	initMem = [],
	maxSteps = 100_000,
	checkMemRanges = [],
}) {
	const memInterp = new GuestMemory(16, 32);
	const memJit = new GuestMemory(16, 32);
	const codeBytes = Uint8Array.from(code);
	memInterp.writeBytes(CODE_BASE, codeBytes);
	memJit.writeBytes(CODE_BASE, codeBytes);

	for (const { addr, bytes } of initMem) {
		const b = Uint8Array.from(bytes);
		memInterp.writeBytes(addr, b);
		memJit.writeBytes(addr, b);
	}

	const cpuInterp = new X86Cpu(memInterp);
	const cpuJit = new X86Cpu(memJit);
	cpuInterp.jitEnabled = false;
	cpuJit.jitEnabled = true;
	cpuJit.jit.hotThreshold = 1;

	for (const cpu of [cpuInterp, cpuJit]) {
		cpu.eip = CODE_BASE;
		cpu.eflags = initEflags;
		for (const [k, v] of Object.entries(initRegs)) {
			cpu.regs[Number(k)] = v >>> 0;
		}
	}

	// Run interpreter until INT3 (0xCC), HLE thunk, halted, or maxSteps.
	for (let i = 0; i < maxSteps && !cpuInterp.halted; i++) {
		const res = cpuInterp.step();
		if (res.kind !== 'ok') break;
	}

	// Run JIT burst + fallback step until INT3 / HLE / halted / maxSteps.
	let jitSteps = 0;
	while (jitSteps < maxSteps && !cpuJit.halted) {
		const ran = cpuJit.stepBurst(maxSteps - jitSteps);
		if (ran > 0) {
			jitSteps += ran;
			continue;
		}
		jitSteps++;
		const res = cpuJit.step();
		if (res.kind !== 'ok') break;
	}

	for (let r = 0; r < 8; r++) {
		assert.equal(
			cpuJit.regs[r] >>> 0,
			cpuInterp.regs[r] >>> 0,
			`GPR[${r}] mismatch: jit=0x${(cpuJit.regs[r] >>> 0).toString(16)} interp=0x${(cpuInterp.regs[r] >>> 0).toString(16)}`,
		);
	}
	assert.equal(
		cpuJit.eflags | 0,
		cpuInterp.eflags | 0,
		`EFLAGS mismatch: jit=0x${(cpuJit.eflags >>> 0).toString(16)} interp=0x${(cpuInterp.eflags >>> 0).toString(16)}`,
	);
	assert.equal(
		cpuJit.eip >>> 0,
		cpuInterp.eip >>> 0,
		`EIP mismatch: jit=0x${(cpuJit.eip >>> 0).toString(16)} interp=0x${(cpuInterp.eip >>> 0).toString(16)}`,
	);
	assert.equal(cpuJit.instructionCount, cpuInterp.instructionCount, 'instructionCount mismatch');

	for (const [addr, len] of checkMemRanges) {
		assert.deepEqual(
			memJit.readBytes(addr, len),
			memInterp.readBytes(addr, len),
			`Memory mismatch at 0x${addr.toString(16)}..+${len}`,
		);
	}

	assert.ok(cpuJit.jitStats.blocksCompiled > 0, 'Expected at least 1 JIT block compiled');
	assert.ok(cpuJit.jitStats.jitInsns > 0, 'Expected JIT instructions > 0');

	return { cpuInterp, cpuJit, memInterp, memJit };
}

test('x86Jit parity: 32/16/8-bit ALU ops, ADC/SBB, CMP, TEST, and exact EFLAGS', () => {
	// Test overflow, carry, borrow, parity, AF, ZF, SF across ADD/OR/ADC/SBB/AND/SUB/XOR/CMP/TEST.
	const code = [
		0xb8, ...u32le(0x7fff_ffff), // mov eax, 0x7fffffff
		0x83, 0xc0, 0x01,            // add eax, 1 -> 0x80000000 (OF=1, SF=1, AF=1, CF=0)
		0x9c,                        // pushfd (capture flags after add)
		0xbb, ...u32le(0xffff_ffff), // mov ebx, 0xffffffff
		0x83, 0xc3, 0x01,            // add ebx, 1 -> 0 (CF=1, ZF=1, PF=1, AF=1)
		0x9c,                        // pushfd
		0x11, 0xd8,                  // adc eax, ebx -> 0x80000001 (uses CF=1)
		0x9c,                        // pushfd
		0x2d, ...u32le(0x8000_0002), // sub eax, 0x80000002 -> 0xffffffff (CF=1, SF=1)
		0x9c,                        // pushfd
		0x19, 0xdb,                  // sbb ebx, ebx -> 0xffffffff (uses CF=1)
		0x9c,                        // pushfd
		0x31, 0xc3,                  // xor ebx, eax -> 0 (ZF=1, CF=0, OF=0)
		0x9c,                        // pushfd
		0x0c, 0x55,                  // or al, 0x55
		0x9c,                        // pushfd
		0x24, 0x0f,                  // and al, 0x0f
		0x9c,                        // pushfd
		0x80, 0xc4, 0x7f,            // add ah, 0x7f
		0x9c,                        // pushfd
		0x66, 0x05, ...u16le(0x8001),// add ax, 0x8001 (16-bit)
		0x9c,                        // pushfd
		0x85, 0xc0,                  // test eax, eax
		0x9c,                        // pushfd
		0xa8, 0x05,                  // test al, 0x05
		0x9c,                        // pushfd
		0x3d, ...u32le(0x1234_5678), // cmp eax, 0x12345678
		0xcc,                        // int3
	];

	assertJitParity({
		code,
		checkMemRanges: [[STACK_TOP - 64, 64]],
	});
});

test('x86Jit parity: INC/DEC CF preservation, NEG, NOT, MUL, IMUL, DIV, IDIV, CWDE, CDQ', () => {
	const code = [
		0xf9,                        // stc (CF=1)
		0xb8, ...u32le(0x7fff_ffff), // mov eax, 0x7fffffff
		0x40,                        // inc eax -> 0x80000000, OF=1, CF still 1!
		0x9c,                        // pushfd
		0x48,                        // dec eax -> 0x7fffffff, OF=1, CF still 1!
		0x9c,                        // pushfd
		0xf7, 0xd8,                  // neg eax -> -0x7fffffff, CF=1
		0x9c,                        // pushfd
		0xf7, 0xd0,                  // not eax (flags unchanged)
		0x9c,                        // pushfd
		0xb8, ...u32le(0x1234_5678), // mov eax, 0x12345678
		0xb9, ...u32le(0x0000_0100), // mov ecx, 0x100
		0xf7, 0xe1,                  // mul ecx -> EDX:EAX = 0x12 : 0x34567800, CF=OF=1
		0x9c,                        // pushfd
		0xb8, ...u32le(-123456),     // mov eax, -123456
		0x99,                        // cdq -> edx = -1
		0xb9, ...u32le(77),          // mov ecx, 77
		0xf7, 0xf9,                  // idiv ecx -> eax = -1603, edx = -25
		0x69, 0xd8, ...u32le(1000),  // imul ebx, eax, 1000
		0x9c,                        // pushfd
		0x6b, 0xf3, 0xfd,            // imul esi, ebx, -3
		0x9c,                        // pushfd
		0x0f, 0xaf, 0xf1,            // imul esi, ecx
		0x9c,                        // pushfd
		0xb8, ...u32le(0x0000_8005), // mov eax, 0x8005
		0x98,                        // cwde -> 0xffff8005
		0xba, ...u32le(0),           // mov edx, 0
		0xb8, ...u32le(100000),      // mov eax, 100000
		0xb9, ...u32le(333),         // mov ecx, 333
		0xf7, 0xf1,                  // div ecx -> eax=300, edx=100
		0xcc,                        // int3
	];

	assertJitParity({
		code,
		checkMemRanges: [[STACK_TOP - 64, 64]],
	});
});

test('x86Jit parity: SHL, SHR, SAR, ROL, ROR (imm8, 1, CL, count=0, 8/16/32-bit)', () => {
	const code = [
		0xb8, ...u32le(0x8000_0005), // mov eax, 0x80000005
		0xd1, 0xe0,                  // shl eax, 1 (CF=1, OF=1)
		0x9c,                        // pushfd
		0xd1, 0xe8,                  // shr eax, 1
		0x9c,                        // pushfd
		0xb8, ...u32le(0x8000_0005), // mov eax, 0x80000005
		0xd1, 0xf8,                  // sar eax, 1 (OF=0, CF=1)
		0x9c,                        // pushfd
		0xc1, 0xc0, 0x05,            // rol eax, 5
		0x9c,                        // pushfd
		0xc1, 0xc8, 0x03,            // ror eax, 3
		0x9c,                        // pushfd
		0xb9, ...u32le(0),           // mov ecx, 0
		0xd3, 0xe0,                  // shl eax, cl (count=0 -> flags untouched!)
		0x9c,                        // pushfd
		0xb9, ...u32le(7),           // mov ecx, 7
		0xd3, 0xf8,                  // sar eax, cl
		0x9c,                        // pushfd
		0xd2, 0xc0,                  // rol al, cl
		0x9c,                        // pushfd
		0x66, 0xc1, 0xe8, 0x04,      // shr ax, 4
		0x9c,                        // pushfd
		0xcc,                        // int3
	];

	assertJitParity({
		code,
		checkMemRanges: [[STACK_TOP - 64, 64]],
	});
});

test('x86Jit parity: LEA/SIB, MOVZX, MOVSX, XCHG, BSWAP, FS: TEB read, moffs', () => {
	const code = [
		// Store value at TEB + 0x18 via FS: override and read it back
		0xb8, ...u32le(0xdead_beef),       // mov eax, 0xdeadbeef
		0x64, 0xa3, ...u32le(0x18),        // mov fs:[0x18], eax
		0x31, 0xc0,                        // xor eax, eax
		0x64, 0x8b, 0x05, ...u32le(0x18),  // mov eax, fs:[0x18]
		// LEA with SIB (base + index*4 + disp8)
		0xbb, ...u32le(DATA_BASE),         // mov ebx, DATA_BASE
		0xb9, ...u32le(3),                 // mov ecx, 3
		0x8d, 0x54, 0x8b, 0x10,            // lea edx, [ebx + ecx*4 + 0x10]
		// Write via SIB and read back with MOVZX / MOVSX
		0xc7, 0x02, ...u32le(0x0000_ff85), // mov dword [edx], 0x0000ff85
		0x0f, 0xb6, 0x32,                  // movzx esi, byte [edx] -> 0x85
		0x0f, 0xbe, 0x3a,                  // movsx edi, byte [edx] -> 0xffffff85
		0x0f, 0xb7, 0x02,                  // movzx eax, word [edx] -> 0xff85
		0x0f, 0xbf, 0x0a,                  // movsx ecx, word [edx] -> 0xffffff85
		// XCHG reg-reg and reg-mem, plus BSWAP
		0x96,                              // xchg eax, esi
		0x87, 0x02,                        // xchg [edx], eax
		0x0f, 0xc8,                        // bswap eax
		0xcc,                              // int3
	];

	assertJitParity({
		code,
		checkMemRanges: [
			[DATA_BASE, 64],
			[TEB_ADDR + 0x18, 4],
		],
	});
});

test('x86Jit parity: SETcc, CMOVcc, CALL/RET/RET imm16, LEAVE, PUSH/POP r/m', () => {
	// Main at CODE_BASE calls helper at CODE_BASE + 0x40 (stdcall, 2 args)
	const mainCode = [
		0x6a, 0x0a,                        // push 10
		0x68, ...u32le(25),                // push 25
		0xe8, ...u32le(0x40 - 12),         // call helper (retEip = CODE_BASE + 12, target = CODE_BASE + 0x40)
		// Test SETcc and CMOVcc on result in EAX (should be 35)
		0x83, 0xf8, 0x23,                  // cmp eax, 35
		0x0f, 0x94, 0xc3,                  // sete bl -> 1
		0x0f, 0x95, 0xc7,                  // setne bh -> 0
		0xb9, ...u32le(0x1111_2222),       // mov ecx, 0x11112222
		0xba, ...u32le(0x3333_4444),       // mov edx, 0x33334444
		0x0f, 0x44, 0xf1,                  // cmove esi, ecx
		0x0f, 0x45, 0xf2,                  // cmovne esi, edx
		// PUSH [mem] / POP [mem]
		0xbf, ...u32le(DATA_BASE),         // mov edi, DATA_BASE
		0x89, 0x37,                        // mov [edi], esi
		0xff, 0x37,                        // push dword [edi]
		0x8f, 0x47, 0x04,                  // pop dword [edi + 4]
		0xcc,                              // int3
	];

	const helperCode = [
		0x55,                              // push ebp
		0x89, 0xe5,                        // mov ebp, esp
		0x8b, 0x45, 0x08,                  // mov eax, [ebp+8]
		0x03, 0x45, 0x0c,                  // add eax, [ebp+12]
		0xc9,                              // leave
		0xc2, ...u16le(8),                 // ret 8
	];

	const full = new Uint8Array(0x60);
	full.set(mainCode, 0);
	full.set(helperCode, 0x40);

	const { cpuJit } = assertJitParity({
		code: full,
		checkMemRanges: [[DATA_BASE, 16]],
	});
	assert.equal(cpuJit.regs[REG.EAX], 35);
	assert.equal(cpuJit.regs[REG.ESI], 0x1111_2222);
	assert.equal(cpuJit.regs[REG.EBX] & 0xffff, 0x0001);
});

test('x86Jit parity: REP STOSB/STOSD, REP MOVSB/MOVSD (forward, backward, overlapping)', () => {
	const code = [
		// 1. REP STOSD: fill 16 dwords at DATA_BASE with 0xCAFEBABE
		0xfc,                              // cld
		0xb8, ...u32le(0xcafe_babe),       // mov eax, 0xcafebabe
		0xbf, ...u32le(DATA_BASE),         // mov edi, DATA_BASE
		0xb9, ...u32le(16),                // mov ecx, 16
		0xf3, 0xab,                        // rep stosd
		// 2. REP MOVSD: copy 16 dwords from DATA_BASE to DATA_BASE + 0x100
		0xbe, ...u32le(DATA_BASE),         // mov esi, DATA_BASE
		0xbf, ...u32le(DATA_BASE + 0x100), // mov edi, DATA_BASE + 0x100
		0xb9, ...u32le(16),                // mov ecx, 16
		0xf3, 0xa5,                        // rep movsd
		// 3. REP STOSB: fill 10 bytes at DATA_BASE + 0x200 with 0x5A
		0xb0, 0x5a,                        // mov al, 0x5a
		0xbf, ...u32le(DATA_BASE + 0x200), // mov edi, DATA_BASE + 0x200
		0xb9, ...u32le(10),                // mov ecx, 10
		0xf3, 0xaa,                        // rep stosb
		// 4. Overlapping forward REP MOVSB (pattern repeat: seed byte 0x42 at +0x300, copy +0x300 -> +0x301 for 8 bytes)
		0xc6, 0x05, ...u32le(DATA_BASE + 0x300), 0x42, // mov byte [DATA_BASE+0x300], 0x42
		0xbe, ...u32le(DATA_BASE + 0x300), // mov esi, DATA_BASE + 0x300
		0xbf, ...u32le(DATA_BASE + 0x301), // mov edi, DATA_BASE + 0x301
		0xb9, ...u32le(8),                 // mov ecx, 8
		0xf3, 0xa4,                        // rep movsb
		// 5. Backward REP STOSB (DF=1)
		0xfd,                              // std
		0xb0, 0x99,                        // mov al, 0x99
		0xbf, ...u32le(DATA_BASE + 0x407), // mov edi, DATA_BASE + 0x407
		0xb9, ...u32le(8),                 // mov ecx, 8
		0xf3, 0xaa,                        // rep stosb
		0xfc,                              // cld
		0xcc,                              // int3
	];

	const { memJit } = assertJitParity({
		code,
		checkMemRanges: [[DATA_BASE, 0x410]],
	});
	assert.equal(memJit.readU32(DATA_BASE + 0x100), 0xcafe_babe);
	assert.equal(memJit.readU8(DATA_BASE + 0x308), 0x42);
	assert.equal(memJit.readU8(DATA_BASE + 0x400), 0x99);
});

test('x86Jit: stops cleanly on HLE thunk calls and invalidates on self-modifying code', () => {
	const mem = new GuestMemory(16, 32);
	const cpu = new X86Cpu(mem);
	cpu.jit.hotThreshold = 1;

	// Program 1: mov eax, 111; call [DATA_BASE] (where [DATA_BASE] = HLE_THUNK_BASE)
	mem.writeU32(DATA_BASE, HLE_THUNK_BASE);
	const prog1 = Uint8Array.from([
		0xb8, ...u32le(111),             // mov eax, 111
		0xff, 0x15, ...u32le(DATA_BASE), // call [DATA_BASE]
	]);
	mem.writeBytes(CODE_BASE, prog1);
	cpu.eip = CODE_BASE;

	const ran1 = cpu.stepBurst(100);
	assert.equal(ran1, 2);
	assert.equal(cpu.regs[REG.EAX], 111);
	assert.equal(cpu.eip >>> 0, HLE_THUNK_BASE);
	assert.equal(cpu.jit.hasBlock(CODE_BASE), true);

	// Self-modifying code: overwrite CODE_BASE via mem.writeBytes -> must invalidate cached block!
	const prog2 = Uint8Array.from([
		0xb8, ...u32le(999),             // mov eax, 999
		0xff, 0x15, ...u32le(DATA_BASE), // call [DATA_BASE]
	]);
	mem.writeBytes(CODE_BASE, prog2);
	assert.equal(cpu.jit.hasBlock(CODE_BASE), false, 'writeBytes must invalidate overlapping JIT block');

	cpu.eip = CODE_BASE;
	cpu.regs[REG.ESP] = STACK_TOP;
	const ran2 = cpu.stepBurst(100);
	assert.equal(ran2, 2);
	assert.equal(cpu.regs[REG.EAX], 999);
	assert.equal(cpu.eip >>> 0, HLE_THUNK_BASE);
});

test('x86Jit benchmark: hot Win32 x86-32 loop achieves >= 4x speedup with exact parity and >99% JIT hit rate', () => {
	// Realistic hot inner loop:
	//   uint32_t acc = 0x12345678, i = 0;
	//   for (i = 0; i < N; i++) {
	//       acc = ((acc << 5) ^ (acc >> 3)) + (i * 3) + 7;
	//       buf[i & 255] = acc;
	//   }
	// Total 10 instructions per iteration:
	//   00: 89 c2             mov edx, eax
	//   02: c1 e2 05          shl edx, 5
	//   05: c1 e8 03          shr eax, 3
	//   08: 31 d0             xor eax, edx
	//   0a: 8d 54 49 07       lea edx, [ecx + ecx*2 + 7]
	//   0e: 01 d0             add eax, edx
	//   10: 89 ca             mov edx, ecx
	//   12: 81 e2 ff 00 00 00 and edx, 0xff
	//   18: 89 04 93          mov [ebx + edx*4], eax
	//   1b: 41                inc ecx
	//   1c: 39 f1             cmp ecx, esi
	//   1e: 75 e0             jne -32 (back to 0x00)
	//   20: cc                int3
	// (12 instructions per iteration)
	const loopCode = Uint8Array.from([
		0x89, 0xc2,                         // mov edx, eax
		0xc1, 0xe2, 0x05,                   // shl edx, 5
		0xc1, 0xe8, 0x03,                   // shr eax, 3
		0x31, 0xd0,                         // xor eax, edx
		0x8d, 0x54, 0x49, 0x07,             // lea edx, [ecx + ecx*2 + 7]
		0x01, 0xd0,                         // add eax, edx
		0x89, 0xca,                         // mov edx, ecx
		0x81, 0xe2, 0xff, 0x00, 0x00, 0x00, // and edx, 0xff
		0x89, 0x04, 0x93,                   // mov [ebx + edx*4], eax
		0x41,                               // inc ecx
		0x39, 0xf1,                         // cmp ecx, esi
		0x75, 0xe0,                         // jne loop (back 32 bytes to offset 0)
		0xcc,                               // int3
	]);

	const ITERS = 200_000; // 2,400,000 x86 instructions per run

	function runBench(useJit) {
		const mem = new GuestMemory(16, 32);
		mem.writeBytes(CODE_BASE, loopCode);
		const cpu = new X86Cpu(mem);
		cpu.jitEnabled = useJit;
		cpu.eip = CODE_BASE;
		cpu.regs[REG.EAX] = 0x1234_5678;
		cpu.regs[REG.ECX] = 0;
		cpu.regs[REG.EBX] = DATA_BASE;
		cpu.regs[REG.ESI] = ITERS;

		const t0 = performance.now();
		if (useJit) {
			let steps = 0;
			const maxSteps = ITERS * 15;
			while (steps < maxSteps && !cpu.halted) {
				const ran = cpu.stepBurst(maxSteps - steps);
				if (ran > 0) {
					steps += ran;
					continue;
				}
				steps++;
				const res = cpu.step();
				if (res.kind !== 'ok') break;
			}
		} else {
			while (!cpu.halted) {
				const res = cpu.step();
				if (res.kind !== 'ok') break;
			}
		}
		const dtMs = performance.now() - t0;
		return {
			eax: cpu.regs[REG.EAX] >>> 0,
			eflags: cpu.eflags | 0,
			insns: cpu.instructionCount,
			dtMs,
			mips: (cpu.instructionCount / 1e6) / (dtMs / 1000),
			stats: cpu.jitStats,
			sampleWord: mem.readU32(DATA_BASE + ((ITERS - 1) & 255) * 4),
		};
	}

	// Warm up V8 slightly before measuring
	runBench(false);
	runBench(true);

	const interp = runBench(false);
	const jit = runBench(true);

	assert.equal(jit.eax, interp.eax, 'Benchmark EAX parity mismatch');
	assert.equal(jit.eflags, interp.eflags, 'Benchmark EFLAGS parity mismatch');
	assert.equal(jit.sampleWord, interp.sampleWord, 'Benchmark memory parity mismatch');
	assert.equal(jit.insns, interp.insns, 'Benchmark instruction count mismatch');

	const hitRate = (jit.stats.jitInsns / (jit.stats.jitInsns + jit.stats.interpInsns)) * 100;
	const speedup = jit.mips / interp.mips;

	console.log(
		`[x86Jit bench] insns=${jit.insns} | interp=${interp.mips.toFixed(1)} MIPS (${interp.dtMs.toFixed(2)}ms) | jit=${jit.mips.toFixed(1)} MIPS (${jit.dtMs.toFixed(2)}ms) | speedup=${speedup.toFixed(2)}x | hitRate=${hitRate.toFixed(2)}% | blocks=${jit.stats.blocksCompiled}`,
	);

	assert.ok(hitRate > 99, `Expected JIT hit rate > 99%, got ${hitRate.toFixed(2)}%`);
	assert.ok(speedup >= 4, `Expected JIT speedup >= 4x, got ${speedup.toFixed(2)}x`);
});

test('x86Jit parity: MMX bn_mul_mont opcodes (movd, movq, pmuludq, paddq, pand, psrlq)', () => {
	// Test register/memory forms, unaligned memory, self-aliasing, carry in paddq,
	// 0xffffffff * 0xffffffff in pmuludq, and psrlq imm=0/1/31/32/33/63/64.
	const code = [
		// movd mm0, eax (0xffffffff) -> mm0 = 0x00000000_ffffffff
		0x0f, 0x6e, 0xc0,
		// movq mm1, mm0 -> mm1 = 0x00000000_ffffffff
		0x0f, 0x6f, 0xc8,
		// pmuludq mm0, mm1 -> mm0 = 0xfffffffe_00000001
		0x0f, 0xf4, 0xc1,
		// movd [ebx], mm0 -> store low dword (0x00000001)
		0x0f, 0x7e, 0x03,
		// movq mm2, [ebx + 8] (0xdeadbeef_ffffffff)
		0x0f, 0x6f, 0x53, 0x08,
		// paddq mm2, mm0 -> carry across 32-bit boundary!
		0x0f, 0xd4, 0xd0,
		// movq mm3, mm2; paddq mm3, mm3 (self-alias with carry)
		0x0f, 0x6f, 0xda,
		0x0f, 0xd4, 0xdb,
		// movq mm4, [ebx + 17] (unaligned 64-bit load)
		0x0f, 0x6f, 0x63, 0x11,
		// paddq mm4, [ebx + 8] (memory source)
		0x0f, 0xd4, 0x63, 0x08,
		// pmuludq mm4, [ebx + 17] (unaligned memory source)
		0x0f, 0xf4, 0x63, 0x11,
		// pand mm4, mm2
		0x0f, 0xdb, 0xe2,
		// pand mm4, [ebx + 8] (memory source)
		0x0f, 0xdb, 0x63, 0x08,
		// movd mm5, [ebx + 17] (unaligned 32-bit load, clears high dword)
		0x0f, 0x6e, 0x6b, 0x11,
		// movd ecx, mm5
		0x0f, 0x7e, 0xe9,
		// psrlq mm0, imm edge cases on mm6/mm7
		0x0f, 0x6f, 0xf0,             // movq mm6, mm0 (0xfffffffe_00000001)
		0x0f, 0x73, 0xd6, 0x00,       // psrlq mm6, 0 (no-op)
		0x0f, 0x73, 0xd6, 0x01,       // psrlq mm6, 1
		0x0f, 0x7e, 0x73, 0x20,       // movd [ebx+32], mm6
		0x0f, 0x6f, 0xf8,             // movq mm7, mm0
		0x0f, 0x73, 0xd7, 0x1f,       // psrlq mm7, 31
		0x0f, 0x7e, 0x7b, 0x24,       // movd [ebx+36], mm7
		0x0f, 0x6f, 0xf8,             // movq mm7, mm0
		0x0f, 0x73, 0xd7, 0x20,       // psrlq mm7, 32
		0x0f, 0x7e, 0x7b, 0x28,       // movd [ebx+40], mm7
		0x0f, 0x6f, 0xf8,             // movq mm7, mm0
		0x0f, 0x73, 0xd7, 0x21,       // psrlq mm7, 33
		0x0f, 0x7e, 0x7b, 0x2c,       // movd [ebx+44], mm7
		0x0f, 0x6f, 0xf8,             // movq mm7, mm0
		0x0f, 0x73, 0xd7, 0x3f,       // psrlq mm7, 63
		0x0f, 0x7e, 0x7b, 0x30,       // movd [ebx+48], mm7
		0x0f, 0x6f, 0xf8,             // movq mm7, mm0
		0x0f, 0x73, 0xd7, 0x40,       // psrlq mm7, 64
		0x0f, 0x7e, 0x7b, 0x34,       // movd [ebx+52], mm7
		// 0x66-prefixed SSE2 movd xmm0, eax must NOT be miscompiled as MMX movd
		0x66, 0x0f, 0x6e, 0xc0,
		0xcc,                         // int3
	];

	const initMem = [
		{
			addr: DATA_BASE + 8,
			bytes: [...u32le(0xffff_ffff), ...u32le(0xdead_beef)],
		},
		{
			addr: DATA_BASE + 17,
			bytes: [...u32le(0x89ab_cdef), ...u32le(0xfedc_ba98)],
		},
	];

	const { cpuInterp, cpuJit } = assertJitParity({
		code,
		initRegs: {
			[REG.EAX]: 0xffff_ffff,
			[REG.EBX]: DATA_BASE,
		},
		initMem,
		checkMemRanges: [[DATA_BASE, 64]],
	});

	assert.deepEqual(Array.from(cpuJit.mmU32), Array.from(cpuInterp.mmU32), 'MMX mmU32 mismatch');
	assert.deepEqual(Array.from(cpuJit.xmmU32), Array.from(cpuInterp.xmmU32), 'XMM xmmU32 mismatch');
	// Verify all MMX opcodes AND SSE2 movd xmm0, eax were JIT-compiled (only int3 falls back).
	assert.ok(cpuJit.jitStats.jitInsns >= 35, `Expected >= 35 JIT-compiled insns, got ${cpuJit.jitStats.jitInsns}`);
	assert.equal(cpuJit.jitStats.interpInsns, 1, `Expected 1 interpreted insn (int3), got ${cpuJit.jitStats.interpInsns}`);
});

test('x86Jit parity: MMX movq store/emms/psllq/por/pxor/psubq and SSE2 bn_mul_mont integer ops', () => {
	const code = [
		// MMX: movq [ebx], mm0 / movq mm1, mm0 / psllq / por / pxor / psubq / emms
		0x0f, 0x6f, 0x03,             // movq mm0, [ebx] (aligned)
		0x0f, 0x7f, 0x43, 0x40,       // movq [ebx+0x40], mm0 (aligned store)
		0x0f, 0x7f, 0x43, 0x49,       // movq [ebx+0x49], mm0 (unaligned store)
		0x0f, 0x6f, 0xc8,             // movq mm1, mm0
		0x0f, 0x73, 0xf1, 0x01,       // psllq mm1, 1
		0x0f, 0x73, 0xf1, 0x1f,       // psllq mm1, 31
		0x0f, 0x73, 0xf1, 0x20,       // psllq mm1, 32
		0x0f, 0x73, 0xf1, 0x40,       // psllq mm1, 64
		0x0f, 0x6f, 0x53, 0x10,       // movq mm2, [ebx+0x10]
		0x0f, 0xeb, 0xc2,             // por mm0, mm2
		0x0f, 0xef, 0xc2,             // pxor mm0, mm2
		0x0f, 0xfb, 0x43, 0x10,       // psubq mm0, [ebx+0x10] (borrow test)
		0x0f, 0x7f, 0x43, 0x58,       // movq [ebx+0x58], mm0
		0x0f, 0x77,                   // emms

		// SSE2: movdqa/movdqu/movq/movd/paddq/psubq/pmuludq/pand/por/pxor/psrlq/psllq
		0x66, 0x0f, 0x6f, 0x03,       // movdqa xmm0, [ebx]
		0xf3, 0x0f, 0x6f, 0x4b, 0x11, // movdqu xmm1, [ebx+0x11] (unaligned)
		0x66, 0x0f, 0x7f, 0x43, 0x60, // movdqa [ebx+0x60], xmm0
		0xf3, 0x0f, 0x7f, 0x4b, 0x71, // movdqu [ebx+0x71], xmm1 (unaligned)
		0xf3, 0x0f, 0x7e, 0x53, 0x10, // movq xmm2, [ebx+0x10] (clears high 64 bits)
		0x66, 0x0f, 0xd6, 0x53, 0x80, // movq [ebx+0x80], xmm2
		0x66, 0x0f, 0x6e, 0xd8,       // movd xmm3, eax
		0x66, 0x0f, 0x7e, 0x5b, 0x88, // movd [ebx+0x88], xmm3
		0x66, 0x0f, 0xd4, 0xc1,       // paddq xmm0, xmm1 (carry across 32-bit lanes)
		0x66, 0x0f, 0xd4, 0xc0,       // paddq xmm0, xmm0 (self-alias)
		0x66, 0x0f, 0xfb, 0x43, 0x10, // psubq xmm0, [ebx+0x10] (borrow test)
		0x66, 0x0f, 0xf4, 0xc1,       // pmuludq xmm0, xmm1 (both qword lanes)
		0x66, 0x0f, 0xf4, 0x43, 0x11, // pmuludq xmm0, [ebx+0x11] (unaligned mem src)
		0x66, 0x0f, 0xdb, 0xc1,       // pand xmm0, xmm1
		0x66, 0x0f, 0xeb, 0xc2,       // por xmm0, xmm2
		0x66, 0x0f, 0xef, 0xc3,       // pxor xmm0, xmm3
		0x66, 0x0f, 0x73, 0xf0, 0x06, // psllq xmm0, 6
		0x66, 0x0f, 0x73, 0xd0, 0x0a, // psrlq xmm0, 10
		0x66, 0x0f, 0x73, 0xf0, 0x20, // psllq xmm0, 32
		0x66, 0x0f, 0x73, 0xd0, 0x21, // psrlq xmm0, 33
		0x66, 0x0f, 0x73, 0xf0, 0x40, // psllq xmm0, 64
		0x66, 0x0f, 0x6f, 0xe1,       // movdqa xmm4, xmm1
		0x66, 0x0f, 0x73, 0xd4, 0x1f, // psrlq xmm4, 31
		0x66, 0x0f, 0x7f, 0x83, 0x90, 0x00, 0x00, 0x00, // movdqa [ebx+0x90], xmm0
		0x66, 0x0f, 0x7f, 0xa3, 0xa0, 0x00, 0x00, 0x00, // movdqa [ebx+0xa0], xmm4
		0xcc,                         // int3
	];

	const initMem = [
		{
			addr: DATA_BASE,
			bytes: [
				...u32le(0xffff_ffff), ...u32le(0xdead_beef),
				...u32le(0x1234_5678), ...u32le(0xffff_ffff),
				...u32le(0x0000_0001), ...u32le(0x8000_0000),
				...u32le(0x89ab_cdef), ...u32le(0xfedc_ba98),
			],
		},
	];

	const { cpuInterp, cpuJit } = assertJitParity({
		code,
		initRegs: {
			[REG.EAX]: 0xfeed_face,
			[REG.EBX]: DATA_BASE,
		},
		initMem,
		checkMemRanges: [[DATA_BASE, 0xb0]],
	});

	assert.deepEqual(Array.from(cpuJit.mmU32), Array.from(cpuInterp.mmU32), 'MMX mmU32 mismatch');
	assert.deepEqual(Array.from(cpuJit.xmmU32), Array.from(cpuInterp.xmmU32), 'XMM xmmU32 mismatch');
	assert.equal(cpuJit.fpuTagWord, cpuInterp.fpuTagWord, 'EMMS fpuTagWord mismatch');
	assert.equal(cpuJit.fpuTop, cpuInterp.fpuTop, 'EMMS fpuTop mismatch');
	assert.equal(cpuJit.jitStats.interpInsns, 1, `Expected only int3 interpreted, got ${cpuJit.jitStats.interpInsns}`);
});

test('x86Jit parity: SSE2 PSHUFD/PSHUFLW/PSHUFHW/PSRLDQ/PSLLDQ/PCMPEQD and BT/BTS/BTR/BTC imm8', () => {
	const code = [
		0x66, 0x0f, 0x6f, 0x03,       // movdqa xmm0, [ebx]
		0x66, 0x0f, 0x70, 0xc8, 0xb1, // pshufd xmm1, xmm0, 0xb1
		0xf2, 0x0f, 0x70, 0xd0, 0xdc, // pshuflw xmm2, xmm0, 0xdc
		0xf3, 0x0f, 0x70, 0xd8, 0x4e, // pshufhw xmm3, xmm0, 0x4e
		0x66, 0x0f, 0x70, 0x63, 0x10, 0xcc, // pshufd xmm4, [ebx+0x10], 0xcc
		0x66, 0x0f, 0x73, 0xfc, 0x06, // pslldq xmm4, 6
		0x66, 0x0f, 0x73, 0xdc, 0x0a, // psrldq xmm4, 10
		0x66, 0x0f, 0x73, 0xf9, 0x04, // pslldq xmm1, 4 (aligned word shift)
		0x66, 0x0f, 0x73, 0xd9, 0x08, // psrldq xmm1, 8 (aligned word shift)
		0x66, 0x0f, 0x73, 0xfa, 0x00, // pslldq xmm2, 0 (no-op)
		0x66, 0x0f, 0x73, 0xdb, 0x10, // psrldq xmm3, 16 (zero)
		0x66, 0x0f, 0x76, 0xc0,       // pcmpeqd xmm0, xmm0 (all 0xffffffff)
		0x66, 0x0f, 0x76, 0xc4,       // pcmpeqd xmm0, xmm4
		0x0f, 0xba, 0xe0, 0x1a,       // bt eax, 0x1a (CF=1)
		0x0f, 0xba, 0xe8, 0x03,       // bts eax, 3
		0x0f, 0xba, 0xf0, 0x1a,       // btr eax, 0x1a
		0x0f, 0xba, 0xf8, 0x1f,       // btc eax, 31
		0x0f, 0xba, 0x23, 0x1a,       // bt [ebx], 0x1a (memory)
		0x0f, 0xba, 0x6b, 0x04, 0x0d, // bts [ebx+4], 13 (memory)
		0x0f, 0xba, 0x73, 0x08, 0x13, // btr [ebx+8], 19 (memory)
		0x0f, 0xba, 0x7b, 0x0c, 0x00, // btc [ebx+12], 0 (memory)
		0xcc,                         // int3
	];

	const initMem = [
		{
			addr: DATA_BASE,
			bytes: [
				...u32le(0x0400_0001), ...u32le(0x1122_3344),
				...u32le(0x55aa_ff00), ...u32le(0xdead_beef),
				...u32le(0x1234_5678), ...u32le(0x9abc_def0),
				...u32le(0x0000_0001), ...u32le(0x8000_0000),
			],
		},
	];

	const { cpuInterp, cpuJit } = assertJitParity({
		code,
		initRegs: {
			[REG.EAX]: 0x0400_0000,
			[REG.EBX]: DATA_BASE,
		},
		initMem,
		checkMemRanges: [[DATA_BASE, 0x20]],
	});

	assert.deepEqual(Array.from(cpuJit.xmmU32), Array.from(cpuInterp.xmmU32), 'XMM xmmU32 mismatch');
	assert.equal(cpuJit.jitStats.interpInsns, 1, `Expected only int3 interpreted, got ${cpuJit.jitStats.interpInsns}`);
});

test('x86Jit parity: SSE/SSE2 scalar & packed FP ops, compares (incl. NaN), and conversions', () => {
	const f32le = (v) => {
		const b = new ArrayBuffer(4);
		new DataView(b).setFloat32(0, v, true);
		return [...new Uint8Array(b)];
	};
	const f64le = (v) => {
		const b = new ArrayBuffer(8);
		new DataView(b).setFloat64(0, v, true);
		return [...new Uint8Array(b)];
	};

	const code = [
		// MOVUPS / MOVAPS / MOVSS / MOVSD load & store (mem & reg)
		0x0f, 0x10, 0x03,                   // movups xmm0, [ebx]
		0x0f, 0x28, 0x4b, 0x10,             // movaps xmm1, [ebx+0x10]
		0x0f, 0x11, 0x43, 0x40,             // movups [ebx+0x40], xmm0
		0x0f, 0x29, 0x4b, 0x50,             // movaps [ebx+0x50], xmm1
		0xf3, 0x0f, 0x10, 0x53, 0x20,       // movss xmm2, [ebx+0x20]
		0xf2, 0x0f, 0x10, 0x5b, 0x28,       // movsd xmm3, [ebx+0x28]
		0xf3, 0x0f, 0x11, 0x53, 0x60,       // movss [ebx+0x60], xmm2
		0xf2, 0x0f, 0x11, 0x5b, 0x68,       // movsd [ebx+0x68], xmm3
		0xf3, 0x0f, 0x10, 0xd1,             // movss xmm2, xmm1
		0xf2, 0x0f, 0x10, 0xd9,             // movsd xmm3, xmm1

		// Logical FP ops: XORPS / ANDPS / ANDNPS / ORPS
		0x0f, 0x57, 0xc1,                   // xorps xmm0, xmm1
		0x0f, 0x54, 0xc1,                   // andps xmm0, xmm1
		0x0f, 0x55, 0xc2,                   // andnps xmm0, xmm2
		0x0f, 0x56, 0xc3,                   // orps xmm0, xmm3
		0x0f, 0x57, 0xe4,                   // xorps xmm4, xmm4

		// Scalar & packed arithmetic: ADD/SUB/MUL/DIV/MIN/MAX SS/SD/PS/PD
		0xf3, 0x0f, 0x58, 0x53, 0x20,       // addss xmm2, [ebx+0x20]
		0xf3, 0x0f, 0x5c, 0xd0,             // subss xmm2, xmm0
		0xf3, 0x0f, 0x59, 0x53, 0x20,       // mulss xmm2, [ebx+0x20]
		0xf3, 0x0f, 0x5e, 0x53, 0x24,       // divss xmm2, [ebx+0x24]
		0xf2, 0x0f, 0x58, 0x5b, 0x28,       // addsd xmm3, [ebx+0x28]
		0xf2, 0x0f, 0x5c, 0xd9,             // subsd xmm3, xmm1
		0xf2, 0x0f, 0x59, 0x5b, 0x28,       // mulsd xmm3, [ebx+0x28]
		0xf2, 0x0f, 0x5e, 0x5b, 0x30,       // divsd xmm3, [ebx+0x30]
		0xf2, 0x0f, 0x5d, 0x5b, 0x28,       // minsd xmm3, [ebx+0x28]
		0xf2, 0x0f, 0x5f, 0x5b, 0x30,       // maxsd xmm3, [ebx+0x30]
		0x0f, 0x58, 0x0b,                   // addps xmm1, [ebx]
		0x66, 0x0f, 0x59, 0x5b, 0x28,       // mulpd xmm3, [ebx+0x28]

		// Conversions
		0xf2, 0x0f, 0x2a, 0xe0,             // cvtsi2sd xmm4, eax
		0xf3, 0x0f, 0x2a, 0xe9,             // cvtsi2ss xmm5, ecx
		0xf2, 0x0f, 0x2c, 0x53, 0x28,       // cvttsd2si edx, [ebx+0x28]
		0xf3, 0x0f, 0x2c, 0x73, 0x20,       // cvttss2si esi, [ebx+0x20]
		0xf2, 0x0f, 0x2d, 0x7b, 0x28,       // cvtsd2si edi, [ebx+0x28]
		0xf3, 0x0f, 0x2d, 0xc5,             // cvtss2si eax, xmm5
		0xf3, 0x0f, 0x5a, 0xf2,             // cvtss2sd xmm6, xmm2
		0xf2, 0x0f, 0x5a, 0xfb,             // cvtsd2ss xmm7, xmm3
		0x66, 0x0f, 0x5a, 0x73, 0x28,       // cvtpd2ps xmm6, [ebx+0x28]
		0x0f, 0x5a, 0x7b, 0x20,             // cvtps2pd xmm7, [ebx+0x20]
		0xf3, 0x0f, 0xe6, 0x33,             // cvtdq2pd xmm6, [ebx]
		0xf2, 0x0f, 0xe6, 0x7b, 0x28,       // cvtpd2dq xmm7, [ebx+0x28]
		0x66, 0x0f, 0xe6, 0x6b, 0x28,       // cvttpd2dq xmm5, [ebx+0x28]

		// Compares: UCOMISS / COMISS / UCOMISD / COMISD (equal, lt, gt, NaN)
		0x0f, 0x2e, 0xe4,                   // ucomiss xmm4, xmm4 (ZF=1, PF=0, CF=0)
		0x0f, 0x2f, 0x53, 0x20,             // comiss xmm2, [ebx+0x20]
		0x66, 0x0f, 0x2e, 0x5b, 0x38,       // ucomisd xmm3, [ebx+0x38] (NaN -> ZF=PF=CF=1)
		0x66, 0x0f, 0x2f, 0xde,             // comisd xmm3, xmm6
		0xcc,                               // int3
	];

	const initMem = [
		{
			addr: DATA_BASE,
			bytes: [
				...f32le(1.5), ...f32le(-2.25), ...f32le(3.0), ...f32le(4.75),
				...f32le(2.0), ...f32le(5.5), ...f32le(-1.0), ...f32le(8.25),
				...f32le(3.7), ...f32le(2.0),
				...f64le(-12.75),
				...f64le(4.0),
				...f64le(Number.NaN),
			],
		},
	];

	const { cpuInterp, cpuJit } = assertJitParity({
		code,
		initRegs: {
			[REG.EAX]: 42,
			[REG.ECX]: -7,
			[REG.EBX]: DATA_BASE,
		},
		initMem,
		checkMemRanges: [[DATA_BASE, 0x70]],
	});

	assert.deepEqual(Array.from(cpuJit.xmmU32), Array.from(cpuInterp.xmmU32), 'XMM xmmU32 mismatch');
	assert.equal(cpuJit.jitStats.interpInsns, 1, `Expected only int3 interpreted, got ${cpuJit.jitStats.interpInsns}`);
});

test('x86Jit parity: PANDN/PEXTRW/PMOVMSKB/PSRLD/PSRAD/PSLLD/PSHUFB/PTEST/SHLD/SHRD/XADD/CMPXCHG', () => {
	const code = [
		0x66, 0x0f, 0x6f, 0x03,             // movdqa xmm0, [ebx]
		0x66, 0x0f, 0x6f, 0x4b, 0x10,       // movdqa xmm1, [ebx+0x10]
		0x0f, 0x6f, 0x03,                   // movq mm0, [ebx]
		0x0f, 0x6f, 0x4b, 0x10,             // movq mm1, [ebx+0x10]

		// PANDN (xmm & mm)
		0x66, 0x0f, 0xdf, 0xc1,             // pandn xmm0, xmm1
		0x0f, 0xdf, 0xc1,                   // pandn mm0, mm1

		// PEXTRW (xmm & mm)
		0x66, 0x0f, 0xc5, 0xc1, 0x05,       // pextrw eax, xmm1, 5
		0x0f, 0xc5, 0xc9, 0x02,             // pextrw ecx, mm1, 2

		// PMOVMSKB (xmm & mm)
		0x66, 0x0f, 0xd7, 0xd1,             // pmovmskb edx, xmm1
		0x0f, 0xd7, 0xf1,                   // pmovmskb esi, mm1

		// PSRLD / PSRAD / PSLLD (xmm & mm)
		0x66, 0x0f, 0x72, 0xd0, 0x05,       // psrld xmm0, 5
		0x66, 0x0f, 0x72, 0xe1, 0x03,       // psrad xmm1, 3
		0x66, 0x0f, 0x72, 0xf0, 0x04,       // pslld xmm0, 4
		0x66, 0x0f, 0x72, 0xd0, 0x20,       // psrld xmm0, 32 (zero)
		0x0f, 0x72, 0xd0, 0x07,             // psrld mm0, 7
		0x0f, 0x72, 0xe1, 0x1f,             // psrad mm1, 31
		0x0f, 0x72, 0xf0, 0x02,             // pslld mm0, 2

		// PSHUFB (xmm & mm, incl. high-bit zeroing & self-shuffle)
		0x66, 0x0f, 0x6f, 0x13,             // movdqa xmm2, [ebx]
		0x66, 0x0f, 0x38, 0x00, 0x53, 0x10, // pshufb xmm2, [ebx+0x10]
		0x66, 0x0f, 0x38, 0x00, 0xd2,       // pshufb xmm2, xmm2 (self-alias)
		0x0f, 0x6f, 0x13,                   // movq mm2, [ebx]
		0x0f, 0x38, 0x00, 0x53, 0x10,       // pshufb mm2, [ebx+0x10]

		// PTEST
		0x66, 0x0f, 0x38, 0x17, 0xc1,       // ptest xmm0, xmm1
		0x66, 0x0f, 0x38, 0x17, 0xd2,       // ptest xmm2, xmm2

		// SHLD / SHRD (32-bit & 16-bit, imm8)
		0x0f, 0xa4, 0xc2, 0x01,             // shld edx, eax, 1
		0x0f, 0xac, 0xd1, 0x07,             // shrd ecx, edx, 7
		0x66, 0x0f, 0xa4, 0xf0, 0x05,       // shld ax, si, 5
		0x66, 0x0f, 0xac, 0xf1, 0x13,       // shrd cx, si, 19 (count >= 16)
		0x0f, 0xa4, 0xc1, 0x00,             // shld ecx, eax, 0 (no-op)

		// LOCK XADD (32-bit & 16-bit)
		0xf0, 0x0f, 0xc1, 0x43, 0x20,       // lock xadd [ebx+0x20], eax
		0x66, 0xf0, 0x0f, 0xc1, 0x4b, 0x24, // lock xadd [ebx+0x24], cx

		// LOCK CMPXCHG (equal & not-equal)
		0xf0, 0x0f, 0xb1, 0x73, 0x20,       // lock cmpxchg [ebx+0x20], esi
		0xf0, 0x0f, 0xb1, 0x73, 0x20,       // lock cmpxchg [ebx+0x20], esi (now equal!)
		0xcc,                               // int3
	];

	const initMem = [
		{
			addr: DATA_BASE,
			bytes: [
				...u32le(0x1122_3344), ...u32le(0x5566_7788),
				...u32le(0x99aa_bbcc), ...u32le(0xddee_ff00),
				...u32le(0x8001_0283), ...u32le(0x0485_0607),
				...u32le(0x0f0e_0d8c), ...u32le(0x0b0a_0908),
				...u32le(0x0000_1234), ...u32le(0x0000_5678),
			],
		},
	];

	const { cpuInterp, cpuJit } = assertJitParity({
		code,
		initRegs: {
			[REG.EAX]: 0x100,
			[REG.ECX]: 0x200,
			[REG.EDX]: 0x300,
			[REG.ESI]: 0x400,
			[REG.EBX]: DATA_BASE,
		},
		initMem,
		checkMemRanges: [[DATA_BASE, 0x30]],
	});

	assert.deepEqual(Array.from(cpuJit.mmU32), Array.from(cpuInterp.mmU32), 'MMX mmU32 mismatch');
	assert.deepEqual(Array.from(cpuJit.xmmU32), Array.from(cpuInterp.xmmU32), 'XMM xmmU32 mismatch');
	assert.equal(cpuJit.jitStats.interpInsns, 1, `Expected only int3 interpreted, got ${cpuJit.jitStats.interpInsns}`);
});

test('x86Jit parity: PSHUFHW and Qt5 QDistanceField pack sequence (pshuflw/pshufhw/pshufd 0xd8 + packuswb + movd)', () => {
	const code = [
		0x66, 0x0f, 0x6f, 0x03,       // movdqa xmm0, [ebx] (4 dwords: 11, 22, 31, 40)
		0xf2, 0x0f, 0x70, 0xc8, 0xd8, // pshuflw xmm1, xmm0, 0xd8
		0xf3, 0x0f, 0x70, 0xc9, 0xd8, // pshufhw xmm1, xmm1, 0xd8
		0x66, 0x0f, 0x70, 0xc9, 0xd8, // pshufd xmm1, xmm1, 0xd8
		0x66, 0x0f, 0x67, 0xc9,       // packuswb xmm1, xmm1
		0x66, 0x0f, 0x7e, 0x4b, 0x20, // movd [ebx+0x20], xmm1
		// Also test standalone PSHUFHW without later zeroing xmm3:
		0x66, 0x0f, 0x6f, 0x53, 0x10, // movdqa xmm2, [ebx+0x10]
		0xf3, 0x0f, 0x70, 0xda, 0xd8, // pshufhw xmm3, xmm2, 0xd8
		0x66, 0x0f, 0x7f, 0x5b, 0x30, // movdqa [ebx+0x30], xmm3
		0xcc,                         // int3
	];

	const initMem = [
		{
			addr: DATA_BASE,
			bytes: [
				...u32le(11), ...u32le(22), ...u32le(31), ...u32le(40),
				...u32le(0x1111_2222), ...u32le(0x3333_4444), ...u32le(0x5555_6666), ...u32le(0x7777_8888),
				...u32le(0), ...u32le(0), ...u32le(0), ...u32le(0),
				...u32le(0), ...u32le(0), ...u32le(0), ...u32le(0),
			],
		},
	];

	const { cpuInterp, cpuJit, memJit } = assertJitParity({
		code,
		initRegs: { [REG.EBX]: DATA_BASE },
		initMem,
		checkMemRanges: [[DATA_BASE + 0x20, 0x20]],
	});

	assert.deepEqual(Array.from(cpuJit.xmmU32), Array.from(cpuInterp.xmmU32), 'XMM xmmU32 mismatch');
	assert.deepEqual(Array.from(memJit.readBytes(DATA_BASE + 0x20, 4)), [11, 22, 31, 40]);
	assert.equal(cpuJit.jitStats.interpInsns, 1, `Expected only int3 interpreted, got ${cpuJit.jitStats.interpInsns}`);
});

test('x86Jit parity: SSE4.2 CRC32 (r/m8, r/m16, r/m32)', () => {
	const code = [
		0xf2, 0x0f, 0x38, 0xf0, 0xc1,       // crc32 eax, cl
		0xf2, 0x0f, 0x38, 0xf0, 0x03,       // crc32 eax, byte [ebx]
		0x66, 0xf2, 0x0f, 0x38, 0xf1, 0xc2, // crc32 eax, dx
		0x66, 0xf2, 0x0f, 0x38, 0xf1, 0x43, 0x02, // crc32 eax, word [ebx+2]
		0xf2, 0x0f, 0x38, 0xf1, 0xf2,       // crc32 esi, edx
		0xf2, 0x0f, 0x38, 0xf1, 0x73, 0x04, // crc32 esi, dword [ebx+4]
		0xf2, 0x0f, 0x38, 0xf1, 0x43, 0x08, // crc32 eax, dword [ebx+8]
		0xcc,                               // int3
	];
	const initMem = [
		{
			addr: DATA_BASE,
			bytes: [0x5a, 0xa5, 0x34, 0x12, 0x78, 0x56, 0x34, 0x12, 0xef, 0xbe, 0xad, 0xde],
		},
	];
	const { cpuInterp, cpuJit } = assertJitParity({
		code,
		initRegs: {
			[REG.EAX]: 0xffff_ffff,
			[REG.ECX]: 0x0000_0042,
			[REG.EDX]: 0x1234_5678,
			[REG.ESI]: 0x1357_9bdf,
			[REG.EBX]: DATA_BASE,
		},
		initMem,
	});
	assert.equal(cpuJit.regs[REG.EAX], cpuInterp.regs[REG.EAX], 'CRC32 eax mismatch');
	assert.equal(cpuJit.regs[REG.ESI], cpuInterp.regs[REG.ESI], 'CRC32 esi mismatch');
	assert.equal(cpuJit.jitStats.interpInsns, 1, `Expected only int3 interpreted, got ${cpuJit.jitStats.interpInsns}`);
});

test('x86Jit parity: SSE/SSE2/SSE3 3D math (CVTDQ2PS/CVTPS2DQ/CVTTPS2DQ, RSQRT/RCP, HADD/HSUB, MOVHPS/MOVLHPS/MOVSHDUP, MOVMSK, PINSRW, MOVNT)', () => {
	const f32 = (v) => {
		const b = new ArrayBuffer(4);
		new DataView(b).setFloat32(0, v, true);
		return [...new Uint8Array(b)];
	};
	const f64 = (v) => {
		const b = new ArrayBuffer(8);
		new DataView(b).setFloat64(0, v, true);
		return [...new Uint8Array(b)];
	};

	const code = [
		// Load floats & ints into XMM0..XMM3
		0x0f, 0x28, 0x03,             // movaps xmm0, [ebx] (1.5, -2.5, 4.0, 9.0)
		0x0f, 0x28, 0x4b, 0x10,       // movaps xmm1, [ebx+0x10] (10, -20, 30, -40 as i32)
		0x0f, 0x5b, 0xd1,             // cvtdq2ps xmm2, xmm1
		0x66, 0x0f, 0x5b, 0xd8,       // cvtps2dq xmm3, xmm0
		0xf3, 0x0f, 0x5b, 0xe0,       // cvttps2dq xmm4, xmm0
		0xf3, 0x0f, 0x5b, 0x6b, 0x20, // cvttps2dq xmm5, [ebx+0x20] (incl. NaN, huge overflow, -3.75, 2.9)
		0x0f, 0x52, 0xf0,             // rsqrtps xmm6, xmm0
		0xf3, 0x0f, 0x52, 0xf0,       // rsqrtss xmm6, xmm0
		0x0f, 0x53, 0xf8,             // rcpps xmm7, xmm0
		0xf3, 0x0f, 0x53, 0xf8,       // rcpss xmm7, xmm0
		// Store non-temporal outputs
		0x0f, 0x2b, 0x73, 0x40,       // movntps [ebx+0x40], xmm6
		0x66, 0x0f, 0xe7, 0x5b, 0x50, // movntdq [ebx+0x50], xmm3
		0x0f, 0xc3, 0x43, 0x60,       // movnti [ebx+0x60], eax
		// HADDPS / HSUBPS / HADDPD / HSUBPD
		0xf2, 0x0f, 0x7c, 0xd0,       // haddps xmm2, xmm0
		0xf2, 0x0f, 0x7d, 0xd0,       // hsubps xmm2, xmm0
		0x66, 0x0f, 0x7c, 0x53, 0x30, // haddpd xmm2, [ebx+0x30]
		0x66, 0x0f, 0x7d, 0x53, 0x30, // hsubpd xmm2, [ebx+0x30]
		// MOVHPS / MOVLHPS / MOVSHDUP
		0x0f, 0x16, 0x43, 0x30,       // movhps xmm0, [ebx+0x30]
		0x0f, 0x17, 0x43, 0x68,       // movhps [ebx+0x68], xmm0
		0x0f, 0x16, 0xc1,             // movlhps xmm0, xmm1
		0xf3, 0x0f, 0x16, 0x4b, 0x00, // movshdup xmm1, [ebx]
		// MOVMSKPS / MOVMSKPD
		0x0f, 0x50, 0xc8,             // movmskps ecx, xmm0
		0x66, 0x0f, 0x50, 0xd2,       // movmskpd edx, xmm2
		// PINSRW (xmm reg, xmm mem, mm reg)
		0x66, 0x0f, 0xc4, 0xc8, 0x03, // pinsrw xmm1, eax, 3
		0x66, 0x0f, 0xc4, 0x4b, 0x60, 0x05, // pinsrw xmm1, word [ebx+0x60], 5
		0x0f, 0xc4, 0xc0, 0x02,       // pinsrw mm0, eax, 2
		0xcc,                         // int3
	];

	const initMem = [
		{
			addr: DATA_BASE,
			bytes: [
				...f32(1.5), ...f32(-2.5), ...f32(4.0), ...f32(9.0),
				...u32le(10), ...u32le(-20 >>> 0), ...u32le(30), ...u32le(-40 >>> 0),
				...f32(Number.NaN), ...f32(1e20), ...f32(-3.75), ...f32(2.9),
				...f64(3.25), ...f64(-1.75),
				...new Array(0x50).fill(0),
			],
		},
	];

	const { cpuInterp, cpuJit } = assertJitParity({
		code,
		initRegs: { [REG.EBX]: DATA_BASE, [REG.EAX]: 0xdead_beef },
		initMem,
		checkMemRanges: [[DATA_BASE + 0x40, 0x38]],
	});

	assert.deepEqual(Array.from(cpuJit.xmmU32), Array.from(cpuInterp.xmmU32), 'XMM xmmU32 mismatch');
	assert.deepEqual(Array.from(cpuJit.mmU32), Array.from(cpuInterp.mmU32), 'MMX mmU32 mismatch');
	assert.equal(cpuJit.regs[REG.ECX], cpuInterp.regs[REG.ECX], 'MOVMSKPS ecx mismatch');
	assert.equal(cpuJit.regs[REG.EDX], cpuInterp.regs[REG.EDX], 'MOVMSKPD edx mismatch');
	assert.equal(cpuJit.jitStats.interpInsns, 1, `Expected only int3 interpreted, got ${cpuJit.jitStats.interpInsns}`);
});

test('x86Jit parity: CMPPS/CMPPD/CMPSS/CMPSD (all 8 predicates incl. NaN) and packed FP memory ops', () => {
	const f32 = (v) => {
		const b = new ArrayBuffer(4);
		new DataView(b).setFloat32(0, v, true);
		return [...new Uint8Array(b)];
	};
	const f64 = (v) => {
		const b = new ArrayBuffer(8);
		new DataView(b).setFloat64(0, v, true);
		return [...new Uint8Array(b)];
	};

	const code = [
		0x0f, 0x28, 0x03,             // movaps xmm0, [ebx] (1.0, 2.0, 3.0, NaN)
		// Packed FP memory fast path (single bounds check + aligned scratch)
		0x0f, 0x58, 0x43, 0x10,       // addps xmm0, [ebx+0x10]
		0x0f, 0x5c, 0x43, 0x10,       // subps xmm0, [ebx+0x10]
		0x0f, 0x59, 0x43, 0x10,       // mulps xmm0, [ebx+0x10]
		0x0f, 0x5e, 0x43, 0x10,       // divps xmm0, [ebx+0x10]
		0x0f, 0x5d, 0x43, 0x10,       // minps xmm0, [ebx+0x10]
		0x0f, 0x5f, 0x43, 0x10,       // maxps xmm0, [ebx+0x10]
		0x0f, 0x51, 0x4b, 0x10,       // sqrtps xmm1, [ebx+0x10]
		// CMPPS predicates 0..7 on xmm2..xmm7
		0x0f, 0x28, 0x13,             // movaps xmm2, [ebx]
		0x0f, 0xc2, 0x53, 0x10, 0x00, // cmpps xmm2, [ebx+0x10], 0 (EQ)
		0x0f, 0x28, 0x1b,             // movaps xmm3, [ebx]
		0x0f, 0xc2, 0x5b, 0x10, 0x01, // cmpps xmm3, [ebx+0x10], 1 (LT)
		0x0f, 0x28, 0x23,             // movaps xmm4, [ebx]
		0x0f, 0xc2, 0x63, 0x10, 0x03, // cmpps xmm4, [ebx+0x10], 3 (UNORD)
		0x0f, 0x28, 0x2b,             // movaps xmm5, [ebx]
		0x0f, 0xc2, 0x6b, 0x10, 0x04, // cmpps xmm5, [ebx+0x10], 4 (NEQ)
		0x0f, 0x28, 0x33,             // movaps xmm6, [ebx]
		0x0f, 0xc2, 0x73, 0x10, 0x07, // cmpps xmm6, [ebx+0x10], 7 (ORD)
		// CMPSS, CMPSD, CMPPD
		0xf3, 0x0f, 0xc2, 0x43, 0x10, 0x02, // cmpss xmm0, [ebx+0x10], 2 (LE)
		0xf2, 0x0f, 0xc2, 0x7b, 0x20, 0x05, // cmpsd xmm7, [ebx+0x20], 5 (NLT)
		0x66, 0x0f, 0xc2, 0x7b, 0x20, 0x06, // cmppd xmm7, [ebx+0x20], 6 (NLE)
		0xcc,                               // int3
	];

	const initMem = [
		{
			addr: DATA_BASE,
			bytes: [
				...f32(1.0), ...f32(2.0), ...f32(3.0), ...f32(Number.NaN),
				...f32(1.0), ...f32(4.0), ...f32(2.0), ...f32(9.0),
				...f64(2.5), ...f64(Number.NaN),
			],
		},
	];

	const { cpuInterp, cpuJit } = assertJitParity({
		code,
		initRegs: { [REG.EBX]: DATA_BASE },
		initMem,
	});

	assert.deepEqual(Array.from(cpuJit.xmmU32), Array.from(cpuInterp.xmmU32), 'XMM xmmU32 mismatch');
	assert.equal(cpuJit.jitStats.interpInsns, 1, `Expected only int3 interpreted, got ${cpuJit.jitStats.interpInsns}`);
});
