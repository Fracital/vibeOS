import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DecompiledWasmRuntime } from '../decompiledWasmRuntime.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const wasmRoot = path.join(repoRoot, 'public/vibedos-wasm');

test('win11/kernel32.wasm exposes exact 64-bit vibe-exe2c ABI', () => {
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/kernel32.wasm'));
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

test('win11/kernel32.wasm runs through DecompiledWasmRuntime with real dispatch64, HRT, fallback, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/kernel32.wasm'));
	const info = await runtime.loadModule('win11/kernel32.wasm', bytes);

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x180012720n);
	assert.equal(info.entryVaHex, '0x0000000180012720');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	runtime.clearLogs();
	const unmapped = runtime.execModule('win11/kernel32.wasm', { entryVa: 0x180000000n });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu64.rip, 0x180000000n);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000180000000', halted: 2 }]
	);

	// 2. Real lifted function 0x180001010 runs cleanly and invokes vibe_hle_call64(thunkId=161, 173).
	runtime.clearLogs();
	const hleRes = runtime.execModule('win11/kernel32.wasm', { entryVa: 0x180001010n });
	assert.equal(hleRes.halted, 0);
	assert.equal(hleRes.fallbacksDuringCall, 0);
	assert.equal(hleRes.hleCallsDuringCall, 2);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[
			{ thunkId: 161, callerVaHex: '0x0000000180004D4D' },
			{ thunkId: 173, callerVaHex: '0x0000000180004D5D' },
		]
	);

	// 3. Real lifted function 0x1800011B0 runs cleanly and invokes vibe_hle_call64(thunkId=583).
	runtime.clearLogs();
	const singleHle = runtime.execModule('win11/kernel32.wasm', { entryVa: 0x1800011b0n });
	assert.equal(singleHle.halted, 0);
	assert.equal(singleHle.fallbacksDuringCall, 0);
	assert.equal(singleHle.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 583, callerVaHex: '0x00000001800011B7' }]
	);

	// 4. Real lifted function 0x18000161C hits a real vibe_fallback64 site (halted=3).
	runtime.clearLogs();
	const fbRes = runtime.execModule('win11/kernel32.wasm', { entryVa: 0x18000161cn });
	assert.equal(fbRes.halted, 3);
	assert.equal(fbRes.hleCallsDuringCall, 0);
	assert.equal(fbRes.fallbacksDuringCall, 1);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x000000018000162C', halted: 3 }]
	);

	// 5. Real lifted function 0x1800231E0 hits fallback 0x180010309 and returns cleanly
	// with -DVIBE_CHECKED_MEM (halted=4, zero WebAssembly.RuntimeError OOB traps).
	runtime.clearLogs();
	const res231e0 = runtime.execModule('win11/kernel32.wasm', { entryVa: 0x1800231e0n });
	assert.equal(res231e0.halted, 4);
	assert.ok(runtime.getFallbackLog().some((f) => f.vaHex === '0x0000000180010309' && f.halted === 3));
	assert.ok(runtime.getFallbackLog().some((f) => f.halted === 4));

	// 6. Real entry function via vibe_exec64 (0x180012720) runs with -DVIBE_CHECKED_MEM and
	// exits cleanly with zero WebAssembly.RuntimeError OOB traps (halted=4, checked-mem fallbacks logged).
	runtime.clearLogs();
	const entryRes = runtime.execModule('win11/kernel32.wasm');
	assert.equal(entryRes.halted, 4);
	assert.ok(entryRes.fallbacksDuringCall >= 1);
	assert.ok(runtime.getFallbackLog().some((f) => f.halted === 4));
});

test('win10/win81/win7/vista kernel32.wasm ABIs match expected 64-bit/32-bit signatures', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const expected = [
		['win10/kernel32.wasm', 'pe32', 0x6891e5a0n],
		['win81/kernel32.wasm', 'pe64', 0x180004dd0n],
		['win7/kernel32.wasm', 'pe32', 0x77e310c5n],
		['vista/kernel32.wasm', 'pe32', 0x77e34592n],
	];

	for (const [relPath, expectedAbi, expectedEntry] of expected) {
		const info = await runtime.loadModule(relPath, fs.readFileSync(path.join(wasmRoot, relPath)));
		assert.equal(info.abi, expectedAbi, `${relPath} ABI`);
		assert.equal(info.entryVa, expectedEntry, `${relPath} entry VA`);
		assert.equal(info.usesSharedMemory, true, `${relPath} shared memory`);
		assert.equal(info.hasDispatch, true, `${relPath} dispatch`);
		assert.equal(info.hasExec, true, `${relPath} exec`);
	}
});
