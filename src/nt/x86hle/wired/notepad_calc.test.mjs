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

test('win11 notepad.wasm and calc.wasm expose exact 64-bit vibe-exe2c ABI', () => {
	for (const relPath of ['win11/notepad.wasm', 'win11/calc.wasm']) {
		const bytes = fs.readFileSync(path.join(wasmRoot, relPath));
		const mod = new WebAssembly.Module(bytes);
		const imps = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}:${i.kind}`).sort();
		const exps = WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`).sort();

		assert.deepEqual(imps, EXPECTED_PE64_IMPORTS, `${relPath} imports`);
		assert.deepEqual(exps, EXPECTED_PE64_EXPORTS, `${relPath} exports`);
	}
});

test('win11/notepad.wasm runs through DecompiledWasmRuntime with real dispatch64, HLE, fallback, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/notepad.wasm'));
	const info = await runtime.loadModule('win11/notepad.wasm', bytes);

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x1400019a0n);
	assert.equal(info.entryVaHex, '0x00000001400019A0');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	runtime.clearLogs();
	const unmapped = runtime.execModule('win11/notepad.wasm', { entryVa: 0x100000000n });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu64.rip, 0x100000000n);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000100000000', halted: 2 }]
	);

	// 2. Real lifted function 0x1400012E8 runs cleanly and invokes vibe_hle_call64(thunkId=290).
	runtime.clearLogs();
	const hleRes = runtime.execModule('win11/notepad.wasm', { entryVa: 0x1400012e8n });
	assert.equal(hleRes.halted, 0);
	assert.equal(hleRes.fallbacksDuringCall, 0);
	assert.equal(hleRes.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 290, callerVaHex: '0x0000000140001372' }]
	);

	// 3. Real lifted function 0x1400019F4 invokes four real vibe_hle_call64 thunks cleanly.
	runtime.clearLogs();
	const hleRes2 = runtime.execModule('win11/notepad.wasm', { entryVa: 0x1400019f4n });
	assert.equal(hleRes2.halted, 0);
	assert.equal(hleRes2.fallbacksDuringCall, 0);
	assert.equal(hleRes2.hleCallsDuringCall, 4);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[
			{ thunkId: 191, callerVaHex: '0x0000000140001A05' },
			{ thunkId: 190, callerVaHex: '0x0000000140001A0E' },
			{ thunkId: 200, callerVaHex: '0x0000000140001A14' },
			{ thunkId: 202, callerVaHex: '0x0000000140001A28' },
		]
	);

	// 4. Real lifted function 0x1400023EC hits a real vibe_fallback64 site (halted=3).
	runtime.clearLogs();
	const fbRes = runtime.execModule('win11/notepad.wasm', { entryVa: 0x1400023ecn });
	assert.equal(fbRes.halted, 3);
	assert.equal(fbRes.hleCallsDuringCall, 0);
	assert.equal(fbRes.fallbacksDuringCall, 1);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x00000001400023FF', halted: 3 }]
	);

	// 5. Real lifted function 0x1400016C4 returns cleanly with halted=0.
	runtime.clearLogs();
	const cleanRet = runtime.execModule('win11/notepad.wasm', { entryVa: 0x1400016c4n });
	assert.equal(cleanRet.halted, 0);
	assert.equal(cleanRet.hleCallsDuringCall, 0);
	assert.equal(cleanRet.fallbacksDuringCall, 0);

	// 6. Real entry function via vibe_exec64 (0x1400019A0) traps in fn64_0000000140001F64
	// (wasm-function[11]:0x2af8) on unchecked direct memory access (compiled without -DVIBE_CHECKED_MEM).
	runtime.clearLogs();
	assert.throws(
		() => runtime.execModule('win11/notepad.wasm'),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[11\]:0x2af8/);
			return true;
		}
	);
});

test('win11/calc.wasm runs through DecompiledWasmRuntime with real dispatch64, HLE, and entry trap diagnostics', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const bytes = fs.readFileSync(path.join(wasmRoot, 'win11/calc.wasm'));
	const info = await runtime.loadModule('win11/calc.wasm', bytes);

	assert.equal(info.abi, 'pe64');
	assert.equal(info.entryVa, 0x140001750n);
	assert.equal(info.entryVaHex, '0x0000000140001750');
	assert.equal(info.usesSharedMemory, true);
	assert.equal(info.hasDispatch, true);
	assert.equal(info.hasExec, true);
	assert.equal(info.hasHleCallImport, true);
	assert.equal(info.hasFallbackImport, true);

	// 1. Unmapped target hits default arm of vibe_dispatch64 -> halted=2, vibe_fallback64(target).
	runtime.clearLogs();
	const unmapped = runtime.execModule('win11/calc.wasm', { entryVa: 0x100000000n });
	assert.equal(unmapped.halted, 2);
	assert.equal(unmapped.cpu64.rip, 0x100000000n);
	assert.equal(unmapped.fallbacksDuringCall, 1);
	assert.equal(unmapped.hleCallsDuringCall, 0);
	assert.deepEqual(
		runtime.getFallbackLog().map((f) => ({ vaHex: f.vaHex, halted: f.halted })),
		[{ vaHex: '0x0000000100000000', halted: 2 }]
	);

	// 2. Real lifted function 0x140001098 runs cleanly and invokes vibe_hle_call64(thunkId=29).
	runtime.clearLogs();
	const hleRes = runtime.execModule('win11/calc.wasm', { entryVa: 0x140001098n });
	assert.equal(hleRes.halted, 0);
	assert.equal(hleRes.fallbacksDuringCall, 0);
	assert.equal(hleRes.hleCallsDuringCall, 1);
	assert.deepEqual(
		runtime.getHleCallLog().map((h) => ({ thunkId: h.thunkId, callerVaHex: h.callerVaHex })),
		[{ thunkId: 29, callerVaHex: '0x0000000140001122' }]
	);

	// 3. Real lifted function 0x1400018B0 returns cleanly with halted=0.
	runtime.clearLogs();
	const cleanRet = runtime.execModule('win11/calc.wasm', { entryVa: 0x1400018b0n });
	assert.equal(cleanRet.halted, 0);
	assert.equal(cleanRet.hleCallsDuringCall, 0);
	assert.equal(cleanRet.fallbacksDuringCall, 0);

	// 4. Real entry function via vibe_exec64 (0x140001750) traps in fn64_0000000140001164
	// (wasm-function[4]:0x93b) on unchecked direct memory access (compiled without -DVIBE_CHECKED_MEM).
	runtime.clearLogs();
	assert.throws(
		() => runtime.execModule('win11/calc.wasm'),
		(err) => {
			assert.match(err.message, /memory access out of bounds/);
			assert.match(err.stack ?? '', /wasm-function\[4\]:0x93b/);
			return true;
		}
	);
});

test('win10/win81/win7/vista notepad.wasm and calc.wasm ABIs match expected signatures', async () => {
	const runtime = new DecompiledWasmRuntime({ initialMemoryPages: 256 });
	const expected = [
		['win10/notepad.wasm', 'pe32', 0x0041bf90n],
		['win10/calc.wasm', 'pe32', 0x00401b30n],
		['win81/notepad.wasm', 'pe64', 0x140002bf0n],
		['win7/notepad.wasm', 'pe32', 0x01003689n],
		['win7/calc.wasm', 'pe32', 0x01009768n],
		['vista/notepad.wasm', 'pe32', 0x010031edn],
		['vista/calc.wasm', 'pe32', 0x010126fen],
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
