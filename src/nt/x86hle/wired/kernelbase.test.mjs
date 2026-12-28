import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DecompiledWasmRuntime } from '../decompiledWasmRuntime.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const wasmRoot = path.join(repoRoot, 'public/vibedos-wasm');

// Exact constants verified from public/vibedos-wasm/win11/kernelbase.wasm (13,348,762 bytes, -DVIBE_CHECKED_MEM).
const WIN11_ENTRY_VA = 0x0000000180041fb0n;
const DATA_START = 0x10000;
const DATA_SIZE = 312;
const CPU_PTR = 0x11000;
const MEM_PTR = 0x12000;

test('win11/kernelbase.wasm exposes exact 64-bit vibe-exe2c ABI', () => {
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/kernelbase.wasm'));
	assert.equal(bytes.byteLength, 13348762);

	const mod = new WebAssembly.Module(bytes);
	const imps = WebAssembly.Module.imports(mod)
		.map((i) => `${i.module}.${i.name}:${i.kind}`)
		.sort();
	const exps = WebAssembly.Module.exports(mod)
		.map((e) => `${e.name}:${e.kind}`)
		.sort();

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

test('win11/kernelbase.wasm loads in DecompiledWasmRuntime and executes real entry, HLE, fallback, and clean paths', async () => {
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/kernelbase.wasm'));
	const runtime = new DecompiledWasmRuntime({
		initialMemoryPages: 256, // 16 MiB shared linear memory
		defaultCpuPtr: CPU_PTR,
		defaultMemPtr: MEM_PTR,
	});

	const info = await runtime.loadModule('win11/kernelbase.wasm', bytes);
	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, WIN11_ENTRY_VA);
	assert.equal(info.entryVaHex, '0x0000000180041FB0');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.memoryPages, 256);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// Data segment at 0x10000 (312 bytes) holds 15 non-zero qwords.
	const dv = new DataView(runtime.sharedMemory.buffer, DATA_START, DATA_SIZE);
	let nonZeroQwords = 0;
	for (let off = 0; off < DATA_SIZE; off += 8) {
		if (dv.getBigUint64(off, true) !== 0n) nonZeroQwords += 1;
	}
	assert.equal(nonZeroQwords, 15);
	assert.equal(dv.getBigUint64(0x00, true), 0xf0007n);

	// 1. Real entry via vibe_exec64 (0x180041FB0) runs with -DVIBE_CHECKED_MEM and exits cleanly
	// with zero WebAssembly.RuntimeError OOB traps (halted=3, checked-mem fallbacks logged).
	runtime.clearLogs();
	const entryRes = runtime.execModule('win11/kernelbase.wasm');
	assert.equal(entryRes.halted, 3);
	assert.ok(entryRes.fallbacksDuringCall >= 1);
	assert.ok(runtime.getFallbackLog().some((f) => f.halted === 4));
	assert.ok(runtime.getHleCallLog().length >= 1);

	// 2. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(0x180000000).
	runtime.clearLogs();
	const unmapped = runtime.execModule('win11/kernelbase.wasm', { entryVa: 0x180000000n });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu64?.rip, 0x180000000n);
	assert.equal(runtime.getHleCallLog().length, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000180000000', halted: 2 }]
	);

	// 3. Real clean-returning functions execute with halted=0, no HLE calls, and no fallbacks.
	for (const va of [0x180001064n, 0x1800010a8n]) {
		runtime.clearLogs();
		const res = runtime.execModule('win11/kernelbase.wasm', { entryVa: va });
		assert.equal(res.halted, 0);
		assert.equal(res.hleCallsDuringCall, 0);
		assert.equal(res.fallbacksDuringCall, 0);
	}

	// 4. Real lifted functions invoke vibe_fallback64 with halted=3 and exact unlifted target VAs.
	const expectedFallbacks = [
		{ entryVa: 0x180001298n, fallbackVaHex: '0x00000001800CC5AC' },
		{ entryVa: 0x18000144cn, fallbackVaHex: '0x000000018000148D' },
	];
	for (const { entryVa, fallbackVaHex } of expectedFallbacks) {
		runtime.clearLogs();
		const res = runtime.execModule('win11/kernelbase.wasm', { entryVa });
		assert.equal(res.halted, 3);
		assert.deepEqual(
			runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
			[{ vaHex: fallbackVaHex, halted: 3 }]
		);
	}
});

test('win81/win10/win7 kernelbase.wasm ABIs match expected signatures (vista has no kernelbase.wasm)', async () => {
	assert.equal(fs.existsSync(path.join(wasmRoot, 'vista/kernelbase.wasm')), false);

	const cases = [
		{
			rel: 'win81/kernelbase.wasm',
			abi: 'pe64',
			entryVaHex: '0x00000001800026E0',
			imports: [
				'env.memory:memory',
				'env.vibe_fallback64:function',
				'env.vibe_hle_call64:function',
			],
			exports: [
				'__stack_pointer:global',
				'vibe_dispatch64:function',
				'vibe_exec64:function',
				'vibe_get_entry_va64:function',
			],
		},
		{
			rel: 'win10/kernelbase.wasm',
			abi: 'pe32',
			entryVaHex: '0x100F8810',
			imports: [
				'env.memory:memory',
				'env.vibe_fallback:function',
				'env.vibe_hle_call:function',
			],
			exports: [
				'__stack_pointer:global',
				'vibe_dispatch:function',
				'vibe_exec:function',
				'vibe_get_entry_va:function',
			],
		},
		{
			rel: 'win7/kernelbase.wasm',
			abi: 'pe32',
			entryVaHex: '0x0DCE7A9D',
			imports: [
				'env.memory:memory',
				'env.vibe_fallback:function',
				'env.vibe_hle_call:function',
			],
			exports: [
				'__stack_pointer:global',
				'vibe_dispatch:function',
				'vibe_exec:function',
				'vibe_get_entry_va:function',
			],
		},
	];

	for (const c of cases) {
		const bytes = fs.readFileSync(path.join(wasmRoot, c.rel));
		const mod = new WebAssembly.Module(bytes);
		const imps = WebAssembly.Module.imports(mod)
			.map((i) => `${i.module}.${i.name}:${i.kind}`)
			.sort();
		const exps = WebAssembly.Module.exports(mod)
			.map((e) => `${e.name}:${e.kind}`)
			.sort();
		assert.deepEqual(imps, c.imports);
		assert.deepEqual(exps, c.exports);

		const runtime = new DecompiledWasmRuntime({
			initialMemoryPages: 256,
			defaultCpuPtr: CPU_PTR,
			defaultMemPtr: MEM_PTR,
		});
		const info = await runtime.loadModule(c.rel, bytes);
		assert.equal(info.abi, c.abi);
		assert.equal(info.entryVaHex, c.entryVaHex);
		assert.equal(info.usesSharedMemory, true);
		assert.equal(info.hasDispatch, true);
		assert.equal(info.hasExec, true);
		assert.equal(info.hasHleCallImport, true);
		assert.equal(info.hasFallbackImport, true);
	}
});
