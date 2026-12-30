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

function createWin11KernelInstance() {
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/ntoskrnl.wasm'));
	const mod = new WebAssembly.Module(bytes);
	const memory = new WebAssembly.Memory({ initial: 256 }); // 16 MiB
	const cpuPtr = 0x10000;
	const memPtr = 0x11000;
	const memSize = memory.buffer.byteLength - memPtr;
	const dv = new DataView(memory.buffer);
	const hleCalls = [];
	const fallbacks = [];

	const instance = new WebAssembly.Instance(mod, {
		env: {
			memory,
			vibe_hle_call64: (thunkId, cpu) => {
				const rip = dv.getBigUint64(cpu + CPU64_OFF.rip, true);
				hleCalls.push({
					thunkId: thunkId >>> 0,
					cpu,
					rip,
				});
			},
			vibe_fallback64: (rip, cpu) => {
				fallbacks.push({
					rip: BigInt.asUintN(64, rip),
					cpu,
					halted: dv.getUint32(cpu + CPU64_OFF.halted, true),
				});
			},
		},
	});

	const resetCpu = (opts = {}) => {
		new Uint8Array(memory.buffer, cpuPtr, CPU64_SIZE).fill(0);
		dv.setBigUint64(cpuPtr + CPU64_OFF.rsp, opts.rsp ?? 0x100000n, true);
		dv.setBigUint64(cpuPtr + CPU64_OFF.rip, opts.rip ?? 0n, true);
		dv.setBigUint64(cpuPtr + CPU64_OFF.mem_size, BigInt(memSize), true);
		hleCalls.length = 0;
		fallbacks.length = 0;
	};

	return { mod, instance, exports: instance.exports, memory, dv, cpuPtr, memPtr, hleCalls, fallbacks, resetCpu };
}

test('win11/ntoskrnl.wasm exposes exact 64-bit vibe-exe2c ABI', () => {
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/ntoskrnl.wasm'));
	const mod = new WebAssembly.Module(bytes);
	const imps = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}:${i.kind}`).sort();
	const exps = WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`).sort();

	assert.deepEqual(imps, [
		'env.memory:memory',
		'env.vibe_fallback64:function',
		'env.vibe_hle_call64:function',
	]);
	assert.deepEqual(exps, [
		'__stack_pointer:global',
		'vibe_dispatch64:function',
		'vibe_exec64:function',
		'vibe_get_entry_va64:function',
	]);
});

test('win11/ntoskrnl.wasm instantiates and executes real dispatch64 HRT, fallback, and default paths', () => {
	const k = createWin11KernelInstance();
	const entryVa = BigInt.asUintN(64, k.exports.vibe_get_entry_va64());

	assert.equal(entryVa, 0x140a76010n);
	assert.equal(k.exports.__stack_pointer.value, 65536);

	// 1. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	k.resetCpu();
	k.exports.vibe_dispatch64(0x140000000n, k.cpuPtr, k.memPtr);
	assert.equal(k.dv.getUint32(k.cpuPtr + CPU64_OFF.halted, true), 2);
	assert.equal(k.dv.getBigUint64(k.cpuPtr + CPU64_OFF.rip, true), 0x140000000n);
	assert.deepEqual(k.fallbacks, [{ rip: 0x140000000n, cpu: k.cpuPtr, halted: 2 }]);
	assert.equal(k.hleCalls.length, 0);

	// 2. Real lifted kernel function 0x1405FE9E4 runs cleanly and invokes vibe_hle_call64(thunkId=82).
	k.resetCpu({ rip: 0x1405fe9e4n });
	k.exports.vibe_dispatch64(0x1405fe9e4n, k.cpuPtr, k.memPtr);
	assert.equal(k.dv.getUint32(k.cpuPtr + CPU64_OFF.halted, true), 0);
	assert.equal(k.hleCalls.length, 1);
	assert.equal(k.hleCalls[0].thunkId, 82);
	assert.equal(k.hleCalls[0].rip, 0x1405fea5dn);
	assert.equal(k.fallbacks.length, 0);

	// 3. Real lifted kernel function 0x140364690 hits real vibe_fallback64 sites (halted=3)
	// before hitting unchecked RIP-relative guest memory access.
	k.resetCpu({ rip: 0x140364690n });
	assert.throws(
		() => k.exports.vibe_dispatch64(0x140364690n, k.cpuPtr, k.memPtr),
		/memory access out of bounds/
	);
	assert.deepEqual(
		k.fallbacks.map((f) => ({ rip: f.rip, halted: f.halted })),
		[
			{ rip: 0x14036481en, halted: 3 },
			{ rip: 0x14069c6aan, halted: 3 },
		]
	);

	// 4. Real entry function via vibe_exec64 (0x140A76010) traps on unchecked direct
	// mem[0x40D1DA58] store (1037.1 MiB) because win11/ntoskrnl.wasm was built without VIBE_CHECKED_MEM.
	k.resetCpu({ rip: entryVa });
	assert.throws(
		() => k.exports.vibe_exec64(k.cpuPtr, k.memPtr),
		/memory access out of bounds/
	);
});

test('win81/win7/vista ntoskrnl.wasm ABIs match expected 64-bit/32-bit signatures', () => {
	const check = (relPath, expectedEntry, is64) => {
		const mod = new WebAssembly.Module(fs.readFileSync(path.join(wasmRoot, relPath)));
		const mem = new WebAssembly.Memory({ initial: 256 });
		const env = is64
			? { memory: mem, vibe_hle_call64: () => {}, vibe_fallback64: () => {} }
			: { memory: mem, vibe_hle_call: () => {}, vibe_fallback: () => {} };
		const inst = new WebAssembly.Instance(mod, { env });
		const actual = is64
			? BigInt.asUintN(64, inst.exports.vibe_get_entry_va64())
			: inst.exports.vibe_get_entry_va() >>> 0;
		assert.equal(actual, expectedEntry);
	};

	check('win81/ntoskrnl.wasm', 0x140376010n, true);
	check('win7/ntoskrnl.wasm', 0x005154d8, false);
	check('vista/ntoskrnl.wasm', 0x004e34b0, false);
});
