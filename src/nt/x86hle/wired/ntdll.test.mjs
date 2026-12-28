import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const wasmRoot = path.join(repoRoot, 'public/vibedos-wasm');

// Exact VibeCpu64 layout from rust/crates/vibe-exe2c/src/lift.rs (432 bytes).
const CPU64_SIZE = 432;
const CPU64_OFF = {
	rax: 0,
	rcx: 8,
	rdx: 16,
	rbx: 24,
	rsp: 32,
	rbp: 40,
	rsi: 48,
	rdi: 56,
	r8: 64,
	r9: 72,
	r10: 80,
	r11: 88,
	r12: 96,
	r13: 104,
	r14: 112,
	r15: 120,
	rip: 128,
	rflags: 136,
	fs_base: 144,
	gs_base: 152,
	mem_size: 160,
	halted: 168,
	reserved: 172,
};

function createWin11NtdllInstance() {
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/ntdll.wasm'));
	const mod = new WebAssembly.Module(bytes);
	const memory = new WebAssembly.Memory({ initial: 256 }); // 16 MiB
	// Keep cpuPtr/memPtr strictly past the 120-byte Data segment initialized at 0x10000.
	const dataStart = 0x10000;
	const cpuPtr = 0x11000;
	const memPtr = 0x12000;
	const memSize = memory.buffer.byteLength - memPtr;
	const dv = new DataView(memory.buffer);
	const fallbacks = [];

	const instance = new WebAssembly.Instance(mod, {
		env: {
			memory,
			vibe_fallback64: (rip, cpu) => {
				fallbacks.push({
					rip: BigInt.asUintN(64, rip),
					cpu,
					halted: dv.getUint32(cpu + CPU64_OFF.halted, true),
					cpuRip: dv.getBigUint64(cpu + CPU64_OFF.rip, true),
				});
			},
		},
	});

	const resetCpu = (opts = {}) => {
		new Uint8Array(memory.buffer, cpuPtr, CPU64_SIZE).fill(0);
		dv.setBigUint64(cpuPtr + CPU64_OFF.rsp, opts.rsp ?? 0x100000n, true);
		dv.setBigUint64(cpuPtr + CPU64_OFF.rip, opts.rip ?? 0n, true);
		dv.setBigUint64(cpuPtr + CPU64_OFF.mem_size, BigInt(memSize), true);
		fallbacks.length = 0;
	};

	return {
		mod,
		instance,
		exports: instance.exports,
		memory,
		dv,
		dataStart,
		cpuPtr,
		memPtr,
		fallbacks,
		resetCpu,
	};
}

test('win11/ntdll.wasm exposes exact 64-bit vibe-exe2c ABI (no vibe_hle_call64)', () => {
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/ntdll.wasm'));
	const mod = new WebAssembly.Module(bytes);
	const imps = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}:${i.kind}`).sort();
	const exps = WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`).sort();

	assert.deepEqual(imps, [
		'env.memory:memory',
		'env.vibe_fallback64:function',
	]);
	assert.deepEqual(exps, [
		'__stack_pointer:global',
		'vibe_dispatch64:function',
		'vibe_exec64:function',
		'vibe_get_entry_va64:function',
	]);
});

test('win11/ntdll.wasm instantiates and executes real entry, clean return, trap, and fallback64 paths', () => {
	const n = createWin11NtdllInstance();
	const entryVa = BigInt.asUintN(64, n.exports.vibe_get_entry_va64());

	assert.equal(entryVa, 0x180000000n);
	assert.equal(n.exports.__stack_pointer.value, 65536);

	// Data segment at 0x10000 holds 15 64-bit entries (120 bytes).
	const dataVas = [];
	for (let off = 0; off < 120; off += 8) {
		dataVas.push(n.dv.getBigUint64(n.dataStart + off, true));
	}
	assert.ok(dataVas[0] > 0n);
	assert.equal(dataVas[14], 0x1801593a8n);

	// 1. vibe_exec64 enters at entryVa (0x180000000), which hits default arm -> halted=2, vibe_fallback64.
	n.resetCpu({ rip: entryVa });
	n.exports.vibe_exec64(n.cpuPtr, n.memPtr);
	assert.equal(n.dv.getUint32(n.cpuPtr + CPU64_OFF.halted, true), 2);
	assert.equal(n.dv.getBigUint64(n.cpuPtr + CPU64_OFF.rip, true), 0x180000000n);
	assert.deepEqual(n.fallbacks, [
		{ rip: 0x180000000n, cpu: n.cpuPtr, halted: 2, cpuRip: 0x180000000n },
	]);

	// 2. Real unmapped target 0x180001ccc hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64.
	n.resetCpu({ rip: 0x180001cccn });
	n.exports.vibe_dispatch64(0x180001cccn, n.cpuPtr, n.memPtr);
	assert.equal(n.dv.getUint32(n.cpuPtr + CPU64_OFF.halted, true), 2);
	assert.equal(n.dv.getBigUint64(n.cpuPtr + CPU64_OFF.rip, true), 0x180001cccn);
	assert.deepEqual(n.fallbacks, [
		{ rip: 0x180001cccn, cpu: n.cpuPtr, halted: 2, cpuRip: 0x180001cccn },
	]);

	// 3. Real compiled function at 0x180001900 executes cleanly with halted=0 and no fallback.
	n.resetCpu({ rip: 0x180001900n });
	n.exports.vibe_dispatch64(0x180001900n, n.cpuPtr, n.memPtr);
	assert.equal(n.dv.getUint32(n.cpuPtr + CPU64_OFF.halted, true), 0);
	assert.equal(n.fallbacks.length, 0);

	// 4. Real compiled function at 0x1800014c0 runs cleanly with -DVIBE_CHECKED_MEM
	// (zero WebAssembly.RuntimeError OOB traps, checked-mem fallbacks logged).
	n.resetCpu({ rip: 0x1800014c0n });
	n.exports.vibe_dispatch64(0x1800014c0n, n.cpuPtr, n.memPtr);
	assert.ok(n.fallbacks.length >= 1);
	assert.ok(n.fallbacks.some((f) => f.halted === 4));
});

test('win10/win81/win7 ntdll.wasm ABIs match expected 64-bit/32-bit signatures', () => {
	const check = (relPath, expectedEntry, is64) => {
		const mod = new WebAssembly.Module(fs.readFileSync(path.join(wasmRoot, relPath)));
		const imps = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}:${i.kind}`).sort();
		const exps = WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`).sort();
		const mem = new WebAssembly.Memory({ initial: 256 });
		const env = is64
			? { memory: mem, vibe_fallback64: () => {} }
			: { memory: mem, vibe_fallback: () => {} };

		assert.deepEqual(
			imps,
			is64
				? ['env.memory:memory', 'env.vibe_fallback64:function']
				: ['env.memory:memory', 'env.vibe_fallback:function']
		);
		assert.deepEqual(
			exps,
			is64
				? [
					'__stack_pointer:global',
					'vibe_dispatch64:function',
					'vibe_exec64:function',
					'vibe_get_entry_va64:function',
				]
				: [
					'__stack_pointer:global',
					'vibe_dispatch:function',
					'vibe_exec:function',
					'vibe_get_entry_va:function',
				]
		);

		const inst = new WebAssembly.Instance(mod, { env });
		const actual = is64
			? BigInt.asUintN(64, inst.exports.vibe_get_entry_va64())
			: inst.exports.vibe_get_entry_va() >>> 0;
		assert.equal(actual, expectedEntry);
		assert.equal(inst.exports.__stack_pointer.value, 65536);
	};

	check('win81/ntdll.wasm', 0x180000000n, true);
	check('win10/ntdll.wasm', 0x6a200000, false);
	check('win7/ntdll.wasm', 0x77ec0000, false);
});
