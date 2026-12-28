import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DecompiledWasmRuntime } from '../decompiledWasmRuntime.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const wasmRoot = path.join(repoRoot, 'public/vibedos-wasm');

const EXPECTED_PE64_IMPORTS = [
	'env.memory:memory',
	'env.vibe_fallback64:function',
	'env.vibe_hle_call64:function',
];

const EXPECTED_PE64_EXPORTS = [
	'__stack_pointer:global',
	'vibe_dispatch64:function',
	'vibe_exec64:function',
	'vibe_get_entry_va64:function',
];

const EXPECTED_PE32_IMPORTS = [
	'env.memory:memory',
	'env.vibe_fallback:function',
	'env.vibe_hle_call:function',
];

const EXPECTED_PE32_EXPORTS = [
	'__stack_pointer:global',
	'vibe_dispatch:function',
	'vibe_exec:function',
	'vibe_get_entry_va:function',
];

test('win11 msedge.wasm and advapi32.wasm expose exact 64-bit vibe-exe2c ABI', () => {
	for (const relPath of ['win11/msedge.wasm', 'win11/advapi32.wasm']) {
		const bytes = fs.readFileSync(path.join(wasmRoot, relPath));
		const mod = new WebAssembly.Module(bytes);
		const imps = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}:${i.kind}`).sort();
		const exps = WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`).sort();

		assert.deepEqual(imps, EXPECTED_PE64_IMPORTS, `${relPath} imports`);
		assert.deepEqual(exps, EXPECTED_PE64_EXPORTS, `${relPath} exports`);
	}
});

test('win11/msedge.wasm runs through DecompiledWasmRuntime with real dispatch64, HLE, fallback, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/msedge.wasm'));
	const info = await runtime.loadModule('win11/msedge.wasm', bytes);

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x1400e26e0n);
	assert.equal(info.entryVaHex, '0x00000001400E26E0');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	runtime.clearLogs();
	const unmapped = runtime.execModule('win11/msedge.wasm', { entryVa: 0x100000000n });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu64.rip, 0x100000000n);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000100000000', halted: 2 }]
	);

	// 2. Real lifted function 0x14005BC30 runs cleanly and invokes two vibe_hle_call64 thunks.
	runtime.clearLogs();
	const hleRes = runtime.execModule('win11/msedge.wasm', { entryVa: 0x14005bc30n });
	assert.equal(hleRes.halted, 0);
	assert.equal(hleRes.fallbacksDuringCall, 0);
	assert.equal(hleRes.hleCallsDuringCall, 2);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[
			{ thunkId: 218, callerVaHex: '0x000000014005BC40' },
			{ thunkId: 77, callerVaHex: '0x000000014005BC4A' },
		]
	);

	// 3. Real lifted function 0x140009A10 runs cleanly and invokes three vibe_hle_call64 thunks.
	runtime.clearLogs();
	const hleRes2 = runtime.execModule('win11/msedge.wasm', { entryVa: 0x140009a10n });
	assert.equal(hleRes2.halted, 0);
	assert.equal(hleRes2.fallbacksDuringCall, 0);
	assert.equal(hleRes2.hleCallsDuringCall, 3);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[
			{ thunkId: 12, callerVaHex: '0x0000000140009A3B' },
			{ thunkId: 77, callerVaHex: '0x0000000140009A54' },
			{ thunkId: 187, callerVaHex: '0x0000000140009A7C' },
		]
	);

	// 4. Real lifted function 0x140002DC0 hits a real vibe_fallback64 site (halted=3).
	runtime.clearLogs();
	const fbRes = runtime.execModule('win11/msedge.wasm', { entryVa: 0x140002dc0n });
	assert.equal(fbRes.halted, 3);
	assert.equal(fbRes.hleCallsDuringCall, 0);
	assert.equal(fbRes.fallbacksDuringCall, 1);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000140002DD3', halted: 3 }]
	);

	// 5. Real lifted function 0x14008B360 returns cleanly with halted=0.
	runtime.clearLogs();
	const cleanRet = runtime.execModule('win11/msedge.wasm', { entryVa: 0x14008b360n });
	assert.equal(cleanRet.halted, 0);
	assert.equal(cleanRet.hleCallsDuringCall, 0);
	assert.equal(cleanRet.fallbacksDuringCall, 0);

	// 6. Real entry function via vibe_exec64 (0x1400E26E0) traps in fn64_00000001400E26F4
	// (wasm-function[638]:0x116e00) on unchecked direct memory access (compiled without -DVIBE_CHECKED_MEM).
	runtime.clearLogs();
	assert.throws(
		() => runtime.execModule('win11/msedge.wasm'),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[638\]:0x116e00/);
			return true;
		}
	);
});

test('win11/advapi32.wasm runs through DecompiledWasmRuntime with real dispatch64, HLE, fallback, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/advapi32.wasm'));
	const info = await runtime.loadModule('win11/advapi32.wasm', bytes);

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x1800046f0n);
	assert.equal(info.entryVaHex, '0x00000001800046F0');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	runtime.clearLogs();
	const unmapped = runtime.execModule('win11/advapi32.wasm', { entryVa: 0x100000000n });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu64.rip, 0x100000000n);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000100000000', halted: 2 }]
	);

	// 2. Real lifted function 0x18000D318 runs cleanly and invokes vibe_hle_call64(thunkId=255).
	runtime.clearLogs();
	const hleRes = runtime.execModule('win11/advapi32.wasm', { entryVa: 0x18000d318n });
	assert.equal(hleRes.halted, 0);
	assert.equal(hleRes.fallbacksDuringCall, 0);
	assert.equal(hleRes.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 255, callerVaHex: '0x00000001800095CC' }]
	);

	// 3. Real lifted function 0x1800026A4 runs cleanly and invokes six vibe_hle_call64 thunks.
	runtime.clearLogs();
	const hleRes2 = runtime.execModule('win11/advapi32.wasm', { entryVa: 0x1800026a4n });
	assert.equal(hleRes2.halted, 0);
	assert.equal(hleRes2.fallbacksDuringCall, 0);
	assert.equal(hleRes2.hleCallsDuringCall, 6);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[
			{ thunkId: 496, callerVaHex: '0x00000001800026EE' },
			{ thunkId: 255, callerVaHex: '0x00000001800095CC' },
			{ thunkId: 38, callerVaHex: '0x000000018000D346' },
			{ thunkId: 632, callerVaHex: '0x000000018000272E' },
			{ thunkId: 224, callerVaHex: '0x0000000180002743' },
			{ thunkId: 496, callerVaHex: '0x000000018001F0C2' },
		]
	);

	// 4. Real lifted function 0x180007D40 hits a real vibe_fallback64 site (halted=3).
	runtime.clearLogs();
	const fbRes = runtime.execModule('win11/advapi32.wasm', { entryVa: 0x180007d40n });
	assert.equal(fbRes.halted, 3);
	assert.equal(fbRes.hleCallsDuringCall, 0);
	assert.equal(fbRes.fallbacksDuringCall, 1);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000180007D46', halted: 3 }]
	);

	// 5. Real lifted function 0x1800011F0 returns cleanly with halted=0.
	runtime.clearLogs();
	const cleanRet = runtime.execModule('win11/advapi32.wasm', { entryVa: 0x1800011f0n });
	assert.equal(cleanRet.halted, 0);
	assert.equal(cleanRet.hleCallsDuringCall, 0);
	assert.equal(cleanRet.fallbacksDuringCall, 0);

	// 6. Real entry function via vibe_exec64 (0x1800046F0) traps in fn64_0000000180004740
	// (wasm-function[67]:0x2000a) on unchecked direct memory access (compiled without -DVIBE_CHECKED_MEM).
	runtime.clearLogs();
	assert.throws(
		() => runtime.execModule('win11/advapi32.wasm'),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[67\]:0x2000a/);
			return true;
		}
	);
});

test('win10/win81/win7/vista advapi32.wasm ABIs match expected signatures', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const expected = [
		['win10/advapi32.wasm', 'pe32', 0x4c3247b0n],
		['win81/advapi32.wasm', 'pe64', 0x180001010n],
		['win7/advapi32.wasm', 'pe32', 0x77c82dd9n],
		['vista/advapi32.wasm', 'pe32', 0x77cb88cfn],
	];

	for (const [relPath, expectedAbi, expectedEntry] of expected) {
		const bytes = fs.readFileSync(path.join(wasmRoot, relPath));
		const mod = new WebAssembly.Module(bytes);
		const imps = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}:${i.kind}`).sort();
		const exps = WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`).sort();
		assert.deepEqual(
			imps,
			expectedAbi === 'pe64' ? EXPECTED_PE64_IMPORTS : EXPECTED_PE32_IMPORTS,
			`${relPath} imports`
		);
		assert.deepEqual(
			exps,
			expectedAbi === 'pe64' ? EXPECTED_PE64_EXPORTS : EXPECTED_PE32_EXPORTS,
			`${relPath} exports`
		);

		const info = await runtime.loadModule(relPath, bytes);
		assert.equal(info.abi, expectedAbi, `${relPath} ABI`);
		assert.equal(info.entryVa, expectedEntry, `${relPath} entry VA`);
		assert.equal(info.usesSharedMemory, true, `${relPath} shared memory`);
		assert.equal(info.hasDispatch, true, `${relPath} dispatch`);
		assert.equal(info.hasExec, true, `${relPath} exec`);
	}
});
